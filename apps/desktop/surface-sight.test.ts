import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
// The check lines are said only in a shielded check (Sol's review, 2026-11-26): the shield as each test says.
const shield = vi.hoisted(() => ({ on: false }));
vi.mock("./check-shield", async (original) => ({ ...(await original<typeof import("./check-shield")>()), isShielded: () => shield.on }));
import { ShellHost, shellContext } from "./shell-host";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/**
 * A page's one level of sight (`surface.sight`, packages/contracts/src/shell.ts): the shell's word,
 * applied once by the helper: `away` hides and throttles the page's window, `shown` and `near` keep it
 * shown; the page hears its level in its context; the shell's own context never sets it.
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
      painted: true,
      ready: true,
      devtools: false,
      watching: null,
      window: { isDestroyed: () => false, destroy: vi.fn(), hide: vi.fn(), showInactive: vi.fn() },
      contents: {
        isDestroyed: () => false,
        isLoading: () => false,
        getZoomFactor: () => 1,
        invalidate() {},
        send: vi.fn(),
        setBackgroundThrottling: vi.fn(),
        executeJavaScriptInIsolatedWorld: vi.fn(async () => true),
      },
    };
    host.surfaces.set(id, surface);
    return surface;
  };
  const send = async (id: string, type: string, data = {}) => {
    host.receive(JSON.stringify({ type, id, epoch: 0, ...data }));
    await vi.advanceTimersByTimeAsync(10);
  };
  const sights = (surface: any) => surface.contents.send.mock.calls.filter(([channel, word]: any[]) => channel === "shell.context" && "sight" in word).map(([, word]: any[]) => word.sight);
  return { host, said, page, send, sights };
}

it("away hides and throttles the page's window; shown shows it again; the page hears each level once", async () => {
  const t = fixture();
  const island = t.page("island:w#2");
  await t.send(island.id, "surface.sight", { sight: "away" });
  expect(island.window.hide).toHaveBeenCalledOnce();
  expect(island.contents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
  expect(island.resting).toBe(true);
  // Said again (the shell repeats the level after every `surface.ready`): nothing more happens.
  await t.send(island.id, "surface.sight", { sight: "away" });
  expect(island.window.hide).toHaveBeenCalledOnce();
  await t.send(island.id, "surface.sight", { sight: "shown" });
  expect(island.window.showInactive).toHaveBeenCalledOnce();
  expect(island.contents.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
  expect(island.resting).toBe(false);
  expect(t.sights(island)).toEqual(["away", "shown"]);
});

it("near keeps the window shown, hostable at once, and wakes a page that was away", async () => {
  const t = fixture();
  const settings = t.page("settings#5");
  await t.send(settings.id, "surface.sight", { sight: "near" });
  expect(settings.window.hide).not.toHaveBeenCalled();
  expect(settings.contents.setBackgroundThrottling).not.toHaveBeenCalled();
  await t.send(settings.id, "surface.sight", { sight: "away" });
  await t.send(settings.id, "surface.sight", { sight: "near" });
  expect(settings.window.showInactive).toHaveBeenCalledOnce();
  expect(settings.resting).toBe(false);
  expect(t.sights(settings)).toEqual(["near", "away", "near"]);
  expect(settings.context).toMatchObject({ sight: "near" });
});

it("the shell before surface.sight: rest true is away, rest false is shown", async () => {
  const t = fixture();
  const tab = t.page("tab:t#1");
  await t.send(tab.id, "surface.rest", { rest: true });
  expect(tab.sight).toBe("away");
  expect(tab.window.hide).toHaveBeenCalledOnce();
  await t.send(tab.id, "surface.rest", { rest: false });
  expect(tab.sight).toBe("shown");
  expect(tab.window.showInactive).toHaveBeenCalledOnce();
});

it("a page that never heard a level is left as it was: no word to it, its window as opened", async () => {
  const t = fixture();
  const notch = t.page("notch#1");
  await t.send(notch.id, "surface.context", { context: { visible: true } });
  expect(t.sights(notch)).toEqual([]);
  expect(notch.window.hide).not.toHaveBeenCalled();
});

it("the shell's context never sets the page's level: only the helper's word does", async () => {
  expect(shellContext({ visible: true, sight: "away" })).toEqual({ visible: true });
  const plain = { visible: false };
  expect(shellContext(plain)).toBe(plain);
  const t = fixture();
  const island = t.page("island:v#7");
  await t.send(island.id, "surface.sight", { sight: "near" });
  await t.send(island.id, "surface.context", { context: { island: { width: 400, generation: 1 }, sight: "shown" } });
  const sent = island.contents.send.mock.calls.filter(([channel]: any[]) => channel === "shell.context").map(([, word]: any[]) => word);
  expect(sent.at(-1)).toEqual({ island: { width: 400, generation: 1 } });
  expect(island.context.sight).toBe("near");
});

it("says the level it applied, in a shielded check, once per change; nothing outside one", async () => {
  vi.stubEnv("CADREGA_SHELL_CHECK", "1");
  const lines: string[] = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void lines.push(String(line)));
  const t = fixture();
  const island = t.page("island:c#9");
  // The variable alone (an installed helper may carry it): silent.
  await t.send(island.id, "surface.sight", { sight: "away" });
  expect(lines.filter((l) => l.includes(" sight "))).toEqual([]);
  shield.on = true;
  try {
    await t.send(island.id, "surface.sight", { sight: "near" });
    await t.send(island.id, "surface.sight", { sight: "near" });
    await t.send(island.id, "surface.sight", { sight: "away" });
  } finally {
    shield.on = false;
  }
  expect(lines.filter((l) => l.includes(" sight "))).toEqual(["Shell: check: island:c#9 sight near", "Shell: check: island:c#9 sight away"]);
});
