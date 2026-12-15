import { z } from "zod";
import { CHAT_ID, COMPUTER_ID, chatRefText } from "./projects";

/**
 * Delivery 4, A CHAT OF THE OTHER MAC AS A REFERENCE (t4-disegno.md part C, t4-decisioni.md §6; the
 * shell's contract t4-guscio-disegno.md §6). A chat attached to a message is a pointer: its agent may
 * read it, live, whatever Settings say about other chats. A reference to a chat of ANOTHER Computer
 * names that Computer by its pin (its stable public key) and by the name it had here when attached;
 * the name is a label, the pin decides. A reference without a Computer is a chat of the Computer
 * that holds the message (an older message on the mini means a chat of the mini).
 *
 * It stays the same object from the draft's attachment to the sent message, through the queue, an
 * edit and a restore. Duplicates, removal, the limit of eight and «not this same chat» compare the
 * Computer AND the id (`sameChatReference`): the same id on two Computers is two chats.
 *
 * Commands keep the older form for a chat of their own Computer (a bare id) and take the
 * structured one for a chat of another Computer (`attachedChatSchema`). First cut: attached only on
 * a composer of a chat of THIS Mac; the door (helper-table.ts) still refuses a command with `chats`
 * from a page of another Computer.
 */

/** The most chats one message attaches. */
export const MAX_CHAT_ATTACHMENTS = 8;
/** A Computer's name as this Mac's pairing calls it (computers.ts NAME_MAX, in code points: at most two units each). */
const COMPUTER_NAME = 128;
const TITLE = 4096;

/**
 * The Computer a referenced chat is on: its pin, and its name here when attached; nothing else. The
 * core that holds the message admits it only for a Computer paired on its Mac (engine.ts), so
 * «another Computer» never names this one.
 */
export const chatComputerSchema = z.strictObject({ pin: z.string().regex(COMPUTER_ID), name: z.string().max(COMPUTER_NAME) });
export type ChatComputer = z.infer<typeof chatComputerSchema>;

/**
 * A chat's id in a reference: a bare one keeps the older bound (a chat of the message's own
 * Computer, as commands always carried it); one of another Computer takes any id its catalog offers
 * (projects.ts `CHAT_ID`, up to 128).
 */
const LOCAL_ID = z.string().max(64);
const REMOTE_ID = z.string().regex(CHAT_ID);
/** A reference as a draft, a queued message and a sent message keep it. */
export const chatReferenceSchema = z.object({
  id: z.string().max(128),
  title: z.string().max(TITLE),
  /** Delivery 4: a chat of another Computer. Absent: a chat of the Computer that holds the message. */
  computer: chatComputerSchema.optional(),
});

/**
 * A chat attached in a command: a bare id (a chat of the core's own Computer, the older form), or
 * a chat of another Computer with its Computer and its title (the core cannot look either up).
 */
export const remoteAttachedChatSchema = z.strictObject({
  id: REMOTE_ID,
  title: z.string().max(TITLE),
  computer: chatComputerSchema,
});
export const attachedChatSchema = z.union([LOCAL_ID, remoteAttachedChatSchema]);
export type AttachedChat = z.infer<typeof attachedChatSchema>;
export const attachedChatsSchema = z.array(attachedChatSchema).max(MAX_CHAT_ATTACHMENTS);

/** Two references are one chat when their Computer (by pin; none = the message's own) and their id are. */
export function sameChatReference(a: { id: string; computer?: { pin: string } }, b: { id: string; computer?: { pin: string } }): boolean {
  return a.id === b.id && (a.computer?.pin ?? null) === (b.computer?.pin ?? null);
}

/** A reference's identity, as duplicates and a replay compare it: `<pin>/chat/<id>` for a chat of another Computer, the bare id for one of its own. */
export function chatReferenceKey(ref: AttachedChat | { id: string; computer?: { pin: string } }): string {
  if (typeof ref === "string") return ref;
  return ref.computer ? `${ref.computer.pin}/chat/${ref.id}` : ref.id;
}
/**
 * The identities a command's chats come to once kept (the core's `chatReferences`): each once, a
 * chat's own id never (it attaches no copy of itself), in order. A replay of a queued message is the
 * same message when these are.
 */
export function attachedChatKeys(chats: readonly AttachedChat[], self: string): string[] {
  const out: string[] = [];
  for (const chat of chats) {
    if (chat === self) continue;
    const key = chatReferenceKey(chat);
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/** A reference as a command carries it: a bare id for a chat of the message's own Computer. */
export function attachedChatOf(ref: { id: string; title: string; computer?: ChatComputer }): AttachedChat {
  return ref.computer ? { id: ref.id, title: ref.title, computer: { pin: ref.computer.pin, name: ref.computer.name } } : ref.id;
}

/**
 * The token an agent passes to `cadrega-history --chat` for an attached chat of another Computer:
 * the chat's canonical text with its Computer (`<pin>/chat/<id>`, projects.ts `chatRefText`), the
 * form the window already names it by. A bare id stays a chat of the agent's own Computer.
 */
export function remoteChatToken(ref: { id: string; computer: { pin: string } }): string | null {
  return chatRefText({ computerId: ref.computer.pin, chatId: ref.id });
}
/** The longest token: a pin, `/chat/`, an id of another Computer (`CHAT_ID`). */
export const REMOTE_CHAT_TOKEN_MAX = 43 + "/chat/".length + 128;
