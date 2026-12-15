import { t, useLocale } from "../../i18n";
import { IslandIcon } from "../icons";
import { Duration, OrbIn, RoundButton, Waveform, formatDuration, type OrbLevels, type OrbPhase } from "../parts";
import { PRIORITY, type ActivityAction, type ActivityContext, type ActivityInput } from "../types";

/**
 * A voice call: the person talking with a chat through Cadrega's voice (the
 * most important thing the island shows). It owns the island while it lasts:
 * compact, the orb and the duration on one side and the bars of whoever speaks
 * on the other; open, the orb, the chat, what happens, and the buttons.
 *
 *   connecting ──▶ live (speaking: none | person | voice; muted; speaker off) ──▶ ending ──▶ ended
 *        └──────────────────────────▶ failed
 */
export type CallPhase = "connecting" | "live" | "ending" | "ended" | "failed";
export type CallTalker = "none" | "person" | "voice";

export interface CallData {
  phase: CallPhase;
  /** The chat the call talks to. */
  title: string;
  /** The voice's name (Cove, Eve…) and its engine (Codex, Grok…). */
  voice?: string;
  engine?: string;
  /** When the call went live (ms). */
  startedAt?: number | null;
  /** When it ended, to freeze the duration. */
  endedAt?: number | null;
  /** The microphone is off: the voice cannot hear the person. */
  muted: boolean;
  /** The voice is heard (false: its sound is off). */
  speaker: boolean;
  /** Who speaks now. */
  talker: CallTalker;
  /** Read every frame for the bars and the orb: 0–1 microphone and playback. */
  levels?: () => OrbLevels;
  /** Why it failed. */
  error?: string;
}

export interface CallHandlers {
  onMute?: (muted: boolean) => void;
  onSpeaker?: (speaker: boolean) => void;
  onEnd?: () => void;
  onOpen?: () => void;
}

export const CALL_ACTIONS = { speaker: "speaker", mute: "mute", open: "open", end: "end" } as const;

/** The orb's phase for a call's phase. */
export function orbPhase(phase: CallPhase): OrbPhase {
  return phase === "connecting" ? "starting" : phase === "live" ? "active" : phase === "ending" ? "stopping" : "inactive";
}

/** One line on what happens in the call, as the card and the screen reader say it. */
export function callStatus(d: CallData, now = Date.now()): string {
  const voice = d.voice ?? t("island.call.theVoiceLower");
  switch (d.phase) {
    case "connecting":
      return d.voice ? t("island.call.connectingTo", { voice: d.voice }) : t("island.call.connecting");
    case "ending":
      return t("island.call.ending");
    case "ended":
      return d.startedAt ? t("island.call.endedDuration", { duration: formatDuration((d.endedAt ?? now) - d.startedAt) }) : t("island.call.ended");
    case "failed":
      return d.error ?? t("island.call.failedDefault");
    case "live":
      if (d.muted) return t("island.call.mutedStatus", { voice });
      if (d.talker === "voice") return t("island.call.voiceSpeaking", { voice: d.voice ?? t("island.call.theVoiceTitle") });
      if (d.talker === "person") return t("island.call.listening");
      return [d.voice, d.engine].filter(Boolean).join(" · ") || t("island.call.onTheLine");
  }
}

function CallLeading({ ctx, orbSize }: { ctx: ActivityContext<CallData>; orbSize: number }) {
  const d = ctx.data;
  return (
    <span className="isl-call-lead">
      <OrbIn size={orbSize} phase={orbPhase(d.phase)} levels={d.levels} muted={d.muted} reducedMotion={ctx.reducedMotion} />
      {d.phase === "live" && d.startedAt ? (
        <Duration since={d.startedAt} className="isl-call-time" />
      ) : d.phase === "connecting" ? (
        <span className="isl-call-time isl-dots">
          <i />
          <i />
          <i />
        </span>
      ) : d.phase === "ended" && d.startedAt ? (
        <Duration since={d.startedAt} until={d.endedAt ?? d.startedAt} className="isl-call-time is-still" />
      ) : null}
    </span>
  );
}

function CallTrailing({ ctx }: { ctx: ActivityContext<CallData> }) {
  const d = ctx.data;
  if (d.phase === "failed") return <IslandIcon name="alert" size={16} className="isl-tone-danger" />;
  if (d.phase === "ended" || d.phase === "ending") return <IslandIcon name="phone-down" size={18} className="isl-tone-danger" />;
  if (d.phase === "live" && d.muted) return <IslandIcon name="mic-off" size={16} className="isl-tone-danger" />;
  return (
    <Waveform
      levels={d.levels}
      talker={d.phase === "live" ? d.talker : "none"}
      live={d.phase === "live"}
      reducedMotion={ctx.reducedMotion}
      className={d.phase === "connecting" ? "is-waiting" : ""}
    />
  );
}

function CallMinimal({ ctx }: { ctx: ActivityContext<CallData> }) {
  const d = ctx.data;
  if (d.phase === "live" && d.muted)
    return (
      <span className="isl-call-min is-muted">
        <IslandIcon name="mic-off" size={16} />
      </span>
    );
  return <OrbIn size={26} phase={orbPhase(d.phase)} levels={d.levels} muted={d.muted} reducedMotion={ctx.reducedMotion} />;
}

function CallCard({ ctx }: { ctx: ActivityContext<CallData> }) {
  useLocale();
  const d = ctx.data;
  const actions = ctx.activity.actions ?? [];
  const over = d.phase === "ended" || d.phase === "failed";
  return (
    <div className="isl-call" data-phase={d.phase} data-talker={d.talker} data-muted={d.muted || undefined}>
      <div className="isl-head">
        <OrbIn size={48} phase={orbPhase(d.phase)} levels={d.levels} muted={d.muted} reducedMotion={ctx.reducedMotion} />
        <div className="isl-titles">
          <div className="isl-title">{d.title}</div>
          <div className="isl-sub isl-call-status" key={`${d.phase}-${d.talker}-${d.muted}`}>
            {callStatus(d)}
          </div>
        </div>
        <div className="isl-head-end">
          {d.phase === "live" && d.startedAt ? <Duration since={d.startedAt} className="isl-call-clock" /> : null}
        </div>
      </div>
      {!over ? (
        <Waveform
          levels={d.levels}
          talker={d.phase === "live" ? d.talker : "none"}
          live={d.phase === "live"}
          reducedMotion={ctx.reducedMotion}
          bars={56}
          height={30}
          barWidth={3}
          gap={2.6}
          className={`isl-call-wave ${d.phase === "connecting" ? "is-waiting" : ""}`}
        />
      ) : null}
      {!over ? (
        <div className="isl-round-row" data-isl-interactive>
          {actions.map((a) => (
            <RoundButton key={a.id} action={a} ctx={ctx} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The call as an activity. Push it again (same id) whenever the call changes;
 * a change of phase pops the card open for a moment.
 */
export function callActivity(id: string, data: CallData, handlers: CallHandlers = {}, previous?: CallData): ActivityInput<CallData> {
  const live = data.phase === "live";
  const busy = data.phase === "connecting" || live;
  const actions: ActivityAction[] = [
    {
      id: CALL_ACTIONS.speaker,
      label: data.speaker ? t("island.call.muteAudio") : t("island.call.unmuteAudio"),
      icon: data.speaker ? "speaker" : "speaker-off",
      tone: "toggle",
      pressed: data.speaker,
      disabled: !busy,
      run: () => handlers.onSpeaker?.(!data.speaker),
    },
    {
      id: CALL_ACTIONS.mute,
      label: data.muted ? t("island.call.unmuteMic") : t("island.call.muteMic"),
      icon: data.muted ? "mic-off" : "mic",
      tone: "toggle",
      pressed: data.muted,
      disabled: !busy,
      run: () => handlers.onMute?.(!data.muted),
    },
    ...(handlers.onOpen
      ? [{ id: CALL_ACTIONS.open, label: t("island.call.openChat"), icon: "chat", run: () => handlers.onOpen?.() } satisfies ActivityAction]
      : []),
    {
      id: CALL_ACTIONS.end,
      label: t("island.call.endCall"),
      icon: "phone-down",
      tone: "danger",
      disabled: !busy,
      collapses: false,
      run: () => handlers.onEnd?.(),
    },
  ];
  const phaseChanged = !!previous && previous.phase !== data.phase;
  const over = data.phase === "ended" || data.phase === "failed";
  return {
    id,
    kind: "call",
    priority: PRIORITY.call,
    label: t("island.call.activityLabel", { title: data.title, status: callStatus(data) }),
    tone: data.phase === "failed" ? "danger" : live && data.muted ? "danger" : "voice",
    data,
    actions,
    // While it lasts it stays; once over it says so for a moment and goes.
    persistent: !over,
    ttlMs: over ? 2600 : undefined,
    dismissible: over,
    alert: !previous || phaseChanged ? { ms: over ? 2400 : 2600, mode: "peek" } : undefined,
    assertive: data.phase === "failed",
    realert: phaseChanged && data.phase !== "live",
    shape: "card",
    render: {
      leading: (ctx) => <CallLeading ctx={ctx} orbSize={22} />,
      trailing: (ctx) => <CallTrailing ctx={ctx} />,
      minimal: (ctx) => <CallMinimal ctx={ctx} />,
      expanded: (ctx) => <CallCard ctx={ctx} />,
    },
  };
}
