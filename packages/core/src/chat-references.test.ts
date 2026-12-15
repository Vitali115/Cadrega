import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import type { Conversation, QueuedMessage } from "@cadrega/contracts";
import { TurnEmitter, type Adapter } from "../../providers/src/types";

/**
 * Delivery 4, part B: a reference to a chat of another Computer through the queue (its replay, its
 * edit), and where it may come from (this Mac's own pages, a Computer paired here).
 */
const MINI = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";
const BOOK = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123-_x";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function setup(paired: string[] | null = [MINI]) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-chat-refs-"));
  const db = new Database(join(root, "test.sqlite"));
  const storage = new Proxy({} as AsyncPersistence, {
    get: (_, method) => (typeof (db as any)[method] === "function" ? async (...args: any[]) => (db as any)[method](...args) : undefined),
  });
  const engine = new Engine(storage, { codex: answers }, { defaultCwd: root, maxRuns: 6, history: () => ({ instruction: "", env: {}, revoke() {} }), ...(paired ? { peer: { computers: async () => paired.map((pin) => ({ pin, name: pin === MINI ? "Mac mini" : "MacBook" })) } } : {}) });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const chat = (await engine.request({ method: "conversation.create", title: "Qui", cwd: root, provider: "codex" })) as Conversation;
  return { engine, chat, db };
}
/** A provider that answers at once. */
const answers: Adapter = async (c) => {
  const emitter = new TurnEmitter(c);
  emitter.session(c.session?.nativeId ?? `native-${c.conversationId}`);
  emitter.nativeTurn({ turnId: c.turnId }, { kind: "codex-turn", id: c.turnId });
  emitter.start("answer", "assistant", "Answer", "ok");
  emitter.complete("answer");
};
const onMini = (id: string, title = "Sul mini") => ({ id, title, computer: { pin: MINI, name: "Mac mini" } });
const add = (engine: Engine, conversationId: string, id: string, chats: unknown[], actor: "local" | "remote" = "local") =>
  engine.request({ method: "queue.add", id, conversationId, text: "leggi", chats, selection: { provider: "codex" } }, undefined, undefined, undefined, "user", actor) as Promise<QueuedMessage>;
const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: Error & { code?: string }) => ({ message: e.message, code: e.code }));

it("a queued message with a chat of another Computer, sent twice, is one row; the Computer changed is another message", async () => {
  const { engine, chat } = await setup([MINI, BOOK]);
  const id = "4f9c1a52-0c1e-4d6b-9b9a-5e8b9c1d2e3f";
  // The same id as this chat's own: a chat of the mini, never «this same chat».
  const first = await add(engine, chat.id, id, [onMini(chat.id)]);
  expect(first.chats).toEqual([onMini(chat.id)]);
  // The second Return (the answer lost): the same row, whatever the title says now.
  const again = await add(engine, chat.id, id, [onMini(chat.id, "Rinominata")]);
  expect(again.id).toBe(first.id);
  expect(again.revision).toBe(first.revision);
  // The same id on another Computer: another message under the same identity, refused.
  const moved = await failure(add(engine, chat.id, id, [{ ...onMini(chat.id), computer: { pin: BOOK, name: "MacBook" } }]));
  expect(moved?.code).toBe("conflict");
  // Or no Computer at all (this same chat): refused too.
  expect((await failure(add(engine, chat.id, id, [chat.id])))?.code).toBe("conflict");
});

it("duplicates compare Computer and id: the same id here and on two Computers is three references", async () => {
  const { engine, chat } = await setup([MINI, BOOK]);
  const other = (await engine.request({ method: "conversation.create", title: "Altra", cwd: tmpdir(), provider: "codex" })) as Conversation;
  const row = await add(engine, chat.id, "0b7c2f3e-1d4a-4c5b-8e6f-7a8b9c0d1e2f", [
    other.id,
    onMini(other.id),
    { ...onMini(other.id), computer: { pin: BOOK, name: "MacBook" } },
    onMini(other.id, "doppione"),
    other.id,
  ]);
  expect(row.chats?.map((c) => `${c.computer?.pin ?? "here"}/${c.id}`)).toEqual([`here/${other.id}`, `${MINI}/${other.id}`, `${BOOK}/${other.id}`]);
});

it("a reference to another Computer comes only from this Mac's pages and names only a Computer paired here", async () => {
  const { engine, chat } = await setup([MINI]);
  // From the remote actor (any window of another Computer, the «Apri» one included): refused.
  expect((await failure(add(engine, chat.id, "7d1e2f3a-4b5c-4d6e-8f70-819203a4b5c6", [onMini("c1")], "remote")))?.message).toMatch(/Da un altro Computer/);
  // A Computer not paired here (this Mac's own pin is never one of them): refused, said by name.
  expect((await failure(add(engine, chat.id, "7d1e2f3a-4b5c-4d6e-8f70-819203a4b5c7", [{ ...onMini("c1"), computer: { pin: BOOK, name: "MacBook" } }])))?.message).toMatch(/«MacBook» non è un Computer abbinato/);
  // A Computer with a field more: not a reference of the contract.
  expect(await failure(add(engine, chat.id, "7d1e2f3a-4b5c-4d6e-8f70-819203a4b5c8", [{ ...onMini("c1"), computer: { pin: MINI, name: "Mac mini", host: "mini.local" } }]))).toBeDefined();
  // run.start the same way, before anything runs.
  expect((await failure(engine.request({ method: "run.start", conversationId: chat.id, text: "x", chats: [onMini("c1")] }, undefined, undefined, undefined, "user", "remote")))?.message).toMatch(/Da un altro Computer/);
  // The older form from afar is served as before (the door refuses `chats` from a page of another Computer already).
  const other = (await engine.request({ method: "conversation.create", title: "Altra", cwd: tmpdir(), provider: "codex" })) as Conversation;
  expect((await add(engine, chat.id, "7d1e2f3a-4b5c-4d6e-8f70-819203a4b5c9", [other.id], "remote")).chats).toEqual([{ id: other.id, title: "Altra" }]);
});

it("with no pairing known, no chat of another Computer can be attached", async () => {
  const { engine, chat } = await setup(null);
  expect((await failure(add(engine, chat.id, "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b", [onMini("c1")])))?.message).toMatch(/non è un Computer abbinato/);
});

it("a queued message sent as the next turn keeps its chat of another Computer: never a chat here with the same id", async () => {
  const { engine, chat, db } = await setup([MINI]);
  // A chat of this Computer whose id the mini's chat also has.
  const local = (await engine.request({ method: "conversation.create", title: "Qui, stesso id", cwd: tmpdir(), provider: "codex" })) as Conversation;
  const queued = await add(engine, chat.id, "2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d", [onMini(local.id, "Sul mini, stesso id")]);
  await engine.request({ method: "queue.send", conversationId: chat.id, id: queued.id, revision: queued.revision, mode: "next_turn" });
  await engine.runs.get(chat.id)?.done;
  await engine.flush();
  expect(db.attachedChats(chat.id)).toEqual([]);
  expect(db.attachedRemoteChats(chat.id)).toEqual([onMini(local.id, "Sul mini, stesso id")]);
  // An edit in the queue keeps it too.
  const again = await add(engine, chat.id, "3b4c5d6e-7f8a-4b9c-8d1e-2f3a4b5c6d7e", [local.id]);
  const edited = (await engine.request({ method: "queue.edit", conversationId: chat.id, id: again.id, revision: again.revision, text: "leggi", chats: [onMini(local.id), local.id], selection: { provider: "codex" } })) as QueuedMessage;
  expect(edited.chats?.map((c) => `${c.computer?.pin ?? "here"}/${c.id}`)).toEqual([`${MINI}/${local.id}`, `here/${local.id}`]);
});
