// «Risonanza» (ResonanceScene.tsx, resonanceEngine.ts): the still picture that is in the page
// before and without any effect, the scene that is never made where WebGL 2 is not to be had and
// throws nothing, the clocks of its music and its eye as numbers, and its life on a context that
// only counts: frames asked for only while something plays in sight, the way back to Max's
// Costellazione, and everything it made given back when it leaves.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORCHESTRA_SIZES } from "@cadrega/contracts";
import { ResonanceScene, ResonanceStill, ResonanceTile, resonanceStillWords, resonanceWords } from "./ResonanceScene";
import { HERO_SCALE, constellation } from "./constellationLayout";
import {
  RESONANCE_BEAT,
  RESONANCE_CHANGE,
  RESONANCE_EXIT,
  RESONANCE_ORIGIN,
  RESONANCE_ORIZZONTE,
  RESONANCE_STILL,
  composite,
  createResonance,
  parseColour,
  resonanceBeat,
  resonanceView,
  smooth,
} from "./resonanceEngine";
import * as SHADERS from "./resonanceShaders";

// The scene's words are said in the language in force (Italian in tests): read once, as the constants they were.
const RESONANCE_STILL_WORDS = resonanceStillWords(),
  RESONANCE_WORDS = resonanceWords();

describe("the still picture", () => {
  it("is the whole stage in markup alone, frameless: the picture with its words and the pill, nothing over it, no canvas", () => {
    const html = renderToStaticMarkup(createElement(ResonanceScene, { pill: createElement("div", { className: "st-state-pill" }, "Senza limiti") }));
    expect(html).toMatch(/^<div class="rs-stage"><div class="rs-host"><\/div><svg class="rs-still"[^>]*>[\s\S]*<\/svg><div class="st-state-pill">Senza limiti<\/div><\/div>$/);
    expect(html).toContain(`role="img" aria-label="${RESONANCE_STILL_WORDS}"`);
    // No name, no looks, no «Rivedi», no pause: the scene alone.
    for (const clutter of ["rs-top", "rs-title", "rs-camera", "rs-controls", "rs-button", "Risonanza", "Rivedi", "Orizzonte", "Profilo", "Zenit", "Pausa", "<button"]) expect(html).not.toContain(clutter);
    expect(html).not.toContain("<canvas");
    expect(html).not.toContain("data-live");
    // Held and dimmed while Orchestra is off; on its way back to Max, said on the stage.
    expect(renderToStaticMarkup(createElement(ResonanceScene, { off: true }))).toMatch(/^<div class="rs-stage" data-off="true">/);
    expect(renderToStaticMarkup(createElement(ResonanceScene, { exiting: true }))).toMatch(/^<div class="rs-stage" data-exiting="true">/);
  });

  it("draws a round horizon, its bright centre, four tilted orbits and their pearls, every number a real one", () => {
    const html = renderToStaticMarkup(createElement(ResonanceStill));
    expect(html.match(/class="rs-still-orbit"/g)).toHaveLength(4);
    // The horizon and the centre are circles about the same point: round, whatever the tilt of the orbits.
    expect(html).toContain('<circle class="rs-still-ring" cx="320" cy="193" r="28.8"></circle>');
    expect(html).toContain('<circle class="rs-still-core" cx="320" cy="193" r="20.2"></circle>');
    expect(html.match(/class="rs-still-pearl/g)!.length).toBeGreaterThan(20);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
    // Nothing of Orchestra's squircle: the picture is the horizon's circle.
    expect(html).not.toContain("<path");
  });

  it("is the tile's picture too, small and silent, as wide as it is asked", () => {
    const html = renderToStaticMarkup(createElement(ResonanceTile, { width: 124 }));
    expect(html).toMatch(/^<svg class="rs-tile" width="124" height="77.5" viewBox="0 0 160 100" aria-hidden="true">/);
    expect(html.match(/class="rs-tile-orbit"/g)).toHaveLength(4);
    expect(html).toContain('<circle class="rs-tile-ring" cx="80" cy="50" r="12"></circle>');
    expect(html).toContain('<circle class="rs-tile-core" cx="80" cy="50" r="7.4"></circle>');
    expect(html).not.toMatch(/NaN|Infinity|undefined|<canvas|<path/);
    expect(renderToStaticMarkup(createElement(ResonanceTile, { width: 80 }))).toContain('width="80" height="50"');
  });

  it("says the scene in words, and that a hand turns it", () => {
    expect(RESONANCE_WORDS).toBe("Le perle della costellazione si scambiano luce passando dal centro. Trascina per ruotare la scena.");
  });
});

describe("the music's clock", () => {
  const at = (bar: number, u: number) => resonanceBeat(RESONANCE_ORIGIN + (bar + u) * RESONANCE_BEAT);

  it("is silent until the change has opened, then one exchange every 5.6 seconds, out in its first half and back in its second", () => {
    expect([RESONANCE_BEAT, RESONANCE_ORIGIN, RESONANCE_STILL, RESONANCE_CHANGE]).toEqual([5.6, 2.25, 9, 3.3]);
    for (const t of [0, 1, 2.25]) expect(resonanceBeat(t)).toMatchObject({ music: 0, bar: 0, u: 0, trace: 0, completion: false, approach: false });
    // Before the music the launch has not happened: no flash at rest in Max's picture.
    expect(resonanceBeat(0).flash).toBeLessThan(1e-9);
    expect(at(0, 0.25)).toMatchObject({ bar: 0, send: true });
    expect(at(0, 0.75)).toMatchObject({ bar: 0, send: false });
    expect(at(2, 0.1).bar).toBe(2);
    // The packets leave just after the beat and are back just before the next.
    expect(at(1, 0.025).phase).toBeCloseTo(0, 9);
    expect(at(1, 0.39).phase).toBeCloseTo(1, 9);
    expect(at(1, 0.556).phase).toBeCloseTo(0, 9);
    expect(at(1, 0.929).phase).toBeCloseTo(1, 9);
  });

  it("lights a quarter of the horizon at each return, and closes the circle at the fourth", () => {
    // Through an exchange nothing is added until its light is nearly back.
    for (const bar of [0, 1, 2, 3]) {
      expect(at(bar, 0.5).trace).toBeCloseTo(bar / 4, 9);
      expect(at(bar, 0.84).trace).toBeCloseTo(bar / 4, 9);
      expect(at(bar, 0.97).trace).toBeCloseTo((bar + 1) / 4, 9);
    }
    // The fourth is the one that closes it, and the one after lets it go while its wave goes out.
    expect([0, 1, 2, 3, 4, 7, 8].map((bar) => at(bar, 0.5).approach)).toEqual([false, false, false, true, false, true, false]);
    expect([0, 1, 3, 4, 5, 8, 12].map((bar) => at(bar, 0.5).completion)).toEqual([false, false, false, true, false, true, true]);
    expect(at(4, 0).trace).toBe(1);
    expect(at(4, 0.085).trace).toBe(1);
    expect(at(4, 0.2).trace).toBeGreaterThan(0);
    expect(at(4, 0.2).trace).toBeLessThan(1);
    expect(at(4, 0.35).trace).toBe(0);
    // And the next round begins from nothing.
    expect(at(4, 0.5).trace).toBe(0);
    expect(at(4, 0.97).trace).toBeCloseTo(0.25, 9);
    // Never outside the circle, at any moment of the first three rounds.
    for (let t = 0; t < RESONANCE_ORIGIN + 12 * RESONANCE_BEAT; t += 0.05) {
      const { trace } = resonanceBeat(t);
      expect(trace >= 0 && trace <= 1, `trace ${trace} at ${t}`).toBe(true);
    }
  });

  it("flashes as the light leaves and as it lands, stronger around the closing of the circle, and sends a wider wave after it", () => {
    expect(at(1, 0).flash).toBeCloseTo(1, 6);
    expect(at(1, 0.5).flash).toBeLessThan(1e-6);
    // Landing on the fourth exchange, and leaving on the one after: half as strong again.
    expect(at(3, 0.9999).flash).toBeGreaterThan(1.4);
    expect(at(2, 0.9999).flash).toBeLessThan(1.01);
    expect(at(4, 0).flash).toBeCloseTo(1.52, 6);
    expect(at(4, 0).launch).toBeCloseTo(1, 6);
    // The wave starts at the horizon and runs out; the one after a closed circle runs slower.
    expect(at(1, 0).wave).toBe(16);
    expect(at(1, 0.999).wave).toBeGreaterThan(195);
    expect(at(4, 0.5).wave).toBeLessThan(at(5, 0.5).wave);
    // The centre draws in just before the light lands, and lets go as it does.
    expect(at(1, 0.4).drawIn).toBe(0);
    expect(at(1, 0.93).drawIn).toBeGreaterThan(0.9);
    expect(at(1, 0.9999).drawIn).toBeLessThan(0.01);
    for (let t = 0; t < 80; t += 0.037) for (const value of Object.values(resonanceBeat(t))) expect(typeof value === "boolean" || Number.isFinite(value)).toBe(true);
  });

  it("rests, as a still, in the second exchange, its light on the way out", () => {
    expect(resonanceBeat(RESONANCE_STILL)).toMatchObject({ bar: 1, send: true, completion: false, approach: false });
    expect(resonanceBeat(RESONANCE_STILL).trace).toBe(0.25);
  });
});

describe("the eye", () => {
  it("begins as the hero's Costellazione: its tilt, its size, facing front whichever way the scene was turned", () => {
    const view = resonanceView(700, 460, 0, Math.PI / 2, 5);
    expect(view).toMatchObject({ expand: 0, dark: 0, open: 0, perspective: 0 });
    // The Costellazione's rings are 70 units by 42: a tilt of 0.6.
    expect(view.ci).toBeCloseTo(0.6, 12);
    expect(view.si).toBeCloseTo(0.8, 12);
    expect(view.k).toBeCloseTo(HERO_SCALE, 12);
    expect(view.cy).toBeCloseTo(460 * 0.483, 9);
    expect(Math.sin(view.yaw)).toBeCloseTo(0, 9);
    // A narrow stage draws it as the hero does there.
    expect(resonanceView(368, 460, 0, 0.404, 0).k).toBeCloseTo(2, 12);
    const max = constellation(ORCHESTRA_SIZES.max, HERO_SCALE);
    expect(max.rings.at(-1)!.ry / max.rings.at(-1)!.rx).toBeCloseTo(view.ci, 12);
  });

  it("opens at Orizzonte, over the plane, and looks from wherever a hand turns it: along the plane, straight above it", () => {
    expect(RESONANCE_ORIZZONTE).toBe(0.404);
    const looks = [RESONANCE_ORIZZONTE, 0.086, Math.PI / 2].map((alt) => resonanceView(900, 460, 1, alt, 0));
    expect(looks.map((v) => +v.ci.toFixed(4))).toEqual([+Math.sin(0.404).toFixed(4), +Math.sin(0.086).toFixed(4), 1]);
    for (const view of looks) {
      expect(view).toMatchObject({ expand: 1, dark: 1, open: 1, yaw: 0 });
      expect(view.perspective).toBeCloseTo(1 / 798, 12);
      expect(view.k).toBeGreaterThan(0.9);
      expect(view.k).toBeLessThanOrEqual(3.12);
    }
    // From above, the orbits are circles and need the stage's height: the picture is smaller.
    expect(looks[2]!.k).toBeLessThan(looks[0]!.k);
    // Turned by hand, the scene keeps the turn once it has opened.
    expect(resonanceView(900, 460, 1, 0.404, 1.3).yaw).toBeCloseTo(1.3, 12);
    // A narrow stage looks from a little higher at Orizzonte, and from where it is asked elsewhere.
    expect(resonanceView(400, 380, 1, 0.404, 0).ci).toBeGreaterThan(Math.sin(0.404));
    expect(resonanceView(400, 380, 1, Math.PI / 2, 0).ci).toBeCloseTo(1, 6);
  });

  it("is a number at every size of stage and every moment of the change", () => {
    for (const w of [240, 330, 445, 700, 1200])
      for (const h of [346, 420, 470])
        for (const p of [0, 0.02, 0.2, 0.5, 0.96, 1])
          for (const alt of [-1.57, 0.086, 0.404, 1.57]) for (const value of Object.values(resonanceView(w, h, p, alt, 2.5))) expect(Number.isFinite(value), `${w}x${h} p${p} alt${alt}`).toBe(true);
    expect([smooth(0, 1, -1), smooth(0, 1, 0.5), smooth(0, 1, 2), smooth(0.96, 0.075, 1), smooth(0.96, 0.075, 0)]).toEqual([0, 0.5, 1, 0, 1]);
  });
});

describe("the theme's colours", () => {
  it("are read from what the page computes, plain or not", () => {
    expect(parseColour("rgb(20, 20, 20)")).toEqual([20 / 255, 20 / 255, 20 / 255, 1]);
    expect(parseColour("rgba(255, 255, 255, 0.06)")).toEqual([1, 1, 1, 0.06]);
    expect(parseColour("rgb(26 28 31 / 50%)")).toEqual([26 / 255, 28 / 255, 31 / 255, 0.5]);
    expect(parseColour("#fff")).toEqual([1, 1, 1, 1]);
    expect(parseColour("#1a1c1f80")![3]).toBeCloseTo(128 / 255, 9);
    expect(parseColour("transparent")).toEqual([0, 0, 0, 0]);
    expect(parseColour("")).toBeNull();
    // What only the page can read is asked of it; without it, not guessed.
    expect(parseColour("color(srgb 0.1 0.2 0.3)")).toBeNull();
    const probe = { fillStyle: "", clearRect() {}, fillRect() {}, getImageData: () => ({ data: [26, 51, 77, 255] }) };
    expect(parseColour("color(srgb 0.1 0.2 0.3)", probe as never)).toEqual([26 / 255, 51 / 255, 77 / 255, 1]);
    // A colour the page does not know leaves the probe's own untouched.
    const deaf = { get fillStyle() { return "#010203"; }, set fillStyle(_: string) {}, clearRect() {}, fillRect() {}, getImageData: () => ({ data: [1, 2, 3, 255] }) };
    expect(parseColour("not-a-colour", deaf as never)).toBeNull();
  });

  it("make one opaque ground of the layers behind the stage: a style's fill over the page", () => {
    // Flat, dark: Settings' fill (white at 6%) over its ground.
    const dark = composite([[1, 1, 1, 0.06]], [20 / 255, 20 / 255, 20 / 255]);
    for (const channel of dark) expect(channel).toBeCloseTo((20 + (255 - 20) * 0.06) / 255, 9);
    // Light: the dark fill at 5% over white, then nothing shows through an opaque layer on top.
    expect(composite([[26 / 255, 28 / 255, 31 / 255, 0.05]], [1, 1, 1])[0]).toBeCloseTo(1 - (1 - 26 / 255) * 0.05, 9);
    expect(composite([[0.2, 0.3, 0.4, 1], [1, 0, 0, 0.5]], [0, 0, 0])).toEqual([0.2, 0.3, 0.4]);
    expect(composite([], [0.5, 0.5, 0.5])).toEqual([0.5, 0.5, 0.5]);
  });
});

describe("the shaders", () => {
  it("are the first Risonanza's: a round horizon, lit a quarter at a time, and nothing of the turning mark", () => {
    const all = Object.values(SHADERS).join("\n");
    expect(Object.keys(SHADERS).sort()).toEqual(["BRIGHT_FS", "COMPOSITE_FS", "DOWN_FS", "FIELD_FS", "FIELD_VS", "PEARL_FS", "PEARL_VS", "POST_VS", "RING_FS", "RING_VS", "UP_FS"]);
    for (const source of Object.values(SHADERS)) expect(source.startsWith("#version 300 es\nprecision highp float;\n")).toBe(true);
    expect(all).not.toMatch(/uMark|distanceToMark/);
    expect(SHADERS.COMPOSITE_FS).toContain("float shell=r-14.4-.14*sin(phase)-.065*sin(a*7.+time);");
    expect(SHADERS.COMPOSITE_FS).toContain("float ir=.72+.27*sin(phase)+.11*sin(7.*a+time);");
    expect(SHADERS.COMPOSITE_FS).toContain("float rim=gauss(shell/max(.13,.73/k))*.64+gauss(shell/1.14)*.26;");
    expect(SHADERS.COMPOSITE_FS).toContain("*(1.-smoothstep(trace,trace+.012,progress))*smoothstep(.0,.01,trace);");
    expect(SHADERS.COMPOSITE_FS).toContain("uniform float core, k, ratio, bloom, open, flash, time, trace;");
  });
});

// ── The scene on a context that only counts ──────────────────────────────────────────────────
type Listener = (event: unknown) => void;
class FakeEl {
  style = { values: new Map<string, string>(), opacity: "", transform: "", setProperty(name: string, value: string) { this.values.set(name, value); }, removeProperty(name: string) { this.values.delete(name); } };
  className = "";
  textContent = "";
  attributes = new Map<string, string>();
  children: FakeEl[] = [];
  parentElement: FakeEl | null = null;
  listeners = new Map<string, Set<Listener>>();
  width = 0;
  height = 0;
  box = { width: 700, height: 420 };
  colours = { backgroundColor: "rgba(0, 0, 0, 0)", color: "rgb(252, 252, 252)" };
  captured: number[] = [];
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  append(...els: FakeEl[]) { for (const el of els) { el.parentElement = this; this.children.push(el); } }
  replaceChildren(...els: FakeEl[]) { this.children = []; this.append(...els); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this); this.parentElement = null; }
  addEventListener(type: string, fn: Listener) { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(fn); }
  removeEventListener(type: string, fn: Listener) { this.listeners.get(type)?.delete(fn); }
  fire(type: string, event: object = {}) { for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ preventDefault() {}, ...event }); }
  getBoundingClientRect() { return this.box; }
  setPointerCapture(id: number) { this.captured.push(id); }
  get listening() { return [...this.listeners.values()].reduce((n, set) => n + set.size, 0); }
}
/** A WebGL 2 context that draws nothing: it counts what is made and deleted, the draws, and keeps the uniforms it is given. */
function fakeGL(fail: { compile?: boolean; link?: boolean } = {}) {
  const live = new Map<string, Set<object>>();
  const of = (kind: string) => live.get(kind) ?? live.set(kind, new Set()).get(kind)!;
  const seen = { made: 0, deleted: 0, draws: 0, lost: 0, uniforms: new Map<string, number[]>() };
  const uniform = (location: { name: string }, ...values: unknown[]) => seen.uniforms.set(location.name, values.flatMap((v) => (typeof v === "number" ? [v] : [...(v as number[])])));
  const gl = new Proxy({} as Record<string, unknown>, {
    get(_, key) {
      const name = String(key);
      if (/^[A-Z][A-Z0-9_]*$/.test(name)) return name.length;
      if (name === "isContextLost") return () => seen.lost > 0;
      if (name === "getExtension") return (ext: string) => (ext === "WEBGL_lose_context" ? { loseContext: () => seen.lost++ } : ext === "EXT_color_buffer_float" ? {} : null);
      if (name === "getShaderParameter") return () => !fail.compile;
      if (name === "getProgramParameter") return () => !fail.link;
      if (name === "getShaderInfoLog" || name === "getProgramInfoLog") return () => "synthetic failure";
      if (name === "getUniformLocation") return (_program: object, uniformName: string) => ({ name: uniformName });
      const create = /^create(\w+)$/.exec(name);
      if (create) return () => { const made = { kind: create[1] }; of(create[1]!).add(made); seen.made++; return made; };
      const remove = /^delete(\w+)$/.exec(name);
      if (remove) return (object: object) => { if (of(remove[1]!).delete(object)) seen.deleted++; };
      if (name === "drawArrays" || name === "drawArraysInstanced") return () => seen.draws++;
      if (/^uniform\d/.test(name)) return uniform;
      return () => undefined;
    },
  });
  return { gl, seen, alive: () => [...live.entries()].filter(([, set]) => set.size).map(([kind, set]) => `${kind}:${set.size}`) };
}

let frames: Map<number, (now: number) => void>, serial: number, doc: FakeEl & { hidden: boolean; documentElement: FakeEl; body: FakeEl; createElement(tag: string): FakeEl };
let motion: FakeEl & { matches: boolean }, scheme: FakeEl & { matches: boolean };
let context: ReturnType<typeof fakeGL> | null | "throws";
let seeing: (entries: { isIntersecting: boolean }[]) => void, resized: () => void, restyled: () => void;
const observers = { connected: 0 };
/** One frame of the page, `ms` after the last. */
let clock = 0;
function tick(ms = 16) {
  clock += ms;
  const due = [...frames.entries()];
  frames.clear();
  for (const [, fn] of due) fn(clock);
  return due.length;
}
function stage() {
  const page = new FakeEl(), around = new FakeEl(), box = new FakeEl(), host = new FakeEl();
  page.colours.backgroundColor = "rgb(20, 20, 20)";
  around.colours.backgroundColor = "rgba(255, 255, 255, 0.06)";
  page.append(around);
  around.append(box);
  box.append(host);
  return { box, host };
}
const make = (options: { entrance?: boolean; still?: boolean } = {}, at = stage()) => {
  const lost = vi.fn();
  const engine = createResonance(at.host as never, at.box as never, { entrance: !!options.entrance, still: options.still, label: RESONANCE_WORDS, onLost: lost });
  return { engine, lost, ...at };
};

beforeEach(() => {
  frames = new Map();
  serial = 0;
  clock = 1000;
  observers.connected = 0;
  context = fakeGL();
  doc = Object.assign(new FakeEl(), {
    hidden: false,
    documentElement: new FakeEl(),
    body: new FakeEl(),
    createElement(tag: string) {
      const el = new FakeEl();
      if (tag === "canvas")
        (el as unknown as { getContext: (kind: string) => unknown }).getContext = (kind: string) => {
          if (context === "throws") throw new Error("synthetic: no graphics here");
          return kind === "webgl2" && context ? context.gl : null;
        };
      return el;
    },
  });
  motion = Object.assign(new FakeEl(), { matches: false });
  scheme = Object.assign(new FakeEl(), { matches: true });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", { devicePixelRatio: 2 });
  vi.stubGlobal("getComputedStyle", (el: FakeEl) => el.colours);
  vi.stubGlobal("matchMedia", (query: string) => (query.includes("reduced-motion") ? motion : scheme));
  vi.stubGlobal("requestAnimationFrame", (fn: (now: number) => void) => { frames.set(++serial, fn); return serial; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const observer = (bind: (fn: never) => void) =>
    class {
      constructor(fn: never) { bind(fn); }
      observe() { observers.connected++; }
      disconnect() { observers.connected = 0; }
    };
  vi.stubGlobal("ResizeObserver", observer((fn) => (resized = fn)));
  vi.stubGlobal("IntersectionObserver", observer((fn) => (seeing = fn)));
  vi.stubGlobal("MutationObserver", observer((fn) => (restyled = fn)));
});
afterEach(() => vi.unstubAllGlobals());

describe("where the scene cannot be drawn", () => {
  it("is not made, and nothing is thrown or left behind: no WebGL 2, a context that throws, one already lost, no page at all", () => {
    for (const none of [null, "throws"] as const) {
      context = none;
      const t = make({ entrance: true });
      expect(t.engine).toBeNull();
      expect(t.host.children).toEqual([]);
      expect(frames.size).toBe(0);
      expect(doc.listening + motion.listening + scheme.listening).toBe(0);
      expect(observers.connected).toBe(0);
      expect(t.box.style.values.size).toBe(0);
    }
    context = fakeGL();
    context.seen.lost = 1;
    expect(make().engine).toBeNull();
    // Drawn without a page (a server, a test in Node): the same answer.
    vi.unstubAllGlobals();
    expect(() => createResonance({} as never, {} as never, { entrance: true, label: "" })).not.toThrow();
    expect(createResonance({} as never, {} as never, { entrance: true, label: "" })).toBeNull();
  });

  it.each([["a shader that does not compile", { compile: true }], ["a program that does not link", { link: true }]] as const)("gives back what it had made on %s, and leaves the still", (_, fail) => {
    const gl = (context = fakeGL(fail));
    const t = make({ entrance: true });
    expect(t.engine).toBeNull();
    expect(gl.seen.made).toBeGreaterThan(0);
    expect(gl.alive()).toEqual([]);
    expect(gl.seen.lost).toBe(1);
    expect(t.host.children).toEqual([]);
    expect(frames.size).toBe(0);
    expect(doc.listening + motion.listening).toBe(0);
  });
});

describe("the scene's life", () => {
  const gl = () => context as ReturnType<typeof fakeGL>;
  const said = (name: string) => gl().seen.uniforms.get(name)!;

  it("opens already open when it is found chosen, plays from where it rests, and says itself to a screen reader", () => {
    const t = make();
    expect(t.engine).not.toBeNull();
    const canvas = t.host.children[0]!;
    expect(canvas.className).toBe("rs-canvas");
    expect([canvas.attributes.get("role"), canvas.attributes.get("aria-label")]).toEqual(["img", RESONANCE_WORDS]);
    // At the stage's size, two pixels to one.
    expect([canvas.width, canvas.height]).toEqual([1400, 840]);
    // Drawn at once, before any frame: open, at the still's second.
    expect(gl().seen.draws).toBeGreaterThan(0);
    expect(said("open")).toEqual([1]);
    expect(said("time")).toEqual([RESONANCE_STILL]);
    expect(said("trace")).toEqual([0.25]);
    expect(t.engine!.state).toEqual({ reduced: false, progress: 1, leaving: false });
    // Max's «+N» are not shown on a scene that is already open.
    expect(t.host.children.slice(1).map((chip) => [chip.className, chip.style.opacity])).toEqual([["rs-chip", "0"], ["rs-chip", "0"]]);
    // Then the music goes on.
    expect(frames.size).toBe(1);
    tick();
    tick();
    expect(said("time")[0]).toBeGreaterThan(RESONANCE_STILL);
    expect(frames.size).toBe(1);
    t.engine!.dispose();
  });

  it("plays the change from Max's Costellazione when it was chosen here: held a moment, then opened in 3.3 seconds", () => {
    const t = make({ entrance: true });
    // The first picture is Max's, on the theme's ground: Settings' fill over its page.
    expect(said("open")).toEqual([0]);
    expect(said("bg").map((v) => +v.toFixed(4))).toEqual(Array(3).fill(+((20 + 235 * 0.06) / 255).toFixed(4)));
    expect(said("ink").map((v) => +v.toFixed(4))).toEqual(Array(3).fill(+(252 / 255).toFixed(4)));
    expect(t.host.children.slice(1).map((chip) => [chip.textContent, chip.style.opacity])).toEqual([["+24", "1"], ["+134", "1"]]);
    expect(t.box.style.values.get("--rs-ink")).toBe("rgba(252,252,252,1)");
    // Held on Max for 0.8 s.
    for (let i = 0; i < 40; i++) tick();
    expect(said("open")).toEqual([0]);
    // Then it opens; a frame is never longer than 60 ms of the scene.
    for (let i = 0; i < 20; i++) tick();
    expect(said("open")[0]).toBeGreaterThan(0);
    expect(said("open")[0]).toBeLessThan(1);
    for (let i = 0; i < 240; i++) tick();
    expect(said("open")).toEqual([1]);
    // Open, it is the night whatever the theme, and what is over it reads on the night.
    expect(said("bg").map((v) => +v.toFixed(3))).toEqual([0.019, 0.024, 0.036]);
    expect(t.box.style.values.get("--rs-ink")).toBe("rgba(252,252,255,1)");
    expect(t.host.children.slice(1).every((chip) => chip.style.opacity === "0")).toBe(true);
    // Every number it gave the context, through the whole change, was a number.
    for (const [name, values] of gl().seen.uniforms) for (const value of values) expect(Number.isFinite(value), name).toBe(true);
    t.engine!.dispose();
  });

  it("reads a light theme's ground and text as they are", () => {
    const at = stage();
    at.box.parentElement!.colours = { backgroundColor: "rgba(26, 28, 31, 0.05)", color: "rgb(26, 28, 31)" };
    at.box.parentElement!.parentElement!.colours.backgroundColor = "rgb(255, 255, 255)";
    const t = make({ entrance: true }, at);
    expect(said("bg")[0]).toBeCloseTo(1 - (1 - 26 / 255) * 0.05, 6);
    expect(said("ink").map((v) => +v.toFixed(4))).toEqual([+(26 / 255).toFixed(4), +(28 / 255).toFixed(4), +(31 / 255).toFixed(4)]);
    // The lit pearls' glow is the light theme's blue.
    expect(said("uGlowCol").map((v) => +v.toFixed(2))).toEqual([0.12, 0.43, 0.9]);
    // The theme changes under it: read again, drawn again.
    at.box.parentElement!.colours = { backgroundColor: "rgba(255, 255, 255, 0.06)", color: "rgb(252, 252, 252)" };
    at.box.parentElement!.parentElement!.colours.backgroundColor = "rgb(20, 20, 20)";
    restyled();
    tick();
    expect(said("uGlowCol").map((v) => +v.toFixed(2))).toEqual([0.43, 0.67, 1]);
    t.engine!.dispose();
  });

  it("asks for frames only while it plays in sight: none hidden, out of view, parked or held, and a turn by hand while held glides and stops", () => {
    const t = make();
    const engine = t.engine!;
    const canvas = t.host.children[0]!;
    expect(frames.size).toBe(1);
    // The window hidden: the frame under way draws nothing, and none follows.
    doc.hidden = true;
    const draws = gl().seen.draws;
    tick();
    expect(gl().seen.draws).toBe(draws);
    expect(frames.size).toBe(0);
    doc.hidden = false;
    doc.fire("visibilitychange");
    expect(frames.size).toBe(1);
    // Scrolled out of view, and back.
    seeing([{ isIntersecting: false }]);
    tick();
    expect(frames.size).toBe(0);
    resized();
    expect(frames.size).toBe(0);
    seeing([{ isIntersecting: true }]);
    expect(frames.size).toBe(1);
    // The page parked by the native shell, its document not hidden: nothing is asked; shown again, it plays.
    engine.setShown(false);
    tick();
    expect(frames.size).toBe(0);
    resized();
    expect(frames.size).toBe(0);
    engine.setShown(true);
    expect(frames.size).toBe(1);
    // Held still (Orchestra off): nothing plays.
    engine.setStill(true);
    while (tick());
    expect(frames.size).toBe(0);
    const held = said("time")[0]!;
    // Turned by hand while held: the eye glides there and stops, the music does not move.
    canvas.fire("pointerdown", { isPrimary: true, button: 0, clientX: 100, clientY: 100, pointerId: 3 });
    canvas.fire("pointermove", { isPrimary: true, clientX: 300, clientY: 100 });
    canvas.fire("lostpointercapture");
    let glide = 0;
    while (tick() && glide < 400) glide++;
    expect(glide).toBeGreaterThan(5);
    expect(glide).toBeLessThan(400);
    expect(frames.size).toBe(0);
    expect(said("time")).toEqual([held]);
    expect(said("yaw")[0]).toBeCloseTo(200 * 0.008, 3);
    // Let go, it plays again.
    engine.setStill(false);
    expect(frames.size).toBe(1);
    tick();
    tick();
    expect(said("time")[0]).toBeGreaterThan(held);
    // The stage resized: the canvas follows at the next frame.
    t.box.box = { width: 500, height: 400 };
    resized();
    tick();
    expect([t.host.children[0]!.width, t.host.children[0]!.height]).toEqual([1000, 800]);
    engine.dispose();
  });

  it("turns under the pointer, to be looked at", () => {
    const t = make();
    const canvas = t.host.children[0]!;
    canvas.fire("pointerdown", { isPrimary: true, button: 0, clientX: 100, clientY: 100, pointerId: 7 });
    expect(canvas.captured).toEqual([7]);
    canvas.fire("pointermove", { isPrimary: true, clientX: 300, clientY: 100 });
    for (let i = 0; i < 60; i++) tick();
    expect(said("yaw")[0]).toBeCloseTo(200 * 0.008, 2);
    canvas.fire("lostpointercapture");
    // A second button, or a move without a press, turns nothing.
    const yaw = said("yaw")[0]!;
    canvas.fire("pointerdown", { isPrimary: true, button: 2, clientX: 0, clientY: 0, pointerId: 8 });
    canvas.fire("pointermove", { isPrimary: true, clientX: 900, clientY: 0 });
    for (let i = 0; i < 30; i++) tick();
    expect(said("yaw")[0]).toBeCloseTo(yaw, 3);
    t.engine!.dispose();
  });

  it("is one still with reduced motion: drawn, no frame after it, a turn by hand redrawn once, there at once", () => {
    motion.matches = true;
    const t = make({ entrance: true });
    expect(t.engine!.state).toMatchObject({ reduced: true, progress: 1 });
    expect([said("open"), said("time")]).toEqual([[1], [RESONANCE_STILL]]);
    tick();
    expect(frames.size).toBe(0);
    // A turn by hand: there at once, in one frame.
    const canvas = t.host.children[0]!;
    const draws = gl().seen.draws;
    canvas.fire("pointerdown", { isPrimary: true, button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    canvas.fire("pointermove", { isPrimary: true, clientX: 200, clientY: 100 });
    expect(tick()).toBe(1);
    expect(frames.size).toBe(0);
    expect(gl().seen.draws).toBeGreaterThan(draws);
    expect(said("yaw")[0]).toBeCloseTo(100 * 0.008, 9);
    expect([said("open"), said("time")]).toEqual([[1], [RESONANCE_STILL]]);
    // Motion allowed again: the music plays from the still.
    motion.matches = false;
    motion.fire("change");
    expect(t.engine!.state).toMatchObject({ reduced: false });
    tick();
    tick();
    expect(said("time")[0]).toBeGreaterThan(RESONANCE_STILL);
    t.engine!.dispose();
    // Asked for again in the middle of the change: the still at once (a new scene, on a new context).
    context = fakeGL();
    const u = make({ entrance: true });
    for (let i = 0; i < 80; i++) tick();
    expect(said("open")[0]).toBeLessThan(1);
    motion.matches = true;
    motion.fire("change");
    tick();
    expect([said("open"), said("time")]).toEqual([[1], [RESONANCE_STILL]]);
    expect(frames.size).toBe(0);
    u.engine!.dispose();
  });

  it("leaves nothing when it goes: no frame, no listener, no observer, nothing on the GPU, the context given back, no element", () => {
    const t = make({ entrance: true });
    for (let i = 0; i < 90; i++) tick();
    const canvas = t.host.children[0]!;
    expect(gl().alive().sort()).toEqual(["Buffer:4", "Framebuffer:6", "Program:7", "Shader:14", "Texture:6", "VertexArray:4"]);
    expect(observers.connected).toBeGreaterThan(0);
    expect(doc.listening + motion.listening + scheme.listening + canvas.listening).toBe(7);
    t.engine!.dispose();
    expect(frames.size).toBe(0);
    expect(gl().alive()).toEqual([]);
    expect(gl().seen.deleted).toBe(gl().seen.made);
    expect(gl().seen.lost).toBe(1);
    expect(observers.connected).toBe(0);
    expect(doc.listening + motion.listening + scheme.listening + canvas.listening).toBe(0);
    expect(t.host.children).toEqual([]);
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(t.box.style.values.size).toBe(0);
    // Twice is once; and nothing it is asked afterwards wakes it. Sent back to Max once gone, it says so at once: nobody waits on it.
    t.engine!.dispose();
    const done = vi.fn();
    t.engine!.exit(done);
    expect(done).toHaveBeenCalledTimes(1);
    t.engine!.cancelExit();
    t.engine!.refresh();
    t.engine!.setShown(false);
    t.engine!.setShown(true);
    t.engine!.setStill(true);
    t.engine!.setStill(false);
    expect(frames.size).toBe(0);
    expect(gl().seen.lost).toBe(1);
  });

  it("resizing gives back the targets it replaces", () => {
    const t = make();
    for (const size of [{ width: 900, height: 470 }, { width: 320, height: 346 }, { width: 700, height: 420 }]) {
      t.box.box = size;
      resized();
      tick();
      expect(gl().alive().filter((kind) => /^(Texture|Framebuffer)/.test(kind)).sort()).toEqual(["Framebuffer:6", "Texture:6"]);
    }
    t.engine!.dispose();
    expect(gl().alive()).toEqual([]);
  });

  it("says a context lost for good, once, and stops", () => {
    const t = make();
    const canvas = t.host.children[0]!;
    canvas.fire("webglcontextlost");
    expect(t.lost).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(0);
    gl().seen.lost = 1;
    // What the page then does: the scene goes, without touching a context that is no more.
    expect(() => t.engine!.dispose()).not.toThrow();
    expect(t.host.children).toEqual([]);
  });
});

describe("the way back to Max", () => {
  const gl = () => context as ReturnType<typeof fakeGL>;
  const said = (name: string) => gl().seen.uniforms.get(name)!;
  const progress = (t: { engine: ReturnType<typeof createResonance> }) => t.engine!.state.progress;
  /** Frames until it lands on Max (or `most` of them), with `p` after each. */
  const land = (t: { engine: ReturnType<typeof createResonance> }, most = 200) => {
    const path: number[] = [];
    while (frames.size && path.length < most) {
      tick();
      path.push(progress(t));
    }
    return path;
  };
  const ground = +((20 + 235 * 0.06) / 255).toFixed(4);

  it("closes the open scene into Max's Costellazione in 0.8 s, eased in and out, says so once on Max, and rests there", () => {
    const t = make();
    for (let i = 0; i < 30; i++) tick();
    const done = vi.fn();
    t.engine!.exit(done);
    expect(RESONANCE_EXIT).toBe(0.8);
    expect(t.engine!.state).toEqual({ reduced: false, progress: 1, leaving: true });
    expect(done).not.toHaveBeenCalled();
    const path: number[] = [];
    while (frames.size && path.length < 200) {
      tick();
      path.push(progress(t));
      // Said once, and only on Max.
      expect(done).toHaveBeenCalledTimes(path.at(-1) === 0 ? 1 : 0);
    }
    // 0.8 s of 16 ms frames, give or take the last one.
    expect(path.length).toBeGreaterThanOrEqual(49);
    expect(path.length).toBeLessThanOrEqual(51);
    expect(path.at(-1)).toBe(0);
    // Only ever down, never a jump; eased in at the start, eased out at the landing.
    for (let i = 1; i < path.length; i++) {
      expect(path[i]!).toBeLessThanOrEqual(path[i - 1]!);
      expect(path[i - 1]! - path[i]!).toBeLessThan(0.035);
    }
    expect(1 - path[0]!).toBeLessThan(0.005);
    expect(path[24]!).toBeGreaterThan(0.4);
    expect(path[24]!).toBeLessThan(0.6);
    expect(path.at(-2)!).toBeLessThan(0.005);
    // On Max: its rings and its «+N» again, on the theme's ground, in its tilt, facing front, no horizon left.
    expect(said("open")).toEqual([0]);
    expect(said("bg").map((v) => +v.toFixed(4))).toEqual(Array(3).fill(ground));
    expect(t.box.style.values.get("--rs-ink")).toBe("rgba(252,252,252,1)");
    expect(t.host.children.slice(1).map((chip) => [chip.textContent, chip.style.opacity])).toEqual([["+24", "1"], ["+134", "1"]]);
    expect(said("uTilt").map((v) => +v.toFixed(9))).toEqual([0.6, 0.8]);
    expect(said("uRot")[0]).toBeCloseTo(0, 12);
    for (const [name, values] of gl().seen.uniforms) for (const value of values) expect(Number.isFinite(value), name).toBe(true);
    // At rest on Max: nothing more is asked, and it never opens again by itself.
    expect(frames.size).toBe(0);
    expect(t.engine!.state).toEqual({ reduced: false, progress: 0, leaving: true });
    t.box.box = { width: 600, height: 400 };
    resized();
    while (tick());
    t.engine!.setShown(false);
    t.engine!.setShown(true);
    while (tick());
    expect(progress(t)).toBe(0);
    expect(said("open")).toEqual([0]);
    expect(done).toHaveBeenCalledTimes(1);
    t.engine!.dispose();
  });

  it("is on Max at once, and says so at once, wherever nothing can play: reduced motion, held still, out of sight, parked, already on Max, gone", () => {
    const cases: [string, () => ReturnType<typeof make>][] = [
      ["reduced motion", () => ((motion.matches = true), make())],
      ["held still", () => make({ still: true })],
      ["out of view", () => { const t = make(); seeing([{ isIntersecting: false }]); return t; }],
      ["the window hidden", () => { const t = make(); doc.hidden = true; return t; }],
      ["parked", () => { const t = make(); t.engine!.setShown(false); return t; }],
      ["already on Max, held before the change", () => make({ entrance: true })],
    ];
    for (const [name, made] of cases) {
      motion.matches = false;
      doc.hidden = false;
      context = fakeGL();
      const t = made();
      const done = vi.fn();
      t.engine!.exit(done);
      expect(done, name).toHaveBeenCalledTimes(1);
      expect(t.engine!.state, name).toMatchObject({ progress: 0, leaving: true });
      expect(said("open"), name).toEqual([0]);
      while (tick());
      expect(done, name).toHaveBeenCalledTimes(1);
      t.engine!.dispose();
    }
    // Without a word to say, it goes back all the same.
    motion.matches = false;
    context = fakeGL();
    const quiet = make();
    motion.matches = true;
    motion.fire("change");
    expect(() => quiet.engine!.exit()).not.toThrow();
    expect(progress(quiet)).toBe(0);
    quiet.engine!.dispose();
  });

  it.each([
    ["the window hidden", () => ((doc.hidden = true), doc.fire("visibilitychange"))],
    ["scrolled out of view", () => seeing([{ isIntersecting: false }])],
    ["parked by the native shell", (t: ReturnType<typeof make>) => t.engine!.setShown(false)],
    ["held still (Orchestra off)", (t: ReturnType<typeof make>) => t.engine!.setStill(true)],
    ["reduced motion asked for", () => ((motion.matches = true), motion.fire("change"))],
  ] as const)("is on Max at once when %s on the way", (_, happen) => {
    const t = make();
    tick();
    const done = vi.fn();
    t.engine!.exit(done);
    for (let i = 0; i < 12; i++) tick();
    expect(progress(t)).toBeGreaterThan(0);
    expect(done).not.toHaveBeenCalled();
    happen(t);
    expect(done).toHaveBeenCalledTimes(1);
    expect(progress(t)).toBe(0);
    expect(said("open")).toEqual([0]);
    while (tick());
    expect(done).toHaveBeenCalledTimes(1);
    t.engine!.dispose();
  });

  it("called back on the way, opens again from where it is, carrying its speed into the turn, and never says it was done", () => {
    const t = make();
    tick();
    const done = vi.fn();
    t.engine!.exit(done);
    for (let i = 0; i < 25; i++) tick();
    const mid = progress(t);
    expect(mid).toBeGreaterThan(0.3);
    expect(mid).toBeLessThan(0.7);
    t.engine!.cancelExit();
    expect(t.engine!.state).toMatchObject({ leaving: false });
    let previous = mid,
      lowest = mid,
      n = 0;
    while (progress(t) < 1 && n++ < 200) {
      tick();
      // Never a jump: it bends round.
      expect(Math.abs(progress(t) - previous)).toBeLessThan(0.035);
      previous = progress(t);
      lowest = Math.min(lowest, previous);
    }
    expect(progress(t)).toBe(1);
    // It went on down a little before it turned: the speed it had was kept.
    expect(lowest).toBeLessThan(mid);
    expect(lowest).toBeGreaterThan(0);
    // A shorter way, a shorter time.
    expect(n).toBeLessThan(50);
    expect(done).not.toHaveBeenCalled();
    // Open again: the music goes on, frame after frame, and a hand turns it again.
    const time = said("time")[0]!;
    tick();
    tick();
    expect(said("time")[0]).toBeGreaterThan(time);
    expect(frames.size).toBe(1);
    expect(said("open")).toEqual([1]);
    // Not on its way anywhere: called back again, nothing changes.
    t.engine!.cancelExit();
    expect(t.engine!.state).toEqual({ reduced: false, progress: 1, leaving: false });
    for (let i = 0; i < 10; i++) tick();
    expect(done).not.toHaveBeenCalled();
    t.engine!.dispose();
  });

  it("called back once on Max, opens again from Max; with reduced motion, is its still again at once", () => {
    const t = make();
    tick();
    t.engine!.exit();
    land(t);
    expect(progress(t)).toBe(0);
    t.engine!.cancelExit();
    const path = land(t, 80);
    expect(path.at(-1)).toBe(1);
    for (let i = 1; i < path.length; i++) expect(path[i]!).toBeGreaterThanOrEqual(path[i - 1]!);
    t.engine!.dispose();
    motion.matches = true;
    context = fakeGL();
    const u = make();
    u.engine!.exit();
    expect(progress(u)).toBe(0);
    u.engine!.cancelExit();
    expect(u.engine!.state).toEqual({ reduced: true, progress: 1, leaving: false });
    expect([said("open"), said("time")]).toEqual([[1], [RESONANCE_STILL]]);
    u.engine!.dispose();
  });

  it("goes back from wherever the change from Max has got, in less time for less way", () => {
    const t = make({ entrance: true });
    for (let i = 0; i < 110; i++) tick();
    const from = progress(t);
    expect(from).toBeGreaterThan(0.1);
    expect(from).toBeLessThan(0.4);
    const done = vi.fn();
    t.engine!.exit(done);
    const path = land(t);
    expect(path.at(-1)).toBe(0);
    expect(done).toHaveBeenCalledTimes(1);
    for (let i = 1; i < path.length; i++) expect(path[i]!).toBeLessThanOrEqual(path[i - 1]!);
    expect(path[0]!).toBeLessThanOrEqual(from);
    expect(path.length).toBeLessThan(40);
    expect(path.length).toBeGreaterThanOrEqual(Math.floor((RESONANCE_EXIT * 0.35) / 0.016));
    t.engine!.dispose();
  });

  it("comes home to Orizzonte facing front, whichever way a hand turned it, and is not turned on the way", () => {
    const t = make();
    const canvas = t.host.children[0]!;
    // Turned well past half a turn, and up.
    canvas.fire("pointerdown", { isPrimary: true, button: 0, clientX: 100, clientY: 100, pointerId: 5 });
    canvas.fire("pointermove", { isPrimary: true, clientX: 600, clientY: 40 });
    canvas.fire("lostpointercapture");
    for (let i = 0; i < 120; i++) tick();
    expect(said("yaw")[0]).toBeCloseTo(500 * 0.008, 2);
    const done = vi.fn();
    t.engine!.exit(done);
    // A hand on the canvas on the way does nothing.
    canvas.fire("pointerdown", { isPrimary: true, button: 0, clientX: 0, clientY: 0, pointerId: 6 });
    canvas.fire("pointermove", { isPrimary: true, clientX: 900, clientY: 300 });
    expect(canvas.captured).toEqual([5]);
    const yaws: number[] = [];
    while (frames.size) {
      tick();
      yaws.push(said("yaw")[0]!);
    }
    expect(done).toHaveBeenCalledTimes(1);
    // The short way round, to a whole turn: facing front, in Max's own tilt.
    for (let i = 1; i < yaws.length; i++) expect(yaws[i]!).toBeGreaterThanOrEqual(yaws[i - 1]! - 1e-9);
    expect(Math.sin(said("yaw")[0]!)).toBeCloseTo(0, 9);
    expect(Math.cos(said("yaw")[0]!)).toBeCloseTo(1, 9);
    expect(said("uTilt").map((v) => +v.toFixed(9))).toEqual([0.6, 0.8]);
    t.engine!.dispose();
  });

  it("unwinds the rings the short way round, however long the music has played", () => {
    const t = make();
    // A minute of music: the outer ring has turned most of a turn, the inner one three.
    for (let i = 0; i < 3750; i++) tick();
    expect(said("time")[0]).toBeGreaterThan(60);
    t.engine!.exit();
    const turns: number[] = [];
    while (frames.size) {
      tick();
      const rot = gl().seen.uniforms.get("uRot");
      if (rot) turns.push(rot[0]!);
    }
    // The rings come back while the scene closes, never more than half a turn from Max's angles.
    expect(turns.length).toBeGreaterThan(5);
    for (const turn of turns) expect(Math.abs(turn)).toBeLessThanOrEqual(Math.PI + 1e-9);
    expect(turns.at(-1)).toBeCloseTo(0, 12);
    t.engine!.dispose();
  });

  it("asked again on the way, keeps going and says only the latest word, once; gone on the way, says nothing", () => {
    const t = make();
    tick();
    const first = vi.fn(),
      latest = vi.fn();
    t.engine!.exit(first);
    for (let i = 0; i < 10; i++) tick();
    const at = progress(t);
    t.engine!.exit(latest);
    tick();
    expect(progress(t)).toBeLessThan(at);
    land(t);
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    // Asked again once on Max: said at once.
    const again = vi.fn();
    t.engine!.exit(again);
    expect(again).toHaveBeenCalledTimes(1);
    t.engine!.dispose();
    context = fakeGL();
    const u = make();
    tick();
    const never = vi.fn();
    u.engine!.exit(never);
    for (let i = 0; i < 10; i++) tick();
    u.engine!.dispose();
    expect(frames.size).toBe(0);
    expect(never).not.toHaveBeenCalled();
  });
});
