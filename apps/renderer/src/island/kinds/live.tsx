import { t, tPlural, useT } from "../../i18n";
import { IslandIcon } from "../icons";
import { BeatMark, Duration, PillButton, RunGlyph } from "../parts";
import { PRIORITY, type ActivityAction, type ActivityContext, type ActivityInput } from "../types";

/**
 * Work in progress: a chat at work, or an orchestrated session (Orchestra's
 * started chats). Compact: its live mark and the time it has been at it, and on
 * the right what moves (the chats as dots, or the lines changed); open: what it
 * does now, each started chat with its state, the spend against the budget.
 */
export type LiveStatus = "starting" | "working" | "waiting" | "done" | "failed";
export type MarkState = "working" | "waiting" | "asks" | "done" | "failed" | "idle";

export interface LiveMark {
  id: string;
  label: string;
  state: MarkState;
}

export interface LiveData {
  scope: "chat" | "orchestra";
  title: string;
  provider?: string;
  model?: string;
  status: LiveStatus;
  /** What it does now: «Editing island.css». */
  step?: string;
  startedAt: number;
  finishedAt?: number;
  /** Orchestra: one per started chat. A chat: its steps, if it has any. */
  marks?: LiveMark[];
  /** Dollars spent, against the work's budget. */
  spend?: { used: number; budget?: number };
  /** Lines changed so far. */
  diff?: { added: number; removed: number; files?: number };
}

export interface LiveHandlers {
  onOpen?: () => void;
  onStop?: () => void;
}

/** $12.40, $70, $1,250. */
const money = (n: number) =>
  `$${Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function markTone(state: MarkState) {
  return state === "done" ? "ok" : state === "failed" ? "danger" : state === "asks" ? "accent" : state === "waiting" ? "warn" : "neutral";
}

/** The live mark: Orchestra's beating ring for a session, the turning arc for a chat. */
function LiveMarkIcon({ d, size }: { d: LiveData; size: number }) {
  const working = d.status === "working" || d.status === "starting";
  if (d.scope === "orchestra" && d.status !== "done" && d.status !== "failed") return <BeatMark size={size} working={working} />;
  return <RunGlyph size={size} state={d.status === "done" ? "done" : d.status === "failed" ? "failed" : d.status === "waiting" ? "waiting" : "working"} />;
}

function Dots({ marks, max = 6 }: { marks: LiveMark[]; max?: number }) {
  const shown = marks.slice(0, max);
  return (
    <span className="isl-dots-row" aria-hidden="true">
      {shown.map((m) => (
        <i key={m.id} data-state={m.state} data-tone={markTone(m.state)} />
      ))}
      {marks.length > max ? <span className="isl-dots-more">+{marks.length - max}</span> : null}
    </span>
  );
}

function Diff({ diff }: { diff: NonNullable<LiveData["diff"]> }) {
  return (
    <span className="isl-diff isl-num">
      <span className="isl-tone-ok">+{diff.added}</span>
      <span className="isl-tone-danger">−{diff.removed}</span>
    </span>
  );
}

function summary(d: LiveData) {
  if (d.scope === "orchestra" && d.marks?.length) {
    const count = (s: MarkState) => d.marks!.filter((m) => m.state === s).length;
    const parts = [
      count("working") && t("island.live.workingCount", { count: count("working") }),
      count("asks") && tPlural("island.live.asksCount", count("asks")),
      count("waiting") && t("island.live.waitingCount", { count: count("waiting") }),
      count("done") && tPlural("island.live.doneCount", count("done")),
      count("failed") && tPlural("island.live.failedCount", count("failed")),
    ].filter(Boolean);
    return parts.join(" · ");
  }
  return [d.provider, d.model].filter(Boolean).join(" · ");
}

function LiveCard({ ctx }: { ctx: ActivityContext<LiveData> }) {
  const t = useT();
  const d = ctx.data;
  const actions = ctx.activity.actions ?? [];
  const finished = d.status === "done" || d.status === "failed";
  return (
    <div className="isl-live" data-status={d.status} data-scope={d.scope}>
      <div className="isl-head">
        <span className="isl-live-mark">
          <LiveMarkIcon d={d} size={28} />
        </span>
        <div className="isl-titles">
          <div className="isl-eyebrow">{d.scope === "orchestra" ? "Orchestra" : t("island.live.chatWorking")}</div>
          <div className="isl-title">{d.title}</div>
          <div className="isl-sub">{summary(d)}</div>
        </div>
        <div className="isl-head-end">
          <Duration since={d.startedAt} until={finished ? (d.finishedAt ?? Date.now()) : undefined} className="isl-call-clock" />
        </div>
      </div>
      {d.step ? (
        <div className="isl-step" key={d.step}>
          <span className="isl-step-text" data-shimmer={!finished && !ctx.reducedMotion ? "" : undefined}>
            {d.step}
          </span>
          {d.diff ? <Diff diff={d.diff} /> : null}
        </div>
      ) : null}
      {d.scope === "orchestra" && d.marks?.length ? (
        <div className="isl-marks">
          {d.marks.slice(0, 6).map((m) => (
            <span key={m.id} className="isl-mark" data-state={m.state} data-tone={markTone(m.state)}>
              <i />
              <span>{m.label}</span>
            </span>
          ))}
        </div>
      ) : null}
      {d.spend ? (
        <div className="isl-spend">
          <span className="isl-num">
            {money(d.spend.used)}
            {d.spend.budget ? <span className="isl-sub"> {t("island.live.ofBudget", { budget: money(d.spend.budget) })}</span> : null}
          </span>
          {d.spend.budget ? (
            <span className="isl-meter" data-high={d.spend.used / d.spend.budget > 0.85 || undefined}>
              <i style={{ width: `${Math.min(100, (d.spend.used / d.spend.budget) * 100)}%` }} />
            </span>
          ) : null}
        </div>
      ) : null}
      {actions.length ? (
        <div className="isl-pill-row" data-count={actions.length} data-isl-interactive>
          {actions.map((a) => (
            <PillButton key={a.id} action={a} ctx={ctx} tone={ctx.activity.tone} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A chat or a session at work, as an activity. Push it again as it moves. */
export function liveActivity(id: string, data: LiveData, handlers: LiveHandlers = {}): ActivityInput<LiveData> {
  const finished = data.status === "done" || data.status === "failed";
  const actions: ActivityAction[] = [
    ...(handlers.onOpen ? [{ id: "open", label: t("common.open"), icon: "open", tone: "primary", run: () => handlers.onOpen?.() } satisfies ActivityAction] : []),
    ...(!finished && handlers.onStop
      ? [{ id: "stop", label: t("island.live.stop"), icon: "stop", tone: "danger", run: () => handlers.onStop?.() } satisfies ActivityAction]
      : []),
  ];
  return {
    id,
    kind: "live",
    priority: PRIORITY.live,
    label:
      data.scope === "orchestra"
        ? t("island.live.orchestraLabel", { title: data.title, status: data.step ?? data.status })
        : t("island.live.chatLabel", { title: data.title, status: data.step ?? data.status }),
    tone: data.status === "failed" ? "danger" : data.status === "done" ? "ok" : data.status === "waiting" ? "warn" : "accent",
    data,
    actions,
    persistent: !finished,
    ttlMs: finished ? 5000 : undefined,
    dismissible: finished,
    shape: "card",
    render: {
      leading: (ctx) => (
        <span className="isl-live-lead">
          <LiveMarkIcon d={ctx.data} size={18} />
          {ctx.data.status === "done" || ctx.data.status === "failed" ? (
            <span className="isl-live-word">{ctx.data.status === "done" ? t("island.live.done") : t("island.live.failed")}</span>
          ) : (
            <Duration since={ctx.data.startedAt} className="isl-live-time" />
          )}
        </span>
      ),
      trailing: (ctx) =>
        ctx.data.marks?.length && ctx.data.scope === "orchestra" ? (
          <Dots marks={ctx.data.marks} max={5} />
        ) : ctx.data.diff ? (
          <Diff diff={ctx.data.diff} />
        ) : (
          <IslandIcon name="sparkle" size={14} className="isl-tone-accent" />
        ),
      minimal: (ctx) => <LiveMarkIcon d={ctx.data} size={18} />,
      expanded: (ctx) => <LiveCard ctx={ctx} />,
    },
  };
}
