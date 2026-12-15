// Test support for Dispositivo's npm-free installer (npmInstaller.test.ts, DeviceToolchain.test.ts):
// real ustar tarballs, gzipped, and a registry on loopback that serves abbreviated metadata and
// those tarballs over http or https, with failures on demand. Never imported by the product.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo, Socket } from "node:net";
import { connect as netConnect } from "node:net";
import { gzipSync } from "node:zlib";

// ---------------------------------------------------------------------------------------------
// TLS

/** One DER element: its tag, its length (short or long form), its content. */
function der(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content);
  const length = body.length;
  if (length < 0x80) return Buffer.concat([Buffer.from([tag, length]), body]);
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return Buffer.concat([Buffer.from([tag, 0x80 | bytes.length, ...bytes]), body]);
}

function derOid(dotted: string): Buffer {
  const [first, second, ...rest] = dotted.split(".").map(Number);
  const bytes = [first * 40 + second];
  for (const arc of rest) {
    const chunk = [arc & 0x7f];
    for (let value = arc >> 7; value > 0; value >>= 7) chunk.unshift((value & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return der(0x06, Buffer.from(bytes));
}

function derTime(date: Date): Buffer {
  const text = date.toISOString().replace(/[-:T]/g, "").replace(/\.\d{3}Z$/, "Z");
  // UTCTime (two-digit year) until 2049, GeneralizedTime after (RFC 5280 4.1.2.5).
  return date.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(text.slice(2), "ascii")) : der(0x18, Buffer.from(text, "ascii"));
}

/**
 * A self-signed P-256 certificate for `localhost` / 127.0.0.1, made in memory once per test process
 * (no key is kept in the repository): it lets the https registry and the proxy tunnel be tested
 * without the network. Its key protects nothing; nothing outside these tests trusts it.
 */
function selfSignedLocalhost(): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const sequence = (...items: Buffer[]) => der(0x30, ...items);
  const ecdsaWithSha256 = sequence(derOid("1.2.840.10045.4.3.2"));
  const name = sequence(der(0x31, sequence(derOid("2.5.4.3"), der(0x0c, Buffer.from("localhost", "utf8")))));
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x3f) | 0x40; // a positive, minimally encoded INTEGER
  const now = Date.now();
  const subjectAltName = sequence(der(0x82, Buffer.from("localhost", "ascii")), der(0x87, Buffer.from([127, 0, 0, 1])));
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))), // v3
    der(0x02, serial),
    ecdsaWithSha256,
    name,
    sequence(derTime(new Date(now - 60 * 60 * 1000)), derTime(new Date(now + 30 * 24 * 60 * 60 * 1000))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, sequence(sequence(derOid("2.5.29.17"), der(0x04, subjectAltName)))),
  );
  const certificate = sequence(tbs, ecdsaWithSha256, der(0x03, Buffer.from([0]), sign("sha256", tbs, privateKey)));
  const lines = certificate.toString("base64").match(/.{1,64}/g) ?? [];
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

const TEST_TLS = selfSignedLocalhost();
/** The test certificate (PEM), for a client that should trust the https registry. */
export const TEST_CERT = TEST_TLS.cert;
const TEST_KEY = TEST_TLS.key;

// ---------------------------------------------------------------------------------------------
// Tarballs

export interface RawTarEntry {
  /** Path as written in the header (include the `package/` top folder yourself). */
  readonly path: string;
  /** Tar type flag: "0" file (default), "5" folder, "1" hard link, "2" symlink, "3"/"4" devices, "6" FIFO. */
  readonly type?: string;
  readonly data?: string | Buffer;
  readonly mode?: number;
  readonly linkname?: string;
  /** Writes the path in a pax header (any length, any byte). */
  readonly pax?: boolean;
  /** Writes the path as a GNU long name ("L") entry. */
  readonly gnuLongName?: boolean;
  /** Corrupts the header checksum. */
  readonly badChecksum?: boolean;
}

function header(name: string, size: number, type: string, mode: number, linkname = "", badChecksum = false): Buffer {
  const block = Buffer.alloc(512, 0);
  block.write(name.slice(0, 100), 0, "utf8");
  block.write(mode.toString(8).padStart(7, "0") + "\0", 100, "ascii");
  block.write("0000000\0", 108, "ascii");
  block.write("0000000\0", 116, "ascii");
  block.write(size.toString(8).padStart(11, "0") + "\0", 124, "ascii");
  block.write("00000000000\0", 136, "ascii");
  block.write("        ", 148, "ascii");
  block.write(type, 156, "ascii");
  block.write(linkname.slice(0, 100), 157, "utf8");
  block.write("ustar\0", 257, "ascii");
  block.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of block) sum += byte;
  if (badChecksum) sum += 1;
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return block;
}

function padded(data: Buffer): Buffer {
  const rest = data.length % 512;
  return rest ? Buffer.concat([data, Buffer.alloc(512 - rest)]) : data;
}

function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(body) + 1;
  while (String(length).length + Buffer.byteLength(body) !== length) length = String(length).length + Buffer.byteLength(body);
  return Buffer.from(`${length}${body}`, "utf8");
}

export function makeTar(entries: readonly RawTarEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const type = entry.type ?? "0";
    const data = type === "0" ? Buffer.from(entry.data ?? "") : Buffer.alloc(0);
    let name = entry.path;
    if (entry.pax) {
      const record = paxRecord("path", entry.path);
      parts.push(header("PaxHeader/x", record.length, "x", 0o644), padded(record));
      name = "placeholder";
    } else if (entry.gnuLongName) {
      const long = Buffer.from(`${entry.path}\0`, "utf8");
      parts.push(header("././@LongLink", long.length, "L", 0o644), padded(long));
      name = entry.path.slice(0, 99);
    }
    parts.push(header(name, data.length, type, entry.mode ?? (type === "5" ? 0o755 : 0o644), entry.linkname, entry.badChecksum), padded(data));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

export function tgz(entries: readonly RawTarEntry[]): Buffer {
  return gzipSync(makeTar(entries));
}

/** A package tarball: `package.json` from `manifest` plus `files` under `package/`. */
export function packageTarball(manifest: Record<string, unknown>, files: Record<string, string> = {}, extra: readonly RawTarEntry[] = []): Buffer {
  return tgz([
    { path: "package/package.json", data: JSON.stringify(manifest, null, 2) },
    ...Object.entries(files).map(([path, data]) => ({ path: `package/${path}`, data, mode: path.startsWith("bin/") ? 0o755 : 0o644 })),
    ...extra,
  ]);
}

export function sri(data: Buffer, algorithm: "sha512" | "sha1" = "sha512"): string {
  return `${algorithm}-${createHash(algorithm).update(data).digest("base64")}`;
}

// ---------------------------------------------------------------------------------------------
// Registry

export interface PublishOptions {
  readonly dependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  readonly bundleDependencies?: string[];
  readonly os?: string[];
  readonly cpu?: string[];
  readonly libc?: string[];
  readonly deprecated?: string;
  readonly scripts?: Record<string, string>;
  readonly bin?: Record<string, string>;
  readonly files?: Record<string, string>;
  /** Raw entries added to the tarball (links, traversal…). */
  readonly extraEntries?: readonly RawTarEntry[];
  /** Integrity published instead of the real one. */
  readonly integrity?: string | null;
  readonly shasum?: string;
  /** Tarball URL published instead of the registry's own. */
  readonly tarballUrl?: string;
  /** Not the `latest` tag even if newest. */
  readonly notLatest?: boolean;
  /**
   * Fields of the registry's metadata for this version that differ from its tarball's package.json
   * (a lying mirror): a value replaces the field, `undefined` leaves it out.
   */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** The tarball's package.json instead of the one made from the options (name, version… included). */
  readonly packageJson?: Readonly<Record<string, unknown>>;
}

interface Published {
  readonly manifest: Record<string, unknown>;
  readonly tarball: Buffer;
}

export class TestRegistry {
  readonly requests: string[] = [];
  private readonly packages = new Map<string, Map<string, Published>>();
  private readonly tags = new Map<string, Record<string, string>>();
  private readonly failures = new Map<string, { status: number; times: number }>();
  private readonly hangs = new Set<string>();
  private readonly holds = new Map<string, (() => void)[]>();
  private readonly redirects = new Map<string, { location: string; status: number; stream: boolean }>();
  private readonly streamingFailures = new Map<string, number>();
  private readonly streams = new Set<http.ServerResponse>();
  private readonly sockets = new Set<Socket>();
  private server!: http.Server;
  origin = "";
  gzipMetadata = false;

  constructor(readonly secure = false) {}

  async start(): Promise<this> {
    const handler: http.RequestListener = (req, res) => this.handle(req, res);
    this.server = this.secure ? https.createServer({ cert: TEST_CERT, key: TEST_KEY }, handler) : http.createServer(handler);
    this.server.on("connection", (socket: Socket) => {
      this.sockets.add(socket);
      socket.once("close", () => this.sockets.delete(socket));
    });
    this.server.on("secureConnection", (socket: Socket) => {
      this.sockets.add(socket);
      socket.once("close", () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const port = (this.server.address() as AddressInfo).port;
    this.origin = `${this.secure ? "https" : "http"}://${this.secure ? "localhost" : "127.0.0.1"}:${port}`;
    return this;
  }

  get url(): string {
    return `${this.origin}/`;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  publish(name: string, version: string, options: PublishOptions = {}): Buffer {
    const manifest: Record<string, unknown> = { name, version };
    for (const key of ["dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta", "os", "cpu", "libc", "scripts", "bin"] as const) {
      if (options[key]) manifest[key] = options[key];
    }
    if (options.bundleDependencies) manifest.bundleDependencies = options.bundleDependencies;
    const tarball = packageTarball(options.packageJson ?? manifest, options.files ?? { "index.js": `module.exports = ${JSON.stringify(`${name}@${version}`)};\n` }, options.extraEntries);
    const file = `${name.replace("/", "-")}-${version}.tgz`;
    const dist: Record<string, unknown> = {
      tarball: options.tarballUrl ?? `${this.origin}/tarballs/${encodeURIComponent(file)}`,
      shasum: options.shasum ?? createHash("sha1").update(tarball).digest("hex"),
    };
    if (options.integrity !== null) dist.integrity = options.integrity ?? sri(tarball);
    const entry: Record<string, unknown> = { ...manifest, dist };
    for (const [key, value] of Object.entries(options.metadata ?? {})) {
      if (value === undefined) delete entry[key];
      else entry[key] = value;
    }
    if (options.deprecated) entry.deprecated = options.deprecated;
    if (options.scripts && Object.keys(options.scripts).some((s) => ["preinstall", "install", "postinstall"].includes(s))) entry.hasInstallScript = true;
    delete entry.scripts;
    let versions = this.packages.get(name);
    if (!versions) this.packages.set(name, (versions = new Map()));
    versions.set(version, { manifest: entry, tarball });
    if (!options.notLatest) this.tags.set(name, { ...(this.tags.get(name) ?? {}), latest: version });
    return tarball;
  }

  /** Serves other bytes for a published tarball, its metadata (and integrity) unchanged. */
  tamper(name: string, version: string, bytes: Buffer): void {
    const versions = this.packages.get(name);
    const published = versions?.get(version);
    if (!versions || !published) throw new Error(`${name}@${version} is not published`);
    versions.set(version, { ...published, tarball: bytes });
  }

  tag(name: string, tag: string, version: string): void {
    this.tags.set(name, { ...(this.tags.get(name) ?? {}), [tag]: version });
  }

  /** The next `times` requests whose path contains `fragment` answer `status`. */
  fail(fragment: string, status: number, times = Infinity): void {
    this.failures.set(fragment, { status, times });
  }

  /** Requests whose path contains `fragment` never answer. */
  hang(fragment: string): void {
    this.hangs.add(fragment);
  }

  /** Requests whose path contains `fragment` wait until the returned function is called, then answer as usual. */
  hold(fragment: string): () => void {
    const waiting: (() => void)[] = [];
    this.holds.set(fragment, waiting);
    return () => {
      this.holds.delete(fragment);
      for (const answer of waiting.splice(0)) answer();
    };
  }

  /**
   * Requests whose path contains `fragment` answer a redirect to `location`; with `stream`, the
   * redirect's body never ends (a client that drains it instead of destroying it keeps it open).
   */
  redirect(fragment: string, location: string, options: { status?: number; stream?: boolean } = {}): void {
    this.redirects.set(fragment, { location, status: options.status ?? 302, stream: options.stream ?? false });
  }

  /** Requests whose path contains `fragment` answer `status` with a body that never ends. */
  failStreaming(fragment: string, status: number): void {
    this.streamingFailures.set(fragment, status);
  }

  /** Answers whose body is still being streamed (a client destroying them closes them). */
  get openStreams(): number {
    return this.streams.size;
  }

  private stream(res: http.ServerResponse, status: number, headers: http.OutgoingHttpHeaders): void {
    this.streams.add(res);
    res.writeHead(status, headers);
    const timer = setInterval(() => res.write("x".repeat(1024)), 5);
    res.once("close", () => {
      clearInterval(timer);
      this.streams.delete(res);
    });
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse, released = false): void {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    if (!released) {
      this.requests.push(path);
      for (const fragment of this.hangs) if (path.includes(fragment)) return;
      for (const [fragment, waiting] of this.holds) {
        if (path.includes(fragment)) {
          waiting.push(() => this.handle(req, res, true));
          return;
        }
      }
    }
    for (const [fragment, redirect] of this.redirects) {
      if (!path.includes(fragment)) continue;
      if (redirect.stream) this.stream(res, redirect.status, { location: redirect.location });
      else res.writeHead(redirect.status, { location: redirect.location }).end();
      return;
    }
    for (const [fragment, status] of this.streamingFailures) {
      if (path.includes(fragment)) {
        this.stream(res, status, { "content-type": "text/plain" });
        return;
      }
    }
    for (const [fragment, failure] of this.failures) {
      if (path.includes(fragment) && failure.times > 0) {
        failure.times -= 1;
        res.writeHead(failure.status).end("failure");
        return;
      }
    }
    if (path.startsWith("/tarballs/")) {
      const file = path.slice("/tarballs/".length);
      for (const versions of this.packages.values()) {
        for (const published of versions.values()) {
          const name = String(published.manifest.name).replace("/", "-");
          if (`${name}-${published.manifest.version}.tgz` === file) {
            res.writeHead(200, { "content-type": "application/octet-stream", "content-length": published.tarball.length }).end(published.tarball);
            return;
          }
        }
      }
      res.writeHead(404).end();
      return;
    }
    const name = path.slice(1);
    const versions = this.packages.get(name);
    if (!versions) {
      res.writeHead(404, { "content-type": "application/json" }).end('{"error":"Not found"}');
      return;
    }
    const doc = {
      name,
      "dist-tags": this.tags.get(name) ?? {},
      versions: Object.fromEntries([...versions].map(([version, published]) => [version, published.manifest])),
    };
    const body = Buffer.from(JSON.stringify(doc));
    if (this.gzipMetadata && /gzip/.test(String(req.headers["accept-encoding"] ?? ""))) {
      res.writeHead(200, { "content-type": "application/vnd.npm.install-v1+json", "content-encoding": "gzip" }).end(gzipSync(body));
      return;
    }
    res.writeHead(200, { "content-type": "application/vnd.npm.install-v1+json" }).end(body);
  }
}

// ---------------------------------------------------------------------------------------------
// Proxy

/** An HTTP proxy on loopback: CONNECT tunnels and absolute-form GETs, each one recorded. */
export class TestProxy {
  readonly seen: { method: string; target: string; auth?: string }[] = [];
  private server!: http.Server;
  private readonly sockets = new Set<Socket>();
  url = "";

  async start(): Promise<this> {
    this.server = http.createServer((req, res) => {
      this.seen.push({ method: req.method ?? "", target: req.url ?? "", auth: req.headers["proxy-authorization"] as string | undefined });
      const target = new URL(req.url ?? "");
      const forward = http.request({ host: target.hostname, port: target.port, path: `${target.pathname}${target.search}`, method: req.method, headers: { ...req.headers, host: target.host } }, (upstream) => {
        res.writeHead(upstream.statusCode ?? 502, upstream.headers);
        upstream.pipe(res);
      });
      forward.on("error", () => res.writeHead(502).end());
      req.pipe(forward);
    });
    this.server.on("connect", (req: http.IncomingMessage, client: Socket, head: Buffer) => {
      this.seen.push({ method: "CONNECT", target: req.url ?? "", auth: req.headers["proxy-authorization"] as string | undefined });
      const [host, port] = (req.url ?? "").split(":");
      const upstream = netConnect(Number(port), host === "localhost" ? "127.0.0.1" : host!, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      this.sockets.add(upstream);
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
    });
    this.server.on("connection", (socket: Socket) => {
      this.sockets.add(socket);
      socket.once("close", () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
