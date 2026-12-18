import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import {
  botInstructions,
  botProfileSchema,
  type Conversation,
} from "@cadrega/contracts";
import {
  TurnEmitter,
  type Adapter,
  type ProviderContext,
} from "../../providers/src/types";
import { shownStopTarget } from "@cadrega/contracts";


const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function setup(adapter?: Adapter) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-bots-test-"));
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    [
      "append",
      "list",
      "inventoryPage",
      "conversation",
      "page",
      "session",
      "history",
      "turns",
      "questions",
      "outbox",
      "executions",
    ].map((method) => [
      method,
      async (...args: any[]) => (db as any)[method](...args),
    ]),
  ) as AsyncPersistence;
  const options = {
    botsRoot: join(root, "bots"),
    defaultCwd: root,
    maxRuns: 6,
    history: () => ({ instruction: "SCOPED_HISTORY", env: {}, revoke() {} }),
  };
  const engine = new Engine(
    storage,
    { codex: adapter, claude: adapter, grok: adapter, meta: adapter },
    options,
  );
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, engine, db, storage, options };
}
const create = (e: Engine, name = "Assistente") =>
  e.request({
    method: "bot.create",
    profile: { name, description: "Rispondi in italiano" },
    selection: { provider: "codex" },
  }) as Promise<Conversation>;
async function send(e: Engine, id: string) {
  await e.request({ method: "run.start", conversationId: id, text: "Ciao" });
  await e.runs.get(id)?.done;
  await e.flush();
}
it("creates independent persistent non-project directories, without changing ordinary chat permissions", async () => {
  const { engine, root, db, storage, options } = await setup();
  const a = await create(engine),
    b = await create(engine);
  expect(a.cwd).toBe(join(root, "bots", a.id));
  expect(b.cwd).not.toBe(a.cwd);
  expect((await stat(a.cwd)).isDirectory()).toBe(true);
  await expect(stat(join(a.cwd, ".git"))).rejects.toThrow();
  expect(a.permissions).toEqual({ codex: "fullAccess", claude: "fullAccess", grok: "fullAccess", meta: "fullAccess", antigravity: "fullAccess", opencode: "fullAccess", mistral: "fullAccess" });
  await engine.request({
    method: "bot.update",
    conversationId: a.id,
    patch: { name: "Ricerca", shape: "cloud", color: "magenta", display: "full" },
  });
  expect(db.list().find((c) => c.id === a.id)?.bot).toMatchObject({
    name: "Ricerca",
    shape: "cloud",
    color: "magenta",
    display: "full",
  });
  await engine.close();
  const restarted = new Engine(storage, {}, options);
  await restarted.init();
  expect(restarted.conversations.get(a.id)?.cwd).toBe(a.cwd);
  expect(restarted.conversations.get(a.id)?.bot?.name).toBe("Ricerca");
  await restarted.close();
});
it("creates, edits and restores provider and cylinder avatars after restart", async () => {
  const { engine, db, storage, options } = await setup();
  const shapes = ["claude-code", "codex", "cylinder"] as const;
  const saved: { id: string; shape: string }[] = [];
  for (let i = 0; i < shapes.length; i++) {
    const created = await engine.request({ method: "bot.create", profile: { name: shapes[i], shape: shapes[i] }, selection: { provider: "codex" } }) as Conversation;
    expect(created.bot?.shape).toBe(shapes[i]);
    const shape = shapes[(i + 1) % shapes.length];
    await engine.request({ method: "bot.update", conversationId: created.id, patch: { shape } });
    expect(db.list().find((c) => c.id === created.id)?.bot?.shape).toBe(shape);
    saved.push({ id: created.id, shape });
  }
  await engine.close();
  const restarted = new Engine(storage, {}, options);
  await restarted.init();
  try {
    for (const { id, shape } of saved) expect(restarted.conversations.get(id)?.bot?.shape).toBe(shape);
  } finally {
    await restarted.close();
  }
});

it("uses the current system profile with independent Claude/Codex sessions, and removes blank instructions on resume", async () => {
  const received: ProviderContext[] = [];
  const { engine, root } = await setup(async (context) => {
    received.push(context);
    const e = new TurnEmitter(context);
    e.session(`native-${context.provider}`);
    e.start("answer", "assistant", "Answer", "Ciao");
    e.complete("answer");
  });
  const c = await create(engine);
  await send(engine, c.id);
  await engine.request({
    method: "bot.update",
    conversationId: c.id,
    patch: { name: "Secondo", label: "Ricerca" },
    selection: { provider: "claude" },
  });
  await send(engine, c.id);
  await engine.request({
    method: "bot.update",
    conversationId: c.id,
    patch: { name: " ", label: "", description: "" },
    selection: { provider: "codex" },
  });
  await send(engine, c.id);
  expect(received.map((c) => c.provider)).toEqual(["codex", "claude", "codex"]);
  expect(received.map((c) => c.session?.nativeId ?? null)).toEqual([
    null,
    null,
    "native-codex",
  ]);
  expect(received[0]!.instruction).toContain("Name: Assistente");
  expect(received[1]!.instruction).toContain("Name: Secondo\nLabel: Ricerca");
  expect(received[2]!.instruction).not.toContain("Bot profile");
  expect(
    received.every((x) => x.cwd === c.cwd && x.permissionMode === "fullAccess"),
  ).toBe(true);
  const ordinary = (await engine.request({
    method: "conversation.create",
    provider: "codex",
    cwd: root,
  })) as Conversation;
  await send(engine, ordinary.id);
  expect(received.at(-1)!.permissionMode).toBe("ask");
  expect(received.at(-1)!.instruction).not.toContain("Bot profile");
});
it("applies profile edits on the next turn without losing them at the active turn boundary", async () => {
  let release!: () => void;
  const wait = new Promise<void>((r) => {
    release = r;
  });
  let active!: ProviderContext;
  const { engine } = await setup(async (c) => {
    active = c;
    await wait;
  });
  const c = await create(engine);
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "Go",
  });
  // Another provider only at rest (docs/settings.md › «Modello della chat», 17 November 2026):
  // refused while the turn runs, and nothing of that command written.
  await expect(engine.request({
    method: "bot.update",
    conversationId: c.id,
    patch: { name: "Altro nome" },
    selection: { provider: "claude", model: "new-model" },
  })).rejects.toThrow("sta lavorando");
  // A profile edit and another model of the same provider: taken during the turn.
  await engine.request({
    method: "bot.update",
    conversationId: c.id,
    patch: { name: "Nuovo nome" },
    selection: { provider: "codex", model: "new-model" },
  });
  release();
  await engine.runs.get(c.id)?.done;
  await engine.flush();
  expect(active.instruction).toContain("Name: Assistente");
  expect(engine.conversations.get(c.id)).toMatchObject({
    title: "Nuovo nome",
    provider: "codex",
    model: "new-model",
    bot: { name: "Nuovo nome" },
    state: "completed",
  });
});
it("rejects invalid profiles and unsupported Bot providers", async () => {
  const { engine } = await setup();
  const c = await create(engine);
  await expect(
    engine.request({
      method: "bot.update",
      conversationId: c.id,
      patch: { shape: "../path" },
    }),
  ).rejects.toThrow();
  await expect(
    engine.request({ method: "bot.create", selection: { provider: "demo" } }),
  ).rejects.toThrow();
  await expect(
    engine.request({
      method: "conversation.configure",
      conversationId: c.id,
      provider: "demo",
    }),
  ).rejects.toThrow("Bots support");
  await expect(
    engine.request({
      method: "run.start",
      conversationId: c.id,
      text: "Go",
      selection: { provider: "demo" },
    }),
  ).rejects.toThrow("Bots support");
  expect(
    botInstructions(
      botProfileSchema.parse({ name: "", description: " ", label: "\n" }),
    ),
  ).toBe("");
});

it("soft-deletes and restores a Bot without losing its chat, workspace or native binding", async () => {
  const { engine, db } = await setup(async (context) => {
    const e = new TurnEmitter(context);
    e.session("bot-session");
    e.start("answer", "assistant", "Answer", "Preserved answer");
    e.complete("answer");
  });
  const c = await create(engine);
  await send(engine, c.id);
  const before = db.page(c.id).items;
  await engine.request({ method: "bot.delete", conversationId: c.id });
  expect(db.list().find((x) => x.id === c.id)?.botDeletedAt).toBeGreaterThan(0);
  await expect(
    engine.request({ method: "run.start", conversationId: c.id, text: "Go" }),
  ).rejects.toThrow("not found");
  expect((await stat(c.cwd)).isDirectory()).toBe(true);
  const restored = (await engine.request({
    method: "bot.restore",
    conversationId: c.id,
  })) as Conversation;
  expect(restored.botDeletedAt).toBeUndefined();
  expect(db.page(c.id).items).toEqual(before);
  expect(restored.cwd).toBe(c.cwd);
  expect(db.session(c.id, "codex", c.cwd)?.nativeId).toBe("bot-session");
  db.rebuild();
  expect(db.list().find((x) => x.id === c.id)?.botDeletedAt).toBeUndefined();
  expect(db.page(c.id).items).toEqual(before);
});

it("requires stopping an active Bot before deleting it", async () => {
  const { engine } = await setup(async (c) => {
    await new Promise<void>((resolve) =>
      c.signal.addEventListener("abort", () => resolve(), { once: true }),
    );
  });
  const c = await create(engine);
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "Go",
  });
  await expect(
    engine.request({ method: "bot.delete", conversationId: c.id }),
  ).rejects.toThrow("Stop the Bot");
  await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! });
  await engine.runs.get(c.id)?.done;
  await engine.request({ method: "bot.delete", conversationId: c.id });
});

it.each(["grok", "meta"] as const)("switches a Bot through %s and back with independent durable native sessions", async (target) => {
  const received: ProviderContext[] = [];
  const { engine, db } = await setup(async c => {
    received.push(c);
    const emitter = new TurnEmitter(c);
    emitter.session(c.session?.nativeId ?? `native-${c.provider}`);
    emitter.start("answer", "assistant", "Answer", c.provider);
    emitter.complete("answer");
  });
  const c = await create(engine);
  for (const provider of [target, "claude", "codex", target] as const) {
    await engine.request({ method: "bot.update", conversationId: c.id, selection: { provider }, patch: {} });
    await send(engine, c.id);
  }
  expect(received.map(c => c.session?.nativeId ?? null)).toEqual([null,null,null,`native-${target}`]);
  expect(received.every(c => c.permissionMode === "fullAccess" && c.bot && c.instruction.includes("SCOPED_HISTORY"))).toBe(true);
  expect(received[0]!.instruction).toContain(target === "meta" ? "request_user_input" : "ask_user_question");
  expect(db.list().find(x => x.id === c.id)?.provider).toBe(target);
});
