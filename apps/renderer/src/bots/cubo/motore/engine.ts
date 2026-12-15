/*
 * Il motore: uno stato alla volta, cambi fusi in un attimo. È senza orologio:
 * `sample(now)` dipende solo dal tempo e dai cambi ricevuti, quindi pausa,
 * ripresa e salti danno sempre la stessa immagine e si prova senza DOM.
 */
import { restFrame, type CubeBody } from "./body";
import type { EyeStyle } from "./eyes";
import { clamp, ease, lerp, schedule } from "./math";
import { STATES, blendPose, blinkShape, type CubeState, type Persona, type Pose } from "./states";

/** Il cambio di stato si fonde in tanto così. */
const BLEND = 0.32;
/** Lo sguardo raggiunge il cursore in tanto così: attento, non vischioso. */
const GAZE_MORPH = 0.28;
/**
 * Quanto lo sguardo segue il cursore in ogni stato: del tutto da fermo, un
 * poco mentre lavora, per niente dove gli occhi non ci sono.
 */
const FOLLOW: Record<CubeState, number> = {
  idle: 1,
  reasoning: 0.35,
  writing: 0,
  pen: 0,
  reading: 0.4,
  searching: 0.3,
  working: 0.4,
  done: 0.6,
};

/** Dove guardare: x a destra, y in alto, da -1 a 1; `w` quanto conta (0 nessun cursore). */
interface Gaze {
  x: number;
  y: number;
  w: number;
}

export interface CubeConfig {
  body: CubeBody;
  eyes: EyeStyle;
  seed: number;
  /** Più alto, più svelto. */
  tempo?: number;
  /** Inclinazione di carattere, in gradi. */
  tilt?: number;
}

export interface CubeFrame {
  body: CubeBody;
  pose: Pose;
}

export function personaOf({ body, eyes, seed, tempo = 1, tilt = 0 }: CubeConfig): Persona {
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
  };
}

export class CubeEngine {
  readonly body: CubeBody;
  readonly persona: Persona;
  private current: CubeState;
  private since: number;
  private origin: Pose | null = null;
  private followFrom = 0;
  private gazeFrom: Gaze = { x: 0, y: 0, w: 0 };
  private gazeTo: Gaze = { x: 0, y: 0, w: 0 };
  private gazeSince = -Infinity;

  constructor(config: CubeConfig, state: CubeState = "idle", now = 0) {
    this.body = config.body;
    this.persona = personaOf(config);
    this.current = state;
    this.since = now;
  }

  get state() {
    return this.current;
  }

  /** Cambio di stato all'istante `now`: si parte dalla posa che c'è a schermo, fusione compresa. */
  setState(state: CubeState, now: number) {
    this.settle(now);
    if (state === this.current && !STATES[state].duration) return;
    this.origin = this.poseAt(now);
    this.followFrom = this.follow(now);
    this.current = state;
    this.since = now;
  }

  /**
   * Il cursore, all'istante `now`: x a destra e y in alto da -1 a 1, o null
   * quando non c'è più. Lo sguardo e la testa lo raggiungono in un attimo, da
   * dove sono adesso, così l'inseguimento non trema.
   */
  setGaze(target: { x: number; y: number } | null, now: number) {
    this.gazeFrom = this.gazeAt(now);
    this.gazeTo = target ? { x: clamp(target.x, -1, 1), y: clamp(target.y, -1, 1), w: 1 } : { ...this.gazeFrom, w: 0 };
    this.gazeSince = now;
  }

  private gazeAt(now: number): Gaze {
    const k = ease.outCubic(clamp((now - this.gazeSince) / GAZE_MORPH));
    return {
      x: lerp(this.gazeFrom.x, this.gazeTo.x, k),
      y: lerp(this.gazeFrom.y, this.gazeTo.y, k),
      w: lerp(this.gazeFrom.w, this.gazeTo.w, k),
    };
  }

  /** Quanto segue il cursore lo stato in corso, sfumato attraverso i cambi come la posa. */
  private follow(now: number) {
    const def = STATES[this.current];
    const t = Math.max(0, now - this.since);
    const blend = def.blend ?? BLEND;
    return t < blend ? lerp(this.followFrom, FOLLOW[this.current], ease.outCubic(t / blend)) : FOLLOW[this.current];
  }

  sample(now: number): CubeFrame {
    this.settle(now);
    return { body: this.body, pose: this.poseAt(now) };
  }

  /** Gli stati a tempo passano da soli al successivo, all'istante esatto in cui finiscono. */
  private settle(now: number) {
    for (let def = STATES[this.current]; def.duration && def.next && now >= this.since + def.duration; def = STATES[this.current]) {
      const at = this.since + def.duration;
      this.origin = this.poseAt(at);
      this.current = def.next;
      this.since = at;
    }
  }

  private poseAt(now: number): Pose {
    const def = STATES[this.current];
    const t = Math.max(0, now - this.since);
    let pose = def.pose(t, now, this.persona);
    const blend = def.blend ?? BLEND;
    if (this.origin && t < blend) pose = blendPose(this.origin, pose, ease.outCubic(t / blend), this.persona);
    if (this.origin && def.blinkIn) {
      const lid = blinkShape(t - 0.02);
      pose = { ...pose, lids: [Math.max(pose.lids[0], lid), Math.max(pose.lids[1], lid)] };
    }
    // il cursore: gli occhi ci vanno e la testa li segue; lo sguardo proprio dello stato si quieta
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
