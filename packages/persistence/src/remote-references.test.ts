import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Database } from "./database";
import type { Conversation, ForkOperation, ItemKind, Session, Turn } from "@cadrega/contracts";

/**
 * Delivery 4: a reference to a chat of ANOTHER Computer on a sent message (chat-references.ts). It
 * is read there and never here: its id, equal to a chat of this Computer or not, widens nothing of
 * this Computer's history reach (`attachedChats`), and it is listed apart (`attachedRemoteChats`),
 * once by its Computer and id, as far as a fork still shows the message.
 */
const databases: Database[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.close()));
const chat = (id: string, extra: Partial<Conversation> = {}): Conversation => ({
  id, cwd: "/work/" + id, title: "Chat " + id, provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1, ...extra,
});
function open(...ids: string[]) {
  const db = new Database(":memory:");
  databases.push(db);
  db.append(ids.map((id) => ({ type: "conversation" as const, conversation: chat(id) })));
  return db;
}
type Row = { id: string; kind: ItemKind; text: string; scope?: string; createdAt?: number; chats?: { id: string; title: string; computer?: { pin: string; name: string } }[] };
/** A finished turn with these records, its native point confirmed. */
function turn(db: Database, cid: string, id: string, rows: Row[]) {
  const session: Session = db.session(cid, "codex", "/w") ?? {
    bindingId: cid + "-binding", conversationId: cid, provider: "codex", providerInstanceId: "codex:default", workspace: "/w",
    generation: 1, nativeId: cid + "-native", model: null, runtimeSignature: "test", lastTurnEndSeq: 0, legacy: false,
  };
  const context = { turnId: id, runId: id, sessionBindingId: session.bindingId, sessionGeneration: 1 };
  const t: Omit<Turn, "startSeq" | "endSeq"> = {
    id, conversationId: cid, runId: id, selection: { provider: "codex", providerInstanceId: "codex:default", model: "gpt", effort: "", fast: false },
    effectiveModel: null, workspace: "/w", providerInstanceId: "codex:default", sessionBindingId: null, sessionGeneration: null,
    status: "running", startedAt: 1, endedAt: null, native: {}, checkpoint: null, legacy: false,
  };
  db.append([
    { type: "turn.started", conversationId: cid, turn: t },
    { type: "session.bound", conversationId: cid, session, context },
    { type: "turn.native", conversationId: cid, turnId: id, native: { sessionId: session.nativeId }, checkpoint: { kind: "codex-turn", id: id + "-point" }, context },
    ...rows.flatMap((row) => [
      {
        type: "item.start" as const,
        context,
        item: {
          id: row.id, conversationId: cid, runId: id, turnId: id, provider: "codex" as const, kind: row.kind, status: "running" as const, title: row.kind, text: row.text,
          ...(row.scope ? { agent: { id: row.scope } } : {}),
          ...(row.createdAt ? { createdAt: row.createdAt } : {}),
          ...(row.chats ? { chats: row.chats } : {}),
        },
      },
      { type: "item.complete" as const, conversationId: cid, itemId: row.id, status: "completed" as const, context },
    ]),
    { type: "turn.completed", conversationId: cid, turnId: id, status: "completed", endedAt: 2, context },
  ]);
}
function fork(db: Database, cid: string, turnId: string, share = true) {
  const point = db.forkPoint(cid, turnId, "current"),
    id = randomUUID();
  const op: ForkOperation = {
    id, sourceConversationId: cid, sourceTurnId: turnId, cutoff: point.turn.endSeq!, mode: "current", checkpoint: point.checkpoint, branch: null,
    worktree: "/w", phase: "preparing", seeds: point.seeds, updatedAt: 3, conversation: { ...chat(id + "-child"), title: `Chat ${cid} (fork) (fork) (fork)`, forkOperationId: id },
  };
  db.append([{ type: "fork.updated", conversationId: op.conversation.id, operation: op }]);
  return db.forkHistory(op, Infinity, share).conversation.id;
}

const MINI = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";
const BOOK = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123-_x";

it("a chat of another Computer, even with the id of a chat here, never widens this Computer's reach", () => {
  const db = open("a", "b");
  turn(db, "a", "T1", [{ id: "m1", kind: "user", text: "leggi", chats: [{ id: "b", title: "Sul mini", computer: { pin: MINI, name: "Mac mini" } }] }]);
  expect(db.attachedChats("a")).toEqual([]);
  expect(db.attachedRemoteChats("a")).toEqual([{ id: "b", title: "Sul mini", computer: { pin: MINI, name: "Mac mini" } }]);
  // The same id on two Computers, and a chat of this one: three references, each in its place.
  turn(db, "a", "T2", [
    { id: "m2", kind: "user", text: "e questi", chats: [{ id: "b", title: "Qui" }, { id: "b", title: "Sul MacBook", computer: { pin: BOOK, name: "MacBook" } }, { id: "b", title: "Sul mini, di nuovo", computer: { pin: MINI, name: "Mac mini" } }] },
  ]);
  expect(db.attachedChats("a")).toEqual(["b"]);
  expect(db.attachedRemoteChats("a").map((c) => `${c.computer!.pin}/${c.id}`).sort()).toEqual([`${BOOK}/b`, `${MINI}/b`].sort());
  // A chat that attached nothing of another Computer has none.
  expect(db.attachedRemoteChats("b")).toEqual([]);
  // A fork before the message does not carry it; one after does.
  expect(db.attachedRemoteChats(fork(db, "a", "T1")).map((c) => c.computer!.pin)).toEqual([MINI]);
  db.rebuild();
  expect(db.attachedChats("a")).toEqual(["b"]);
});
