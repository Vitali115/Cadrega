import type { ChildProcess, SpawnOptions } from "node:child_process";
import { nodePathRuntimeEnv, own, person } from "../../../shared/src/processes";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  DeviceConnectionType,
  DeviceInfo,
  DeviceState,
  DeviceToolchainStatus,
  DeviceUsbDeployRequest,
  DeviceUsbDeployResult,
} from "@cadrega/contracts";
import {
  type AgentDeviceEndpoint,
  type CommandResult,
  type CommandRunner,
  type DeviceHost,
  type DeviceHostAgentReady,
  type DeviceHostListResult,
  type DeviceHostReady,
  type DeviceHubEndpoint,
  validateAppPath,
  validateBundleId,
  validateUdid,
} from "./DeviceHost";
import {
  AGENT_DEVICE_VERSION,
  DEVICE_HUB_VERSION,
  DeviceToolchain,
  type DeviceToolPaths,
  defaultExecFileRunner,
} from "./DeviceToolchain";

const HUB_READY_TIMEOUT_MS = 30_000;
const DAEMON_READY_TIMEOUT_MS = 30_000;
const DAEMON_POLL_MS = 100;
const HUB_RESTART_STABLE_UPTIME_MS = 60_000;
const HUB_RESTART_MAX_DELAY_MS = 30_000;

export type ProcessSpawner = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

/** What the host needs of other processes: whether one lives, its command line, a signal to it. */
export interface ProcessControl {
  isAlive(pid: number): boolean;
  /** The process's command line (`ps -o command=`), or "" when it cannot be read. */
  commandOf(pid: number): Promise<string>;
  kill(pid: number, signal: NodeJS.Signals): void;
}

export interface LocalDeviceHostOptions {
  readonly toolchain: DeviceToolchain;
  readonly run?: CommandRunner;
  readonly spawn?: ProcessSpawner;
  readonly fetchFn?: typeof fetch;
  readonly reservePort?: () => Promise<number>;
  readonly log?: (level: "info" | "warn" | "error", message: string) => void;
  /** Disable automatic crash-restart supervision (useful in unit tests). */
  readonly disableRestartSupervision?: boolean;
  /** Other processes (tests give a fake). */
  readonly processes?: ProcessControl;
  /** How long each step of stopping the agent-device daemon waits for it to go (default 3s). */
  readonly daemonStopWaitMs?: number;
}

interface HubStateRecord {
  pid: number;
  port: number;
  entryPath: string;
}

interface DaemonFileRecord {
  httpPort: number;
  token: string;
  pid?: number;
  version?: string;
}

interface RunningHub {
  readonly child: ChildProcess;
  readonly origin: string;
  readonly port: number;
  readonly entryPath: string;
  readonly startedAt: number;
}

function defaultReserveLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Nessuna porta locale libera per expo-device-hub."));
        return;
      }
      const { port } = address;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A process's command line by `ps` (macOS, Linux). Windows has no `/bin/ps`: nothing is started and
 * the line reads as unknown (""), so no process found by a pid is ever taken for the hub's or the
 * daemon's there (they cannot run without a Mac anyway).
 */
export function processCommand(pid: number, platform: NodeJS.Platform = process.platform): Promise<string> {
  if (platform === "win32") return Promise.resolve("");
  return new Promise<string>((resolve) => {
    own("system ps").execFile("/bin/ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000 }, (error, stdout) =>
      resolve(error ? "" : String(stdout)),
    );
  });
}

const systemProcesses: ProcessControl = {
  isAlive: isProcessAlive,
  commandOf: (pid) => processCommand(pid),
  kill: (pid, signal) => process.kill(pid, signal),
};

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const dir = join(filePath, "..");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, JSON.stringify(data), { mode: 0o600, encoding: "utf8" });
  await rename(temp, filePath);
}

/**
 * Parses `com.apple.CoreSimulator.SimRuntime.iOS-18-2` -> `"iOS 18.2"`.
 */
export function formatSimRuntimeName(runtimeKey: string): string | null {
  const match = /SimRuntime\.iOS-(\d+(?:-\d+)*)$/i.exec(runtimeKey);
  if (match) {
    return `iOS ${match[1]!.replaceAll("-", ".")}`;
  }
  const plain = /^iOS[\s-]+(\d+(?:\.\d+)*)$/i.exec(runtimeKey.trim());
  if (plain) {
    return `iOS ${plain[1]!}`;
  }
  return null;
}

function formatDeviceTypeModel(
  deviceTypeIdentifier: string | undefined,
  fallbackName: string,
): string {
  if (!deviceTypeIdentifier) return fallbackName;
  const match = /SimDeviceType\.(.+)$/.exec(deviceTypeIdentifier);
  if (!match) return fallbackName;
  return match[1]!.replaceAll("-", " ");
}

/**
 * Pure parser for `xcrun simctl list devices available --json`.
 * Filters cleanly to iOS simulators only (Fase A).
 */
export function parseSimctlDevicesJson(rawJson: string): DeviceInfo[] {
  const parsed = JSON.parse(rawJson) as {
    devices?: Record<
      string,
      Array<{
        udid?: string;
        name?: string;
        state?: string;
        isAvailable?: boolean;
        deviceTypeIdentifier?: string;
      }>
    >;
  };

  if (!parsed || typeof parsed !== "object" || !parsed.devices || typeof parsed.devices !== "object") {
    return [];
  }

  const results: DeviceInfo[] = [];
  for (const [runtimeKey, list] of Object.entries(parsed.devices)) {
    const osVersion = formatSimRuntimeName(runtimeKey);
    if (!osVersion || !Array.isArray(list)) continue;

    for (const entry of list) {
      if (!entry || typeof entry.udid !== "string" || typeof entry.name !== "string") continue;
      if (entry.isAvailable === false) continue;

      const rawState = (entry.state ?? "").toLowerCase();
      const state: DeviceState =
        rawState === "booted"
          ? "booted"
          : rawState === "shutdown" || rawState === "shutting down" || rawState === "booting"
            ? "shutdown"
            : "unavailable";

      results.push({
        id: entry.udid,
        udid: entry.udid,
        name: entry.name,
        platform: "ios",
        kind: "simulator",
        state,
        osVersion,
        model: formatDeviceTypeModel(entry.deviceTypeIdentifier, entry.name),
      });
    }
  }

  // Sort booted simulators first, then newest OS version, then name.
  results.sort((a, b) => {
    if (a.state === "booted" && b.state !== "booted") return -1;
    if (a.state !== "booted" && b.state === "booted") return 1;
    const osCmp = b.osVersion.localeCompare(a.osVersion, undefined, { numeric: true });
    if (osCmp !== 0) return osCmp;
    return a.name.localeCompare(b.name);
  });

  return results;
}

/**
 * Pure parser for `xcrun devicectl list devices --json-output <file>`.
 * Extracts physical iOS devices (iPhone / iPad) and their USB/network connection state.
 */
export function parseDevicectlDevicesJson(rawJson: string): DeviceInfo[] {
  const parsed = JSON.parse(rawJson) as {
    result?: {
      devices?: Array<{
        identifier?: string;
        connectionProperties?: {
          pairingState?: string;
          transportType?: string;
          tunnelState?: string;
        };
        deviceProperties?: {
          name?: string;
          osVersionNumber?: string;
          osBuildUpdate?: string;
        };
        hardwareProperties?: {
          platform?: string;
          deviceType?: string;
          marketingName?: string;
          productType?: string;
          udid?: string;
        };
      }>;
    };
  };

  const rawDevices = parsed?.result?.devices;
  if (!Array.isArray(rawDevices)) return [];

  const results: DeviceInfo[] = [];
  for (const item of rawDevices) {
    if (!item || typeof item !== "object") continue;
    const hw = item.hardwareProperties;
    const dev = item.deviceProperties;
    const conn = item.connectionProperties;

    const platform = (hw?.platform ?? "").toLowerCase();
    const deviceType = (hw?.deviceType ?? "").toLowerCase();
    const isIos =
      platform === "ios" ||
      deviceType === "iphone" ||
      deviceType === "ipad" ||
      deviceType === "ipod";
    if (!isIos) continue;

    const udid = hw?.udid || item.identifier;
    if (!udid) continue;

    const name = dev?.name || hw?.marketingName || "iPhone";
    const osVersion = dev?.osVersionNumber ? `iOS ${dev.osVersionNumber}` : "iOS";
    const model = hw?.marketingName || hw?.productType || hw?.deviceType || "iPhone";

    let connectionType: DeviceConnectionType | undefined;
    const transport = (conn?.transportType ?? "").toLowerCase();
    if (transport === "wired" || transport === "usb") {
      connectionType = "usb";
    } else if (transport === "localnetwork" || transport === "network" || transport === "wifi") {
      connectionType = "network";
    }

    const paired = conn?.pairingState === "paired";
    const tunnelConnected = (conn?.tunnelState ?? "").toLowerCase() === "connected";
    const state: DeviceState =
      tunnelConnected || (connectionType === "usb" && paired)
        ? "connected"
        : "unavailable";

    results.push({
      id: udid,
      udid,
      name,
      platform: "ios",
      kind: "physical",
      state,
      osVersion,
      model,
      ...(connectionType ? { connectionType } : {}),
      paired,
    });
  }

  return results;
}

export function extractLaunchedPid(output: string): number | undefined {
  const match =
    /(?:process\s+id|pid)\s*[:=#]?\s*(\d+)/i.exec(output) ??
    /launched\b[^.\n]*?\bwith\s+pid\s+(\d+)/i.exec(output);
  if (!match) return undefined;
  const pid = Number(match[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

export class LocalDeviceHost implements DeviceHost {
  readonly id = "local";
  readonly label = "This Mac";
  readonly run: CommandRunner;

  private readonly toolchain: DeviceToolchain;
  private readonly spawn: ProcessSpawner;
  private readonly fetchFn: typeof fetch;
  private readonly reservePort: () => Promise<number>;
  private readonly log: (level: "info" | "warn" | "error", message: string) => void;
  private readonly disableRestartSupervision: boolean;
  private readonly processes: ProcessControl;
  private readonly daemonStopWaitMs: number;

  private hub: RunningHub | null = null;
  private agentDevice: AgentDeviceEndpoint | null = null;
  private hubLock: Promise<unknown> = Promise.resolve();
  private restartDelayMs = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private stopping = false;

  constructor(options: LocalDeviceHostOptions) {
    this.toolchain = options.toolchain;
    this.run = options.run ?? defaultExecFileRunner;
    // The hub runs on the person's behalf, with their environment (it calls xcrun itself).
    this.spawn = options.spawn ?? ((cmd, args, opts) => person.spawn(cmd, [...args], opts));
    this.fetchFn = options.fetchFn ?? fetch;
    this.reservePort = options.reservePort ?? defaultReserveLoopbackPort;
    this.log = options.log ?? (() => undefined);
    this.disableRestartSupervision = options.disableRestartSupervision ?? false;
    this.processes = options.processes ?? systemProcesses;
    this.daemonStopWaitMs = options.daemonStopWaitMs ?? 3_000;
  }

  private get hubStatePath(): string {
    return join(this.toolchain.stateDir, "hub.json");
  }

  private get daemonFilePath(): string {
    return join(this.toolchain.agentDeviceStateDir, "daemon.json");
  }

  async status(): Promise<DeviceToolchainStatus> {
    const [xcodeAvailable, hubInstalled, agentDeviceInstalled] = await Promise.all([
      this.toolchain.checkXcodeAvailable(),
      this.toolchain.isDeviceHubInstalled(),
      this.toolchain.isAgentDeviceInstalled(),
    ]);
    const hubRunning = Boolean(
      this.hub && this.hub.child.exitCode === null && !this.hub.child.killed,
    );
    return {
      platformSupported: this.toolchain.platformSupported,
      xcodeAvailable,
      hubInstalled,
      ...(hubInstalled ? { hubVersion: DEVICE_HUB_VERSION } : {}),
      hubRunning,
      agentDeviceInstalled,
      ...(agentDeviceInstalled ? { agentDeviceVersion: AGENT_DEVICE_VERSION } : {}),
      ...(this.toolchain.installing ? { installing: true } : {}),
      ...(this.toolchain.lastError ? { lastError: this.toolchain.lastError } : {}),
    };
  }

  async listDevices(): Promise<DeviceHostListResult> {
    if (!this.toolchain.platformSupported) {
      return {
        devices: [],
        warnings: ["I simulatori iOS e l'iPhone via USB richiedono un Mac con Xcode."],
      };
    }

    const warnings: string[] = [];
    const [simulators, physical] = await Promise.all([
      this.listSimulators(warnings),
      this.listPhysicalDevices(warnings),
    ]);

    return {
      devices: [...simulators, ...physical],
      warnings,
    };
  }

  private async listSimulators(warnings: string[]): Promise<DeviceInfo[]> {
    const res = await this.run("xcrun", ["simctl", "list", "devices", "available", "--json"], {
      timeoutMs: 20_000,
    });
    if (res.code !== 0) {
      const detail = res.code === 127 ? "" : (res.stderr || res.stdout).trim();
      warnings.push(
        `I simulatori iOS non si possono elencare${detail ? `: ${detail.slice(0, 200)}` : ": forse Xcode non è installato."}`,
      );
      return [];
    }
    try {
      return parseSimctlDevicesJson(res.stdout);
    } catch (error) {
      warnings.push(
        `L'elenco dei simulatori dato da simctl non si legge: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  private async listPhysicalDevices(warnings: string[]): Promise<DeviceInfo[]> {
    const listed = await this.queryPhysicalDevices();
    // Simulators still work without it: said once, never an error. Without xcrun at all the
    // simulators' own warning already says so.
    if (listed.problem && listed.problem !== "missing") warnings.push(listed.problem);
    return listed.devices;
  }

  /** `devicectl list devices`: the iPhones and iPads, or why they could not be read ("missing": no devicectl). */
  private async queryPhysicalDevices(): Promise<{ devices: DeviceInfo[]; problem?: string }> {
    const tmpPath = join(
      tmpdir(),
      `cadrega-devicectl-${process.pid}-${randomBytes(6).toString("hex")}.json`,
    );
    try {
      const res = await this.run(
        "xcrun",
        ["devicectl", "list", "devices", "--json-output", tmpPath],
        { timeoutMs: 20_000 },
      );
      if (res.code !== 0) {
        return {
          devices: [],
          problem: res.code === 127 ? "missing" : "Gli iPhone via USB non si possono elencare: xcrun devicectl richiede Xcode 15 o successivo.",
        };
      }
      const raw = await readFile(tmpPath, "utf8");
      return { devices: parseDevicectlDevicesJson(raw) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { devices: [] };
      return {
        devices: [],
        problem: `Gli iPhone collegati non si possono leggere: ${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      await rm(tmpPath, { force: true }).catch(() => undefined);
    }
  }

  currentHub(): DeviceHubEndpoint | null {
    if (!this.hub || this.hub.child.exitCode !== null || this.hub.child.killed) {
      return null;
    }
    return {
      origin: this.hub.origin,
      port: this.hub.port,
      pid: this.hub.child.pid,
    };
  }

  currentAgent(): AgentDeviceEndpoint | null {
    return this.agentDevice;
  }

  ensureHubReady(): Promise<DeviceHostReady> {
    return this.serialized(async () => {
      this.stopping = false;
      const existing = this.currentHub();
      if (existing) {
        return { hub: existing, nodePath: this.toolchain.nodePath };
      }
      if (!this.toolchain.platformSupported) {
        throw new Error("Il simulatore iOS richiede un Mac con Xcode.");
      }
      const hubTool = await this.toolchain.ensureDeviceHub();
      const spawned = await this.spawnHub(hubTool);
      this.hub = spawned;
      this.restartDelayMs = 0;
      this.attachSupervision(spawned, hubTool);
      return {
        hub: {
          origin: spawned.origin,
          port: spawned.port,
          pid: spawned.child.pid,
        },
        nodePath: this.toolchain.nodePath,
      };
    });
  }

  ensureAgentReady(): Promise<DeviceHostAgentReady> {
    return this.serialized(async () => {
      this.stopping = false;
      let hubEndpoint = this.currentHub();
      if (!hubEndpoint) {
        if (!this.toolchain.platformSupported) {
          throw new Error("Il simulatore iOS richiede un Mac con Xcode.");
        }
        const hubTool = await this.toolchain.ensureDeviceHub();
        const spawned = await this.spawnHub(hubTool);
        this.hub = spawned;
        this.restartDelayMs = 0;
        this.attachSupervision(spawned, hubTool);
        hubEndpoint = {
          origin: spawned.origin,
          port: spawned.port,
          pid: spawned.child.pid,
        };
      }

      const agentTool = await this.toolchain.ensureAgentDevice();
      const endpoint = await this.startAgentDeviceDaemon(agentTool);
      this.agentDevice = endpoint;
      return {
        hub: hubEndpoint,
        nodePath: this.toolchain.nodePath,
        agentDevice: endpoint,
      };
    });
  }

  async bootSimulator(rawUdid: string): Promise<void> {
    const udid = validateUdid(rawUdid);
    const bootRes = await this.run("xcrun", ["simctl", "boot", udid], {
      timeoutMs: 60_000,
    });
    if (
      bootRes.code !== 0 &&
      !/Unable to boot device in current state:\s*Booted/i.test(
        `${bootRes.stderr}\n${bootRes.stdout}`,
      )
    ) {
      throw new Error(
        `Il simulatore ${udid} non si avvia: ${(bootRes.stderr || bootRes.stdout).trim() || `codice di uscita ${bootRes.code}`}`,
      );
    }
    await this.attachSimulator(udid);
  }

  async attachSimulator(rawUdid: string): Promise<void> {
    const udid = validateUdid(rawUdid);
    const hub = this.currentHub();
    if (!hub) return;
    const response = await this.fetchFn(`${hub.origin}/vendor/serve-sim/grid/api/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ udid }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `Lo stream del simulatore non parte (HTTP ${response.status})${text ? `: ${text.slice(0, 200)}` : ""}`,
      );
    }
  }

  async shutdownSimulator(rawUdid: string): Promise<void> {
    const udid = validateUdid(rawUdid);
    const hub = this.currentHub();
    if (hub) {
      // Ask serve-sim to release its capture session before shutting down CoreSimulator.
      await this.fetchFn(`${hub.origin}/vendor/serve-sim/grid/api/shutdown`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ udid }),
        signal: AbortSignal.timeout(15_000),
      }).catch(() => undefined);
    }
    const res = await this.run("xcrun", ["simctl", "shutdown", udid], {
      timeoutMs: 30_000,
    });
    if (
      res.code !== 0 &&
      !/Unable to shutdown device in current state:\s*Shutdown/i.test(
        `${res.stderr}\n${res.stdout}`,
      )
    ) {
      throw new Error(
        `Il simulatore ${udid} non si spegne: ${(res.stderr || res.stdout).trim() || `codice di uscita ${res.code}`}`,
      );
    }
  }

  async deployUsb(request: DeviceUsbDeployRequest): Promise<DeviceUsbDeployResult> {
    if (!this.toolchain.platformSupported) {
      throw new Error("Installare su un iPhone via USB richiede un Mac con Xcode.");
    }
    const udid = validateUdid(request.udid);
    const appPath = validateAppPath(request.appPath);
    const bundleId = request.bundleId ? validateBundleId(request.bundleId) : undefined;
    const shouldLaunch = Boolean(bundleId && request.launch !== false);

    // Over the cable only: an iPhone devicectl reaches over the network (paired, on the same
    // Wi-Fi) is not one plugged into this Mac, and is never installed on from here.
    await this.requireUsbIphone(udid);

    const installRes = await this.run(
      "xcrun",
      ["devicectl", "device", "install", "app", "--device", udid, appPath],
      { timeoutMs: 5 * 60 * 1000 },
    );
    if (installRes.code === 127) {
      throw new Error("Per installare su un iPhone serve Xcode 15 o successivo (xcrun devicectl non è stato trovato).");
    }
    if (installRes.code !== 0) {
      const detail = (installRes.stderr || installRes.stdout).trim();
      throw new Error(
        `L'installazione sull'iPhone ${udid} non è riuscita (codice di uscita ${installRes.code})${detail ? `: ${detail.slice(0, 400)}` : ""}`,
      );
    }

    const outputs: string[] = [];
    if (installRes.stdout.trim()) outputs.push(installRes.stdout.trim());

    let launched = false;
    let pid: number | undefined;
    if (shouldLaunch && bundleId) {
      const launchRes = await this.run(
        "xcrun",
        ["devicectl", "device", "process", "launch", "--device", udid, bundleId],
        { timeoutMs: 60_000 },
      );
      if (launchRes.code !== 0) {
        const detail = (launchRes.stderr || launchRes.stdout).trim();
        throw new Error(
          `App installata su ${udid}, ma l'avvio di ${bundleId} non è riuscito (codice di uscita ${launchRes.code})${detail ? `: ${detail.slice(0, 400)}` : ""}`,
        );
      }
      launched = true;
      const launchOut = `${launchRes.stdout}\n${launchRes.stderr}`.trim();
      if (launchOut) outputs.push(launchOut);
      pid = extractLaunchedPid(launchOut);
    }

    return {
      udid,
      installed: true,
      launched,
      ...(bundleId ? { bundleId } : {}),
      ...(pid !== undefined ? { pid } : {}),
      ...(outputs.length > 0 ? { output: outputs.join("\n") } : {}),
    };
  }

  /** The iPhone is listed now by devicectl, plugged in by USB, paired and ready; else a clear refusal. */
  private async requireUsbIphone(udid: string): Promise<DeviceInfo> {
    const listed = await this.queryPhysicalDevices();
    if (listed.problem === "missing") {
      throw new Error("Per installare su un iPhone serve Xcode 15 o successivo (xcrun devicectl non è stato trovato).");
    }
    const device = listed.devices.find((d) => d.udid === udid || d.id === udid);
    if (!device) {
      throw new Error(
        `L'iPhone ${udid} non è collegato a questo Mac via USB: collegalo con il cavo, sbloccalo, autorizza questo computer e riprova.${listed.problem ? ` (${listed.problem})` : ""}`,
      );
    }
    if (device.connectionType !== "usb") {
      throw new Error(
        `«${device.name}» è collegato in rete, non via USB: per installare da Cadrega collegalo al Mac con il cavo USB e riprova.`,
      );
    }
    if (device.state !== "connected") {
      throw new Error(
        `«${device.name}» è collegato via USB ma non è pronto${device.paired === false ? " (non abbinato: sbloccalo e tocca «Autorizza»)" : ""}: sbloccalo, autorizza questo computer e riprova.`,
      );
    }
    return device;
  }

  async releaseAgentSession(session: string): Promise<void> {
    const endpoint = this.agentDevice;
    if (!endpoint) return;
    try {
      const response = await this.fetchFn(`${endpoint.baseUrl}/rpc`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${endpoint.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: session,
          method: "agent_device.command",
          params: { command: "close", session, positionals: [], flags: {} },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      // HTTP 404 or SESSION_NOT_FOUND means already released.
      if (response.status === 404) return;
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        if (text.includes("SESSION_NOT_FOUND")) return;
        this.log("warn", `agent-device session close returned ${response.status}`);
      }
    } catch (error) {
      this.log(
        "warn",
        `Failed to release agent-device session ${session}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  stopHub(): Promise<void> {
    return this.serialized(async () => {
      this.stopping = true;
      if (this.restartTimer) {
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
      }
      const current = this.hub;
      this.hub = null;
      if (current) {
        await this.terminateChild(current.child);
      }
      await rm(this.hubStatePath, { force: true }).catch(() => undefined);
    });
  }

  /**
   * Stops the agent-device daemon. Its record and endpoint are forgotten only once it is known to
   * be gone; when it cannot be stopped they stay (a later stop tries again) and the error is thrown.
   */
  stopAgent(): Promise<void> {
    return this.serialized(async () => {
      await this.stopAgentDeviceDaemon();
      this.agentDevice = null;
    });
  }

  async stopAll(): Promise<void> {
    await this.stopHub();
    await this.stopAgent();
  }

  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const next = this.hubLock.then(task, task);
    this.hubLock = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async reapStaleHub(): Promise<void> {
    let previous: HubStateRecord | null = null;
    try {
      const raw = await readFile(this.hubStatePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<HubStateRecord>;
      if (
        typeof parsed.pid === "number" &&
        typeof parsed.port === "number" &&
        typeof parsed.entryPath === "string"
      ) {
        previous = parsed as HubStateRecord;
      }
    } catch {
      return;
    }

    if (previous && this.processes.isAlive(previous.pid)) {
      // Only a process still running the hub's own entry is ended: never a PID reused by another.
      const command = await this.processes.commandOf(previous.pid);
      if (command.includes(previous.entryPath)) {
        this.log("warn", `Reaping stale expo-device-hub process (pid ${previous.pid})`);
        try {
          this.processes.kill(previous.pid, "SIGTERM");
        } catch {
          // ignore
        }
      }
    }
    await rm(this.hubStatePath, { force: true }).catch(() => undefined);
  }

  private async spawnHub(hubTool: DeviceToolPaths): Promise<RunningHub> {
    await this.reapStaleHub();
    await mkdir(this.toolchain.stateDir, { recursive: true, mode: 0o700 });
    const port = await this.reservePort();
    const origin = `http://127.0.0.1:${port}`;

    // Added to the person's environment (person.spawn): the toolchain's Node runs as Node
    // (processes.ts `nodePathRuntimeEnv`: ELECTRON_RUN_AS_NODE when it is Electron, and one in
    // the person's environment hidden otherwise).
    const env: NodeJS.ProcessEnv = {
      ...nodePathRuntimeEnv(this.toolchain.nodePath),
      FORCE_COLOR: "0",
      NO_COLOR: "1",
    };

    const child = this.spawn(
      this.toolchain.nodePath,
      [
        hubTool.entryPath,
        "--port",
        String(port),
        "--host",
        "127.0.0.1",
        "--hide-sidebar",
        "--hide-boot-device",
      ],
      {
        detached: false,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        env,
      },
    );

    child.stdout?.resume();
    child.stderr?.resume();

    try {
      await this.waitForHubReady(origin, child);
    } catch (error) {
      await this.terminateChild(child);
      throw error;
    }

    if (child.pid) {
      await atomicWriteJson(this.hubStatePath, {
        pid: child.pid,
        port,
        entryPath: hubTool.entryPath,
      } satisfies HubStateRecord).catch(() => undefined);
    }

    this.log("info", `expo-device-hub started on ${origin} (pid ${child.pid ?? "?"})`);
    return {
      child,
      origin,
      port,
      entryPath: hubTool.entryPath,
      startedAt: Date.now(),
    };
  }

  private async waitForHubReady(origin: string, child: ChildProcess): Promise<void> {
    const deadline = Date.now() + HUB_READY_TIMEOUT_MS;
    // Written by the child's listeners while this loop awaits.
    const seen: { exitCode: number | null; error: Error | null } = { exitCode: null, error: null };
    const onExit = (code: number | null) => {
      seen.exitCode = code ?? 1;
    };
    const onError = (err: Error) => {
      seen.error = err;
    };
    child.once("exit", onExit);
    child.once("error", onError);

    try {
      while (Date.now() < deadline) {
        if (seen.error) {
          throw new Error(`expo-device-hub non si avvia: ${seen.error.message}`);
        }
        if (seen.exitCode !== null) {
          throw new Error(`expo-device-hub si è chiuso prima di essere pronto (codice di uscita ${seen.exitCode})`);
        }
        try {
          const response = await this.fetchFn(`${origin}/readyz`, {
            signal: AbortSignal.timeout(1_500),
          });
          if (response.ok) return;
        } catch {
          // retry until deadline
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      throw new Error(`expo-device-hub non ha risposto su /readyz entro ${HUB_READY_TIMEOUT_MS} ms`);
    } finally {
      child.off("exit", onExit);
      child.off("error", onError);
    }
  }

  private attachSupervision(hub: RunningHub, hubTool: DeviceToolPaths): void {
    if (this.disableRestartSupervision) return;

    hub.child.once("exit", (code, signal) => {
      if (this.stopping || this.hub !== hub) return;
      const uptime = Date.now() - hub.startedAt;
      if (uptime >= HUB_RESTART_STABLE_UPTIME_MS) {
        this.restartDelayMs = 0;
      }
      const delay = this.restartDelayMs;
      this.restartDelayMs =
        delay === 0 ? 1_000 : Math.min(delay * 2, HUB_RESTART_MAX_DELAY_MS);
      this.log(
        "warn",
        `expo-device-hub exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"}); restarting in ${delay}ms`,
      );
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        void this.serialized(async () => {
          if (this.stopping || this.hub !== hub) return;
          try {
            const replacement = await this.spawnHub(hubTool);
            this.hub = replacement;
            this.attachSupervision(replacement, hubTool);
          } catch (error) {
            this.hub = null;
            this.log(
              "error",
              `expo-device-hub restart failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        });
      }, delay);
      this.restartTimer.unref?.();
    });
  }

  private async terminateChild(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.killed) return;
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
        resolve();
      }, 3_000);
      killTimer.unref?.();
      child.once("exit", () => {
        clearTimeout(killTimer);
        resolve();
      });
      try {
        child.kill("SIGTERM");
      } catch {
        clearTimeout(killTimer);
        resolve();
      }
    });
  }

  private async readDaemonFile(): Promise<DaemonFileRecord | null> {
    try {
      const raw = await readFile(this.daemonFilePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<DaemonFileRecord>;
      if (typeof parsed.httpPort === "number" && typeof parsed.token === "string") {
        return {
          httpPort: parsed.httpPort,
          token: parsed.token,
          ...(typeof parsed.pid === "number" ? { pid: parsed.pid } : {}),
          ...(typeof parsed.version === "string" ? { version: parsed.version } : {}),
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  private async startAgentDeviceDaemon(agentTool: DeviceToolPaths): Promise<AgentDeviceEndpoint> {
    const stateDir = this.toolchain.agentDeviceStateDir;
    await mkdir(stateDir, { recursive: true, mode: 0o700 });

    const toEndpoint = (record: DaemonFileRecord): AgentDeviceEndpoint => ({
      baseUrl: `http://127.0.0.1:${record.httpPort}`,
      token: record.token,
      entryPath: agentTool.entryPath,
      stateDir,
      ...(record.pid !== undefined ? { pid: record.pid } : {}),
      ...(record.version !== undefined ? { version: record.version } : {}),
    });

    const existing = await this.readDaemonFile();
    if (existing) {
      try {
        const health = await this.fetchFn(`http://127.0.0.1:${existing.httpPort}/health`, {
          signal: AbortSignal.timeout(2_000),
        });
        if (health.ok) return toEndpoint(existing);
      } catch {
        // stale daemon file; remove and restart below
      }
      await rm(this.daemonFilePath, { force: true }).catch(() => undefined);
    }

    const daemonEnv: NodeJS.ProcessEnv = {
      ...nodePathRuntimeEnv(this.toolchain.nodePath),
      AGENT_DEVICE_STATE_DIR: stateDir,
      AGENT_DEVICE_DAEMON_SERVER_MODE: "http",
      AGENT_DEVICE_DAEMON_IDLE_TIMEOUT_MS: "0",
      AGENT_DEVICE_NO_UPDATE_NOTIFIER: "1",
      FORCE_COLOR: "0",
      NO_COLOR: "1",
    };

    const result = await this.run(
      this.toolchain.nodePath,
      [agentTool.entryPath, "devices", "--json"],
      { env: daemonEnv, timeoutMs: DAEMON_READY_TIMEOUT_MS },
    );

    const started = await this.readDaemonFile();
    if (started) return toEndpoint(started);

    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(0, 400);
      throw new Error(
        `Il servizio di agent-device non si avvia (codice di uscita ${result.code})${detail ? `: ${detail}` : ""}`,
      );
    }

    const deadline = Date.now() + DAEMON_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const record = await this.readDaemonFile();
      if (record) return toEndpoint(record);
      await new Promise((resolve) => setTimeout(resolve, DAEMON_POLL_MS));
    }

    throw new Error(
      `Il servizio di agent-device non ha scritto daemon.json entro ${DAEMON_READY_TIMEOUT_MS} ms`,
    );
  }

  /**
   * `agent-device daemon stop`, then proof that the daemon is gone: its recorded process ended (a
   * SIGTERM, then a SIGKILL, when the stop did not end it, and only to a process still running
   * agent-device) and its port no longer answering. `daemon.json` is removed only then: while the
   * daemon may still run, its credentials stay recorded so a later stop can find it again.
   */
  private async stopAgentDeviceDaemon(): Promise<void> {
    const record = await this.readDaemonFile();
    if (!record) return;
    if (record.pid && !this.processes.isAlive(record.pid)) {
      await rm(this.daemonFilePath, { force: true }).catch(() => undefined);
      return;
    }

    let stopFailure: string | undefined;
    const agentPaths = this.toolchain.agentDevicePaths();
    if (await this.toolchain.isAgentDeviceInstalled()) {
      const result: CommandResult = await this.run(
        this.toolchain.nodePath,
        [
          agentPaths.entryPath,
          "daemon",
          "stop",
          "--state-dir",
          this.toolchain.agentDeviceStateDir,
        ],
        {
          env: {
            ...nodePathRuntimeEnv(this.toolchain.nodePath),
            AGENT_DEVICE_NO_UPDATE_NOTIFIER: "1",
          },
          timeoutMs: 10_000,
        },
      ).catch((error: unknown) => ({ stdout: "", stderr: error instanceof Error ? error.message : String(error), code: -1 }));
      if (result.timedOut) stopFailure = "`agent-device daemon stop` timed out";
      else if (result.code !== 0) {
        const detail = (result.stderr || result.stdout).trim().slice(0, 200);
        stopFailure = `\`agent-device daemon stop\` exited with code ${result.code}${detail ? `: ${detail}` : ""}`;
      }
    } else {
      stopFailure = "agent-device is not installed, so `daemon stop` could not run";
    }
    if (stopFailure) this.log("warn", `${stopFailure}; making sure the daemon is gone`);

    if (record.pid) await this.endDaemonProcess(record.pid);

    const stillRunning =
      (record.pid !== undefined && this.processes.isAlive(record.pid) && (await this.isAgentDeviceProcess(record.pid))) ||
      (await this.daemonAnswers(record.httpPort));
    if (stillRunning) {
      throw new Error(
        `Il servizio di agent-device non si ferma${record.pid ? ` (pid ${record.pid})` : ""}${stopFailure ? `: ${stopFailure}` : ""}. Cadrega lo ricorda per riprovare a fermarlo.`,
      );
    }
    await rm(this.daemonFilePath, { force: true }).catch(() => undefined);
  }

  /** Waits for the daemon's process to end; SIGTERM, then SIGKILL, while it is still agent-device's. */
  private async endDaemonProcess(pid: number): Promise<void> {
    if (await this.waitForExit(pid)) return;
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      // A PID now running something else is not ours to signal: the daemon itself is gone.
      if (!(await this.isAgentDeviceProcess(pid))) return;
      this.log("warn", `agent-device daemon (pid ${pid}) is still running: sending ${signal}`);
      try {
        this.processes.kill(pid, signal);
      } catch {
        // gone meanwhile, or not ours
      }
      if (await this.waitForExit(pid)) return;
    }
  }

  private async waitForExit(pid: number): Promise<boolean> {
    const deadline = Date.now() + this.daemonStopWaitMs;
    for (;;) {
      if (!this.processes.isAlive(pid)) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, Math.min(DAEMON_POLL_MS, this.daemonStopWaitMs)));
    }
  }

  /** The process runs from Cadrega's own agent-device install (any version of it). */
  private async isAgentDeviceProcess(pid: number): Promise<boolean> {
    const command = await this.processes.commandOf(pid);
    return command.includes(dirname(this.toolchain.agentDevicePaths().installDir));
  }

  /** Whether something still answers on the daemon's recorded port. */
  private async daemonAnswers(port: number): Promise<boolean> {
    try {
      await this.fetchFn(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1_500) });
      return true;
    } catch {
      return false;
    }
  }
}
