import { useSyncExternalStore } from "react";
import type { Client } from "@cadrega/client";
import type { Approval, Conversation } from "@cadrega/contracts";

/**
 * What draws a chat at work rests (the performance session, 27 Nov 2026): its CURRENT run says
 * nothing (`Conversation.silent`, the core's alone, set only beside the record's own `runId`:
 * packages/core/src/silence.ts) or waits for the person (the approval state, or an approval of
 * that same run open: `ownApproval`, from `approvalOfRun`). Its run glyph, its shimmer and the
 * marks of its own agents and processes then stand still, as they are, in their colour (the class
 * `run-rest` on what holds them: agent-avatar.css, work-log.css); its words, its elapsed times and
 * its cards go on, and move again as soon as the record loses the flag. A record from a Computer
 * before it has no flag: drawn at work, as before.
 */
export const runRests = (c: Conversation | undefined, ownApproval = false) => !!c && (c.silent === true || c.state === "approval" || ownApproval);

/**
 * An approval of the chat's CURRENT run is open (Sol's reading, 27 Nov: a question recovered from
 * an earlier run, kept on the card after an archive's recovery, rested the glyph of the new turn
 * that was writing). The recovered question stays shown and answerable; it only rests nothing.
 */
export const approvalOfRun = (c: Conversation, approvals: readonly Approval[]) =>
  !!c.runId && approvals.some((a) => a.conversationId === c.id && a.runId === c.runId);

/** The class that rests the marks inside an element (agent-avatar.css), or none. */
export const restClass = (rests: boolean) => (rests ? " run-rest" : "");

/**
 * Whether the run `runId` of the chat `conversationId` rests now, read from the client's records:
 * true only while that run is the chat's current one. A component re-renders only when this
 * answer changes, not at every push of every chat.
 */
export function useRunRests(client: Client, conversationId: string | undefined, runId: string | null | undefined) {
  const read = () => {
    if (!conversationId || !runId) return false;
    const c = client.conversations.get().find((x) => x.id === conversationId);
    return !!c && c.runId === runId && runRests(c);
  };
  return useSyncExternalStore(client.conversations.subscribe, read, read);
}
