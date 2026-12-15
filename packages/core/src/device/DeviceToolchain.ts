import { t } from "@cadrega/i18n";
import { person } from "../../../shared/src/processes";
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { CommandRunner, CommandRunOptions, CommandResult } from "./DeviceHost";
import versions from "./deviceToolVersions.json" with { type: "json" };
import deviceToolLock from "./deviceToolLock.json" with { type: "json" };
import { currentPlatform, installPackage, NpmInstallError, type InstallLock, type TargetPlatform } from "./npmInstaller";
import { RegistryClient, RegistryError } from "./npmRegistry";
import { UnsafeTarballError } from "./npmTarball";

export const DEVICE_HUB_PACKAGE = "expo-device-hub";
export const DEVICE_HUB_VERSION: string = versions[DEVICE_HUB_PACKAGE];
export const AGENT_DEVICE_PACKAGE = "agent-device";
export const AGENT_DEVICE_VERSION: string = versions[AGENT_DEVICE_PACKAGE];

const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const SENTINEL_NAME = ".install-complete";
/**
 * The sentinel's format. 1 was the bare version an older Cadrega (through `npm install`) wrote: such
 * a tree is never taken as installed, but replaced (`installTool`).
 */
export const SENTINEL_FORMAT = 2;

export interface DeviceToolSpec {
  readonly name: string;
  readonly version: string;
  readonly entry: readonly string[];
}

export const HUB_SPEC: DeviceToolSpec = {
  name: DEVICE_HUB_PACKAGE,
  version: DEVICE_HUB_VERSION,
  entry: ["dist", "server", "cli.mjs"],
};

export const AGENT_DEVICE_SPEC: DeviceToolSpec = {
  name: AGENT_DEVICE_PACKAGE,
  version: AGENT_DEVICE_VERSION,
  entry: ["bin", "agent-device.mjs"],
};

/**
 * Every package each tool's tree may hold, pinned (version and sha512): deviceToolLock.json, made by
 * `node scripts/device-tools-lock.mjs` whenever deviceToolVersions.json changes.
 */
export type DeviceToolLock = Readonly<Record<string, InstallLock>>;
export const DEVICE_TOOL_LOCK: DeviceToolLock = Object.fromEntries(
  Object.entries(deviceToolLock as Record<string, unknown>).filter(([key]) => !key.startsWith("//")),
) as DeviceToolLock;

/** A value as JSON with its keys sorted at every level: the same lock, the same text. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** The fingerprint of one tool's lock entries: `sha256-<base64>` of their canonical JSON. */
export function lockFingerprint(lock: InstallLock): string {
  return `sha256-${createHash("sha256").update(canonicalJson(lock)).digest("base64")}`;
}

/**
 * What `.install-complete` holds for `spec` installed from `lock` for `platform`: the format, the
 * tool, its lock's fingerprint and the platform. Anything else (an older version's bare version, a
 * tree of another lock or another Mac) is not this installation.
 */
export function sentinelText(spec: DeviceToolSpec, lock: InstallLock, platform: TargetPlatform): string {
  return `${JSON.stringify({
    format: SENTINEL_FORMAT,
    tool: `${spec.name}@${spec.version}`,
    lock: lockFingerprint(lock),
    platform: `${platform.os}-${platform.cpu}${platform.libc ? `-${platform.libc}` : ""}`,
  })}\n`;
}

export interface DeviceToolPaths {
  readonly installDir: string;
  readonly entryPath: string;
  readonly sentinelPath: string;
}

export interface DeviceToolchainOptions {
  /** Cadrega data directory (`<cadregaDataDir>`). Tools install under `<dataDir>/device-tools/`. */
  readonly dataDir: string;
  /** Platform override for tests (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Executable runner override for tests (defaults to `execFile` without shell). */
  readonly run?: CommandRunner;
  /** Node binary override (defaults to `process.execPath`). */
  readonly nodePath?: string;
  /** npm registry base URL (tests; defaults to the person's `npm_config_registry` if https, else npm's). */
  readonly registry?: string;
  /** Certificates to trust for the registry instead of the defaults (tests). */
  readonly registryCa?: string | readonly string[];
  /** Tests only: accept a plain-http registry on loopback (default false: https only). */
  readonly registryAllowInsecureLocalhost?: boolean;
  /** Environment the proxy and extra certificates are read from (defaults to the person's). */
  readonly networkEnv?: NodeJS.ProcessEnv;
  /** Platform the packages are chosen for (defaults to this process's os/cpu). */
  readonly targetPlatform?: TargetPlatform;
  /** Whole-install timeout (defaults to 10 minutes). */
  readonly installTimeoutMs?: number;
  /** The pinned trees (defaults to deviceToolLock.json). */
  readonly lock?: DeviceToolLock;
}

/** Why an installation of a device tool failed: `code` for the program, `message` for the person. */
export type DeviceToolInstallFailure = "network" | "certificate" | "registry" | "integrity" | "unsafe-package" | "platform" | "timeout" | "incomplete" | "failed";

export class DeviceToolInstallError extends Error {
  constructor(
    readonly code: DeviceToolInstallFailure,
    readonly tool: string,
    message: string,
    readonly detail?: string,
    options?: { cause?: unknown },
  ) {
    super(detail ? `${message} (${detail})` : message, options);
    this.name = "DeviceToolInstallError";
  }
}

function shortDetail(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

/** The person's sentence for a failed installation of `spec`, with the technical detail kept. */
export function installFailure(spec: DeviceToolSpec, error: unknown, timeoutMs: number): DeviceToolInstallError {
  if (error instanceof DeviceToolInstallError) return error;
  const tool = `${spec.name} ${spec.version}`;
  const detail = shortDetail(error);
  const failure = (code: DeviceToolInstallFailure, message: string) => new DeviceToolInstallError(code, spec.name, message, detail, { cause: error });
  const timedOut = (error instanceof DOMException || error instanceof Error) && error.name === "TimeoutError";
  if (timedOut) return failure("timeout", t("core.device.timedOut", { tool, minutes: Math.round(timeoutMs / 60_000) }));
  if (error instanceof NpmInstallError) {
    if (error.code === "platform") return failure("platform", t("core.device.platform", { tool }));
    if (error.code === "locked") return failure("registry", t("core.device.locked", { tool }));
    if (error.code === "manifest") {
      return failure("integrity", t("core.device.manifest", { tool }));
    }
    const cause = error.cause;
    if (cause instanceof RegistryError) return installFailure(spec, cause, timeoutMs);
    return failure("registry", t("core.device.unexpected", { tool }));
  }
  if (error instanceof RegistryError) {
    switch (error.code) {
      case "integrity":
        return failure("integrity", t("core.device.integrity", { tool }));
      case "tls":
        return failure(
          "certificate",
          t("core.device.certificate", { tool }),
        );
      case "timeout":
      case "network":
        return failure("network", t("core.device.network", { tool }));
      case "http":
        return failure(
          error.status === 407 ? "network" : "registry",
          error.status === 407
            ? t("core.device.proxyAuth", { tool })
            : t("core.device.http", { tool, status: error.status ?? "?" }),
        );
      case "aborted":
        return failure("timeout", t("core.device.aborted", { tool }));
      default:
        return failure("registry", t("core.device.unexpected", { tool }));
    }
  }
  if (error instanceof UnsafeTarballError) {
    return failure("unsafe-package", t("core.device.unsafe", { tool }));
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOSPC") return failure("failed", t("core.device.diskFull", { tool }));
  if (code === "EACCES" || code === "EPERM") return failure("failed", t("core.device.cannotWrite", { tool }));
  return failure("failed", t("core.device.failed", { tool }));
}

/**
 * xcrun and the device tools run on the person's behalf (shared/src/processes.ts `person`):
 * their environment (Xcode's DEVELOPER_DIR, their PATH, proxy and certificates), with what the call
 * adds (`options.env`, which wins). execFile: never a shell.
 */
export function defaultExecFileRunner(
  command: string,
  args: readonly string[],
  options?: CommandRunOptions,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    person.execFile(
      command,
      [...args],
      {
        cwd: options?.cwd,
        env: options?.env ?? {},
        timeout: options?.timeoutMs ?? 30_000,
        maxBuffer: options?.maxBuffer ?? 16 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout: String(stdout), stderr: String(stderr), code: 0 });
          return;
        }
        const err = error as NodeJS.ErrnoException & {
          killed?: boolean;
          signal?: string | null;
          code?: number | string;
        };
        const timedOut = Boolean(err.killed && err.signal === "SIGTERM");
        const code =
          typeof err.code === "number"
            ? err.code
            : err.code === "ENOENT"
              ? 127
              : timedOut
                ? 124
                : 1;
        resolve({
          stdout: String(stdout ?? ""),
          stderr: String(stderr || err.message || ""),
          code,
          timedOut,
        });
      },
    );
  });
}

/**
 * The installs running on each tools folder (`<dataDir>/device-tools`, resolved), across every
 * DeviceToolchain of this process: one at a time, so no install sweeps another's staging or removes
 * a tree another has just published. Other processes are kept out by the data folder's own lock
 * (server.ts `holdDataFolder`: one core per data folder). A folder's entry goes when its last
 * install ends.
 */
const installQueues = new Map<string, Promise<void>>();

function serializeInstall<T>(toolsRoot: string, task: () => Promise<T>): Promise<T> {
  const key = resolve(toolsRoot);
  const next = (installQueues.get(key) ?? Promise.resolve()).then(task);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  installQueues.set(key, tail);
  void tail.then(() => {
    if (installQueues.get(key) === tail) installQueues.delete(key);
  });
  return next;
}

/**
 * Removes what an install cut short (a crash, a quit) left beside a tool's versions
 * (`<dataDir>/device-tools/<tool>/.staging-*`): installs on these tools are serialized
 * (`serializeInstall`), so none is running.
 */
async function sweepStaging(toolDir: string): Promise<void> {
  for (const name of await readdir(toolDir).catch(() => [] as string[])) {
    if (name.startsWith(".staging-")) await rm(join(toolDir, name), { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Removes every symbolic link below `dir` (never following one), folders and files kept. */
async function unlinkLinks(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) await rm(path, { force: true });
    else if (entry.isDirectory()) await unlinkLinks(path);
  }
}

/** A rename that failed because something already stands at its destination. */
function destinationTaken(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "EEXIST" || code === "ENOTEMPTY" || code === "EISDIR" || code === "ENOTDIR";
}

/**
 * Puts the staged tree (whole, verified, its sentinel written) at `installDir`. When `isCurrent`
 * says `installDir` already holds this installation (published meanwhile), nothing is touched and
 * the caller removes the staging. With nothing at `installDir`, the staging is renamed there and
 * nothing is removed. Otherwise what stands there is not this installation, so nothing of it is
 * kept: its links go first (an older npm tree's `.bin` entries, while every file they name still
 * exists), then the rest, in place. Nothing is moved elsewhere, so a crash at any point leaves no
 * link outside `<tool>/<version>/node_modules/.bin/` and none pointing at nothing. A cancellation
 * is honoured before anything is touched, and again with no `await` between it and the publishing
 * rename.
 */
export async function replaceTree(
  stagingDir: string,
  installDir: string,
  signal: Pick<AbortSignal, "throwIfAborted">,
  isCurrent?: () => Promise<boolean>,
): Promise<void> {
  signal.throwIfAborted();
  if (isCurrent && (await isCurrent())) return;
  let old = await lstat(installDir).catch(() => undefined);
  if (!old) {
    signal.throwIfAborted();
    try {
      await rename(stagingDir, installDir);
      return;
    } catch (error) {
      if (!destinationTaken(error)) throw error;
    }
    // Something was put there meanwhile: if it is this installation, it stays.
    if (isCurrent && (await isCurrent())) return;
    old = await lstat(installDir).catch(() => undefined);
  }
  if (old) {
    // A link standing at installDir itself is removed as a link, never followed.
    if (old.isDirectory()) await unlinkLinks(installDir);
    await rm(installDir, { recursive: true, force: true });
  }
  signal.throwIfAborted();
  await rename(stagingDir, installDir);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export class DeviceToolchain {
  readonly toolsRoot: string;
  readonly stateDir: string;
  readonly agentDeviceStateDir: string;
  readonly screenshotsDir: string;
  readonly platform: NodeJS.Platform;
  readonly nodePath: string;
  private readonly run: CommandRunner;
  private readonly registry: string | undefined;
  private readonly registryCa: string | readonly string[] | undefined;
  private readonly registryAllowInsecureLocalhost: boolean;
  private readonly networkEnv: NodeJS.ProcessEnv | undefined;
  private readonly targetPlatform: TargetPlatform | undefined;
  private readonly installTimeoutMs: number;
  private readonly lock: DeviceToolLock;
  private installingCount = 0;
  private lastInstallError: string | undefined;

  constructor(options: DeviceToolchainOptions) {
    this.toolsRoot = join(options.dataDir, "device-tools");
    this.stateDir = join(this.toolsRoot, "state");
    this.agentDeviceStateDir = join(this.toolsRoot, "agent-device");
    this.screenshotsDir = join(this.toolsRoot, "screenshots");
    this.platform = options.platform ?? process.platform;
    this.nodePath = options.nodePath ?? process.execPath;
    this.run = options.run ?? defaultExecFileRunner;
    this.registry = options.registry;
    this.registryCa = options.registryCa;
    this.registryAllowInsecureLocalhost = options.registryAllowInsecureLocalhost === true;
    this.networkEnv = options.networkEnv;
    this.targetPlatform = options.targetPlatform;
    this.installTimeoutMs = options.installTimeoutMs ?? INSTALL_TIMEOUT_MS;
    this.lock = options.lock ?? DEVICE_TOOL_LOCK;
  }

  get platformSupported(): boolean {
    return this.platform === "darwin";
  }

  get installing(): boolean {
    return this.installingCount > 0;
  }

  get lastError(): string | undefined {
    return this.lastInstallError;
  }

  toolPaths(spec: DeviceToolSpec): DeviceToolPaths {
    const installDir = join(this.toolsRoot, spec.name, spec.version);
    return {
      installDir,
      entryPath: join(installDir, "node_modules", spec.name, ...spec.entry),
      sentinelPath: join(installDir, SENTINEL_NAME),
    };
  }

  hubPaths(): DeviceToolPaths {
    return this.toolPaths(HUB_SPEC);
  }

  agentDevicePaths(): DeviceToolPaths {
    return this.toolPaths(AGENT_DEVICE_SPEC);
  }

  /** The sentinel this tool's installation must hold, or undefined when this Cadrega has no lock for it. */
  private expectedSentinel(spec: DeviceToolSpec): string | undefined {
    const lock = this.lock[`${spec.name}@${spec.version}`];
    return lock ? sentinelText(spec, lock, this.targetPlatform ?? currentPlatform()) : undefined;
  }

  /**
   * Installed means: its entry file, and a sentinel naming this tool, this lock's fingerprint and
   * this platform. An older version's sentinel (the bare version, from `npm install`) or one of
   * another lock is not installed: the next `ensure…` replaces the tree.
   */
  async isToolInstalled(spec: DeviceToolSpec): Promise<boolean> {
    const expected = this.expectedSentinel(spec);
    if (!expected) return false;
    const paths = this.toolPaths(spec);
    if (!(await fileExists(paths.entryPath))) return false;
    try {
      return (await readFile(paths.sentinelPath, "utf8")) === expected;
    } catch {
      return false;
    }
  }

  async isDeviceHubInstalled(): Promise<boolean> {
    return this.isToolInstalled(HUB_SPEC);
  }

  async isAgentDeviceInstalled(): Promise<boolean> {
    return this.isToolInstalled(AGENT_DEVICE_SPEC);
  }

  async checkXcodeAvailable(): Promise<boolean> {
    if (!this.platformSupported) return false;
    const res = await this.run("xcrun", ["simctl", "help"], { timeoutMs: 5_000 });
    return res.code === 0;
  }

  /**
   * Installs `expo-device-hub` at the pinned version into `<dataDir>/device-tools/`, with Cadrega's
   * own Node (npmInstaller.ts: no npm, no pnpm, no shell, no package scripts), atomic staging and
   * a sentinel.
   */
  ensureDeviceHub(): Promise<DeviceToolPaths> {
    return this.enqueueInstall(() => this.installTool(HUB_SPEC));
  }

  /**
   * Installs `agent-device` at the pinned version into `<dataDir>/device-tools/`.
   * Must ONLY be called when `agentAccess === true` (or explicit user setup with agent access).
   */
  ensureAgentDevice(): Promise<DeviceToolPaths> {
    return this.enqueueInstall(() => this.installTool(AGENT_DEVICE_SPEC));
  }

  private enqueueInstall<T>(task: () => Promise<T>): Promise<T> {
    return serializeInstall(this.toolsRoot, async () => {
      this.installingCount += 1;
      try {
        const result = await task();
        this.lastInstallError = undefined;
        return result;
      } catch (error) {
        this.lastInstallError = error instanceof Error ? error.message : String(error);
        throw error;
      } finally {
        this.installingCount -= 1;
      }
    });
  }

  private async installTool(spec: DeviceToolSpec): Promise<DeviceToolPaths> {
    const paths = this.toolPaths(spec);
    if (await this.isToolInstalled(spec)) return paths;

    const lock = this.lock[`${spec.name}@${spec.version}`];
    if (!lock) {
      // A developer's slip (deviceToolVersions.json bumped, the lock not made again): never unpinned.
      throw new DeviceToolInstallError("failed", spec.name, `${spec.name} ${spec.version} non ha un elenco di pacchetti verificati in questa versione di Cadrega.`);
    }
    const sentinel = this.expectedSentinel(spec)!;
    const parentDir = dirname(paths.installDir);
    // Whatever stands at installDir (an older version's npm tree with its .bin links, a tree of
    // another lock, one cut short) stays until the new tree is staged whole and verified, then is
    // removed in place (links first) and the staged tree renamed where it stood (`replaceTree`).
    await mkdir(parentDir, { recursive: true, mode: 0o700 });
    await sweepStaging(parentDir);
    const stagingDir = await mkdtemp(join(parentDir, ".staging-"));

    const deadline = AbortSignal.timeout(this.installTimeoutMs);
    try {
      try {
        const client = new RegistryClient({
          registry: this.registry,
          ca: this.registryCa,
          allowInsecureLocalhost: this.registryAllowInsecureLocalhost,
          env: this.networkEnv ?? person.env(),
        });
        await installPackage({
          client,
          name: spec.name,
          version: spec.version,
          target: stagingDir,
          platform: this.targetPlatform,
          lock,
          signal: deadline,
        });
      } catch (error) {
        // Past the deadline, whatever request it cut short: the person reads that it took too long.
        throw installFailure(spec, deadline.aborted ? deadline.reason : error, this.installTimeoutMs);
      }

      const stagedEntry = join(stagingDir, "node_modules", spec.name, ...spec.entry);
      if (!(await fileExists(stagedEntry))) {
        throw new DeviceToolInstallError(
          "incomplete",
          spec.name,
          `${spec.name} ${spec.version} è stato scaricato, ma manca il suo file d'avvio.`,
          spec.entry.join("/"),
        );
      }

      await writeFile(join(stagingDir, SENTINEL_NAME), sentinel, "utf8");
      // Past the deadline (or cancelled) nothing is published, however far the staging got: the
      // swap checks it before touching the old tree and right before its one publishing rename.
      // A tree that is already this installation is never removed (`isCurrent`).
      try {
        await replaceTree(stagingDir, paths.installDir, deadline, () => this.isToolInstalled(spec));
      } catch (error) {
        if (deadline.aborted) throw installFailure(spec, deadline.reason, this.installTimeoutMs);
        // Another Cadrega on the same data may have published the same installation first.
        if (!(await this.isToolInstalled(spec))) throw installFailure(spec, error, this.installTimeoutMs);
      }
      return paths;
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
