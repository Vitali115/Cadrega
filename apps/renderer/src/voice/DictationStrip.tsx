import { useEffect, useRef } from "react";
import type { DictationEngine } from "@cadrega/contracts";
import { ProviderMark } from "../ModelPicker";
import { Icon } from "../ui";
import type { DictationState, DictationTake } from "./dictation";
import { ENGINE_MARKS, ENGINE_SHORT } from "./engines";
import { useT } from "../i18n";
import "./dictation.css";

/** 0:07, 12:40: minutes and seconds, as a voice memo counts. */
export const clock = (seconds: number) => {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};
/** Fifteen bars, taller in the middle: a soft bell under the voice, as Flow's. */
const BARS = 15;
const SHAPE = Array.from({ length: BARS }, (_, i) => {
  const d = (i - (BARS - 1) / 2) / ((BARS - 1) / 2);
  return 0.35 + 0.65 * Math.exp(-d * d * 1.6);
});
const PHASE = SHAPE.map((_, i) => (i * 2.39) % (Math.PI * 2));

/**
 * The dictation where the microphone was (variant E, chosen 2026-10-30): a
 * capsule a shade darker than the composer. Recording, cancel, live bars and
 * the stop that writes the text; stopped, the bars close on the total while
 * the text comes; done, it closes into the microphone again with a tick.
 * A failure stays in it: what went wrong, Riprova when audio was kept, and
 * the cross that lets it go.
 *
 * Who transcribes shows as its mark, small, beside the bars. With the cleanup
 * on, the transcript is followed by «Sistemo il testo…» (the cross lets the
 * words go in as said), and a cleaned text leaves the capsule on its review:
 * «Originale» puts back the words as said; the tick, or moving on, keeps it.
 */
export function DictationCapsule({
  take,
  info,
  closing,
  engine,
  onCancel,
  onStop,
  onRetry,
  onRetryWithChatGPT,
  onDismiss,
  onSkipCleanup,
  onOriginal,
  onKeep,
}: {
  take: DictationTake;
  info: DictationState;
  closing: boolean;
  /** The engine Settings name, when the take does not say (it does once started). */
  engine?: DictationEngine;
  onCancel: () => void;
  onStop: () => void;
  onRetry: () => void;
  /** Offered when another engine failed and ChatGPT can work: the person's choice, never automatic. */
  onRetryWithChatGPT?: () => void;
  onDismiss: () => void;
  onSkipCleanup?: () => void;
  onOriginal?: () => void;
  onKeep?: () => void;
}) {
  const t = useT();
  const who = info.engine ?? engine;
  const bars = useRef<HTMLSpanElement>(null);
  const live = info.phase === "starting" || info.phase === "recording";
  useEffect(() => {
    const spans = [...(bars.current?.children ?? [])] as HTMLElement[];
    if (!live || !spans.length) return;
    let frame = 0,
      level = 0;
    const heights = spans.map(() => 0.12);
    const draw = (now: number) => {
      // The newest block's loudness, gone quiet when blocks stop coming.
      const fresh = now - take.levelAt < 400,
        target = fresh ? Math.max(0, ((take.levels.at(-1) ?? 0) - 0.08) / 0.92) : 0;
      // Quick to rise, slower to fall: the bars breathe with the voice.
      level += (target - level) * (target > level ? 0.45 : 0.12);
      spans.forEach((span, i) => {
        const wobble = 0.65 + 0.35 * Math.sin(now / 90 + PHASE[i]!),
          want = Math.max(0.12, Math.min(1, level * SHAPE[i]! * wobble * 1.3));
        heights[i]! += (want - heights[i]!) * 0.35;
        span.style.transform = `scaleY(${heights[i]!.toFixed(3)})`;
      });
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [take, live]);

  if (info.phase === "failed") {
    const error = info.error ?? t("voice.dictation.failedDefault");
    const failed = info.failedEngine;
    return (
      <div
        className="dictation-capsule is-failed"
        role="alert"
        title={
          info.kept > 0
            ? t("voice.dictation.failedKeptTitle", { error, duration: clock(info.kept) })
            : error
        }
      >
        <Icon name="alert" />
        {failed && (
          <span className="dictation-capsule-engine" title={t("voice.dictation.transcribedWith", { engine: ENGINE_SHORT[failed] })}>
            <ProviderMark provider={ENGINE_MARKS[failed]} />
          </span>
        )}
        <span className="dictation-capsule-label">
          {info.label ?? t("voice.dictation.failedShort")}
        </span>
        {info.kept > 0 && (
          <button
            type="button"
            className="dictation-capsule-retry"
            aria-label={
              failed
                ? t("voice.dictation.retryWithEngineAria", { engine: ENGINE_SHORT[failed], duration: clock(info.kept) })
                : t("voice.dictation.retryAria", { duration: clock(info.kept) })
            }
            onClick={onRetry}
          >
            {t("common.retry")}
          </button>
        )}
        {onRetryWithChatGPT && (
          <button
            type="button"
            className="dictation-capsule-retry"
            title={t("voice.dictation.retryChatGptTip")}
            onClick={onRetryWithChatGPT}
          >
            {t("voice.dictation.retryChatGpt")}
          </button>
        )}
        <button
          type="button"
          className="dictation-capsule-round is-cancel"
          aria-label={t("common.close")}
          title={info.kept > 0 ? t("voice.dictation.closeLoseAudioTip") : t("common.close")}
          onClick={onDismiss}
        >
          <Icon name="close" />
        </button>
      </div>
    );
  }
  // The review of a cleanup: what went in, and the way back to the words as said.
  if (info.phase === "idle" && info.review && !closing) {
    const { cleaned, reason } = info.review;
    return (
      <div className="dictation-capsule is-review" role="status" aria-label={t("voice.dictation.ariaLabel")} title={reason}>
        <span className="dictation-capsule-review-label">
          {cleaned ? t("voice.dictation.reviewCleaned") : t("voice.dictation.reviewUncleaned")}
        </span>
        {cleaned && info.review.at !== undefined && onOriginal && (
          <button
            type="button"
            className="dictation-capsule-retry"
            title={t("voice.dictation.originalTip")}
            onClick={onOriginal}
          >
            <Icon name="undo" />
            {t("voice.dictation.original")}
          </button>
        )}
        <button
          type="button"
          className="dictation-capsule-round is-done"
          aria-label={cleaned ? t("voice.dictation.keepCleaned") : t("common.close")}
          title={cleaned ? t("voice.dictation.keepCleaned") : t("common.close")}
          onClick={onKeep}
        >
          <Icon name="check" />
        </button>
      </div>
    );
  }
  if (info.phase === "cleaning")
    return (
      <div className="dictation-capsule is-cleaning" role="group" aria-label={t("voice.dictation.ariaLabel")}>
        <button
          type="button"
          className="dictation-capsule-round is-cancel"
          aria-label={t("voice.dictation.skipCleanupAria")}
          title={t("voice.dictation.skipCleanupTip")}
          onClick={onSkipCleanup}
        >
          <Icon name="close" />
        </button>
        <span className="dictation-capsule-cleaning" role="status">
          {t("voice.dictation.cleaning")}
        </span>
        <span className="dictation-capsule-round is-busy" title={info.intent === "send" ? t("voice.dictation.cleaningAndSend") : t("voice.dictation.cleaning")}>
          <span className="voice-spinner" aria-hidden="true" />
        </span>
      </div>
    );
  const phase = closing ? "closing" : info.phase,
    total = clock(closing ? info.done ?? 0 : info.seconds);
  const transcribingTitle =
    info.intent === "send"
      ? who
        ? t("voice.dictation.transcribingAndSendWith", { engine: ENGINE_SHORT[who] })
        : t("voice.dictation.transcribingAndSend")
      : who
        ? t("voice.dictation.transcribingEngine", { engine: ENGINE_SHORT[who] })
        : t("voice.dictation.transcribing");
  return (
    <div
      className={`dictation-capsule is-${phase}`}
      role="group"
      aria-label={t("voice.dictation.ariaLabel")}
    >
      <button
        type="button"
        className="dictation-capsule-round is-cancel"
        aria-label={t("voice.dictation.cancelAria")}
        title={t("voice.dictation.cancelTip")}
        disabled={closing}
        onClick={onCancel}
      >
        <Icon name="close" />
      </button>
      {who && (
        <span className="dictation-capsule-engine" title={t("voice.dictation.transcribingWith", { engine: ENGINE_SHORT[who] })} aria-label={t("voice.dictation.transcribingWith", { engine: ENGINE_SHORT[who] })}>
          <ProviderMark provider={ENGINE_MARKS[who]} />
        </span>
      )}
      <span className="dictation-capsule-middle">
        <span ref={bars} className="dictation-capsule-bars" aria-hidden="true">
          {SHAPE.map((_, i) => (
            <span key={i} />
          ))}
        </span>
        <span
          className="dictation-capsule-total"
          role="status"
          aria-label={live ? undefined : t("voice.dictation.totalAria", { duration: total })}
        >
          {live ? "" : total}
        </span>
      </span>
      {closing ? (
        <span className="dictation-capsule-round is-done" aria-hidden="true">
          <Icon name="check" />
        </span>
      ) : info.phase === "transcribing" ? (
        <span
          className="dictation-capsule-round is-busy"
          title={transcribingTitle}
        >
          <span className="voice-spinner" aria-hidden="true" />
        </span>
      ) : (
        <button
          type="button"
          className="dictation-capsule-round is-stop"
          aria-label={t("voice.dictation.stopAria")}
          title={t("voice.dictation.stopTip")}
          disabled={info.phase === "starting"}
          onClick={onStop}
        >
          <span aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
