import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { surfaceContext } from "../surfaces/context";
import { createResonance, type ResonanceEngine } from "./resonanceEngine";
import { t, useT } from "../i18n";
import "./orchestra-resonance.css";

/**
 * «Risonanza» in a page (Settings › Orchestra, the hero of «Senza limiti»): the scene itself is
 * resonanceEngine.ts, on a canvas of its own; this is its stage, frameless, with nothing over it
 * but the pill, and the still picture that stands in its place wherever the scene cannot be drawn
 * (no WebGL 2, a context lost, a page drawn without effects). The still is in the markup from the
 * first render, so the page is whole before, and without, any effect; the scene covers it once it
 * is drawn. A hand on the canvas turns it to look at it.
 */

/** What the scene is, for a screen reader: the canvas's words, and the still's (which cannot be turned). */
export const resonanceStillWords = () => t("settings.orchestra.resonance.still");
export const resonanceWords = () => `${resonanceStillWords()} ${t("settings.orchestra.resonance.drag")}`;

// ── The picture, still ───────────────────────────────────────────────────────────────────────
/** The four orbits and their pearls as the scene shows them from Orizzonte, in the still's own units. */
const TILT = Math.sin(0.404);
const ORBITS = [41, 71, 103, 133];
const PEARLS_ON = [5, 8, 11, 14];
const pearlsOf = (scale: number, cx: number, cy: number) =>
  ORBITS.flatMap((radius, ring) =>
    Array.from({ length: PEARLS_ON[ring]! }, (_, j) => {
      const a = ((j + 0.31 + ring * 0.37) / PEARLS_ON[ring]!) * Math.PI * 2;
      const near = (Math.sin(a) + 1) / 2;
      return { key: `${ring}:${j}`, x: cx + Math.cos(a) * radius * scale, y: cy + Math.sin(a) * radius * scale * TILT, r: (0.9 + 1.1 * near) * (j % 3 ? 0.62 : 1) * scale, o: 0.35 + 0.6 * near, main: j % 3 === 0 };
    }),
  );
const n = (v: number) => Math.round(v * 100) / 100;

/**
 * The scene at rest, drawn once: the round horizon and its light, the orbits around it, the
 * pearls on them. What stands on the stage where the scene cannot be drawn.
 */
export function ResonanceStill() {
  const cx = 320,
    cy = 193,
    scale = 2;
  return (
    <svg className="rs-still" viewBox="0 0 640 400" preserveAspectRatio="xMidYMid slice" role="img" aria-label={resonanceStillWords()}>
      <defs>
        <radialGradient id="rs-still-ground" cx="50%" cy="48%" r="72%">
          <stop offset="0" stopColor="#0a0c13" />
          <stop offset="1" stopColor="#030407" />
        </radialGradient>
        <radialGradient id="rs-still-halo" cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor="#bcd3ff" stopOpacity={0.5} />
          <stop offset="0.26" stopColor="#96bbff" stopOpacity={0.2} />
          <stop offset="0.6" stopColor="#96bbff" stopOpacity={0.06} />
          <stop offset="1" stopColor="#96bbff" stopOpacity={0} />
        </radialGradient>
        <linearGradient id="rs-still-ray" x1="0" x2="1">
          <stop offset="0" stopColor="#96bbff" stopOpacity={0} />
          <stop offset="0.5" stopColor="#c9dcff" stopOpacity={0.7} />
          <stop offset="1" stopColor="#96bbff" stopOpacity={0} />
        </linearGradient>
      </defs>
      <rect width={640} height={400} fill="url(#rs-still-ground)" />
      {ORBITS.map((radius, ring) => (
        <ellipse key={radius} className="rs-still-orbit" cx={cx} cy={cy} rx={radius * scale} ry={n(radius * scale * TILT)} strokeOpacity={n(0.42 - ring * 0.07)} />
      ))}
      {pearlsOf(scale, cx, cy).map((p) => (
        <circle key={p.key} className={p.main ? "rs-still-pearl is-main" : "rs-still-pearl"} cx={n(p.x)} cy={n(p.y)} r={n(p.r)} opacity={n(p.o)} />
      ))}
      <circle cx={cx} cy={cy} r={120} fill="url(#rs-still-halo)" />
      <rect x={cx - 210} y={cy - 0.9} width={420} height={1.8} rx={0.9} fill="url(#rs-still-ray)" />
      <circle className="rs-still-rim" cx={cx} cy={cy} r={14.4 * scale} />
      <circle className="rs-still-ring" cx={cx} cy={cy} r={14.4 * scale} />
      <circle className="rs-still-core" cx={cx} cy={cy} r={10.1 * scale} />
    </svg>
  );
}

/**
 * The same picture small, for the size's tile: a round glowing horizon, tilted orbits around it,
 * a bright centre. In the tile's own box (the Costellazione's 160 by 100), in the theme's colours.
 */
export function ResonanceTile({ width }: { width: number }) {
  const cx = 80,
    cy = 50,
    scale = 0.5;
  return (
    <svg className="rs-tile" width={width} height={n((width * 100) / 160)} viewBox="0 0 160 100" aria-hidden="true">
      {ORBITS.map((radius, ring) => (
        <ellipse key={radius} className="rs-tile-orbit" cx={cx} cy={cy} rx={n(radius * scale)} ry={n(radius * scale * TILT)} strokeOpacity={n(0.9 - ring * 0.14)} />
      ))}
      {pearlsOf(scale, cx, cy)
        .filter((p) => p.main)
        .map((p) => (
          <circle key={p.key} className="rs-tile-pearl" cx={n(p.x)} cy={n(p.y)} r={n(Math.max(1.7, p.r * 2.4))} opacity={n(0.45 + p.o * 0.55)} />
        ))}
      <circle className="rs-tile-halo" cx={cx} cy={cy} r={19} />
      <circle className="rs-tile-ring" cx={cx} cy={cy} r={12} />
      <circle className="rs-tile-core" cx={cx} cy={cy} r={7.4} />
    </svg>
  );
}

// ── The scene ────────────────────────────────────────────────────────────────────────────────
/** The colours the engine says on its stage as the scene darkens (resonanceEngine.ts `overlay`). */
const SCENE_COLOURS = ["--rs-ink", "--rs-muted", "--rs-line", "--rs-chip", "--rs-pill"];
/**
 * The stage of «Risonanza». `entrance` (read once, when it comes on the page) plays the change
 * from Max's Costellazione; without it the scene opens already open. `off` holds it still and
 * dims it, as the Costellazione is dimmed while Orchestra is off. `pill` is drawn over the
 * scene's foot, in the scene's own colours.
 *
 * `exiting` undoes the change: the scene glides back to Max's Costellazione and says so with
 * `onExitDone`, once, so the page can put its own Costellazione in its place; turned off again
 * before then, the scene opens again from where it is and `onExitDone` is not said. Where
 * nothing can play (no scene drawn, reduced motion, held still, out of sight) `onExitDone` is
 * said at once: the page never waits on it.
 *
 * `tint` names an element outside the stage that wears the scene's colours too, as the engine
 * says them: what lies over the scene without being inside it (the banner's words, its switch
 * and its dock, which the night would otherwise leave dark on dark in a light theme).
 *
 * The scene runs only while it is in sight (on screen, its window shown, its surface not parked
 * by the native shell) and something moves (resonanceEngine.ts); with reduced motion it is one
 * still frame. Leaving the page, everything it made is given back.
 */
export function ResonanceScene({
  entrance = false,
  off = false,
  exiting = false,
  onExitDone,
  pill,
  tint,
}: {
  entrance?: boolean;
  off?: boolean;
  exiting?: boolean;
  onExitDone?: () => void;
  pill?: ReactNode;
  tint?: () => HTMLElement | null;
}) {
  // The still's words follow the language in force (the canvas keeps those it was made with).
  useT();
  const stage = useRef<HTMLDivElement>(null),
    host = useRef<HTMLDivElement>(null),
    engine = useRef<ResonanceEngine | null>(null);
  // What it was asked when it came: a later render never plays the change again.
  const first = useRef({ entrance, off });
  const [live, setLive] = useState(false);
  // The engine was sent back to Max, and the page's latest word for when it is there.
  const asked = useRef(false);
  const done = useRef(onExitDone);
  done.current = onExitDone;
  // Before the first paint, so the still is never seen where the scene can be drawn.
  useLayoutEffect(() => {
    const where = host.current,
      box = stage.current;
    if (!where || !box) return;
    const made = createResonance(where, box, {
      entrance: first.current.entrance,
      still: first.current.off,
      label: resonanceWords(),
      // The context is gone for good: the still picture again.
      onLost: () => {
        engine.current?.dispose();
        engine.current = null;
        setLive(false);
      },
    });
    engine.current = made;
    setLive(!!made);
    // A surface the native shell has parked is out of sight though its page is not hidden.
    const sight = () => made?.setShown(surfaceContext.get().visible ?? true);
    sight();
    const unsubscribe = surfaceContext.subscribe(sight);
    // The scene's colours, on the element that wears them outside the stage, as the engine says them.
    const worn = tint?.() ?? null;
    const wear = () => {
      for (const name of SCENE_COLOURS) {
        const value = box.style.getPropertyValue(name);
        if (value) worn?.style.setProperty(name, value);
        else worn?.style.removeProperty(name);
      }
    };
    const said = worn && typeof MutationObserver === "function" ? new MutationObserver(wear) : null;
    said?.observe(box, { attributes: true, attributeFilter: ["style"] });
    if (worn) wear();
    return () => {
      unsubscribe();
      said?.disconnect();
      made?.dispose();
      if (engine.current === made) engine.current = null;
      for (const name of SCENE_COLOURS) worn?.style.removeProperty(name);
    };
  }, []);
  useEffect(() => {
    engine.current?.setStill(off);
  }, [off]);
  // The way back to Max, asked once; called back, the scene opens again. With no scene drawn
  // (none could be made, or its context was lost on the way) there is nothing to see go: done.
  useEffect(() => {
    const made = engine.current;
    if (!exiting) {
      if (asked.current) made?.cancelExit();
      asked.current = false;
    } else if (!made) done.current?.();
    else if (!asked.current) {
      asked.current = true;
      made.exit(() => done.current?.());
    }
  }, [exiting, live]);
  return (
    <div ref={stage} className="rs-stage" data-live={live || undefined} data-off={off || undefined} data-exiting={exiting || undefined}>
      <div ref={host} className="rs-host" />
      {!live && <ResonanceStill />}
      {pill}
    </div>
  );
}
