import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * «Il primo tratto», the canvas's empty page (canvas.html #empty-state, canvas.css, canvasApp.js
 * updateEmpty / layoutEmpty / setDropping and the HAND letters). As canvasData.test.ts does, the
 * editor's real methods are lifted out of canvasApp.js and run on small stand-ins: no DOM here.
 */
const file = "apps/renderer/src/canvas/canvasApp.js";
const source = readFileSync(file, "utf8");
const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
const html = readFileSync("apps/renderer/src/canvas/canvas.html", "utf8");
const css = readFileSync("apps/renderer/src/canvas/canvas.css", "utf8");
const catalog = (locale: string) => JSON.parse(readFileSync(`packages/i18n/locales/${locale}/workspace.json`, "utf8")) as Record<string, string>;

const compile = (text: string, bindings: Record<string, unknown> = {}) =>
  new Function(...Object.keys(bindings), "return " + ts.transpileModule("(" + text + ")", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)(...Object.values(bindings));
function find<T extends ts.Node>(test: (node: ts.Node) => node is T, name: string): T {
  let found: T | undefined;
  const visit = (node: ts.Node) => {
    if (test(node) && (node as unknown as { name?: ts.Node }).name?.getText(parsed) === name) found = node;
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  if (!found) throw new Error(name);
  return found;
}
function method(name: string, bindings: Record<string, unknown> = {}) {
  const m = find(ts.isMethodDeclaration, name);
  return compile(`function(${m.parameters.map((p) => p.getText(parsed)).join(",")}) ${m.body!.getText(parsed)}`, bindings);
}
const fn = (name: string, bindings: Record<string, unknown> = {}) => compile(find(ts.isFunctionDeclaration, name).getText(parsed), bindings);
const variable = (name: string, bindings: Record<string, unknown> = {}) => compile(find(ts.isVariableDeclaration, name).initializer!.getText(parsed), bindings);

const esc = variable("esc");
const own = variable("own");
const handwriting = fn("handwriting", { own, HAND: variable("HAND"), HAND_JITTER: variable("HAND_JITTER") });

type Box = { left: number; top: number; width: number; height: number };
/** An element as these methods touch it: a box, a size, classes, a style, children by selector. */
class Fake {
  hidden = false;
  style: Record<string, string> = {};
  classes = new Set<string>();
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  textContent = "";
  innerHTML = "";
  clicked = 0;
  accept = "";
  kids: Record<string, Fake> = {};
  constructor(public box: Box | null = null, public offsetWidth = 0, public offsetHeight = 0) {}
  classList = {
    add: (c: string) => this.classes.add(c),
    remove: (c: string) => this.classes.delete(c),
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, on?: boolean) => ((on ?? !this.classes.has(c)) ? this.classes.add(c) : this.classes.delete(c)),
  };
  get clientWidth() { return this.box?.width ?? 0; }
  get clientHeight() { return this.box?.height ?? 0; }
  getBoundingClientRect() {
    const b = this.box ?? { left: 0, top: 0, width: 0, height: 0 };
    return { ...b, right: b.left + b.width, bottom: b.top + b.height };
  }
  querySelector(selector: string) { return this.kids[selector] ?? null; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  click() { this.clicked++; }
}

describe("the markup and the styles", () => {
  const empty = html.slice(html.indexOf('<div id="empty-state"'), html.indexOf("</main>"));

  it("has one control, «sfoglia i file», a real button that imports as the menu's Import files does", () => {
    expect(empty.match(/<button\b[^>]*>/g)).toEqual(['<button type="button" class="es-browse" data-action="import-assets">']);
    expect(empty).toContain("Ancora nessuna tavola");
    expect(empty).not.toMatch(/\{\{|data-action="add-board"/);
  });

  it("lets every pointer through but the link's, and loads nothing from the network", () => {
    const rules = css.slice(css.indexOf("/* ── «Il primo tratto»"));
    expect(rules).toMatch(/#empty-state\{[^}]*pointer-events:none/);
    expect(rules.match(/pointer-events:auto/g)).toHaveLength(1);
    expect(rules).toMatch(/\.es-browse\{[^}]*pointer-events:auto/);
    expect(rules).not.toMatch(/url\(|@import|@font-face|https?:/);
    // Neutral: no colour of its own, only the canvas's ink in its background.
    expect(rules).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
    expect(rules).toMatch(/#app\[data-theme=light\] #empty-state\{/);
  });
});

describe("the hand", () => {
  it.each(["it", "en"])("draws both hints in %s with its own letters, no font", (locale) => {
    const words = catalog(locale);
    for (const key of ["canvas.empty.drawHint", "canvas.empty.askHint"]) {
      const svg = handwriting(words[key]) as string | null;
      expect(svg, `${locale} ${key}`).toMatch(/^<svg class="es-writing" width="\d+" height="30"/);
      expect(svg!.match(/<path /g)).toHaveLength([...words[key]].filter((c) => c !== " ").length);
    }
  });

  it("gives up on a letter it lacks, and the hint falls back to a script face", () => {
    expect(handwriting("Zeichnen")).toBeNull();
    const words = new Fake();
    const root = { querySelector: (s: string) => (s === "#empty-state .es-draw .es-words" ? words : null) };
    const localize = fn("localizeStaticDom", { t: (k: string) => (k === "canvas.empty.drawHint" ? "Zeichnen <b>" : k), handwriting, esc });
    localize(root);
    expect(words.attrs["aria-label"]).toBe("Zeichnen <b>");
    expect(words.innerHTML).toBe('<span class="es-script">Zeichnen &lt;b&gt;</span>');
  });

  it.each(["it", "en"])("puts «browse» where the %s sentence puts it", (locale) => {
    const words = catalog(locale);
    const t = (key: string, vars?: Record<string, string>) => words[key].replace(/\{(\w+)\}/g, (all, n) => vars?.[n] ?? all);
    const els: Record<string, Fake> = {};
    const root = { querySelector: (s: string) => (s.startsWith("#empty-state") ? (els[s] ??= new Fake()) : null) };
    fn("localizeStaticDom", { t, handwriting, esc })(root);
    const sentence = els["#empty-state .es-lead"].textContent + els["#empty-state .es-browse"].textContent + els["#empty-state .es-tail"].textContent;
    expect(sentence).toBe(t("canvas.empty.description", { browse: words["canvas.empty.browse"] }));
    expect(els["#empty-state .es-title"].textContent).toBe(locale === "it" ? "Ancora nessuna tavola" : "No boards yet");
    expect(els["#empty-state .es-draw .es-words"].innerHTML).toMatch(/^<svg class="es-writing"/);
    expect(els["#empty-state .es-ask .es-words"].attrs["aria-label"]).toBe(locale === "it" ? "Oppure chiedi all’agente" : "Or ask the agent");
  });
});

describe("«sfoglia i file»", () => {
  it("opens the real file picker for images and pages, as Import files does", () => {
    const input = new Fake();
    const e = { editing: null, closeMenus: vi.fn(), $: (id: string) => (id === "file-input" ? input : null) } as Record<string, unknown>;
    method("action").call(e, "import-assets", { dataset: {} });
    expect(e.closeMenus).toHaveBeenCalled();
    expect(e.importMode).toBe("import-assets");
    expect(input.accept).toBe(".html,.htm,.png,.jpg,.jpeg,.webp,.svg,.gif");
    expect(input.clicked).toBe(1);
  });

  it("keeps Enter and Space for itself: the canvas neither pans nor acts on them", () => {
    const e = { $: () => ({ hidden: true }), space: false, viewport: { classList: { add: vi.fn() } } } as Record<string, any>;
    const keydown = method("keydown");
    const browse = { closest: (s: string) => (s === "#empty-state button" ? {} : null), tagName: "BUTTON" };
    for (const key of [" ", "Enter"]) {
      const event = { key, code: key === " " ? "Space" : "Enter", metaKey: false, ctrlKey: false, preventDefault: vi.fn() };
      keydown.call(e, event, browse);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    expect(e.space).toBe(false);
  });
});

describe("showing and leaving", () => {
  afterEach(() => vi.useRealTimers());
  function editor(keys: string[] = []) {
    const el = new Fake();
    el.hidden = true;
    const e: Record<string, any> = { mode: "canvas", artifact: {}, keys, $: (id: string) => (id === "empty-state" ? el : null), allKeys() { return this.keys; }, layoutEmpty: vi.fn() };
    e.setDropping = method("setDropping").bind(e);
    e.updateEmpty = method("updateEmpty").bind(e);
    return { e, el };
  }

  it("shows on an empty page of the canvas, and seats its hints", () => {
    const { e, el } = editor();
    e.updateEmpty();
    expect(el.hidden).toBe(false);
    expect(e.layoutEmpty).toHaveBeenCalled();
  });

  it("fades out as the first thing lands, whatever it is, and comes back if it goes", () => {
    vi.useFakeTimers();
    for (const key of ["b:board.png", "n:note", "s:rectangle", "s:pen-stroke"]) {
      const { e, el } = editor();
      e.updateEmpty();
      e.keys = [key];
      e.updateEmpty();
      expect(el.classes.has("is-leaving")).toBe(true);
      vi.advanceTimersByTime(200);
      expect(el.hidden).toBe(true);
      expect(el.classes.has("is-leaving")).toBe(false);
      e.keys = [];
      e.updateEmpty();
      expect(el.hidden).toBe(false);
    }
  });

  it("an undo during the fade keeps it", () => {
    vi.useFakeTimers();
    const { e, el } = editor();
    e.updateEmpty();
    e.keys = ["s:pen-stroke"];
    e.updateEmpty();
    e.keys = [];
    e.updateEmpty();
    vi.advanceTimersByTime(400);
    expect(el.hidden).toBe(false);
    expect(el.classes.has("is-leaving")).toBe(false);
  });

  it("is never on in Preview or Grid, nor before a canvas is loaded", () => {
    for (const mode of ["preview", "grid"]) {
      const { e, el } = editor();
      e.updateEmpty();
      e.mode = mode;
      e.updateEmpty();
      expect(el.hidden).toBe(true);
    }
    const { e, el } = editor();
    e.artifact = null;
    e.updateEmpty();
    expect(el.hidden).toBe(true);
  });

  it("a held file marks it, until the file leaves or the drag goes quiet", () => {
    vi.useFakeTimers();
    const { e, el } = editor();
    e.setDropping(true);
    expect(el.classes.has("is-dropping")).toBe(true);
    vi.advanceTimersByTime(300);
    e.setDropping(true);
    vi.advanceTimersByTime(300);
    expect(el.classes.has("is-dropping")).toBe(true);
    vi.advanceTimersByTime(150);
    expect(el.classes.has("is-dropping")).toBe(false);
    e.setDropping(true);
    e.keys = ["b:dropped.png"];
    e.updateEmpty();
    expect(el.classes.has("is-dropping")).toBe(false);
  });
});

describe("the hints' places", () => {
  const W_TOOLBAR = 317;
  /** A canvas of w × h screen pixels, its toolbar centred 16 px from the top, its pen the third tool. */
  function layout(w: number, h: number, opts: { simple?: boolean; noPen?: boolean; hostLeft?: number; windowWidth?: number; start?: Box } = {}) {
    const el = new Fake({ left: 0, top: 0, width: w, height: h });
    const start = new Fake(opts.start ?? { left: w / 2 - 140, top: h / 2 - 8 - 72, width: 280, height: 144 });
    const draw = new Fake(null, 81 + 183, 73), ask = new Fake(null, 91 + 199, 85);
    draw.hidden = ask.hidden = true;
    el.kids = { ".es-start": start, ".es-draw": draw, ".es-ask": ask };
    const barLeft = w / 2 - W_TOOLBAR / 2;
    const bar = new Fake({ left: barLeft, top: 16, width: W_TOOLBAR, height: 49 });
    const pen = new Fake({ left: barLeft + 96, top: 16, width: 42, height: 49 });
    if (!opts.noPen) bar.kids = { '[data-tool="pen"]': pen };
    const app = { classList: { contains: (c: string) => c === "simple" && !!opts.simple } };
    const host = new Fake({ left: opts.hostLeft ?? 500, top: 0, width: w, height: h });
    const e = { app, host, $: (id: string) => (id === "empty-state" ? el : id === (opts.simple ? "simple-toolbar" : "fancy-toolbar") ? bar : null) };
    method("layoutEmpty", { window: { innerWidth: opts.windowWidth ?? 500 + w } }).call(e);
    const placed = (f: Fake) => {
      if (f.hidden) return null;
      const s = Number(/scale\(([\d.]+)\)/.exec(f.style.transform)![1]), left = parseFloat(f.style.left), top = parseFloat(f.style.top);
      return { left, top, right: left + f.offsetWidth * s, bottom: top + f.offsetHeight * s, s };
    };
    return { draw: placed(draw), ask: placed(ask), start: start.getBoundingClientRect(), pen: pen.getBoundingClientRect(), bar: bar.getBoundingClientRect(), askFlip: ask.classes.has("is-flip") };
  }
  const apart = (a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }) =>
    a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom;

  it("full width (1100 × 760): both hints at full size, the arrow under the pen, nothing on the middle", () => {
    const { draw, ask, start, pen, bar } = layout(1100, 760);
    expect(draw).toMatchObject({ s: 1 });
    expect(ask).toMatchObject({ s: 1 });
    const tipX = draw!.left + 8.7, tipY = draw!.top + 5;
    expect(tipX).toBeGreaterThanOrEqual(pen.left);
    expect(tipX).toBeLessThanOrEqual(pen.right);
    expect(tipY).toBeGreaterThan(bar.bottom);
    expect(apart(draw!, start)).toBe(true);
    expect(apart(ask!, start)).toBe(true);
    expect(ask!.left).toBe(50);
  });

  it("split (460 × 720): the hints shrink or move under the middle rather than touch it", () => {
    const { draw, ask, start } = layout(460, 720);
    for (const hint of [draw, ask]) {
      expect(hint).not.toBeNull();
      expect(apart(hint!, start)).toBe(true);
      expect(hint!.right).toBeLessThanOrEqual(460 - 14);
    }
    expect(ask!.top).toBeGreaterThanOrEqual(start.bottom);
  });

  it("low (460 × 380): what still fits keeps clear of the middle", () => {
    const { draw, ask, start } = layout(460, 380);
    expect(draw).toBeNull();
    expect(ask).not.toBeNull();
    expect(apart(ask!, start)).toBe(true);
    expect(ask!.bottom).toBeLessThanOrEqual(380 - 14);
  });

  it("very low (460 × 300): no room, no hints", () => {
    const { draw, ask } = layout(460, 300);
    expect(draw).toBeNull();
    expect(ask).toBeNull();
  });

  it("the simple toolbar's pen, and the toolbar's middle when the pen cannot be measured", () => {
    expect(layout(1100, 760, { simple: true }).draw).not.toBeNull();
    const { draw, bar } = layout(1100, 760, { noPen: true });
    expect(draw!.left + 8.7 - 4).toBeCloseTo((bar.left + bar.right) / 2);
  });

  it("points to the chat's side: right when the panes are swapped", () => {
    const { ask, askFlip } = layout(1100, 760, { hostLeft: 0, windowWidth: 1700 });
    expect(askFlip).toBe(true);
    expect(ask!.right).toBeCloseTo(1100 - 50);
    expect(layout(1100, 760).askFlip).toBe(false);
  });
});
