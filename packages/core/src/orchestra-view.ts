import type { Conversation, DelegationPhase, DelegationReach, OrchestraAsk, OrchestraScore } from "@cadrega/contracts";

/** The caller supplies only cached metadata in this chat's scope, never a job's payload. */
export type RemoteView = Readonly<{
  id: string;
  key?: string;
  computer: string;
  phase: DelegationPhase;
  since: number;
  reach: DelegationReach;
  lastSeq: number;
  deliveredSeq: number;
  sends: number;
  stopPending: boolean;
  gap?: boolean;
  score?: string;
}>;

type Ask = Pick<OrchestraAsk, "chat" | "kind" | "at"> & { descendant?: boolean };
export type TreeExtra = Readonly<{
  jobs?: readonly RemoteView[];
  asks?: readonly Ask[];
  blocked?: ReadonlyMap<string, string>;
  rootGoal?: string;
  fallbackTitle?: string;
  maxChars?: number;
}>;

export interface Entry {
  kind: "chat" | "job" | "score";
  id: string;
  key: string;
  priority: 1 | 2 | 3 | 4;
  at: number;
  live: boolean;
  unread: boolean;
  state: string;
  reason?: string;
  computer?: string;
  urgentRank?: number;
}

/** Fold a root's asks onto direct children. Walk only the requested ancestry, never the whole tree. */
export function scopeTreeAsks(
  parent: string,
  asks: readonly Ask[],
  get: (id: string) => Conversation | undefined,
): Ask[] {
  const result: Ask[] = [];
  for (const ask of asks) {
    const seen = new Set([parent]);
    let id = ask.chat;
    while (!seen.has(id)) {
      seen.add(id);
      const child = get(id);
      if (!child?.orchestra || child.botDeletedAt != null) break;
      if (child.orchestra.parent === parent) {
        result.push({ chat: id, at: ask.at, kind: ask.kind, descendant: id !== ask.chat });
        break;
      }
      id = child.orchestra.parent;
    }
  }
  return result;
}

export function remoteViews(conversation: Conversation, cached: readonly RemoteView[] = []): RemoteView[] {
  const jobs = new Map<string, RemoteView>();
  const orphaned = new Set<string>();
  for (const d of conversation.delegations ?? []) {
    if (d.orphaned) {
      orphaned.add(d.id);
      continue;
    }
    // Older stores have no remote plan binding. Read only the optional presentation fields.
    const { orchestra }: typeof d & {
      orchestra?: { key: string; score?: { id: string }; gap?: unknown; waiting?: string };
    } = d;
    jobs.set(d.id, {
      id: d.id, computer: d.target.name, phase: d.phase, since: d.since,
      reach: "unknown", lastSeq: d.lastSeq, deliveredSeq: d.deliveredSeq,
      sends: d.sends?.length ?? 0, stopPending: d.stopAskedAt != null,
      key: orchestra?.key, score: orchestra?.score?.id, gap: !!orchestra?.gap || orchestra?.waiting === "gap",
    });
  }
  for (const job of cached) {
    const own = jobs.get(job.id);
    jobs.set(job.id, own ? { ...own, ...job, key: job.key ?? own.key, score: job.score ?? own.score,
      gap: job.gap ?? own.gap } : job);
  }
  for (const id of orphaned) jobs.delete(id);
  return [...jobs.values()];
}

export function remoteLive(job: RemoteView) {
  return job.sends > 0 || job.stopPending || ["asked", "accepted", "working", "waitingForPerson"].includes(job.phase);
}

function localState(child: Conversation) {
  const link = child.orchestra;
  if (child.state === "approval" || child.state === "cancelling") return child.state;
  if (child.runId || link?.live || child.state === "running") return "running";
  if (link?.held) return "held";
  if (link?.pending) return "queued";
  const state = link?.report?.status ?? child.state;
  return state === "interrupted" ? "stopped" : state ?? "waiting";
}

export function scoreGoing(score: OrchestraScore, liveChats: ReadonlySet<string>, jobs: readonly RemoteView[]) {
  return !score.endedAt || score.tasks.some(task =>
    task.state === "blocked" || (task.chat && liveChats.has(task.chat))) ||
    jobs.some(job => job.score === score.id && remoteLive(job));
}

function blockage(blocked: ReadonlyMap<string, string> | undefined, id: string) {
  const why = blocked?.get(id);
  if (!why || /^(needs|prerequisite|dependency)$/.test(why)) return;
  // Never copy an arbitrary provider error or a note into the session.
  return ["budget", "capacity", "delivery", "gap"].includes(why) ? why : "blocked";
}

function recent(a: Entry, b: Entry) {
  return b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Snapshot only. No acknowledgements, relative clocks, or sorting the caller's arrays. */
export function treeEntries(
  conversation: Conversation,
  children: readonly Conversation[],
  scores: readonly OrchestraScore[],
  extra: TreeExtra = {},
): Entry[] {
  const asks = new Map<string, Ask[]>();
  for (const ask of extra.asks ?? conversation.orchestraAsks ?? []) {
    const group = asks.get(ask.chat) ?? [];
    group.push(ask);
    asks.set(ask.chat, group);
  }
  const entries = new Map<string, Entry>();
  const liveChats = new Set<string>();
  for (const child of children) {
    const link = child.orchestra;
    if (child.botDeletedAt != null || (link?.parent && link.parent !== conversation.id)) continue;
    const id = child.id ?? link?.key;
    if (!id) continue;
    const state = localState(child);
    const open = asks.get(id) ?? [];
    const descendants = open.filter(a => a.descendant).length;
    const direct = open.filter(a => !a.descendant);
    const notes = link?.notes?.filter(n => !n.read) ?? [];
    const report = link?.report;
    const answer = !!report && !report.read;
    const unread = answer || notes.length > 0;
    const urgent = notes.some(n => n.urgent);
    const blocked = blockage(extra.blocked, id);
    const action = open.length || state === "approval" || blocked;
    const live = !!open.length || ["running", "cancelling", "approval", "queued", "held"].includes(state);
    if (live) liveChats.add(id);
    const flags = [
      direct.some(a => a.kind === "question") && "question",
      state !== "approval" && direct.some(a => a.kind === "permission") && "approval",
      descendants && (descendants + (descendants === 1 ? " ask below" : " asks below")), blocked,
      answer && "unread answer", urgent ? "urgent note" : notes.length && "unread note",
    ].filter(Boolean);
    const at = Math.max(child.updatedAt ?? 0, child.createdAt ?? 0, link?.live?.startedAt ?? 0,
      link?.pending?.at ?? 0, link?.held?.at ?? 0, report?.at ?? 0, link?.dropped?.at ?? 0);
    entries.set("chat:" + id, {
      kind: "chat", id, key: link?.key ?? id, state, live, unread,
      priority: action || unread || state === "failed" ? 1 : live ? 2 : 4,
      urgentRank: action ? 0 : unread ? 1 : 2,
      at: open.length ? open.reduce((latest, a) => Math.max(latest, a.at ?? 0), 0) :
        !action && unread ? Math.max(answer ? report?.at ?? 0 : 0, ...notes.map(n => n.at ?? 0)) : at,
      reason: flags.join(", "),
    });
  }
  const jobs = remoteViews(conversation, extra.jobs);
  for (const job of jobs) {
    const { id, phase, sends, stopPending, gap, computer, reach } = job;
    const debt = job.lastSeq - job.deliveredSeq;
    const unread = debt > 0;
    const live = remoteLive(job);
    const blocked = blockage(extra.blocked, id);
    const action = phase === "waitingForPerson" || stopPending || gap || blocked;
    const flags = [stopPending && "stop pending", gap && "gap", blocked,
      sends && ("sends " + sends), unread && (debt + " in transit"), reach !== "unknown" && reach];
    entries.set("job:" + id, {
      kind: "job", id, key: job.key ?? id, state: phase, live, unread, computer,
      priority: action || unread || phase === "failed" ? 1 : live ? 2 : 4,
      urgentRank: action ? 0 : unread ? 1 : 2,
      at: job.since ?? 0, reason: flags.filter(Boolean).join(", "),
    });
  }
  for (const score of scores) {
    const live = scoreGoing(score, liveChats, jobs);
    const blocked = blockage(extra.blocked, score.id);
    entries.set("score:" + score.id, {
      kind: "score", id: score.id, key: score.id, state: live ? "going" : "ended",
      live, unread: false, priority: blocked ? 1 : live ? 3 : 4, urgentRank: 0,
      at: score.endedAt ?? score.createdAt ?? 0, reason: blocked ?? (score.tasks.length + " tasks"),
    });
  }

  const sorted = [...entries.values()].sort(recent);
  const urgent = sorted.filter(e => e.priority === 1).sort((a, b) => a.urgentRank! - b.urgentRank!);
  const active = sorted.filter(e => e.priority === 2);
  const local = active.filter(e => e.kind === "chat");
  const remote = active.filter(e => e.kind === "job");
  const ordered = active[0]?.kind === "job" ? [remote, local] : [local, remote];
  const alternating: Entry[] = [];
  for (let i = 0; i < Math.max(local.length, remote.length); i++) {
    for (const group of ordered) if (group[i]) alternating.push(group[i]!);
  }
  return [...urgent, ...alternating, ...sorted.filter(e => e.priority === 3), ...sorted.filter(e => e.priority === 4)];
}
