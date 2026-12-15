import { useEffect, useRef, useState } from "react";
import { Orb, type OrbPhase } from "./orb";
import { flatBackground, type OrbLook } from "./looks";
import type { VoiceLevels } from "./session";

const SILENT: VoiceLevels = { mic: 0, out: 0 };
const FIRST: OrbLook = { type: "mist", palette: "sky" };

/**
 * The orb on its own canvas, drawn every frame from the call's levels, in the
 * voice's look. It draws only while it is on screen and the window shows; with
 * reduced motion its texture holds still. Without WebGL2 it is a still disc in
 * the look's colours.
 */
export function VoiceOrb({
  phase,
  levels,
  look = FIRST,
  mini = false,
  className = "",
}: {
  phase: OrbPhase;
  levels?: () => VoiceLevels;
  look?: OrbLook;
  mini?: boolean;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ phase, levels, look });
  live.current = { phase, levels, look };
  const orb = useRef<Orb | null>(null);
  const [flat, setFlat] = useState(false);
  useEffect(() => {
    const element = canvas.current!;
    const current = new Orb(element, mini, live.current.look);
    if (!current.ok) {
      // No kind builds here: let the context go, then the still disc.
      current.dispose();
      setFlat(true);
      return;
    }
    orb.current = current;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const onMotion = () => {
      current.reduced = motion.matches;
    };
    onMotion();
    let frame = 0,
      running = false,
      seen = true;
    const draw = (now: number) => {
      current.phase = live.current.phase;
      current.frame(live.current.levels?.() ?? SILENT, now);
      frame = requestAnimationFrame(draw);
    };
    // Off screen (a settings page scrolled away) or in a hidden window: no frames.
    const update = () => {
      const showing = seen && document.visibilityState === "visible";
      if (showing && !running) {
        running = true;
        current.resume();
        frame = requestAnimationFrame(draw);
      } else if (!showing && running) {
        running = false;
        cancelAnimationFrame(frame);
      }
    };
    const observer = new IntersectionObserver((entries) => {
      seen = entries[entries.length - 1]!.isIntersecting;
      update();
    });
    observer.observe(element);
    motion.addEventListener("change", onMotion);
    // Outside the front-only rule: the page's visibility, no key and no pointer.
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      motion.removeEventListener("change", onMotion);
      document.removeEventListener("visibilitychange", update);
      orb.current = null;
      current.dispose();
    };
  }, [mini]);
  useEffect(() => {
    orb.current?.setLook(look);
  }, [look.type, look.palette]);
  return flat ? (
    <span
      className={`voice-orb is-flat ${mini ? "is-mini" : ""} ${className}`}
      style={{ background: flatBackground(look.palette) }}
      aria-hidden="true"
    />
  ) : (
    <canvas ref={canvas} className={`voice-orb ${mini ? "is-mini" : ""} ${className}`} aria-hidden="true" />
  );
}
