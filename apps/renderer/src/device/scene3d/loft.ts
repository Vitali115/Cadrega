/**
 * The one geometry builder of the 3D devices: an outline (a rounded rectangle with continuous
 * corners, or a circle) carried through a list of rings, each an inset of that outline at a depth.
 * A body's band with its chamfers, a pane of glass with its rounded edge, a button, a lens ring, a
 * key: all are lofts. Plain arrays come out (no three.js here), so the shapes are tested as numbers.
 *
 * Space: x right, y up, z towards the person looking at the screen; lengths in centimetres.
 */

export interface MeshData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** xyz and the handedness: along the outline on the sides (the way a band is brushed), +x on caps. */
  readonly tangents: Float32Array;
  /** Centimetres: along the outline and down the profile on the sides, x and y on the caps. */
  readonly uvs: Float32Array;
  readonly indices: Uint32Array;
}

export interface Outline {
  /** Points per loop, the same at every inset. */
  readonly count: number;
  /** The loop at an inset (positive inwards): x, y pairs, counter-clockwise seen from +z. */
  at(inset: number): Float32Array;
  /** Unit tangents of the loop (counter-clockwise), x, y pairs. */
  readonly tangents: Float32Array;
  /** Length along the loop up to each point, in centimetres. */
  readonly lengths: Float32Array;
}

export interface RoundedRect {
  readonly width: number;
  readonly height: number;
  /** One radius, or top-right, top-left, bottom-left, bottom-right. */
  readonly radius: number | readonly [number, number, number, number];
  /** 0 a circle's arc, 1 the long continuous corner of a milled phone body. */
  readonly smooth?: number;
  /** Segments per corner. */
  readonly segments?: number;
  readonly centerX?: number;
  readonly centerY?: number;
}

/**
 * A rounded rectangle whose corners are superellipse quadrants: at `smooth` 0 a plain arc, above
 * it the curvature starts earlier and peaks softer, as a machined body's does. An inset shrinks
 * the sides and the radii together (a parallel curve within what these shapes need).
 */
export function roundedRect(shape: RoundedRect): Outline {
  const segments = Math.max(2, Math.floor(shape.segments ?? 14));
  const smooth = Math.min(1, Math.max(0, shape.smooth ?? 0));
  const exponent = 2 + 1.1 * smooth;
  // The same visual roundness needs a larger box when the corner is a superellipse.
  const grow = 1 + 0.32 * smooth;
  const radii = typeof shape.radius === "number" ? [shape.radius, shape.radius, shape.radius, shape.radius] : [...shape.radius];
  const cx = shape.centerX ?? 0,
    cy = shape.centerY ?? 0;
  const count = 4 * (segments + 1);
  const loop = (inset: number) => {
    const out = new Float32Array(count * 2);
    const hw = Math.max(1e-5, shape.width / 2 - inset),
      hh = Math.max(1e-5, shape.height / 2 - inset);
    // Quadrants in counter-clockwise order from the right side: top-right, top-left, bottom-left, bottom-right.
    const signs = [
      [1, 1],
      [-1, 1],
      [-1, -1],
      [1, -1],
    ] as const;
    let o = 0;
    for (let q = 0; q < 4; q++) {
      const r = Math.max(1e-5, Math.min(radii[q]! * grow - inset, hw, hh));
      const sx = signs[q]![0],
        sy = signs[q]![1];
      for (let s = 0; s <= segments; s++) {
        // The quadrant's own angle: 0 on the side it starts from, 90° where it ends.
        const t = (s / segments) * (Math.PI / 2);
        const flip = q % 2 === 1;
        const a = flip ? Math.PI / 2 - t : t;
        const ex = Math.pow(Math.cos(a), 2 / exponent),
          ey = Math.pow(Math.sin(a), 2 / exponent);
        out[o++] = cx + sx * (hw - r + r * ex);
        out[o++] = cy + sy * (hh - r + r * ey);
      }
    }
    return out;
  };
  const base = loop(0);
  const tangents = new Float32Array(count * 2),
    lengths = new Float32Array(count + 1);
  for (let i = 0; i < count; i++) {
    const p = ((i - 1 + count) % count) * 2,
      n = ((i + 1) % count) * 2;
    let tx = base[n]! - base[p]!,
      ty = base[n + 1]! - base[p + 1]!;
    const l = Math.hypot(tx, ty) || 1;
    tx /= l;
    ty /= l;
    tangents[i * 2] = tx;
    tangents[i * 2 + 1] = ty;
    const c = i * 2,
      d = ((i + 1) % count) * 2;
    lengths[i + 1] = lengths[i]! + Math.hypot(base[d]! - base[c]!, base[d + 1]! - base[c + 1]!);
  }
  return { count, at: loop, tangents, lengths };
}

export type CornerCurve = readonly (readonly [number, number])[];

export interface Cornered {
  readonly width: number;
  readonly height: number;
  /**
   * A corner's curve as control points, each [in from the right side, down from the top] of the
   * box's top-right corner, from where the right side stops being straight to where the top
   * begins. One for the four corners, or top-right, top-left, bottom-left, bottom-right (each as
   * if it were the top-right one).
   */
  readonly corner: CornerCurve | readonly [CornerCurve, CornerCurve, CornerCurve, CornerCurve];
  /** Points each corner is drawn with. */
  readonly segments?: number;
  readonly centerX?: number;
  readonly centerY?: number;
  /** More points on the straight left side, at these heights (from its top down): where a shape along that side begins and ends. */
  readonly leftMarks?: readonly number[];
}

/** A polyline as `count` points at equal distances along it, its two ends kept. */
function resample(points: CornerCurve, count: number): [number, number][] {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  const total = lengths[lengths.length - 1]!;
  const out: [number, number][] = [];
  let k = 0;
  for (let i = 0; i < count; i++) {
    const at = (total * i) / (count - 1);
    while (k < points.length - 2 && lengths[k + 1]! < at) k++;
    const span = lengths[k + 1]! - lengths[k]! || 1;
    const t = Math.min(1, Math.max(0, (at - lengths[k]!) / span));
    out.push([points[k]![0] + (points[k + 1]![0] - points[k]![0]) * t, points[k]![1] + (points[k + 1]![1] - points[k]![1]) * t]);
  }
  return out;
}

/**
 * A rectangle whose corners follow a measured curve (a milled body's corner is not an arc: its
 * curvature comes in slowly). An inset is a true parallel curve: every point moves along its own
 * normal, so a pane inside a band keeps the same distance from it all round.
 */
export function cornered(shape: Cornered): Outline {
  const segments = Math.max(4, Math.floor(shape.segments ?? 24));
  const curves = (typeof shape.corner[0]![0] === "number" ? [shape.corner, shape.corner, shape.corner, shape.corner] : shape.corner) as readonly CornerCurve[];
  const hw = shape.width / 2,
    hh = shape.height / 2;
  const cx = shape.centerX ?? 0,
    cy = shape.centerY ?? 0;
  const marks = [...(shape.leftMarks ?? [])].sort((p, q) => q - p);
  const count = 4 * (segments + 1) + marks.length;
  const base = new Float32Array(count * 2),
    tangents = new Float32Array(count * 2);
  /** -1 a corner's first point (its side before it is straight), 1 its last (the side after it is), 2 a point on a straight side, 0 inside a corner. */
  const ends = new Int8Array(count);
  const signs = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ] as const;
  let o = 0;
  for (let q = 0; q < 4; q++) {
    const points = resample(curves[q]!, segments + 1);
    // Counter-clockwise: the right corners run from their side to the top or bottom, the others back.
    if (q % 2 === 1) points.reverse();
    const sx = signs[q]![0],
      sy = signs[q]![1];
    ends[o / 2] = -1;
    for (const [dx, dy] of points) {
      base[o++] = cx + sx * (hw - dx);
      base[o++] = cy + sy * (hh - dy);
    }
    ends[o / 2 - 1] = 1;
    // The left side runs down from the top-left corner to the bottom-left one.
    if (q === 1)
      for (const y of marks) {
        ends[o / 2] = 2;
        base[o++] = cx - hw;
        base[o++] = y;
      }
  }
  const lengths = new Float32Array(count + 1);
  for (let i = 0; i < count; i++) {
    const p = ((i - 1 + count) % count) * 2,
      n = ((i + 1) % count) * 2;
    // A corner's two ends lie on straight sides: their direction is the side's.
    let tx = base[n]! - base[p]!,
      ty = base[n + 1]! - base[p + 1]!;
    if (ends[i] === -1) {
      tx = base[i * 2]! - base[p]!;
      ty = base[i * 2 + 1]! - base[p + 1]!;
    } else if (ends[i] === 1) {
      tx = base[n]! - base[i * 2]!;
      ty = base[n + 1]! - base[i * 2 + 1]!;
    }
    const l = Math.hypot(tx, ty) || 1;
    tangents[i * 2] = tx / l;
    tangents[i * 2 + 1] = ty / l;
    const c = i * 2,
      d = ((i + 1) % count) * 2;
    lengths[i + 1] = lengths[i]! + Math.hypot(base[d]! - base[c]!, base[d + 1]! - base[c + 1]!);
  }
  const at = (inset: number) => {
    if (!inset) return base;
    const out = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      out[i * 2] = base[i * 2]! - tangents[i * 2 + 1]! * inset;
      out[i * 2 + 1] = base[i * 2 + 1]! + tangents[i * 2]! * inset;
    }
    return out;
  };
  return { count, at, tangents, lengths };
}

export const circle = (radius: number, segments = 40, centerX = 0, centerY = 0): Outline =>
  roundedRect({ width: radius * 2, height: radius * 2, radius, smooth: 0, segments: Math.max(2, Math.round(segments / 4)), centerX, centerY });

export interface Ring {
  /** How far inside the outline this ring is (negative: outside). */
  readonly inset: number;
  readonly z: number;
  /** A hard edge here: the faces before and after do not share their normals. */
  readonly crease?: boolean;
}

export interface LoftOptions {
  /** Close the first ring (its face looks the way the profile starts from). */
  readonly capStart?: boolean;
  readonly capEnd?: boolean;
}

/**
 * The surface through the rings, in their order. With rings going from the front (+z) to the back
 * the outside is outside; a profile may turn inwards and come back (a ring with a hole, a recess).
 */
export function loft(outline: Outline, given: readonly Ring[], options: LoftOptions = {}): MeshData {
  const n = outline.count;
  // Two rings in the same place are one (a round that starts where the ring before it ends): a span of no length has no direction.
  const rings: Ring[] = [];
  for (const ring of given) {
    const last = rings[rings.length - 1];
    if (last && Math.abs(last.inset - ring.inset) < 1e-9 && Math.abs(last.z - ring.z) < 1e-9) {
      if (ring.crease && !last.crease) rings[rings.length - 1] = { ...last, crease: true };
      continue;
    }
    rings.push(ring);
  }
  const loops = rings.map((ring) => outline.at(ring.inset));
  const positions: number[] = [],
    normals: number[] = [],
    tangents: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  // One normal per point for each span between two rings.
  const spans: Float32Array[] = [];
  for (let r = 0; r + 1 < rings.length; r++) {
    const a = loops[r]!,
      b = loops[r + 1]!;
    const normal = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const tx = outline.tangents[i * 2]!,
        ty = outline.tangents[i * 2 + 1]!;
      const dx = b[i * 2]! - a[i * 2]!,
        dy = b[i * 2 + 1]! - a[i * 2 + 1]!,
        dz = rings[r + 1]!.z - rings[r]!.z;
      // profile × tangent: outwards for a profile running from the front to the back.
      let nx = -dz * ty,
        ny = dz * tx,
        nz = dx * ty - dy * tx;
      const l = Math.hypot(nx, ny, nz);
      if (l > 1e-9) {
        nx /= l;
        ny /= l;
        nz /= l;
      }
      normal[i * 3] = nx;
      normal[i * 3 + 1] = ny;
      normal[i * 3 + 2] = nz;
    }
    spans.push(normal);
  }
  const blended = (r: number, side: "before" | "after", i: number): [number, number, number] => {
    // The ring's normal on the span before it or after it; shared unless creased or at an end.
    const before = spans[r - 1],
      after = spans[r];
    const own = side === "before" ? before : after;
    const other = side === "before" ? after : before;
    let x = own![i * 3]!,
      y = own![i * 3 + 1]!,
      z = own![i * 3 + 2]!;
    if (other && !rings[r]!.crease) {
      x += other[i * 3]!;
      y += other[i * 3 + 1]!;
      z += other[i * 3 + 2]!;
      const l = Math.hypot(x, y, z) || 1;
      x /= l;
      y /= l;
      z /= l;
    }
    return [x, y, z];
  };
  let depth = 0;
  for (let r = 0; r + 1 < rings.length; r++) {
    const a = loops[r]!,
      b = loops[r + 1]!;
    const start = positions.length / 3;
    // The profile's own length, measured where the outline is widest.
    const span = Math.hypot(rings[r + 1]!.inset - rings[r]!.inset, rings[r + 1]!.z - rings[r]!.z);
    for (let row = 0; row < 2; row++) {
      const loop = row === 0 ? a : b;
      const ring = r + row;
      for (let i = 0; i <= n; i++) {
        const k = i % n;
        positions.push(loop[k * 2]!, loop[k * 2 + 1]!, rings[ring]!.z);
        normals.push(...blended(ring, row === 0 ? "after" : "before", k));
        tangents.push(outline.tangents[k * 2]!, outline.tangents[k * 2 + 1]!, 0, 1);
        uvs.push(outline.lengths[i]!, depth + row * span);
      }
    }
    depth += span;
    const stride = n + 1;
    for (let i = 0; i < n; i++) {
      const p0 = start + i,
        p1 = start + i + 1,
        q0 = start + stride + i,
        q1 = start + stride + i + 1;
      indices.push(p0, q0, p1, p1, q0, q1);
    }
  }
  const cap = (r: number, facing: 1 | -1) => {
    const loop = loops[r]!;
    const z = rings[r]!.z;
    const start = positions.length / 3;
    let cx = 0,
      cy = 0;
    for (let i = 0; i < n; i++) {
      cx += loop[i * 2]!;
      cy += loop[i * 2 + 1]!;
    }
    cx /= n;
    cy /= n;
    positions.push(cx, cy, z);
    normals.push(0, 0, facing);
    tangents.push(1, 0, 0, 1);
    uvs.push(cx, cy);
    for (let i = 0; i < n; i++) {
      positions.push(loop[i * 2]!, loop[i * 2 + 1]!, z);
      normals.push(0, 0, facing);
      tangents.push(1, 0, 0, 1);
      uvs.push(loop[i * 2]!, loop[i * 2 + 1]!);
    }
    for (let i = 0; i < n; i++) {
      const a = start + 1 + i,
        b = start + 1 + ((i + 1) % n);
      if (facing > 0) indices.push(start, a, b);
      else indices.push(start, b, a);
    }
  };
  if (rings.length >= 1) {
    // The way the profile runs as a whole: one that starts with a short wall the other way still ends looking where it goes.
    const forward = rings.length < 2 || rings[rings.length - 1]!.z <= rings[0]!.z;
    if (options.capStart) cap(0, forward ? 1 : -1);
    if (options.capEnd) cap(rings.length - 1, forward ? -1 : 1);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    tangents: new Float32Array(tangents),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

/**
 * A surface through loops that need not be insets of one outline (a plateau whose flank is wider
 * below than beside): `rows` are closed loops of the same count, each point x, y, z; from the
 * outside in, going towards -z, the outside is outside. Normals come from the surface itself.
 */
export function sheet(rows: readonly Float32Array[], options: { capEnd?: boolean } = {}): MeshData {
  const n = rows[0]!.length / 3;
  const count = rows.length * (n + 1);
  const positions = new Float32Array(count * 3),
    normals = new Float32Array(count * 3),
    tangents = new Float32Array(count * 4),
    uvs = new Float32Array(count * 2);
  const indices: number[] = [];
  const at = (r: number, i: number, axis: number) => rows[Math.min(rows.length - 1, Math.max(0, r))]![(((i % n) + n) % n) * 3 + axis]!;
  let depth = 0;
  for (let r = 0; r < rows.length; r++) {
    if (r > 0) depth += Math.hypot(at(r, 0, 0) - at(r - 1, 0, 0), at(r, 0, 1) - at(r - 1, 0, 1), at(r, 0, 2) - at(r - 1, 0, 2));
    let along = 0;
    for (let i = 0; i <= n; i++) {
      const k = r * (n + 1) + i;
      if (i > 0) along += Math.hypot(at(r, i, 0) - at(r, i - 1, 0), at(r, i, 1) - at(r, i - 1, 1));
      positions.set([at(r, i, 0), at(r, i, 1), at(r, i, 2)], k * 3);
      // Along the loop and across the rows.
      const ax = at(r, i + 1, 0) - at(r, i - 1, 0),
        ay = at(r, i + 1, 1) - at(r, i - 1, 1),
        az = at(r, i + 1, 2) - at(r, i - 1, 2);
      const bx = at(r + 1, i, 0) - at(r - 1, i, 0),
        by = at(r + 1, i, 1) - at(r - 1, i, 1),
        bz = at(r + 1, i, 2) - at(r - 1, i, 2);
      let nx = by * az - bz * ay,
        ny = bz * ax - bx * az,
        nz = bx * ay - by * ax;
      const l = Math.hypot(nx, ny, nz);
      if (l > 1e-12) {
        nx /= l;
        ny /= l;
        nz /= l;
      } else {
        // Rows that meet in one point here (a stretch that one edge of the body does not have): no surface, any direction.
        nx = 0;
        ny = 0;
        nz = 1;
      }
      normals.set([nx, ny, nz], k * 3);
      const tl = Math.hypot(ax, ay, az) || 1;
      tangents.set([ax / tl, ay / tl, az / tl, 1], k * 4);
      uvs.set([along, depth], k * 2);
    }
  }
  for (let r = 0; r + 1 < rows.length; r++)
    for (let i = 0; i < n; i++) {
      const p0 = r * (n + 1) + i,
        p1 = p0 + 1,
        q0 = p0 + n + 1,
        q1 = q0 + 1;
      indices.push(p0, q0, p1, p1, q0, q1);
    }
  const side: MeshData = { positions, normals, tangents, uvs, indices: new Uint32Array(indices) };
  if (!options.capEnd) return side;
  // The last loop closed, looking towards -z.
  const last = rows[rows.length - 1]!;
  const cap = { positions: new Float32Array((n + 1) * 3), normals: new Float32Array((n + 1) * 3), tangents: new Float32Array((n + 1) * 4), uvs: new Float32Array((n + 1) * 2), indices: new Uint32Array(n * 3) };
  let cx = 0,
    cy = 0,
    cz = 0;
  for (let i = 0; i < n; i++) {
    cx += last[i * 3]!;
    cy += last[i * 3 + 1]!;
    cz += last[i * 3 + 2]!;
  }
  const put = (k: number, x: number, y: number, z: number) => {
    cap.positions.set([x, y, z], k * 3);
    cap.normals.set([0, 0, -1], k * 3);
    cap.tangents.set([1, 0, 0, 1], k * 4);
    cap.uvs.set([x, y], k * 2);
  };
  put(0, cx / n, cy / n, cz / n);
  for (let i = 0; i < n; i++) {
    put(i + 1, last[i * 3]!, last[i * 3 + 1]!, last[i * 3 + 2]!);
    cap.indices.set([0, 1 + ((i + 1) % n), 1 + i], i * 3);
  }
  return merge([side, cap]);
}

/**
 * Loops that all hold one point and bulge nowhere inwards, read again at the same directions from that point: each keeps
 * its own corners and gains the others', so a `sheet` through them is a face with a window in it, its quads running out
 * from the point and never across each other. Each loop is x, y pairs; so are the loops returned, counter-clockwise.
 */
export function rayed(loops: readonly Float32Array[], centerX: number, centerY: number): Float32Array[] {
  const angles: number[] = [];
  for (const loop of loops) for (let i = 0; i < loop.length; i += 2) angles.push(Math.atan2(loop[i + 1]! - centerY, loop[i]! - centerX));
  angles.sort((a, b) => a - b);
  const directions = angles.filter((angle, i) => i === 0 || angle - angles[i - 1]! > 1e-6);
  return loops.map((loop) => {
    const n = loop.length / 2;
    const out = new Float32Array(directions.length * 2);
    directions.forEach((angle, at) => {
      const dx = Math.cos(angle),
        dy = Math.sin(angle);
      let reach = Infinity;
      for (let i = 0; i < n; i++) {
        const ax = loop[i * 2]! - centerX,
          ay = loop[i * 2 + 1]! - centerY,
          ex = loop[((i + 1) % n) * 2]! - centerX - ax,
          ey = loop[((i + 1) % n) * 2 + 1]! - centerY - ay;
        const across = dx * ey - dy * ex;
        if (Math.abs(across) < 1e-12) continue;
        const t = (ax * ey - ay * ex) / across,
          along = (ax * dy - ay * dx) / across;
        if (t > 0 && along >= -1e-6 && along <= 1 + 1e-6 && t < reach) reach = t;
      }
      out[at * 2] = centerX + dx * reach;
      out[at * 2 + 1] = centerY + dy * reach;
    });
    return out;
  });
}

/** One flat face of an outline at a depth, looking towards +z or -z; its uvs are x and y in centimetres. */
export function face(outline: Outline, z: number, facing: 1 | -1 = 1, inset = 0): MeshData {
  return faceOf(outline.at(inset), z, facing);
}

/** The same of any closed loop of x, y pairs that goes counter-clockwise and bulges nowhere inwards. */
export function faceOf(loop: Float32Array, z: number, facing: 1 | -1 = 1): MeshData {
  const n = loop.length / 2;
  const positions = new Float32Array((n + 1) * 3),
    normals = new Float32Array((n + 1) * 3),
    tangents = new Float32Array((n + 1) * 4),
    uvs = new Float32Array((n + 1) * 2),
    indices = new Uint32Array(n * 3);
  let cx = 0,
    cy = 0;
  for (let i = 0; i < n; i++) {
    cx += loop[i * 2]!;
    cy += loop[i * 2 + 1]!;
  }
  const put = (k: number, x: number, y: number) => {
    positions.set([x, y, z], k * 3);
    normals.set([0, 0, facing], k * 3);
    tangents.set([1, 0, 0, 1], k * 4);
    uvs.set([x, y], k * 2);
  };
  put(0, cx / n, cy / n);
  for (let i = 0; i < n; i++) {
    put(i + 1, loop[i * 2]!, loop[i * 2 + 1]!);
    const a = 1 + i,
      b = 1 + ((i + 1) % n);
    indices.set(facing > 0 ? [0, a, b] : [0, b, a], i * 3);
  }
  return { positions, normals, tangents, uvs, indices };
}

/** A flat plate cut to any outline that bulges nowhere inwards (a loop of x, y pairs, counter-clockwise), between two depths. */
export function plate(loop: Float32Array, zFront: number, zBack: number): MeshData {
  const n = loop.length / 2;
  const walls: MeshData = { positions: new Float32Array(n * 12), normals: new Float32Array(n * 12), tangents: new Float32Array(n * 16), uvs: new Float32Array(n * 8), indices: new Uint32Array(n * 6) };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = loop[i * 2]!,
      ay = loop[i * 2 + 1]!,
      bx = loop[j * 2]!,
      by = loop[j * 2 + 1]!;
    const l = Math.hypot(bx - ax, by - ay) || 1;
    const tx = (bx - ax) / l,
      ty = (by - ay) / l;
    const k = i * 4;
    walls.positions.set([ax, ay, zFront, bx, by, zFront, ax, ay, zBack, bx, by, zBack], k * 3);
    for (let c = 0; c < 4; c++) {
      walls.normals.set([ty, -tx, 0], (k + c) * 3);
      walls.tangents.set([tx, ty, 0, 1], (k + c) * 4);
    }
    walls.uvs.set([0, 0, l, 0, 0, zFront - zBack, l, zFront - zBack], k * 2);
    walls.indices.set([k, k + 2, k + 1, k + 1, k + 2, k + 3], i * 6);
  }
  return merge([walls, faceOf(loop, zFront, 1), faceOf(loop, zBack, -1)]);
}

/**
 * A prism of any outline that does not cross itself (a loop of x, y pairs, either way round), between two depths: a
 * measured cross-section drawn out along the length it holds for. Its two ends are cut into triangles ear by ear.
 */
export function prism(outline: Float32Array, zFront: number, zBack: number): MeshData {
  // A point given twice running has no edge to stand on.
  const kept: number[] = [];
  for (let i = 0; i < outline.length / 2; i++) {
    const j = (i + 1) % (outline.length / 2);
    if (Math.hypot(outline[j * 2]! - outline[i * 2]!, outline[j * 2 + 1]! - outline[i * 2 + 1]!) > 1e-7) kept.push(outline[i * 2]!, outline[i * 2 + 1]!);
  }
  const given = new Float32Array(kept);
  let area = 0;
  const count = given.length / 2;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    area += given[i * 2]! * given[j * 2 + 1]! - given[j * 2]! * given[i * 2 + 1]!;
  }
  // Counter-clockwise from here on.
  const loop = new Float32Array(given.length);
  for (let i = 0; i < count; i++) {
    const from = area >= 0 ? i : count - 1 - i;
    loop[i * 2] = given[from * 2]!;
    loop[i * 2 + 1] = given[from * 2 + 1]!;
  }
  const n = count;
  const walls: MeshData = { positions: new Float32Array(n * 12), normals: new Float32Array(n * 12), tangents: new Float32Array(n * 16), uvs: new Float32Array(n * 8), indices: new Uint32Array(n * 6) };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = loop[i * 2]!,
      ay = loop[i * 2 + 1]!,
      bx = loop[j * 2]!,
      by = loop[j * 2 + 1]!;
    const l = Math.hypot(bx - ax, by - ay) || 1;
    const tx = (bx - ax) / l,
      ty = (by - ay) / l;
    const k = i * 4;
    walls.positions.set([ax, ay, zFront, bx, by, zFront, ax, ay, zBack, bx, by, zBack], k * 3);
    for (let c = 0; c < 4; c++) {
      walls.normals.set([ty, -tx, 0], (k + c) * 3);
      walls.tangents.set([0, 0, 1, 1], (k + c) * 4);
    }
    walls.uvs.set([0, 0, l, 0, 0, zFront - zBack, l, zFront - zBack], k * 2);
    walls.indices.set([k, k + 2, k + 1, k + 1, k + 2, k + 3], i * 6);
  }
  // The ears: a corner that turns left and holds no other point is cut off, until three are left.
  const left: number[] = Array.from({ length: n }, (_, i) => i);
  const triangles: number[] = [];
  const turn = (a: number, b: number, c: number) => (loop[b * 2]! - loop[a * 2]!) * (loop[c * 2 + 1]! - loop[a * 2 + 1]!) - (loop[b * 2 + 1]! - loop[a * 2 + 1]!) * (loop[c * 2]! - loop[a * 2]!);
  let guard = n * n;
  while (left.length > 3 && guard-- > 0) {
    let cut = false;
    for (let i = 0; i < left.length; i++) {
      const a = left[(i + left.length - 1) % left.length]!,
        b = left[i]!,
        c = left[(i + 1) % left.length]!;
      if (turn(a, b, c) <= 1e-14) continue;
      let holds = false;
      for (const p of left) {
        if (p === a || p === b || p === c) continue;
        if (turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0) {
          holds = true;
          break;
        }
      }
      if (holds) continue;
      triangles.push(a, b, c);
      left.splice(i, 1);
      cut = true;
      break;
    }
    // Points in a line and nothing else to cut: drop one of them.
    if (!cut) left.splice(1, 1);
  }
  if (left.length === 3) triangles.push(left[0]!, left[1]!, left[2]!);
  const cap = (z: number, facing: 1 | -1): MeshData => {
    const positions = new Float32Array(n * 3),
      normals = new Float32Array(n * 3),
      tangents = new Float32Array(n * 4),
      uvs = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      positions.set([loop[i * 2]!, loop[i * 2 + 1]!, z], i * 3);
      normals.set([0, 0, facing], i * 3);
      tangents.set([1, 0, 0, 1], i * 4);
      uvs.set([loop[i * 2]!, loop[i * 2 + 1]!], i * 2);
    }
    const indices = new Uint32Array(triangles.length);
    for (let i = 0; i < triangles.length; i += 3) indices.set(facing > 0 ? [triangles[i]!, triangles[i + 1]!, triangles[i + 2]!] : [triangles[i]!, triangles[i + 2]!, triangles[i + 1]!], i);
    return { positions, normals, tangents, uvs, indices };
  };
  return merge([walls, cap(Math.max(zFront, zBack), 1), cap(Math.min(zFront, zBack), -1)]);
}

/**
 * A quarter-round of the profile between two points: from a face (flat in z) round to a side (flat
 * in inset), or from a side round to a face. The first ring is `from` itself, the last one `to`.
 */
export function round(from: { inset: number; z: number }, to: { inset: number; z: number }, turn: "faceToSide" | "sideToFace", steps = 6): Ring[] {
  const rings: Ring[] = [];
  const di = to.inset - from.inset,
    dz = to.z - from.z;
  for (let s = 0; s <= steps; s++) {
    const t = (s / steps) * (Math.PI / 2);
    rings.push(
      turn === "faceToSide"
        ? { inset: from.inset + di * Math.sin(t), z: from.z + dz * (1 - Math.cos(t)) }
        : { inset: from.inset + di * (1 - Math.cos(t)), z: from.z + dz * Math.sin(t) },
    );
  }
  return rings;
}

/** Several meshes as one (the same material): fewer draws, one buffer. */
export function merge(parts: readonly MeshData[]): MeshData {
  let vertices = 0,
    triangles = 0;
  for (const part of parts) {
    vertices += part.positions.length / 3;
    triangles += part.indices.length;
  }
  const positions = new Float32Array(vertices * 3),
    normals = new Float32Array(vertices * 3),
    tangents = new Float32Array(vertices * 4),
    uvs = new Float32Array(vertices * 2),
    indices = new Uint32Array(triangles);
  let v = 0,
    t = 0;
  for (const part of parts) {
    positions.set(part.positions, v * 3);
    normals.set(part.normals, v * 3);
    tangents.set(part.tangents, v * 4);
    uvs.set(part.uvs, v * 2);
    for (let i = 0; i < part.indices.length; i++) indices[t + i] = part.indices[i]! + v;
    v += part.positions.length / 3;
    t += part.indices.length;
  }
  return { positions, normals, tangents, uvs, indices };
}

/** A 4×4 column-major matrix applied to a mesh: positions as points, normals and tangents as directions (rigid moves and uniform scales). */
export function transformed(mesh: MeshData, m: ArrayLike<number>): MeshData {
  const positions = new Float32Array(mesh.positions.length),
    normals = new Float32Array(mesh.normals.length),
    tangents = new Float32Array(mesh.tangents.length);
  const scale = Math.hypot(m[0]!, m[1]!, m[2]!) || 1;
  // A mirror turns the triangles inside out: their order is turned back.
  const det =
    m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i]!,
      y = mesh.positions[i + 1]!,
      z = mesh.positions[i + 2]!;
    positions[i] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    positions[i + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    positions[i + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
    const nx = mesh.normals[i]!,
      ny = mesh.normals[i + 1]!,
      nz = mesh.normals[i + 2]!;
    normals[i] = (m[0]! * nx + m[4]! * ny + m[8]! * nz) / scale;
    normals[i + 1] = (m[1]! * nx + m[5]! * ny + m[9]! * nz) / scale;
    normals[i + 2] = (m[2]! * nx + m[6]! * ny + m[10]! * nz) / scale;
  }
  for (let i = 0; i < mesh.tangents.length; i += 4) {
    const x = mesh.tangents[i]!,
      y = mesh.tangents[i + 1]!,
      z = mesh.tangents[i + 2]!;
    tangents[i] = (m[0]! * x + m[4]! * y + m[8]! * z) / scale;
    tangents[i + 1] = (m[1]! * x + m[5]! * y + m[9]! * z) / scale;
    tangents[i + 2] = (m[2]! * x + m[6]! * y + m[10]! * z) / scale;
    tangents[i + 3] = det < 0 ? -mesh.tangents[i + 3]! : mesh.tangents[i + 3]!;
  }
  let indices = mesh.indices;
  if (det < 0) {
    indices = new Uint32Array(mesh.indices.length);
    for (let i = 0; i < indices.length; i += 3) {
      indices[i] = mesh.indices[i]!;
      indices[i + 1] = mesh.indices[i + 2]!;
      indices[i + 2] = mesh.indices[i + 1]!;
    }
  }
  return { positions, normals, tangents, uvs: mesh.uvs, indices };
}

/** Column-major matrices for `transformed`. */
export const matrix = {
  translate: (x: number, y: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1],
  rotateX: (a: number): number[] => [1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1],
  rotateY: (a: number): number[] => [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1],
  rotateZ: (a: number): number[] => [Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  scale: (x: number, y: number, z: number): number[] => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1],
  multiply(a: ArrayLike<number>, b: ArrayLike<number>): number[] {
    const o = new Array<number>(16).fill(0);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
    return o;
  },
  /** Left to right as written: the last one is applied to the mesh first. */
  compose(...ms: ArrayLike<number>[]): number[] {
    return ms.reduce<number[]>((acc, m) => matrix.multiply(acc, m), matrix.translate(0, 0, 0));
  },
};
