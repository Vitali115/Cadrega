/*
 * Gli stati del cubo. Ognuno è una funzione pura del tempo: `t` dall'ingresso
 * nello stato, `T` assoluto (respiro, battiti e sguardi continuano attraverso i
 * cambi). Tutto è pensato per un cubo e per leggersi anche a 20 px:
 *
 * - fermo: respira e vive con gli occhi: guarda in giro, si incuriosisce e li
 *   ingrandisce, li socchiude, fa l'occhiolino, guarda in alto, si sorprende,
 *   abbassa lo sguardo; la testa segue;
 * - ragiona: un raggio di luce gli gira attorno e gli occhi lo seguono; ogni tanto un quarto di giro a occhi chiusi;
 * - scrive: l'agente si scioglie in tre blocchi grandi che saltano in onda, come i puntini di chi scrive;
 * - penna: il cubo si stringe in una penna in corsivo, col pennino, e scorre lasciando la riga;
 * - legge: occhi grandi che scorrono le righe, e la pagina che volta sulla faccia;
 * - cerca: lo sguardo salta da un punto all'altro, il corpo manda onde quadrate che ruotano, con una luce che corre sul bordo;
 * - lavora: si ribalta sullo spigolo, salto dopo salto, e scheggia qualche tassello;
 * - fatto: un salto, e un occhio diventa una V mentre l'altro resta com'è.
 */
import { eyeCheck, eyesFocus, eyesOpen, eyesWide, lerpEyes, scaleEye, type EyePair, type EyeStyle } from "./eyes";
import { clamp, damped, ease, hash, lastEvent, lerp, noise, pulse, smoothstep, type Vec2, type Vec3 } from "./math";

/** Ciò che lo stato aggiunge al corpo. Le posizioni sono in unità del corpo, dal centro a riposo. */
export type Decor =
  /** Il riflesso della pagina che volta, sulla faccia davanti. */
  | { kind: "sheen"; u: number; alpha: number }
  /** Un'onda quadrata sul piano della faccia, grande `scale` volte il corpo, ruotata di `twist`; `head` è dove corre la luce sul bordo. */
  | { kind: "ring"; scale: number; alpha: number; twist: number; head: number }
  /** Il colpo di luce sul corpo quando parte un'onda. */
  | { kind: "flash"; alpha: number }
  /** Un tassello che vola via. */
  | { kind: "chip"; x: number; y: number; size: number; rot: number; alpha: number; light: boolean }
  /** Un blocco appoggiato in (x, y), schiacciabile e appena ruotabile. */
  | { kind: "block"; x: number; y: number; size: number; sx: number; sy: number; rot: number; alpha: number }
  /** Il pennino in fondo al corpo. */
  | { kind: "nib"; alpha: number }
  /** La riga d'inchiostro: da dove era il corpo (`x0`) a dove è arrivato (`x1`); `lift` è quanto la penna è alzata. */
  | { kind: "trail"; x0: number; x1: number; lift: number; alpha: number }
  /** Il raggio di luce che gira attorno al corpo mentre ragiona: `angle` è dove sta la testa (ray.ts). */
  | { kind: "ray"; angle: number; alpha: number };

export interface Pose {
  /** La testa, in gradi: yaw positivo guarda a destra, pitch positivo in alto, roll antiorario. */
  yaw: number;
  pitch: number;
  roll: number;
  /** Giri del cubo su se stesso, in gradi: attorno al suo asse verticale e in avanti sullo spigolo. */
  turnY: number;
  turnX: number;
  /** Spostamento (y in alto) e schiacciamento, ancorato alla base. */
  x: number;
  y: number;
  sx: number;
  sy: number;
  /** Grandezza di tutto l'agente attorno al suo centro: a zero lascia il posto ai blocchi di «scrive». */
  scale: number;
  /** La forma: mezzi lati e raggio rispetto a quelli del corpo (1 = il suo). */
  hx: number;
  hy: number;
  hz: number;
  rk: number;
  eyes: EyePair;
  /** Dove guardano gli occhi, spostamento sulla faccia. */
  gu: number;
  gv: number;
  /** Palpebre, sinistra e destra: 0 aperte, 1 chiuse. */
  lids: [number, number];
  eyeAlpha: number;
  decor: Decor[];
}

type Schedule = { times: number[]; period: number };

/** Il carattere di un agente: proporzioni, tempi e il suo caso. */
export interface Persona {
  seed: number;
  /** Più alto, più svelto. */
  tempo: number;
  style: EyeStyle;
  half: Vec3;
  radius: number;
  /** Il giro che riporta il corpo uguale a se stesso: 90° se le facce coinvolte sono uguali, se no 180°. */
  quarterY: number;
  quarterX: number;
  /** Metà della parte piatta della faccia davanti (u, v). */
  flat: Vec2;
  /** Fondo del corpo a riposo, dal suo centro: da lì partono i tasselli. */
  bottom: number;
  /** Inclinazione di carattere, in gradi. */
  tilt: number;
  blinks: Schedule;
  acts: Schedule;
}

export type CubeState = "idle" | "reasoning" | "writing" | "reading" | "searching" | "pen" | "working" | "done";

export interface StateDef {
  pose: (t: number, T: number, p: Persona) => Pose;
  /** Gli stati a tempo tornano da soli a `next`. */
  duration?: number;
  next?: CubeState;
  /** Entrando, un battito di ciglia copre il cambio (non dove gli occhi fanno altro). */
  blinkIn: boolean;
  /** Durata della fusione entrando; più lunga dove il corpo cambia forma. */
  blend?: number;
}

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// La vita di fondo

/** Un battito: chiude in fretta, resta un attimo, riapre più piano. */
export function blinkShape(dt: number) {
  if (dt < 0 || dt > 0.24) return 0;
  if (dt < 0.065) return ease.inCubic(dt / 0.065);
  if (dt < 0.1) return 1;
  return 1 - ease.outCubic((dt - 0.1) / 0.14);
}

export function blinkLid(T: number, p: Persona) {
  const ev = lastEvent(p.blinks, T);
  if (!ev) return 0;
  const dt = T - ev.at;
  const double = hash(ev.index, p.seed + 3) < 0.18;
  return Math.max(blinkShape(dt), double ? blinkShape(dt - 0.27) : 0);
}

/** Micro-saccadi: lo sguardo non sta mai fermo del tutto. */
export function saccade(T: number, p: Persona): Vec2 {
  const step = 0.55 / p.tempo;
  const i = Math.floor(T / step);
  const k = ease.outCubic(clamp((T - i * step) / 0.05));
  const at = (j: number): Vec2 => [(hash(j, p.seed + 31) * 2 - 1) * 0.012, (hash(j, p.seed + 32) * 2 - 1) * 0.009];
  const a = at(i - 1);
  const b = at(i);
  return [lerp(a[0], b[0], k), lerp(a[1], b[1], k)];
}

/** La posa di partenza di ogni stato: respiro, un'oscillazione appena percettibile, i battiti. */
export function life(T: number, p: Persona): Pose {
  const breath = Math.sin((TAU * T) / 3.4);
  const lid = blinkLid(T, p);
  const [mu, mv] = saccade(T, p);
  return {
    yaw: 2 * noise(T * 0.17, p.seed),
    pitch: 1.5 * noise(T * 0.13, p.seed + 1),
    roll: 1.1 * noise(T * 0.11, p.seed + 2) + p.tilt,
    turnY: 0,
    turnX: 0,
    x: 0,
    y: 0.012 * breath,
    sx: 1 - 0.006 * breath,
    sy: 1 + 0.012 * breath,
    scale: 1,
    hx: 1,
    hy: 1,
    hz: 1,
    rk: 1,
    eyes: eyesOpen(p.style),
    gu: mu,
    gv: mv,
    lids: [lid, lid],
    eyeAlpha: 1,
    decor: [],
  };
}

/** La posa ferma degli elenchi: occhi aperti, nessun movimento. */
export function restPose(style: EyeStyle, tilt = 0): Pose {
  return {
    yaw: 0,
    pitch: 0,
    roll: tilt,
    turnY: 0,
    turnX: 0,
    x: 0,
    y: 0,
    sx: 1,
    sy: 1,
    scale: 1,
    hx: 1,
    hy: 1,
    hz: 1,
    rk: 1,
    eyes: eyesOpen(style),
    gu: 0,
    gv: 0,
    lids: [0, 0],
    eyeAlpha: 1,
    decor: [],
  };
}

/** La testa segue lo sguardo. */
export function follow(pose: Pose, k = 1) {
  pose.yaw += pose.gu * 42 * k;
  pose.pitch += pose.gv * 48 * k;
}

export const both = (pose: Pose, lid: number): [number, number] => [Math.max(pose.lids[0], lid), Math.max(pose.lids[1], lid)];
export const scaled = (eyes: EyePair, k: number, tall = 1, wide = 1): EyePair => ({
  l: scaleEye(eyes.l, k, tall, wide),
  r: scaleEye(eyes.r, k, tall, wide),
});

// ---------------------------------------------------------------------------
// Fermo: un repertorio di piccoli gesti degli occhi, uno alla volta.

export type Act = "look" | "curious" | "squint" | "wink" | "up" | "surprise" | "shy" | "still";
const ACTS: [Act, number][] = [
  ["look", 0.34],
  ["curious", 0.12],
  ["squint", 0.09],
  ["wink", 0.06],
  ["up", 0.1],
  ["surprise", 0.07],
  ["shy", 0.07],
  ["still", 0.15],
];

function actOf(index: number, seed: number): Act {
  let x = hash(index, seed + 41);
  for (const [act, weight] of ACTS) if ((x -= weight) < 0) return act;
  return "still";
}

interface Expression {
  gu: number;
  gv: number;
  scale: Vec2;
  tall: Vec2;
  /** Allungamento orizzontale mentre gli occhi si spostano in fretta. */
  smear: number;
  lids: Vec2;
  yaw: number;
  pitch: number;
  roll: number;
  y: number;
}

const neutral = (): Expression => ({ gu: 0, gv: 0, scale: [1, 1], tall: [1, 1], smear: 0, lids: [0, 0], yaw: 0, pitch: 0, roll: 0, y: 0 });

/** Il gesto degli occhi in corso a `T` da fermo, per le anteprime e le esportazioni. */
export function idleActAt(T: number, p: Persona): { act: Act; at: number } | null {
  const ev = lastEvent(p.acts, T);
  return ev ? { act: actOf(ev.index, p.seed), at: ev.at } : null;
}

function expression(T: number, p: Persona): Expression {
  const e = neutral();
  const ev = lastEvent(p.acts, T);
  if (!ev) return e;
  const act = actOf(ev.index, p.seed);
  const dt = T - ev.at;
  const dur = Math.min(ev.next - ev.at - 0.1, 1.1 + hash(ev.index, p.seed + 42) * 1.5);
  if (dt > dur || act === "still") return e;
  const IN = 0.24;
  const OUT = 0.32;
  const env = (dt < IN ? ease.outBack(dt / IN) : 1) * (1 - ease.inOutCubic(clamp((dt - (dur - OUT)) / OUT)));
  const moving = Math.sin(Math.PI * clamp(dt / IN)) + Math.sin(Math.PI * clamp((dt - (dur - OUT)) / OUT));
  const r1 = hash(ev.index, p.seed + 43) * 2 - 1;
  const r2 = hash(ev.index, p.seed + 44) * 2 - 1;
  const side = r1 < 0 ? -1 : 1;
  switch (act) {
    case "look":
      e.gu = 0.2 * r1 * env;
      e.gv = 0.13 * r2 * env;
      e.smear = 0.22 * moving;
      break;
    case "curious":
      e.gu = 0.06 * r1 * env;
      e.gv = 0.04 * env;
      e.scale = [1 + 0.24 * env, 1 + 0.24 * env];
      e.roll = 7 * side * env;
      e.pitch = 2 * env;
      break;
    case "squint":
      e.gu = 0.14 * side * env;
      e.tall = [1 - 0.52 * env, 1 - 0.52 * env];
      e.yaw = 4 * side * env;
      e.smear = 0.15 * moving;
      break;
    case "wink": {
      const w = smoothstep(0.12, 0.2, dt) * (1 - smoothstep(0.5, 0.62, dt));
      e.lids = side < 0 ? [w, 0] : [0, w];
      e.tall = side < 0 ? [1, 1 - 0.1 * env] : [1 - 0.1 * env, 1];
      e.roll = 6 * side * env;
      e.gu = 0.04 * side * env;
      break;
    }
    case "up":
      e.gu = 0.05 * r1 * env;
      e.gv = 0.15 * env;
      e.scale = [1 - 0.08 * env, 1 - 0.08 * env];
      e.pitch = 4 * env;
      e.smear = 0.12 * moving;
      break;
    case "surprise": {
      e.scale = [1 + 0.18 * env, 1 + 0.18 * env];
      e.tall = [1 + 0.1 * env, 1 + 0.1 * env];
      const blink = Math.max(blinkShape(dt - 0.45), blinkShape(dt - 0.72));
      e.lids = [blink, blink];
      e.y = 0.03 * pulse(dt, 0.12, 0.08);
      break;
    }
    case "shy":
      e.gu = 0.08 * r1 * env;
      e.gv = -0.13 * env;
      e.tall = [1 - 0.2 * env, 1 - 0.2 * env];
      e.pitch = -4 * env;
      e.roll = 3 * side * env;
      e.smear = 0.12 * moving;
      break;
  }
  return e;
}

function express(pose: Pose, e: Expression) {
  const smearTall = 1 - e.smear * 0.45;
  pose.eyes = {
    l: scaleEye(pose.eyes.l, e.scale[0], e.tall[0] * smearTall, 1 + e.smear),
    r: scaleEye(pose.eyes.r, e.scale[1], e.tall[1] * smearTall, 1 + e.smear),
  };
  pose.gu += e.gu;
  pose.gv += e.gv;
  pose.lids = [Math.max(pose.lids[0], e.lids[0]), Math.max(pose.lids[1], e.lids[1])];
  pose.yaw += e.yaw;
  pose.pitch += e.pitch;
  pose.roll += e.roll;
  pose.y += e.y;
}

function idle(_t: number, T: number, p: Persona): Pose {
  const pose = life(T, p);
  express(pose, expression(T, p));
  follow(pose);
  return pose;
}

// ---------------------------------------------------------------------------
// Ragiona: lo sguardo in alto che gira piano, e un quarto di giro ogni tanto.

function reasoning(t: number, T: number, p: Persona): Pose {
  const pose = life(T, p);
  const P = 2.9 / p.tempo;
  const TURN = 0.64;
  const FIRST = 1.1;
  const swirl = (TAU * t) / 2.1;
  // il raggio fa lo stesso giro degli occhi, un poco più avanti
  pose.decor.push({ kind: "ray", angle: swirl + 0.5, alpha: 1 });
  pose.eyes = scaled(eyesFocus(p.style), 1, 0.86 + 0.1 * noise(t * 0.7, p.seed + 5));
  pose.gu += -0.08 + 0.035 * Math.cos(swirl);
  pose.gv += 0.085 + 0.03 * Math.sin(swirl);
  pose.pitch += 6 + 1.2 * Math.sin(swirl);
  pose.roll += 3;
  pose.y += 0.014 * Math.sin((TAU * t) / 1.5);
  if (t >= FIRST) {
    const k = Math.floor((t - FIRST) / P);
    const ph = t - FIRST - k * P;
    if (ph < TURN) {
      // a occhi chiusi, così quando torna dritto gli occhi sono sulla faccia nuova
      pose.turnY = p.quarterY * ease.inOutCubic(ph / TURN);
      pose.y += 0.05 * Math.sin((Math.PI * ph) / TURN);
      pose.eyeAlpha = 0;
    } else {
      pose.eyeAlpha = smoothstep(TURN, TURN + 0.14, ph);
      pose.lids = both(pose, 1 - smoothstep(TURN + 0.04, TURN + 0.22, ph));
      const settle = damped(ph - TURN, 0.045, 10, 18);
      pose.sy -= settle;
      pose.sx += settle * 0.5;
    }
    pose.eyeAlpha *= 1 - smoothstep(P - 0.14, P - 0.02, ph);
  }
  return pose;
}

// ---------------------------------------------------------------------------
// Scrive: mentre l'agente scrive in chat restano solo i puntini, tre blocchi
// grandi che saltano in onda. Il cubo si stringe nel centro e ne escono loro.

/** Mezzo lato di ciascun blocco e distanza tra i centri, in unità del corpo. */
const DOT = 0.34;
const DOT_GAP = 1.04;
/** Il fondo dei blocchi a terra: la fila resta centrata sul posto dell'agente. */
const DOT_BASE = -0.45;

function writing(t: number, T: number, p: Persona): Pose {
  const pose = life(T, p);
  const IN = 0.36;
  const k = ease.inOutCubic(clamp(t / IN));
  pose.scale = 1 - k;
  pose.eyeAlpha = 1 - smoothstep(0, 0.6, k);
  pose.lids = both(pose, smoothstep(0, 0.5, k));
  const CYCLE = 1 / p.tempo;
  const HOP = 0.44 / p.tempo;
  const STAGGER = 0.15 / p.tempo;
  const spread = ease.outBack(clamp((t - 0.06) / 0.42));
  for (let i = 0; i < 3; i++) {
    const since = t - 0.42 - i * STAGGER;
    let lift = 0;
    let sy = 1;
    let rot = 0;
    if (since >= 0) {
      const local = since % CYCLE;
      if (local < HOP) {
        const u = local / HOP;
        lift = 0.34 * 4 * u * (1 - u);
        sy = 1 + 0.14 * Math.sin(Math.PI * u);
        rot = (i === 1 ? -1 : 1) * 7 * Math.sin(TAU * u);
      } else sy = 1 - damped(local - HOP, 0.2, 13, 24);
    }
    pose.decor.push({
      kind: "block",
      x: (i - 1) * DOT_GAP * spread,
      y: DOT_BASE + lift,
      size: DOT * clamp(spread),
      sx: 1 / Math.sqrt(sy),
      sy,
      rot,
      alpha: 1,
    });
  }
  return pose;
}

// ---------------------------------------------------------------------------
// Penna: il cubo si stringe in una barra in corsivo col pennino sotto, corre
// lungo la riga in 1,5 s e torna all'inizio, finché scrive.

const PEN_HALF: Vec3 = [0.3, 1.18, 0.3];
const PEN_RADIUS = 0.24;
const PEN_FROM = -0.7;
const PEN_TO = 0.7;
const PEN_GROUND = -0.05;

function pen(t: number, T: number, p: Persona): Pose {
  const pose = life(T, p);
  const LINE = 2 / p.tempo;
  const TRAVEL = 1.5 / p.tempo;
  const BACK = 1.6 / p.tempo;
  const u = t % LINE;
  const travel = ease.inOutCubic(clamp(u / TRAVEL));
  const back = u > BACK ? ease.inOutCubic(clamp((u - BACK) / (LINE - BACK))) : 0;
  const reached = lerp(PEN_FROM, PEN_TO, travel);
  // il tremito della mano mentre scrive, la penna alzata mentre torna
  const buzz = u < TRAVEL ? 0.006 * Math.sin(TAU * 2.5 * u) + 0.004 * Math.sin(TAU * 11 * u) : 0;
  const lift = 0.1 * Math.sin(Math.PI * back) + buzz;
  pose.x = lerp(reached, PEN_FROM, back);
  pose.y = PEN_GROUND + lift;
  pose.sx = 1;
  pose.sy = 1;
  pose.hx = PEN_HALF[0] / p.half[0];
  pose.hy = PEN_HALF[1] / p.half[1];
  pose.hz = PEN_HALF[2] / p.half[2];
  pose.rk = PEN_RADIUS / p.radius;
  pose.roll += -36 + 3 * Math.sin(Math.PI * back);
  pose.yaw += 6 * (travel - 0.5) * (1 - back);
  pose.eyeAlpha = 0;
  pose.decor.push({ kind: "nib", alpha: 1 }, { kind: "trail", x0: PEN_FROM, x1: reached, lift, alpha: 1 - smoothstep(0.1, 0.9, back) });
  return pose;
}

// ---------------------------------------------------------------------------
// Legge: righe scorse in fretta, e ogni quattro la pagina che volta.

function reading(t: number, T: number, p: Persona): Pose {
  const pose = life(T, p);
  const S = 0.62 / p.tempo;
  const BACK = 0.16;
  const ROWS = 4;
  const TURN = 0.5;
  const row = S + BACK;
  const cycle = ROWS * row + TURN;
  const ct = t - Math.floor(t / cycle) * cycle;
  const top = 0.05;
  const step = 0.035;
  pose.eyes = eyesWide(p.style);
  pose.pitch -= 3;
  let smear = 0;
  if (ct < ROWS * row) {
    const r = Math.floor(ct / row);
    const rt = ct - r * row;
    if (rt < S) {
      pose.gu += lerp(-0.11, 0.11, ease.inOutSine(rt / S));
      pose.gv += top - r * step;
    } else {
      const b = (rt - S) / BACK;
      pose.gu += lerp(0.11, -0.11, ease.inOutCubic(b));
      pose.gv += top - (r + ease.inOutCubic(b)) * step;
      smear = 0.25 * Math.sin(Math.PI * b);
    }
  } else {
    const pt = (ct - ROWS * row) / TURN;
    pose.gu += -0.11;
    pose.gv += lerp(top - ROWS * step, top, ease.inOutCubic(pt));
    pose.decor.push({ kind: "sheen", u: lerp(1.5, -1.5, ease.inOutSine(pt)), alpha: Math.sin(Math.PI * pt) });
    pose.roll += 5 * Math.sin(Math.PI * pt);
    pose.lids = both(pose, blinkShape((pt - 0.35) * TURN));
  }
  if (smear > 0) pose.eyes = scaled(pose.eyes, 1, 1 - smear * 0.4, 1 + smear);
  pose.yaw += pose.gu * 30;
  return pose;
}

// ---------------------------------------------------------------------------
// Cerca: lo sguardo salta da un punto all'altro e il corpo manda onde quadrate.
// Ogni onda parte con un colpo di luce sul corpo, ruota appena allargandosi
// (una in un verso, la successiva nell'altro) e una luce le corre lungo il
// bordo. Ogni tanto qualcosa lo colpisce e spalanca gli occhi.

const SPOTS: Vec2[] = [
  [-0.15, 0.02],
  [0.15, 0.05],
  [-0.05, 0.1],
  [0.14, -0.03],
];

function searching(t: number, T: number, p: Persona): Pose {
  const pose = life(T, p);
  const HOLD = 0.5 / p.tempo;
  const MOVE = 0.2;
  const per = HOLD + MOVE;
  const i = Math.floor(t / per);
  const lt = t - i * per;
  const offset = p.seed % SPOTS.length;
  const from = SPOTS[(i + offset + SPOTS.length - 1) % SPOTS.length]!;
  const to = SPOTS[(i + offset) % SPOTS.length]!;
  const k = ease.inOutCubic(clamp(lt / MOVE));
  const smear = 0.28 * Math.sin(Math.PI * clamp(lt / MOVE));
  const found = i % 4 === 3 ? ease.outBack(clamp((lt - MOVE) / 0.18)) * (1 - smoothstep(HOLD - 0.1, HOLD + MOVE, lt)) : 0;
  pose.eyes = scaled(eyesOpen(p.style, 1.05), 1 + 0.2 * found, 1 - smear * 0.4, 1 + smear);
  pose.gu += lerp(from[0], to[0], k);
  pose.gv += lerp(from[1], to[1], k);
  pose.yaw += pose.gu * 105;
  pose.pitch += pose.gv * 60;
  pose.y += 0.02 * pulse(lt, MOVE, 0.06) + 0.03 * found;
  const EVERY = 1.05 / p.tempo;
  const LIFE = 1.3;
  const born = Math.floor(t / EVERY);
  for (let n = 0; n < 2; n++) {
    const wave = born - n;
    const age = t - wave * EVERY;
    if (wave < 0 || age < 0 || age >= LIFE) continue;
    const a = age / LIFE;
    const turn = wave % 2 === 0 ? 1 : -1;
    pose.decor.push({
      kind: "ring",
      scale: 1.05 + 0.75 * ease.outCubic(a),
      alpha: 0.6 * (1 - a),
      twist: turn * 0.28 * ease.outCubic(a),
      head: wave * 2.1 + turn * a * TAU * 1.1,
    });
    // il colpo di luce e il piccolo sussulto quando l'onda parte
    if (age < 0.3) {
      const flash = (1 - age / 0.3) ** 2;
      pose.decor.push({ kind: "flash", alpha: flash });
      pose.sy -= 0.03 * flash;
      pose.sx += 0.015 * flash;
    }
  }
  return pose;
}

// ---------------------------------------------------------------------------
// Lavora: si ribalta sullo spigolo, salto dopo salto.

function working(t: number, T: number, p: Persona): Pose {
  const pose = life(T, p);
  const P = 1.22 / p.tempo;
  const ph = t - Math.floor(t / P) * P;
  const flip = p.quarterX > 90;
  const height = flip ? 0.42 : 0.3;
  const LIFT = 0.16;
  const AIR = 0.5;
  const LAND = LIFT + AIR;
  pose.eyes = eyesFocus(p.style);
  pose.gv += -0.04;
  let squash = 0;
  if (ph < LIFT) squash = 0.1 * ease.outCubic(ph / LIFT);
  else if (ph < LAND) {
    const u = (ph - LIFT) / AIR;
    pose.y += height * 4 * u * (1 - u);
    squash = -0.07 * (1 - u) ** 2;
    const k = clamp((ph - LIFT - 0.02) / (AIR - 0.06));
    // finito il giro il corpo è uguale a prima: si riparte da zero, con gli occhi sulla faccia nuova
    pose.turnX = k < 1 ? p.quarterX * ease.inOutCubic(k) : 0;
  } else squash = damped(ph - LAND, 0.14, 8, 17);
  pose.sy -= squash;
  pose.sx += squash * 0.55;
  pose.eyeAlpha = clamp(1 - smoothstep(LIFT - 0.04, LIFT + 0.04, ph) + smoothstep(LAND - 0.04, LAND + 0.06, ph));
  if (ph >= LAND - 0.04) pose.lids = both(pose, 1 - smoothstep(LAND - 0.02, LAND + 0.14, ph));
  const age = ph - LAND;
  if (age >= 0 && age < 0.45) {
    const e = ease.outCubic(age / 0.45);
    for (const side of [-1, 1])
      for (const n of [0, 1]) {
        const spread = n === 0 ? 1 : 0.62;
        pose.decor.push({
          kind: "chip",
          x: side * (0.62 + 0.62 * e * spread),
          y: p.bottom + 0.12 + (0.42 - 0.3 * n) * e - 0.5 * e * e,
          size: (n === 0 ? 0.2 : 0.15) * (1 - 0.35 * e),
          rot: side * e * (n === 0 ? 140 : 90),
          alpha: 1 - age / 0.45,
          light: n === 1,
        });
      }
  }
  return pose;
}

// ---------------------------------------------------------------------------
// Fatto: un salto; l'occhio destro diventa una V, il sinistro resta un occhietto contento.

function done(t: number, T: number, p: Persona): Pose {
  const pose = life(T, p);
  const LIFT = 0.16;
  const LAND = 0.6;
  let squash = 0;
  if (t < LIFT) squash = 0.11 * ease.outCubic(t / LIFT);
  else if (t < LAND) {
    const u = (t - LIFT) / (LAND - LIFT);
    pose.y += 0.26 * 4 * u * (1 - u);
    squash = -0.06 * (1 - u) ** 2;
    pose.pitch += 8 * Math.sin(Math.PI * u);
  } else squash = damped(t - LAND, 0.12, 8, 16);
  pose.sy -= squash;
  pose.sx += squash * 0.55;
  const m = t < 1.45 ? ease.outBack(clamp((t - 0.2) / 0.26)) : 1 - ease.inOutCubic(clamp((t - 1.45) / 0.26));
  const open = eyesOpen(p.style);
  const check = { l: open.l, r: eyeCheck(p.style, p.style.gap) };
  pose.eyes = { l: scaleEye(open.l, 1, 1 - 0.14 * clamp(m)), r: lerpEyes(open, check, m).r };
  if (t < 1.8) pose.lids = [0, 0];
  const proud = smoothstep(0.2, 0.5, t) * (1 - smoothstep(1.4, 1.8, t));
  pose.gu += 0.03 * proud;
  pose.gv += 0.03 * proud;
  pose.pitch += 4 * proud;
  pose.roll += 4 * proud;
  const age = t - LAND;
  if (age >= 0 && age < 0.55) {
    const e = ease.outCubic(age / 0.55);
    for (let n = 0; n < 6; n++) {
      const a = (90 + (n - 2.5) * 26) * (Math.PI / 180);
      const d = 0.95 + 0.5 * e;
      pose.decor.push({
        kind: "chip",
        x: Math.cos(a) * d,
        y: Math.sin(a) * d * 0.9,
        size: 0.15 * (1 - 0.4 * e),
        rot: (n % 2 ? 1 : -1) * 120 * e,
        alpha: 1 - age / 0.55,
        light: n % 2 === 0,
      });
    }
  }
  return pose;
}

export const STATES: Record<CubeState, StateDef> = {
  idle: { pose: idle, blinkIn: true },
  reasoning: { pose: reasoning, blinkIn: true },
  writing: { pose: writing, blinkIn: true },
  pen: { pose: pen, blinkIn: false, blend: 0.5 },
  reading: { pose: reading, blinkIn: true },
  searching: { pose: searching, blinkIn: true },
  working: { pose: working, blinkIn: false },
  done: { pose: done, duration: 2.1, next: "idle", blinkIn: false },
};

// ---------------------------------------------------------------------------
// Fusione tra stati

/** Un giro equivale al giro più vicino a zero dello stesso aspetto: si torna dritti per la via breve. */
const nearest = (deg: number, quarter: number) => deg - quarter * Math.round(deg / quarter);

export function blendPose(a: Pose, b: Pose, t: number, p: Persona): Pose {
  const out = 1 - t;
  return {
    yaw: lerp(a.yaw, b.yaw, t),
    pitch: lerp(a.pitch, b.pitch, t),
    roll: lerp(a.roll, b.roll, t),
    turnY: lerp(nearest(a.turnY, p.quarterY), b.turnY, t),
    turnX: lerp(nearest(a.turnX, p.quarterX), b.turnX, t),
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    sx: lerp(a.sx, b.sx, t),
    sy: lerp(a.sy, b.sy, t),
    scale: lerp(a.scale, b.scale, t),
    hx: lerp(a.hx, b.hx, t),
    hy: lerp(a.hy, b.hy, t),
    hz: lerp(a.hz, b.hz, t),
    rk: lerp(a.rk, b.rk, t),
    eyes: lerpEyes(a.eyes, b.eyes, t),
    gu: lerp(a.gu, b.gu, t),
    gv: lerp(a.gv, b.gv, t),
    lids: [lerp(a.lids[0], b.lids[0], t), lerp(a.lids[1], b.lids[1], t)],
    eyeAlpha: lerp(a.eyeAlpha, b.eyeAlpha, t),
    decor: [
      // i blocchi di «scrive» non svaniscono: rientrano nel centro mentre l'agente torna grande
      ...a.decor.map((d) => (d.kind === "block" ? { ...d, x: d.x * out, y: d.y * out, size: d.size * out } : { ...d, alpha: d.alpha * out })),
      ...b.decor.map((d) => ({ ...d, alpha: d.alpha * t })),
    ],
  };
}
