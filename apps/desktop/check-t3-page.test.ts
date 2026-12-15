import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { T3_PAGE, t3PageLine, t3PageOn, t3PageRequest } from "./check-t3-page";

/**
 * The window scenes' look at delivery 3's pages of another Computer (check-t3-page.ts), run as the
 * helper runs it: a fixed script in a world of its own, on a small page of boxes that knows the few
 * selectors the script asks.
 */
type Box = [x: number, y: number, w: number, h: number];
class El {
  parent: El | null = null;
  disabled = false;
  width = 0;
  height = 0;
  constructor(
    public attrs: Record<string, string>,
    public rect: Box = [0, 0, 0, 0],
    public children: El[] = [],
  ) {
    for (const child of children) child.parent = this;
  }
  getAttribute(name: string) {
    return name in this.attrs ? this.attrs[name]! : null;
  }
  hasAttribute(name: string) {
    return name in this.attrs;
  }
  getBoundingClientRect() {
    return { x: this.rect[0], y: this.rect[1], width: this.rect[2], height: this.rect[3] };
  }
  contains(other: unknown): boolean {
    for (let x = other as El | null; x; x = x.parent) if (x === this) return true;
    return false;
  }
  closest(selector: string): El | null {
    for (let x: El | null = this; x; x = x.parent) if (matches(x, selector)) return x;
    return null;
  }
  all(): El[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  querySelectorAll(selector: string) {
    return this.all().filter((el) => matches(el, selector));
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
function matches(el: El, selector: string) {
  const m = /^\[([\w-]+)(?:='([^']*)')?\]$/.exec(selector);
  if (!m) throw new Error(`a selector the script should not ask: ${selector}`);
  return el.hasAttribute(m[1]!) && (m[2] === undefined || el.getAttribute(m[1]!) === m[2]);
}
const inside = (el: El, x: number, y: number) => w(el) && x >= el.rect[0] && x <= el.rect[0] + el.rect[2] && y >= el.rect[1] && y <= el.rect[1] + el.rect[3];
const w = (el: El) => el.rect[2] > 0 && el.rect[3] > 0;
/** The picture's pixels the digest reads: one value, changed to see the digest change. */
let shade = 10;
function look(root: El, arming = false) {
  const document = {
    body: { dataset: arming ? { arming: "1" } : {} },
    querySelector: (s: string) => root.querySelector(s),
    querySelectorAll: (s: string) => root.querySelectorAll(s),
    elementFromPoint: (x: number, y: number) => [...root.all()].reverse().find((el) => inside(el, x, y)) ?? null,
    createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage: () => {}, getImageData: () => ({ data: new Uint8Array(8 * 8 * 4).fill(shade) }) }) }),
    addEventListener: () => {
      throw new Error("the observation installs nothing in the page");
    },
  };
  return runInContext(T3_PAGE, createContext({ document, innerWidth: 900, innerHeight: 700 })) as Record<string, any>;
}

const ROW = "3f2c1e9a-0b4d-4c8e-9f7a-1d2e3c4b5a69";
function viewerPage(over: Record<string, string> = {}, picture: Record<string, string> = {}) {
  const canvas = new El({ "data-viewer-picture": "", ...picture }, [0, 50, 800, 400]);
  canvas.width = 1600;
  canvas.height = 800;
  const save = new El({ "data-download-save": "", "data-arm-control": "" }, [700, 600, 80, 24]);
  const download = new El({ "data-download-id": "d1", "data-download-state": "", "data-arm": "download:d1" }, [600, 600, 200, 30], [save]);
  return new El(
    { "data-browser-viewer": ROW, "data-viewer-state": "controlling", "data-viewer-card": "", "data-viewer-road": "open", "data-frames": "12", "data-last-frame": "41", "data-box": "0,50,800,400", "data-presented": "4|p1|1|2|1", ...over },
    [0, 0, 900, 700],
    [canvas, new El({ "data-viewer-cursor": "" }, [10, 60, 14, 14]), download],
  );
}

describe("the window scenes' look at delivery 3's pages", () => {
  it("the viewer: its state, road, frames, box, a digest that changes with the picture, the downloads' points only while armed", () => {
    const page = (viewer: El) => new El({}, [0, 0, 900, 700], [viewer]);
    const seen = look(page(viewerPage()));
    expect(seen.viewer).toMatchObject({ row: ROW, state: "controlling", card: null, road: "open", frames: 12, lastFrame: 41, box: [0, 50, 800, 400], said: null, hint: false, cursor: true });
    expect(seen.viewer.presented).toEqual({ exposure: 4, pageId: "p1", pageLife: 1, document: 2, geometry: 1 });
    expect(look(page(viewerPage({ "data-presented": "" }))).viewer.presented).toBeNull();
    expect(seen.viewer.chooser).toBeNull();
    // The waiting words: their state, and «Riprova» as a point only while armed on a gated page.
    expect(seen.viewer).toMatchObject({ waiting: null, retry: null, reload: null });
    const waiting = viewerPage({ "data-viewer-waiting": "none" });
    const words = Object.assign(new El({ "data-arm": "waiting:r", "data-armed": "" }, [200, 200, 400, 100]), { parent: waiting });
    const retry = Object.assign(new El({ "data-viewer-retry": "", "data-arm-control": "" }, [300, 260, 80, 24]), { parent: words });
    words.children.push(retry);
    waiting.children.push(words);
    expect(look(page(waiting), true).viewer).toMatchObject({ waiting: "none", retry: [340, 272], reload: null });
    const chooser = viewerPage();
    chooser.children.push(Object.assign(new El({ "data-viewer-chooser": "multiple", role: "status" }, [300, 10, 200, 20]), { parent: chooser }));
    expect(look(page(chooser)).viewer.chooser).toEqual({ multiple: true });
    expect(seen.viewer.digest).toMatch(/^[0-9a-f]{8}$/);
    expect(seen.viewer.downloads).toEqual([{ id: "d1", state: null, save: [740, 612] }]);
    const before = seen.viewer.digest;
    shade = 200;
    expect(look(page(viewerPage())).viewer.digest).not.toBe(before);
    // A page that gates: the point only once its row is armed.
    expect(look(page(viewerPage()), true).viewer.downloads[0].save).toBeNull();
    // A card: no picture, no digest.
    const card = look(page(viewerPage({ "data-viewer-state": "card", "data-viewer-card": "off" }, { style: "display: none" })));
    expect(card.viewer).toMatchObject({ state: "card", card: "off", digest: null });
  });

  it("the servers' rows: ports, «Apri» as points only while armed on a gated page, a said line", () => {
    const open = new El({ "data-server-port": "5173", "data-arm-control": "" }, [300, 100, 60, 20]);
    const row = new El({ "data-server-id": "process:1:2", "data-arm": "server:process:1:2:5173" }, [0, 90, 400, 40], [open, new El({ role: "status" }, [0, 120, 100, 10])]);
    const page = new El({}, [0, 0, 900, 700], [new El({ "data-group": "servers" }, [0, 80, 400, 100], [row])]);
    expect(look(page).servers).toEqual([{ id: "process:1:2", ports: [{ port: 5173, open: [330, 110] }], said: true }]);
    expect(look(page, true).servers[0].ports[0].open).toBeNull();
    row.attrs["data-armed"] = "";
    expect(look(page, true).servers[0].ports[0].open).toEqual([330, 110]);
    expect(look(page).viewer).toBeNull();
  });

  it("answers only its pages, with a generation, and a plain label; one line with the stream's measures for a viewer", () => {
    const K = "K".repeat(43);
    expect(t3PageOn(true, { CADREGA_CHECK_T3_PAGES: "1" })).toBe(true);
    expect(t3PageOn(false, { CADREGA_CHECK_T3_PAGES: "1" })).toBe(false);
    expect(t3PageOn(true, {})).toBe(false);
    const viewer = t3PageRequest({ type: "check.t3-page", id: `tab@${K}/m1/browser/${ROW}#3`, label: "v-1" });
    expect(viewer).toEqual({ id: `tab@${K}/m1/browser/${ROW}#3`, label: "v-1", kind: "browser" });
    expect(t3PageRequest({ type: "check.t3-page", id: `tab@${K}/m1/browser/${ROW}`, label: "v" })).toBeNull();
    expect(t3PageRequest({ type: "check.t3-page", id: `tab@${K}/m1/agents#3`, label: "v" })).toBeNull();
    expect(t3PageRequest({ type: "check.t3-page", id: `activity@${K}/m1#2`, label: "p" })).toMatchObject({ kind: "activity" });
    expect(t3PageRequest({ type: "check.t3-page", id: `composer@${K}#2`, label: "c" })).toMatchObject({ kind: "composer" });
    expect(t3PageRequest({ type: "check.t3-page", id: `composer@${K}#2`, label: "a b" })).toBeNull();
    const measures = { road: "open" as const, presented: 3, lastFrame: 7, fps: 12.5, received: 4, skipped: 1, frameBytesP50: 41_000, bytesPerSecond: 512_000, sendP50: 0.2, sendP95: 0.9, copy: { count: 1, units: 12, afterMs: 340 }, copyTrail: null, miniCopy: { installed: 1, heard: 1, read: 1, matched: 1, offered: 1 }, clipboard: "check" as const };
    const line = t3PageLine(viewer!, { viewer: { state: "watching" }, servers: [] }, measures)!;
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line.slice("t3.page ".length))).toEqual({ label: "v-1", page: viewer!.id, kind: "browser", viewer: { state: "watching" }, servers: [], measures });
    expect(t3PageLine({ id: "x", label: "c", kind: "composer" }, { viewer: { state: "x" }, servers: [] }, measures)).toContain('"viewer":null');
    expect(t3PageLine(viewer!, null, null)).toBeNull();
  });

  it("is wired in the helper as the others: the fixed script in the isolated world, the measures from this helper's stream", () => {
    const source = readFileSync(new URL("./shell-host.ts", import.meta.url), "utf8");
    const branch = source.split('m?.type === "check.t3-page"')[1]!.split("return true;")[0]!;
    expect(branch).toContain("t3PageOn(isShielded())");
    expect(branch).toContain("executeJavaScriptInIsolatedWorld(WORLD, [{ code: T3_PAGE }])");
    expect(branch).toContain("this.browserViewers?.measures(request.id)");
  });
});
