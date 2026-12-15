import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * At a quit every page closes, and the helper lets go of what it held on it (`letGo`). A page
 * whose drags were being heard had a listener on its `debugger`; read on a page already
 * destroyed, Electron throws «Object has been destroyed». Uncaught in the helper's main process
 * that opened Electron's error box, modal, and the helper never ended (18 November 2026: a scene's
 * helper found 45 minutes later in `-[NSAlert runModal]`; six of six helpers threw it at their
 * end). Letting go of a destroyed page does nothing and throws nothing.
 */
function page() {
  let destroyed = false;
  const heard: unknown[] = [];
  const protocol = {
    on: (_: string, f: unknown) => void heard.push(f),
    off: (_: string, f: unknown) => void heard.splice(heard.indexOf(f), 1),
    sendCommand: vi.fn(async () => ({})),
  };
  const contents = {
    isDestroyed: () => destroyed,
    isLoading: () => false,
    isLoadingMainFrame: () => true,
    getURL: () => "",
    // As Electron: any property of a destroyed WebContents but `isDestroyed` throws.
    get debugger() {
      if (destroyed) throw new TypeError("Object has been destroyed");
      return protocol;
    },
  };
  const surface: any = { id: "composer#1", kind: "page", devtools: false, watching: null, contents };
  return { surface, heard, destroy: () => void (destroyed = true) };
}

it("a page destroyed while its drags were heard is let go of without an error", async () => {
  const host = new ShellHost("preload.cjs", async () => true) as any;
  host.isolated = async () => undefined;
  const p = page();
  await host.intercept(p.surface);
  expect(p.heard).toHaveLength(1);
  expect(typeof p.surface.unintercept).toBe("function");
  p.destroy();
  expect(() => host.letGo(p.surface)).not.toThrow();
  expect(p.surface.unintercept).toBeUndefined();
});

it("a page still there loses its listener when it is let go of", async () => {
  const host = new ShellHost("preload.cjs", async () => true) as any;
  host.isolated = async () => undefined;
  const p = page();
  await host.intercept(p.surface);
  expect(p.heard).toHaveLength(1);
  host.letGo(p.surface);
  expect(p.heard).toHaveLength(0);
});
