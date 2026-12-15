import type {
  DeviceInfo,
  DeviceToolchainStatus,
  DeviceUsbDeployRequest,
  DeviceUsbDeployResult,
} from "@cadrega/contracts";
import { isAbsolute } from "node:path";

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
  readonly timedOut?: boolean;
}

export interface CommandRunOptions {
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly maxBuffer?: number;
}

/**
 * Typed executable runner (execFile semantics — NEVER shell-expanded).
 */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: CommandRunOptions,
) => Promise<CommandResult>;

export interface DeviceHubEndpoint {
  readonly origin: string;
  readonly port: number;
  readonly pid?: number;
}

export interface AgentDeviceEndpoint {
  readonly baseUrl: string;
  readonly token: string;
  readonly entryPath: string;
  readonly stateDir: string;
  readonly pid?: number;
  readonly version?: string;
}

export interface DeviceHostListResult {
  readonly devices: DeviceInfo[];
  readonly warnings: string[];
}

export interface DeviceHostReady {
  readonly hub: DeviceHubEndpoint;
  readonly nodePath: string;
}

export interface DeviceHostAgentReady extends DeviceHostReady {
  readonly agentDevice: AgentDeviceEndpoint;
}

/**
 * Platform-extensible host seam for managing device discovery, simulator streaming,
 * physical device deployment, and optional agent-device automation.
 *
 * Fase A implements LocalDeviceHost (macOS iOS Simulator + USB iPhone via devicectl).
 * Future phases can plug in Android or remote hosts behind this exact interface.
 */
export interface DeviceHost {
  readonly id: string;
  readonly label: string;
  readonly run: CommandRunner;

  status(): Promise<DeviceToolchainStatus>;
  listDevices(): Promise<DeviceHostListResult>;

  ensureHubReady(): Promise<DeviceHostReady>;
  currentHub(): DeviceHubEndpoint | null;
  stopHub(): Promise<void>;

  ensureAgentReady(): Promise<DeviceHostAgentReady>;
  currentAgent(): AgentDeviceEndpoint | null;
  stopAgent(): Promise<void>;
  releaseAgentSession(session: string): Promise<void>;

  bootSimulator(udid: string): Promise<void>;
  attachSimulator(udid: string): Promise<void>;
  shutdownSimulator(udid: string): Promise<void>;

  deployUsb(request: DeviceUsbDeployRequest): Promise<DeviceUsbDeployResult>;

  stopAll(): Promise<void>;
}

const UDID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
const BUNDLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z0-9-]+$/;

/**
 * Validates an Apple Simulator UUID or physical iOS device UDID.
 * Rejects flags (leading `-`), whitespace, path separators, and shell metacharacters.
 */
export function validateUdid(udid: string): string {
  const trimmed = udid.trim();
  if (!UDID_PATTERN.test(trimmed)) {
    throw new Error(`UDID non valido: ${JSON.stringify(udid.slice(0, 64))}`);
  }
  return trimmed;
}

/**
 * Validates a bundle path for `simctl install` (`.app` only: a simulator takes no `.ipa`) or
 * `devicectl device install app` (`.app` or `.ipa`). Absolute only (the core's own working
 * directory means nothing to whoever asks), no `..` segment, no control characters; an absolute
 * path never starts with `-`, so it cannot be read as a flag.
 */
export function validateAppPath(appPath: string, accept: "app" | "app-or-ipa" = "app-or-ipa"): string {
  const trimmed = appPath.trim().replace(/\/+$/, "");
  const extension = accept === "app" ? /\.app$/i : /\.(app|ipa)$/i;
  if (
    !trimmed ||
    !isAbsolute(trimmed) ||
    /[\0-\x1f\x7f]/.test(trimmed) ||
    trimmed.split("/").some((segment) => segment === "..") ||
    !extension.test(trimmed)
  ) {
    throw new Error(
      accept === "app"
        ? "Percorso dell'app non valido: serve il percorso completo di una build per simulatore, che finisce in .app."
        : "Percorso dell'app non valido: serve il percorso completo di un .app o di un .ipa.",
    );
  }
  return trimmed;
}

/**
 * Validates an Apple bundle identifier (reverse-DNS format, e.g. `com.example.app`).
 */
export function validateBundleId(bundleId: string): string {
  const trimmed = bundleId.trim();
  if (!BUNDLE_ID_PATTERN.test(trimmed) || trimmed.length > 256) {
    throw new Error(`Bundle ID non valido: ${JSON.stringify(bundleId.slice(0, 64))}`);
  }
  return trimmed;
}
