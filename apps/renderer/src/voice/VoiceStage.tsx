import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { useCell } from "../ui";
import { inOtherWindow } from "../inWindow";
import { VoiceOrb } from "./VoiceOrb";
import { voiceSession } from "./session";
import { voiceSettings } from "./settings";
import { voiceOffers } from "./offers";
import { useVoiceLook } from "./useVoiceLook";
import { callStore, pillShows } from "./callStore";
import { useT } from "../i18n";

/** Codex's box is 112 px at 100 %; Cadrega's chat reads at × 1.18. */
const BOX = 132;
const DOT = 59;
const smoothstep = (t: number) => t * t * (3 - 2 * t);
const smootherstep = (t: number) => {
  t = Math.min(1, Math.max(0, t));
  return t * t * t * (t * (6 * t - 15) + 10);
};
/**
 * The hand-off Codex plays when the call connects (1.125 s): the dot shrinks to
 * a point, the orb fades in growing to the box, overshoots 6 % at 605 ms and
 * settles exactly on the box.
 */
function handoff(ms: number, dot: number) {
  const k = BOX / 112;
  if (ms <= 325) return dot + (12 * k - dot) * smoothstep(ms / 325);
  if (ms <= 520) {
    const t = (ms - 325) / 195,
      p0 = 12 * k,
      m1 = 0.1895 * 195 * k;
    return (2 * t ** 3 - 3 * t ** 2 + 1) * p0 + (-2 * t ** 3 + 3 * t ** 2) * BOX + (t ** 3 - t ** 2) * m1;
  }
  if (ms >= 1125) return BOX;
  const t = (ms - 520) / 1000;
  return BOX * (1 + Math.exp(-0.68 * 13.146 * t) * (1.69221 / 9.639) * Math.sin(9.639 * t));
}

const SLOW_EFFORTS = new Set(["", "none", "minimal", "low"]);

/**
 * The voice above a chat's composer: a white dot while the call connects, then
 * the orb; and, once per call, the suggestion to answer faster with «Immediato».
 */
export function VoiceStage({ client, conversation }: { client: Client; conversation: Conversation }) {
  const t = useT();
  const session = voiceSession(client);
  const call = useCell(session.state);
  const settings = useCell(voiceSettings(client).state);
  useEffect(() => void voiceSettings(client).load(), [client]);
  const look = useVoiceLook(client);
  const owned = call.phase !== "idle" && call.conversationId === conversation.id;
  const phase = owned ? call.phase : conversation.voice ?? "idle";
  const [dismissed, setDismissed] = useState(false);
  // Words held back as a possible echo of the voice: the person sends them with a press.
  const offer = useCell(voiceOffers(client).state)[conversation.id];
  const orbLayer = useRef<HTMLDivElement>(null),
    dotLayer = useRef<HTMLDivElement>(null),
    dot = useRef<HTMLDivElement>(null);
  const shownPhase = useRef(phase);
  // Starting → active: the dot hands over to the orb.
  useLayoutEffect(() => {
    const previous = shownPhase.current;
    shownPhase.current = phase;
    const orbEl = orbLayer.current,
      dotEl = dotLayer.current,
      dotInner = dot.current;
    if (!orbEl || !dotEl || !dotInner) return;
    if (phase === "starting") {
      orbEl.style.opacity = "0";
      dotEl.style.opacity = "1";
      dotInner.classList.add("is-pulsing");
      dotInner.style.transform = "";
      return;
    }
    if (previous !== "starting" || phase !== "active") {
      orbEl.style.opacity = "1";
      orbEl.style.transform = "";
      dotEl.style.opacity = "0";
      return;
    }
    const from = dotInner.getBoundingClientRect().width || DOT;
    dotInner.classList.remove("is-pulsing");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t0 = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const ms = reduced ? 1125 : now - t0,
        size = handoff(ms, from),
        fade = smootherstep((ms - 325) / 195);
      orbEl.style.opacity = String(fade);
      orbEl.style.transform = ms >= 1125 ? "" : `scale(${size / BOX})`;
      dotEl.style.opacity = String(1 - fade);
      dotInner.style.transform = `scale(${size / DOT})`;
      if (ms < 1125) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [phase]);
  // The floating pill of this window draws the call (Voce & Chiamate 3.5): the orb is there, and
  // here stay only the words that need an answer (an echo held back, «Immediato»).
  const store = callStore(client),
    floating = useCell(store.state);
  const onPill =
    store.hosted &&
    pillShows(floating) &&
    (floating.conversationId === conversation.id || floating.call?.conversationId === conversation.id || floating.call?.linkedChatId === conversation.id);
  if (phase === "idle") return null;
  // Another Computer's page inside this Mac's window: the call is that Computer's, and so are its
  // offer, its effort and its settings (the door refuses `voice.*`, inWindow.ts). The orb stays,
  // as the call's state; what would act on it is not shown.
  const other = inOtherWindow();
  const offered = !!offer && !!conversation.voice && !other;
  const notice =
    !other &&
    phase === "active" &&
    !dismissed &&
    settings.effortNotice &&
    !settings.effortNoticeDismissed &&
    conversation.provider === "codex" &&
    !SLOW_EFFORTS.has(conversation.effort ?? "");
  return (
    <div className={`voice-stage ${notice || offered ? "has-notice" : ""}`} data-phase={phase} hidden={onPill && !notice && !offered}>
      <div className="voice-orb-box" style={{ width: BOX, height: BOX }} hidden={onPill}>
        <div className="voice-orb-layer" ref={orbLayer}>
          <VoiceOrb
            look={look}
            phase={phase === "starting" ? "starting" : phase === "stopping" ? "stopping" : "active"}
            levels={owned ? () => session.levels() : undefined}
          />
        </div>
        <div className="voice-dot-layer" ref={dotLayer}>
          <div className="voice-dot is-pulsing" ref={dot} />
        </div>
      </div>
      {offered && (
        <div className="voice-notice" role="status">
          <span className="voice-notice-text">«{offer!.text}»</span>
          <button
            type="button"
            className="voice-notice-button is-outline"
            onClick={() => void voiceOffers(client).send(conversation.id).catch((e) => client.error.set(String(e)))}
          >
            {t("voice.stage.sendOffer")}
          </button>
        </div>
      )}
      {notice && (
        <div className="voice-notice" role="status">
          <span className="voice-notice-text">{t("voice.stage.effortNotice")}</span>
          <button
            type="button"
            className="voice-notice-button is-outline"
            onClick={() => {
              setDismissed(true);
              void client
                .request({ method: "voice.effort", conversationId: conversation.id, effort: "low" })
                .catch((e) => client.error.set(String(e)));
            }}
          >
            {t("voice.stage.useImmediate")}
          </button>
          <button
            type="button"
            className="voice-notice-button"
            onClick={() => {
              setDismissed(true);
              void voiceSettings(client).save({ effortNoticeDismissed: true });
            }}
          >
            {t("voice.stage.gotIt")}
          </button>
        </div>
      )}
    </div>
  );
}
