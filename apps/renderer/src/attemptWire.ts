import type { Client } from "@cadrega/client";
import type { Conversation, QueuedMessage } from "@cadrega/contracts";
import type { Attempt, AttemptWire } from "./attempt";
import type { MessageQueue } from "./queue";

/**
 * The attempt's calls on the fourth version of the wire (packages/contracts/src/continuity.ts, the
 * table «Contratto 4»): `conversation.create` carries the launcher's `launchId` and the model shown,
 * so a second create finds the same chat and reconfigures nothing; `queue.add` by the message's id
 * finds the same row; `queue.send` names the row's chat and its revision, and never
 * `retryUncertain` (a normal Return never retries an uncertain delivery). One place for them.
 */
export function wire4(client: Client, queue: MessageQueue): AttemptWire {
  return {
    create: (attempt) =>
      client.request<Conversation>({
        method: "conversation.create",
        launchId: attempt.launchId,
        // Without a project the core makes the chat's folder, named after this message.
        ...(attempt.projectless ? { projectless: true, nameHint: attempt.text } : { cwd: attempt.cwd!, ...worktreeFields(attempt) }),
        provider: attempt.selection.provider,
        ...(attempt.selection.providerInstanceId ? { providerInstanceId: attempt.selection.providerInstanceId } : {}),
        selection: { ...attempt.selection },
        // The «Apri» window's launcher only: the page inside this window never sets a level.
        ...(attempt.permissions ? { permissions: attempt.permissions } : {}),
      }),
    add: (attempt, conversationId) =>
      queue.add(
        conversationId,
        {
          text: attempt.text,
          ...(attempt.modes?.length ? { modes: attempt.modes } : {}),
          attachments: attempt.attachments,
          chats: attempt.chats,
          selection: attempt.selection,
          ...(attempt.replyTo ? { replyTo: attempt.replyTo } : {}),
        },
        attempt.id,
      ),
    send: async (attempt, conversationId, row) => {
      const saved = await client.request<QueuedMessage>({
        method: "queue.send",
        conversationId,
        id: row.id,
        revision: row.revision,
        mode: attempt.mode === "steer" ? "steer" : "next_turn",
        ...(attempt.expectedRunId ? { expectedRunId: attempt.expectedRunId } : {}),
      });
      client.mergeQueued(saved);
      return saved;
    },
  };
}

/**
 * An attempt that armed «Nuovo worktree» (ContextBar.tsx «•••»): the core makes the checkout as it
 * makes the chat, from `baseBranch` or HEAD, its branch named after the message (`nameHint`). A
 * second create with the same `launchId` finds the same chat and makes no other worktree.
 */
export type WorktreeAttempt = Attempt & { worktree?: { baseBranch?: string } };

export function worktreeFields(attempt: WorktreeAttempt): { worktree: { baseBranch?: string }; nameHint: string } | Record<string, never> {
  if (attempt.projectless || !attempt.worktree) return {};
  const base = attempt.worktree.baseBranch;
  return { worktree: base ? { baseBranch: base } : {}, nameHint: attempt.text.slice(0, 4000) };
}
