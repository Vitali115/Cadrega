import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { Client } from "@cadrega/client";
import type { BotProfile, Conversation, RealtimeEngine } from "@cadrega/contracts";
import { Icon, useCell } from "../ui";
import { modelStore } from "../models";
import { CallIcon, VoiceMixer, useCall, useMixerEngines, voiceName, type MixerValue } from "./callParts";
import { ENGINE_NAMES, cap } from "./callFormat";
import { voiceSettings } from "./settings";
import type { VoiceLanguage } from "./session";
import { useT } from "../i18n";

/**
 * A Bot's «Chat vocale» (Voce & Chiamate 3.5), in its panel as in Grok Bot: one row, «Voce»
 * with the voice it speaks with — a press opens the voice mixer (engine, pace, every voice
 * with its character, language; kept in the Bot's profile) and choosing a voice closes it —
 * and under it whether the Bot may call the person. A call starts from the chat's composer
 * (its waveform button) and lives in the floating pill: nothing of it is drawn here.
 *
 * `remote`: a Bot of a paired Computer. Its voice is this Mac's (Grok stands in front of
 * it, the audio never leaves this Mac), what its profile says of calls is that Computer's
 * to change, and its chat page has no voice button of its own: one row says so, with a
 * discreet «Chiama».
 */
type BotVoice = NonNullable<BotProfile["voice"]>;

/** What a Bot speaks with: its own choices, the rest as Settings › Voce says. */
export function botVoiceValue(voice: BotVoice | undefined, settings: { voice: string; language: string; realtime: { engine: RealtimeEngine; voices: Record<string, string>; speed: number; language: string } }, provider: string): MixerValue {
  const configured = voice?.engine ?? settings.realtime.engine;
  // Codex speaks only in Codex threads: another Bot's voice is Grok's (calls.ts `preferences`).
  const engine: RealtimeEngine = configured === "codex" && provider !== "codex" ? "grok" : configured;
  const own = !voice?.engine || voice.engine === engine ? voice?.voice : undefined;
  return {
    engine,
    voice: own ?? (engine === "codex" ? settings.voice : (settings.realtime.voices[engine] ?? "")),
    speed: voice?.speed ?? settings.realtime.speed ?? 1,
    language: (voice?.language ?? (settings.realtime.language === "auto" ? settings.language : settings.realtime.language) ?? "auto") as VoiceLanguage,
  };
}

const POP_WIDTH = 332;
/** The mixer's place: under its row, or above it when there is more room there; never past the window's sides. */
export function mixerPlace(
  row: { left: number; top: number; right: number; bottom: number },
  viewport: { width: number; height: number },
  gap = 6,
  margin = 8,
): { left: number; width: number; up: boolean; top?: number; bottom?: number; maxHeight: number } {
  const width = Math.min(POP_WIDTH, viewport.width - margin * 2);
  const below = viewport.height - margin - row.bottom - gap,
    above = row.top - gap - margin;
  const up = below < 300 && above > below;
  const left = Math.round(Math.min(Math.max(margin, row.right - width), Math.max(margin, viewport.width - width - margin)));
  return { left, width, up, ...(up ? { bottom: Math.round(viewport.height - row.top + gap) } : { top: Math.round(row.bottom + gap) }), maxHeight: Math.max(160, Math.floor(up ? above : below)) };
}

export function BotVoiceSection({
  client,
  conversation: c,
  remote,
  accent,
  defaultOpen = false,
}: {
  client: Client;
  conversation: Conversation;
  /** A paired Computer's Bot: its pin and name. */
  remote?: { pin: string; name: string };
  accent?: string;
  /** The mixer open from the start (a check's drawing). */
  defaultOpen?: boolean;
}) {
  const t = useT();
  const [call, store] = useCall(client);
  const settingsStore = voiceSettings(client);
  const settings = useCell(settingsStore.state);
  useEffect(() => void settingsStore.load(), [settingsStore]);
  const catalog = useCell(modelStore(client).catalog);
  const engines = useMixerEngines(client, remote ? { ...c, provider: "grok" as Conversation["provider"] } : c, !remote && !!catalog?.voice);
  const [open, setOpen] = useState(defaultOpen);
  const [saving, setSaving] = useState(false);
  const value = botVoiceValue(remote ? undefined : c.bot?.voice, settings, remote ? "grok" : c.provider);
  const engine = engines.find((e) => e.engine === value.engine);
  const shownVoice = engine?.voices.find((v) => v.id.toLowerCase() === value.voice.toLowerCase());
  const save = async (patch: Partial<BotVoice>) => {
    setSaving(true);
    try {
      // Another engine has its own voices: the old timbre does not come along.
      const next: BotVoice = { ...c.bot?.voice, ...patch, ...(patch.engine && patch.engine !== value.engine && patch.voice === undefined ? { voice: undefined } : {}) };
      await client.request({ method: "bot.update", conversationId: c.id, patch: { voice: next } } as never);
    } catch (error) {
      client.error.set(String(error).replace(/^Error: /, ""));
    } finally {
      setSaving(false);
    }
  };

  // The mixer floats over the panel, anchored to its row; it follows the row while open.
  const row = useRef<HTMLButtonElement>(null),
    pop = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<ReturnType<typeof mixerPlace> | null>(null);
  useLayoutEffect(() => {
    if (!open) return setPlace(null);
    const measure = () => {
      const box = row.current?.getBoundingClientRect();
      if (box) setPlace(mixerPlace(box, { width: window.innerWidth, height: window.innerHeight }));
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      row.current?.focus();
    };
    const down = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!row.current?.contains(target) && !pop.current?.contains(target)) setOpen(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", down, true);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", down, true);
    };
  }, [open]);

  const mine = call.conversationId === c.id || call.call?.conversationId === c.id;
  const busy = call.phase !== "idle" && call.phase !== "failed";
  const onCall = busy && mine;
  const allow = !!c.bot?.voice?.allowIncomingCalls;
  const tint = accent ? ({ "--bot-accent": accent, "--vc-tint": accent } as CSSProperties) : undefined;
  const name = (shownVoice ? voiceName(shownVoice) : cap(value.voice)) || t("voice.defaultVoice");
  const mixer = open && (
    <div
      ref={pop}
      className="vc-bot-pop"
      role="dialog"
      aria-label={t("voice.bot.mixerAria")}
      data-up={place?.up ? "" : undefined}
      style={{ ...tint, ...(place ? { left: place.left, width: place.width, maxHeight: place.maxHeight, ...(place.up ? { bottom: place.bottom } : { top: place.top }) } : { visibility: "hidden" }) }}
    >
      <VoiceMixer
        engines={engines}
        value={value}
        busy={saving}
        onChange={(patch) => {
          void save(patch);
          // A voice chosen is the answer: the mixer goes. The pace, the language and the engine keep it open.
          if (patch.voice !== undefined) setOpen(false);
        }}
      />
    </div>
  );
  return (
    <section className="ba-sec vc-bot" data-bot-voice="" style={tint}>
      <div className="ba-head">
        <span>{t("voice.chatTitle")}</span>
      </div>
      <div className="ba-card">
        {remote ? (
          <div className="ba-row vc-bot-row" title={t("voice.bot.remoteTitle", { engine: ENGINE_NAMES.grok, computer: remote.name })}>
            <span className="ba-x">{t("voice.label")}</span>
            <span className="vc-bot-value is-plain">{t("voice.bot.remoteValue", { engine: ENGINE_NAMES.grok })}</span>
            {onCall ? (
              <button type="button" className="vc-chip is-end is-small" onClick={() => void store.hangup().catch(() => {})}>
                <CallIcon name="hangup" />
                {t("voice.call.hangup")}
              </button>
            ) : (
              <button
                type="button"
                className="vc-chip is-strong is-small"
                disabled={busy}
                title={busy ? t("voice.bot.anotherCallBusy") : t("voice.bot.callTip")}
                onClick={() => void store.start({ conversationId: c.id, mode: "bot", remoteComputerPin: remote.pin }).catch(() => {})}
              >
                <Icon name="wave" />
                {t("voice.bot.call")}
              </button>
            )}
          </div>
        ) : (
          <>
            <button ref={row} type="button" className="ba-row is-button vc-bot-row" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
              <span className="ba-x">{t("voice.label")}</span>
              <span className="vc-bot-value" title={`${name} · ${ENGINE_NAMES[value.engine] ?? cap(value.engine)}`}>
                {name}
                <Icon name="stChevronDown" className={`vc-bot-chev ${open ? "is-open" : ""}`} />
              </span>
            </button>
            <div className="ba-row vc-bot-row">
              <span className="ba-x">{t("voice.bot.allowIncoming")}</span>
              <button
                type="button"
                role="switch"
                aria-checked={allow}
                aria-label={t("voice.bot.allowIncoming")}
                title={t("voice.bot.allowIncomingTip")}
                className="ba-toggle"
                disabled={saving}
                onClick={() => void save({ allowIncomingCalls: !allow })}
              />
            </div>
          </>
        )}
      </div>
      {!remote && engine && !engine.ready && !engine.pending && engine.reason && <p className="vc-bot-note">{engine.reason}</p>}
      {mixer && (typeof document === "undefined" ? mixer : createPortal(mixer, document.body))}
    </section>
  );
}
