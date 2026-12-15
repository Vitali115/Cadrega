import { afterEach, expect, it, vi } from "vitest";
import { ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { gzipSync } from "node:zlib";
import {
  ANTIGRAVITY_CLI_MANIFEST_BASE,
  antigravityCliRelease,
  antigravityCliTarget,
  installAntigravity,
  resolveAntigravityInstallation,
} from "./antigravity-installation";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));
const spawnCurl = vi.mocked(spawn);
const cleanup: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  spawnCurl.mockReset();
  await Promise.all(
    cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
const target = antigravityCliTarget()!;
const tarball = target.format === "tar.gz";
const version = "1.5.25";
const manifestUrl = `${ANTIGRAVITY_CLI_MANIFEST_BASE}/${target.key}.json`;
const archiveUrl = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-4542227695927296/${target.file}`;

interface Entry {
  name: string;
  data: Buffer;
  type?: string;
  magic?: "gnu" | "posix";
  checksum?: number;
}
/** One ustar header as GNU tar (Google's archive) or POSIX writes it, with its own checksum. */
function tarHeader(entry: Entry) {
  const block = Buffer.alloc(512);
  block.write(entry.name, 0, 100, "utf8");
  block.write("0000755\0", 100);
  block.write("0000000\0", 108);
  block.write("0000000\0", 116);
  block.write(entry.data.length.toString(8).padStart(11, "0") + "\0", 124);
  block.write("15117414020\0", 136);
  block.write("        ", 148);
  block.write(entry.type ?? "0", 156);
  if (entry.magic === "posix") {
    block.write("ustar\0", 257);
    block.write("00", 263);
  } else block.write("ustar  \0", 257);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(
    (entry.checksum ?? sum).toString(8).padStart(6, "0") + "\0 ",
    148,
  );
  return block;
}
function tarGz(
  entries: Entry[],
  options: { end?: boolean; trailing?: Buffer; cut?: number } = {},
) {
  const parts: Buffer[] = [];
  for (const entry of entries)
    parts.push(
      tarHeader(entry),
      entry.data,
      Buffer.alloc((512 - (entry.data.length % 512)) % 512),
    );
  if (options.end ?? true) parts.push(Buffer.alloc(10240 - 512));
  if (options.trailing) parts.push(options.trailing);
  const raw = Buffer.concat(parts);
  return gzipSync(options.cut ? raw.subarray(0, options.cut) : raw);
}
const executable = (text = "official agy fixture") => Buffer.from(text);
const archiveOf = (text?: string) =>
  tarball
    ? tarGz([{ name: target.executable, data: executable(text) }])
    : executable(text);
const sha512 = (data: Buffer) =>
  createHash("sha512").update(data).digest("hex");
function manifest(
  archive: Buffer,
  changes?: { digest?: string; url?: string; version?: string },
) {
  return {
    version: changes?.version ?? version,
    url: changes?.url ?? archiveUrl,
    sha512: changes?.digest ?? sha512(archive),
  };
}
function mockDownload(
  archive: Buffer,
  changes?: Parameters<typeof manifest>[1],
) {
  const mock = vi.fn(async (url: string | URL | Request) => {
    if (String(url) === manifestUrl)
      return Response.json(manifest(archive, changes));
    if (String(url) === (changes?.url ?? archiveUrl))
      return new Response(new Uint8Array(archive), {
        headers: { "content-length": String(archive.length) },
      });
    throw new Error("Unexpected network access: " + String(url));
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
async function root() {
  const path = await realpath(
    await mkdtemp(join(tmpdir(), "cadrega-antigravity-install-")),
  );
  cleanup.push(path);
  return path;
}
const home = (path: string) => join(path, "runtime", "agy", target.key);
async function expectNoTemporary(path: string) {
  expect(
    (await readdir(home(path))).filter((entry) => entry.startsWith(".")),
  ).toEqual([]);
}

function transportFailure() {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect timed out"), { code: "ETIMEDOUT" }),
  });
}
function mockTransportFailure(archive: Buffer, body = false) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === manifestUrl) return Response.json(manifest(archive));
      if (!body) throw transportFailure();
      return new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(archive.subarray(0, 10));
            queueMicrotask(() => stream.error(transportFailure()));
          },
        }),
      );
    }),
  );
}
function curlFixture(archive?: Buffer) {
  const child = new ChildProcess();
  child.stderr = new PassThrough();
  const killed = vi.spyOn(child, "kill").mockImplementation((signal) => {
    queueMicrotask(() => child.emit("close", null, signal));
    return true;
  });
  spawnCurl.mockImplementationOnce((_command, args) => {
    if (archive) {
      const options = args as string[],
        path = options[options.indexOf("--output") + 1];
      void writeFile(path, archive).then(() => child.emit("close", 0, null));
    }
    return child as ReturnType<typeof spawn>;
  });
  return { child, killed };
}

it("names Google's CLI build for each supported platform, as T3 Code does", () => {
  expect(antigravityCliTarget("darwin", "arm64")).toMatchObject({
    key: "darwin_arm64",
    file: "darwin-arm/cli_mac_arm64.tar.gz",
    executable: "antigravity",
  });
  expect(antigravityCliTarget("darwin", "x64")?.file).toBe(
    "darwin-x64/cli_mac_x64.tar.gz",
  );
  expect(antigravityCliTarget("linux", "arm64", true)).toMatchObject({
    key: "linux_arm64_musl",
    file: "linux-arm-musl/cli_linux_arm64_musl.tar.gz",
  });
  expect(antigravityCliTarget("linux", "x64", false)?.key).toBe("linux_amd64");
  expect(antigravityCliTarget("win32", "x64")).toMatchObject({
    key: "windows_amd64",
    file: "windows-x64/cli_windows_x64.exe",
    executable: "agy.exe",
    format: "executable",
  });
  expect(antigravityCliTarget("freebsd", "x64")).toBeNull();
  expect(antigravityCliTarget("linux", "ia32")).toBeNull();
});

it.each([
  ["another host", { url: archiveUrl.replace("storage.googleapis.com", "storage.googleapis.com.evil.example") }],
  ["another bucket", { url: archiveUrl.replace("antigravity-public", "someone-else") }],
  ["another platform's file", { url: archiveUrl.replace(target.file, "linux-x64/cli_linux_x64.tar.gz") }],
  ["a query", { url: archiveUrl + "?x=1" }],
  ["a path escape", { url: archiveUrl.replace("4542227695927296/", "4542227695927296/../") }],
  ["a non-numeric build", { url: archiveUrl.replace("4542227695927296", "latest") }],
  ["a version before agy acp", { version: "1.4.9", url: archiveUrl.replaceAll("1.5.25", "1.4.9") }],
  ["a pre-release version", { version: "1.5.25-rc1", url: archiveUrl.replaceAll("1.5.25", "1.5.25-rc1") }],
  ["a short digest", { digest: "ab".repeat(32) }],
])("refuses a release-channel manifest with %s", (_reason, change) => {
  expect(() =>
    antigravityCliRelease(manifest(archiveOf(), change), target),
  ).toThrow(/unsupported runtime package/);
});

it("discovers nothing implicitly: no agy from PATH, no retired ACP pair, no network", async () => {
  const path = await root(),
    external = join(path, "external");
  await mkdir(external);
  await writeFile(join(external, "agy"), "the person's CLI", { mode: 0o755 });
  // An older Cadrega's runtime in the same folder: left alone, never selected, never an error.
  const legacy = join(path, "runtime", `${process.platform}-${process.arch}`);
  await mkdir(join(legacy, "versions", "a".repeat(64)), { recursive: true });
  await writeFile(
    join(legacy, "active.json"),
    JSON.stringify({ release: "a".repeat(64) }),
  );
  await writeFile(
    join(legacy, "versions", "a".repeat(64), "agy_acp_server.par"),
    "retired",
    { mode: 0o755 },
  );
  const network = vi.fn(() => {
    throw new Error("discovery must not download");
  });
  vi.stubGlobal("fetch", network);
  expect(
    await resolveAntigravityInstallation(path, { PATH: external }),
  ).toBeNull();
  expect(network).not.toHaveBeenCalled();
  expect(await readFile(join(legacy, "active.json"), "utf8")).toContain("a");
});

it("installs a verified CLI atomically, reopens it without a process, and deduplicates installation", async () => {
  const path = await root(),
    archive = archiveOf(),
    network = mockDownload(archive);
  const first = installAntigravity(path),
    concurrent = installAntigravity(path);
  expect(concurrent).toBe(first);
  const installed = await first;
  expect(installed).toMatchObject({ version, managed: true });
  expect(installed.binary).toBe(
    join(home(path), "versions", sha512(archive).slice(0, 64), target.executable),
  );
  expect(await readFile(installed.binary, "utf8")).toBe("official agy fixture");
  expect(await readdir(join(installed.binary, ".."))).toEqual(
    ["complete.json", target.executable].sort(),
  );
  if (process.platform !== "win32")
    expect((await lstat(installed.binary)).mode & 0o777).toBe(0o755);
  expect(await resolveAntigravityInstallation(path, { PATH: "" })).toEqual(
    installed,
  );
  expect(network).toHaveBeenCalledTimes(2);
  expect(network).toHaveBeenNthCalledWith(
    1,
    manifestUrl,
    expect.objectContaining({ redirect: "error", credentials: "omit" }),
  );
  expect(await installAntigravity(path)).toEqual(installed);
  expect(network).toHaveBeenCalledTimes(3); // Only refresh the manifest; reuse the verified release.
  await expectNoTemporary(path);
  expect(spawnCurl).not.toHaveBeenCalled();
});

it.skipIf(!tarball)(
  "accepts Google's POSIX ustar form of the same single-member archive",
  async () => {
    const path = await root(),
      archive = tarGz([
        { name: target.executable, data: executable(), magic: "posix" },
      ]);
    mockDownload(archive);
    const installed = await installAntigravity(path);
    expect(await readFile(installed.binary, "utf8")).toBe(
      "official agy fixture",
    );
  },
);

it.each([false, true])(
  "uses bounded curl after a transient %s download failure and verifies the resulting archive",
  async (body) => {
    const path = await root(),
      archive = archiveOf();
    mockTransportFailure(archive, body);
    const fixture = curlFixture(archive);
    const installed = await installAntigravity(path);
    expect(await readFile(installed.binary, "utf8")).toBe(
      "official agy fixture",
    );
    expect(spawnCurl).toHaveBeenCalledTimes(1);
    const [command, arguments_, options] = spawnCurl.mock.calls[0];
    expect(command).toBe("curl");
    expect(arguments_).toEqual(
      expect.arrayContaining([
        "--disable",
        "--fail",
        "--location",
        "--proto",
        "=https",
        "--proto-redir",
        "--max-filesize",
        String(512 * 1024 * 1024),
        "--connect-timeout",
        "15",
        "--retry",
        "1",
      ]),
    );
    expect(arguments_?.at(-1)).toBe(archiveUrl);
    expect(options).toMatchObject({
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    expect(fixture.killed).not.toHaveBeenCalled();
    await expectNoTemporary(path);
  },
);

it("verifies decoded archive bytes when HTTP compression makes Content-Length refer to encoded bytes", async () => {
  const path = await root(),
    archive = archiveOf();
  const network = vi.fn(async (url: string) =>
    url === manifestUrl
      ? Response.json(manifest(archive))
      : new Response(new Uint8Array(archive), {
          // fetch has already decoded this body, unlike its retained HTTP headers.
          headers: {
            "content-encoding": "gzip",
            "content-length": String(archive.length - 5),
          },
        }),
  );
  vi.stubGlobal("fetch", network);
  const installed = await installAntigravity(path);
  expect(await readFile(installed.binary, "utf8")).toBe("official agy fixture");
  expect(network).toHaveBeenLastCalledWith(
    archiveUrl,
    expect.objectContaining({
      headers: { "accept-encoding": "identity" },
    }),
  );
  expect(spawnCurl).not.toHaveBeenCalled();
  await expectNoTemporary(path);
});

it("still rejects a SHA-512 mismatch when curl supplies the archive", async () => {
  const path = await root(),
    expected = archiveOf();
  mockTransportFailure(expected);
  curlFixture(archiveOf("substituted"));
  await expect(installAntigravity(path)).rejects.toThrow(/SHA-512/);
  expect(await resolveAntigravityInstallation(path, { PATH: "" })).toBeNull();
  await expectNoTemporary(path);
});

it("cancels and waits for only its own curl process before removing its temporary download", async () => {
  const path = await root(),
    archive = archiveOf(),
    controller = new AbortController();
  mockTransportFailure(archive);
  const fixture = curlFixture();
  const pending = installAntigravity(path, controller.signal);
  await vi.waitFor(() => expect(spawnCurl).toHaveBeenCalledTimes(1));
  controller.abort(new Error("installation cancelled"));
  await expect(pending).rejects.toThrow(/installation cancelled/);
  expect(fixture.killed).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  expect(await resolveAntigravityInstallation(path, { PATH: "" })).toBeNull();
  await expectNoTemporary(path);
});

it("reports missing curl without leaving a partially installed runtime", async () => {
  const path = await root(),
    archive = archiveOf();
  mockTransportFailure(archive);
  const { child } = curlFixture();
  const pending = installAntigravity(path);
  await vi.waitFor(() => expect(spawnCurl).toHaveBeenCalledTimes(1));
  child.emit(
    "error",
    Object.assign(new Error("missing curl"), { code: "ENOENT" }),
  );
  child.emit("close", -2, null);
  await expect(pending).rejects.toThrow(/install the Antigravity CLI manually/);
  expect(await resolveAntigravityInstallation(path, { PATH: "" })).toBeNull();
  await expectNoTemporary(path);
});

it.each([403, 503])(
  "never retries an HTTP %s response through curl",
  async (status) => {
    const path = await root(),
      archive = archiveOf();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === manifestUrl
          ? Response.json(manifest(archive))
          : new Response("failed", { status }),
      ),
    );
    await expect(installAntigravity(path)).rejects.toThrow(
      `Antigravity download failed (${status})`,
    );
    expect(spawnCurl).not.toHaveBeenCalled();
    await expectNoTemporary(path);
  },
);

it("respects an explicit agy override, keeps its launcher link as given, and rejects broken overrides", async () => {
  const path = await root(),
    external = join(path, "external");
  mockDownload(archiveOf());
  const installed = await installAntigravity(path);
  await mkdir(join(external, "real"), { recursive: true });
  await writeFile(join(external, "real", "agy"), "the person's CLI", {
    mode: 0o755,
  });
  await symlink(join(external, "real", "agy"), join(external, "agy"));
  expect(
    await resolveAntigravityInstallation(path, {
      CADREGA_ANTIGRAVITY_BINARY: join(external, "agy"),
      PATH: "",
    }),
  ).toEqual({ binary: join(external, "agy"), managed: false });
  expect(
    await resolveAntigravityInstallation(path, {
      CADREGA_ANTIGRAVITY_BINARY: "agy",
      PATH: join(external, "real"),
    }),
  ).toEqual({ binary: join(external, "real", "agy"), managed: false });
  await expect(
    resolveAntigravityInstallation(path, {
      CADREGA_ANTIGRAVITY_BINARY: join(path, "missing"),
      PATH: external,
    }),
  ).rejects.toThrow(/CADREGA_ANTIGRAVITY_BINARY/);
  if (process.platform !== "win32") {
    await chmod(join(external, "real", "agy"), 0o644);
    await expect(
      resolveAntigravityInstallation(path, {
        CADREGA_ANTIGRAVITY_BINARY: join(external, "agy"),
      }),
    ).rejects.toThrow(/not executable/);
  }
  expect(await resolveAntigravityInstallation(path, { PATH: "" })).toEqual(
    installed,
  );
});

it("keeps the previous active runtime when a replacement archive fails its SHA-512 check", async () => {
  const path = await root();
  mockDownload(archiveOf());
  const original = await installAntigravity(path),
    active = await readFile(join(home(path), "active.json"), "utf8");
  mockDownload(archiveOf("replacement"), { digest: "f".repeat(128) });
  await expect(installAntigravity(path)).rejects.toThrow(/SHA-512/);
  expect(spawnCurl).not.toHaveBeenCalled();
  expect(await readFile(join(home(path), "active.json"), "utf8")).toBe(active);
  expect(await resolveAntigravityInstallation(path, { PATH: "" })).toEqual(
    original,
  );
  expect(await readFile(original.binary, "utf8")).toBe("official agy fixture");
  await expectNoTemporary(path);
});

const data = executable();
it.skipIf(!tarball).each([
  ["path traversal", () => tarGz([{ name: `../${target.executable}`, data }])],
  ["a leading ./", () => tarGz([{ name: `./${target.executable}`, data }])],
  ["another name", () => tarGz([{ name: "agy", data }])],
  [
    "a second member",
    () =>
      tarGz([
        { name: target.executable, data },
        { name: "extra", data },
      ]),
  ],
  [
    "a duplicate member",
    () =>
      tarGz([
        { name: target.executable, data },
        { name: target.executable, data: executable("second") },
      ]),
  ],
  ["a symlink", () => tarGz([{ name: target.executable, data: Buffer.alloc(0), type: "2" }])],
  ["a hard link", () => tarGz([{ name: target.executable, data: Buffer.alloc(0), type: "1" }])],
  ["a directory", () => tarGz([{ name: target.executable, data: Buffer.alloc(0), type: "5" }])],
  [
    "a pax record",
    () =>
      tarGz([
        { name: "PaxHeaders/antigravity", data: Buffer.from("30 path=../../outside\n"), type: "x" },
        { name: target.executable, data },
      ]),
  ],
  [
    "a GNU long name",
    () =>
      tarGz([
        { name: "././@LongLink", data: Buffer.from("../../outside\0"), type: "L" },
        { name: target.executable, data },
      ]),
  ],
  ["a bad header checksum", () => tarGz([{ name: target.executable, data, checksum: 1 }])],
  ["trailing data", () => tarGz([{ name: target.executable, data }], { trailing: Buffer.from("more") })],
  ["a missing end", () => tarGz([{ name: target.executable, data }], { end: false })],
  ["a truncated body", () => tarGz([{ name: target.executable, data: executable("x".repeat(600)) }], { end: false, cut: 700 })],
  ["an empty archive", () => gzipSync(Buffer.alloc(10240))],
  ["a non-gzip payload", () => Buffer.from("not a gzip archive")],
] as const)(
  "rejects a SHA-512-verified archive with %s",
  async (_reason, archive) => {
    const path = await root(),
      body = archive();
    mockDownload(body);
    await expect(installAntigravity(path)).rejects.toThrow(
      /Antigravity archive|incorrect header check|unexpected end/i,
    );
    expect(await resolveAntigravityInstallation(path, { PATH: "" })).toBeNull();
    expect(await readdir(join(home(path), "versions"))).toEqual([]);
    expect(await readdir(path)).toEqual(["runtime"]);
    await expectNoTemporary(path);
  },
);

it.each([
  { url: "https://example.com/runtime.tar.gz" },
  { url: archiveUrl.replace("https://", "http://") },
  { version: "1.4.5", url: archiveUrl.replaceAll("1.5.25", "1.4.5") },
])(
  "rejects release-channel substitution before downloading it: %o",
  async (change) => {
    const path = await root(),
      network = mockDownload(archiveOf(), change);
    await expect(installAntigravity(path)).rejects.toThrow(
      /unsupported runtime package/,
    );
    expect(network).toHaveBeenCalledTimes(1);
    expect(await readdir(path)).toEqual([]);
  },
);

it("cancels a pending download without changing the active release, and can install afterward", async () => {
  const path = await root();
  mockDownload(archiveOf());
  const original = await installAntigravity(path);
  const archive = archiveOf("next binary");
  const controller = new AbortController();
  let began!: () => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === manifestUrl) return Response.json(manifest(archive));
      return new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(archive.subarray(0, 10));
            began();
          },
        }),
      );
    }),
  );
  const pending = installAntigravity(path, controller.signal);
  await started;
  controller.abort(new Error("installation cancelled"));
  await expect(pending).rejects.toThrow(/cancelled/);
  expect(await resolveAntigravityInstallation(path, { PATH: "" })).toEqual(
    original,
  );
  await expectNoTemporary(path);
  mockDownload(archive);
  expect(await installAntigravity(path)).toMatchObject({ managed: true });
});

it("refuses a corrupt managed pointer and missing executable rather than falling back to PATH", async () => {
  const path = await root();
  mockDownload(archiveOf());
  const installed = await installAntigravity(path);
  await writeFile(
    join(home(path), "active.json"),
    JSON.stringify({ release: "../external" }),
  );
  await expect(
    resolveAntigravityInstallation(path, { PATH: "" }),
  ).rejects.toThrow();
  await installAntigravity(path); // The verified release repairs the active pointer atomically.
  await rm(installed.binary);
  await expect(
    resolveAntigravityInstallation(path, { PATH: "" }),
  ).rejects.toThrow(/Incomplete/);
});

it("never accepts an installed executable whose execute permission was lost or that became a link", async () => {
  if (process.platform === "win32") return;
  const path = await root();
  mockDownload(archiveOf());
  const installed = await installAntigravity(path);
  await chmod(installed.binary, 0o600);
  await expect(
    resolveAntigravityInstallation(path, { PATH: "" }),
  ).rejects.toThrow(/Incomplete/);
  await rm(installed.binary);
  const elsewhere = join(path, "elsewhere");
  await writeFile(elsewhere, "official agy fixture", { mode: 0o755 });
  await symlink(elsewhere, installed.binary);
  await expect(
    resolveAntigravityInstallation(path, { PATH: "" }),
  ).rejects.toThrow(/Incomplete/);
});
