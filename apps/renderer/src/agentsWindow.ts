import { subscribeLocale, t } from "./i18n";
import { useRef } from "react";
import type { ExecutionSummary } from "@cadrega/contracts";
import type { AgentStopAnswer, AgentStopSubject } from "../../../packages/contracts/src/continuity";
import { isBackgroundProcess } from "../../../packages/client/src/work-log";
import { useAskPanel, useRemoteWindow, type RemotePanel } from "./remoteWindow";
import type { StopSaid } from "./orchestraChats";

/**
 * What the Subagenti tab decides apart from how it draws (AgentsView.tsx), kept light so it can be
 * read and tested alone: where its lane is kept on a page of another Computer, which rows open,
 * and what a stop of ONE subagent sends and says.
 */

/**
 * The lane of the Subagenti page of a chat of another Computer (contract T1): the WINDOW's, as this
 * Mac's shell says it (`remotePanel.executionId`, null: the list), changed by asking it
 * (`remote.panel {op: "agents"}`) with the panel as drawn. Nothing of that Computer's layout.
 *
 * The page is ONE for every Subagenti tab of its chat in this window (the list's, and one per
 * subagent): the shell says which is in front, and asking for a lane opens its tab or brings it
 * forward. While the page is shown for no panel (the Panoramica over it, a window-wide layer,
 * another chat coming in front, another tab) it is told no lane, and holds the one it had
 * (`heldLane`).
 */
export function useComputerLane(): { selected: string | null; owner: string | null; open: (id: string) => void; back: () => void } {
  const window = useRemoteWindow();
  const ask = useAskPanel();
  const held = useRef<string | null>(null);
  held.current = heldLane(window.panel, held.current);
  // The chat whose panel this is (the mother), as the shell last said it: held like the lane.
  const owner = useRef<string | null>(null);
  if (window.panel) owner.current = window.panel.owner;
  const go = (executionId: string | null) => void ask?.({ op: "agents", executionId });
  return { selected: held.current, owner: owner.current, open: (id) => go(id), back: () => go(null) };
}

/**
 * The lane the page shows: the one its panel says while it is shown for one, else the one it
 * had. Told no panel, the page is out of sight or about to be: gone back to its list for that
 * time, it let its lane go and read it again on the way back (the list, an empty lane, then its
 * records), each time the Panoramica or a Settings page passed over it.
 */
export function heldLane(panel: RemotePanel | null, held: string | null): string | null {
  return panel ? panel.executionId : held;
}

/**
 * How many lanes the Subagenti page of another Computer keeps as they were left. One page draws
 * every Subagenti tab of its chat, so going from one tab to another is this page changing lane:
 * the lanes shown last stay open (their records, where they were read, what was unfolded), and
 * the change shows the other at once, with nothing read again and no word of waiting.
 */
export const KEPT_LANES = 4;

/**
 * The lanes kept, the one shown now first and then by how lately each was shown; past `limit`
 * the one shown longest ago is let go (its records released; shown again, it is read again).
 * The list is not a lane: showing it keeps them all. The same array when nothing changes.
 */
export function keptLanes(
  kept: readonly string[],
  selected: string | null,
  limit = KEPT_LANES,
  /** False for a lane the page may no longer hold (`startedUnder` "not"): let go at once, shown or kept. */
  holds: (id: string) => boolean = () => true,
): readonly string[] {
  const moved = !selected || kept[0] === selected ? kept : [selected, ...kept.filter((id) => id !== selected)].slice(0, Math.max(1, limit));
  const next = moved.every(holds) ? moved : moved.filter(holds);
  // The same array whenever nothing changes, a lane in front that may not be held included: the
  // page keeps this in its state, and a new array for the same lanes would draw it again for ever.
  return next.length === kept.length && next.every((id, i) => id === kept[i]) ? kept : next;
}

/** A chat as its link to the chat that started it says it (`Conversation.orchestra.parent`). */
type Linked = { id: string; orchestra?: { parent?: string } | null };

/**
 * Whether `child` is a chat `mother` started, at any depth, as the chats' links say NOW: the
 * shell's own rule for a lane `<child>@<execution>` (remote_tab.rs `descendant`), kept here too
 * because the page holds lanes the shell no longer tells it about (those it keeps out of sight)
 * and follows their chats on connections of its own. A child let go («Scollega») loses its link:
 * "not", and its lane is let go with it. "unknown" before the chats are read (`chats` null) or
 * while no panel has said whose page this is: nothing is followed on a guess.
 */
export type Under = "under" | "not" | "unknown";
export function startedUnder(chats: readonly Linked[] | null, mother: string | null, child: string): Under {
  if (!chats || !mother) return "unknown";
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  let at = child === mother ? undefined : byId.get(child)?.orchestra?.parent;
  // A tree is a few levels deep; the bound only guards a link that loops.
  for (let step = 0; at && step < 64; step++) {
    if (at === mother) return "under";
    at = byId.get(at)?.orchestra?.parent;
  }
  return "not";
}

/**
 * What a Subagenti tab shows for the lane it is on:
 * - `list`: no lane; or one that opens nothing here: a chat its agent started (it opens beside
 *   its mother), a process of another Computer (its output is read there), one the chat's list,
 *   once read, does not hold.
 * - `nested`: a subagent of a chat its mother started (`<chat>@<execution>`), on that chat's lane,
 *   while that chat is still one she started (`under`); one she let go shows the list, and
 *   before that is known the lane's frame (`wait`).
 * - `process`, `lane`: a background process on its command and output, a subagent on its lane.
 * - `wait`: a lane asked for before the chat's list is read. Not the list (it is not what was
 *   asked) and not «gone» (it is not known): the lane's frame, with no word.
 */
export type LaneView = "list" | "nested" | "process" | "lane" | "wait";
export function laneView(of: {
  selected: string | null;
  /** `selected` is `<chat>@<execution>` (orchestraChats.tsx `parseNested`). */
  nested: boolean;
  /** `selected` in the chat's list, when it holds it. */
  execution: ExecutionSummary | undefined;
  /** The chat's list has been read (`Client.executionsListed`). */
  listed: boolean;
  remote: boolean;
  /** For a nested lane, whether its chat is still under this one (`startedUnder`); a tab of this Mac's workspace gives none. */
  under?: Under;
}): LaneView {
  if (!of.selected) return "list";
  if (of.nested) return of.under === "not" ? "list" : of.under === "unknown" ? "wait" : "nested";
  if (!of.execution) return of.listed ? "list" : "wait";
  if (of.execution.chat) return "list";
  if (opensAsProcess(of.execution)) return of.remote ? "list" : "process";
  return "lane";
}

/** A background process opens on its command and output (not a workflow whose agents ran inside it, which keeps its lane). */
export const opensAsProcess = (e: ExecutionSummary) => isBackgroundProcess(e) && !(e.kind === "agent" && e.items > 0);

/** What the person reads of a process of another Computer, in place of its output. */
export let PROCESS_ELSEWHERE = t("orchestra.agentsWindow.viewOutputOnTheComputerItself");

/** A subagent of the chat's provider: an agent, not a background command or task, not a row standing for a started chat. */
export const isSubagent = (e: ExecutionSummary) => e.kind === "agent" && !e.chat && !isBackgroundProcess(e);

/**
 * The stop of ONE subagent as its row was drawn (delivery 1): `execution.stop` with its subject,
 * the activation the row was drawn with; none for anything that is not a subagent, or one with no
 * activation yet.
 */
export function agentStopCommand(e: ExecutionSummary):
  | { method: "execution.stop"; conversationId: string; executionId: string; subject: AgentStopSubject }
  | null {
  const activation = e.activations.at(-1)?.id;
  if (!isSubagent(e) || !activation) return null;
  return { method: "execution.stop", conversationId: e.conversationId, executionId: e.id, subject: { kind: "agent", activationId: activation } };
}

/** What a stop of ONE subagent came to, said to the person (with its key, orchestraChats.ts `StopSaid`); null when it was taken. */
export function agentStopWords(answer: AgentStopAnswer): StopSaid {
  if (answer.stop === "requested") return null;
  if (answer.stop === "already") return { key: "already", words: t("chat.shared.stopAlreadyRequestedStoppingNow") };
  if (answer.stop === "gone") return { key: "gone", words: t("chat.shared.itWasNoLongerRunningThereWas") };
  return { key: "unavailable", words: t("orchestra.agentsWindow.thisProviderCantStopASingleSubagent", { value: answer.reason ? `: ${answer.reason}` : "" }) };
}

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  PROCESS_ELSEWHERE = t("orchestra.agentsWindow.viewOutputOnTheComputerItself");
});
