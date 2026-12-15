import { describe, expect, it } from "vitest";
import { Cell } from "@cadrega/client";
import type { Command, DeviceInfo, DevicePush, DeviceStatus, Push } from "@cadrega/contracts";
import { checkDeployForm, checkDeviceUrl, screenshotName } from "./deviceForms";
import {
  DeviceStore,
  EMPTY_DEVICE_STATE,
  deviceErrorText,
  devicePhase,
  deviceSubtitle,
  networkIphones,
  preferredSimulator,
  toolchainRows,
  usbIphones,
  type DeviceBusy,
  type DeviceStoreState,
} from "./deviceStore";

const toolchain = (over: Partial<DeviceStatus["toolchain"]> = {}): DeviceStatus["toolchain"] => ({
  platformSupported: true,
  xcodeAvailable: true,
  hubInstalled: true,
  hubVersion: "0.15.3",
  hubRunning: false,
  agentDeviceInstalled: false,
  ...over,
});
const status = (over: Partial<DeviceStatus> = {}, tool: Partial<DeviceStatus["toolchain"]> = {}): DeviceStatus => ({
  settings: { enabled: true, agentAccess: false },
  toolchain: toolchain(tool),
  openDeviceId: null,
  stream: null,
  ...over,
});
const sim = (n: number, over: Partial<DeviceInfo> = {}): DeviceInfo => ({
  id: `SIM-0000-000${n}`,
  udid: `SIM-0000-000${n}`,
  name: `iPhone 1${n}`,
  platform: "ios",
  kind: "simulator",
  state: "shutdown",
  osVersion: "18.2",
  model: "iPhone",
  ...over,
});
const at = (state: Partial<DeviceStoreState>): DeviceStoreState => ({ ...EMPTY_DEVICE_STATE, ...state });

describe("where Dispositivo stands", () => {
  it("one phase per case, in the order a person meets them", () => {
    expect(devicePhase(at({}))).toBe("loading");
    expect(devicePhase(at({ error: "refused" }))).toBe("unavailable");
    expect(devicePhase(at({ status: status({}, { platformSupported: false, xcodeAvailable: false }) }))).toBe("unsupported");
    expect(devicePhase(at({ status: status({}, { xcodeAvailable: false }) }))).toBe("noXcode");
    expect(devicePhase(at({ status: status({ settings: { enabled: false, agentAccess: false } }) }))).toBe("consent");
    expect(devicePhase(at({ status: status({}, { hubInstalled: false }) }))).toBe("consent");
    expect(devicePhase(at({ status: status({}, { hubInstalled: false }), busy: "setup" }))).toBe("installing");
    expect(devicePhase(at({ status: status({}, { installing: true }) }))).toBe("installing");
    expect(devicePhase(at({ status: status() }))).toBe("ready");
  });

  it("starts the picker on the open simulator, else a booted one, else an iPhone", () => {
    const devices = [sim(1, { name: "iPad Air" }), sim(2), sim(3, { state: "booted" }), sim(4, { kind: "physical", state: "connected" })];
    expect(preferredSimulator(devices, "SIM-0000-0002")?.udid).toBe("SIM-0000-0002");
    expect(preferredSimulator(devices, null)?.udid).toBe("SIM-0000-0003");
    expect(preferredSimulator([sim(1, { name: "iPad Air" }), sim(2)], null)?.udid).toBe("SIM-0000-0002");
    expect(preferredSimulator([sim(4, { kind: "physical" })], null)).toBeUndefined();
  });

  it("says a device's OS and state in Italian", () => {
    expect(deviceSubtitle(sim(1, { state: "booted" }))).toBe("iOS 18.2 · acceso");
    expect(deviceSubtitle(sim(1))).toBe("iOS 18.2 · spento");
    expect(deviceSubtitle(sim(1, { kind: "physical", state: "connected", connectionType: "usb", osVersion: "iOS 17.5" }))).toBe("iOS 17.5 · USB");
    expect(deviceSubtitle(sim(1, { kind: "physical", state: "unavailable" }))).toBe("iOS 18.2 · non disponibile");
  });

  it("offers to install only on an iPhone plugged in by USB and ready; one on the network apart", () => {
    const usb = sim(1, { kind: "physical", state: "connected", connectionType: "usb" });
    const tunnel = sim(2, { kind: "physical", state: "connected", connectionType: "network" });
    const wifi = sim(3, { kind: "physical", state: "unavailable", connectionType: "network" });
    const unpaired = sim(4, { kind: "physical", state: "unavailable", connectionType: "usb" });
    const offline = sim(5, { kind: "physical", state: "unavailable" });
    const all = [sim(6), usb, tunnel, wifi, unpaired, offline];
    expect(usbIphones(all)).toEqual([usb]);
    expect(networkIphones(all)).toEqual([tunnel, wifi]);
    expect(deviceErrorText(new Error('iPhone "Spare" is reachable over the network, not by USB: installing from Cadrega needs the USB cable.'))).toMatch(/in rete, non via USB.*cavo USB/);
    expect(deviceErrorText(new Error("iPhone X is not connected to this Mac by USB. Connect it with a USB cable"))).toMatch(/non è collegato al Mac via USB/);
  });

  it("says an older core's English refusals in Italian, and the rest as they come", () => {
    expect(deviceErrorText(new Error("iOS Simulator support requires macOS with Xcode."))).toMatch(/Mac con Xcode/);
    expect(deviceErrorText(new Error("Device support is disabled. Enable it in Settings > Dispositivo first."))).toMatch(/spenta.*Impostazioni › Dispositivo/);
    // Today's core already says it in Italian: its words pass as they are.
    for (const said of [
      "La scheda Dispositivo è spenta: attivala in Impostazioni › Dispositivo.",
      "Nessun simulatore aperto: aprine uno prima.",
      "Il comando simctl boot non è riuscito: xcrun non è stato trovato. Installa Xcode e i suoi strumenti da riga di comando.",
      "«Spare» è collegato in rete, non via USB: per installare da Cadrega collegalo al Mac con il cavo USB e riprova.",
    ])
      expect(deviceErrorText(new Error(said))).toBe(said);
    expect(deviceErrorText(new Error("Error: simctl boot failed"))).toBe("simctl boot failed");
    expect(deviceErrorText(new Error("Da un altro Mac questo non si può ancora chiedere."))).toMatch(/Mac di questa finestra/);
    expect(deviceErrorText(new Error("Dispositivo non è disponibile qui."))).toBe("Dispositivo non è disponibile qui.");
  });

  it("accounts for each tool, agent-device only when agents may use it", () => {
    const rows = toolchainRows(status({}, { hubRunning: true }));
    expect(rows.map((r) => r.key)).toEqual(["platform", "xcode", "hub", "agent"]);
    expect(rows[2]).toMatchObject({ value: "In funzione", tone: "on" });
    expect(rows[2]!.detail).toContain("0.15.3");
    expect(rows[3]).toMatchObject({ value: "Non richiesto", tone: "off" });
    const agents = toolchainRows(status({ settings: { enabled: true, agentAccess: true } }));
    expect(agents[3]).toMatchObject({ value: "Da installare", tone: "warn" });
    const installed = toolchainRows(status({ settings: { enabled: true, agentAccess: true } }, { agentDeviceInstalled: true, agentDeviceVersion: "0.9.1" }));
    expect(installed[3]!.detail).toContain("0.9.1");
    expect(toolchainRows(status({}, { xcodeAvailable: false }))[1]).toMatchObject({ value: "Non installato", tone: "warn" });
  });
});

/** A client whose core answers from a table, and whose `device` push the test sends. */
function fakeClient(answers: Partial<Record<Command["method"], (command: Command) => unknown>>) {
  const calls: Command[] = [];
  const pushes = new Set<(push: Push) => void>();
  const client = {
    device: new Cell<DevicePush | null>(null),
    pushes,
    request: async <T,>(command: Command): Promise<T> => {
      calls.push(command);
      const answer = answers[command.method];
      if (!answer) throw new Error(`no answer for ${command.method}`);
      return (await answer(command)) as T;
    },
  };
  return { client, calls, push: (push: Push) => pushes.forEach((fn) => fn(push)) };
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("the store", () => {
  it("reads the status and the devices when watched, again on a `device` push, and lets go", async () => {
    let open: string | null = null;
    const { client, calls } = fakeClient({
      "device.status": () => status({ openDeviceId: open }),
      "device.list": () => ({ devices: [sim(1, { state: open ? "booted" : "shutdown" })], toolchain: toolchain() }),
    });
    const store = new DeviceStore(client);
    const release = store.watch();
    await settle();
    expect(calls.map((c) => c.method)).toEqual(["device.status", "device.list"]);
    expect(store.state.get().devices).toHaveLength(1);
    // An agent opened the simulator: the panel reads it again.
    open = "SIM-0000-0001";
    client.device.set({ type: "device", settings: { enabled: true, agentAccess: true }, openDeviceId: open });
    await settle();
    expect(store.state.get().status?.openDeviceId).toBe(open);
    expect(store.state.get().devices[0]!.state).toBe("booted");
    release();
    const before = calls.length;
    client.device.set({ type: "device", settings: { enabled: true, agentAccess: true }, openDeviceId: null });
    await settle();
    expect(calls).toHaveLength(before);
  });

  it("reads again after the core restarts", async () => {
    const { client, calls, push } = fakeClient({ "device.status": () => status({}, { hubInstalled: false }) });
    const store = new DeviceStore(client);
    const release = store.watch();
    await settle();
    push({ type: "reset" });
    await settle();
    expect(calls.filter((c) => c.method === "device.status")).toHaveLength(2);
    release();
  });

  it("«Attiva e installa»: on first (with the agents' consent when given), then the tools, then the devices", async () => {
    let current = status({ settings: { enabled: false, agentAccess: false } }, { hubInstalled: false });
    const { client, calls } = fakeClient({
      "device.status": () => current,
      "device.settings.set": (command) => {
        const patch = (command as Extract<Command, { method: "device.settings.set" }>).settings;
        current = { ...current, settings: { enabled: patch.enabled ?? current.settings.enabled, agentAccess: patch.agentAccess ?? current.settings.agentAccess } };
        return current.settings;
      },
      "device.setup": () => {
        current = { ...current, toolchain: toolchain({ agentDeviceInstalled: current.settings.agentAccess }) };
        return current.toolchain;
      },
      "device.list": () => ({ devices: [sim(1)], toolchain: current.toolchain }),
    });
    const store = new DeviceStore(client);
    await store.refresh();
    expect(devicePhase(store.state.get())).toBe("consent");
    expect(await store.enableAndSetup({ agentAccess: true })).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(["device.status", "device.settings.set", "device.setup", "device.status", "device.list"]);
    expect(calls[1]).toMatchObject({ settings: { enabled: true, agentAccess: true } });
    expect(devicePhase(store.state.get())).toBe("ready");
    expect(store.state.get().busy).toBeNull();
  });

  it("keeps a failed install's refusal said, with the toolchain read again", async () => {
    const { client } = fakeClient({
      "device.status": () => status({}, { hubInstalled: false, lastError: "npm ERR! network" }),
      "device.setup": () => {
        throw new Error("npm install failed");
      },
    });
    const store = new DeviceStore(client);
    await store.refresh();
    expect(await store.setup()).toBe(false);
    expect(store.state.get().error).toBe("npm install failed");
    expect(store.state.get().status?.toolchain.lastError).toBe("npm ERR! network");
    expect(devicePhase(store.state.get())).toBe("consent");
  });

  it("opens a simulator with its stream, and closing or shutting it down says so to the core", async () => {
    const stream = { deviceId: "SIM-0000-0001", ticket: "t", expiresAt: 1 } as DeviceStatus["stream"];
    const { client, calls } = fakeClient({
      "device.status": () => status(),
      "device.list": () => ({ devices: [sim(1)], toolchain: toolchain() }),
      "device.open": () => ({ device: sim(1, { state: "booted" }), stream }),
      "device.close": () => ({ closed: true }),
    });
    const store = new DeviceStore(client);
    await store.refresh({ list: true });
    expect(await store.open("SIM-0000-0001")).toBe(stream);
    expect(store.state.get().status).toMatchObject({ openDeviceId: "SIM-0000-0001", stream });
    expect(store.state.get().devices[0]!.state).toBe("booted");
    await store.close("SIM-0000-0001", true);
    expect(calls.find((c) => c.method === "device.close")).toEqual({ method: "device.close", deviceId: "SIM-0000-0001", shutdown: true });
  });

  it("a push's reading never hides nor ends what the person started", async () => {
    let finishOpen!: () => void;
    const stream = { deviceId: "SIM-0000-0001", ticket: "t", expiresAt: 1 } as DeviceStatus["stream"];
    const { client, calls } = fakeClient({
      "device.status": () => status(),
      "device.list": () => ({ devices: [sim(1)], toolchain: toolchain() }),
      "device.open": () => new Promise((resolve) => (finishOpen = () => resolve({ device: sim(1, { state: "booted" }), stream }))),
    });
    const store = new DeviceStore(client);
    const release = store.watch();
    await settle();
    const seen: Array<DeviceBusy | null> = [];
    store.state.subscribe(() => seen.push(store.state.get().busy));

    const opening = store.open("SIM-0000-0001");
    expect(store.state.get().busy).toBe("open");
    // An agent's push meanwhile: the store reads the status and the devices again.
    client.device.set({ type: "device", settings: { enabled: true, agentAccess: true }, openDeviceId: null });
    await settle();
    expect(calls.filter((c) => c.method === "device.list")).toHaveLength(2);
    expect(store.state.get().busy).toBe("open");
    expect(seen.every((busy) => busy === "open")).toBe(true);

    finishOpen();
    expect(await opening).toBe(stream);
    expect(store.state.get().busy).toBeNull();
    release();
  });

  it("the person's operation shows over a reading still running, and the reading shows again after it", async () => {
    let finishList!: () => void;
    const { client } = fakeClient({
      "device.status": () => status(),
      "device.list": () => new Promise((resolve) => (finishList = () => resolve({ devices: [sim(1)], toolchain: toolchain() }))),
      "device.action": () => ({ ok: true, action: "home" }),
    });
    const store = new DeviceStore(client);
    const refreshing = store.refresh({ list: true, background: true });
    await settle();
    expect(store.state.get().busy).toBe("list");
    const action = store.action("SIM-0000-0001", { type: "home" });
    expect(store.state.get().busy).toBe("action");
    await action;
    expect(store.state.get().busy).toBe("list");
    finishList();
    await refreshing;
    expect(store.state.get().busy).toBeNull();
  });

  it("a push's reading leaves the person's last refusal said; their next attempt clears it", async () => {
    const { client } = fakeClient({
      "device.status": () => status(),
      "device.list": () => ({ devices: [sim(1)], toolchain: toolchain() }),
      "device.action": () => {
        throw new Error("Invalid URL: no whitespace");
      },
    });
    const store = new DeviceStore(client);
    const release = store.watch();
    await settle();
    await store.action("SIM-0000-0001", { type: "openUrl", url: "x y" });
    expect(store.state.get().error).toBe("Invalid URL: no whitespace");
    client.device.set({ type: "device", settings: { enabled: true, agentAccess: false }, openDeviceId: null });
    await settle();
    expect(store.state.get().error).toBe("Invalid URL: no whitespace");
    await store.list();
    expect(store.state.get().error).toBeNull();
    release();
  });

  it("a refused action is said, and gives no result", async () => {
    const { client } = fakeClient({
      "device.action": () => {
        throw new Error("Invalid URL: no whitespace");
      },
    });
    const store = new DeviceStore(client);
    expect(await store.action("SIM-0000-0001", { type: "openUrl", url: "x y" })).toBeNull();
    expect(store.state.get().error).toBe("Invalid URL: no whitespace");
  });
});

describe("the forms", () => {
  it("checks the install sheet as the core does", () => {
    const form = { udid: "00008110-000A1B2C3D4E5F6A", appPath: "/Users/me/App.app/", bundleId: "", launch: true };
    expect(checkDeployForm(form)).toEqual({ ok: true, request: { udid: form.udid, appPath: "/Users/me/App.app" } });
    expect(checkDeployForm({ ...form, bundleId: "com.esempio.app" })).toEqual({
      ok: true,
      request: { udid: form.udid, appPath: "/Users/me/App.app", bundleId: "com.esempio.app", launch: true },
    });
    expect(checkDeployForm({ ...form, udid: "" })).toMatchObject({ ok: false, field: "udid" });
    expect(checkDeployForm({ ...form, appPath: "App.app" })).toMatchObject({ ok: false, field: "appPath" });
    expect(checkDeployForm({ ...form, appPath: "/Users/me/App.zip" })).toMatchObject({ ok: false, field: "appPath" });
    expect(checkDeployForm({ ...form, appPath: "/Users/../App.ipa" })).toMatchObject({ ok: false, field: "appPath" });
    expect(checkDeployForm({ ...form, bundleId: "nodots" })).toMatchObject({ ok: false, field: "bundleId" });
  });

  it("opens a link with its scheme, the web's when it has none, and never a local or script one", () => {
    expect(checkDeviceUrl("example.com/a")).toEqual({ ok: true, url: "https://example.com/a" });
    expect(checkDeviceUrl("myapp://route/1")).toEqual({ ok: true, url: "myapp://route/1" });
    expect(checkDeviceUrl("  ")).toMatchObject({ ok: false });
    expect(checkDeviceUrl("a b")).toMatchObject({ ok: false });
    expect(checkDeviceUrl("javascript:alert(1)")).toMatchObject({ ok: false });
    expect(checkDeviceUrl("file:///etc/hosts")).toMatchObject({ ok: false });
  });

  it("names a screenshot as the Mac does", () => {
    expect(screenshotName("iPhone 16 Pro", new Date(2026, 10, 29, 9, 5, 7))).toBe("iPhone 16 Pro 2026-11-29 alle 09.05.07.png");
    expect(screenshotName("///", new Date(2026, 0, 1, 0, 0, 0))).toBe("Simulatore 2026-01-01 alle 00.00.00.png");
  });
});
