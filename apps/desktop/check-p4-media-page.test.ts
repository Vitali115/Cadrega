import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { P4_MEDIA_PAGE, p4MediaLine, p4MediaOn, p4MediaRequest } from "./check-p4-media-page";

/**
 * The window scenes' look at the Media view of another Computer's chat (check-p4-media-page.ts),
 * run as the helper runs it: a fixed script in a world of its own, here on a drawn page of boxes.
 */
type Box = [x: number, y: number, w: number, h: number];
type El = {
  rect: Box;
  attrs: Record<string, string>;
  disabled?: boolean;
  children: El[];
  getBoundingClientRect(): { x: number; y: number; width: number; height: number };
  getAttribute(name: string): string | null;
  contains(other: unknown): boolean;
  querySelector(q: string): El | null;
  querySelectorAll(q: string): El[];
};
function el(rect: Box, attrs: Record<string, string> = {}, children: El[] = [], disabled = false): El {
  const self: El = {
    rect, attrs, children, disabled,
    getBoundingClientRect: () => ({ x: self.rect[0], y: self.rect[1], width: self.rect[2], height: self.rect[3] }),
    getAttribute: (name) => self.attrs[name] ?? null,
    contains: (other) => other === self || self.children.some((c) => c.contains(other)),
    querySelector: (q) => (q === "img[data-media-id]" ? self.children.find((c) => "data-media-id" in c.attrs) ?? null : null),
    querySelectorAll: () => [],
  };
  return self;
}
const inside = (e: El, x: number, y: number) => {
  const [ex, ey, w, h] = e.rect;
  return w > 0 && h > 0 && x >= ex && x <= ex + w && y >= ey && y <= ey + h;
};

/** A page 400×400: the filter bar on top, the grid's scroller from y 40 to 340, three tiles. */
function page() {
  const filters = [el([0, 0, 50, 30], { "aria-pressed": "true" }), el([60, 0, 50, 30], { "aria-pressed": "false" }), el([120, 0, 50, 30], { "aria-pressed": "false" })];
  const tile = (id: string | null, rect: Box) => el(rect, {}, [el(rect, id ? { "data-media-id": id } : {})]);
  const tiles = [
    tile("m1", [10, 50, 100, 100]), // whole, inside the scroller
    tile("m2", [10, 300, 100, 100]), // its top 40 px inside the scroller
    tile("m3", [10, 500, 100, 100]), // scrolled out
    tile(null, [200, 50, 100, 100]), // no media id
    tile("m4", [300, 50, 0, 0]), // not drawn
  ];
  const scroller = el([0, 40, 400, 300]);
  const body = el([0, 0, 400, 400], { "data-media-chat": "c-studio-1" }, [...filters, scroller, ...tiles]);
  body.querySelector = (q) => (q === ".media-scroll" ? scroller : null);
  body.querySelectorAll = (q) => (q === ".media-bar .media-filter" ? filters : q === ".media-grid .media-shot" ? tiles : []);
  const state = { body: body as El | null, viewer: null as El | null, offline: null as El | null, gone: null as El | null, retry: null as El | null, cover: null as El | null };
  const document = {
    querySelector: (q: string) =>
      q === "[data-media-chat]" ? state.body
      : q === ".iv[role=dialog]" ? state.viewer
      : q === "[data-media-offline]" ? state.offline
      : q === "[data-media-gone]" ? state.gone
      : q === ".media-retry" ? state.retry
      : null,
    // The page's hit test: the enlarged image above all, then whatever covers, then the page's own.
    elementFromPoint: (x: number, y: number) => {
      for (const top of [state.viewer, state.cover]) if (top && inside(top, x, y)) return top;
      const all = [...filters, ...tiles.flatMap((t) => [t.children[0]!, t]), ...(state.retry ? [state.retry] : []), scroller];
      return all.find((e) => inside(e, x, y)) ?? null;
    },
    addEventListener: () => {
      throw new Error("the observation installs nothing in the page");
    },
  };
  const world = createContext({ document, innerWidth: 400, innerHeight: 400 });
  return { filters, tiles, state, read: () => runInContext(P4_MEDIA_PAGE, world) as Record<string, unknown> };
}

describe("the observation of another Computer's Media view, inside its page", () => {
  it("says the body's chat, the three filters with their clickable centres, the visible tiles, no image, online", () => {
    const p = page();
    expect(p.read()).toEqual({
      chat: "c-studio-1",
      filters: [
        { key: "all", pressed: true, point: [25, 15] },
        { key: "mine", pressed: false, point: [85, 15] },
        { key: "agent", pressed: false, point: [145, 15] },
      ],
      // m2 by the centre of its part inside the scroller; m3 scrolled out, the tile with no id and m4 not drawn are not said.
      cells: [
        { id: "m1", point: [60, 100] },
        { id: "m2", point: [60, 320] },
      ],
      viewer: null,
      offline: false,
      gone: false,
      retry: null,
    });
  });

  it("a control that a click would not reach has no point: disabled, covered, or under the enlarged image", () => {
    const p = page();
    p.filters[2]!.disabled = true;
    p.state.cover = el([0, 0, 70, 30]);
    const covered = p.read() as { filters: { point: unknown }[] };
    // «all» covered at its centre; «mine» clear of the cover at its own; «agent» disabled.
    expect(covered.filters.map((f) => f.point)).toEqual([null, [85, 15], null]);
    p.filters[2]!.disabled = false;
    p.state.cover = null;
    p.state.viewer = el([0, 0, 400, 400], { "data-media-id": "m2", "aria-label": "Visualizzatore: due.png" });
    const open = p.read() as { filters: { point: unknown }[]; cells: { id: string; point: unknown }[]; viewer: unknown };
    expect(open.viewer).toBe("m2");
    expect(open.filters.every((f) => f.point === null)).toBe(true);
    expect(open.cells).toEqual([
      { id: "m1", point: null },
      { id: "m2", point: null },
    ]);
  });

  it("the enlarged image by its id, by its name only when it carries none", () => {
    const p = page();
    p.state.viewer = el([0, 0, 400, 400], { "aria-label": "Visualizzatore: due.png" });
    expect(p.read().viewer).toBe("due.png");
  });

  it("no body mounted: no chat, no filters, no tiles; the page saying that Computer did not answer: offline, with «Riprova»", () => {
    const p = page();
    p.state.body = null;
    p.state.offline = el([0, 0, 400, 20]);
    p.state.retry = el([300, 0, 60, 20]);
    expect(p.read()).toEqual({ chat: null, filters: [], cells: [], viewer: null, offline: true, gone: false, retry: [330, 10] });
  });

  it("the page saying the chat is no longer there: gone; «Riprova» covered has no point", () => {
    const p = page();
    p.state.body = null;
    p.state.gone = el([0, 0, 400, 20]);
    p.state.retry = el([300, 0, 60, 20]);
    p.state.cover = el([0, 0, 400, 400]);
    expect(p.read()).toMatchObject({ offline: false, gone: true, retry: null });
  });

  it("a bar that is not the three filters says none", () => {
    const p = page();
    const body = p.state.body!;
    const three = body.querySelectorAll(".media-bar .media-filter");
    body.querySelectorAll = (q) => (q === ".media-bar .media-filter" ? three.slice(0, 2) : q === ".media-grid .media-shot" ? p.tiles : []);
    expect(p.read().filters).toEqual([]);
  });

  it("is a fixed read: nothing evaluated, listened to, clicked, fetched or sent", () => {
    for (const word of ["eval", "Function", "addEventListener", "dispatchEvent", "click", "fetch", "XMLHttpRequest", "postMessage", "cadregaDesktop", "localStorage", "${"])
      expect(P4_MEDIA_PAGE, word).not.toContain(word);
  });
});

describe("the helper's answer to check.p4-media", () => {
  const PIN = "K".repeat(43);
  const id = `tab@${PIN}/c-studio-1/media#3`;

  it("only with the shield on and CADREGA_CHECK_P4_MEDIA=1", () => {
    expect(p4MediaOn(true, { CADREGA_CHECK_P4_MEDIA: "1" })).toBe(true);
    expect(p4MediaOn(false, { CADREGA_CHECK_P4_MEDIA: "1" })).toBe(false);
    expect(p4MediaOn(true, {})).toBe(false);
    expect(p4MediaOn(true, { CADREGA_CHECK_P4_MEDIA: "true" })).toBe(false);
  });

  it("for a Media view's name on the wire and a plain label, nothing else", () => {
    expect(p4MediaRequest({ type: "check.p4-media", id, label: "p4-griglia_1" })).toEqual({ id, label: "p4-griglia_1" });
    for (const bad of [
      { type: "check.p3", id, label: "x" },
      { type: "check.p4-media", id: `tab@${PIN}/c-studio-1/media`, label: "x" }, // no generation: not a name on the wire
      { type: "check.p4-media", id: "composer#3", label: "x" },
      { type: "check.p4-media", id: `tab@${PIN}/c-studio-1/files#3`, label: "x" },
      { type: "check.p4-media", id, label: "two words" },
      { type: "check.p4-media", id, label: "x".repeat(81) },
      { type: "check.p4-media", id, label: 1 },
      { type: "check.p4-media", label: "x" },
      null,
    ])
      expect(p4MediaRequest(bad), JSON.stringify(bad)).toBeNull();
  });

  it("one line: «p4.page », then the contract's fields in their order, then its newline", () => {
    const seen = { retry: [330, 10], gone: false, offline: true, viewer: null, cells: [{ id: "m1", point: [60, 100] }], filters: [{ key: "all", pressed: true, point: null }], chat: "c-studio-1", extra: 1 };
    const line = p4MediaLine({ id, label: "s1" }, seen)!;
    expect(line.startsWith("p4.page ")).toBe(true);
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    const said = JSON.parse(line.slice("p4.page ".length));
    expect(Object.keys(said)).toEqual(["label", "page", "chat", "filters", "cells", "viewer", "offline", "gone", "retry"]);
    expect(said).toEqual({ label: "s1", page: id, chat: "c-studio-1", filters: seen.filters, cells: seen.cells, viewer: null, offline: true, gone: false, retry: [330, 10] });
    // What the page did not return as an observation is not said.
    for (const bad of [null, "x", { filters: [] }, { cells: [] }]) expect(p4MediaLine({ id, label: "s1" }, bad)).toBeNull();
  });

  it("the helper answers it among the checks, behind that gate, with one write", () => {
    const source = readFileSync(new URL("./shell-host.ts", import.meta.url), "utf8");
    expect(source).toContain('if (process.env.CADREGA_SHELL_CHECK === "1" && this.check(value)) return;');
    const check = source.slice(source.indexOf("  private check(value: unknown) {"));
    const branch = check.slice(check.indexOf('if (m?.type === "check.p4-media" && p4MediaOn(isShielded())) {'), check.indexOf('if (m?.type === "check.describe"'));
    expect(branch.length).toBeGreaterThan(0);
    expect(branch).toContain("executeJavaScriptInIsolatedWorld(WORLD, [{ code: P4_MEDIA_PAGE }])");
    expect(branch.match(/process\.stderr\.write\(/g)).toHaveLength(1);
    expect(branch).toContain("process.stderr.write(line)");
  });
});
