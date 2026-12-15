// Wire 4, «letta» (the stage 3 design, «Letta su entrambi i Mac»): the pair `outcome`/`seen` on the
// chat, counted in the transaction that makes each end durable, read with the formula, published
// from the committed projection, and the one-time migration. Synthetic data only.
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { Conversation, Event } from "@cadrega/contracts";
import { Engine } from "./engine";
import { CatalogHub } from "./catalog-stream";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../providers/src/types";

const fixture = JSON.parse(readFileSync(new URL("../../contracts/src/fixtures/continuity.json", import.meta.url), "utf8")) as {
  cases: Array<{ name: string; before?: { outcome: number; seen: number }; request: Record<string, unknown>; answer?: unknown }>;
};

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const root = process.cwd();
const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;

async function core(db: Database) {
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const say: Adapter = async (ctx) => {
    const out = new TurnEmitter(ctx);
    out.start("a", "assistant", "Synthetic", "ok");
    out.complete("a");
  };
  const engine = new Engine(storage, { codex: say }, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await engine.init();
  cleanup.push(async () => { await engine.close().catch(() => {}); });
  return engine;
}
const turn = async (e: Engine, id: string) => {
  await e.request({ method: "run.start", conversationId: id, text: "go" });
  await e.runs.get(id)?.done;
  await e.flush();
};
const catalogRows = (e: Engine) => {
  const rows: Array<{ id: string; outcome?: number; seen?: number }> = [];
  const detach = new CatalogHub(e.catalogSource()).attach({ backlog: 0, send(text) { rows.push(...(JSON.parse(text).rows ?? [])); }, beat() {}, end() {}, destroy() {} });
  detach();
  return rows;
};

it("every read case of the fixture, through the core: the formula, answered once written", async () => {
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const e = await core(db);
  for (const c of fixture.cases.filter((c) => c.before)) {
    const chat = (await e.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
    for (let i = 0; i < c.before!.outcome; i++) await turn(e, chat.id);
    if (c.before!.seen) await e.request({ method: "conversation.read", conversationId: chat.id, through: c.before!.seen });
    expect(e.conversations.get(chat.id), c.name).toMatchObject(c.before!);
    const answer = await e.request({ ...c.request, conversationId: chat.id });
    expect(answer, c.name).toEqual(c.answer);
    // What it answered is what the journal holds.
    expect(db.conversation(chat.id), c.name).toMatchObject(c.answer as object);
  }
});

it("a reading of a chat that does not exist, or with neither or both forms, is refused", async () => {
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const e = await core(db);
  const chat = (await e.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  await expect(e.request({ method: "conversation.read", conversationId: "missing", through: 1 })).rejects.toThrow();
  for (const c of fixture.cases.filter((c) => c.name.startsWith("read.") && !c.before))
    await expect(e.request({ ...c.request, conversationId: chat.id }), c.name).rejects.toThrow();
});

it("one outcome per end, also two in one millisecond, none for a turn the quit closes; the pair is committed with the end", async () => {
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const e = await core(db);
  const chat = (await e.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  await turn(e, chat.id);
  await turn(e, chat.id);
  expect(db.conversation(chat.id)).toMatchObject({ outcome: 2, seen: 0 });
  // The end and its count are one write: the same batch carries `turn.completed` and the chat.
  const journal = db.journal(chat.id, 0, 1000);
  const ends = journal.filter((ev) => ev.type === "turn.completed").map((ev) => ev.seq);
  for (const seq of ends) {
    const next = journal.find((ev) => ev.seq > seq && ev.type === "conversation") as (Event & { conversation: Conversation }) | undefined;
    expect(next?.conversation.outcome).toBeGreaterThan(0);
  }
});

it("a Bot's message is one outcome by its identity: the same words at the same moment from two Bots are two; a person's post is none; a copy cannot move the pair", async () => {
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const e = await core(db);
  const engine = e as unknown as { update(c: Conversation): void; publish(id: string, post: { author?: string; text: string; hop: number }): Promise<unknown> };
  const group = (await e.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  // Only the group's journal and record: delivering to members is left out (no members).
  engine.update({ ...e.conversations.get(group.id)!, group: { createdBy: "botA", members: [], budget: 9 } } as Conversation);
  await engine.publish(group.id, { author: "botA", text: "Sì", hop: 1 });
  await engine.publish(group.id, { author: "botB", text: "Sì", hop: 1 });
  await engine.publish(group.id, { text: "Io", hop: 0 });
  await e.flush();
  expect(db.turns(group.id)).toHaveLength(3);
  expect(db.conversation(group.id)).toMatchObject({ outcome: 2, seen: 0 });
  // A copy spread from an older record cannot move the pair back.
  const stale = { ...e.conversations.get(group.id)!, outcome: 0, seen: 0, title: "stale copy" };
  engine.update(stale);
  expect(e.conversations.get(group.id)).toMatchObject({ outcome: 2, seen: 0 });
  await e.flush();
});

function legacy(id: string, extra: Partial<Conversation>): Conversation {
  return { id, title: id, cwd: root, provider: "codex", model: "", state: "completed", runId: null, updatedAt: 1, createdAt: 1, ...extra };
}

it("the one-time migration: no chat lit by the upgrade, the stored records untouched; a second start and a rebuild read the same", async () => {
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const chats = {
    none: legacy("none", { readAt: 50 }),
    unread: legacy("unread", { turnEndedAt: 100, readAt: 50 }),
    never: legacy("never", { turnEndedAt: 100 }),
    read: legacy("read", { turnEndedAt: 100, readAt: 150 }),
    bot: legacy("bot", { turnEndedAt: 100, readAt: 150, bot: { name: "B", label: "B" } as Conversation["bot"], preview: { text: "Ciao", at: 200 } }),
  };
  db.append(Object.values(chats).map((conversation) => ({ type: "conversation", conversation }) as Event));
  const stored = () => Object.fromEntries(Object.keys(chats).map((id) => [id, JSON.stringify(db.conversation(id))]));
  const before = stored();
  const expected = { none: [0, 0], unread: [1, 0], never: [1, 0], read: [1, 1], bot: [1, 0] };
  const pairs = async () => {
    const e = await core(db);
    const boot = (await e.request({ method: "bootstrap" })) as { conversations: Conversation[] };
    const fromBoot = Object.fromEntries(boot.conversations.map((c) => [c.id, [c.outcome, c.seen]]));
    const fromCatalog = Object.fromEntries(catalogRows(e).map((r) => [r.id, [r.outcome, r.seen]]));
    await e.close();
    return { fromBoot, fromCatalog };
  };
  const first = await pairs();
  expect(first.fromBoot).toEqual(expected);
  expect(first.fromCatalog).toEqual(expected);
  // Nothing written by the upgrade: the records as they were.
  expect(stored()).toEqual(before);
  expect(await pairs()).toEqual(first);
  db.rebuild();
  expect(stored()).toEqual(before);
  expect(await pairs()).toEqual(first);
  // From its first change on, a record carries its pair, migrated first.
  const e = await core(db);
  expect(await e.request({ method: "conversation.read", conversationId: "unread", through: 1 })).toEqual({ outcome: 1, seen: 1 });
  expect(db.conversation("unread")).toMatchObject({ outcome: 1, seen: 1 });
});

it("the recovery counts each turn it closes once, after the migration; a second start and a rebuild count nothing more", () => {
  const db = new Database(":memory:");
  try {
    const turnId = randomUUID(), runId = randomUUID();
    const c = legacy("cut", { turnEndedAt: 100, readAt: 150, state: "running", runId });
    db.append([
      { type: "conversation", conversation: c },
      { type: "turn.started", conversationId: "cut", turn: { id: turnId, conversationId: "cut", runId, selection: { provider: "codex", model: "", effort: "", fast: false }, effectiveModel: null, workspace: root, providerInstanceId: "codex:default", sessionBindingId: null, sessionGeneration: null, status: "running", startedAt: 200, endedAt: null, native: {}, checkpoint: null, legacy: false } } as unknown as Event,
    ]);
    db.recover();
    // Read 1/1 before the upgrade, then one end closed here: 2/1, unread.
    expect(db.conversation("cut")).toMatchObject({ state: "interrupted", outcome: 2, seen: 1 });
    db.recover();
    expect(db.conversation("cut")).toMatchObject({ outcome: 2, seen: 1 });
    db.rebuild();
    expect(db.conversation("cut")).toMatchObject({ outcome: 2, seen: 1 });
    // A chat the recovery finds with nothing to close keeps the installed record.
    const idle = legacy("idle", { turnEndedAt: 100, readAt: 150, runId: "stale" });
    db.append([{ type: "conversation", conversation: idle }]);
    db.recover();
    expect(db.conversation("idle")?.outcome).toBeUndefined();
  } finally {
    db.close();
  }
});

it("a timeline page carries its chat's committed pair, of the page's own snapshot: an end waiting for its commit is in neither", async () => {
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  let hold: { open: () => void; wait: Promise<void> } | undefined;
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => {
    if (m === "append" && hold && (a[0] as Event[]).some((ev) => ev.type === "turn.completed")) await hold.wait;
    return (db[m] as (...x: unknown[]) => unknown).apply(db, a);
  }])) as AsyncPersistence;
  const say: Adapter = async (ctx) => { const out = new TurnEmitter(ctx); out.start("a", "assistant", "Answer", "ok"); out.complete("a"); };
  const e = new Engine(storage, { codex: say }, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await e.init();
  cleanup.push(async () => { hold?.open(); await e.close().catch(() => {}); });
  const chat = (await e.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  const page = () => e.request({ method: "timeline.page", conversationId: chat.id }) as Promise<{ items: Array<{ kind: string }>; turns?: Array<{ status: string }>; state: { outcome: number; seen: number } }>;
  expect((await page()).state).toEqual({ outcome: 0, seen: 0 });
  await turn(e, chat.id);
  const first = await page();
  expect(first.state).toEqual({ outcome: 1, seen: 0 });
  expect(first.turns?.map((t) => t.status)).toEqual(["completed"]);
  // The second end waits for its commit: a page read meanwhile counts neither its end nor its pair.
  let open!: () => void;
  hold = { open: () => open(), wait: new Promise<void>((resolve) => { open = resolve; }) };
  await e.request({ method: "run.start", conversationId: chat.id, text: "again" });
  await vi.waitFor(() => expect(e.conversations.get(chat.id)!.outcome).toBe(2));
  const during = page();
  await new Promise((resolve) => setTimeout(resolve, 50));
  hold.open();
  const held = await during;
  // Read in the storage's order: either before the end's group (1 and one end) or after it (2 and two).
  const ended = held.turns?.filter((t) => t.status === "completed").length ?? 0;
  expect(held.state.outcome).toBe(ended);
  await e.runs.get(chat.id)?.done;
  await e.flush();
  expect((await page()).state).toEqual({ outcome: 2, seen: 0 });
});
