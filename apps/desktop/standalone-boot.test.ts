import { getLocale } from "@cadrega/i18n";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import type { BootRecord } from "./standalone-boot.test.fixture";

/**
 * The thin desktop's own boot on Linux (standalone.ts): main.ts started from a repository with no
 * native shell named, as `electron .` starts it there. It is admitted standalone (no failShield, no
 * shell admission, nothing of check-shield.node), forks its core, and opens its window with the
 * system's controls over the page's titlebar: nothing of macOS's AppKit (the Dock, the activation
 * policy, vibrancy, traffic lights).
 */
const record = vi.hoisted(() => ({ windows: [], loads: [], overlays: [], calls: [] }) as unknown as BootRecord & { forks: Array<{ module: string; env: NodeJS.ProcessEnv }>; channel?: ReturnType<typeof import("./standalone-boot.test.fixture").coreChannel> });
vi.mock("electron", async () => (await import("./standalone-boot.test.fixture")).electronStandIn(record));
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const { coreChannel } = await import("./standalone-boot.test.fixture");
  return {
    ...real,
    fork: (module: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      (record.forks ??= []).push({ module, env: options.env });
      return (record.channel = coreChannel());
    },
  };
});
vi.mock("./check-shield", async (load) => {
  const actual = await load<typeof import("./check-shield")>();
  return {
    ...actual,
    connectToParentShell: () => {
      record.calls.push("connectToParentShell");
      throw new Error("no shell admission off macOS");
    },
    armCheckShield: () => {
      record.calls.push("armCheckShield");
    },
    failShield: (why: unknown) => {
      record.calls.push(`failShield ${String(why)}`);
      throw new Error(`failShield ${String(why)}`);
    },
  };
});
vi.mock("./redact", async (load) => ({ ...(await load<object>()), installConsoleRedaction() {} }));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const data = mkdtempSync(join(tmpdir(), "standalone-boot-"));
afterAll(() => {
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllEnvs();
  rmSync(data, { recursive: true, force: true });
});

it("boots on Linux standalone, forks its core and opens its window with the system's controls", async () => {
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  vi.stubEnv("CADREGA_DATA_DIR", data);
  vi.stubEnv("CADREGA_SHELL_SOCKET", "");
  vi.stubEnv("CADREGA_WINDOW_FRAME", "");
  vi.stubEnv("CADREGA_PILL", "1");
  const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await import("./main");
    // Admitted standalone: no shell admission, no shield, no exit (79: requireElectronEntry).
    expect(exit).not.toHaveBeenCalled();
    expect(record.calls).toEqual([]);
    writeFileSync(join(data, "appearance.json"), JSON.stringify({ language: "it" }));
    Object.assign(record.app, { getPreferredSystemLanguages: () => ["fr", "en-GB"] });
    record.ready();
    await vi.waitFor(() => expect(record.forks).toHaveLength(1));
    expect(record.forks[0]!.module).toMatch(/core[/\\]core\.mjs$/);
    expect(record.forks[0]!.env.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(record.forks[0]!.env.CADREGA_DATA_DIR).toBe(data);
    await vi.waitFor(() => expect(record.channel!.listenerCount("message")).toBeGreaterThan(0));
    const { ipcMain, globalShortcut } = await import("electron");
    expect(getLocale()).toBe("it");
    const preload = { returnValue: null };
    ipcMain.emit("desktop.locale", preload);
    expect(preload.returnValue).toEqual({ systemLocales: ["fr", "en-GB"], language: "it" });
    record.channel!.emit("message", { type: "appearance.language", language: "system" });
    expect(getLocale()).toBe("en");
    const handle = vi.spyOn(ipcMain, "handle");
    const register = vi.spyOn(globalShortcut, "register");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const url = "http://127.0.0.1:12121";
    record.channel!.emit("message", { type: "ready", url, token: "fixture" });
    const main = record.windows.find(({ options }) => options.title === "Cadrega 3");
    expect(main, "the app's window").toBeDefined();
    const options = main!.options as Record<string, unknown> & { webPreferences: Record<string, unknown> };
    expect(options).toMatchObject({ titleBarStyle: "hidden", titleBarOverlay: { color: "#00000000", symbolColor: "#e6e6e6", height: 50 }, backgroundColor: "#141414", autoHideMenuBar: true });
    for (const mac of ["vibrancy", "visualEffectState", "trafficLightPosition", "transparent"]) expect(options).not.toHaveProperty(mac);
    expect(options.webPreferences.additionalArguments).toEqual(["--cadrega-window-controls=overlay"]);
    expect(options.webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true });
    await vi.waitFor(() => expect(record.loads).toContain(url + "/"));
    expect(record.windows).toHaveLength(1);
    // Even if ready-to-show never arrives the global voice shortcut must become available.
    vi.advanceTimersByTime(2_000);
    expect(record.loads).toContain(url + "/?overlay=pill");
    main!.window.emit("ready-to-show");
    vi.advanceTimersByTime(500);
    expect(record.windows).toHaveLength(2);
    // The pill over every app is made too, as an ordinary window: macOS's panel is macOS's alone.
    const pill = record.windows.find(({ options }) => String(options.title).includes("Pill"));
    expect(pill, "the pill").toBeDefined();
    expect(pill!.options).not.toHaveProperty("type");
    const contents = pill!.window.webContents as { send: (channel: string) => void };
    contents.send = vi.fn();
    const shortcuts = handle.mock.calls.find(([key]) => key === "pill.shortcuts")![1];
    shortcuts({ sender: contents } as never, { pill: "Alt+Space", voice: "Alt+Shift+Space" });
    register.mock.calls.find(([key]) => key === "Alt+Shift+Space")![1]();
    expect(contents.send).toHaveBeenCalledWith("pill.voice");
    // The overlay's symbols follow the app's theme.
    record.nativeTheme.shouldUseDarkColors = false;
    record.nativeTheme.emit("updated");
    expect(record.overlays.at(-1)).toEqual({ color: "#00000000", symbolColor: "#1f1f1f", height: 50 });
    // Nothing of macOS's AppKit, nothing of the shield, no exit.
    expect(record.calls.filter((call) => /dock|ActivationPolicy|Shield|connectToParentShell|exit/.test(call))).toEqual([]);
    expect(exit).not.toHaveBeenCalled();
    expect(log.mock.calls.map(([line]) => String(line)).filter((line) => /shield|admission|Desktop startup failed/.test(line))).toEqual([]);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
