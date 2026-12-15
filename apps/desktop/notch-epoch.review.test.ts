// Review of codex/isola-montata at 4a9a6b00 (GPT-6 Astra, review-tests/epochs.review.test.ts): the helper's
// four epoch proofs (surface-epoch.test.ts) applied to the notch's page id, copied next to the code.
// Adapted: the import and mock paths made relative to apps/desktop. Nothing else.
// Existing actual-helper epoch suite, applied to notch#2; Electron remains mocked.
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
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const step = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/**
 * The helper's real receive and handle, as the review's surface-order.test.ts drives them, with the
 * epoch every message carries from the shell (helper.rs `wire`): Electron is faked at its edges.
 */
function fixture() {
  const host = Object.create(ShellHost.prototype) as any;
  const sent: any[] = [],
    calls: any[] = [],
    contexts: any[] = [],
    edits: string[] = [];
  const surface: any = {
    id: "notch#2",
    kind: "page",
    size: { width: 600, height: 300 },
    seq: 0,
    epoch: 3,
    context: { overlay: { kind: "usage" } },
    devtools: true,
    watching: null,
    ready: true,
    window: { isDestroyed: () => false, getContentSize: () => [600, 300], setContentSize() {} },
    contents: {
      isDestroyed: () => false,
      isLoading: () => false,
      getZoomFactor: () => 1,
      invalidate() {},
      send(_channel: string, context: any) {
        contexts.push(context);
      },
      paste: () => edits.push("paste"),
      executeJavaScriptInIsolatedWorld: vi.fn(() => Promise.resolve({ w: 600, h: 300, html: "rgba(0, 0, 0, 0)", body: "rgba(0, 0, 0, 0)" })),
    },
  };
  host.surfaces = new Map([[surface.id, surface]]);
  host.overs = new Map();
  host.choosing = new Set();
  host.say = (m: any) => sent.push(m);
  host.queue = new SurfaceQueue({ holdMs: 2000, held: (id, _type, ms) => host.say({ type: "surface.held", id, ms }), log: () => {} });
  host.devtools = async (_surface: any, method: string, params: any) => {
    calls.push({ method, ...params });
  };
  host.intercept = async () => {};
  host.watch = async () => {};
  host.letGo = () => {};
  host.isolated = async () => null;
  host.caret = async () => null;
  const send = (type: string, epoch: number, data = {}) => host.receive(JSON.stringify({ type, id: surface.id, epoch, ...data }));
  return { host, surface, sent, calls, contexts, edits, send };
}

it("delivers the person's input made in the state the page is in, in order", async () => {
  const t = fixture();
  t.send("surface.key", 3, { key: "Escape", code: "Escape", keyCode: 27, modifiers: 0, commands: [] });
  t.send("surface.commit", 3, { text: "ciao", seq: 1 });
  t.send("surface.edit", 3, { action: "paste" });
  await step();
  expect(t.calls.map((c) => c.type ?? c.method)).toEqual(["rawKeyDown", "keyUp", "Input.insertText"]);
  expect(t.edits).toEqual(["paste"]);
  expect(t.sent.filter((m) => m.type === "surface.dropped")).toEqual([]);
});

// 2026-11-18 (codex/tasto-perso): text is said too, a key is never lost in silence (was: «never text»).
it("drops input made for a state the page has left, and says a press, a command key and text", async () => {
  const t = fixture();
  t.send("surface.context", 4, { context: { overlay: { kind: "image" } } });
  t.send("surface.key", 3, { key: "Escape", code: "Escape", keyCode: 27, modifiers: 0, commands: [] });
  t.send("surface.input", 3, { event: { type: "mouseDown", x: 1, y: 1, clickCount: 1 } });
  t.send("surface.commit", 3, { text: "per la chat di prima", seq: 2 });
  t.send("surface.edit", 3, { action: "paste" });
  await step();
  expect(t.calls).toEqual([]);
  expect(t.edits).toEqual([]);
  expect(t.surface.seq).toBe(0);
  expect(t.sent.filter((m) => m.type === "surface.dropped").map((m) => m.gesture)).toEqual(["key", "click", "edit", "edit"]);
});

it("never applies a context older than the one the page has", async () => {
  const t = fixture();
  t.send("surface.context", 5, { context: { overlay: { kind: "image" } } });
  t.send("surface.context", 4, { context: { overlay: { kind: "usage" } } });
  await step();
  expect(t.surface.context.overlay.kind).toBe("image");
  expect(t.contexts).toEqual([{ overlay: { kind: "image" } }]);
  expect(t.surface.epoch).toBe(5);
});

it("names in its word that it drew the state and the request it answers", async () => {
  const t = fixture();
  t.send("surface.context", 4, { context: { overlay: { kind: "image" } } });
  await step();
  t.send("surface.size", 4, { width: 600, height: 300, revision: 9 });
  await step();
  const drawn = t.sent.filter((m) => m.type === "surface.drawn");
  expect(drawn.at(-1)).toMatchObject({ epoch: 4, revision: 9, width: 600, height: 300 });
  // A clear page says no ground: the shell clears what was under it.
  expect(drawn.at(-1).ground).toBeUndefined();
});
