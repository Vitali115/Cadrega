import { useRef, type MouseEvent, type ReactNode } from "react";
import { NOTIFICATION_DEFAULTS } from "@cadrega/contracts";
import { useLocale, useT } from "../../i18n";
import { presentActivity, type NotificationPresentation } from "../../notch/model";
import { CloseButton, IslandButton, useIslandSlots } from "../parts";
import { actionFace, type Activity, type ActivityAction, type ActivityContext, type ActivityRenderers } from "../types";
import { SegnoCardInfo, SegnoSegments, SegnoText } from "./Segno";
import { SegnoMark } from "./marks";
import type { SegnoLife, SegnoNotice } from "./types";
import { senderOf } from "./words";
import "./segno.css";

/**
 * «Segno» in the island: the four renderers every notification kind gives the island, drawn from
 * the engine's presentation (notch/model.ts `NotificationPresentation`). The island lays them out
 * as one capsule (Island.tsx): `minimal` is the mark of who speaks, `leading` the words that open
 * out of it, `trailing` what can be done as text (the one action, «+N», the ×), `expanded` what
 * the card adds under the line, with full buttons.
 *
 * Every button is the island's own (parts.tsx `IslandButton`, `CloseButton`): a press goes
 * through `ctx.press` with the action as drawn, armed where the engine asks for it.
 */

/** What a kind says in its own way, over the presentation's words. */
export type SegnoWords = Partial<Pick<SegnoNotice, "subject" | "text" | "word" | "wordTone" | "detail">>;

export interface SegnoLook<D> {
  /** The kind's own words where the presentation's are not the ones to show (a reminder, an update). */
  words?: (ctx: ActivityContext<D>, p: NotificationPresentation) => SegnoWords;
  /**
   * On the capsule, a request drawn WHOLE beside the words and the action that answers it (a
   * permission short enough for one line). `shown` is called as it is drawn: what the action may
   * then answer. Null: only the presentation's own compact action is offered. `room` is how wide
   * the line may be (px), when the island knows: a request that would not fit is not drawn there.
   */
  inline?: (ctx: ActivityContext<D>, room: number | undefined) => { text: string; action: ActivityAction; shown: () => void } | null;
  /** In the card, in place of the presentation's code (a permission draws its request's parts). */
  request?: (ctx: ActivityContext<D>) => ReactNode;
  /** In the card, a line under the request: why it can only be opened. */
  note?: (ctx: ActivityContext<D>) => string | null;
  /** In the card, 0–1 of a work under way. */
  progress?: (ctx: ActivityContext<D>) => number | undefined;
  /** The card's buttons, from the presentation's order (the first is the full one). */
  cardActions?: (ctx: ActivityContext<D>, ordered: ActivityAction[]) => ActivityAction[];
}

/**
 * An activity's presentation. The queue makes it when the activity is pushed; one drawn without a
 * queue (a still picture, a test) gets the same one, with the default settings.
 */
export function presentationOf(activity: Activity<any>): NotificationPresentation | undefined {
  return activity.presentation ?? (activity.notificationTopic ? presentActivity(activity, NOTIFICATION_DEFAULTS, 0).presentation : undefined);
}

/** The presentation as the pieces of «Segno» read it, with the kind's own words over it. */
export function noticeOf(p: NotificationPresentation, words: SegnoWords = {}): SegnoNotice {
  return {
    sender: p.sender,
    severity: p.severity,
    subject: p.subject,
    text: p.text,
    word: p.word,
    detail: p.detail,
    code: p.code,
    usage: p.usage?.map((u) => ({ provider: u.provider, account: u.account, label: u.label, pct: u.pct, window: u.windowLabel, resetsAt: u.resetsAt })),
    ...words,
  };
}

/** Whether it stays until answered: then it has no ring, whatever clock its presentation has. */
const stays = (activity: Activity<any>, p: NotificationPresentation) => !!activity.persistent || p.severity === "block";

/** The time left, from the queue's clock: null for what stays and for what has no clock. */
export function lifeOf(ctx: ActivityContext<any>, p: NotificationPresentation, now: number): SegnoLife | null {
  const clock = ctx.clock;
  if (!clock || stays(ctx.activity, p) || ctx.mode === "minimal") return null;
  return { totalMs: clock.totalMs, leftMs: Math.max(0, clock.expiresAt - (clock.pausedAt ?? now)), running: clock.pausedAt === null };
}

/** The presentation's actions as the activity's own, in the presentation's order: what a button draws and presses. */
export function orderedActions(ctx: ActivityContext<any>, p: NotificationPresentation): ActivityAction[] {
  const own = ctx.activity.actions ?? [];
  return p.actions.map((a) => own.find((x) => x.id === a.id)).filter((a): a is ActivityAction => !!a);
}

/** The one action offered on the capsule: the first the presentation marks compact and not disabled. */
export function compactOf(ctx: ActivityContext<any>, p: NotificationPresentation): ActivityAction | undefined {
  const first = p.actions.find((a) => a.compact && !a.disabled);
  return first && ctx.activity.actions?.find((a) => a.id === first.id && !a.disabled);
}

/**
 * What a notification shows, in one string: the mark pulses once when it changes in place (a
 * count that grows), never for an update that shows the same (the engine pushes what stands
 * again at every pass, and each push is a new `revision`).
 */
export function shownKey(activity: Activity<any>, p: NotificationPresentation, notice: SegnoNotice) {
  return [activity.seq, notice.subject, notice.word, notice.text, p.count, ...(notice.usage ?? []).map((u) => Math.round(u.pct))].join("\u0000");
}

function Mark<D>({ ctx, look }: { ctx: ActivityContext<D>; look: SegnoLook<D> }) {
  const { now = Date.now } = useIslandSlots();
  const p = presentationOf(ctx.activity);
  if (!p) return null;
  const notice = noticeOf(p, look.words?.(ctx, p));
  const resting = ctx.mode === "minimal" ? (ctx.restingCount ?? 0) : 0;
  return (
    <>
      <SegnoMark sender={senderOf(notice)} severity={p.severity} life={lifeOf(ctx, p, now())} bump={shownKey(ctx.activity, p, notice)} />
      {resting > 1 ? <b className="sg-rest-n sg-num">{resting}</b> : null}
    </>
  );
}

function Words<D>({ ctx, look }: { ctx: ActivityContext<D>; look: SegnoLook<D> }) {
  useLocale();
  const { now = Date.now, room, inSight = true } = useIslandSlots();
  const p = presentationOf(ctx.activity);
  if (!p) return null;
  const notice = noticeOf(p, look.words?.(ctx, p));
  const inline = ctx.mode === "expanded" ? null : look.inline?.(ctx, room);
  if (inline && inSight) inline.shown();
  return (
    <>
      {notice.usage?.length ? <SegnoSegments usage={notice.usage} now={now()} threshold={p.limitThreshold} /> : <SegnoText notice={notice} />}
      {inline ? (
        <code className="sg-inline" data-consent-text>
          {inline.text}
        </code>
      ) : null}
    </>
  );
}

/**
 * Whether a request drawn on the capsule is in sight whole: not cut by an ellipsis, not past the
 * capsule's edge. Its «Consenti» answers only then (the pill's own rule: never beside text the
 * person cannot see in full).
 */
function inSightWhole(el: Element | null | undefined) {
  if (!el) return false;
  if (el.scrollWidth > el.clientWidth + 1) return false;
  const edge = el.closest(".isl-body")?.getBoundingClientRect();
  if (!edge) return true;
  const box = el.getBoundingClientRect();
  return box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5;
}

function Controls<D>({ ctx, look }: { ctx: ActivityContext<D>; look: SegnoLook<D> }) {
  const t = useT();
  const { next, focusable = true, room } = useIslandSlots();
  const guard = useRef<HTMLSpanElement>(null);
  const p = presentationOf(ctx.activity);
  if (!p) return null;
  const inline = ctx.mode === "expanded" ? null : (look.inline?.(ctx, room) ?? null);
  const action = inline?.action ?? compactOf(ctx, p);
  const waiting = ctx.queueCount ?? 0;
  return (
    <>
      {action ? (
        <span
          ref={guard}
          className="sg-act-slot"
          onClickCapture={
            inline
              ? (e: MouseEvent) => {
                  // The request this answers sits just before, in the same line.
                  const text = guard.current?.closest(".sg-fold")?.querySelector("[data-consent-text]");
                  if (!inSightWhole(text)) e.stopPropagation();
                }
              : undefined
          }
        >
          <IslandButton key={actionFace(action)} action={action} ctx={ctx} className="sg-act">
            {action.label}
          </IslandButton>
        </span>
      ) : null}
      {waiting > 0 ? (
        <button
          type="button"
          className="sg-count sg-num"
          tabIndex={focusable ? undefined : -1}
          title={t("island.nextTip")}
          aria-label={t("island.moreNextAria", { count: waiting })}
          onClick={(e) => {
            e.stopPropagation();
            next?.();
          }}
        >
          +{waiting}
        </button>
      ) : null}
      {p.dismissible ? <CloseButton ctx={ctx} className="sg-close" size={11} /> : null}
    </>
  );
}

function Card<D>({ ctx, look }: { ctx: ActivityContext<D>; look: SegnoLook<D> }) {
  useLocale();
  const { now = Date.now } = useIslandSlots();
  const p = presentationOf(ctx.activity);
  if (!p) return null;
  const notice = noticeOf(p, look.words?.(ctx, p));
  const request = look.request?.(ctx);
  const note = look.note?.(ctx);
  const progress = look.progress?.(ctx);
  const ordered = orderedActions(ctx, p);
  const actions = look.cardActions?.(ctx, ordered) ?? ordered;
  return (
    <>
      <SegnoCardInfo notice={request ? { ...notice, code: undefined } : notice} now={now()} threshold={p.limitThreshold} />
      {request}
      {note ? <p className="sg-note">{note}</p> : null}
      {progress !== undefined ? (
        <span className="sg-meter sg-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, Math.max(0, progress)) * 100)}>
          <i style={{ width: `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%` }} />
        </span>
      ) : null}
      {actions.length ? (
        <div className="sg-buttons">
          {actions.map((action, i) => (
            <IslandButton key={actionFace(action)} action={action} ctx={ctx} className="sg-button" face={i === 0 ? "primary" : "secondary"}>
              {action.label}
            </IslandButton>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** The renderers of a notification kind, in the look of «Segno». */
export function segnoRender<D>(look: SegnoLook<D> = {}): ActivityRenderers<D> {
  return {
    minimal: (ctx) => <Mark ctx={ctx} look={look} />,
    leading: (ctx) => <Words ctx={ctx} look={look} />,
    trailing: (ctx) => <Controls ctx={ctx} look={look} />,
    expanded: (ctx) => <Card ctx={ctx} look={look} />,
  };
}
