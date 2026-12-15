import type { ActivityKind } from "./activity";

/**
 * A message between Bots. The same record sits on both sides: the sender's
 * journal keeps an "out" notice, the recipient's the "in" input of its turn.
 */
export interface BotMessage {
  /** "in": this conversation received it; "out": this conversation sent it. */
  direction: "in" | "out";
  /** The other side: the sender for "in", every recipient for "out". */
  peers: string[];
  /** The message as its author wrote it. */
  text: string;
  /** The group chat it was written in, if any. */
  group?: string;
  /** In a group, the Bot who wrote it (the peer is then the group). */
  author?: string;
  /** Bot-to-bot hops since a person last spoke: the loop guard. */
  hop: number;
  /**
   * What it is between a chat and the chats it started (Orchestra): in the starter a started
   * chat's final answer or one of its notes; in the started chat its first task or a later
   * message. Absent for Bots, and in journals older than the cards (a text that begins
   * `Nota: ` is then a note).
   */
  kind?: BotMessageKind;
  /** The text is not the whole message: longer than a row holds (`boundMessageText`), or cut before. */
  cut?: true;
  /**
   * The row's own text is not the whole message either (an answer cut at its share of the
   * starter's message): what more there is, is in the chat that wrote it.
   */
  rest?: true;
  /** A send that joined the started chat's running turn instead of opening one. */
  joined?: true;
  /**
   * The id of the caller's own tool item (`orchestra_send`, `orchestra_note`…) this row tells,
   * when the core could name it with certainty: the timeline then draws the card alone.
   */
  call?: string;
}
export type BotMessageKind = "answer" | "note" | "task" | "message";

/** The most a row's `botMessage.text` holds, in characters and in bytes once JSON-encoded. */
export const MESSAGE_CHARS = 12_000;
export const MESSAGE_BYTES = 16_000;
/**
 * A message's text as a row keeps it: at most MESSAGE_CHARS characters and MESSAGE_BYTES bytes
 * as JSON writes it, cut at a character's boundary. A row's detail stays well under the
 * journal's 32,000 bytes even after status patches merge into it.
 */
export function boundMessageText(text: string): { text: string; cut?: true } {
  const points = Array.from(text);
  let bytes = 2;
  let end = 0;
  for (; end < points.length && end < MESSAGE_CHARS; end++) {
    const size = jsonBytes(points[end]!);
    if (bytes + size > MESSAGE_BYTES) break;
    bytes += size;
  }
  return end === points.length ? { text } : { text: points.slice(0, end).join(""), cut: true };
}
/** Bytes of one code point inside a JSON string: escapes, then UTF-8. */
function jsonBytes(point: string) {
  const code = point.codePointAt(0)!;
  if (point === '"' || point === "\\") return 2;
  if (code < 0x20) return point === "\n" || point === "\r" || point === "\t" || point === "\b" || point === "\f" ? 2 : 6;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  // A lone surrogate is written as \uXXXX.
  if (code >= 0xd800 && code <= 0xdfff) return 6;
  return code < 0x10000 ? 3 : 4;
}

/**
 * A group chat between Bots: a conversation of its own that runs no model.
 * Every message written in it reaches the other members as a Bot message.
 */
export interface BotGroup {
  /** Member Bots, creator first. */
  members: string[];
  createdBy: string;
  /** Messages the members may still write before the person speaks again. */
  budget: number;
}

/** Each member may write this many times in a group between two words of the person. */
export const GROUP_POSTS_PER_MEMBER = 2;

/** The last thing a Bot said, for its sidebar row. */
export interface BotPreview {
  text: string;
  /** When it was said: newer than `readAt` means unread. */
  at: number;
  /** In a group chat, the member who said it. */
  author?: string;
}

/** A reaction on a chat message: an emoji, and who put it there. */
export interface Reaction {
  emoji: string;
  /** "person", or the conversation id of the Bot that reacted. */
  by: string;
  at: number;
}
/** How many reactions one author may leave on one message. */
export const MAX_REACTIONS_EACH = 12;

/** The message an answer points to, as the chat shows it above the answer. */
export interface ReplyRef {
  itemId: string;
  /** Its words when the answer was written: the original may be out of the page. */
  text: string;
  /** "person", or the Bot or chat (conversation id) that wrote it. */
  author: string;
}

/** A Bot message waiting for its recipient's turn to end. */
export interface BotInboxEntry {
  id: string;
  /** The sender: a Bot, or the group when the person wrote there. */
  from: string;
  text: string;
  hop: number;
  group?: string;
  /** In a group, the Bot who wrote it; absent when the person did. */
  author?: string;
  /** The message it answers, when it answers one. */
  replyTo?: ReplyRef;
  at: number;
}

/** What a Bot is doing, for the avatar: one state and the last moment it lived. */
export type BotDoing =
  | "idle"
  | "reasoning"
  | "writing"
  | "tool"
  | "agents"
  | "approval";

export interface BotPulse {
  doing: BotDoing;
  /** The tool's activity while `doing` is "tool". */
  tool?: ActivityKind;
  /** A moment to react to once: a turn began, a message left or arrived, the turn ended. */
  event?: {
    type: "started" | "received" | "sent" | "ended";
    at: number;
    status?: "completed" | "failed" | "interrupted";
  };
  at: number;
}

/** Hops a chain of Bot messages may take before the next one needs a person. */
export const MAX_BOT_HOPS = 12;
