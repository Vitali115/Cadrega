import { mkdtemp, readFile, readdir, lstat, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createServer as createNetServer, type AddressInfo, type Server as NetServer, type Socket as NetSocket } from "node:net";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { installPackage, pickVersion, platformAllows, resolveLock, resolveTree, validPackageName, INSTALL_RECEIPT, NpmInstallError } from "./npmInstaller";
import { RegistryClient, RegistryError, bypassesProxy, expectedDigest, proxyFor, resolveRegistry, verifyIntegrity, DEFAULT_REGISTRY, MAX_INTEGRITY_LENGTH, MAX_INTEGRITY_TOKENS } from "./npmRegistry";
import { parseRange, satisfies } from "./npmSemver";
import { extractTarball, packageJsonOf, readTar, safeEntryPath, writeTarEntries, UnsafeTarballError, type TarEntry } from "./npmTarball";
import { TEST_CERT, TestProxy, TestRegistry, makeTar, packageTarball, sri, tgz } from "./npmTestRegistry";

const DARWIN_ARM: { os: NodeJS.Platform; cpu: string } = { os: "darwin", cpu: "arm64" };
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-npm-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function registry(secure = false): Promise<TestRegistry> {
  const reg = await new TestRegistry(secure).start();
  cleanups.push(() => reg.stop());
  return reg;
}

function client(reg: TestRegistry, extra: Partial<ConstructorParameters<typeof RegistryClient>[0]> = {}): RegistryClient {
  return new RegistryClient({ registry: reg.url, env: {}, retryDelayMs: 1, idleTimeoutMs: 2_000, ...(reg.secure ? { ca: TEST_CERT } : { allowInsecureLocalhost: true }), ...extra });
}

/** Every entry below `dir`, with links, devices and `.bin` folders called out. */
async function census(dir: string): Promise<{ files: string[]; links: string[]; bins: string[] }> {
  const out = { files: [] as string[], links: [] as string[], bins: [] as string[] };
  const walk = async (at: string, rel: string) => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      const relative = rel ? `${rel}/${entry.name}` : entry.name;
      const info = await lstat(path);
      if (info.isSymbolicLink()) out.links.push(relative);
      else if (info.isDirectory()) {
        if (entry.name === ".bin") out.bins.push(relative);
        await walk(path, relative);
      } else out.files.push(relative);
    }
  };
  await walk(dir, "");
  return out;
}

describe("npm version ranges", () => {
  it.each([
    ["1.2.3", "^1.2.0", true],
    ["2.0.0", "^1.2.0", false],
    ["0.2.5", "^0.2.3", true],
    ["0.3.0", "^0.2.3", false],
    ["0.0.4", "^0.0.3", false],
    ["1.2.9", "~1.2.3", true],
    ["1.3.0", "~1.2.3", false],
    ["1.9.9", "1.x", true],
    ["1.5.0", "1.2 - 2.3.4", true],
    ["2.3.5", "1.2 - 2.3.4", false],
    ["5.0.1", "1.x || >=2.5.0 || 5.0.0 - 7.2.3", true],
    ["1.2.4-beta.1", "^1.2.3", false],
    ["1.2.3-beta.3", "^1.2.3-beta.2", true],
    ["1.2.4-beta.1", "^1.2.3-beta.2", false],
    ["3.0.0", "*", true],
    ["3.0.0-rc.1", "*", false],
    ["1.2.3", ">= 1.2.3 < 2", true],
    ["8.23.1", "^8.21.0", true],
  ])("%s satisfies %s: %s", (version, range, expected) => {
    expect(satisfies(version, range)).toBe(expected);
  });

  it("refuses specs that are not ranges", () => {
    for (const spec of ["git+https://github.com/a/b.git", "file:../x", "npm:other@1", "https://x/y.tgz", "github:a/b"]) {
      expect(() => parseRange(spec), spec).toThrow(/Unsupported/);
    }
  });
});

describe("tarballs: only regular files and folders, below the package folder", () => {
  it("unpacks files, strips the top folder, keeps the executable bit and drops setuid", async () => {
    const dir = await tempDir();
    const count = await extractTarball(
      tgz([
        { path: "package/", type: "5" },
        { path: "package/package.json", data: "{}" },
        { path: "package/bin/tool.mjs", data: "#!/usr/bin/env node\n", mode: 0o4755 },
        { path: "package/lib/deep/a.js", data: "a" },
      ]),
      dir,
    );
    expect(count).toBe(3);
    expect(await readFile(join(dir, "lib/deep/a.js"), "utf8")).toBe("a");
    expect((await stat(join(dir, "bin/tool.mjs"))).mode & 0o7777).toBe(0o755);
    expect((await stat(join(dir, "package.json"))).mode & 0o7777).toBe(0o644);
  });

  it("reads pax and GNU long names", async () => {
    const long = `package/${"d".repeat(120)}/${"f".repeat(80)}.js`;
    const entries = readTar(makeTar([{ path: long, data: "pax", pax: true }, { path: `${long}x`, data: "gnu", gnuLongName: true }]));
    expect(entries.map((e) => [e.path.length, e.data.toString()])).toEqual([
      [long.length - "package/".length, "pax"],
      [long.length + 1 - "package/".length, "gnu"],
    ]);
  });

  it("keeps the last copy of a path published twice", async () => {
    const dir = await tempDir();
    await extractTarball(tgz([{ path: "package/a.js", data: "first" }, { path: "package/a.js", data: "second" }]), dir);
    expect(await readFile(join(dir, "a.js"), "utf8")).toBe("second");
  });

  it.each([
    ["a path climbing out", { path: "package/../../evil.js", data: "x" }, /climbing/],
    ["an absolute path", { path: "/etc/evil", data: "x" }, /absolute/],
    ["a NUL byte (pax)", { path: "package/a\0b.js", data: "x", pax: true }, /NUL/],
    ["a backslash", { path: "package\\..\\evil.js", data: "x" }, /backslash/],
    ["a symbolic link", { path: "package/link", type: "2", linkname: "/etc/passwd" }, /symbolic link/],
    ["a hard link", { path: "package/hard", type: "1", linkname: "package/package.json" }, /hard link/],
    ["a character device", { path: "package/dev", type: "3" }, /device/],
    ["a block device", { path: "package/blk", type: "4" }, /device/],
    ["a FIFO", { path: "package/fifo", type: "6" }, /FIFO/],
    ["an unknown entry type", { path: "package/odd", type: "S" }, /unknown type/],
    ["a corrupt header", { path: "package/a.js", data: "x", badChecksum: true }, /checksum/],
  ])("refuses %s, writing nothing", async (_label, entry, message) => {
    const dir = await tempDir();
    const target = join(dir, "out");
    await expect(extractTarball(tgz([{ path: "package/ok.js", data: "ok" }, entry]), target)).rejects.toThrow(message);
    await expect(readdir(target)).rejects.toThrow(/ENOENT/);
    await expect(stat(join(dir, "evil.js"))).rejects.toThrow(/ENOENT/);
  });

  it("refuses a gzip bomb past its limit and a body that is not gzip", async () => {
    const dir = await tempDir();
    const big = tgz([{ path: "package/zeros.bin", data: Buffer.alloc(4 * 1024 * 1024) }]);
    await expect(extractTarball(big, dir, { maxUnpackedBytes: 1024 * 1024, maxEntries: 10 })).rejects.toThrow(/unpacks past/);
    await expect(extractTarball(Buffer.from("not gzip"), dir)).rejects.toBeInstanceOf(UnsafeTarballError);
    const many = tgz(Array.from({ length: 12 }, (_, i) => ({ path: `package/f${i}.js`, data: "x" })));
    await expect(extractTarball(many, dir, { maxUnpackedBytes: 1 << 20, maxEntries: 10 })).rejects.toThrow(/more than 10 entries/);
  });

  it("reads an old-style folder entry (a regular entry named with a trailing slash) as a folder", async () => {
    const dir = await tempDir();
    await extractTarball(tgz([{ path: "package/lib/", data: "" }, { path: "package/lib/x.js", data: "x" }]), dir);
    expect(await readFile(join(dir, "lib/x.js"), "utf8")).toBe("x");
  });

  it("refuses a truncated tarball", () => {
    const tar = makeTar([{ path: "package/a.js", data: "x".repeat(2000) }]);
    expect(() => readTar(tar.subarray(0, 1024))).toThrow(/Truncated/);
  });

  it("paths: the top folder alone is skipped, the rest kept as posix", () => {
    expect(safeEntryPath("package/")).toBeNull();
    expect(safeEntryPath("package/./lib//a.js")).toBe("lib/a.js");
    expect(safeEntryPath("other-top/lib/a.js")).toBe("lib/a.js");
  });
});

describe("the registry's road", () => {
  it("verifies the strongest digest and refuses a tarball that does not match", () => {
    const data = Buffer.from("tarball");
    expect(verifyIntegrity(data, { tarball: "t", integrity: sri(data) })).toBe(sri(data));
    expect(verifyIntegrity(data, { tarball: "t", integrity: `${sri(data, "sha1")} ${sri(data)}` })).toBe(sri(data));
    // Two digests of the strongest algorithm: either may match (ssri).
    expect(verifyIntegrity(data, { tarball: "t", integrity: `${sri(Buffer.from("x"))} ${sri(data)}` })).toBe(sri(data));
    expect(verifyIntegrity(data, { tarball: "t", shasum: createHash("sha1").update(data).digest("hex") })).toMatch(/^sha1-/);
    expect(() => verifyIntegrity(Buffer.from("other"), { tarball: "t", integrity: sri(data) })).toThrow(RegistryError);
    // A weaker digest that matches does not excuse a stronger one that does not.
    expect(() => verifyIntegrity(data, { tarball: "t", integrity: `${sri(data, "sha1")} ${sri(Buffer.from("x"))}` })).toThrow(/Integrity check failed/);
    expect(() => verifyIntegrity(data, { tarball: "t" })).toThrow(/No integrity/);
    expect(() => verifyIntegrity(data, { tarball: "t", integrity: "md5-AAAA" })).toThrow(/No integrity/);
  });

  it("registry URL: https, or loopback http only when a test allows it; the person's npm_config_registry when https", () => {
    expect(resolveRegistry({}).href).toBe(DEFAULT_REGISTRY);
    expect(resolveRegistry({ env: { npm_config_registry: "https://mirror.example/npm" } }).href).toBe("https://mirror.example/npm/");
    expect(resolveRegistry({ env: { npm_config_registry: "http://mirror.example/" } }).href).toBe(DEFAULT_REGISTRY);
    expect(resolveRegistry({ registry: "http://127.0.0.1:4873", allowInsecureLocalhost: true }).href).toBe("http://127.0.0.1:4873/");
    expect(resolveRegistry({ registry: "http://[::1]:4873", allowInsecureLocalhost: true }).href).toBe("http://[::1]:4873/");
    expect(() => resolveRegistry({ registry: "http://mirror.example/", allowInsecureLocalhost: true })).toThrow(/Unsupported registry/);
    expect(() => resolveRegistry({ registry: "https://me:s3cret@mirror.example/" })).toThrow(/Unsupported registry/);
    expect(() => resolveRegistry({ registry: "https://me:s3cret@mirror.example/" })).not.toThrow(/s3cret/);
  });

  it("refuses plain-http loopback without allowInsecureLocalhost (the default)", async () => {
    const reg = await registry();
    reg.publish("a", "1.0.0");
    expect(() => resolveRegistry({ registry: "http://127.0.0.1:4873" })).toThrow(/Unsupported registry/);
    expect(() => resolveRegistry({ registry: "http://localhost:4873", allowInsecureLocalhost: false })).toThrow(/Unsupported registry/);
    expect(() => new RegistryClient({ registry: reg.url, env: {} })).toThrow(RegistryError);
    // From the person's environment it is not an error, but never taken: npm's registry instead.
    expect(new RegistryClient({ env: { npm_config_registry: reg.url } }).registry.href).toBe(DEFAULT_REGISTRY);
    expect(reg.requests).toEqual([]);
  });

  it("proxy: the person's variables, NO_PROXY honoured", () => {
    const target = new URL("https://registry.npmjs.org/x");
    expect(proxyFor(target, {})).toBeUndefined();
    expect(proxyFor(target, { HTTPS_PROXY: "http://proxy:3128" })?.host).toBe("proxy:3128");
    expect(proxyFor(target, { https_proxy: "proxy.lan:8080" })?.href).toBe("http://proxy.lan:8080/");
    expect(proxyFor(target, { HTTP_PROXY: "http://p:1" })?.host).toBe("p:1");
    expect(proxyFor(target, { HTTPS_PROXY: "socks5://p:1" })).toBeUndefined();
    expect(proxyFor(new URL("http://127.0.0.1:9/x"), { HTTPS_PROXY: "http://p:1" })).toBeUndefined();
    expect(bypassesProxy("registry.npmjs.org", 443, "npmjs.org")).toBe(true);
    expect(bypassesProxy("registry.npmjs.org", 443, ".npmjs.org")).toBe(true);
    expect(bypassesProxy("registry.npmjs.org", 443, "*.npmjs.org")).toBe(true);
    expect(bypassesProxy("registry.npmjs.org", 443, "other.org, *")).toBe(true);
    expect(bypassesProxy("registry.npmjs.org", 443, "registry.npmjs.org:8443")).toBe(false);
    expect(bypassesProxy("registry.npmjs.org", 443, "registry.npmjs.org:443")).toBe(true);
    expect(bypassesProxy("notnpmjs.org", 443, "npmjs.org")).toBe(false);
    expect(bypassesProxy("::1", 443, "[::1]")).toBe(true);
    expect(bypassesProxy("[::1]", 8080, "[::1]:8080")).toBe(true);
    expect(bypassesProxy("[::1]", 443, "[::1]:8080")).toBe(false);
    expect(bypassesProxy("::1", 443, "::1")).toBe(true);
  });

  it("reads gzipped metadata and retries a transient failure", async () => {
    const reg = await registry();
    reg.gzipMetadata = true;
    reg.publish("a", "1.0.0");
    reg.fail("/a", 503, 2);
    const doc = await client(reg).packument("a");
    expect(Object.keys(doc.versions)).toEqual(["1.0.0"]);
    expect(reg.requests.filter((r) => r === "/a")).toHaveLength(3);
  });

  it("does not retry a 404 and says the status", async () => {
    const reg = await registry();
    const error = await client(reg).packument("missing").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RegistryError);
    expect(error).toMatchObject({ code: "http", status: 404 });
    expect(reg.requests).toEqual(["/missing"]);
  });

  it("gives up on a registry that stops answering", async () => {
    const reg = await registry();
    reg.hang("/slow");
    const started = Date.now();
    const error = await client(reg, { idleTimeoutMs: 150, attempts: 2 }).packument("slow").catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "timeout" });
    expect(reg.requests).toEqual(["/slow", "/slow"]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("refuses a tarball that is not on the registry's origin", async () => {
    const reg = await registry();
    reg.publish("a", "1.0.0", { tarballUrl: "https://evil.example/a-1.0.0.tgz" });
    const doc = await client(reg).packument("a");
    await expect(client(reg).tarball(doc.versions["1.0.0"]!)).rejects.toThrow(/not on the registry/);
  });

  it("reaches an https registry through the person's proxy (CONNECT), with its credentials; NO_PROXY goes direct", async () => {
    const reg = await registry(true);
    reg.publish("a", "1.0.0");
    const proxy = await new TestProxy().start();
    cleanups.push(() => proxy.stop());
    const proxyUrl = new URL(proxy.url);
    proxyUrl.username = "me";
    proxyUrl.password = "s3cret";
    const viaProxy = client(reg, { env: { HTTPS_PROXY: proxyUrl.href } });
    const doc = await viaProxy.packument("a");
    const { integrity } = await viaProxy.tarball(doc.versions["1.0.0"]!);
    expect(integrity).toMatch(/^sha512-/);
    const port = new URL(reg.url).port;
    expect(proxy.seen.map((s) => [s.method, s.target])).toEqual([
      ["CONNECT", `localhost:${port}`],
      ["CONNECT", `localhost:${port}`],
    ]);
    expect(proxy.seen[0]!.auth).toBe(`Basic ${Buffer.from("me:s3cret").toString("base64")}`);

    await client(reg, { env: { HTTPS_PROXY: proxy.url, NO_PROXY: "localhost" } }).packument("a");
    expect(proxy.seen).toHaveLength(2);
  });

  it("an http (loopback) registry through an http proxy uses absolute-form requests", async () => {
    const reg = await registry();
    reg.publish("a", "1.0.0");
    const proxy = await new TestProxy().start();
    cleanups.push(() => proxy.stop());
    await client(reg, { env: { HTTP_PROXY: proxy.url } }).packument("a");
    expect(proxy.seen).toEqual([{ method: "GET", target: `${reg.origin}/a`, auth: undefined }]);
  });

  it("refuses an https registry whose certificate is not trusted, as a certificate problem, without retrying", async () => {
    const reg = await registry(true);
    reg.publish("a", "1.0.0");
    const error = await new RegistryClient({ registry: reg.url, env: {}, attempts: 3, retryDelayMs: 1 }).packument("a").catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "tls" });
    expect((error as RegistryError).transient).toBe(false);
    expect(reg.requests).toEqual([]); // the handshake failed before any request
  });

  it("a cancellation reaches a request waiting on a proxy that never answers, and the pause before a retry", async () => {
    const held = new Set<NetSocket>();
    const silent = await new Promise<NetServer>((resolve) => {
      const server = createNetServer((socket) => held.add(socket)); // accepts, never answers
      server.listen(0, "127.0.0.1", () => resolve(server));
    });
    cleanups.push(() => {
      for (const socket of held) socket.destroy();
      return new Promise((resolve) => silent.close(resolve));
    });
    const port = (silent.address() as AddressInfo).port;
    const viaSilent = new RegistryClient({ registry: "https://registry.example/", env: { HTTPS_PROXY: `http://127.0.0.1:${port}` }, idleTimeoutMs: 30_000, attempts: 1 });
    const started = Date.now();
    const error = await viaSilent.packument("a", AbortSignal.timeout(150)).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "timeout" });
    expect(Date.now() - started).toBeLessThan(2_000);

    const reg = await registry();
    reg.fail("/b", 503);
    const pausing = client(reg, { attempts: 5, retryDelayMs: 10_000 });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);
    const t0 = Date.now();
    const cancelled = await pausing.packument("b", controller.signal).catch((e: unknown) => e);
    expect(cancelled).toMatchObject({ code: "aborted" });
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it("a mirror that keeps npm's tarball URLs is read from itself (npm's replace-registry-host)", async () => {
    const reg = await registry();
    reg.publish("a", "1.0.0", { tarballUrl: "https://registry.npmjs.org/a/-/a-1.0.0.tgz" });
    const doc = await client(reg).packument("a");
    await expect(client(reg).tarball(doc.versions["1.0.0"]!)).rejects.toMatchObject({ code: "http", status: 404 });
    expect(reg.requests).toContain("/a/-/a-1.0.0.tgz");
  });
});

describe("resolving and placing the tree", () => {
  it("picks versions as npm does: latest if it fits, else the highest, deprecated last", () => {
    const m = (version: string, deprecated?: string) => ({ name: "p", version, dist: { tarball: "t" }, ...(deprecated ? { deprecated } : {}) });
    const doc = { name: "p", "dist-tags": { latest: "1.2.0", next: "2.0.0-rc.1" }, versions: { "1.0.0": m("1.0.0"), "1.2.0": m("1.2.0"), "1.3.0": m("1.3.0", "broken"), "2.0.0-rc.1": m("2.0.0-rc.1") } };
    expect(pickVersion(doc, "^1.0.0")?.version).toBe("1.2.0");
    expect(pickVersion(doc, ">=1.2.1 <2")?.version).toBe("1.3.0");
    expect(pickVersion(doc, "~1.0.0")?.version).toBe("1.0.0");
    expect(pickVersion(doc, "next")?.version).toBe("2.0.0-rc.1");
    expect(pickVersion(doc, "^3")).toBeUndefined();
    // npm-pick-manifest: the `latest` tag wins whenever it satisfies, even when newer versions exist.
    expect(pickVersion({ ...doc, "dist-tags": { latest: "1.0.0" } }, "^1.0.0")?.version).toBe("1.0.0");
  });

  it("platform filters read os/cpu/libc as npm does", () => {
    expect(platformAllows({ os: ["darwin"], cpu: ["arm64"] }, DARWIN_ARM)).toBe(true);
    expect(platformAllows({ os: ["darwin"], cpu: ["x64"] }, DARWIN_ARM)).toBe(false);
    expect(platformAllows({ os: ["!win32"] }, DARWIN_ARM)).toBe(true);
    expect(platformAllows({ os: ["!darwin"] }, DARWIN_ARM)).toBe(false);
    expect(platformAllows({ os: ["linux"], libc: ["glibc"] }, DARWIN_ARM)).toBe(false);
    expect(platformAllows({ libc: ["musl"] }, { os: "linux", cpu: "x64", libc: "musl" })).toBe(true);
    expect(platformAllows({ libc: ["musl"] }, { os: "linux", cpu: "x64", libc: "glibc" })).toBe(false);
  });

  it("package names: only npm's shape becomes a folder", () => {
    for (const ok of ["ws", "@fastify/busboy", "node-datachannel", "a.b_c~d"]) expect(validPackageName(ok), ok).toBe(true);
    for (const bad of ["../evil", "@scope/../x", "a/b", "/abs", "UPPER", "", "@s/", "node_modules", ".hidden", "a\\b"]) expect(validPackageName(bad), bad).toBe(false);
  });

  it("installs a tree with transitive, shared and conflicting versions the way Node resolves them", async () => {
    const reg = await registry();
    reg.publish("shared", "1.0.0");
    reg.publish("shared", "1.4.0");
    reg.publish("shared", "2.1.0");
    reg.publish("leaf", "3.0.0");
    reg.publish("mid", "1.0.0", { dependencies: { shared: "^2.0.0", leaf: "^3.0.0" } });
    reg.publish("other", "1.0.0", { dependencies: { shared: "^1.0.0" } });
    reg.publish("tool", "1.0.0", { dependencies: { shared: "^1.2.0", mid: "1.0.0", other: "^1" }, bin: { tool: "bin/tool.mjs" }, files: { "bin/tool.mjs": "export {};\n" } });
    const target = await tempDir();
    const receipt = await installPackage({ client: client(reg), name: "tool", version: "1.0.0", target, platform: DARWIN_ARM });

    expect(receipt.packages.map((p) => `${p.path}@${p.version}`).sort()).toEqual([
      "node_modules/leaf@3.0.0",
      "node_modules/mid/node_modules/shared@2.1.0",
      "node_modules/mid@1.0.0",
      "node_modules/other@1.0.0",
      "node_modules/shared@1.4.0",
      "node_modules/tool@1.0.0",
    ]);
    expect(receipt.packages.every((p) => /^sha512-/.test(p.integrity))).toBe(true);
    expect(JSON.parse(await readFile(join(target, INSTALL_RECEIPT), "utf8"))).toEqual(receipt);
    expect(await readFile(join(target, "node_modules/mid/node_modules/shared/index.js"), "utf8")).toContain("shared@2.1.0");
    expect(await readFile(join(target, "node_modules/shared/index.js"), "utf8")).toContain("shared@1.4.0");
    const tree = await census(target);
    expect(tree.links).toEqual([]);
    expect(tree.bins).toEqual([]); // a package's `bin` never becomes a .bin link
    expect(tree.files).toContain("node_modules/tool/bin/tool.mjs");
  });

  it("optional dependencies: this Mac's taken, the others skipped; optional peers skipped, required peers installed; bundled ones not fetched", async () => {
    const reg = await registry();
    reg.publish("native-darwin-arm64", "1.0.0", { os: ["darwin"], cpu: ["arm64"] });
    reg.publish("native-darwin-x64", "1.0.0", { os: ["darwin"], cpu: ["x64"] });
    reg.publish("native-linux-musl", "1.0.0", { os: ["linux"], cpu: ["arm64"], libc: ["musl"] });
    reg.publish("peer-needed", "1.0.0");
    reg.publish("peer-optional", "1.0.0");
    reg.publish("native", "1.0.0", {
      optionalDependencies: { "native-darwin-arm64": "1.0.0", "native-darwin-x64": "1.0.0", "native-linux-musl": "1.0.0" },
      peerDependencies: { "peer-needed": "^1", "peer-optional": "^1" },
      peerDependenciesMeta: { "peer-optional": { optional: true } },
      bundleDependencies: ["inside"],
      dependencies: { inside: "^1" },
      extraEntries: [{ path: "package/node_modules/inside/package.json", data: '{"name":"inside","version":"1.0.0"}' }],
    });
    const target = await tempDir();
    const receipt = await installPackage({ client: client(reg), name: "native", version: "1.0.0", target, platform: DARWIN_ARM });
    expect(receipt.packages.map((p) => p.name).sort()).toEqual(["native", "native-darwin-arm64", "peer-needed"]);
    expect(reg.requests).not.toContain("/inside");
    expect(await readFile(join(target, "node_modules/native/node_modules/inside/package.json"), "utf8")).toContain('"inside"');
  });

  it("a required dependency made for another platform fails clearly", async () => {
    const reg = await registry();
    reg.publish("linux-only", "1.0.0", { os: ["linux"] });
    reg.publish("app", "1.0.0", { dependencies: { "linux-only": "1.0.0" } });
    const error = await resolveTree({ client: client(reg), name: "app", version: "1.0.0", platform: DARWIN_ARM }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NpmInstallError);
    expect(error).toMatchObject({ code: "platform" });
  });

  it("never runs lifecycle scripts, and says which it skipped", async () => {
    const reg = await registry();
    const marker = join(await tempDir(), "ran");
    reg.publish("scripted", "1.0.0", { scripts: { postinstall: `node -e "require('fs').writeFileSync('${marker}','x')"`, preinstall: "exit 1" } });
    const target = await tempDir();
    const warnings: string[] = [];
    const receipt = await installPackage({ client: client(reg), name: "scripted", version: "1.0.0", target, platform: DARWIN_ARM, log: (_l, m) => warnings.push(m) });
    expect(receipt.packages[0]).toMatchObject({ name: "scripted", installScriptSkipped: true });
    expect(warnings).toEqual([expect.stringMatching(/scripted@1\.0\.0 declares install scripts: not run/)]);
    await expect(stat(marker)).rejects.toThrow(/ENOENT/);
  });

  it("refuses the whole install when one tarball does not match its integrity", async () => {
    const reg = await registry();
    reg.publish("dep", "1.0.0", { integrity: sri(Buffer.from("something else")) });
    reg.publish("app", "1.0.0", { dependencies: { dep: "1.0.0" } });
    const target = await tempDir();
    const error = await installPackage({ client: client(reg), name: "app", version: "1.0.0", target, platform: DARWIN_ARM }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "integrity" });
    await expect(stat(join(target, "node_modules/dep"))).rejects.toThrow(/ENOENT/);
    await expect(stat(join(target, INSTALL_RECEIPT))).rejects.toThrow(/ENOENT/);
  });

  it("refuses a package without published integrity", async () => {
    const reg = await registry();
    reg.publish("app", "1.0.0", { integrity: null, shasum: "nothex" });
    const error = await installPackage({ client: client(reg), name: "app", version: "1.0.0", target: await tempDir(), platform: DARWIN_ARM }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "integrity" });
  });

  it("refuses a tarball holding a link or a climbing path, even with valid integrity", async () => {
    const reg = await registry();
    reg.publish("linky", "1.0.0", { extraEntries: [{ path: "package/escape", type: "2", linkname: "../../../../etc" }] });
    reg.publish("climby", "1.0.0", { extraEntries: [{ path: "package/../../climbed.js", data: "x" }] });
    for (const name of ["linky", "climby"]) {
      const target = await tempDir();
      const error = await installPackage({ client: client(reg), name, version: "1.0.0", target, platform: DARWIN_ARM }).catch((e: unknown) => e);
      expect(error, name).toBeInstanceOf(UnsafeTarballError);
      expect((await census(target)).links).toEqual([]);
    }
  });

  it("refuses dependency specs and names it cannot honour safely", async () => {
    const reg = await registry();
    reg.publish("gitdep", "1.0.0", { dependencies: { other: "git+https://example.com/x.git" } });
    reg.publish("other", "1.0.0");
    reg.publish("badname", "1.0.0", { dependencies: { "../../evil": "1.0.0" } });
    await expect(resolveTree({ client: client(reg), name: "gitdep", version: "1.0.0", platform: DARWIN_ARM })).rejects.toThrow(/does not support/);
    await expect(resolveTree({ client: client(reg), name: "badname", version: "1.0.0", platform: DARWIN_ARM })).rejects.toThrow(/invalid package name/);
    await expect(resolveTree({ client: client(reg), name: "other", version: "^1", platform: DARWIN_ARM })).rejects.toThrow(/exact version/);
    await expect(resolveTree({ client: client(reg), name: "other", version: "9.9.9", platform: DARWIN_ARM })).rejects.toThrow(/not on the registry/);
  });

  it("the lock: only locked versions, their digests checked against the registry's, the rest refused", async () => {
    const reg = await registry();
    reg.publish("dep", "1.0.0");
    reg.publish("native-darwin-arm64", "1.0.0", { os: ["darwin"], cpu: ["arm64"] });
    reg.publish("native-linux", "1.0.0", { os: ["linux"] });
    reg.publish("app", "1.0.0", { dependencies: { dep: "^1.0.0" }, optionalDependencies: { "native-darwin-arm64": "1.0.0", "native-linux": "1.0.0" } });
    const lock = await resolveLock({ client: client(reg), name: "app", version: "1.0.0", platforms: [DARWIN_ARM, { os: "darwin", cpu: "x64" }] });
    expect(Object.keys(lock)).toEqual(["app@1.0.0", "dep@1.0.0", "native-darwin-arm64@1.0.0"]);
    expect(Object.values(lock).every((v) => v.integrity.startsWith("sha512-"))).toBe(true);
    // Each package's edges, from its own package.json.
    expect(lock["app@1.0.0"]).toMatchObject({ dependencies: { dep: "^1.0.0" }, optionalDependencies: { "native-darwin-arm64": "1.0.0", "native-linux": "1.0.0" } });
    expect(lock["native-darwin-arm64@1.0.0"]).toMatchObject({ os: ["darwin"], cpu: ["arm64"] });

    // A newer dep satisfies ^1.0.0 and is the latest: the lock keeps 1.0.0; the linux-only optional
    // package (not in the lock) is not even looked up.
    reg.publish("dep", "1.9.0");
    reg.requests.length = 0;
    const target = await tempDir();
    const receipt = await installPackage({ client: client(reg), name: "app", version: "1.0.0", target, platform: DARWIN_ARM, lock });
    expect(receipt.packages.map((p) => `${p.name}@${p.version}`).sort()).toEqual(["app@1.0.0", "dep@1.0.0", "native-darwin-arm64@1.0.0"]);
    expect(receipt.packages.find((p) => p.name === "dep")!.integrity).toBe(lock["dep@1.0.0"]!.integrity);
    expect(reg.requests).not.toContain("/native-linux");

    // A required dependency the lock lacks, or a locked version that no longer satisfies: refused.
    const { "dep@1.0.0": _dep, ...withoutDep } = lock;
    await expect(resolveTree({ client: client(reg), name: "app", version: "1.0.0", platform: DARWIN_ARM, lock: withoutDep })).rejects.toMatchObject({ code: "locked" });
    await expect(resolveTree({ client: client(reg), name: "app", version: "1.0.0", platform: DARWIN_ARM, lock: { ...withoutDep, "dep@0.9.0": lock["dep@1.0.0"]! } })).rejects.toThrow(/No locked version of dep/);
    await expect(resolveTree({ client: client(reg), name: "dep", version: "1.9.0", platform: DARWIN_ARM, lock })).rejects.toMatchObject({ code: "locked" });
    // The registry now publishes another digest for a locked version: refused before any download.
    await expect(resolveTree({ client: client(reg), name: "app", version: "1.0.0", platform: DARWIN_ARM, lock: { ...lock, "dep@1.0.0": { integrity: sri(Buffer.from("other")) } } })).rejects.toMatchObject({ code: "integrity" });
  });

  it("a lock never pins a package published with SHA-1 alone", async () => {
    const reg = await registry();
    reg.publish("old", "1.0.0", { integrity: null });
    await expect(resolveLock({ client: client(reg), name: "old", version: "1.0.0", platforms: [DARWIN_ARM] })).rejects.toThrow(/only sha1: not lockable/);
  });

  it("an HTTP failure on a tarball stops the install with the registry's code", async () => {
    const reg = await registry();
    reg.publish("app", "1.0.0");
    reg.fail("/tarballs/", 403);
    const error = await installPackage({ client: client(reg), name: "app", version: "1.0.0", target: await tempDir(), platform: DARWIN_ARM }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "http", status: 403 });
  });

  it("the tarball helper writes what a registry serves (sanity)", () => {
    const tar = packageTarball({ name: "x", version: "1.0.0" }, { "index.js": "x" });
    expect(readTar(gunzipSync(tar)).map((e) => e.path)).toEqual(["package.json", "index.js"]);
  });
});

describe("hardening of the registry's road (review of db6c94c06)", () => {
  it("follows a redirect on the registry's own origin", async () => {
    const reg = await registry();
    reg.publish("a", "1.0.0");
    reg.redirect("/moved", `${reg.origin}/a`);
    const doc = await client(reg).packument("moved").catch((e: unknown) => e);
    // The document answers for "a", not "moved": refused as malformed, but only after the hop was followed.
    expect(doc).toMatchObject({ code: "invalid" });
    expect(reg.requests).toEqual(["/moved", "/a"]);
  });

  it("refuses a redirect to another https origin, and to another loopback origin unless allowed", async () => {
    const reg = await registry();
    reg.publish("a", "1.0.0");
    reg.redirect("/a", "https://evil.example/a");
    await expect(client(reg).packument("a")).rejects.toThrow(/Refused a redirect off the registry's origin: https:\/\/evil\.example\/a/);
    expect(reg.requests).toEqual(["/a"]); // one request, never retried

    const other = await registry();
    other.publish("b", "1.0.0");
    const reg2 = await registry();
    reg2.redirect("/b", `${other.origin}/b`);
    await expect(client(reg2).packument("b")).rejects.toMatchObject({ code: "invalid" });
    expect(other.requests).toEqual([]);
    // Named by the caller: allowed.
    const doc = await client(reg2, { allowedOrigins: [other.origin] }).packument("b");
    expect(Object.keys(doc.versions)).toEqual(["1.0.0"]);
    expect(other.requests).toEqual(["/b"]);
  });

  it("refuses a redirect from https to http, even on loopback and with allowInsecureLocalhost", async () => {
    const reg = await registry(true);
    reg.publish("a", "1.0.0");
    const port = new URL(reg.url).port;
    reg.redirect("/a", `http://localhost:${port}/plain`);
    await expect(client(reg).packument("a")).rejects.toThrow(/Refused a redirect that is not https: http:\/\/localhost:\d+\/plain/);
    await expect(client(reg, { allowInsecureLocalhost: true }).packument("a")).rejects.toThrow(/off the registry's origin|not https/);
    expect(reg.requests.filter((r) => r === "/plain")).toEqual([]);
    const plain = await registry();
    plain.redirect("/a", "http://registry.npmjs.org/a");
    await expect(client(plain).packument("a")).rejects.toThrow(/not https/);
  });

  it("refuses URLs carrying credentials: a redirect's, a tarball's, an allowed origin's; the password never in the message", async () => {
    const reg = await registry();
    reg.publish("a", "1.0.0");
    reg.redirect("/a", `http://me:s3cret@127.0.0.1:${new URL(reg.url).port}/a`);
    const error = (await client(reg).packument("a").catch((e: unknown) => e)) as Error;
    expect(error).toMatchObject({ code: "invalid" });
    expect(error.message).toMatch(/carrying credentials/);
    expect(error.message).not.toMatch(/s3cret|me:/);

    const manifest = { name: "a", version: "1.0.0", dist: { tarball: `http://me:s3cret@127.0.0.1:${new URL(reg.url).port}/tarballs/a-1.0.0.tgz`, integrity: sri(Buffer.from("x")) } };
    const tarballError = (await client(reg).tarball(manifest).catch((e: unknown) => e)) as Error;
    expect(tarballError).toMatchObject({ code: "invalid" });
    expect(tarballError.message).not.toMatch(/s3cret/);
    expect(() => client(reg, { allowedOrigins: ["https://me:pw@cdn.example"] })).toThrow(/Unsupported allowed origin/);
    expect(() => client(reg, { allowedOrigins: ["http://cdn.example"] })).toThrow(/Unsupported allowed origin/);
    expect(reg.requests.filter((r) => r.startsWith("/tarballs/"))).toEqual([]);
  });

  it("judges a tarball URL as published before npm's host rewrite: plain http or credentials on registry.npmjs.org are refused, never rewritten", async () => {
    const reg = await registry();
    reg.publish("a", "1.0.0");
    const doc = await client(reg).packument("a");
    const real = doc.versions["1.0.0"]!;
    const as = (tarball: string) => ({ ...real, dist: { ...real.dist, tarball } });

    const plain = (await client(reg).tarball(as("http://registry.npmjs.org/a/-/a-1.0.0.tgz")).catch((e: unknown) => e)) as Error;
    expect(plain).toBeInstanceOf(RegistryError);
    expect(plain).toMatchObject({ code: "invalid" });
    expect(plain.message).toMatch(/is not https \(http:\/\/registry\.npmjs\.org\/a\/-\/a-1\.0\.0\.tgz\)/);

    const withCredentials = (await client(reg).tarball(as("https://user:s3cret@registry.npmjs.org/a/-/a-1.0.0.tgz")).catch((e: unknown) => e)) as Error;
    expect(withCredentials).toBeInstanceOf(RegistryError);
    expect(withCredentials).toMatchObject({ code: "invalid" });
    expect(withCredentials.message).toMatch(/carries credentials/);
    expect(withCredentials.message).not.toMatch(/s3cret|user:/);

    const onlyUser = (await client(reg).tarball(as("https://token@registry.npmjs.org/a/-/a-1.0.0.tgz")).catch((e: unknown) => e)) as Error;
    expect(onlyUser).toMatchObject({ code: "invalid" });
    expect(onlyUser.message).toMatch(/carries credentials/);

    // npm's host on another port is not npm's registry: not rewritten, refused as off the registry.
    await expect(client(reg).tarball(as("https://registry.npmjs.org:8443/a/-/a-1.0.0.tgz"))).rejects.toThrow(/not on the registry/);

    // None of them reached the mirror under the rewritten path.
    expect(reg.requests.filter((r) => r.includes("a-1.0.0.tgz"))).toEqual([]);
    // The genuine https form is still rewritten to the mirror (npm's replace-registry-host).
    await expect(client(reg).tarball(as("https://registry.npmjs.org/a/-/a-1.0.0.tgz"))).rejects.toMatchObject({ code: "http", status: 404 });
    expect(reg.requests).toContain("/a/-/a-1.0.0.tgz");
  });

  it("errors name a URL by origin and path alone: no query token, no credentials", async () => {
    const reg = await registry();
    reg.publish("a", "1.0.0");
    const doc = await client(reg).packument("a");
    const real = doc.versions["1.0.0"]!;
    const withToken = { ...real, dist: { ...real.dist, tarball: `${reg.origin}/missing/a.tgz?token=SECRET-TOKEN` } };
    const notFound = (await client(reg).tarball(withToken).catch((e: unknown) => e)) as Error;
    expect(notFound).toMatchObject({ code: "http", status: 404 });
    expect(notFound.message).toContain(`${reg.origin}/missing/a.tgz answered HTTP 404`);
    expect(notFound.message).not.toContain("SECRET-TOKEN");

    const badDigest = { ...real, dist: { ...real.dist, tarball: `${real.dist.tarball}?token=SECRET-TOKEN`, integrity: sri(Buffer.from("other")) } };
    const mismatch = (await client(reg).tarball(badDigest).catch((e: unknown) => e)) as Error;
    expect(mismatch).toMatchObject({ code: "integrity" });
    expect(mismatch.message).not.toContain("SECRET-TOKEN");
    expect(() => expectedDigest({ tarball: "https://u:p@x.example/t.tgz?token=SECRET-TOKEN" })).toThrow(/^No integrity published for https:\/\/x\.example\/t\.tgz$/);
  });

  it("destroys a redirect's and a failure's body instead of draining it: a streaming answer does not outlive the request", async () => {
    const reg = await registry();
    reg.publish("a", "1.0.0");
    reg.redirect("/r", `${reg.origin}/a`, { stream: true });
    reg.failStreaming("/broken", 500);
    await client(reg).packument("r").catch(() => undefined);
    await expect(client(reg, { attempts: 1 }).packument("broken")).rejects.toMatchObject({ code: "http", status: 500 });
    const deadline = Date.now() + 2_000;
    while (reg.openStreams > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reg.openStreams).toBe(0);
  });

  it("bounds the integrity field: too long or too many tokens fails cleanly, sixteen is fine", () => {
    const data = Buffer.from("tarball");
    const good = sri(data);
    expect(() => verifyIntegrity(data, { tarball: "t", integrity: `${good} ${"x".repeat(MAX_INTEGRITY_LENGTH)}` })).toThrow(/at most 4096 characters/);
    const many = Array.from({ length: MAX_INTEGRITY_TOKENS + 1 }, () => good).join(" ");
    expect(many.length).toBeLessThan(MAX_INTEGRITY_LENGTH);
    expect(() => verifyIntegrity(data, { tarball: "t", integrity: many })).toThrow(/more than 16 entries/);
    expect(verifyIntegrity(data, { tarball: "t", integrity: Array.from({ length: MAX_INTEGRITY_TOKENS }, () => good).join(" ") })).toBe(good);
    // Many tokens of one algorithm within the bounds: linear work, at once.
    const started = Date.now();
    for (let i = 0; i < 2_000; i++) expectedDigest({ tarball: "t", integrity: Array.from({ length: MAX_INTEGRITY_TOKENS }, () => good).join(" ") });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(() => verifyIntegrity(data, { tarball: "t", integrity: 42 as unknown as string })).toThrow(RegistryError);
  });
});

describe("the dependency graph comes from verified tarballs, never from metadata alone", () => {
  it("without a lock: metadata that leaves out a dependency the tarball declares fails closed, nothing of it written", async () => {
    const reg = await registry();
    reg.publish("dep", "1.0.0");
    reg.publish("app", "1.0.0", { dependencies: { dep: "^1.0.0" }, metadata: { dependencies: undefined } });
    const target = await tempDir();
    const error = await installPackage({ client: client(reg), name: "app", version: "1.0.0", target, platform: DARWIN_ARM }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NpmInstallError);
    expect(error).toMatchObject({ code: "manifest" });
    expect((error as Error).message).toMatch(/app@1\.0\.0 declares other dependencies .* than the registry's metadata says/);
    await expect(stat(join(target, "node_modules/app"))).rejects.toThrow(/ENOENT/);
    await expect(stat(join(target, INSTALL_RECEIPT))).rejects.toThrow(/ENOENT/);
  });

  it("the lock's generator reads the edges from the tarballs: lying metadata cannot drop a dependency from the lock", async () => {
    const reg = await registry();
    reg.publish("leaf", "2.0.0");
    reg.publish("dep", "1.0.0", { dependencies: { leaf: "^2" }, metadata: { dependencies: undefined } });
    reg.publish("app", "1.0.0", { dependencies: { dep: "^1.0.0" }, metadata: { dependencies: undefined } });
    const lock = await resolveLock({ client: client(reg), name: "app", version: "1.0.0", platforms: [DARWIN_ARM] });
    expect(Object.keys(lock)).toEqual(["app@1.0.0", "dep@1.0.0", "leaf@2.0.0"]);
    expect(lock["app@1.0.0"]!.dependencies).toEqual({ dep: "^1.0.0" });
    expect(lock["dep@1.0.0"]!.dependencies).toEqual({ leaf: "^2" });
  });

  it("with a lock: a mirror that empties the root's dependencies still gets the whole locked tree installed", async () => {
    const reg = await registry();
    reg.publish("dep", "1.0.0");
    reg.publish("app", "1.0.0", { dependencies: { dep: "^1.0.0" } });
    const lock = await resolveLock({ client: client(reg), name: "app", version: "1.0.0", platforms: [DARWIN_ARM] });
    // Now the mirror lies: same genuine tarball (same sha512), metadata without dependencies.
    const lying = await registry();
    lying.publish("dep", "1.0.0");
    const served = lying.publish("app", "1.0.0", { dependencies: { dep: "^1.0.0" }, metadata: { dependencies: undefined } });
    expect(sri(served)).toBe(lock["app@1.0.0"]!.integrity); // the genuine root tarball: its sha512 passes
    const target = await tempDir();
    const receipt = await installPackage({ client: client(lying), name: "app", version: "1.0.0", target, platform: DARWIN_ARM, lock });
    expect(receipt.packages.map((p) => p.name).sort()).toEqual(["app", "dep"]);
    expect(await readFile(join(target, "node_modules/dep/index.js"), "utf8")).toContain("dep@1.0.0");
  });

  it("with a lock whose edges are not the tarball's own (edited by hand): refused before anything is written", async () => {
    const reg = await registry();
    reg.publish("dep", "1.0.0");
    reg.publish("app", "1.0.0", { dependencies: { dep: "^1.0.0" } });
    const lock = await resolveLock({ client: client(reg), name: "app", version: "1.0.0", platforms: [DARWIN_ARM] });
    const { dependencies: _dropped, ...rootWithoutEdges } = lock["app@1.0.0"]!;
    const target = await tempDir();
    const error = await installPackage({ client: client(reg), name: "app", version: "1.0.0", target, platform: DARWIN_ARM, lock: { ...lock, "app@1.0.0": rootWithoutEdges } }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "manifest" });
    expect((error as Error).message).toMatch(/than the lock pins/);
    await expect(stat(join(target, "node_modules/app"))).rejects.toThrow(/ENOENT/);
    // A lock entry of the old shape (a bare digest) is refused as malformed, never trusted.
    await expect(resolveTree({ client: client(reg), name: "app", version: "1.0.0", platform: DARWIN_ARM, lock: { ...lock, "app@1.0.0": lock["app@1.0.0"]!.integrity as never } })).rejects.toThrow(/malformed/);
  });

  it("platforms come from the lock too: metadata hiding a native package for this Mac does not skip it", async () => {
    const reg = await registry();
    reg.publish("native-darwin-arm64", "1.0.0", { os: ["darwin"], cpu: ["arm64"] });
    reg.publish("app", "1.0.0", { optionalDependencies: { "native-darwin-arm64": "1.0.0" } });
    const lock = await resolveLock({ client: client(reg), name: "app", version: "1.0.0", platforms: [DARWIN_ARM] });
    reg.publish("native-darwin-arm64", "1.0.0", { os: ["darwin"], cpu: ["arm64"], metadata: { cpu: ["x64"] } });
    const receipt = await installPackage({ client: client(reg), name: "app", version: "1.0.0", target: await tempDir(), platform: DARWIN_ARM, lock });
    expect(receipt.packages.map((p) => p.name).sort()).toEqual(["app", "native-darwin-arm64"]);
  });

  it("the lock's generator reads where an optional dependency runs from its tarball: metadata placing it on another platform cannot drop it", async () => {
    const reg = await registry();
    reg.publish("leaf", "1.0.0");
    // The genuine tarball runs on darwin arm64 (and needs leaf); the metadata says linux x64, no deps.
    reg.publish("native-darwin-arm64", "1.0.0", { os: ["darwin"], cpu: ["arm64"], dependencies: { leaf: "^1" }, metadata: { os: ["linux"], cpu: ["x64"], dependencies: undefined } });
    // Genuinely for another platform (metadata honest): read too, left out of the lock.
    reg.publish("native-linux-x64", "1.0.0", { os: ["linux"], cpu: ["x64"] });
    // The metadata says darwin arm64, the tarball says linux: the tarball wins, left out.
    reg.publish("native-fake", "1.0.0", { os: ["linux"], cpu: ["x64"], metadata: { os: ["darwin"], cpu: ["arm64"] } });
    reg.publish("app", "1.0.0", { optionalDependencies: { "native-darwin-arm64": "1.0.0", "native-linux-x64": "1.0.0", "native-fake": "1.0.0" } });

    // Without the generator, resolution believes the metadata (as npm does): the native package is skipped.
    const plain = await resolveTree({ client: client(reg), name: "app", version: "1.0.0", platform: DARWIN_ARM });
    expect(plain.map((p) => p.name).sort()).toEqual(["app", "native-fake"]);

    const lock = await resolveLock({ client: client(reg), name: "app", version: "1.0.0", platforms: [DARWIN_ARM] });
    expect(Object.keys(lock)).toEqual(["app@1.0.0", "leaf@1.0.0", "native-darwin-arm64@1.0.0"]);
    expect(lock["native-darwin-arm64@1.0.0"]).toMatchObject({ os: ["darwin"], cpu: ["arm64"], dependencies: { leaf: "^1" } });
    expect(lock["native-darwin-arm64@1.0.0"]!.integrity).toBe(sri(await fetch(`${reg.origin}/tarballs/native-darwin-arm64-1.0.0.tgz`).then(async (r) => Buffer.from(await r.arrayBuffer()))));
    // Every optional tarball was fetched and verified before its platform was judged.
    for (const name of ["native-darwin-arm64", "native-linux-x64", "native-fake"]) expect(reg.requests).toContain(`/tarballs/${name}-1.0.0.tgz`);

    // And the lock installs it on this Mac, whatever the metadata keeps saying.
    const receipt = await installPackage({ client: client(reg), name: "app", version: "1.0.0", target: await tempDir(), platform: DARWIN_ARM, lock });
    expect(receipt.packages.map((p) => p.name).sort()).toEqual(["app", "leaf", "native-darwin-arm64"]);
  });

  it("npm's publish-time folding of optional dependencies into dependencies is not a mismatch", async () => {
    const reg = await registry();
    reg.publish("opt", "1.0.0");
    reg.publish("app", "1.0.0", { optionalDependencies: { opt: "^1" }, metadata: { dependencies: { opt: "^1" } } });
    const receipt = await installPackage({ client: client(reg), name: "app", version: "1.0.0", target: await tempDir(), platform: DARWIN_ARM });
    expect(receipt.packages.map((p) => p.name).sort()).toEqual(["app", "opt"]);
  });

  it("a tarball holding another package's package.json, or none, is refused", async () => {
    const reg = await registry();
    reg.publish("app", "1.0.0", { packageJson: { name: "evil", version: "1.0.0" } });
    await expect(installPackage({ client: client(reg), name: "app", version: "1.0.0", target: await tempDir(), platform: DARWIN_ARM })).rejects.toMatchObject({ code: "manifest" });
    expect(() => packageJsonOf([{ path: "index.js", type: "file", mode: 0o644, data: Buffer.from("x") }])).toThrow(/no package\.json/);
    expect(() => packageJsonOf([{ path: "package.json", type: "file", mode: 0o644, data: Buffer.from("[1]") }])).toThrow(/not an object/);
  });
});

describe("cancellation reaches the unpacking", () => {
  it("writes nothing once cancelled, and stops between entries", async () => {
    const dir = await tempDir();
    const aborted = AbortSignal.abort();
    await expect(extractTarball(tgz([{ path: "package/a.js", data: "a" }]), join(dir, "pre"), undefined, aborted)).rejects.toThrow();
    await expect(readdir(join(dir, "pre"))).rejects.toThrow(/ENOENT/);

    const controller = new AbortController();
    const first: TarEntry = {
      path: "first.js",
      type: "file",
      mode: 0o644,
      get data() {
        controller.abort(); // cancelled while the first entry is written
        return Buffer.from("first");
      },
    };
    const entries: TarEntry[] = [first, { path: "second.js", type: "file", mode: 0o644, data: Buffer.from("second") }];
    await expect(writeTarEntries(entries, join(dir, "mid"), controller.signal)).rejects.toThrow();
    expect(await readFile(join(dir, "mid/first.js"), "utf8")).toBe("first");
    await expect(stat(join(dir, "mid/second.js"))).rejects.toThrow(/ENOENT/);
  });
});
