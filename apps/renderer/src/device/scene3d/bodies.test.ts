import { describe, expect, it } from "vitest";
import { BODY_NAMES, bodyIdFor, buildBody, NOMINAL_ASPECT, type BodyId } from "./bodies";
import { prism, rayed } from "./loft";
import { brandMark } from "./parts";
import { DEFAULT_FINISH, FINISHES, FINISH_CHOICES, finishFor } from "./studio";
import { TABLET } from "./measures";

const IDS: BodyId[] = ["pro", "proMax", "duo", "tablet"];

describe("which body a simulator gets", () => {
  it("the one that folds, a tablet, the large telephone, and the telephone for everything else", () => {
    expect(bodyIdFor({ name: "iPhone 18 Pro" })).toBe("pro");
    expect(bodyIdFor({ name: "iPhone 18 Pro Max" })).toBe("proMax");
    expect(bodyIdFor({ name: "iPhone 17 Pro Max", model: "iPhone18,2" })).toBe("proMax");
    expect(bodyIdFor({ name: "iPhone 16 Plus" })).toBe("proMax");
    expect(bodyIdFor({ name: "iPhone Duo" })).toBe("duo");
    expect(bodyIdFor({ name: "iPhone Fold" })).toBe("duo");
    expect(bodyIdFor({ name: "iPad Pro 13-inch (M5)" })).toBe("tablet");
    expect(bodyIdFor({ name: "iPad mini (A17 Pro)" })).toBe("tablet");
    expect(bodyIdFor({ name: "La mia tavoletta", model: "iPad16,6" })).toBe("tablet");
    // The nearest for the others.
    for (const name of ["iPhone 17", "iPhone Air", "iPhone 17e", "iPhone SE (3rd generation)", "Simulatore", ""]) expect(bodyIdFor({ name })).toBe("pro");
    expect(bodyIdFor(null)).toBe("pro");
  });

  it("is named for the person in Italian, with no maker's name", () => {
    expect(BODY_NAMES).toEqual({ pro: "Telefono Pro", proMax: "Telefono Pro Max", duo: "Telefono Duo", tablet: "Tablet 13 con tastiera" });
    for (const name of Object.values(BODY_NAMES)) expect(name).not.toMatch(/apple|iphone|ipad|magic/i);
  });
});

describe("the bodies, as numbers", () => {
  for (const id of IDS) {
    it(`${id}: every mesh is whole (no hole in its numbers, unit normals, triangles that exist)`, () => {
      const body = buildBody(id);
      expect(body.parts.length).toBeGreaterThan(5);
      for (const part of body.parts) {
        const { positions, normals, tangents, uvs, indices } = part.mesh;
        const count = positions.length / 3;
        expect(count).toBeGreaterThan(2);
        expect(normals.length).toBe(count * 3);
        expect(tangents.length).toBe(count * 4);
        expect(uvs.length).toBe(count * 2);
        expect(indices.length % 3).toBe(0);
        for (const value of positions) expect(Number.isFinite(value)).toBe(true);
        for (let i = 0; i < indices.length; i++) expect(indices[i]!).toBeLessThan(count);
        let crooked = 0;
        for (let i = 0; i < normals.length; i += 3) if (Math.abs(Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!) - 1) > 1e-3) crooked++;
        // The tip of a dome or a cap's fan may be a point without a direction; nothing else.
        expect(crooked / count).toBeLessThan(0.02);
      }
    });
  }

  it("a slab's band faces outwards all round (a loft from the front to the back)", () => {
    const body = buildBody("pro");
    const frame = body.parts.find((part) => part.material === "frame" && part.piece === "body")!;
    const { positions, normals } = frame.mesh;
    let outwards = 0,
      sideways = 0;
    for (let i = 0; i < positions.length; i += 3) {
      // Only where the band looks sideways: the middle of its long sides.
      if (Math.abs(positions[i + 1]!) > 3 || Math.abs(normals[i]!) < 0.9) continue;
      sideways++;
      if (Math.sign(normals[i]!) === Math.sign(positions[i]!)) outwards++;
    }
    expect(sideways).toBeGreaterThan(20);
    expect(outwards).toBe(sideways);
  });

  it("each screen's panel is the display it says, and its mesh carries the panel's own coordinates", () => {
    for (const id of IDS) {
      const body = buildBody(id);
      for (const display of body.displays) {
        const panels = body.panels.filter((panel) => panel.display === display.id);
        expect(panels.length).toBe(display.id === "inner" ? 2 : 1);
        const width = panels.reduce((sum, panel) => sum + Math.hypot(...panel.u), 0);
        expect(width).toBeCloseTo(display.width, 6);
        for (const panel of panels) expect(Math.hypot(...panel.v)).toBeCloseTo(display.height, 6);
        // Together they cover the display's width once.
        expect(panels.map((panel) => panel.range).sort((a, b) => a[0] - b[0]).flat()).toEqual(panels.length === 2 ? [0, 0.5, 0.5, 1] : [0, 1]);
        const meshes = body.parts.filter((part) => part.display === display.id);
        expect(meshes.length).toBe(panels.length);
        for (const part of meshes) {
          const panel = panels.find((p) => p.piece === part.piece && part.mesh.uvs[0]! >= p.range[0] - 1e-6 && part.mesh.uvs[0]! <= p.range[1] + 1e-6)!;
          expect(panel).toBeDefined();
          // A vertex's uv is where it is on the panel: origin + u·a + v·b gives its position back.
          const { positions, uvs } = part.mesh;
          for (let k = 0; k < uvs.length / 2; k += 7) {
            const a = (uvs[k * 2]! - panel.range[0]) / (panel.range[1] - panel.range[0]),
              b = uvs[k * 2 + 1]!;
            for (let axis = 0; axis < 3; axis++) expect(panel.origin[axis]! + panel.u[axis]! * a + panel.v[axis]! * b).toBeCloseTo(positions[k * 3 + axis]!, 4);
          }
        }
      }
    }
  });

  it("a slab is cut to the picture it shows; the Duo's displays are what they are", () => {
    expect(buildBody("pro").displays[0]!.height / buildBody("pro").displays[0]!.width).toBeCloseTo(NOMINAL_ASPECT.pro, 9);
    const short = buildBody("pro", 16 / 9);
    expect(short.displays[0]!.height / short.displays[0]!.width).toBeCloseTo(16 / 9, 9);
    expect(short.size[1]).toBeLessThan(buildBody("pro").size[1]);
    // The island is the tall screens': a 16:9 one has none.
    expect(short.parts.some((part) => part.material === "island")).toBe(false);
    expect(buildBody("pro").parts.some((part) => part.material === "island")).toBe(true);
    expect(buildBody("duo", 3).displays).toEqual(buildBody("duo").displays);
    // Nothing absurd is built for a picture that is not a screen's.
    expect(buildBody("tablet", 40).displays[0]!.height / buildBody("tablet", 40).displays[0]!.width).toBeLessThanOrEqual(2.6);
  });

  it("the Duo's inner display stands a quarter turn from its cover, and its halves meet on the fold's axis", () => {
    const body = buildBody("duo");
    expect(body.displays.find((d) => d.id === "inner")!.upright).toBe("landscape_left");
    expect(body.displays.find((d) => d.id === "cover")!.upright).toBe("portrait");
    const [left, right] = body.panels.filter((panel) => panel.display === "inner");
    expect(left!.piece).toBe("left");
    expect(right!.piece).toBe("right");
    expect(left!.origin[0] + left!.u[0]).toBeCloseTo(0, 9);
    expect(right!.origin[0]).toBeCloseTo(0, 9);
    expect(body.hinge).toBeDefined();
    // The hinge's own metal is on each half's hinge edge (shut, the channel down the spine): no piece of its own.
    expect(body.parts.filter((part) => part.material === "hinge").map((part) => part.piece).sort()).toEqual(["left", "right"]);
  });

  it("the tablet stands on a keyboard of its own piece, leaning back", () => {
    const body = buildBody("tablet");
    expect(body.dock!.recline).toBeGreaterThan(0.3);
    expect(body.parts.filter((part) => part.piece === "keyboard").map((part) => part.material).sort()).toEqual(expect.arrayContaining(["deck", "keycap", "trackpad", "cover"]));
  });
});

describe("a face with a window in it", () => {
  const square = (half: number, x = 0, y = 0) => new Float32Array([x + half, y - half, x + half, y + half, x - half, y + half, x - half, y - half]);

  it("loops read at the same directions from a point inside them: the same count, each point on its own loop, the corners kept", () => {
    const outer = square(4),
      inner = square(0.5, 2, 2);
    const [a, b] = rayed([outer, inner], 2, 2);
    expect(a!.length).toBe(b!.length);
    // Four corners each; two of the outer ones lie behind two of the inner ones, so six directions in all.
    expect(a!.length / 2).toBe(6);
    for (let i = 0; i < a!.length / 2; i++) {
      const ax = a![i * 2]!,
        ay = a![i * 2 + 1]!,
        bx = b![i * 2]!,
        by = b![i * 2 + 1]!;
      // On the outer square, and on the inner one.
      expect(Math.max(Math.abs(ax), Math.abs(ay))).toBeCloseTo(4, 5);
      expect(Math.max(Math.abs(bx - 2), Math.abs(by - 2))).toBeCloseTo(0.5, 5);
      // The same direction from the point, the inner one nearer.
      expect(Math.atan2(ay - 2, ax - 2)).toBeCloseTo(Math.atan2(by - 2, bx - 2), 5);
      expect(Math.hypot(ax - 2, ay - 2)).toBeGreaterThan(Math.hypot(bx - 2, by - 2));
    }
    const has = (loop: Float32Array, x: number, y: number) => Array.from({ length: loop.length / 2 }, (_, i) => Math.hypot(loop[i * 2]! - x, loop[i * 2 + 1]! - y)).some((d) => d < 1e-5);
    for (const [x, y] of [[4, 4], [-4, 4], [-4, -4], [4, -4]] as const) expect(has(a!, x, y)).toBe(true);
    for (const [x, y] of [[2.5, 2.5], [1.5, 2.5], [1.5, 1.5], [2.5, 1.5]] as const) expect(has(b!, x, y)).toBe(true);
  });

  it("the keyboard's plate does not cover the tablet's camera: nothing of its cover lies over the window's middle", () => {
    const body = buildBody("tablet");
    const window = TABLET.keyboard.window;
    const camera = TABLET.plateau.top;
    // The window holds the camera's plateau whole.
    expect(window.width).toBeGreaterThan(camera.width);
    expect(window.height).toBeGreaterThan(camera.height);
    expect(Math.hypot(window.center[0] - camera.center[0], window.center[1] - camera.center[1])).toBeLessThan(0.001);
    // The plate's outside face, brought back from the keyboard's space to the tablet's own x/y (the dock's pose undone,
    // see `pose` in tablet.ts): no triangle of it holds the window's middle, and one does a window's width away.
    const cover = body.parts.filter((part) => part.piece === "keyboard" && part.material === "cover");
    expect(cover.length).toBeGreaterThan(0);
    const dock = body.dock!;
    const cos = Math.cos(dock.recline),
      sin = Math.sin(dock.recline);
    const toTablet = (x: number, y: number, z: number) => {
      const px = x - dock.center[0],
        py = y - dock.center[1],
        pz = z - dock.center[2];
      return [(py * cos - pz * sin) / TABLET.unit, -px / TABLET.unit, (py * sin + pz * cos) / TABLET.unit] as const;
    };
    const holds = (t: readonly (readonly [number, number, number])[], x: number, y: number) => {
      const side = (a: readonly number[], b: readonly number[]) => (b[0]! - a[0]!) * (y - a[1]!) - (b[1]! - a[1]!) * (x - a[0]!);
      const d = [side(t[0]!, t[1]!), side(t[1]!, t[2]!), side(t[2]!, t[0]!)];
      return d.every((v) => v >= 0) || d.every((v) => v <= 0);
    };
    let overWindow = 0,
      beside = 0;
    for (const part of cover) {
      const { positions, indices } = part.mesh;
      for (let i = 0; i < indices.length; i += 3) {
        const corners = [0, 1, 2].map((k) => {
          const at = indices[i + k]! * 3;
          return toTablet(positions[at]!, positions[at + 1]!, positions[at + 2]!);
        });
        // Only the plate's outside face (its back), not its walls, the window's edge or the arm.
        if (corners.some((corner) => Math.abs(corner[2] - TABLET.keyboard.plate.z[0]) > 0.0005)) continue;
        if (holds(corners, window.center[0], window.center[1])) overWindow++;
        if (holds(corners, window.center[0] - window.width, window.center[1] - window.width)) beside++;
      }
    }
    expect(overWindow).toBe(0);
    expect(beside).toBeGreaterThan(0);
  });
});

describe("what a body tells its materials", () => {
  it("every body names its strips that are not metal, inside its own box, and what stands on its back", () => {
    for (const id of IDS) {
      const body = buildBody(id);
      const half = [(id === "duo" ? body.size[0] : body.size[0]) / 2, body.size[1] / 2];
      expect(body.seams!.length).toBeGreaterThan(0);
      // No more than the materials read.
      expect(body.seams!.length).toBeLessThanOrEqual(14);
      for (const seam of body.seams!) {
        expect(seam.half.every((value) => value > 0 && Number.isFinite(value))).toBe(true);
        expect(Math.abs(seam.center[0])).toBeLessThanOrEqual(half[0]! + 0.01);
        expect(Math.abs(seam.center[1])).toBeLessThanOrEqual(half[1]! + 0.01);
      }
      expect(body.occluders!.rounds.length).toBeGreaterThan(0);
      expect(body.occluders!.rounds.length).toBeLessThanOrEqual(6);
      for (const round of body.occluders!.rounds) expect(round.radius).toBeGreaterThan(0);
    }
  });

  it("a telephone's antenna lines cross the band on both sides, near the top and near the bottom, and nowhere else", () => {
    const body = buildBody("pro");
    const onSides = body.seams!.filter((seam) => Math.abs(seam.center[0]) > body.size[0] / 2 - 0.01);
    expect(onSides).toHaveLength(4);
    expect(onSides.filter((seam) => seam.center[0] < 0)).toHaveLength(2);
    expect(onSides.filter((seam) => seam.center[1] > 0)).toHaveLength(2);
    // A line is a millimetre and a half along the band, never a stripe of it.
    for (const seam of onSides) expect(seam.half[1] * 2).toBeLessThan(0.25);
    expect(body.seams).toHaveLength(4);
  });

  it("the folding telephone's twelve lines are six on each half", () => {
    const seams = buildBody("duo").seams!;
    expect(seams).toHaveLength(12);
    expect(seams.filter((seam) => seam.center[0] < 0)).toHaveLength(6);
  });
});

describe("the finishes", () => {
  it("five are offered, Ossidiana (ours, the darkest) first and the one a body opens with; each is whole", () => {
    expect(FINISH_CHOICES.map((choice) => choice.name)).toEqual(["Ossidiana", "Titanio scuro", "Titanio naturale", "Sabbia", "Argento"]);
    expect(DEFAULT_FINISH).toBe("ossidiana");
    expect(finishFor()).toBe(FINISHES.ossidiana);
    expect(finishFor(undefined, null)).toBe(FINISHES.ossidiana);
    // Its flat is the darkest of all, its rounds stand out of it the most.
    for (const finish of Object.values(FINISHES)) expect(FINISHES.ossidiana.body).toBeLessThanOrEqual(finish.body);
    expect(FINISHES.ossidiana.core).toBe(Math.min(...Object.values(FINISHES).map((finish) => finish.core)));
    for (const finish of Object.values(FINISHES)) {
      for (const colour of [finish.metal, finish.body, finish.back, finish.deck, finish.cover]) expect(colour).toBeGreaterThanOrEqual(0);
      // The rounds are the polished part of a brushed band, never rougher than its flat.
      expect(finish.edge).toBeLessThanOrEqual(finish.polish + finish.brushing);
      expect(finish.core).toBeGreaterThanOrEqual(0.5);
      expect(finish.core).toBeLessThanOrEqual(1);
      expect(finish.gain).toBeGreaterThan(0);
    }
  });

  it("in a light room every finish gives back less of it, its etched back the least, and keeps everything else", () => {
    const dark = { ground: [0.09, 0.09, 0.1] as const, accent: [0.4, 0.5, 1] as const };
    const light = { ground: [0.95, 0.95, 0.96] as const, accent: [0.2, 0.4, 0.9] as const };
    for (const { id } of FINISH_CHOICES) {
      const inDark = finishFor(dark, id),
        inLight = finishFor(light, id);
      expect(inDark).toBe(FINISHES[id]);
      expect(inLight.gain).toBeLessThan(inDark.gain);
      expect(inLight.room).toBeLessThan(inDark.room);
      expect({ ...inLight, gain: 0, room: 0 }).toEqual({ ...inDark, gain: 0, room: 0 });
    }
  });
});

describe("a prism of a measured section", () => {
  const area = (mesh: { positions: Float32Array; indices: Uint32Array; normals: Float32Array }, facing: number) => {
    let sum = 0;
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const [a, b, c] = [mesh.indices[i]!, mesh.indices[i + 1]!, mesh.indices[i + 2]!];
      if (Math.abs(mesh.normals[a * 3 + 2]! - facing) > 1e-6) continue;
      const ax = mesh.positions[a * 3]!,
        ay = mesh.positions[a * 3 + 1]!;
      sum += Math.abs((mesh.positions[b * 3]! - ax) * (mesh.positions[c * 3 + 1]! - ay) - (mesh.positions[b * 3 + 1]! - ay) * (mesh.positions[c * 3]! - ax)) / 2;
    }
    return sum;
  };

  it("an outline that bends inwards, given either way round and with a point twice: both ends hold its whole area and nothing more", () => {
    // An L: a 2 by 2 square without its upper right quarter.
    const ell = [0, 0, 2, 0, 2, 1, 1, 1, 1, 2, 0, 2];
    const twice = [0, 0, 2, 0, 2, 0, 2, 1, 1, 1, 1, 2, 0, 2];
    const backwards = [0, 2, 1, 2, 1, 1, 2, 1, 2, 0, 0, 0];
    for (const outline of [ell, twice, backwards]) {
      const mesh = prism(new Float32Array(outline), 0.5, -0.5);
      expect(area(mesh, 1)).toBeCloseTo(3, 5);
      expect(area(mesh, -1)).toBeCloseTo(3, 5);
      for (let i = 0; i < mesh.normals.length; i += 3) expect(Math.hypot(mesh.normals[i]!, mesh.normals[i + 1]!, mesh.normals[i + 2]!)).toBeCloseTo(1, 5);
      for (const index of mesh.indices) expect(index).toBeLessThan(mesh.positions.length / 3);
    }
  });

  it("the keyboard's hinge is built of them: its housing, neck and pin in the deck's metal, the cover's bend and arm in the cover's", () => {
    const hinge = TABLET.keyboard.hinge;
    expect(hinge.outboard.length).toBeGreaterThan(20);
    expect(hinge.middle.length).toBeGreaterThan(20);
    expect(hinge.shoulder).toBeGreaterThan(0);
    expect(hinge.shoulder).toBeLessThan(hinge.y[1]);
    expect(hinge.arm.section.length).toBeGreaterThan(8);
    // The arm's section stops where the flat plate begins: nothing of it lies behind the tablet.
    expect(Math.max(...hinge.arm.section.map(([x]) => x))).toBeLessThanOrEqual(-0.26);
  });
});

describe("Cadrega's mark on the back", () => {
  const area = (loop: Float32Array) => {
    let sum = 0;
    for (let i = 0; i < loop.length / 2; i++) {
      const j = (i + 1) % (loop.length / 2);
      sum += loop[i * 2]! * loop[j * 2 + 1]! - loop[j * 2]! * loop[i * 2 + 1]!;
    }
    return Math.abs(sum) / 2;
  };
  it("is the sidebar's «▙▚»: an L of three quadrants and two quadrants touching at a corner, in two cells of 0.6 by 1.02", () => {
    const loops = brandMark(0, 0, 1.02, false);
    expect(loops).toHaveLength(3);
    const quadrant = 0.3 * 0.51;
    expect(area(loops[0]!)).toBeCloseTo(3 * quadrant, 6);
    expect(area(loops[1]!)).toBeCloseTo(quadrant, 6);
    expect(area(loops[2]!)).toBeCloseTo(quadrant, 6);
    const xs = loops.flatMap((loop) => Array.from({ length: loop.length / 2 }, (_, i) => loop[i * 2]!));
    const ys = loops.flatMap((loop) => Array.from({ length: loop.length / 2 }, (_, i) => loop[i * 2 + 1]!));
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(1.2, 6);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(1.02, 6);
    // Read from behind it is the mirror image: the L on the right.
    const behind = brandMark(0, 0, 1.02, true);
    expect(Math.min(...Array.from({ length: behind[0]!.length / 2 }, (_, i) => behind[0]![i * 2]!))).toBeCloseTo(0, 6);
  });

  it("every body carries it on its back, where the reference has its logo, in the mark's own materials", () => {
    for (const id of IDS) {
      // (The tablet's keyboard carries one more on its cover, in the keyboard's own space: not looked at here.)
      const marks = buildBody(id).parts.filter((part) => (part.material === "mark" || part.material === "markSoft") && part.piece !== "keyboard");
      expect(marks.length).toBeGreaterThan(0);
      for (const part of marks) {
        const { normals } = part.mesh;
        // Its face looks out of the back.
        let outward = 0;
        for (let i = 2; i < normals.length; i += 3) if (normals[i]! < -0.9) outward++;
        expect(outward).toBeGreaterThan(0);
      }
    }
  });
});
