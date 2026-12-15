// The npm registry, reached by Cadrega's own Node (node:https), never by a program: package
// metadata (the abbreviated "corgi" document) and tarballs, each tarball checked against the
// Subresource Integrity the registry published for it before anyone unpacks it.
//
// The network is the person's: the proxy their environment names (HTTPS_PROXY / HTTP_PROXY,
// lower-case too, minus NO_PROXY), reached through an HTTP CONNECT tunnel, and the certificates
// they trust (Node's bundled roots, the system's keychain where this Node can read it, and their
// NODE_EXTRA_CA_CERTS). The registry is npm's unless their environment names another
// (`npm_config_registry`, https only), or a test hands one.
//
// Every request and every redirect hop must stay on the registry's own origin (or one the caller
// names in `allowedOrigins`), over https (plain http only for a loopback test registry, and only
// with `allowInsecureLocalhost`), without credentials in the URL. Errors name a URL by its origin
// and path alone: never its query nor its userinfo.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import type { Socket } from "node:net";
import * as tls from "node:tls";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";

const gunzipAsync = promisify(gunzip);

export const DEFAULT_REGISTRY = "https://registry.npmjs.org/";
const USER_AGENT = "cadrega-device-tools (node)";
const MAX_REDIRECTS = 5;
const MAX_PACKUMENT_BYTES = 64 * 1024 * 1024;
const MAX_TARBALL_BYTES = 256 * 1024 * 1024;
/** Bounds of a published `integrity` field (ssri reads a handful of tokens; a hostile one is cut). */
export const MAX_INTEGRITY_LENGTH = 4_096;
export const MAX_INTEGRITY_TOKENS = 16;

/** A failure of the registry's road: its code says which, its message is for the log. */
export class RegistryError extends Error {
  constructor(
    readonly code: "http" | "network" | "tls" | "timeout" | "integrity" | "too-large" | "invalid" | "aborted",
    message: string,
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "RegistryError";
  }
  get transient(): boolean {
    return this.code === "network" || this.code === "timeout" || (this.code === "http" && (this.status === 429 || (this.status ?? 0) >= 500));
  }
}

/** One version of a package as the abbreviated metadata describes it. */
export interface RegistryManifest {
  readonly name: string;
  readonly version: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly peerDependenciesMeta?: Readonly<Record<string, { optional?: boolean }>>;
  readonly bundleDependencies?: boolean | readonly string[];
  readonly bundledDependencies?: boolean | readonly string[];
  readonly os?: readonly string[];
  readonly cpu?: readonly string[];
  readonly libc?: readonly string[];
  readonly deprecated?: string;
  readonly hasInstallScript?: boolean;
  readonly dist: { readonly tarball: string; readonly integrity?: string; readonly shasum?: string };
}

export interface Packument {
  readonly name: string;
  readonly "dist-tags": Readonly<Record<string, string>>;
  readonly versions: Readonly<Record<string, RegistryManifest>>;
}

export interface RegistryClientOptions {
  /** Registry base URL (defaults to the person's `npm_config_registry` when https, else npm's). */
  readonly registry?: string;
  /** The environment the proxy and certificates are read from (the person's). */
  readonly env?: NodeJS.ProcessEnv;
  /** Trusted certificates instead of the default ones (tests). */
  readonly ca?: string | readonly string[];
  /** Inactivity timeout of one request (default 30 s). */
  readonly idleTimeoutMs?: number;
  /** Whole-request timeout (default 5 min). */
  readonly requestTimeoutMs?: number;
  /** Attempts for a transient failure (default 3). */
  readonly attempts?: number;
  /** Pause before a retry, multiplied by the attempt (default 500 ms). */
  readonly retryDelayMs?: number;
  /**
   * Origins besides the registry's own that a request or a redirect may reach (default none: the
   * registry's origin only). Each must be https (or loopback http with `allowInsecureLocalhost`).
   */
  readonly allowedOrigins?: readonly string[];
  /** Tests only: accept plain http on a loopback host (127.0.0.1, [::1], localhost). Default false. */
  readonly allowInsecureLocalhost?: boolean;
}

/** Whether `host` is loopback: the only place a plain-http registry is accepted (tests). */
function loopback(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

/** A URL for a message: origin and path, never its query, fragment or credentials. */
export function displayUrl(url: URL | string): string {
  try {
    const parsed = typeof url === "string" ? new URL(url) : url;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "<invalid URL>";
  }
}

/** Whether `url` is a transport this client accepts: https, or loopback http when allowed. */
function secureEnough(url: URL, allowInsecureLocalhost: boolean): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && allowInsecureLocalhost && loopback(url.hostname));
}

export function resolveRegistry(options: Pick<RegistryClientOptions, "registry" | "env" | "allowInsecureLocalhost">): URL {
  const env = options.env ?? {};
  const named = options.registry ?? env.npm_config_registry ?? env.NPM_CONFIG_REGISTRY;
  let url: URL;
  try {
    url = new URL(named || DEFAULT_REGISTRY);
  } catch {
    url = new URL(DEFAULT_REGISTRY);
  }
  const allowed = secureEnough(url, options.allowInsecureLocalhost === true);
  if (!allowed || url.username || url.password || url.search || url.hash) {
    if (options.registry) throw new RegistryError("invalid", `Unsupported registry URL: ${displayUrl(options.registry)}`);
    url = new URL(DEFAULT_REGISTRY);
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

// ---------------------------------------------------------------------------------------------
// Subresource Integrity

const SRI_ALGORITHMS = ["sha512", "sha384", "sha256", "sha1"] as const;
type SriAlgorithm = (typeof SRI_ALGORITHMS)[number];

/** The strongest digest a manifest publishes for its tarball (SRI, else the legacy hex shasum). */
export function expectedDigest(dist: RegistryManifest["dist"]): { algorithm: SriAlgorithm; digest: Buffer; text: string; alternatives: readonly Buffer[] } {
  const found = new Map<SriAlgorithm, Buffer[]>();
  const integrity = dist.integrity ?? "";
  if (typeof integrity !== "string" || integrity.length > MAX_INTEGRITY_LENGTH) {
    throw new RegistryError("integrity", `Integrity published for ${displayUrl(dist.tarball)} is not a string of at most ${MAX_INTEGRITY_LENGTH} characters`);
  }
  const tokens = integrity.trim().split(/\s+/).filter(Boolean);
  if (tokens.length > MAX_INTEGRITY_TOKENS) {
    throw new RegistryError("integrity", `Integrity published for ${displayUrl(dist.tarball)} has more than ${MAX_INTEGRITY_TOKENS} entries`);
  }
  for (const token of tokens) {
    const match = /^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/]+={0,2})(\?.*)?$/.exec(token);
    if (!match) continue;
    const algorithm = match[1] as SriAlgorithm;
    const digest = Buffer.from(match[2]!, "base64");
    if (digest.length !== createHash(algorithm).digest().length) continue;
    const digests = found.get(algorithm);
    if (digests) digests.push(digest);
    else found.set(algorithm, [digest]);
  }
  for (const algorithm of SRI_ALGORITHMS) {
    const digests = found.get(algorithm);
    if (digests?.length) return { algorithm, digest: digests[0]!, text: `${algorithm}-${digests[0]!.toString("base64")}`, alternatives: digests };
  }
  if (dist.shasum && /^[0-9a-f]{40}$/i.test(dist.shasum)) {
    const digest = Buffer.from(dist.shasum, "hex");
    return { algorithm: "sha1", digest, text: `sha1-${digest.toString("base64")}`, alternatives: [digest] };
  }
  throw new RegistryError("integrity", `No integrity published for ${displayUrl(dist.tarball)}`);
}

/**
 * Throws unless `data` hashes to a digest of the strongest algorithm the manifest publishes (as
 * ssri does: a weaker digest that matches never excuses a stronger one that does not).
 */
export function verifyIntegrity(data: Buffer, dist: RegistryManifest["dist"]): string {
  const expected = expectedDigest(dist);
  const actual = createHash(expected.algorithm).update(data).digest();
  const match = expected.alternatives.find((digest) => digest.length === actual.length && digest.equals(actual));
  if (match) return `${expected.algorithm}-${match.toString("base64")}`;
  throw new RegistryError(
    "integrity",
    `Integrity check failed for ${displayUrl(dist.tarball)}: expected ${expected.text}, got ${expected.algorithm}-${actual.toString("base64")}`,
  );
}

// ---------------------------------------------------------------------------------------------
// Proxy

function envValue(env: NodeJS.ProcessEnv, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

/** Whether NO_PROXY exempts `host:port` (curl's and npm's reading: suffixes, `*`, optional port). */
export function bypassesProxy(host: string, port: number, noProxy: string | undefined): boolean {
  if (!noProxy) return false;
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  for (const raw of noProxy.split(/[\s,]+/)) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry === "*") return true;
    let name = entry;
    let entryPort: number | undefined;
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(entry); // [::1] or [::1]:8080
    const withPort = /^([^:]+):(\d+)$/.exec(entry); // host:8080 (a bare IPv6 address has no port)
    if (bracketed) {
      name = bracketed[1]!;
      entryPort = bracketed[2] ? Number(bracketed[2]) : undefined;
    } else if (withPort) {
      name = withPort[1]!;
      entryPort = Number(withPort[2]);
    }
    name = name.replace(/^\*?\./, ".");
    if (entryPort !== undefined && entryPort !== port) continue;
    if (name.startsWith(".") ? bare.endsWith(name) || bare === name.slice(1) : bare === name || bare.endsWith(`.${name}`)) return true;
  }
  return false;
}

/** The proxy for `target`, if the environment names one and NO_PROXY does not exempt it. */
export function proxyFor(target: URL, env: NodeJS.ProcessEnv): URL | undefined {
  const port = Number(target.port || (target.protocol === "https:" ? 443 : 80));
  if (bypassesProxy(target.hostname, port, envValue(env, "no_proxy", "NO_PROXY"))) return undefined;
  const raw =
    target.protocol === "https:"
      ? envValue(env, "https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY")
      : envValue(env, "http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY");
  if (!raw) return undefined;
  try {
    const proxy = new URL(raw.includes("://") ? raw : `http://${raw}`);
    if (proxy.protocol !== "http:" && proxy.protocol !== "https:") return undefined;
    return proxy;
  } catch {
    return undefined;
  }
}

function proxyAuthorization(proxy: URL): Record<string, string> {
  if (!proxy.username && !proxy.password) return {};
  const user = decodeURIComponent(proxy.username);
  const pass = decodeURIComponent(proxy.password);
  return { "proxy-authorization": `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` };
}

// ---------------------------------------------------------------------------------------------
// Certificates

function pemCertificates(text: string): string[] {
  return text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
}

function defaultCa(env: NodeJS.ProcessEnv): string[] {
  const certificates = new Set<string>(tls.rootCertificates);
  try {
    const system = (tls as unknown as { getCACertificates?: (kind: string) => string[] }).getCACertificates?.("system");
    for (const cert of system ?? []) certificates.add(cert);
  } catch {
    // A Node without the system store: the bundled roots and the extra ones.
  }
  const extra = env.NODE_EXTRA_CA_CERTS?.trim();
  if (extra) {
    try {
      for (const cert of pemCertificates(readFileSync(extra, "utf8"))) certificates.add(cert);
    } catch {
      // Unreadable: the others still hold.
    }
  }
  return [...certificates];
}

// ---------------------------------------------------------------------------------------------
// Requests

/** A certificate the connection refused: never retried, said as such (a proxy's or company's CA). */
const TLS_CODES = /^(?:CERT_|ERR_TLS_CERT|UNABLE_TO_|SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED_CERT|ERR_SSL_|HOSTNAME_MISMATCH)/;

function transportError(host: string, error: Error & { code?: string }): RegistryError {
  if (error instanceof RegistryError) return error;
  if (error.code && TLS_CODES.test(error.code)) {
    return new RegistryError("tls", `${host}: certificate refused (${error.code}): ${error.message}`, undefined, { cause: error });
  }
  return new RegistryError("network", `${host} unreachable: ${error.message}`, undefined, { cause: error });
}

function abortError(signal: AbortSignal, host: string): RegistryError {
  const reason = signal.reason as { name?: string } | undefined;
  return reason?.name === "TimeoutError"
    ? new RegistryError("timeout", `Request to ${host} passed the install's deadline`)
    : new RegistryError("aborted", `Request to ${host} was cancelled`);
}

interface FetchResult {
  readonly body: Buffer;
  readonly url: URL;
}

export class RegistryClient {
  readonly registry: URL;
  private readonly env: NodeJS.ProcessEnv;
  private readonly idleTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly attempts: number;
  private readonly retryDelayMs: number;
  private readonly caOption: string | readonly string[] | undefined;
  private caCache: string[] | undefined;
  private readonly allowInsecureLocalhost: boolean;
  /** Origins a request or redirect may reach: the registry's, and any the caller named. */
  readonly allowedOrigins: ReadonlySet<string>;
  private readonly packuments = new Map<string, Promise<Packument>>();

  constructor(options: RegistryClientOptions = {}) {
    this.env = options.env ?? {};
    this.allowInsecureLocalhost = options.allowInsecureLocalhost === true;
    this.registry = resolveRegistry(options);
    const origins = new Set<string>([this.registry.origin]);
    for (const raw of options.allowedOrigins ?? []) {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        throw new RegistryError("invalid", `Unsupported allowed origin: ${displayUrl(raw)}`);
      }
      if (!secureEnough(url, this.allowInsecureLocalhost) || url.username || url.password) {
        throw new RegistryError("invalid", `Unsupported allowed origin: ${displayUrl(url)}`);
      }
      origins.add(url.origin);
    }
    this.allowedOrigins = origins;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 30_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5 * 60_000;
    this.attempts = Math.max(1, options.attempts ?? 3);
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.caOption = options.ca;
  }

  /** Throws unless `url` may be requested: an allowed origin, https (or allowed loopback http), no credentials. */
  private admit(url: URL, what: string): void {
    if (url.username || url.password) throw new RegistryError("invalid", `Refused ${what} carrying credentials in its URL: ${displayUrl(url)}`);
    if (!secureEnough(url, this.allowInsecureLocalhost)) throw new RegistryError("invalid", `Refused ${what} that is not https: ${displayUrl(url)}`);
    if (!this.allowedOrigins.has(url.origin)) throw new RegistryError("invalid", `Refused ${what} off the registry's origin: ${displayUrl(url)}`);
  }

  private get ca(): string[] {
    if (!this.caCache) this.caCache = this.caOption !== undefined ? [this.caOption].flat() : defaultCa(this.env);
    return this.caCache;
  }

  /** A package's abbreviated metadata (fetched once per client). */
  packument(name: string, signal?: AbortSignal): Promise<Packument> {
    let pending = this.packuments.get(name);
    if (!pending) {
      pending = this.fetchPackument(name, signal);
      this.packuments.set(name, pending);
      pending.catch(() => this.packuments.delete(name));
    }
    return pending;
  }

  private async fetchPackument(name: string, signal?: AbortSignal): Promise<Packument> {
    const url = new URL(name.replace("/", "%2f"), this.registry);
    const { body } = await this.fetchWithRetry(url, {
      accept: "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8",
      limit: MAX_PACKUMENT_BYTES,
      gzip: true,
      signal,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      throw new RegistryError("invalid", `The registry's metadata for ${name} is not JSON`);
    }
    const doc = parsed as Partial<Packument> | null;
    if (!doc || typeof doc !== "object" || doc.name !== name || !doc.versions || typeof doc.versions !== "object") {
      throw new RegistryError("invalid", `The registry's metadata for ${name} is malformed`);
    }
    return { name, "dist-tags": doc["dist-tags"] ?? {}, versions: doc.versions };
  }

  /**
   * A version's tarball, verified against its published integrity. Its URL must be on the
   * registry's own origin (a mirror rewrites them to itself), and so must every redirect (or on an
   * origin the caller allowed).
   */
  async tarball(manifest: RegistryManifest, signal?: AbortSignal): Promise<{ data: Buffer; integrity: string }> {
    expectedDigest(manifest.dist); // no integrity, no download
    let url: URL;
    try {
      url = new URL(manifest.dist.tarball);
    } catch {
      throw new RegistryError("invalid", `Invalid tarball URL for ${manifest.name}@${manifest.version}`);
    }
    // The URL as published is judged before anything rewrites it: credentials or a scheme that is
    // not https (loopback http only when allowed) refuse it, whatever host it names.
    if (url.username || url.password) {
      throw new RegistryError("invalid", `Tarball of ${manifest.name}@${manifest.version} carries credentials in its URL (${displayUrl(url)})`);
    }
    if (!secureEnough(url, this.allowInsecureLocalhost)) {
      throw new RegistryError("invalid", `Tarball of ${manifest.name}@${manifest.version} is not https (${displayUrl(url)})`);
    }
    // npm's replace-registry-host: a mirror that keeps npm's own https tarball URLs is read from itself.
    if (url.protocol === "https:" && url.hostname === "registry.npmjs.org" && url.port === "" && url.origin !== this.registry.origin) {
      url = new URL(`${url.pathname.replace(/^\/+/, "")}${url.search}`, this.registry);
    }
    if (url.origin !== this.registry.origin || url.username || url.password) {
      throw new RegistryError("invalid", `Tarball of ${manifest.name}@${manifest.version} is not on the registry (${displayUrl(url)})`);
    }
    const { body } = await this.fetchWithRetry(url, { accept: "application/octet-stream", limit: MAX_TARBALL_BYTES, gzip: false, signal });
    return { data: body, integrity: verifyIntegrity(body, manifest.dist) };
  }

  private async fetchWithRetry(url: URL, options: { accept: string; limit: number; gzip: boolean; signal?: AbortSignal }): Promise<FetchResult> {
    let last: unknown;
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      try {
        return await this.fetchFollowing(url, options);
      } catch (error) {
        last = error;
        if (!(error instanceof RegistryError) || !error.transient || attempt === this.attempts || options.signal?.aborted) throw error;
        try {
          await sleep(this.retryDelayMs * attempt, undefined, options.signal ? { signal: options.signal } : undefined);
        } catch {
          throw abortError(options.signal!, url.host);
        }
      }
    }
    throw last;
  }

  private async fetchFollowing(start: URL, options: { accept: string; limit: number; gzip: boolean; signal?: AbortSignal }): Promise<FetchResult> {
    let url = start;
    this.admit(url, "a request");
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await this.request(url, options);
      if (response.redirect !== undefined) {
        let next: URL;
        try {
          next = new URL(response.redirect, url);
        } catch {
          throw new RegistryError("invalid", `Refused an invalid redirect from ${displayUrl(url)}`);
        }
        this.admit(next, "a redirect");
        url = next;
        continue;
      }
      return { body: response.body!, url };
    }
    throw new RegistryError("http", `Too many redirects from ${displayUrl(start)}`);
  }

  private async connection(url: URL, signal?: AbortSignal): Promise<{ createConnection?: () => Socket; absolute: boolean }> {
    const proxy = proxyFor(url, this.env);
    if (!proxy) return { absolute: false };
    if (url.protocol === "http:") return { absolute: true };
    const port = Number(url.port || 443);
    const tunnel = await this.connectTunnel(proxy, url.hostname, port, signal);
    const secure = tls.connect({ socket: tunnel, servername: url.hostname.replace(/^\[|\]$/g, ""), ca: this.ca, ALPNProtocols: ["http/1.1"] });
    return { createConnection: () => secure, absolute: false };
  }

  private connectTunnel(proxy: URL, host: string, port: number, signal?: AbortSignal): Promise<Socket> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError(signal, proxy.host));
        return;
      }
      const authority = `${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}`;
      const transport = proxy.protocol === "https:" ? https : http;
      const request = transport.request({
        host: proxy.hostname.replace(/^\[|\]$/g, ""),
        port: Number(proxy.port || (proxy.protocol === "https:" ? 443 : 80)),
        method: "CONNECT",
        path: authority,
        headers: { host: authority, "user-agent": USER_AGENT, ...proxyAuthorization(proxy) },
        agent: false,
        ...(proxy.protocol === "https:" ? { ca: this.ca } : {}),
        timeout: this.idleTimeoutMs,
      });
      const onAbort = () => request.destroy(abortError(signal!, proxy.host));
      signal?.addEventListener("abort", onAbort, { once: true });
      const done = () => signal?.removeEventListener("abort", onAbort);
      request.once("connect", (response, socket) => {
        done();
        if (response.statusCode === 200) {
          resolve(socket);
          return;
        }
        socket.destroy();
        reject(new RegistryError(response.statusCode === 407 ? "http" : "network", `Proxy refused the tunnel to ${authority} (HTTP ${response.statusCode})`, response.statusCode));
      });
      request.once("timeout", () => request.destroy(new RegistryError("timeout", `Proxy ${proxy.host} did not answer in time`)));
      request.once("error", (error) => {
        done();
        reject(error instanceof RegistryError ? error : transportError(`Proxy ${proxy.host}`, error));
      });
      request.end();
    });
  }

  private async request(url: URL, options: { accept: string; limit: number; gzip: boolean; signal?: AbortSignal }): Promise<{ body?: Buffer; redirect?: string }> {
    if (options.signal?.aborted) throw abortError(options.signal, url.host);
    const route = await this.connection(url, options.signal);
    const proxy = route.absolute ? proxyFor(url, this.env) : undefined;
    const transport = proxy ? (proxy.protocol === "https:" ? https : http) : url.protocol === "https:" ? https : http;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error: unknown, value?: { body?: Buffer; redirect?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(overall);
        options.signal?.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve(value!);
      };
      const headers: Record<string, string> = {
        accept: options.accept,
        "accept-encoding": options.gzip ? "gzip" : "identity",
        "user-agent": USER_AGENT,
        ...(proxy ? proxyAuthorization(proxy) : {}),
      };
      const request = transport.request({
        ...(proxy
          ? { host: proxy.hostname, port: Number(proxy.port || (proxy.protocol === "https:" ? 443 : 80)), path: url.href, headers: { ...headers, host: url.host } }
          : { host: url.hostname.replace(/^\[|\]$/g, ""), port: url.port ? Number(url.port) : undefined, path: `${url.pathname}${url.search}`, headers }),
        method: "GET",
        // A tunnel's socket is used only without an agent (Node ignores createConnection when one
        // is set, `false` included); a direct request gets a fresh agent of its own.
        ...(route.createConnection ? { createConnection: route.createConnection } : { agent: false }),
        ...(proxy?.protocol === "https:" ? { ca: this.ca, servername: proxy.hostname } : {}),
        ...(!proxy && url.protocol === "https:" && !route.createConnection ? { ca: this.ca, servername: url.hostname } : {}),
        timeout: this.idleTimeoutMs,
      });
      const overall = setTimeout(() => request.destroy(new RegistryError("timeout", `Request to ${url.host} took longer than ${this.requestTimeoutMs} ms`)), this.requestTimeoutMs);
      const onAbort = () => request.destroy(abortError(options.signal!, url.host));
      options.signal?.addEventListener("abort", onAbort, { once: true });
      request.once("timeout", () => request.destroy(new RegistryError("timeout", `${url.host} stopped answering for ${this.idleTimeoutMs} ms`)));
      request.once("error", (error) => finish(transportError(url.host, error)));
      request.once("response", (response) => {
        const status = response.statusCode ?? 0;
        // A discarded body is destroyed, never drained: a streaming answer cannot outlive the timeouts.
        if (status >= 300 && status < 400 && response.headers.location) {
          response.destroy();
          finish(null, { redirect: response.headers.location });
          return;
        }
        if (status !== 200) {
          response.destroy();
          finish(new RegistryError("http", `${displayUrl(url)} answered HTTP ${status}`, status));
          return;
        }
        const declared = Number(response.headers["content-length"] ?? NaN);
        if (Number.isFinite(declared) && declared > options.limit) {
          response.destroy();
          finish(new RegistryError("too-large", `${displayUrl(url)} is larger than ${options.limit} bytes`));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        response.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > options.limit) {
            response.destroy();
            finish(new RegistryError("too-large", `${displayUrl(url)} is larger than ${options.limit} bytes`));
            return;
          }
          chunks.push(chunk);
        });
        response.once("error", (error) => finish(error instanceof RegistryError ? error : new RegistryError("network", `${url.host}: ${error.message}`, undefined, { cause: error })));
        response.once("aborted", () => finish(new RegistryError("network", `${url.host} closed the connection mid-response`)));
        response.once("end", () => {
          if (settled) return;
          if (!response.complete) {
            finish(new RegistryError("network", `${url.host} closed the connection mid-response`));
            return;
          }
          const body = Buffer.concat(chunks, total);
          const encoding = String(response.headers["content-encoding"] ?? "identity").toLowerCase();
          if (encoding === "gzip" || encoding === "x-gzip") {
            gunzipAsync(body, { maxOutputLength: options.limit }).then(
              (plain) => finish(null, { body: plain }),
              (error: Error) => finish(new RegistryError("invalid", `${displayUrl(url)}: bad gzip body (${error.message})`)),
            );
          } else if (encoding === "identity") finish(null, { body });
          else finish(new RegistryError("invalid", `${displayUrl(url)}: unsupported content-encoding ${encoding}`));
        });
      });
      request.end();
    });
  }
}
