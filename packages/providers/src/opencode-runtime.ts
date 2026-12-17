import { binaryOverride } from "./provider-binary";
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join } from "node:path";
import { homeOf, pathFolders, programFile, programFiles } from "./program-path";
import { launchArgs, launchEnv, programLaunch } from "./windows-shim";
import { randomBytes } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { person } from "../../shared/src/processes";
import { personEnvironment } from "../../shared/src/person-environment";
import { holdTree, identify, ownerChat } from "../../terminal/src/held";
import type { ProcessIdentity } from "../../terminal/src/processes";
import { reportLeftovers } from "../../terminal/src/leftovers";

/**
 * OpenCode 1.x as a per-chat loopback server (`opencode serve`), the one process a Cadrega chat's
 * session talks to over HTTP + SSE (opencode-client.ts). Only the wire of 1.x lives behind this
 * file and the client: a future OpenCode 2 runtime replaces them, never the normalizer or session.
 *
 * Ground truth (OpenCode 1.19.6, verified on the wire, docs in the W9 protocol study):
 * - `serve --hostname 127.0.0.1 --port 0` binds 4096 when free, else a random port: the port is
 *   always read from the one stdout line `opencode server listening on http://127.0.0.1:<port>`.
 * - Without OPENCODE_SERVER_PASSWORD the server answers everyone: one is always set, random, in
 *   memory, with the username `opencode` (HTTP Basic). Inherited ones are dropped.
 * - stdout/stderr are drained for the life of the process (a full pipe stalls it).
 * - A busy shared database (`SQLITE_BUSY`, `database is locked`) at start is retried.
 */

/** T3 Code's floor: older servers lack prompt_async/permission replies as used here. */
export const OPENCODE_MIN_VERSION = "1.14.19";
const READY = /server listening on\s+(https?:\/\/[^\s]+)/;
const DATABASE_LOCKED = /SQLITE_BUSY|database is locked/i;
const READY_TIMEOUT_MS = 30_000;

/** Environment names of Cadrega's own knobs and of what must never reach the server from outside. */
const DROPPED = new Set([
  "OPENCODE_SERVER_PASSWORD",
  "OPENCODE_SERVER_USERNAME",
  // Cadrega's own Electron/Node runtime switches never reach the person's tool.
  "ELECTRON_RUN_AS_NODE",
  "CHROME_CRASHPAD_PIPE_NAME",
]);

/** The URL of the ready line in what stdout said so far (4096 or any other port: always read, never assumed). */
export function opencodeReadyUrl(stdout: string): string | undefined {
  return READY.exec(stdout)?.[1];
}

/** A version's numeric parts, for comparison: `1.19.6` → [1, 19, 6]; anything else null. */
export function opencodeVersionParts(value: string | undefined | null): number[] | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(value ?? "");
  return match ? match.slice(1, 4).map(Number) : null;
}
export function opencodeVersionAtLeast(version: string | undefined | null, floor = OPENCODE_MIN_VERSION) {
  const a = opencodeVersionParts(version), b = opencodeVersionParts(floor)!;
  if (!a) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return true;
}

async function executable(path: string) {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The person's `opencode`: CADREGA_OPENCODE_BINARY when set (and only it), else the first on their
 * PATH, else the official installer's `~/.opencode/bin/opencode`. Undefined: not installed. On
 * Windows a PATH folder offers `opencode.exe` first, then npm's `opencode.cmd`, which is started
 * without a shell (windows-shim.ts, at each start below).
 */
export async function findOpencodeBinary(env: NodeJS.ProcessEnv = personEnvironment(), platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  const override = binaryOverride("opencode", env);
  if (override !== undefined) return isAbsolute(override) && (await executable(override)) ? override : undefined;
  // The installer's folder only under the environment's own HOME: an environment without one finds nothing there.
  // Windows: PATH in any case (`Path`), opencode.exe then opencode.cmd, USERPROFILE without a HOME (program-path.ts).
  const names = programFiles("opencode", env, platform);
  const home = homeOf(env, platform);
  const candidates = [
    ...pathFolders(env, platform).filter((dir) => dir && isAbsolute(dir)).flatMap((dir) => names.map((name) => join(dir, name))),
    ...(home && isAbsolute(home) ? [join(home, ".opencode", "bin", programFile("opencode", platform))] : []),
  ];
  for (const path of candidates) if (await executable(path)) return path;
  return undefined;
}

/** The environment of a probe (`--version`, `models`): never an update, never a catalog fetch. */
export function opencodeProbeEnvironment(env: NodeJS.ProcessEnv = personEnvironment()): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) if (!DROPPED.has(key.toUpperCase()) && value !== undefined) out[key] = value;
  out.OPENCODE_DISABLE_AUTOUPDATE = "1";
  if (env.CADREGA_OPENCODE_DISABLE_MODELS_FETCH !== "0") out.OPENCODE_DISABLE_MODELS_FETCH = "1";
  out.OPENCODE_CLIENT = "cadrega";
  return out;
}

const versions = new Map<string, { mtime: number; version: Promise<string | undefined> }>();
/** `opencode --version`, once per binary file (its mtime): a probe that can never update or hang. */
export async function opencodeVersion(binary: string, env: NodeJS.ProcessEnv = personEnvironment()): Promise<string | undefined> {
  const mtime = await stat(binary).then((s) => s.mtimeMs, () => -1);
  const cached = versions.get(binary);
  if (cached && cached.mtime === mtime) return cached.version;
  const probe = opencodeProbeEnvironment(env);
  // Windows: npm's opencode.cmd read, its script started by node.exe (windows-shim.ts); a shim that
  // cannot be read so throws here, before anything is kept.
  const launch = programLaunch(binary, person.env(probe));
  const version = new Promise<string | undefined>((resolve) => {
    person.execFile(launch.command, launchArgs(launch, ["--version"]), { env: launchEnv(launch, probe), timeout: 10_000, maxBuffer: 64 * 1024 }, (error, stdout) => {
      const parts = error ? null : /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(String(stdout));
      resolve(parts?.[1]);
    });
  });
  versions.set(binary, { mtime, version });
  const value = await version;
  if (value === undefined) versions.delete(binary);
  return value;
}

/**
 * The server's environment: the person's, with Cadrega's MCP servers merged into whatever inline
 * config they already set (OPENCODE_CONFIG_CONTENT is OpenCode's highest-priority layer, merged
 * deeply over ~/.config/opencode and the project's own, which are never written).
 */
export function opencodeServerEnvironment(
  base: NodeJS.ProcessEnv,
  password: string,
  config: Record<string, unknown> | undefined,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) if (!DROPPED.has(key.toUpperCase()) && value !== undefined) out[key] = value;
  if (config && Object.keys(config).length) {
    let theirs: Record<string, any> = {};
    try {
      const parsed = base.OPENCODE_CONFIG_CONTENT ? JSON.parse(base.OPENCODE_CONFIG_CONTENT) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) theirs = parsed;
    } catch {
      /* not JSON: OpenCode would refuse it too; Cadrega's config replaces it */
    }
    const merged: Record<string, any> = { ...theirs, ...config };
    for (const key of ["mcp", "provider", "agent"])
      if (theirs[key] && typeof theirs[key] === "object" && config[key] && typeof config[key] === "object")
        merged[key] = { ...theirs[key], ...(config[key] as object) };
    out.OPENCODE_CONFIG_CONTENT = JSON.stringify(merged);
  }
  out.OPENCODE_SERVER_PASSWORD = password;
  out.OPENCODE_DISABLE_AUTOUPDATE = "1";
  out.OPENCODE_CLIENT = "cadrega";
  return out;
}

/** Secrets and credentials out of a text that may be shown (an error, a log line). */
export function redactOpencode(text: string, secrets: readonly string[] = []) {
  let out = text;
  for (const secret of secrets) if (secret && secret.length >= 6) out = out.split(secret).join("[REDACTED]");
  return out
    .replace(/(authorization\s*[:=]\s*)(basic|bearer)\s+[^\s"',]+/gi, "$1$2 [REDACTED]")
    .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]")
    .replace(/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD))=([^\s"']+)/g, "$1=[REDACTED]");
}

export interface OpenCodeServerOptions {
  binary: string;
  cwd: string;
  /** The person's environment with the call's additions (`CADREGA_PROCESS_OWNER`, history CLI). */
  env: NodeJS.ProcessEnv;
  /** Inline config: Cadrega's MCP servers. */
  config?: Record<string, unknown>;
  /** `--pure`: no external plugins (built-in ones stay). Default on; CADREGA_OPENCODE_PURE=0 turns it off. */
  pure?: boolean;
  readyTimeoutMs?: number;
  signal?: AbortSignal;
}

/** One `opencode serve` of one Cadrega chat: started, health-checked, ended with its whole tree. */
export class OpenCodeServer {
  readonly password = randomBytes(32).toString("base64url");
  url = "";
  version = "";
  private child?: ChildProcess;
  private stderr = "";
  private closing?: Promise<void>;
  private ending = false;
  private identity: Promise<ProcessIdentity | undefined> = Promise.resolve(undefined);
  private owner?: string;
  /** The server ended by itself (a crash, a kill from outside): the chat's session is unusable. */
  onExit?: (error: Error) => void;
  private constructor(private options: OpenCodeServerOptions) {}

  /** Started and answering; a locked shared database at start is tried again, three times in all. */
  static async start(options: OpenCodeServerOptions): Promise<OpenCodeServer> {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      options.signal?.throwIfAborted();
      const server = new OpenCodeServer(options);
      try {
        await server.launch();
        return server;
      } catch (error) {
        last = error;
        await server.close().catch(() => {});
        if (!(error instanceof Error && DATABASE_LOCKED.test(error.message))) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
    throw last;
  }

  get pid() {
    return this.child?.pid;
  }
  private exited() {
    return !this.child || this.child.exitCode !== null || this.child.signalCode !== null;
  }
  /** The tail of stderr, credentials removed. */
  diagnostics() {
    return redactOpencode(this.stderr.trim(), [this.password]).slice(-2000);
  }
  /** HTTP Basic, username `opencode`. */
  get authorization() {
    return `Basic ${Buffer.from(`opencode:${this.password}`).toString("base64")}`;
  }

  private async launch() {
    const { binary, cwd, readyTimeoutMs = READY_TIMEOUT_MS, signal } = this.options;
    const env = opencodeServerEnvironment(this.options.env, this.password, this.options.config);
    this.owner = typeof env.CADREGA_PROCESS_OWNER === "string" ? env.CADREGA_PROCESS_OWNER : undefined;
    const pure = this.options.pure ?? env.CADREGA_OPENCODE_PURE !== "0";
    const args = ["serve", "--hostname", "127.0.0.1", "--port", "0", ...(pure ? ["--pure"] : [])];
    // Windows: npm's opencode.cmd read, its script started by node.exe, never through cmd (windows-shim.ts).
    const launch = programLaunch(binary, person.env(env), { cwd });
    const child = person.spawn(launch.command, launchArgs(launch, args), { cwd, env: launchEnv(launch, env), stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    if (this.owner) this.identity = identify(child.pid, () => !this.exited());
    child.stderr!.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-8000);
    });
    let stdout = "";
    const url = await new Promise<string>((resolve, reject) => {
      let settled = false;
      const done = (error?: Error, value?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        error ? reject(error) : resolve(value!);
      };
      const aborted = () => done(new Error("OpenCode start was cancelled"));
      const timer = setTimeout(
        () => done(new Error(`OpenCode did not start within ${Math.round(readyTimeoutMs / 1000)} s. ${this.diagnostics()}`.trim())),
        readyTimeoutMs,
      );
      signal?.addEventListener("abort", aborted, { once: true });
      // stdout is read for the ready line, then drained for the life of the process.
      child.stdout!.on("data", (chunk: Buffer) => {
        if (settled) return;
        stdout = (stdout + chunk.toString()).slice(-8000);
        const ready = opencodeReadyUrl(stdout);
        if (ready) done(undefined, ready);
      });
      child.once("error", (error) => done(new Error(`OpenCode could not be started: ${error.message}`)));
      child.once("exit", (code, sig) =>
        done(new Error(`OpenCode exited before it was ready (${sig ?? code}). ${this.diagnostics()}`.trim())),
      );
    });
    const parsed = new URL(url);
    if (parsed.hostname !== "127.0.0.1" || parsed.protocol !== "http:")
      throw new Error("OpenCode is not listening on this Mac's loopback only");
    this.url = parsed.origin;
    child.on("exit", (code, sig) => {
      if (this.ending) return;
      if (this.owner) {
        const namespace = this.owner.slice(0, this.owner.indexOf(":"));
        void reportLeftovers(namespace, "left by a session that ended by itself", {
          conversationId: ownerChat({ CADREGA_PROCESS_OWNER: this.owner }),
        }).catch(() => {});
      }
      this.onExit?.(new Error(`OpenCode exited (${sig ?? code}). ${this.diagnostics()}`.trim()));
    });
    const health = await fetch(`${this.url}/global/health`, {
      headers: { Authorization: this.authorization, Accept: "application/json" },
      signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]),
    });
    if (!health.ok) throw new Error(`OpenCode health check failed (HTTP ${health.status})`);
    const body = (await health.json().catch(() => ({}))) as { healthy?: unknown; version?: unknown };
    if (body.healthy !== true) throw new Error("OpenCode reported itself unhealthy");
    this.version = typeof body.version === "string" ? body.version : "";
    if (!opencodeVersionAtLeast(this.version))
      throw new Error(`OpenCode ${this.version || "(unknown version)"} is too old for Cadrega: update it to ${OPENCODE_MIN_VERSION} or later.`);
  }

  /**
   * TERM, KILL at 1.5 s, and no longer waiting for an exit that is not reported. Its tree is
   * recorded first (held.ts): what it started (MCP servers, a command of the agent's) is ended
   * once it has gone.
   */
  close(): Promise<void> {
    return (this.closing ??= this.end());
  }
  private async end() {
    this.ending = true;
    const child = this.child;
    if (!child?.pid || this.exited()) return;
    const identity = this.owner ? await this.identity : undefined;
    const release = await holdTree(child.pid, this.owner ? ownerChat({ CADREGA_PROCESS_OWNER: this.owner }) : undefined, {}, {
      alive: () => !this.exited(),
      ...(identity ? { identity } : {}),
    }).catch(() => undefined);
    if (this.exited()) {
      void release?.(Promise.resolve());
      return;
    }
    const ended = new Promise<void>((resolve) => {
      let killing: ReturnType<typeof setTimeout> | undefined, giving: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(killing);
        clearTimeout(giving);
        child.off("exit", done);
        resolve();
      };
      child.once("exit", done);
      killing = setTimeout(() => {
        if (!this.exited()) child.kill("SIGKILL");
        giving = setTimeout(done, 1000);
      }, 1500);
      child.kill("SIGTERM");
    });
    void release?.(ended);
    await ended;
  }
}
