import { useEffect, useMemo, useRef, useState } from "react";
import {
  RUN_PROGRESS_GLYPHS,
  runProgressFrame,
  runProgressMixedSegmentAt,
  runProgressMode,
  type RunProgressVariantId,
} from "./runProgressGlyphModel";

/**
 * Where a glyph's ink centre sits against the centre of its box, in px at
 * scale 1 (down is positive), so every frame is drawn centred on the line. The
 * blocks (U+2580–U+259F) take the full block's ink, the grid they are drawn on,
 * so a quadrant still sits high or low. The bars ❘ ❙ ❚ come from other fonts
 * (Lucida Grande, Zapf Dingbats on macOS) and stood 2.7-3 px above the line.
 * The baseline is read from the page; the canvas only gives the ink.
 */
const inkCentres = new Map<string, number>();
function inkCentre(glyph: string, layer: HTMLElement, baseline: number) {
  const code = glyph.codePointAt(0) ?? 0;
  const drawn = code >= 0x2580 && code <= 0x259f ? "█" : glyph;
  const style = getComputedStyle(layer);
  const font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const key = `${font}|${drawn}`;
  let ink = inkCentres.get(key);
  if (ink === undefined) {
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return 0;
    context.font = font;
    const m = context.measureText(drawn);
    ink = (m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) / 2;
    inkCentres.set(key, Number.isFinite(ink) ? ink : 0);
  }
  return baseline + inkCentres.get(key)!;
}
/** The layer's baseline against its centre, unscaled: a marker laid on it. */
function layerBaseline(layer: HTMLElement) {
  const text = layer.textContent,
    transform = layer.style.transform;
  layer.style.transform = "none";
  const line = document.createElement("span"),
    marker = document.createElement("span");
  marker.style.cssText =
    "display:inline-block;width:0;height:0;vertical-align:baseline";
  line.append("█", marker);
  layer.replaceChildren(line);
  const box = layer.getBoundingClientRect();
  const baseline = marker.getBoundingClientRect().top - (box.top + box.height / 2);
  layer.textContent = text;
  layer.style.transform = transform;
  return baseline;
}

/**
 * Cadrega 2's run glyph (packages/renderer-ui/src/components/RunProgressGlyph.tsx),
 * ported as it was: block glyphs from ❘ to ▟ drawn one frame at a time, each
 * run with its own schedule of six scale variants (one run in twenty plays the
 * classic 120 ms cycle instead). It stands where Claude's app puts its spark,
 * at the head of the open views' live row.
 */
function useReducedMotion() {
  const [reduced, setReduced] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

export function RunProgressGlyph({
  active,
  runId,
  startedAt,
  className,
}: {
  active: boolean;
  runId: string | null;
  /** When the run began, so a remounted glyph resumes its schedule. */
  startedAt: number | null;
  className?: string;
}) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const layerRef = useRef<HTMLSpanElement>(null);
  const reducedMotion = useReducedMotion();
  const runKey = runId?.trim() || `started:${startedAt ?? "unknown"}`;
  const fallbackStartRef = useRef({ runKey, startedAtMs: Date.now() });
  if (fallbackStartRef.current.runKey !== runKey)
    fallbackStartRef.current = { runKey, startedAtMs: Date.now() };
  const startedAtMs =
    startedAt !== null && Number.isFinite(startedAt)
      ? startedAt
      : fallbackStartRef.current.startedAtMs;
  const mode = useMemo(() => runProgressMode(runKey), [runKey]);
  const initialVariant: RunProgressVariantId =
    mode === "classic"
      ? "classic"
      : runProgressMixedSegmentAt(runKey, 0).variantId;

  useEffect(() => {
    const host = hostRef.current;
    const layer = layerRef.current;
    if (!host || !layer) return undefined;

    if (!active || reducedMotion) {
      layer.textContent = "▚";
      layer.style.opacity = "1";
      layer.style.transform = `translateY(${(-inkCentre("▚", layer, layerBaseline(layer))).toFixed(2)}px)`;
      host.dataset.runProgressVariant = "static";
      return undefined;
    }

    // Thirty steps a second, not the display's every frame, and none while the page is hidden:
    // each step writes the layer's style only if it changed. At the display's rate it was a style
    // written 120 times a second, and the pill's glass measured itself after each (docs/shell.md,
    // «Quanto costa»).
    const STEP_MS = 1000 / 30;
    let frameId: number | null = null;
    let previousTransform = "";
    let previousGlyph = "";
    let baseline: number | undefined;
    let centre = 0;
    let previousVariant: RunProgressVariantId | null = null;
    let mixedSegment =
      mode === "mixed"
        ? runProgressMixedSegmentAt(
            runKey,
            Math.max(0, Date.now() - startedAtMs),
          )
        : null;

    const draw = () => {
      const runElapsedMs = Math.max(0, Date.now() - startedAtMs);
      let variantId: RunProgressVariantId = "classic";
      let variantElapsedMs = runElapsedMs;

      if (mode === "mixed") {
        if (
          !mixedSegment ||
          runElapsedMs < mixedSegment.startMs ||
          runElapsedMs >= mixedSegment.endMs
        )
          mixedSegment = runProgressMixedSegmentAt(runKey, runElapsedMs);
        variantId = mixedSegment.variantId;
        variantElapsedMs = runElapsedMs - mixedSegment.startMs;
      }

      const frame = runProgressFrame(variantId, variantElapsedMs);
      if (frame.glyph !== previousGlyph) {
        baseline ??= layerBaseline(layer);
        layer.textContent = frame.glyph;
        previousGlyph = frame.glyph;
        centre = inkCentre(frame.glyph, layer, baseline);
      }
      if (variantId !== previousVariant) {
        host.dataset.runProgressVariant = variantId;
        previousVariant = variantId;
      }
      // Moved onto the centre first, then scaled about it.
      const transform = `scale(${frame.scale.toFixed(3)}) translateY(${(-centre).toFixed(2)}px)`;
      if (transform !== previousTransform) {
        layer.style.transform = transform;
        previousTransform = transform;
      }
      frameId = document.hidden ? null : window.setTimeout(draw, STEP_MS);
    };
    const shown = () => {
      if (!document.hidden && frameId === null) draw();
    };

    layer.style.opacity = "1";
    draw();
    document.addEventListener("visibilitychange", shown);
    return () => {
      if (frameId !== null) window.clearTimeout(frameId);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [mode, active, reducedMotion, runKey, startedAtMs]);

  return (
    <span
      ref={hostRef}
      className={[
        "cadrega-progress-glyph",
        "cadrega-run-progress-glyph",
        active ? "cadrega-progress-glyph--active" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      data-cadrega-run-progress-glyph
      // Its steps move nothing around it: the pill's glass does not measure itself for them.
      data-glass-quiet=""
      data-run-progress-mode={mode}
      data-run-progress-variant={active ? initialVariant : "static"}
      aria-label={active ? "Running" : undefined}
      aria-hidden={active ? undefined : true}
    >
      <span
        ref={layerRef}
        className="cadrega-run-progress-glyph__layer"
        aria-hidden="true"
      >
        {active && !reducedMotion ? RUN_PROGRESS_GLYPHS[0] : "▚"}
      </span>
    </span>
  );
}
