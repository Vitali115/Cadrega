import { EventEmitter } from "node:events";
import { writeSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("node:fs", async (original) => ({
  ...await original<typeof import("node:fs")>(),
  writeSync: vi.fn(),
}));

vi.mock("electron", () => {
  class Window {
    setIgnoreMouseEvents = vi.fn();
    setFocusable = vi.fn();
    focus = vi.fn();
    show = vi.fn();
    showInactive = vi.fn();
    moveTop = vi.fn();
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    getNativeWindowHandle = () => Buffer.alloc(8);
    constructor(readonly options: object) {}
  }
  return { app: Object.assign(new EventEmitter(), { isReady: () => false, commandLine: { appendSwitch: vi.fn(), hasSwitch: () => true } }), BaseWindow: Window, BrowserWindow: Window, ipcMain: new EventEmitter() };
});

beforeEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, Symbol.for("cadrega.repository-check-shield"));
});

async function arm() {
  const { app, ipcMain } = await import("electron");
  app.removeAllListeners();
  for (const listener of process.listeners("uncaughtException")) {
    if (listener.toString().includes("failShield")) process.off("uncaughtException", listener);
  }
  ipcMain.removeAllListeners();
  const shield = await import("./check-shield");
  const native = { backstopVersion: () => "cadrega-appkit-backstop-v1", observe: vi.fn(), inspect: vi.fn(), lower: vi.fn() };
  const prohibit = vi.fn();
  vi.stubEnv("CADREGA_CHECK_DATA", "fake launcher proof");
  shield.armCheckShield(prohibit, () => native);
  vi.unstubAllEnvs();
  expect(native.observe.mock.invocationCallOrder[0]).toBeLessThan(prohibit.mock.invocationCallOrder[0]!);
  expect(native.inspect.mock.invocationCallOrder[0]).toBeGreaterThan(prohibit.mock.invocationCallOrder[0]!);
  return { app, shield, native };
}

it("preserves the product's native panel option outside the shield", async () => {
  const { createWindow } = await import("./check-shield");
  expect(createWindow({ type: "panel" })).toHaveProperty("options.type", "panel");
});

it("refuses focus, pointer input and raising both types of check window", async () => {
  const { shield, native } = await arm();
  vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error("exit " + code); });
  for (const create of [shield.createWindow, shield.createBaseWindow]) {
    const win = create({ show: true, focusable: true, alwaysOnTop: true, type: "panel" });
    expect(win).not.toHaveProperty("options.type");
    expect(win).toHaveProperty("options", expect.objectContaining({ show: false, focusable: false, alwaysOnTop: false, acceptFirstMouse: false }));
    if (create === shield.createWindow) {
      expect(win).toHaveProperty("options.webPreferences", expect.objectContaining({
        disableDialogs: true, sandbox: true, nodeIntegration: false, nodeIntegrationInSubFrames: true,
      }));
    }
    expect(() => win.focus()).toThrow("exit 79");
    expect(() => win.show()).toThrow("exit 79");
    expect(() => win.moveTop()).toThrow("exit 79");
    win.setFocusable(false);
    expect(() => win.setAlwaysOnTop(true, "floating")).toThrow("exit 79");
    expect(() => win.setVisibleOnAllWorkspaces(true)).toThrow("exit 79");
    expect(() => win.setIgnoreMouseEvents(false, { forward: true })).toThrow("exit 79");
    shield.configureAuxiliaryWindow(win, true);
    win.showInactive();
    expect(native.lower).toHaveBeenCalledWith(Buffer.alloc(8));
    expect(native.inspect).toHaveBeenCalledWith("window ordered");
  }
  const dialog = vi.fn();
  expect(() => shield.nativeInteraction(dialog, "open system dialog")).toThrow("exit 79");
  expect(dialog).not.toHaveBeenCalled();
});

it.each(["activate", "did-become-active", "browser-window-focus"])("ends the helper with 79 on %s", async (event) => {
  const { app } = await arm();
  const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exited"); });
  expect(() => (app as EventEmitter).emit(event)).toThrow("exited");
  expect(exit).toHaveBeenCalledWith(79);
});

it("logs a system handoff attempt and exits before invoking it", async () => {
  const { shield } = await arm();
  const exit = vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  const report = vi.mocked(writeSync);
  const handoff = vi.fn();
  expect(() => shield.nativeInteraction(handoff, "reveal in Finder")).toThrow("exit 79");
  expect(exit).toHaveBeenCalledWith(79);
  expect(report).toHaveBeenCalledWith(2, expect.stringContaining("refused system handoff (reveal in Finder)"));
  expect(report).toHaveBeenCalledBefore(exit);
  expect(handoff).not.toHaveBeenCalled();
});

it("writes the plain refusal and exits when redaction throws", async () => {
  const { failShield } = await import("./check-shield");
  const redact = vi.spyOn(await import("./redact"), "redact").mockImplementationOnce(() => {
    throw new Error("redaction unavailable");
  });
  const exit = vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  expect(() => failShield("fixture refusal")).toThrow("exit 79");
  expect(redact).toHaveBeenCalled();
  const report = vi.mocked(writeSync);
  expect(report).toHaveBeenCalledWith(2, `helper shield violation pid ${process.pid}: fixture refusal\n`);
  expect(report).toHaveBeenCalledBefore(exit);
});

it("says a refusal through the addon's writer, and writes it itself only where the addon cannot", async () => {
  const { failShield } = await import("./check-shield");
  const exit = vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  const report = vi.mocked(writeSync);
  const line = `helper shield violation pid ${process.pid}: fixture refusal\n`;
  // The addon's writer waits for a full pipe, keeps the line in the profile and ends the
  // process by itself: the line goes to it, once, and nothing else is written.
  report.mockClear();
  const sayRefusal = vi.fn();
  expect(() => failShield("fixture refusal", () => ({ sayRefusal }))).toThrow("exit 79");
  expect(sayRefusal).toHaveBeenCalledTimes(1);
  expect(sayRefusal).toHaveBeenCalledWith(line);
  expect(sayRefusal).toHaveBeenCalledBefore(exit);
  expect(report).not.toHaveBeenCalled();
  // No addon to load, an addon from before the writer, a writer that throws: the one write
  // there always was, and the status in every case.
  for (const load of [
    () => { throw new Error("the addon cannot be loaded"); },
    () => ({}),
    () => ({ sayRefusal: () => { throw new Error("the writer failed"); } }),
  ]) {
    report.mockClear();
    exit.mockClear();
    expect(() => failShield("fixture refusal", load)).toThrow("exit 79");
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(2, line);
    expect(exit).toHaveBeenCalledWith(79);
  }
});

it("forwards only a paired shell’s reserved exit and writes its PID before exiting", async () => {
  const { relayPairedShieldExit } = await import("./check-shield");
  const exit = vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  const report = vi.mocked(writeSync);
  report.mockClear();
  const paired = (pid: number) => {
    const child = Object.assign(new EventEmitter(), { pid });
    relayPairedShieldExit(child);
    return child;
  };

  paired(42).emit("exit", null, "SIGTERM");
  paired(43).emit("exit", 0, null);
  paired(44).emit("exit", 143, null);
  expect(exit).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();

  expect(() => paired(45).emit("exit", 79, null)).toThrow("exit 79");
  expect(report).toHaveBeenCalledExactlyOnceWith(2, expect.stringContaining("paired shell PID 45 exited with status 79"));
  expect(report).toHaveBeenCalledBefore(exit);
});

it("denies permissions and native downloads in every shielded session", async () => {
  const { app } = await arm();
  const profile = Object.assign(new EventEmitter(), {
    registerPreloadScript: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn() },
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(),
  });
  (app as EventEmitter).emit("session-created", profile);
  expect(profile.registerPreloadScript).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    type: "frame", filePath: expect.stringMatching(/check-shield-preload\.cjs$/),
  }));
  expect(profile.setPermissionCheckHandler.mock.calls[0]![0]()).toBe(false);
  const deny = vi.fn();
  vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  expect(() => profile.setPermissionRequestHandler.mock.calls[0]![0](null, "notifications", deny)).toThrow("exit 79");
  expect(deny).not.toHaveBeenCalled();
  const capture = profile.setDisplayMediaRequestHandler.mock.calls[0]!;
  expect(capture[1]).toEqual({ useSystemPicker: false });
  expect(() => capture[0](null, deny)).toThrow("exit 79");
  const event = { preventDefault: vi.fn() };
  expect(() => profile.emit("will-download", event)).toThrow("exit 79");
  expect(event.preventDefault).toHaveBeenCalledOnce();
});

it("receives the page print refusal and exits 79", async () => {
  await arm();
  const { ipcMain } = await import("electron");
  vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  expect(() => (ipcMain as EventEmitter).emit("check-shield.print")).toThrow("exit 79");
});

it("refuses Electron full-screen and attempts to make the window focusable", async () => {
  const { shield } = await arm();
  vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  const win = shield.createBaseWindow({});
  expect(() => win.setFullScreen(true)).toThrow("exit 79");
  expect(() => win.setFocusable(true)).toThrow("exit 79");
});

it("does not load AppKit shielding without a mock Keychain switch", async () => {
  const { app } = await import("electron");
  const shield = await import("./check-shield");
  vi.stubEnv("CADREGA_CHECK_DATA", "fake launcher proof");
  vi.spyOn(app.commandLine, "hasSwitch").mockReturnValue(false);
  vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  const load = vi.fn(() => { throw new Error("must not load"); });
  try {
    expect(() => shield.armCheckShield(vi.fn(), load)).toThrow("exit 79");
    expect(load).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("accepts only the authenticated shell lane that matches the helper bootstrap", async () => {
  const { helperLane } = await import("./check-shield");
  const check = { CADREGA_SHELL_HELPER_SHIELD: "1", CADREGA_CHECK_IMAGE: "image", CADREGA_CHECK_DATA: "data" };
  expect(helperLane("check", check, true)).toBe("check");
  expect(helperLane("check", check, false)).toBeUndefined();
  expect(helperLane("installed", { CADREGA_LOGIN_SHELL: "1" }, false)).toBe("installed");
  expect(helperLane("installed", check, true)).toBeUndefined();
  expect(helperLane(undefined, check, true)).toBeUndefined();
  expect(helperLane(undefined, {}, false)).toBeUndefined();
});

it("admits loopback and explicitly declared hosts only", async () => {
  const { checkNetworkAllowed } = await import("./check-shield");
  expect(checkNetworkAllowed("http://127.0.0.1:99", "")).toBe(true);
  expect(checkNetworkAllowed("wss://[::1]:99", "")).toBe(true);
  expect(checkNetworkAllowed("https://example.invalid", "")).toBe(false);
  expect(checkNetworkAllowed("https://example.invalid", "example.invalid")).toBe(true);
});

it("uses the dedicated owner admission refusal exit and preserves 79 for a check", async () => {
  const { refuseShellAdmission } = await import("./check-shield");
  const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exited"); });
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    vi.stubEnv("CADREGA_SHELL_HELPER_SHIELD", undefined);
    expect(() => refuseShellAdmission("owner peer rejected")).toThrow("exited");
    expect(exit).toHaveBeenLastCalledWith(78);
    vi.stubEnv("CADREGA_SHELL_HELPER_SHIELD", "1");
    expect(() => refuseShellAdmission("check peer rejected")).toThrow("exited");
    expect(exit).toHaveBeenLastCalledWith(79);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("says where an uncaught error was thrown, on the violation's one line", async () => {
  const { uncaughtWhy } = await import("./check-shield");
  const error = new Error("write after end");
  error.stack = "Error: write after end\n    at Socket.write (node:net:1:1)\n    at ShellHost.line (/fixture/shell-host.ts:684:5)";
  expect(uncaughtWhy(error)).toBe("Error: write after end (thrown at Socket.write (node:net:1:1) < at ShellHost.line (/fixture/shell-host.ts:684:5))");
  expect(uncaughtWhy(error)).not.toContain("\n");
  expect(uncaughtWhy("a thrown string")).toBe("a thrown string");
  // Node's own frames after the first are skipped: the frame of the code that threw fits the native writer's 512 bytes.
  error.stack = "Error: write after end\n    at _write (node:internal/streams/writable:489:11)\n    at Writable.write (node:internal/streams/writable:510:10)\n    at Culprit.send (/fixture/main.cjs:1:1)";
  expect(uncaughtWhy(error)).toBe("Error: write after end (thrown at _write (node:internal/streams/writable:489:11) < at Culprit.send (/fixture/main.cjs:1:1))");
  // A stack that cannot be read leaves the error alone.
  const unreadable = new Error("write after end");
  Object.defineProperty(unreadable, "stack", { get() { throw new Error("no stack"); } });
  expect(uncaughtWhy(unreadable)).toBe("Error: write after end");
});

it("says a violation with 79 for an uncaught error whose stack or text cannot be read", async () => {
  await arm();
  const handler = process.listeners("uncaughtException").find((listener) => listener.toString().includes("failShield"))!;
  const exit = vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  const report = vi.mocked(writeSync);
  try {
    const unreadable = new Error("write after end");
    Object.defineProperty(unreadable, "stack", { get() { throw new Error("no stack"); } });
    for (const [thrown, why] of [[unreadable, "Error: write after end"], [Object.create(null), "an uncaught exception that cannot be printed"]] as const) {
      report.mockClear();
      exit.mockClear();
      expect(() => handler(thrown as Error, "uncaughtException")).toThrow("exit 79");
      expect(exit).toHaveBeenCalledWith(79);
      expect(report).toHaveBeenCalledWith(2, `helper shield violation pid ${process.pid}: ${why}\n`);
    }
  } finally {
    process.off("uncaughtException", handler);
  }
});
