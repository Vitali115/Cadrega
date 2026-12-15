import type { Conversation, ConversationWork, OrchestraScore, WorkMilestone } from "@cadrega/contracts";
import { scrubSecrets } from "../../shared/src/secrets";
import { remoteLive, scoreGoing, treeEntries, type Entry, type RemoteView, type TreeExtra } from "./orchestra-view";
export type { TreeExtra, RemoteView } from "./orchestra-view";

/**
 * Single pure composer over `(conversation, orchestraChildren, scores)` that feeds all three
 * durable-objectives surfaces from one source of truth:
 * 1. UI projection (`composeWorkSummary`) — milestones enriched with live Orchestra chat/score state.
 * 2. Deterministic tree memory (`composeTreeMemory`) — injected once on a fresh session binding
 *    (provider or account switch) without consuming unread Orchestra reports.
 * 3. Automatic ~100-token child task framing (`composeChildWorkFrame`) — prepended read-only to
 *    Orchestra child / score prompts when the parent or root has durable `Conversation.work`.
 */

export type LiveWorkStatus = "waiting" | "running" | "completed" | "failed" | "stopped" | "blocked";

export interface ComposedMilestone {
  milestone: WorkMilestone;
  liveStatus?: LiveWorkStatus;
  liveTitle?: string;
  conversationId?: string;
}

const CHILD_FRAME_MAX_CHARS = 420;
const TREE_MEMORY_MAX_CHARS = 1400;

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
function clean(text: string): string {
  return scrubSecrets(text).replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, " ").replace(/\p{Cs}/gu, "�").trim();
}

function clip(text: string, max: number): string {
  if (max < 1) return "";
  const value = clean(text);
  if (value.length <= max) return value;
  const end = graphemes.segment(value).containing(max - 1)!.index;
  return value.slice(0, end).trimEnd() + "…";
}

function childLiveStatus(child: Conversation): LiveWorkStatus {
  const link = child.orchestra;
  if (child.runId || link?.live || child.state === "running" || child.state === "approval" || child.state === "cancelling") {
    return "running";
  }
  if (link?.pending) return "waiting";
  if (link?.held) return "waiting";
  const status = link?.report?.status;
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  if (status === "interrupted") return "stopped";
  if (child.state === "completed") return "completed";
  if (child.state === "failed") return "failed";
  if (child.state === "interrupted") return "stopped";
  return "waiting";
}

function resolveChatChild(
  children: readonly Conversation[],
  key: string,
  conversationId?: string,
): Conversation | undefined {
  if (conversationId) {
    const byId = children.find((c) => c.id === conversationId && !c.botDeletedAt);
    if (byId) return byId;
  }
  return children.find((c) => c.orchestra?.key === key && !c.botDeletedAt);
}

/** 1. UI projection: resolves milestone links against live Orchestra chats & scores. */
export function composeWorkSummary(
  work: ConversationWork,
  children: readonly Conversation[],
  scores: readonly OrchestraScore[],
  jobs: readonly RemoteView[] = [],
): ComposedMilestone[] {
  const liveChats = new Set(children.filter(c => !c.botDeletedAt &&
    (childLiveStatus(c) === "running" || c.orchestra?.pending || c.orchestra?.held)).map(c => c.id));
  return work.milestones.map((milestone) => {
    const link = milestone.link;
    if (!link) return { milestone };
    if (link.kind === "chat") {
      const child = resolveChatChild(children, link.key, link.conversationId);
      if (!child) return { milestone };
      return {
        milestone,
        liveStatus: childLiveStatus(child),
        liveTitle: child.title || child.orchestra?.key || link.key,
        conversationId: child.id,
      };
    }
    const score = scores.find((s) => s.id === link.score);
    if (!score) return { milestone };
    if (link.task) {
      const task = score.tasks.find((t) => t?.id === link.task);
      if (!task) return { milestone };
      if (task.chat) {
        const child = children.find((c) => c.id === task.chat && !c.botDeletedAt);
        if (child) {
          return {
            milestone,
            liveStatus: childLiveStatus(child),
            liveTitle: task.title || child.title,
            conversationId: child.id,
          };
        }
      }
      const remote = jobs.find(j => j.score === score.id && j.key === score.id + ":" + task.id);
      if (remote) {
        const liveStatus: LiveWorkStatus = remote.phase === "waitingForPerson" ? "blocked" :
          remoteLive(remote) ? (remote.phase === "working" ? "running" : "waiting") :
          remote.phase === "done" ? "completed" : remote.phase === "failed" ? "failed" : "stopped";
        return { milestone, liveStatus, liveTitle: task.title || remote.key };
      }
      const liveStatus: LiveWorkStatus =
        task.state === "blocked" ? "blocked" : task.state === "skipped" ? "failed" : "running";
      return { milestone, liveStatus, liveTitle: task.title || `${score.id}:${task.id}` };
    }
    const anyFailed = score.tasks.some((t) => t.state === "skipped") ||
      jobs.some(j => j.score === score.id && j.phase === "failed");
    const liveStatus: LiveWorkStatus = scoreGoing(score, liveChats, jobs) ? "running" : anyFailed ? "failed" : "completed";
    return { milestone, liveStatus, liveTitle: score.title || score.id };
  });
}

const header = "[Cadrega tree memory — read-only context for this fresh session]";
const lookup = "orchestra_list / job_list";
const count = (n: number) => n > 99_999 ? "99999+" : String(n);

function footer(omitted: readonly Entry[], limit: number) {
  const active = count(omitted.filter(e => e.live).length);
  const urgent = count(omitted.filter(e => e.priority === 1).length);
  const byKind = (kind: Entry["kind"]) => count(omitted.filter(e => e.kind === kind).length);
  const signals = "active " + active + ", urgent " + urgent;
  const types = "chats " + byKind("chat") + ", jobs " + byKind("job") + ", scores " + byKind("score");
  return ["Omitted: " + types + ", " + signals + ". See " + lookup,
    signals + ". " + lookup, lookup, "orchestra_list", ""].find(s => s.length <= limit)!;
}

function goalLine(conversation: Conversation, scores: readonly OrchestraScore[], extra: TreeExtra) {
  const work = conversation.work;
  if (work?.goal) return "Goal (rev " + work.rev + "): " + work.goal;
  if (extra.rootGoal?.trim()) return "Root goal: " + extra.rootGoal;
  const title = [extra.fallbackTitle, conversation.title, ...scores.filter(s => !s.endedAt).map(s => s.title)]
    .find(t => t?.trim() && !/^(?:nuova chat|new chat|untitled)$/i.test(t.trim()));
  return title ? "Goal hint: " + title : "Obiettivo non impostato, verifica l'ultima richiesta";
}

function details(work: ConversationWork | undefined, room: number) {
  const milestone = work?.milestones.find(m => m.status === "in_progress");
  const decision = work?.decisions?.at(-1);
  const parts: string[] = [];
  if (milestone) parts.push("Milestone: " + milestone.title);
  if (decision) parts.push("Decision: " + decision);
  if (!parts.length) return "";
  const width = Math.floor(Math.min(room, 160) / parts.length);
  return width >= 18 ? parts.map(part => "\n" + clip(part, width - 1)).join("") : "";
}

function row(entry: Entry, width: number, firstChat: boolean) {
  const prefix = entry.kind === "job" ? "Job " : entry.kind === "score" ? "Score " :
    firstChat && width >= 100 ? "Orchestra chats: " : "Chat ";
  const state = " (" + entry.state + (entry.reason ? ", " + entry.reason : "") + ")";
  const room = width - prefix.length - state.length;
  const computer = entry.kind === "job" ? " @" + clip(entry.computer || "?", Math.max(1, Math.min(20, room - 20))) : "";
  const available = Math.min(64, room - computer.length);
  const key = clean(entry.key);
  if (available < 10) {
    // At very small budgets keep the phase and the most important flag.
    const short = entry.state + (entry.reason ? ", " + entry.reason : "");
    const label = prefix + clip(key, 12) + computer + " (";
    return label + clip(short, width - label.length - 1) + ")";
  }
  if (key.length <= available) return prefix + key + computer + state;
  const id = clean(entry.id);
  const tail = graphemes.segment(id).containing(Math.max(0, id.length - 8));
  const suffix = tail && id.length - tail.index <= 8 ? id.slice(tail.index) : "";
  return prefix + clip(key, available - suffix.length) + suffix + computer + state;
}

/** The plan exposes identities for exact accounting independent of abbreviated display keys. */
export function planTreeMemory(
  conversation: Conversation,
  children: readonly Conversation[],
  scores: readonly OrchestraScore[],
  extra: TreeExtra = {},
): { text: string; rendered: Entry[]; omitted: Entry[] } | undefined {
  const all = treeEntries(conversation, children, scores, extra);
  if (!conversation.work && !all.length && !extra.rootGoal?.trim()) return undefined;
  const requested = Math.floor(extra.maxChars ?? TREE_MEMORY_MAX_CHARS);
  const max = Math.min(TREE_MEMORY_MAX_CHARS, Math.max(0, requested || 0));
  if (max < 360) return { text: footer(all, max), rendered: [], omitted: all };

  // All counts can only shrink. Reserve their maximum printed width (always <180).
  const reserveFooter = footer(all, 180).length + 1;
  const required = new Set<Entry>();
  if (all[0]?.priority === 1) required.add(all[0]);
  for (const kind of ["chat", "job"]) {
    const active = all.find(e => e.live && e.kind === kind);
    if (active) required.add(active);
  }
  const body = max - header.length - reserveFooter;
  const width = Math.min(120, Math.floor(body / Math.max(1, required.size))) - 1;
  const firstChat = all.find(e => e.kind === "chat");
  const rows = new Map<Entry, string>();
  for (const e of required) rows.set(e, "\n" + row(e, width, e === firstChat));
  let reserved = [...rows.values()].reduce((sum, line) => sum + line.length, 0);
  let goalRoom = Math.min(260 - header.length - 1, body - reserved - 1);
  if (max < TREE_MEMORY_MAX_CHARS) {
    // At a smaller bridge budget sacrifice the goal first, before dropping live signals.
    let spare = body - reserved - 1;
    for (const e of all) {
      if (e.priority === 4 || spare < 16) break;
      if (!required.has(e)) spare -= 1 + row(e, 119, e === firstChat).length;
    }
    goalRoom = Math.min(goalRoom, spare);
  }
  const goal = goalRoom >= 16 ? "\n" + clip(goalLine(conversation, scores, extra), goalRoom) : "";
  let text = header + goal;
  const rendered: Entry[] = [];
  const omitted: Entry[] = [];
  let full = false;
  let addedDetails = false;
  for (const entry of all) {
    if (!addedDetails && entry.priority === 4) {
      if (!full) text += details(conversation.work, max - text.length - reserveFooter);
      addedDetails = true;
    }
    const fixed = rows.get(entry);
    if (fixed) reserved -= fixed.length;
    if (full && !fixed) {
      omitted.push(entry);
      continue;
    }
    const line = fixed ?? "\n" + row(entry, 119, entry === firstChat);
    if (text.length + line.length + reserved + reserveFooter > max) {
      full = true;
      omitted.push(entry);
      continue;
    }
    text += line;
    rendered.push(entry);
  }
  if (!addedDetails && !full) text += details(conversation.work, max - text.length - reserveFooter);
  if (omitted.length) text += "\n" + footer(omitted, 180);
  else if (rendered.length && text.includes("…")) text += "\nSee " + lookup;
  return { text, rendered, omitted };
}

/** 2. Deterministic fresh-session context. Never consumes an unread report. */
export function composeTreeMemory(
  conversation: Conversation,
  children: readonly Conversation[],
  scores: readonly OrchestraScore[],
  extra?: TreeExtra,
): string | undefined {
  return planTreeMemory(conversation, children, scores, extra)?.text || undefined;
}

/**
 * 3. Automatic ~100-token (~420 chars max) read-only framing prepended to Orchestra child / score
 * prompts so children stay aligned with the parent/root durable objective without prompt bloat.
 */
export function composeChildWorkFrame(
  parent: Conversation,
  root: Conversation | undefined,
  childKey?: string,
  scoreRef?: { id: string; task: string },
): string | undefined {
  const work = parent.work ?? root?.work;
  if (!work?.goal) return undefined;

  const matched = work.milestones.filter((m) => {
    if (!m.link) return false;
    if (childKey && m.link.kind === "chat" && m.link.key === childKey) return true;
    if (
      scoreRef &&
      m.link.kind === "score" &&
      m.link.score === scoreRef.id &&
      (!m.link.task || m.link.task === scoreRef.task)
    ) {
      return true;
    }
    return false;
  });
  const focus = matched.length
    ? matched.slice(0, 2)
    : work.milestones.filter((m) => m.status === "in_progress").slice(0, 2);

  const parts: string[] = [`[Parent goal (read-only): ${clip(work.goal, 180)}`];
  if (focus.length) {
    const focusText = focus
      .map((m) => `${clip(m.title, 70)}${m.note ? ` (${clip(m.note, 50)})` : ""}`)
      .join("; ");
    parts.push(`Focus: ${focusText}`);
  }
  if (work.decisions?.length) {
    parts.push(`Decisions: ${work.decisions.slice(0, 2).map((d) => clip(d, 65)).join("; ")}`);
  }
  const body = parts.join("\n") + "]";
  if (body.length <= CHILD_FRAME_MAX_CHARS) return body;
  return `${clip(body.slice(0, -1), CHILD_FRAME_MAX_CHARS - 1)}]`;
}

/**
 * Remaps `Conversation.work` milestone links when forking a conversation:
 * updates `link.conversationId` for children copied into the fork, and drops stale
 * `conversationId` references for children left behind (preserving `link.key`).
 */
export function remapWorkForFork(
  work: ConversationWork,
  copied: ReadonlyMap<string, string>,
): ConversationWork {
  return {
    ...work,
    milestones: work.milestones.map((m) => {
      if (m.link?.kind !== "chat" || !m.link.conversationId) return { ...m };
      const mapped = copied.get(m.link.conversationId);
      if (mapped) {
        return { ...m, link: { ...m.link, conversationId: mapped } };
      }
      const { conversationId: _dropped, ...keep } = m.link;
      return { ...m, link: keep };
    }),
    ...(work.decisions ? { decisions: [...work.decisions] } : {}),
  };
}
