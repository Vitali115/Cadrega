/**
 * The agent's pointer's motion, without its drawing (docs/browser.md, «Cursore dell'agente e
 * takeover»): Codex's springs and curved flights, the wobble on arrival, the exit that fades,
 * shrinks and blurs. Points are the overlay's own (the page view's points); a pose says where
 * the tip is and how the glyph is turned, stretched and faded.
 *
 * One motion, two places: the transparent page over the browser view that draws the pointer
 * (apps/desktop/browser-cursor.ts, also hosted over a tab by the native shell) and each card
 * of the picture-in-picture deck (apps/renderer/src/pip/PipCursor.tsx), which scales the pose
 * to its card. The cursor's page is a data URL with no module loader, so it gets this function
 * as source (`cursorMotion.toString()`): it must stay self-contained, naming nothing outside
 * its own body but the language's globals (cursor-motion.test.ts checks it).
 */
export interface CursorPose {
  /** The tip, in the overlay's points. */
  x: number;
  y: number;
  /** Degrees, around the tip. */
  rotate: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
  /** CSS pixels of blur (the exit). */
  blur: number;
}
export interface CursorState {
  x: number;
  y: number;
  visible: number;
  moving: boolean;
}
export interface CursorMotion {
  /** The area the tip stays inside, 4 points from its edges. */
  size(width: number, height: number): void;
  /** Flies to a point (or jumps there, shown at once, when hidden or not animated); `arrived` once the tip is there. */
  move(x: number, y: number, animate: boolean, arrived?: (ok: boolean) => void): void;
  /** Fades out where it is. */
  hide(animate: boolean): void;
  /** Back at a point after a pause, fading in where it was (the person held the page). */
  appear(x: number, y: number): void;
  /** Advances the springs by `dt` seconds; true while something still moves. */
  advance(dt: number): boolean;
  pose(): CursorPose;
  state(): CursorState;
}

export function cursorMotion(options?: { reduce?: boolean; clock?: () => number }): CursorMotion {
  const REST = 0; // the glyph already points up-left
  const STEP = 1 / 240;
  const reduce = !!options?.reduce;
  const clock = options?.clock ?? (() => performance.now());
  type Spring = { v: number; vel: number; to: number; response: number; damping: number };
  const spring = (response: number, damping: number): Spring => ({ v: 0, vel: 0, to: 0, response, damping });
  const advanceSpring = (s: Spring, dt: number) => {
    const k = Math.min((2 * Math.PI) ** 2 / s.response ** 2, 1 / (2 * STEP * STEP));
    const c = 2 * Math.sqrt(k) * s.damping;
    const f = -k * (s.v - s.to) - c * s.vel;
    s.vel += f * dt;
    s.v += s.vel * dt;
  };
  const x = spring(0.19, 0.9),
    y = spring(0.19, 0.9),
    angle = spring(0.12, 0.9),
    visible = spring(0.42, 0.86),
    progress = spring(0.19, 0.94);
  type Point = { x: number; y: number };
  let path: Point[] | null = null;
  let move: { from: Point; to: Point; dir: Point } | null = null;
  let arrived: ((ok: boolean) => void) | null = null;
  let wobbleAt = -1;
  let width = 0,
    height = 0;
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
  const bez = (p: Point[], t: number): Point => {
    const u = 1 - t;
    return {
      x: u * u * u * p[0]!.x + 3 * u * u * t * p[1]!.x + 3 * u * t * t * p[2]!.x + t * t * t * p[3]!.x,
      y: u * u * u * p[0]!.y + 3 * u * u * t * p[1]!.y + 3 * u * t * t * p[2]!.y + t * t * t * p[3]!.y,
    };
  };
  const tangent = (p: Point[], t: number): Point => {
    const u = 1 - t;
    return {
      x: 3 * u * u * (p[1]!.x - p[0]!.x) + 6 * u * t * (p[2]!.x - p[1]!.x) + 3 * t * t * (p[3]!.x - p[2]!.x),
      y: 3 * u * u * (p[1]!.y - p[0]!.y) + 6 * u * t * (p[2]!.y - p[1]!.y) + 3 * t * t * (p[3]!.y - p[2]!.y),
    };
  };
  const inside = (p: Point): Point =>
    width > 8 && height > 8 ? { x: clamp(p.x, 4, width - 4), y: clamp(p.y, 4, height - 4) } : { x: p.x, y: p.y };
  const settle = (ok: boolean) => {
    if (!arrived) return;
    const done = arrived;
    arrived = null;
    done(ok);
  };
  const turn = (to: number) => {
    angle.to = angle.v + ((((to - angle.v + 540) % 360) + 360) % 360) - 180;
  };
  const jump = (p: Point) => {
    x.v = x.to = p.x;
    y.v = y.to = p.y;
    x.vel = y.vel = 0;
    angle.v = angle.to = REST;
    angle.vel = 0;
    path = null;
    move = null;
  };
  return {
    size(w, h) {
      width = w;
      height = h;
    },
    move(px, py, animate, done) {
      const to = inside({ x: px, y: py });
      settle(true);
      if (visible.to < 0.5 || !animate || reduce) {
        const wasHidden = visible.v < 0.05;
        jump(to);
        if (wasHidden || !animate || reduce) {
          visible.v = visible.to = 1;
          visible.vel = 0;
        } else visible.to = 1;
        wobbleAt = reduce || !animate ? -1 : clock();
        done?.(true);
        return;
      }
      const from = { x: x.v, y: y.v },
        d = Math.hypot(to.x - from.x, to.y - from.y);
      wobbleAt = -1;
      if (d < 0.5) {
        done?.(true);
        return;
      }
      move = { from, to, dir: { x: (to.x - from.x) / d, y: (to.y - from.y) / d } };
      if (d <= 196) {
        path = null;
        x.response = y.response = 0.19;
        x.to = to.x;
        y.to = to.y;
      } else {
        const back = { x: Math.SQRT1_2, y: Math.SQRT1_2 },
          l1 = clamp(0.42 * d, 48, 640),
          l2 = clamp(0.15 * d, 48, 640),
          bend = clamp(0.18 * d, 30, 200) * (to.x >= from.x ? -1 : 1);
        const n = { x: -move.dir.y, y: move.dir.x };
        path = [
          from,
          inside({ x: from.x + move.dir.x * l1 + n.x * bend, y: from.y + move.dir.y * l1 + n.y * bend }),
          inside({ x: to.x + back.x * l2, y: to.y + back.y * l2 }),
          to,
        ];
        progress.v = 0;
        progress.vel = 0;
        progress.to = 1;
        progress.response = clamp((0.42 + 0.22 * clamp((d - 180) / 760, 0, 1)) * 0.7, 0.12, 2.2);
        x.response = y.response = clamp(0.18 * progress.response, 0.035, 0.12);
      }
      arrived = done ?? null;
    },
    hide(animate) {
      settle(true);
      move = null;
      path = null;
      wobbleAt = -1;
      visible.to = 0;
      if (!animate || reduce) {
        visible.v = 0;
        visible.vel = 0;
      }
    },
    appear(px, py) {
      settle(true);
      move = null;
      path = null;
      const p = inside({ x: px, y: py });
      if (visible.v < 0.05) jump(p);
      else {
        x.to = p.x;
        y.to = p.y;
      }
      visible.to = 1;
      if (reduce) {
        visible.v = 1;
        visible.vel = 0;
      }
    },
    advance(seconds) {
      let dt = Math.min(0.25, Math.max(0, seconds));
      while (dt > 0) {
        const h = Math.min(STEP, dt);
        dt -= h;
        if (path) {
          advanceSpring(progress, h);
          const t = clamp(progress.v, 0, 1);
          const p = bez(path, t);
          x.to = p.x;
          y.to = p.y;
          const g = tangent(path, t);
          if (Math.hypot(g.x, g.y) > 1) turn(t > 0.85 ? REST : (Math.atan2(g.y, g.x) * 180) / Math.PI + 135);
        }
        advanceSpring(x, h);
        advanceSpring(y, h);
        advanceSpring(angle, h);
        advanceSpring(visible, h);
      }
      if (move) {
        const near =
          Math.hypot(move.to.x - x.v, move.to.y - y.v) <= 0.85 && Math.hypot(x.vel, y.vel) <= 12 && (!path || progress.v >= 0.999);
        if (near) {
          x.v = x.to = move.to.x;
          y.v = y.to = move.to.y;
          x.vel = y.vel = 0;
          path = null;
          move = null;
          angle.to = REST;
          wobbleAt = reduce ? -1 : clock();
          settle(true);
        }
      }
      if (wobbleAt >= 0 && (clock() - wobbleAt) / 1000 > 1.41) wobbleAt = -1;
      return (
        !!move ||
        wobbleAt >= 0 ||
        Math.abs(visible.v - visible.to) > 0.001 ||
        Math.abs(angle.v - angle.to) > 0.05 ||
        Math.abs(x.vel) + Math.abs(y.vel) > 0.01
      );
    },
    pose() {
      const v = visible.v,
        s = lerp(0.4, 1, clamp(v, 0, 1));
      let rot = angle.v,
        sx = 1,
        sy = 1;
      if (move && !path) {
        const d = Math.hypot(move.to.x - move.from.x, move.to.y - move.from.y) || 1;
        const done = 1 - Math.hypot(move.to.x - x.v, move.to.y - y.v) / d;
        const k = Math.sin(Math.PI * clamp(done, 0, 1));
        rot += clamp(move.dir.x * 0.75 - move.dir.y * 0.62, -1, 1) * 70 * k;
        sy = 1 - 0.15 * k;
      }
      if (path) {
        const speed = Math.hypot(x.vel, y.vel);
        sx = clamp(1 - speed / 5500, 0.65, 1);
      }
      if (wobbleAt >= 0) {
        const t = (clock() - wobbleAt) / 1000;
        if (t <= 1.41) rot += 12.5 * Math.sin((2 * Math.PI * t) / 0.66) * Math.sin((Math.PI * t) / 1.41);
      }
      return {
        x: x.v,
        y: y.v,
        rotate: rot,
        scaleX: s * sx,
        scaleY: s * sy,
        opacity: clamp(v, 0, 1),
        blur: v < 0.999 ? lerp(5, 0, clamp(v, 0, 1)) : 0,
      };
    },
    state() {
      return { x: x.v, y: y.v, visible: visible.v, moving: !!move };
    },
  };
}

/** Where the glyph's tip is in its own 28-point box: the point the pose's x and y name. */
export const CURSOR_TIP = 3.7;

/** A size in points. */
export interface CursorFrame {
  width: number;
  height: number;
}
/**
 * The part of the page's view a picture of it holds, in the view's points: the page's CSS
 * viewport times its zoom and a fixed viewport's shrink (`inputScale`). It is also what the
 * pointer's points are measured against: a point of the page is drawn at `css × zoom × inputScale`.
 */
export function pictureFrame(viewport: CursorFrame, zoom: number, inputScale: number): CursorFrame {
  const k = (Number.isFinite(zoom) && zoom > 0 ? zoom : 1) * (Number.isFinite(inputScale) && inputScale > 0 ? inputScale : 1);
  return { width: viewport.width * k, height: viewport.height * k };
}
/**
 * The agent's pointer on a picture-in-picture card: its tip (in the view's points) mapped
 * through the part of the view the card's picture holds (`frame`, as captured) onto the card
 * as drawn (`card`, its points). `k`: card points per view point; `inside`: the tip is on the
 * picture (a pointer past the picture's edge is not drawn on the card).
 */
export function cursorOnCard(tip: { x: number; y: number }, frame: CursorFrame, card: { w: number; h: number }) {
  const kx = card.w / Math.max(1, frame.width),
    ky = card.h / Math.max(1, frame.height);
  return {
    x: tip.x * kx,
    y: tip.y * ky,
    k: Math.min(kx, ky),
    inside: tip.x >= 0 && tip.y >= 0 && tip.x <= frame.width && tip.y <= frame.height,
  };
}
/**
 * How large the pointer's glyph is drawn on a card, for `k` card points per view point: the
 * page is shrunk three to ten times on a card, and a glyph shrunk as much would be a speck;
 * it stays between 55 and 85 % of its size over the page.
 */
export function cursorGlyphScale(k: number) {
  return Math.max(0.55, Math.min(0.85, k * 2.2));
}
