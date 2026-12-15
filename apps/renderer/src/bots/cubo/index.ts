/*
 * Il Bot Cubo per l'app: quello che serve a chi disegna un Bot, sopra il
 * motore (motore/), il motore dei Bot (motoreBot.ts), le animazioni
 * (animazioni/) e i volti (volti.ts).
 *
 * - Il corpo è uno solo, il cubo morbido (spigoli 0,28, più di fronte: 0,35);
 *   quello che cambia da un Bot all'altro è il volto e il colore. Le forme
 *   salvate (`BotShape`, anche quelle di prima) restano come sono e scelgono
 *   il volto (`voltoOf`): così nessun Bot salvato cambia schema.
 * - Le immagini ferme e i fotogrammi sono SVG «a facce» (ogni faccia col suo
 *   tono); gli occhi sul chiaro sono dipinti di nero, sullo scuro ritagliati
 *   dal corpo (`EYES`). Da vivo il disegno è 1,5 volte il posto del corpo ed
 *   esce tutt'attorno (salti, giravolte).
 * - I Bot grandi e vivi vanno in 3D attenuato sulla WebGPU (`GpuAvatar`).
 * - `CuboPlayer` suona gli stati di un Bot in un elemento; fermo torna
 *   esattamente alla posa di riposo, che è l'immagine ferma (`restSvg`): la
 *   shell disegna quella senza scatti.
 * - I toni delle facce vengono dall'inchiostro: un colore, oppure
 *   `light-dark(chiaro, scuro)` e allora ogni tono è un `light-dark()` anche lui.
 */
import type { BotColor, BotShape } from "@cadrega/contracts";
import { t } from "../../i18n";
import { COLOR_BY_ID, paletteHue, type PaletteColor } from "../palette";
import type { CubeBody } from "./motore/body";
import { faceTone } from "./motore/color";
import type { EyeStyle } from "./motore/eyes";
import { clamp, ease } from "./motore/math";
import { LIVE_SCALE } from "./motore/render";
import { restPose } from "./motore/states";
import { MARSHMALLOW, MARSHMALLOW_SCURO } from "./motore/gpu/pack";
import { fondi, MotoreBot, personaDi, type ConfigBot } from "./motoreBot";
import type { GpuLookCadrega } from "./gpu/pack";
import { gpuShared, GpuCubePlayer } from "./gpu/player";
import { cuboSvg, type LookSvg, type Resa } from "./svg";
import { occhiPer, VOLTI, type VoltoId } from "./volti";
import { STATI_BOT, type PoseBot, type StatoBot } from "./animazioni/tipi";

export type { StatoBot, VoltoId };
export { STATI_BOT };

/** Il corpo di tutti i Bot: il cubo morbido con gli spigoli a 0,28. */
export const BODY: CubeBody = { half: [1, 1, 1], radius: 0.28 };
/** Gli occhi del cubo morbido, prima che il volto li adatti. */
const EYE_STYLE: EyeStyle = { gap: 0.3, width: 0.26 * 1.16, height: 0.6 * 1.16, v: 0.07 };
/** Quanto il cubo guarda chi osserva: 0 il tre quarti, 1 di fronte. */
export const FACING = 0.35;
/** Da vivo il disegno è più grande del posto del corpo, che resta al centro. */
export { LIVE_SCALE };

/** I tre volti, con la forma che il selettore salva per ciascuno: una del selettore di prima, così anche un'app più vecchia la conosce. */
export const FACES: readonly { volto: VoltoId; shape: BotShape; name: string }[] = [
  { volto: "pillole", shape: "blob", get name() { return t("bots.face.pillole"); } },
  { volto: "rettangoli", shape: "tablet", get name() { return t("bots.face.rettangoli"); } },
  { volto: "terminale", shape: "wedge", get name() { return t("bots.face.terminale"); } },
];

const RETTANGOLI: ReadonlySet<BotShape> = new Set<BotShape>(["claude-code", "tablet", "square", "house", "hex", "cylinder"]);
const TERMINALE: ReadonlySet<BotShape> = new Set<BotShape>(["codex", "capsule", "wedge"]);

/** Il volto di una forma salvata, di oggi o di prima: tutte ne hanno uno. */
export const voltoOf = (shape: BotShape): VoltoId => (TERMINALE.has(shape) ? "terminale" : RETTANGOLI.has(shape) ? "rettangoli" : "pillole");

/** Gli occhi di un Bot: come li ritaglia la maschera e di che colore sono dipinti sopra. */
export interface EyeLook {
  cut: string;
  paint: string;
}

/**
 * Gli occhi nei due temi: sul chiaro dipinti di nero (chiari sul nero della
 * palette, che sul chiaro è scuro), sullo scuro ritagliati dal corpo, a foro.
 */
export const EYES = {
  light: { cut: "#fff", paint: "#111111" },
  dark: { cut: "#000", paint: "transparent" },
  /** Gli occhi del nero sul chiaro. */
  pale: "#f2f2f2",
} as const;

/** Gli occhi di una tinta della palette nel tema, come colori. */
export const eyesIn = (hue: PaletteColor, dark: boolean): EyeLook =>
  dark ? { ...EYES.dark } : { cut: EYES.light.cut, paint: hue === "black" ? EYES.pale : EYES.light.paint };

/** L'aspetto di un Bot: l'inchiostro e gli occhi per i due temi (`light-dark()`), e il volto. */
export function avatarLook(shape: BotShape, color: BotColor) {
  const hue = paletteHue(shape, color);
  const { ink } = COLOR_BY_ID[hue];
  const [light, dark] = [eyesIn(hue, false), eyesIn(hue, true)];
  return {
    ink: `light-dark(${ink.light}, ${ink.dark})`,
    eyes: { cut: `light-dark(${light.cut}, ${dark.cut})`, paint: `light-dark(${light.paint}, ${dark.paint})` } as EyeLook,
    volto: voltoOf(shape),
  };
}

const LIGHT_DARK = /^light-dark\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)$/;
const HEX = /^#[0-9a-f]{6}$/i;
const toneOf = (ink: string, shade: number) => (HEX.test(ink) ? faceTone(ink, shade) : ink);

/** I toni delle facce per un inchiostro: un colore esadecimale, o `light-dark()` di due. */
export function tono(ink: string): (shade: number) => string {
  const m = LIGHT_DARK.exec(ink);
  if (!m) return (shade) => toneOf(ink, shade);
  const [light, dark] = [m[1]!, m[2]!];
  return (shade) => {
    const l = toneOf(light, shade);
    const d = toneOf(dark, shade);
    return l === light && d === dark ? ink : `light-dark(${l}, ${d})`;
  };
}

/** Un colore CSS calcolato (`rgb(r, g, b)`) come esadecimale, per i toni; gli altri restano come sono. */
export function hexOf(css: string): string {
  const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(css);
  return m ? `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, "0")).join("")}` : css;
}

const configs = new Map<string, ConfigBot>();
const personas = new WeakMap<ConfigBot, ReturnType<typeof personaDi>>();
function personaOf(config: ConfigBot) {
  let persona = personas.get(config);
  if (!persona) personas.set(config, (persona = personaDi(config)));
  return persona;
}
function configOf(volto: VoltoId, seed: number): ConfigBot {
  const key = `${volto}|${seed}`;
  let config = configs.get(key);
  if (!config) configs.set(key, (config = { body: BODY, eyes: occhiPer(EYE_STYLE, VOLTI[volto]), seed, tempo: 1, volto }));
  return config;
}

/** Un seme stabile da un id (la chat del Bot): tempi di battiti e varianti diversi da un Bot all'altro. */
export function seedOf(id?: string): number {
  if (!id) return 11;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return ((h >>> 0) % 9973) + 1;
}

function lookOf(volto: VoltoId, ink: string, eyes?: EyeLook, resa: Resa = "facce", tone = tono(ink)): LookSvg {
  return { ink, eye: eyes?.paint, taglio: eyes?.cut, resa, occhi: "fori", volto: VOLTI[volto], style: configOf(volto, 11).eyes, tono: tone };
}

/** Gli id interni di un'immagine ferma: uguali per lo stesso volto e lato, così ridisegnarla non cambia niente. */
const stillId = (volto: VoltoId, size: number) => `bc-${volto}-${String(size).replace(/\W/g, "_")}`;

export interface StillOptions {
  shape: BotShape;
  /** Il posto del corpo in px. */
  size: number;
  ink: string;
  /** Gli occhi; senza, ritagliati dal corpo. */
  eyes?: EyeLook;
  /** Il disegno vivo (1,5 volte il posto) invece di quello stretto sul corpo. */
  live?: boolean;
  id?: string;
  /** I toni delle facce al posto di quelli dell'inchiostro (la shell ci mette i suoi segnaposto). */
  tono?: (shade: number) => string;
  /** «duetoni»: il corpo in un colore solo, la maschera degli elenchi. */
  resa?: Resa;
}

/** Il Bot a riposo: l'immagine ferma, e anche l'ultimo fotogramma di un Bot che torna fermo. */
export function restSvg({ shape, size, ink, eyes, live = false, id, tono: tone, resa }: StillOptions): string {
  const volto = voltoOf(shape);
  const frame = { body: BODY, pose: restPose(configOf(volto, 11).eyes) as PoseBot };
  return cuboSvg(frame, lookOf(volto, ink, eyes, resa, tone), {
    size: live ? liveSide(size) : size,
    frame: live ? "live" : "still",
    id: id ?? stillId(volto, size),
    facing: FACING,
  });
}

/** L'immagine ferma `size` di lato, stretta sul corpo. */
export const stillSvg = (o: Omit<StillOptions, "live">) => restSvg({ ...o, live: false });

/** Il lato del disegno vivo per un corpo di `size`. */
export const liveSide = (size: number) => Math.round(size * LIVE_SCALE * 100) / 100;

/** Il segnaposto della shell per il tono di una luce: il davanti è l'inchiostro, `#010203`. */
export const SHELL_INK = "#010203";
/** I segnaposto della shell per gli occhi: la shell ci mette quelli del tema (`EYES`). */
export const SHELL_EYES: EyeLook = { cut: "#0204f0", paint: "#0204f1" };
export function shellTone(shade: number): string {
  const q = clamp(Math.round(Math.sign(shade) * Math.max(0, Math.abs(shade) - 0.03) * 100), -100, 100);
  return q === 0 ? SHELL_INK : `#01${(128 + q).toString(16).padStart(2, "0")}03`;
}

/** Lo sguardo verso un punto: x a destra, y in basso, da -1 a 1 (`strength` 0,5: tutto girato a 160 px). */
export type Gaze = readonly [number, number];

export function gazeFromPointer(box: Pick<DOMRect, "left" | "top" | "width" | "height">, p: { x: number; y: number }, strength: number): Gaze {
  const reach = 80 / Math.max(strength, 0.05);
  return [clamp((p.x - (box.left + box.width / 2)) / reach, -1, 1), clamp((p.y - (box.top + box.height / 2)) / reach, -1, 1)];
}

/** Lo sguardo di un Bot verso il puntatore sopra `host`, finché il puntatore c'è. */
export function attachHoverGaze(host: HTMLElement | Window, box: () => HTMLElement | null, gaze: (v: Gaze | null) => void) {
  const move = (e: Event) => {
    const rect = box()?.getBoundingClientRect();
    const pointer = e as PointerEvent;
    if (rect) gaze(gazeFromPointer(rect, { x: pointer.clientX, y: pointer.clientY }, 0.5));
  };
  const leave = () => gaze(null);
  host.addEventListener("pointermove", move);
  host.addEventListener("pointerleave", leave);
  return () => {
    host.removeEventListener("pointermove", move);
    host.removeEventListener("pointerleave", leave);
  };
}

export interface PlayerOptions {
  shape: BotShape;
  /** Un colore, o `light-dark()`: i fotogrammi per la shell vogliono un colore. */
  ink: string;
  /** Gli occhi, come l'inchiostro; senza, ritagliati dal corpo. */
  eyes?: EyeLook;
  /** Il posto del corpo in px; il disegno è `liveSide(size)`. */
  size: number;
  state: StatoBot;
  /** Suona lo stato (anche «fermo», che respira); se no il Bot torna a riposo e si ferma. */
  playing: boolean;
  maxFrameRate: number;
  seed?: number;
  /** Prefisso degli id interni, stabile. */
  id?: string;
}

/** Quanto ci mette a tornare a riposo quando smette di suonare. */
const RETURN = 0.5;
/** Quanto in fretta lo sguardo raggiunge il puntatore, da fermo. */
const GAZE_RATE = 9;

let serial = 0;

/**
 * Un Bot che si muove, disegnato in un elemento (`attach`). Suonando, il
 * motore dei Bot fa lo stato; fermo, la posa torna a quella di riposo e lo
 * sguardo segue il puntatore, poi il disegno è esattamente `restSvg` e il
 * ciclo si ferma. L'orologio avanza solo coi fotogrammi disegnati.
 */
export class CuboPlayer {
  private engine: MotoreBot | null = null;
  private canvas?: HTMLElement;
  private request = 0;
  private last = 0;
  private t = 0;
  private from: PoseBot | null = null;
  private since = 0;
  private gazeNow = { x: 0, y: 0, w: 0 };
  private gazeTarget: { x: number; y: number } | null = null;
  private look: LookSvg;
  private readonly id: string;

  constructor(private options: PlayerOptions) {
    this.id = options.id ?? `cp${serial++}`;
    this.look = lookOf(voltoOf(options.shape), options.ink, options.eyes);
    if (options.playing) this.start();
  }

  private get volto() {
    return voltoOf(this.options.shape);
  }

  private get config() {
    return configOf(this.volto, this.options.seed ?? 11);
  }

  attach(_host: HTMLElement, canvas: HTMLElement) {
    this.canvas = canvas;
    this.draw();
    this.wake();
    return () => {
      cancelAnimationFrame(this.request);
      this.request = 0;
      this.canvas = undefined;
    };
  }

  update(options: PlayerOptions) {
    const prev = this.options;
    this.options = options;
    const body = voltoOf(prev.shape) !== voltoOf(options.shape) || prev.seed !== options.seed;
    if (body || prev.ink !== options.ink || prev.eyes?.cut !== options.eyes?.cut || prev.eyes?.paint !== options.eyes?.paint) this.look = lookOf(this.volto, options.ink, options.eyes);
    if (body) {
      this.engine = null;
      this.from = null;
      if (options.playing) this.start();
    } else if (options.playing && !this.engine) this.start();
    else if (options.playing && this.engine && options.state !== prev.state) this.engine.setState(options.state, this.t);
    else if (!options.playing && this.engine) this.settle();
    this.draw();
    this.wake();
  }

  /** Lo sguardo verso il puntatore (x a destra, y in basso), o null. */
  gaze(value: Gaze | null) {
    this.gazeTarget = value ? { x: clamp(value[0], -1, 1), y: clamp(-value[1], -1, 1) } : null;
    this.engine?.setGaze(this.gazeTarget, this.t);
    this.wake();
  }

  /** Fermo, a riposo e senza sguardo: il disegno è l'immagine di riposo. */
  get isSettled() {
    return !this.engine && !this.from && !this.gazeTarget && this.gazeNow.w === 0;
  }

  private start() {
    const engine = new MotoreBot(this.config, "idle", this.t);
    engine.setState(this.options.state, this.t);
    if (this.gazeTarget) engine.setGaze(this.gazeTarget, this.t);
    this.engine = engine;
    this.from = null;
  }

  private settle() {
    if (this.engine) {
      this.from = this.engine.sample(this.t).pose;
      this.since = this.t;
      // lo sguardo da fermo riparte da dove il motore l'aveva portato
      this.gazeNow = this.gazeTarget ? { ...this.gazeTarget, w: 1 } : { x: 0, y: 0, w: 0 };
    }
    this.engine = null;
  }

  private advanceGaze(dt: number) {
    const g = this.gazeNow;
    const target = this.gazeTarget;
    const a = 1 - Math.exp(-dt * GAZE_RATE);
    const tw = target ? 1 : 0;
    g.w += (tw - g.w) * a;
    if (Math.abs(tw - g.w) < 0.004) g.w = tw;
    if (target) {
      g.x += (target.x - g.x) * a;
      g.y += (target.y - g.y) * a;
    } else if (g.w === 0) {
      g.x = 0;
      g.y = 0;
    }
  }

  private frame(): { pose: PoseBot; T: number; stato: string } {
    if (this.engine) {
      const { pose } = this.engine.sample(this.t);
      return { pose, T: this.t, stato: this.engine.state };
    }
    const rest = restPose(this.config.eyes) as PoseBot;
    let pose = rest;
    let k = 1;
    if (this.from) {
      k = ease.inOutCubic(clamp((this.t - this.since) / RETURN));
      pose = fondi(this.from, rest, k, personaOf(this.config));
    }
    const g = this.gazeNow;
    const f = g.w * k;
    if (f > 0) {
      pose = {
        ...pose,
        gu: pose.gu * (1 - 0.7 * f) + g.x * 0.17 * f,
        gv: pose.gv * (1 - 0.7 * f) + g.y * 0.12 * f,
        yaw: pose.yaw + g.x * 22 * f,
        pitch: pose.pitch + g.y * 16 * f,
      };
    }
    return { pose, T: 0, stato: "idle" };
  }

  /** Avanza l'orologio di `dt` secondi: il ciclo lo fa a ogni fotogramma disegnato. */
  advance(dt: number) {
    this.t += dt;
    if (this.engine) return;
    this.advanceGaze(dt);
    if (this.from && this.t - this.since >= RETURN) this.from = null;
  }

  /** Il fotogramma di adesso. */
  svg(): string {
    const { pose, T, stato } = this.frame();
    return cuboSvg({ body: BODY, pose }, this.look, {
      size: liveSide(this.options.size),
      frame: "live",
      id: this.id,
      facing: FACING,
      T,
      stato,
    });
  }

  private draw() {
    if (this.canvas) this.canvas.innerHTML = this.svg();
  }

  private wake() {
    if (!this.canvas || this.request || (!this.options.playing && this.isSettled)) return;
    this.request = requestAnimationFrame((time) => {
      this.request = 0;
      const elapsed = time - this.last;
      if (elapsed >= 1000 / this.options.maxFrameRate - 1) {
        this.advance(Math.min(Math.max(elapsed, 0), 50) / 1000);
        this.draw();
        this.last = time;
      }
      this.wake();
    });
  }
}

// ---------------------------------------------------------------------------
// Il 3D attenuato: il disegno «flat» dello shader sulla WebGPU, per i Bot
// grandi e vivi. Dove la WebGPU non c'è restano le facce in SVG.

let gpuOk: Promise<boolean> | null = null;
/** C'è la WebGPU, con lo shader compilato senza errori? */
export function gpuReady(): Promise<boolean> {
  gpuOk ??= gpuShared().then((g) => !!g && g.errors.length === 0);
  return gpuOk;
}

/** L'inchiostro di un Bot nel tema, come colore. */
export const inkFor = (shape: BotShape, color: BotColor, dark: boolean) => COLOR_BY_ID[paletteHue(shape, color)].ink[dark ? "dark" : "light"];

function gpuLookOf(shape: BotShape, color: BotColor, dark: boolean): GpuLookCadrega {
  const volto = voltoOf(shape);
  return {
    ...MARSHMALLOW,
    ink: inkFor(shape, color, dark),
    // il nero sul chiaro è scuro: gli occhi chiari, se no non si vedono
    eye: paletteHue(shape, color) === "black" && !dark ? EYES.pale : undefined,
    frame: "live",
    design: "flat",
    radius: BODY.radius,
    material: { ...MARSHMALLOW.material, ...(dark ? MARSHMALLOW_SCURO : {}), shadow: 0 },
    halo: false,
    facing: FACING,
    volto: VOLTI[volto],
    style: configOf(volto, 11).eyes,
  };
}

export interface GpuAvatarOptions {
  shape: BotShape;
  color: BotColor;
  dark: boolean;
  /** Il posto del corpo in px; la tela è `liveSide(size)`. */
  size: number;
  state: StatoBot;
  seed?: number;
}

/** Un Bot vivo sulla GPU in una tela; `start()` risponde false dove la WebGPU non c'è. */
export class GpuAvatar {
  readonly canvas = document.createElement("canvas");
  private player: GpuCubePlayer;
  private asked: StatoBot;
  private readonly shape: BotShape;
  private readonly color: BotColor;
  private dark: boolean;

  constructor(options: GpuAvatarOptions) {
    this.asked = options.state;
    this.shape = options.shape;
    this.color = options.color;
    this.dark = options.dark;
    this.canvas.style.display = "block";
    this.player = new GpuCubePlayer(this.canvas, {
      config: configOf(voltoOf(options.shape), options.seed ?? 11),
      look: gpuLookOf(options.shape, options.color, options.dark),
      size: liveSide(options.size),
      state: options.state,
      fps: 60,
    });
  }

  async start() {
    return (await gpuReady()) && (await this.player.start());
  }

  /** Lo stato chiesto; uno a tempo («fatto») torna fermo da solo e non riparte finché non lo si chiede di nuovo. */
  setState(state: StatoBot) {
    if (state === this.asked) return;
    this.asked = state;
    this.player.setState(state);
  }

  gaze(value: Gaze | null) {
    this.player.setGaze(value ? { x: clamp(value[0], -1, 1), y: clamp(-value[1], -1, 1) } : null);
  }

  /** Il tema girato mentre il Bot è vivo: inchiostro, occhi e materiale del nuovo, dal fotogramma dopo. */
  setDark(dark: boolean) {
    if (dark === this.dark) return;
    this.dark = dark;
    this.player.setLook(gpuLookOf(this.shape, this.color, dark));
  }

  get isDark() {
    return this.dark;
  }

  destroy() {
    this.player.destroy();
    this.canvas.remove();
  }
}
