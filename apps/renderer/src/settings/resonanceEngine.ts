import { ORCHESTRA_SIZES } from "@cadrega/contracts";
import { HERO_SCALE, UNIT_W, constellation } from "./constellationLayout";
import { BRIGHT_FS, COMPOSITE_FS, DOWN_FS, FIELD_FS, FIELD_VS, PEARL_FS, PEARL_VS, POST_VS, RING_FS, RING_VS, UP_FS } from "./resonanceShaders";

/**
 * «Risonanza» (Settings › Orchestra, the hero of «Senza limiti»): Max's Costellazione opens into
 * a field of grains around a round, glowing horizon, and its pearls exchange light through the
 * centre, three at a time; every fourth exchange the horizon's bright arc closes into a circle
 * and a wave goes out. Raw WebGL 2, as the owner chose it on 12 December 2026 (the first
 * Risonanza, drawn here with its own numbers). Two clocks say everything: `p`, how far the change
 * from Max has got (0 to 1), and `t`, the seconds of music since. Leaving «Senza limiti», the
 * change is undone (`exit`): `p` glides back to 0 and the scene is Max's Costellazione again,
 * where the page's own Costellazione takes its place.
 *
 * No React here: ResonanceScene.tsx owns the page's elements, this owns one canvas of its own
 * (a context lost for good on `dispose` must never be found again on a canvas that stays), the
 * «+N» chips of Max's rings, and every object it makes on the GPU, all given back on `dispose`.
 * Frames are asked for only while something moves and the scene is in sight.
 */

const TAU = Math.PI * 2;
type Vec3 = readonly [number, number, number];
const clamp01 = (u: number) => (u < 0 ? 0 : u > 1 ? 1 : u);
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const mix3 = (a: Vec3, b: Vec3, u: number): Vec3 => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];
/** A smooth step from `a` to `b`, either way round. */
export const smooth = (a: number, b: number, x: number) => {
  const u = clamp01((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};
function rng32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── The music ────────────────────────────────────────────────────────────────────────────────
/** One exchange, there and back, in seconds; the music begins `RESONANCE_ORIGIN` after the change does. */
export const RESONANCE_BEAT = 5.6;
export const RESONANCE_ORIGIN = 2.25;
/** The seconds of the still: the scene at rest for reduced motion, and where it opens when it does not play the change. */
export const RESONANCE_STILL = 9;
/** How long the change from Max plays, and how long Max is held before it. */
export const RESONANCE_CHANGE = 3.3;
const HOLD_FIRST = 0.8;
/**
 * How long the way back to Max takes from the scene open, in seconds (`exit`); a shorter way
 * takes less, never under a third of it. Eased in and out: it leaves gently and lands softly.
 */
export const RESONANCE_EXIT = 0.8;

export interface ResonanceBeat {
  /** Seconds of music, the exchange it is in and how far through it (0 to 1). */
  music: number;
  bar: number;
  u: number;
  /** The light goes out to the three pearls in the first half, and comes back in the second. */
  send: boolean;
  /** How far the packets are along their arc. */
  phase: number;
  /** The exchange that follows a full circle: its wave goes out, and the arc lets go. */
  completion: boolean;
  /** The exchange that closes the circle. */
  approach: boolean;
  launch: number;
  flash: number;
  /** The wave's radius, in units. */
  wave: number;
  /** How much of the horizon's bright arc is drawn, 0 to 1: a quarter more at each return. */
  trace: number;
  /** The centre drawing in, just before the light lands. */
  drawIn: number;
}
/** Where the music is at `t` seconds: nothing here depends on the picture, only on the clock. */
export function resonanceBeat(t: number): ResonanceBeat {
  const music = Math.max(0, t - RESONANCE_ORIGIN),
    bar = Math.floor(music / RESONANCE_BEAT),
    u = music / RESONANCE_BEAT - bar;
  const send = u < 0.5;
  const phase = send ? (u - 0.025) / 0.365 : (u - 0.556) / 0.373;
  const completion = bar % 4 === 0 && bar > 0;
  const approach = bar % 4 === 3;
  const launch = Math.exp(-(((u * RESONANCE_BEAT) / 0.37) ** 2)) * smooth(1.95, 2.25, t);
  const flash = launch * (completion ? 1.52 : 1) + Math.exp(-((((1 - u) * RESONANCE_BEAT) / 0.13) ** 2)) * (approach ? 1.52 : 1);
  const wave = 16 + 206 * (1 - Math.exp(-u * (completion ? 1.88 : 2.24)));
  // Four returning groups each complete a quarter of the luminous edge.
  const trace = completion && u < 0.36 ? 1 - smooth(0.085, 0.35, u) : ((bar % 4) + smooth(0.84, 0.966, u)) / 4;
  const drawIn = smooth(0.52, 0.938, u) * (1 - smooth(0.938, 1, u));
  return { music, bar, u, send, phase, completion, approach, launch, flash, wave, trace, drawIn };
}

// ── The camera ───────────────────────────────────────────────────────────────────────────────
/**
 * The scene's own look, Orizzonte: how high the eye is over the orbits' plane (radians). A hand
 * on the canvas turns it from there, up to straight above the plane or along it.
 */
export const RESONANCE_ORIZZONTE = 0.404;

export interface ResonanceView {
  /** How far the picture has opened, darkened and lit, each eased from `p`. */
  expand: number;
  dark: number;
  open: number;
  /** Sine and cosine of the eye's height: at `p` 0 the Costellazione's own tilt (its rings are 70 units by 42). */
  ci: number;
  si: number;
  yaw: number;
  perspective: number;
  /** CSS pixels to a unit, and the centre's height in CSS pixels. */
  k: number;
  cy: number;
}
/** How a stage `cssW` by `cssH` is looked at, `p` into the change, the eye at `alt` over the plane and `az` around it. */
export function resonanceView(cssW: number, cssH: number, p: number, alt: number, az: number): ResonanceView {
  const expand = smooth(0.038, 1, p),
    dark = smooth(0, 0.4, p),
    open = smooth(0.03, 0.46, p);
  // A narrow stage looks from a little higher, so the orbits keep their room.
  const upper = alt + 0.163 * (1 - smooth(425, 720, cssW)) * Math.exp(-(((alt - 0.404) / 0.21) ** 2));
  const elevation = lerp(Math.asin(0.6), upper, expand);
  const ci = Math.sin(elevation),
    si = Math.cos(elevation),
    yaw = (az - TAU * Math.round(az / TAU)) * (expand - 1) + az;
  const scale = Math.min((cssW - 18) / 325, (cssH - 108) / (290 * Math.abs(ci) + 28 * si), 3.12);
  // At `p` 0 it is the hero's Costellazione, at the hero's own size.
  const hero = Math.max(1, Math.min(HERO_SCALE, (cssW - 48) / UNIT_W));
  return {
    expand,
    dark,
    open,
    ci,
    si,
    yaw,
    perspective: expand / 798,
    k: lerp(Math.min(hero, (cssH - 127) / 89), scale, expand),
    cy: cssH * 0.483 - expand * ci * si * scale * 14,
  };
}

// ── Colours ──────────────────────────────────────────────────────────────────────────────────
type Rgba = [number, number, number, number];
/** A computed colour as numbers 0 to 1; `probe` reads what the plain forms do not say (color(), oklch()…). */
export function parseColour(text: string, probe?: CanvasRenderingContext2D | null): Rgba | null {
  const value = text.trim();
  if (!value || value === "transparent") return value ? [0, 0, 0, 0] : null;
  const plain = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(value);
  if (plain) {
    const alpha = plain[4] === undefined ? 1 : Number(plain[4]) / (plain[5] ? 100 : 1);
    return [Number(plain[1]) / 255, Number(plain[2]) / 255, Number(plain[3]) / 255, clamp01(alpha)];
  }
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value)?.[1];
  if (hex && [3, 4, 6, 8].includes(hex.length)) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join("") : hex;
    const at = (i: number) => parseInt(full.slice(i, i + 2), 16) / 255;
    return [at(0), at(2), at(4), full.length === 8 ? at(6) : 1];
  }
  if (!probe) return null;
  try {
    probe.fillStyle = "#010203";
    probe.fillStyle = value;
    if (probe.fillStyle === "#010203") return null;
    probe.clearRect(0, 0, 1, 1);
    probe.fillRect(0, 0, 1, 1);
    const d = probe.getImageData(0, 0, 1, 1).data;
    return [d[0]! / 255, d[1]! / 255, d[2]! / 255, d[3]! / 255];
  } catch {
    return null;
  }
}
/** Layers of ground from the top one down, as one opaque colour over `under`. */
export function composite(layers: readonly Rgba[], under: Vec3): Vec3 {
  let out: Vec3 = under;
  for (let i = layers.length - 1; i >= 0; i--) {
    const [r, g, b, a] = layers[i]!;
    out = [lerp(out[0], r, a), lerp(out[1], g, a), lerp(out[2], b, a)];
  }
  return out;
}
const rgb = (c: Vec3, a: number) => `rgba(${c.map((v) => Math.round(255 * clamp01(v))).join(",")},${a})`;

// ── The picture's parts ──────────────────────────────────────────────────────────────────────
/** Max's Costellazione, as the hero draws it: where the change begins. */
const LAYOUT = constellation(ORCHESTRA_SIZES.max, HERO_SCALE);
const PEARLS = [...LAYOUT.pearls.values()];
/** The hero's pearls and its root, as Constellation.tsx sizes them. */
const LOOK = 0.78;
const ROOT_R = (LAYOUT.root * 0.8) / 2;
/** The four orbits Max's rings open into, in units, and how fast each turns. */
const RADII = [41, 71, 103, 133];
const SPEEDS = [0.322, 0.207, 0.142, 0.094];
/** The pearls that exchange light, three at a time, exchange after exchange. */
const TRIADS = [
  [6, 21, 36],
  [27, 8, 15],
  [3, 23, 31],
  [17, 39, 19],
  [13, 33, 1],
  [29, 24, 10],
  [4, 32, 22],
  [9, 26, 35],
] as const;
const SEG = 240;
const PEARL_MAX = 96,
  PEARL_STRIDE = 10;

interface Node {
  ring: number;
  angle: number;
  size: number;
  lit: boolean;
  base: number;
  radius: number;
  offset: number;
  amplitude: number;
  phase: number;
  sizeEnd: number;
}
/**
 * The grains and the pearls' orbits, from one seed: every scene is the same scene. Eight floats a
 * grain (radius, angle, height, its own number; size, gain, a shade, its kind).
 */
function seedField() {
  const random = rng32(547752);
  const normal = () => (random() + random() + random() + random() - 2) * 1.73;
  const points: number[] = [];
  const grain = (type: number, r: number, a: number, h: number, u: number, size: number, gain: number, f = random()) => {
    points.push(r, a, h, u, size, gain, f, type);
  };
  // Lanes of the four orbits, then a much fainter medium between them.
  for (let i = 0; i < 42; i++) {
    const R = 18 + Math.pow(i / 41, 1.26) * 139;
    const n = 450 + Math.round(R * 5);
    const energy = (0.37 + random() * 0.72) * (1.12 - (0.69 * R) / 160);
    const width = i % 4 === 0 ? 0.1 : 0.34 + random() * 0.52;
    for (let j = 0; j < n; j++) {
      const v = random(),
        w = normal() * width;
      grain(0, R + w, TAU * random(), normal() * (0.13 + width * 0.29), 0.8 + 0.06 * w, 1.15 + 1.85 * v, energy * (0.35 + 0.82 * v), v);
    }
  }
  for (let j = 0; j < 19700; j++) {
    const R = 16 + random() * 137,
      v = random();
    grain(0, R, TAU * random(), normal() * (2.1 + R * 0.018), 1.1, 1 + v * 1.95, (0.13 + v ** 5 * 0.75) * (1.25 - R / 170), v);
  }
  // Twisted meridians.
  for (let l = 0; l < 96; l++) {
    const f = random(),
      a = (TAU * (l + 0.25 * random())) / 96;
    const r = 69 + 44 * Math.sin(3 * a + 0.3) + random() * 15;
    for (let i = 0; i < 514; i++) {
      const n = random(),
        b = n ** 4;
      grain(1, r + normal() * (0.3 + 4 * b), a + normal() * (0.001 + 0.04 * b), normal() * (0.1 + 2.6 * b), random(), 0.97 + 1.68 * random(), 0.24 + random() * 0.48, f);
    }
  }
  // The deep field, the packets of an exchange, the wave.
  for (let j = 0; j < 4300; j++) grain(2, 30 + random() * 247, TAU * random(), normal() * 51, 0, 1.1 + random() ** 3 * 2.7, 0.1 + random() ** 3 * 0.62);
  for (let j = 0; j < 6300; j++) grain(3, j % 3, normal(), normal(), (Math.floor(j / 3) + random()) / 2100, 1.25 + random() * 1.93, 0.28 + 0.59 * random());
  for (let j = 0; j < 3000; j++) grain(4, 0, random() * TAU, normal() * (0.16 + random() ** 4 * 1.1), 0, 1.5 + random() * 1.5, 0.87);
  const nodes: Node[] = PEARLS.map((p) => ({
    ring: p.ring,
    angle: p.angle,
    size: p.size,
    lit: p.lit,
    base: LAYOUT.rings[p.ring]!.rx,
    radius: RADII[p.ring]! + normal() * 2.9,
    offset: normal() * 0.12,
    amplitude: random() * 5 + 1,
    phase: random() * TAU,
    sizeEnd: 1.04 + random() * 1.1,
  }));
  return { points: new Float32Array(points), nodes };
}

// ── The way back ─────────────────────────────────────────────────────────────────────────────
/**
 * `p` on its way from `from` to `to` in `span` seconds, `at` seconds in: a cubic Hermite that
 * leaves at the speed `p` already had (so a way turned round mid-glide bends, never breaks) and
 * lands at rest. From rest it is the smooth step, eased in and out.
 */
interface Glide {
  from: number;
  to: number;
  speed: number;
  span: number;
  at: number;
}
function glideAt({ from, to, speed, span, at }: Glide) {
  const s = clamp01(at / span),
    m = speed * span;
  const s2 = s * s,
    s3 = s2 * s;
  return {
    p: (2 * s3 - 3 * s2 + 1) * from + (s3 - 2 * s2 + s) * m + (3 * s2 - 2 * s3) * to,
    speed: ((6 * s2 - 6 * s) * from + (3 * s2 - 4 * s + 1) * m + (6 * s - 6 * s2) * to) / span,
  };
}
/** An angle brought within half a turn of 0. */
const nearest = (a: number) => a - TAU * Math.round(a / TAU);

// ── The engine ───────────────────────────────────────────────────────────────────────────────
export interface ResonanceState {
  /** Reduced motion is asked for: a still, and nothing plays. */
  reduced: boolean;
  /** How far the change from Max has got: 0 is Max's Costellazione, 1 the scene open. */
  progress: number;
  /** Asked to go back to Max (`exit`) and not called back since (`cancelExit`). */
  leaving: boolean;
}
export interface ResonanceOptions {
  /** Plays the change from Max's Costellazione; otherwise it opens already open. */
  entrance: boolean;
  /** Held still (Orchestra is off): drawn, never played. */
  still?: boolean;
  /** The canvas's words, for a screen reader. */
  label: string;
  /** The graphics context is gone: the page shows its still picture instead. */
  onLost?(): void;
}

type UniformValue = number | readonly number[] | Float32Array;
interface Program {
  p: WebGLProgram;
  u(name: string): WebGLUniformLocation | null;
}
interface Target {
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
  w: number;
  h: number;
}

const REDUCE = "(prefers-reduced-motion: reduce)";
const media = (query: string) => (typeof matchMedia === "function" ? matchMedia(query) : undefined);

/**
 * The scene on `host` (its canvas goes there, and the chips of Max's rings), measured by `stage`
 * and themed from it. Null where WebGL 2 is not to be had, or a shader does not compile: nothing
 * is thrown and nothing is left behind, and the page keeps its still picture.
 */
export function createResonance(host: HTMLElement, stage: HTMLElement, options: ResonanceOptions): ResonanceEngine | null {
  let canvas: HTMLCanvasElement | undefined;
  try {
    canvas = document.createElement("canvas");
    // A still picture (reduced motion) must outlive its frame: it is drawn once, not every frame.
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: !!media(REDUCE)?.matches,
    });
    if (!gl || gl.isContextLost()) return null;
    const engine = new ResonanceEngine(gl, canvas, host, stage, options);
    try {
      engine.start();
      return engine;
    } catch {
      engine.dispose();
      return null;
    }
  } catch {
    canvas?.remove();
    return null;
  }
}

export class ResonanceEngine {
  private programs: Program[] = [];
  private shaders: WebGLShader[] = [];
  private buffers: WebGLBuffer[] = [];
  private arrays: WebGLVertexArrayObject[] = [];
  private scene: Target | null = null;
  private blooms: Target[] = [];
  private hdr = false;
  private pField!: Program;
  private pPearl!: Program;
  private pRing!: Program;
  private pBright!: Program;
  private pDown!: Program;
  private pUp!: Program;
  private pComp!: Program;
  private postVAO!: WebGLVertexArrayObject;
  private pearlVAO!: WebGLVertexArrayObject;
  private ringVAO!: WebGLVertexArrayObject;
  private fieldVAO!: WebGLVertexArrayObject;
  private pearlBuf!: WebGLBuffer;
  private pearlData = new Float32Array(PEARL_MAX * PEARL_STRIDE);
  private ringArc: number[] = [];
  private count = 0;
  private nodes: Node[] = [];
  private agents = new Float32Array(9);
  private chips: { ring: (typeof LAYOUT.rings)[number]; level: number; el: HTMLElement }[] = [];
  private view = { W: 0, H: 0, cssW: 0, cssH: 0, dpr: 1 };
  private theme: { bg: Vec3; text: Vec3; light: boolean } = { bg: [0.1, 0.1, 0.1], text: [0.99, 0.99, 0.99], light: false };
  private probe: CanvasRenderingContext2D | null = null;
  private vars = new Map<string, string>();

  private p: number;
  private t: number;
  private hold: number;
  /** `p` gliding to an end of its own (`exit`, `cancelExit`), instead of the change's steady pace. */
  private glide: Glide | null = null;
  /** Asked back to Max: nothing opens it again until `cancelExit`. */
  private leaving = false;
  /** Said once, as the way back lands on Max. */
  private onLeft: (() => void) | null = null;
  /** Whole turns taken off each ring's angle, so the way back unwinds the short way round. */
  private unwind = SPEEDS.map(() => 0);
  private reduced: boolean;
  private frozen: boolean;
  private onScreen = true;
  private shown = true;
  private last = 0;
  private raf = 0;
  private drag: { x: number; y: number; a: number; h: number } | null = null;
  private alt = RESONANCE_ORIZZONTE;
  private az = 0;
  private incline = RESONANCE_ORIZZONTE;
  private heading = 0;
  private disposed = false;
  private undo: (() => void)[] = [];

  constructor(
    private gl: WebGL2RenderingContext,
    readonly canvas: HTMLCanvasElement,
    private host: HTMLElement,
    private stage: HTMLElement,
    private options: ResonanceOptions,
  ) {
    this.reduced = !!media(REDUCE)?.matches;
    this.frozen = !!options.still;
    const settled = this.reduced || this.frozen || !options.entrance;
    this.p = settled ? 1 : 0;
    this.t = settled ? RESONANCE_STILL : 0;
    this.hold = settled ? 0 : HOLD_FIRST;
  }

  /** Everything made, the first frame drawn, the page listened to. Throws where a shader does not compile. */
  start() {
    const { gl, canvas } = this;
    canvas.className = "rs-canvas";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", this.options.label);
    this.pField = this.program(FIELD_VS, FIELD_FS);
    this.pPearl = this.program(PEARL_VS, PEARL_FS);
    this.pRing = this.program(RING_VS, RING_FS);
    this.pBright = this.program(POST_VS, BRIGHT_FS);
    this.pDown = this.program(POST_VS, DOWN_FS);
    this.pUp = this.program(POST_VS, UP_FS);
    this.pComp = this.program(POST_VS, COMPOSITE_FS);
    this.hdr = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    this.geometry();
    this.host.replaceChildren(canvas);
    for (const [level, ring] of LAYOUT.rings.entries()) {
      if (!ring.more) continue;
      const el = document.createElement("div");
      el.className = "rs-chip";
      el.setAttribute("aria-hidden", "true");
      this.host.append(el);
      this.chips.push({ ring, level, el });
    }
    this.listen();
    this.readTheme();
    this.frame();
    this.wake();
  }

  // ── What the page asks ─────────────────────────────────────────────────────────────────────
  get state(): ResonanceState {
    return { reduced: this.reduced, progress: this.p, leaving: this.leaving };
  }
  /**
   * Back to Max (the person chose a size that is numbers): the eye glides home to Orizzonte,
   * facing front, while the change is undone in `RESONANCE_EXIT`, the horizon and its light
   * folding into the centre, the orbits flattening, the pearls settling on Max's rings. On Max
   * `onDone` is said, once, and the scene rests there, drawn, until the page takes it away.
   * Where nothing can play (reduced motion, held still, out of sight, already on Max, gone) it
   * is on Max at once, and `onDone` is said at once: the page never waits on it.
   */
  exit(onDone?: () => void) {
    if (this.disposed) return onDone?.();
    this.leaving = true;
    this.onLeft = onDone ?? null;
    this.drag = null;
    this.incline = RESONANCE_ORIZZONTE;
    this.heading = TAU * Math.round(this.az / TAU);
    // Where the rings are drawn at their whole turn, the turns they have made since are let go.
    if (this.p >= 0.96) this.unwind = SPEEDS.map((w) => w * this.t - nearest(w * this.t));
    if (this.reduced || this.frozen || !this.seen || this.p <= 0) return this.land();
    this.glideTo(0);
    this.wake();
  }
  /** Not back to Max after all («Senza limiti» chosen again on the way): it opens again from where it is, and `onDone` is never said. */
  cancelExit() {
    if (this.disposed || !this.leaving) return;
    this.leaving = false;
    this.onLeft = null;
    if (this.reduced || this.frozen || !this.seen) {
      this.glide = null;
      this.p = 1;
      if (this.reduced) this.t = RESONANCE_STILL;
      this.frame();
    } else this.glideTo(1);
    this.last = 0;
    this.wake();
  }
  /** Held still, or let go again (Orchestra turned off and on). Held on the way back, it is on Max at once. */
  setStill(still: boolean) {
    if (this.frozen === still) return;
    this.frozen = still;
    this.last = 0;
    if (still && this.leaving) return this.land();
    this.wake();
  }
  /**
   * The page itself is shown, or parked out of sight by the native shell (which neither hides
   * the document nor moves the stage off screen): parked, no frame is asked for.
   */
  setShown(shown: boolean) {
    if (this.shown === shown) return;
    this.shown = shown;
    this.last = 0;
    this.wake();
  }
  /** The theme's colours, read again. */
  refresh() {
    this.readTheme();
    this.wake();
  }

  /** Nothing of it stays: no frame, no listener, nothing on the GPU, no element in the page. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    // Gone on the way back: the page that took it away says the rest itself.
    this.onLeft = null;
    this.glide = null;
    for (const off of this.undo.splice(0)) off();
    const { gl } = this;
    try {
      for (const target of [this.scene, ...this.blooms])
        if (target) {
          gl.deleteTexture(target.tex);
          gl.deleteFramebuffer(target.fb);
        }
      for (const vao of this.arrays) gl.deleteVertexArray(vao);
      for (const buffer of this.buffers) gl.deleteBuffer(buffer);
      for (const program of this.programs) gl.deleteProgram(program.p);
      for (const shader of this.shaders) gl.deleteShader(shader);
      // The context itself is given back at once, not when the canvas is collected.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      /* a context already lost has nothing left to delete */
    }
    this.scene = null;
    this.blooms = [];
    this.arrays = [];
    this.buffers = [];
    this.programs = [];
    this.shaders = [];
    for (const chip of this.chips) chip.el.remove();
    this.chips = [];
    this.canvas.width = this.canvas.height = 0;
    this.canvas.remove();
    for (const name of this.vars.keys()) this.stage.style.removeProperty(name);
    this.vars.clear();
  }

  // ── Making ─────────────────────────────────────────────────────────────────────────────────
  private compile(type: number, source: string) {
    const { gl } = this;
    const shader = gl.createShader(type);
    if (!shader) throw new Error("shader");
    this.shaders.push(shader);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(shader)}`);
    return shader;
  }
  private program(vs: string, fs: string): Program {
    const { gl } = this;
    const p = gl.createProgram();
    if (!p) throw new Error("program");
    const where = new Map<string, WebGLUniformLocation | null>();
    const made: Program = {
      p,
      u(name) {
        if (!where.has(name)) where.set(name, gl.getUniformLocation(p, name));
        return where.get(name)!;
      },
    };
    this.programs.push(made);
    gl.attachShader(p, this.compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, this.compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`program: ${gl.getProgramInfoLog(p)}`);
    return made;
  }
  /** Floats and vectors by name; a longer list is an array of vec3. */
  private set(program: Program, values: Record<string, UniformValue>) {
    const { gl } = this;
    for (const name in values) {
      const v = values[name]!,
        at = program.u(name);
      if (at === null) continue;
      if (typeof v === "number") gl.uniform1f(at, v);
      else if (v.length === 2) gl.uniform2f(at, v[0]!, v[1]!);
      else if (v.length === 3) gl.uniform3f(at, v[0]!, v[1]!, v[2]!);
      else if (v.length === 4) gl.uniform4f(at, v[0]!, v[1]!, v[2]!, v[3]!);
      else gl.uniform3fv(at, v);
    }
  }
  private buffer() {
    const buffer = this.gl.createBuffer();
    if (!buffer) throw new Error("buffer");
    this.buffers.push(buffer);
    return buffer;
  }
  private array() {
    const vao = this.gl.createVertexArray();
    if (!vao) throw new Error("vertex array");
    this.arrays.push(vao);
    return vao;
  }
  private geometry() {
    const { gl } = this;
    const quad = this.buffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.postVAO = this.array();
    // The pearls: a quad each, written every frame.
    this.pearlVAO = this.array();
    gl.bindVertexArray(this.pearlVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.pearlBuf = this.buffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pearlBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.pearlData.byteLength, gl.DYNAMIC_DRAW);
    for (const [at, n, off] of [
      [1, 4, 0],
      [2, 4, 16],
      [3, 2, 32],
    ] as const) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, n, gl.FLOAT, false, PEARL_STRIDE * 4, off);
      gl.vertexAttribDivisor(at, 1);
    }
    // The Costellazione's four rings, each a strip around its ellipse.
    const strip: number[] = [];
    for (const ring of LAYOUT.rings) {
      let arc = 0,
        px = ring.rx,
        py = 0;
      for (let n = 0; n <= SEG; n++) {
        const th = (n / SEG) * TAU,
          x = ring.rx * Math.cos(th),
          y = ring.ry * Math.sin(th);
        arc += Math.hypot(x - px, y - py);
        px = x;
        py = y;
        strip.push(th, -1, arc, th, 1, arc);
      }
      this.ringArc.push(arc);
    }
    this.ringVAO = this.array();
    gl.bindVertexArray(this.ringVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(strip), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    // The grains.
    const { points, nodes } = seedField();
    this.nodes = nodes;
    this.count = points.length / 8;
    this.fieldVAO = this.array();
    gl.bindVertexArray(this.fieldVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer());
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    for (let i = 0; i < 2; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16);
    }
    gl.bindVertexArray(null);
  }
  private target(w: number, h: number): Target {
    const { gl } = this;
    const tex = gl.createTexture(),
      fb = gl.createFramebuffer();
    if (!tex || !fb) throw new Error("target");
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, this.hdr ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, this.hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }
  /** The canvas and its targets at the stage's size; false while it has not changed. */
  private resize() {
    const { gl } = this;
    const box = this.stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(2, Math.round(box.width * dpr)),
      H = Math.max(2, Math.round(box.height * dpr));
    if (W === this.view.W && H === this.view.H) return false;
    this.view = { W, H, cssW: box.width, cssH: box.height, dpr };
    this.canvas.width = W;
    this.canvas.height = H;
    for (const target of [this.scene, ...this.blooms])
      if (target) {
        gl.deleteTexture(target.tex);
        gl.deleteFramebuffer(target.fb);
      }
    this.scene = this.target(W, H);
    this.blooms = [];
    for (let w = W >> 1, h = H >> 1; this.blooms.length < 5 && w >= 8 && h >= 8; w >>= 1, h >>= 1) this.blooms.push(this.target(w, h));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }

  // ── The theme ──────────────────────────────────────────────────────────────────────────────
  /**
   * The text colour around the stage, and the ground under it as one opaque colour: the
   * backgrounds of whatever is behind it, since a style's fill may let the page show through.
   * Read from the stage's parent: the stage itself wears the scene's colours (`overlay`).
   */
  private readTheme() {
    this.probe ??= (() => {
      try {
        return document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      } catch {
        return null;
      }
    })();
    const around = this.stage.parentElement ?? this.stage;
    const layers: Rgba[] = [];
    for (let el: Element | null = around; el; el = el.parentElement) {
      const colour = parseColour(getComputedStyle(el).backgroundColor, this.probe);
      if (!colour || colour[3] <= 0) continue;
      layers.push(colour);
      if (colour[3] >= 0.999) break;
    }
    const text = parseColour(getComputedStyle(around).color, this.probe);
    const fallback: Vec3 = text && 0.2126 * text[0] + 0.7152 * text[1] + 0.0722 * text[2] < 0.5 ? [1, 1, 1] : [0.08, 0.08, 0.08];
    const bg = composite(layers, fallback);
    this.theme = {
      bg,
      text: text ? [text[0], text[1], text[2]] : [0.99, 0.99, 0.99],
      light: 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2] > 0.5,
    };
  }
  /** What is drawn over the scene (the pill, the chips) takes its colours from it, as it darkens. */
  private overlay(dark: number, ink: Vec3, bg: Vec3, p: number, rot: number[], k: number, cy: number, ci: number) {
    const said: Record<string, string> = {
      "--rs-ink": rgb(ink, 1),
      "--rs-muted": rgb(ink, 0.67),
      "--rs-line": rgb(ink, 0.14),
      "--rs-chip": rgb(bg, 1),
      "--rs-pill": rgb(mix3(this.theme.bg, [0.054, 0.058, 0.069], dark), 0.79),
    };
    for (const name in said)
      if (this.vars.get(name) !== said[name]) {
        this.vars.set(name, said[name]!);
        this.stage.style.setProperty(name, said[name]!);
      }
    for (const chip of this.chips) {
      if (p >= 0.16 && chip.el.style.opacity === "0") continue;
      const ang = chip.ring.label + rot[chip.level]!,
        rad = chip.ring.rx * k;
      if (!chip.el.textContent) chip.el.textContent = `+${chip.ring.more}`;
      chip.el.style.opacity = String(1 - smooth(0.015, 0.16, p));
      chip.el.style.transform = `translate(${this.view.cssW / 2 + Math.cos(ang) * rad}px,${cy + Math.sin(ang) * rad * ci}px) translate(-50%,-50%)`;
    }
  }

  // ── A frame ────────────────────────────────────────────────────────────────────────────────
  private frame() {
    if (this.disposed || this.gl.isContextLost()) return;
    this.draw(this.p, this.t, this.alt, this.az);
  }
  private draw(p: number, t: number, alt: number, az: number) {
    this.resize();
    const { gl, theme } = this;
    const scene = this.scene!,
      blooms = this.blooms;
    const { W, H, dpr, cssW, cssH } = this.view,
      res = [W, H];
    const look = resonanceView(cssW, cssH, p, alt, az);
    const { expand, dark, open, ci, si, yaw, perspective } = look;
    const k = look.k * dpr,
      cy = look.cy;
    const center = [W * 0.5, cy * dpr];
    const ink = mix3(theme.text, [0.99, 0.99, 1], dark),
      bg = mix3(theme.bg, [0.019, 0.024, 0.036], dark);
    // The rings turn with the music once open, and are back at Max's angles as it closes.
    const rot = SPEEDS.map((w, l) => (w * t - this.unwind[l]!) * (1 - smooth(0.96, 0.075, p)));
    this.overlay(dark, ink, bg, p, rot, k / dpr, cy, ci);

    const { music, bar, u, send, phase, completion, approach, launch, flash, wave, trace, drawIn } = resonanceBeat(t);
    const initial = Math.exp(-(((p - 0.295) / 0.118) ** 2));
    const core = lerp(
      ROOT_R,
      10.1 +
        0.23 * Math.sin(2.1 * t) +
        launch * (completion ? 3.7 : 1.55) +
        (flash - launch * (completion ? 1.52 : 1)) * (approach ? 2.43 : 1.55) +
        initial * 3.1 -
        drawIn * (approach ? 8.7 : 4.7),
      open,
    );
    const group: readonly number[] = TRIADS[bar % TRIADS.length]!,
      agents = this.agents;
    agents.fill(0);
    const pearls = this.nodes
      .map((node, id) => {
        const l = node.ring,
          v = smooth(0.07 + l * 0.07, 0.81 + l * 0.06, p);
        const turn = node.angle + rot[l]! + v * node.offset;
        const r = lerp(node.base, node.radius, v) * (1 - 0.067 * Math.sin(TAU * smooth(0.0, 0.68, p)) * (1 - v));
        const h = node.amplitude * Math.sin(turn * 2 + node.phase + t * 0.22) * v;
        const index = group.indexOf(id);
        if (index >= 0) agents.set([r, turn, h], index * 3);
        const echo = completion ? Math.exp(-(((r - wave) / 15) ** 2)) : 0;
        const signal = index >= 0 ? smooth(0.32, 0.418, u) * (1 - smooth(0.54, 0.65, u)) : echo * 0.91;
        const a = turn + yaw;
        const depth = r * Math.sin(a) * si + h * ci;
        const zoom = 1 / (1 - perspective * depth);
        const x = center[0]! + Math.cos(a) * r * k * zoom,
          y = center[1]! + (Math.sin(a) * r * ci - h * si) * k * zoom;
        const lit = node.lit ? 1 : smooth(0.09 + 0.057 * l, 0.27 + 0.057 * l, p);
        const focus = smooth(-120, 110, depth);
        const main = node.lit || id % 5 === 0;
        const rr = node.sizeEnd * (main ? 1 : 0.53) * (0.8 + 0.24 * focus) + signal * 0.92;
        const radius = lerp(node.size * LOOK * 0.5, rr, v) * k * zoom;
        const alpha = lerp(1, Math.min(1, (main ? 0.76 : 0.41) + 0.29 * focus + signal), v);
        return { x, y, depth, radius, lit, alpha, glow: 1 + signal * 1.21 };
      })
      .sort((a, b) => a.depth - b.depth);

    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const ringAlpha = 1 - smooth(0.064, 0.39, p);
    if (ringAlpha > 0) {
      gl.useProgram(this.pRing.p);
      gl.bindVertexArray(this.ringVAO);
      this.set(this.pRing, { uRes: res, uCenter: center, uTilt: [ci, si], uK: k, uScale: 1, uShadowPx: 0, uKk: k, uRad: dpr, uGeo: dpr });
      LAYOUT.rings.forEach((ring, l) => {
        const dot = ring.more > 0 ? 1 : smooth(0.04, 0.31, p);
        const alpha = ringAlpha * lerp(0.156, 0.38, dot);
        const total = this.ringArc[l]! * k;
        this.set(this.pRing, {
          uR: ring.rx,
          uRot: rot[l]!,
          uDot: dot,
          uHalf: 0.75 * dpr,
          uPeriod: total / Math.max(1, Math.round(total / (4 * dpr))),
          uCol: [...ink.map((x) => x * alpha), alpha],
        });
        gl.drawArrays(gl.TRIANGLE_STRIP, l * (SEG + 1) * 2, (SEG + 1) * 2);
      });
    }
    if (p > 0.02) {
      gl.useProgram(this.pField.p);
      gl.bindVertexArray(this.fieldVAO);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.set(this.pField, {
        res,
        center,
        k,
        ratio: dpr * (k / dpr / 2.95) ** 0.75,
        yaw,
        tilt: [ci, si],
        perspective,
        time: t,
        birth: smooth(0.04, 1, p),
        open,
        flash,
        wave: music > 0 ? wave : 17 + 180 * smooth(0.18, 0.78, p),
        sync: completion || music === 0 ? 1 : 0,
        "agents[0]": agents,
        gesture: [music > 0 ? phase : -1, send ? 1 : 0],
      });
      gl.drawArrays(gl.POINTS, 0, this.count);
    }
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    pearls.forEach(({ x, y, depth, alpha, radius, lit, glow }, i) => {
      this.pearlData.set([x, y, depth, alpha, radius, 1, lit, glow, 1, 0], i * PEARL_STRIDE);
    });
    gl.useProgram(this.pPearl.p);
    gl.bindVertexArray(this.pearlVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pearlBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pearlData, 0, pearls.length * PEARL_STRIDE);
    this.set(this.pPearl, {
      uRes: res,
      uPad: 26 * dpr,
      uCenter: center,
      uShadowPx: core * k,
      uKk: k,
      uGlowPx: lerp(5.5, (1.55 * k) / dpr, expand) * dpr,
      uGlowGain: lerp(theme.light ? 0.2 : 0.36, 0.39, dark),
      uLit: mix3(theme.text, [1.55, 1.61, 1.69], dark),
      uUnlit: mix3(bg, ink, 0.085),
      uGlowCol: mix3(theme.light ? [0.12, 0.43, 0.9] : [0.43, 0.67, 1], [0.49, 0.68, 1], dark),
    });
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, pearls.length);
    // Its light, spread.
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.postVAO);
    gl.activeTexture(gl.TEXTURE0);
    const pass = (program: Program, from: Target, to: Target, hp: readonly [number, number]) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fb);
      gl.viewport(0, 0, to.w, to.h);
      gl.useProgram(program.p);
      gl.bindTexture(gl.TEXTURE_2D, from.tex);
      gl.uniform1i(program.u("uTex"), 0);
      gl.uniform2f(program.u("uHp"), hp[0], hp[1]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 3);
    };
    if (blooms.length) {
      gl.useProgram(this.pBright.p);
      gl.uniform2f(this.pBright.u("uThr"), 0.7, 0.3);
      pass(this.pBright, scene, blooms[0]!, [0.5 / blooms[0]!.w, 0.5 / blooms[0]!.h]);
      for (let i = 1; i < blooms.length; i++) pass(this.pDown, blooms[i - 1]!, blooms[i]!, [0.5 / blooms[i]!.w, 0.5 / blooms[i]!.h]);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      for (let i = blooms.length - 1; i > 0; i--) pass(this.pUp, blooms[i]!, blooms[i - 1]!, [0.5 / blooms[i]!.w, 0.5 / blooms[i]!.h]);
      gl.disable(gl.BLEND);
    }
    // The stage.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(this.pComp.p);
    gl.bindTexture(gl.TEXTURE_2D, scene.tex);
    gl.uniform1i(this.pComp.u("uScene"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, blooms.length ? blooms[0]!.tex : scene.tex);
    gl.uniform1i(this.pComp.u("uBloom"), 1);
    gl.activeTexture(gl.TEXTURE0);
    this.set(this.pComp, { bg, ink, res, center, k, ratio: dpr, bloom: 0.265 * open, core, open, flash: flash + initial, time: t, trace });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  // ── The clock ──────────────────────────────────────────────────────────────────────────────
  /** Plays: motion allowed, not held still, and not resting on Max after the way back. */
  private get playing() {
    return !this.reduced && !this.frozen && (!this.leaving || !!this.glide);
  }
  /** In sight: the window shown, the page not parked, the stage on screen. */
  private get seen() {
    return !document.hidden && this.onScreen && this.shown;
  }
  /**
   * A frame is asked for, unless one is, or the scene is out of sight. Out of sight on the way
   * back, nobody sees it go: it is on Max at once.
   */
  private wake() {
    if (this.disposed) return;
    if (!this.seen) {
      if (this.leaving && this.glide) this.land();
      return;
    }
    if (!this.raf) this.raf = requestAnimationFrame(this.loop);
  }
  private loop = (now: number) => {
    this.raf = 0;
    if (this.disposed) return;
    if (!this.seen) {
      this.last = 0;
      if (this.leaving && this.glide) this.land();
      return;
    }
    const dt = this.last ? Math.min(0.06, (now - this.last) / 1000) : 0;
    this.last = now;
    // The eye glides to where it is asked; without motion it is there at once.
    const follow = this.reduced ? 1 : 1 - Math.exp(-dt * (this.drag ? 19 : 5));
    this.alt += follow * (this.incline - this.alt);
    this.az += follow * (this.heading - this.az);
    if (this.playing) {
      if (this.glide) {
        // Landed on Max: drawn, said, and nothing more is asked.
        if (this.step(dt)) return;
      } else if (this.hold > 0) this.hold -= dt;
      else this.p = Math.min(1, this.p + dt / RESONANCE_CHANGE);
      // The music slows as the scene closes, as it quickened as it opened.
      this.t += dt * smooth(0, 0.27, this.p);
    }
    this.frame();
    // Another frame only while the eye still moves or the music plays: at rest nothing is asked of the page.
    if (Math.abs(this.incline - this.alt) + Math.abs(this.heading - this.az) > 0.0001 || this.playing) this.wake();
    else this.last = 0;
  };
  /** `p` sets off for `to` at the speed it has, in a time by the way it has to go. */
  private glideTo(to: number) {
    const speed = this.glide ? glideAt(this.glide).speed : 0;
    this.hold = 0;
    this.glide = { from: this.p, to, speed, span: RESONANCE_EXIT * Math.max(0.35, Math.sqrt(Math.abs(to - this.p))), at: 0 };
  }
  /** `dt` more of the glide; true once it has landed on Max. */
  private step(dt: number) {
    const glide = this.glide!;
    glide.at = Math.min(glide.span, glide.at + dt);
    this.p = clamp01(glideAt(glide).p);
    if (glide.at < glide.span) return false;
    this.p = glide.to;
    this.glide = null;
    if (!this.leaving) return false;
    this.land();
    return true;
  }
  /**
   * On Max, the way back over: the eye home, the last frame drawn (Max's Costellazione, as the
   * page draws it), `onDone` said once. Nothing more is asked until the page takes it away.
   */
  private land() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.glide = null;
    this.p = 0;
    this.hold = 0;
    this.drag = null;
    this.alt = this.incline;
    this.az = this.heading;
    this.last = 0;
    this.frame();
    const done = this.onLeft;
    this.onLeft = null;
    done?.();
  }
  /** Reduced motion turned on or off: on, the scene is its still at once (on Max, if it was on its way back). */
  private motion = () => {
    this.reduced = !!media(REDUCE)?.matches;
    this.last = 0;
    if (this.reduced) {
      if (this.leaving) return this.land();
      this.glide = null;
      this.p = 1;
      this.t = RESONANCE_STILL;
      this.hold = 0;
    }
    this.wake();
  };

  // ── The page ───────────────────────────────────────────────────────────────────────────────
  private listen() {
    const { canvas, stage } = this;
    const on = <T extends EventTarget>(target: T | undefined, type: string, fn: (event: never) => void) => {
      if (!target?.addEventListener) return;
      target.addEventListener(type, fn as EventListener);
      this.undo.push(() => target.removeEventListener(type, fn as EventListener));
    };
    // A hand turns the scene to look at it; on its way back to Max it is not turned.
    on(canvas, "pointerdown", (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0 || this.leaving) return;
      this.drag = { x: e.clientX, y: e.clientY, a: this.az, h: this.alt };
      canvas.setPointerCapture(e.pointerId);
    });
    on(canvas, "pointermove", (e: PointerEvent) => {
      if (!this.drag || !e.isPrimary) return;
      this.heading = this.drag.a + (e.clientX - this.drag.x) * 0.008;
      this.incline = Math.max(-1.57, Math.min(1.57, this.drag.h + (e.clientY - this.drag.y) * 0.006));
      this.wake();
    });
    on(canvas, "lostpointercapture", () => {
      this.drag = null;
      this.wake();
    });
    on(canvas, "webglcontextlost", (e: Event) => {
      e.preventDefault();
      if (this.disposed) return;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.options.onLost?.();
    });
    const again = () => {
      this.last = 0;
      this.wake();
    };
    on(document, "visibilitychange", again);
    on(media(REDUCE), "change", this.motion);
    const theme = () => this.refresh();
    on(media("(prefers-color-scheme: dark)"), "change", theme);
    if (typeof ResizeObserver === "function") {
      const size = new ResizeObserver(() => this.wake());
      size.observe(stage);
      this.undo.push(() => size.disconnect());
    }
    if (typeof IntersectionObserver === "function") {
      const sight = new IntersectionObserver((entries) => {
        this.onScreen = entries[entries.length - 1]!.isIntersecting;
        again();
      });
      sight.observe(stage);
      this.undo.push(() => sight.disconnect());
    }
    // The theme is a class and a style on the page's root and body: either changing is a new theme.
    if (typeof MutationObserver === "function") {
      const look = new MutationObserver(theme);
      for (const el of [document.documentElement, document.body]) if (el) look.observe(el, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
      this.undo.push(() => look.disconnect());
    }
  }
}
