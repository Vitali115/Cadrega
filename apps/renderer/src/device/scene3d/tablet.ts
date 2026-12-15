import type { Body, Legend, MaterialKey, Panel, Part, TabletDock } from "./bodies";
import { circle, cornered, face, faceOf, loft, matrix, merge, prism, rayed, roundedRect, sheet, transformed, type CornerCurve, type MeshData, type Outline, type Ring } from "./loft";
import type { MeasuredOutline, TabletMeasures } from "./measures";
import { camera, markOnBack, mergeParts, screenPart } from "./parts";

/**
 * The tablet and the keyboard it stands on, from their measures. The tablet is a slab like the
 * telephones (silhouette, edge, glass, screen, the small plateau of its camera). The keyboard is
 * its own piece, in its own space: the desk is y = 0, the deck lies on it with its hinge edge at
 * z = 0 and its front edge towards the person, x across; the tablet floats over the hinge,
 * leaning back (`dock`), held by the plate behind it and the arm that stands up from the hinge.
 */

type Points = readonly (readonly [number, number])[];
const zAt = (points: Points, s: number) => {
  let k = 0;
  while (k < points.length - 2 && points[k + 1]![0] < s) k++;
  const [s0, z0] = points[k]!,
    [s1, z1] = points[k + 1]!;
  return z0 + (z1 - z0) * Math.min(1, Math.max(0, (s - s0) / (s1 - s0 || 1)));
};
/** How far the window's edge is eased on the plate's outside. */
const WINDOW_EASE = 0.003;
const SQUARE: CornerCurve = [
  [0, 0.002],
  [0.0006, 0.0006],
  [0.002, 0],
];

/** Where the tablet floats over its keyboard, from the deck's plane as measured in the tablet's own frame. */
export function dockOf(m: TabletMeasures): TabletDock {
  const k = m.keyboard;
  const bottom = k.top - k.thickness;
  const hingeEdge = k.deck.center[1] - k.deck.height / 2;
  return { recline: Math.asin(k.normal[2]), center: [0, -bottom * m.unit, -hingeEdge * m.unit], deckDepth: k.deck.height * m.unit };
}

export function buildTablet(m: TabletMeasures, aspect?: number): Body {
  const parts: Part[] = [];
  const add = (material: MaterialKey, mesh: MeshData) => parts.push({ piece: "body", material, mesh });
  const W = m.width;
  const screenWidth = W - 2 * m.screenInset;
  const nominal = (m.height - 2 * m.screenInset) / screenWidth;
  const H = m.height + ((aspect ?? nominal) - nominal) * screenWidth;
  const lift = (H - m.height) / 2;
  const outline = cornered({ width: W, height: H, corner: m.corner, segments: 24 });
  const rings = (points: Points): Ring[] => points.map(([inset, z]) => ({ inset, z }));
  const HAIR = 0.0001;

  // The body: one piece of metal from under the glass's rim round its flat sides to the flat back.
  const band = rings(m.bandEdge);
  band[band.length - 1] = { inset: band[band.length - 1]!.inset, z: m.backZ };
  const rim = m.glassEdge[m.glassEdge.length - 1]!;
  add("frame", loft(outline, [{ inset: rim[0] - 0.0001, z: band[0]!.z - 0.004, crease: true }, { ...band[0]!, crease: true }, ...band.slice(1)], { capEnd: true }));
  add("frontGlass", loft(outline, [...rings(m.glassEdge), { inset: rim[0], z: band[0]!.z - 0.002, crease: true }]));
  const sw = screenWidth,
    sh = H - 2 * m.screenInset;
  parts.push(screenPart("body", "main", outline, m.screenZ, { x0: -sw / 2, y1: sh / 2, width: sw, height: sh }, 1, [0, 1], m.screenInset));
  // The front camera, in the border of the long side that is the top when it stands on its keyboard.
  add("sensorGlass", face(circle(m.frontCamera.radius, 24, m.frontCamera.center[0], m.frontCamera.center[1]), m.screenZ + HAIR));

  // The camera's plateau on the back, and what stands in it.
  const measured = (o: MeasuredOutline, segments: number) => cornered({ width: o.width, height: o.height, corner: o.corner, segments, centerX: o.center[0], centerY: o.center[1] + lift });
  const foot = measured(m.plateau.foot, 14).at(0),
    top = measured(m.plateau.top, 14).at(0);
  const count = foot.length / 2;
  add(
    "frame",
    sheet(
      m.plateau.flank.points.map(([s]) => {
        const row = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          row[i * 3] = foot[i * 2]! + (top[i * 2]! - foot[i * 2]!) * s;
          row[i * 3 + 1] = foot[i * 2 + 1]! + (top[i * 2 + 1]! - foot[i * 2 + 1]!) * s;
          row[i * 3 + 2] = s >= 1 ? m.plateau.topZ : zAt(m.plateau.flank.points, s);
        }
        return row;
      }),
      { capEnd: true },
    ),
  );
  camera(add, m.lens.center[0], m.lens.center[1] + lift, m.lens.radial, m.plateau.topZ);
  const flat = (material: MaterialKey, round: { center: readonly [number, number]; radius: number }) => add(material, face(circle(round.radius, 32, round.center[0], round.center[1] + lift), m.plateau.topZ - HAIR, -1));
  flat("flash", m.flash);
  for (const sensor of m.sensors) flat("sensorGlass", sensor);
  flat("hole", m.microphone);

  // The buttons: two on the side, one on the top.
  for (const button of m.buttons) {
    const [bx, by, bz] = button.box;
    const wide = bz![1] - bz![0];
    const sideways = button.side === "right";
    const long = sideways ? by![1] - by![0] : bx![1] - bx![0];
    const capsule = roundedRect({ width: wide, height: long, radius: wide / 2, segments: 8 });
    const place = sideways
      ? matrix.compose(matrix.translate(W / 2, (by![0] + by![1]) / 2 + lift, (bz![0] + bz![1]) / 2), matrix.rotateY(Math.PI / 2))
      : matrix.compose(matrix.translate((bx![0] + bx![1]) / 2, H / 2, (bz![0] + bz![1]) / 2), matrix.rotateX(-Math.PI / 2), matrix.rotateZ(Math.PI / 2));
    const r = button.out * 0.4;
    add("frame", transformed(loft(capsule, [{ inset: r, z: button.out }, { inset: r * 0.3, z: button.out - r * 0.3 }, { inset: 0, z: button.out - r }, { inset: 0, z: -0.002 }], { capStart: true }), place));
  }
  // The port in the bottom edge, and the three contacts on the back above it.
  const edge = matrix.compose(matrix.translate(0, -H / 2, m.port.z), matrix.rotateX(Math.PI / 2));
  const mouth = roundedRect({ width: m.port.width, height: m.port.height, radius: m.port.height / 2, segments: 8 });
  add("lensBaffle", transformed(loft(mouth, [{ inset: 0.001, z: -m.port.depth, crease: true }, { inset: 0, z: 0 }]), edge));
  add("hole", transformed(face(mouth, -m.port.depth, 1, 0.001), edge));
  for (const [x, y, radius] of m.pads) add("lensRing", face(circle(radius, 20, x, y - lift), m.backZ - HAIR, -1));
  // Cadrega's mark where the reference has its logo, flush with the metal.
  add("mark", markOnBack(m.logo, m.backZ, HAIR));

  const U = m.unit;
  const scaled = mergeParts(parts).map((part) => ({ ...part, mesh: transformed(part.mesh, matrix.scale(U, U, U)) }));
  const panels: Panel[] = [{ display: "main", piece: "body", origin: [(-sw / 2) * U, (sh / 2) * U, m.screenZ * U], u: [sw * U, 0, 0], v: [0, -sh * U, 0], range: [0, 1] }];
  const dock = dockOf(m);
  return {
    id: "tablet",
    parts: [...scaled, ...keyboard(m, dock)],
    legends: legends(m),
    panels,
    displays: [{ id: "main", width: sw * U, height: sh * U, upright: "portrait" }],
    size: [W * U, H * U, (m.screenZ - m.backZ) * U],
    dock,
    // The antennas' window: the top of the edge, from the measured line up.
    seams: [{ center: [0, ((m.antennaY + lift + H / 2) / 2) * U, ((m.screenZ + m.backZ) / 2) * U], half: [W * U, ((H / 2 - m.antennaY - lift) / 2) * U, (m.screenZ - m.backZ) * U] }],
    occluders: {
      foot: { center: [m.plateau.foot.center[0] * U, (m.plateau.foot.center[1] + lift) * U], half: [(m.plateau.foot.width / 2) * U, (m.plateau.foot.height / 2) * U], radius: m.plateau.foot.corner[0]![1] * U },
      rounds: [{ center: [m.lens.center[0] * U, (m.lens.center[1] + lift) * U], radius: Math.max(...m.lens.radial.map(([r]) => r)) * U }],
    },
  };
}

/**
 * What the keys say, row by row from the hinge, each row from the person's left: letters and the
 * signs every keyboard has. A row's keys are measured from its other end, so they are read backwards.
 */
const ROWS: readonly (readonly string[])[] = [
  ["esc", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "\u25CF"],
  ["`", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "\u232B"],
  ["\u21E5", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\"],
  ["\u21EA", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'", "\u23CE"],
  ["\u21E7", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/", "\u21E7"],
  ["fn", "\u2303", "\u2325", "\u2318", "", "\u2318", "\u2325", "\u2190", "\u2191", "\u2193", "\u2192"],
];

function legends(m: TabletMeasures): Legend[] {
  const k = m.keyboard;
  const hingeEdge = k.deck.center[1] - k.deck.height / 2;
  const out: Legend[] = [];
  k.rows.forEach((row, r) => {
    // From the person's left: the keys by where they are across, the two half keys of the arrows the upper one first.
    const order = row.u.map((_, i) => i).sort((a, b) => row.u[b]! - row.u[a]! || row.v[a]! - row.v[b]!);
    order.forEach((i, at) => {
      const text = ROWS[r]?.[at];
      if (text) out.push({ text, x: -row.u[i]! * m.unit, z: (row.v[i]! - hingeEdge) * m.unit, size: row.depths[i]! * m.unit });
    });
  });
  return out;
}

/** The keyboard's parts, in the keyboard's own space, in centimetres. */
function keyboard(m: TabletMeasures, dock: TabletDock): Part[] {
  const k = m.keyboard;
  const U = m.unit;
  const parts: Part[] = [];
  const add = (material: MaterialKey, mesh: MeshData) => parts.push({ piece: "keyboard", material, mesh });
  const bottom = k.top - k.thickness;
  const hingeEdge = k.deck.center[1] - k.deck.height / 2;
  /** A shape of the deck's plane, drawn lying in x/y with +z up: across is x, the way to the person is -y. */
  const lying = (o: MeasuredOutline, segments = 12): Outline => cornered({ width: o.width, height: o.height, corner: o.corner, segments, centerX: -o.center[0], centerY: -(o.center[1] - hingeEdge) });
  /** Turned flat onto the desk and brought to centimetres: the shape's +z becomes up. */
  const laid = (mesh: MeshData) => transformed(mesh, matrix.compose(matrix.scale(U, U, U), matrix.rotateX(-Math.PI / 2)));
  const up = (h: number) => h - bottom;
  const deck = lying(k.deck, 16);
  const top = up(k.top);
  // The deck's edge from its top face round to its underside, and its underside.
  const edgeRings = k.deckEdge.slice(1).map(([inset, h]) => ({ inset, z: up(h) }));
  add("deck", laid(loft(deck, [{ ...edgeRings[0]!, crease: false }, ...edgeRings.slice(1)], { capEnd: true })));
  // Its top face, with the well of the keys let into it.
  const rimLoop = deck.at(k.deckEdge[1]![0]),
    lip = lying(k.wellLip, 16).at(0),
    floor = lying(k.wellFloor, 16).at(0);
  const lifted = (loop: Float32Array, z: number) => {
    const row = new Float32Array((loop.length / 2) * 3);
    for (let i = 0; i < loop.length / 2; i++) row.set([loop[i * 2]!, loop[i * 2 + 1]!, z], i * 3);
    return row;
  };
  const wellZ = up(k.wellHeight);
  add("deck", laid(sheet([lifted(lip, top), lifted(rimLoop, top)])));
  add("hole", laid(sheet([lifted(floor, wellZ), lifted(lip, top)])));
  add("hole", laid(faceOf(floor, wellZ, 1)));
  // The keys, each standing in the well by its own profile.
  const keys: MeshData[] = [];
  for (const row of k.rows) {
    row.u.forEach((u, i) => {
      const wide = row.widths[i]!,
        deep = row.depths[i]!;
      const key = roundedRect({ width: wide, height: deep, radius: row.radius, segments: 5, centerX: -u, centerY: -(row.v[i]! - hingeEdge) });
      // From the middle of its top (dished on the letters' rows) out to its rim and down its side: [inset, height above the well's own floor].
      const reach = Math.min(wide, deep) / 2 - 0.003;
      const profile = [...row.profile].reverse().map(([inset, height]) => ({ inset: Math.min(inset, reach), z: up(k.wellHeight) - 0.0036 + height }));
      keys.push(loft(key, profile, { capStart: true }));
    });
  }
  add("keycap", laid(merge(keys)));
  // The trackpad: glass, flush.
  add("trackpad", laid(face(lying(k.trackpad, 10), top + 0.0002)));

  // What is measured in the tablet's own frame (the hinge, the plate behind the tablet, the arm) is brought here by the tablet's pose.
  const pose = matrix.compose(matrix.translate(dock.center[0], dock.center[1], dock.center[2]), matrix.rotateX(-dock.recline), matrix.rotateZ(Math.PI / 2), matrix.scale(U, U, U));
  const fromTablet = (mesh: MeshData) => transformed(mesh, pose);
  // The hinge, from its measured cross-sections (in the tablet's x/z), each drawn out along the tablet's y: the
  // housing outboard of its middle, its middle hollowed round the pin, the pin, and the neck to the deck.
  const drawn = (section: readonly (readonly [number, number])[], y0: number, y1: number) => {
    const loop = new Float32Array(section.length * 2);
    section.forEach(([x, z], at) => loop.set([x, z], at * 2));
    // A section's x/z are the prism's x/y; turned about x, the prism's depth runs along the tablet's -y.
    return fromTablet(transformed(prism(loop, -y0, -y1), matrix.rotateX(Math.PI / 2)));
  };
  const h = k.hinge;
  add("deck", drawn(h.outboard, h.y[0], -h.shoulder));
  add("deck", drawn(h.middle, -h.shoulder, h.shoulder));
  add("deck", drawn(h.outboard, h.shoulder, h.y[1]));
  add("deck", drawn(h.neck.section, h.neck.y[0], h.neck.y[1]));
  {
    const around = circle(h.pin.radius, 20, h.pin.point[0], h.pin.point[1]).at(0);
    add("deck", drawn(Array.from({ length: around.length / 2 }, (_, at) => [around[at * 2]!, around[at * 2 + 1]!] as const), h.pin.y[0], h.pin.y[1]));
  }
  // The plate the tablet holds to: round at its top corners, square where it bends into the arm.
  const held = cornered({ width: k.plate.x[1] - k.plate.x[0], height: k.plate.width, corner: [k.plate.corner, SQUARE, SQUARE, k.plate.corner], segments: 14, centerX: (k.plate.x[0] + k.plate.x[1]) / 2 });
  const [zBack, zFront] = k.plate.z;
  add("cover", fromTablet(loft(held, [{ inset: 0.003, z: zFront }, { inset: 0, z: zFront - 0.003 }, { inset: 0, z: zBack + 0.003 }, { inset: 0.003, z: zBack }])));
  // Its two faces leave a window round the camera: the plate is thicker than the camera stands, which sits a little inside it.
  const window = cornered({ width: k.window.width, height: k.window.height, corner: k.window.corner, segments: 10, centerX: k.window.center[0], centerY: k.window.center[1] });
  const [rim, eased, cut] = rayed([held.at(0.003), window.at(-WINDOW_EASE), window.at(0)], k.window.center[0], k.window.center[1]);
  const level = (loop: Float32Array, z: number) => {
    const out = new Float32Array((loop.length / 2) * 3);
    for (let i = 0; i < loop.length / 2; i++) out.set([loop[i * 2]!, loop[i * 2 + 1]!, z], i * 3);
    return out;
  };
  add("cover", fromTablet(sheet([level(rim!, zBack), level(eased!, zBack)])));
  add("cover", fromTablet(sheet([level(eased!, zBack), level(cut!, zBack + WINDOW_EASE), level(cut!, zFront)])));
  add("cover", fromTablet(sheet([level(cut!, zFront), level(rim!, zFront)])));
  // The mark on the cover too, over the tablet's own: the cover hides the tablet's back when it stands on the keyboard.
  add("markSoft", fromTablet(markOnBack(m.logo, zBack, 0.0004)));
  // The cover's bend and arm, from the plate's foot down into the hinge: their measured section, as wide as the plate.
  add("cover", drawn(h.arm.section, -k.plate.width / 2, k.plate.width / 2));
  return mergeParts(parts);
}
