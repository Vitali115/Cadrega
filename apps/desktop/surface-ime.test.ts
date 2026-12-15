import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";
import { SurfaceQueue } from "./surface-queue";
import { inputPage } from "./input-page-fake";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const step = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/**
 * The helper's real receive and handle, and the page's real isolated script (`installInput`, through
 * the review's input-page-fake.ts: only the DOM's field and Chromium's insertion are stand-ins). The
 * protocol's composition is the page's marked text, kept apart; a commit or an insertion writes.
 */
function fixture(value: string) {
  const page = inputPage(),
    field = page.add(value);
  page.focus(field);
  const host = Object.create(ShellHost.prototype) as any;
  const sent: any[] = [],
    calls: any[] = [];
  const surface: any = { id: "composer#1", kind: "page", size: { width: 600, height: 300 }, seq: 0, epoch: 0, revision: 0, context: {}, devtools: true, watching: {}, contents: { isDestroyed: () => false } };
  host.surfaces = new Map([[surface.id, surface]]);
  host.overs = new Map();
  host.choosing = new Set();
  host.say = (m: any) => sent.push(m);
  host.queue = new SurfaceQueue({ holdMs: 2000, held: () => {}, log: () => {} });
  host.probe = () => {};
  host.intercept = async () => {};
  host.watch = async () => {};
  host.letGo = () => {};
  let marked = "";
  host.devtools = async (_s: any, method: string, p: any) => {
    calls.push({ method, text: p.text });
    if (method === "Input.imeSetComposition") marked = p.text;
    if (method === "Input.insertText") {
      marked = "";
      page.insert(p.text);
    }
  };
  host.isolated = (_s: any, code: string) => Promise.resolve(page.execute(code));
  const send = (type: string, data = {}) => host.receive(JSON.stringify({ type, id: surface.id, epoch: 0, ...data }));
  return { page, field, element: page.field.now().element, surface, sent, calls, send, marked: () => marked };
}

it("a dead key's accent and kana composed at the caret go on as before", async () => {
  const t = fixture("caf");
  t.send("surface.compose", { text: "´", start: 1, end: 1, seq: 1 });
  await step();
  expect(t.marked()).toBe("´");
  t.send("surface.commit", { text: "é", seq: 2 });
  t.send("surface.compose", { text: "に", start: 1, end: 1, seq: 3 });
  t.send("surface.compose", { text: "にほ", start: 2, end: 2, seq: 4 });
  t.send("surface.commit", { text: "日本", seq: 5 });
  await step();
  expect(t.calls.map((c) => `${c.method.replace("Input.", "")} ${c.text}`)).toEqual(["imeSetComposition ´", "insertText é", "imeSetComposition に", "imeSetComposition にほ", "insertText 日本"]);
  expect(t.field.value).toBe("café日本");
  expect(t.surface.seq).toBe(5);
  expect(t.sent.filter((m) => m.type === "surface.dropped")).toEqual([]);
});

it("an accent held down replaces the letter before the caret, in one call in the page", async () => {
  const t = fixture("cafe");
  t.send("surface.commit", { text: "é", replace: [3, 4], field: t.element, was: "e", seq: 1 });
  await step();
  expect(t.field.value).toBe("café");
  expect(t.calls).toEqual([]);
  expect(t.sent.filter((m) => m.type === "surface.dropped")).toEqual([]);
});

it("a composition over a range is refused with the rest of it, and leaves the text as it is", async () => {
  const t = fixture("abc");
  t.send("surface.compose", { text: "に", start: 1, end: 1, replace: [0, 2], field: t.element, was: "ab", seq: 1 });
  t.send("surface.compose", { text: "にほ", start: 2, end: 2, seq: 2 });
  t.send("surface.commit", { text: "日本", seq: 3 });
  await step();
  expect(t.calls).toEqual([]);
  expect([t.field.value, t.field.selectionStart, t.field.selectionEnd]).toEqual(["abc", 3, 3]);
  // Acknowledged, so the shell takes the page's word on the field again.
  expect(t.surface.seq).toBe(3);
  // Its commit ended it: the next composition at the caret is the person's again.
  t.send("surface.compose", { text: "´", start: 1, end: 1, seq: 4 });
  await step();
  expect(t.calls.map((c) => c.text)).toEqual(["´"]);
});

it("a refused composition ends with an empty one, or with the keyboard going elsewhere", async () => {
  const t = fixture("abc");
  t.send("surface.compose", { text: "に", start: 1, end: 1, replace: [0, 2], field: t.element, was: "ab", seq: 1 });
  t.send("surface.compose", { text: "", start: 0, end: 0, seq: 2 });
  t.send("surface.commit", { text: "x", seq: 3 });
  await step();
  expect(t.field.value).toBe("abcx");
  t.send("surface.compose", { text: "に", start: 1, end: 1, replace: [0, 2], field: t.element, was: "ab", seq: 4 });
  t.send("surface.focus", { focused: true });
  t.send("surface.commit", { text: "y", seq: 5 });
  await step();
  expect(t.field.value).toBe("abcxy");
});
