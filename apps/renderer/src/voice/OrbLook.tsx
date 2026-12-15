import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../ui";
import { VoiceOrb } from "./VoiceOrb";
import { STILL_TIMES, drawStill } from "./orb";
import { STILLS_RESTORED, flatBackground, previewLevels, type OrbLook } from "./looks";
import { useT } from "../i18n";

export interface LookVoice {
  id: string;
  name: string;
  /** The voice's own words (Codex's, xAI's), or what it is. */
  words?: string;
}

const levels = { mic: 0, out: 0 };
const preview = () => previewLevels(performance.now() / 1000, levels);

/** prefers-reduced-motion, followed while the page is open. */
function useReducedMotion() {
  const [reduced, setReduced] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => setReduced(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  return reduced;
}

/**
 * One look as a small orb, drawn once by the shared context (orb.ts: one
 * context for every swatch, whatever their number); under the pointer it moves.
 * Without WebGL2, or when the shared context cannot draw, the look's flat disc.
 */
export function Swatch({ look, size }: { look: OrbLook; size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [flat, setFlat] = useState(false);
  // The look the loop under the pointer draws: always the latest, not the one it started with.
  const latest = useRef(look);
  latest.current = look;
  // The look a draw last failed for: flat stays for it, and goes for a new one.
  const failed = useRef<string | null>(null);
  const [retry, setRetry] = useState(0);
  const key = `${look.type}:${look.palette}`;
  useLayoutEffect(() => {
    if (!canvas.current) {
      // Flat after a failed draw: a new look, or the shared context back, tries the canvas again.
      if (flat && failed.current !== key) setFlat(false);
      return;
    }
    const drawn = drawStill(canvas.current, look);
    failed.current = drawn ? null : key;
    if (drawn === flat) setFlat(!drawn);
  }, [key, flat, retry]);
  // Under the pointer, the swatch comes alive: one draw a frame, in the shared context.
  const hover = useRef(0);
  const start = () => {
    if (flat || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t0 = performance.now();
    const step = (now: number) => {
      if (!canvas.current) return;
      const shown = latest.current;
      drawStill(canvas.current, shown, STILL_TIMES[shown.type] + ((now - t0) / 1000) * 1.6);
      hover.current = requestAnimationFrame(step);
    };
    hover.current = requestAnimationFrame(step);
  };
  const stop = () => {
    cancelAnimationFrame(hover.current);
    hover.current = 0;
    if (canvas.current) drawStill(canvas.current, latest.current);
  };
  useEffect(() => () => cancelAnimationFrame(hover.current), []);
  // The shared context given back after a loss: a flat swatch draws again.
  useEffect(() => {
    const back = () => {
      failed.current = null;
      setRetry((n) => n + 1);
    };
    globalThis.addEventListener?.(STILLS_RESTORED, back);
    return () => globalThis.removeEventListener?.(STILLS_RESTORED, back);
  }, []);
  return (
    <span className="voice-swatch-art" style={{ width: size, height: size }} onPointerEnter={start} onPointerLeave={stop}>
      {flat ? (
        <span className="voice-swatch-flat" style={{ background: flatBackground(look.palette) }} />
      ) : (
        <canvas ref={canvas} style={{ width: size, height: size }} aria-hidden="true" />
      )}
    </span>
  );
}

/**
 * The voice on the scene's stage: its orb, live, with a made-up conversation (no
 * sound; still with reduced motion), the arrows beside it that go through the
 * voices, and its name and words under it. The only live orb of the page: every
 * other one is a still of the shared context.
 */
export function OrbStage({
  look,
  voices,
  voice,
  onVoice,
}: {
  look: OrbLook;
  voices: LookVoice[];
  voice: string;
  onVoice: (id: string) => void;
}) {
  const t = useT();
  const reduced = useReducedMotion();
  const index = voices.findIndex((v) => v.id === voice),
    current = voices[index],
    name = current?.name ?? (voice ? voice[0]!.toUpperCase() + voice.slice(1) : t("voice.orb.noVoice"));
  const move = (step: number) => {
    if (voices.length < 2) return;
    onVoice(voices[((index < 0 ? 0 : index) + step + voices.length) % voices.length]!.id);
  };
  return (
    <div
      className="voice-scene"
      tabIndex={0}
      role="group"
      aria-label={t("voice.orb.stageAria", { name })}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          move(e.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <button
        type="button"
        className="voice-scene-step is-prev"
        aria-label={t("voice.orb.prevVoice")}
        title={t("voice.orb.prevVoice")}
        tabIndex={-1}
        disabled={voices.length < 2}
        onClick={() => move(-1)}
      >
        <Icon name="stChevronRight" />
      </button>
      <div className="voice-scene-orb">
        <VoiceOrb look={look} phase="active" levels={reduced ? undefined : preview} />
      </div>
      <button
        type="button"
        className="voice-scene-step is-next"
        aria-label={t("voice.orb.nextVoice")}
        title={t("voice.orb.nextVoice")}
        tabIndex={-1}
        disabled={voices.length < 2}
        onClick={() => move(1)}
      >
        <Icon name="stChevronRight" />
      </button>
      <div className="voice-scene-name">{name}</div>
      <div className="voice-scene-words">{current?.words ?? " "}</div>
    </div>
  );
}
