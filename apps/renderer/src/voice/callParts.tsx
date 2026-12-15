import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation, RealtimeEngine, VoiceEngineStatus, VoiceTranscriptEntry } from "@cadrega/contracts";
import { Icon, useCell, useConversation } from "../ui";
import { BotMark, lookOf } from "../bots/BotMark";
import type { BotAvatarState } from "../bots/BotAvatar3d";
import { VoiceOrb } from "./VoiceOrb";
import { ORB_PALETTE_INFO, resolveLook, type OrbLook } from "./looks";
import { voiceSettings } from "./settings";
import { voiceEngines } from "./engines";
import { callStore, shownEntries, type CallUiState, type LiveEntry } from "./callStore";
import { ENGINE_NAMES, LANGUAGES, SPEEDS, cap, clampSpeed, inkOn, speedLabel } from "./callFormat";
import type { VoiceLanguage, VoiceLevels } from "./session";
import { botFill, botTint, useLightTheme } from "./callTint";
import { t, useT } from "../i18n";

export { botFill, botTint, useLightTheme };

/**
 * The pieces every drawing of a call shares (Voce & Chiamate 3.5): who the call is with and
 * in which colour, the waveform, the conversation's bubbles, the voice mixer, the icons the
 * app's set does not have. The pill, a call's card in the timeline and the Bot's section are
 * made of them.
 */

// ------------------------------------------------------------------- icons

const PATHS: Record<string, ReactNode> = {
  phone: <path d="M6.2 3.9 8.7 3.4Q9.5 3.3 9.8 4L11 7Q11.3 7.7 10.7 8.2L9.3 9.4Q10.9 12.9 14.6 14.7L15.8 13.3Q16.3 12.7 17 13L20 14.2Q20.7 14.5 20.6 15.3L20.1 17.8Q19.9 18.6 19.1 18.6Q11.9 18.3 7.8 14.2Q5.6 11.9 5.4 4.9Q5.4 4.1 6.2 3.9Z" />,
  hangup: <path d="M3.3 13.6Q2.6 12.4 3.6 11.4Q7 8.4 12 8.4Q17 8.4 20.4 11.4Q21.4 12.4 20.7 13.6L19.8 15.1Q19.3 15.9 18.4 15.6L15.9 14.7Q15.2 14.4 15.2 13.7V12.2Q13.7 11.7 12 11.7Q10.3 11.7 8.8 12.2V13.7Q8.8 14.4 8.1 14.7L5.6 15.6Q4.7 15.9 4.2 15.1Z" />,
  caption: (
    <>
      <path d="M5.6 4.6H18.4Q20.6 4.6 20.6 6.8V14.4Q20.6 16.6 18.4 16.6H12.4L8.2 19.9V16.6H5.6Q3.4 16.6 3.4 14.4V6.8Q3.4 4.6 5.6 4.6Z" />
      <path d="M7.6 9.2H16.4M7.6 12.2H13.4" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7.2H11.2M15.6 7.2H20M4 16.8H8.4M12.8 16.8H20" />
      <circle cx="13.4" cy="7.2" r="2.2" />
      <circle cx="10.6" cy="16.8" r="2.2" />
    </>
  ),
  retry: <path d="M19.4 12A7.4 7.4 0 1 1 16.9 6.5M17.2 3.4V6.9H13.7" />,
  warn: (
    <>
      <path d="M12 4.2 20.6 19H3.4Z" />
      <path d="M12 10V14M12 16.6V16.7" />
    </>
  ),
};
/** A call's own icon, drawn like the app's (24 px box, 1.6 stroke). */
export function CallIcon({ name, className = "" }: { name: keyof typeof PATHS | string; className?: string }) {
  return (
    <svg className={`icon vc-icon ${className}`} data-icon={name} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

// ---------------------------------------------------------------- identity

export interface CallIdentity {
  conversation: Conversation | undefined;
  /** The Bot's name, or the chat's title. */
  title: string;
  bot: boolean;
  /** The colour the waveform, the halo and the marks take. */
  tint: string;
  /** A Bot's call: the fill of the person's bubbles, and the ink on it; none: the tint's wash. */
  bubble?: string;
  bubbleInk?: string;
  look: OrbLook;
}
/** Who the call is with, and in which colour: the Bot's own, or the voice's orb's. */
export function useCallIdentity(client: Client, state: Pick<CallUiState, "conversationId" | "ringing" | "engine" | "voice" | "call">): CallIdentity {
  const t = useT();
  const conversation = useConversation(client, state.conversationId ?? state.call?.conversationId ?? undefined);
  const settings = useCell(voiceSettings(client).state);
  useEffect(() => void voiceSettings(client).load(), [client]);
  const light = useLightTheme();
  const engine = state.engine ?? state.call?.engine ?? settings.realtime.engine,
    voice = state.voice || state.call?.voice || (engine === "codex" ? settings.voice : (settings.realtime.voices[engine] ?? ""));
  const { type, palette } = resolveLook(settings, engine, voice || "default");
  const look = useMemo(() => ({ type, palette }), [type, palette]);
  const bot = conversation?.bot && !conversation.group ? conversation.bot : undefined;
  const orbTint = light ? ORB_PALETTE_INFO[palette].deep : ORB_PALETTE_INFO[palette].mid;
  const tint = (bot ? botTint(bot.color, bot.shape, light) : state.ringing ? botTint(state.ringing.botColor, undefined, light) : undefined) ?? orbTint;
  const bubble = bot ? botFill(bot.color, bot.shape, light) : undefined;
  return {
    conversation,
    title: bot?.name || state.ringing?.botName || conversation?.title || t("voice.chatTitle"),
    bot: !!bot || (!!state.ringing && !conversation),
    tint,
    ...(bubble ? { bubble, bubbleInk: inkOn(bubble) } : {}),
    look,
  };
}

const AVATAR_STATE: Record<string, BotAvatarState> = { connecting: "waiting", ending: "idle", failed: "failed", ringing: "sending" };
/** The Bot's face as the call goes: listening, speaking, at work. */
export function callAvatarState(state: Pick<CallUiState, "phase" | "talker" | "working">): BotAvatarState {
  if (state.phase !== "live") return AVATAR_STATE[state.phase] ?? "idle";
  if (state.working) return "working";
  return state.talker === "assistant" ? "streaming" : state.talker === "user" ? "receiving" : "idle";
}

/** The call's face: the Bot (its Cubo, in its own colour) or the voice's live orb. */
export function CallAvatar({
  identity,
  state,
  size,
  levels,
}: {
  identity: CallIdentity;
  state: Pick<CallUiState, "phase" | "talker" | "working">;
  size: number;
  levels?: () => VoiceLevels;
}) {
  const bot = identity.conversation?.bot;
  return (
    <span className="vc-avatar" style={{ width: size, height: size }} data-kind={bot ? "bot" : "orb"}>
      {bot ? (
        <BotMark look={lookOf(bot)} size={size} state={callAvatarState(state)} live={state.phase === "live"} seed={identity.conversation!.id} />
      ) : (
        <VoiceOrb mini look={identity.look} phase={state.phase === "connecting" ? "starting" : state.phase === "ending" ? "stopping" : "active"} levels={state.phase === "live" ? levels : undefined} />
      )}
    </span>
  );
}

// ---------------------------------------------------------------- waveform

const BAR_SHAPE = [0.42, 0.7, 0.55, 0.95, 0.62, 1, 0.5, 0.82, 0.46, 0.68, 0.38];
/** The bars' heights for one frame, 0.12–1 each: at rest a low line, in speech a wave that travels. */
export function waveHeights(level: number, seconds: number, bars: number, into: number[] = []): number[] {
  const loud = Math.min(1, Math.max(0, level));
  for (let i = 0; i < bars; i++) {
    const shape = BAR_SHAPE[i % BAR_SHAPE.length]!,
      wobble = 0.55 + 0.45 * Math.sin(seconds * 7.2 + i * 1.37) * Math.sin(seconds * 3.1 + i * 0.61);
    into[i] = 0.12 + 0.88 * loud * shape * wobble;
  }
  into.length = bars;
  return into;
}
/**
 * The waveform between the face and the buttons: its bars follow whoever is speaking, drawn
 * frame by frame on the elements themselves (React draws it once). Still when nothing is said,
 * and with reduced motion.
 */
export function CallWave({ levels, active, bars = 9, className = "" }: { levels?: () => VoiceLevels; active: boolean; bars?: number; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const read = useRef(levels);
  read.current = levels;
  useEffect(() => {
    const el = box.current;
    if (!el || !active) return;
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const marks = Array.from(el.children) as HTMLElement[];
    const heights: number[] = [];
    let frame = 0,
      smooth = 0;
    const draw = (now: number) => {
      const l = read.current?.() ?? { mic: 0, out: 0 },
        level = Math.max(l.out, l.mic * 0.85);
      // Up at once, down slowly: speech reads as speech, not as flicker.
      smooth = level > smooth ? level : smooth + (level - smooth) * 0.12;
      waveHeights(smooth, now / 1000, marks.length, heights);
      for (let i = 0; i < marks.length; i++) marks[i]!.style.transform = `scaleY(${heights[i]!.toFixed(3)})`;
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      for (const mark of marks) mark.style.transform = "";
    };
  }, [active, bars]);
  return (
    <span ref={box} className={`vc-wave ${active ? "is-live" : ""} ${className}`} aria-hidden="true">
      {Array.from({ length: bars }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}

// ----------------------------------------------------------------- bubbles

/**
 * The conversation as bubbles: the person on the right in the call's colour, the voice on
 * the left; a sentence still being said shimmers, one cut short says so. Follows its end
 * while the reader is at the end.
 */
export function CallBubbles({
  entries,
  live = false,
  fade = false,
  empty,
  className = "",
}: {
  entries: LiveEntry[];
  /** The call is on: the list follows its last sentence. */
  live?: boolean;
  /** The list fades out at its top and bottom edges where there is more to scroll to. */
  fade?: boolean;
  empty?: ReactNode;
  className?: string;
}) {
  const t = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const last = entries.at(-1);
  // Which edges have more beyond them: the fade shows only there.
  const edges = () => {
    const el = scroller.current;
    if (!el || !fade) return;
    const top = el.scrollTop > 2,
      bottom = el.scrollHeight - el.scrollTop - el.clientHeight > 2;
    el.dataset.fade = top && bottom ? "both" : top ? "top" : bottom ? "bottom" : "none";
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && live && atEnd.current) el.scrollTop = el.scrollHeight;
    edges();
  }, [entries.length, last?.text, live, fade]);
  const shown = entries.filter((e) => e.text.trim());
  return (
    <div
      ref={scroller}
      className={`vc-bubbles ${className}`}
      role="log"
      aria-live={live ? "polite" : "off"}
      aria-label={t("voice.call.transcriptAria")}
      data-fade={fade ? "none" : undefined}
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        edges();
      }}
    >
      {shown.length
        ? shown.map((entry) => <Bubble key={entry.id} entry={entry} />)
        : empty !== undefined && <div className="vc-bubbles-empty">{empty}</div>}
    </div>
  );
}
function Bubble({ entry }: { entry: VoiceTranscriptEntry }) {
  const t = useT();
  if (entry.role === "system")
    return (
      <div className="vc-line" data-role="system">
        {entry.text}
      </div>
    );
  return (
    <div className="vc-bubble" data-role={entry.role} data-partial={entry.partial ? "" : undefined} data-cut={entry.interrupted ? "" : undefined}>
      <span className="vc-bubble-text">{entry.text}</span>
      {entry.interrupted && <span className="vc-bubble-cut">{t("voice.call.interruptedTag")}</span>}
    </div>
  );
}

// ------------------------------------------------------------------- mixer

export interface MixerValue {
  engine: RealtimeEngine;
  voice: string;
  speed: number;
  language: VoiceLanguage;
}
export interface MixerEngine {
  engine: RealtimeEngine;
  label: string;
  /** Ready to speak here; otherwise `reason` says why not. */
  ready: boolean;
  /** The engines' state is still being read. */
  pending?: boolean;
  reason?: string;
  voices: NonNullable<VoiceEngineStatus["voices"]>;
  live: boolean;
}
/** Codex's nine, as the core lists them (engines.ts `CODEX_VOICES`), for when the list is not read. */
export const CODEX_VOICE_LIST: MixerEngine["voices"] = (
  [
    ["juniper", "voice.mixer.codex.juniper"],
    ["maple", "voice.mixer.codex.maple"],
    ["spruce", "voice.mixer.codex.spruce"],
    ["ember", "voice.mixer.codex.ember"],
    ["vale", "voice.mixer.codex.vale"],
    ["breeze", "voice.mixer.codex.breeze"],
    ["arbor", "voice.mixer.codex.arbor"],
    ["sol", "voice.mixer.codex.sol"],
    ["cove", "voice.mixer.codex.cove"],
  ] as const
).map(([id, key]) => ({ id, label: cap(id), get description() { return t(key); } }));
/** A voice's name without the service's own suffix («Liora · female»). */
export const voiceName = (voice: { id: string; label: string }) => voice.label.split(" · ")[0] || cap(voice.id);

/**
 * The engines the mixer offers, from the core's `voice.engines` and the Codex login: Grok
 * (in front of any chat's agent) and Codex (its own voice, in Codex chats); another engine
 * the core lists shows with its state. `codexChat`: the chat is a local Codex thread.
 */
export function mixerEngines(statuses: VoiceEngineStatus[] | null, codexReady: boolean, codexChat: boolean): MixerEngine[] {
  const of = (engine: RealtimeEngine) => statuses?.find((s) => s.engine === engine);
  const grok = of("grok"),
    codex = of("codex");
  const list: MixerEngine[] = [
    {
      engine: "grok",
      label: ENGINE_NAMES.grok,
      ready: !!grok?.available,
      pending: !statuses,
      reason: grok?.available ? undefined : (grok?.reason ?? (statuses ? t("voice.mixer.grokSignIn") : undefined)),
      voices: grok?.voices ?? [],
      live: grok?.capabilities?.liveVoiceSwitch ?? true,
    },
    {
      engine: "codex",
      label: ENGINE_NAMES.codex,
      ready: codexReady && codexChat,
      reason: !codexReady ? t("voice.mixer.codexSignIn") : !codexChat ? t("voice.mixer.codexOnlyLocal") : undefined,
      voices: codex?.voices?.length ? codex.voices : CODEX_VOICE_LIST,
      live: false,
    },
  ];
  for (const status of statuses ?? [])
    if (status.engine !== "grok" && status.engine !== "codex")
      list.push({
        engine: status.engine as RealtimeEngine,
        label: ENGINE_NAMES[status.engine as RealtimeEngine] ?? cap(status.engine),
        ready: !!status.available,
        reason: status.available ? undefined : (status.reason ?? t("voice.mixer.unavailableOnMac")),
        voices: status.voices ?? [],
        live: status.capabilities?.liveVoiceSwitch ?? false,
      });
  return list;
}
/** The engines as this page knows them: read when the mixer shows, and again each time it does. */
export function useMixerEngines(client: Client, conversation: Conversation | undefined, codexReady: boolean) {
  const t = useT();
  const statuses = useCell(voiceEngines(client).state);
  useEffect(() => void voiceEngines(client).load(true), [client]);
  const codexChat = !conversation || conversation.provider === "codex";
  return useMemo(() => mixerEngines(statuses, codexReady, codexChat), [statuses, codexReady, codexChat, t]);
}

/**
 * The voice mixer, as Grok's: the engine, the pace, every voice with its character (a press
 * changes it at once, in a call too), the language. Controlled: the pill and the panel give
 * it the call's values, the Bot's section the Bot's own.
 */
export function VoiceMixer({
  engines,
  value,
  onChange,
  busy = false,
  live = false,
  className = "",
}: {
  engines: MixerEngine[];
  value: MixerValue;
  onChange(patch: Partial<MixerValue>): void;
  /** A change is on its way: the controls wait. */
  busy?: boolean;
  /** In a call: what changes is heard at once. */
  live?: boolean;
  className?: string;
}) {
  const t = useT();
  const current = engines.find((e) => e.engine === value.engine);
  // The slider moves freely and says its value once, on release.
  const [speed, setSpeed] = useState(value.speed);
  useEffect(() => setSpeed(value.speed), [value.speed]);
  const commit = (next: number) => {
    const clamped = clampSpeed(next);
    if (clamped !== value.speed) onChange({ speed: clamped });
  };
  const active = value.voice.toLowerCase();
  const fill = ((speed - 0.5) / 1.5) * 100;
  // The voice that speaks is in sight when the mixer opens, and when the engine changes:
  // moved inside its own list, never the page around it.
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = list.current,
      on = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (box && on) box.scrollTop = Math.max(0, on.offsetTop - box.offsetTop - (box.clientHeight - on.offsetHeight) / 2);
  }, [value.engine, current?.voices.length]);
  return (
    <div className={`vc-mixer ${className}`} data-busy={busy ? "" : undefined}>
      <div className="vc-mixer-engines" role="radiogroup" aria-label={t("voice.mixer.engineGroupAria")}>
        {engines.map((e) => (
          <button
            key={e.engine}
            type="button"
            role="radio"
            className="vc-engine"
            aria-checked={e.engine === value.engine}
            disabled={busy || (!e.ready && e.engine !== value.engine)}
            title={e.ready ? (live && e.engine !== value.engine ? t("voice.mixer.switchLiveTip", { engine: e.label }) : e.label) : e.reason}
            onClick={() => e.engine !== value.engine && onChange({ engine: e.engine })}
          >
            <span className={`vc-dot ${e.pending ? "is-pending" : e.ready ? "is-on" : "is-off"}`} />
            {e.label}
          </button>
        ))}
      </div>
      {current && !current.ready && current.reason && <p className="vc-mixer-note">{current.reason}</p>}
      <label className="vc-speed">
        <span className="vc-speed-label">{t("voice.mixer.speed")}</span>
        <input
          type="range"
          min={0.5}
          max={2}
          step={0.05}
          list="vc-speed-marks"
          value={speed}
          disabled={busy}
          aria-valuetext={speedLabel(speed)}
          style={{ "--vc-fill": `${fill}%` } as CSSProperties}
          onChange={(e) => setSpeed(Number(e.target.value))}
          onPointerUp={(e) => commit(Number(e.currentTarget.value))}
          onKeyUp={(e) => commit(Number(e.currentTarget.value))}
          onBlur={(e) => commit(Number(e.currentTarget.value))}
        />
        <datalist id="vc-speed-marks">
          {SPEEDS.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <span className="vc-speed-value">{speedLabel(speed)}</span>
      </label>
      <div ref={list} className="vc-voices" role="listbox" aria-label={t("voice.label")}>
        {(current?.voices ?? []).map((voice) => {
          const on = voice.id.toLowerCase() === active;
          return (
            <button key={voice.id} type="button" role="option" aria-selected={on} className="vc-voice" disabled={busy} onClick={() => !on && onChange({ voice: voice.id })}>
              <span className="vc-voice-name">
                {voiceName(voice)}
                {on && <Icon name="check" className="vc-voice-check" />}
              </span>
              <span className="vc-voice-say">{voice.description ?? (voice.gender === "f" ? t("voice.mixer.femaleVoice") : voice.gender === "m" ? t("voice.mixer.maleVoice") : t("voice.mixer.serviceVoice"))}</span>
            </button>
          );
        })}
        {!current?.voices.length && <p className="vc-mixer-note">{current?.pending ? t("voice.mixer.loadingVoices") : t("voice.mixer.noVoicesListed")}</p>}
      </div>
      <label className="vc-language">
        <span>{t("voice.dictation.languageTitle")}</span>
        <select value={value.language} disabled={busy} onChange={(e) => onChange({ language: e.target.value as VoiceLanguage })}>
          {LANGUAGES.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

// -------------------------------------------------------------------- hooks

/** The window's call, as this page reads it. */
export function useCall(client: Client) {
  const store = callStore(client);
  return [useCell(store.state), store] as const;
}
/** The sentences shown: recorded and on their way. */
export const useShownEntries = (state: CallUiState) => useMemo(() => shownEntries(state), [state.entries, state.live]);
/** The seconds a call has been on, ticking; frozen at its end. */
export function useCallClock(startedAt: number | undefined, running: boolean, endedAt?: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [running, startedAt]);
  return startedAt === undefined ? 0 : Math.max(0, (running ? now : (endedAt ?? now)) - startedAt);
}
