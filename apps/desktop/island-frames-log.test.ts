import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("CADREGA_ISLAND_LOG", "1");
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/**
 * CADREGA_ISLAND_LOG=1 counts the frames in the islands' pages every 20 ms (`countFrames`). A page
 * whose renderer went first (the helper quitting at a scene's end, a crash) still has its contents,
 * and Electron throws on its `mainFrame`: on that timer the error was uncaught, and in a check the
 * helper ended with the shield's 79 (seen 2026-11-26, scripts/shell/vita-superfici.mjs).
 */
it("counts no frames in a page whose renderer has gone, and throws nothing", () => {
  const host = new ShellHost("preload.cjs", async () => true) as any;
  const lines: string[] = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void lines.push(String(line)));
  const page = (id: string, mainFrame: () => unknown) =>
    host.surfaces.set(id, {
      id,
      kind: "page",
      window: { isDestroyed: () => false },
      contents: { isDestroyed: () => false, get mainFrame() { return mainFrame(); } },
    });
  page("island:alive#1", () => ({ frames: [{}, {}] }));
  page("island:gone#2", () => {
    throw new Error("Render frame was disposed before WebFrameMain could be accessed");
  });
  host.countFrames();
  expect(() => vi.advanceTimersByTime(60)).not.toThrow();
  expect(lines.some((l) => /^helper frames 2: islands 2 \(frames 2\)/.test(l))).toBe(true);
});
