/**
 * The voice orb: five kinds, each a WebGL2 shader of our own (none of Codex's
 * code or texture), coloured by a palette (voice/looks.ts). Mist, the first one,
 * is a blue sky with white clouds; the others are in ORB_TYPE_INFO. Every kind
 * moves the same way: sizes and timings follow what Codex's orb does (orb spec
 * §1.4): disc 0.68 of the canvas at rest, up to 0.75 speaking, a 5.9 s breath,
 * 0.28 s state easing, 0.09/0.30 s level attack/release. The circle stays
 * perfect: the voice that speaks quickens the texture, the person's voice stirs
 * it near the rim. One draw a frame, nothing allocated per frame.
 */
import type { OrbPalette, OrbType } from "@cadrega/contracts";
import type { VoiceLevels } from "./session";
import { ORB_PALETTE_INFO, STILLS_RESTORED, rgb, type OrbLook } from "./looks";

const VERTEX = `#version 300 es
in vec2 aPosition;
out vec2 vPos;
void main() {
  vPos = aPosition;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

/** What every kind shares: its inputs and a smooth value noise. */
const HEAD = `#version 300 es
precision highp float;
in vec2 vPos;
out vec4 outColor;
uniform float uScale;
uniform float uTime;
uniform float uAmp;
uniform float uWarp;
uniform float uLevel;
uniform float uAlpha;
uniform vec3 uDeep;
uniform vec3 uMid;
uniform vec3 uLight;

// Smooth value noise (quintic), so the clouds stay silky at low frequency.
float hash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 19.19);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float field(vec2 p) {
  return 0.56 * noise(p) + 0.29 * noise(p * 2.03 + 11.7) + 0.15 * noise(p * 4.11 - 5.3);
}
mat2 rot(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c);
}
`;

/** The perfect circle, anti-aliased by its own slope; uv is the disc's own -1…1. */
const DISC = `
  float r = length(vPos);
  float d = r - uScale;
  float aa = max(fwidth(d), 1e-5);
  float shape = 1.0 - smoothstep(-aa, aa, d + aa * 0.5);
  if (shape <= 0.0) {
    outColor = vec4(0.0);
    return;
  }
  vec2 uv = vPos / uScale;
  // A sphere: the texture bulges a little towards the middle.
  float z = sqrt(max(0.0, 1.0 - dot(uv, uv)));`;

const FRAGMENTS: Record<OrbType, string> = {
  // The first orb, as it was: long diagonal streaks of cloud, deep blue up and left.
  mist: `${HEAD}
void main() {${DISC}
  vec2 s = uv * (0.82 + 0.18 * z);
  float t = uTime * 0.045;
  // Long diagonal streaks, like wind-blown watercolour.
  vec2 q = rot(-0.62) * s;
  vec2 p = vec2(q.x * 0.5, q.y * 1.15);
  vec2 w = vec2(field(p * 0.8 + vec2(t, -0.6 * t)), field(p * 0.8 + vec2(-0.5 * t, 0.8 * t) + 7.3)) - 0.5;
  // The person's voice stirs the texture near the rim, never the circle itself.
  float rim = smoothstep(0.55, 1.0, length(uv)) * uWarp;
  vec2 pp = p + w * (0.42 * uAmp) + rim * vec2(w.y, -w.x) * 1.2;
  float a = field(pp * 0.95 + vec2(0.0, 0.55 * t));
  float b = field(pp * 1.45 + vec2(-0.35 * t, 0.0) + 3.7);
  float c = field(pp * 0.6 + vec2(0.2 * t, -0.3 * t) + 9.1);
  // Fine wind-blown wisps inside the light, never a pattern of their own.
  float wisps = noise(vec2(pp.x * 2.2, pp.y * 9.0) + vec2(t * 1.3, 0.0));
  // Deeper blue up and to the left, the light pooling low and right.
  float bias = 0.24 * (uv.y * 0.85 - uv.x * 0.4) + 0.05;
  float v = (a + b + c) / 3.0 - bias;
  vec3 col = uDeep;
  col = mix(col, uMid, smoothstep(0.26, 0.48, v));
  col = mix(col, uLight, smoothstep(0.38, 0.56, v));
  col = mix(col, vec3(1.0), smoothstep(0.5, 0.7, v + (wisps - 0.5) * 0.1) * 0.62);
  outColor = vec4(col * shape, shape) * uAlpha;
}`,

  // Wide glossy folds, like satin in a slow draught: they sway, and the light slides along their crests.
  silk: `${HEAD}
void main() {${DISC}
  vec2 s = uv * (0.82 + 0.18 * z);
  float t = uTime * 0.05;
  float rim = smoothstep(0.55, 1.0, length(uv)) * uWarp;
  vec2 q = rot(0.38) * s;
  vec2 w = vec2(field(q * 0.7 + vec2(t, -0.5 * t)), field(q * 0.7 + vec2(-0.6 * t, 0.7 * t) + 4.1)) - 0.5;
  vec2 p = q + w * (0.5 * uAmp) + rim * vec2(w.y, -w.x) * 1.5;
  // A cloth of two families of folds: its height and its slope, so the light can fall on it.
  float a1 = p.x * 2.1 + t * 1.9;
  float u1 = p.y * 4.0 + 1.5 * sin(a1) + t * 1.1;
  float a2 = p.y * 1.7 - t * 1.4;
  float u2 = p.x * 2.6 - p.y * 1.1 + 1.1 * sin(a2) - t * 0.9;
  float h = 0.62 * sin(u1) + 0.38 * sin(u2);
  vec2 g = 0.62 * cos(u1) * vec2(3.15 * cos(a1), 4.0) + 0.38 * cos(u2) * vec2(2.6, -1.1 + 1.87 * cos(a2));
  vec3 n = normalize(vec3(-g * 0.16, 1.0));
  vec3 L = normalize(vec3(-0.5, 0.62, 0.62));
  float diffuse = clamp(dot(n, L), 0.0, 1.0);
  float sheen = pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, 1.0)), 0.0), 12.0);
  float v = 0.5 + 0.5 * h;
  vec3 col = mix(uDeep, uMid, smoothstep(0.05, 0.75, v));
  col = mix(col, uLight, smoothstep(0.62, 1.0, v) * 0.75);
  col *= 0.74 + 0.4 * diffuse;
  col = mix(col, vec3(1.0), sheen * 0.42);
  // Lit from the top left, a little shade low and right, as a sphere is.
  float lit = dot(normalize(vec3(uv, z + 0.35)), normalize(vec3(-0.45, 0.55, 0.7)));
  col *= 0.93 + 0.1 * lit;
  outColor = vec4(min(col, 1.0) * shape, shape) * uAlpha;
}`,

  // Curtains of light over a night sky: rays that drift sideways and fade upwards; speaking, they brighten and dance.
  aurora: `${HEAD}
void main() {${DISC}
  vec2 s = uv * (0.86 + 0.14 * z);
  float t = uTime * 0.04;
  float rim = smoothstep(0.55, 1.0, length(uv)) * uWarp;
  // The night: the deep tone pressed down, a breath lighter low.
  vec3 night = uDeep * 0.24 + vec3(0.012, 0.014, 0.022);
  night = mix(night, uDeep * 0.44, smoothstep(0.2, -1.1, s.y));
  // The folds wander with height and time; the person's voice ripples them near the rim.
  float sway = field(vec2(s.y * 0.8 + 3.0, t * 0.8)) - 0.5;
  float x = s.x * 1.15 + sway * 0.7 * uAmp + rim * (sway + 0.3) * 2.4;
  float band = field(vec2(x * 1.1 - t * 0.9, t * 0.35));
  float rays = noise(vec2(x * 7.0 + t * 0.5, s.y * 0.3 + t * 0.25));
  float curtain = smoothstep(0.3, 0.7, band) * (0.55 + 0.45 * rays);
  // Each fold hangs to its own height: bright along its foot, fading as it rises.
  float foot = -0.4 + 0.75 * (field(vec2(x * 0.9 + 1.7, t * 0.5)) - 0.5);
  float h = s.y - foot;
  float profile = smoothstep(-0.3, 0.02, h) * exp(-max(h, 0.0) * 1.55);
  float glow = curtain * profile * (0.92 + 0.5 * (uAmp - 1.0));
  // The light tone at the foot, the middle one higher, the deep one lifted at the top.
  vec3 tint = mix(uLight, uMid, smoothstep(0.0, 0.45, h));
  tint = mix(tint, mix(uMid, min(uDeep * 1.4, 1.0), 0.6), smoothstep(0.4, 1.1, h));
  vec3 col = night + tint * glow * 1.15;
  col = mix(col, vec3(1.0), clamp(glow * glow * glow, 0.0, 0.4) * smoothstep(0.3, -0.05, h));
  // A thin lit edge, so the disc reads on a dark page.
  col = mix(col, uLight, pow(1.0 - z, 4.0) * 0.3);
  outColor = vec4(min(col, 1.0) * shape, shape) * uAlpha;
}`,

  // A light inside frosted glass: a soft core that drifts and swells with the voice, and a lit rim.
  halo: `${HEAD}
void main() {${DISC}
  float t = uTime * 0.05;
  vec2 s = uv * (0.85 + 0.15 * z);
  float rim = smoothstep(0.55, 1.0, length(uv)) * uWarp;
  vec2 w = vec2(field(s * 1.05 + vec2(t, -0.7 * t)), field(s * 1.05 + vec2(-0.8 * t, 0.5 * t) + 6.3)) - 0.5;
  vec2 p = s + w * (0.32 * uAmp) + rim * vec2(w.y, -w.x) * 1.6;
  // The light wanders slowly around a point a little up and left of the middle.
  vec2 c = vec2(-0.1, 0.12) + 0.13 * vec2(cos(t * 1.3), sin(t * 1.7));
  float dc = length(p - c);
  float core = exp(-dc * dc * (2.1 - 0.9 * uLevel));
  float haze = field(p * 1.3 + vec2(0.0, t * 1.3) + 2.0);
  float v = core * (0.8 + 0.36 * haze);
  vec3 col = mix(uDeep, uMid, smoothstep(0.08, 0.55, v));
  col = mix(col, uLight, smoothstep(0.45, 0.9, v));
  col = mix(col, vec3(1.0), smoothstep(0.8, 1.15, v) * 0.5);
  // The rim catches the light; the person's voice makes it shimmer.
  float fres = pow(1.0 - z, 2.6);
  float shimmer = noise(normalize(uv + 1e-4) * 2.4 + vec2(t * 3.0, -t * 2.0));
  col = mix(col, uLight, fres * (0.42 + 0.3 * shimmer + 2.5 * rim));
  outColor = vec4(min(col, 1.0) * shape, shape) * uAlpha;
}`,

  // Iridescent colours turning slowly around the middle, milky as an opal; a soft gleam up and left.
  opal: `${HEAD}
void main() {${DISC}
  float t = uTime * 0.04;
  vec2 s = uv * (0.8 + 0.2 * z);
  // A slow vortex: it turns more near the middle than at the edge.
  float r2 = dot(s, s);
  vec2 q = rot(t * 1.1 + 1.2 * (1.0 - r2)) * s;
  float rim = smoothstep(0.55, 1.0, length(uv)) * uWarp;
  vec2 w = vec2(field(q * 0.7 + 1.3), field(q * 0.7 + 7.7)) - 0.5;
  q += w * (0.5 * uAmp) + rim * vec2(w.y, -w.x) * 1.5;
  // The colour's phase, from how the surface faces you and from the swirl: the
  // three tones take turns around a circle, so no band ever ends in an edge.
  float k = 6.2832 * (1.0 * (1.0 - z) + 1.5 * field(q * 0.7 + vec2(t, -t)) + 0.2 * q.x + 0.12 * q.y);
  vec3 wt = pow(0.5 + 0.5 * cos(vec3(k, k - 2.0944, k - 4.1888)), vec3(2.0));
  vec3 col = (wt.x * uDeep + wt.y * uMid + wt.z * uLight) / (wt.x + wt.y + wt.z + 1e-3);
  // Milky towards the rim, where a faint play of colour runs, as in an opal; the
  // very edge a shade deeper, so a pale opal keeps its outline on a white page.
  float fres = pow(1.0 - z, 1.8);
  col = mix(col, vec3(1.0), 0.05 + 0.13 * fres);
  col += 0.09 * fres * (cos(6.2832 * (0.6 * k / 6.2832 + vec3(0.0, 0.33, 0.67))) * 0.5 + 0.5 - 0.5);
  float gleam = pow(max(0.0, dot(normalize(vec3(uv, z)), normalize(vec3(-0.5, 0.6, 0.65)))), 16.0);
  col = mix(col, vec3(1.0), gleam * 0.4);
  col = mix(col, uDeep, pow(1.0 - z, 7.0) * 0.45);
  outColor = vec4(min(col, 1.0) * shape, shape) * uAlpha;
}`,
};

const UNIFORMS = ["uScale", "uTime", "uAmp", "uWarp", "uLevel", "uAlpha", "uDeep", "uMid", "uLight"] as const;
type Uniforms = Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
interface Program {
  program: WebGLProgram;
  u: Uniforms;
}

/** One frame's inputs, shared by every kind. */
export interface OrbFrame {
  scale: number;
  time: number;
  amp: number;
  warp: number;
  level: number;
  alpha: number;
}

/** Three tones as the shaders take them. */
export interface Tones {
  deep: Float32Array;
  mid: Float32Array;
  light: Float32Array;
}
export function tones(palette: OrbPalette, into?: Tones): Tones {
  const p = ORB_PALETTE_INFO[palette],
    t = into ?? { deep: new Float32Array(3), mid: new Float32Array(3), light: new Float32Array(3) };
  t.deep.set(rgb(p.deep));
  t.mid.set(rgb(p.mid));
  t.light.set(rgb(p.light));
  return t;
}

/**
 * One WebGL2 context and its programs, one per kind, compiled the first time a
 * kind is drawn. Every program takes the quad at attribute 0, so one buffer
 * serves them all.
 */
export class OrbRenderer {
  private programs = new Map<OrbType, Program | null>();
  constructor(readonly gl: WebGL2RenderingContext) {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }
  /** The kind's program, or null when this GPU cannot build it. */
  program(type: OrbType): Program | null {
    if (this.programs.has(type)) return this.programs.get(type)!;
    const gl = this.gl;
    let made: Program | null = null;
    const program = gl.createProgram();
    let ok = !!program;
    for (const [kind, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENTS[type]],
    ] as const) {
      if (!ok) break;
      const shader = gl.createShader(kind)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      ok = !!gl.getShaderParameter(shader, gl.COMPILE_STATUS);
      if (ok) gl.attachShader(program!, shader);
    }
    if (ok && program) {
      gl.bindAttribLocation(program, 0, "aPosition");
      gl.linkProgram(program);
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const u = {} as Uniforms;
        for (const name of UNIFORMS) u[name] = gl.getUniformLocation(program, name);
        made = { program, u };
      }
    }
    this.programs.set(type, made);
    return made;
  }
  /** One frame, the whole canvas. False when the kind cannot be drawn here. */
  draw(type: OrbType, f: OrbFrame, colours: Tones, width: number, height: number) {
    const gl = this.gl;
    if (gl.isContextLost()) return false;
    const p = this.program(type);
    if (!p) return false;
    gl.useProgram(p.program);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(p.u.uScale, f.scale);
    gl.uniform1f(p.u.uTime, f.time);
    gl.uniform1f(p.u.uAmp, f.amp);
    gl.uniform1f(p.u.uWarp, f.warp);
    gl.uniform1f(p.u.uLevel, f.level);
    gl.uniform1f(p.u.uAlpha, f.alpha);
    gl.uniform3fv(p.u.uDeep, colours.deep);
    gl.uniform3fv(p.u.uMid, colours.mid);
    gl.uniform3fv(p.u.uLight, colours.light);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return true;
  }
}

/**
 * A context can be lost (a GPU reset, the browser's limit of about sixteen
 * contexts) and given back. Its programs and buffer die with it: on loss they are
 * dropped and the browser is asked for the context back (preventDefault), and
 * when it comes back a new renderer builds them again. Returns the unwatch.
 */
function keepThroughLoss(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, set: (renderer: OrbRenderer | null) => void) {
  const lost = (event: Event) => {
    event.preventDefault();
    set(null);
  };
  const restored = () => set(new OrbRenderer(gl));
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);
  return () => {
    canvas.removeEventListener("webglcontextlost", lost);
    canvas.removeEventListener("webglcontextrestored", restored);
  };
}

export type OrbPhase = "inactive" | "starting" | "active" | "stopping";

const ease = (cur: number, target: number, dt: number, attack: number, release: number) =>
  cur + (target - cur) * (1 - Math.exp(-dt / (target > cur ? attack : release)));
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerp3 = (out: Float32Array, a: Float32Array, b: Float32Array, k: number) => {
  for (let i = 0; i < 3; i++) out[i] = a[i]! + (b[i]! - a[i]!) * k;
};
/** A palette fades into the next in 0.45 s; a kind dips out and back in 0.36 s. */
const PALETTE_FADE = 0.45,
  TYPE_OUT = 0.14,
  TYPE_IN = 0.22;

/** One orb on one canvas. `mini` fills the canvas (the pill); otherwise the canvas is the box × 152/112. */
export class Orb {
  private gl: WebGL2RenderingContext | null;
  private renderer?: OrbRenderer;
  private unwatch?: () => void;
  private w = { listen: 0, speak: 0, think: 0 };
  private out = 0;
  private drive = 0;
  private warp = { x: 0, v: 0 };
  private time = 350;
  private clock = 0;
  private speaking = false;
  private quietSince = 0;
  private last = performance.now();
  private type: OrbType;
  private nextType: OrbType | null = null;
  private alpha = 1;
  private palette: OrbPalette;
  private colours = tones("sky");
  private from = tones("sky");
  private to = tones("sky");
  private blend = 1;
  private f: OrbFrame = { scale: 0, time: 0, amp: 1, warp: 0, level: 0, alpha: 1 };
  /** Frames drawn so far: a look that comes before the orb has really shown is no change to watch. */
  private drawn = 0;
  phase: OrbPhase = "active";
  /** prefers-reduced-motion: the texture holds still and nothing breathes; the size still follows the voice. */
  reduced = false;
  constructor(
    private canvas: HTMLCanvasElement,
    private mini = false,
    look: OrbLook = { type: "mist", palette: "sky" },
  ) {
    this.type = look.type;
    this.palette = look.palette;
    tones(look.palette, this.colours);
    this.gl = canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false });
    if (this.gl) {
      this.renderer = new OrbRenderer(this.gl);
      // A kind this GPU cannot build falls back to Mist; without Mist there is no orb.
      if (!this.renderer.program(this.type)) this.type = "mist";
      this.unwatch = keepThroughLoss(canvas, this.gl, (renderer) => {
        this.renderer = renderer ?? undefined;
        if (renderer && !renderer.program(this.type)) this.type = "mist";
      });
    }
  }
  get ok() {
    return !!this.renderer?.program(this.type);
  }
  /** Another look: the colours fade into the new ones, a new kind dips out and back. */
  setLook(look: OrbLook) {
    // A look that comes while the orb is new (the settings read just after it showed) is no change to watch.
    const instant = this.reduced || this.drawn < 20;
    if (look.palette !== this.palette) {
      this.palette = look.palette;
      if (instant) {
        tones(look.palette, this.colours);
        this.blend = 1;
      } else {
        this.from.deep.set(this.colours.deep);
        this.from.mid.set(this.colours.mid);
        this.from.light.set(this.colours.light);
        tones(look.palette, this.to);
        this.blend = 0;
      }
    }
    // While the context is lost the kind is checked when it comes back.
    const type = !this.renderer || this.renderer.program(look.type) ? look.type : "mist";
    if (type !== (this.nextType ?? this.type)) {
      if (instant) {
        this.type = type;
        this.nextType = null;
        this.alpha = 1;
      } else this.nextType = type;
    }
  }
  /** After a pause (off screen, a hidden window): the next frame does not jump. */
  resume(now = performance.now()) {
    this.last = now;
  }
  /** One frame, from the call's levels. */
  frame(levels: VoiceLevels, now = performance.now()) {
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.drawn++;
    if (!this.reduced) this.clock += dt;
    // Speaking: the voice's level crosses 0.08, quiet again after 300 ms under 0.04.
    if (levels.out >= 0.08) {
      this.speaking = true;
      this.quietSince = 0;
    } else if (levels.out <= 0.04 && this.speaking) {
      this.quietSince ||= now;
      if (now - this.quietSince > 300) this.speaking = false;
    }
    const target =
      this.phase === "starting"
        ? { listen: 0, speak: 0, think: 1 }
        : this.phase === "stopping"
          ? { listen: 0.35, speak: 0, think: 0 }
          : this.phase === "inactive"
            ? { listen: 0, speak: 0, think: 0 }
            : this.speaking
              ? { listen: 0.2, speak: 1, think: 0 }
              : { listen: 1, speak: 0, think: 0 };
    const k = 1 - Math.exp(-Math.min(dt, 0.05) / 0.28);
    for (const key of ["listen", "speak", "think"] as const) this.w[key] += (target[key] - this.w[key]) * k;
    this.out = ease(this.out, levels.out * 0.5, dt, 0.09, 0.3);
    const X = 0.34,
      a = Math.max(this.w.listen, this.w.think, this.w.speak),
      o = smooth(0.04, 0.46, this.out),
      breath = this.reduced ? 0.5 : Math.sin(this.clock * Math.PI * 0.34) * 0.5 + 0.5,
      c = smooth(0, 0.9, a);
    let size = X * (0.88 + 0.06 * this.w.think) * (0.82 + 0.18 * c) + o * X * 0.12 + (1 - this.w.think) * (1 - o) * breath * X * 0.01;
    size = Math.min(X, size) * 2;
    // Codex draws on a canvas 152/112 of its box; ours is the box itself, so
    // nothing overlaps the timeline: the same disc, scaled to the smaller canvas.
    size = this.mini ? (0.98 * size) / 0.68 : (size * 152) / 112;
    // Faster, fuller clouds while it speaks; the rim follows the person's voice.
    const speech = Math.pow(1 - Math.exp(-4 * Math.min(1, levels.out)), 1.15);
    this.drive = ease(this.drive, speech, dt, 0.045, 0.14);
    if (!this.reduced) this.time += dt * (1 + this.drive * 2.4);
    const micTarget = !this.reduced && !this.speaking && this.phase === "active" ? Math.min(1, levels.mic * 1.75) * 0.1 : 0;
    const w = 2 * Math.PI * 7,
      damping = 2 * 0.36 * w;
    for (let t = 0; t < dt; t += 1 / 120) {
      const h = Math.min(1 / 120, dt - t);
      this.warp.v += (-(w * w) * (this.warp.x - micTarget) - damping * this.warp.v) * h;
      this.warp.x += this.warp.v * h;
    }
    // A palette on its way, and a kind dipping out and back in.
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt / PALETTE_FADE);
      const e = smooth(0, 1, this.blend);
      lerp3(this.colours.deep, this.from.deep, this.to.deep, e);
      lerp3(this.colours.mid, this.from.mid, this.to.mid, e);
      lerp3(this.colours.light, this.from.light, this.to.light, e);
    }
    if (this.nextType) {
      this.alpha = Math.max(0, this.alpha - dt / TYPE_OUT);
      if (this.alpha === 0) {
        this.type = this.nextType;
        this.nextType = null;
      }
    } else if (this.alpha < 1) this.alpha = Math.min(1, this.alpha + dt / TYPE_IN);
    const f = this.f;
    // While a kind changes the disc draws in a touch, as if it took a breath.
    f.scale = size * (0.94 + 0.06 * this.alpha);
    f.time = this.time;
    f.amp = 1 + 0.5 * this.drive;
    f.warp = this.warp.x;
    f.level = o;
    f.alpha = this.alpha;
    this.draw();
  }
  private draw() {
    const gl = this.gl;
    if (!gl || !this.renderer) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width * dpr)),
      height = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.renderer.draw(this.type, this.f, this.colours, width, height);
  }
  dispose() {
    this.unwatch?.();
    this.unwatch = undefined;
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.gl = null;
    this.renderer = undefined;
  }
}

/**
 * Stills: one shared context draws every swatch and menu mark, then copies the
 * frame out. A page of live orbs would need a context each, past the browser's
 * limit of about sixteen; this needs one, whatever the number of swatches.
 */
let shared: { canvas: HTMLCanvasElement; renderer: OrbRenderer | null } | undefined;
/** The moment each kind's still is taken at: where it composes best. */
export const STILL_TIMES: Record<OrbType, number> = { mist: 352, silk: 365, aurora: 352, halo: 362, opal: 352 };
const stillFrame: OrbFrame = { scale: 0.9, time: 0, amp: 1, warp: 0, level: 0, alpha: 1 };
const stillTones = tones("sky");
function sharedRenderer() {
  if (!shared) {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
    const made: { canvas: HTMLCanvasElement; renderer: OrbRenderer | null } = { canvas, renderer: gl ? new OrbRenderer(gl) : null };
    // Lost, it draws nothing until the browser gives it back (drawStill says so).
    if (gl)
      keepThroughLoss(canvas, gl, (renderer) => {
        made.renderer = renderer;
        // Back: the swatches that went flat while it was lost draw again (OrbLook.tsx).
        if (renderer) globalThis.dispatchEvent?.(new Event(STILLS_RESTORED));
      });
    shared = made;
  }
  return shared.renderer ? (shared as { canvas: HTMLCanvasElement; renderer: OrbRenderer }) : null;
}

/** Whether stills can be drawn here (WebGL2). */
export function canDrawOrbs() {
  return typeof document !== "undefined" && !!sharedRenderer();
}

/**
 * One frame of a look on a 2D canvas: `time` moves it (a swatch under the
 * pointer), `scale` is the disc's share of the canvas. False without WebGL2,
 * while the shared context is lost, or when the draw fails.
 */
export function drawStill(target: HTMLCanvasElement, look: OrbLook, time = STILL_TIMES[look.type], scale = 0.9) {
  const s = sharedRenderer();
  if (!s) return false;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const rect = target.getBoundingClientRect();
  const width = Math.max(1, Math.round((rect.width || target.width) * dpr)),
    height = Math.max(1, Math.round((rect.height || target.height) * dpr));
  if (s.canvas.width !== width || s.canvas.height !== height) {
    s.canvas.width = width;
    s.canvas.height = height;
  }
  if (target.width !== width || target.height !== height) {
    target.width = width;
    target.height = height;
  }
  stillFrame.time = time;
  stillFrame.scale = scale;
  tones(look.palette, stillTones);
  // A draw the GPU refused (an error left by it) is no still: the caller shows the flat disc.
  if (!s.renderer.draw(look.type, stillFrame, stillTones, width, height) || s.renderer.gl.getError() !== s.renderer.gl.NO_ERROR) return false;
  const ctx = target.getContext("2d");
  if (!ctx) return false;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(s.canvas, 0, 0);
  return true;
}

const urls = new Map<string, string>();
/** A still as an image address, for a menu's marks; kept, as the looks do not change. */
export function stillUrl(look: OrbLook, px: number) {
  const key = `${look.type}:${look.palette}:${px}`;
  let url = urls.get(key);
  if (url === undefined) {
    const s = sharedRenderer();
    if (!s) return null;
    const size = Math.round(px * Math.min(2, window.devicePixelRatio || 1));
    s.canvas.width = size;
    s.canvas.height = size;
    stillFrame.time = STILL_TIMES[look.type];
    stillFrame.scale = 0.96;
    tones(look.palette, stillTones);
    if (!s.renderer.draw(look.type, stillFrame, stillTones, size, size) || s.renderer.gl.getError() !== s.renderer.gl.NO_ERROR) return null;
    url = s.canvas.toDataURL("image/png");
    urls.set(key, url);
  }
  return url;
}
