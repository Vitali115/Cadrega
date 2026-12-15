import type { ExecutionSummary, Item, Turn } from "@cadrega/contracts";

/** The stable execution a delegation row activates: the canonical agent, not this activation. */
export const executionOfItem = (item: Item) =>
  item.activity?.kind === "agent" ? (item.activity.agentId ?? item.id) : null;
export const isLiveExecution = (e: ExecutionSummary) =>
  e.status === "running" || e.status === "waiting";
/** "3m 55s", "47s", "1h 2m 5s": the elapsed time of an execution. */
export function formatElapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600),
    minutes = Math.floor((seconds % 3600) / 60);
  return hours
    ? `${hours}h ${minutes}m ${seconds % 60}s`
    : minutes
      ? `${minutes}m ${seconds % 60}s`
      : `${seconds}s`;
}
/**
 * What an execution is, as the Subagenti tab tells them apart: an agent with
 * its own lane, or background work: a shell, a monitor, an MCP task, a workflow.
 */
export type ExecutionNature = "agent" | "shell" | "monitor" | "mcp" | "workflow";
const TASK_TYPES: Record<string, ExecutionNature> = {
  local_bash: "shell",
  monitor_mcp: "monitor",
  monitor_ws: "monitor",
  mcp_task: "mcp",
  local_workflow: "workflow",
};
/** Claude Code's id prefixes, for a task reported without its type. */
const TASK_PREFIXES: Record<string, ExecutionNature> = {
  b: "shell",
  m: "monitor",
  s: "monitor",
  k: "mcp",
  w: "workflow",
};
export function executionNature(e: ExecutionSummary): ExecutionNature {
  // The type comes from a core (another Computer's, maybe): only the table's own keys count.
  const typed = e.taskType
    ? Object.hasOwn(TASK_TYPES, e.taskType)
      ? TASK_TYPES[e.taskType]
      : undefined
    : e.taskId && /^[bmskw][0-9a-z]{8}$/.test(e.taskId)
      ? TASK_PREFIXES[e.taskId[0]!]
      : undefined;
  // Untyped shells were once taken for agents: their id says otherwise.
  if (e.kind === "agent") return typed ?? "agent";
  return e.tool === "Monitor" ? "monitor" : (typed ?? "shell");
}
export const isBackgroundProcess = (e: ExecutionSummary) =>
  executionNature(e) !== "agent";
/** An execution's name; shells once taken for agents carry the agent's placeholder name. */
export const executionName = (e: ExecutionSummary) =>
  e.name === "Agent" && isBackgroundProcess(e) ? "Comando in background" : e.name;
const WAIT_ORDER: ExecutionNature[] = ["agent", "workflow", "shell", "monitor", "mcp"];
/** Marks in view: three and a number, five only when they are really many. */
export const waitMarksShown = (total: number) => (total >= 8 ? 5 : 3);
/**
 * What a paused run waits for, in their order: agents, then the background
 * work, each kind by age. A mark keeps its place as others come and go.
 */
export function waitOrder(live: readonly ExecutionSummary[]) {
  const rank = (e: ExecutionSummary) => WAIT_ORDER.indexOf(executionNature(e));
  return [...live].sort((a, b) => rank(a) - rank(b) || a.startSeq - b.startSeq);
}
/** A command as a row shows it: one line, without the cd its folder already says. */
export function commandPreview(command: string) {
  return command
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*/, "");
}
export const EXECUTION_STATUS_LABEL: Record<
  ExecutionSummary["status"],
  string
> = {
  running: "in esecuzione",
  waiting: "in attesa",
  completed: "completata",
  failed: "fallita",
  stopped: "fermata",
  unobserved: "esito non riportato",
};

/** Presentation only: journal order and original activities are never rewritten. */
export type WorkEntry = {
  id: string;
  ids: string[];
  approvals: Record<string, string[]>;
  /** Consecutive agent starts or agent finishes, shown as one line with their marks. */
  kind?: "agents-start" | "agents-finish";
};
/** A delegation row: the start of an agent's work. */
export const isAgentStart = (i: Item) =>
  i.kind === "tool" && i.activity?.kind === "agent";
/** The end of an agent's work, reported in the caller's thread. */
export const isAgentFinish = (i: Item) =>
  i.kind === "tool" && i.activity?.collaboration?.operation === "finished";
/** "Agente uno, Agente due e Agente tre". */
export const joinNames = (names: string[]) =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} e ${names.at(-1)}`;
export type TranscriptRow =
  | { type: "user"; id: string }
  | {
      /**
       * A band of messages between chats (docs/timeline.md, «Carte»): consecutive items of one
       * run and one direction, each carrying `botMessage`, with nothing drawn between them.
       */
      type: "messages";
      id: string;
      runId: string;
      direction: "in" | "out";
      ids: string[];
    }
  | {
      type: "work";
      id: string;
      runId: string;
      continuation: boolean;
      hasRunWork: boolean;
      entries: WorkEntry[];
      tail: WorkEntry[];
      /** Codex's work during a voice call: folded under its own clock. */
      voice?: VoiceWork;
      /**
       * A segment the run's bands split from its header row (this id): no header of its own,
       * open exactly when the header's body is open.
       */
      fold?: string;
      /** The run's last row after a trailing band: the final answer it names for the actions. */
      answer?: string[];
    };
/** A message between chats drawn as a card: the person's own messages and lanes' are not. */
export const isCard = (item: Item) =>
  !!item.botMessage &&
  (item.botMessage.direction === "in" || item.botMessage.direction === "out") &&
  !item.agent &&
  !item.parentItemId;
/**
 * The tool items an out row tells by id (`botMessage.call`): drawn once, as the card, once the
 * call has answered. Without that id the tool row stays.
 */
export function toldCalls(items: readonly Item[]) {
  const named = new Set<string>();
  for (const item of items) if (item.botMessage?.direction === "out" && item.botMessage.call) named.add(item.botMessage.call);
  return named;
}
/**
 * Kind of a message between chats, as the row says it: the rule infers nothing. An old row's
 * «Nota» is the drawing's to say (`cardKind`), which knows whether the peer is a Bot.
 */
export function messageKind(item: Pick<Item, "botMessage">) {
  const kind = item.botMessage?.kind;
  return kind === "answer" || kind === "note" || kind === "task" || kind === "message" ? kind : undefined;
}
/** What a card's head calls it: its kind, or for an old row from a chat (not a Bot) a `Nota: ` text. */
export function cardKind(item: Pick<Item, "botMessage">, peerIsBot: boolean) {
  const m = item.botMessage;
  return messageKind(item) ?? (m && !m.kind && !peerIsBot && m.direction === "in" && m.text.startsWith("Nota: ") ? "note" : undefined);
}
/**
 * The text a card draws (title, glimpse, extended, «Copia») and its quiet last line (§7 p). A
 * SENT card draws its message, and says more when it was cut. A RECEIVED card draws the row's
 * own text when it is whole as loaded (`length` says the whole: a page may carry only the latest
 * part of a long one) and longer than the message, a started chat's whole task; else the
 * message. More is then `rest` (the row's own text is not the whole message either: an answer
 * cut at its share) or `cut`. The line: «Il resto è nella chat», a link to the peer, for an
 * answer, a note, a Bot's message and every sent card; «Testo abbreviato», no link, for a
 * received task or message (the peer holds no more of it).
 */
export function cardText(item: Pick<Item, "text" | "length" | "botMessage">): { text: string; more: boolean; line: "chat" | "short" | null } {
  const m = item.botMessage!;
  const own = Array.from(item.text ?? "").length;
  const drawn = m.direction === "in" && item.length <= own && own > Array.from(m.text).length;
  const more = drawn ? !!m.rest : !!m.cut;
  const short = m.direction === "in" && (m.kind === "task" || m.kind === "message");
  return { text: drawn ? item.text : m.text, more, line: more ? (short ? "short" : "chat") : null };
}
/** A received message whose delivery into a turn was dropped (its row interrupted): «non consegnato». */
export const cardDropped = (item: Pick<Item, "botMessage" | "status">) =>
  item.botMessage?.direction === "in" && item.status === "interrupted";
/** What a card's head says after the peer, before the time: nothing for a Bot. */
export const MESSAGE_KIND_LABEL = {
  answer: "Risposta",
  note: "Nota",
  task: "Compito",
  message: "Messaggio",
} as const;
/**
 * The part of a message worth a look on a closed card: its heading, its bold opening, or its
 * first sentence; `rest` is what follows it. A note's `Nota: ` is not part of it.
 */
export function messageEssence(text: string): { title: string; rest: string } {
  let t = text.replace(/\r/g, "");
  t = t.replace(/^Nota:\s*/, "");
  const lines = t.split("\n");
  let i = 0;
  while (i < lines.length && !lines[i]!.trim()) i++;
  const first = lines[i] ?? "";
  let title: string;
  let rest: string;
  const heading = /^#{1,6}\s+(.*)$/.exec(first);
  const bold = /^\*\*(.+?)\*\*\s*(.*)$/.exec(first);
  // Counted in characters (code points), as the native port counts them.
  const points = Array.from(first);
  let cut = -1;
  let depth = 0;
  for (let k = 0; k < Math.min(points.length, 170); k++) {
    const ch = points[k]!;
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "`") depth = depth ? depth - 1 : depth + 1;
    else if (!depth && k >= 12 && ".!?:".includes(ch) && (k + 1 === points.length || points[k + 1] === " ")) {
      cut = k;
      break;
    }
  }
  if (heading) {
    title = heading[1]!;
    rest = lines.slice(i + 1).join("\n");
  } else if (bold) {
    title = bold[1]!;
    rest = [bold[2]!, ...lines.slice(i + 1)].join("\n");
  } else if (cut >= 0) {
    title = points.slice(0, cut + 1).join("");
    rest = [points.slice(cut + 1).join("").trim(), ...lines.slice(i + 1)].join("\n");
  } else if (points.length > 150) {
    // A long line with no sentence end: its first 150 characters, and the rest kept at the head
    // of `rest`, so nothing is lost once extended.
    title = `${points.slice(0, 150).join("")}…`;
    rest = [points.slice(150).join(""), ...lines.slice(i + 1)].join("\n");
  } else {
    title = first;
    rest = lines.slice(i + 1).join("\n");
  }
  return { title: title.replace(/\*\*/g, "").replace(/[:.]\s*$/, ""), rest: rest.trim() };
}
/**
 * Codex's work on a request the voice handed over. The voice tells the result,
 * so the work is not an answer: it folds once Codex has answered or moved on,
 * with its written messages inside.
 */
export interface VoiceWork {
  state: "active" | "done" | "stopped";
  since: number | null;
  until: number | null;
}

const laneKey = (i: Item) =>
  `${i.agent?.id ?? "root"}:${i.agent?.activationId ?? ""}:${i.parentItemId ?? ""}`;
const groupable = (i: Item) =>
  i.kind === "tool" &&
  !i.activity?.collaboration &&
  !["approval", "agent", "plan", "goal", "compaction"].includes(
    i.activity?.kind ?? "",
  );

/**
 * The call that started a chat or declared a score (Orchestra), once it has
 * answered: the chat's own row, with its provider's mark, says it, and two rows
 * for one start said it twice. While the call is still being written, and when
 * it fails, its row stays.
 */
export const orchestraReceipt = (item: Item) =>
  item.kind === "tool" &&
  item.status === "completed" &&
  (item.activity?.kind === "mcp" || item.activity?.kind === "tool") &&
  [item.activity.server ?? "", item.activity.tool ?? "", item.title].some(
    (name) => name.includes("orchestra_start") || name.includes("orchestra_score"),
  );

/**
 * What the work entries leave out: a receipt of a start, a settled question's record, an old
 * goal reset's empty placeholder. Between two cards it does not separate them either.
 */
export const drawsNothing = (item: Item) => !shownInWork(item);
export function workEntries(items: Item[]): WorkEntry[] {
  items = items.filter(shownInWork);
  return entriesOf(items);
}
function shownInWork(item: Item) {
  // Old journals may contain a goal reset projected without any preceding goal.
  // Keep that journal intact, but do not show its empty state-sync placeholder.
  if (orchestraReceipt(item)) return false;
  if (
    item.kind !== "user" &&
    item.questionnaire &&
    item.questionnaire.state !== "pending"
  )
    return false;
  if (
    item.activity?.kind !== "goal" ||
    item.activity.goalStatus !== "cleared"
  )
    return true;
  const p = item.parts?.find(
    (part) => part.id === "goal" && part.format === "json",
  );
  if (!p || Array.from(p.text).length !== p.length) return true;
  try {
    const goal = JSON.parse(p.text);
    return (
      goal?.status !== "cleared" ||
      Object.keys(goal).some((key) => key !== "status")
    );
  } catch {
    return true;
  }
}
function entriesOf(items: Item[]): WorkEntry[] {
  const approvals: Record<string, string[]> = {};
  const linked = new Set<string>();
  // Only explicit native identity associates a receipt with a tool. Old approvals
  // without that identity remain a small, clearly labeled row, not another execution.
  // So does the receipt of an agent started or finished: its line draws none.
  for (const a of items.filter(
    (i) => i.activity?.kind === "approval" && !i.questionnaire,
  )) {
    if (!a.native?.itemId) continue;
    const owner = items.find(
      (i) =>
        i.kind === "tool" &&
        i.activity?.kind !== "approval" &&
        !isAgentStart(i) &&
        !isAgentFinish(i) &&
        i.runId === a.runId &&
        i.provider === a.provider &&
        i.native?.itemId === a.native?.itemId &&
        (!a.native?.threadId || i.native?.threadId === a.native.threadId),
    );
    if (owner) {
      (approvals[owner.id] ??= []).push(a.id);
      linked.add(a.id);
    }
  }
  const result: WorkEntry[] = [];
  let previous: Item | undefined;
  for (const item of items) {
    if (linked.has(item.id)) continue;
    const last = result.at(-1);
    if (
      last &&
      previous &&
      groupable(item) &&
      groupable(previous) &&
      item.runId === previous.runId &&
      laneKey(item) === laneKey(previous)
    ) {
      last.ids.push(item.id);
      if (approvals[item.id]) last.approvals[item.id] = approvals[item.id]!;
    } else
      result.push({
        id: item.id,
        ids: [item.id],
        approvals: approvals[item.id] ? { [item.id]: approvals[item.id]! } : {},
      });
    previous = item;
  }
  // Agents started together, or finished together, share one line.
  const byId = new Map(items.map((i) => [i.id, i]));
  const merged: WorkEntry[] = [];
  for (const entry of result) {
    const item = entry.ids.length === 1 ? byId.get(entry.id) : undefined;
    const kind = item
      ? isAgentStart(item)
        ? "agents-start"
        : isAgentFinish(item)
          ? "agents-finish"
          : undefined
      : undefined;
    const last = merged.at(-1);
    const prior = last && byId.get(last.id);
    if (
      kind &&
      last?.kind === kind &&
      prior &&
      item!.runId === prior.runId &&
      laneKey(item!) === laneKey(prior) &&
      (kind !== "agents-finish" ||
        item!.activity?.agentStatus === prior.activity?.agentStatus)
    )
      last.ids.push(entry.id);
    else merged.push(kind ? { ...entry, kind } : entry);
  }
  return merged;
}

/**
 * One agent's lane, one block per activation, read as the chat reads a turn:
 * the register in journal order (tools, the agent's narration between them,
 * finished thoughts, and the messages sent to other agents as events), the
 * closing reply outside it once the activation is over, and the thought still
 * running as a single quiet line.
 */
export type LaneRow =
  | { type: "entry"; entry: WorkEntry }
  | { type: "event"; item: Item };
export interface LaneBlock {
  activationId: string;
  rows: LaneRow[];
  /** The closing reply of a finished activation, and anything after it. */
  tail: LaneRow[];
  thinking: Item | null;
  live: boolean;
}
export const isCollaborationEvent = (item: Item) =>
  item.kind === "tool" &&
  (["sendInput", "sendMessage", "interacted"].includes(
    item.activity?.collaboration?.operation ?? "",
  ) ||
    item.title === "SendMessage");
/** Tools between two events or two messages form one group, as in the chat. */
function laneRows(items: Item[]): LaneRow[] {
  const rows: LaneRow[] = [];
  let segment: Item[] = [];
  const flush = () => {
    for (const entry of workEntries(segment)) rows.push({ type: "entry", entry });
    segment = [];
  };
  for (const item of items)
    if (isCollaborationEvent(item)) {
      flush();
      rows.push({ type: "event", item });
    } else segment.push(item);
  flush();
  return rows;
}
/**
 * `live` tells, per activation, what the execution reports; without it an
 * activation is live while one of its records runs.
 */
export function laneBlocks(
  items: Item[],
  live?: (activationId: string) => boolean | undefined,
): LaneBlock[] {
  const groups: { activationId: string; items: Item[] }[] = [];
  for (const item of items) {
    // The spawning row is the activation. Older Meta transcripts did not
    // duplicate it in agent.activationId, and forks made before it was
    // remapped kept the source's row id there: parentItemId is the copy's own.
    const activationId =
      item.parentItemId ?? item.agent?.activationId ?? item.agent?.id ?? "";
    const last = groups.at(-1);
    if (last?.activationId === activationId) last.items.push(item);
    else groups.push({ activationId, items: [item] });
  }
  return groups.map(({ activationId, items }) => {
    const running =
      live?.(activationId) ?? items.some((i) => i.status === "running");
    let thinking: Item | null = null;
    const work: Item[] = [];
    for (const item of items)
      if (item.kind === "reasoning" && item.status === "running")
        thinking = item;
      else if (!isSilentThought(item)) work.push(item);
    // While the agent works its words stay where they were said; at the end the
    // last one is the reply, with the pieces of the same native message.
    let finalIndex = running
      ? -1
      : work.findLastIndex((i) => i.kind === "assistant");
    const final = work[finalIndex];
    while (
      finalIndex > 0 &&
      final?.native?.messageId &&
      work[finalIndex - 1]?.kind === "assistant" &&
      work[finalIndex - 1]?.native?.messageId === final.native.messageId
    )
      finalIndex--;
    return {
      activationId,
      rows: laneRows(finalIndex < 0 ? work : work.slice(0, finalIndex)),
      tail: finalIndex < 0 ? [] : laneRows(work.slice(finalIndex)),
      thinking,
      live: running,
    };
  });
}
/** "adesso", "3 m fa", "2 h fa": when something finished, for the list of finished agents. */
export function relativeTime(at: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return "adesso";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} m fa`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h fa`;
  return `${Math.floor(seconds / 86400)} g fa`;
}

/** Finished reasoning whose content the provider never exposed. */
export function isSilentThought(item: Item) {
  return (
    item.kind === "reasoning" &&
    item.status !== "running" &&
    !item.text.trim() &&
    !item.parts?.some(
      (part) =>
        ["reasoning", "summary", "text"].includes(part.kind) &&
        part.text.trim(),
    )
  );
}

export function transcriptRows(
  items: Item[],
  turns: ReadonlyMap<string, Turn>,
  now = Date.now(),
): TranscriptRow[] {
  // The decision on a permission is saved as a receipt for the journal and the
  // history CLI. In the timeline the approved tool already tells that story, and
  // a receipt between two tools would also split their group.
  // A call an out row tells by id is drawn once, as the card, once it has answered.
  const told = toldCalls(items);
  items = placeSpoken(
    items.filter(
      (item) =>
        !item.id.startsWith("permission-answer:") &&
        !(told.has(item.id) && item.kind === "tool" && item.status === "completed"),
    ),
    now,
  );
  const rows: TranscriptRow[] = [];
  const seenRuns = new Set<string>();
  const runsWithWork = new Set<string>();
  let segment: Item[] = [];
  let runId = "";
  let segmentAnchor = "";
  /** Runs where a call has spoken: their later work is the voice's. */
  const voiceRuns = new Set<string>();
  /** Codex's work for each request the voice handed over (a native turn). */
  const jobs = new Map<
    string,
    { items: Item[]; since: number | null; row?: Extract<TranscriptRow, { type: "work" }> }
  >();
  // A native turn is over once Codex works on another one.
  const endedTurns = new Set<string>();
  let lastTurn = "";
  for (const i of items) {
    const t = !i.voice && !i.agent && !i.parentItemId && i.native?.turnId;
    if (!t) continue;
    if (lastTurn && t !== lastTurn) endedTurns.add(lastTurn);
    lastTurn = t;
  }
  /** Nothing drawn: what lies between two cards without separating them (the work entries' rule). */
  const unseen = (i: Item) => isSilentThought(i) || drawsNothing(i);
  // One pass over the run's records gives what each segment asks of what follows it: a run that
  // ended has its final answer at its last message after the person's last input, whatever
  // follows it (bands, a notice, its diff), as before the bands; the person's latest input and
  // the latest work that draws something, by order.
  const place = new Map(items.map((item, n) => [item, n] as const));
  const finals = new Map<string, Item>();
  const lastInput = new Map<string, number>();
  const lastWork = new Map<string, number>();
  const most = (map: Map<string, number>, run: string, order: number) => map.set(run, Math.max(map.get(run) ?? -Infinity, order));
  for (const i of items) {
    if (isCard(i)) continue;
    if (i.kind === "user" && !i.agent) {
      finals.delete(i.runId);
      most(lastInput, i.runId, i.order);
    } else if (i.kind === "assistant" && !i.agent && !i.parentItemId && !i.voice) finals.set(i.runId, i);
    if (!unseen(i)) most(lastWork, i.runId, i.order);
  }
  /** The ids each ended run's actions copy: its answer and what follows it in its segment. */
  const answers = new Map<string, string[]>();
  /** The person's message that comes right after a band of its run (in the same turn, before any work). */
  const afterBand = () => {
    const last = rows.at(-1);
    return last?.type === "messages" && last.runId === runId && segment.every(unseen);
  };
  /**
   * Closes the segment at hand. Its row is left out when it has nothing to show and a band of
   * its run follows, or the person's message right after a band: the anchor it had is returned,
   * for the segment after the band.
   */
  const flush = (next?: Item): string | undefined => {
    if (!runId) return;
    // Between two things said in a voice call there may be no work at all:
    // no row, or every pause would draw an empty section.
    // Nor after a card in a call: the request's work goes on in its own fold (§7 q).
    if (!segment.length && (/^:(voice|said):/.test(segmentAnchor) || voiceRuns.has(runId))) {
      runId = "";
      segmentAnchor = "";
      return;
    }
    const turn = turns.get(runId);
    const hasLaterInput = (lastInput.get(runId) ?? -Infinity) > (segment.at(-1)?.order ?? 0);
    // Bands are transparent to the answer: only work after them makes this segment not the
    // run's last word.
    const bandNext = !!next && isCard(next) && next.runId === runId;
    const personNext = !!next && next.kind === "user" && !next.agent && !isCard(next) && next.runId === runId && afterBand();
    const laterWork = bandNext && (lastWork.get(runId) ?? -Infinity) > next!.order;
    const terminal =
      !!turn &&
      (turn.status !== "running" || turn.phase === "waiting_for_agents") &&
      !hasLaterInput &&
      !laterWork;
    // A thought the provider kept to itself has nothing to say once it is over.
    // Dropping it here, before grouping, also lets the tools around it form one
    // group. While it is the newest event of a running turn it stays, as the
    // "Thinking" indicator.
    const thinkingNow =
      !!turn &&
      turn.status === "running" &&
      turn.phase !== "waiting_for_agents" &&
      !hasLaterInput &&
      !bandNext &&
      // In a call the voice's next words come after the thought.
      !(voiceRuns.has(runId) && next && next.status !== "running");
    // Thinking is work too: the clock starts with it.
    const began = segment[0]?.createdAt ?? null;
    segment = segment.filter(
      (item, i) =>
        !isSilentThought(item) || (thinkingNow && i === segment.length - 1),
    );
    if (voiceRuns.has(runId)) {
      // One fold per request the voice handed to Codex: it stays where the
      // work began and gathers all of it, its written answer included, while
      // the voice goes on talking below.
      const native = segment.find((i) => i.native?.turnId)?.native?.turnId;
      // A provider that names no native turn (Claude, Grok, Meta…) runs one request per
      // turn when a voice stands in front of it: the run is the request.
      const key = native ? `${runId}:${native}` : segment.some((i) => !i.voice && i.kind !== "notice") ? `${runId}:run` : "";
      let job = key ? jobs.get(key) : undefined;
      if (job) job.items.push(...segment);
      else {
        job = { items: [...segment], since: began };
        if (key) jobs.set(key, job);
      }
      const voice = voiceWork(
        job.items,
        job.since,
        turn,
        // A card that comes is no sign the request ended: its work goes on.
        native ? endedTurns.has(native) : !!next && next.status !== "running" && !isCard(next),
      );
      // While Codex works its written messages wait in the fold: the voice
      // is the one telling them.
      const entries = workEntries(
        voice.state === "active" ? job.items.filter((i) => !isAnswer(i)) : job.items,
      );
      if (job.items.some(qualifiesForWorkSection)) runsWithWork.add(runId);
      if (job.row) Object.assign(job.row, { entries, voice });
      // Finished work with nothing to show (a silent thought) leaves no row.
      else if (voice.state === "active" || entries.length) {
        job.row = {
          type: "work",
          id: `work:${runId}${segmentAnchor}`,
          runId,
          continuation: seenRuns.has(runId),
          hasRunWork: false,
          entries,
          tail: [],
          voice,
        };
        rows.push(job.row);
        seenRuns.add(runId);
      }
      segment = [];
      runId = "";
      segmentAnchor = "";
      return;
    }
    let finalIndex = -1;
    // Ended: the run's final answer, wherever it is; a segment after it is all tail.
    const ended = !!turn && turn.status !== "running";
    const final = ended ? finals.get(runId) : undefined;
    const at = final ? segment.indexOf(final) : -1;
    const afterFinal = !!final && at < 0 && segment.length > 0 && place.get(segment[0]!)! > place.get(final)!;
    if (final) finalIndex = at >= 0 ? at : afterFinal ? 0 : -1;
    else if (!ended)
      for (let i = segment.length - 1; i >= 0; i--) {
        const item = segment[i]!;
        if (item.kind === "assistant" && !item.agent && !item.parentItemId) {
          // A live assistant message stays in place when the next tool arrives.
          if (
            terminal &&
            (turn?.phase !== "waiting_for_agents" ||
              item.responsePhase === "final" ||
              i === segment.length - 1)
          )
            finalIndex = i;
          break;
        }
      }
    if (finalIndex >= 0 && (!final || at >= 0)) {
      const final = segment[finalIndex]!;
      while (
        finalIndex > 0 &&
        final.native?.messageId &&
        segment[finalIndex - 1]?.kind === "assistant" &&
        !segment[finalIndex - 1]?.agent &&
        segment[finalIndex - 1]?.native?.messageId === final.native.messageId
      )
        finalIndex--;
    }
    if (final ? at >= 0 || afterFinal : terminal) {
      const planIndex = segment.findLastIndex(
        (item) =>
          item.activity?.planActionable &&
          !item.agent &&
          !item.parentItemId &&
          item.status === "completed",
      );
      if (planIndex >= 0)
        finalIndex =
          finalIndex < 0 ? planIndex : Math.min(finalIndex, planIndex);
    }
    const workItems = finalIndex < 0 ? segment : segment.slice(0, finalIndex);
    const entries = workEntries(workItems);
    const tail = finalIndex < 0 ? [] : workEntries(segment.slice(finalIndex));
    if (at >= 0) answers.set(runId, tail.flatMap((e) => e.ids));
    // A band with no work before it leaves no empty row: the run's header goes to the first
    // segment that has work. So does the person's message that follows a band at once.
    if ((bandNext || personNext) && !entries.length && !tail.length) {
      const anchor = segmentAnchor;
      segment = [];
      runId = "";
      segmentAnchor = "";
      return anchor;
    }
    // Keep one run-level header when a question receipt becomes hidden or a
    // user answer splits the timeline. A final answer alone is not work, nor
    // a hidden receipt.
    if (workItems.some((i) => qualifiesForWorkSection(i) && !orchestraReceipt(i))) runsWithWork.add(runId);
    rows.push({
      type: "work",
      id: `work:${runId}${segmentAnchor}`,
      runId,
      continuation: seenRuns.has(runId),
      hasRunWork: false,
      entries,
      tail,
    });
    seenRuns.add(runId);
    segment = [];
    runId = "";
    segmentAnchor = "";
  };

  for (const item of items) {
    if (isCard(item)) {
      const direction = item.botMessage!.direction;
      const last = rows.at(-1);
      // Consecutive cards of one run and one direction, nothing drawn between them: one band.
      if (
        last?.type === "messages" &&
        last.runId === item.runId &&
        runId === item.runId &&
        last.direction === direction &&
        segment.every(unseen)
      ) {
        last.ids.push(item.id);
        continue;
      }
      const carried = flush(item);
      rows.push({ type: "messages", id: `messages:${item.id}`, runId: item.runId, direction, ids: [item.id] });
      runId = item.runId;
      segmentAnchor = carried ?? (seenRuns.has(item.runId) ? `:messages:${item.id}` : "");
    } else if (item.kind === "user" && !item.agent) {
      // A message in the middle of its run (a steer, an answer, a sentence
      // said in a voice call) starts a segment of its own: its row needs an
      // id of its own too, or the run's segments share one key and the
      // virtual list draws them over each other.
      // After its run's bands alone (the news its turn opens with) it still opens the run.
      const midRun = seenRuns.has(item.runId) || (item.runId === runId && !afterBand());
      flush(item);
      if (item.voice) voiceRuns.add(item.runId);
      rows.push({ type: "user", id: item.id });
      runId = item.runId;
      segmentAnchor = item.voice
        ? `:voice:${item.id}`
        : item.userInput || item.questionnaire || midRun
          ? `:input:${item.id}`
          : "";
    } else if (item.call || (item.kind === "assistant" && item.voice && !item.agent)) {
      // What the voice says is the conversation, as in Codex: a row of its own,
      // never folded into the run's work section nor moved into its final answer.
      if (runId && (item.runId !== runId || segment.length)) flush(item);
      else {
        runId = "";
        segmentAnchor = "";
        segment = [];
      }
      rows.push({
        type: "work",
        id: `work:${item.runId}:say:${item.id}`,
        runId: item.runId,
        continuation: true,
        hasRunWork: false,
        entries: [],
        tail: workEntries([item]),
      });
      seenRuns.add(item.runId);
      voiceRuns.add(item.runId);
      runId = item.runId;
      segmentAnchor = `:said:${item.id}`;
    } else {
      if (runId && item.runId !== runId) flush(item);
      runId = item.runId;
      segment.push(item);
    }
  }
  flush();
  // Keys must be unique whatever the journal holds: the virtual list measures
  // and places rows by them.
  const used = new Set<string>();
  for (const row of rows) {
    if (row.type === "user") continue;
    if (row.type === "work") row.hasRunWork = runsWithWork.has(row.runId);
    if (!used.has(row.id)) {
      used.add(row.id);
      continue;
    }
    let n = 2;
    while (used.has(`${row.id}#${n}`)) n++;
    row.id = `${row.id}#${n}`;
    used.add(row.id);
  }
  foldAcrossBands(rows, voiceRuns);
  // The run's last row names its answer for the actions when its own tail does not hold it.
  const lastOf = new Map<string, WorkRow>();
  for (const row of rows) if (row.type === "work") lastOf.set(row.runId, row);
  for (const [run, ids] of answers) {
    const last = lastOf.get(run);
    if (last && ids.length && !last.tail.some((e) => e.ids.includes(ids[0]!))) last.answer = ids;
  }
  return rows;
}

type WorkRow = Extract<TranscriptRow, { type: "work" }>;
/**
 * Segments of a run that only its bands split share the run's one fold: they name its header
 * row (`fold`). A person's message ends that, as it always did.
 */
function foldAcrossBands(rows: TranscriptRow[], voiceRuns: ReadonlySet<string>) {
  const last = new Map<string, { row: WorkRow; index: number }>();
  rows.forEach((row, index) => {
    if (row.type !== "work") return;
    const before = last.get(row.runId);
    last.set(row.runId, { row, index });
    if (!before || row.voice || voiceRuns.has(row.runId)) return;
    // Only bands of the run between the run's previous work row and this one.
    const between = rows.slice(before.index + 1, index);
    if (!between.length || !between.every((r) => r.type === "messages" && r.runId === row.runId)) return;
    // The previous row is the header, or folds with it: so does this one.
    const head = before.row.continuation ? before.row.fold : before.row.id;
    if (row.continuation && head) row.fold = head;
  });
}

/**
 * Codex's first step and the end of a short sentence often arrive together
 * ("Ok, un attimo…" ends while Codex starts): steps that began this close to
 * the end of a sentence still come after it.
 */
const SAID_TOGETHER_MS = 1500;
/**
 * What is said in a call takes its place where it ends, as in Codex's
 * timeline: the work Codex did while a sentence was being said stays above
 * it. A sentence still being spoken ends "now", so a short "Ok, un attimo…"
 * stays above the steps that have just begun and never jumps when it ends; a
 * long one moves below the work as it goes on. The journal keeps the order
 * things began; only the rows move.
 */
export function placeSpoken(items: Item[], now = Date.now()): Item[] {
  const moves = (i: Item) =>
    !!i.voice && !i.agent && (i.status === "running" || i.saidAt !== undefined);
  if (!items.some(moves)) return items;
  const out = items.filter((i) => !moves(i));
  const end = (i: Item) => (i.status === "running" ? now : i.saidAt!);
  let floor = 0;
  for (const said of items.filter(moves).sort((a, b) => end(a) - end(b) || a.order - b.order)) {
    const at = out.findIndex(
      (i, j) =>
        j >= floor &&
        i.order > said.order &&
        i.createdAt !== undefined &&
        i.createdAt > end(said) - SAID_TOGETHER_MS,
    );
    const index = at < 0 ? out.length : at;
    out.splice(index, 0, said);
    floor = index + 1;
  }
  return out;
}

const isAnswer = (i: Item) =>
  i.kind === "assistant" && !i.agent && !i.parentItemId;

function voiceWork(
  items: Item[],
  since: number | null,
  turn: Turn | undefined,
  ended: boolean,
): VoiceWork {
  const last = items.at(-1);
  // Codex's answer ends its work, even if the voice tells it much later.
  if (last && isAnswer(last) && last.status !== "running" && last.responsePhase === "final")
    return { state: "done", since, until: last.createdAt ?? null };
  if (turn && turn.status === "interrupted")
    return { state: "stopped", since, until: turn.endedAt };
  if (ended || (turn && turn.status !== "running"))
    return { state: "done", since, until: last?.createdAt ?? turn?.endedAt ?? null };
  return { state: "active", since, until: null };
}

/** "4s", "2m 5s", "1h 0m 3s". */
export function formatDuration(ms: number) {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(seconds / 3600),
    minutes = Math.floor((seconds % 3600) / 60);
  return hours
    ? `${hours}h ${minutes}m ${seconds % 60}s`
    : minutes
      ? `${minutes}m ${seconds % 60}s`
      : `${seconds}s`;
}

export function workDuration(
  turn: Turn | undefined,
  now: number,
): string | null {
  if (
    !turn ||
    turn.legacy ||
    turn.status === "unknown" ||
    !Number.isFinite(turn.startedAt) ||
    (turn.status !== "running" && turn.endedAt === null)
  )
    return null;
  return formatDuration((turn.endedAt ?? now) - turn.startedAt);
}

/** Same 6-second eligibility gate as the Cadrega-2 work section. */
export function workSectionEligible(
  turn: Turn | undefined,
  hasWork: boolean,
  now: number,
) {
  if (!hasWork) return false;
  if (!turn || turn.legacy || turn.status === "unknown") return false;
  return (turn.endedAt ?? now) - turn.startedAt >= 6000;
}
export function qualifiesForWorkSection(item: Item) {
  return (
    !["user", "reasoning", "notice"].includes(item.kind) &&
    !(item.activity?.kind === "file.change" && item.activity.scope === "turn")
  );
}

export function activityHeadline(
  item: Item,
  live = false,
): { icon: string; title: string } {
  const a = item.activity;
  const paths =
    a?.files?.map((f) => f.path.split(/[\\/]/).at(-1)).filter(Boolean) ?? [];
  const files = paths.join(", ");
  switch (a?.kind) {
    case "approval":
      return {
        icon: "lock",
        title: `${a.decision === "pending" ? "Approval required" : a.decision === "allowed" ? "Approved" : a.decision === "denied" ? "Denied" : "Approval interrupted"} · ${item.title}`,
      };
    case "command":
      return {
        icon: "terminal",
        title: `${a.command ?? item.title}${item.status === "failed" ? " failed" : item.status === "interrupted" ? " interrupted" : ""}`,
      };
    case "file.read":
      return {
        icon: "file",
        title: `${live ? "Reading" : "Read"} ${files || item.title}`,
      };
    case "file.change":
      if (a?.scope === "turn") return { icon: "edit", title: "Turn diff" };
      return {
        icon: "edit",
        title: `${live ? "Editing" : "Edited"} ${files || item.title}${item.status === "failed" ? " · failed" : ""}`,
      };
    case "search":
      return {
        icon: "search",
        title: `${live ? "Searching" : "Searched"}${a.queries?.length ? ` ${a.queries.join(", ")}` : " workspace"}`,
      };
    case "web":
      return {
        icon: "globe",
        title: `${live ? "Searching web" : "Searched web"}${a.queries?.length ? ` · ${a.queries.join(", ")}` : ""}`,
      };
    case "agent":
      return {
        icon: "automation",
        title: `${item.title || "Agent"} · ${a.agentStatus === "unobserved" ? "completion not reported" : (a.agentStatus ?? item.status)}`,
      };
    case "compaction":
      return {
        icon: "changes",
        title: live ? "Compacting context" : "Context compacted",
      };
    case "plan":
      return {
        icon: "changes",
        title: a.planActionable
          ? "Proposed plan"
          : live
            ? "Updating plan"
            : "Updated plan",
      };
    case "goal":
      return {
        icon: "automation",
        title: `Goal · ${a.goalStatus ?? "unknown"}`,
      };
    default:
      return { icon: "bolt", title: item.title || "Tool activity" };
  }
}

/**
 * The text-first wording of a row: a verb the eye lands on and a quieter detail,
 * as in "Read  catalog.ts" or "Ran  pnpm test". The tense follows the row's state.
 */
export function activityPhrase(
  item: Item,
  live = false,
): { verb: string; detail: string } {
  const a = item.activity;
  const names =
    a?.files?.map((f) => f.path.split(/[\\/]/).at(-1)).filter(Boolean) ?? [];
  const files = names.join(", ");
  const failed =
    item.status === "failed"
      ? " · failed"
      : item.status === "interrupted"
        ? " · interrupted"
        : "";
  switch (a?.kind) {
    case "approval":
      return {
        verb:
          a.decision === "pending"
            ? "Approval required"
            : a.decision === "allowed"
              ? "Approved"
              : a.decision === "denied"
                ? "Denied"
                : "Approval interrupted",
        detail: item.title,
      };
    case "command":
      return {
        verb: live ? "Running" : "Ran",
        detail: `${a.command ?? item.title}${failed}`,
      };
    case "file.read":
      return { verb: live ? "Reading" : "Read", detail: files || item.title };
    case "file.change":
      if (a?.scope === "turn") return { verb: "Updated", detail: "turn diff" };
      return {
        verb: live ? "Editing" : "Edited",
        detail: `${files || item.title}${failed}`,
      };
    case "search":
      return {
        verb: live ? "Searching" : "Searched",
        detail: a.queries?.length ? a.queries.join(", ") : "workspace",
      };
    case "web":
      return {
        verb: live ? "Searching web" : "Searched web",
        detail: a.queries?.join(", ") ?? "",
      };
    case "agent":
      return {
        verb: item.title || "Agent",
        detail:
          a.agentStatus === "unobserved"
            ? "completion not reported"
            : (a.agentStatus ?? item.status),
      };
    case "compaction":
      return { verb: live ? "Compacting" : "Compacted", detail: "context" };
    case "plan":
      return a.planActionable
        ? { verb: "Proposed", detail: "plan" }
        : { verb: live ? "Updating" : "Updated", detail: "plan" };
    case "goal":
      return { verb: "Goal", detail: a.goalStatus ?? "unknown" };
    default:
      return { verb: live ? "Using" : "Used", detail: item.title || "a tool" };
  }
}

/**
 * A group in one line: "Explored  catalog.ts, 5 searches, ran 1 command". Edits
 * lead because they are what changed; a single named file is shown by name.
 */
export function groupPhrase(
  items: Item[],
  live = false,
): { verb: string; detail: string } {
  const edited = new Set<string>(),
    read = new Set<string>();
  // An edit or a read that names no file still counts as one, as what it is.
  let unnamedEdits = 0,
    unnamedReads = 0,
    commands = 0,
    searches = 0,
    other = 0,
    failed = 0;
  for (const i of items) {
    const a = i.activity;
    if (a?.kind === "approval" || a?.scope === "turn") continue;
    if (i.status === "failed") failed++;
    if (a?.kind === "file.change") {
      if (a.files?.length) for (const f of a.files) edited.add(f.path);
      else unnamedEdits++;
    } else if (a?.kind === "file.read") {
      if (a.files?.length) for (const f of a.files) read.add(f.path);
      else unnamedReads++;
    } else if (a?.kind === "command") commands++;
    else if (a?.kind === "search" || a?.kind === "web") searches++;
    else other++;
  }
  const base = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
  const n = (count: number, one: string, many: string) =>
    count ? `${count} ${count === 1 ? one : many}` : "";
  const some = (set: Set<string>, extra = 0) =>
    set.size + extra === 1 && set.size === 1
      ? base([...set][0]!)
      : n(set.size + extra, "file", "files");
  const changes = edited.size + unnamedEdits > 0;
  const parts = [
    some(edited, unnamedEdits),
    changes && read.size + unnamedReads
      ? `read ${some(read, unnamedReads)}`
      : some(read, unnamedReads),
    n(searches, "search", "searches"),
    commands
      ? `${live ? "running" : "ran"} ${n(commands, "command", "commands")}`
      : "",
    n(other, "tool call", "tool calls"),
  ].filter(Boolean);
  return {
    verb: changes
      ? live
        ? "Editing"
        : "Edited"
      : live
        ? "Exploring"
        : "Explored",
    detail: parts.join(", ") + (failed ? ` · ${failed} failed` : ""),
  };
}

export function activitySummary(items: Item[]): string {
  const files = new Set<string>();
  let unnamed = 0,
    commands = 0,
    reads = 0,
    searches = 0,
    other = 0,
    failed = 0;
  for (const i of items) {
    if (i.activity?.kind === "approval" || i.activity?.scope === "turn")
      continue;
    if (i.status === "failed") failed++;
    if (i.activity?.kind === "file.change") {
      if (i.activity.files?.length)
        for (const f of i.activity.files) files.add(f.path);
      else unnamed++;
    } else if (i.activity?.kind === "command") commands++;
    else if (i.activity?.kind === "file.read") reads++;
    else if (i.activity?.kind === "search" || i.activity?.kind === "web")
      searches++;
    else other++;
  }
  const count = (n: number, singular: string, plural: string, verb = "") =>
    n ? `${n} ${n === 1 ? singular : plural}${verb ? ` ${verb}` : ""}` : "";
  return (
    [
      count(files.size + unnamed, "file", "files", "modified"),
      count(reads, "file", "files", "read"),
      count(searches, "search", "searches"),
      count(commands, "command", "commands", "executed"),
      count(other, "tool call", "tool calls"),
    ]
      .filter(Boolean)
      .join(" and ") + (failed ? ` · ${failed} failed` : "")
  );
}

/**
 * What the model has written in a run, in tokens, while the provider reports
 * none: its messages, its thinking and the inputs of its tools, at four
 * characters a token. Claude's app counts the same way on its live row.
 */
export function runOutputTokens(items: Item[]): number {
  let chars = 0;
  for (const item of items) {
    if (item.kind === "assistant" || item.kind === "reasoning") {
      const thought =
        item.parts?.filter((p) =>
          ["reasoning", "summary", "text"].includes(p.kind),
        ) ?? [];
      chars += thought.length
        ? thought.reduce((sum, p) => sum + p.length, 0)
        : item.length;
    } else if (item.kind === "tool")
      for (const part of item.parts ?? [])
        if (part.kind === "input") chars += part.length;
  }
  return Math.round(chars / 4);
}

/** "961 tokens", "2.3k tokens", "13.4k tokens", "1.2M tokens". */
export function formatTokens(count: number) {
  const n = Math.max(0, Math.round(count));
  // Thousands that round to a thousand are a million, written as millions are.
  const thousands = (n / 1000).toFixed(n < 100_000 ? 1 : 0).replace(/\.0$/, "");
  const short =
    n < 1000
      ? String(n)
      : n < 1_000_000 && thousands !== "1000"
        ? `${thousands}k`
        : `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  return `${short} ${n === 1 ? "token" : "tokens"}`;
}

/**
 * The last words of the live row: what the run is doing now. A tool at work
 * says so in the present tense; otherwise the model is thinking or writing.
 */
export function runStatus(items: Item[], turn: Turn | undefined): string {
  if (turn?.phase === "waiting_for_agents") return "In attesa";
  const active = items.findLast(
    (item) => item.status === "running" && !item.agent && !item.parentItemId,
  );
  if (!active || active.kind === "reasoning") return "Thinking";
  if (active.kind === "assistant") return "Writing";
  if (active.kind !== "tool") return "Working";
  const phrase = activityPhrase(active, true);
  return phrase.detail ? `${phrase.verb} ${phrase.detail}` : phrase.verb;
}

/** The newest to-do list of a run (Claude's TodoWrite, Codex's plan steps). */
export function latestChecklist(items: Item[]): Item | undefined {
  return items.findLast(
    (item) =>
      item.kind === "tool" &&
      item.activity?.kind === "plan" &&
      !item.activity.planActionable &&
      !item.agent &&
      item.parts?.some((p) => p.kind === "plan" && p.format === "json"),
  );
}
