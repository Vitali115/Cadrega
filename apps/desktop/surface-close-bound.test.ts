import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { SURFACE_POLICY } from "../../packages/contracts/src/shell";
import { ShellHost } from "./shell-host";

/**
 * Every close the shell sends is answered within a bound (surface-policy.json `closeAnswer`; the
 * conductor, 2026-11-26, from the reading of the shell's half): a page whose renderer hangs, whose
 * order is backed up or whose settling never ends no longer leaves the shell holding its name for
 * good. Past the bound the helper answers itself, once: kept when the page holds something of the
 * person's or is an editor whose edits are not written (its save question may be open), otherwise
 * the page ended and closed. The page's own answer, late, is dropped.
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
  const host = new ShellHost("preload.cjs", settle) as any;
  const said: any[] = [];
  host.say = (m: any) => said.push(m);
  host.letGo = () => {};
  host.poll = vi.fn();
  host.probe = vi.fn();
  host.browser = { hideTab: vi.fn(), wakeTab: vi.fn() };
  const page = (id: string) => {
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
      window: { isDestroyed: () => false, destroy: vi.fn(), showInactive: vi.fn(), hide: vi.fn() },
      contents: { isDestroyed: () => false, isLoading: () => false, getZoomFactor: () => 1, invalidate() {}, send: vi.fn() },
    };
    host.surfaces.set(id, surface);
    return surface;
  };
  const send = (id: string, type: string, data = {}) => host.receive(JSON.stringify({ type, id, epoch: 0, ...data }));
  const answers = (id: string) => said.filter((m) => (m.type === "surface.closed" && m.surface === id) || (m.type === "surface.kept" && m.id === id)).map((m) => m.type);
  return { host, said, page, send, answers };
}

it("declares the bound, with its reason", () => {
  expect(BOUND).toBe(4000);
  expect(SURFACE_POLICY.closeAnswer.why).toMatch(/save question/);
});

it("a page that never settles and holds nothing: closed at the bound, exactly once, its page ended; its own answer, late, is dropped", async () => {
  let finish!: (ok: boolean) => void;
  const t = fixture(() => new Promise<boolean>((done) => (finish = done)));
  const stuck = t.page("tab:stuck#3");
  t.send(stuck.id, "surface.close");
  await vi.advanceTimersByTimeAsync(BOUND - 1);
  expect(t.answers(stuck.id)).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(t.answers(stuck.id)).toEqual(["surface.closed"]);
  expect(stuck.window.destroy).toHaveBeenCalledOnce();
  expect(t.host.surfaces.has(stuck.id)).toBe(false);
  expect(console.error).toHaveBeenCalledWith(`Shell: tab:stuck#3: close unanswered after ${BOUND} ms; its page is ended`);
  // The settling ends at last, either way: nothing more is said, nothing more is done.
  finish(false);
  await vi.advanceTimersByTimeAsync(10 * BOUND);
  expect(t.answers(stuck.id)).toEqual(["surface.closed"]);
  expect(stuck.window.destroy).toHaveBeenCalledOnce();
});

it("a page that holds something, its close stuck behind its order: kept at the bound, once, the page untouched; the close's own run later says nothing", async () => {
  const t = fixture();
  const settings = t.page("settings#5");
  t.host.heldBy(settings, ["a sign-in in progress"]);
  let release!: () => void;
  t.host.queue.push(settings.id, "surface.open", () => new Promise<void>((done) => (release = done)));
  t.send(settings.id, "surface.close");
  await vi.advanceTimersByTimeAsync(BOUND);
  expect(t.answers(settings.id)).toEqual(["surface.kept"]);
  expect(settings.window.destroy).not.toHaveBeenCalled();
  expect(console.error).toHaveBeenCalledWith(`Shell: settings#5: close unanswered after ${BOUND} ms; kept: it holds a sign-in in progress`);
  release();
  await vi.advanceTimersByTimeAsync(10);
  expect(t.answers(settings.id)).toEqual(["surface.kept"]);
  expect(t.host.surfaces.get(settings.id)).toBe(settings);
});

it("an editor whose edits are not written, its save question open to the person: kept at the bound, never ended; the person's answer later changes nothing of it", async () => {
  let answer!: (ok: boolean) => void;
  const t = fixture(() => new Promise<boolean>((done) => (answer = done)));
  const editor = t.page("tab:files#6");
  // Its edits not on disk (unsaved-files.ts): the question is the person's, not a hang.
  t.host.unsaved = { hasDocument: (contents: unknown) => contents === editor.contents };
  t.send(editor.id, "surface.close");
  await vi.advanceTimersByTimeAsync(BOUND);
  expect(t.answers(editor.id)).toEqual(["surface.kept"]);
  expect(editor.window.destroy).not.toHaveBeenCalled();
  // The person answers after the bound («Non salvare»): the shell was told kept, the page stays; it asks again later.
  answer(true);
  await vi.advanceTimersByTimeAsync(10);
  expect(t.answers(editor.id)).toEqual(["surface.kept"]);
  expect(t.host.surfaces.get(editor.id)).toBe(editor);
  expect(editor.window.destroy).not.toHaveBeenCalled();
});

it("a close answered in time is answered once, and its bound says nothing after", async () => {
  const t = fixture();
  const page = t.page("tab:quick#7");
  t.send(page.id, "surface.close");
  await vi.advanceTimersByTimeAsync(10);
  expect(t.answers(page.id)).toEqual(["surface.closed"]);
  await vi.advanceTimersByTimeAsync(10 * BOUND);
  expect(t.answers(page.id)).toEqual(["surface.closed"]);
});

it("two closes of a hung page: each answered once at its own bound", async () => {
  const t = fixture(() => new Promise<boolean>(() => {}));
  const page = t.page("tab:twice#8");
  t.send(page.id, "surface.close");
  await vi.advanceTimersByTimeAsync(1000);
  t.send(page.id, "surface.close");
  await vi.advanceTimersByTimeAsync(BOUND - 1000);
  expect(t.answers(page.id)).toEqual(["surface.closed"]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(t.answers(page.id)).toEqual(["surface.closed", "surface.closed"]);
  expect(page.window.destroy).toHaveBeenCalledOnce();
});

it("a page whose opening hung, closed at the bound: when the opening comes at last, the page is ended in silence", async () => {
  const t = fixture();
  let opened!: () => void;
  const late = t.page("tab:late#9");
  t.host.surfaces.delete(late.id);
  t.host.queue.push(late.id, "surface.open", () => new Promise<void>((done) => (opened = () => (t.host.surfaces.set(late.id, late), done()))));
  t.send(late.id, "surface.close");
  await vi.advanceTimersByTimeAsync(BOUND);
  expect(t.answers(late.id)).toEqual(["surface.closed"]);
  opened();
  await vi.advanceTimersByTimeAsync(10);
  expect(t.host.surfaces.has(late.id)).toBe(false);
  expect(late.window.destroy).toHaveBeenCalledOnce();
  expect(t.answers(late.id)).toEqual(["surface.closed"]);
});

it("a viewer whose overlay never says its frame is removed: closed at the bound, each request answered; the overlay's late word adds nothing", async () => {
  const t = fixture();
  const overlay = t.page("overlay#2");
  const id = "viewer#4";
  t.send(id, "surface.open", { width: 400, height: 300, query: { surface: "viewer", overlay: overlay.id, layer: 2 } });
  expect(t.host.viewers.get(id)?.given).toBe(true);
  t.send(id, "surface.close");
  t.send(id, "surface.close");
  await vi.advanceTimersByTimeAsync(BOUND - 1);
  expect(t.answers(id)).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(t.answers(id)).toEqual(["surface.closed", "surface.closed"]);
  t.host.viewerRemoved(overlay, id);
  expect(t.answers(id)).toEqual(["surface.closed", "surface.closed"]);
});

it("the second helper: each helper bounds its own closes, never another's, with the same surface id", async () => {
  const main = fixture(() => new Promise<boolean>(() => {}));
  const paired = fixture();
  const id = "tab:same#10";
  const hung = main.page(id);
  const fine = paired.page(id);
  main.send(id, "surface.close");
  paired.send(id, "surface.close");
  await vi.advanceTimersByTimeAsync(10);
  expect(paired.answers(id)).toEqual(["surface.closed"]);
  expect(main.answers(id)).toEqual([]);
  await vi.advanceTimersByTimeAsync(BOUND);
  expect(main.answers(id)).toEqual(["surface.closed"]);
  expect(paired.answers(id)).toEqual(["surface.closed"]);
  expect(hung.window.destroy).toHaveBeenCalledOnce();
  expect(fine.window.destroy).toHaveBeenCalledOnce();
});
