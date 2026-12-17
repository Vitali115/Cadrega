import { person } from "../../shared/src/processes";
import { personEnvironment } from "../../shared/src/person-environment";
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  type FileHandle,
} from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { createGunzip } from "node:zlib";
import { z } from "zod";

/** Google's release channel for the Antigravity CLI (as T3 Code's `antigravityCliRelease.ts`). */
export const ANTIGRAVITY_CLI_MANIFEST_BASE =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
/** `agy acp` serves ACP itself from 1.5.0; older builds need the retired Python pair. */
const MINIMUM_VERSION = [1, 5, 0];
const MAX_ARCHIVE = 512 * 1024 * 1024;
const MAX_EXECUTABLE = 1024 * 1024 * 1024;
const SPACE_MARGIN = 128 * 1024 * 1024;
const SHA512 = /^[a-f0-9]{128}$/;
/** A release's folder: the first half of its archive's SHA-512 (short enough for Windows paths). */
const RELEASE = /^[a-f0-9]{64}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const activeSchema = z.object({ release: z.string().regex(RELEASE) });
const installationSchema = activeSchema.extend({
  version: z.string().regex(VERSION),
  sha512: z.string().regex(SHA512),
  executable: z.object({
    name: z.string(),
    bytes: z.number().int().positive().max(MAX_EXECUTABLE),
  }),
});
const manifestSchema = z.object({
  version: z.string().regex(VERSION),
  url: z.string(),
  sha512: z.string().regex(/^[a-fA-F0-9]{128}$/),
});

export interface AntigravityInstallation {
  /** The `agy` CLI; the runtime starts it as `agy acp` (antigravity-runtime.ts). */
  binary: string;
  version?: string;
  managed: boolean;
}

interface Target {
  /** The manifest's key: `darwin_arm64`, `linux_amd64_musl`, `windows_amd64`… */
  key: string;
  /** The archive's place under the release: `darwin-arm/cli_mac_arm64.tar.gz`. */
  file: string;
  executable: string;
  format: "tar.gz" | "executable";
}

/** Linux without glibc (Alpine and the like) needs Google's musl build. */
function musl(platform: NodeJS.Platform) {
  if (platform !== "linux") return false;
  const report = process.report?.getReport?.() as
    | { header?: { glibcVersionRuntime?: string } }
    | undefined;
  return !report?.header?.glibcVersionRuntime;
}

/** Google's naming for one platform, as T3 Code's `antigravityCliTarget` and `parseAntigravityCliRelease`. */
export function antigravityCliTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  libc = musl(platform),
): Target | null {
  if (!["darwin", "linux", "win32"].includes(platform)) return null;
  if (!["x64", "arm64"].includes(arch)) return null;
  const suffix = platform === "linux" && libc ? "_musl" : "";
  const os = platform === "win32" ? "windows" : platform;
  const named = platform === "darwin" ? "mac" : os;
  const folder = `${os}-${arch === "arm64" ? "arm" : "x64"}${suffix ? "-musl" : ""}`;
  const windows = platform === "win32";
  return {
    key: `${os}_${arch === "x64" ? "amd64" : "arm64"}${suffix}`,
    file: `${folder}/cli_${named}_${arch}${suffix}.${windows ? "exe" : "tar.gz"}`,
    executable: windows ? "agy.exe" : "antigravity",
    format: windows ? "executable" : "tar.gz",
  };
}

const directory = (root: string, target = antigravityCliTarget()) =>
  join(
    resolve(root),
    "runtime",
    // The retired ACP pair's `runtime/<platform>-<arch>` stays as it is, for older Cadrega builds
    // sharing this folder; the CLI never reads it.
    "agy",
    target?.key ?? `${process.platform}_${process.arch}`,
  );

async function smallJson(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > 8192)
    throw new Error(
      "Invalid Antigravity installation record. Reinstall the runtime.",
    );
  return JSON.parse(await readFile(path, "utf8")) as unknown;
}
/** A regular, executable file; a managed one must also not be a link and keep its recorded size. */
async function executable(
  path: string,
  options: { bytes?: number; link?: boolean } = {},
) {
  try {
    const info = await (options.link ? stat(path) : lstat(path));
    if (
      !info.isFile() ||
      info.size <= 0 ||
      (options.bytes !== undefined && info.size !== options.bytes)
    )
      return false;
    await access(
      path,
      process.platform === "win32" ? constants.R_OK : constants.X_OK,
    );
    return true;
  } catch (error) {
    if (
      ["ENOENT", "EACCES", "ENOTDIR", "ELOOP"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      return false;
    throw error;
  }
}
async function managed(
  root: string,
  release: string,
): Promise<AntigravityInstallation> {
  if (!RELEASE.test(release))
    throw new Error("Invalid Antigravity runtime release.");
  const target = antigravityCliTarget();
  if (!target)
    throw new Error(
      `Antigravity CLI is unavailable for ${process.platform}/${process.arch}.`,
    );
  const home = join(directory(root, target), "versions", release);
  const record = installationSchema.parse(
    await smallJson(join(home, "complete.json")),
  );
  if (
    record.release !== release ||
    record.sha512.slice(0, 64) !== release ||
    record.executable.name !== target.executable ||
    !(await executable(join(home, record.executable.name), {
      bytes: record.executable.bytes,
    }))
  )
    throw new Error("Incomplete Antigravity runtime. Reinstall it.");
  return {
    binary: join(home, record.executable.name),
    version: record.version,
    managed: true,
  };
}
/** Launcher links stay as given: version managers dispatch by the invoked name (T3 Code does the same). */
async function external(
  candidate: string,
): Promise<AntigravityInstallation | null> {
  return (await executable(candidate, { link: true }))
    ? { binary: candidate, managed: false }
    : null;
}
function pathCandidates(binary: string, env: NodeJS.ProcessEnv) {
  const path =
    process.platform === "win32"
      ? Object.entries(env).findLast(
          ([key]) => key.toUpperCase() === "PATH",
        )?.[1]
      : env.PATH;
  const names =
    process.platform === "win32" && !/\.(exe|cmd|bat)$/i.test(binary)
      ? [`${binary}.exe`, binary]
      : [binary];
  return (path ?? "")
    .split(delimiter)
    .map((part) => part.trim().replace(/^"|"$/g, ""))
    .filter(Boolean)
    .flatMap((part) => names.map((name) => resolve(part, name)));
}

/**
 * Discovery never launches a process, installs a runtime or touches provider credentials. Only an
 * explicit `CADREGA_ANTIGRAVITY_BINARY` (the person's own `agy`) or Cadrega's managed CLI is used:
 * an `agy` on PATH is the person's, updated on their schedule, and is never picked up silently.
 */
export async function resolveAntigravityInstallation(
  root: string,
  env: NodeJS.ProcessEnv = personEnvironment(),
): Promise<AntigravityInstallation | null> {
  const override = env.CADREGA_ANTIGRAVITY_BINARY?.trim();
  if (override) {
    const candidates =
      isAbsolute(override) || override.includes("/") || override.includes("\\")
        ? [resolve(override)]
        : pathCandidates(override, env);
    for (const candidate of candidates) {
      const found = await external(candidate);
      if (found) return found;
    }
    throw new Error(
      "The Antigravity CLI named by CADREGA_ANTIGRAVITY_BINARY is missing or not executable.",
    );
  }
  if (!antigravityCliTarget()) return null;
  const pointer = join(directory(root), "active.json");
  let record: z.infer<typeof activeSchema>;
  try {
    record = activeSchema.parse(await smallJson(pointer));
  } catch (error) {
    // No pointer is a fresh installation (or only the retired ACP pair, which the CLI ignores).
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return managed(root, record.release);
}

function newer(version: string) {
  const parts = version.split(".").map(Number);
  for (let i = 0; i < 3; i++)
    if (parts[i] !== MINIMUM_VERSION[i]) return parts[i] > MINIMUM_VERSION[i];
  return true;
}

/** Checks a manifest exactly as T3 Code's `parseAntigravityCliRelease`: Google's bucket, this platform's file. */
export function antigravityCliRelease(value: unknown, target: Target) {
  const parsed = manifestSchema.safeParse(value);
  if (!parsed.success)
    throw new Error(
      "The Antigravity release channel returned an unsupported runtime package.",
    );
  const manifest = parsed.data;
  const prefix = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${manifest.version}-`;
  const rest = manifest.url.startsWith(prefix)
    ? manifest.url.slice(prefix.length)
    : "";
  const url = URL.parse(manifest.url);
  if (
    !newer(manifest.version) ||
    !url ||
    url.href !== manifest.url ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !/^\d+\//.test(rest) ||
    rest.replace(/^\d+\//, "") !== target.file
  )
    throw new Error(
      "The Antigravity release channel returned an unsupported runtime package.",
    );
  const sha512 = manifest.sha512.toLowerCase();
  return {
    version: manifest.version,
    url: manifest.url,
    sha512,
    release: sha512.slice(0, 64),
  };
}

async function release(signal: AbortSignal) {
  const target = antigravityCliTarget();
  if (!target)
    throw new Error(
      `Antigravity CLI is unavailable for ${process.platform}/${process.arch}.`,
    );
  const response = await fetch(
    `${ANTIGRAVITY_CLI_MANIFEST_BASE}/${target.key}.json`,
    {
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      redirect: "error",
      credentials: "omit",
    },
  );
  if (!response.ok || !response.body)
    throw new Error(
      `Antigravity release channel request failed (${response.status}).`,
    );
  const body = await boundedBody(response, 64 * 1024, signal);
  return {
    ...antigravityCliRelease(JSON.parse(body.toString("utf8")), target),
    target,
  };
}
async function boundedBody(
  response: Response,
  limit: number,
  signal: AbortSignal,
) {
  const reader = response.body!.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, total);
      total += value.byteLength;
      if (total > limit)
        throw new Error(
          "Antigravity release channel response exceeded its size limit.",
        );
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
async function space(path: string, bytes: number) {
  const info = await statfs(path, { bigint: true });
  if (info.bavail * info.bsize < BigInt(bytes + SPACE_MARGIN))
    throw new Error("Not enough free disk space to install Antigravity.");
}
class DownloadTransportFailure extends Error {}
function transportFailure(error: unknown): never {
  if (transientDownloadFailure(error))
    throw new DownloadTransportFailure(
      "Antigravity download transport failed.",
      {
        cause: error,
      },
    );
  throw error;
}
async function fetchDownload(
  url: string,
  path: string,
  digest: string,
  signal: AbortSignal,
) {
  const response = await fetch(url, {
    signal,
    redirect: "error",
    credentials: "omit",
    // Node fetch decompresses HTTP bodies but retains their encoded length.
    // The archive hash and byte limit apply to the decoded archive bytes.
    headers: { "accept-encoding": "identity" },
  }).catch(transportFailure);
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Antigravity download failed (${response.status}).`);
  }
  const length = response.headers.get("content-length");
  const encoding = response.headers.get("content-encoding")?.toLowerCase();
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_ARCHIVE)) {
    await response.body.cancel();
    throw new Error("Antigravity archive exceeds its size limit.");
  }
  await space(dirname(path), Number(length ?? 0));
  const file = await open(path, "wx", 0o600);
  const reader = response.body.getReader();
  const aborted = () => {
    void reader.cancel(signal.reason).catch(() => {});
  };
  signal.addEventListener("abort", aborted, { once: true });
  const hash = createHash("sha512");
  let bytes = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read().catch(transportFailure);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_ARCHIVE)
        throw new Error("Antigravity archive exceeds its size limit.");
      hash.update(value);
      await file.writeFile(value);
    }
    signal.throwIfAborted();
    if (
      length &&
      (!encoding || encoding === "identity") &&
      bytes !== Number(length)
    )
      throw new Error("The Antigravity archive was truncated.");
    if (hash.digest("hex") !== digest)
      throw new Error("Antigravity archive SHA-512 verification failed.");
    await file.sync();
  } finally {
    signal.removeEventListener("abort", aborted);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    await file.close();
  }
}

function transientDownloadFailure(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 4) return false;
  const failure = error as {
    code?: unknown;
    cause?: unknown;
    errors?: unknown[];
  };
  if (
    typeof failure.code === "string" &&
    [
      "ETIMEDOUT",
      "ECONNRESET",
      "ECONNABORTED",
      "EAI_AGAIN",
      "ENETUNREACH",
      "UND_ERR_CONNECT_TIMEOUT",
      "UND_ERR_HEADERS_TIMEOUT",
      "UND_ERR_BODY_TIMEOUT",
      "UND_ERR_SOCKET",
    ].includes(failure.code)
  )
    return true;
  return (
    transientDownloadFailure(failure.cause, depth + 1) ||
    (Array.isArray(failure.errors) &&
      failure.errors.some((cause) =>
        transientDownloadFailure(cause, depth + 1),
      ))
  );
}

/** Some native Node TLS streams time out against Google's CDN while system curl works.
 * Only transport failures try this owned process; integrity/HTTP failures never do. */
async function curlDownload(url: string, path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  await space(dirname(path), 0);
  const output = await open(path, "wx", 0o600);
  await output.close();
  await new Promise<void>((resolve, reject) => {
    const child = person.spawn(
      "curl",
      [
        "--disable",
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--connect-timeout",
        "15",
        "--max-time",
        "600",
        "--retry",
        "1",
        "--max-filesize",
        String(MAX_ARCHIVE),
        "--output",
        path,
        "--",
        url,
      ],
      {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
        cwd: dirname(path),
        // The person's tool, downloaded on their behalf: their proxy and certificates (processes.ts `person`).
      },
    );
    let reason: unknown, force: ReturnType<typeof setTimeout> | undefined;
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    const stop = (failure: unknown) => {
      reason ??= failure;
      child.kill("SIGTERM");
      force ??= setTimeout(() => child.kill("SIGKILL"), 2000);
    };
    const aborted = () => stop(signal.reason);
    const timeout = setTimeout(
      () => stop(new Error("Antigravity download timed out.")),
      650_000,
    );
    const cleanup = () => {
      clearTimeout(timeout);
      clearTimeout(force);
      signal.removeEventListener("abort", aborted);
    };
    signal.addEventListener("abort", aborted, { once: true });
    child.once("error", (error: NodeJS.ErrnoException) => {
      cleanup();
      reject(
        reason ??
          new Error(
            error.code === "ENOENT"
              ? "Antigravity download could not use the system curl. Check your connection or install the Antigravity CLI manually."
              : "Antigravity download could not start the system curl.",
            { cause: error },
          ),
      );
    });
    child.once("close", (code) => {
      cleanup();
      if (reason) reject(reason);
      else if (code === 0) resolve();
      else
        reject(
          new Error(
            `Antigravity download failed in curl (${code ?? "signal"}). ${stderr.trim()}`,
          ),
        );
    });
    if (signal.aborted) aborted();
  });
  signal.throwIfAborted();
}
async function download(
  url: string,
  path: string,
  digest: string,
  signal: AbortSignal,
) {
  try {
    await fetchDownload(url, path, digest, signal);
    return;
  } catch (error) {
    if (signal.aborted || !(error instanceof DownloadTransportFailure))
      throw error;
    await rm(path, { force: true });
  }
  await curlDownload(url, path, signal);
  const info = await lstat(path);
  if (!info.isFile() || info.size <= 0 || info.size > MAX_ARCHIVE)
    throw new Error("Antigravity archive exceeds its size limit or is empty.");
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) {
    signal.throwIfAborted();
    hash.update(chunk);
  }
  if (hash.digest("hex") !== digest)
    throw new Error("Antigravity archive SHA-512 verification failed.");
  const file = await open(path, "r+");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

function octal(field: Buffer) {
  const text = field.toString("latin1").replace(/^ +|[\0 ]+$/g, "");
  if (!/^[0-7]{1,12}$/.test(text)) throw new Error("Invalid Antigravity archive header.");
  return Number.parseInt(text, 8);
}
/** A 512-byte ustar header: its own checksum, the name, a regular file's type and size. */
function header(block: Buffer) {
  const stored = octal(block.subarray(148, 156));
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : block[i];
  if (sum !== stored) throw new Error("Invalid Antigravity archive header.");
  const magic = block.subarray(257, 263).toString("latin1");
  if (magic !== "ustar\0" && magic !== "ustar ")
    throw new Error("Invalid Antigravity archive header.");
  const prefix = block.subarray(345, 500);
  return {
    name: block.subarray(0, 100).toString("utf8").replace(/\0[\s\S]*$/, ""),
    prefixed: prefix.some((byte) => byte !== 0) && magic === "ustar\0",
    type: String.fromCharCode(block[156]),
    size: octal(block.subarray(124, 136)),
  };
}

/**
 * Google's archive holds exactly one regular file, the executable (as T3 Code requires of
 * `tar -tzf`). Read here, in this process, without a system tar: any other entry (a link, a
 * directory, a path, a long-name or pax record, a second member) or trailing data is refused, so
 * nothing can be written anywhere but the one private file.
 */
async function extractTar(
  archive: string,
  target: string,
  name: string,
  signal: AbortSignal,
) {
  const gunzip = createGunzip();
  const source = createReadStream(archive);
  source.on("error", (error) => gunzip.destroy(error));
  source.pipe(gunzip);
  let file: FileHandle | undefined;
  let pending: Buffer = Buffer.alloc(0);
  let state: "header" | "body" | "padding" | "end" = "header";
  let size = 0,
    written = 0,
    padding = 0,
    zeros = 0;
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      signal.throwIfAborted();
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length) {
        if (state === "header") {
          if (pending.length < 512) break;
          const entry = header(pending.subarray(0, 512));
          pending = pending.subarray(512);
          if (
            entry.name !== name ||
            entry.prefixed ||
            !["0", "\0"].includes(entry.type) ||
            entry.size <= 0 ||
            entry.size > MAX_EXECUTABLE
          )
            throw new Error(
              "The Antigravity archive must contain exactly one regular executable.",
            );
          size = entry.size;
          padding = (512 - (size % 512)) % 512;
          await space(target, size);
          file = await open(join(target, name), "wx", 0o700);
          state = "body";
        } else if (state === "body") {
          const take = pending.subarray(0, size - written);
          for (let offset = 0; offset < take.length; ) {
            const { bytesWritten } = await file!.write(
              take,
              offset,
              take.length - offset,
            );
            offset += bytesWritten;
          }
          written += take.length;
          pending = pending.subarray(take.length);
          if (written === size) {
            await file!.sync();
            await file!.close();
            file = undefined;
            state = "padding";
          }
        } else if (state === "padding") {
          const take = Math.min(padding, pending.length);
          if (pending.subarray(0, take).some((byte) => byte !== 0))
            throw new Error("Invalid Antigravity archive padding.");
          padding -= take;
          pending = pending.subarray(take);
          if (!padding) state = "end";
        } else {
          // Only the end-of-archive zero blocks may follow the executable.
          if (pending.some((byte) => byte !== 0))
            throw new Error(
              "The Antigravity archive must contain exactly one regular executable.",
            );
          zeros += pending.length;
          pending = Buffer.alloc(0);
        }
      }
    }
    if (state !== "end" || zeros < 1024 || written !== size)
      throw new Error("Truncated Antigravity archive.");
  } finally {
    source.destroy();
    gunzip.destroy();
    await file?.close().catch(() => {});
  }
  return written;
}
async function extract(
  archive: string,
  target: string,
  release: { target: Target },
  signal: AbortSignal,
) {
  const name = release.target.executable;
  let bytes: number;
  if (release.target.format === "executable") {
    // Windows: the verified download is the executable itself.
    const info = await lstat(archive);
    if (!info.isFile() || info.size <= 0 || info.size > MAX_EXECUTABLE)
      throw new Error("Antigravity executable exceeds its size limit.");
    await space(target, info.size);
    await rename(archive, join(target, name));
    bytes = info.size;
  } else bytes = await extractTar(archive, target, name, signal);
  await chmod(join(target, name), 0o755);
  return { name, bytes };
}
async function json(path: string, value: unknown) {
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify(value));
    await file.sync();
  } finally {
    await file.close();
  }
}
const installing = new Map<string, Promise<AntigravityInstallation>>();

/** Explicit installation only. The verified release is immutable; the active pointer changes atomically. */
export function installAntigravity(
  root: string,
  signal?: AbortSignal,
  onInstalling?: () => void,
): Promise<AntigravityInstallation> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const key = directory(root);
  const current = installing.get(key);
  if (current) return current;
  const work = install(root, signal, onInstalling).finally(() => installing.delete(key));
  installing.set(key, work);
  return work;
}
async function install(
  root: string,
  requestedSignal?: AbortSignal,
  onInstalling?: () => void,
): Promise<AntigravityInstallation> {
  const signal = AbortSignal.any([
    requestedSignal ?? new AbortController().signal,
    AbortSignal.timeout(20 * 60_000),
  ]);
  const latest = await release(signal);
  const home = directory(root, latest.target);
  try {
    const selected = await managed(root, latest.release);
    onInstalling?.();
    const temporary = await mkdtemp(join(home, ".activate-"));
    try {
      await json(join(temporary, "active.json"), { release: latest.release });
      signal.throwIfAborted();
      await rename(join(temporary, "active.json"), join(home, "active.json"));
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
    return selected;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(join(home, "versions"), { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(home, ".install-"));
  try {
    const archive = join(temporary, "download");
    await download(latest.url, archive, latest.sha512, signal);
    onInstalling?.();
    const staged = join(temporary, "runtime");
    await mkdir(staged, { mode: 0o700 });
    const executable = await extract(archive, staged, latest, signal);
    await rm(archive, { force: true });
    await json(join(staged, "complete.json"), {
      release: latest.release,
      version: latest.version,
      sha512: latest.sha512,
      executable,
    });
    signal.throwIfAborted();
    try {
      await rename(staged, join(home, "versions", latest.release));
    } catch (error) {
      if (
        !["EEXIST", "ENOTEMPTY"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
      await managed(root, latest.release);
    }
    const selected = await managed(root, latest.release);
    onInstalling?.();
    await json(join(temporary, "active.json"), { release: latest.release });
    signal.throwIfAborted();
    await rename(join(temporary, "active.json"), join(home, "active.json"));
    return selected;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
