import { useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { t, tPlural, useLocale, useT } from "../../i18n";
import { SegnoMark, SenderGlyph } from "./marks";
import type { SegnoAction, SegnoLife, SegnoNotice, SegnoUsage } from "./types";
import { DEFAULT_THRESHOLD, senderOf, spoken, textTone, ticks, usageDetail, usageLevel, usageWords, wordTone } from "./words";

/**
 * «Segno» (Proposta A), the capsule's look: the mark of who speaks, and beside it the words, which
 * open out of the mark and close back into it. In the capsule nothing is a pill inside the pill:
 * what can be done is coloured text, and what waits behind is a plain «+2». A click on the body
 * opens the card, where the buttons are full ones.
 *
 * These pieces draw and report presses; they hold no time and no queue (the engine's). Each is
 * usable on its own: the mark (marks.tsx), the words (`SegnoText`, `SegnoSegments`), the text
 * actions (`SegnoTextAction`, `SegnoCount`, `SegnoClose`), the card's body (`SegnoCardBody`), the
 * resting mark (`SegnoRest`), and the whole capsule that puts them together (`SegnoCapsule`).
 */

/* ── The words ────────────────────────────────────────────────────────────── */

/** The subject in bold, then the state's word tinted and what happened. */
export function SegnoText({ notice }: { notice: Pick<SegnoNotice, "subject" | "text" | "word" | "wordTone" | "severity"> }) {
  const word = notice.wordTone !== undefined ? notice.wordTone : wordTone(notice.severity),
    text = textTone(notice.severity);
  return (
    <span className="sg-text">
      <b>{notice.subject}</b>
      {(notice.word || notice.text) && (
        <span className="sg-what">
          {" "}
          {notice.word && (
            <span className="sg-word" data-tone={word ?? undefined}>
              {notice.word}
            </span>
          )}
          {notice.word && notice.text && " · "}
          {notice.text && (
            <span className="sg-said" data-tone={text ?? undefined}>
              {notice.text}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

/** Five ticks for a share used: the last lit one amber from the threshold, red at the limit. */
export function SegnoTicks({ pct, threshold = DEFAULT_THRESHOLD }: { pct: number; threshold?: number }) {
  return (
    <span className="sg-ticks" role="img" aria-label={`${Math.round(pct)}%`}>
      {ticks(pct, threshold).map((tick, i) => (
        <i key={i} data-tick={tick} />
      ))}
    </span>
  );
}

/** The limits in the capsule: one segment per account, its name, its ticks, its share or its reset. */
export function SegnoSegments({ usage, now, threshold = DEFAULT_THRESHOLD }: { usage: readonly SegnoUsage[]; now: number; threshold?: number }) {
  useLocale();
  const alone = usage.length === 1;
  return (
    <span className="sg-segs">
      {usage.map((u, i) => {
        const words = usageWords(u, now, alone);
        return (
          <span key={`${u.provider}:${u.account ?? u.label}:${u.window ?? i}`} className="sg-seg">
            {!alone && <SenderGlyph sender={{ kind: "provider", provider: u.provider }} size={13} />}
            <b>{u.label}</b>
            <SegnoTicks pct={u.pct} threshold={threshold} />
            <span className="sg-what sg-num">
              {words.pct && <span data-level={usageLevel(u.pct, threshold)}>{words.pct}</span>}
              {words.pct && words.rest && " · "}
              {words.rest}
            </span>
          </span>
        );
      })}
    </span>
  );
}

/* ── What can be done, as text ────────────────────────────────────────────── */

const quiet = (run?: () => void) => (e: MouseEvent) => {
  // A press on a control is its own: it does not also open the card.
  e.stopPropagation();
  run?.();
};

/** The one thing to do, on the capsule: coloured text, never a pill. */
export function SegnoTextAction({ action, onAction }: { action: SegnoAction; onAction?: (action: SegnoAction) => void }) {
  return (
    <button type="button" className="sg-act" data-action={action.id} disabled={action.disabled} onClick={quiet(() => onAction?.(action))}>
      {action.label}
    </button>
  );
}

/** How many more wait behind this one: «+2», which passes to the next. */
export function SegnoCount({ count, onNext }: { count: number; onNext?: () => void }) {
  if (count <= 0) return null;
  return (
    <button type="button" className="sg-count sg-num" title={t("island.nextTip")} aria-label={t("island.moreNextAria", { count })} onClick={quiet(onNext)}>
      +{count}
    </button>
  );
}

export function SegnoClose({ onClose }: { onClose?: () => void }) {
  return (
    <button type="button" className="sg-close" aria-label={t("common.close")} onClick={quiet(onClose)}>
      <svg viewBox="0 0 12 12" width={10} height={10} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
        <path d="M3 3l6 6M9 3l-6 6" />
      </svg>
    </button>
  );
}

/* ── The card ─────────────────────────────────────────────────────────────── */

/** What the card says under the capsule's line: the detail, the command as it is, each account's meter. */
export function SegnoCardInfo({ notice, now, threshold = DEFAULT_THRESHOLD }: { notice: Pick<SegnoNotice, "detail" | "code" | "usage">; now: number; threshold?: number }) {
  useLocale();
  return (
    <>
      {notice.detail && <p className="sg-detail">{notice.detail}</p>}
      {notice.code && <code className="sg-code">{notice.code}</code>}
      {!!notice.usage?.length && (
        <div className="sg-use">
          {notice.usage.map((u, i) => (
            <div key={`${u.provider}:${u.account ?? u.label}:${u.window ?? i}`} className="sg-use-row">
              <span className="sg-use-name">
                <SenderGlyph sender={{ kind: "provider", provider: u.provider }} size={14} />
                {u.label}
              </span>
              <span className="sg-meter" aria-hidden="true">
                <i data-level={usageLevel(u.pct, threshold)} style={{ width: `${Math.max(0, Math.min(100, u.pct))}%` }} />
              </span>
              <span className="sg-use-said sg-num">{usageDetail(u, now)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * What the card adds under the capsule's line: its information, and the actions as full buttons
 * (the first one primary, the others with a hairline).
 */
export function SegnoCardBody({
  notice,
  now,
  threshold = DEFAULT_THRESHOLD,
  onAction,
}: {
  notice: Pick<SegnoNotice, "detail" | "code" | "usage" | "actions">;
  now: number;
  threshold?: number;
  onAction?: (action: SegnoAction) => void;
}) {
  const actions = notice.actions ?? [];
  return (
    <>
      <SegnoCardInfo notice={notice} now={now} threshold={threshold} />
      {actions.length > 0 && (
        <div className="sg-buttons">
          {actions.map((action, i) => (
            <button key={action.id} type="button" className="sg-button" data-face={i === 0 ? "primary" : "secondary"} data-action={action.id} disabled={action.disabled} onClick={quiet(() => onAction?.(action))}>
              {action.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/* ── At rest ──────────────────────────────────────────────────────────────── */

/**
 * What waits for the person once its presentation is over: the mark alone, with how many when more
 * than one. No ring: a request stays until it is answered.
 */
export function SegnoRest({ notice, count = 1, reducedMotion, onOpen }: { notice: Pick<SegnoNotice, "sender" | "severity" | "usage">; count?: number; reducedMotion?: boolean; onOpen?: () => void }) {
  const t = useT();
  return (
    <button type="button" className="sg-rest" data-reduced={reducedMotion || undefined} title={t("island.waitingForYou")} aria-label={tPlural("island.waitingRequestsAria", count)} onClick={onOpen}>
      <SegnoMark sender={senderOf(notice)} severity={notice.severity} />
      {count > 1 && <b className="sg-num">{count}</b>}
    </button>
  );
}

/* ── The capsule ──────────────────────────────────────────────────────────── */

type Phase = "closed" | "opening" | "open" | "holding" | "closing" | "gone";
/** How long the words take to open out of the mark, and to close back into it (segno.css). */
export const FOLD_OPEN_MS = 320;
export const FOLD_CLOSE_MS = 200;

/**
 * The words' way in and out. They open from the mark to their own width, measured once, and are
 * then let free (`settled`: a change of text finds room without a transition); to leave they are
 * held at the width they have, closed back into the mark, and the mark goes. Opacity and width
 * only. Without motion (`animate` false) they are simply there, or not.
 */
function useFold(open: boolean, animate: boolean) {
  const fold = useRef<HTMLSpanElement>(null);
  const [phase, setPhase] = useState<Phase>(animate ? "closed" : open ? "open" : "gone");
  const [width, setWidth] = useState<number | null>(null);
  const was = useRef<Phase>(phase);
  was.current = phase;
  useLayoutEffect(() => {
    if (!animate) {
      setPhase(open ? "open" : "gone");
      return;
    }
    const el = fold.current;
    if (!el) return;
    let frame = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    if (open) {
      const kept = el.style.maxWidth;
      el.style.maxWidth = "none";
      const natural = el.scrollWidth;
      el.style.maxWidth = kept;
      setWidth(natural + 18);
      frame = requestAnimationFrame(() => {
        setPhase("opening");
        timer = setTimeout(() => setPhase("open"), FOLD_OPEN_MS);
      });
    } else if (was.current !== "closed" && was.current !== "gone") {
      setWidth(el.offsetWidth);
      setPhase("holding");
      frame = requestAnimationFrame(() => {
        setPhase("closing");
        timer = setTimeout(() => setPhase("gone"), FOLD_CLOSE_MS);
      });
    }
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [open, animate]);
  return { fold, phase, width };
}

export interface SegnoCapsuleProps {
  notice: SegnoNotice;
  /** The time left, for the ring. None for what stays until answered. */
  life?: SegnoLife | null;
  /** For «reset fra 2 h». Defaults to the time of the render. */
  now?: number;
  /** The usage share from which the last tick turns amber (Settings › Notifiche). */
  threshold?: number;
  /** Shown, or leaving: the words close back into the mark and the capsule goes. */
  open?: boolean;
  /** The card is open under the line. */
  card?: boolean;
  /** False: no way in or out is drawn, it is there or not (a still picture, a test). */
  animate?: boolean;
  /** Reduced motion: the words only fade. Also follows the system's setting by itself. */
  reducedMotion?: boolean;
  /** Changes when the content was updated in place (a count): the mark pulses once. */
  bump?: string | number;
  onAction?: (action: SegnoAction) => void;
  /** The ×. Absent: there is none. */
  onClose?: () => void;
  /** «+N». */
  onNext?: () => void;
  /** A click on the body: open or close the card. */
  onToggle?: () => void;
  /** After the line, inside the fold (a host's own control). */
  children?: ReactNode;
}

export function SegnoCapsule({ notice, life, now = Date.now(), threshold = DEFAULT_THRESHOLD, open = true, card = false, animate = true, reducedMotion, bump, onAction, onClose, onNext, onToggle, children }: SegnoCapsuleProps) {
  useLocale();
  const { fold, phase, width } = useFold(open, animate);
  const shown = phase === "opening" || phase === "open" || phase === "holding";
  const compact = notice.actions?.find((a) => a.compact) ?? null;
  return (
    <div
      className="sg"
      role="group"
      aria-label={spoken(notice, now)}
      data-severity={notice.severity}
      data-open={shown || undefined}
      data-settled={phase === "open" || undefined}
      data-card={(card && phase === "open") || undefined}
      data-gone={phase === "gone" || undefined}
      data-reduced={reducedMotion || undefined}
      style={width == null ? undefined : ({ "--sg-w": `${width}px` } as CSSProperties)}
    >
      <div className="sg-row" onClick={onToggle}>
        <SegnoMark sender={senderOf(notice)} severity={notice.severity} life={life} bump={bump} />
        <span className="sg-fold" ref={fold}>
          {notice.usage?.length ? <SegnoSegments usage={notice.usage} now={now} threshold={threshold} /> : <SegnoText notice={notice} />}
          {compact && <SegnoTextAction action={compact} onAction={onAction} />}
          <SegnoCount count={notice.count ?? 0} onNext={onNext} />
          {children}
          {onClose && <SegnoClose onClose={onClose} />}
        </span>
      </div>
      <div className="sg-more" inert={!card}>
        <div className="sg-more-in">
          <div className="sg-more-pad">
            <SegnoCardBody notice={notice} now={now} threshold={threshold} onAction={onAction} />
          </div>
        </div>
      </div>
    </div>
  );
}
