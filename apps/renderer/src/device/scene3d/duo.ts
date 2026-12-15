import type { Body, MaterialKey, Panel, Part, PieceId } from "./bodies";
import { circle, cornered, face, faceOf, matrix, roundedRect, sheet, transformed, loft, type CornerCurve, type MeshData, plate, merge } from "./loft";
import type { DuoMeasures, MeasuredRect } from "./measures";
import { camera, markOnBack, mergeParts } from "./parts";

/**
 * The telephone that folds, from its measures: two halves about the fold's axis (the y axis,
 * through the plane of the screen inside), each with a free edge that carries a raised lip round
 * the screen, and a hinge edge where the hinge's own piece sits set back in a trough. Flat, the two
 * hinge edges meet and hide; shut, they lie side by side and the two troughs are the channel down
 * the book's spine. The cover display is on the back of the left half, the camera bar on the right
 * one's. Centimetres, in the fold's frame: x across (left half negative), z towards the person
 * looking at the screen inside.
 */

type Points = readonly (readonly [number, number])[];

/** A profile's point at a share of its length (0 its start, 1 its end). */
function along(points: Points, lengths: readonly number[], share: number): [number, number] {
  const total = lengths[lengths.length - 1]!;
  if (points.length < 2 || !(total > 0)) return [points[0]![0], points[0]![1]];
  const at = share * total;
  let k = 0;
  while (k < points.length - 2 && lengths[k + 1]! < at) k++;
  const t = Math.min(1, Math.max(0, (at - lengths[k]!) / (lengths[k + 1]! - lengths[k]! || 1)));
  return [points[k]![0] + (points[k + 1]![0] - points[k]![0]) * t, points[k]![1] + (points[k + 1]![1] - points[k]![1]) * t];
}
const measured = (points: Points) => {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  return lengths;
};
const rect = (o: MeasuredRect, segments = 18) => cornered({ width: o.width, height: o.height, corner: o.corners as unknown as [CornerCurve, CornerCurve, CornerCurve, CornerCurve], segments, centerX: o.center[0], centerY: o.center[1] });

export function buildDuo(m: DuoMeasures): Body {
  const parts: Part[] = [];
  const W = m.width,
    H = m.height;
  const SEGMENTS = 24;
  // One half in its own frame: x from the fold outwards.
  // The hinge's trough begins and ends on the hinge edge: the outline has points there for its two end walls.
  const ends = [m.hingeStrip.y + 0.004, m.hingeStrip.y, -m.hingeStrip.y, -m.hingeStrip.y - 0.004];
  const outline = cornered({ width: W, height: H, corner: m.corners as unknown as [CornerCurve, CornerCurve, CornerCurve, CornerCurve], segments: SEGMENTS, centerX: W / 2, leftMarks: ends });
  const base = outline.at(0);
  const count = outline.count;
  // How much each point of the outline is of the hinge's edge (within the small corners there), and whether it is over the trough.
  const reach = Math.max(...m.corners[1]!.map(([dx]) => dx));
  const hinged = new Float32Array(count),
    troughed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const share = Math.min(1, Math.max(0, 1 - base[i * 2]! / reach));
    hinged[i] = share * share * (3 - 2 * share);
    troughed[i] = base[i * 2]! < 1e-6 && Math.abs(base[i * 2 + 1]!) <= m.hingeStrip.y + 1e-6 ? 1 : 0;
  }
  const NOTHING: Points = [
    [0, 0],
    [0, 0],
  ];
  /** A stretch of the edge between the free profile and the hinge's, as rows of the half's loop. */
  const stretch = (free: Points, hinge: Points, weight: Float32Array = hinged) => {
    const fl = measured(free),
      hl = measured(hinge);
    const shares = [...new Set([...fl.map((l) => l / (fl[fl.length - 1] || 1)), ...hl.map((l) => l / (hl[hl.length - 1] || 1))].map((v) => Math.round(v * 1e5) / 1e5))].sort((a, b) => a - b);
    return shares.map((share) => {
      const [fi, fz] = along(free, fl, share),
        [hi, hz] = along(hinge, hl, share);
      const row = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const h = weight[i]!;
        const inset = fi + (hi - fi) * h;
        row[i * 3] = base[i * 2]! - outline.tangents[i * 2 + 1]! * inset;
        row[i * 3 + 1] = base[i * 2 + 1]! + outline.tangents[i * 2]! * inset;
        row[i * 3 + 2] = fz + (hz - fz) * h;
      }
      return row;
    });
  };
  /** The back of a half is glass: black round the cover display on the left one, satin on the right one. */
  const BACK = "back" as const;
  const shell: { material: MaterialKey | typeof BACK; mesh: MeshData }[] = [
    // The film's border round the screen, the raised lip, the band round to the back, the back.
    { material: "frontGlass", mesh: sheet(stretch(m.free.bezel, NOTHING)) },
    // The lip is a dark, matte bumper whatever the finish (the keyboard's cover is another thing and follows it).
    { material: "keycap", mesh: sheet(stretch(m.free.lip, NOTHING)) },
    { material: "frame", mesh: sheet(stretch([m.free.lip[m.free.lip.length - 1]!, ...m.free.bandTop], m.hinge.bandTop)) },
    // On the hinge's edge the hinge's own metal, set back in its trough: shut, the channel down the book's spine.
    { material: "hinge", mesh: sheet(stretch(m.free.bandMiddle, m.hinge.trough, troughed)) },
    { material: "frame", mesh: sheet(stretch(m.free.bandLow, m.hinge.bandLow)) },
    { material: BACK, mesh: sheet(stretch([m.free.bandLow[m.free.bandLow.length - 1]!, ...m.free.back], [m.hinge.bandLow[m.hinge.bandLow.length - 1]!, ...m.hinge.back]), { capEnd: true }) },
  ];
  // The hinge's two ends: the halves' small corners at the fold would leave a notch between them when the body lies
  // flat, and the hinge's knuckle closes it (a block the size of that corner, through the band).
  {
    const corner = m.corners[1]!;
    const kx = corner[corner.length - 1]![0],
      ky = corner[0]![1];
    const lipTop = Math.max(...m.free.lip.map(([, z]) => z));
    const block = (y0: number, y1: number, front: number, back: number) => plate(new Float32Array([0, y0, kx, y0, kx, y1, 0, y1]), front, back);
    const both = (front: number, back: number) => merge([block(H / 2 - ky, H / 2, front, back), block(-H / 2, -H / 2 + ky, front, back)]);
    // The band's metal through and through: seen from the front, the hinge's cap between the two halves' bumpers.
    shell.push({ material: "frame", mesh: both(lipTop - 0.002, m.backZ + 0.03) });
  }
  // The screen inside: to the lip's foot on the free sides, to the fold itself on the hinge's.
  const iw = W - m.displayInset,
    ih = H - 2 * m.displayInset;
  const displayLoop = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const inset = m.displayInset * (1 - hinged[i]!);
    displayLoop[i * 2] = Math.max(0, base[i * 2]! - outline.tangents[i * 2 + 1]! * inset);
    displayLoop[i * 2 + 1] = base[i * 2 + 1]! + outline.tangents[i * 2]! * inset;
  }
  const display = faceOf(displayLoop, 0, 1);
  const mirror = matrix.scale(-1, 1, 1);
  for (const side of [-1, 1] as const) {
    const piece: PieceId = side < 0 ? "left" : "right";
    for (const { material, mesh } of shell) parts.push({ piece, material: material === BACK ? (side < 0 ? "frontGlass" : "backGlass") : material, mesh: side < 0 ? transformed(mesh, mirror) : mesh });
    // The half's part of the display inside, with the display's own coordinates.
    const mesh = side < 0 ? transformed(display, mirror) : display;
    const uvs = new Float32Array(mesh.uvs.length);
    for (let i = 0; i < uvs.length / 2; i++) {
      uvs[i * 2] = 0.5 + mesh.positions[i * 3]! / (2 * iw);
      uvs[i * 2 + 1] = (ih / 2 - mesh.positions[i * 3 + 1]!) / ih;
    }
    parts.push({ piece, material: "screen", display: "inner", mesh: { ...mesh, uvs } });
  }
  const HAIR = 0.0012;
  const left = (material: MaterialKey, mesh: MeshData) => parts.push({ piece: "left", material, mesh });
  const right = (material: MaterialKey, mesh: MeshData) => parts.push({ piece: "right", material, mesh });

  // The cover display, in the glass of the left half's back.
  const cover = face(rect(m.cover), m.coverZ - 2 * HAIR, -1);
  const cw = m.cover.width,
    ch = m.cover.height;
  const coverRight = m.cover.center[0] + cw / 2;
  {
    const uvs = new Float32Array(cover.uvs.length);
    for (let i = 0; i < uvs.length / 2; i++) {
      // Seen from behind: its left is the body's right.
      uvs[i * 2] = (coverRight - cover.positions[i * 3]!) / cw;
      uvs[i * 2 + 1] = (m.cover.center[1] + ch / 2 - cover.positions[i * 3 + 1]!) / ch;
    }
    parts.push({ piece: "left", material: "screen", display: "cover", mesh: { ...cover, uvs } });
  }
  left("sensorGlass", face(circle(m.coverCamera.radius, 32, m.coverCamera.center[0], m.coverCamera.center[1]), m.coverZ - 3 * HAIR, -1));
  left("lensElement", face(circle(m.coverCamera.radius * 0.42, 24, m.coverCamera.center[0], m.coverCamera.center[1]), m.coverZ - 4 * HAIR, -1));

  // The back of the right half: glass, and the camera bar rising from it by a flank that is long towards the middle and short towards the edges.
  const foot = rect(m.bar.foot, 22).at(0),
    top = rect(m.bar.top, 22).at(0);
  const barCount = foot.length / 2;
  const wideness = new Float32Array(barCount);
  for (let i = 0; i < barCount; i++) {
    const d = Math.hypot(top[i * 2]! - foot[i * 2]!, top[i * 2 + 1]! - foot[i * 2 + 1]!);
    wideness[i] = Math.min(1, Math.max(0, (d - m.bar.flankNarrow.width) / (m.bar.flankWide.width - m.bar.flankNarrow.width)));
  }
  const zAt = (points: Points, s: number) => {
    let k = 0;
    while (k < points.length - 2 && points[k + 1]![0] < s) k++;
    const [s0, z0] = points[k]!,
      [s1, z1] = points[k + 1]!;
    return z0 + (z1 - z0) * Math.min(1, Math.max(0, (s - s0) / (s1 - s0 || 1)));
  };
  const steps = [...new Set([...m.bar.flankNarrow.points, ...m.bar.flankWide.points].map(([s]) => Math.round(s * 1000) / 1000))].sort((a, b) => a - b);
  // Its flank is the back's own glass; its top is black glass.
  right(
    "backGlass",
    sheet(
      steps.map((s) => {
        const row = new Float32Array(barCount * 3);
        for (let i = 0; i < barCount; i++) {
          row[i * 3] = foot[i * 2]! + (top[i * 2]! - foot[i * 2]!) * s;
          row[i * 3 + 1] = foot[i * 2 + 1]! + (top[i * 2 + 1]! - foot[i * 2 + 1]!) * s;
          row[i * 3 + 2] = s >= 1 ? m.bar.topZ : zAt(m.bar.flankNarrow.points, s) * (1 - wideness[i]!) + zAt(m.bar.flankWide.points, s) * wideness[i]!;
        }
        return row;
      }),
    ),
  );
  right("plateau", faceOf(top, m.bar.topZ, -1));
  for (const [x, y] of m.lenses) camera(right, x, y, m.lensRadial, m.bar.topZ);
  right("flash", face(circle(m.flash.radius, 36, m.flash.center[0], m.flash.center[1]), m.bar.topZ - HAIR, -1));
  right("hole", face(roundedRect({ width: m.microphone.width, height: m.microphone.height, radius: m.microphone.height / 2, segments: 8, centerX: m.microphone.center[0], centerY: m.microphone.center[1] }), m.bar.topZ - HAIR, -1));

  // Cadrega's mark on the right half's back, where the reference has its logo.
  right("markSoft", markOnBack(m.logo, m.backZ, HAIR));
  // The buttons, on the right half's free side and on its top.
  for (const button of m.buttons) {
    const [bx, by, bz] = button.box;
    const wide = bz[1] - bz[0];
    const sideways = button.side === "right";
    const long = sideways ? by[1] - by[0] : bx[1] - bx[0];
    const capsule = roundedRect({ width: wide, height: long, radius: wide / 2, segments: 10 });
    // Local +z is out of the edge; the capsule's length lies along the edge.
    const place = sideways
      ? matrix.compose(matrix.translate(W, (by[0] + by[1]) / 2, (bz[0] + bz[1]) / 2), matrix.rotateY(Math.PI / 2))
      : matrix.compose(matrix.translate((bx[0] + bx[1]) / 2, H / 2, (bz[0] + bz[1]) / 2), matrix.rotateX(-Math.PI / 2), matrix.rotateZ(Math.PI / 2));
    if (button.out < 0.02) {
      // Flush with the band: a pad of the body's own metal in a hairline slot, not a dark window.
      right("podium", transformed(face(capsule, button.out + 2 * HAIR), place));
      right("hole", transformed(loft(capsule, [{ inset: 0, z: button.out + 2 * HAIR }, { inset: -0.012, z: button.out + 2 * HAIR }]), place));
      continue;
    }
    const r = Math.min(0.02, button.out * 0.45);
    const mesh = loft(capsule, [{ inset: r, z: button.out }, { inset: r * 0.3, z: button.out - r * 0.3 }, { inset: 0, z: button.out - r }, { inset: 0, z: -0.01 }], { capStart: true });
    for (let i = 0; i < mesh.tangents.length; i += 4) mesh.tangents.set([0, 1, 0, 1], i);
    right("frame", transformed(mesh, place));
  }
  // The holes in the bottom edge of each half.
  for (const [x, z, radius] of m.bottomHoles)
    parts.push({ piece: x < 0 ? "left" : "right", material: "hole", mesh: transformed(face(circle(radius, 16), HAIR), matrix.compose(matrix.translate(x, -H / 2, z), matrix.rotateX(Math.PI / 2))) });

  const panels: Panel[] = [
    { display: "inner", piece: "left", origin: [-iw, ih / 2, 0], u: [iw, 0, 0], v: [0, -ih, 0], range: [0, 0.5] },
    { display: "inner", piece: "right", origin: [0, ih / 2, 0], u: [iw, 0, 0], v: [0, -ih, 0], range: [0.5, 1] },
    { display: "cover", piece: "left", origin: [coverRight, m.cover.center[1] + ch / 2, m.coverZ - 2 * HAIR], u: [-cw, 0, 0], v: [0, -ch, 0], range: [0, 1] },
  ];
  return {
    id: "duo",
    parts: mergeParts(parts),
    panels,
    displays: [
      { id: "inner", width: 2 * iw, height: ih, upright: "landscape_left" },
      { id: "cover", width: cw, height: ch, upright: "portrait" },
    ],
    size: [W * 2, H, -m.backZ],
    hinge: { halfThickness: -m.backZ },
    // The antennas' lines, through the band wherever they cross it.
    // A line is measured as wide as it is and as deep as the band: here it reaches a little past the band's face, whichever edge it crosses.
    seams: m.antenna.map(([x, y, hx, hy]) => {
      const acrossTopOrBottom = Math.abs(y) > H / 2 - 0.3;
      return { center: [x, y, m.backZ / 2] as const, half: [hx + (acrossTopOrBottom ? 0 : 0.12), hy + (acrossTopOrBottom ? 0.12 : 0), -m.backZ] as const };
    }),
    // The bar rises from the back by a long, gentle flank: nothing stands on the back to shade it, only the cameras on the bar.
    occluders: {
      rounds: [...m.lenses.map(([x, y]) => ({ center: [x, y] as const, radius: Math.max(...m.lensRadial.map(([r]) => r)) })), { center: m.flash.center, radius: m.flash.radius }],
    },
  };
}
