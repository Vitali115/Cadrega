import type { DisplayId, MaterialKey, Part, PieceId } from "./bodies";
import { circle, face, loft, merge, type MeshData, type Outline, type Ring, prism } from "./loft";

/** What every body's builder shares: a screen's face with the panel's own coordinates, and parts of one material as one mesh. */

export function screenPart(piece: PieceId, display: DisplayId, outline: Outline, z: number, box: { x0: number; y1: number; width: number; height: number }, facing: 1 | -1, range: readonly [number, number] = [0, 1], inset = 0): Part {
  // One flat face; its uvs become the panel's own, from its top-left corner.
  const mesh = face(outline, z, facing, inset);
  const uvs = new Float32Array(mesh.uvs.length);
  for (let i = 0; i < uvs.length; i += 2) {
    const px = (mesh.uvs[i]! - box.x0) / box.width;
    // Seen from behind (the Duo's cover), left and right swap.
    const across = facing > 0 ? px : 1 - px;
    uvs[i] = range[0] + across * (range[1] - range[0]);
    uvs[i + 1] = (box.y1 - mesh.uvs[i + 1]!) / box.height;
  }
  return { piece, material: "screen", display, mesh: { ...mesh, uvs } };
}


/** One mesh per piece and material (screens stay apart: each is its own surface). */
/**
 * Cadrega's mark «▙▚» as the sidebar draws it (ui-monospace, line-height 1): two cells of 0.6 by 1.02 em, each a two by
 * two grid of quadrants — the first with three of them in an L, the second with two that touch at a corner. Measured
 * from the sidebar's own font. Here as closed outlines in x/y, centred on (cx, cy), `height` tall; `mirrored` reads it
 * from behind (a mark on a back is seen from -z, where +x is on the left).
 */
export function brandMark(cx: number, cy: number, height: number, mirrored: boolean): Float32Array[] {
  const s = height / 1.02;
  const side = mirrored ? -1 : 1;
  const at = (u: number, v: number): [number, number] => [cx + side * (u - 0.6) * s, cy + (0.51 - v) * s];
  const loop = (points: readonly (readonly [number, number])[]) => {
    const out = new Float32Array(points.length * 2);
    points.forEach(([u, v], i) => out.set(at(u, v), i * 2));
    return out;
  };
  return [
    // ▙: the left column and the bottom row.
    loop([[0, 0], [0.3, 0], [0.3, 0.51], [0.6, 0.51], [0.6, 1.02], [0, 1.02]]),
    // ▚: the top-left and the bottom-right quadrants.
    loop([[0.6, 0], [0.9, 0], [0.9, 0.51], [0.6, 0.51]]),
    loop([[0.9, 0.51], [1.2, 0.51], [1.2, 1.02], [0.9, 1.02]]),
  ];
}

/**
 * The mark on a back that looks towards -z, where the reference has its logo: as tall as eight tenths of the logo's box,
 * its face a hair outside the back, its walls going in by the logo's own depth under the glass.
 */
export function markOnBack(logo: { readonly center: readonly [number, number]; readonly width: number; readonly height: number; readonly depth: number }, backZ: number, hair: number): MeshData {
  const height = logo.height * 0.8;
  return merge(brandMark(logo.center[0], logo.center[1], height, true).map((loop) => prism(loop, backZ - 2 * hair, backZ + Math.max(logo.depth, 4 * hair))));
}

export function mergeParts(parts: readonly Part[]): Part[] {
  const out: Part[] = [];
  const groups = new Map<string, Part[]>();
  for (const part of parts) {
    if (part.display) {
      out.push(part);
      continue;
    }
    const key = `${part.piece}:${part.material}`;
    const group = groups.get(key);
    if (group) group.push(part);
    else groups.set(key, [part]);
  }
  for (const group of groups.values()) out.push({ piece: group[0]!.piece, material: group[0]!.material, mesh: merge(group.map((p) => p.mesh)) });
  return out;
}

/**
 * A rear camera on its plateau, looking towards -z: the ring from the plateau to its lip by its
 * measured meridian ([radius, z] from its foot to its axis), the dark ring inside the lip, the glass
 * over everything, and under the glass (which is ours to imagine) the barrel going in by steps, the
 * coated element and the dark of its aperture.
 */
export function camera(add: (material: MaterialKey, mesh: MeshData) => void, x: number, y: number, radial: readonly (readonly [number, number])[], footZ: number) {
  const rim = Math.max(...radial.map(([r]) => r));
  const glassAt = radial.findIndex(([r]) => r === 0);
  const glassZ = radial[glassAt]![1],
    glassRadius = radial[glassAt - 1]![0];
  // The lip turns down into the inner ring where the radius steps in.
  const step = radial.findIndex(([r], k) => k > 2 && r < rim * 0.9);
  const axis = circle(rim, 64, x, y);
  const rise = footZ - glassZ;
  add("lensRing", loft(axis, [{ inset: rim - radial[0]![0], z: radial[0]![1] + rise * 0.12, crease: true }, ...radial.slice(0, step + 1).map(([r, z]) => ({ inset: rim - r, z }))]));
  add("lensBaffle", loft(axis, radial.slice(step, glassAt).map(([r, z]) => ({ inset: rim - r, z }))));
  add("lensGlass", face(circle(glassRadius, 56, x, y), glassZ, -1));
  const barrel = glassRadius * 0.93;
  const element = glassRadius * 0.46;
  const deep = glassZ + rise * 1.05;
  const top = glassZ + rise * 0.28;
  const steps: Ring[] = [{ inset: rim - barrel, z: glassZ + rise * 0.025, crease: true }, { inset: rim - barrel, z: top, crease: true }];
  for (let k = 0; k < 5; k++) {
    const r0 = barrel - ((barrel - element) * k) / 5,
      r1 = barrel - ((barrel - element) * (k + 1)) / 5;
    const z0 = top + ((deep - top) * k) / 5,
      z1 = top + ((deep - top) * (k + 1)) / 5;
    steps.push({ inset: rim - (r0 + (r1 - r0) * 0.7), z: z0, crease: true }, { inset: rim - r1, z: z1, crease: true });
  }
  add("lensBaffle", loft(axis, steps));
  const dome: Ring[] = [];
  for (let k = 0; k <= 7; k++) {
    const a = (k / 7) * (Math.PI / 2);
    dome.push({ inset: element * (1 - Math.cos(a)) * 0.999, z: deep - Math.sin(a) * element * 0.28 });
  }
  add("lensElement", loft(circle(element, 40, x, y), dome));
  add("hole", face(circle(element * 0.34, 28, x, y), deep - element * 0.28 - rise * 0.02, -1));
}
