import { describe, expect, it } from "vitest";
import { toRawPoint, type ScreenConfig } from "../deviceInputProtocol";
import { buildBody, type Body, type BodyId, type Panel, type PieceId } from "./bodies";
import { matrix } from "./loft";
import {
  activeDisplay,
  frameMatrix,
  hitPanel,
  panelToFrame,
  panelToPicture,
  pickPanel,
  pictureMap,
  pictureToPanel,
  transformPoint,
  turnRadians,
  viewRay,
  type Mat4,
  type PlacedPanel,
  type Vec3,
} from "./touch";

/**
 * A pointer over the 3D body must land on the simulator's screen exactly where the person sees it:
 * whatever the body, however it is turned, in portrait and in landscape, on either half of the
 * Duo and across its fold. Each case here puts a known point of a panel into the view through a
 * camera, sends a ray back through that point of the view, and asks where it lands.
 */

// ── a camera and its matrices, made by hand (no three.js) ──────────────────────
function invert(m: Mat4): number[] {
  const a = Array.from({ length: 4 }, (_, r) => [...Array.from({ length: 4 }, (_, c) => m[c * 4 + r]!), ...Array.from({ length: 4 }, (_, c) => (c === r ? 1 : 0))]);
  for (let col = 0; col < 4; col++) {
    let pivot = col;
    for (let r = col + 1; r < 4; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    const d = a[col]![col]!;
    for (let c = 0; c < 8; c++) a[col]![c]! /= d;
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const f = a[r]![col]!;
      for (let c = 0; c < 8; c++) a[r]![c]! -= f * a[col]![c]!;
    }
  }
  const out = new Array<number>(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[c * 4 + r] = a[r]![4 + c]!;
  return out;
}
function perspective(fovDegrees: number, aspect: number, near: number, far: number): number[] {
  const f = 1 / Math.tan((fovDegrees * Math.PI) / 360);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
}
const ASPECT = 0.8;
const projection = perspective(26, ASPECT, 1, 400);
const projectionInverse = invert(projection);
/** A camera on the z axis looking at the origin, as the stage's. */
const cameraWorld = matrix.translate(0, 0, 70);
const cameraView = invert(cameraWorld);
/** A point of the world in the view, 0..1 from its top-left. */
function toView(point: Vec3): { x: number; y: number } {
  const p = transformPoint(projection, transformPoint(cameraView, point));
  return { x: (p[0] + 1) / 2, y: (1 - p[1]) / 2 };
}
const pointOn = (panel: Panel, world: Mat4, a: number, b: number): Vec3 =>
  transformPoint(world, [panel.origin[0] + panel.u[0] * a + panel.v[0] * b, panel.origin[1] + panel.u[1] * a + panel.v[1] * b, panel.origin[2] + panel.u[2] * a + panel.v[2] * b]);
const rayAt = (view: { x: number; y: number }) => viewRay(view.x, view.y, projectionInverse, cameraWorld);
/** The turntable's pose as the stage applies it: tipped (pitch) after turned (yaw), then the picture's turn. */
const pose = (yaw: number, pitch: number, turn: number) => matrix.compose(matrix.rotateX(pitch), matrix.rotateY(yaw), matrix.rotateZ(turnRadians(turn as 0)));
const place = (body: Body, worldOf: (piece: PieceId) => Mat4): PlacedPanel[] => body.panels.map((panel) => ({ panel, world: worldOf(panel.piece) }));

const SCREENS: Record<Exclude<BodyId, "duo">, { width: number; height: number }> = { pro: { width: 1206, height: 2622 }, proMax: { width: 1320, height: 2868 }, tablet: { width: 2064, height: 2752 } };
const POSES: [number, number][] = [
  [0, 0],
  [-0.62, 0.2],
  [0.9, -0.35],
  [0.3, 0.6],
];
const POINTS: [number, number][] = [
  [0.5, 0.5],
  [0.02, 0.03],
  [0.97, 0.04],
  [0.1, 0.95],
  [0.83, 0.61],
];

describe("a ray on a slab's screen", () => {
  for (const id of ["pro", "proMax", "tablet"] as const) {
    for (const orientation of ["portrait", "landscape_left", "landscape_right", "portrait_upside_down"] as const) {
      it(`${id}, ${orientation}: the point under the pointer is the point of the picture, at every pose`, () => {
        const body = buildBody(id);
        const frame = SCREENS[id];
        const screen: ScreenConfig = { ...frame, orientation };
        const map = pictureMap(body.displays[0]!, screen, frame);
        for (const [yaw, pitch] of POSES) {
          const world = pose(yaw, pitch, map.turn);
          const placed = place(body, () => world);
          for (const [x, y] of POINTS) {
            // Where this point of the picture is on the panel, then in the world, then in the view.
            const onPanel = pictureToPanel(map, x, y);
            const hit = pickPanel(rayAt(toView(pointOn(body.panels[0]!, world, onPanel.x, onPanel.y))), placed);
            expect(hit?.inside).toBe(true);
            const back = panelToPicture(map, hit!.x, hit!.y);
            expect(back.x).toBeCloseTo(x, 6);
            expect(back.y).toBeCloseTo(y, 6);
            expect(back.inside).toBe(true);
          }
        }
      });
    }
  }

  it("the picture stands upright for the person: its top-left is at the view's top-left in every orientation", () => {
    const body = buildBody("pro");
    const frame = SCREENS.pro;
    for (const orientation of ["portrait", "landscape_left", "landscape_right", "portrait_upside_down"] as const) {
      const map = pictureMap(body.displays[0]!, { ...frame, orientation }, frame);
      const world = pose(0, 0, map.turn);
      const corner = (x: number, y: number) => {
        const p = pictureToPanel(map, x, y);
        return toView(pointOn(body.panels[0]!, world, p.x, p.y));
      };
      const topLeft = corner(0, 0),
        topRight = corner(1, 0),
        bottomLeft = corner(0, 1);
      expect(topRight.x).toBeGreaterThan(topLeft.x + 0.05);
      expect(Math.abs(topRight.y - topLeft.y)).toBeLessThan(1e-6);
      expect(bottomLeft.y).toBeGreaterThan(topLeft.y + 0.05);
      expect(Math.abs(bottomLeft.x - topLeft.x)).toBeLessThan(1e-6);
    }
  });

  it("the touch sent is the pixel shown: what the screen's texture reads at a point is where the session sends the finger", () => {
    const body = buildBody("pro");
    const cases: { screen: ScreenConfig; frame: { width: number; height: number } }[] = [
      { screen: { width: 1206, height: 2622, orientation: "portrait" }, frame: { width: 1206, height: 2622 } },
      // serve-sim's raw portrait framebuffer of a landscape iOS…
      { screen: { width: 1206, height: 2622, orientation: "landscape_left" }, frame: { width: 1206, height: 2622 } },
      { screen: { width: 1206, height: 2622, orientation: "landscape_right" }, frame: { width: 1206, height: 2622 } },
      // …and frames that come already turned.
      { screen: { width: 2622, height: 1206, orientation: "landscape_left" }, frame: { width: 2622, height: 1206 } },
      { screen: { width: 1206, height: 2622, orientation: "portrait_upside_down" }, frame: { width: 1206, height: 2622 } },
    ];
    for (const { screen, frame } of cases) {
      const map = pictureMap(body.displays[0]!, screen, frame);
      const m = frameMatrix(map);
      for (const [px, py] of POINTS) {
        const shown = panelToPicture(map, px, py);
        // The session's own conversion of a touch on the picture…
        const sent = toRawPoint(shown.x, shown.y, map.rotation);
        // …and what the shader samples there.
        const sampled = { x: m[0]! * px + m[3]! * py + m[6]!, y: m[1]! * px + m[4]! * py + m[7]! };
        expect(sampled.x).toBeCloseTo(sent.x, 9);
        expect(sampled.y).toBeCloseTo(sent.y, 9);
        expect(panelToFrame(map, px, py).x).toBeCloseTo(sent.x, 9);
      }
    }
    // The raw portrait framebuffer lies on the panel as it is: no turn of the texture, only of the body.
    const raw = pictureMap(body.displays[0]!, { width: 1206, height: 2622, orientation: "landscape_left" }, { width: 1206, height: 2622 });
    expect(raw.turn).toBe(90);
    expect(frameMatrix(raw).map((v) => Math.round(v * 1e9) / 1e9)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    // Frames already turned are turned back onto the panel.
    const turned = pictureMap(body.displays[0]!, { width: 2622, height: 1206, orientation: "landscape_left" }, { width: 2622, height: 1206 });
    expect(turned.turn).toBe(90);
    expect(turned.rotation).toBe(0);
    expect(panelToFrame(turned, 0, 1).x).toBeCloseTo(0, 9);
    expect(panelToFrame(turned, 0, 1).y).toBeCloseTo(0, 9);
  });

  it("a slab is cut to its picture: another telephone's shape fills the screen, never stretched or boxed", () => {
    for (const frame of [{ width: 750, height: 1334 }, { width: 1179, height: 2556 }, { width: 1640, height: 2360 }]) {
      const aspect = frame.height / frame.width;
      const body = buildBody(aspect < 1.6 ? "tablet" : "pro", aspect);
      const display = body.displays[0]!;
      expect(display.height / display.width).toBeCloseTo(aspect, 6);
      const map = pictureMap(display, { ...frame, orientation: "portrait" }, frame);
      expect(map.fitX).toBe(1);
      expect(map.fitY).toBe(1);
    }
  });

  it("a screen is touched from its front only, and not by a ray that runs beside it", () => {
    const body = buildBody("pro");
    const behind = place(body, () => pose(Math.PI, 0, 0));
    expect(pickPanel(rayAt({ x: 0.5, y: 0.5 }), behind)).toBeNull();
    const front = place(body, () => pose(0, 0, 0));
    expect(pickPanel(rayAt({ x: 0.5, y: 0.5 }), front)?.inside).toBe(true);
    expect(pickPanel(rayAt({ x: 0.02, y: 0.5 }), front)).toBeNull();
  });

  it("a drag that leaves the screen stays a finger on its edge, along the screen's own plane", () => {
    const body = buildBody("pro");
    const world = pose(-0.5, 0.2, 0);
    const placed = place(body, () => world);
    const held = pickPanel(rayAt(toView(pointOn(body.panels[0]!, world, 0.9, 0.5))), placed)!;
    // Past the right edge, at the same height on the panel.
    const beyond = pickPanel(rayAt(toView(pointOn(body.panels[0]!, world, 1.4, 0.5))), placed, { held });
    expect(beyond).not.toBeNull();
    expect(beyond!.inside).toBe(false);
    expect(beyond!.x).toBe(1);
    expect(beyond!.y).toBeCloseTo(0.5, 6);
    // Above its top-left corner.
    const corner = pickPanel(rayAt(toView(pointOn(body.panels[0]!, world, -0.3, -0.2))), placed, { held })!;
    expect([corner.x, corner.y]).toEqual([0, 0]);
  });
});

describe("a ray on the Duo", () => {
  const body = buildBody("duo");
  /** The halves as the stage folds them: each by half of what is missing to flat, about the fold's axis. */
  const folded = (angle: number, yaw = 0, pitch = 0) => {
    const lean = ((180 - angle) * Math.PI) / 360;
    const root = pose(yaw, pitch, 0);
    return (piece: PieceId) => (piece === "left" ? matrix.multiply(root, matrix.rotateY(lean)) : piece === "right" ? matrix.multiply(root, matrix.rotateY(-lean)) : root);
  };
  const inner = body.panels.filter((panel) => panel.display === "inner");
  const cover = body.panels.find((panel) => panel.display === "cover")!;

  it("flat, half open and nearly shut: either half and both sides of the fold give the inner display's own point", () => {
    for (const angle of [180, 135, 90, 60]) {
      for (const [yaw, pitch] of [[0, 0], [0.25, 0.2], [-0.3, -0.15]] as const) {
        const worldOf = folded(angle, yaw, pitch);
        const placed = place(body, worldOf);
        for (const x of [0.06, 0.25, 0.49, 0.499, 0.501, 0.51, 0.75, 0.94]) {
          for (const y of [0.1, 0.5, 0.9]) {
            const panel = x < 0.5 ? inner[0]! : inner[1]!;
            const a = (x - panel.range[0]) / (panel.range[1] - panel.range[0]);
            const hit = pickPanel(rayAt(toView(pointOn(panel, worldOf(panel.piece), a, y))), placed, { display: "inner" });
            expect(hit?.inside, `angle ${angle} x ${x}`).toBe(true);
            expect(hit!.x).toBeCloseTo(x, 6);
            expect(hit!.y).toBeCloseTo(y, 6);
            expect(placed[hit!.index]!.panel.piece).toBe(x < 0.5 ? "left" : "right");
          }
        }
      }
    }
  });

  it("a drag across the fold runs on without a jump: the point is continuous from one half to the other", () => {
    const worldOf = folded(110, 0.1, 0.15);
    const placed = place(body, worldOf);
    let held = pickPanel(rayAt(toView(pointOn(inner[0]!, worldOf("left"), 0.8, 0.4))), placed, { display: "inner" });
    let last = held!.x;
    for (let step = 1; step <= 40; step++) {
      const x = 0.4 + step * 0.005;
      const panel = x < 0.5 ? inner[0]! : inner[1]!;
      const a = (x - panel.range[0]) / (panel.range[1] - panel.range[0]);
      held = pickPanel(rayAt(toView(pointOn(panel, worldOf(panel.piece), a, 0.4))), placed, { held });
      // On the crease itself the two halves' panels stand a hair apart (each a hundredth of a millimetre above the axis).
      expect(held!.x).toBeCloseTo(x, 3);
      expect(held!.x - last).toBeGreaterThan(0);
      expect(held!.x - last).toBeLessThan(0.02);
      last = held!.x;
    }
  });

  it("shut, the cover is what is touched: from its side only, mirrored as a display seen from the back of its half", () => {
    // Shut and turned to the person as the stage turns it: the cover's half lies in front.
    const worldOf = folded(0.5, Math.PI / 2, 0);
    const placed = place(body, worldOf);
    for (const [x, y] of POINTS) {
      const hit = pickPanel(rayAt(toView(pointOn(cover, worldOf("left"), x, y))), placed, { display: "cover" });
      expect(hit?.inside).toBe(true);
      expect(hit!.x).toBeCloseTo(x, 6);
      expect(hit!.y).toBeCloseTo(y, 6);
    }
    // Its picture's left is the person's left.
    const left = toView(pointOn(cover, worldOf("left"), 0.1, 0.5)),
      right = toView(pointOn(cover, worldOf("left"), 0.9, 0.5));
    expect(right.x).toBeGreaterThan(left.x);
    // The other half's screen lies behind on the same ray, facing this way: asked for the lit display, the answer is the cover
    // (what hides what is the stage's to know: it asks the meshes which one the pointer is really on).
    const through = rayAt(toView(pointOn(cover, worldOf("left"), 0.5, 0.5)));
    expect(pickPanel(through, placed, { display: "cover" })?.display).toBe("cover");
    expect(pickPanel(through, placed)?.display).toBe("cover");
  });

  it("the inner panel is mounted a quarter turn from its frames: upright with the fold standing, and the touch sent turns with it", () => {
    const display = body.displays.find((d) => d.id === "inner")!;
    // serve-sim: the inner panel's raw portrait framebuffer, the phone held as a book.
    const map = pictureMap(display, { width: 1125, height: 1600, orientation: "landscape_left" }, { width: 1125, height: 1600 });
    expect(map.turn).toBe(0);
    expect(map.rotation).toBe(90);
    // The panel's left edge, half-way down, is the raw frame's bottom edge.
    const raw = panelToFrame(map, 0, 0.5);
    expect(raw.x).toBeCloseTo(0.5, 6);
    expect(raw.y).toBeCloseTo(1, 6);
    // Held with the fold lying (the simulator turned): the body turns a quarter, the picture stays whole.
    const lying = pictureMap(display, { width: 1125, height: 1600, orientation: "portrait_upside_down" }, { width: 1125, height: 1600 });
    expect(Math.abs(lying.turn)).toBe(90);
    expect(lying.fitX).toBe(1);
  });

  it("a picture of another shape is fitted inside the display, with bands that are not touched", () => {
    const display = body.displays.find((d) => d.id === "cover")!;
    // A telephone's tall picture on the cover: bands left and right.
    const map = pictureMap(display, { width: 1206, height: 2622, orientation: "portrait" }, { width: 1206, height: 2622 });
    expect(map.fitX).toBeLessThan(1);
    expect(map.fitY).toBe(1);
    expect(panelToPicture(map, 0.01, 0.5).inside).toBe(false);
    expect(panelToPicture(map, 0.5, 0.5)).toMatchObject({ x: 0.5, y: 0.5, inside: true });
  });

  it("which display is lit: the one the simulator names, else by the frames, else by how far it is open", () => {
    const displays = body.displays;
    expect(activeDisplay(displays, { width: 784, height: 1140, orientation: "portrait", screenId: 1 }, null, 180)).toBe("cover");
    expect(activeDisplay(displays, { width: 1125, height: 1600, orientation: "landscape_left", screenId: 3 }, null, 0)).toBe("inner");
    expect(activeDisplay(displays, null, { width: 784, height: 1140 }, 180)).toBe("cover");
    expect(activeDisplay(displays, null, { width: 1125, height: 1600 }, 0)).toBe("inner");
    expect(activeDisplay(displays, null, null, 10)).toBe("cover");
    expect(activeDisplay(displays, null, null, 90)).toBe("inner");
    expect(activeDisplay(buildBody("pro").displays, null, null, 0)).toBe("main");
  });
});

describe("the panel's plane", () => {
  it("a hit says how far along the ray it is: the nearer of two screens wins", () => {
    const body = buildBody("pro");
    const near = pose(0, 0, 0),
      far = matrix.multiply(matrix.translate(0, 0, -20), pose(0, 0, 0));
    const placed: PlacedPanel[] = [
      { panel: body.panels[0]!, world: far },
      { panel: body.panels[0]!, world: near },
    ];
    const hit = pickPanel(rayAt({ x: 0.5, y: 0.5 }), placed)!;
    expect(hit.index).toBe(1);
    expect(hitPanel(rayAt({ x: 0.5, y: 0.5 }), placed[0]!)!.distance).toBeGreaterThan(hit.distance);
  });
});
