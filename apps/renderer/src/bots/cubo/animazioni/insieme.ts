/*
 * Agenti e messaggi (orbit, sending, receiving), in 3D vero (solo le
 * decorazioni `block` e `chip`); il terminale resta `>_`.
 *
 * - Agenti (orbit) · «Un compagno»: un cubetto piccolo a sinistra (in sidebar
 *   l'angolo in basso a destra è del pallino di attività); il Bot lo guarda e
 *   quello risponde con un saltello, poco dopo.
 * - Manda (sending, 1,6 s): carica, spinge, e un tassello parte dalla testa
 *   verso l'alto a destra.
 * - Riceve (receiving, 1,2 s) · «In testa»: un tassello arriva dall'alto e il
 *   corpo lo assorbe con un breve schiacciamento, poi torna in posa.
 */
import type { Animazione, PersonaBot, PoseBot, TrattoOcchio, RettOcchio } from "./tipi";
import { life, follow, both, scaled, blinkShape } from "../motore/states";
import { eyesOpen } from "../motore/eyes";
import { clamp, damped, ease, lerp, smoothstep, type Vec2 } from "../motore/math";

const inQuad = (k: number) => k * k;
const outQuad = (k: number) => 1 - (1 - k) * (1 - k);
/** Una finestra morbida: sale tra a e b, scende tra c e d. */
const win = (t: number, a: number, b: number, c: number, d: number) => smoothstep(a, b, t) * (1 - smoothstep(c, d, t));
/** Un saltello: alzata (parabola) e schiacciamento all'atterraggio. */
function hop(dt: number, dur: number, h: number) {
  if (dt < 0) return { lift: 0, sy: 1 };
  if (dt < dur) {
    const u = dt / dur;
    return { lift: h * 4 * u * (1 - u), sy: 1 + 0.08 * Math.sin(Math.PI * u) };
  }
  return { lift: 0, sy: 1 - damped(dt - dur, 0.12, 12, 20) };
}

// ---------------------------------------------------------------------------
// I segni ammessi del terminale (unità d'occhio, come in volti.ts): >, >>, _ e il blocco

const W = 0.78;
const PROMPT: Vec2[] = [
  [-0.15, 0.31],
  [0.15, 0.05],
  [-0.15, -0.21],
];
const prompt: TrattoOcchio = { pts: PROMPT, w: W };
/** >> in un occhio solo: il primo come tratto, il secondo come due segmenti (il limite della GPU). */
const doppio: TrattoOcchio[] = (() => {
  const at = (dx: number) => PROMPT.map(([x, y]) => [dx + x * 0.7, 0.05 + (y - 0.05) * 0.7] as Vec2);
  const a = at(-0.23);
  const b = at(0.23);
  return [
    { pts: a, w: W * 0.8 },
    { pts: [b[0]!, b[1]!], w: W * 0.8 },
    { pts: [b[1]!, b[2]!], w: W * 0.8 },
  ];
})();
const cursore: TrattoOcchio = {
  pts: [
    [-0.19, -0.3],
    [0, -0.3],
    [0.19, -0.3],
  ],
  w: W,
};
const bloccoCursore: RettOcchio = { x: 0, y: -0.04, hw: 0.52, hh: 0.3, rx: 0.22 };

type Segni = NonNullable<PoseBot["segni"]>;
const term = (intesa: boolean, blocco = false): Segni => [{ tratti: intesa ? doppio : [prompt] }, blocco ? { rettangoli: [bloccoCursore] } : { tratti: [cursore] }];

/** Gli occhi contenti: più bassi, appena in su. */
function contento(pose: PoseBot, k: number) {
  if (k <= 0) return;
  pose.eyes = scaled(pose.eyes, 1, 1 - 0.42 * k, 1 + 0.05 * k);
  pose.gv += 0.025 * k;
  pose.lids = both(pose, 0);
}

// ---------------------------------------------------------------------------
// Agenti: compagni piccoli, fermi al suo fianco, che rispondono ai suoi sguardi

const C_X = 1.36;
const C_S = 0.2;

interface Compagno {
  lato: -1 | 1;
  /** Quando lo guarda, nel giro (secondi). */
  guarda: number;
}

function compagni(lista: Compagno[], P: number, insieme: boolean) {
  return (t: number, T: number, p: PersonaBot): PoseBot => {
    const pose: PoseBot = life(T, p);
    const per = P / p.tempo;
    const giro = Math.floor(t / per);
    const c = t - giro * per;
    // entrando i compagni crescono accanto a lui
    const spawn = ease.outBack(clamp((t - 0.1) / 0.6));
    // l'intesa: ogni secondo giro, un piccolo salto tutti insieme
    const intesa = insieme && giro % 2 === 1;
    const SALTO = per - 1.5;
    let gx = 0;
    for (const k of lista) {
      const look = win(c, k.guarda, k.guarda + 0.35, k.guarda + 1.15, k.guarda + 1.5);
      gx += k.lato * look;
      // risponde allo sguardo con un saltello, poco dopo che lui l'ha guardato
      let h = hop(c - k.guarda - 0.45, 0.34, 0.2);
      if (intesa) {
        const s = hop(c - SALTO - 0.05, 0.36, 0.22);
        h = { lift: h.lift + s.lift, sy: h.sy * s.sy };
      }
      pose.decor.push({
        kind: "block",
        x: k.lato * lerp(C_X * 0.6, C_X, spawn),
        y: p.bottom + h.lift,
        size: C_S * clamp(spawn * 1.3),
        sx: 1 / Math.sqrt(h.sy),
        sy: h.sy,
        rot: 0,
        alpha: 1,
      });
    }
    // lo sguardo va al compagno; la testa segue appena
    pose.gu += 0.12 * gx;
    pose.gv -= 0.02 * Math.abs(gx);
    pose.yaw += 8 * gx;
    follow(pose, 0.25);
    // quando il compagno risponde, gli occhi si fanno contenti un momento
    let felice = 0;
    for (const k of lista) felice = Math.max(felice, win(c, k.guarda + 0.6, k.guarda + 0.75, k.guarda + 1.1, k.guarda + 1.35));
    let momento = false;
    if (intesa) {
      const me = hop(c - SALTO, 0.38, 0.12);
      pose.y += me.lift;
      pose.sy *= me.sy;
      pose.sx *= 1 + (1 - me.sy) * 0.5;
      felice = Math.max(felice, win(c, SALTO + 0.1, SALTO + 0.25, SALTO + 0.9, SALTO + 1.2));
      momento = c > SALTO - 0.05 && c < SALTO + 1.0;
    }
    contento(pose, felice * 0.8);
    if (p.volto === "terminale") pose.segni = term(momento);
    return pose;
  };
}

// a sinistra: in sidebar l'angolo in basso a destra è del pallino di attività
const unCompagno = compagni([{ lato: -1, guarda: 1.0 }], 4.2, false);

// ---------------------------------------------------------------------------
// Manda: carica, spinge, e un tassello parte dalla testa

const PARTE = 0.36;
const VOLO = 0.75;

function manda(t: number, T: number, p: PersonaBot): PoseBot {
  const pose: PoseBot = life(T, p);
  const top = -p.bottom;
  const u = clamp((t - PARTE) / VOLO);
  const from: Vec2 = [0.15, top - 0.15];
  const to: Vec2 = [1.65, 1.35];
  const dove: Vec2 = [lerp(from[0], to[0], inQuad(u)), lerp(from[1], to[1], u) + 0.4 * Math.sin(Math.PI * u * 0.8)];
  // il corpo: carica (si schiaccia e si piega indietro), spinge in su
  const carica = win(t, 0, PARTE * 0.9, PARTE, PARTE + 0.12);
  pose.sy *= 1 - 0.06 * carica;
  pose.sx *= 1 + 0.03 * carica;
  pose.roll += 5 * carica;
  const spinta = hop(t - PARTE, 0.32, 0.08);
  pose.y += spinta.lift;
  if (t > PARTE) pose.sy *= spinta.sy;
  pose.roll -= 5 * win(t, PARTE, PARTE + 0.1, PARTE + 0.35, PARTE + 0.6);
  // gli occhi: stretti mentre carica, poi seguono il tassello, poi contenti; all'ultimo tornano normali
  const segui = win(t, PARTE - 0.1, PARTE + 0.05, 1.05, 1.3);
  pose.eyes = scaled(eyesOpen(p.style), 1, 1 - 0.22 * carica);
  pose.gu += 0.04 * carica + 0.13 * segui * clamp(dove[0] / 1.5, 0, 1);
  pose.gv += 0.1 * segui * clamp(dove[1] / 1.3, 0, 1);
  pose.lids = [0, 0];
  follow(pose, 0.45 * (1 - smoothstep(1.3, 1.55, t)));
  const felice = win(t, 1.08, 1.22, 1.38, 1.56);
  contento(pose, felice);
  if (t >= PARTE && u < 1) {
    pose.decor.push({ kind: "chip", x: dove[0], y: dove[1], size: 0.44 * lerp(1, 0.75, u), rot: -200 * u, alpha: 1 - smoothstep(0.75, 1, u), light: false });
  }
  if (p.volto === "terminale") pose.segni = term(false);
  return pose;
}

// ---------------------------------------------------------------------------
// Riceve: un tassello arriva e il corpo lo assorbe

const ARRIVA = 0.42;

function riceve(from: Vec2, to: Vec2, arco: number, colpoY: number) {
  return (t: number, T: number, p: PersonaBot): PoseBot => {
    const pose: PoseBot = life(T, p);
    const u = clamp(t / ARRIVA);
    const at: Vec2 = [lerp(from[0], to[0], outQuad(u)), lerp(from[1], to[1], inQuad(u)) + arco * Math.sin(Math.PI * u)];
    const dt = t - ARRIVA;
    const prima = 1 - smoothstep(ARRIVA - 0.05, ARRIVA + 0.05, t);
    pose.gu += 0.12 * clamp(at[0] / 1.6, -1, 1) * prima;
    pose.gv += 0.11 * clamp(at[1] / 1.6, -0.3, 1) * prima;
    pose.yaw += 7 * clamp(at[0] / 1.6, -1, 1) * prima;
    // si sporge appena verso il tassello, poi il colpo lo spinge indietro
    const lato = Math.sign(from[0]) || 1;
    pose.x += lato * (0.04 * win(t, 0.1, 0.35, ARRIVA, ARRIVA + 0.1) - 0.03 * win(t, ARRIVA, ARRIVA + 0.06, 0.6, 0.8));
    if (dt >= 0) {
      const sq = damped(dt, 0.1, 9, 18);
      pose.sy *= 1 - sq * colpoY;
      pose.sx *= 1 + sq * 0.5 * colpoY;
    }
    // sorpresa, un battito, poi contento con un saltello
    const sorpresa = win(t, ARRIVA, ARRIVA + 0.08, 0.62, 0.74);
    pose.eyes = scaled(eyesOpen(p.style), 1 + 0.18 * sorpresa, 1 + 0.06 * sorpresa);
    pose.gv += 0.04 * sorpresa;
    const battito = blinkShape(t - 0.7);
    pose.lids = [battito, battito];
    follow(pose, 0.4 * prima);
    // il tassello: arriva girando e, toccato il corpo, ci entra (in 3D si fonde con lui)
    if (t < ARRIVA + 0.08) {
      const dentro = smoothstep(ARRIVA - 0.04, ARRIVA + 0.08, t);
      pose.decor.push({ kind: "chip", x: at[0], y: at[1], size: 0.44 * (1 - 0.6 * dentro), rot: 220 * u, alpha: smoothstep(0, 0.15, u) * (1 - dentro), light: false });
    }
    if (p.volto === "terminale") pose.segni = term(false);
    return pose;
  };
}

const sullaTesta = riceve([-1.5, 1.6], [0.05, 0.85], 0.3, 1);

export const ANIMAZIONE: Animazione = {
  id: "insieme",
  nome: "Agenti e messaggi",
  stati: {
    orbit: [{ nome: "Un compagno", blinkIn: true, segue: 0.15, pose: unCompagno }],
    sending: [{ nome: "Tassello", blinkIn: false, segue: 0, duration: 1.6, next: "idle", pose: manda }],
    receiving: [{ nome: "In testa", blinkIn: false, segue: 0, duration: 1.2, next: "idle", pose: sullaTesta }],
  },
};
