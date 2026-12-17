import type { DiffStats } from "./diff-stats";
import type { Attachment, Item } from "./index";
import type { Questionnaire } from "./questions";
import type { BotMessage, Reaction, ReplyRef } from "./bot-messages";
import type { RoutineRef } from "./routines";
import type { TurnFailure } from "./failure";
import type { VisualRef } from "./visual";
import type { StartedChat } from "./orchestra";
import type { ArtifactReference } from "./artifact-references";

export type ActivityKind =
  | "command"
  | "file.read"
  | "file.change"
  | "search"
  | "web"
  | "mcp"
  | "tool"
  | "agent"
  | "plan"
  | "goal"
  | "compaction"
  | "image"
  | "approval"
  | "notice"
  | "unknown";
export interface Activity {
  kind: ActivityKind;
  nativeType?: string;
  scope?: "turn";
  planActionable?: boolean;
  goalStatus?: string;
  tool?: string;
  server?: string;
  command?: string;
  cwd?: string;
  files?: {
    path: string;
    operation?: string;
    destination?: string;
    /** Provider operation counts; null means unavailable (e.g. binary). */
    diff?: DiffStats | null;
  }[];
  queries?: string[];
  urls?: string[];
  exitCode?: number;
  durationMs?: number;
  /** An agent: the tokens it has used so far, when the provider says. */
  tokens?: number;
  elapsedMs?: number;
  agentStatus?:
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "stopped"
    | "unobserved";
  /**
   * "session": the row ended with its turn while the provider session still runs the agent.
   * "fork": a fork inherited the agent while it ran; its outcome stays with the source chat.
   */
  resolution?: "provider" | "tool" | "run-boundary" | "session" | "fork";
  taskId?: string;
  taskType?: string;
  agentId?: string;
  activationId?: string;
  /** Observed model reported by the provider for this agent activation (e.g. Claude subagent message.model). */
  model?: string;
  /** Model requested in the agent tool call, when specified. */
  requestedModel?: string;
  /** Effort requested or reported for this agent activation, when known. */
  effort?: string;
  background?: boolean;
  /** Nesting depth reported by the provider: 1 for a top-level spawn. */
  depth?: number;
  /** An explicit stop of this activation: the command's state, apart from the outcome the provider reports. */
  control?: {
    stop: "requested" | "accepted" | "failed";
    at: number;
    error?: string;
  };
  /** An operation between agents, kept as the provider named it: who sent it and to whom. */
  collaboration?: {
    operation: string;
    senderThreadId?: string;
    receiverThreadIds?: string[];
  };
  requestId?: string;
  decision?: "pending" | "allowed" | "denied" | "interrupted";
  /** An agent row that stands for a whole chat the agent started (docs/orchestra.md). */
  chat?: StartedChat;
}
/**
 * An image of the chat, served like an attachment by its id. Who brought it
 * (the person or the agent) and what the agent did with it are separate: an
 * attachment the agent reads stays the person's, with the same id.
 */
export interface MediaRef extends Attachment {
  /** An explicit Markdown image in an answer. Its bytes are served only by attachment id. */
  src?: string;
  width?: number;
  height?: number;
  origin: "user" | "agent";
  /** Read: an image that already existed. Created: one a tool made, as a
   * screenshot. Generated: one an image model made. */
  action: "read" | "created" | "generated";
}
/**
 * One image of a chat, once however many times it was used: the person's
 * attachments and what agents read, made or generated, oldest first. `seen`
 * marks an attachment of the person that an agent then read.
 */
export interface ChatMedia extends Attachment {
  width?: number;
  height?: number;
  origin: "user" | "agent";
  action: "attached" | MediaRef["action"];
  seen?: boolean;
  /** The message or activity of its first use, to find it in the chat. */
  itemId: string;
  runId: string;
  createdAt?: number;
}
/** Images kept on one activity; the output counts any beyond them. */
export const MAX_ITEM_MEDIA = 32;
export interface AgentLane {
  id: string;
  activationId?: string;
  name?: string;
  parentAgentId?: string;
  nativeThreadId?: string;
}
/** A chat attached to a message: its agent may read it, whatever Settings say about other chats. */
export interface ChatReference {
  id: string;
  title: string;
  /** Delivery 4: a chat of another Computer (chat-references.ts). Absent: a chat of the Computer that holds the message. */
  computer?: { pin: string; name: string };
}
export interface ItemDetail {
  call?: import("./voice-calls").VoiceCallCard;
  /** The chats the person attached to this message. */
  chats?: ChatReference[];
  /** Artefatti v3: the artifacts the person attached to this message, as sent (artifact-references.ts). */
  artifacts?: ArtifactReference[];
  /** Native assistant phase when supplied by the provider. */
  responsePhase?: "commentary" | "final";
  /** Answered by a later message. The provider keeps working without an approval. */
  asyncQuestions?: { title: string; options?: string[] }[];
  /** When the item began, from its journal event. */
  createdAt?: number;
  /** A message to or from another Bot. */
  botMessage?: BotMessage;
  /** Written by a routine of this chat: its run's opening, its creation or a change (routines.ts). */
  routine?: RoutineRef;
  /** Said aloud in a realtime voice session: the transcript of the speech. */
  voice?: boolean;
  /** A spoken request delegated to the Bot during this call. */
  voiceCallId?: string;
  /** When a spoken sentence ended: the timeline places it there, as Codex does. */
  saidAt?: number;
  /** Emoji left on this message by the person and by Bots. */
  reactions?: Reaction[];
  /** The message this one answers. */
  replyTo?: ReplyRef;
  questionnaire?: Questionnaire;
  /** A notice that reports why the turn failed: the provider's classified error. */
  failure?: TurnFailure;
  activity?: Activity;
  /** The images this activity returned, kept as the chat's own files, in order. */
  media?: MediaRef[];
  /** A page canvas_show put in the chat: set once, when the tool ends. */
  visual?: VisualRef;
  agent?: AgentLane;
  parentItemId?: string;
  userInput?: {
    queueId: string;
    delivery:
      | "provider"
      | "input_channel"
      | "new_turn"
      | "pending"
      | "unconfirmed"
      | "not_sent"
      /** Taken back before the provider read it: it never reached the model. */
      | "withdrawn";
    /**
     * The provider holds it in its own queue and will say when it takes it:
     * until then it can be withdrawn or sent at once (stopping the current step).
     */
    awaiting?: boolean;
    /** When the provider took it into the conversation: the model has it. */
    seenAt?: number;
  };
}
export type PartKind =
  | "text"
  | "reasoning"
  | "input"
  | "output"
  | "progress"
  | "diff"
  | "plan"
  | "error"
  | "summary"
  | "metadata";
export interface PartDescriptor {
  id: string;
  kind: PartKind;
  format: "text" | "json" | "diff";
  label?: string;
}
export interface ItemPart extends PartDescriptor {
  text: string;
  /** Unicode code points, as in the history CLI and SQLite substr. */
  length: number;
  revision: number;
  order: number;
  seq: number;
}
export type PartEvent = {
  type: "item.part";
  conversationId: string;
  itemId: string;
  part: PartDescriptor;
  operation: "append" | "replace";
  baseRevision: number;
  revision: number;
  text: string;
};
/** What leaves the core: never a path on disk. */
export const attachmentMetadata = ({ id, name, size, type }: Attachment): Attachment => ({
  id,
  name,
  size,
  type,
});

export const VISIBLE_TEXT_LIMIT = 32_768;
export const MAX_ITEM_LENGTH = 8_000_000;
export const MAX_PARTS = 64;
export const codePointLength = (text: string) => Array.from(text).length;
export function textTail(text: string, count: number): string {
  if (text.length <= count) return text;
  return Array.from(text).slice(-count).join("");
}
/** One total text budget per item; never one full budget for every tool part. */
export function boundParts(parts: ItemPart[], budget: number): ItemPart[] {
  if (!parts.length) return parts;
  const share = Math.floor(budget / parts.length);
  return parts.map((part) => ({ ...part, text: textTail(part.text, share) }));
}
export function withParts(item: Item, parts: ItemPart[]): Item {
  const body = parts.filter(
    (p) => p.kind === "text" || p.kind === "reasoning" || p.kind === "output",
  );
  return {
    ...item,
    parts,
    text: body.map((p) => p.text).join("\n\n"),
    length:
      body.reduce((sum, p) => sum + p.length, 0) +
      Math.max(0, body.length - 1) * 2,
  };
}
/**
 * Claude Code names its tasks by kind: "b" and eight characters for a shell,
 * "a" for a subagent. A task reported without its type is read by its id.
 */
export const CLAUDE_SHELL_TASK_ID = /^b[0-9a-z]{8}$/;
