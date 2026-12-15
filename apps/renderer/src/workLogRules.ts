import { t } from "./i18n";
/**
 * What the timeline's rows open, fold and show, without React: the rules WorkLog.tsx and
 * Transcript.tsx draw with, kept apart so the native timeline (crates/transcript) can be
 * checked against them (scripts/shell/transcript-fixtures.ts).
 */
import type { Item, TranscriptView, Turn } from "@cadrega/contracts";
import {
  activityPhrase,
  activityHeadline,
  executionOfItem,
  groupPhrase,
  workSectionEligible,
  type TranscriptRow,
  type WorkEntry,
} from "../../../packages/client/src/work-log";

/** What the person opened or closed in a chat, by key: `<row id>`, `group:<id>`, `item:<id>`. */
export type DisclosureState = Map<string, boolean>;
type WorkRow = Extract<TranscriptRow, { type: "work" }>;

/**
 * A disclosure's choice when it is drawn: its own, or one carried by an alias. A prepended page
 * changes a group's first record, and so its key; the group's other records name it too.
 */
export const initialDisclosure = (state: DisclosureState, key: string, aliases: readonly string[] = []) =>
  state.get(key) ?? aliases.map((id) => state.get(id)).find((v) => v !== undefined);

/** A choice made is written under the key and every alias, so it survives the key changing. */
export function carryDisclosure(state: DisclosureState, key: string, aliases: readonly string[], value: boolean | undefined) {
  if (value !== undefined) for (const id of [key, ...aliases]) state.set(id, value);
}

/** The person opens or closes it: the other way from how it is drawn. */
export function toggleDisclosure(state: DisclosureState, key: string, aliases: readonly string[], open: boolean) {
  for (const id of [key, ...aliases]) state.set(id, !open);
  return !open;
}

/** Every key the rows can disclose; Transcript forgets the others once the window moves. */
export function disclosureKeys(rows: readonly TranscriptRow[]) {
  const keys = new Set<string>();
  for (const row of rows) {
    keys.add(row.id);
    if (row.type === "messages") for (const id of row.ids) keys.add(`card:${id}`);
    if (row.type === "work")
      for (const e of [...row.entries, ...row.tail]) {
        keys.add(`group:${e.id}`);
        for (const id of e.ids) {
          keys.add(`item:${id}`);
          keys.add(`group:${id}`);
        }
      }
  }
  return keys;
}

export function pruneDisclosures(state: DisclosureState, rows: readonly TranscriptRow[]) {
  const keys = disclosureKeys(rows);
  for (const key of state.keys()) if (!keys.has(key)) state.delete(key);
}

/** What the person opened outlives the timeline: back on a chat, the same boxes are open. */
export const DISCLOSED_CHATS = 50;
export function chatDisclosures(disclosed: Map<string, DisclosureState>, id: string | undefined) {
  if (!id) return { id, state: new Map() as DisclosureState };
  const state = disclosed.get(id) ?? new Map();
  // Most recent last; the chats left longest ago forget first.
  disclosed.delete(id);
  disclosed.set(id, state);
  for (const old of disclosed.keys()) {
    if (disclosed.size <= DISCLOSED_CHATS) break;
    disclosed.delete(old);
  }
  return { id, state };
}

/** Where a work row stands among the rows: what it draws at its end depends on it. */
export interface RowPlace {
  /** The run's last segment: its actions and diff card follow it. */
  lastSegment: boolean;
  /** The last turn in the transcript: its action row stays visible. */
  latest: boolean;
  /** The run is read in part: counts refer to what is loaded. */
  partial: boolean;
  /**
   * The run's true end is loaded here (§7 r): its last segment, and the window holds its tail. Only
   * there a live run shows «Thinking» and the live footer; a window cut before the run's end has its
   * last loaded row, not its edge.
   */
  edge: boolean;
}
export function rowPlaces(rows: readonly TranscriptRow[], cut: ReadonlyMap<string, "head" | "tail">, live: boolean, conversationRunId: string | null | undefined) {
  const places: (RowPlace | null)[] = rows.map(() => null);
  const later = new Set<string>();
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.type !== "work") continue;
    const lastSegment = !later.has(row.runId);
    places[index] = {
      lastSegment,
      latest: !later.size,
      partial: cut.has(row.runId) || (!live && row.runId === conversationRunId),
      edge: lastSegment && cut.get(row.runId) !== "tail" && !(!live && row.runId === conversationRunId),
    };
    later.add(row.runId);
  }
  return places;
}

/** The disclosure of a run's work, unless the person chose: open while it runs, folded once done. */
export function workFallback(row: WorkRow, turn: Turn | undefined) {
  const waiting = turn?.status === "running" && turn.phase === "waiting_for_agents";
  return row.voice ? false : turn?.status !== "completed" && !waiting;
}

/**
 * The disclosure a work row opens and closes by: its own, or for a segment the run's bands split
 * off (`fold`), its header's. One state per run, wherever the run is drawn.
 */
export const workDisclosureKey = (row: WorkRow) => row.fold ?? row.id;

/**
 * A run's work row as WorkLog draws it, `expanded` being the state of its disclosure
 * (`workDisclosureKey`: the header's for a row with `fold`), `last` whether the run's true end is
 * here (`RowPlace.edge`).
 */
export function workLogShape(row: WorkRow, turn: Turn | undefined, view: TranscriptView, expanded: boolean, now: number, last = true) {
  const live = turn?.status === "running";
  const waiting = live && turn.phase === "waiting_for_agents";
  const voiceActive = row.voice?.state === "active";
  const hasWork = row.entries.length > 0;
  // Codex's work during a call always has its header: open while it runs, folded once the
  // voice speaks again. A segment folded with its header has none of its own, and is open
  // exactly when the header's body is.
  const headed = !row.voice && workSectionEligible(turn, row.hasRunWork, now);
  const eligible = row.voice ? hasWork || voiceActive : !row.continuation && headed;
  const open = row.voice ? voiceActive || expanded : row.fold ? !headed || (live && !waiting) || expanded : !eligible || (live && !waiting) || expanded;
  const foldable = row.voice ? !voiceActive && hasWork : !row.fold && (!live || waiting) && hasWork;
  // One «Thinking», at the run's loaded tail while it really works with nothing there to show
  // (after its last band, or after a message). Never while it waits for its chats: the wait
  // line says so.
  const thinking = !row.voice && !hasWork && live && !waiting && !row.tail.length && last;
  return {
    live,
    waiting,
    eligible,
    open,
    foldable,
    thinking,
    /** Ragionamento and Dettagliata: the turn as it happened, nothing folded (a call keeps its fold). */
    flow: view !== "compact" && !row.voice,
    /** The folded body is drawn: open, and with something in it. */
    body: open && (hasWork || (row.voice ? live : thinking)),
  };
}

/** Cards side by side in a band: per line `perLine`, each `card` wide, `gap` apart; more wrap. */
export function bandLayout(width: number, n: number) {
  const perLine = Math.max(1, Math.min(Math.max(1, n), Math.floor((width + 10) / 220)));
  return { perLine, card: Math.min(262, (width - 10 * (perLine - 1)) / perLine), gap: 10, lines: Math.ceil(Math.max(1, n) / perLine) };
}
/** An extended card's width, on a line of its own. */
export const openWidth = (width: number) => Math.min(width, Math.max(560, 0.86 * width));

/**
 * A short live turn's header appears at six seconds: the delay WorkLog waits before reading the
 * time again, or null when nothing will change by waiting.
 */
export function eligibleAgainIn(turn: Turn | undefined, now: number) {
  if (turn?.status !== "running" || now - turn.startedAt >= 6000) return null;
  return Math.max(0, turn.startedAt + 6000 - now);
}

/** What an entry is drawn as: agents on one line, a record, a group, or (Dettagliata) its records. */
export function entryShape(entry: WorkEntry, view: TranscriptView) {
  return entry.kind ? "agents" : entry.ids.length === 1 ? "item" : view === "detailed" ? "items" : "group";
}

/** A group's disclosure: its key, the keys it may have had, and how it opens unless chosen. */
export function groupDisclosure(entry: WorkEntry, view: TranscriptView, groupsOpen: boolean, seenLive: boolean) {
  return {
    key: `group:${entry.id}`,
    aliases: entry.ids.map((id) => `group:${id}`),
    // In Ragionamento a group seen at work stays open, as in Claude's app; groups read later
    // start closed.
    fallback: groupsOpen || (view === "reasoning" && seenLive),
  };
}

/** A group of records as ActivityGroup draws it; `seenLive` is whether it was ever seen at work. */
export function groupShape(items: readonly Item[], live: boolean, seenLive: boolean) {
  const active = live ? items.findLast((i) => i.status === "running") : undefined;
  return {
    /** The record at work: the line shimmers and shows its icon (else the last one's). */
    active,
    icon: active ?? items.at(-1),
    seenLive: seenLive || !!active,
    /** One line for the whole group; while it runs the verb is in the present tense. */
    phrase: groupPhrase([...items], !!active),
    /** The record whose own row is live inside the open group. */
    liveId: live ? active?.id : undefined,
  };
}

/** "3.4s", "47s", "1m 27s": under ten seconds a thought keeps one decimal. */
export const formatThought = (ms: number) => {
  if (ms < 60_000) {
    const s = ms / 1000;
    return `${s < 10 ? Math.max(0.1, Math.round(s * 10) / 10) : Math.round(s)}s`;
  }
  const total = Math.round(ms / 1000);
  return total % 60 ? `${Math.floor(total / 60)}m ${total % 60}s` : `${Math.floor(total / 60)}m`;
};

/** A record's disclosure: Dettagliata opens every card; it can still be closed one by one. */
export const itemDisclosure = (item: Item, view: TranscriptView) => ({ key: `item:${item.id}`, fallback: view === "detailed" });

/** A record as WorkItem draws it, `open` being its disclosure's state. */
export function workItemShape(item: Item, live: boolean, view: TranscriptView, open: boolean) {
  const active = live && item.status === "running";
  const reasoning = item.kind === "reasoning";
  const thought =
    item.parts
      ?.filter((p) => ["reasoning", "summary", "text"].includes(p.kind))
      .map((p) => p.text)
      .join("\n\n") || item.text;
  // A provider may think without showing it: nothing to open, and nothing to keep.
  const silent = reasoning && !thought.trim();
  const thinking = reasoning && (active || (silent && live));
  const phrase = reasoning
    ? thinking
      ? { verb: t("chat.workLogRules.thinking"), detail: "" }
      : {
          verb: t("chat.workLogRules.thought"),
          detail: item.activity?.durationMs ? t("chat.workLogRules.for", { formatThought: formatThought(item.activity.durationMs) }) : thought.length < 400 ? t("chat.workLogRules.briefly") : "",
        }
    : activityPhrase(item, active);
  // A live thought shows its last lines on its own and folds away when it ends.
  const preview = reasoning && active && !open && !silent;
  return {
    active,
    thinking,
    silent,
    thought,
    phrase,
    label: reasoning ? phrase.verb : activityHeadline(item, active).title,
    preview,
    /** The open views keep a thought where it was thought, in grey and whole. */
    flowThought: reasoning && view !== "compact",
    /** What it shows: a question, prose, a plan, a Bot's message, a notice, or a tool's line. */
    body: item.questionnaire
      ? "questions"
      : item.kind === "assistant"
        ? "prose"
        : item.activity?.planActionable
          ? "plan"
          : item.kind === "notice" && item.botMessage
            ? "bot-message"
            : item.kind === "notice" && item.routine
              ? "routine"
            : item.kind === "notice"
              ? "notice"
              : "tool",
    /** A press: nothing for a silent thought, the agent for a delegation, else the card. */
    press: silent ? "none" : item.activity?.kind === "agent" ? "agent" : "toggle",
    agent: item.activity?.kind === "agent" ? executionOfItem(item) : null,
    /** The card or the thought below the line is drawn. */
    details: !silent && (open || preview),
  };
}

/** Agents started or finished together, on one line, named as the Subagenti panel names them. */
export function agentsRowShape(entry: WorkEntry, items: readonly Item[], executions: readonly { id: string; name: string }[]) {
  const agents = items.map((item) => {
    const id = executionOfItem(item) ?? item.activity?.agentId ?? item.id;
    return { id, item, name: executions.find((e) => e.id === id)?.name ?? item.title, live: item.activity?.agentStatus === "running" };
  });
  const first = items[0]?.activity?.agentStatus;
  return {
    agents,
    live: entry.kind === "agents-start" && agents.some((a) => a.live),
    event:
      entry.kind === "agents-start"
        ? t("chat.workLogRules.startingWork")
        : first === "stopped"
          ? t("chat.workLogRules.workInterrupted")
          : first === "failed"
            ? t("chat.workLogRules.workFailed")
            : t("chat.workLogRules.workFinished"),
    /** The line leads to the first of them in the Subagenti panel. */
    opens: agents[0]?.id ?? null,
  };
}

/**
 * In the open views, what has just arrived rises into place in 180 ms; what was already there
 * (a view switched, a turn scrolled back into view) simply is. Read once, when it is drawn.
 */
export const isFresh = (createdAt: number | undefined, view: TranscriptView, now: number) => view !== "compact" && createdAt !== undefined && now - createdAt < 1200;

/** A card that has just come rises in from its side, in every view: read once, when it is drawn. */
export const isFreshCard = (createdAt: number | undefined, now: number) => createdAt !== undefined && now - createdAt < 1200;

/** A message's prose: Markdown takes shape while written, the settled text is parsed whole. */
export const proseShape = (item: Item, shown: string) => ({
  streaming: item.status === "running" || shown !== item.text,
  /** Only the latest portion is kept: the full original is in the history. */
  truncated: item.length > Array.from(item.text).length,
});
