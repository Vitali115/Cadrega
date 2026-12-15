import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { SURFACE_POLICY, shellToHelperSchema } from "../../packages/contracts/src/shell";
import { ShellHost } from "./shell-host";

/**
 * A Browser row's home (the new tab) replaced by a site under the same tab (the shell's
 * `ensure_tab`, Astra's 9cc45dd1): the shell sends `surface.close` with `replaceHome`, and the site
 * opens at the `closed`. The helper honours the flag only for a page that said it shows such a home
 * (TabSurface.tsx, tabHome.ts) and holds nothing: ended at once, no settling, one answer, also for a
 * close of it still waiting. Any other page: the flag is ignored, the close is an ordinary one.
 */
const BOUND = SURFACE_POLICY.closeAnswer.ms;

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

function fixture(settle: (page: unknown) => Promise<boolean> = async () => true) {
  const settled = vi.fn(settle);
  const host = new ShellHost("preload.cjs", settled) as any;
  const said: any[] = [];
  host.say = (m: any) => said.push(m);
  host.letGo = () => {};
  host.poll = vi.fn();
  host.probe = vi.fn();
  host.browser = { hideTab: vi.fn(), wakeTab: vi.fn() };
  const page = (id: string, home?: boolean) => {
    const surface: any = {
      id,
      kind: "page",
      size: { width: 400, height: 300 },
      seq: 0,
      epoch: 0,
      revision: 0,
      devtools: false,
      watching: null,
      ready: true,
      painted: true,
      ...(home !== undefined ? { home } : {}),
      window: { isDestroyed: () => false, destroy: vi.fn() },
      contents: { isDestroyed: () => false, isLoading: () => false, getZoomFactor: () => 1, invalidate() {}, send: vi.fn() },
    };
    host.surfaces.set(id, surface);
    return surface;
  };
  const send = (id: string, data: Record<string, unknown> = {}) => host.receive(JSON.stringify({ type: "surface.close", id, epoch: 0, ...data }));
  const answers = (id: string) => said.filter((m) => (m.type === "surface.closed" && m.surface === id) || (m.type === "surface.kept" && m.id === id)).map((m) => m.type);
  return { host, said, page, send, answers, settled };
}

it("the contract carries the flag, optional: the shell's two closes both parse", () => {
  expect(shellToHelperSchema.parse({ type: "surface.close", id: "tab:slot#2", epoch: 0, replaceHome: true })).toMatchObject({ replaceHome: true });
  expect(shellToHelperSchema.parse({ type: "surface.close", id: "tab:slot#2", epoch: 0 })).not.toHaveProperty("replaceHome");
});

it("a home closed by the flag: closed once, at once, its page ended without settling; nothing more after", async () => {
  const t = fixture(() => new Promise<boolean>(() => {}));
  const home = t.page("tab:slot#2", true);
  t.send(home.id, { replaceHome: true });
  expect(t.answers(home.id)).toEqual(["surface.closed"]);
  expect(home.window.destroy).toHaveBeenCalledOnce();
  expect(t.host.surfaces.has(home.id)).toBe(false);
  expect(t.settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10 * BOUND);
  expect(t.answers(home.id)).toEqual(["surface.closed"]);
});

it("a home whose ordinary close waits on its settling: the flag answers once for both, the settling's end says nothing", async () => {
  let finish!: (ok: boolean) => void;
  const t = fixture(() => new Promise<boolean>((done) => (finish = done)));
  const home = t.page("tab:slot#3", true);
  t.send(home.id);
  await vi.advanceTimersByTimeAsync(10);
  expect(t.settled).toHaveBeenCalledOnce();
  expect(t.answers(home.id)).toEqual([]);
  t.send(home.id, { replaceHome: true });
  expect(t.answers(home.id)).toEqual(["surface.closed"]);
  expect(home.window.destroy).toHaveBeenCalledOnce();
  finish(false);
  await vi.advanceTimersByTimeAsync(10 * BOUND);
  expect(t.answers(home.id)).toEqual(["surface.closed"]);
  // The same when the ordinary close still waits in the page's order (not yet run).
  const t2 = fixture();
  const queued = t2.page("tab:slot#4", true);
  let release!: () => void;
  t2.host.queue.push(queued.id, "surface.open", () => new Promise<void>((done) => (release = done)));
  t2.send(queued.id);
  t2.send(queued.id, { replaceHome: true });
  expect(t2.answers(queued.id)).toEqual(["surface.closed"]);
  release();
  await vi.advanceTimersByTimeAsync(10 * BOUND);
  expect(t2.answers(queued.id)).toEqual(["surface.closed"]);
  expect(t2.settled).not.toHaveBeenCalled();
});

it("a page that is not an empty home, with the flag: an ordinary close (an editor with edits it cannot write is kept)", async () => {
  // An editor (never said it is a home), its edits not writable: kept, as any close.
  const t = fixture(async () => false);
  const editor = t.page("tab:slot#5");
  t.send(editor.id, { replaceHome: true });
  await vi.advanceTimersByTimeAsync(10);
  expect(t.answers(editor.id)).toEqual(["surface.kept"]);
  expect(editor.window.destroy).not.toHaveBeenCalled();
  expect(t.settled).toHaveBeenCalledOnce();
  // A home that holds something (its page's word), or has edits unwritten: the same, never ended at once.
  const t2 = fixture(() => new Promise<boolean>(() => {}));
  const holding = t2.page("tab:slot#6", true);
  t2.host.heldBy(holding, ["a field half written"]);
  t2.send(holding.id, { replaceHome: true });
  await vi.advanceTimersByTimeAsync(10);
  expect(t2.answers(holding.id)).toEqual(["surface.kept"]);
  const dirty = t2.page("tab:slot#7", true);
  t2.host.unsaved = { hasDocument: (contents: unknown) => contents === dirty.contents };
  t2.send(dirty.id, { replaceHome: true });
  await vi.advanceTimersByTimeAsync(BOUND);
  expect(t2.answers(dirty.id)).toEqual(["surface.kept"]);
  expect(dirty.window.destroy).not.toHaveBeenCalled();
  // A page that said it is no longer a home (it went to a site): an ordinary close, settled first.
  const t3 = fixture();
  const left = t3.page("tab:slot#8", false);
  t3.send(left.id, { replaceHome: true });
  expect(t3.answers(left.id)).toEqual([]);
  await vi.advanceTimersByTimeAsync(10);
  expect(t3.settled).toHaveBeenCalledOnce();
  expect(t3.answers(left.id)).toEqual(["surface.closed"]);
});

it("a new document forgets that the old one was a home", () => {
  const t = fixture();
  const home = t.page("tab:slot#9", true);
  t.host.newDocument(home);
  expect(home.home).toBeUndefined();
});

it("the second helper: a home's replacement in one never answers or ends the same id in the other", async () => {
  const main = fixture();
  const paired = fixture(() => new Promise<boolean>(() => {}));
  const id = "tab:slot#10";
  const home = main.page(id, true);
  const other = paired.page(id);
  paired.send(id);
  await vi.advanceTimersByTimeAsync(10);
  main.send(id, { replaceHome: true });
  expect(main.answers(id)).toEqual(["surface.closed"]);
  expect(home.window.destroy).toHaveBeenCalledOnce();
  expect(paired.answers(id)).toEqual([]);
  expect(other.window.destroy).not.toHaveBeenCalled();
  // The other helper's close is bounded on its own: closed at its bound, once.
  await vi.advanceTimersByTimeAsync(BOUND);
  expect(paired.answers(id)).toEqual(["surface.closed"]);
  expect(main.answers(id)).toEqual(["surface.closed"]);
});
