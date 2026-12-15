import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { t, useT } from "../i18n";
import { useArming } from "../pill/ConsentButton";
import { IslandIcon } from "./icons";
import { actionNeedsArming } from "../notch/model";
import { actionFace, type ActivityAction, type ActivityContext, type IslandTone } from "./types";

/* ── Slots ───────────────────────────────────────────────────────────────── */

/** The voice orb's phases, as voice/orb.ts names them. */
export type OrbPhase = "inactive" | "starting" | "active" | "stopping";
export interface OrbLevels {
  /** 0–1, the person's microphone. */
  mic: number;
  /** 0–1, the voice playing back. */
  out: number;
}
/**
 * Where Cadrega's voice orb goes: the host passes a function that draws it at a
 * size (voice/VoiceOrb.tsx, `mini`, inside a box of that size). Without one the
 * island draws its own small level orb.
 */
export type OrbSlot = (props: { size: number; phase: OrbPhase; levels?: () => OrbLevels; muted: boolean }) => ReactNode;

export interface IslandSlots {
  orb?: OrbSlot;
  /** False: the island's buttons are not reached by Tab and a press leaves the focus where it was. */
  focusable?: boolean;
  /** False while the window is out of sight (`away`, the page hidden): no button arms then. */
  inSight?: boolean;
  /** The queue's own clock (the one `ctx.clock` is told in), for the time ring. */
  now?: () => number;
  /** Brings the next waiting activity in front (the capsule's «+N»). */
  next?: () => void;
  /** How wide the capsule's line may be, in px: the column it sits on, less its margins. */
  room?: number;
}
export const IslandSlotsContext = createContext<IslandSlots>({});
export const useIslandSlots = () => useContext(IslandSlotsContext);

/* ── Time ────────────────────────────────────────────────────────────────── */

/** The clock, re-read every `ms` while mounted (the island's durations). */
export function useNow(ms = 1000, active = true) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    // Aligned on the second, so two durations on screen tick together.
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(
        () => {
          setNow(Date.now());
          schedule();
        },
        ms - (Date.now() % ms) + 4,
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, [ms, active]);
  return now;
}

/** 0:08, 4:12, 1:02:09. */
export function formatDuration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function Duration({ since, until, className = "" }: { since: number; until?: number; className?: string }) {
  const now = useNow(1000, until === undefined);
  return <span className={`isl-num ${className}`}>{formatDuration((until ?? now) - since)}</span>;
}

/* ── Levels ──────────────────────────────────────────────────────────────── */

/** Runs `draw` every frame while `active`, the page shows and motion is allowed. */
function useFrames(active: boolean, draw: (now: number) => void) {
  const latest = useRef(draw);
  latest.current = draw;
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const loop = (now: number) => {
      latest.current(now);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [active]);
}

/**
 * The call's bars: the file's «Wave» (1.5 px bars, 1 px apart, round ends),
 * driven by the levels when there are any, or breathing softly when not. The
 * bars follow whoever speaks: the voice in --isl-voice, the person in --isl-you.
 */
export function Waveform({
  levels,
  talker,
  bars = 14,
  height = 14,
  barWidth = 1.5,
  gap = 1,
  live = true,
  reducedMotion = false,
  className = "",
}: {
  levels?: () => OrbLevels;
  talker: "none" | "person" | "voice";
  bars?: number;
  height?: number;
  barWidth?: number;
  gap?: number;
  live?: boolean;
  reducedMotion?: boolean;
  className?: string;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const smooth = useRef<number[]>([]);
  useFrames(live && !reducedMotion, (now) => {
    const el = box.current;
    if (!el) return;
    const l = levels?.() ?? { mic: 0, out: 0 };
    const level = talker === "person" ? l.mic : talker === "voice" ? l.out : Math.max(l.mic, l.out) * 0.6;
    const kids = el.children;
    for (let i = 0; i < kids.length; i++) {
      // A travelling shape so the bars never move in lockstep, scaled by the level.
      const phase = now / 160 + i * 0.85;
      const shape = 0.55 + 0.45 * Math.sin(phase) * Math.sin(phase * 0.37 + i);
      const idle = 0.12 + 0.06 * Math.sin(now / 520 + i * 0.6);
      const want = Math.max(idle, Math.min(1, level * 1.25) * (0.35 + 0.65 * Math.abs(shape)));
      const prev = smooth.current[i] ?? idle;
      // Fast up, slower down, as a meter.
      const next = prev + (want - prev) * (want > prev ? 0.45 : 0.18);
      smooth.current[i] = next;
      (kids[i] as HTMLElement).style.transform = `scaleY(${next.toFixed(3)})`;
    }
  });
  return (
    <span
      ref={box}
      className={`isl-wave ${className}`}
      data-talker={talker}
      style={{ height, gap, ["--isl-bar" as string]: `${barWidth}px` }}
      aria-hidden="true"
    >
      {Array.from({ length: bars }, (_, i) => (
        <i key={i} style={reducedMotion || !live ? { transform: `scaleY(${0.25 + 0.5 * Math.abs(Math.sin(i * 1.7))})` } : undefined} />
      ))}
    </span>
  );
}

/** The island's own orb when the host gives none: a disc that swells with the levels. */
export function LevelOrb({
  size,
  phase,
  levels,
  muted,
  reducedMotion = false,
}: {
  size: number;
  phase: OrbPhase;
  levels?: () => OrbLevels;
  muted: boolean;
  reducedMotion?: boolean;
}) {
  const disc = useRef<HTMLSpanElement>(null);
  const smooth = useRef(0);
  useFrames(phase === "active" && !reducedMotion, (now) => {
    const l = levels?.() ?? { mic: 0, out: 0 };
    const want = Math.max(l.out, muted ? 0 : l.mic * 0.7);
    smooth.current += (want - smooth.current) * (want > smooth.current ? 0.3 : 0.08);
    const breath = 0.015 * Math.sin(now / 940);
    const el = disc.current;
    if (el) {
      el.style.transform = `scale(${(0.82 + breath + smooth.current * 0.2).toFixed(4)})`;
      el.style.setProperty("--isl-orb-turn", `${((now / 9000) % 1).toFixed(4)}turn`);
    }
  });
  return (
    <span className="isl-orb" data-phase={phase} style={{ width: size, height: size }} aria-hidden="true">
      <span ref={disc} className="isl-orb-disc" />
    </span>
  );
}

/** Puts the host's orb in a box of `size`, or the island's own. */
export function OrbIn(props: { size: number; phase: OrbPhase; levels?: () => OrbLevels; muted: boolean; reducedMotion?: boolean }) {
  const { orb } = useIslandSlots();
  return orb ? (
    <span className="isl-orb-slot" style={{ width: props.size, height: props.size }}>
      {orb(props)}
    </span>
  ) : (
    <LevelOrb {...props} />
  );
}

/* ── Marks ───────────────────────────────────────────────────────────────── */

/** Orchestra's mark (OrchestraMark.tsx): a squircle ring that breathes into a circle and turns, while at work. */
export const BEAT_PATHS = {
  squircle: "M12 3c7.2 0 9 1.8 9 9s-1.8 9-9 9-9-1.8-9-9 1.8-9 9-9",
  circle: "M12 3c4.97 0 9 4.03 9 9s-4.03 9-9 9-9-4.03-9-9 4.03-9 9-9",
} as const;

export function BeatMark({ size = 18, working, className = "" }: { size?: number; working: boolean; className?: string }) {
  return (
    <svg className={`isl-beat ${className}`} data-working={working || undefined} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={BEAT_PATHS.squircle} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
    </svg>
  );
}

/** A chat at work: an arc that turns; done and failed are drawn still. */
export function RunGlyph({ state, size = 18 }: { state: "working" | "waiting" | "done" | "failed"; size?: number }) {
  if (state === "done") return <IslandIcon name="check-circle" size={size} className="isl-tone-ok" />;
  if (state === "failed") return <IslandIcon name="x-circle" size={size} className="isl-tone-danger" />;
  return (
    <svg className="isl-run" data-state={state} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeOpacity={0.22} strokeWidth={2.4} />
      <path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" />
    </svg>
  );
}

/* ── Buttons ─────────────────────────────────────────────────────────────── */

/**
 * Every button of the island, one rule (the owner's reviewer, 18 November): a press acts on
 * what was drawn when it was pressed. The button arms for exactly what it shows — the
 * activity, its occurrence (`seq`) and the action's face (`actionFace`: words, state, the
 * amount or the approval it stands for) — and takes a press only once it has been on screen
 * with it for 500 ms (pill/ConsentButton.tsx `useArming`, the pill's own rule). The press then
 * goes to `ctx.press` with the action as drawn, which acts only if the queue still holds that
 * occurrence with that face (Island.tsx). Anything changed: nothing happens, and the button
 * arms again for the new content.
 */
export function IslandButton({
  action,
  ctx,
  className,
  style,
  children,
  label,
  accent,
  face,
}: {
  action: ActivityAction;
  ctx: ActivityContext<any>;
  className: string;
  /** The activity's tone, for a primary button's colour. */
  accent?: IslandTone;
  /** How the button is drawn where its place decides it (the card's first button is the full one). */
  face?: "primary" | "secondary";
  style?: React.CSSProperties;
  children: ReactNode;
  /** For a button that shows no words (the call's round ones). */
  label?: string;
}) {
  const { focusable = true, inSight = true } = useIslandSlots();
  const armed = useArming(`${ctx.activity.id}#${ctx.activity.seq}\u0000${actionFace(action)}`, inSight);
  const guarded = actionNeedsArming(action.id);
  const pressed = useRef<(() => void) | null>(null);
  const toggle = action.tone === "toggle";
  return (
    <button
      type="button"
      tabIndex={focusable ? undefined : -1}
      className={className}
      data-tone={action.tone ?? "default"}
      data-accent={accent}
      data-face={face}
      data-action={action.id}
      data-on={(toggle && action.pressed) || undefined}
      data-arming={guarded || undefined}
      aria-pressed={toggle ? !!action.pressed : undefined}
      aria-label={label}
      title={label}
      disabled={action.disabled}
      style={style}
      onPointerDown={(e) => {
        if (e.button === 0) pressed.current = () => ctx.press(action);
      }}
      onPointerCancel={() => { pressed.current = null; }}
      onClick={(e) => {
        e.stopPropagation();
        const fire = pressed.current ?? (e.detail === 0 ? () => ctx.press(action) : null);
        pressed.current = null;
        if (!guarded || armed()) fire?.();
      }}
    >
      {children}
    </button>
  );
}

/** The call's round buttons (the file's 52 px circles): white when on, grey at rest, red to end. */
export function RoundButton({ action, ctx, size = 52 }: { action: ActivityAction; ctx: ActivityContext<any>; size?: number }) {
  return (
    <IslandButton key={actionFace(action)} action={action} ctx={ctx} className="isl-round" label={action.label} style={{ width: size, height: size }}>
      <IslandIcon name={action.icon ?? "sparkle"} size={Math.round(size * 0.44)} />
    </IslandButton>
  );
}

/** The notices' pill buttons (the file's 43 px «Button Group»). */
export function PillButton({ action, ctx, tone, className = "" }: { action: ActivityAction; ctx: ActivityContext<any>; tone?: IslandTone; className?: string }) {
  return (
    <IslandButton key={actionFace(action)} action={action} ctx={ctx} className={`isl-pill ${className}`.trim()} accent={tone}>
      {action.icon ? <IslandIcon name={action.icon} size={16} /> : null}
      <span>{action.label}</span>
    </IslandButton>
  );
}

/** The compact pill's one action, small, on its right («Apri»): it acts without opening the card. */
export function SmallButton({ action, ctx, tone }: { action: ActivityAction; ctx: ActivityContext<any>; tone?: IslandTone }) {
  return (
    <IslandButton key={actionFace(action)} action={action} ctx={ctx} className="isl-small" accent={tone}>
      {action.label}
    </IslandButton>
  );
}

/** The compact action of an activity, if it has one. */
export const compactAction = (ctx: ActivityContext<any>) => (ctx.activity.actions ?? []).find((a) => a.compact && !a.disabled);

/** The small × on a card the person may dismiss: an action of its own, under the same rule. */
export const DISMISS: ActivityAction = {
  id: "dismiss",
  get label() {
    return t("common.close");
  },
  icon: "x",
};

export function CloseButton({ ctx, className = "isl-close", size = 14 }: { ctx: ActivityContext<any>; className?: string; size?: number }) {
  const t = useT();
  const pressed = useRef<(() => void) | null>(null);
  const { focusable = true } = useIslandSlots();
  if (!ctx.activity.dismissible) return null;
  return (
    <button type="button" className={className} tabIndex={focusable ? undefined : -1} aria-label={t("common.close")} title={t("common.close")}
      onPointerDown={(e) => { if (e.button === 0) pressed.current = ctx.dismiss; }}
      onPointerCancel={() => { pressed.current = null; }}
      onClick={(e) => {
        e.stopPropagation();
        const close = pressed.current ?? (e.detail === 0 ? ctx.dismiss : null);
        pressed.current = null;
        close?.();
      }}>
      <IslandIcon name="x" size={size} />
    </button>
  );
}
