import { createHash } from "node:crypto";
import type { ImportSourceId } from "@cadrega/contracts";
import type { RpcMessage } from "../../../providers/src/json-rpc";
import type { TurnEmitter } from "../../../providers/src/types";

/**
 * A source of chats to import (docs/import.md): how one app's threads are
 * read. The importer (journal, projects, the commands, the tool, the page)
 * knows nothing of a source's files; a second source (Claude Code's sessions,
 * another app's) is another implementation of this, and nothing else changes.
 */
export interface ImportSource {
  id: ImportSourceId;
  /** Every thread it has, cheaply: names, dates, folders, sizes, never content. */
  list(refresh?: boolean): Promise<SourceListing>;
  /** One thread's facts, read now; with `home`, the one of that home. */
  thread(id: string, home?: string): Promise<SourceThread | null>;
  /**
   * The thread's turns in order, read as a stream: a long thread is never in
   * memory whole. `after`: the source's turn id the chat already holds; only
   * the turns after it come.
   */
  turns(thread: SourceThread, options: { after?: string | null; cut: { chars: number }; report?: ReadReport }): AsyncGenerator<SourceTurn>;
  /**
   * Writes one turn's work as Cadrega rows, through the provider's own normalizer, one
   * frame at a time: `before` is told each frame before it goes in, and the frame's
   * images are kept before the next one, so that its rows' updates are its own events.
   */
  replay(thread: SourceThread, turn: SourceTurn, emitter: TurnEmitter, known: KnownLanes, before: (frame: { at: number; key: string; print?: string }) => void): Promise<void>;
  /** The provider an imported chat goes on with, natively when it can. */
  provider: "codex";
  /** How many records a listed thread has, when that is cheap to know: for the plan's estimate. */
  records?(id: string, home: string): Promise<number | undefined>;
}

export interface SourceListing {
  threads: SourceThread[];
  homes: { path: string; label: string; threads: number }[];
  /** Where homes were looked for, found or not. */
  searched: string[];
  readAt: number;
  readMs: number;
}

/** What a reading found, for the importer to say: rollbacks, older shapes, what it could not place. */
export interface ReadReport {
  /** Turns a rollback in the thread took away (the source's ids). */
  dropped: string[];
  /** The `after` the caller gave was among the turns (false: the thread changed under it). */
  afterFound: boolean;
  /** Turns rebuilt from an older rollout's shapes. */
  legacyTurns: number;
  /** Records of an agent's words that no turn could hold. */
  unplaced: number;
  /** Records of any kind the reader saw. */
  records: number;
  /** Records of a person's words, in any shape: a thread with some and no turn is in a shape not read. */
  words: number;
}

/** What makes a thread no chat of its own, or unreadable. */
export type SourceKind = "chat" | "subagent" | "review" | "empty" | "missing";

export interface SourceThread {
  id: string;
  title: string;
  folder: string | null;
  branch?: string;
  createdAt: number;
  updatedAt: number;
  bytes: number;
  /** Its size uncompressed, as near as the files tell (compressed ones count eight times). */
  rawBytes: number;
  origin: string;
  /** Cadrega made it (its originator says so): left out of «all». */
  ownOrigin: boolean;
  home: string;
  archived: boolean;
  kind: SourceKind;
  parentId?: string;
  /** The model it last used, when the source says it. */
  model?: string;
}

/** One turn of a thread, as the source recorded it. */
export interface SourceTurn {
  id: string;
  startedAt: number;
  endedAt: number;
  status: "completed" | "interrupted" | "failed";
  /**
   * Its end is in the thread (or, for an older rollout, the next turn began).
   * False: the turn may still be at work; the importer shows it and reads it again.
   */
  final: boolean;
  /** Rebuilt from an older rollout's shapes (`user_message`, `agent_message`, response items). */
  legacy?: boolean;
  model?: string;
  effort?: string;
  cwd?: string;
  /**
   * The person's messages in it, the first one opening the turn, the others steers. `key`
   * is the identity of the record it came from (its thread and ordinal, or its line): what
   * an import already wrote is known by it, never by a position in a list rebuilt each time;
   * `print`, a digest of that record's content, says whether it is still as it was written.
   */
  messages: { text: string; at: number; images: SourceImage[]; key: string; print?: string }[];
  /** What the agent did, as the provider's own frames, each with its time and its record's identity. */
  frames: { at: number; key: string; print?: string; message: RpcMessage }[];
  /** Characters of tool output left out, kept in the original. */
  cut: number;
  /** The turn was inherited from the thread this one was forked from. */
  inherited?: boolean;
}

export type SourceImage =
  | { kind: "data"; data: Buffer; name: string }
  | { kind: "file"; path: string };

/** Sub-agents' lanes seen in earlier turns of the same chat: a later turn's rows name the same agent. */
export type KnownLanes = Map<string, { agentId: string; name: string; activationId: string }>;

/**
 * Ids derived from where a row came from, so that importing the same thread
 * again, or going on after a stop, writes the same ids and the journal keeps
 * one copy (it refuses an id reused with other content).
 */
export function derived(...parts: string[]) {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex");
}
/** The same, shaped as a UUID, for the rows and events that are UUIDs elsewhere. */
export function derivedUuid(...parts: string[]) {
  const h = derived(...parts);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
