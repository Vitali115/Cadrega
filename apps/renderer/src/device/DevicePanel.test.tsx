import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DeviceInfo, DeviceStatus } from "@cadrega/contracts";
import { DeviceStore, EMPTY_DEVICE_STATE, devicePhase, type DeviceStoreState } from "./deviceStore";

const { DeviceGate, InstallSheet } = await import("./DevicePanel");
const { bezelLayout, shownSize } = await import("./DeviceStreamView");
const { DeviceSettingsView } = await import("../settings/DeviceSettings");

const status = (over: Partial<DeviceStatus> = {}, tool: Partial<DeviceStatus["toolchain"]> = {}): DeviceStatus => ({
  settings: { enabled: false, agentAccess: false },
  toolchain: { platformSupported: true, xcodeAvailable: true, hubInstalled: false, hubRunning: false, agentDeviceInstalled: false, ...tool },
  openDeviceId: null,
  stream: null,
  ...over,
});
const store = () => new DeviceStore({ request: vi.fn() as never });
const gate = (state: Partial<DeviceStoreState>) => {
  const full = { ...EMPTY_DEVICE_STATE, ...state };
  return renderToStaticMarkup(<DeviceGate store={store()} state={full} phase={devicePhase(full)} />);
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("before a simulator can show", () => {
  it("asks consent, says what is installed and how far it reaches, and offers the agents' access apart, off", () => {
    const html = gate({ status: status() });
    const words = text(html);
    expect(words).toContain("Attiva e installa simulatore");
    expect(words).toContain("expo-device-hub");
    expect(words).toContain("127.0.0.1");
    expect(words).toContain("Nessun comando shell esposto");
    expect(words).toContain("cadrega_devices");
    // The agents' access is its own choice, not taken with the install.
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)[^>]*>/);
  });

  it("on and without its tool: «Installa simulatore»; with the toolchain's last error said", () => {
    const words = text(gate({ status: status({ settings: { enabled: true, agentAccess: false } }, { lastError: "npm ERR! 404" }) }));
    expect(words).toContain("Installa simulatore");
    expect(words).not.toContain("Attiva e installa");
    expect(words).toContain("npm ERR! 404");
  });

  it("says why it cannot work: not a Mac, no Xcode, the core refusing it", () => {
    expect(text(gate({ status: status({}, { platformSupported: false, xcodeAvailable: false }) }))).toContain("richiede un Mac");
    const xcode = text(gate({ status: status({}, { xcodeAvailable: false }) }));
    expect(xcode).toContain("Xcode non è installato");
    expect(xcode).toContain("Ricontrolla");
    expect(text(gate({ error: "Dispositivo funziona solo con i simulatori del Mac di questa finestra." }))).toContain("Riprova");
    expect(text(gate({ status: status({ settings: { enabled: true, agentAccess: true } }), busy: "setup" }))).toContain("agent-device");
  });
});

describe("«Installa sul mio iPhone»", () => {
  const phone: DeviceInfo = {
    id: "00008110-000A1B2C3D4E5F6A",
    udid: "00008110-000A1B2C3D4E5F6A",
    name: "iPhone di prova",
    platform: "ios",
    kind: "physical",
    state: "connected",
    osVersion: "18.1",
    model: "iPhone16,1",
    connectionType: "usb",
  };
  it("explains how to connect one when none is, with Developer Mode", () => {
    const words = text(renderToStaticMarkup(<InstallSheet store={store()} phones={[]} listing={false} onRefresh={() => {}} onClose={() => {}} />));
    expect(words).toContain("Nessun iPhone collegato");
    expect(words).toContain("Modalità sviluppatore");
    expect(words).toContain("Cerca di nuovo");
    expect(words).not.toMatch(/Installa\s*$/);
  });

  const wifiPhone: DeviceInfo = { ...phone, id: "00008110-000E1D2C3B4A501E", udid: "00008110-000E1D2C3B4A501E", name: "iPhone in rete", connectionType: "network" };
  it("an iPhone reached only over the network is not offered: the cable is asked for", () => {
    const html = renderToStaticMarkup(<InstallSheet store={store()} phones={[wifiPhone]} initial={wifiPhone.udid} listing={false} onRefresh={() => {}} onClose={() => {}} />);
    const words = text(html);
    expect(words).toContain("«iPhone in rete» è collegato in rete");
    expect(words).toContain("cavo USB");
    expect(words).toContain("Nessun iPhone collegato via USB");
    expect(html).not.toContain("<select");
    expect(html).not.toContain('type="submit"');
  });

  it("with one by USB and one on the network: only the USB one is in the list, even when the menu named the other", () => {
    const html = renderToStaticMarkup(<InstallSheet store={store()} phones={[wifiPhone, phone]} initial={wifiPhone.udid} listing={false} onRefresh={() => {}} onClose={() => {}} />);
    expect(html).toMatch(new RegExp(`<select[^>]*>.*value="${phone.udid}"[^>]*selected`));
    expect(html).not.toContain(`value="${wifiPhone.udid}"`);
    expect(text(html)).toContain("Gli iPhone collegati in rete non compaiono: serve il cavo USB.");
    expect(html).toContain('type="submit"');
  });

  it("with an iPhone: the phone, the build, the optional Bundle ID and the launch after it", () => {
    const html = renderToStaticMarkup(<InstallSheet store={store()} phones={[phone]} listing={false} onRefresh={() => {}} onClose={() => {}} />);
    const words = text(html);
    expect(words).toContain("iPhone di prova — iOS 18.1 · USB");
    expect(words).toContain(".app o .ipa");
    expect(words).toContain("Bundle ID (facoltativo)");
    // Launching needs the Bundle ID: without one it waits.
    expect(words).toContain("Avvia dopo l'installazione (serve il Bundle ID)");
    expect(html).toMatch(/<input type="checkbox" disabled=""/);
  });
});

describe("the bezel", () => {
  it("shows the frames as they come, turned for a landscape iOS on portrait frames", () => {
    expect(shownSize(null, null)).toMatchObject({ rotation: 0, width: 1179, height: 2556 });
    expect(shownSize({ width: 1179, height: 2556, orientation: "landscape_left" }, { width: 1179, height: 2556 })).toEqual({ rotation: 90, width: 2556, height: 1179 });
    expect(shownSize({ width: 2556, height: 1179, orientation: "landscape_right" }, { width: 2556, height: 1179 })).toEqual({ rotation: 0, width: 2556, height: 1179 });
    // No frame yet, the config says landscape: the bezel already lies down.
    expect(shownSize({ width: 1179, height: 2556, orientation: "landscape_left" }, null)).toMatchObject({ width: 2556, height: 1179 });
  });

  it("fits the phone and its rim in the stage, centred, its corners rounder outside than in", () => {
    const layout = bezelLayout({ width: 600, height: 800 }, { width: 1179, height: 2556 });
    expect(layout.portrait).toBe(true);
    expect(layout.height).toBeLessThanOrEqual(776);
    expect(layout.width).toBeLessThanOrEqual(576);
    expect(layout.left + layout.width / 2).toBeCloseTo(300);
    expect(layout.outerRadius).toBeGreaterThan(layout.innerRadius);
    const flat = bezelLayout({ width: 600, height: 800 }, { width: 2556, height: 1179 });
    expect(flat.portrait).toBe(false);
    expect(flat.width).toBeGreaterThan(flat.height);
    expect(bezelLayout({ width: 0, height: 0 }, { width: 10, height: 20 }).width).toBe(0);
  });
});

describe("Settings › Dispositivo", () => {
  const view = (state: Partial<DeviceStoreState>) => renderToStaticMarkup(<DeviceSettingsView store={store()} state={{ ...EMPTY_DEVICE_STATE, ...state }} />);
  it("the agents' access waits for the tab, and the tools say what is there", () => {
    const html = view({ status: status() });
    expect(html).toContain('data-setting="device-enabled"');
    expect(html).toContain('data-setting="device-agents"');
    expect(html).toMatch(/aria-label="Accesso agenti al simulatore"[^>]*disabled=""/);
    const words = text(html);
    expect(words).toContain("Abilita scheda Dispositivo");
    expect(words).toContain("cadrega_devices");
    expect(words).toContain("expo-device-hub");
    expect(words).toContain("Non installato");
    expect(words).toContain("Installa / Ripara strumenti");
  });

  it("on: both switches can move, versions and the last error are shown", () => {
    const html = view({
      status: status({ settings: { enabled: true, agentAccess: true } }, { hubInstalled: true, hubVersion: "0.15.3", hubRunning: true, agentDeviceInstalled: true, agentDeviceVersion: "0.9.1", lastError: "spawn EACCES" }),
    });
    expect(html).toMatch(/aria-label="Accesso agenti al simulatore"(?![^>]*disabled)/);
    expect(html).toMatch(/aria-checked="true"[^>]*aria-label="Abilita scheda Dispositivo"/);
    const words = text(html);
    expect(words).toContain("0.15.3");
    expect(words).toContain("0.9.1");
    expect(words).toContain("spawn EACCES");
  });
});
