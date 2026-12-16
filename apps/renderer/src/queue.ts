import { Cell, Client } from "@cadrega/client";
import { otherComputer, queuedNotSent } from "./inWindow";
import { readFailure } from "./attempt";
import { wellFormedReference } from "./artifactReferences";
import {
  attachedChatOf,
  type ArtifactReference,
  type Attachment,
  type ChatReference,
  type ModelSelection,
  type QueuedMessage,
} from "@cadrega/contracts";
export type PendingMessage = QueuedMessage;
type Message = {
  modes?: QueuedMessage["modes"];
  text: string;
  attachments: Attachment[];
  chats?: ChatReference[];
  /** Artefatti v3: the artifacts it attaches, as pointers. */
  artifacts?: ArtifactReference[];
  selection: ModelSelection;
  /** The message of the chat this one answers. */
  replyTo?: string;
};
const stores = new WeakMap<Client, MessageQueue>();
export function messageQueue(client: Client) {
  let store = stores.get(client);
  if (!store) {
    store = new MessageQueue(client);
    stores.set(client, store);
  }
  return store;
}
export class MessageQueue {
  readonly entries = new Cell<Record<string, PendingMessage[]>>({});
  /** Direct sends use the outbox for recovery without showing an intermediate row. */
  readonly through = new Set<string>();
  constructor(private client: Client) {}
  start() {
    const update = () => {
      const entries: Record<string, PendingMessage[]> = {};
      for (const message of this.client.outbox.get())
        (entries[message.conversationId] ??= []).push(message);
      this.entries.set(entries);
    };
    update();
    return this.client.outbox.subscribe(update);
  }
  async add(
    conversationId: string,
    message: Message,
    id: string = crypto.randomUUID(),
  ) {
    const saved = await this.client.request<QueuedMessage>({
      method: "queue.add",
      id,
      conversationId,
      text: message.text,
      ...(message.modes?.length ? { modes: message.modes } : {}),
      attachments: message.attachments.map((a) => a.id),
      chats: message.chats?.map(attachedChatOf),
      ...(message.artifacts?.length ? { artifacts: message.artifacts.map(wellFormedReference) } : {}),
      selection: { ...message.selection },
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
    });
    this.client.mergeQueued(saved);
    return saved;
  }
  async edit(message: PendingMessage, change: Message) {
    const saved = await this.client.request<QueuedMessage>({
      method: "queue.edit",
      conversationId: message.conversationId,
      id: message.id,
      revision: message.revision,
      text: change.text,
      ...(message.modes?.length || change.modes?.length ? { modes: change.modes ?? [] } : {}),
      attachments: change.attachments.map((a) => a.id),
      chats: change.chats?.map(attachedChatOf),
      // None: the core clears what the row had (outbox.ts edit).
      ...(change.artifacts?.length ? { artifacts: change.artifacts.map(wellFormedReference) } : {}),
      selection: change.selection,
    });
    this.client.mergeQueued(saved);
    return saved;
  }
  async remove(message: PendingMessage) {
    try {
      this.client.mergeQueued(
        await this.client.request<QueuedMessage>({
          method: "queue.remove",
          conversationId: message.conversationId,
          id: message.id,
          revision: message.revision,
        }),
      );
    } catch (error) {
      this.client.error.set(String(error));
    }
  }
  /**
   * A row sent from the queue's own control. What came back is told apart (stage 3, point 4):
   * `sent` / `queued` (the row as that Computer has it now), `refused` (it said no, with its reason),
   * or `unknown` (no answer that says: it may have gone). The error is shown as before; the caller
   * that needs the outcome reads it here, never from the Promise's end alone.
   */
  async send(
    message: PendingMessage,
    mode: "steer" | "next_turn" | "interrupt_and_send",
    retryUncertain = false,
    expectedRunId?: string,
  ): Promise<{ kind: "answered"; row: QueuedMessage } | { kind: "refused" | "unknown" | "notReceived" }> {
    try {
      const saved = await this.client.request<QueuedMessage>({
        method: "queue.send",
        conversationId: message.conversationId,
        id: message.id,
        revision: message.revision,
        mode,
        retryUncertain,
        ...(expectedRunId ? { expectedRunId } : {}),
      });
      this.through.delete(message.id);
      // A refusal shows on the message's row, which stays in the queue.
      this.client.mergeQueued(saved);
      return { kind: "answered", row: saved };
    } catch (error) {
      this.through.delete(message.id);
      // Another Computer's page (P5): the message is in that Computer's queue and did not go from
      // it, said as that, never the raw error (inWindow.ts `queuedNotSent`).
      this.client.error.set(queuedNotSent(error, otherComputer()) ?? String(error));
      return { kind: readFailure(error).kind };
    }
  }
}
