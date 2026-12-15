import { afterEach, expect, it, vi } from "vitest";

/**
 * Delivery 3, the shell's freeze of its pages when its window is out of sight (shell-host.ts `sight`,
 * `freeze`, `thaw`) and a tab a window on ANOTHER Computer watches: it is not frozen (frozen, it would
 * take no input from whoever holds it there, and show nothing new), and one already frozen wakes when
 * the watch begins (`BrowserHost.onWatched`). An idle tab, and a tab an agent drives, as before.
 */
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: { handle() {}, on() {}, removeHandler() {}, removeAllListeners() {} }, screen: {}, systemPreferences: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
const { ShellHost } = await import("./shell-host");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function contents() {
  const throttling: boolean[] = [];
  const commands: string[] = [];
  return {
    throttling,
    commands,
    isDestroyed: () => false,
    isCurrentlyAudible: () => false,
    setBackgroundThrottling: (t: boolean) => void throttling.push(t),
    debugger: { isAttached: () => true, attach() {}, sendCommand: async (method: string, params: { state?: string }) => void commands.push(`${method}:${params?.state ?? ""}`) },
  };
}

it("out of sight: an idle tab is frozen as before; one watched from another Computer is not, nor one an agent drives", async () => {
  vi.useFakeTimers();
  const shell = new ShellHost("preload.cjs", async () => true);
  const inside = shell as unknown as { surfaces: Map<string, unknown>; browser: unknown; sight(shown: boolean): void };
  const idle = contents(),
    watched = contents(),
    driven = contents();
  inside.surfaces.set("t1", { id: "t1", kind: "browser", tabId: "idle", contents: idle });
  inside.surfaces.set("t2", { id: "t2", kind: "browser", tabId: "watched", contents: watched });
  inside.surfaces.set("t3", { id: "t3", kind: "browser", tabId: "driven", contents: driven });
  inside.browser = { driven: (id: string) => id === "driven", watchedElsewhere: (id: string) => id === "watched" };
  inside.sight(false);
  await vi.advanceTimersByTimeAsync(2100);
  expect(idle.commands).toEqual(["Page.setWebLifecycleState:frozen"]);
  expect(idle.throttling).toEqual([true]);
  expect(watched.commands).toEqual([]);
  expect(watched.throttling).toEqual([]);
  expect(driven.commands).toEqual([]);
});

it("a tab frozen out of sight wakes at once when a window on another Computer begins to watch it", async () => {
  vi.useFakeTimers();
  const shell = new ShellHost("preload.cjs", async () => true);
  const inside = shell as unknown as { surfaces: Map<string, unknown>; sight(shown: boolean): void; start(core: { url: string; token: string }, browser: unknown): void };
  const tab = contents(),
    other = contents();
  let watching = false;
  const browser: Record<string, unknown> = { driven: () => false, watchedElsewhere: (id: string) => watching && id === "tab-1" };
  inside.start({ url: "http://127.0.0.1:1", token: "t" }, browser);
  inside.surfaces.set("t1", { id: "t1", kind: "browser", tabId: "tab-1", contents: tab });
  inside.surfaces.set("t2", { id: "t2", kind: "browser", tabId: "tab-2", contents: other });
  inside.sight(false);
  await vi.advanceTimersByTimeAsync(2100);
  expect(tab.commands).toEqual(["Page.setWebLifecycleState:frozen"]);
  watching = true;
  (browser.onWatched as (id: string) => void)("tab-1");
  await vi.advanceTimersByTimeAsync(10);
  expect(tab.commands).toEqual(["Page.setWebLifecycleState:frozen", "Page.setWebLifecycleState:active"]);
  // The other tab, watched by nobody, stays frozen.
  expect(other.commands).toEqual(["Page.setWebLifecycleState:frozen"]);
});
