import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { VoiceCallCard, VoiceTranscriptEntry } from "@cadrega/contracts";
import { Icon } from "../ui";
import { CallBubbles } from "./callParts";
import { callCardTitle, callHasLength, callLength } from "./callFormat";
import { useCallRecord } from "./callRecords";
import { t, useT } from "../i18n";

/**
 * A call in the timeline, once it is over (Voce & Chiamate 3.5), as Grok Bot draws it: one
 * discreet centred line — the waveform, what the call was about, its length — that a press
 * opens in place into a card with the call's transcript (the person on the right in the
 * Bot's colour, the voice on the left), and a press on its head or its «×» folds back into
 * the line. Nothing opens beside the chat.
 *
 * The transcript is read when the card first opens (`voice.call.get`, kept in memory by
 * callRecords.ts) and again when the core says the call changed. Which cards are open is
 * kept for the page's life, so a card scrolled out of a virtual list and back is as it was.
 */
const opened = new Set<string>();
/** How long the card takes to fold: it is drawn that long after the press, then it is the line again. */
export const CARD_FOLD_MS = 180;
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The transcript as text: one sentence per line, each with who said it. */
export function transcriptText(entries: readonly VoiceTranscriptEntry[], names: { user: string; assistant: string } = { user: t("voice.speaker.you"), assistant: t("voice.label") }) {
  return entries
    .filter((e) => e.role !== "system" && e.text.trim())
    .map((e) => `${e.role === "user" ? names.user : names.assistant}: ${e.text.trim()}`)
    .join("\n");
}
/** The card's states as its line reads them. */
export type CardFold = "closed" | "open" | "closing";

export function CallSummaryPill({
  client,
  call,
  speaker,
  defaultOpen = false,
}: {
  client: Client;
  call: VoiceCallCard;
  /** Who the voice was, for the copied transcript: the Bot's name. */
  speaker?: string;
  /** Opened from the start (a check's drawing). */
  defaultOpen?: boolean;
}) {
  const t = useT();
  const [fold, setFold] = useState<CardFold>(() => (defaultOpen || opened.has(call.callId) ? "open" : "closed"));
  const open = fold !== "closed";
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const read = useCallRecord(client, call.callId, open);
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const title = callCardTitle(call);
  const length = callHasLength(call) ? callLength(call.durationMs) : "";
  const pending = call.summaryStatus === "pending";
  const expand = () => {
    clearTimeout(timer.current);
    opened.add(call.callId);
    setFold("open");
  };
  const collapse = () => {
    opened.delete(call.callId);
    setMenu(false);
    if (reducedMotion()) return setFold("closed");
    setFold("closing");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFold("closed"), CARD_FOLD_MS);
  };
  // Escape, or a press elsewhere, closes the menu.
  const menuBox = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!menu) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    const down = (e: PointerEvent) => !menuBox.current?.contains(e.target as Node) && setMenu(false);
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", down, true);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", down, true);
    };
  }, [menu]);
  const entries = read.record?.entries ?? [];
  const copy = async () => {
    setMenu(false);
    try {
      await navigator.clipboard.writeText(transcriptText(entries, { user: t("voice.speaker.you"), assistant: speaker || t("voice.label") }));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch (error) {
      client.error.set(t("voice.call.copyTranscriptError", { error: String(error instanceof Error ? error.message : error) }));
    }
  };
  const label = `${title}${length ? `, ${length}` : ""}`;
  const line = (
    <>
      <Icon name="wave" className="call-line-wave" />
      <span className="call-line-title" data-pending={pending ? "" : undefined}>
        {title}
      </span>
      {length && (
        <span className="call-line-time">
          <span aria-hidden="true">·</span> {length}
        </span>
      )}
    </>
  );
  return (
    <div className="call-card" data-call-card={call.callId} data-status={call.status} data-direction={call.direction} data-fold={fold}>
      {!open ? (
        <button type="button" className="call-line" aria-expanded={false} aria-label={t("voice.call.showTranscriptAria", { label })} onClick={expand}>
          {line}
        </button>
      ) : (
        <>
          <div className="call-card-head">
            <span ref={menuBox} className="call-card-menu">
              <button type="button" className="call-card-btn" aria-label={t("voice.call.more")} title={t("voice.call.more")} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
                <Icon name={copied ? "check" : "more"} />
              </button>
              {menu && (
                <span className="call-card-pop" role="menu">
                  <button type="button" role="menuitem" className="call-card-item" disabled={!entries.length} onClick={() => void copy()}>
                    <Icon name="copy" />
                    {t("voice.call.copyTranscript")}
                  </button>
                </span>
              )}
            </span>
            <button type="button" className="call-line is-head" aria-expanded aria-label={t("voice.call.closeTranscriptAria", { label })} onClick={collapse}>
              {line}
            </button>
            <button type="button" className="call-card-btn" aria-label={t("voice.call.closeTranscript")} title={t("common.close")} onClick={collapse}>
              <Icon name="close" />
            </button>
          </div>
          <div className="call-card-fold">
            <div className="call-card-body">
              {entries.length ? (
                <CallBubbles entries={entries} fade className="call-card-log" />
              ) : (
                <p className="call-card-note" role="status" data-pending={read.loading ? "" : undefined}>
                  {read.loading ? t("voice.call.loadingTranscript") : read.error ? t("voice.call.transcriptReadError", { error: read.error }) : t("voice.call.noTranscript")}
                </p>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
