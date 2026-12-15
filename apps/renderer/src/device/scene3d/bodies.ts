import { t } from "../../i18n";
import { matrix, type MeshData } from "./loft";
import { buildDuo } from "./duo";
import { DUO, PRO, PRO_MAX, TABLET } from "./measures";
import { buildPhone } from "./phone";
import { buildTablet } from "./tablet";

/**
 * The four bodies of the 3D view, rebuilt in code from measured proportions (outer size, corner
 * radii, where the cameras and the hinge are): a telephone in two sizes, a telephone that folds,
 * a tablet on its keyboard. No file, vertex or texture of anyone's model is here: every surface
 * is a loft (loft.ts) of an outline written below. Lengths in centimetres; x right, y up, z towards
 * the person in front of the screen.
 */

export type BodyId = "pro" | "proMax" | "duo" | "tablet";

/** The names the person reads. */
export const BODY_NAMES: Readonly<Record<BodyId, string>> = {
  get pro() {
    return t("device.body.pro");
  },
  get proMax() {
    return t("device.body.proMax");
  },
  get duo() {
    return t("device.body.duo");
  },
  get tablet() {
    return t("device.body.tablet");
  },
};

export type MaterialKey =
  | "frame"
  | "frontGlass"
  | "backGlass"
  | "plateau"
  | "podium"
  | "mark"
  | "markSoft"
  | "lensRing"
  | "lensBaffle"
  | "lensElement"
  | "lensGlass"
  | "sensorGlass"
  | "flash"
  | "hole"
  | "island"
  | "screen"
  | "screenOff"
  | "keycap"
  | "deck"
  | "trackpad"
  | "cover"
  | "hinge";

/** Which rigid piece a part belongs to: the stage moves pieces, never vertices. */
export type PieceId = "body" | "left" | "right" | "spine" | "keyboard";

export interface Part {
  readonly piece: PieceId;
  readonly material: MaterialKey;
  readonly mesh: MeshData;
  /** A screen's mesh: which display it shows (its uvs are the panel's, 0..1 from its top left). */
  readonly display?: DisplayId;
}

export type DisplayId = "main" | "cover" | "inner";

/**
 * A flat screen surface in its piece's own space: `origin` its top-left corner, `u` the vector to
 * its top-right, `v` the vector to its bottom-left; it shows the part `range` of its display
 * (the inner display of the Duo is two panels, one per half).
 */
export interface Panel {
  readonly display: DisplayId;
  readonly piece: PieceId;
  readonly origin: readonly [number, number, number];
  readonly u: readonly [number, number, number];
  readonly v: readonly [number, number, number];
  /** The stretch of the display's own width this panel shows: [0, 1] for a whole one. */
  readonly range: readonly [number, number];
}

export interface DisplaySpec {
  readonly id: DisplayId;
  /** The display's size as it lies on the body, in centimetres. */
  readonly width: number;
  readonly height: number;
  /**
   * The simulator's orientation at which the picture is upright on the panel as it lies: a
   * telephone's is "portrait"; the Duo's inner panel is mounted a quarter turn from its cover.
   */
  readonly upright: "portrait" | "landscape_left";
}

export interface Body {
  readonly id: BodyId;
  readonly parts: readonly Part[];
  readonly panels: readonly Panel[];
  readonly displays: readonly DisplaySpec[];
  /** The closed outer size, for framing: width, height, depth. */
  readonly size: readonly [number, number, number];
  /** The Duo: the fold's axis is the y axis of the body, through the inner display's plane. */
  readonly hinge?: { readonly halfThickness: number };
  /** The tablet: where it sits on its keyboard (see `tabletDock`). */
  readonly dock?: TabletDock;
  /** What is written on the keyboard's keys, each where its key is in the keyboard's space (the stage draws them). */
  readonly legends?: readonly Legend[];
  readonly seams?: readonly Seam[];
  readonly occluders?: Occluders;
}

/** A key's legend: its text, the key's centre (x across, z towards the person) and the key's depth, in centimetres. */
/** A strip of the band that is not metal (an antenna's line, a window in the edge): a box in the piece's own space, centimetres. */
export interface Seam {
  readonly center: readonly [number, number, number];
  readonly half: readonly [number, number, number];
}

/**
 * What stands on the back and shades what is round it: the plateau's foot (a rounded rectangle) on the flat of
 * the back, and the rounds standing on the plateau (the cameras, the flash), in the piece's own x/y, centimetres.
 */
export interface Occluders {
  readonly foot?: { readonly center: readonly [number, number]; readonly half: readonly [number, number]; readonly radius: number };
  readonly rounds: readonly { readonly center: readonly [number, number]; readonly radius: number }[];
}

export interface Legend {
  readonly text: string;
  readonly x: number;
  readonly z: number;
  readonly size: number;
}

// ── which body ────────────────────────────────────────────────────────────────

/**
 * The body for a simulator, by what it is called: the one that folds, a tablet, the large
 * telephone, and the telephone for everything else. The screen's shape never depends on this
 * choice: a slab's body is cut to the picture it shows (`bodyFor`'s aspect).
 */
export function bodyIdFor(device: { name?: string; model?: string } | null): BodyId {
  const text = `${device?.name ?? ""} ${device?.model ?? ""}`.toLowerCase();
  if (/\b(duo|fold)\b/.test(text)) return "duo";
  if (/ipad|tablet/.test(text)) return "tablet";
  if (/pro max|\bmax\b|\bplus\b/.test(text)) return "proMax";
  return "pro";
}

// ── the tablet on its keyboard ────────────────────────────────────────────────

export interface TabletDock {
  /** How far the tablet leans back from upright when it stands on the keyboard, in radians. */
  readonly recline: number;
  /** The tablet's centre above the desk and behind the deck's front edge, in the keyboard's space. */
  readonly center: readonly [number, number, number];
  readonly deckDepth: number;
}

/** The tablet's place on its keyboard, in the keyboard's space: leaning back, on its side (a quarter turn one way or the other). */
export function tabletPose(dock: TabletDock, quarter: 1 | -1 = 1): number[] {
  return matrix.compose(matrix.translate(dock.center[0], dock.center[1], dock.center[2]), matrix.rotateX(-dock.recline), matrix.rotateZ((quarter * Math.PI) / 2));
}

// ── the bodies ────────────────────────────────────────────────────────────────

/** The long side over the short side of each slab's own screen. */
const ownAspect = (m: { width: number; height: number; screenInset: number }) => (m.height - 2 * m.screenInset) / (m.width - 2 * m.screenInset);
export const NOMINAL_ASPECT: Readonly<Record<Exclude<BodyId, "duo">, number>> = { pro: ownAspect(PRO), proMax: ownAspect(PRO_MAX), tablet: ownAspect(TABLET) };

/** A slab is rebuilt only when the picture's shape really changed. */
export const sameAspect = (a: number, b: number) => Math.abs(a - b) < 0.004;

/**
 * A body ready to draw. `aspect` is the picture's long side over its short side (a slab's screen
 * is cut to it, so no picture is ever stretched or boxed on a telephone or a tablet); the Duo's two
 * displays are what they are, and a picture of another shape is fitted inside them.
 */
export function buildBody(id: BodyId, aspect?: number): Body {
  if (id === "duo") return buildDuo(DUO);
  const wanted = aspect && Number.isFinite(aspect) ? Math.min(2.6, Math.max(1, aspect)) : undefined;
  if (id === "pro") return buildPhone("pro", PRO, wanted);
  if (id === "proMax") return buildPhone("proMax", PRO_MAX, wanted);
  return buildTablet(TABLET, wanted);
}
