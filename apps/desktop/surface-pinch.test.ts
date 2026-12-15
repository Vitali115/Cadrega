import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { shellToHelperSchema } from "@cadrega/contracts";
import { pinchMagnification, ShellHost } from "./shell-host";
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
 * A pinch from the shell (apps/shell/src/pinch.rs `surface.pinch`) through the helper's real receive
 * and handle, as surface-epoch.test.ts drives them: Electron and the native module faked at their edges.
 */
function fixture(kind: "page" | "browser" = "page", zoom = 1.1) {
  const host = Object.create(ShellHost.prototype) as any;
  const sent: any[] = [],
    calls: any[] = [];
  const handle = Buffer.alloc(8);
  const surface: any = {
    id: "tab:media-1#2",
    kind,
    ...(kind === "browser" ? { tabId: "browser-1" } : {}),
    handle,
    size: { width: 800, height: 600 },
    seq: 0,
    epoch: 3,
    context: {},
    devtools: true,
    ready: true,
    window: { isDestroyed: () => false, getContentSize: () => [800, 600], setContentSize() {} },
    contents: {
      isDestroyed: () => false,
      isLoading: () => false,
      getZoomFactor: () => zoom,
      invalidate() {},
      send() {},
      sendInputEvent: (event: unknown) => calls.push({ sendInputEvent: event }),
    },
  };
  const magnify = vi.fn();
  host.surfaces = new Map([[surface.id, surface]]);
  host.overs = new Map();
  host.choosing = new Set();
  host.remote = { magnify, scroll: vi.fn() };
  host.say = (m: any) => sent.push(m);
  host.queue = new SurfaceQueue({ holdMs: 2000, held: () => {}, log: () => {} });
  host.devtools = async (_surface: any, method: string, params: any) => {
    calls.push({ method, ...params });
  };
  const send = (data: object, epoch = 3) => host.receive(JSON.stringify({ type: "surface.pinch", id: surface.id, epoch, ...data }));
  return { host, surface, sent, calls, magnify, handle, send };
}

it("is a message of the contract, as the shell writes it", () => {
  // The line pinch.rs's test reads from the shell's end, with the epoch helper.rs adds.
  const line = { type: "surface.pinch", id: "tab:media-1#1", phase: 2, magnification: 0.05, x: 260, y: 108, epoch: 0 };
  expect(shellToHelperSchema.safeParse(line).success).toBe(true);
  expect(shellToHelperSchema.safeParse({ ...line, magnification: "0.05" }).success).toBe(false);
});

it("gives each step of a pinch to the page's view as AppKit's magnify, at the page's point in its window's points", async () => {
  const t = fixture();
  t.send({ phase: 1, magnification: 0, x: 100, y: 50 });
  t.send({ phase: 2, magnification: 0.05, x: 100, y: 50 });
  t.send({ phase: 2, magnification: -0.0125, x: 120, y: 40 });
  t.send({ phase: 4, magnification: 0, x: 120, y: 40 });
  await step();
  // CSS pixels times the app's zoom (110 %): the window's points, where Chromium's view is; each
  // magnification as (1 + m)^1.1 − 1, which Chromium divides back by the zoom (`pinchMagnification`).
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  expect(t.magnify.mock.calls.map(([handle, phase, magnification, x, y]) => [handle === t.handle, phase, round(magnification), round(x), round(y)])).toEqual([
    [true, 1, 0, 110, 55],
    [true, 2, round(1.05 ** 1.1 - 1), 110, 55],
    [true, 2, round(0.9875 ** 1.1 - 1), 132, 44],
    [true, 4, 0, 132, 44],
  ]);
  // Not a wheel sent by the helper (on macOS an unprevented wheel with Control scrolls), nor the protocol.
  expect(t.calls).toEqual([]);
  expect(t.sent.filter((m) => m.type === "surface.dropped")).toEqual([]);
});

it("gives Chromium the magnification that reaches the page as −100·ln(1 + m) at any app zoom", () => {
  // What Chromium makes of it (measured in scripts/shell/pinch-check.mjs at 110 %: −1.9803 / 1.1).
  const page = (m: number, zoom: number) => (-100 * Math.log(1 + pinchMagnification(m, zoom))) / zoom;
  for (const zoom of [0.5, 0.9, 1, 1.1, 1.25, 2]) {
    for (const m of [0.02, -0.02, 0.1, -0.3, 0]) expect(page(m, zoom)).toBeCloseTo(-100 * Math.log(1 + m), 9);
  }
  expect(pinchMagnification(0.02, 1)).toBe(0.02);
  expect(Number.isFinite(pinchMagnification(-1, 1.1))).toBe(true);
});

it("gives nothing to a browser tab's page, nor anything without the native module", async () => {
  const tab = fixture("browser");
  tab.send({ phase: 1, magnification: 0, x: 10, y: 10 });
  tab.send({ phase: 2, magnification: 0.1, x: 10, y: 10 });
  await step();
  expect(tab.magnify).not.toHaveBeenCalled();
  expect(tab.calls).toEqual([]);
  const bare = fixture();
  bare.host.remote = null;
  bare.send({ phase: 2, magnification: 0.1, x: 10, y: 10 });
  await step();
  expect(bare.calls).toEqual([]);
});

it("is the person's input: made for another state of the page, it is not delivered, and nothing is said", async () => {
  const t = fixture();
  t.send({ phase: 2, magnification: 0.1, x: 10, y: 10 }, 2);
  await step();
  expect(t.magnify).not.toHaveBeenCalled();
  expect(t.sent.filter((m) => m.type === "surface.dropped")).toEqual([]);
});
