import type { ChatPresence, Conversation, ExecutionSummary, OrchestraAsk, OrchestraScore, OrchestraSpent, OrchestraTreeState } from "@cadrega/contracts";
import { countLabel, dollarLabel } from "./UsageActivity";
import { t, tPlural } from "./i18n";
import { STATE_WORD, durationWords, stalledWord, type ChatState } from "./orchestraWords";

/**
 * A work's started chats as one tree, the way the design «D» (15 November 2026) files them: a
 * chat is one of the finished only when it and everything under it has ended (its turn, its
 * subagents, its processes, the chats it started); until then it stays among the active ones
 * and says what it waits for. The finished fold at the level where they live. What ended badly
 * (a failure, a copy a fork cut, a session lost) stays in sight only while it is news: while its
 * starter's agent has not read how it ended, or it has not settled; then it folds with the
 * finished, and the fold says how many of them did not end well (the owner, 15 November 2026:
 * «quelle non riuscite hanno lo stesso peso di quando ti chiedono la risposta. Invece dovrebbero
 * finire poi nelle terminate»). Pure: the card and the Subagenti tab draw it.
 */

/** A chat of the tree as `orchestra.chats` returns it: its presence, its times, the chats under it. */
export type TreeChat = ChatPresence & { startedAt?: number; endedAt?: number; under?: TreeChat[] };

export interface OrchestraNode {
  chat: ChatPresence;
  /** Its row in the chat in front, for a chat that one started itself: its live summary. */
  execution?: ExecutionSummary;
  startedAt?: number | null;
  endedAt?: number | null;
  /** 0 for the chats the chat in front started. */
  depth: number;
  children: OrchestraNode[];
}

/** The summary's word, when a core sent no presence (an older journal row). */
const FROM_STATUS: Record<ExecutionSummary["status"], ChatState> = {
  running: "running",
  waiting: "queued",
  completed: "completed",
  failed: "failed",
  stopped: "interrupted",
  unobserved: "idle",
};

/** Its state as the pages say it: detached, asking, else what its presence says. */
export function presenceState(chat: ChatPresence | undefined, status?: ExecutionSummary["status"]): ChatState {
  if (chat?.state === "detached" || chat?.detached) return "detached";
  if (chat?.asks) return "approval";
  return chat?.state ?? (status ? FROM_STATUS[status] : "idle");
}
export const nodeState = (n: OrchestraNode) => presenceState(n.chat, n.execution?.status);

/** Working, waiting for a place, for its own chats, or for a person's answer. */
export const stateAtWork = (state: ChatState) =>
  state === "running" || state === "queued" || state === "waiting" || state === "approval";

const leaf = (e: ExecutionSummary): OrchestraNode => ({
  chat: e.chat!,
  execution: e,
  startedAt: e.startedAt,
  endedAt: e.endedAt,
  depth: 0,
  children: [],
});

/**
 * The tree: the chats the chat in front started, from its own rows (live with every summary),
 * with what is under each from `orchestra.chats` when it has been read. In the order they were
 * made, never by activity: a row keeps its place when its state changes. A fork's memories of
 * the original's chats are not its own: they are apart (`memoriesOf`).
 */
export function buildNodes(rows: ExecutionSummary[], read?: TreeChat[] | null, reports: Reports = noReports): OrchestraNode[] {
  const own = rows.filter((e) => e.chat && !e.chat.elsewhere).sort((a, b) => a.startSeq - b.startSeq);
  if (!read) return own.map(leaf).map((n) => ({ ...n, chat: fresh(n.chat, reports) }));
  const byChat = new Map(own.map((e) => [e.chat!.id, e]));
  const fromRead = (t: TreeChat, depth: number): OrchestraNode => {
    const { under, startedAt, endedAt, ...presence } = t;
    const e = depth === 0 ? byChat.get(t.id) : undefined;
    return {
      chat: fresh(e?.chat ?? presence, reports),
      execution: e,
      startedAt: e?.startedAt ?? startedAt,
      endedAt: e?.endedAt ?? endedAt,
      depth,
      children: (under ?? []).filter((u) => !u.elsewhere).map((u) => fromRead(u, depth + 1)),
    };
  };
  const top = read.filter((t) => !t.elsewhere).map((t) => fromRead(t, 0));
  const seen = new Set(top.map((n) => n.chat.id));
  return [...top, ...own.filter((e) => !seen.has(e.chat!.id)).map(leaf).map((n) => ({ ...n, chat: fresh(n.chat, reports) }))];
}

/**
 * Whether a started chat's last report has been read by its starter's agent, as its own
 * conversation says (`orchestra.report.read`, pushed the moment it changes): the summaries say
 * it only when something else in the tree changes, so `unread` there can be late.
 */
export type Reports = (id: string) => boolean;
const noReports: Reports = () => false;
export function reportsOf(conversations: Conversation[]): Reports {
  const byId = new Map(conversations.map((c) => [c.id, c]));
  return (id) => !!byId.get(id)?.orchestra?.report?.read;
}
/** A presence with `unread` gone once its conversation says its report was read. */
export function fresh(chat: ChatPresence, reports: Reports): ChatPresence {
  if (!chat.unread || !reports(chat.id)) return chat;
  const { unread: _, ...rest } = chat;
  return rest;
}

/** A fork's memories of the original's chats, in their order. */
export const memoriesOf = (rows: ExecutionSummary[]) =>
  rows.filter((e) => e.chat?.elsewhere).sort((a, b) => a.startSeq - b.startSeq);

/** Every chat of the tree, depth first, in the tree's order. */
export function flatten(nodes: OrchestraNode[]): OrchestraNode[] {
  return nodes.flatMap((n) => [n, ...flatten(n.children)]);
}

/**
 * How a chat's turn was cut short without failing, nobody having chosen to: a fork cut a copy
 * that was at work («fork») or had not started yet («unstarted»), or its session was found gone
 * with its work («lost»).
 */
export type ForkCut = "fork" | "unstarted" | "lost";
/** What the conversations' own links say of how a chat stopped (the summaries carry no reason). */
export function cutsOf(conversations: Conversation[]): (id: string) => ForkCut | undefined {
  const byId = new Map(conversations.map((c) => [c.id, c]));
  return (id) => {
    const report = byId.get(id)?.orchestra?.report;
    if (report?.reason === "lost") return "lost";
    if (report?.reason !== "fork") return undefined;
    return report.unstarted ? "unstarted" : "fork";
  };
}
export type Cuts = (id: string) => ForkCut | undefined;

/** Whether a chat is a copy a fork brought along, as its own conversation's link says. */
export function copiesOf(conversations: Conversation[]): (id: string) => boolean {
  const byId = new Map(conversations.map((c) => [c.id, c]));
  return (id) => !!byId.get(id)?.orchestra?.copyOf;
}
const noCuts: Cuts = () => undefined;

/** It ended badly: it failed, a fork cut it, its session was lost (or the person took it as their own). */
export function endedBadly(n: OrchestraNode, cuts: Cuts = noCuts) {
  const state = nodeState(n);
  return state === "failed" || state === "detached" || (state === "interrupted" && !!cuts(n.chat.id));
}

/** It did not end well, as the finished' fold counts it: it failed, or it was cut short (not the person's own chat, which stays in sight). */
export function notWell(n: OrchestraNode, cuts: Cuts = noCuts) {
  const state = nodeState(n);
  return state === "failed" || (state === "interrupted" && !!cuts(n.chat.id));
}

/** Its own turn, agents and processes have ended, as the core says (`settled`) or, from an older core, as its counts say. */
const ownEnded = (chat: ChatPresence) =>
  chat.settled ?? (!chat.agents && !chat.jobs && !chat.lingers && !chat.chatsAtWork);

/**
 * One of the finished: it ended calmly (finished, idle, or stopped by the person), or it did not
 * end well and that is no longer news (its starter's agent has read how it ended); its own have
 * ended (`settled`), and so has every chat under it, each the same way. A chat under it that
 * failed and is still news keeps it in sight, so that the failure is seen where it is.
 */
export function finished(n: OrchestraNode, cuts: Cuts = noCuts): boolean {
  const state = nodeState(n);
  const calm = state === "completed" || state === "idle" || (state === "interrupted" && !cuts(n.chat.id));
  const read = notWell(n, cuts) && !n.chat.unread;
  return (calm || read) && ownEnded(n.chat) && n.children.every((k) => finished(k, cuts));
}

/** «5 finite · 1 non riuscita»: the fold's label, how many it holds and how many of them did not end well. */
export function foldWords(done: OrchestraNode[], cuts: Cuts = noCuts, inForYou: ReadonlySet<string> = new Set()) {
  // A chat in «Per te» is drawn there, not counted again here.
  const all = done.flatMap(withUnder).filter((n) => !inForYou.has(n.chat.id));
  const failed = all.filter((n) => nodeState(n) === "failed").length;
  const cut = all.filter((n) => nodeState(n) === "interrupted" && !!cuts(n.chat.id)).length;
  return [
    tPlural("orchestra.orchestraTree.finished", all.length),
    failed ? tPlural("orchestra.orchestraTree.failed", failed) : "",
    cut ? tPlural("orchestra.orchestraTree.interrupted", cut) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A level of the tree, as D draws it: the active in sight, then what ended badly and is still news, then the finished. */
export function splitLevel(nodes: OrchestraNode[], cuts: Cuts = noCuts) {
  const done = nodes.filter((n) => finished(n, cuts));
  const bad = nodes.filter((n) => !done.includes(n) && endedBadly(n, cuts));
  return { active: nodes.filter((n) => !done.includes(n) && !bad.includes(n)), bad, done };
}

/** A chat and every chat under it: what «N finite» counts and the fold opens. */
export const withUnder = (n: OrchestraNode) => [n, ...flatten(n.children)];

/** What a chat's branch used: its own and everything under it (`branch`), else its own. */
export const nodeSpent = (chat: ChatPresence): OrchestraSpent | undefined => chat.branch ?? chat.spent;

/** The figure at a row's right: the money when a price is known, else the tokens. */
export function figureOf(chat: ChatPresence) {
  const spent = nodeSpent(chat);
  if (!spent || spent.tokens <= 0) return "";
  return spent.cost > 0 ? dollarLabel(spent.cost) : countLabel(spent.tokens);
}
/** The tokens under the figure, when the figure is money. */
export function tokensOf(chat: ChatPresence) {
  const spent = nodeSpent(chat);
  return spent && spent.cost > 0 && spent.tokens > 0 ? countLabel(spent.tokens) : "";
}
/** The money of several chats together, for a fold's figure. */
export function sumMoney(nodes: OrchestraNode[]) {
  const cost = nodes.reduce((sum, n) => sum + (nodeSpent(n.chat)?.cost ?? 0), 0);
  return cost > 0 ? dollarLabel(cost) : "";
}

/**
 * Its word, one per state (orchestraWords.ts), with what it waits for when it answered and
 * still runs something: «Aspetta un suo processo», «Aspetta i suoi subagenti», «Aspetta le
 * sue chat»; a queued one's turn; a copy a fork cut.
 */
export function rowWord(n: OrchestraNode, cuts: Cuts = noCuts) {
  const state = nodeState(n);
  const chat = n.chat;
  const waitsFor = () => {
    if (chat.agents) return t("orchestra.orchestraTree.waitingForSubagents");
    if (chat.jobs) return tPlural("orchestra.orchestraTree.waitingForProcesses", chat.jobs);
    return STATE_WORD.waiting;
  };
  if (state === "running" && chat.lingers) return waitsFor();
  // Held with no chat of its own at work (for the tree's budget, or its kept session): what it
  // still runs, else at work. Only chats at work make «Aspetta le sue chat».
  if (state === "waiting" && chat.chatsAtWork === 0) return chat.agents || chat.jobs ? waitsFor() : STATE_WORD.running;
  if (state === "queued" && chat.priority) return chat.priority > 0 ? t("orchestra.orchestraTree.queuedFirst") : t("orchestra.orchestraTree.queuedLater");
  if (state === "interrupted") {
    const cut = cuts(chat.id);
    if (cut === "fork") return t("orchestra.orchestraTree.stoppedByFork");
    if (cut === "unstarted") return t("orchestra.orchestraTree.neverStarted");
  }
  // Its turn ended, but not all it began: it is not finished yet.
  if ((state === "completed" || state === "idle") && !ownEnded(chat)) return waitsFor();
  return STATE_WORD[state];
}

/** The ink of a row's word: the attention's for one that asks, the failure's, the faint one for a cut copy or a detached chat. */
export function rowTone(n: OrchestraNode, cuts: Cuts = noCuts): "attention" | "failure" | "faint" | "calm" {
  const state = nodeState(n);
  if (state === "approval") return "attention";
  if (state === "failed") return "failure";
  if (endedBadly(n, cuts)) return "faint";
  return "calm";
}

/** The live work a chat runs itself, as signs on its row: subagents, processes, its own chats at work (direct). */
export function signsOf(n: OrchestraNode, cuts: Cuts = noCuts) {
  // Its own chats at work are its direct children, as D's `pairs` counts them; the line at the
  // chat's end says `chatsAtWork`, at any depth.
  const chats = n.children.filter((k) => !finished(k, cuts) && !endedBadly(k, cuts)).length;
  return { agents: n.chat.agents ?? 0, jobs: n.chat.jobs ?? 0, chats };
}

/** A score's chats among the tree's first level, the others apart. */
export function byScore(nodes: OrchestraNode[], scores: OrchestraScore[]) {
  const groups = scores
    .map((score) => ({
      score,
      nodes: score.tasks.map((t) => nodes.find((n) => n.chat.id === t.chat)).filter((n): n is OrchestraNode => !!n),
    }))
    .filter((g) => g.nodes.length || g.score.tasks.some((t) => t.state !== "started"));
  const grouped = new Set(groups.flatMap((g) => g.nodes.map((n) => n.chat.id)));
  return { groups, rest: nodes.filter((n) => !grouped.has(n.chat.id)) };
}

/** A score's progress: the tasks whose chat finished well, of all of them. */
export function scoreDone(score: OrchestraScore, all: OrchestraNode[]) {
  // The core counts it once for every place (`progress.completed`); an older core did not.
  const done = score.progress?.completed ?? score.tasks.filter((t) => all.find((n) => n.chat.id === t.chat && nodeState(n) === "completed")).length;
  return t("orchestra.orchestraTree.progress", { done, total: score.tasks.length });
}

/**
 * What only the person can unblock, in «Per te» (the rule of 15 November 2026, the same in the
 * pages, the native menu, the sidebar's mark and the wait line): a chat's question or permission,
 * and a chat whose account needs them to sign in again (a failure of class `auth`), the last only
 * until they open that chat or it is given more work. The work's budget reached and the tree full
 * are the section's own rows. Anything else, a failure of another class, a chat standing still, a
 * branch past its budget, belongs to the chat's starter, which is told and decides: it stays in
 * sight on its own row, with its word in its ink, not here.
 */
export type ForYouItem = { kind: "ask"; ask: OrchestraAsk; node?: OrchestraNode } | { kind: "auth"; node: OrchestraNode };
export function forYouOf(
  nodes: OrchestraNode[],
  asks: OrchestraAsk[],
  /** The person has opened the chat since its turn ended (its conversation's `readAt`). */
  opened: (id: string) => boolean = () => false,
): ForYouItem[] {
  const all = flatten(nodes);
  const at = (id: string) => {
    const i = all.findIndex((n) => n.chat.id === id);
    return i < 0 ? all.length : i;
  };
  const items: ForYouItem[] = [
    ...[...asks].sort((a, b) => at(a.chat) - at(b.chat)).map((ask) => ({ kind: "ask" as const, ask, node: all.find((n) => n.chat.id === ask.chat) })),
    ...all.filter((n) => nodeState(n) === "failed" && n.chat.failure?.class === "auth" && !opened(n.chat.id)).map((node) => ({ kind: "auth" as const, node })),
  ];
  // Each chat once, for its most urgent reason.
  const seen = new Set<string>();
  return items.filter((item) => {
    const id = forYouId(item);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
export const forYouId = (item: ForYouItem) => (item.kind === "ask" ? item.ask.chat : item.node.chat.id);

/** Whether the person opened a chat after its last turn ended: its conversation was read since. */
export function openedOf(conversations: Conversation[]): (id: string) => boolean {
  const byId = new Map(conversations.map((c) => [c.id, c]));
  return (id) => {
    const c = byId.get(id);
    return !!c?.turnEndedAt && (c.readAt ?? 0) >= c.turnEndedAt;
  };
}

/**
 * A chat's word in its ink when it stands still or is past its budget (D's amber), or failed
 * (the red, with why): what was «Per te» before the rule is said on the row, where the card has
 * room for one word. The tab's two lines say it in their signs instead.
 */
export function rowAlert(n: OrchestraNode, now = Date.now()): { word: string; tone: "attention" } | undefined {
  const state = nodeState(n);
  if (state === "approval" || state === "failed") return undefined;
  if (n.chat.stalled !== undefined && stateAtWork(state)) {
    const word = stalledWord(now - n.chat.stalled);
    return { word: `${word[0]!.toUpperCase()}${word.slice(1)}`, tone: "attention" };
  }
  if (n.chat.overBudget) return { word: t("orchestra.orchestraTree.overBudget"), tone: "attention" };
  return undefined;
}

/**
 * The heading's words, D's: «Finito · 4 chat in 25 min» once everything has finished well;
 * otherwise the states counted, «3 al lavoro · 2 chiedono una risposta · 1 in coda · 1 non
 * riuscita · 1 fermata · 4 finite», only those that are there. A chat is «al lavoro» until it is
 * finished, also while it waits for what it left running; one that asks is not.
 */
export function headWords(
  nodes: OrchestraNode[],
  cuts: Cuts = noCuts,
  work?: OrchestraTreeState["work"],
  /** A fork's copies at rest end when the fork is made: their time says nothing of the work. */
  isCopy: (id: string) => boolean = () => false,
  /** The chats «Per te» holds: in sight there, so never among «finite». */
  inForYou: ReadonlySet<string> = new Set(),
) {
  const all = flatten(nodes).filter((n) => nodeState(n) !== "detached");
  if (!all.length) return "";
  const folded = (n: OrchestraNode) => finished(n, cuts) && !inForYou.has(n.chat.id);
  if (all.every(folded)) {
    const chats = work?.chats ?? all.length;
    if (all.every((n) => isCopy(n.chat.id))) return tPlural("orchestra.orchestraTree.summary", chats);
    const started = work?.startedAt ?? Math.min(...all.map((n) => n.startedAt ?? Infinity));
    const ended = work?.endedAt ?? Math.max(...all.map((n) => n.endedAt ?? -Infinity));
    return Number.isFinite(started) && Number.isFinite(ended) && ended > started
      ? tPlural("orchestra.orchestraTree.summaryWithDuration", chats, { duration: durationWords(ended - started) })
      : tPlural("orchestra.orchestraTree.summary", chats);
  }
  const active = all.filter((n) => !finished(n, cuts) && !endedBadly(n, cuts));
  const asking = active.filter((n) => nodeState(n) === "approval").length;
  const queued = active.filter((n) => nodeState(n) === "queued").length;
  const running = active.length - asking - queued;
  // What ended badly counts only while it is in sight (news, or in «Per te»); once read and settled it is among «finite».
  const inSight = all.filter((n) => !folded(n) && endedBadly(n, cuts));
  const failed = inSight.filter((n) => nodeState(n) === "failed").length;
  const stopped = inSight.filter((n) => nodeState(n) === "interrupted").length;
  const done = all.filter(folded).length;
  return [
    running ? tPlural("orchestra.orchestraTree.running", running) : "",
    asking ? tPlural("orchestra.orchestraTree.needsReply", asking) : "",
    queued ? tPlural("orchestra.orchestraTree.queued", queued) : "",
    failed ? tPlural("orchestra.orchestraTree.failed", failed) : "",
    stopped ? tPlural("orchestra.orchestraTree.stopped", stopped) : "",
    done ? tPlural("orchestra.orchestraTree.finished", done) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Something under the chat in front still works: the mark beats, «Ferma tutte» has something to stop. */
export const anyAtWork = (nodes: OrchestraNode[]) => flatten(nodes).some((n) => stateAtWork(nodeState(n)));
