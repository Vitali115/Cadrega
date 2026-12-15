/*
 * Dalla posa all'SVG. È il renderer del motore (motore/render.ts) con le
 * aggiunte di Cadrega:
 *
 * - la resa: «facce» è quella del motore, ogni faccia col suo tono; «duetoni»
 *   è piatta, il corpo di un colore solo (le maschere degli elenchi);
 * - gli occhi dipinti oppure a foro, ritagliati dal corpo; a foro possono
 *   anche essere dipinti sopra (`eye`) e il ritaglio può non tagliare
 *   (`taglio` bianco): così, con `light-dark()`, sul chiaro sono dipinti e
 *   sullo scuro a foro;
 * - i volti (volti.ts) e i loro segni per fotogramma;
 * - `tono`: chi disegna può dare i toni delle facce al posto di faceTone, per
 *   esempio `light-dark()` per i due temi, o i segnaposto della shell.
 *
 * Gesti, decorazioni e spessori minimi sono gli stessi del motore.
 */
import { project, restFrame, restMatrix, type CubeBody, type Projection } from "./motore/body";
import { faceTone } from "./motore/color";
import type { EyeStyle } from "./motore/eyes";
import { apply, r3, smoothstep, type Vec2 } from "./motore/math";
import { RAY, rayPoint } from "./motore/ray";
import { EYE_INK, frameBox, poseMatrix, shapeOf } from "./motore/render";
import type { PoseBot } from "./animazioni/tipi";
import { occhiDelVolto, type Volto } from "./volti";

export type Resa = "facce" | "duetoni";
export type Occhi = "dipinti" | "fori";

export interface LookSvg {
  ink: string;
  /** Il colore degli occhi dipinti; con gli occhi a foro, dipinti sopra il foro (anche `transparent`). */
  eye?: string;
  /** Con gli occhi a foro, il loro colore nella maschera: nero li ritaglia (di base), bianco lascia il corpo. */
  taglio?: string;
  resa: Resa;
  occhi: Occhi;
  volto: Volto;
  style: EyeStyle;
  /** Occhi più grandi o più piccoli attorno al loro centro. */
  grow?: number;
  /** Il tono di una faccia per la sua luce (0 è il davanti a riposo); di base faceTone(ink, shade). */
  tono?: (shade: number) => string;
}

export interface OpzioniSvg {
  size: number;
  frame?: "still" | "live";
  /** Prefisso degli id interni: stabile se l'SVG viene ridisegnato nello stesso posto. */
  id?: string;
  fluid?: boolean;
  facing?: number;
  /** Orologio del motore e stato: servono ai segni che ruotano e al cursore. */
  T?: number;
  stato?: string;
}

const n = (v: number) => r3(v);
const pts = (list: Vec2[]) => list.map(([x, y]) => `${n(x)} ${n(y)}`).join("L");

const rests = new Map<string, ReturnType<typeof restFrame>>();
const keys = new WeakMap<CubeBody, number>();
let serialBody = 0;
function restOf(body: CubeBody, facing: number) {
  let k = keys.get(body);
  if (k === undefined) keys.set(body, (k = serialBody++));
  const key = `${k}|${facing}`;
  let rest = rests.get(key);
  if (!rest) rests.set(key, (rest = restFrame(body, facing)));
  return rest;
}

/** I blocchi di «scrive»: un cubo d'unità a riposo con gli spigoli del Bot. */
const blocks = new Map<number, { proj: Projection; rest: ReturnType<typeof restFrame> }>();
function blockOf(body: CubeBody) {
  const radius = r3(body.radius / Math.min(...body.half));
  let block = blocks.get(radius);
  if (!block) {
    const unit: CubeBody = { half: [1, 1, 1], radius };
    block = { proj: project(unit, restMatrix()), rest: restFrame(unit) };
    blocks.set(radius, block);
  }
  return block;
}

const darkestOf = (proj: Projection) => proj.faces.reduce((m, f) => Math.min(m, f.shade), Infinity);

let serial = 0;

export function cuboSvg({ body, pose }: { body: CubeBody; pose: PoseBot }, look: LookSvg, options: OpzioniSvg): string {
  const { size, frame = "still", fluid = false, facing = 0, T = 0, stato = "idle" } = options;
  const id = options.id ?? `cc${serial++}`;
  const rest = restOf(body, facing);
  const box = frameBox(body, frame, facing);
  const px = size / (2 * box.half);
  const ink = look.ink;
  const tone = look.tono ?? ((shade: number) => faceTone(ink, shade));
  const eyeInk = look.eye ?? EYE_INK;
  const shape = shapeOf(body, pose);
  const R = poseMatrix(pose, facing);
  const proj = project(shape, R);
  const vis = smoothstep(0.1, 0.3, proj.front.facing);
  const flat = look.resa === "duetoni";

  const k = pose.scale;
  const ax = k * pose.sx;
  const ay = k * pose.sy;
  const tx = k * (rest.cx * (1 - pose.sx) + pose.x) + rest.cx * (1 - k);
  const ty = k * (rest.bottom * (1 - pose.sy) + pose.y) + rest.cy * (1 - k);
  const toCanvas = ([x, y]: Vec2): Vec2 => [ax * x + tx, ay * y + ty];
  const bodyT = `matrix(${n(ax)} 0 0 ${n(ay)} ${n(tx)} ${n(ty)})`;
  const faceT = `matrix(${proj.front.matrix.map(n).join(" ")})`;
  const [ua, ub, va, vb] = proj.front.matrix;
  const ringT = `matrix(${[ua, ub, va, vb].map(n).join(" ")} 0 0)`;

  /** Le facce di un corpo proiettato, ciascuna col suo tono (nel piatto nessuna: c'è solo il fondo). */
  const facce = (p: Projection, seam: number) =>
    flat
      ? ""
      : p.faces
          .map((f) => {
            const t = tone(f.shade);
            return `<path d="${f.d}" fill="${t}" stroke="${t}" stroke-width="${n(seam)}" stroke-linejoin="round"/>`;
          })
          .join("");
  /** Il fondo sotto le facce: nel piatto è il corpo intero. */
  const fondo = (p: Projection) => (flat ? ink : tone(darkestOf(p)));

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
        onFace += `<path d="M${pts(band)}Z" fill="${tone(0.7)}" opacity="${n(d.alpha * vis * 0.7)}"/>`;
        break;
      }
      case "ring": {
        const hu = body.half[0] * d.scale;
        const hv = body.half[1] * d.scale;
        const w = Math.max(0.05, 1.3 / px);
        const turn = `rotate(${n((d.twist * 180) / Math.PI)})`;
        rings += `<rect x="${n(-hu)}" y="${n(-hv)}" width="${n(hu * 2)}" height="${n(hv * 2)}" rx="${n(body.radius * d.scale)}" fill="none" stroke="${ink}" stroke-width="${n(w)}" opacity="${n(d.alpha)}" transform="${turn}"/>`;
        const cx = Math.cos(d.head);
        const cy = Math.sin(d.head);
        const reach = Math.min(hu / Math.max(Math.abs(cx), 1e-3), hv / Math.max(Math.abs(cy), 1e-3));
        rings += `<circle cx="${n(cx * reach)}" cy="${n(cy * reach)}" r="${n(w * 1.6)}" fill="${tone(0.8)}" opacity="${n(Math.min(1, d.alpha * 1.6))}" transform="${turn}"/>`;
        break;
      }
      case "chip": {
        const s = Math.max(d.size, 2 / px);
        const x = rest.cx + d.x;
        const y = rest.cy + d.y;
        const fill = d.light && !flat ? tone(0.35) : ink;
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
          `<g transform="${t}" opacity="${n(Math.min(1, d.alpha))}"><path d="${block.proj.silhouette}" fill="${fondo(block.proj)}"/>` +
          (flat ? "" : `<g clip-path="url(#${id}-block)">${facce(block.proj, seam)}</g>`) +
          `</g>`;
        break;
      }
      case "nib":
      case "trail": {
        const hy = shape.half[1];
        const local = (x: number, y: number): Vec2 => {
          const q = apply(R, [x, y, 0]);
          return [q[0], q[1]];
        };
        const tip = local(0, -hy - 0.3);
        if (d.kind === "nib") {
          const drop = [local(-0.16, -hy + 0.08), local(0.16, -hy + 0.08), local(0.07, -hy - 0.16), tip, local(-0.07, -hy - 0.16)];
          const t = flat ? ink : tone(-0.6);
          attached += `<path d="M${pts(drop)}Z" fill="${t}" stroke="${t}" stroke-width="0.07" stroke-linejoin="round" opacity="${n(d.alpha)}"/>`;
        } else {
          const [x, y] = toCanvas(tip);
          const base = y - d.lift;
          const from = x + (d.x0 - pose.x);
          const to = x + (d.x1 - pose.x);
          if (to - from < 0.01) break;
          const line: Vec2[] = [];
          const wave = (u: number) => base + 0.045 * Math.sin(u * 5.5 + 0.6) + 0.016 * Math.sin(u * 11);
          for (let u = from; u < to; u += 0.03) line.push([u, wave(u)]);
          line.push([to, wave(to)]);
          behind += `<path d="M${pts(line)}" fill="none" stroke="${ink}" stroke-width="${n(Math.max(0.08, 1.5 / px))}" stroke-linecap="round" stroke-linejoin="round" opacity="${n(d.alpha * 0.9)}"/>`;
        }
        break;
      }
      case "ray": {
        const steps = 28;
        const head = tone(0.6);
        for (let i = 0; i < steps; i++) {
          const a0 = d.angle - (i / steps) * RAY.tail;
          const a1 = d.angle - ((i + 1) / steps) * RAY.tail;
          const p0 = rayPoint(a0);
          const p1 = rayPoint(a1);
          const tail = 1 - i / steps;
          const w = Math.max(RAY.thickness * 2 * tail ** 0.8, 1 / px);
          const seg = `<path d="M${n(rest.cx + p0[0])} ${n(rest.cy + p0[1])}L${n(rest.cx + p1[0])} ${n(rest.cy + p1[1])}" stroke="${tail > 0.5 ? head : ink}" stroke-width="${n(w)}" stroke-linecap="round" opacity="${n(d.alpha * (0.35 + 0.65 * tail))}"/>`;
          if (p0[2] + p1[2] < 0) behind += seg;
          else front += seg;
        }
        break;
      }
      default:
        break;
    }
  }

  // gli occhi: i pezzi del volto, schiacciati dalla palpebra; dipinti, o nella maschera dei fori (e magari dipinti anche sopra)
  const eyeAlpha = pose.eyeAlpha * vis;
  const holes = look.occhi === "fori";
  const pezzi = eyeAlpha > 0.01 ? occhiDelVolto(pose, look.style, look.volto, T, stato, look.grow ?? 1) : [];
  const eyesIn = (paint: string) => {
    if (!pezzi.length) return "";
    let eyes = "";
    for (const occhio of pezzi) {
      for (const p of occhio.pezzi) {
        if (p.alpha <= 0.01) continue;
        const kk = Math.max(1 - occhio.lid * 0.84, 1.3 / (px * p.tall));
        const lid = kk < 0.999 ? ` transform="translate(${n(p.cx)} ${n(p.cy)}) scale(1 ${n(kk)}) translate(${n(-p.cx)} ${n(-p.cy)})"` : "";
        const op = p.alpha < 0.999 ? ` opacity="${n(p.alpha)}"` : "";
        if (p.blocco) {
          const b = p.blocco;
          if (b.cornice) {
            // la finestra: un riquadro vuoto, il tratto dentro il bordo
            const c = Math.max(b.cornice, 0.6 / px);
            eyes += `<rect x="${n(b.cx - b.hw + c)}" y="${n(b.cy - b.hh + c)}" width="${n(Math.max(0, b.hw * 2 - 2 * c))}" height="${n(Math.max(0, b.hh * 2 - 2 * c))}" rx="${n(Math.max(0, b.rx - c))}" fill="none" stroke="${paint}" stroke-width="${n(c * 2)}"${lid}${op}/>`;
          } else eyes += `<rect x="${n(b.cx - b.hw)}" y="${n(b.cy - b.hh)}" width="${n(b.hw * 2)}" height="${n(b.hh * 2)}" rx="${n(b.rx)}" fill="${paint}"${lid}${op}/>`;
        } else {
          eyes += `<g${lid}${op}>${p.linee.map((l, i) => `<path d="M${pts(l)}" fill="none" stroke="${paint}" stroke-width="${n(Math.max(p.ws?.[i] ?? p.w, 1.2 / px))}" stroke-linecap="round" stroke-linejoin="round"/>`).join("")}</g>`;
        }
      }
    }
    return `<g transform="${faceT}" opacity="${n(eyeAlpha)}">${eyes}</g>`;
  };
  const cut = holes ? eyesIn(look.taglio ?? "#000") : "";
  const eyes = holes ? (look.eye ? eyesIn(look.eye) : "") : eyesIn(eyeInk);

  const masked = !!cut;
  const defs =
    `<clipPath id="${id}-body"><path d="${proj.silhouette}"/></clipPath>` +
    (proj.front.d && onFace ? `<clipPath id="${id}-front"><path d="${proj.front.d}"/></clipPath>` : "") +
    (usesBlock ? `<clipPath id="${id}-block"><path d="${block.proj.silhouette}"/></clipPath>` : "") +
    (masked ? `<mask id="${id}-holes" maskUnits="userSpaceOnUse" x="-6" y="-6" width="12" height="12"><rect x="-6" y="-6" width="12" height="12" fill="#fff"/>${cut}</mask>` : "");
  const faceLayer = onFace && proj.front.d ? `<g clip-path="url(#${id}-front)"><g transform="${faceT}">${onFace}</g></g>` : "";
  const extent = fluid ? `width="100%" height="100%"` : `width="${size}" height="${size}"`;
  const seam = 0.7 / (px * Math.max(k, 1e-3));
  const bodyLayer =
    k > 0.01
      ? `<g transform="${bodyT}"${masked ? ` mask="url(#${id}-holes)"` : ""}><path d="${proj.silhouette}" fill="${fondo(proj)}"/>` +
        `<g clip-path="url(#${id}-body)">${facce(proj, seam)}${faceLayer}</g>${eyes}${attached}</g>`
      : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(box.cx - box.half)} ${n(-box.cy - box.half)} ${n(box.half * 2)} ${n(box.half * 2)}" ${extent} aria-hidden="true" focusable="false" overflow="visible">` +
    `<defs>${defs}</defs><g transform="scale(1 -1)">` +
    (rings ? `<g transform="${ringT}">${rings}</g>` : "") +
    behind +
    bodyLayer +
    front +
    `</g></svg>`
  );
}
