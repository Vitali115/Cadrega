/**
 * A chat keeps its own model (docs/settings.md › «Modello della chat»). 16 November
 * 2026: a chat on Fable ran on Opus after a restart. Fable was the Claude catalog's
 * «default» row, so picking it saved the model as "default", and when Claude Code's
 * default became Opus the same chat showed Opus and ran on it. These tests run the
 * real engine on a throwaway database, with a fake adapter and a fake catalog.
 */
import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { modelMatches, modelSwapWords, movingModel, orchestraSettingsSchema, voiceSettingsSchema, type Conversation, type ForkOperation, type Item, type ModelCatalog } from "@cadrega/contracts";
import { mergeClaudeModels } from "../../providers/src/catalog";
import { TurnEmitter, type ProviderContext } from "../../providers/src/types";
import { WorkspaceService } from "../../workspace/src/service";
import { account, accounts, cleanup, children, idle, model, open, page, say, setup, STORAGE, until, type Fake } from "./orchestra.harness";
import { shownStopTarget } from "@cadrega/contracts";


/** Claude Code's model list as its SDK reports it, merged as the app merges it. */
const sdk = (rows: { value: string; resolvedModel: string; name: string }[]): ModelCatalog => ({
  errors: {},
  models: mergeClaudeModels(rows.map((r) => ({
    value: r.value,
    resolvedModel: r.resolvedModel,
    displayName: r.value === "default" ? "Default (recommended)" : r.name,
    description: `${r.name} · for the test`,
    supportedEffortLevels: ["high", "xhigh"],
  }))),
});
/** While Fable is Claude Code's default. */
const fableDefault = () =>
  sdk([
    { value: "default", resolvedModel: "claude-fable-5-2", name: "Fable 5.2" },
    { value: "opus", resolvedModel: "claude-opus-5-5", name: "Opus 5.5" },
  ]);
/** After the default moved to Opus: a restart, an update, the plan, a limit. */
const opusDefault = () =>
  sdk([
    { value: "default", resolvedModel: "claude-opus-5-5", name: "Opus 5.5" },
    { value: "fable", resolvedModel: "claude-fable-5-2", name: "Fable 5.2" },
  ]);
/** Fable no longer offered to this account. */
const opusOnly = () => sdk([{ value: "default", resolvedModel: "claude-opus-5-5", name: "Opus 5.5" }]);

type Ran = { model: string; text: string };

/** The engine on a database that outlives it: `restart` closes it and opens another on the same file. */
async function app(extra: (root: string) => Record<string, unknown> = () => ({})) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-modello-"));
  const state = {
    catalog: fableDefault(),
    /** What the provider says it ran on; nothing, as the diagnostic provider. */
    reports: undefined as string | undefined,
    ran: [] as Ran[],
    /** A turn that waits for this to resolve. */
    hold: undefined as Promise<void> | undefined,
    /** A turn that fails before its provider says what it runs on. */
    fail: undefined as string | undefined,
    /** What a turn does with Orchestra's tools, before it answers. */
    act: undefined as ((c: ProviderContext, o: Fake) => Promise<void>) | undefined,
  };
  const adapter = async (c: ProviderContext, o: Fake) => {
    state.ran.push({ model: c.model, text: c.text });
    if (state.fail) throw new Error(state.fail);
    await state.act?.(c, o);
    const e = new TurnEmitter(c);
    e.session(c.session?.nativeId ?? `native-${c.conversationId}`, state.reports);
    if (state.hold) await Promise.race([state.hold, new Promise((_, reject) => c.signal.addEventListener("abort", () => reject(new Error("stopped"))))]);
    e.start("a", "assistant", "Answer", "ok");
    e.complete("a");
  };
  const start = () =>
    open(root, adapter, orchestraSettingsSchema.parse({ enabled: true }), { catalog: async () => state.catalog, ...extra(root) });
  let opened = await start();
  const close = async () => {
    await opened.engine.close();
    opened.db.close();
  };
  cleanup.push(async () => {
    await close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  const engine = () => opened.engine;
  const chat = (id: string) => engine().conversations.get(id)!;
  const idle = (id: string) =>
    until(async () => {
      await engine().flush();
      return !engine().runs.has(id);
    }, "the turn to end");
  const send = async (id: string, text: string, more: Record<string, unknown> = {}) => {
    await engine().request({ method: "run.start", conversationId: id, text, ...more });
    await idle(id);
  };
  const items = async (id: string) =>
    ((await engine().request({ method: "timeline.page", conversationId: id })) as { items: Item[] }).items;
  return {
    root,
    state,
    engine,
    chat,
    send,
    idle,
    items,
    restart: async () => {
      await close();
      opened = await start();
    },
    create: async (model: string) => {
      const c = (await engine().request({ method: "conversation.create", title: "Chat", cwd: root, provider: "claude" })) as Conversation;
      await engine().request({ method: "conversation.configure", conversationId: c.id, provider: "claude", model, effort: "high", fast: false });
      return c.id;
    },
  };
}
const notices = (items: Item[]) => items.filter((i) => i.kind === "notice").map((i) => `${i.title}: ${i.text}`);

it("the path: the picker's Fable is Claude Code's «default» row, and «default» later reads as Opus", () => {
  const fable = fableDefault().models.find((m) => m.label === "Fable 5.2")!;
  // What the composer sent and the chat kept, before this fix (selectionFor uses `model`).
  expect(fable.model).toBe("default");
  const kept = { provider: "claude" as const, model: fable.model };
  // The same chat after the default moved: its button read Opus, and Claude Code ran Opus.
  expect(opusDefault().models.find((m) => modelMatches(m, kept))?.label).toBe("Opus 5.5");
});

it("saves the provider's «default» as the model it is: a restart keeps Fable when the default becomes Opus", async () => {
  const a = await app();
  // The picker sends the row's model: "default", while Fable is the default.
  const id = await a.create("default");
  expect(a.chat(id).model).toBe("claude-fable-5-2");
  await a.send(id, "first");
  a.state.catalog = opusDefault();
  await a.restart();
  expect(a.chat(id).model).toBe("claude-fable-5-2");
  await a.send(id, "after the restart");
  expect(a.state.ran.map((r) => r.model)).toEqual(["claude-fable-5-2", "claude-fable-5-2"]);
  expect(notices(await a.items(id))).toEqual([]);
});

it("runs an existing chat on its own model, whatever selection a message carries; the person's pick is configure", async () => {
  const a = await app();
  const id = await a.create("claude-fable-5-2");
  await a.send(id, "first");
  // What a composer showed, a queued message, a page's prompt: not a choice.
  const opus = { provider: "claude", model: "claude-opus-5-5", effort: "high", fast: false };
  await a.send(id, "stale", { selection: opus });
  expect(a.state.ran.at(-1)!.model).toBe("claude-fable-5-2");
  expect(a.chat(id).model).toBe("claude-fable-5-2");
  // The person's pick: its own command, then the message.
  await a.engine().request({ method: "conversation.configure", conversationId: id, ...opus });
  await a.send(id, "picked");
  expect(a.state.ran.at(-1)!.model).toBe("claude-opus-5-5");
  expect(a.chat(id).model).toBe("claude-opus-5-5");
  expect(notices(await a.items(id))).toEqual(["Modello: Fable 5.2 → Opus 5.5"]);
  // A new chat takes the composer's model with its first message.
  const fresh = (await a.engine().request({ method: "conversation.create", title: "Nuova", cwd: a.chat(id).cwd, provider: "claude" })) as Conversation;
  await a.send(fresh.id, "hello", { selection: { ...opus, model: "default" } });
  expect(a.state.ran.at(-1)!.model).toBe("claude-fable-5-2");
  expect(a.chat(fresh.id).model).toBe("claude-fable-5-2");
});

/** A chat as it was saved before this fix: "default", whatever its turns ran on. */
async function legacy(a: Awaited<ReturnType<typeof app>>, id: string) {
  const engine = a.engine() as any;
  const c = { ...a.chat(id), model: "default" };
  engine.conversations.set(id, c);
  engine.emit({ type: "conversation", conversation: c });
  await a.engine().flush();
}

it("pins a moving value at the first model the provider reports, and a chat saved on «default» to what it ran on", async () => {
  const a = await app();
  // While the catalog cannot be read, "default" is kept as asked, to pin.
  a.state.catalog = { errors: { claude: "unreadable" }, models: [] };
  const id = await a.create("default");
  expect(a.chat(id).model).toBe("default");
  a.state.reports = "claude-fable-5-2";
  await a.send(id, "first");
  expect(a.state.ran.at(-1)!.model).toBe("default");
  expect(a.chat(id).model).toBe("claude-fable-5-2");

  // The same chat as it was saved before this fix: the restart finds the default moved,
  // and the chat goes on with Fable, said once.
  await legacy(a, id);
  a.state.catalog = opusDefault();
  a.state.reports = undefined;
  await a.restart();
  await a.send(id, "after the restart");
  expect(a.state.ran.at(-1)!.model).toBe("claude-fable-5-2");
  expect(a.chat(id).model).toBe("claude-fable-5-2");
  expect(notices(await a.items(id))).toEqual(["Modello: Claude predefinito → Fable 5.2"]);
});

it("keeps a chat on «default» right when its last turn failed before the provider reported a model", async () => {
  // A new chat, the catalog unreadable: its first turn fails before any report.
  const a = await app();
  a.state.catalog = { errors: { claude: "unreadable" }, models: [] };
  const id = await a.create("default");
  a.state.fail = "Claude did not start";
  await a.send(id, "first");
  expect(a.chat(id).model).toBe("default");
  expect(notices(await a.items(id)).filter((n) => n.startsWith("Modello"))).toEqual([]);
  // The catalog is back after a restart: the next turn pins the default it names, once.
  a.state.fail = undefined;
  a.state.catalog = fableDefault();
  await a.restart();
  await a.send(id, "second");
  expect(a.state.ran.at(-1)!.model).toBe("claude-fable-5-2");
  a.state.catalog = opusDefault();
  await a.send(id, "third");
  expect(a.state.ran.at(-1)!.model).toBe("claude-fable-5-2");

  // A chat saved before this fix: a turn reported Fable, the last one asked "default" and
  // was cut before any report (here by a quit). The restart looks past it.
  const b = await app();
  b.state.catalog = { errors: { claude: "unreadable" }, models: [] };
  const old = await b.create("default");
  b.state.reports = "claude-fable-5-2";
  await b.send(old, "first");
  await legacy(b, old);
  const engine = b.engine() as any, turnId = randomUUID(), runId = randomUUID();
  engine.emit({ type: "turn.started", conversationId: old, context: { turnId, runId }, turn: {
    id: turnId, conversationId: old, runId, selection: { provider: "claude", model: "default", effort: "high", fast: false },
    permissionMode: "auto", effectiveModel: null, workspace: b.chat(old).cwd, providerInstanceId: "claude:default",
    sessionBindingId: null, sessionGeneration: null, status: "running", startedAt: Date.now(), endedAt: null,
    native: {}, checkpoint: null, legacy: false,
  } });
  await b.engine().flush();
  b.state.reports = undefined;
  b.state.catalog = opusDefault();
  await b.restart();
  await b.send(old, "after the restart");
  expect(b.state.ran.at(-1)!.model).toBe("claude-fable-5-2");
  expect(b.chat(old).model).toBe("claude-fable-5-2");
});

it("says a model no longer available only from the provider's refusal, and does not move the chat", async () => {
  const a = await app();
  const id = await a.create("claude-fable-5-2");
  await a.send(id, "first");
  // The picker's list leaving Fable out says nothing: the provider answers.
  a.state.catalog = opusOnly();
  await a.restart();
  a.state.fail = "API Error: 404 model: claude-fable-5-2 not found";
  await a.send(id, "second");
  expect(a.chat(id).model).toBe("claude-fable-5-2");
  const failed = async () => (await a.items(id)).filter((i) => i.kind === "notice" && i.status === "failed").map((i) => i.text);
  expect((await failed()).at(-1)).toBe("Il modello «claude-fable-5-2» non è disponibile per questo account (il provider risponde: API Error: 404 model: claude-fable-5-2 not found). La chat non passa a un altro da sola: scegline uno dal selettore del modello e invia di nuovo.");
  // Its composer says it «non disponibile» from that refusal, until the pick changes.
  expect(a.chat(id).modelRefused).toBe("claude-fable-5-2");
  // Never a local guess: the next turn goes to the provider again, and it takes it this time:
  // «non disponibile» goes with that.
  a.state.fail = undefined;
  await a.send(id, "third");
  expect(a.state.ran.at(-1)!.model).toBe("claude-fable-5-2");
  expect(a.chat(id).modelRefused).toBeUndefined();
  a.state.fail = "API Error: 404 model: claude-fable-5-2 not found";
  await a.send(id, "again refused");
  expect(a.chat(id).modelRefused).toBe("claude-fable-5-2");
  a.state.fail = undefined;
  // The person chooses: the refusal goes with the old model, and the next message runs on the pick.
  await a.engine().request({ method: "conversation.configure", conversationId: id, provider: "claude", model: "default", effort: "high", fast: false });
  expect(a.chat(id).modelRefused).toBeUndefined();
  await a.send(id, "fourth");
  expect(a.state.ran.at(-1)!.model).toBe("claude-opus-5-5");
});

it("resumes an interrupted turn on the model the chat has now, not the one the turn had", async () => {
  const a = await app();
  const id = await a.create("claude-fable-5-2");
  let release!: () => void;
  a.state.hold = new Promise<void>((r) => (release = r));
  await a.engine().request({ method: "run.start", conversationId: id, text: "long" });
  await until(() => a.state.ran.length === 1, "the turn to start");
  await a.engine().request({ method: "run.cancel", conversationId: id, target: shownStopTarget(a.engine().conversations.get(id)!)! });
  await a.idle(id);
  release();
  a.state.hold = undefined;
  const turnId = a.chat(id).resume?.turnId;
  expect(turnId).toBeDefined();
  // The person picks Opus after the Stop; a restart comes before the resume.
  await a.engine().request({ method: "conversation.configure", conversationId: id, provider: "claude", model: "claude-opus-5-5", effort: "high", fast: false });
  await a.restart();
  await a.engine().request({ method: "run.resume", conversationId: id, turnId });
  await a.idle(id);
  expect(a.state.ran.at(-1)!.model).toBe("claude-opus-5-5");
  expect(a.chat(id).model).toBe("claude-opus-5-5");
});

it("pins an alias chosen without a catalog at the provider's first report, and says no change for it", async () => {
  const a = await app();
  a.state.catalog = { errors: { claude: "unreadable" }, models: [] };
  const id = await a.create("opus");
  a.state.reports = "claude-opus-5-5";
  await a.send(id, "first");
  await a.restart();
  await a.send(id, "second");
  expect(a.state.ran.map((r) => r.model)).toEqual(["opus", "claude-opus-5-5"]);
  expect(a.chat(id).model).toBe("claude-opus-5-5");
  expect(notices(await a.items(id))).toEqual([]);
});

it("says a provider's fallback on the turn, and keeps the chat on its own model", async () => {
  const a = await app();
  const id = await a.create("claude-fable-5-2");
  a.state.reports = "claude-opus-5-5";
  await a.send(id, "first");
  expect(a.chat(id).model).toBe("claude-fable-5-2");
  expect(notices(await a.items(id))).toEqual(["Modello: Questo turno ha girato su Opus 5.5 invece di Fable 5.2. La chat resta su Fable 5.2: il prossimo turno lo chiede di nuovo."]);
  // One field on the chat (docs/notch.md): the turn, what was asked and what answered; the notice's words are its.
  const swap = a.chat(id).modelSwap!;
  expect(swap).toEqual({ turnId: expect.any(String), asked: "claude-fable-5-2", askedName: "Fable 5.2", got: ["claude-opus-5-5"], gotNames: ["Opus 5.5"] });
  expect(notices(await a.items(id))[0]).toContain(modelSwapWords(swap));
  a.state.reports = "claude-fable-5-2";
  await a.send(id, "second");
  expect(a.state.ran.at(-1)!.model).toBe("claude-fable-5-2");
  // A turn that ran on what it asked: no swap stands.
  expect(a.chat(id).modelSwap).toBeUndefined();
  // The next turn asked Fable again: no «A → B», it was no change of the chat's.
  expect(notices(await a.items(id))).toHaveLength(1);
});

it("lets no entry save «default» or an alias once the catalog is known", async () => {
  const catalog = sdk([
    { value: "default", resolvedModel: "claude-fable-5-2", name: "Fable 5.2" },
    { value: "opus", resolvedModel: "claude-opus-5-5", name: "Opus 5.5" },
  ]);
  const a = await app((root) => ({
    botsRoot: join(root, "bots"),
    chatsRoot: join(root, "chats"),
    voiceSettings: { get: async () => voiceSettingsSchema.parse({ realtime: { engine: "grok" } }), save: async () => {} },
    realtimeDrivers: { grok: { defaultVoice: "fake", sampleRate: 24000, status: async () => ({ available: true, voices: [] }), connect: async () => ({ url: "wss://fake.invalid", protocols: [] }), audio: () => ({}) } },
  }));
  a.state.catalog = catalog;
  const e = a.engine();
  const saved: Record<string, string> = {};
  const fresh = async () => (await e.request({ method: "conversation.create", title: "Chat", cwd: a.root, provider: "claude" })) as Conversation;
  for (const asked of ["default", "opus"]) {
    // The person's pick, a side chat of the native shell, a provider switch: configure.
    const configured = await fresh();
    await e.request({ method: "conversation.configure", conversationId: configured.id, provider: "claude", model: asked, effort: "high", fast: false });
    saved[`configure ${asked}`] = a.chat(configured.id).model;
    // A new chat's first message.
    const first = await fresh();
    await a.send(first.id, "hello", { selection: { provider: "claude", model: asked, effort: "high", fast: false } });
    saved[`first message ${asked}`] = a.chat(first.id).model;
    // A Bot.
    const bot = (await e.request({ method: "bot.create", profile: { name: `Bot ${asked}` }, selection: { provider: "claude", model: asked, effort: "high" } })) as Conversation;
    saved[`bot ${asked}`] = a.chat(bot.id).model;
    // A new voice chat.
    const voice = (await e.request({ method: "voice.connect", selection: { provider: "claude", model: asked, effort: "high", fast: false } })) as { conversationId: string };
    saved[`voice ${asked}`] = a.chat(voice.conversationId).model;
    await e.request({ method: "voice.stop", conversationId: voice.conversationId }).catch(() => {});
  }
  // Orchestra: a start and a send that name a moving value.
  a.state.act = async (c, o) => {
    if (c.text === "delega") await o.call(c.conversationId, "orchestra_start", { key: "w", title: "W", prompt: "lavora", provider: "claude", model: "default", effort: "high" });
  };
  const parent = await fresh();
  await e.request({ method: "conversation.configure", conversationId: parent.id, provider: "claude", model: "claude-opus-5-5", effort: "high", fast: false });
  await a.send(parent.id, "delega");
  const worker = () => children(e, parent.id)[0]!;
  saved["orchestra start default"] = worker().model;
  await until(async () => { await e.flush(); return !e.runs.size; }, "the tree to rest");
  let sent: unknown;
  a.state.act = async (c, o) => {
    if (c.text.endsWith("rimanda")) sent = await o.call(c.conversationId, "orchestra_send", { to: "w", text: "ancora", model: "opus", effort: "high" });
  };
  await a.send(parent.id, "rimanda");
  await until(async () => { await e.flush(); return !e.runs.size; }, "the tree to rest");
  expect(JSON.stringify(sent)).not.toMatch(/error/i);
  saved["orchestra send opus"] = worker().model;
  expect(Object.entries(saved).filter(([, m]) => movingModel(m))).toEqual([]);
  expect(saved).toMatchObject({ "configure default": "claude-fable-5-2", "configure opus": "claude-opus-5-5", "bot default": "claude-fable-5-2", "voice opus": "claude-opus-5-5", "orchestra start default": "claude-fable-5-2", "orchestra send opus": "claude-opus-5-5" });
});

it("brings a fork's copies of started chats along on the model they ran on, never a moving value", async () => {
  for (const method of ["forkPoint", "forkHistory"]) if (!STORAGE.includes(method)) STORAGE.push(method);
  const dir = await mkdtemp(join(tmpdir(), "cadrega-modello-fork-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  let engine: any;
  const service = new WorkspaceService((diff) => engine.workspaceUpdated(diff));
  cleanup.push(() => service.close());
  // An "opus" row with no resolved id: a chat started on it stays «to pin» until its provider says.
  const catalog = { errors: {}, models: [model("claude", "opus", undefined, ["high"], true)] };
  const t = await setup(async (c, o) => {
    const out = new TurnEmitter(c);
    out.session(c.session?.nativeId ?? `native-${c.conversationId}`, "claude-opus-5-5");
    out.nativeTurn({ turnId: c.turnId }, { kind: "claude-assistant", id: c.turnId });
    if (c.text === "delega") await o.call(c.conversationId, "orchestra_start", { key: "w", title: "W", prompt: "lavora", provider: "claude", model: "opus", effort: "high" });
    say(c, "a", "fatto");
  }, {}, { workspaceService: service, forks: { root: join(dir, "forks"), native: async () => "fake-native-fork" }, catalog: async () => catalog });
  engine = t.engine;
  const parent = (await engine.request({ method: "conversation.create", title: "Direttore", cwd: t.root, provider: "claude", permissions: { codex: "fullAccess", claude: "fullAccess" } })) as Conversation;
  await engine.request({ method: "conversation.configure", conversationId: parent.id, provider: "claude", model: "opus", effort: "high", fast: false });
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const worker = () => children(engine, parent.id)[0];
  await until(async () => { await engine.flush(); return worker()?.orchestra?.report?.read && !engine.runs.size; }, "the worker to report");
  // The worker's turn asked "opus"; its provider said claude-opus-5-5.
  const asked = t.db.turns(worker()!.id).at(-1)!;
  expect(asked.selection.model).toBe("opus");
  const turn = t.db.turns(parent.id).filter((x: { status: string; endSeq: number | null }) => x.status === "completed" && x.endSeq !== null).at(-1)!;
  const op = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: turn.id, requestId: randomUUID(), mode: "current" })) as ForkOperation;
  expect(engine.conversations.get(op.conversation.id)!.model).toBe("claude-opus-5-5");
  const copies = children(engine, op.conversation.id);
  expect(copies.map((c: Conversation) => c.model)).toEqual(["claude-opus-5-5"]);
});

/* Work in flight is never ended by a pick (the conductor, 17 November 2026). */

/** A kept session with work in background, as a provider's (`SessionRuntime`). */
function kept(setModel?: (s: { model: string; effort?: string; fast?: boolean }) => Promise<{ model: string; effort: string } | undefined>) {
  return {
    key: "",
    live: 1,
    liveTasks() { return this.live; },
    stopTask: async () => {},
    close: vi.fn(async () => {}),
    onContinuation: undefined as (() => void) | undefined,
    onExit: undefined as ((e?: Error) => void) | undefined,
    ...(setModel ? { setModel: vi.fn(setModel) } : {}),
  };
}
/** A turn that leaves an agent at work in background, and keeps its session; its continuation ends the work. */
const working = (runtime: ReturnType<typeof kept>, seen: ProviderContext[], gate?: Promise<void>) => async (c: ProviderContext) => {
  seen.push(c);
  if (gate && !c.continuation) await gate;
  const out = new TurnEmitter(c);
  if (!c.continuation) {
    out.start("spawn", "tool", "Worker", "", { itemId: "spawn" }, { activity: { kind: "agent", agentStatus: "running", taskId: "task-1", background: true } });
    out.seal("completed", () => true);
  } else {
    runtime.live = 0;
    say(c, "after", "done");
  }
  c.keepRuntime?.(runtime);
};
const PROFILES = [account("claude:a", "A"), account("claude:b", "B")];
const onBoth = { ...accounts(PROFILES), catalog: async () => ({ errors: {}, accounts: PROFILES, models: PROFILES.flatMap((p) => [model("claude", "claude-fable-5-2", p.id), model("claude", "claude-opus-5-5", p.id)]) }) };
const pickOf = (id: string, providerInstanceId: string, m = "claude-fable-5-2") =>
  ({ method: "conversation.configure", conversationId: id, provider: "claude", providerInstanceId, model: m, effort: "", fast: false });

it("refuses another account while the chat's work lives, leaves the chat and the work as they were, and takes the pick after a Stop", async () => {
  const runtime = kept(), seen: ProviderContext[] = [];
  const { engine, root, db } = await setup(working(runtime, seen), {}, onBoth);
  const c = await (engine.request({ method: "conversation.create", title: "Chat", cwd: root, provider: "claude" }) as Promise<Conversation>);
  await engine.request(pickOf(c.id, "claude:a"));
  await engine.request({ method: "run.start", conversationId: c.id, text: "spawn" });
  await idle(engine);
  const refused = "Questa chat sta lavorando su A: fermala o aspetta che finisca per cambiare account.";
  await expect(engine.request(pickOf(c.id, "claude:b"))).rejects.toThrow(refused);
  // Another provider is refused the same way.
  await expect(engine.request({ method: "conversation.configure", conversationId: c.id, provider: "codex", model: "", effort: "", fast: false })).rejects.toThrow(refused);
  // The chat as it was, stored too; the work untouched.
  expect(engine.conversations.get(c.id)).toMatchObject({ provider: "claude", providerInstanceId: "claude:a" });
  expect(db.list().find((x: Conversation) => x.id === c.id)).toMatchObject({ provider: "claude", providerInstanceId: "claude:a" });
  expect(runtime.close).not.toHaveBeenCalled();
  expect((engine as any).runtimes.has(c.id)).toBe(true);
  expect(runtime.liveTasks()).toBe(1);
  // The person stops the work: the pick is taken.
  await engine.request({ method: "run.cancel", conversationId: c.id, target: shownStopTarget(engine.conversations.get(c.id)!)! });
  expect(runtime.close).toHaveBeenCalled();
  await engine.request(pickOf(c.id, "claude:b"));
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBe("claude:b");
  expect(seen).toHaveLength(1);
});

it("lets a kept session take a model picked while its work lives, and runs the continuation on it", async () => {
  const runtime = kept(async (s) => ({ model: s.model, effort: s.effort ?? "" })), seen: ProviderContext[] = [];
  const { engine, root } = await setup(working(runtime, seen), {}, onBoth);
  const c = await (engine.request({ method: "conversation.create", title: "Chat", cwd: root, provider: "claude" }) as Promise<Conversation>);
  await engine.request(pickOf(c.id, "claude:a"));
  await engine.request({ method: "run.start", conversationId: c.id, text: "spawn" });
  await idle(engine);
  // Another model on the same account: taken, the work kept.
  await engine.request(pickOf(c.id, "claude:a", "claude-opus-5-5"));
  expect(runtime.close).not.toHaveBeenCalled();
  runtime.onContinuation!();
  await until(() => seen.length > 1, "the continuation");
  await idle(engine);
  expect(runtime.setModel).toHaveBeenCalledWith({ model: "claude-opus-5-5", effort: "", fast: false });
  expect(seen[1]).toMatchObject({ continuation: true, model: "claude-opus-5-5" });
  expect((await page(engine, c.id)).filter((i) => i.kind === "notice" && /invece di/.test(i.text ?? ""))).toEqual([]);
});

it("refuses another account while a turn runs or is admitted, and takes another model at any time", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const runtime = kept(), seen: ProviderContext[] = [];
  const { engine, root } = await setup(working(runtime, seen, gate), {}, onBoth);
  const c = await (engine.request({ method: "conversation.create", title: "Chat", cwd: root, provider: "claude" }) as Promise<Conversation>);
  await engine.request(pickOf(c.id, "claude:a"));
  await engine.request({ method: "run.start", conversationId: c.id, text: "spawn" });
  await until(() => seen.length === 1, "the turn to start");
  // A turn at work, nothing in background yet: another account is refused all the same.
  await expect(engine.request(pickOf(c.id, "claude:b"))).rejects.toThrow("Questa chat sta lavorando su A: fermala o aspetta che finisca per cambiare account.");
  // Another model on the same account: taken, for the next turn.
  await engine.request(pickOf(c.id, "claude:a", "claude-opus-5-5"));
  expect(engine.conversations.get(c.id)).toMatchObject({ providerInstanceId: "claude:a", model: "claude-opus-5-5" });
  release();
  await idle(engine);
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBe("claude:a");
  expect(runtime.close).not.toHaveBeenCalled();
});

it("checks and writes a pick in one step after its catalog read: a turn that starts meanwhile wins", async () => {
  let waitCatalog = false, entered = false, open!: () => void;
  const held = new Promise<void>((r) => (open = r));
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c) => { seen.push(c); say(c, "a", "done"); }, {}, {
    ...accounts(PROFILES),
    catalog: async () => {
      if (waitCatalog) { waitCatalog = false; entered = true; await held; }
      return { errors: {}, accounts: PROFILES, models: PROFILES.map((p) => model("claude", "claude-fable-5-2", p.id)) };
    },
  });
  const c = await (engine.request({ method: "conversation.create", title: "Chat", cwd: root, provider: "claude" }) as Promise<Conversation>);
  await engine.request(pickOf(c.id, "claude:a"));
  // The pick of B waits on the catalog; a message starts its turn meanwhile.
  waitCatalog = true;
  const pick = engine.request(pickOf(c.id, "claude:b")).then(() => "accepted", (e: Error) => e.message);
  await until(() => entered, "the pick to read the catalog");
  const turn = engine.request({ method: "run.start", conversationId: c.id, text: "work" });
  open();
  expect(await pick).toBe("Questa chat sta lavorando su A: fermala o aspetta che finisca per cambiare account.");
  await turn;
  await idle(engine);
  expect(seen.map((x) => x.claudeLaunch?.instanceId)).toEqual(["claude:a"]);
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBe("claude:a");
});

it("puts every writer of a chat's account or model through the rule: a pick only at rest, a real id always", async () => {
  // The writers: conversation.create (provider and account, no model), conversation.configure
  // (the composer, the native shell's side chats, Orchestra's send, the voice for a new chat),
  // bot.create, bot.update, a new chat's first message (run.start), a new voice chat, Orchestra's
  // start, a fork and its copies, the importer, and the pins (turnSelection, a provider's report).
  // The picks among them, configure and bot.update, go through storeSelection.
  const botsRoot = await mkdtemp(join(tmpdir(), "cadrega-modello-bots-"));
  cleanup.push(() => rm(botsRoot, { recursive: true, force: true }));
  const runtime = kept(), seen: ProviderContext[] = [];
  const { engine } = await setup(working(runtime, seen), {}, { ...onBoth, botsRoot });
  const bot = (await engine.request({ method: "bot.create", profile: { name: "Bot" }, selection: { provider: "claude", providerInstanceId: "claude:a", model: "claude-fable-5-2", effort: "" } })) as Conversation;
  await engine.request({ method: "run.start", conversationId: bot.id, text: "spawn" });
  await idle(engine);
  const refused = "Questa chat sta lavorando su A: fermala o aspetta che finisca per cambiare account.";
  await expect(engine.request(pickOf(bot.id, "claude:b"))).rejects.toThrow(refused);
  await expect(engine.request({ method: "bot.update", conversationId: bot.id, patch: {}, selection: { provider: "claude", providerInstanceId: "claude:b", model: "claude-fable-5-2", effort: "" } })).rejects.toThrow(refused);
  // Its model from its details, same account: taken.
  await engine.request({ method: "bot.update", conversationId: bot.id, patch: {}, selection: { provider: "claude", providerInstanceId: "claude:a", model: "claude-opus-5-5", effort: "" } });
  expect(engine.conversations.get(bot.id)).toMatchObject({ providerInstanceId: "claude:a", model: "claude-opus-5-5" });
  // At rest (stopped), both take another account.
  await engine.request({ method: "run.cancel", conversationId: bot.id, target: shownStopTarget(engine.conversations.get(bot.id)!)! });
  await engine.request({ method: "bot.update", conversationId: bot.id, patch: {}, selection: { provider: "claude", providerInstanceId: "claude:b", model: "claude-fable-5-2", effort: "" } });
  expect(engine.conversations.get(bot.id)?.providerInstanceId).toBe("claude:b");
  expect(runtime.close).toHaveBeenCalledTimes(1);
});
