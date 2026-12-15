/*
 * Fermo (idle): il Bot quando non lavora. Calmo e vivo, mai distraente: respira,
 * batte le ciglia, fa un piccolo gesto degli occhi alla volta e la testa lo segue.
 * (Nella sidebar della shell un Bot fermo è il suo riposo statico: questa
 * animazione si vede dove un avatar anima anche da fermo.)
 *
 * Il fermo lungo, dentro lo stesso stato e col tempo dall'ingresso:
 * - sveglio fino a ~45 s (il momento esatto dipende dal Bot e dalla variante);
 * - assonnato: palpebre a metà che ogni tanto cedono e si riaprono di scatto,
 *   uno sbadiglio, la testa che ciondola, respiro più lento;
 * - sonnecchia (~15 s dopo): occhi chiusi a mezzaluna, respiro lento e
 *   profondo, la testa appoggiata di lato, finché lo stato non cambia.
 *
 * Pillole e rettangoli usano gli occhi del motore. Il terminale resta `>_`: il
 * `>` fermo e il cursore `_` che lampeggia; assonnato il cursore rallenta e il
 * `>` ciondola coi cedimenti; addormentato `- -`.
 */
import type { Vec2 } from "../motore/math";
import { clamp, ease, hash, lastEvent, lerp, pulse, schedule, smoothstep } from "../motore/math";
import { blinkShape, follow, life } from "../motore/states";
import { scaleEye } from "../motore/eyes";
import type { Animazione, PersonaBot, PoseBot, TrattoOcchio } from "./tipi";

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// Il carattere delle varianti

type Gesto = "guarda" | "controlla" | "curioso" | "socchiude" | "occhiolino" | "su" | "contento" | "sorpresa" | "timido" | "quieto";

interface Carattere {
  /** Pesi dei gesti (la somma fa 1). */
  gesti: [Gesto, number][];
  /** Distanza tra un gesto e il successivo, in secondi. */
  gap: [number, number];
  /** Ampiezza dei gesti. */
  forza: number;
  /** Quanto la testa segue lo sguardo. */
  testa: number;
  /** Quando comincia ad aver sonno, in secondi dall'ingresso (più un poco a caso per Bot). */
  sonno: number;
  /** Seme in più per i calendari della variante. */
  sale: number;
}

const CALMO: Carattere = {
  gesti: [
    ["guarda", 0.3],
    ["su", 0.12],
    ["socchiude", 0.1],
    ["contento", 0.1],
    ["controlla", 0.06],
    ["curioso", 0.06],
    ["timido", 0.04],
    ["quieto", 0.22],
  ],
  gap: [2.8, 5.6],
  forza: 0.85,
  testa: 0.8,
  sonno: 42,
  sale: 101,
};

const CURIOSO: Carattere = {
  gesti: [
    ["guarda", 0.24],
    ["controlla", 0.16],
    ["curioso", 0.15],
    ["su", 0.08],
    ["sorpresa", 0.06],
    ["occhiolino", 0.05],
    ["contento", 0.08],
    ["socchiude", 0.06],
    ["quieto", 0.12],
  ],
  gap: [1.9, 3.8],
  forza: 1.05,
  testa: 1.05,
  sonno: 50,
  sale: 211,
};

// i calendari si costruiscono una volta per Bot e variante
const calendari = new Map<string, ReturnType<typeof schedule>>();
function calendario(nome: string, seed: number, min: number, max: number) {
  const key = `${nome}:${seed}`;
  let c = calendari.get(key);
  if (!c) {
    c = schedule(seed, min, max);
    calendari.set(key, c);
  }
  return c;
}

// ---------------------------------------------------------------------------
// I gesti degli occhi (uno alla volta)

interface Espressione {
  gu: number;
  gv: number;
  scale: Vec2;
  tall: Vec2;
  smear: number;
  lids: Vec2;
  yaw: number;
  pitch: number;
  roll: number;
  y: number;
}

const neutra = (): Espressione => ({ gu: 0, gv: 0, scale: [1, 1], tall: [1, 1], smear: 0, lids: [0, 0], yaw: 0, pitch: 0, roll: 0, y: 0 });

function gestoDi(c: Carattere, index: number, seed: number): Gesto {
  let x = hash(index, seed + 41);
  for (const [g, w] of c.gesti) if ((x -= w) < 0) return g;
  return "quieto";
}

function espressione(T: number, p: PersonaBot, c: Carattere, forza: number): Espressione {
  const e = neutra();
  if (forza <= 0.001) return e;
  const seed = p.seed + c.sale;
  const cal = calendario("gesti", seed, c.gap[0] / p.tempo, c.gap[1] / p.tempo);
  const ev = lastEvent(cal, T);
  if (!ev) return e;
  const g = gestoDi(c, ev.index, seed);
  const dt = T - ev.at;
  const dur = Math.min(ev.next - ev.at - 0.15, 1.3 + hash(ev.index, seed + 42) * 1.6);
  if (dt > dur || g === "quieto") return e;
  const IN = 0.26;
  const OUT = 0.36;
  const env = (dt < IN ? ease.outBack(dt / IN) : 1) * (1 - ease.inOutCubic(clamp((dt - (dur - OUT)) / OUT))) * forza * c.forza;
  const moving = (Math.sin(Math.PI * clamp(dt / IN)) + Math.sin(Math.PI * clamp((dt - (dur - OUT)) / OUT))) * forza;
  const r1 = hash(ev.index, seed + 43) * 2 - 1;
  const r2 = hash(ev.index, seed + 44) * 2 - 1;
  const side = r1 < 0 ? -1 : 1;
  switch (g) {
    case "guarda":
      // uno sguardo di lato, con la testa che lo segue
      e.gu = (0.1 + 0.11 * Math.abs(r1)) * side * env;
      e.gv = 0.1 * r2 * env;
      e.smear = 0.2 * moving;
      break;
    case "controlla": {
      // di qua, poi di là: «c'è qualcuno?»
      const mid = dur * 0.48;
      const k = 1 - 2 * smoothstep(mid - 0.12, mid + 0.12, dt);
      e.gu = 0.17 * side * k * env;
      e.gv = 0.02 * env;
      e.smear = 0.2 * moving + 0.24 * Math.exp(-(((dt - mid) / 0.1) ** 2)) * forza;
      e.yaw = 2 * side * k * env;
      break;
    }
    case "curioso":
      // occhi più grandi e testa inclinata
      e.gu = 0.05 * r1 * env;
      e.gv = 0.04 * env;
      e.scale = [1 + 0.22 * env, 1 + 0.22 * env];
      e.roll = 8 * side * env;
      e.pitch = 2 * env;
      break;
    case "socchiude":
      // un poco sornione
      e.gu = 0.12 * side * env;
      e.tall = [1 - 0.48 * env, 1 - 0.48 * env];
      e.yaw = 4 * side * env;
      e.smear = 0.12 * moving;
      break;
    case "occhiolino": {
      const w = smoothstep(0.12, 0.2, dt) * (1 - smoothstep(0.55, 0.68, dt));
      e.lids = side < 0 ? [w, 0] : [0, w];
      e.roll = 6 * side * env;
      e.gu = 0.04 * side * env;
      break;
    }
    case "su":
      // sogna a occhi aperti
      e.gu = 0.05 * r1 * env;
      e.gv = 0.15 * env;
      e.scale = [1 - 0.06 * env, 1 - 0.06 * env];
      e.pitch = 4 * env;
      e.smear = 0.1 * moving;
      break;
    case "contento": {
      // gli occhi si stringono in un sorriso e il corpo fa un saltello piccolo
      e.tall = [1 - 0.42 * env, 1 - 0.42 * env];
      e.scale = [1 + 0.05 * env, 1 + 0.05 * env];
      e.gv = 0.03 * env;
      e.pitch = 3 * env;
      e.y = 0.035 * pulse(dt, 0.3, 0.11);
      e.roll = 3 * Math.sin(dt * 7) * env;
      break;
    }
    case "sorpresa": {
      e.scale = [1 + 0.18 * env, 1 + 0.18 * env];
      e.tall = [1 + 0.1 * env, 1 + 0.1 * env];
      const blink = Math.max(blinkShape(dt - 0.45), blinkShape(dt - 0.72));
      e.lids = [blink, blink];
      e.y = 0.03 * pulse(dt, 0.12, 0.08);
      break;
    }
    case "timido":
      e.gu = 0.08 * r1 * env;
      e.gv = -0.12 * env;
      e.tall = [1 - 0.18 * env, 1 - 0.18 * env];
      e.pitch = -4 * env;
      e.roll = 3 * side * env;
      e.smear = 0.1 * moving;
      break;
  }
  return e;
}

function esprimi(pose: PoseBot, e: Espressione) {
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

// ---------------------------------------------------------------------------
// Il sonno

interface Sonno {
  /** 0 sveglio, 1 del tutto assonnato. */
  s: number;
  /** 0 ancora sveglio (o assonnato), 1 addormentato. */
  z: number;
  /** Secondi dall'inizio dell'assopirsi e dall'addormentarsi. */
  ts: number;
  tz: number;
}

/** Quanto il sonno arriva dopo l'assonnato, e quanto ci mette a chiudere gli occhi. */
const ASSOPIRSI = 14;
const CHIUDE = 1.8;

function sonnoDi(t: number, p: PersonaBot, c: Carattere): Sonno {
  const S1 = c.sonno + 8 * hash(p.seed, c.sale + 7);
  const S2 = S1 + ASSOPIRSI;
  return { s: smoothstep(S1, S1 + 5, t), z: smoothstep(S2, S2 + CHIUDE, t), ts: t - S1, tz: t - S2 };
}

/** Le palpebre di chi lotta col sonno: calano piano, poi si riaprono di scatto. */
function cedimento(ts: number, seed: number) {
  if (ts < 0) return { lid: 0, nod: 0 };
  const P = 4.6;
  const k = Math.floor(ts / P);
  const ph = ts - k * P;
  const giù = 0.75 + 0.25 * hash(k, seed + 61);
  const scende = ease.inOutSine(clamp(ph / (P - 0.5))) * giù;
  const risale = 1 - ease.outCubic(clamp((ph - (P - 0.5)) / 0.3));
  const v = ph < P - 0.5 ? scende : giù * risale;
  return { lid: v, nod: v };
}

/** Lo sbadiglio, una volta, appena arriva il sonno: 0 → 1 → 0 in circa 2 s. */
function sbadiglio(ts: number) {
  const A = 0.6;
  const D = 2.1;
  if (ts < A || ts > A + D) return 0;
  const u = (ts - A) / D;
  return Math.sin(Math.PI * Math.min(1, u * 1.25)) ** 2 * (1 - smoothstep(0.85, 1, u));
}

// ---------------------------------------------------------------------------
// Terminale: il terminale

/** Il `>`: aperto `apre` (0 è un trattino), inclinato `inclina` gradi (solo il ciondolare dell'assonnato). */
function prompt(apre: number, inclina: number, w = 0.78): TrattoOcchio {
  const cy = 0.05;
  const a = (inclina * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const rot = (x: number, y: number): Vec2 => [x * c - y * s, cy + x * s + y * c];
  const lungo = lerp(0.17, 0.15, apre);
  return {
    pts: [rot(-lungo, 0.26 * apre), rot(lungo, 0), rot(-lungo, -0.26 * apre)],
    w,
  };
}

/**
 * Il cursore `_`: lampeggia come un terminale vero (più piano quando ha sonno);
 * addormentandosi smette di lampeggiare, sale all'altezza del prompt e diventa
 * il secondo trattino di `- -`.
 */
function cursore(t: number, sonno: Sonno): { tratti?: TrattoOcchio[] } {
  const k = smoothstep(0, 0.6, sonno.z);
  if (k > 0) {
    const y = lerp(-0.3, 0.05, k);
    const hw = lerp(0.19, 0.17, k);
    return { tratti: [{ pts: [[-hw, y], [0, y], [hw, y]], w: lerp(0.78, 0.62, k) }] };
  }
  const mezzo = lerp(0.53, 0.95, sonno.s);
  return Math.floor(t / mezzo) % 2 === 0 ? { tratti: [{ pts: [[-0.19, -0.3], [0, -0.3], [0.19, -0.3]], w: 0.78 }] } : {};
}

// ---------------------------------------------------------------------------
// La posa

function fermo(c: Carattere) {
  return (t: number, T: number, p: PersonaBot): PoseBot => {
    const pose: PoseBot = life(T, p);
    const sonno = sonnoDi(t, p, c);
    const { s, z } = sonno;
    const term = p.volto === "terminale";
    const verso = hash(p.seed, c.sale + 9) < 0.5 ? -1 : 1;

    // il respiro rallenta e si fa profondo
    const periodo = lerp(3.4, lerp(4.4, 5.6, z), s);
    const respiro = Math.sin((TAU * T) / periodo);
    const sospiro = z > 0 ? pulse(((sonno.tz % 11) + 11) % 11, 6, 0.9) * z : 0;
    const amp = lerp(1, 1.9, z) + sospiro * 1.2;
    pose.y = 0.012 * amp * respiro - 0.02 * z;
    pose.sx = 1 - 0.006 * amp * respiro;
    pose.sy = 1 + 0.012 * amp * respiro - 0.01 * z;

    // i gesti svaniscono col sonno
    const e = espressione(T, p, c, 1 - s);
    esprimi(pose, e);

    // assonnato: palpebre a metà, cedimenti, testa che ciondola, sbadiglio
    const ced = cedimento(sonno.ts - 5, p.seed);
    if (s > 0) {
      const sb = sbadiglio(sonno.ts);
      const base = term ? 0 : 0.38 * s + 0.32 * ced.lid * s;
      const lidS = Math.max(base, sb * 0.85);
      pose.lids = [Math.max(pose.lids[0], lidS), Math.max(pose.lids[1], lidS)];
      pose.gv -= 0.04 * s;
      pose.pitch -= (2 + 5 * ced.nod) * s - 6 * sb;
      pose.roll += 2.5 * verso * s;
      pose.sy += 0.05 * sb;
      pose.sx -= 0.025 * sb;
      pose.y += 0.02 * sb;
      pose.eyes = {
        l: scaleEye(pose.eyes.l, 1, 1 - 0.5 * sb),
        r: scaleEye(pose.eyes.r, 1, 1 - 0.5 * sb),
      };
    }

    // addormentato: la testa appoggiata, niente battiti, occhi a mezzaluna
    if (z > 0) {
      const chiudi = smoothstep(0, 0.5, z);
      const riapri = smoothstep(0.55, 1, z);
      const lid = term ? 0 : chiudi * (1 - riapri);
      pose.lids = [lerp(pose.lids[0], lid, chiudi), lerp(pose.lids[1], lid, chiudi)];
      pose.pitch += -5 * z + 1.5 * respiro * z;
      pose.roll += 3 * verso * z;
      pose.yaw += 4 * verso * z;
      pose.gu = lerp(pose.gu, 0.02 * verso, z);
      pose.gv = lerp(pose.gv, -0.05, z);
      if (z > 0.55 && !term) {
        const arco: TrattoOcchio = { pts: [[-0.25, 0.02], [0, -0.035], [0.25, 0.02]], w: 0.5 };
        pose.segni = [{ tratti: [arco] }, { tratti: [arco] }];
      }
    }

    // Terminale: il terminale
    if (term) {
      // assonnato il prompt resta un > ma si assottiglia e ciondola giù coi cedimenti; addormentato si chiude in un trattino
      const apre = lerp(1, 0.86, s) * (1 - smoothstep(0, 0.6, z));
      const giù = -16 * ced.nod * s * (1 - z);
      const sinistro = prompt(apre, giù, lerp(0.78, 0.62, s));
      pose.segni = [{ tratti: [sinistro] }, cursore(t, sonno)];
    }

    follow(pose, c.testa * (1 - 0.6 * z));
    return pose;
  };
}

export const ANIMAZIONE: Animazione = {
  id: "fermo",
  nome: "Fermo",
  stati: {
    idle: [
      { nome: "Calmo", blinkIn: true, segue: 1, pose: fermo(CALMO) },
      { nome: "Curioso", blinkIn: true, segue: 1, pose: fermo(CURIOSO) },
    ],
  },
};
