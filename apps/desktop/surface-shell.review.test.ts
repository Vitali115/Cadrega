import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * Sol's review of the helper's surfaces (2026-11-26, review-tests/surface-review-shell.test.ts in the
 * review's worktree), brought over as Sol wrote it, but for one case: «keeps an expiring widget's
 * unsent text» is the shell's (a widget the person typed into must not be closed by time: the
 * shell's pin decides, and the helper closes an island it is told to close); the conductor sent it
 * to Astra.
 */
vi.mock("electron", () => ({
  app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {},
}));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";
import { isShielded } from "./check-shield";

/** Promise.withResolvers, which this project's TypeScript library does not declare yet. */
function withResolvers<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}


function fixture(settle: (contents: unknown) => Promise<boolean> = async () => true) {
  const host = new ShellHost("unused-preload.cjs", settle) as any;
  const said: { type: string; id?: string; surface?: string }[] = [];
  host.say = (message: typeof said[number]) => said.push(message);
  host.poll = vi.fn();
  host.probe = vi.fn();
  const page = (id: string, put = true) => {
    let text = "";
    let destroyed = false;
    const contents = Object.assign(new EventEmitter(), {
      isDestroyed: () => destroyed,
      isLoading: () => false,
      isCurrentlyAudible: () => false,
      invalidate: vi.fn(),
      send: vi.fn(),
      setBackgroundThrottling: vi.fn(),
      executeJavaScriptInIsolatedWorld: vi.fn(async () => true),
      debugger: { sendCommand: vi.fn(async () => {}) },
      typeIntoWidget: (value: string) => { text = value; },
      widgetText: () => text,
    });
    const window = Object.assign(new EventEmitter(), {
      isDestroyed: () => destroyed,
      showInactive: vi.fn(),
      hide: vi.fn(),
      destroy: vi.fn(() => { destroyed = true; text = ""; }),
    });
    const surface = {
      id, window, contents, kind: "page",
      seq: 0, epoch: 0, revision: 0, painted: true, ready: true,
      devtools: false, watching: null,
      size: { width: 400, height: 300 },
    };
    if (put) host.surfaces.set(id, surface);
    return surface;
  };
  const send = (type: string, id: string, extra: Record<string, unknown> = {}) =>
    host.receive(JSON.stringify({ type, id, epoch: 0, ...extra }));
  const shown = (shown: boolean) => host.receive(JSON.stringify({ type: "shell.sight", shown }));
  const answers = () => said.filter((m) => m.type === "surface.closed" || m.type === "surface.kept");
  return { host, page, send, shown, answers };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("answers both viewer close requests when their single frame removal is acknowledged", async () => {
  const { host, page, send, answers } = fixture();
  const overlay = page("overlay#2");
  const id = "viewer#4";
  send("surface.open", id, { width: 400, height: 300, query: { surface: "viewer", overlay: overlay.id, layer: 2 } });
  expect(host.viewers.get(id)?.given).toBe(true);
  send("surface.close", id);
  send("surface.close", id);
  expect(answers()).toEqual([]);
  host.viewerRemoved(overlay, id);
  expect(answers()).toEqual([
    { type: "surface.closed", surface: id },
    { type: "surface.closed", surface: id },
  ]);
});

it("answers with kept when settlement throws synchronously", async () => {
  const { page, send, answers } = fixture(() => { throw new Error("settle threw before returning its promise"); });
  const surface = page("tab:old#1");
  send("surface.close", surface.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(answers()).toEqual([{ type: "surface.kept", id: surface.id }]);
});

it("honors the native-window freeze over away → shown and restores the shown page on thaw", async () => {
  const { page, send, shown } = fixture();
  const surface = page("settings#3");
  send("surface.sight", surface.id, { sight: "away" });
  shown(false);
  await vi.advanceTimersByTimeAsync(2001);
  expect(surface.contents.debugger.sendCommand).toHaveBeenLastCalledWith("Page.setWebLifecycleState", { state: "frozen" });
  send("surface.sight", surface.id, { sight: "shown" });
  await vi.advanceTimersByTimeAsync(1);
  expect.soft(surface.contents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
  shown(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(surface.contents.debugger.sendCommand).toHaveBeenLastCalledWith("Page.setWebLifecycleState", { state: "active" });
  expect(surface.contents.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
});

it("does not let the first thaw undo throttling after a second freeze", async () => {
  const { page, shown } = fixture();
  const surface = page("settings#3");
  const firstThaw = withResolvers<void>();
  const lifecycle = surface.contents.debugger.sendCommand;
  lifecycle.mockResolvedValueOnce(undefined).mockReturnValueOnce(firstThaw.promise).mockResolvedValueOnce(undefined);
  shown(false);
  await vi.advanceTimersByTimeAsync(2001);
  shown(true);
  shown(false);
  await vi.advanceTimersByTimeAsync(2001);
  expect(lifecycle).toHaveBeenLastCalledWith("Page.setWebLifecycleState", { state: "frozen" });
  firstThaw.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(surface.contents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
});

it("applies queued sight before first paint, ignores an old generation, and deduplicates matching levels", async () => {
  const { host, page, send } = fixture();
  const first = withResolvers<void>();
  const opening = page("island:edit:draft#2", false);
  opening.painted = opening.ready = false;
  host.openPage = async () => {
    await first.promise;
    host.surfaces.set(opening.id, opening);
  };
  send("surface.open", opening.id, { width: 400, height: 300, query: { surface: "settings" } });
  send("surface.sight", opening.id, { sight: "away" });
  send("surface.sight", opening.id, { sight: "away" });
  send("surface.sight", "island:edit:draft#1", { sight: "near" });
  expect(opening.window.hide).not.toHaveBeenCalled();
  first.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(opening.window.hide).toHaveBeenCalledOnce();
  expect(opening.contents.send.mock.calls).toEqual([["shell.context", { sight: "away" }]]);
  expect(opening.window.showInactive).not.toHaveBeenCalled();
});

it("sight changes do not overwrite the separately supplied data visibility flag", async () => {
  const { page, send } = fixture();
  const surface = page("chat:streaming#4");
  send("surface.context", surface.id, { context: { visible: true } });
  send("surface.sight", surface.id, { sight: "near" });
  send("surface.sight", surface.id, { sight: "away" });
  await vi.advanceTimersByTimeAsync(1);
  expect(surface.contents.send.mock.calls).toEqual([
    ["shell.context", { visible: true }],
    ["shell.context", { sight: "near" }],
    ["shell.context", { sight: "away" }],
  ]);
  expect(surface.window.hide).toHaveBeenCalledOnce();
});

it("acknowledges close during an open and close of another generation while the old one settles", async () => {
  const waiting = withResolvers<boolean>();
  const olderId = "tab:race#2";
  const newerId = "tab:race#3";
  const { host, page, send, answers } = fixture((contents) =>
    contents === older.contents ? waiting.promise : Promise.resolve(true),
  );
  const older = page(olderId);
  const newer = page(newerId, false);
  const opened = withResolvers<void>();
  host.openPage = async () => {
    await opened.promise;
    host.surfaces.set(newer.id, newer);
  };
  send("surface.close", olderId);
  send("surface.open", newerId, { width: 400, height: 300, query: { surface: "settings" } });
  send("surface.close", newerId);
  expect(answers()).toEqual([]);
  opened.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(answers()).toEqual([{ type: "surface.closed", surface: newerId }]);
  waiting.reject(new Error("late failure"));
  await vi.advanceTimersByTimeAsync(1);
  expect(answers()).toEqual([
    { type: "surface.closed", surface: newerId },
    { type: "surface.kept", id: olderId },
  ]);
});

it("does not cross close or sight between two helper instances with the same surface id", async () => {
  const main = fixture();
  const paired = fixture();
  const id = "settings#12";
  const a = main.page(id);
  const b = paired.page(id);
  main.send("surface.sight", id, { sight: "away" });
  paired.send("surface.sight", id, { sight: "shown" });
  paired.send("surface.close", id);
  await vi.advanceTimersByTimeAsync(1);
  expect(a.window.hide).toHaveBeenCalledOnce();
  expect(a.window.destroy).not.toHaveBeenCalled();
  expect(b.window.hide).not.toHaveBeenCalled();
  expect(b.window.destroy).toHaveBeenCalledOnce();
  expect(main.answers()).toEqual([]);
  expect(paired.answers()).toEqual([{ type: "surface.closed", surface: id }]);
});

it("leaves new check-only surface diagnostics silent in an unshielded helper", async () => {
  vi.stubEnv("CADREGA_SHELL_CHECK", "1");
  expect(isShielded()).toBe(false);
  const { page, send } = fixture();
  const surface = page("settings#3");
  send("surface.sight", surface.id, { sight: "near" });
  await vi.advanceTimersByTimeAsync(1);
  expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("Shell: check: settings#3 sight near"));
});
