import { personEnvironment } from "../../shared/src/person-environment";
import { open, mkdir, readdir } from "node:fs/promises";
import { constants } from "node:fs";
import { CLAUDE_SDK_PACKAGE, detectBundledClaudeSdk, detectUserClaudeSdk, getClaudeSdkInstallDir, resetClaudeSdkLoader, claudeSdkAvailable } from "../../providers/src/claude-sdk";
import { homeOf, pathFolders } from "../../providers/src/program-path";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { compareVersions, type AntigravityStatus, type BinaryProvider, type ProviderVersion, type ProviderVersions, type ProviderVersionsPush, type VersionedProvider } from "@cadrega/contracts";
import { jsonFile } from "./json-file";
import { ANTIGRAVITY_CLI_MANIFEST_BASE, antigravityCliTarget } from "../../providers/src/antigravity-installation";
import { person } from "../../shared/src/processes";
import { launchArgs, launchEnv, programLaunch } from "../../providers/src/windows-shim";
import { binarySource, discover, executable, installMethod, pathCommand, validBinary, ProviderBinaries, type Binary } from "./provider-binaries";

/**
 * Whether a provider's command has a newer version (docs/notch.md, «Aggiornamenti»).
 *
 * The installed version is READ from the install on disk; no provider command is run (not even
 * `--version`: some update themselves on any launch). The latest is asked of each provider's own
 * public channel with a plain GET that carries nothing of the person's (no cookie, no token, no
 * account, no machine name): the answer is a version number. At most once a day, and when
 * Settings › Providers opens (then at most once every ten minutes unless forced).
 * Only a separate, explicit local request may run an updater.
 */

export const CHECK_EVERY_MS = 24 * 60 * 60_000;
/** Settings › Providers opening asks again, but not more often than this. */
export const ASK_AGAIN_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 8000;
/** The most of an answer read: the channels answer in a few KB (npm's 3.5 KB is the largest). */
export const MAX_ANSWER_BYTES = 64 * 1024;

/**
 * A version, whole: up to four numeric parts and the usual suffix (`0.169.1`, `2.1.327`,
 * `1.4.23-R8977.1`), at most 64 characters. Anything else is unknown (null): a malformed
 * answer, a cache from elsewhere, a package file with something else in it.
 */
export function validVersion(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const v = value.trim().replace(/^v/i, "");
  return /^\d{1,6}(?:\.\d{1,6}){1,3}(?:-[0-9A-Za-z.]{1,40})?$/.test(v) ? v : null;
}

/** The answer's body, read with a bound while it arrives: past it the read stops and fails. */
export async function readBounded(response: Response, max = MAX_ANSWER_BYTES): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error("answer too large");
    }
    parts.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

interface Source {
  provider: VersionedProvider;
  label: string;
  via: ProviderVersion["via"];
  /** The channel: a URL, how to read the version from its answer, and the most of it read (`MAX_ANSWER_BYTES`). */
  latest: { url: string; read: (body: string) => string | undefined; max?: number };
  binary?: BinaryProvider;
  installed: (env: NodeJS.ProcessEnv, bin?: Binary | null) => Promise<string | null>;
}

const json = (field: string) => (body: string) => {
  const value = (JSON.parse(body) as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
};
const text = (body: string) => body.trim().split(/\s/)[0] || undefined;
/** PyPI's JSON API (`/pypi/<project>/json`): `info.version`, the project's latest release. */
export const pypiVersion = (body: string) => {
  const info = (JSON.parse(body) as { info?: { version?: unknown } } | null)?.info;
  return typeof info?.version === "string" ? info.version : undefined;
};
/**
 * The most of PyPI's answer for Mistral Vibe read: it lists every release's files (254 KB for 108
 * releases on 18 Dec 2026), its `info` first. Bounded all the same.
 */
export const PYPI_MAX_BYTES = 2 * 1024 * 1024;
/** Mistral's own installer (a uv tool install of `mistral-vibe`), run by the person in a terminal. */
export const MISTRAL_INSTALL_COMMAND = "curl -LsSf https://mistral.ai/vibe/install.sh | bash";
/** Signs Vibe in (a Mistral account, or an API key it keeps), in a terminal. */
export const MISTRAL_LOGIN_COMMAND = "vibe-acp --setup";

/** A small metadata file, or the end of a Bun executable. Never follow metadata
 * symlinks or read unbounded files, pipes or devices while inspecting the PATH. */
async function metadata(path: string, tail = false) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(() => null);
  if (!file) return "";
  try {
    const info = await file.stat();
    if (!info.isFile()) return "";
    const { size } = info;
    const limit = tail ? 1024 * 1024 : MAX_ANSWER_BYTES;
    if (!tail && size > limit) return "";
    const data = Buffer.alloc(Math.min(limit, size));
    const { bytesRead } = await file.read(data, 0, data.length, size - data.length);
    return data.toString("utf8", 0, bytesRead);
  } catch {
    return "";
  } finally {
    await file.close();
  }
}

/** The first `bytes` of a small regular file (never a link, pipe or device): a package's headers. */
async function head(path: string, bytes = 16 * 1024) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(() => null);
  if (!file) return "";
  try {
    if (!(await file.stat()).isFile()) return "";
    const data = Buffer.alloc(bytes);
    const { bytesRead } = await file.read(data, 0, bytes, 0);
    return data.toString("utf8", 0, bytesRead);
  } catch {
    return "";
  } finally {
    await file.close();
  }
}

/** A wheel's metadata folder for Mistral Vibe: `mistral_vibe-<version>.dist-info`. */
const MISTRAL_DIST = /^mistral_vibe-([^-]+)\.dist-info$/i;
/** The site-packages folders of a Python prefix: a venv's `lib/python3.x`, Windows' `Lib`, macOS' user `lib/python`. */
async function sitePackages(prefix: string) {
  const lib = join(prefix, "lib");
  const versions = (await readdir(lib).catch(() => [] as string[])).filter((name) => /^python\d+(\.\d+)?t?$/.test(name)).sort().reverse();
  return [...versions.map((name) => join(lib, name, "site-packages")), join(lib, "python", "site-packages"), join(prefix, "Lib", "site-packages")];
}
/** The version a site-packages holds of Mistral Vibe: its METADATA's `Version:` header, else its folder's name. */
async function distVersion(site: string) {
  let best: string | null = null;
  for (const name of await readdir(site).catch(() => [] as string[])) {
    const folder = MISTRAL_DIST.exec(name);
    if (!folder) continue;
    const text = await head(join(site, name, "METADATA"));
    // The headers end at the first empty line; the long description follows it.
    const headers = text.split(/\r?\n\r?\n/, 1)[0] ?? "";
    const named = /^Name:[ \t]*(\S+)[ \t]*$/im.exec(headers)?.[1];
    if (named && named.toLowerCase().replace(/[-_.]+/g, "-") !== "mistral-vibe") continue;
    const version = validVersion(/^Version:[ \t]*(\S+)[ \t]*$/im.exec(headers)?.[1]) ?? validVersion(folder[1]);
    if (version && (!best || compareVersions(version, best) > 0)) best = version;
  }
  return best;
}
/**
 * Mistral Vibe's installed version, read from its Python package's metadata on disk, never by
 * running Python: `vibe-acp` is a script in a Python environment's `bin` (uv's tool install, which
 * Mistral's installer makes, pipx, Homebrew's libexec, a venv), whose prefix and the prefix of the
 * interpreter its `#!` line names hold `site-packages/mistral_vibe-<version>.dist-info`. A Windows
 * launcher (uv's `.exe`) names no interpreter: uv's tool folder is read then. Homebrew's Cellar
 * folder says it last.
 */
export async function mistralVersion(bin: Binary, env: NodeJS.ProcessEnv): Promise<string | null> {
  const prefixes = [dirname(dirname(bin.real))];
  const interpreter = /^#![ \t]*(\S+)/.exec(await head(bin.real, 512))?.[1];
  // `#!/usr/bin/env python3` names no environment of its own.
  if (interpreter && isAbsolute(interpreter) && basename(interpreter) !== "env") prefixes.push(dirname(dirname(interpreter)));
  const home = homeOf(env);
  const uvTools = env.UV_TOOL_DIR?.trim() || (process.platform === "win32" ? env.APPDATA && join(env.APPDATA, "uv", "tools") : join(env.XDG_DATA_HOME?.trim() || (home ? join(home, ".local", "share") : ""), "uv", "tools"));
  if (uvTools && isAbsolute(uvTools) && /\.exe$/i.test(bin.real)) prefixes.push(join(uvTools, "mistral-vibe"));
  for (const prefix of new Set(prefixes))
    for (const site of await sitePackages(prefix)) {
      const version = await distVersion(site);
      if (version) return version;
    }
  return versionInPath(bin.real.replaceAll("\\", "/"), "mistral-vibe/");
}

/** The nearest package.json-like file up from a folder whose `version` names it (`name` matching). */
async function packageVersion(from: string, files: string[], name?: RegExp, levels = 5) {
  let dir = from;
  for (let i = 0; i < levels; i++) {
    for (const file of files) {
      try {
        const pkg = JSON.parse(await metadata(join(dir, file))) as { name?: string; version?: string };
        const version = validVersion(pkg.version);
        if (version && (!name || !pkg.name || name.test(pkg.name))) return version;
      } catch {
        /* not here */
      }
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** The version in a path's segments: `releases/0.169.1-aarch64-apple-darwin`, `grok-1.0.88`. */
export function versionInPath(path: string, prefix: string) {
  const match = new RegExp(`${prefix}(\\d+\\.\\d+\\.\\d+(?:-[A-Za-z0-9_.]+)?)`).exec(path);
  return match ? match[1]!.replace(/-(aarch64|x86_64|arm64)[\w-]*$/, "") : null;
}

async function diskVersion(provider: BinaryProvider, bin: Binary, env: NodeJS.ProcessEnv) {
  const dir = dirname(bin.real);
  const real = bin.real.replaceAll("\\", "/");
  switch (provider) {
    case "codex": {
      const version = await packageVersion(dir, ["codex-package.json", "package.json"], /codex/i)
        ?? versionInPath(real, "releases/") ?? versionInPath(real, "codex/");
      if (version || !real.includes("Codex.app/Contents/")) return version;
      const plist = await metadata(join(dir, "..", "Info.plist"));
      // The desktop app's marketing version is a separate release channel.
      return validVersion(/<key>CodexCLIVersion<\/key>\s*<string>([^<]+)<\/string>/i.exec(plist)?.[1]);
    }
    case "grok":
      return versionInPath(basename(real), "grok-") ?? await packageVersion(dir, ["package.json"], /grok/i);
    case "meta":
      return validVersion(await metadata(join(dirname(bin.path), ".muse-version")))
        ?? versionInPath(basename(real), "muse-bin-") ?? await packageVersion(dir, ["package.json"], /muse/i);
    case "opencode": {
      const version = versionInPath(real, "opencode/") ?? await packageVersion(dir, ["package.json"], /opencode/i);
      if (version) return version;
      // The official Bun single-file build embeds its user-agent near the trailer.
      const trailer = await metadata(bin.real, true);
      return validVersion(/--user-agent=opencode\/([^\s\0]+)/.exec(trailer)?.[1]);
    }
    case "mistral":
      return mistralVersion(bin, env);
  }
}

function diskSource(binary: BinaryProvider) {
  return {
    binary,
    async installed(env: NodeJS.ProcessEnv, bin?: Binary | null) {
      const active = bin === undefined ? (await discover(binary, env)).binary : bin;
      return active ? validVersion(await diskVersion(binary, active, env)) : null;
    },
  };
}

export const SOURCES: Source[] = [
  {
    provider: "codex",
    label: "Codex",
    via: "cli",
    // The installer's own channel is releases.openai.com (58 KB); npm says the same in 3.5 KB.
    latest: { url: "https://registry.npmjs.org/@openai/codex/latest", read: json("version") },
    ...diskSource("codex"),
  },
  {
    provider: "claude",
    label: "Claude Code",
    via: "cli",
    latest: { url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/latest", read: json("version") },
    async installed(env) {
      return (detectBundledClaudeSdk() ?? detectUserClaudeSdk(env))?.version ?? null;
    },
  },
  {
    provider: "grok",
    label: "Grok",
    via: "cli",
    latest: { url: "https://x.ai/cli/stable", read: text },
    ...diskSource("grok"),
  },
  {
    provider: "meta",
    label: "Muse",
    // Muse's launcher updates itself on any launch, at most once an hour.
    via: "self",
    latest: { url: "https://api.meta.ai/muse-code/channels/muse-stable", read: json("version") },
    ...diskSource("meta"),
  },
  {
    provider: "antigravity",
    label: "Antigravity",
    via: "cli",
    // The CLI's own release channel for this platform, the one Settings installs from.
    latest: { url: `${ANTIGRAVITY_CLI_MANIFEST_BASE}/${antigravityCliTarget()?.key ?? "darwin_arm64"}.json`, read: json("version") },
    // Cadrega's own install: its status says it (antigravity.ts), given by the server.
    installed: async () => null,
  },
  {
    provider: "opencode",
    label: "OpenCode",
    // `opencode upgrade`, or the person's package manager; Cadrega's own servers never update it.
    via: "cli",
    latest: { url: "https://registry.npmjs.org/opencode-ai/latest", read: json("version") },
    ...diskSource("opencode"),
  },
  {
    provider: "mistral",
    label: "Mistral Vibe",
    // Updated by the tool that installed it (uv, pipx, Homebrew): `cliPlan`.
    via: "cli",
    latest: { url: "https://pypi.org/pypi/mistral-vibe/json", read: pypiVersion, max: PYPI_MAX_BYTES },
    ...diskSource("mistral"),
  },
];

const savedSchema = z.object({
  checkedAt: z.number().nullable(),
  latest: z.record(z.string(), z.string()),
  errors: z.record(z.string(), z.string()).default({}),
});
type Saved = z.infer<typeof savedSchema>;

type Action = "install" | "update";
type Invocation = { file: string; args: string[] };
type Plan = { action: Action; command: string; invocation?: Invocation };
type Runner = (file: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) => Promise<void>;

/** No command text is parsed. The executable is an absolute path, the arguments
 * come only from the fixed choices below, and no project config is in the cwd. */
const runCli: Runner = (file, args, env, signal) => new Promise((resolve, reject) => {
  const launch = programLaunch(file, env);
  const child = person.execFile(launch.command, launchArgs(launch, args), {
    shell: false, cwd: env.HOME || homedir(), env: launchEnv(launch, env), signal,
    timeout: 180_000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024, encoding: "utf8",
  }, (error, _stdout, stderr) => {
    if (error) reject(Object.assign(error, { stderr }));
    else resolve();
  });
  child.stdin?.end();
});

/** Never forward a command line, terminal escape, home path, registry URL or credential. */
function updateFailure(error: unknown) {
  const e = error as { stderr?: unknown; code?: unknown; reason?: unknown; killed?: boolean } | null;
  if (e?.killed) return "CLI update timed out";
  if (e?.code === "CADREGA_WINDOWS_SHIM") {
    const reason = typeof e.reason === "string" && /^[a-z-]+$/.test(e.reason) ? `: ${e.reason}` : "";
    return `CLI update failed (CADREGA_WINDOWS_SHIM${reason})`;
  }
  const code = /\b(EACCES|EPERM|ENOSPC|ENOENT|EEXIST|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EINTEGRITY|E401|E403|E404|E429)\b/i
    .exec(String(e?.code) + " " + stripVTControlCharacters(String(e?.stderr).slice(0, 4096)))?.[1];
  return code ? "CLI update failed (" + code.toUpperCase() + ")" : "CLI update failed";
}

/**
 * Mistral Vibe updates with the tool that installed it, found by where its environment is: uv's
 * tool folder (Mistral's installer uses uv), pipx's venvs, Homebrew. Its install is Mistral's
 * installer, which the person runs (`MISTRAL_INSTALL_COMMAND`): nothing here pipes a download
 * into a shell. A private Collaudo home has no plan.
 */
async function mistralPlan(bin: Binary | null, env: NodeJS.ProcessEnv, isolated: boolean): Promise<Plan | undefined> {
  if (!bin || isolated) return;
  const real = bin.real.replaceAll("\\", "/");
  const plan = (name: string, args: string[], executable: Binary | null): Plan => ({
    action: "update", command: [name, ...args].join(" "),
    ...(executable ? { invocation: { file: executable.path, args } } : {}),
  });
  const home = homeOf(env);
  if (/\/uv\/tools\/mistral-vibe\//i.test(real)) {
    // uv's own installer puts it in ~/.local/bin, older ones in ~/.cargo/bin: maybe not on PATH.
    const extra = home ? [join(home, ".local", "bin"), join(home, ".cargo", "bin")] : [];
    return plan("uv", ["tool", "upgrade", "mistral-vibe"], await pathCommand("uv", { ...env, PATH: [...pathFolders(env), ...extra].join(delimiter) }));
  }
  if (/\/pipx\/venvs\/mistral-vibe\//i.test(real)) return plan("pipx", ["upgrade", "mistral-vibe"], await pathCommand("pipx", env));
  if (installMethod(bin) === "brew") return plan("brew", ["upgrade", "mistral-vibe"], await pathCommand("brew", env));
}

async function cliPlan(provider: BinaryProvider, bin: Binary | null, env: NodeJS.ProcessEnv, isolated: boolean): Promise<Plan | undefined> {
  if (provider === "mistral") return mistralPlan(bin, env, isolated);
  if (provider !== "codex" && provider !== "opencode") return;
  const pkg = provider === "codex" ? "@openai/codex@latest" : "opencode-ai@latest";
  const action = bin ? "update" : "install";
  const plan = (name: string, args: string[], executable: Binary | null): Plan => ({
    action, command: [name, ...args].join(" "),
    ...(executable ? { invocation: { file: executable.path, args } } : {}),
  });
  // In Collaudo even a Homebrew or standalone copy is shadowed by a private npm install.
  if (isolated) return plan("npm", ["install", "-g", pkg], await pathCommand("npm", env));
  if (!bin) {
    const npm = await pathCommand("npm", env);
    if (!npm) {
      const brew = await pathCommand("brew", env);
      if (brew) return plan("brew", ["install", provider], brew);
    }
    return plan("npm", ["install", "-g", pkg], npm);
  }
  switch (installMethod(bin)) {
    case "standalone":
      if (!await validBinary(provider, bin.path)) return;
      return plan(provider, [provider === "codex" ? "update" : "upgrade"], bin);
    case "brew": return plan("brew", ["upgrade", provider], await pathCommand("brew", env));
    case "pnpm": return plan("pnpm", ["add", "-g", pkg], await pathCommand("pnpm", env));
    case "bun": return plan("bun", ["add", "-g", pkg], await pathCommand("bun", env));
    case "npm": {
      const npm = await pathCommand("npm", env);
      // A global install under a different nvm/fnm Node would update the wrong copy.
      const prefix = /^(.*\/(?:\.nvm\/versions\/node\/[^/]+|fnm\/node-versions\/[^/]+\/installation))\//.exec(bin.real)?.[1];
      if (prefix && npm && !npm.real.startsWith(prefix + "/")) return;
      return plan("npm", ["install", "-g", pkg], npm);
    }
  }
}

type Details = Omit<ProviderVersion, "provider" | "via" | "label" | "newer" | "latest">;
type Inspection = { details: Details; invocation?: Invocation };
type Progress = Pick<ProviderVersion, "updating" | "updatePhase" | "updateError" | "updateDetail">;

export interface ProviderVersionOptions {
  dataDir: string;
  env?: NodeJS.ProcessEnv;
  /** The fetch to ask the channels with (tests give their own). */
  fetch?: typeof fetch;
  now?: () => number;
  /** Antigravity's installed version, from its own service. */
  antigravityVersion?: () => Promise<string | undefined>;
  antigravityStatus?: () => Promise<AntigravityStatus>;
  installAntigravity?: (onInstalling: () => void) => Promise<unknown>;
  binaries?: ProviderBinaries;
  runner?: Runner;
  onInstalledChanged?: () => void | Promise<void>;
  readOnly?: boolean;
  isolatedHome?: string;
  /** No asking at all (CADREGA_PROVIDER_VERSIONS=0, tests). */
  offline?: boolean;
  sources?: Source[];
}

/** The core's version checker: read, cached in the data dir, told to every window by push. */
export class ProviderVersionService {
  readonly listeners = new Set<(push: ProviderVersionsPush) => void>();
  private file;
  private saved: Saved = { checkedAt: null, latest: {}, errors: {} };
  private loaded: Promise<void> | null = null;
  private checking: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** The first look, a minute after start: kept so that closing stops it (review N7). */
  private first: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  /** The check under way, stopped by `close`. */
  private abort: AbortController | null = null;
  private installed = new Map<VersionedProvider, Details>();
  private progress = new Map<VersionedProvider, Progress>();
  private busy = new Set<VersionedProvider>();
  private shutdown = new AbortController();
  private scan = Promise.resolve();
  private binaries: ProviderBinaries;
  private readonly now: () => number;
  private readonly sources: Source[];

  constructor(private options: ProviderVersionOptions) {
    this.binaries = options.binaries ?? new ProviderBinaries(options.dataDir);
    this.file = jsonFile(options.dataDir, "provider-versions", savedSchema);
    this.now = options.now ?? (() => Date.now());
    this.sources = options.sources ?? SOURCES;
  }

  /** Starts the daily look: once a check is a day old, and a first one a minute after start if due. */
  start() {
    if (this.timer || this.options.offline) return;
    const due = async () => {
      await this.load();
      if (this.saved.checkedAt === null || this.now() - this.saved.checkedAt >= CHECK_EVERY_MS) await this.check();
    };
    this.first = setTimeout(() => {
      this.first = null;
      void due().catch(() => {});
    }, 60_000);
    this.first.unref?.();
    this.timer = setInterval(() => void due().catch(() => {}), 60 * 60_000);
    this.timer.unref?.();
  }

  /** Ends when the check under way, if any, has ended (after a `close`, with nothing more written). */
  settled(): Promise<void> {
    return this.checking ?? Promise.resolve();
  }

  /** Nothing more is asked: the first look and the daily one stop, a check under way is stopped. */
  close() {
    this.closed = true;
    if (this.first) clearTimeout(this.first);
    this.first = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abort?.abort();
    this.shutdown.abort();
  }

  /** The versions as last read; `ask`: Settings › Providers opened, look again unless it was a moment ago. */
  async read(ask = false, force = false): Promise<ProviderVersions> {
    await this.load();
    await this.readInstalled();
    if ((ask || force) && !this.options.offline && !this.closed && (force || this.saved.checkedAt === null || this.now() - this.saved.checkedAt >= ASK_AGAIN_MS)) void this.check();
    return this.snapshot();
  }

  /** Asks every channel once (one check at a time), saves, and tells the windows. */
  check(): Promise<void> {
    if (this.options.offline || this.closed) return Promise.resolve();
    this.checking ??= this.run().finally(() => {
      this.checking = null;
      this.tell();
    });
    this.tell();
    return this.checking;
  }

  private async run() {
    // Made before the first wait, so that a `close()` while the cache is read stops it (review R1).
    const abort = (this.abort = new AbortController());
    await this.load();
    if (abort.signal.aborted || this.closed) return;
    const fetcher = this.options.fetch ?? fetch;
    const latest: Record<string, string> = { ...this.saved.latest };
    const errors: Record<string, string> = {};
    await Promise.all(
      this.sources.map(async (s) => {
        try {
          if (abort.signal.aborted) throw new Error("closed");
          const response = await fetcher(s.latest.url, {
            method: "GET",
            credentials: "omit",
            redirect: "follow",
            headers: { accept: "application/json, text/plain" },
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          // Read with a bound; a version only as a whole short version string, else unknown.
          let read: string | undefined;
          try {
            read = s.latest.read(await readBounded(response, s.latest.max));
          } catch (error) {
            if (error instanceof Error && error.message === "answer too large") throw error;
            read = undefined;
          }
          const version = validVersion(read);
          if (!version) throw new Error("no version in the answer");
          latest[s.provider] = version;
        } catch (error) {
          errors[s.provider] = error instanceof Error ? error.message.slice(0, 120) : "failed";
        }
      }),
    );
    if (this.closed) return;
    this.abort = null;
    this.saved = { checkedAt: this.now(), latest, errors };
    await this.readInstalled();
    // Closed while the installed versions were read: nothing is written any more.
    if (this.closed) return;
    await this.file.save(this.saved).catch(() => {});
  }

  private environment() {
    const env = this.options.env ?? personEnvironment();
    const home = this.options.isolatedHome;
    if (!home) return env;
    const prefix = join(home, ".local");
    // person.execFile merges into the parent environment. Mask inherited npm overrides explicitly.
    const cleared = Object.fromEntries(Object.keys({ ...personEnvironment(), ...env })
      .filter(key => /^npm_config_/i.test(key)).map(key => [key, undefined]));
    return {
      ...env, ...cleared, HOME: home,
      PATH: [join(prefix, "bin"), ...pathFolders(env)].join(delimiter),
      NPM_CONFIG_PREFIX: prefix, NPM_CONFIG_CACHE: join(home, ".npm"),
      NPM_CONFIG_USERCONFIG: join(home, ".npmrc"),
    };
  }

  private async inspect(s: Source, env: NodeJS.ProcessEnv): Promise<Inspection> {
    const details: Details = {
      runtimeAvailable: false, loginCommand: null,
      installed: null, binaryPath: null, customBinaryPath: null, alternateBinaries: [],
      canInstall: false, canUpdate: false, updateCommand: null, installCommand: null,
    };
    if (s.provider === "claude") {
      const bundled = detectBundledClaudeSdk();
      const sdk = bundled ?? detectUserClaudeSdk(env);
      details.installed = validVersion(sdk?.version);
      details.runtimeAvailable = !!sdk;
      details.installMethod = bundled ? "cadrega" : sdk ? "npm" : null;
      if (bundled) return { details };
      details.binaryPath = sdk?.dir ?? null;
      const prefix = getClaudeSdkInstallDir();
      const npm = await pathCommand("npm", env);
      const invocation = npm && prefix && !this.options.readOnly ? {
        file: npm.path, args: ["install", "--prefix", prefix, "--no-audit", "--no-fund", CLAUDE_SDK_PACKAGE + "@latest"],
      } : undefined;
      if (sdk) {
        details.updateCommand = "npm install -g " + CLAUDE_SDK_PACKAGE + "@latest";
        const latest = this.saved.latest.claude;
        details.canUpdate = !!(invocation && latest && details.installed && compareVersions(latest, details.installed) > 0);
      } else {
        details.installCommand = "npm install -g " + CLAUDE_SDK_PACKAGE;
        details.canInstall = !!invocation;
      }
      return { details, invocation };
    }
    if (s.provider === "antigravity") {
      const status = await this.options.antigravityStatus?.();
      details.installed = validVersion(status?.version ?? await this.options.antigravityVersion?.());
      details.runtimeAvailable = status?.installed ?? !!details.installed;
      details.binaryPath = status?.binary ?? null;
      details.installMethod = "cadrega";
      const available = !!this.options.installAntigravity && !this.options.readOnly && !env.CADREGA_ANTIGRAVITY_BINARY;
      if (status?.installed || details.installed) details.canUpdate = available;
      else details.canInstall = available;
      return { details };
    }
    if (!s.binary) {
      details.installed = validVersion(await s.installed(env));
      details.runtimeAvailable = !!details.installed;
      details.installMethod = s.via === "cadrega" ? "cadrega" : "unknown";
      return { details };
    }

    const custom = this.binaries.configured(s.binary);
    const { binary, alternatives, override } = await discover(s.binary, env, custom);
    details.runtimeAvailable = !!binary;
    details.loginCommand = { codex: null, opencode: "opencode auth login", grok: "grok login", meta: "muse login", mistral: MISTRAL_LOGIN_COMMAND }[s.binary];
    if (!binary && s.binary === "grok") details.installCommand = "curl -fsSL https://x.ai/cli/install.sh | bash";
    if (!binary && s.binary === "mistral") details.installCommand = MISTRAL_INSTALL_COMMAND;
    details.customBinaryPath = custom ?? null;
    details.binaryPath = binary?.path ?? null;
    const installed = await s.installed(env, binary);
    details.installed = installed;
    details.installMethod = binary ? installMethod(binary) : null;
    if (details.installMethod === "unknown" && (s.binary === "grok" || s.binary === "meta")) details.installMethod = "self";
    details.alternateBinaries = await Promise.all(alternatives.map(async bin => {
      const version = await s.installed(env, bin);
      return { path: bin.path, source: binarySource(bin), version, newer: !!installed && !!version && compareVersions(version, installed) > 0 };
    }));
    // A broken explicit override is never repaired by installing over another copy.
    const plan = override !== undefined && (!binary || this.options.isolatedHome) ? undefined : await cliPlan(s.binary, binary, env, !!this.options.isolatedHome);
    const invocation = this.options.readOnly ? undefined : plan?.invocation;
    if (plan?.action === "install") {
      details.installCommand = plan.command;
      details.canInstall = !!invocation;
    } else if (plan) {
      details.updateCommand = plan.command;
      details.canUpdate = !!invocation;
    }
    return { details, invocation };
  }

  private readInstalled() {
    // A scan begun before a selection or upgrade cannot overwrite the subsequent refresh.
    return this.scan = this.scan.then(async () => {
      const env = this.environment();
      await Promise.all(this.sources.map(async s => {
        try {
          const prev = this.installed.get(s.provider);
          const next = (await this.inspect(s, env)).details;
          this.installed.set(s.provider, next);
          if (!this.busy.has(s.provider) && prev && !prev.runtimeAvailable && next.runtimeAvailable) {
            if (s.provider === "claude") resetClaudeSdkLoader();
            if (this.progress.get(s.provider)?.updatePhase === "error") this.progress.delete(s.provider);
          }
        } catch {
          this.installed.set(s.provider, { installed: null, runtimeAvailable: false, loginCommand: null, canInstall: false, canUpdate: false });
        }
      }));
    });
  }

  private lock(provider: VersionedProvider) {
    if (this.closed || this.options.readOnly) throw new Error("CLI changes unavailable");
    if (this.busy.has(provider)) throw new Error("CLI change already in progress");
    this.busy.add(provider);
  }

  private async changed() {
    await this.readInstalled();
    if (!this.closed) await this.options.onInstalledChanged?.();
  }

  async setBinary(provider: BinaryProvider, path: string | null): Promise<ProviderVersions> {
    this.lock(provider);
    try {
      await this.load();
      await this.binaries.set(provider, path);
      this.progress.delete(provider);
      await this.changed();
      this.tell();
      return this.snapshot();
    } finally {
      this.busy.delete(provider);
    }
  }

  async update(provider: VersionedProvider, action: Action = "update"): Promise<ProviderVersions> {
    this.lock(provider);
    let updateDetail = provider === "claude" ? CLAUDE_SDK_PACKAGE : provider;
    const phase = (updatePhase: NonNullable<ProviderVersion["updatePhase"]>, updateError?: string) => {
      const updating = updatePhase !== "done" && updatePhase !== "error";
      this.progress.set(provider, { updating, updatePhase, updateDetail, ...(updateError ? { updateError } : {}) });
      this.tell();
    };
    try {
      phase("checking");
      await this.load();
      const env = this.environment();
      const source = this.sources.find(s => s.provider === provider);
      if (!source) throw new Error("Unknown provider");
      // Recompute from disk, never trust an old snapshot or accept argv from the caller.
      const { details, invocation } = await this.inspect(source, env);
      this.installed.set(provider, details);
      if (this.closed || !(action === "install" ? details.canInstall : details.canUpdate))
        throw new Error("CLI action unavailable");
      const latest = this.saved.latest[provider];
      if (details.installed && latest) updateDetail = details.installed + " → " + latest;
      try {
        phase("downloading");
        let installing = false;
        const onInstalling = () => {
          if (!installing) phase("installing");
          installing = true;
        };
        if (provider === "antigravity") {
          await this.options.installAntigravity!(onInstalling);
        } else if (invocation) {
          if (this.options.isolatedHome) await mkdir(join(this.options.isolatedHome, ".local", "bin"), { recursive: true, mode: 0o700 });
          if (provider === "claude") await mkdir(getClaudeSdkInstallDir()!, { recursive: true, mode: 0o700 });
          const dir = dirname(invocation.file);
          const paths = pathFolders(env);
          let launch = env;
          if (/^npm(\.cmd|\.exe)?$/i.test(basename(invocation.file))) {
            const node = await executable(join(dir, process.platform === "win32" ? "node.exe" : "node"))
              ?? await pathCommand("node", env);
            const first = node ? [dir, dirname(node.path)] : [dir];
            launch = { ...env, PATH: [...new Set([...first, ...paths])].join(delimiter) };
          }
          // A package manager does both in one process. Show installation once it takes over.
          const running = (this.options.runner ?? runCli)(invocation.file, invocation.args, launch, this.shutdown.signal);
          onInstalling();
          await running;
        } else throw new Error("Missing CLI");
        onInstalling();
        if (provider === "claude") resetClaudeSdkLoader();
        phase("verifying");
        await this.readInstalled();
        const current = this.installed.get(provider);
        if (!current?.runtimeAvailable) {
          phase("error", "CLI executable not found after setup");
        } else if (provider === "claude" && !await claudeSdkAvailable(env)) {
          phase("error", "Claude SDK could not be loaded after setup");
        } else if (latest && details.installed && details.installed === current.installed && compareVersions(latest, details.installed) > 0) {
          phase("error", "Active CLI version did not change");
        } else {
          phase("refreshing");
          if (!this.closed) await this.options.onInstalledChanged?.();
          phase("done");
        }
      } catch (error) {
        await this.readInstalled();
        phase("error", updateFailure(error));
      }
      return this.snapshot();
    } catch (error) {
      phase("error", "CLI action unavailable");
      throw error;
    } finally {
      this.busy.delete(provider);
    }
  }

  private load() {
    this.loaded ??= Promise.all([this.file.get().catch(() => null), this.options.binaries ? undefined : this.binaries.load()])
      .then(([saved]) => {
        // Only versions read as versions: a cache written elsewhere cannot put anything else in the windows.
        if (saved)
          this.saved = {
            ...saved,
            latest: Object.fromEntries(Object.entries(saved.latest).flatMap(([k, v]) => (validVersion(v) ? [[k, validVersion(v)!]] : []))),
          };
      })
      .catch(() => {});
    return this.loaded;
  }

  snapshot(): ProviderVersions {
    return {
      checkedAt: this.saved.checkedAt,
      checking: !!this.checking,
      versions: this.sources.map((s) => {
        const details = this.installed.get(s.provider);
        const installed = details?.installed ?? null;
        const latest = this.saved.latest[s.provider] ?? null;
        return {
          ...details,
          ...(this.progress.get(s.provider) ?? { updating: false, updatePhase: "idle" as const }),
          provider: s.provider,
          label: s.label,
          installed,
          latest,
          via: s.provider === "claude" && details?.installMethod === "cadrega" ? "cadrega" : s.via,
          newer: !!installed && !!latest && compareVersions(latest, installed) > 0,
          ...(this.saved.errors[s.provider] ? { error: this.saved.errors[s.provider] } : {}),
        };
      }),
    };
  }

  private tell() {
    if (this.closed) return;
    const push: ProviderVersionsPush = { type: "provider.versions", versions: this.snapshot() };
    for (const l of this.listeners) l(push);
  }
}
