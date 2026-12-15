import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { resetI18nForTests, setLocale } from "@cadrega/i18n";
import type { ThisMac } from "../../../../packages/contracts/src/computers";
import { BRIDGE_SAY, DEFAULT_BRIDGE_SAY, bridgeSay, confirmSay, failureSay, onDay, planSummary, readCode, thisMacSay, when } from "./computersWords";
import { BROWSER_SAY, ComputerSettingsPanel, JOBS_OPTIONS, UNAVAILABLE } from "./ComputerSettings";
import { computersFake } from "./computersFake";
import { createComputersStore } from "./computersStore";
import { machineLabel, remoteNote } from "./workWhere";
import { DeviceSettingsView } from "./DeviceSettings";
import { EMPTY_DEVICE_STATE, type DeviceStore } from "../device/deviceStore";

/** Settings › Computer and Device follow the language: the same words, in English, the moment it changes. */
const NOW = new Date(2026, 10, 28, 15, 0).getTime();
const mac = (state: ThisMac["state"], reachable = true): ThisMac => ({ state, reachable, name: "Mac", bridge: null, direct: true }) as ThisMac;

afterEach(() => resetI18nForTests());

describe("Settings › Computer in English", () => {
  it("says this Mac's state, the words of a pairing and its times in English", () => {
    expect(thisMacSay(mac("off", false)).word).toBe("Spento");
    setLocale("en");
    expect(thisMacSay(mac("off", false))).toMatchObject({ word: "Off", say: "No other computer can open this Mac." });
    expect(thisMacSay(mac("reachable")).word).toBe("Ready");
    expect(failureSay("expired", "offer").title).toBe("Time’s up");
    expect(confirmSay("remove", "Studio").title).toBe("Remove Studio?");
    expect(readCode("ABC", true)).toEqual({ problem: "7 characters missing: a code has ten." });
    expect(readCode("ABCDEFGH1", true)).toEqual({ problem: "One character missing: a code has ten." });
    expect(when(NOW - 5 * 60_000, NOW)).toBe("5 min ago");
    expect(onDay(new Date(2026, 10, 8).getTime(), NOW)).toBe("on Nov 8");
    expect(bridgeSay()).toContain("You can replace it anytime.");
    expect(planSummary(mac("reachable"), [], [], true)).toMatchObject({ title: "No bridge", detail: "Nothing paired", tail: "0 devices" });
  });

  it("keeps the Italian reference wording for the tests that hold it, whatever the language", () => {
    setLocale("en");
    expect(BRIDGE_SAY).toContain("Puoi sostituirlo quando vuoi.");
    expect(DEFAULT_BRIDGE_SAY).toContain("Il ponte pubblico di Cadrega");
    expect(UNAVAILABLE).toBe("Questa pagina c'è solo nella finestra di Cadrega di questo Mac.");
  });

  it("draws the page and the notice without the helper in English", async () => {
    setLocale("en");
    const absent = renderToStaticMarkup(createElement(ComputerSettingsPanel, { bridge: null, now: NOW }));
    expect(absent).toContain("Computers and devices");
    expect(absent).toContain("This page is only available in Cadrega’s window on this Mac.");
    const store = createComputersStore(computersFake({ now: NOW }));
    await store.load();
    const html = renderToStaticMarkup(createElement(ComputerSettingsPanel, { store, now: NOW }));
    expect(html).toContain("This Mac");
    expect(html).toContain("Who can connect");
    expect(html).toContain("Jobs from other Computers");
    expect(html).not.toContain("Questo Mac");
    expect(html).not.toContain("Chi può entrare");
  });

  it("turns the labels kept in constants and the context bar's words to English", () => {
    setLocale("en");
    expect(BROWSER_SAY.title).toBe("Browser from other Computers");
    expect(JOBS_OPTIONS.map((o) => o.label)).toEqual(["Off", "Start automatically from my paired Computers"]);
    expect(machineLabel(null)).toBe("Local");
    expect(remoteNote("Studio", 2)).toBe("This window works on Studio: chats run there, in its projects. Projects are added on Studio, in its Cadrega window.");
  });

  it("draws the Device tab in English", () => {
    setLocale("en");
    const html = renderToStaticMarkup(createElement(DeviceSettingsView, { store: {} as DeviceStore, state: { ...EMPTY_DEVICE_STATE, error: "down" } }));
    expect(html).toContain("Device isn’t reachable");
    expect(html).toContain("Enable Device tab");
    expect(html).toContain("Agent access to the simulator (<code class=\"st-device-code\">cadrega_devices</code> MCP)");
    expect(html).toContain("Install / Repair tools");
    expect(html).not.toContain("Dispositivo");
  });
});
