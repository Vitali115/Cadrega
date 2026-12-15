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
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * Every close the shell sends is answered with exactly one of `surface.kept` or `surface.closed`
 * (the shell holds the name's generation as taken until it hears, S6), for every kind of page, a page
 * already gone included. The same code runs in a Computer's second helper.
 */
function fixture(settle: (page: unknown) => Promise<boolean> = async () => true) {
  const host = new ShellHost("preload.cjs", settle) as any;
  const said: any[] = [];
  host.say = (m: any) => said.push(m);
  host.letGo = () => {};
  host.browser = { hideTab: vi.fn(), wakeTab: vi.fn() };
  let destroyed = false;
  const page = (id: string, kind: "page" | "browser" = "page") => {
    const surface: any = {
      id,
      kind,
      ...(kind === "browser" ? { tabId: "tab-uuid" } : {}),
      size: { width: 400, height: 300 },
      seq: 0,
      epoch: 0,
      revision: 0,
      devtools: false,
      watching: null,
      window: { isDestroyed: () => false, destroy: vi.fn() },
      contents: { isDestroyed: () => destroyed, isLoading: () => false, getZoomFactor: () => 1, invalidate() {}, send() {} },
    };
    host.surfaces.set(id, surface);
    return surface;
  };
  const send = async (id: string, type: string, data = {}) => {
    host.receive(JSON.stringify({ type, id, epoch: 0, ...data }));
    await vi.advanceTimersByTimeAsync(10);
  };
  const answers = (id: string) => said.filter((m) => (m.type === "surface.closed" && m.surface === id) || (m.type === "surface.kept" && m.id === id)).map((m) => m.type);
  return { host, said, page, send, answers, destroy: () => (destroyed = true) };
}

it("answers every kind of page's close with surface.closed, once: an app page, a tab, a browser tab, Settings, an island, a widget viewer", async () => {
  const t = fixture();
  const kinds = ["chat:c#1", "tab:t#2", "settings#3", "preview#4", "island:diff#5", "island:edit:i#6", "composer@pin#7", "tab@pin/c/media#8"];
  for (const id of kinds) t.page(id);
  const browser = t.page("tab:b#9", "browser");
  const island = t.page("island:w#10");
  for (const id of [...kinds, browser.id, island.id]) await t.send(id, "surface.close");
  for (const id of [...kinds, browser.id, island.id]) expect(t.answers(id), id).toEqual(["surface.closed"]);
  expect(t.host.surfaces.size).toBe(0);
  expect(t.host.browser.hideTab).toHaveBeenCalledWith("tab-uuid");
  // The viewer: given nothing, its close is its end at once.
  await t.send("viewer:v#11", "surface.close");
  expect(t.answers("viewer:v#11")).toEqual(["surface.closed"]);
});

it("a close of a page already gone, or whose document has gone, is answered closed", async () => {
  const t = fixture();
  await t.send("tab:never#1", "surface.close");
  expect(t.answers("tab:never#1")).toEqual(["surface.closed"]);
  const dead = t.page("chat:dead#2");
  t.destroy();
  await t.send(dead.id, "surface.close");
  expect(t.answers(dead.id)).toEqual(["surface.closed"]);
  expect(t.host.surfaces.has(dead.id)).toBe(false);
});

it("two closes in a row: each is answered, the page closed once", async () => {
  const t = fixture();
  const tab = t.page("tab:twice#3");
  t.host.receive(JSON.stringify({ type: "surface.close", id: tab.id, epoch: 0 }));
  t.host.receive(JSON.stringify({ type: "surface.close", id: tab.id, epoch: 0 }));
  await vi.advanceTimersByTimeAsync(20);
  expect(t.answers(tab.id)).toEqual(["surface.closed", "surface.closed"]);
  expect(tab.window.destroy).toHaveBeenCalledOnce();
});

it("a close racing the opening of the next generation answers for its own generation only", async () => {
  const t = fixture();
  const old = t.page("tab:race#4");
  const opened: string[] = [];
  t.host.openPage = vi.fn(async (m: any) => void opened.push(m.id));
  t.host.receive(JSON.stringify({ type: "surface.close", id: old.id, epoch: 0 }));
  t.host.receive(JSON.stringify({ type: "surface.open", id: "tab:race#5", epoch: 0, query: { surface: "tab", tab: "t", conversation: "c" }, width: 10, height: 10 }));
  await vi.advanceTimersByTimeAsync(20);
  expect(t.answers("tab:race#4")).toEqual(["surface.closed"]);
  expect(t.answers("tab:race#5")).toEqual([]);
  expect(opened).toEqual(["tab:race#5"]);
});

it("a page whose edits cannot be written is kept, said once, and nothing says it closed", async () => {
  const t = fixture(async () => false);
  const files = t.page("tab:files#6");
  await t.send(files.id, "surface.close");
  expect(t.answers(files.id)).toEqual(["surface.kept"]);
  expect(files.window.destroy).not.toHaveBeenCalled();
});

it("a settling that throws keeps the page and says so: never a window the shell can no longer close", async () => {
  const t = fixture(async () => {
    throw new Error("the page did not answer");
  });
  const page = t.page("tab:throws#7");
  await t.send(page.id, "surface.close");
  expect(t.answers(page.id)).toEqual(["surface.kept"]);
});

it("a page that went while its edits were being written is answered closed, not kept", async () => {
  let finish!: (ok: boolean) => void;
  const t = fixture(() => new Promise<boolean>((done) => (finish = done)));
  const page = t.page("tab:going#8");
  t.host.receive(JSON.stringify({ type: "surface.close", id: page.id, epoch: 0 }));
  await vi.advanceTimersByTimeAsync(5);
  t.host.surfaces.delete(page.id); // its renderer went meanwhile (`gone`)
  finish(false);
  await vi.advanceTimersByTimeAsync(5);
  expect(t.answers(page.id)).toEqual(["surface.closed"]);
});

it("Settings holding something of the person's is kept at every close, asked again later; holding nothing, it closes", async () => {
  // The page's word (preload.ts `holds`, settings/holding.ts): a sign-in under way, a field half written.
  const t = fixture();
  const settings = t.page("settings#3");
  const settle = vi.fn(async () => true);
  t.host.settle = settle;
  t.host.heldBy(settings, ["a sign-in in progress"]);
  vi.spyOn(console, "error").mockImplementation(() => {});
  await t.send(settings.id, "surface.close");
  // Asked again later (the shell re-arms its deadline): kept again, the page and its state untouched.
  await t.send(settings.id, "surface.close");
  expect(t.answers(settings.id)).toEqual(["surface.kept", "surface.kept"]);
  expect(settings.window.destroy).not.toHaveBeenCalled();
  expect(t.host.surfaces.get(settings.id)).toBe(settings);
  // Kept before anything is settled: nothing of the page is written for a close that does not happen.
  expect(settle).not.toHaveBeenCalled();
  expect(console.error).toHaveBeenCalledWith("Shell: settings#3 kept: it holds a sign-in in progress");
  // The sign-in finished, nothing else held: the next close closes it.
  t.host.heldBy(settings, []);
  await t.send(settings.id, "surface.close");
  expect(t.answers(settings.id)).toEqual(["surface.kept", "surface.kept", "surface.closed"]);
  expect(settings.window.destroy).toHaveBeenCalledOnce();
});

it("what a page says it holds is a few short words, nothing else; a new document forgets the old one's", () => {
  const t = fixture();
  const settings = t.page("settings#4");
  t.host.heldBy(settings, "a sign-in in progress");
  expect(settings.holds).toBeUndefined();
  t.host.heldBy(settings, [42, "", "x".repeat(500), ...Array.from({ length: 12 }, (_, i) => `reason ${i}`)]);
  expect(settings.holds).toHaveLength(8);
  expect(settings.holds[0]).toHaveLength(120);
  t.host.heldBy(settings, ["a name not yet kept"]);
  t.host.newDocument(settings);
  expect(settings.holds).toBeUndefined();
});
