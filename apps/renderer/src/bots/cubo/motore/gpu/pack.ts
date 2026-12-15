/*
 * Dalla posa del motore agli uniformi dello shader. Puro: niente GPU qui,
 * così si prova in Node come il resto del motore.
 */
import { REST, REST_FRONT_LIGHT, restFrame, restMatrix, type CubeBody } from "../body";
import type { CubeFrame } from "../engine";
import { apply, mul, rotX, rotY, type Mat3 } from "../math";
import { EYE_INK, frameBox, poseMatrix, shapeOf } from "../render";

export const SLOTS = 52;
export const MAX_BLOCKS = 8;
/** La camera sta lontana: prospettiva appena accennata, come un teleobiettivo. */
const CAMERA_DISTANCE = 12;
/** La prospettiva avvicina la faccia davanti: un filo di margine in più. */
const PERSPECTIVE_MARGIN = 1.06;

/** I disegni del cubo, nell'ordine dello shader. */
export const GPU_DESIGNS = ["visiera", "flat", "morbido", "vetro", "blocchi", "mascotte"] as const;
export type GpuDesign = (typeof GPU_DESIGNS)[number];

/** Il materiale del corpo morbido. I valori di partenza sono quelli di «morbido». */
export interface SoftMaterial {
  /** Ruvidità del corpo: più alta, riflesso più largo e spento. */
  rough: number;
  /** Una vernice lucida sopra il colore, da 0 a 1. */
  coat: number;
  /** Luce di contorno. */
  rim: number;
  /** I bordi verso la luce si schiariscono come un tessuto. */
  velvet: number;
  /** Quanto la luce gira attorno al corpo: più alto, ombre più morbide. */
  wrap: number;
  /** Il velo di colore sui bordi. */
  bleed: number;
  /** Il colore verso il bianco, da 0 a 1. */
  pastel: number;
  /** Il corpo schiarisce verso la cima. */
  gradient: number;
  /** Ruvidità degli occhi: più bassa, riflesso più piccolo e netto. */
  eyeRough: number;
  /** L'ombra a terra, da 0 (niente) a 1. */
  shadow: number;
}

export const SOFT_MATERIAL: SoftMaterial = {
  rough: 0.5,
  coat: 0,
  rim: 0.9,
  velvet: 0,
  wrap: 0.4,
  bleed: 0.22,
  pastel: 0,
  gradient: 0,
  eyeRough: 0.09,
  shadow: 0,
};

/**
 * Marshmallow: il corpo morbido con
 * spigoli molto tondi, occhi un po' più grandi, opaco e vellutato, un'ombra a terra.
 */
export const MARSHMALLOW: Pick<GpuLook, "design" | "radius" | "eyeScale" | "material"> = {
  design: "morbido",
  radius: 0.5,
  eyeScale: 1.16,
  material: { rough: 0.7, velvet: 0.45, wrap: 0.6, shadow: 0.4 },
};

/**
 * Marshmallow sul fondo scuro: il contorno chiaro, il velluto e l'alone, che sul
 * chiaro sono perfetti, sul nero diventano un bagliore. Qui si tolgono (l'alone
 * va spento con `halo: false`) e al loro posto c'è una vernice: riflessi netti
 * dello studio, il softbox e il cielo sulle facce. Si mette sopra MARSHMALLOW.
 */
export const MARSHMALLOW_SCURO: Partial<SoftMaterial> = { rough: 0.45, coat: 0.6, rim: 0.15, velvet: 0.08, wrap: 0.55, bleed: 0.14 };

export interface GpuLook {
  ink: string;
  eye?: string;
  design: GpuDesign;
  material?: Partial<SoftMaterial>;
  /** Raggio degli spigoli al posto di quello del corpo. */
  radius?: number;
  /** Occhi più grandi o più piccoli, ciascuno attorno al suo centro. */
  eyeScale?: number;
  /** Un alone del colore dell'agente attorno al corpo. */
  halo: boolean;
  frame: "still" | "live";
  /** Quanto guarda chi osserva: 0 il tre quarti di riposo, 1 di fronte. */
  facing?: number;
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export function linearRgb(hex: string): [number, number, number] {
  const v = hex.replace("#", "");
  const full = v.length === 3 ? v.split("").map((c) => c + c).join("") : v;
  const n = parseInt(full.slice(0, 6), 16);
  return [toLinear(((n >> 16) & 255) / 255), toLinear(((n >> 8) & 255) / 255), toLinear((n & 255) / 255)];
}

const REST_M = restMatrix();
/** La mascotte sta dritta sui piedini: la sua posa di riposo non ha l'inclinazione. */
const UPRIGHT_M = mul(rotX(REST.pitch), rotY(REST.yaw));
const rests = new Map<string, ReturnType<typeof restFrame>>();
const bodyKeys = new WeakMap<CubeBody, number>();
let bodySerial = 0;
const restOf = (body: CubeBody, facing = 0) => {
  let id = bodyKeys.get(body);
  if (id === undefined) {
    id = bodySerial++;
    bodyKeys.set(body, id);
  }
  const key = `${id}|${facing}`;
  let rest = rests.get(key);
  if (!rest) {
    rest = restFrame(body, facing);
    rests.set(key, rest);
  }
  return rest;
};
const units = new Map<number, ReturnType<typeof restFrame>>();
const unitOf = (radius: number) => {
  let rest = units.get(radius);
  if (!rest) {
    rest = restFrame({ half: [1, 1, 1], radius });
    units.set(radius, rest);
  }
  return rest;
};

/** Il punto più basso del corpo ruotato da M. */
function lowest(body: CubeBody, M: Mat3) {
  const r = body.radius;
  let y = Infinity;
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1]) y = Math.min(y, apply(M, [sx * (body.half[0] - r), sy * (body.half[1] - r), sz * (body.half[2] - r)])[1]);
  return y - r;
}

export function packUniforms(frame: CubeFrame, look: GpuLook, time: number, out = new Float32Array(SLOTS * 4)) {
  const body = look.radius ? { ...frame.body, radius: Math.min(look.radius, 0.98 * Math.min(...frame.body.half)) } : frame.body;
  const mascot = look.design === "mascotte";
  const pose = mascot ? { ...frame.pose, roll: frame.pose.roll - REST.roll } : frame.pose;
  const facing = look.facing ?? 0;
  const rest = restOf(frame.body, facing);
  const box = frameBox(frame.body, look.frame, facing);
  const put = (slot: number, a: number, b: number, c: number, d: number) => {
    out[slot * 4] = a;
    out[slot * 4 + 1] = b;
    out[slot * 4 + 2] = c;
    out[slot * 4 + 3] = d;
  };
  out.fill(0);
  put(0, REST_FRONT_LIGHT, 0, time, GPU_DESIGNS.indexOf(look.design));
  put(1, box.half * PERSPECTIVE_MARGIN, box.cx, box.cy, CAMERA_DISTANCE);

  // la rotazione inversa è la trasposta: le sue righe sono le colonne di R
  const R = poseMatrix(pose, facing);
  put(2, R[0], R[3], R[6], 0);
  put(3, R[1], R[4], R[7], 0);
  put(4, R[2], R[5], R[8], 0);
  const shape = shapeOf(body, pose);
  put(5, shape.half[0], shape.half[1], shape.half[2], shape.radius);

  // come nell'SVG: schiacciamento e salto ancorati al fondo, poi la grandezza attorno al centro
  const k = pose.scale;
  const ax = k * pose.sx;
  const ay = k * pose.sy;
  const bottom = mascot ? lowest(body, UPRIGHT_M) : rest.bottom;
  const tx = k * (rest.cx * (1 - pose.sx) + pose.x) + rest.cx * (1 - k);
  const ty = k * (bottom * (1 - pose.sy) + pose.y) + rest.cy * (1 - k);
  put(6, ax || 1e-4, ay || 1e-4, tx, ty);
  // i piedini della mascotte stanno sotto il punto più basso del corpo, anche mentre salta o si ribalta
  put(7, k, look.halo ? 1 : 0, mascot ? ay * lowest(shape, R) + ty : 0, tx);

  const grow = look.eyeScale ?? 1;
  [pose.eyes.l, pose.eyes.r].forEach((eye, side) => {
    const cu = (eye.pts[0][0] + eye.pts[2][0]) / 2;
    const cv = (eye.pts[0][1] + eye.pts[2][1]) / 2;
    const at = eye.pts.map(([u, v]) => [cu + (u - cu) * grow + pose.gu, cv + (v - cv) * grow + pose.gv] as const);
    const ys = at.map((p) => p[1]);
    const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
    const lid = Math.max(1 - pose.lids[side]! * 0.86, 0.08);
    const base = 8 + side * 3;
    put(base, at[0]![0], at[0]![1], at[1]![0], at[1]![1]);
    put(base + 1, at[2]![0], at[2]![1], eye.w * grow, lid);
    put(base + 2, cy, pose.eyeAlpha, 0, 0);
  });

  put(14, ...linearRgb(look.ink), 0);
  put(15, ...linearRgb(look.eye ?? EYE_INK), 0);
  put(16, REST_M[0], REST_M[3], REST_M[6], 0);
  put(17, REST_M[1], REST_M[4], REST_M[7], 0);
  put(18, REST_M[2], REST_M[5], REST_M[8], 0);

  // i blocchi di «scrive» e i tasselli: cubetti d'unità nella posa di riposo, con gli spigoli dell'agente
  const ratio = body.radius / Math.min(...body.half);
  const unit = unitOf(ratio);
  let count = 0;
  for (const d of pose.decor) {
    if (count >= MAX_BLOCKS) break;
    if (d.kind === "block") {
      const slot = 20 + count * 2;
      put(slot, rest.cx + d.x - d.size * d.sx * unit.cx, rest.cy + d.y - d.size * d.sy * unit.bottom, d.size, (d.rot * Math.PI) / 180);
      put(slot + 1, d.sx, d.sy, Math.min(1, d.alpha), 0);
      count++;
    } else if (d.kind === "chip") {
      // il lato del tassello nell'SVG diventa mezzo lato di un cubetto che, di tre quarti, è largo 2,6 volte
      const slot = 20 + count * 2;
      put(slot, rest.cx + d.x, rest.cy + d.y, d.size / 2.6, (d.rot * Math.PI) / 180);
      put(slot + 1, 1, 1, Math.min(1, d.alpha), 0);
      count++;
    }
  }
  put(19, count, ratio, 0, 0);

  const mat = { ...SOFT_MATERIAL, ...look.material };
  put(36, mat.rough, mat.coat, mat.rim, mat.velvet);
  put(37, mat.wrap, mat.bleed, mat.pastel, mat.gradient);
  // il pavimento è sotto il corpo a riposo; quando salta, l'ombra si allarga e schiarisce
  put(38, mat.eyeRough, mat.shadow, rest.bottom - 0.02, Math.max(0, pose.y) * k);

  // la penna: il pennino in fondo al corpo, e la riga d'inchiostro che resta dove è passato
  const world = (local: [number, number, number]) => {
    const w = apply(R, local);
    return [ax * w[0] + tx, ay * w[1] + ty, k * w[2]] as const;
  };
  let ring = 0;
  for (const d of pose.decor) {
    if (d.kind === "nib") out[39 * 4] = Math.max(out[39 * 4]!, Math.min(1, d.alpha));
    else if (d.kind === "trail" && d.alpha > out[39 * 4 + 1]!) {
      const [x, y, z] = world([0, -shape.half[1] - 0.3, 0]);
      put(39, out[39 * 4]!, Math.min(1, d.alpha), x + (d.x0 - pose.x) * k, x + (d.x1 - pose.x) * k);
      put(40, y - d.lift * k, 0.045, z, 0);
    } else if (d.kind === "ring" && ring < 2) {
      out[41 * 4 + ring * 2] = d.scale;
      out[41 * 4 + ring * 2 + 1] = Math.min(1, d.alpha);
      out[49 * 4 + ring * 2] = d.twist;
      out[49 * 4 + ring * 2 + 1] = d.head;
      ring++;
    } else if (d.kind === "flash") {
      out[50 * 4] = Math.max(out[50 * 4]!, Math.min(1, d.alpha));
    } else if (d.kind === "sheen" && d.alpha > out[42 * 4 + 1]!) put(42, d.u, Math.min(1, d.alpha), 0, 0);
    else if (d.kind === "ray" && d.alpha > out[43 * 4 + 1]!) put(43, d.angle, Math.min(1, d.alpha), 0, 0);
  }
  return out;
}
