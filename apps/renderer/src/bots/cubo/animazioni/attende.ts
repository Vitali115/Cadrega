/*
 * Ti aspetta (waiting) ed Errore (failed).
 *
 * Ti aspetta · «Ti guarda»: il Bot si gira verso chi usa l'app e aspetta, col
 * respiro e, di rado, un saltello leggero di richiamo. Entrando si raddrizza e
 * alza lo sguardo verso la persona, e resta così: è la posa a distinguerlo da
 * Fermo. Occhi dritti e simmetrici. Terminale: `>_` col cursore che lampeggia
 * regolare.
 *
 * Errore: chiaro ma non drammatico. Un piccolo scossone, il Bot è dispiaciuto
 * (occhi bassi, un sospiro), poi si ricompone. Terminale: `- -` nel colpo, poi il
 * cursore spento che si riaccende.
 */
import type { Animazione, PoseBot, PersonaBot, TrattoOcchio, RettOcchio } from "./tipi";
import { life, scaled } from "../motore/states";
import { eyesOpen, scaleEye, type Eye, type EyePair } from "../motore/eyes";
import { clamp, damped, ease, lastEvent, schedule, smoothstep, type Vec2 } from "../motore/math";

// ---------------------------------------------------------------------------
// Aiuti

type Segno = { tratti?: TrattoOcchio[]; rettangoli?: RettOcchio[] };

/** I segni del terminale a riposo (volti.ts), da spostare e piegare. */
const PROMPT: Vec2[] = [[-0.15, 0.31], [0.15, 0.05], [-0.15, -0.21]];
const W = 0.78;
const prompt = (dx = 0, dy = 0, k = 1): Segno => ({ tratti: [{ pts: PROMPT.map(([x, y]) => [x * k + dx, y * k + dy] as Vec2), w: W }] });
const cursore = (dy = 0, largo = 1, dx = 0): Segno =>
  largo <= 0.3 ? {} : { tratti: [{ pts: [[-0.19 * largo + dx, -0.3 + dy], [dx, -0.3 + dy], [0.19 * largo + dx, -0.3 + dy]], w: W }] };
/** «- -»: gli occhi chiusi del terminale, una lineetta per occhio a metà altezza. */
const chiuso = (dy = 0): Segno => ({ tratti: [{ pts: [[-0.19, dy], [0, dy], [0.19, dy]], w: W }] });

const sposta = (e: Eye, du: number, dv: number): Eye => ({ pts: e.pts.map(([u, v]) => [u + du, v + dv]) as Eye["pts"], w: e.w });
/** Inclina un occhio attorno al suo centro: gradi, positivo antiorario. */
const inclina = (e: Eye, deg: number): Eye => {
  const cx = (e.pts[0][0] + e.pts[2][0]) / 2;
  const cy = (e.pts[0][1] + e.pts[2][1]) / 2;
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  return { pts: e.pts.map(([u, v]) => [cx + (u - cx) * c - (v - cy) * s, cy + (u - cx) * s + (v - cy) * c]) as Eye["pts"], w: e.w };
};

/** Un saltello: carica, volo alto `h`, atterraggio che si smorza. `aria` è 0–1 durante il volo. */
function salto(dt: number, h: number) {
  const r = { y: 0, sq: 0, aria: 0 };
  if (dt < 0 || dt > 1.4) return r;
  const A = 0.11;
  const F = 0.32;
  if (dt < A) r.sq = 0.07 * ease.outCubic(dt / A);
  else if (dt < A + F) {
    const u = (dt - A) / F;
    r.y = h * 4 * u * (1 - u);
    r.sq = -0.05 * Math.sin(Math.PI * u);
    r.aria = Math.sin(Math.PI * u);
  } else r.sq = damped(dt - A - F, 0.07, 9, 18);
  return r;
}
const applica = (pose: PoseBot, s: { y: number; sq: number }) => {
  pose.y += s.y;
  pose.sy -= s.sq;
  pose.sx += s.sq * 0.55;
};

/** I calendari dei saltelli, uno per seme (schedule costruisce un elenco: non a ogni fotogramma). */
const calendari = new Map<string, ReturnType<typeof schedule>>();
const calendario = (seed: number, min: number, max: number) => {
  const k = `${seed}:${min}:${max}`;
  let c = calendari.get(k);
  if (!c) calendari.set(k, (c = schedule(seed, min, max)));
  return c;
};

/**
 * L'ultimo saltello prima di `t`: il primo subito (a `primo` s, per farsi notare),
 * poi ogni `min`–`max` s. Dopo un minuto di attesa ne salta uno su due: non stanca.
 */
function ultimo(t: number, p: PersonaBot, min: number, max: number, primo = 0.4): { at: number; index: number } | null {
  if (t < primo) return null;
  const ev = lastEvent(calendario(p.seed + 701, min, max), t);
  if (!ev || ev.at < primo + 2.2) return { at: primo, index: -1 };
  if (ev.at > 60 && ev.index % 2 === 1) {
    const prima = lastEvent(calendario(p.seed + 701, min, max), ev.at - 0.01);
    return prima ? { at: prima.at, index: prima.index } : { at: primo, index: -1 };
  }
  return { at: ev.at, index: ev.index };
}

/**
 * L'attenzione: entrando si raddrizza (niente inclinazione di carattere, un poco
 * più alto e stretto), alza la testa e lo sguardo verso la persona, occhi appena
 * più grandi; e resta così tra un richiamo e l'altro. È questa posa, non il
 * saltello, a distinguerlo da Fermo.
 */
function attento(pose: PoseBot, p: PersonaBot, k: number) {
  pose.yaw *= 1 - 0.85 * k;
  pose.roll = pose.roll * (1 - 0.8 * k);
  pose.pitch = pose.pitch * (1 - 0.6 * k) + 13 * k;
  pose.sy += 0.035 * k;
  pose.sx -= 0.015 * k;
  pose.y += 0.015 * k;
  pose.gu *= 1 - 0.7 * k;
  pose.gv = pose.gv * (1 - 0.5 * k) + 0.09 * k;
  pose.eyes = scaled(eyesOpen(p.style), 1 + 0.08 * k);
}

const èTerminale = (p: PersonaBot) => p.volto === "terminale";

/** Il volto del terminale mentre aspetta: «>_» col cursore che lampeggia regolare, anche nel richiamo (il blocco «▮» vuol dire «lavoro in corso»). */
function terminaleAspetta(t: number): [Segno, Segno] {
  return [prompt(), t % 1.1 < 0.62 ? cursore() : {}];
}

// ---------------------------------------------------------------------------
// Ti aspetta

/** Il richiamo: un saltello leggero, raro (il primo subito, poi ogni 10–16 s). Restituisce se è in corso. */
function richiamo(pose: PoseBot, t: number, p: PersonaBot, min: number, max: number): boolean {
  const ev = ultimo(t, p, min, max, 0.45);
  if (!ev) return false;
  const dt = t - ev.at;
  const s = salto(dt, 0.1);
  applica(pose, s);
  if (s.aria > 0) {
    pose.eyes = scaled(pose.eyes, 1 + 0.07 * s.aria);
    pose.lids = [0, 0];
    pose.pitch += 3 * s.aria;
  }
  return dt >= 0 && dt < 0.75;
}

/** 1 · Ti guarda: di fronte, fermo, respira; ogni tanto un saltello leggero. */
function tiGuarda(t: number, T: number, p: PersonaBot): PoseBot {
  const pose = life(T, p) as PoseBot;
  const k = smoothstep(0, 0.7, t);
  attento(pose, p, k);
  // un respiro appena più profondo di quello di fondo
  const r = Math.sin((t * Math.PI * 2) / 4.2);
  pose.sy += 0.008 * r * k;
  pose.y += 0.006 * r * k;
  richiamo(pose, t, p, 10, 16);
  if (èTerminale(p)) pose.segni = terminaleAspetta(t);
  return pose;
}

// ---------------------------------------------------------------------------
// Errore

/** Gli occhi dispiaciuti: più bassi, appena inclinati verso l'interno in alto, lo sguardo giù. */
function dispiaciuti(p: PersonaBot, k: number): EyePair {
  const open = eyesOpen(p.style);
  const h = p.style.height;
  // per Terminale niente inclinazione: piegando l'occhio il motore farebbe ricomparire la capsula al posto dei segni
  const g = p.volto === "terminale" ? 0 : 15;
  return {
    l: sposta(inclina(scaleEye(open.l, 1, 1 - 0.34 * k), -g * k), 0.02 * h * k, -0.05 * h * k),
    r: sposta(inclina(scaleEye(open.r, 1, 1 - 0.34 * k), g * k), -0.02 * h * k, -0.05 * h * k),
  };
}
const lerpN = (a: number, b: number, t: number) => a + (b - a) * t;
const mescola = (a: EyePair, b: EyePair, t: number): EyePair => {
  const m = (x: Eye, y: Eye): Eye => ({ pts: x.pts.map((q, i) => [lerpN(q[0], y.pts[i]![0], t), lerpN(q[1], y.pts[i]![1], t)]) as Eye["pts"], w: lerpN(x.w, y.w, t) });
  return { l: m(a.l, b.l), r: m(a.r, b.r) };
};

/** Il sospiro: il corpo si abbassa e risale, gli occhi si socchiudono. */
function sospiro(pose: PoseBot, dt: number) {
  if (dt < 0 || dt > 1.8) return;
  const s = Math.sin(Math.PI * (dt / 1.8));
  pose.sy -= 0.045 * s;
  pose.sx += 0.02 * s;
  pose.y -= 0.02 * s;
  pose.lids = [Math.max(pose.lids[0], 0.45 * s), Math.max(pose.lids[1], 0.45 * s)];
}

/** 1 · Scossone: si ritrae, un brivido di lato, poi dispiaciuto con un sospiro; si assesta. Terminale: «- -» nel colpo, poi «>» col cursore spento che si riaccende. */
function scossone(t: number, T: number, p: PersonaBot): PoseBot {
  const pose = life(T, p) as PoseBot;
  // il colpo: si schiaccia e chiude gli occhi
  const colpo = t < 0.09 ? ease.outCubic(t / 0.09) : 1 - smoothstep(0.09, 0.5, t);
  pose.sy -= 0.1 * colpo;
  pose.sx += 0.06 * colpo;
  // il brivido
  const shake = damped(t - 0.08, 1, 4.2, 34);
  pose.x += 0.05 * shake;
  pose.roll += 5 * shake;
  // dispiaciuto, poi a 4,5 s si ricompone a metà (resta un poco giù fino a che l'app torna ferma)
  const giù = smoothstep(0.4, 1.0, t) * (1 - 0.55 * smoothstep(4.4, 5.4, t));
  pose.eyes = mescola(eyesOpen(p.style), dispiaciuti(p, 1), giù);
  pose.gv -= 0.06 * giù;
  pose.gu *= 1 - 0.6 * giù;
  pose.pitch -= 7 * giù;
  pose.yaw *= 1 - 0.5 * giù;
  pose.y -= 0.015 * giù;
  const strizza = t < 0.5 ? 0.8 * (t < 0.06 ? t / 0.06 : 1 - smoothstep(0.25, 0.5, t)) : 0;
  pose.lids = [Math.max(pose.lids[0], strizza), Math.max(pose.lids[1], strizza)];
  sospiro(pose, t - 2.1);
  // ricomporsi: un piccolo cenno
  pose.pitch += 5 * Math.sin(Math.PI * clamp((t - 4.5) / 0.5));
  if (èTerminale(p)) {
    // «- -» nel colpo, poi «>» col cursore spento; a 3,2 s il cursore si riaccende, fermo
    if (t < 0.55) pose.segni = [chiuso(), chiuso(-0.04)];
    else pose.segni = [prompt(0, -0.03 * giù), t < 3.2 ? {} : cursore(-0.06 * giù)];
  }
  return pose;
}

/** 2 · No, scusa: scuote la testa, sospira, si scrolla e torna fermo (4,4 s). Terminale: il cursore si spegne e si riaccende. */
function noScusa(t: number, T: number, p: PersonaBot): PoseBot {
  const pose = life(T, p) as PoseBot;
  // un sobbalzo piccolo
  const colpo = t < 0.08 ? t / 0.08 : 1 - smoothstep(0.08, 0.4, t);
  pose.sy -= 0.07 * colpo;
  pose.sx += 0.04 * colpo;
  // «no» con la testa
  const no = Math.sin(Math.max(0, t - 0.15) * 15) * Math.exp(-Math.max(0, t - 0.15) * 2.4) * smoothstep(0.1, 0.2, t);
  pose.yaw += 13 * no;
  pose.gu -= 0.05 * no;
  const giù = smoothstep(0.3, 0.8, t) * (1 - smoothstep(3.1, 3.6, t));
  pose.eyes = mescola(eyesOpen(p.style), dispiaciuti(p, 1), giù);
  pose.gv -= 0.05 * giù;
  pose.pitch -= 6 * giù;
  sospiro(pose, t - 1.5);
  // si scrolla: un brivido veloce di tutto il corpo, poi un saltello minimo
  const scrolla = t > 3.1 ? Math.sin((t - 3.1) * 55) * Math.exp(-(t - 3.1) * 7) : 0;
  pose.sx += 0.03 * scrolla;
  pose.sy -= 0.03 * scrolla;
  applica(pose, salto(t - 3.45, 0.06));
  if (èTerminale(p)) {
    // il cursore si spegne col «no» e si riaccende quando si scrolla
    pose.segni = [prompt(0, -0.03 * giù), t > 0.3 && t < 3.1 ? {} : cursore(-0.04 * giù)];
  }
  return pose;
}

/** 3 · Inciampa: un mezzo inciampo in avanti sullo spigolo, occhi sgranati, poi si raddrizza e scuote via (5 s). Terminale: «- -» quando strizza, poi il cursore spento che si riaccende. */
function inciampa(t: number, T: number, p: PersonaBot): PoseBot {
  const pose = life(T, p) as PoseBot;
  // inciampo: va avanti sullo spigolo e torna, con un rimbalzo
  const giro = t < 0.22 ? -22 * ease.outCubic(t / 0.22) : -22 * Math.exp(-(t - 0.22) * 4.2) * Math.cos((t - 0.22) * 9);
  pose.turnX += giro;
  // occhi sgranati, poi un battito lungo
  const sgrana = smoothstep(0, 0.1, t) * (1 - smoothstep(0.5, 0.8, t));
  const giù = smoothstep(0.9, 1.4, t) * (1 - smoothstep(3.6, 4.4, t));
  pose.eyes = mescola(scaled(eyesOpen(p.style), 1 + 0.18 * sgrana), dispiaciuti(p, 0.85), giù);
  const battito = t > 0.75 && t < 1.1 ? Math.sin(Math.PI * ((t - 0.75) / 0.35)) : 0;
  pose.lids = [Math.max(pose.lids[0], battito), Math.max(pose.lids[1], battito)];
  pose.gv -= 0.05 * giù;
  pose.pitch -= 5 * giù;
  pose.roll += 4 * giù;
  sospiro(pose, t - 2.0);
  // scuote via: piccolo «no» veloce
  const via = t > 3.6 ? Math.sin((t - 3.6) * 22) * Math.exp(-(t - 3.6) * 5) : 0;
  pose.yaw += 8 * via;
  if (èTerminale(p)) {
    // «- -» quando strizza (0,1–0,7 s e nel battito), poi «>» col cursore spento fino a 3,6 s
    if ((t > 0.1 && t < 0.7) || battito > 0.5) pose.segni = [chiuso(), chiuso(-0.04)];
    else pose.segni = [prompt(0, -0.02 * giù), t < 3.6 ? {} : cursore(-0.04 * giù)];
  }
  return pose;
}

export const ANIMAZIONE: Animazione = {
  id: "attende",
  nome: "Ti aspetta ed errore",
  stati: {
    waiting: [
      { nome: "Ti guarda", blinkIn: true, segue: 0.35, blend: 0.45, pose: tiGuarda },
    ],
    failed: [
      { nome: "Scossone", blinkIn: false, segue: 0.15, blend: 0.12, pose: scossone },
      { nome: "No, scusa", blinkIn: false, segue: 0.15, blend: 0.12, duration: 4.4, next: "idle", pose: noScusa },
      { nome: "Inciampa", blinkIn: false, segue: 0.1, blend: 0.12, duration: 5, next: "idle", pose: inciampa },
    ],
  },
};
