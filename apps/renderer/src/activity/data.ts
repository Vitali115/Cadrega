import { t } from "../i18n";
/**
 * What the Riepilogo shows of a chat, as plain data (apps/shell/src/panel/activity/data.rs): pure
 * derivations of the chat's record and what the core said, so the card memoizes them and its checks
 * read the same as the native card's. Nothing here draws or asks.
 */
import {
  pullRequestVisual,
  type ChatMedia,
  type ChatPresence,
  type ChatPullRequest,
  type ChildStopSubject,
  type Conversation,
  type EnvironmentResource,
  type ExecutionSummary,
  type OrchestraScore,
  type WidgetEntry,
  type WorkMilestone,
} from "@cadrega/contracts";

// ── The chat as a fork ──────────────────────────────────────────────────────────────────────────

export interface ForkView {
  /** It is a fork of another chat. */
  of: boolean;
  /** The chat it was made from, while the window still has it: a row that opens it. */
  parent: { id: string; title: string } | null;
  /** How many forks were made from this one and are still there. */
  forks: number;
}

/** The chat as a fork (data.rs `fork`): its source (`forkOf`, else the family's first), and its forks. */
export function forkOf(c: Pick<Conversation, "id" | "forkOf" | "forkRoot">, all: readonly Pick<Conversation, "id" | "title" | "forkOf" | "botDeletedAt">[]): ForkView | null {
  const alive = all.filter((x) => !x.botDeletedAt);
  const source = [c.forkOf, c.forkRoot].find((id) => !!id && id !== c.id);
  const found = source ? alive.find((x) => x.id === source) : undefined;
  const parent = found ? { id: found.id, title: found.title || t("activity.data.originalChat") } : null;
  const forks = alive.filter((x) => x.id !== c.id && x.forkOf === c.id).length;
  return source || forks > 0 ? { of: !!source, parent, forks } : null;
}

// ── Pull requests ──────────────────────────────────────────────────────────────────────────────

/**
 * A pull request's state in the card's words (data.rs `pr_state`), and whether it is one to act on
 * (failed checks, conflicts): «bozza», «check in corso», «check falliti», «conflitti», «pronta»,
 * «check superati», «unita», «chiusa»; none while it is plainly open or not read from GitHub yet.
 */
export function prState(item: Pick<ChatPullRequest, "pending" | "pullRequest">): { word: string | null; alarm: boolean } {
  if (item.pending) return { word: null, alarm: false };
  const p = item.pullRequest;
  switch (pullRequestVisual(p)) {
    case "draft":
      return { word: t("activity.data.draft"), alarm: false };
    case "merged":
      return { word: t("activity.data.merged"), alarm: false };
    case "closed":
      return { word: t("activity.data.closed"), alarm: false };
    case "ready":
      return { word: t("activity.data.ready"), alarm: false };
    case "successful":
      return { word: t("activity.data.checksPassed"), alarm: false };
    case "in_progress":
      return { word: p.checks === "pending" ? t("activity.data.checksRunning") : null, alarm: false };
    case "failing":
      return p.mergeable === "conflicting" ? { word: t("activity.data.conflicts"), alarm: true } : { word: t("activity.data.checksFailed"), alarm: true };
    default:
      return { word: null, alarm: false };
  }
}

// ── «Obiettivo» ─────────────────────────────────────────────────────────────────────────────────

export type Mark = "pending" | "running" | "completed" | "failed";
export type Tone = "running" | "waiting" | "completed" | "failed";

export interface Badge {
  label: string;
  tone: Tone;
  /** The started chat it opens beside this one, when it stands for one. */
  chat?: string;
  title?: string;
}

export interface MilestoneView {
  id: string;
  title: string;
  note: string | null;
  mark: Mark;
  done: boolean;
  badge: Badge | null;
}

export interface WorkView {
  /** «2 di 5», or «rev 3» with no milestone. */
  head: string;
  goal: string;
  milestones: MilestoneView[];
  decisions: string[];
  /** Every milestone done: the section rests folded until the person opens it. */
  finished: boolean;
}

/** A started chat as a milestone's badge (data.rs `child_badge`). */
function childBadge(child: Conversation): Badge {
  const link = child.orchestra;
  const title = child.title || link?.key || child.id;
  const badge = (label: string, tone: Tone): Badge => ({ label, tone, chat: child.id, title });
  if (child.runId || link?.live || child.state === "running" || child.state === "approval" || child.state === "cancelling") return badge(t("chat.shared.runningLabelAlt"), "running");
  if (link?.pending || link?.held) return badge(t("chat.shared.waitingLabel"), "waiting");
  const status = link?.report?.status;
  if (status === "completed" || child.state === "completed") return badge(t("activity.data.readyLabel"), "completed");
  if (status === "failed" || child.state === "failed") return badge(t("activity.data.error"), "failed");
  if (status === "interrupted" || child.state === "interrupted") return badge(t("activity.data.stopped"), "failed");
  return badge(t("chat.shared.waitingLabel"), "waiting");
}

/** A milestone's link to Orchestra, live (data.rs `milestone_badge`). */
function milestoneBadge(m: WorkMilestone, children: readonly Conversation[], scores: readonly OrchestraScore[]): Badge | null {
  const link = m.link;
  if (!link) return null;
  if (link.kind === "chat") {
    const child = (link.conversationId ? children.find((c) => c.id === link.conversationId) : undefined) ?? children.find((c) => c.orchestra?.key === link.key);
    return child ? childBadge(child) : { label: link.key, tone: "waiting" };
  }
  const named = link.task ? `${link.score}:${link.task}` : link.score;
  const score = scores.find((s) => s.id === link.score);
  if (!score) return { label: named, tone: "waiting" };
  if (link.task) {
    const task = score.tasks.find((t) => t.id === link.task);
    if (!task) return { label: named, tone: "waiting" };
    const child = task.chat ? children.find((c) => c.id === task.chat) : undefined;
    if (child) return childBadge(child);
    if (task.state === "blocked") return { label: t("activity.data.blocked"), tone: "waiting", title: task.title };
    if (task.state === "skipped") return { label: t("activity.data.skipped"), tone: "failed", title: task.title };
    return { label: t("chat.shared.runningLabelAlt"), tone: "running", title: task.title };
  }
  if (score.endedAt) {
    const failed = score.tasks.some((t) => t.state === "skipped");
    return { label: failed ? t("activity.data.error") : t("activity.data.readyLabel"), tone: failed ? "failed" : "completed", title: score.title || score.id };
  }
  return { label: t("chat.shared.runningLabelAlt"), tone: "running", title: score.title || score.id };
}

const MILESTONE_MARK: Record<string, Mark> = { completed: "completed", in_progress: "running", blocked: "failed" };

/** The chat's durable objectives (data.rs `work`): none without a goal. */
export function workOf(c: Pick<Conversation, "id" | "work" | "scores">, all: readonly Conversation[]): WorkView | null {
  const work = c.work;
  if (!work?.goal) return null;
  const children = all.filter((x) => x.orchestra?.parent === c.id && !x.botDeletedAt);
  const total = work.milestones.length;
  const done = work.milestones.filter((m) => m.status === "completed").length;
  const milestones = work.milestones.map((m) => ({
    id: m.id,
    title: m.title,
    note: m.note || null,
    mark: MILESTONE_MARK[m.status] ?? "pending",
    done: m.status === "completed",
    badge: milestoneBadge(m, children, c.scores ?? []),
  }));
  return {
    head: total > 0 ? t("chat.shared.of", { at: done, total }) : `rev ${work.rev}`,
    goal: work.goal,
    milestones,
    decisions: [...(work.decisions ?? [])],
    finished: total > 0 && done === total,
  };
}

/**
 * A milestone's state in one word, for its row's tooltip (its mark says it at rest): its Orchestra
 * badge's when it has one, else «in corso», «fermo»; none for one still to start or done.
 */
export function milestoneWord(m: Pick<MilestoneView, "badge" | "mark">): string | null {
  if (m.badge) return m.badge.label;
  return m.mark === "running" ? t("chat.shared.runningLabelAlt") : m.mark === "failed" ? t("activity.data.stopped") : null;
}

/**
 * Whether a section is folded. «Obiettivo» rests folded once every milestone is done: for it the
 * remembered fold is the person's choice the other way from that rest (card.rs `is_folded`).
 */
export const isFolded = (toggled: boolean, restsFolded = false) => toggled !== restsFolded;

// ── Processes, subagents ──────────────────────────────────────────────────────────────────────

/**
 * The chat's background processes (data.rs `processes`): a command started in a terminal is one
 * process, however many ports it opens; a server found inside a plain shell shows on its own. The
 * oldest first; exited ones are gone.
 */
export function processesOf(resources: readonly EnvironmentResource[]): EnvironmentResource[] {
  const live = resources.filter((r) => r.status !== "exited");
  const commands = live.filter((r) => r.kind === "terminal" && r.command);
  return [...commands, ...live.filter((r) => r.kind === "server" && !commands.some((c) => c.terminalId && c.terminalId === r.terminalId))].sort((a, b) => a.startedAt - b.startedAt);
}

const isLive = (e: Pick<ExecutionSummary, "status">) => e.status === "running" || e.status === "waiting";

export interface AgentsView {
  /** The marks shown: those at work, else the latest that ended; five at most. */
  faces: ExecutionSummary[];
  running: number;
  finished: number;
}

/** The chat's subagents (data.rs `agents`): its executions that are neither a whole chat nor a process. */
export function agentsOf(agents: readonly ExecutionSummary[]): AgentsView | null {
  if (!agents.length) return null;
  const running = agents.filter(isLive).sort((a, b) => b.lastSeq - a.lastSeq);
  const finished = agents.filter((e) => !isLive(e)).sort((a, b) => (b.endedAt ?? b.lastSeq) - (a.endedAt ?? a.lastSeq));
  return { faces: (running.length ? running : finished).slice(0, 5), running: running.length, finished: finished.length };
}

// ── Orchestra ───────────────────────────────────────────────────────────────────────────────────

/**
 * One chat its agent started, in the tree's order (data.rs `Started`). Its row says where it stands
 * without a word at rest: its mark breathes while it works, dims once done; its title is red when it
 * ended badly, amber when it asks; its words are its tooltip.
 */
export interface StartedRow {
  id: string;
  title: string;
  provider: string | undefined;
  word: string;
  depth: number;
  amber: boolean;
  red: boolean;
  working: boolean;
  done: boolean;
  /** What its stop names, exactly as the core published it on its row (`ChatPresence.stop`). */
  stop: ChildStopSubject | null;
}

const WORKING = new Set(["running", "waiting", "queued"]);

/** Its row, from its presence and its tree's word and tone (orchestraTree.ts). */
export function startedRow(chat: ChatPresence, depth: number, word: string, tone: "attention" | "failure" | "faint" | "calm", state: string, provider?: string): StartedRow {
  return {
    id: chat.id,
    title: chat.title || "Chat",
    provider: chat.provider ?? provider,
    word,
    depth,
    amber: tone === "attention",
    red: tone === "failure",
    working: WORKING.has(state),
    done: state === "completed",
    stop: chat.stop ?? null,
  };
}

/**
 * The stop of ONE started chat, as its row was drawn (data.rs `stop_subject`, commit e8262b31c):
 * `orchestra.stop` with the subject the core published, every value sent back as published — its
 * `runId` and `turnId` strings, its `since` the very number (never re-parsed, never a float made of
 * an integer, never a string). None for a row with nothing at work.
 */
export function stopRequest(row: Pick<StartedRow, "id" | "stop">): { method: "orchestra.stop"; conversationId: string; subject: ChildStopSubject } | null {
  const s = row.stop;
  if (!s) return null;
  if (s.kind === "run" && !(typeof s.runId === "string" && s.runId)) return null;
  if (s.kind === "held" && !(typeof s.turnId === "string" && s.turnId)) return null;
  if (s.kind === "queued" && !(typeof s.since === "number" && Number.isFinite(s.since))) return null;
  return { method: "orchestra.stop", conversationId: row.id, subject: s };
}

// ── «Artefatti» ─────────────────────────────────────────────────────────────────────────────────

export type Artifact = { kind: "picture"; media: ChatMedia; index: number } | { kind: "widget"; entry: WidgetEntry; index: number; title: string };

export interface ArtifactsView {
  count: number;
  /** Four places at most, the latest first. */
  items: Artifact[];
  /** What «Visualizza tutto» and the fourth place open: the Media tab while there are pictures, else Widget. */
  tool: "media" | "widgets";
}

const IMAGE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const isImage = (m: Pick<ChatMedia, "type">) => IMAGE.has(m.type);
/** The chat's pictures, the latest first: the image viewer's list, by whose places «Artefatti» opens it. */
export const picturesOf = (media: readonly ChatMedia[] | null | undefined) => (media ?? []).filter((m) => isImage(m) && !!m.id);

/**
 * «Artefatti» (data.rs `artifacts`): the chat's pictures and widgets, each list the latest first,
 * merged by when each was made (`createdAt`; one without it keeps its list's place). A picture's
 * index is its place among the pictures, a widget's among the widgets, as the viewers count them.
 * None without any. `media` is the list as `useChatMedia` gives it, the latest first.
 */
export function artifactsOf(media: readonly ChatMedia[] | null | undefined, widgets: readonly WidgetEntry[] | null | undefined, places = 4): ArtifactsView | null {
  const pictures = picturesOf(media);
  const shown = widgets ?? [];
  const count = pictures.length + shown.length;
  if (!count) return null;
  const at = (v: { createdAt?: number }) => v.createdAt ?? Number.NEGATIVE_INFINITY;
  const items: Artifact[] = [];
  let p = 0,
    w = 0;
  while (items.length < places && (p < pictures.length || w < shown.length)) {
    const a = pictures[p],
      b = shown[w];
    const pictureFirst = a && b ? at(a) >= at(b) : !!a;
    if (pictureFirst) items.push({ kind: "picture", media: a!, index: p++ });
    else {
      const entry = b!;
      items.push({ kind: "widget", entry, index: w++, title: entry.visual?.title || "Widget" });
    }
  }
  return { count, items, tool: pictures.length ? "media" : "widgets" };
}
