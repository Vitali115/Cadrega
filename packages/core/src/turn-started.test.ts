// The sidebar's live times (28 Nov 2026): when a chat's last turn began (`Conversation.turnStartedAt`,
// what In corso counts from) and since when an approval waits (`Approval.createdAt`, what Richiede
// input counts from). Both are the journal's or the core's own dates, published, never written on
// the chat's record; a restart reads the same. Synthetic adapters only.
import { afterEach, expect, it, vi } from "vitest";
import { askedChats, catalogRow, type Approval, type Conversation } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import type { Adapter } from "../../providers/src/types";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const root = process.cwd();
const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}

async function start(db: Database, adapter: Adapter) {
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const engine = new Engine(storage, { codex: adapter }, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await engine.init();
  cleanup.push(async () => { await engine.close().catch(() => {}); });
  const pushed: Conversation[] = [];
  engine.listeners.add((push) => { if (push.type === "events") for (const e of push.events) if (e.type === "conversation") pushed.push(e.conversation); });
  const drawn = async (id: string) => ((await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] }).conversations.find((c) => c.id === id)!;
  const approvals = async () => ((await engine.request({ method: "bootstrap" })) as { approvals: Approval[] }).approvals;
  return { engine, pushed, drawn, approvals };
}

it("a turn's start is published from the journal: held through a permission, kept once it ends, the same after a restart, never stored", async () => {
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const asked = gate(), answered = gate(), release = gate();
  let decision: unknown;
  const adapter: Adapter = async (ctx) => {
    const pending = ctx.approve({ title: "Bash", detail: "cargo test" });
    asked.open();
    decision = await pending;
    answered.open();
    await release.wait;
  };
  const { engine, pushed, drawn, approvals } = await start(db, adapter);
  const chat = (await engine.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  // A chat without a turn has no start to count from.
  expect(await drawn(chat.id)).not.toHaveProperty("turnStartedAt");
  const before = Date.now();
  await engine.request({ method: "run.start", conversationId: chat.id, text: "go" });
  await asked.wait;
  await engine.flush();
  const turn = db.turns(chat.id).at(-1)!;
  expect(turn.startedAt).toBeGreaterThanOrEqual(before);
  // The record that says the run is at work says when it began, pushed and at a bootstrap alike.
  const running = pushed.filter((c) => c.id === chat.id && c.runId);
  expect(running.length).toBeGreaterThan(0);
  expect(running.every((c) => c.turnStartedAt === turn.startedAt)).toBe(true);
  expect((await drawn(chat.id)).turnStartedAt).toBe(turn.startedAt);
  // The permission says since when it waits, and the chat's summary says it is leave it asks.
  const [open] = await approvals();
  expect(open!.createdAt).toBeGreaterThanOrEqual(turn.startedAt);
  expect(askedChats(await approvals()).get(chat.id)).toEqual({ since: open!.createdAt, permission: true });
  // Answered, the turn goes on: the count does not start again.
  await engine.request({ method: "approval.resolve", conversationId: chat.id, runId: open!.runId, id: open!.id, allow: true });
  await answered.wait;
  expect(decision).toMatchObject({ allow: true });
  await engine.flush();
  expect((await drawn(chat.id)).turnStartedAt).toBe(turn.startedAt);
  expect(await approvals()).toEqual([]);
  release.open();
  await vi.waitFor(() => expect(engine.runs.has(chat.id)).toBe(false));
  await engine.flush();
  // Ended, it stays the last turn's start (In corso no longer shows it; a chat whose started chats
  // still work counts from it).
  const ended = await drawn(chat.id);
  expect([ended.runId, ended.turnStartedAt]).toEqual([null, turn.startedAt]);
  // The catalog another Computer reads says the same.
  const source = engine.catalogSource();
  expect(source.turnStartedAt!(chat.id)).toBe(turn.startedAt);
  expect(catalogRow(engine.conversations.get(chat.id)!, { waiting: false, archived: false, pinned: false, hidden: false, turnStartedAt: source.turnStartedAt!(chat.id) })?.turnStartedAt).toBe(turn.startedAt);
  // Published, never stored: the journal's record and the record held here have none.
  expect(db.conversation(chat.id)).not.toHaveProperty("turnStartedAt");
  expect(engine.conversations.get(chat.id)).not.toHaveProperty("turnStartedAt");
  await engine.close();
  // A core started again reads it from the journal.
  const again = await start(db, adapter);
  expect((await again.drawn(chat.id)).turnStartedAt).toBe(turn.startedAt);
});

it("a new turn counts from its own start", async () => {
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const { engine, drawn } = await start(db, async () => {});
  const chat = (await engine.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  for (const text of ["one", "two"]) {
    await engine.request({ method: "run.start", conversationId: chat.id, text });
    await vi.waitFor(() => expect(engine.runs.has(chat.id)).toBe(false));
    await engine.flush();
  }
  const turns = db.turns(chat.id);
  expect(turns).toHaveLength(2);
  expect((await drawn(chat.id)).turnStartedAt).toBe(turns[1]!.startedAt);
});
