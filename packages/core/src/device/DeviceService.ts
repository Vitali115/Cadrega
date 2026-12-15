import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  type DeviceAction,
  type DeviceActionResult,
  type DeviceCloseResult,
  type DeviceInfo,
  type DeviceListResult,
  type DeviceOpenResult,
  type DeviceOrientation,
  type DevicePush,
  type DeviceSettings,
  type DeviceSettingsPatch,
  type DeviceStatus,
  type DeviceStreamInfo,
  type DeviceTicketResult,
  type DeviceToolchainStatus,
  type DeviceUsbDeployRequest,
  type DeviceUsbDeployResult,
  deviceSettingsSchema,
} from "@cadrega/contracts";
import {
  bindAgentDeviceLauncher,
  buildAgentOpenInstructions,
  buildAgentSessionId,
  pruneAgentDeviceLaunchers,
  removeAgentDeviceLauncher,
} from "./AgentDeviceShim";
import { ROTATION_CYCLE, captureSimulatorPng, runDeviceAction } from "./DeviceActions";
import { type DeviceHost, validateUdid } from "./DeviceHost";
import { DeviceHubProxy } from "./DeviceHubProxy";
import { DeviceToolchain } from "./DeviceToolchain";
import { LocalDeviceHost } from "./LocalDeviceHost";

/** Screenshots an agent took, kept for it to read: the newest ones only. */
const KEPT_SCREENSHOTS = 30;

export interface DeviceSettingsStore {
  get(): Promise<DeviceSettings | null>;
  save(settings: DeviceSettings): Promise<void>;
}

export interface DeviceServiceOptions {
  /** Cadrega's data directory: the tools, their state and screenshots go under `device-tools/`. */
  readonly dataDir: string;
  readonly settingsStore?: DeviceSettingsStore;
  readonly toolchain?: DeviceToolchain;
  readonly host?: DeviceHost;
  readonly proxy?: DeviceHubProxy;
  readonly log?: (level: "info" | "warn" | "error", message: string) => void;
}

/** What `device_open` gives an agent: the device and how to drive it, never a stream ticket. */
export interface AgentDeviceOpenResult {
  readonly device: DeviceInfo;
  readonly session: string;
  readonly launcherPath: string;
  readonly instructions: string;
}

export interface DeviceScreenshotResult {
  readonly deviceId: string;
  readonly path: string;
  readonly sizeBytes: number;
}

interface TrackedAgentSession {
  readonly key: string;
  readonly session: string;
  readonly deviceId: string;
  readonly conversationId: string;
  readonly launcherPath: string;
}

/**
 * The Dispositivo service (Fase A: iOS Simulators and USB iPhones on this Mac). Nothing starts
 * with the core: the hub starts when a simulator is opened, agent-device only for an agent while
 * `agentAccess` is on, and both stop when the setting that allowed them goes off.
 */
export class DeviceService {
  readonly toolchain: DeviceToolchain;
  readonly host: DeviceHost;
  readonly proxy: DeviceHubProxy;
  /** Told when the settings or the open simulator change (engine → `device` push). */
  readonly listeners = new Set<(push: DevicePush) => void>();

  private readonly settingsStore?: DeviceSettingsStore;
  private settings: DeviceSettings = deviceSettingsSchema.parse({});
  private openDeviceId: string | null = null;
  private openStream: DeviceStreamInfo | null = null;
  private readonly agentSessions = new Map<string, TrackedAgentSession>();
  private readonly orientations = new Map<string, DeviceOrientation>();
  /**
   * One at a time: opening (from the panel or an agent), closing, the settings and their
   * teardown, the core's dispose. An open runs whole before a teardown, or after it.
   */
  private turn: Promise<unknown> = Promise.resolve();
  /**
   * Revocations asked for and not yet done (Dispositivo off, agent access off). The gate is
   * closed from the moment one is asked: an open on its way meets it at its next step and stops,
   * before it starts anything more or registers anything.
   */
  private readonly revoking = { enabled: 0, agentAccess: 0 };
  private disposed = false;

  constructor(options: DeviceServiceOptions) {
    this.settingsStore = options.settingsStore;
    this.toolchain = options.toolchain ?? new DeviceToolchain({ dataDir: options.dataDir });
    this.host = options.host ?? new LocalDeviceHost({ toolchain: this.toolchain, log: options.log });
    this.proxy =
      options.proxy ??
      new DeviceHubProxy({
        getHubOrigin: () => this.host.currentHub()?.origin ?? null,
        screenshot: (deviceId) => {
          this.requireEnabled();
          return captureSimulatorPng(this.host.run, deviceId);
        },
      });
  }

  /** Reads the saved settings; starts nothing. */
  async init(): Promise<DeviceSettings> {
    if (!this.settingsStore) return this.getSettings();
    const saved = await this.settingsStore.get().catch(() => null);
    this.settings = deviceSettingsSchema.parse(saved ?? {});
    return this.getSettings();
  }

  getSettings(): DeviceSettings {
    return { ...this.settings };
  }

  /**
   * Whether `cadrega_devices` and its instruction go to a new provider session. Never on Windows,
   * whatever the saved settings say: no simulator or iPhone tool runs there (macOS and Linux follow
   * the settings, as always).
   */
  agentMcpEnabled(): boolean {
    return this.toolchain.platform !== "win32" && this.enabledNow() && this.settings.agentAccess && this.revoking.agentAccess === 0;
  }

  async setSettings(patch: DeviceSettingsPatch): Promise<DeviceSettings> {
    // A revocation closes the gate now; its teardown waits for the open on its way, which stops.
    const offEnabled = patch.enabled === false;
    const offAgents = patch.agentAccess === false;
    if (offEnabled) this.revoking.enabled++;
    if (offAgents) this.revoking.agentAccess++;
    try {
      return await this.exclusive(() => this.applySettings(patch));
    } finally {
      if (offEnabled) this.revoking.enabled--;
      if (offAgents) this.revoking.agentAccess--;
    }
  }

  private async applySettings(patch: DeviceSettingsPatch): Promise<DeviceSettings> {
    const prev = this.settings;
    const next = deviceSettingsSchema.parse({
      enabled: patch.enabled ?? prev.enabled,
      agentAccess: patch.agentAccess ?? prev.agentAccess,
    });
    await this.settingsStore?.save(next);
    this.settings = next;

    try {
      if (!next.enabled && prev.enabled) {
        // Every ticket and every connection they let in end at once, before anything stops.
        this.proxy.revokeAll();
        this.setOpen(null, null);
        await this.releaseAllAgentSessions();
        await this.host.stopAll();
      } else if (!next.agentAccess && prev.agentAccess) {
        await this.releaseAllAgentSessions();
        await this.host.stopAgent();
      }
    } finally {
      // Said even when a stop failed (its error goes back to whoever asked).
      this.changed();
    }
    return this.getSettings();
  }

  async status(): Promise<DeviceStatus> {
    const toolchain = await this.host.status();
    if (!toolchain.hubRunning && this.openStream) this.setOpen(null, null);
    return {
      settings: this.getSettings(),
      toolchain,
      openDeviceId: this.openDeviceId,
      stream: this.openStream,
    };
  }

  /**
   * The consent step's install: expo-device-hub, and agent-device only while `agentAccess` is on
   * (turning agent access on and calling setup again installs it then).
   */
  async setup(): Promise<DeviceToolchainStatus> {
    this.requireEnabled();
    if (!this.toolchain.platformSupported) throw new Error("Il simulatore iOS richiede un Mac con Xcode.");
    await this.toolchain.ensureDeviceHub();
    if (this.settings.agentAccess) await this.toolchain.ensureAgentDevice();
    return this.host.status();
  }

  async list(): Promise<DeviceListResult> {
    const [listed, toolchain] = await Promise.all([this.host.listDevices(), this.host.status()]);
    return {
      devices: listed.devices,
      toolchain,
      ...(listed.warnings.length > 0 ? { warnings: listed.warnings } : {}),
    };
  }

  /** Boots (if needed) and streams a simulator for this Mac's Dispositivo panel. */
  async open(rawDeviceId: string): Promise<DeviceOpenResult> {
    this.requireEnabled();
    const udid = validateUdid(rawDeviceId);
    return this.exclusive(async () => {
      // Checked again at every step: turned off meanwhile, nothing more starts and no stream is given.
      const allowed = () => this.requireEnabled();
      allowed();
      const device = await this.findSimulator(udid);
      allowed();
      const booted = await this.boot(device, () => this.host.ensureHubReady(), allowed);
      allowed();
      return { device: booted, stream: this.streamFor(booted.udid) };
    });
  }

  async openForAgent(input: {
    readonly conversationId: string;
    readonly deviceId?: string;
    readonly name?: string;
  }): Promise<AgentDeviceOpenResult> {
    this.requireAgentEnabled();
    return this.exclusive(() => this.openForAgentNow(input));
  }

  private async openForAgentNow(input: {
    readonly conversationId: string;
    readonly deviceId?: string;
    readonly name?: string;
  }): Promise<AgentDeviceOpenResult> {
    // Checked again at every step: revoked meanwhile, nothing more starts and nothing is registered.
    const allowed = () => this.requireAgentEnabled();
    allowed();
    const listed = await this.host.listDevices();
    allowed();
    const simulators = listed.devices.filter((d) => d.kind === "simulator");
    if (simulators.length === 0) {
      throw new Error(
        "Nessun simulatore iOS disponibile: installa Xcode e almeno un runtime iOS (Xcode › Impostazioni › Componenti).",
      );
    }
    let target: DeviceInfo | undefined;
    if (input.deviceId) {
      const udid = validateUdid(input.deviceId);
      target = simulators.find((d) => d.id === udid || d.udid === udid);
      if (!target) throw new Error(`Simulatore iOS non trovato: ${udid}`);
    } else if (input.name) {
      const needle = input.name.trim().toLowerCase();
      target =
        simulators.find((d) => d.name.toLowerCase() === needle) ??
        simulators.find((d) => d.name.toLowerCase().includes(needle));
      if (!target) throw new Error(`Nessun simulatore iOS corrisponde a «${input.name}».`);
    } else {
      target =
        (this.openDeviceId ? simulators.find((d) => d.udid === this.openDeviceId) : undefined) ??
        simulators.find((d) => d.state === "booted") ??
        simulators[0]!;
    }

    let nodePath = this.toolchain.nodePath;
    let endpoint: Awaited<ReturnType<DeviceHost["ensureAgentReady"]>>["agentDevice"] | undefined;
    const booted = await this.boot(
      target,
      async () => {
        const ready = await this.host.ensureAgentReady();
        nodePath = ready.nodePath;
        endpoint = ready.agentDevice;
      },
      allowed,
    );
    allowed();

    const session = buildAgentSessionId(input.conversationId, booted.udid);
    const key = `${input.conversationId}:${booted.udid}`;
    const { launcherPath } = await bindAgentDeviceLauncher({
      stateDir: this.toolchain.agentDeviceStateDir,
      nodePath,
      endpoint: endpoint!,
      session,
      deviceId: booted.udid,
    });
    try {
      allowed();
    } catch (error) {
      // Revoked while it was written: the launcher goes (unless an earlier open of this same
      // session still holds it, which the teardown after this releases).
      if (!this.agentSessions.has(key)) await removeAgentDeviceLauncher(this.toolchain.agentDeviceStateDir, session);
      throw error;
    }
    this.streamFor(booted.udid);
    this.agentSessions.set(key, { key, session, deviceId: booted.udid, conversationId: input.conversationId, launcherPath });
    await pruneAgentDeviceLaunchers(
      this.toolchain.agentDeviceStateDir,
      new Set([...this.agentSessions.values()].map((s) => s.session)),
    );
    return { device: booted, session, launcherPath, instructions: buildAgentOpenInstructions(booted, launcherPath) };
  }

  /**
   * Closes a simulator. From an agent (`conversationId`): its own agent-device sessions only, and
   * the panel's stream stays unless it shuts the simulator down. From the panel: every session on
   * that simulator, and the stream.
   */
  async close(options?: {
    readonly deviceId?: string;
    readonly shutdown?: boolean;
    readonly conversationId?: string;
  }): Promise<DeviceCloseResult> {
    // Validated before its turn: a bad id is refused at once.
    if (options?.deviceId) validateUdid(options.deviceId);
    return this.exclusive(() => this.closeNow(options));
  }

  private async closeNow(options?: {
    readonly deviceId?: string;
    readonly shutdown?: boolean;
    readonly conversationId?: string;
  }): Promise<DeviceCloseResult> {
    const fromAgent = options?.conversationId !== undefined;
    const named = options?.deviceId ? validateUdid(options.deviceId) : undefined;
    const own = (entry: TrackedAgentSession) => !fromAgent || entry.conversationId === options!.conversationId;
    // Unnamed: an agent closes what it opened, the panel the simulator it shows.
    const targets = named
      ? [named]
      : fromAgent
        ? [...new Set([...this.agentSessions.values()].filter(own).map((entry) => entry.deviceId))]
        : this.openDeviceId
          ? [this.openDeviceId]
          : [];

    for (const entry of [...this.agentSessions.values()]) {
      if (!own(entry) || !targets.includes(entry.deviceId)) continue;
      this.agentSessions.delete(entry.key);
      await this.host.releaseAgentSession(entry.session);
      await removeAgentDeviceLauncher(this.toolchain.agentDeviceStateDir, entry.session);
    }

    for (const target of targets) {
      if (!fromAgent || options?.shutdown) {
        // Its tickets, and the stream and input socket they already let in.
        this.proxy.revokeDevice(target);
        if (this.openDeviceId === target) this.setOpen(null, null);
      }
      if (options?.shutdown) {
        this.orientations.delete(target);
        await this.host.shutdownSimulator(target);
      }
    }
    this.changed();
    return { closed: true, ...(targets[0] ? { deviceId: targets[0] } : {}) };
  }

  async action(rawDeviceId: string, action: DeviceAction): Promise<DeviceActionResult> {
    this.requireEnabled();
    const udid = validateUdid(rawDeviceId);

    if (action.type === "shutdown") {
      await this.close({ deviceId: udid, shutdown: true });
      return { ok: true, action: "shutdown" };
    }
    if (action.type === "boot") {
      await this.host.bootSimulator(udid);
      return { ok: true, action: "boot" };
    }
    const resolved: DeviceAction =
      action.type === "rotate" && !action.orientation
        ? { type: "rotate", orientation: nextOrientation(this.orientations.get(udid)) }
        : action;
    const result = await runDeviceAction(this.host.run, udid, resolved, {
      hubOrigin: this.host.currentHub()?.origin ?? null,
      // The panel shows it at once: nothing is kept on disk.
      saveScreenshot: false,
      includeScreenshotBase64: true,
    });
    if (resolved.type === "rotate" && resolved.orientation) this.orientations.set(udid, resolved.orientation);
    return result;
  }

  /** A screenshot kept on disk for an agent to read (its newest `KEPT_SCREENSHOTS` stay). */
  async screenshot(rawDeviceId?: string): Promise<DeviceScreenshotResult> {
    this.requireEnabled();
    const target = rawDeviceId ? validateUdid(rawDeviceId) : this.openDeviceId;
    if (!target) throw new Error("Nessun simulatore aperto: chiama prima device_open o indica deviceId.");
    const result = await runDeviceAction(this.host.run, target, { type: "screenshot" }, {
      screenshotsDir: this.toolchain.screenshotsDir,
      saveScreenshot: true,
      includeScreenshotBase64: false,
    });
    if (!result.screenshotPath) throw new Error("Lo screenshot non ha prodotto nessun file.");
    await pruneScreenshots(this.toolchain.screenshotsDir, KEPT_SCREENSHOTS);
    const info = await stat(result.screenshotPath).catch(() => null);
    return { deviceId: target, path: result.screenshotPath, sizeBytes: info?.size ?? 0 };
  }

  async deployUsb(request: DeviceUsbDeployRequest): Promise<DeviceUsbDeployResult> {
    this.requireEnabled();
    return this.host.deployUsb(request);
  }

  /** A fresh ticket (and the stream's paths with it) for a simulator, the open one by default. */
  mintTicket(rawDeviceId?: string): DeviceTicketResult {
    this.requireEnabled();
    const target = rawDeviceId ? validateUdid(rawDeviceId) : this.openDeviceId;
    if (!target) throw new Error("Nessun simulatore aperto: aprine uno prima.");
    const stream = this.streamFor(target, target === this.openDeviceId);
    return { ticket: stream.ticket, expiresAt: stream.expiresAt, stream };
  }

  /**
   * The core is closing: the gate shuts and every stream is cut now; once an open on its way has
   * stopped, every agent-device session is released and the hub and the daemon are stopped.
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.proxy.close();
    await this.exclusive(async () => {
      await this.releaseAllAgentSessions().catch(() => undefined);
      this.openDeviceId = null;
      this.openStream = null;
      this.listeners.clear();
      await this.host.stopAll();
    });
  }

  private async findSimulator(udid: string): Promise<DeviceInfo> {
    const listed = await this.host.listDevices();
    const device = listed.devices.find((d) => d.id === udid || d.udid === udid);
    if (!device) throw new Error(`Simulatore non trovato: ${udid}. Aggiorna l'elenco e riprova.`);
    if (device.kind !== "simulator") {
      throw new Error(
        `«${device.name}» è un iPhone reale: la scheda mostra dal vivo solo i simulatori. Per installarci un'app usa «Installa sul mio iPhone».`,
      );
    }
    return device;
  }

  private async boot(device: DeviceInfo, ready: () => Promise<unknown>, allowed: () => void): Promise<DeviceInfo> {
    await ready();
    allowed();
    if (device.state === "booted") await this.host.attachSimulator(device.udid);
    else await this.host.bootSimulator(device.udid);
    return { ...device, state: "booted" };
  }

  /** Mints a ticket for a simulator; it becomes the open one unless told otherwise. */
  private streamFor(udid: string, makeOpen = true): DeviceStreamInfo {
    const { ticket, expiresAt } = this.proxy.issueTicket(udid);
    const stream = this.proxy.buildStreamInfo(udid, ticket, expiresAt);
    if (makeOpen) this.setOpen(udid, stream);
    return stream;
  }

  private setOpen(deviceId: string | null, stream: DeviceStreamInfo | null): void {
    const moved = this.openDeviceId !== deviceId;
    this.openDeviceId = deviceId;
    this.openStream = stream;
    if (moved) this.changed();
  }

  private changed(): void {
    const push: DevicePush = { type: "device", settings: this.getSettings(), openDeviceId: this.openDeviceId };
    for (const listener of this.listeners) {
      try {
        listener(push);
      } catch {
        this.listeners.delete(listener);
      }
    }
  }

  private async releaseAllAgentSessions(): Promise<void> {
    const entries = [...this.agentSessions.values()];
    this.agentSessions.clear();
    for (const entry of entries) {
      await this.host.releaseAgentSession(entry.session);
      await removeAgentDeviceLauncher(this.toolchain.agentDeviceStateDir, entry.session);
    }
  }

  /** On, with no revocation of it asked for and the core not closing. */
  private enabledNow(): boolean {
    return !this.disposed && this.settings.enabled && this.revoking.enabled === 0;
  }

  private requireEnabled(): void {
    if (!this.enabledNow()) {
      throw new Error("La scheda Dispositivo è spenta: attivala in Impostazioni › Dispositivo.");
    }
  }

  private requireAgentEnabled(): void {
    this.requireEnabled();
    if (!this.settings.agentAccess || this.revoking.agentAccess > 0) {
      throw new Error("L'accesso agenti al simulatore è spento: attivalo in Impostazioni › Dispositivo.");
    }
  }

  /** Runs a task after every one queued before it, alone. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.turn.then(task, task);
    this.turn = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function nextOrientation(current: DeviceOrientation | undefined): DeviceOrientation {
  const index = ROTATION_CYCLE.indexOf(current ?? "portrait");
  return ROTATION_CYCLE[(index + 1) % ROTATION_CYCLE.length]!;
}

async function pruneScreenshots(dir: string, keep: number): Promise<void> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((name) => /^sim-.+\.png$/.test(name));
  if (names.length <= keep) return;
  const dated = await Promise.all(
    names.map(async (name) => ({ name, at: (await stat(join(dir, name)).catch(() => null))?.mtimeMs ?? 0 })),
  );
  dated.sort((a, b) => b.at - a.at);
  await Promise.all(dated.slice(keep).map(({ name }) => rm(join(dir, name), { force: true }).catch(() => undefined)));
}
