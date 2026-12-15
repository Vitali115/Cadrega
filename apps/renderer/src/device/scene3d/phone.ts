import type { Body, MaterialKey, Occluders, Panel, Part, Seam } from "./bodies";
import { circle, cornered, face, loft, matrix, roundedRect, sheet, transformed, type CornerCurve, type MeshData, type Ring } from "./loft";
import type { MeasuredOutline, PhoneMeasures } from "./measures";
import { camera, markOnBack, mergeParts, screenPart } from "./parts";

/**
 * A telephone built from its measures (measures.ts): the silhouette with its true corner, the edge
 * through its profile, the glass and the screen as parallel curves of it, the plateau across the
 * back rising with a flank wider below than beside, the cameras standing on it, the buttons, the
 * port and the holes. Built in the measures' own unit and frame, then brought to centimetres.
 *
 * `aspect` cuts the body to another telephone's picture: what is near the top stays at its distance
 * from the top, what is near the bottom from the bottom.
 */
export function buildPhone(id: "pro" | "proMax", m: PhoneMeasures, aspect?: number): Body {
  const parts: Part[] = [];
  const add = (material: MaterialKey, mesh: MeshData) => parts.push({ piece: "body", material, mesh });
  const W = m.width;
  const screenWidth = W - 2 * m.screenInset;
  const nominal = (m.height - 2 * m.screenInset) / screenWidth;
  const H = m.height + ((aspect ?? nominal) - nominal) * screenWidth;
  /** What is measured from the top moves with it. */
  const lift = (H - m.height) / 2;
  const SEGMENTS = 28;
  const outline = cornered({ width: W, height: H, corner: m.corner, segments: SEGMENTS });
  const rings = (points: readonly (readonly [number, number])[]): Ring[] => points.map(([inset, z]) => ({ inset, z }));

  // The band and the back: one piece of metal, from under the glass's rim round to the flat back.
  const band = rings(m.bandEdge);
  band[band.length - 1] = { inset: band[band.length - 1]!.inset, z: m.backZ };
  add("frame", loft(outline, [{ inset: m.glassInset - 0.0002, z: band[0]!.z - 0.006, crease: true }, { ...band[0]!, crease: true }, ...band.slice(1)], { capEnd: true }));
  // The glass round the screen, falling a little at its rim.
  // Its own edge goes down beside the band: no slit is left between the two from any side.
  add("frontGlass", loft(outline, [{ inset: m.screenInset, z: m.screenZ }, ...rings(m.glassEdge.filter(([inset]) => inset < m.screenInset - 1e-6)), { inset: m.glassInset, z: band[0]!.z - 0.003, crease: true }]));
  const sw = screenWidth,
    sh = H - 2 * m.screenInset;
  parts.push(screenPart("body", "main", outline, m.screenZ, { x0: -sw / 2, y1: sh / 2, width: sw, height: sh }, 1, [0, 1], m.screenInset));
  const HAIR = 0.00018;
  /** The gap between a button and the band it stands in. */
  const GAP = 0.0028;
  // The island with the front camera, on the tall screens that have it.
  if ((aspect ?? nominal) > 2) {
    const [ix, iy] = m.island.center;
    add("island", face(roundedRect({ width: m.island.width, height: m.island.height, radius: m.island.height / 2, segments: 12, centerX: ix, centerY: iy + lift }), m.screenZ + HAIR));
    const [cx, cy] = m.frontCamera.center;
    add("sensorGlass", face(circle(m.frontCamera.radius, 32, cx, cy + lift), m.screenZ + 2 * HAIR));
    add("lensElement", face(circle(m.frontCamera.lens, 24, cx, cy + lift), m.screenZ + 3 * HAIR));
  }

  // The earpiece: a slit in the glass's border, above the screen (drawn where it is on such telephones, not measured).
  add("hole", face(roundedRect({ width: 0.17, height: 0.011, radius: 0.0055, segments: 6, centerY: H / 2 - 0.0275 }), m.screenZ + HAIR));

  // The glass let into the back, flush with it: its top stays with the plateau, its bottom with the bottom.
  const measured = (o: MeasuredOutline, height = o.height, centerY = o.center[1]) =>
    cornered({ width: o.width, height, corner: [o.corner, o.corner, o.cornerBottom ?? o.corner, o.cornerBottom ?? o.corner] as [CornerCurve, CornerCurve, CornerCurve, CornerCurve], segments: 20, centerX: o.center[0], centerY });
  const inlay = measured(m.inlay, m.inlay.height + 2 * lift);
  add("backGlass", face(inlay, m.backZ - HAIR, -1, 0.0012));
  // Cadrega's mark where the reference has its logo.
  add("mark", markOnBack(m.logo, m.backZ, HAIR));
  // The hairline where the glass meets the metal.
  add("hole", loft(inlay, [{ inset: 0.0012, z: m.backZ - HAIR * 0.5 }, { inset: -0.0006, z: m.backZ - HAIR * 0.5 }]));

  // The plateau: from its foot on the back up to its top, by a flank that is wider below than beside.
  const foot = measured(m.plateau.foot, m.plateau.foot.height, m.plateau.foot.center[1] + lift).at(0),
    top = measured(m.plateau.top, m.plateau.top.height, m.plateau.top.center[1] + lift).at(0);
  const count = foot.length / 2;
  const footBottom = m.plateau.foot.center[1] + lift - m.plateau.foot.height / 2;
  const cornerTall = (m.plateau.foot.cornerBottom ?? m.plateau.foot.corner)[0]![1];
  const along = (points: readonly (readonly [number, number])[], s: number) => {
    let k = 0;
    while (k < points.length - 2 && points[k + 1]![0] < s) k++;
    const [s0, z0] = points[k]!,
      [s1, z1] = points[k + 1]!;
    return z0 + (z1 - z0) * Math.min(1, Math.max(0, (s - s0) / (s1 - s0 || 1)));
  };
  const steps = [...new Set([...m.plateau.flankSide.points, ...m.plateau.flankBottom.points].map(([s]) => Math.round(s * 1000) / 1000))].sort((a, b) => a - b);
  const rows = steps.map((s) => {
    const row = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const fx = foot[i * 2]!,
        fy = foot[i * 2 + 1]!;
      // How much this point belongs to the bottom edge (1) or to a side or the top (0), turning over the bottom corners.
      const below = Math.min(1, Math.max(0, 1 - (fy - footBottom) / cornerTall));
      const blend = below * below * (3 - 2 * below);
      row[i * 3] = fx + (top[i * 2]! - fx) * s;
      row[i * 3 + 1] = fy + (top[i * 2 + 1]! - fy) * s;
      row[i * 3 + 2] = s >= 1 ? m.plateau.topZ : along(m.plateau.flankSide.points, s) * (1 - blend) + along(m.plateau.flankBottom.points, s) * blend;
    }
    return row;
  });
  add("podium", sheet(rows, { capEnd: true }));

  // The cameras, standing on the plateau.
  for (const [x, y] of m.lenses) camera(add, x, y + lift, m.lensRadial, m.plateau.topZ);
  const glassZ = m.lensRadial[m.lensRadial.length - 1]![1];
  // The flash, the depth sensor and the microphone, in the plateau's top.
  const flat = (material: MaterialKey, round: { center: readonly [number, number]; radial: readonly (readonly [number, number])[] }, hairs: number) =>
    add(material, face(circle(Math.max(...round.radial.map(([r]) => r)), 40, round.center[0], round.center[1] + lift), m.plateau.topZ - hairs * HAIR, -1));
  // The flash in its well: a rim, the wall going in, its lens on the floor with a darker ring round a lighter middle.
  {
    const radius = Math.max(...m.flash.radial.map(([r]) => r));
    const well = circle(radius * 1.09, 40, m.flash.center[0], m.flash.center[1] + lift);
    // The plateau's top is one face, not cut: the well is drawn on it, its wall as a dark ring round the lens.
    const top = m.plateau.topZ - HAIR;
    add("lensRing", loft(well, [{ inset: 0, z: top }, { inset: radius * 0.09, z: top }]));
    add("lensBaffle", face(well, top - HAIR, -1, radius * 0.09));
    add("flash", face(well, top - 2 * HAIR, -1, radius * 0.26));
  }
  flat("sensorGlass", m.sensor, 1);
  // The microphone: a hole with a wall.
  {
    const radius = Math.max(...m.microphone.radial.map(([r]) => r));
    const mouth = circle(radius, 20, m.microphone.center[0], m.microphone.center[1] + lift);
    add("hole", face(mouth, m.plateau.topZ - HAIR, -1));
  }

  // The buttons: capsules in the band's side, standing out by their own section.
  for (const button of m.buttons) {
    const wide = button.z[1] - button.z[0],
      long = button.y[1] - button.y[0];
    const capsule = roundedRect({ width: wide, height: long, radius: wide / 2, segments: 10 });
    const place = matrix.compose(matrix.translate(button.side * (W / 2), (button.y[0] + button.y[1]) / 2 + lift, (button.z[0] + button.z[1]) / 2), matrix.rotateY((button.side * Math.PI) / 2));
    if (button.out < 0.001) {
      // Flush with the band: a polished pad of the body's own tone in its slot.
      add("hole", transformed(face(roundedRect({ width: wide + 2 * GAP, height: long + 2 * GAP, radius: wide / 2 + GAP, segments: 10 }), HAIR), place));
      add("podium", transformed(face(capsule, 2 * HAIR), place));
      continue;
    }
    // Its section from its face down to the band: [inset from its outline, how far out].
    const half = button.section.filter(([across]) => across <= 0).map(([across, out]) => [across + wide / 2, out] as const);
    const profile = [...half].sort((a, b) => b[1] - a[1] || b[0] - a[0]).map(([inset, out]) => ({ inset: Math.max(0, inset), z: out }));
    // The slot it moves in: a dark gap round it.
    add("hole", transformed(face(roundedRect({ width: wide + 2 * GAP, height: long + 2 * GAP, radius: wide / 2 + GAP, segments: 10 }), HAIR), place));
    const mesh = loft(capsule, [...profile, { inset: 0, z: -0.004 }], { capStart: true });
    // Brushed along its length, as the band it stands on.
    for (let i = 0; i < mesh.tangents.length; i += 4) mesh.tangents.set([0, 1, 0, 1], i);
    add("frame", transformed(mesh, place));
  }

  // The bottom edge: the port going in by its steps, the holes beside it, the two screws. Local +z is out of the edge.
  const edge = matrix.compose(matrix.translate(0, -H / 2, m.port.z), matrix.rotateX(Math.PI / 2));
  const mouth = roundedRect({ width: m.port.width, height: m.port.height, radius: m.port.height / 2, segments: 10 });
  const layer = (k: number) => m.port.layers[k]!;
  const inside = (k: number) => (m.port.width - layer(k).size[0]) / 2;
  const depth = (k: number) => -(layer(k).y[1] - layer(0).y[0]);
  add("lensBaffle", transformed(loft(mouth, [{ inset: inside(3), z: depth(3), crease: true }, { inset: inside(3), z: depth(2), crease: true }, { inset: inside(2), z: depth(2), crease: true }, { inset: inside(2), z: depth(1), crease: true }, { inset: 0, z: depth(1), crease: true }, { inset: 0, z: depth(0), crease: true }, { inset: inside(0), z: 0 }]), edge));
  add("hole", transformed(face(mouth, depth(3), 1, inside(3)), edge));
  for (const x of m.grille.xs) add("hole", transformed(face(circle(m.grille.radius, 14, x, 0), HAIR), edge));
  for (const x of m.screws.xs) add("lensRing", transformed(face(circle(m.screws.radius, 14, x, 0), HAIR), edge));

  // In centimetres.
  const U = m.unit;
  const scaled = mergeParts(parts).map((part) => ({ ...part, mesh: transformed(part.mesh, matrix.scale(U, U, U)) }));
  // The antennas' lines across the band: the two measured near the bottom, the same near the top. (The window in the
  // top edge is the body's own colour on the reference, and is not told apart here.)
  const thick = (m.screenZ - m.backZ) * U;
  const seams: Seam[] = m.antenna.flatMap(({ x, y }) => {
    const side = Math.sign(x[0] + x[1]);
    const one = (yMid: number): Seam => ({ center: [side * (W / 2) * U, yMid * U, ((m.screenZ + m.backZ) / 2) * U], half: [0.35, ((y[1] - y[0]) / 2) * U, thick] });
    return [one((y[0] + y[1]) / 2 - lift), one(-(y[0] + y[1]) / 2 + lift)];
  });
  const widest = (radial: readonly (readonly [number, number])[]) => Math.max(...radial.map(([r]) => r));
  const occluders: Occluders = {
    foot: {
      center: [m.plateau.foot.center[0] * U, (m.plateau.foot.center[1] + lift) * U],
      half: [(m.plateau.foot.width / 2) * U, (m.plateau.foot.height / 2) * U],
      radius: m.plateau.foot.corner[0]![1] * U,
    },
    rounds: [
      ...m.lenses.map(([x, y]) => ({ center: [x * U, (y + lift) * U] as const, radius: widest(m.lensRadial) * U })),
      { center: [m.flash.center[0] * U, (m.flash.center[1] + lift) * U] as const, radius: widest(m.flash.radial) * 1.09 * U },
      { center: [m.sensor.center[0] * U, (m.sensor.center[1] + lift) * U] as const, radius: widest(m.sensor.radial) * U },
    ],
  };
  const panels: Panel[] = [{ display: "main", piece: "body", origin: [(-sw / 2) * U, (sh / 2) * U, m.screenZ * U], u: [sw * U, 0, 0], v: [0, -sh * U, 0], range: [0, 1] }];
  return {
    id,
    parts: scaled,
    panels,
    seams,
    occluders,
    displays: [{ id: "main", width: sw * U, height: sh * U, upright: "portrait" }],
    size: [W * U, H * U, (m.screenZ - glassZ) * U],
  };
}
