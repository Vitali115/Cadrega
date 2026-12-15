import { Cell, deviceRpc, type DeviceRequester, type DeviceRpc } from "@cadrega/client";
import type {
  DeviceAction,
  DeviceActionResult,
  DeviceInfo,
  DevicePush,
  DeviceSettingsPatch,
  DeviceStatus,
  DeviceStreamInfo,
  DeviceUsbDeployRequest,
  DeviceUsbDeployResult,
  Push,
} from "@cadrega/contracts";
import { t } from "../i18n";

/**
 * Dispositivo as a window holds it: `device.status` and the devices, read when the panel or
 * Settings › Dispositivo is looked at, read again on every `device` push (the settings changed, an
 * agent opened or closed a simulator) and after the core restarts. One per client: the panel and
 * Settings share it.
 */

export type DeviceBusy = "settings" | "setup" | "list" | "open" | "close" | "shutdown" | "boot" | "action" | "deploy";

export interface DeviceStoreState {
  readonly status: DeviceStatus | null;
  readonly devices: readonly DeviceInfo[];
  readonly warnings: readonly string[];
  /** The devices were read at least once. */
  readonly listed: boolean;
  /** What the store is doing now; the controls it concerns wait. */
  readonly busy: DeviceBusy | null;
  /** The last refusal, in the core's words; cleared by the next success. */
  readonly error: string | null;
}

export const EMPTY_DEVICE_STATE: DeviceStoreState = {
  status: null,
  devices: [],
  warnings: [],
  listed: false,
  busy: null,
  error: null,
};

/** What the panel shows, by where Dispositivo stands. */
export type DevicePhase =
  /** The first status is on its way. */
  | "loading"
  /** The core refused it (a window on another Computer, a core without Dispositivo). */
  | "unavailable"
  /** Not a Mac. */
  | "unsupported"
  /** A Mac without Xcode's simctl. */
  | "noXcode"
  /** Off, or its tools not installed: the consent card. */
  | "consent"
  /** The tools are being installed. */
  | "installing"
  | "ready";

export function devicePhase(state: DeviceStoreState): DevicePhase {
  const status = state.status;
  if (!status) return state.error ? "unavailable" : "loading";
  if (!status.toolchain.platformSupported) return "unsupported";
  if (!status.toolchain.xcodeAvailable) return "noXcode";
  if (state.busy === "setup" || status.toolchain.installing) return "installing";
  if (!status.settings.enabled || !status.toolchain.hubInstalled) return "consent";
  return "ready";
}

export const simulators = (devices: readonly DeviceInfo[]) => devices.filter((d) => d.kind === "simulator");
/** Every iPhone devicectl lists: the paired ones by USB, and those it reaches on the network. */
export const iphones = (devices: readonly DeviceInfo[]) => devices.filter((d) => d.kind === "physical");
/** The iPhones «Installa sul mio iPhone» installs on: plugged in by USB, paired and ready (the core checks again). */
export const usbIphones = (devices: readonly DeviceInfo[]) =>
  devices.filter((d) => d.kind === "physical" && d.state === "connected" && d.connectionType === "usb");
/** iPhones devicectl reaches only over the network: listed, never installed on from here. */
export const networkIphones = (devices: readonly DeviceInfo[]) =>
  devices.filter((d) => d.kind === "physical" && d.connectionType === "network");

/** The simulator the picker starts on: the open one, else a booted one, else the newest iPhone. */
export function preferredSimulator(devices: readonly DeviceInfo[], openDeviceId: string | null): DeviceInfo | undefined {
  const sims = simulators(devices);
  return (
    (openDeviceId ? sims.find((d) => d.udid === openDeviceId || d.id === openDeviceId) : undefined) ??
    sims.find((d) => d.state === "booted") ??
    sims.find((d) => /iphone/i.test(d.name) && d.state !== "unavailable") ??
    sims.find((d) => d.state !== "unavailable")
  );
}

function stateWord(state: DeviceInfo["state"]): string {
  switch (state) {
    case "booted":
      return t("device.state.booted");
    case "shutdown":
      return t("device.state.shutdown");
    case "connected":
      return t("device.state.connected");
    case "unavailable":
      return t("device.state.unavailable");
  }
}

/** «iOS 18.2 · acceso», «iOS 17.5 · USB». */
export function deviceSubtitle(device: DeviceInfo): string {
  const os = device.osVersion ? `iOS ${device.osVersion.replace(/^iOS\s*/i, "")}` : "iOS";
  if (device.kind === "physical") {
    const link = device.connectionType === "network" ? t("device.connection.network") : "USB";
    return `${os} · ${device.state === "connected" ? link : stateWord(device.state)}`;
  }
  return `${os} · ${stateWord(device.state)}`;
}

/**
 * The core's refusals as a person reads them. The core already speaks Italian: these patterns are
 * the English of an older core, said in the same words; the rest as they come.
 */
export function deviceErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/requires macOS/i.test(raw)) return t("device.error.requiresMacOs");
  if (/xcrun was not found|Install Xcode/i.test(raw)) return t("device.error.noXcode");
  if (/Device support is disabled/i.test(raw)) return t("device.error.disabled");
  if (/No open simulator/i.test(raw)) return t("device.error.noOpenSimulator");
  // LocalDeviceHost.deployUsb: an iPhone on the network, or not plugged in.
  if (/reachable over the network, not by USB/i.test(raw))
    return t("device.error.networkOnly");
  if (/not connected to this Mac by USB/i.test(raw))
    return t("device.error.notConnectedUsb");
  if (/plugged in by USB but not ready/i.test(raw))
    return t("device.error.usbNotReady");
  // remote-commands.ts, from a window of another Mac.
  if (/Da un altro Mac|another (Mac|Computer)|from afar/i.test(raw))
    return t("device.error.localMacOnly");
  return raw.replace(/^Error:\s*/, "");
}

/** Something the store is doing: a person's (a click) or its own (a push read again). */
interface Operation {
  readonly busy: DeviceBusy;
  readonly background: boolean;
}

export class DeviceStore {
  readonly state = new Cell<DeviceStoreState>(EMPTY_DEVICE_STATE);
  readonly rpc: DeviceRpc;
  private serial = 0;
  private watching = 0;
  private unsubscribe: (() => void) | null = null;
  /**
   * What runs now, in the order it began. `busy` is the newest of the person's, else the newest
   * of the store's own: a read again on a push never hides, nor ends, what the person started.
   */
  private readonly operations = new Set<Operation>();

  constructor(
    private readonly client: DeviceRequester & {
      device?: Cell<DevicePush | null>;
      pushes?: Set<(push: Push) => void>;
    },
  ) {
    this.rpc = deviceRpc(client);
  }

  /** While a panel or Settings shows it: pushes are followed; the returned function lets go. */
  watch(): () => void {
    if (this.watching++ === 0) {
      const again = () => void this.refresh({ list: this.state.get().listed, background: true }).catch(() => {});
      const offDevice = this.client.device?.subscribe(again);
      const onPush = (push: Push) => {
        if (push.type === "reset" && !push.error) again();
      };
      this.client.pushes?.add(onPush);
      this.unsubscribe = () => {
        offDevice?.();
        this.client.pushes?.delete(onPush);
      };
    }
    // The devices too, once the status says Dispositivo is ready (refresh decides).
    void this.refresh({ list: true, background: true }).catch(() => {});
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.watching === 0) {
        this.unsubscribe?.();
        this.unsubscribe = null;
      }
    };
  }

  /**
   * `device.status`, and the devices too when asked (and Dispositivo is ready to list them).
   * `background`: the store's own reading (a push, the first look): it leaves the person's
   * operation and its refusal as they are.
   */
  async refresh(options: { list?: boolean; background?: boolean } = {}): Promise<DeviceStatus | null> {
    const serial = ++this.serial;
    try {
      const status = await this.rpc.status();
      if (serial !== this.serial) return status;
      this.patch(options.background ? { status } : { status, error: null });
      // Ready by the core's account (an install of this store's finishing counts as done).
      if (options.list && devicePhase({ ...this.state.get(), busy: null }) === "ready") await this.list({ background: options.background });
      return status;
    } catch (error) {
      if (serial === this.serial) this.patch({ error: deviceErrorText(error) });
      return null;
    }
  }

  async list(options: { background?: boolean } = {}): Promise<void> {
    await this.run("list", { background: !!options.background }, async () => {
      const listed = await this.rpc.list();
      const status = this.state.get().status;
      this.patch({
        devices: listed.devices,
        warnings: listed.warnings ?? [],
        listed: true,
        ...(status ? { status: { ...status, toolchain: listed.toolchain } } : {}),
      });
    });
  }

  /** «Attiva e installa»: Dispositivo on, then its tools (expo-device-hub; agent-device with agent access). */
  async enableAndSetup(options: { agentAccess?: boolean } = {}): Promise<boolean> {
    const enabled = await this.setSettings({ enabled: true, ...(options.agentAccess !== undefined ? { agentAccess: options.agentAccess } : {}) });
    if (!enabled) return false;
    return this.setup();
  }

  async setup(): Promise<boolean> {
    const done = await this.run("setup", {}, async () => {
      const toolchain = await this.rpc.setup();
      const status = this.state.get().status;
      if (status) this.patch({ status: { ...status, toolchain } });
      await this.refresh({ list: true });
    });
    if (!done) {
      // The toolchain's own account of it (its last error, what is installed) read again; the
      // refusal stays said.
      const error = this.state.get().error;
      await this.refresh();
      if (error) this.patch({ error });
    }
    return done;
  }

  async setSettings(patch: DeviceSettingsPatch): Promise<boolean> {
    return this.run("settings", {}, async () => {
      const settings = await this.rpc.setSettings(patch);
      const status = this.state.get().status;
      if (status) this.patch({ status: { ...status, settings } });
      // Turned off, the core closed the stream: the status says so.
      if (patch.enabled === false) await this.refresh();
    });
  }

  /** Boots (when needed) and streams a simulator; the stream to show at once. */
  async open(deviceId: string): Promise<DeviceStreamInfo | null> {
    let stream: DeviceStreamInfo | null = null;
    await this.run("open", {}, async () => {
      const opened = await this.rpc.open(deviceId);
      stream = opened.stream;
      const state = this.state.get();
      this.patch({
        devices: state.devices.map((d) => (d.udid === opened.device.udid ? opened.device : d)),
        ...(state.status ? { status: { ...state.status, openDeviceId: opened.device.udid, stream: opened.stream } } : {}),
      });
    });
    return stream;
  }

  /** «Chiudi»: the stream ends, the simulator stays on. «Spegni»: shut down too. */
  async close(deviceId: string | undefined, shutdown = false): Promise<boolean> {
    return this.run(shutdown ? "shutdown" : "close", {}, async () => {
      await this.rpc.close({ ...(deviceId ? { deviceId } : {}), shutdown });
      const status = this.state.get().status;
      if (status && (!deviceId || status.openDeviceId === deviceId)) this.patch({ status: { ...status, openDeviceId: null, stream: null } });
      await this.refresh({ list: true });
    });
  }

  async boot(deviceId: string): Promise<boolean> {
    return this.run("boot", {}, async () => {
      await this.rpc.action(deviceId, { type: "boot" });
      await this.list();
    });
  }

  /** One control of the rail; its result (a screenshot's PNG) or null when refused. */
  async action(deviceId: string, action: DeviceAction): Promise<DeviceActionResult | null> {
    let result: DeviceActionResult | null = null;
    await this.run("action", {}, async () => {
      result = await this.rpc.action(deviceId, action);
    });
    return result;
  }

  /** «Installa sul mio iPhone»: throws the core's refusal, for the sheet to show in full. */
  async deployUsb(request: DeviceUsbDeployRequest): Promise<DeviceUsbDeployResult> {
    const operation = this.begin("deploy", false);
    try {
      return await this.rpc.deployUsb(request);
    } finally {
      this.end(operation);
    }
  }

  clearError() {
    if (this.state.get().error) this.patch({ error: null });
  }

  private async run(busy: DeviceBusy, options: { background?: boolean }, job: () => Promise<void>): Promise<boolean> {
    const background = !!options.background;
    const operation = this.begin(busy, background);
    // A person's new attempt clears the last refusal; the store's own reading leaves it said.
    if (!background && this.state.get().error) this.patch({ error: null });
    try {
      await job();
      return true;
    } catch (error) {
      this.patch({ error: deviceErrorText(error) });
      return false;
    } finally {
      this.end(operation);
    }
  }

  private begin(busy: DeviceBusy, background: boolean): Operation {
    const operation: Operation = { busy, background };
    this.operations.add(operation);
    this.showBusy();
    return operation;
  }

  private end(operation: Operation) {
    this.operations.delete(operation);
    this.showBusy();
  }

  private showBusy() {
    let mine: Operation | undefined;
    let own: Operation | undefined;
    for (const operation of this.operations) {
      if (operation.background) own = operation;
      else mine = operation;
    }
    const busy = (mine ?? own)?.busy ?? null;
    if (this.state.get().busy !== busy) this.patch({ busy });
  }

  private patch(next: Partial<DeviceStoreState>) {
    this.state.set({ ...this.state.get(), ...next });
  }
}

const stores = new WeakMap<object, DeviceStore>();
export function deviceStore(client: ConstructorParameters<typeof DeviceStore>[0]): DeviceStore {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new DeviceStore(client)));
  return store;
}

export type ToolchainTone = "on" | "pending" | "off" | "warn";
export interface ToolchainRow {
  readonly key: "platform" | "xcode" | "hub" | "agent";
  readonly title: string;
  readonly detail: string;
  readonly value: string;
  readonly tone: ToolchainTone;
}

/** Settings › Dispositivo's account of the tools, one row each, from `device.status`. */
export function toolchainRows(status: DeviceStatus): ToolchainRow[] {
  const tc = status.toolchain;
  const installing = !!tc.installing;
  const hubVersion = tc.hubVersion ?? t("device.toolchain.unknownVersion");
  const agentVersion = tc.agentDeviceVersion ?? t("device.toolchain.unknownVersion");
  return [
    {
      key: "platform",
      title: t("device.toolchain.platform.title"),
      detail: t("device.toolchain.platform.detail"),
      value: tc.platformSupported ? "macOS" : t("device.toolchain.platform.unsupported"),
      tone: tc.platformSupported ? "on" : "off",
    },
    {
      key: "xcode",
      title: "Xcode",
      detail: t("device.toolchain.xcode.detail"),
      value: tc.xcodeAvailable ? t("device.toolchain.available") : t("device.toolchain.notInstalled"),
      tone: tc.xcodeAvailable ? "on" : tc.platformSupported ? "warn" : "off",
    },
    {
      key: "hub",
      title: "expo-device-hub",
      detail: tc.hubInstalled
        ? tc.hubRunning
          ? t("device.toolchain.hub.runningDetail", { version: hubVersion })
          : t("device.toolchain.hub.stoppedDetail", { version: hubVersion })
        : t("device.toolchain.hub.missingDetail"),
      value: installing && !tc.hubInstalled ? t("device.toolchain.installing") : tc.hubInstalled ? (tc.hubRunning ? t("device.toolchain.running") : t("device.toolchain.installed")) : t("device.toolchain.notInstalled"),
      tone: installing && !tc.hubInstalled ? "pending" : tc.hubInstalled ? "on" : "off",
    },
    {
      key: "agent",
      title: "agent-device",
      detail: tc.agentDeviceInstalled
        ? t("device.toolchain.agent.installedDetail", { version: agentVersion })
        : status.settings.agentAccess
          ? t("device.toolchain.agent.neededDetail")
          : t("device.toolchain.agent.optionalDetail"),
      value: tc.agentDeviceInstalled ? t("device.toolchain.installed") : status.settings.agentAccess ? (installing ? t("device.toolchain.installing") : t("device.toolchain.toInstall")) : t("device.toolchain.notRequired"),
      tone: tc.agentDeviceInstalled ? "on" : status.settings.agentAccess ? (installing ? "pending" : "warn") : "off",
    },
  ];
}
