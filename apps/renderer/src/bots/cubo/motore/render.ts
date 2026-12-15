/*
 * Dalla posa all'SVG. Tutto è disegnato con y in alto dentro un gruppo
 * ribaltato, in unità del corpo; le larghezze sotto il pixel e mezzo vengono
 * alzate, così a 20 px gli occhi chiusi, la riga e i cubetti si vedono ancora.
 */
import { project, restFrame, restMatrix, type CubeBody, type Projection } from "./body";
import { faceTone } from "./color";
import type { CubeConfig, CubeFrame } from "./engine";
import { apply, mul, r3, rotX, rotY, rotZ, smoothstep, type Mat3, type Vec2, type Vec3 } from "./math";
import { RAY, rayPoint } from "./ray";
import { restPose, type Pose } from "./states";

/** Gli occhi, come quelli ritagliati degli agenti di oggi. */
export const EYE_INK = "#111111";
/** Il riquadro vivo è più largo del fermo: salti, onde e cubetti escono dal corpo. */
export const LIVE_SCALE = 1.5;
const STILL_MARGIN = 1.04;

export interface CubeLook {
  ink: string;
  eye?: string;
}

export interface RenderOptions {
  /** Lato in pixel: decide anche gli spessori minimi. */
  size: number;
  /** "still" stringe sul corpo a riposo; "live" lascia spazio attorno, lo stesso corpo per `LIVE_SCALE`. */
  frame?: "still" | "live";
  /** Prefisso degli id interni; stabile se l'SVG viene ridisegnato nello stesso posto. */
  id?: string;
  /** Larghezza e altezza al 100% invece che `size`. */
  fluid?: boolean;
  /** Quanto guarda chi osserva: 0 il tre quarti di riposo, 1 di fronte. */
  facing?: number;
}

const rests = new Map<number, WeakMap<CubeBody, ReturnType<typeof restFrame>>>();
const restOf = (body: CubeBody, facing = 0) => {
  let byBody = rests.get(facing);
  if (!byBody) {
    byBody = new WeakMap();
    rests.set(facing, byBody);
  }
  let rest = byBody.get(body);
  if (!rest) {
    rest = restFrame(body, facing);
    byBody.set(body, rest);
  }
  return rest;
};
const restMatrices = new Map<number, Mat3>();
const restMatrixOf = (facing: number) => {
  let m = restMatrices.get(facing);
  if (!m) {
    m = restMatrix(facing);
    restMatrices.set(facing, m);
  }
  return m;
};
const REST = restMatrixOf(0);

/** I blocchi di «scrive»: un cubo d'unità a riposo con gli spigoli dell'agente, proiettato una volta sola. */
const blocks = new Map<number, { proj: Projection; rest: ReturnType<typeof restFrame> }>();
function blockOf(body: CubeBody) {
  const radius = r3(body.radius / Math.min(...body.half));
  let block = blocks.get(radius);
  if (!block) {
    const unit: CubeBody = { half: [1, 1, 1], radius };
    block = { proj: project(unit, REST), rest: restFrame(unit) };
    blocks.set(radius, block);
  }
  return block;
}

/** La rotazione completa: la testa (nello spazio di chi guarda), la posa di riposo, i giri del cubo. */
export function poseMatrix(pose: Pose, facing = 0): Mat3 {
  const head = mul(rotY(pose.yaw), mul(rotX(-pose.pitch), rotZ(pose.roll)));
  const local = mul(rotY(pose.turnY), rotX(pose.turnX));
  return mul(head, mul(restMatrixOf(facing), local));
}

/** Centro e semilato del riquadro, in unità del corpo. */
export function frameBox(body: CubeBody, frame: "still" | "live" = "still", facing = 0) {
  const rest = restOf(body, facing);
  return { cx: rest.cx, cy: rest.cy, half: rest.half * STILL_MARGIN * (frame === "live" ? LIVE_SCALE : 1) };
}

/** Il corpo nella forma della posa (la penna lo stringe e lo allunga). */
export function shapeOf(body: CubeBody, pose: Pose): CubeBody {
  if (pose.hx === 1 && pose.hy === 1 && pose.hz === 1 && pose.rk === 1) return body;
  const half: Vec3 = [body.half[0] * pose.hx, body.half[1] * pose.hy, body.half[2] * pose.hz];
  return { half, radius: Math.min(body.radius * pose.rk, 0.98 * Math.min(...half)) };
}

const n = (v: number) => r3(v);
const pts = (list: Vec2[]) => list.map(([x, y]) => `${n(x)} ${n(y)}`).join("L");

function facesSvg(proj: Projection, ink: string, seam: number) {
  return proj.faces
    .map((f) => {
      const tone = faceTone(ink, f.shade);
      return `<path d="${f.d}" fill="${tone}" stroke="${tone}" stroke-width="${n(seam)}" stroke-linejoin="round"/>`;
    })
    .join("");
}

const darkestOf = (proj: Projection) => proj.faces.reduce((m, f) => Math.min(m, f.shade), Infinity);

let serial = 0;

export function cubeSvg({ body, pose }: CubeFrame, look: CubeLook, options: RenderOptions): string {
  const { size, frame = "still", fluid = false, facing = 0 } = options;
  const id = options.id ?? `cube${serial++}`;
  const rest = restOf(body, facing);
  const box = frameBox(body, frame, facing);
  const px = size / (2 * box.half);
  const eyeInk = look.eye ?? EYE_INK;
  const shape = shapeOf(body, pose);
  const R = poseMatrix(pose, facing);
  const proj = project(shape, R);
  const vis = smoothstep(0.1, 0.3, proj.front.facing);

  // schiacciamento e salto ancorati al fondo del corpo a riposo, poi la grandezza attorno al centro
  const k = pose.scale;
  const ax = k * pose.sx;
  const ay = k * pose.sy;
  const tx = k * (rest.cx * (1 - pose.sx) + pose.x) + rest.cx * (1 - k);
  const ty = k * (rest.bottom * (1 - pose.sy) + pose.y) + rest.cy * (1 - k);
  const toCanvas = ([x, y]: Vec2): Vec2 => [ax * x + tx, ay * y + ty];
  const bodyT = `matrix(${n(ax)} 0 0 ${n(ay)} ${n(tx)} ${n(ty)})`;
  const faceT = `matrix(${proj.front.matrix.map(n).join(" ")})`;
  // le onde stanno sul piano della faccia, ma centrate sul cubo
  const [ua, ub, va, vb] = proj.front.matrix;
  const ringT = `matrix(${[ua, ub, va, vb].map(n).join(" ")} 0 0)`;

  let onFace = "";
  let behind = "";
  let rings = "";
  let attached = "";
  let front = "";
  let usesBlock = false;
  const block = blockOf(body);
  for (const d of pose.decor) {
    if (d.alpha <= 0.004) continue;
    switch (d.kind) {
      case "sheen": {
        if (vis <= 0) break;
        const slant = 0.38;
        const band: Vec2[] = [
          [d.u - 0.11 - slant * 1.4, -1.4],
          [d.u + 0.11 - slant * 1.4, -1.4],
          [d.u + 0.11 + slant * 1.4, 1.4],
          [d.u - 0.11 + slant * 1.4, 1.4],
        ];
        onFace += `<path d="M${pts(band)}Z" fill="${faceTone(look.ink, 0.7)}" opacity="${n(d.alpha * vis * 0.7)}"/>`;
        break;
      }
      case "ring": {
        // un quadrato sul piano della faccia che si allarga: l'onda ha la forma del cubo, non del suo contorno
        const hu = body.half[0] * d.scale;
        const hv = body.half[1] * d.scale;
        const w = Math.max(0.05, 1.3 / px);
        const turn = `rotate(${n((d.twist * 180) / Math.PI)})`;
        rings += `<rect x="${n(-hu)}" y="${n(-hv)}" width="${n(hu * 2)}" height="${n(hv * 2)}" rx="${n(body.radius * d.scale)}" fill="none" stroke="${look.ink}" stroke-width="${n(w)}" opacity="${n(d.alpha)}" transform="${turn}"/>`;
        // la luce che corre sul bordo: un punto chiaro dove il raggio dal centro incontra il quadrato
        const cx = Math.cos(d.head);
        const cy = Math.sin(d.head);
        const reach = Math.min(hu / Math.max(Math.abs(cx), 1e-3), hv / Math.max(Math.abs(cy), 1e-3));
        rings += `<circle cx="${n(cx * reach)}" cy="${n(cy * reach)}" r="${n(w * 1.6)}" fill="${faceTone(look.ink, 0.8)}" opacity="${n(Math.min(1, d.alpha * 1.6))}" transform="${turn}"/>`;
        break;
      }
      case "chip": {
        const s = Math.max(d.size, 2 / px);
        const x = rest.cx + d.x;
        const y = rest.cy + d.y;
        const fill = d.light ? faceTone(look.ink, 0.35) : look.ink;
        front += `<rect x="${n(x - s / 2)}" y="${n(y - s / 2)}" width="${n(s)}" height="${n(s)}" rx="${n(s * 0.28)}" fill="${fill}" opacity="${n(d.alpha)}" transform="rotate(${n(d.rot)} ${n(x)} ${n(y)})"/>`;
        break;
      }
      case "block": {
        if (d.size <= 0.002) break;
        usesBlock = true;
        const kx = d.size * d.sx;
        const ky = d.size * d.sy;
        const seam = 0.7 / (px * Math.min(kx, ky));
        const t = `translate(${n(rest.cx + d.x)} ${n(rest.cy + d.y)}) rotate(${n(d.rot)}) scale(${n(kx)} ${n(ky)}) translate(${n(-block.rest.cx)} ${n(-block.rest.bottom)})`;
        front +=
          `<g transform="${t}" opacity="${n(Math.min(1, d.alpha))}"><path d="${block.proj.silhouette}" fill="${faceTone(look.ink, darkestOf(block.proj))}"/>` +
          `<g clip-path="url(#${id}-block)">${facesSvg(block.proj, look.ink, seam)}</g></g>`;
        break;
      }
      case "nib":
      case "trail": {
        // il pennino sotto la punta del corpo, nel suo stesso orientamento
        const hy = shape.half[1];
        const local = (x: number, y: number): Vec2 => {
          const q = apply(R, [x, y, 0]);
          return [q[0], q[1]];
        };
        const tip = local(0, -hy - 0.3);
        if (d.kind === "nib") {
          const drop = [local(-0.16, -hy + 0.08), local(0.16, -hy + 0.08), local(0.07, -hy - 0.16), tip, local(-0.07, -hy - 0.16)];
          const tone = faceTone(look.ink, -0.6);
          attached += `<path d="M${pts(drop)}Z" fill="${tone}" stroke="${tone}" stroke-width="0.07" stroke-linejoin="round" opacity="${n(d.alpha)}"/>`;
        } else {
          const [x, y] = toCanvas(tip);
          const base = y - d.lift;
          const from = x + (d.x0 - pose.x);
          const to = x + (d.x1 - pose.x);
          if (to - from < 0.01) break;
          // una riga scritta a mano, non un righello
          const line: Vec2[] = [];
          // la stessa curva lenta della GPU, come una scrittura corsiva
          const wave = (u: number) => base + 0.045 * Math.sin(u * 5.5 + 0.6) + 0.016 * Math.sin(u * 11);
          for (let u = from; u < to; u += 0.03) line.push([u, wave(u)]);
          line.push([to, wave(to)]);
          behind += `<path d="M${pts(line)}" fill="none" stroke="${look.ink}" stroke-width="${n(Math.max(0.08, 1.5 / px))}" stroke-linecap="round" stroke-linejoin="round" opacity="${n(d.alpha * 0.9)}"/>`;
        }
        break;
      }
      case "ray": {
        // la coda a pezzi, dalla testa indietro: più sottile e più tenue; dietro al corpo dove l'orbita passa dietro
        const steps = 28;
        const head = faceTone(look.ink, 0.6);
        for (let i = 0; i < steps; i++) {
          const a0 = d.angle - (i / steps) * RAY.tail;
          const a1 = d.angle - ((i + 1) / steps) * RAY.tail;
          const p0 = rayPoint(a0);
          const p1 = rayPoint(a1);
          const tail = 1 - i / steps;
          const w = Math.max(RAY.thickness * 2 * tail ** 0.8, 1 / px);
          const seg = `<path d="M${n(rest.cx + p0[0])} ${n(rest.cy + p0[1])}L${n(rest.cx + p1[0])} ${n(rest.cy + p1[1])}" stroke="${tail > 0.5 ? head : look.ink}" stroke-width="${n(w)}" stroke-linecap="round" opacity="${n(d.alpha * (0.35 + 0.65 * tail))}"/>`;
          if (p0[2] + p1[2] < 0) behind += seg;
          else front += seg;
        }
        break;
      }

    }
  }

  let eyes = "";
  const eyeAlpha = pose.eyeAlpha * vis;
  if (eyeAlpha > 0.01) {
    [pose.eyes.l, pose.eyes.r].forEach((eye, side) => {
      const at = eye.pts.map(([u, v]): Vec2 => [u + pose.gu, v + pose.gv]);
      const cx = (at[0]![0] + at[1]![0] + at[2]![0]) / 3;
      const ys = at.map((p) => p[1]);
      const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
      const tall = Math.max(...ys) - Math.min(...ys) + eye.w;
      // chiuso resta una fessura di almeno un pixel e qualcosa
      const k = Math.max(1 - pose.lids[side]! * 0.84, 1.3 / (px * tall));
      const lid = k < 0.999 ? ` transform="translate(${n(cx)} ${n(cy)}) scale(1 ${n(k)}) translate(${n(-cx)} ${n(-cy)})"` : "";
      eyes += `<path d="M${pts(at)}" fill="none" stroke="${eyeInk}" stroke-width="${n(eye.w)}" stroke-linecap="round" stroke-linejoin="round"${lid}/>`;
    });
    eyes = `<g transform="${faceT}" opacity="${n(eyeAlpha)}">${eyes}</g>`;
  }

  const defs =
    `<clipPath id="${id}-body"><path d="${proj.silhouette}"/></clipPath>` +
    (proj.front.d && onFace ? `<clipPath id="${id}-front"><path d="${proj.front.d}"/></clipPath>` : "") +
    (usesBlock ? `<clipPath id="${id}-block"><path d="${block.proj.silhouette}"/></clipPath>` : "");
  const faceLayer = onFace && proj.front.d ? `<g clip-path="url(#${id}-front)"><g transform="${faceT}">${onFace}</g></g>` : "";
  const extent = fluid ? `width="100%" height="100%"` : `width="${size}" height="${size}"`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(box.cx - box.half)} ${n(-box.cy - box.half)} ${n(box.half * 2)} ${n(box.half * 2)}" ${extent} aria-hidden="true" focusable="false">` +
    `<defs>${defs}</defs><g transform="scale(1 -1)">` +
    (rings ? `<g transform="${ringT}">${rings}</g>` : "") +
    behind +
    (k > 0.01
      ? `<g transform="${bodyT}"><path d="${proj.silhouette}" fill="${faceTone(look.ink, darkestOf(proj))}"/>` +
        `<g clip-path="url(#${id}-body)">${facesSvg(proj, look.ink, 0.7 / (px * k))}${faceLayer}</g>${eyes}${attached}</g>`
      : "") +
    `${front}</g></svg>`
  );
}

/** L'agente fermo degli elenchi: posa di riposo, occhi aperti. */
export function cubeStillSvg(config: Pick<CubeConfig, "body" | "eyes" | "tilt">, look: CubeLook, size: number, id?: string, facing = 0) {
  return cubeSvg({ body: config.body, pose: restPose(config.eyes, config.tilt ?? 0) }, look, { size, id, facing });
}
