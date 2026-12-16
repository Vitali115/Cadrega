import { placed, Unplaced } from "./startup-read";
import {
  attachmentMetadata,
  SubjectRefusal,
  type ChatReference,
  type AttachedChat,
  attachedChatKeys,
  chatReferenceKey,
  artifactReferenceKey,
  dedupeArtifactReferences,
  type Event,
  type ParsedCommand,
  type QueuedMessage,
} from "@cadrega/contracts";
import type { AsyncPersistence } from "../../persistence/src/client";
import {
  SteerUnavailable,
  type ResolvedAttachment,
} from "../../providers/src/types";
type QueueCommand = Extract<ParsedCommand, { method: `queue.${string}` }>;
export class Outbox {
  private entries = new Map<string, QueuedMessage>();
  private locks = new Map<string, Promise<unknown>>();
  constructor(
    private storage: AsyncPersistence,
    private hooks: {
      emit(event: Event): void;
      flush(): Promise<void>;
      requireConversation(id: string): void;
      attachments(ids: string[]): Promise<ResolvedAttachment[]>;
      /** The chats a message attaches, with their titles. */
      chats(chats: AttachedChat[], conversationId: string): ChatReference[];
      dispatch(
        message: QueuedMessage,
        mode: "steer" | "next_turn" | "interrupt_and_send",
        expectedRunId?: string,
      ): Promise<{
        runId: string;
        delivery: "provider" | "input_channel" | "new_turn";
      }>;
    },
  ) {}
  async init() {
    const entries=await this.storage.outbox();
    for (const [i,entry] of entries.entries()) {
      try { this.entries.set(entry.id,entry); }
      catch(error) { throw await placed(this.storage, new Unplaced("outbox", "outbox", [], i, entry, error)); }
    }
  }
  list() {
    return [...this.entries.values()].filter(
      (m) => m.state !== "sent" && m.state !== "removed",
    );
  }
  private async write(message: QueuedMessage) {
    this.hooks.emit({
      type: "outbox.updated",
      conversationId: message.conversationId,
      message,
    });
    await this.hooks.flush();
    if (message.state === "sent" || message.state === "removed")
      this.entries.delete(message.id);
    else this.entries.set(message.id, message);
    return message;
  }
  /**
   * A message sent to a running provider that will never reach the model
   * (the run ended first, or the provider refused it) goes back to the
   * queue, with why. Ordered with that message's own commands.
   */
  async requeue(id: string, error: string): Promise<QueuedMessage | undefined> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const work = previous
      .catch(() => {})
      .then(async () => {
        const old =
          this.entries.get(id) ?? (await this.storage.outbox(id))[0];
        if (!old || old.state !== "sent") return old;
        return this.write({
          ...old,
          state: "queued",
          revision: old.revision + 1,
          updatedAt: Date.now(),
          error,
        });
      });
    this.locks.set(id, work);
    try {
      return await work;
    } finally {
      if (this.locks.get(id) === work) this.locks.delete(id);
    }
  }
  /**
   * The one owner of «not twice» (wire 4): every command of a row runs in that row's order, and
   * each names the row's chat, checked first, under that order. `queue.add` finds the same row for
   * the same id, terminal too, and refuses other content; `queue.send` answers a row already sent
   * with its outcome and never sends an uncertain one again unless `retryUncertain` is asked; the
   * admission carries the revision of the row's «sending» transition (`sendingRevision`).
   * `added`: told, inside that order, of a row `queue.add` newly made (never of one found again by
   * a retry), by the caller that knows whose words it carries.
   */
  /**
   * `fromAfar` (Artefatti v3): the command comes from a window of another Computer, which never
   * names this Computer's artifacts (the door and the engine refuse a non-empty list): its edit
   * of a row keeps the artifacts the row has, instead of reading their absence as their removal.
   */
  async command(command: QueueCommand, added?: (row: QueuedMessage) => void, fromAfar = false): Promise<QueuedMessage> {
    // One ordered writer also makes count checks and edits atomic with delivery.
    // Native sends are bounded by their provider; no second send can race a pending one.
    const key = command.method === "queue.add" ? "add" : command.id;
    const previous = this.locks.get(key) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(() => this.apply(command, added, fromAfar));
    this.locks.set(key, work);
    try {
      return await work;
    } finally {
      if (this.locks.get(key) === work) this.locks.delete(key);
    }
  }
  private async apply(cmd: QueueCommand, added?: (row: QueuedMessage) => void, fromAfar = false): Promise<QueuedMessage> {
    const old =
      this.entries.get(cmd.id) ?? (await this.storage.outbox(cmd.id))[0];
    if (cmd.method === "queue.add") {
      this.hooks.requireConversation(cmd.conversationId);
      if (old) {
        if (
          old.conversationId !== cmd.conversationId ||
          old.text !== cmd.text ||
          JSON.stringify(old.modes ?? []) !== JSON.stringify(cmd.modes ?? []) ||
          JSON.stringify(old.attachments.map((a) => a.id)) !==
            JSON.stringify(cmd.attachments) ||
          JSON.stringify(old.selection) !== JSON.stringify(cmd.selection) ||
          old.replyTo !== cmd.replyTo ||
          // Delivery 4: each reference by its Computer AND id (a chat of another Computer is an
          // object as sent, a key once kept), never by its title.
          JSON.stringify((old.chats ?? []).map(chatReferenceKey)) !==
            JSON.stringify(attachedChatKeys(cmd.chats ?? [], cmd.conversationId)) ||
          // Artefatti v3: each by its key, never by its title.
          JSON.stringify((old.artifacts ?? []).map(artifactReferenceKey)) !==
            JSON.stringify(dedupeArtifactReferences(cmd.artifacts ?? []).map(artifactReferenceKey))
        )
          // Never the other row itself: it may be another chat's.
          throw new SubjectRefusal(
            "conflict",
            "Queue message identity already used with different content",
          );
        return old;
      }
      if (!cmd.text && !cmd.attachments.length && !cmd.chats?.length && !cmd.artifacts?.length)
        throw new Error("Add a message or attachment");
      if (
        this.list().filter((m) => m.conversationId === cmd.conversationId)
          .length >= 10
      )
        throw new Error("Queue limited to 10 messages");
      const attachments = await this.hooks.attachments(cmd.attachments);
      const chats = this.hooks.chats(cmd.chats ?? [], cmd.conversationId);
      const artifacts = dedupeArtifactReferences(cmd.artifacts ?? []);
      const row = await this.write({
        id: cmd.id,
        conversationId: cmd.conversationId,
        ...(cmd.modes?.length ? { modes: cmd.modes } : {}),
        text: cmd.text,
        attachments: attachments.map(attachmentMetadata),
        ...(chats.length ? { chats } : {}),
        ...(artifacts.length ? { artifacts } : {}),
        selection: cmd.selection,
        ...(cmd.replyTo ? { replyTo: cmd.replyTo } : {}),
        state: "queued",
        revision: 1,
        updatedAt: Date.now(),
      });
      added?.(row);
      return row;
    }
    // The row's chat before anything else, before an answer for a row already sent or removed:
    // a row of another chat, or none, is never this chat's to send, change or remove.
    if (!old || old.conversationId !== cmd.conversationId)
      throw new SubjectRefusal("wrong_chat", "Questo messaggio non è in coda in questa chat.");
    if (cmd.method === "queue.send" && old.state === "sent") return old;
    // Deleting is the person's last word on a message: it holds whatever
    // revision the window had, and twice is once. Only one already on its
    // way to the provider cannot be taken back here.
    if (cmd.method === "queue.remove") {
      if (old.state === "removed" || old.state === "sent") return old;
      if (old.state === "sending")
        throw new SubjectRefusal("state", "This message is being sent and can no longer be deleted", old);
      return this.write({
        ...old,
        state: "removed",
        revision: old.revision + 1,
        updatedAt: Date.now(),
      });
    }
    // Its state, then its revision: a row removed, being sent or unconfirmed says so, whatever
    // revision the window had.
    if (
      old.state === "sending" ||
      old.state === "sent" ||
      old.state === "removed"
    )
      throw new SubjectRefusal("state", "Queued message is no longer editable", old);
    if (old.state === "uncertain") {
      if (cmd.method === "queue.edit")
        throw new SubjectRefusal("state", "Check unconfirmed delivery before editing this message", old);
      if (!cmd.retryUncertain)
        throw new SubjectRefusal(
          "state",
          "Delivery was not confirmed. Check the run before explicitly sending again.",
          old,
        );
    }
    if (old.revision !== cmd.revision)
      throw new SubjectRefusal("revision", "Queued message changed. Refresh before trying again.", old);
    if (cmd.method === "queue.edit") {
      // From a window of another Computer the row's artifacts stay as they are (see `command`).
      const artifacts = fromAfar ? (old.artifacts ?? []) : dedupeArtifactReferences(cmd.artifacts ?? []);
      if (!cmd.text && !cmd.attachments.length && !cmd.chats?.length && !artifacts.length)
        throw new Error("Add a message or attachment");
      const attachments = await this.hooks.attachments(cmd.attachments);
      const chats = this.hooks.chats(cmd.chats ?? [], old.conversationId);
      return this.write({
        ...old,
        ...(cmd.modes !== undefined ? { modes: cmd.modes } : {}),
        text: cmd.text,
        attachments: attachments.map(attachmentMetadata),
        chats: chats.length ? chats : undefined,
        artifacts: artifacts.length ? artifacts : undefined,
        selection: cmd.selection,
        revision: old.revision + 1,
        updatedAt: Date.now(),
        error: undefined,
      });
    }
    // The admission carries this transition's revision: a Stop names it (`run.cancel`, admission).
    const sending = await this.write({
      ...old,
      state: "sending",
      revision: old.revision + 1,
      sendingRevision: old.revision + 1,
      updatedAt: Date.now(),
      error: undefined,
    });
    try {
      const result = await this.hooks.dispatch(sending, cmd.mode, cmd.expectedRunId);
      return await this.write({
        ...sending,
        ...result,
        state: "sent",
        revision: sending.revision + 1,
        updatedAt: Date.now(),
      });
    } catch (error) {
      return this.write({
        ...sending,
        state: error instanceof SteerUnavailable ? "queued" : "uncertain",
        revision: sending.revision + 1,
        updatedAt: Date.now(),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
