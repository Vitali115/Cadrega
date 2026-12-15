import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";
import { SurfaceQueue } from "./surface-queue";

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
const step = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/**
 * Delivery 1, two bands of another Computer's composer page (`composer@<pin>`): the parent in front
 * and its child shown beside it, one document. The helper's real receive and handle (as
 * notch-epoch.review.test.ts drives them), Electron faked at its edges, the page a stand-in that
 * answers the helper's questions as ComposerSurface.tsx and shell-input.ts would: the band with the
 * keys (`data-composer-front`) and the band generation it applied (`data-composer-band`).
 */
function fixture() {
  const host = Object.create(ShellHost.prototype) as any;
  const sent: any[] = [],
    calls: any[] = [],
    asked: string[] = [];
  const page = { keys: "child", band: 3 };
  const composer = (keyboard: string | null, bandGeneration: number, generation = bandGeneration) => ({
    generation,
    front: "parent",
    chats: [
      { conversation: "parent", width: 600, height: 400 },
      { conversation: "child", width: 474, height: 400, side: true },
    ],
    zoom: 1,
    keyboard,
    bandGeneration,
  });
  const surface: any = {
    id: "composer@pinpinpinpinpinpinpinpinpinpinpinpinpinpinp#1",
    kind: "page",
    query: "surface=composer",
    size: { width: 1200, height: 800 },
    seq: 0,
    epoch: 3,
    context: { composer: composer("child", 3) },
    confirmed: "child",
    devtools: true,
    watching: null,
    ready: true,
    window: { isDestroyed: () => false, getContentSize: () => [1200, 800], setContentSize() {} },
    contents: { isDestroyed: () => false, isLoading: () => false, getZoomFactor: () => 1, invalidate() {}, send() {}, paste() {} },
  };
  host.surfaces = new Map([[surface.id, surface]]);
  host.overs = new Map();
  host.choosing = new Set();
  host.say = (m: any) => sent.push(m);
  host.queue = new SurfaceQueue({ holdMs: 2000, held: () => {}, log: () => {} });
  host.devtools = async (_surface: any, method: string, params: any) => void calls.push({ method, ...params });
  host.intercept = async () => {};
  host.watch = async () => {};
  host.letGo = () => {};
  host.caret = async () => null;
  // The page: a field call applies when its chat has the keys and its band is the page's; the
  // question about the recipient answers as the helper's script would on that page.
  host.isolated = async (_surface: any, code: string) => {
    asked.push(code);
    const call = /field\.(insert|delete|edit)\((\{.*\})\)/.exec(code);
    if (call) {
      const a = JSON.parse(call[2]);
      return a.chat === page.keys && (a.band === undefined || a.band === page.band) ? "applied" : "refused";
    }
    if (code.includes("composerFront")) {
      const band = /composerBand\) === "(\d+)"/.exec(code)?.[1];
      return band !== undefined && Number(band) !== page.band ? "" : page.keys;
    }
    return null;
  };
  const send = (type: string, epoch: number, data = {}) => host.receive(JSON.stringify({ type, id: surface.id, epoch, ...data }));
  return { host, surface, sent, calls, asked, page, composer, send };
}
const dropped = (t: ReturnType<typeof fixture>) => t.sent.filter((m) => m.type === "surface.dropped").map((m) => m.gesture);
const inserted = (t: ReturnType<typeof fixture>) => t.asked.filter((code) => code.includes("field.insert")).map((code) => JSON.parse(/field\.insert\((\{.*\})\)/.exec(code)![1]));

it("text for the band with the keys, in its band generation, reaches its field with the band named", async () => {
  const t = fixture();
  t.send("surface.commit", 3, { text: "alla figlia", seq: 1, chat: "child", bandGeneration: 3 });
  await step();
  expect(inserted(t)).toEqual([{ chat: "child", band: 3, text: "alla figlia" }]);
  expect(dropped(t)).toEqual([]);
});

it("text made for a band generation the page has been told to leave is dropped and said, though its chat has the keys again (A → B → A)", async () => {
  const t = fixture();
  // The keys went to the parent and back to the child: two band generations since the text was typed.
  t.send("surface.context", 4, { context: { composer: t.composer("parent", 4) } });
  t.send("surface.context", 5, { context: { composer: t.composer("child", 5) } });
  t.page.band = 5;
  await step();
  t.surface.confirmed = "child";
  t.send("surface.commit", 5, { text: "scritto per la figlia di prima", seq: 2, chat: "child", bandGeneration: 3 });
  t.send("surface.input", 5, { event: { type: "mouseDown", x: 900, y: 700, clickCount: 1 }, bandGeneration: 3 });
  await step();
  expect(inserted(t)).toEqual([]);
  expect(t.calls.filter((c) => c.method === "Input.dispatchMouseEvent")).toEqual([]);
  expect(dropped(t)).toEqual(["edit", "click"]);
  // Made in the band generation the page has: through.
  t.send("surface.commit", 5, { text: "adesso", seq: 3, chat: "child", bandGeneration: 5 });
  await step();
  expect(inserted(t)).toEqual([{ chat: "child", band: 5, text: "adesso" }]);
});

it("text for the parent while the keys are in the child's band is dropped and said, never typed in the child", async () => {
  const t = fixture();
  t.send("surface.commit", 3, { text: "per la madre", seq: 1, chat: "parent", bandGeneration: 3 });
  await step();
  expect(inserted(t)).toEqual([]);
  expect(dropped(t)).toEqual(["edit"]);
});

it("the recipient the helper confirms is the band the shell names (`keyboard`), asked for its band generation; null names none", async () => {
  const t = fixture();
  t.surface.confirmed = undefined;
  await t.host.confirmFront(t.surface);
  expect(t.surface.confirmed).toBe("child");
  expect(t.asked.at(-1)).toContain('composerBand) === "3"');
  // A page still on an earlier band generation confirms nothing.
  t.page.band = 2;
  t.surface.confirmed = undefined;
  await t.host.confirmFront(t.surface);
  expect(t.surface.confirmed).toBeUndefined();
  // The shell says no band has the keys: nothing to confirm, and text for either band is dropped.
  t.send("surface.context", 4, { context: { composer: t.composer(null, 4) } });
  await step();
  t.send("surface.commit", 4, { text: "a nessuno", seq: 2, chat: "child", bandGeneration: 4 });
  await step();
  expect(inserted(t)).toEqual([]);
  expect(dropped(t)).toEqual(["edit"]);
});

it("a composer page told nothing of bands (this Mac's): input naming no band goes as before, by its chat in front", async () => {
  const t = fixture();
  t.surface.context = { composer: { generation: 3, front: "parent", chats: [{ conversation: "parent", width: 600, height: 400 }], zoom: 1 } };
  t.surface.confirmed = "parent";
  t.page.keys = "parent";
  t.send("surface.commit", 3, { text: "come prima", seq: 1, chat: "parent" });
  await step();
  expect(inserted(t)).toEqual([{ chat: "parent", text: "come prima" }]);
  expect(dropped(t)).toEqual([]);
});

it("the keys moved to the child by the shell: the helper asks the page again and the child is confirmed; keys to none confirm none", async () => {
  const t = fixture();
  t.surface.context = { composer: t.composer("parent", 3) };
  t.surface.confirmed = "parent";
  t.page.keys = "parent";
  // The page applies the context as ComposerSurface.tsx does: the keys and the band it says.
  t.page.keys = "child";
  t.page.band = 4;
  t.send("surface.context", 4, { context: { composer: t.composer("child", 4) } });
  await step(2000);
  expect(t.surface.confirmed).toBe("child");
  t.send("surface.commit", 4, { text: "per la madre, di prima", seq: 1, chat: "parent", bandGeneration: 3 });
  t.send("surface.commit", 4, { text: "alla figlia", seq: 2, chat: "child", bandGeneration: 4 });
  await step();
  expect(inserted(t)).toEqual([{ chat: "child", band: 4, text: "alla figlia" }]);
  expect(dropped(t)).toEqual(["edit"]);
  // The shell takes the keys from both bands: nothing is confirmed, nothing typed.
  t.send("surface.context", 5, { context: { composer: t.composer(null, 5) } });
  await step(2000);
  expect(t.surface.confirmed).toBeUndefined();
  t.send("surface.commit", 5, { text: "a nessuno", seq: 3, chat: "child", bandGeneration: 5 });
  await step();
  expect(inserted(t)).toHaveLength(1);
});

it("the keys moved by a context that numbers no band: the helper asks again at once, no key dropped first", async () => {
  const t = fixture();
  const unnumbered = (keyboard: string | null, generation: number) => {
    const { bandGeneration: _, ...rest } = t.composer(keyboard, generation);
    return rest;
  };
  t.surface.context = { composer: unnumbered("parent", 3) };
  t.surface.confirmed = "parent";
  t.page.keys = "child";
  t.send("surface.context", 4, { context: { composer: unnumbered("child", 4) } });
  await step(2000);
  expect(t.surface.confirmed).toBe("child");
  t.send("surface.commit", 4, { text: "subito", seq: 1, chat: "child" });
  await step();
  expect(inserted(t)).toEqual([{ chat: "child", text: "subito" }]);
  expect(dropped(t)).toEqual([]);
});
