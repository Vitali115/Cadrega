import { displayRotation, isLandscape, toRawPoint, type ScreenConfig, type ScreenOrientation } from "../deviceInputProtocol";
import type { DisplayId, DisplaySpec, Panel } from "./bodies";

/**
 * Where a pointer over the 3D body lands on the simulator's screen, as numbers: a ray from the
 * camera through the pointer, the screen's own plane wherever the body has been turned or folded
 * to, and the quarter turns between that panel, the picture the person sees and the frames the
 * simulator sends. No three.js here: the stage gives matrices as arrays, the tests make their own.
 *
 * Matrices are 4×4, column-major (three.js's `elements`).
 */

export type Vec3 = readonly [number, number, number];
export type Mat4 = ArrayLike<number>;
export type Quarter = 0 | 90 | 180 | -90;

export interface Ray {
  readonly origin: Vec3;
  readonly direction: Vec3;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalize = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

export const transformPoint = (m: Mat4, p: Vec3): Vec3 => {
  const w = m[3]! * p[0] + m[7]! * p[1] + m[11]! * p[2] + m[15]! || 1;
  return [
    (m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!) / w,
    (m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!) / w,
    (m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!) / w,
  ];
};
export const transformDirection = (m: Mat4, d: Vec3): Vec3 => [
  m[0]! * d[0] + m[4]! * d[1] + m[8]! * d[2],
  m[1]! * d[0] + m[5]! * d[1] + m[9]! * d[2],
  m[2]! * d[0] + m[6]! * d[1] + m[10]! * d[2],
];

/**
 * The ray through a point of the view: `x`, `y` from its top-left corner, 0..1. `projectionInverse`
 * and `cameraWorld` are the camera's own (any depth convention: only the direction is read).
 */
export function viewRay(x: number, y: number, projectionInverse: Mat4, cameraWorld: Mat4): Ray {
  const origin: Vec3 = [cameraWorld[12]!, cameraWorld[13]!, cameraWorld[14]!];
  const inView = transformPoint(projectionInverse, [x * 2 - 1, 1 - y * 2, 0.5]);
  const target = transformPoint(cameraWorld, inView);
  return { origin, direction: normalize(sub(target, origin)) };
}

/** A panel where its piece now is. */
export interface PlacedPanel {
  readonly panel: Panel;
  /** The piece's world matrix. */
  readonly world: Mat4;
}

export interface PanelHit {
  readonly display: DisplayId;
  /** Across the whole display, 0..1 from its left as it lies on the body (the fold is 0.5 on the Duo's inner one). */
  readonly x: number;
  /** Down the display, 0..1 from its top. */
  readonly y: number;
  /** Along the ray, in the world's units. */
  readonly distance: number;
  /** Inside the panel's own rectangle. */
  readonly inside: boolean;
  /** Which panel of `placed`. */
  readonly index: number;
}

/**
 * The ray on one panel's plane, or null when it runs beside the plane, away from it, or reaches
 * it from behind (a screen is touched from its front).
 */
export function hitPanel(ray: Ray, placed: PlacedPanel, index = 0): PanelHit | null {
  const { panel, world } = placed;
  const origin = transformPoint(world, panel.origin);
  const u = transformDirection(world, panel.u),
    v = transformDirection(world, panel.v);
  // The side the picture is on.
  const normal = cross(v, u);
  const facing = dot(ray.direction, normal);
  if (!(facing < -1e-9)) return null;
  const distance = dot(sub(origin, ray.origin), normal) / facing;
  if (!(distance > 0)) return null;
  const at: Vec3 = [ray.origin[0] + ray.direction[0] * distance, ray.origin[1] + ray.direction[1] * distance, ray.origin[2] + ray.direction[2] * distance];
  const rel = sub(at, origin);
  const a = dot(rel, u) / dot(u, u),
    b = dot(rel, v) / dot(v, v);
  const inside = a >= 0 && a <= 1 && b >= 0 && b <= 1;
  return { display: panel.display, x: panel.range[0] + a * (panel.range[1] - panel.range[0]), y: b, distance, inside, index };
}

/**
 * The nearest panel the ray enters, among those of `display` when one is named. `held` is the hit
 * a drag began with: while the pointer runs off every panel the drag goes on along the plane of
 * the last one it was on, kept at the display's edge (a finger does not jump at the screen's border).
 */
export function pickPanel(ray: Ray, placed: readonly PlacedPanel[], options: { display?: DisplayId; held?: PanelHit | null } = {}): PanelHit | null {
  const display = options.held?.display ?? options.display;
  let best: PanelHit | null = null;
  for (let i = 0; i < placed.length; i++) {
    if (display && placed[i]!.panel.display !== display) continue;
    const hit = hitPanel(ray, placed[i]!, i);
    if (hit?.inside && (!best || hit.distance < best.distance)) best = hit;
  }
  if (best || !options.held) return best;
  const last = placed[options.held.index];
  const along = last ? hitPanel(ray, last, options.held.index) : null;
  if (!along) return { ...options.held, inside: false };
  return { ...along, x: Math.min(1, Math.max(0, along.x)), y: Math.min(1, Math.max(0, along.y)), inside: false };
}

// ── the quarter turns ─────────────────────────────────────────────────────────

const TURN: Readonly<Record<ScreenOrientation, number>> = { portrait: 0, landscape_left: 90, portrait_upside_down: 180, landscape_right: -90 };
const quarter = (degrees: number): Quarter => {
  const d = ((((Math.round(degrees / 90) * 90) % 360) + 540) % 360) - 180;
  return (d === -180 ? 180 : d) as Quarter;
};

/**
 * How a display shows the simulator's picture.
 * - `turn`: how far the body is turned, clockwise for the person, so that the picture stands
 *   upright (the simulator in landscape turns the telephone on its side);
 * - `rotation`: `displayRotation`, the frames' own turn (serve-sim may send the portrait
 *   framebuffer of a landscape iOS);
 * - `fitX`, `fitY`: the picture's share of the panel when their shapes differ (the Duo's displays
 *   are what they are): 1 fills it, less leaves equal bands on both sides.
 */
export interface PictureMap {
  readonly turn: Quarter;
  readonly rotation: Quarter;
  readonly fitX: number;
  readonly fitY: number;
}

export const PLAIN_MAP: PictureMap = { turn: 0, rotation: 0, fitX: 1, fitY: 1 };

/** The picture as the person sees it: the frames, turned when serve-sim sends them raw. */
export function shownPicture(screen: ScreenConfig | null, frame: { width: number; height: number } | null): { rotation: Quarter; width: number; height: number } | null {
  const rotation = displayRotation(screen, frame);
  const source = frame ?? (screen ? { width: screen.width, height: screen.height } : null);
  if (!source || !(source.width > 0) || !(source.height > 0)) return null;
  const sideways = rotation === 90 || rotation === -90;
  // No frame yet and a landscape config whose numbers are portrait's: shown as landscape.
  const turned = !frame && !!screen && isLandscape(screen.orientation) && source.height > source.width;
  return { rotation, width: sideways || turned ? source.height : source.width, height: sideways || turned ? source.width : source.height };
}

export function pictureMap(display: Pick<DisplaySpec, "width" | "height" | "upright">, screen: ScreenConfig | null, frame: { width: number; height: number } | null): PictureMap {
  const shown = shownPicture(screen, frame);
  if (!shown) return PLAIN_MAP;
  const orientation = screen?.orientation ?? "portrait";
  let turn = quarter(TURN[orientation] - TURN[display.upright]);
  const panelWide = display.width > display.height,
    shownWide = shown.width > shown.height;
  // The picture upright on a body turned by `turn` covers the panel only if their long sides agree.
  const agrees = (t: Quarter) => (t === 0 || t === 180 ? panelWide === shownWide : panelWide !== shownWide);
  if (!agrees(turn)) turn = quarter(turn + 90);
  const sideways = turn === 90 || turn === -90;
  // The panel as the person sees it once the body is turned.
  const seen = sideways ? display.height / display.width : display.width / display.height;
  const picture = shown.width / shown.height;
  const fitX = picture < seen ? picture / seen : 1,
    fitY = picture > seen ? seen / picture : 1;
  return { turn, rotation: shown.rotation, fitX: closeToOne(fitX), fitY: closeToOne(fitY) };
}

/** A slab is cut to its picture within a pixel or two: that is a fit of 1, not a hair's band. */
const closeToOne = (fit: number) => (fit > 0.985 ? 1 : fit);

/**
 * A point of the panel (0..1 from its top-left as it lies on the body) on the picture the person
 * sees (0..1 from its top-left, upright). `inside` false: on a band beside the picture.
 */
export function panelToPicture(map: PictureMap, px: number, py: number): { x: number; y: number; inside: boolean } {
  let x: number, y: number;
  switch (map.turn) {
    case 90:
      // Turned clockwise: the person's right is the panel's top, their down the panel's right.
      x = 1 - py;
      y = px;
      break;
    case -90:
      x = py;
      y = 1 - px;
      break;
    case 180:
      x = 1 - px;
      y = 1 - py;
      break;
    default:
      x = px;
      y = py;
  }
  x = (x - 0.5) / map.fitX + 0.5;
  y = (y - 0.5) / map.fitY + 0.5;
  return { x, y, inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
}

/** The other way: where a point of the picture is on the panel. */
export function pictureToPanel(map: PictureMap, x: number, y: number): { x: number; y: number } {
  const sx = (x - 0.5) * map.fitX + 0.5,
    sy = (y - 0.5) * map.fitY + 0.5;
  switch (map.turn) {
    case 90:
      return { x: sy, y: 1 - sx };
    case -90:
      return { x: 1 - sy, y: sx };
    case 180:
      return { x: 1 - sx, y: 1 - sy };
    default:
      return { x: sx, y: sy };
  }
}

/** A point of the panel in the frame the simulator sent (0..1 from its top-left): what the screen's texture reads. */
export function panelToFrame(map: PictureMap, px: number, py: number): { x: number; y: number; inside: boolean } {
  const shown = panelToPicture(map, px, py);
  const raw = toRawPoint(shown.x, shown.y, map.rotation);
  return { x: raw.x, y: raw.y, inside: shown.inside };
}

/**
 * `panelToFrame` as a 3×3 matrix (column-major) for the screen's shader: (px, py, 1) to the
 * frame's (x, y, 1). The bands are where the result leaves 0..1.
 */
export function frameMatrix(map: PictureMap): number[] {
  const o = panelToFrame(map, 0, 0),
    a = panelToFrame(map, 1, 0),
    b = panelToFrame(map, 0, 1);
  return [a.x - o.x, a.y - o.y, 0, b.x - o.x, b.y - o.y, 0, o.x, o.y, 1];
}

/** The body's turn as an angle for the stage: counter-clockwise radians about the axis towards the person. */
export const turnRadians = (turn: Quarter) => (-turn * Math.PI) / 180;

// ── which display is lit ──────────────────────────────────────────────────────

/** serve-sim's ids of the Duo's two displays. */
export const DUO_COVER_SCREEN = 1;
export const DUO_INNER_SCREEN = 3;

/**
 * The display that shows the stream. A slab has one. The Duo: the one the simulator names
 * (`screenId`), else by the frames (the inner panel's are the larger), else by how far it is open.
 */
export function activeDisplay(displays: readonly DisplaySpec[], screen: (ScreenConfig & { screenId?: number }) | null, frame: { width: number; height: number } | null, hingeAngle: number): DisplayId {
  if (displays.length < 2) return displays[0]?.id ?? "main";
  if (screen?.screenId === DUO_COVER_SCREEN) return "cover";
  if (screen?.screenId === DUO_INNER_SCREEN) return "inner";
  if (frame) {
    const long = Math.max(frame.width, frame.height),
      short = Math.min(frame.width, frame.height);
    // The cover is the narrow tall one; the inner panel is nearer to square and larger.
    if (long / short > 1.44) return "cover";
    if (short >= 1000) return "inner";
  }
  return hingeAngle < 30 ? "cover" : "inner";
}
