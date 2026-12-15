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
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * Both rules where they meet: each page's messages in strict order (surface-queue.ts, a turn
 * that runs out said to the shell), and a page an agent showed closed at once, outside its own
 * order (`closeIsland`). What still waited in a closed widget page's order finds no page: none of
 * it is said to the shell as a turn that ran out, nor as a gesture the page did not take.
 */
function fixture() {
  const host = new ShellHost("preload.cjs", async () => true) as any;
  const said: any[] = [];
  host.say = (m: any) => said.push(m);
  host.letGo = () => {};
  const page = (id: string) => {
    const surface: any = {
      id,
      kind: "page",
      size: { width: 400, height: 300 },
      seq: 0,
      epoch: 0,
      revision: 0,
      devtools: true,
      watching: null,
      window: { isDestroyed: () => false, destroy: vi.fn() },
      contents: { isDestroyed: () => false, isLoading: () => false, getZoomFactor: () => 1, invalidate() {}, send() {}, sendInputEvent: vi.fn() },
    };
    host.surfaces.set(id, surface);
    return surface;
  };
  const send = (id: string, type: string, data = {}) => host.receive(JSON.stringify({ type, id, epoch: 0, ...data }));
  return { host, said, page, send };
}

it("a widget page closed while a turn of its order runs long: no turn said as run out, no gesture said, its close said once", async () => {
  const t = fixture();
  const widget = t.page("island:visual:w1#3");
  // A turn of its order that its page holds well past the queue's limit, then a press and a key behind it.
  t.host.queue.push(widget.id, "surface.capture", () => new Promise((done) => setTimeout(done, 5000)));
  t.send(widget.id, "surface.input", { event: { type: "mouseDown", x: 1, y: 1, clickCount: 1 } });
  t.send(widget.id, "surface.key", { key: "Escape", code: "Escape", keyCode: 27, modifiers: 0, commands: [] });
  // Closed at once, outside its order.
  t.send(widget.id, "surface.close");
  await Promise.resolve(); // Outside the blocked surface queue.
  expect(widget.window.destroy).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(6000);
  expect(t.said.filter((m) => m.type === "surface.closed")).toEqual([{ type: "surface.closed", surface: widget.id }]);
  expect(t.said.filter((m) => m.type === "surface.held" || m.type === "surface.dropped")).toEqual([]);
  expect(widget.contents.sendInputEvent).not.toHaveBeenCalled();
});

it("the same long turn on a page that stays is said as run out: the closed page's silence is the rule, not a deaf net", async () => {
  const t = fixture();
  const widget = t.page("island:visual:w2#4");
  t.host.queue.push(widget.id, "surface.capture", () => new Promise((done) => setTimeout(done, 5000)));
  t.send(widget.id, "surface.key", { key: "Escape", code: "Escape", keyCode: 27, modifiers: 0, commands: [] });
  await vi.advanceTimersByTimeAsync(6000);
  expect(t.said.filter((m) => m.type === "surface.held").map((m) => m.id)).toEqual([widget.id]);
});


it("retires islands immediately even when an editor cannot reply", async () => {
  const t = fixture();
  t.host.settle = vi.fn(() => new Promise(() => {}));
  const island = t.page("island:visual:open#1");
  void t.host.closeIsland(island.id);
  expect(island.window.destroy).toHaveBeenCalledOnce();

  expect(t.host.settle).not.toHaveBeenCalled();
});


it("keeps the replaced page alive until its best-effort write finishes", async () => {
  const t = fixture();
  const old = t.page("page#1");
  let finish!: () => void;
  t.host.unsaved.writeBeforeReplacement = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const replacing = t.host.replace(old.id);
  await vi.advanceTimersByTimeAsync(2000);
  expect(old.window.destroy).not.toHaveBeenCalled();
  finish();
  await replacing;
  expect(old.window.destroy).toHaveBeenCalledOnce();
});
