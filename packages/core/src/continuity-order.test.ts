// Wire 4, «letta» on a chat's own stream (the one its timeline reads): a chat's record that counts an
// outcome (`outcome` one more) is never published before what it counts, and is written in the same
// transaction (the same batch) as the event it counts: a turn's end, a Bot's words. Synthetic data.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, Event, Push, SavedEvent } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../providers/src/types";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const root = process.cwd();
const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;

async function core(adapter: Adapter, bots = false) {
  const db = new Database(":memory:");
  const batches: Event[][] = [];
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => {
    if (m === "append") batches.push(a[0] as Event[]);
    return (db[m] as (...x: unknown[]) => unknown).apply(db, a);
  }])) as AsyncPersistence;
  const folder = bots ? await mkdtemp(join(tmpdir(), "p5-order-")) : root;
  if (bots) cleanup.push(() => rm(folder, { recursive: true, force: true }));
  // A Bot runs with its folder and the Bots' tools (bot-messages.test.ts's fake, its smallest form).
  const botsOptions = bots
    ? { botsRoot: join(folder, "bots"), botsMcp: { issue: (owner: { conversationId: string }) => ({ access: { url: "http://127.0.0.1:1/mcp", token: owner.conversationId }, revoke() {} }), bind() {} } }
    : {};
  const engine = new Engine(storage, { codex: adapter }, { defaultCwd: folder, history: () => ({ instruction: "", env: {}, revoke() {} }), ...botsOptions } as never);
  await engine.init();
  const pushes: Push[] = [];
  engine.listeners.add((push) => pushes.push(push));
  cleanup.push(async () => { await engine.close().catch(() => {}); db.close(); });
  return { engine, db, pushes, batches };
}
const update = (e: Engine, c: Conversation) => (e as unknown as { update(c: Conversation): void }).update(c);
const chatOf = (event: SavedEvent) => (event.type === "conversation" ? event.conversation.id : event.type === "item.start" ? event.item.conversationId : (event as { conversationId?: string }).conversationId);

/**
 * The chat's stream as a timeline reads it (server.ts keeps the order of each push): every record
 * that raises `outcome` comes right after the event it counts, in the same push.
 */
function countsFollowTheirContent(pushes: Push[], chat: string) {
  let outcome = 0, raises = 0;
  for (const push of pushes) {
    if (push.type !== "events") continue;
    const mine = push.events.filter((event) => chatOf(event) === chat);
    mine.forEach((event, i) => {
      if (event.type !== "conversation" || (event.conversation.outcome ?? 0) <= outcome) return;
      outcome = event.conversation.outcome!;
      raises++;
      const before = mine[i - 1];
      const counted =
        before?.type === "turn.completed" ||
        (before?.type === "item.complete" && before.status === "completed") ||
        (before?.type === "item.start" && before.item.kind === "assistant" && before.item.status === "completed");
      expect(counted, `outcome ${outcome} after ${before?.type ?? "nothing in its push"}`).toBe(true);
    });
  }
  return raises;
}

it("a Bot's words: each count follows what it counts on the chat's stream, in the same push", async () => {
  const { engine, pushes } = await core(async (ctx) => {
    const out = new TurnEmitter(ctx);
    out.start("one", "assistant", "Bot", "");
    out.delta("one", "Prima risposta.");
    out.complete("one");
    out.start("two", "assistant", "Bot", "Seconda risposta.");
    out.complete("two");
  }, true);
  const chat = (await engine.request({ method: "bot.create", profile: { name: "Ada" }, selection: { provider: "codex" } })) as Conversation;
  await engine.flush();
  const at = pushes.length;
  await engine.request({ method: "run.start", conversationId: chat.id, text: "ciao" });
  await engine.runs.get(chat.id)?.done;
  await engine.flush();
  // Two words that changed the preview; a Bot's successful end counts nothing.
  expect(engine.conversations.get(chat.id)!.preview?.text).toBe("Seconda risposta.");
  expect(countsFollowTheirContent(pushes.slice(at), chat.id)).toBe(2);
  expect(engine.conversations.get(chat.id)).toMatchObject({ outcome: 2, seen: 0 });
});

it("a turn's end of an ordinary chat: its count follows turn.completed, in the same push", async () => {
  const { engine, pushes } = await core(async (ctx) => {
    const out = new TurnEmitter(ctx);
    out.start("a", "assistant", "Answer", "ok");
    out.complete("a");
  });
  const chat = (await engine.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  for (let i = 0; i < 2; i++) {
    await engine.request({ method: "run.start", conversationId: chat.id, text: "go" });
    await engine.runs.get(chat.id)?.done;
    await engine.flush();
  }
  expect(countsFollowTheirContent(pushes, chat.id)).toBe(2);
});

it("the flush never cuts inside a group: one that does not fit starts the next batch whole, one past the bounds goes alone", async () => {
  const { engine, batches } = await core(async () => {});
  const busy = (await engine.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  const other = (await engine.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  await engine.flush();
  batches.length = 0;
  const group = engine as unknown as { openGroup(): void; closeGroup(): void };
  const touch = (c: Conversation, title: string) => update(engine, { ...engine.conversations.get(c.id)!, title });
  // 200 records of one chat, then a group of 100 of another: 300 would pass the 256 of a batch.
  for (let i = 0; i < 200; i++) touch(busy, `b${i}`);
  group.openGroup();
  for (let i = 0; i < 100; i++) touch(other, `g${i}`);
  group.closeGroup();
  // A group of 300 by itself, past the bound of a batch.
  group.openGroup();
  for (let i = 0; i < 300; i++) touch(other, `h${i}`);
  group.closeGroup();
  await engine.flush();
  const titles = batches.map((batch) => batch.map((e) => (e as { conversation: Conversation }).conversation.title));
  expect(titles.map((t) => t.length)).toEqual([200, 100, 300]);
  expect(titles[1]![0]).toBe("g0");
  expect(titles[2]![0]).toBe("h0");
  expect(titles[2]!.at(-1)).toBe("h299");
});

describe("a Bot's chat counts its words and the ends that are not a success", () => {
  async function bot(adapter: Adapter) {
    const made = await core(adapter, true);
    const chat = (await made.engine.request({ method: "bot.create", profile: { name: "Ada" }, selection: { provider: "codex" } })) as Conversation;
    const turn = async () => {
      await made.engine.request({ method: "run.start", conversationId: chat.id, text: "ciao" }).catch(() => undefined);
      await made.engine.runs.get(chat.id)?.done;
      await made.engine.flush();
    };
    const pair = () => ({ outcome: made.engine.conversations.get(chat.id)!.outcome ?? 0, seen: made.engine.conversations.get(chat.id)!.seen ?? 0 });
    return { ...made, chat, turn, pair };
  }

  it("a silent completed turn stays N/N", async () => {
    const { turn, pair } = await bot(async () => {});
    const before = pair();
    await turn();
    await turn();
    expect(pair()).toEqual(before);
  });

  it("words read while the turn runs, then a successful end: still N/N", async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const said = { done: false };
    const { engine, chat, pair } = await bot(async (ctx) => {
      const out = new TurnEmitter(ctx);
      out.start("w", "assistant", "Bot", "Eccomi.");
      out.complete("w");
      said.done = true;
      await finished;
    });
    cleanup.push(async () => finish());
    await engine.request({ method: "run.start", conversationId: chat.id, text: "ciao" });
    await vi.waitFor(() => expect(said.done && pair().outcome).toBe(1));
    await engine.request({ method: "conversation.read", conversationId: chat.id, through: pair().outcome });
    expect(pair()).toEqual({ outcome: 1, seen: 1 });
    finish();
    await engine.runs.get(chat.id)?.done;
    await engine.flush();
    expect(pair()).toEqual({ outcome: 1, seen: 1 });
  });

  it("a failed silent end, and a stopped one, count one each", async () => {
    let mode: "fail" | "hold" = "fail";
    const { engine, chat, turn, pair } = await bot(async (ctx) => {
      if (mode === "fail") throw new Error("synthetic failure");
      await new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => resolve(), { once: true }));
    });
    await turn();
    expect(pair()).toEqual({ outcome: 1, seen: 0 });
    mode = "hold";
    const { runId } = (await engine.request({ method: "run.start", conversationId: chat.id, text: "ancora" })) as { runId: string };
    await engine.request({ method: "run.cancel", conversationId: chat.id, target: { kind: "run", runId } });
    await engine.runs.get(chat.id)?.done;
    await engine.flush();
    expect(pair()).toEqual({ outcome: 2, seen: 0 });
  });
});
