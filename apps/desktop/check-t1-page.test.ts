import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { T1_PAGE, t1PageLine, t1PageOn, t1PageRequest } from "./check-t1-page";

/**
 * The window scenes' look at the pages of a chat of another Computer of delivery 1
 * (check-t1-page.ts), run as the helper runs it: a fixed script in a world of its own, here on a
 * small page of boxes that knows the few selectors the script asks.
 */
type Box = [x: number, y: number, w: number, h: number];
class El {
  parent: El | null = null;
  disabled = false;
  constructor(
    public tag: string,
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
  querySelectorAll(selector: string): El[] {
    if (selector.startsWith(":scope > ")) return this.children.filter((c) => matches(c, selector.slice(9)));
    return this.all().filter((el) => matches(el, selector));
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
/** `tag[attr]` or `tag[attr='value']`, the value with its `\'` escapes: the only selectors the script asks. */
const asked: string[] = [];
function matches(el: El, selector: string) {
  asked.push(selector);
  const m = /^(\w+)?\[([\w-]+)(?:='((?:\\'|[^'])*)')?\]$/.exec(selector);
  if (!m) throw new Error(`a selector the script should not ask: ${selector}`);
  if (m[1] && el.tag !== m[1]) return false;
  if (!el.hasAttribute(m[2]!)) return false;
  return m[3] === undefined || el.getAttribute(m[2]!) === m[3].replace(/\\'/g, "'");
}
const inside = (el: El, x: number, y: number) => {
  const [ex, ey, w, h] = el.rect;
  return w > 0 && h > 0 && x >= ex && x <= ex + w && y >= ey && y <= ey + h;
};
function world(root: El, cover: El | null = null, body?: { dataset: Record<string, string> }) {
  const document = {
    body,
    querySelector: (s: string) => root.querySelector(s),
    querySelectorAll: (s: string) => root.querySelectorAll(s),
    // The page's hit test: a cover above all, then the deepest box under the point.
    elementFromPoint: (x: number, y: number) => {
      if (cover && inside(cover, x, y)) return cover;
      return [...root.all()].reverse().find((el) => inside(el, x, y)) ?? null;
    },
    addEventListener: () => {
      throw new Error("the observation installs nothing in the page");
    },
  };
  const context = createContext({ document, innerWidth: 600, innerHeight: 800 });
  return () => runInContext(T1_PAGE, context) as Record<string, any>;
}

/** The Subagenti page of a chat of another Computer, its list shown. */
function agentsPage(lane?: El) {
  const subagent = new El("button", { "data-row-id": "e1", "data-row-nature": "subagent", "data-row-state": "running", "data-row-open": "" }, [0, 0, 400, 50]);
  const processRow = new El("div", { "data-row-id": "e2", "data-row-nature": "process", "data-row-state": "running" }, [0, 60, 400, 50]);
  const stop = new El("button", { "data-row-stop": "" }, [360, 130, 24, 24]);
  const said = new El("span", { "data-row-said": "refused" }, [200, 130, 150, 24]);
  const chatRow = new El("div", { "data-row-id": "c1", "data-row-nature": "chat", "data-row-state": "approval", "data-row-at-work": "" }, [0, 120, 400, 50], [
    new El("button", { "data-row-open": "" }, [0, 120, 340, 50]),
    new El("span", {}, [190, 125, 200, 40], [said, stop]),
  ]);
  const nested = new El("button", { "data-row-id": "c1@e9", "data-row-nature": "subagent", "data-row-state": "completed", "data-row-open": "" }, [20, 180, 380, 40]);
  // «Per te»: the chat's «Apri», marked as that chat's row too (OrchestraRows.tsx `ForYou`).
  const ask = new El("button", { "data-ask-id": "c1", "data-row-id": "c1", "data-row-nature": "chat", "data-row-state": "approval" }, [0, 240, 400, 40]);
  const stale = new El("div", { "data-remote-said": "" }, [0, 300, 400, 20]);
  const body = new El("div", { "data-agents-chat": "m1" }, [0, 0, 600, 800], lane ? [lane] : [subagent, processRow, chatRow, nested, ask]);
  return { root: new El("div", {}, [0, 0, 600, 800], [stale, body]), stop };
}

describe("the observation of the Subagenti page of a chat of another Computer", () => {
  it("says its rows in order: id, nature, state, «Per te», the points of open, «Apri» and stop, and what a stop came to", () => {
    const { root } = agentsPage();
    expect(world(root)()).toEqual({
      stale: true,
      rows: [
        { id: "e1", nature: "subagent", state: "running", forYou: false, open: [200, 25], ask: null, stop: null, said: null },
        // A process of another Computer is read, not opened.
        { id: "e2", nature: "process", state: "running", forYou: false, open: null, ask: null, stop: null, said: null },
        { id: "c1", nature: "chat", state: "approval", forYou: true, open: [170, 145], ask: [200, 260], stop: [372, 142], said: "refused" },
        // A subagent of a started chat: its lane, `<chat>@<execution>`.
        { id: "c1@e9", nature: "subagent", state: "completed", forYou: false, open: [210, 200], ask: null, stop: null, said: null },
      ],
      lane: null,
      cards: [],
    });
  });

  it("a chat drawn only under «Per te» (TabNode moves it there) is a row, once, with its «Apri»; none drawn in the tree is invented", () => {
    const asking = new El("button", { "data-ask-id": "c2", "data-row-id": "c2", "data-row-nature": "chat", "data-row-state": "approval" }, [0, 0, 400, 40]);
    const working = new El("div", { "data-row-id": "c3", "data-row-nature": "chat", "data-row-state": "running", "data-row-at-work": "" }, [0, 50, 400, 50], [
      new El("button", { "data-row-open": "" }, [0, 50, 340, 50]),
    ]);
    const body = new El("div", { "data-agents-chat": "m1" }, [0, 0, 600, 800], [asking, working]);
    expect(world(new El("div", {}, [0, 0, 600, 800], [body]))().rows).toEqual([
      { id: "c2", nature: "chat", state: "approval", forYou: true, open: null, ask: [200, 20], stop: null, said: null },
      { id: "c3", nature: "chat", state: "running", forYou: false, open: [170, 75], ask: null, stop: null, said: null },
    ]);
  });

  it("a control a click would not reach has no point: covered, or disabled", () => {
    const { root, stop } = agentsPage();
    stop.disabled = true;
    const seen = world(root, new El("div", {}, [0, 0, 600, 55]))();
    expect(seen.rows[0].open).toBeNull();
    expect(seen.rows[2].stop).toBeNull();
  });

  it("with a lane open: its id, and the points of back and stop", () => {
    const lane = new El("div", { "data-lane": "c1@e9" }, [0, 0, 600, 800], [
      new El("button", { "aria-label": "Torna all'elenco" }, [10, 10, 30, 30]),
      new El("span", { "data-row-said": "unavailable" }, [300, 10, 200, 30]),
      new El("button", { "data-row-stop": "" }, [560, 10, 26, 26]),
    ]);
    const seen = world(agentsPage(lane).root)();
    expect(seen.lane).toEqual({ id: "c1@e9", back: [25, 25], stop: [573, 23], said: "unavailable" });
    expect(seen.rows).toEqual([]);
  });

  it("of the views the page keeps mounted, only the one in sight: a lane kept out of sight is not the lane shown, the list kept under a lane gives no rows", () => {
    const row = (id: string) => new El("button", { "data-row-id": id, "data-row-nature": "subagent", "data-row-state": "running", "data-row-open": "" }, [0, 0, 400, 50]);
    const lane = (id: string) => new El("div", { "data-lane": id }, [0, 0, 600, 800], [
      new El("button", { "aria-label": "Torna all'elenco" }, [10, 10, 30, 30]),
      new El("button", { "data-row-stop": "" }, [560, 10, 26, 26]),
    ]);
    const box = (shown: boolean, child: El) => new El("div", shown ? {} : { hidden: "" }, [0, 0, 600, 800], [child]);
    const page = (front: "list" | "e1" | "e2") =>
      new El("div", {}, [0, 0, 600, 800], [
        new El("div", { "data-agents-chat": "m1" }, [0, 0, 600, 800], [
          box(front === "list", new El("div", {}, [0, 0, 600, 800], [row("e1"), row("e2")])),
          box(front === "e1", lane("e1")),
          box(front === "e2", lane("e2")),
        ]),
      ]);
    // The second of two lanes kept is the one in sight: the first in the page is not taken for it.
    const second = world(page("e2"))();
    expect(second.lane).toEqual({ id: "e2", back: [25, 25], stop: [573, 23], said: null });
    expect(second.rows).toEqual([]);
    expect(world(page("e1"))().lane.id).toBe("e1");
    // The list in sight: its rows, and no lane though two are kept.
    const list = world(page("list"))();
    expect(list.lane).toBeNull();
    expect(list.rows.map((r: { id: string }) => r.id)).toEqual(["e1", "e2"]);
  });

  it("is a fixed read: nothing evaluated, listened to, clicked, fetched or sent", () => {
    for (const word of ["eval", "Function", "addEventListener", "dispatchEvent", ".click", "fetch", "XMLHttpRequest", "postMessage", "cadregaDesktop", "localStorage", "textContent", "innerText", "${"])
      expect(T1_PAGE, word).not.toContain(word);
  });
});

describe("the observation of the Riepilogo card (the popover, or inside the composer page)", () => {
  it("says the card's chat, its sections, who works, finished and waits, and its «Subagenti» row's numbers and point", () => {
    const orchestra = new El("div", { "data-group": "orchestra" }, [0, 70, 361, 330], [
      new El("button", { "data-section-head": "", "aria-expanded": "true" }, [0, 70, 200, 30]),
      new El("button", { "data-ask-id": "c3", "data-row-id": "c3", "data-row-nature": "chat", "data-row-state": "approval" }, [0, 100, 361, 40]),
      new El("div", { "data-row-id": "c1", "data-row-nature": "chat", "data-row-state": "running", "data-row-at-work": "" }, [0, 140, 361, 30]),
      new El("div", { "data-row-id": "c3", "data-row-nature": "chat", "data-row-state": "approval", "data-row-at-work": "" }, [0, 170, 361, 30]),
      new El("button", { "data-finished-count": "3" }, [0, 200, 361, 30]),
      new El("button", { "data-row-id": "c2", "data-row-nature": "chat", "data-row-state": "completed", "data-row-finished": "" }, [0, 230, 361, 30]),
    ]);
    const card = new El("aside", { "data-card-chat": "m1" }, [0, 0, 361, 600], [
      new El("div", { "data-group": "project" }, [0, 0, 361, 70]),
      orchestra,
      new El("div", { "data-group": "subagents" }, [0, 400, 361, 60], [
        new El("button", { "data-card-subagents": "", "data-running": "2", "data-finished": "5" }, [0, 420, 361, 40]),
      ]),
      new El("div", { "data-group": "media" }, [0, 460, 361, 60]),
      new El("div", { "data-group": "" }, [0, 520, 361, 60]),
    ]);
    expect(world(new El("div", {}, [0, 0, 600, 800], [card]))()).toEqual({
      stale: false,
      rows: [],
      lane: null,
      cards: [
        {
          chat: "m1",
          sections: ["project", "orchestra", "subagents", "media", "app"],
          working: ["c1", "c3"],
          // Its «N finite» fold drawn (here closed): open or not, and its head's point.
          finished: { count: 3, ids: ["c2"], open: false, point: [180.5, 215] },
          waiting: ["c3"],
          subagents: { running: 2, finished: 5, point: [180.5, 440] },
          orchestra: { open: true, point: [100, 85] },
        },
      ],
    });
  });

  it("the Orchestra section folded at first entry: its head says so and where to press it; its job rows are not drawn", () => {
    const card = new El("aside", { "data-card-chat": "m1" }, [0, 0, 361, 600], [
      new El("div", { "data-group": "orchestra" }, [0, 0, 361, 80], [
        new El("button", { "data-section-head": "", "aria-expanded": "false" }, [0, 0, 200, 30]),
        new El("button", { "data-ask-id": "c3", "data-row-id": "c3", "data-row-nature": "chat", "data-row-state": "approval" }, [0, 30, 361, 40]),
      ]),
      new El("div", { "data-group": "subagents" }, [0, 80, 361, 60]),
    ]);
    const [seen] = world(new El("div", {}, [0, 0, 600, 800], [card]))().cards;
    expect(seen).toMatchObject({ working: [], waiting: ["c3"], finished: { count: 0, ids: [] }, orchestra: { open: false, point: [100, 15] } });
    // A card with no Orchestra section, or no head: none.
    const plain = new El("aside", { "data-card-chat": "m2" }, [0, 0, 361, 600], [new El("div", { "data-group": "project" }, [0, 0, 361, 60])]);
    expect(world(new El("div", {}, [0, 0, 600, 800], [plain]))().cards[0].orchestra).toBeNull();
  });

  it("asks only the selectors it is made of; the back control by its fixed label", () => {
    asked.length = 0;
    world(agentsPage().root)();
    expect(new Set(asked)).toEqual(
      new Set(["[data-agents-chat]", "[data-row-id]", "[data-row-open]", "[data-row-stop]", "[data-row-said]", "[data-lane]", "[data-card-chat]", "[data-remote-said]", "[hidden]"]),
    );
  });
});

describe("the helper's answer to check.t1-page", () => {
  const PIN = "K".repeat(43);

  it("only with the shield on and CADREGA_CHECK_T1_PAGES=1", () => {
    expect(t1PageOn(true, { CADREGA_CHECK_T1_PAGES: "1" })).toBe(true);
    expect(t1PageOn(false, { CADREGA_CHECK_T1_PAGES: "1" })).toBe(false);
    expect(t1PageOn(true, {})).toBe(false);
  });

  it("for the Subagenti tab, the Riepilogo's popover or the composer page on the wire, and a plain label; nothing else", () => {
    expect(t1PageRequest({ type: "check.t1-page", id: `tab@${PIN}/m1/agents#4`, label: "s1" })).toEqual({ id: `tab@${PIN}/m1/agents#4`, label: "s1", kind: "agents" });
    expect(t1PageRequest({ type: "check.t1-page", id: `activity@${PIN}/m1#2`, label: "s1" })?.kind).toBe("activity");
    expect(t1PageRequest({ type: "check.t1-page", id: `composer@${PIN}#7`, label: "s1" })?.kind).toBe("composer");
    for (const bad of [
      { type: "check.t1-page", id: `tab@${PIN}/m1/agents`, label: "s1" },
      { type: "check.t1-page", id: `tab@${PIN}/m1/media#4`, label: "s1" },
      { type: "check.t1-page", id: `composer@${PIN}`, label: "s1" },
      { type: "check.t1-page", id: "composer@short#7", label: "s1" },
      { type: "check.t1-page", id: `tab@${PIN}/m1/chat/c1#4`, label: "s1" },
      { type: "check.t1-page", id: `activity@${PIN}/m1#2`, label: "two words" },
      { type: "check.p4-media", id: `activity@${PIN}/m1#2`, label: "s1" },
      null,
    ])
      expect(t1PageRequest(bad), JSON.stringify(bad)).toBeNull();
  });

  it("one line: «t1.page », the fields in their order, rows and lane only from the Subagenti page", () => {
    const seen = { cards: [{ chat: "m1" }], lane: { id: "e1" }, rows: [{ id: "e1" }], stale: true, extra: 1 };
    const agents = t1PageLine({ id: `tab@${PIN}/m1/agents#4`, label: "s1", kind: "agents" }, seen)!;
    expect(agents.startsWith("t1.page ")).toBe(true);
    expect(agents.endsWith("\n")).toBe(true);
    const said = JSON.parse(agents.slice("t1.page ".length));
    expect(Object.keys(said)).toEqual(["label", "page", "kind", "stale", "rows", "lane", "cards"]);
    expect(said).toMatchObject({ kind: "agents", stale: true, rows: [{ id: "e1" }], lane: { id: "e1" } });
    const card = JSON.parse(t1PageLine({ id: `composer@${PIN}#7`, label: "s1", kind: "composer" }, seen)!.slice(8));
    expect(card).toMatchObject({ kind: "composer", rows: [], lane: null, cards: [{ chat: "m1" }] });
    for (const bad of [null, "x", { rows: [] }, { cards: [] }]) expect(t1PageLine({ id: "x", label: "s1", kind: "agents" }, bad)).toBeNull();
  });

  it("the helper answers it among the checks, behind that gate, with one write", () => {
    const source = readFileSync(new URL("./shell-host.ts", import.meta.url), "utf8");
    expect(source).toContain('if (process.env.CADREGA_SHELL_CHECK === "1" && this.check(value)) return;');
    const check = source.slice(source.indexOf("  private check(value: unknown) {"));
    const branch = check.slice(check.indexOf('if (m?.type === "check.t1-page" && t1PageOn(isShielded())) {'), check.indexOf('if (m?.type === "check.p4-media"'));
    expect(branch.length).toBeGreaterThan(0);
    expect(branch).toContain("executeJavaScriptInIsolatedWorld(WORLD, [{ code: T1_PAGE }])");
    expect(branch.match(/process\.stderr\.write\(/g)).toHaveLength(1);
  });
});

// The arming rule (renderer surfaces/arming.ts): on a page of another Computer (`data-arming` on the
// body) a stop's point is given only while its row (its anchor) is armed; null before, as a press then
// would be refused. A stop refused that way says `moved` like the other keys. Opening is not gated.
describe("the arming rule on the observation", () => {
  const page = (armed: boolean) => {
    const stop = new El("button", { "data-row-stop": "", "data-arm-control": "" }, [360, 10, 24, 24]);
    const said = new El("span", { "data-row-said": "moved" }, [200, 10, 150, 24]);
    const row = new El("div", { "data-row-id": "c1", "data-row-nature": "chat", "data-row-state": "running", "data-row-at-work": "", "data-arm": "job:c1:{}", ...(armed ? { "data-armed": "" } : {}) }, [0, 0, 400, 50], [
      new El("button", { "data-row-open": "" }, [0, 0, 340, 50]),
      new El("span", {}, [190, 5, 200, 40], [said, stop]),
    ]);
    return new El("div", {}, [0, 0, 600, 800], [new El("div", { "data-agents-chat": "m1" }, [0, 0, 600, 800], [row])]);
  };
  it("a row's stop has no point until its row is armed; its open and its said are as ever", () => {
    const gated = { dataset: { arming: "1" } };
    expect(world(page(false), null, gated)().rows[0]).toMatchObject({ id: "c1", open: [170, 25], stop: null, said: "moved" });
    expect(world(page(true), null, gated)().rows[0]).toMatchObject({ stop: [372, 22] });
    // This Mac's pages: no gate, the point as before.
    expect(world(page(false), null, { dataset: {} })().rows[0]).toMatchObject({ stop: [372, 22] });
  });
  it("a lane's stop has no point until its lane is armed", () => {
    const lane = (armed: boolean) =>
      new El("div", { "data-agents-chat": "m1" }, [0, 0, 600, 800], [
        new El("div", { "data-lane": "c1@e9", "data-arm": "lane:c1:e9:a1", ...(armed ? { "data-armed": "" } : {}) }, [0, 0, 600, 800], [
          new El("button", { "aria-label": "Torna all'elenco" }, [10, 10, 30, 30]),
          new El("button", { "data-row-stop": "", "data-arm-control": "" }, [560, 10, 26, 26]),
        ]),
      ]);
    const gated = { dataset: { arming: "1" } };
    expect(world(new El("div", {}, [0, 0, 600, 800], [lane(false)]), null, gated)().lane).toMatchObject({ back: [25, 25], stop: null });
    expect(world(new El("div", {}, [0, 0, 600, 800], [lane(true)]), null, gated)().lane).toMatchObject({ stop: [573, 23] });
  });
  it("a card's «N finite» fold opened: open, and its head's point; a card with no such fold: both null", () => {
    const card = (fold: boolean) =>
      new El("aside", { "data-card-chat": "m1" }, [0, 0, 361, 600], [
        new El("div", { "data-group": "orchestra" }, [0, 0, 361, 200], fold ? [new El("button", { "data-finished-count": "2", "aria-expanded": "true" }, [0, 100, 361, 30])] : []),
      ]);
    expect(world(new El("div", {}, [0, 0, 600, 800], [card(true)]))().cards[0].finished).toEqual({ count: 2, ids: [], open: true, point: [180.5, 115] });
    expect(world(new El("div", {}, [0, 0, 600, 800], [card(false)]))().cards[0].finished).toEqual({ count: 0, ids: [], open: null, point: null });
  });
});
