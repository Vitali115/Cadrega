import { createContext, runInContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { P3_PAGE } from "./check-p3-page";

it("observes the primary field and the actual permission button of the front chat in the isolated world", () => {
  const field = { dataset:{ fieldChat:"a" }, value:"abc", getClientRects:() => [{}], selectionStart:2, selectionEnd:3 };
  const card = { contains:(el:unknown) => el === card || el === button };
  const button = { disabled:false, closest:() => card, getBoundingClientRect:() => ({ x:20, y:30, width:60, height:20 }) };
  const a = { dataset:{ composerChat:"a", slot:"front" }, inert:false,
    querySelectorAll:() => [{...field, dataset:{fieldChat:"editor"}},field], querySelector:(q:string) => q.includes("permission") ? button : null };
  const b = { ...a, dataset:{ composerChat:"b", slot:"none" }, inert:true };
  const doc = { body:{dataset:{composerFront:"a",composerHidden:""}}, activeElement:field as unknown,
    addEventListener:vi.fn(), querySelectorAll:() => [b,a] };
  const world = createContext({document:doc});
  const read = () => runInContext(P3_PAGE,world);
  expect(read()).toMatchObject({chat:"a",shown:true,focused:true,length:3,hash:440920331,selection:[2,3],button:[50,40],clicks:0});
  expect(read().cardFocused).toBe(false);
  for (const control of [card,button]) {
    doc.activeElement = control;
    expect(read()).toMatchObject({focused:false,cardFocused:true});
  }
  const click = doc.addEventListener.mock.calls[0]![1];
  const event = (trusted: boolean, box: typeof a) => ({isTrusted:trusted,target:{closest:() => ({closest:() => box})}});
  click(event(false,a));
  click(event(true,b));
  expect(read().clicks).toBe(0);
  click(event(true,a));
  expect(read().clicks).toBe(1);
  doc.body.dataset.composerFront = "b";
  expect(read()).toMatchObject({chat:"b",shown:false,focused:false,length:null,button:null,clicks:1});
  const down = doc.addEventListener.mock.calls.find(([kind]) => kind === "mousedown")![1];
  const up = doc.addEventListener.mock.calls.find(([kind]) => kind === "mouseup")![1];
  down({isTrusted:true,button:0,target:{closest:() => a}});
  up({isTrusted:true,button:0,target:null});
  doc.body.dataset.composerFront = "a";
  expect(read().press).toEqual({down:1,up:1});
  expect(doc.addEventListener).toHaveBeenCalledTimes(3);
});

it("observes the held attempt's row, the alert line, the round button and the «Lavora in» points by digest and point only", () => {
  const fnv = (value: string) => {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
    return hash >>> 0;
  };
  const said = (value: string) => ({ length: value.length, hash: fnv(value) });
  const rect = (x: number) => ({ getBoundingClientRect: () => ({ x, y: 10, width: 20, height: 10 }) });
  const button = (action: string, x: number, disabled = false) => ({ ...rect(x), disabled, dataset: { attemptAction: action } });
  const row = {
    dataset: { attemptState: "unknown" },
    querySelector: (q: string) => ({ textContent: q.includes("where") ? "Nuova chat su Studio · orto" : q.includes("text") ? "  primo   messaggio " : "Non si sa se Studio l'ha ricevuto." }),
    querySelectorAll: () => [button("verify", 0), button("new", 40, true), button("forget", 80)],
  };
  const banner = { textContent: "Una riga" };
  const round = { ...rect(200), disabled: false, getAttribute: () => "Ferma le chat avviate" };
  const chips = [rect(0), rect(100)];
  const bar = { querySelectorAll: () => chips };
  const field = { dataset: { fieldChat: "new" }, value: "", getClientRects: () => [{}], selectionStart: 0, selectionEnd: 0 };
  const box = {
    dataset: { composerChat: "new", slot: "front" },
    inert: false,
    querySelectorAll: () => [field],
    querySelector: (q: string) => (q === ".composer-attempt" ? row : q.includes("error-banner") ? banner : q === "button.submit-button" ? round : q === ".cb-bar" ? bar : null),
  };
  const items = [{ ...rect(300), textContent: "Questo Mac", dataset: { whereComputer: "here" } }, { ...rect(300), textContent: " Studio ", dataset: { whereComputer: "S".repeat(43) } }, { ...rect(300), textContent: "Cloud" }];
  const doc = { body: { dataset: { composerFront: "new", composerHidden: "" } }, activeElement: field, addEventListener: vi.fn(), querySelectorAll: (q: string) => (q.includes("ctx-where-menu") ? items : [box]) };
  const seen = runInContext(P3_PAGE, createContext({ document: doc }));
  expect(seen.attempt).toEqual({
    state: "unknown",
    where: said("Nuova chat su Studio · orto"),
    text: said("primo messaggio"),
    line: said("Non si sa se Studio l'ha ricevuto."),
    actions: { verify: [10, 15], new: false, forget: [90, 15] },
  });
  expect(seen.alert).toEqual(said("Una riga"));
  expect(seen.round).toEqual({ label: said("Ferma le chat avviate"), at: [210, 15] });
  // Each row by its Computer's key ("here" for this Mac; none for a row of no Computer): scenes find a
  // row by it, never by its words (delivery 2: they say the readiness too).
  expect(seen.where).toEqual({
    chip: [110, 15],
    items: [
      { id: "here", at: [310, 15], ...said("Questo Mac"), off: false },
      { id: "S".repeat(43), at: [310, 15], ...said("Studio"), off: false },
      { id: null, at: [310, 15], ...said("Cloud"), off: false },
    ],
  });
  expect(seen.place, "no place told: none").toBeNull();
  expect(JSON.stringify(seen), "no words, only digests").not.toMatch(/Studio|primo|riga|Ferma/);
});

// Delivery 1: two bands of another Computer's composer page. The fields above are the band with the
// keys; `bands` says each band the person can act in (the parent and the child beside), which has the
// keys, its field's digest, its held row and its card's button; `bandGeneration` the band generation
// the page applied. A switch's second entry (inert) is not among them.
it("observes both bands of a page with a chat beside its parent, and the band generation", () => {
  const area = (chat: string, value: string) => ({ dataset: { fieldChat: chat }, value, getClientRects: () => [{}], selectionStart: 0, selectionEnd: 0, getBoundingClientRect: () => ({ x: 0, y: 0, width: 10, height: 10 }) });
  const parentField = area("p", "madre"), childField = area("c", "figlia");
  const button = { disabled: false, closest: () => null, getBoundingClientRect: () => ({ x: 100, y: 100, width: 20, height: 10 }) };
  const box = (chat: string, field: unknown, card: unknown, slot = "0", inert = false) => ({
    dataset: { composerChat: chat, slot }, inert,
    querySelectorAll: () => [field], querySelector: (q: string) => (q.includes("permission") ? card : null),
  });
  const parent = box("p", parentField, null), child = box("c", childField, button, "1"), arriving = box("x", area("x", ""), null, "1", true);
  const doc = { body: { dataset: { composerFront: "c", composerHidden: "", composerBand: "7" } }, activeElement: childField as unknown, addEventListener: vi.fn(), querySelectorAll: () => [parent, child, arriving] };
  const seen = runInContext(P3_PAGE, createContext({ document: doc }));
  expect(seen).toMatchObject({ chat: "c", focused: true, length: 6, button: [110, 105], bandGeneration: 7 });
  expect(seen.bands.map((b: { chat: string; keys: boolean; focused: boolean; length: number; button: unknown }) => [b.chat, b.keys, b.focused, b.length, b.button])).toEqual([
    ["p", false, false, 5, null],
    ["c", true, true, 6, [110, 105]],
  ]);
});

// The flat fields are the chat IN FRONT of the page (the parent), whoever has the keys, as every scene
// reads them: the keys in the child beside, or at the shell's root (Media chosen: no band has them).
// The band with the keys is said beside (`keyboard`, null for none).
it("reads the chat in front whoever has the keys: in the child beside, or none (Media chosen)", () => {
  const area = (chat: string, value: string) => ({ dataset: { fieldChat: chat }, value, getClientRects: () => [{}], selectionStart: 0, selectionEnd: 0, getBoundingClientRect: () => ({ x: 0, y: 0, width: 10, height: 10 }) });
  const parentField = area("p", "bozza di Studio"), childField = area("c", "figlia");
  const box = (chat: string, field: unknown, slot: string) => ({ dataset: { composerChat: chat, slot }, inert: false, querySelectorAll: () => [field], querySelector: () => null });
  const dataset: Record<string, string> = { composerInFront: "p", composerFront: "c", composerHidden: "", composerBand: "4" };
  const doc = { body: { dataset }, activeElement: childField as unknown, addEventListener: vi.fn(), querySelectorAll: () => [box("p", parentField, "0"), box("c", childField, "1")] };
  const read = () => runInContext(P3_PAGE, createContext({ document: doc }));
  expect(read()).toMatchObject({ chat: "p", shown: true, focused: false, length: 15, keyboard: "c", bandGeneration: 4 });
  expect(read().bands.map((b: { chat: string; keys: boolean }) => [b.chat, b.keys])).toEqual([["p", false], ["c", true]]);
  // The keys at the shell's root: no band has them; the chat in front is read all the same.
  dataset.composerFront = "";
  doc.activeElement = null;
  expect(read()).toMatchObject({ chat: "p", shown: true, length: 15, keyboard: null });
  expect(read().bands.map((b: { keys: boolean }) => b.keys)).toEqual([false, false]);
  // The first read of the page's models (models.ts `readState`, ComposerSurface.tsx): a scene waits for «read».
  expect(read().models).toBeNull();
  for (const state of ["reading", "failed", "read"]) {
    dataset.models = state;
    expect(read().models).toBe(state);
  }
});

// The arming rule (renderer surfaces/arming.ts): on a page of another Computer (`data-arming`) the
// point of a consequential control (the card's button, the recovery row's «Verifica e completa», the
// round button) is given only while its anchor is armed; null before. `moved` counts a band's refused
// presses. This Mac's pages: as before.
it("a consequential control's point only while its anchor is armed; `moved` on the band", () => {
  const field = { dataset: { fieldChat: "c" }, value: "", getClientRects: () => [{}], selectionStart: 0, selectionEnd: 0, getBoundingClientRect: () => ({ x: 0, y: 0, width: 10, height: 10 }) };
  const attrs = (map: Record<string, string>) => ({ getAttribute: (n: string) => map[n] ?? null, hasAttribute: (n: string) => n in map });
  const band = { dataset: { composerChat: "c", slot: "1" }, inert: false, ...attrs({ "data-arm": "band:c", "data-arm-moved": "2" }) } as Record<string, unknown>;
  const card = { ...attrs({ "data-arm": "card:c:r1", "data-arm-control": "" }), contains: () => false } as Record<string, unknown>;
  const rect = (x: number) => ({ getBoundingClientRect: () => ({ x, y: 10, width: 20, height: 10 }) });
  // `closest` as the DOM answers it: the button's card for the card's marks, the band above.
  const button = { ...rect(100), disabled: false, closest: (q: string) => (q.includes("permission-card") || q.includes("data-arm") ? card : null) };
  const round = { ...rect(200), disabled: false, getAttribute: () => "Invia", closest: (q: string) => (q === "[data-arm-control]" ? {} : q === "[data-arm]" ? band : null) };
  band.querySelectorAll = () => [field];
  band.querySelector = (q: string) => (q.includes("permission") ? button : q === "button.submit-button" ? round : null);
  const dataset: Record<string, string> = { composerInFront: "c", composerFront: "c", composerHidden: "", arming: "1" };
  const doc = { body: { dataset }, activeElement: field as unknown, addEventListener: vi.fn(), querySelectorAll: () => [band] };
  const read = () => runInContext(P3_PAGE, createContext({ document: doc }));
  expect(read()).toMatchObject({ chat: "c", button: null, round: { at: null }, moved: 2 });
  expect(read().bands[0]).toMatchObject({ chat: "c", button: null, moved: 2 });
  (card as { hasAttribute: (n: string) => boolean }).hasAttribute = (n: string) => n === "data-arm" || n === "data-arm-control" || n === "data-armed";
  (band as { hasAttribute: (n: string) => boolean }).hasAttribute = (n: string) => ["data-arm", "data-arm-moved", "data-armed"].includes(n);
  expect(read()).toMatchObject({ button: [110, 15], round: { at: [210, 15] } });
  // This Mac's pages: no gate.
  delete dataset.arming;
  (card as { hasAttribute: (n: string) => boolean }).hasAttribute = () => false;
  expect(read()).toMatchObject({ button: [110, 15] });
});

/**
 * A small stand-in of the DOM for the readers: elements with attributes, a box, text, and the
 * selectors the readers use (a tag, classes, `[attr]`, `[attr="v"]`, `[attr^="v"]`, descendants,
 * `:scope > `). Enough to read a launcher page as the window shows it, no more.
 */
class El {
  parent: El | null = null;
  children: El[] = [];
  disabled = false;
  inert = false;
  value = "";
  selectionStart = 0;
  selectionEnd = 0;
  constructor(
    readonly tagName: string,
    readonly attrs: Record<string, string> = {},
    readonly rect = { x: 0, y: 0, width: 0, height: 0 },
    readonly textContent = "",
  ) {}
  add(...kids: El[]) {
    for (const kid of kids) (kid.parent = this), this.children.push(kid);
    return this;
  }
  get parentElement() {
    return this.parent;
  }
  contains(other: El | null): boolean {
    for (let e = other; e; e = e.parent) if (e === this) return true;
    return false;
  }
  get dataset() {
    const d: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.attrs)) if (k.startsWith("data-")) d[k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
    return d;
  }
  getAttribute(n: string) {
    return n in this.attrs ? this.attrs[n]! : null;
  }
  hasAttribute(n: string) {
    return n in this.attrs;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  getClientRects() {
    return [{}];
  }
  private one(compound: string) {
    const m = /^([a-z]+)?(.*)$/.exec(compound)!;
    if (m[1] && m[1] !== this.tagName) return false;
    for (const [, cls, attr, op, val] of m[2]!.matchAll(/\.([\w-]+)|\[([\w-]+)(?:(\^?=)"([^"]*)")?\]/g)) {
      if (cls && !(this.attrs.class ?? "").split(" ").includes(cls)) return false;
      if (attr) {
        const v = this.getAttribute(attr);
        if (v === null || (op === "=" && v !== val) || (op === "^=" && !v.startsWith(val!))) return false;
      }
    }
    return true;
  }
  matches(selector: string): boolean {
    const parts = selector.trim().split(/\s+/);
    if (!this.one(parts.pop()!)) return false;
    let at = this.parent;
    for (const part of parts.reverse()) {
      while (at && !at.one(part)) at = at.parent;
      if (!at) return false;
      at = at.parent;
    }
    return true;
  }
  closest(selector: string) {
    for (let e: El | null = this; e; e = e.parent) if (e.matches(selector)) return e;
    return null;
  }
  querySelectorAll(selector: string): El[] {
    if (selector.startsWith(":scope > ")) return this.children.filter((c) => c.matches(selector.slice(9)));
    const out: El[] = [];
    const walk = (e: El) => e.children.forEach((c) => (c.matches(selector) && out.push(c), walk(c)));
    walk(this);
    return out;
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
const at = (x: number, y = 10) => ({ x, y, width: 20, height: 10 });

// Delivery 2: the new chat's place the shell tells (renderer launcherPlace.ts). The chip by ids (the
// draft, the Computer's key, the folder's path, the visit, a request waiting), its line, its list's
// rows as paths, the folder browser by paths (its roots, rows, path line, «Nuova cartella», «Scegli»),
// and each consequential point (a row of the list, «Scegli», «Crea e scegli») only while armed.
it("reads the place the shell tells and the folder browser by ids and paths, consequential points only while armed", () => {
  const MINI = "M".repeat(43);
  const root = new El("html");
  const field = new El("textarea", { class: "composer-input", "data-field-chat": "new" }, at(0));
  const chip = new El("button", { class: "cb-chip", "data-place-chip": "new", "data-place-computer": MINI, "data-place-folder": "/Users/mini/cadrega", "data-place-visit": "7", "data-place-asking": "" }, at(10));
  const machine = new El("button", { class: "cb-chip" }, at(120));
  const line = new El("p", { "data-place-line": "refused" }, at(0, 60), "«Mac mini» non permette questa cartella.");
  const box = new El("div", { "data-composer-chat": "new", "data-slot": "0" }).add(new El("div", { class: "cb-bar" }).add(chip, machine), field, line);
  // The chip's list (a menu in the page's layer).
  const related = new El("button", { role: "menuitem", "data-place-row": "/Users/mini/w/cadrega", "data-related": "", "data-arm": "place:/Users/mini/w/cadrega", "data-arm-control": "" }, at(30, 100));
  const pinned = new El("button", { role: "menuitem", "data-place-row": "/Users/mini/orto", "data-pinned": "", "data-arm": "place:/Users/mini/orto", "data-arm-control": "" }, at(30, 120));
  const browse = new El("button", { role: "menuitem", "data-place-browse": "" }, at(30, 140));
  const list = new El("div", { role: "menu" }).add(new El("div", { "data-place-list": "new" }).add(related, pinned), browse);
  // The folder browser, inside a root.
  const crumbTop = new El("button", { class: "folder-crumb", "data-folder-up": "" }, at(200, 200));
  const crumbRoot = new El("button", { class: "folder-crumb", "data-folder-up": "/Users/mini/Lavoro" }, at(240, 200));
  const up = new El("button", { role: "menuitem", "data-folder-up": "/Users/mini/Lavoro" }, at(200, 220));
  const row = new El("button", { role: "menuitem", "data-folder-row": "/Users/mini/Lavoro/a/x" }, at(200, 240));
  const actions = new El("div", { "data-arm": "folder:/Users/mini/Lavoro/a" });
  const make = new El("button", { role: "menuitem", "data-folder-new": "/Users/mini/Lavoro/a" }, at(200, 260));
  const choose = new El("button", { role: "menuitem", "data-folder-choose": "/Users/mini/Lavoro/a", "data-arm-control": "" }, at(200, 280));
  actions.add(make, choose);
  const browser = new El("div", { "data-folder-browser": "", "data-path": "/Users/mini/Lavoro/a", "data-root": "/Users/mini/Lavoro", "data-parent": "/Users/mini/Lavoro", "data-cut": "1" }).add(
    new El("div", { class: "folder-path" }).add(crumbTop, crumbRoot),
    up,
    row,
    new El("div", { class: "folder-line" }, at(0), "Fuori dalle cartelle permesse."),
    actions,
    new El("div", { class: "folder-foot" }, at(0), "Su Mac mini: Impostazioni › Computer"),
  );
  root.add(box, list, browser);
  const dataset: Record<string, string> = { composerInFront: "new", composerFront: "new", composerHidden: "", arming: "1" };
  const doc = { body: { dataset }, activeElement: row as unknown, addEventListener: vi.fn(), querySelectorAll: (q: string) => root.querySelectorAll(q), querySelector: (q: string) => root.querySelector(q) };
  const read = () => runInContext(P3_PAGE, createContext({ document: doc }));
  const seen = read();
  expect(seen.place).toMatchObject({ draft: "new", computer: MINI, folder: "/Users/mini/cadrega", visit: 7, asking: true, chip: [20, 15] });
  expect(seen.place.line).toMatchObject({ tone: "refused" });
  expect(seen.place.list).toEqual({
    rows: [
      { path: "/Users/mini/w/cadrega", related: true, pinned: false, at: null },
      { path: "/Users/mini/orto", related: false, pinned: true, at: null },
    ],
    browse: { older: false, at: [40, 145] },
  });
  expect(seen.place.browser).toMatchObject({
    path: "/Users/mini/Lavoro/a",
    root: "/Users/mini/Lavoro",
    parent: "/Users/mini/Lavoro",
    cut: true,
    roots: [],
    rows: [{ path: "/Users/mini/Lavoro/a/x", at: [210, 245] }],
    up: { path: "/Users/mini/Lavoro", at: [210, 225] },
    crumbs: [{ path: null, at: [210, 205] }, { path: "/Users/mini/Lavoro", at: [250, 205] }],
    newFolder: [210, 265],
    name: null,
    create: null,
    choose: { path: "/Users/mini/Lavoro/a", at: null },
    focused: "/Users/mini/Lavoro/a/x",
  });
  expect(JSON.stringify(seen), "the lines by digest only").not.toMatch(/permette|Fuori|Impostazioni/);
  // Armed: the consequential points are given.
  for (const anchor of [related, actions]) anchor.attrs["data-armed"] = "";
  const armed = read();
  expect(armed.place.list.rows.map((r: { at: unknown }) => r.at)).toEqual([[40, 105], null]);
  expect(armed.place.browser.choose).toEqual({ path: "/Users/mini/Lavoro/a", at: [210, 285] });
  // The name asked in place, and «Crea e scegli» under its own anchor.
  const name = new El("input", {}, at(200, 300));
  name.value = "nuova";
  const create = new El("button", { role: "menuitem", "data-folder-create": "/Users/mini/Lavoro/a", "data-arm-control": "" }, at(200, 320));
  browser.add(new El("div", { class: "folder-create", "data-arm": "create:/Users/mini/Lavoro/a" }).add(name, create));
  doc.activeElement = name;
  expect(read().place.browser).toMatchObject({ name: { focused: true, length: 5 }, create: { path: "/Users/mini/Lavoro/a", at: null } });
  // An older Computer: «Scegli cartella…» says it must be updated, no point.
  browse.attrs["data-place-browse"] = "older";
  browse.disabled = true;
  expect(read().place.list.browse).toEqual({ older: true, at: null });
  // This Mac's pages (no gate): every point given.
  delete dataset.arming;
  expect(read().place.list.rows.map((r: { at: unknown }) => r.at)).toEqual([[40, 105], [40, 125]]);
});

/**
 * The page's own hit test on the stand-in: the last element in document order whose box holds the
 * point and that no clipping ancestor (`data-clip`: overflow other than visible) cuts there.
 */
function hitTest(root: El) {
  const inside = (e: El, x: number, y: number) => {
    const r = e.rect;
    return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
  };
  return (x: number, y: number) => {
    let found: El | null = null;
    const walk = (e: El) =>
      e.children.forEach((c) => {
        let clipped = false;
        for (let p = c.parent; p && p !== root; p = p.parent) if ("data-clip" in p.attrs && !inside(p, x, y)) clipped = true;
        if (!clipped && c.rect.width > 0 && inside(c, x, y)) found = c;
        walk(c);
      });
    walk(root);
    return found;
  };
}

// Delivery 2: a point is the centre of the control's VISIBLE part, taken only if the page's own hit
// test lands on it; a row scrolled out of its list's view (the folder browser's nine roots, the list
// at most 264 points high) gives none, one partly in view the centre of what shows, one covered none.
it("gives a row's point only where it shows and the page's hit test lands on it: out of a scrolled list's view, none", () => {
  const root = new El("html");
  const box = new El("div", { "data-composer-chat": "new", "data-slot": "0" }).add(
    new El("div", { class: "cb-bar" }).add(new El("button", { class: "cb-chip", "data-place-chip": "new", "data-place-computer": "", "data-place-folder": "", "data-place-visit": "1" }, at(10, 20))),
    new El("textarea", { class: "composer-input", "data-field-chat": "new" }, at(0, 600)),
  );
  // The browser's list: 264 points high from y = 100, its rows 33 points each; nine roots.
  const list = new El("div", { class: "fc-menu-list folder-list", "data-clip": "" }, { x: 0, y: 100, width: 300, height: 264 });
  const rows = Array.from({ length: 9 }, (_, i) => new El("button", { role: "menuitem", "data-folder-root": `/r/${i}`, "data-kind": "added" }, { x: 0, y: 100 + 33 * i, width: 300, height: 33 }));
  list.add(...rows);
  // A tenth thing laid over the third row (a tip, another layer): the hit test lands on it.
  const cover = new El("div", { class: "tip" }, { x: 0, y: 166, width: 300, height: 33 });
  const browser = new El("div", { "data-folder-browser": "", "data-path": "", "data-root": "", "data-parent": "" }).add(list);
  root.add(box, browser, cover);
  const doc = {
    body: { dataset: { composerInFront: "new", composerFront: "new", composerHidden: "" } },
    activeElement: null as unknown,
    addEventListener: vi.fn(),
    querySelectorAll: (q: string) => root.querySelectorAll(q),
    querySelector: (q: string) => root.querySelector(q),
    elementFromPoint: hitTest(root),
  };
  const style = (e: El) => ("data-clip" in e.attrs ? { overflowX: "hidden", overflowY: "auto" } : { overflowX: "visible", overflowY: "visible" });
  const read = () => runInContext(P3_PAGE, createContext({ document: doc, getComputedStyle: style, innerWidth: 1000, innerHeight: 800 })).place.browser.roots.map((r: { at: unknown }) => r.at);
  const points = read();
  expect(points[0]).toEqual([150, 116.5]);
  expect(points[2], "covered: the hit test lands on what covers it").toBeNull();
  expect(points[7]).toEqual([150, 347.5]);
  expect(points[8], "below the list's visible part").toBeNull();
  // Scrolled by two rows: the ninth comes into view, the first two leave it.
  rows.forEach((r, i) => ((r.rect as { y: number }).y = 100 + 33 * (i - 2)));
  (cover.rect as { y: number }).y = 1000;
  const scrolled = read();
  expect(scrolled.slice(0, 2)).toEqual([null, null]);
  expect(scrolled[8]).toEqual([150, 314.5]);
  // Half a row in view: the centre of the half that shows.
  rows.forEach((r, i) => ((r.rect as { y: number }).y = 100 + 33 * i - 16));
  expect(read()[0]).toEqual([150, 108.5]);
});
