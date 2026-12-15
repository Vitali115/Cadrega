/*
 * Il corpo: un parallelepipedo smussato (un box interno allargato da una sfera
 * di raggio `radius`), proiettato di fronte senza prospettiva. Così il contorno
 * è esatto: l'inviluppo degli otto vertici interni allargato di `radius`. Le
 * facce sono tagliate a metà degli spigoli tondi, e quelle che confinano col
 * retro arrivano fino al contorno, che le ritaglia.
 */
import {
  apply,
  convexHull,
  dot3,
  mul,
  normalize3,
  r3,
  rotX,
  rotY,
  rotZ,
  type Mat3,
  type Vec2,
  type Vec3,
} from "./math";

export interface CubeBody {
  /** Mezzi lati esterni (x, y, z), spigoli compresi. Il cubo è [1, 1, 1]. */
  half: Vec3;
  /** Raggio degli spigoli, nelle stesse unità. */
  radius: number;
}

/** La posa di tre quarti a riposo: davanti girato a destra, si vedono sopra e il fianco sinistro. */
export const REST = { yaw: 24, pitch: 15, roll: 19 };
/**
 * La posa di riposo; `facing` la porta verso chi guarda: 0 è il tre quarti,
 * 1 di fronte. Il benvenuto della chat lo tiene più dritto.
 */
export const restMatrix = (facing = 0): Mat3 => {
  const k = 1 - facing;
  return mul(rotZ(REST.roll * k), mul(rotX(REST.pitch * k), rotY(REST.yaw * k)));
};

/** La luce, nello spazio di chi guarda: dall'alto a sinistra, un po' davanti. */
const LIGHT = normalize3([-0.42, 0.8, 0.44]);
/** La luce sul davanti a riposo: il tono zero, cioè il colore esatto dell'agente. */
export const REST_FRONT_LIGHT = dot3(apply(restMatrix(), [0, 0, 1]), LIGHT);

export interface FaceDraw {
  d: string;
  /** Luce ricevuta meno quella del davanti a riposo. */
  shade: number;
  /** Quanto la faccia guarda verso chi osserva: ordina il disegno. */
  facing: number;
}

export interface Projection {
  silhouette: string;
  faces: FaceDraw[];
  /** La faccia degli occhi: dal suo piano (u, v) al disegno; `facing` è 0 di taglio, 1 di fronte. */
  front: { matrix: [number, number, number, number, number, number]; facing: number; d: string | null };
}

const unit = (axis: number, sign: number): Vec3 => {
  const v: Vec3 = [0, 0, 0];
  v[axis] = sign;
  return v;
};

/** Gli angoli di una faccia in giro, e il vicino oltre ciascun lato (asse e verso). */
const CORNERS: Vec2[] = [
  [1, 1],
  [-1, 1],
  [-1, -1],
  [1, -1],
];

export function project(body: CubeBody, R: Mat3): Projection {
  const r = body.radius;
  const a: Vec3 = [body.half[0] - r, body.half[1] - r, body.half[2] - r];
  const screen = (p: Vec3): Vec2 => {
    const q = apply(R, p);
    return [q[0], q[1]];
  };

  const verts: Vec2[] = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) verts.push(screen([sx * a[0], sy * a[1], sz * a[2]]));
  const silhouette = roundedHull(convexHull(verts), r);

  const turned = (axis: number, sign: number) => apply(R, unit(axis, sign));
  const visible = (axis: number, sign: number) => turned(axis, sign)[2] > 1e-4;
  /** Oltre un lato che confina col retro la faccia si allunga verso l'esterno; il contorno la ritaglia. */
  const reach = (axis: number, sign: number): Vec2 => {
    const m = turned(axis, sign);
    const l = Math.hypot(m[0], m[1]);
    return l < 1e-3 ? [0, 0] : [(m[0] / l) * 1.6 * r, (m[1] / l) * 1.6 * r];
  };
  const onSurface = (c: Vec3, dirs: Vec3[]): Vec2 => {
    const sum: Vec3 = [0, 0, 0];
    for (const d of dirs) for (let k = 0; k < 3; k++) sum[k] += d[k]!;
    const n = normalize3(sum);
    return screen([c[0] + r * n[0], c[1] + r * n[1], c[2] + r * n[2]]);
  };

  const faces: FaceDraw[] = [];
  let frontD: string | null = null;
  for (let k = 0; k < 3; k++)
    for (const s of [-1, 1]) {
      if (!visible(k, s)) continue;
      const i = (k + 1) % 3;
      const j = (k + 2) % 3;
      const n = unit(k, s);
      const edges: [number, number][] = [
        [j, 1],
        [i, -1],
        [j, -1],
        [i, 1],
      ];
      const pts: Vec2[] = [];
      const pushed = (p: Vec2, hidden: [number, number][]): Vec2 => {
        let [x, y] = p;
        for (const [ax, sg] of hidden) {
          const [dx, dy] = reach(ax, sg);
          x += dx;
          y += dy;
        }
        return [x, y];
      };
      CORNERS.forEach(([si, sj], q) => {
        const c: Vec3 = [0, 0, 0];
        c[k] = s * a[k]!;
        c[i] = si * a[i]!;
        c[j] = sj * a[j]!;
        const before = edges[(q + 3) % 4]!;
        const after = edges[q]!;
        const hiddenOf = (...es: [number, number][]) => es.filter(([ax, sg]) => !visible(ax, sg));
        const mBefore = unit(...before);
        const mAfter = unit(...after);
        pts.push(pushed(onSurface(c, [n, mBefore]), hiddenOf(before)));
        pts.push(pushed(onSurface(c, [n, mBefore, mAfter]), hiddenOf(before, after)));
        pts.push(pushed(onSurface(c, [n, mAfter]), hiddenOf(after)));
      });
      const normal = turned(k, s);
      const d = polygon(pts);
      if (k === 2 && s === 1) frontD = d;
      faces.push({ d, shade: dot3(normal, LIGHT) - REST_FRONT_LIGHT, facing: normal[2] });
    }
  faces.sort((p, q) => p.facing - q.facing);

  const O = apply(R, [0, 0, body.half[2]]);
  const U = apply(R, [1, 0, 0]);
  const V = apply(R, [0, 1, 0]);
  return {
    silhouette,
    faces,
    front: { matrix: [U[0], U[1], V[0], V[1], O[0], O[1]], facing: turned(2, 1)[2], d: frontD },
  };
}

/** Il riquadro del corpo a riposo: centro e semilato, per inquadrarlo. */
export function restFrame(body: CubeBody, facing = 0) {
  const R = restMatrix(facing);
  const r = body.radius;
  const a: Vec3 = [body.half[0] - r, body.half[1] - r, body.half[2] - r];
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1]) {
        const [x, y] = apply(R, [sx * a[0], sy * a[1], sz * a[2]]);
        x0 = Math.min(x0, x - r);
        x1 = Math.max(x1, x + r);
        y0 = Math.min(y0, y - r);
        y1 = Math.max(y1, y + r);
      }
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, half: Math.max(x1 - x0, y1 - y0) / 2, bottom: y0 };
}

const pt = ([x, y]: Vec2) => `${r3(x)} ${r3(y)}`;
const polygon = (pts: Vec2[]) => `M${pts.map(pt).join("L")}Z`;

/** Inviluppo antiorario allargato di `r`: lati spostati in fuori e archi sugli angoli. */
function roundedHull(hull: Vec2[], r: number) {
  const h = hull.filter((p, i) => {
    const q = hull[(i + 1) % hull.length]!;
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-5;
  });
  if (h.length < 3) {
    const [cx, cy] = h[0] ?? [0, 0];
    return `M${r3(cx - r)} ${r3(cy)}A${r3(r)} ${r3(r)} 0 1 1 ${r3(cx + r)} ${r3(cy)}A${r3(r)} ${r3(r)} 0 1 1 ${r3(cx - r)} ${r3(cy)}Z`;
  }
  const n = h.length;
  const normals = h.map((p, i): Vec2 => {
    const q = h[(i + 1) % n]!;
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const l = Math.hypot(dx, dy) || 1;
    return [dy / l, -dx / l];
  });
  const rr = r3(r);
  let d = "";
  for (let i = 0; i < n; i++) {
    const p = h[i]!;
    const nIn = normals[(i + n - 1) % n]!;
    const nOut = normals[i]!;
    const A: Vec2 = [p[0] + r * nIn[0], p[1] + r * nIn[1]];
    const B: Vec2 = [p[0] + r * nOut[0], p[1] + r * nOut[1]];
    d += `${i === 0 ? "M" : "L"}${pt(A)}A${rr} ${rr} 0 0 1 ${pt(B)}`;
  }
  return `${d}Z`;
}
