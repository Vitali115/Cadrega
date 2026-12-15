import { useEffect, useRef, useState } from "react";
import { SmoothText, rollingDeps } from "./smoothTextModel";

/**
 * While `active`, returns `text` a few characters behind and catches up on
 * every animation frame. The delay stays near CATCH_UP_MS whatever the rate.
 * What is still pending when `active` ends keeps rolling to the last character.
 * The arithmetic is SmoothText's (smoothTextModel.ts); this drives it.
 */
export function useSmoothText(text: string, active: boolean): string {
  const reduced = useRef(
    typeof matchMedia === "function" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches,
  ).current;
  const model = useRef<SmoothText>(null);
  if (!model.current) model.current = new SmoothText(text, reduced);
  const [, paint] = useState(0);
  const frame = useRef(0);
  const pending = model.current.take(text, active);
  useEffect(() => {
    if (!pending) return;
    const smooth = model.current!;
    smooth.start(performance.now());
    const step = (now: number) => {
      const { painted, more } = smooth.frame(now);
      if (painted) paint((n) => n + 1);
      if (more) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, rollingDeps(model.current, pending));
  return model.current.shown(text);
}
