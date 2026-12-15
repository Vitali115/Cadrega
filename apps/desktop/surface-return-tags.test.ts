import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";
import { SurfaceQueue } from "./surface-queue";
import { guardedPage } from "./composer-page-fake";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const step = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/**
 * The helper's account of the tags of the Returns it sent (shell-host.ts `expectReturn`), on its
 * real receive and handle and the page's real guard (composer-page-fake.ts): a tag whose key is
 * still on its way is never armed again; with none free a Return is dropped with the notice; a
 * new document clears the account. The page keeps the keys it is sent (`held`) until the test
 * gives or loses them.
 */
function fixture() {
  const host = Object.create(ShellHost.prototype) as any;
  const said: any[] = [],
    reached: string[] = [],
    armed: number[] = [];
  const held: Array<() => void> = [];
  const pageFront = "A";
  const surface: any = {
    id: "composer#1",
    kind: "page",
    size: { width: 600, height: 300 },
    seq: 0,
    epoch: 0,
    revision: 0,
    context: { composer: { generation: 1, front: "A", chats: [], zoom: 1 } },
    confirmed: "A",
    devtools: true,
    watching: {},
    contents: {
      isDestroyed: () => false,
      isLoading: () => false,
      getZoomFactor: () => 1,
      invalidate() {},
      send(topic: string, payload: any) {
        if (topic !== "shell.return") return;
        if ("cancel" in payload) return guarded.guard.cancel(payload.cancel, payload.tag);
        armed.push(payload.tag);
        guarded.guard.expect(payload);
      },
      sendInputEvent: (e: any) => held.push(() => guarded.given(e.type, e.keyCode, e.modifiers) && reached.push(`${e.type} ${e.keyCode}`)),
    },
  };
  const guarded = guardedPage(() => pageFront, (w) => host.returnWord(surface, w));
  host.surfaces = new Map([[surface.id, surface]]);
  host.overs = new Map();
  host.choosing = new Set();
  host.say = (m: any) => said.push(m);
  host.queue = new SurfaceQueue({ holdMs: 2000, held: () => {}, log: () => {} });
  host.probe = () => {};
  host.isolated = async () => pageFront;
  // A Return's release, as the page gets it (the helper sends it after its press): its end.
  const release = (tag: number) => guarded.key("keyup", "Enter", 0, tag);
  const press = () => host.receive(JSON.stringify({ type: "surface.input", id: surface.id, epoch: 0, chat: "A", event: { type: "rawKeyDown", keyCode: "Enter" } }));
  return { host, surface, said, reached, armed, held, press, release, give: () => held.shift()!(), lose: () => held.shift() };
}

it("a tag whose key is still on its way is not armed again; it is free once the page said its Return ended", async () => {
  const t = fixture();
  t.press();
  await step();
  expect(t.armed).toEqual([0]);
  // The next Return waits for the page's word on the first, at most 1 s: none came.
  t.press();
  await step(1001);
  expect(t.armed).toEqual([0, 1]);
  // The first one's press comes now: someone else's for the armed expectation. Its tag is still
  // reserved: only its release ends it.
  t.give();
  expect(t.reached).toEqual([]);
  expect([t.surface.returnTags.has(0), t.surface.returnTags.has(1)]).toEqual([true, true]);
  t.release(0);
  expect([t.surface.returnTags.has(0), t.surface.returnTags.has(1)]).toEqual([false, true]);
  t.give();
  expect(t.reached).toEqual(["rawKeyDown Enter"]);
  t.release(1);
  t.press();
  await step();
  expect(t.armed).toEqual([0, 1, 0]);
});

it("with the keys of three Returns on their way, the next Return is dropped with the notice", async () => {
  const t = fixture();
  for (let i = 0; i < 3; i++) {
    t.press();
    await step(1601);
    t.lose();
  }
  expect(t.armed).toEqual([0, 1, 2]);
  t.press();
  await step(1601);
  // A state that should never last: said to the shell, which writes its traces to the log.
  expect(t.said.filter((m) => m.type === "surface.anomaly")).toHaveLength(1);
  expect(t.armed).toEqual([0, 1, 2]);
  expect(t.said.filter((m) => m.type === "surface.dropped")).toEqual([{ type: "surface.dropped", id: "composer#1", gesture: "key" }]);
  expect(t.held).toHaveLength(0);
});

it("a new document clears the account: its tags are free again", async () => {
  const t = fixture();
  for (let i = 0; i < 3; i++) {
    t.press();
    await step(1601);
    t.lose();
  }
  t.host.newDocument(t.surface);
  // The new document's composer says it is there, and the page says it has A in front again.
  await t.host.confirmFront(t.surface);
  t.press();
  await step();
  expect(t.armed).toEqual([0, 1, 2, 0]);
  t.give();
  expect(t.reached).toEqual(["rawKeyDown Enter"]);
});
