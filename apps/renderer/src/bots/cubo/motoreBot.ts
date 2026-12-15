/*
 * Il motore dei Bot: lo stesso conto del motore del cubo (motore/engine.ts),
 * senza orologio e deterministico, ma gli stati sono quelli dei Bot di Cadrega
 * (animazioni/tipi.ts) e vengono dal registro delle animazioni. Ogni stato può
 * avere più varianti: a ogni ingresso il motore passa alla successiva, così
 * «fatto» non è sempre lo stesso. Il volto entra nel carattere del Bot, perché
 * un'animazione possa curare il terminale a parte.
 */
import { restFrame, type CubeBody } from "./motore/body";
import type { EyeStyle } from "./motore/eyes";
import { clamp, ease, lerp, schedule } from "./motore/math";
import { blendPose, blinkShape } from "./motore/states";
import { statoDi, variantiDi } from "./animazioni/registro";
import type { PersonaBot, PoseBot, StatoBot, Variante } from "./animazioni/tipi";
import type { VoltoId } from "./volti";

const BLEND = 0.32;
const GAZE_MORPH = 0.28;

interface Gaze {
  x: number;
  y: number;
  w: number;
}

export interface ConfigBot {
  body: CubeBody;
  eyes: EyeStyle;
  seed: number;
  tempo?: number;
  tilt?: number;
  volto: VoltoId;
}

export interface FrameBot {
  body: CubeBody;
  pose: PoseBot;
}

export function personaDi({ body, eyes, seed, tempo = 1, tilt = 0, volto }: ConfigBot): PersonaBot {
  const [hx, hy, hz] = body.half;
  const rest = restFrame(body);
  return {
    seed,
    tempo,
    style: eyes,
    half: body.half,
    radius: body.radius,
    quarterY: Math.abs(hx - hz) < 1e-6 ? 90 : 180,
    quarterX: Math.abs(hy - hz) < 1e-6 ? 90 : 180,
    flat: [hx - body.radius, hy - body.radius],
    bottom: rest.bottom - rest.cy,
    tilt,
    blinks: schedule(seed, 2.3 / tempo, 5.4 / tempo),
    acts: schedule(seed + 19, 1.6 / tempo, 3.4 / tempo),
    volto,
  };
}

/** La fusione del motore, più i segni degli occhi, che passano a metà fusione. */
export function fondi(a: PoseBot, b: PoseBot, t: number, p: PersonaBot): PoseBot {
  const out = blendPose(a, b, t, p) as PoseBot;
  const from = t < 0.5 ? a : b;
  if (from.segni) out.segni = from.segni;
  return out;
}

export class MotoreBot {
  readonly body: CubeBody;
  readonly persona: PersonaBot;
  private current: StatoBot;
  private variante: Variante;
  private indice = 0;
  private since: number;
  private origin: PoseBot | null = null;
  private followFrom = 0;
  private gazeFrom: Gaze = { x: 0, y: 0, w: 0 };
  private gazeTo: Gaze = { x: 0, y: 0, w: 0 };
  private gazeSince = -Infinity;
  /** Quante volte è entrato in ogni stato: decide la variante successiva. */
  private ingressi = new Map<StatoBot, number>();

  constructor(config: ConfigBot, stato: StatoBot | string = "idle", now = 0) {
    this.body = config.body;
    this.persona = personaDi(config);
    this.current = statoDi(stato);
    this.since = now;
    this.variante = this.scegli(this.current);
  }

  get state(): StatoBot {
    return this.current;
  }

  /** Il nome e il numero della variante in corso. */
  get varianteInCorso() {
    return { nome: this.variante.nome, indice: this.indice };
  }

  private scegli(stato: StatoBot, forzata?: number): Variante {
    const lista = variantiDi(stato);
    const n = this.ingressi.get(stato) ?? 0;
    this.ingressi.set(stato, n + 1);
    this.indice = forzata !== undefined ? ((forzata % lista.length) + lista.length) % lista.length : (n + this.persona.seed) % lista.length;
    return lista[this.indice]!;
  }

  /** Cambio di stato all'istante `now`; `variante` sceglie una variante precisa. */
  setState(nome: StatoBot | string, now: number, variante?: number) {
    this.settle(now);
    const stato = statoDi(nome);
    if (stato === this.current && !this.variante.duration && variante === undefined) return;
    this.origin = this.poseAt(now);
    this.followFrom = this.follow(now);
    this.current = stato;
    this.variante = this.scegli(stato, variante);
    this.since = now;
  }

  setGaze(target: { x: number; y: number } | null, now: number) {
    this.gazeFrom = this.gazeAt(now);
    this.gazeTo = target ? { x: clamp(target.x, -1, 1), y: clamp(target.y, -1, 1), w: 1 } : { ...this.gazeFrom, w: 0 };
    this.gazeSince = now;
  }

  private gazeAt(now: number): Gaze {
    const k = ease.outCubic(clamp((now - this.gazeSince) / GAZE_MORPH));
    return { x: lerp(this.gazeFrom.x, this.gazeTo.x, k), y: lerp(this.gazeFrom.y, this.gazeTo.y, k), w: lerp(this.gazeFrom.w, this.gazeTo.w, k) };
  }

  private follow(now: number) {
    const target = this.variante.segue ?? (this.current === "idle" ? 1 : 0.4);
    const t = Math.max(0, now - this.since);
    const blend = this.variante.blend ?? BLEND;
    return t < blend ? lerp(this.followFrom, target, ease.outCubic(t / blend)) : target;
  }

  sample(now: number): FrameBot {
    this.settle(now);
    return { body: this.body, pose: this.poseAt(now) };
  }

  private settle(now: number) {
    for (let v = this.variante; v.duration && now >= this.since + v.duration; v = this.variante) {
      const at = this.since + v.duration;
      this.origin = this.poseAt(at);
      this.current = v.next ?? "idle";
      this.variante = this.scegli(this.current);
      this.since = at;
    }
  }

  private poseAt(now: number): PoseBot {
    const v = this.variante;
    const t = Math.max(0, now - this.since);
    let pose = v.pose(t, now, this.persona);
    const blend = v.blend ?? BLEND;
    if (this.origin && t < blend) pose = fondi(this.origin, pose, ease.outCubic(t / blend), this.persona);
    if (this.origin && v.blinkIn) {
      const lid = blinkShape(t - 0.02);
      pose = { ...pose, lids: [Math.max(pose.lids[0], lid), Math.max(pose.lids[1], lid)] };
    }
    const gaze = this.gazeAt(now);
    const f = gaze.w * this.follow(now);
    if (f > 0.001) {
      pose = {
        ...pose,
        gu: pose.gu * (1 - 0.7 * f) + gaze.x * 0.17 * f,
        gv: pose.gv * (1 - 0.7 * f) + gaze.y * 0.12 * f,
        yaw: pose.yaw + gaze.x * 22 * f,
        pitch: pose.pitch + gaze.y * 16 * f,
      };
    }
    return pose;
  }
}
