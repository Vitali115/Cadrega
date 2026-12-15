/**
 * Smart Continuity on the real engine and archive (docs/cronologia.md; research
 * history-orchestra-v2/01-continuity-and-history.md §7.1): what a native session that has not seen
 * some turns of its chat is given, once, at the head of its turn's text; the receipt the chat keeps;
 * a lost session; History off; a native fork; a compacted session's tree memory. The adapters here
 * are fakes; the archive is the real one, with the methods the production client exposes.
 */
import { afterEach, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { BridgeReceipt, Conversation, ForkOperation, Item, Provider } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { MAX_FRAME_BYTES } from "../../providers/src/json-rpc";
import { ProviderInterrupted, TurnEmitter, sessionLostContext, turnWords, type Adapter, type ProviderContext } from "../../providers/src/types";
import { WorkspaceService } from "../../workspace/src/service";
import { git } from "../../workspace/src/git";
import { Engine } from "./engine";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const BRIDGE = "[Cadrega · session bridge";
/** What a model must never read with History off (§3.7): the CLI, its commands, a search. */
const HISTORY_WORDS = /history CLI|cadrega-history|show --|search "/;
const count = (text: string, part: string) => text.split(part).length - 1;

/** Every method of the archive, as the production client exposes them (persistence/src/client.ts). */
export function fullStorage(db: Database): AsyncPersistence {
  return new Proxy({} as AsyncPersistence, {
    get: (_target, key) => {
      const value = (db as unknown as Record<PropertyKey, unknown>)[key];
      return typeof value === "function" ? async (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(db, args) : undefined;
    },
  });
}

/** An answer, on the session the turn resumes or a new one of its provider. */
function reply(c: ProviderContext, id = c.session?.nativeId ?? `native-${c.provider}-${randomUUID().slice(0, 8)}`) {
  const out = new TurnEmitter(c);
  out.session(id);
  out.start("r", "assistant", "Answer", `reply to ${turnWords(c)}`);
  out.complete("r");
}

type Script = (c: ProviderContext) => Promise<void> | void;

async function setup(options: { history?: boolean; extra?: Partial<ConstructorParameters<typeof Engine>[2]>; root?: string } = {}) {
  const root = options.root ?? (await mkdtemp(join(realpathSync(tmpdir()), "cadrega-bridge-")));
  const db = new Database(join(root, "test.sqlite"));
  const seen: ProviderContext[] = [];
  const history = { on: options.history ?? true };
  let script: Script | undefined;
  const adapter: Adapter = async (c) => {
    seen.push(c);
    if (script) await script(c);
    else reply(c);
  };
  const make = () =>
    new Engine(fullStorage(db), { codex: adapter, claude: adapter, antigravity: adapter }, {
      defaultCwd: root,
      maxRuns: 6,
      botsRoot: join(root, "bots"),
      history: () => ({ instruction: "Use the scoped history CLI", env: {}, revoke() {} }),
      historySettings: { get: async () => ({ enabled: history.on }), save: async () => {} },
      ...options.extra,
    } as ConstructorParameters<typeof Engine>[2]);
  const h = {
    root,
    db,
    seen,
    history,
    engine: make(),
    script(next?: Script) {
      script = next;
    },
    /** A core that quits and starts again on the same archive. */
    async restart() {
      await h.engine.close();
      h.engine = make();
      await h.engine.init();
    },
  };
  await h.engine.init();
  cleanup.push(async () => {
    await h.engine.close();
    db.close();
    if (!options.root) await rm(root, { recursive: true, force: true });
  });
  return h;
}
type H = Awaited<ReturnType<typeof setup>>;

const chat = (h: H, provider: Provider = "codex") =>
  h.engine.request({ method: "conversation.create", cwd: h.root, provider }) as Promise<Conversation>;
async function turn(h: H, id: string, text: string, provider?: Provider) {
  // Another provider between turns, as the person picks one (`conversation.configure`).
  if (provider && h.engine.conversations.get(id)?.provider !== provider)
    await h.engine.request({ method: "conversation.configure", conversationId: id, provider, model: "", effort: "", fast: false });
  await h.engine.request({ method: "run.start", conversationId: id, text });
  await h.engine.runs.get(id)?.done;
  await h.engine.flush();
  return h.seen.at(-1)!;
}
const notices = (h: H, id: string, turnId?: string) =>
  h.db.page(id, undefined, 200).items.filter((i: Item) => i.kind === "notice" && (!turnId || i.turnId === turnId));
const lastTurn = (h: H, id: string) => h.db.turns(id).at(-1)!;
const receiptOf = (h: H, id: string): BridgeReceipt | undefined => notices(h, id, lastTurn(h, id).id).find((n) => n.bridge)?.bridge;

it("1 · a new chat: the person's words as they are, and no sequence line in the instruction", async () => {
  const h = await setup();
  const c = await chat(h);
  const first = await turn(h, c.id, "ciao");
  expect(first.text).toBe("ciao");
  expect(first.bridgePrefix).toBeUndefined();
  expect(first.instruction).not.toContain("Cadrega sequence");
  expect(notices(h, c.id)).toEqual([]);
});

it("2 · the same binding's next turn has nothing to bridge", async () => {
  const h = await setup();
  const c = await chat(h);
  await turn(h, c.id, "uno");
  const second = await turn(h, c.id, "due");
  expect(second.session?.nativeId).toBe(h.seen[0]!.session?.nativeId ?? second.session?.nativeId);
  expect(second.text).toBe("due");
  expect(second.bridgePrefix).toBeUndefined();
});

it("3 · A (2 turns) → B new: a short bridge of 2 turns once, then five turns of B without it", async () => {
  const h = await setup();
  const c = await chat(h);
  await turn(h, c.id, "piano uno");
  await turn(h, c.id, "piano due");
  const b = await turn(h, c.id, "ora tu", "claude");
  expect(b.session).toBeNull();
  expect(b.bridgePrefix?.startsWith(BRIDGE)).toBe(true);
  expect(b.text).toBe(`${b.bridgePrefix}ora tu`);
  expect(b.text).toContain("This session has not seen 2 turns of this chat");
  expect(b.text).toContain("reply to piano due");
  // The journal keeps the person's words only.
  expect(h.db.page(c.id, undefined, 200).items.filter((i: Item) => i.kind === "user").map((i: Item) => i.text)).not.toContain(b.text);
  expect(receiptOf(h, c.id)).toMatchObject({ mode: "short_bridge", missed: 2, afterSeq: 0, providers: ["codex"] });
  for (let i = 0; i < 5; i++) {
    const next = await turn(h, c.id, `ancora ${i}`);
    expect(next.provider).toBe("claude");
    expect(next.bridgePrefix).toBeUndefined();
    expect(next.text).toBe(`ancora ${i}`);
  }
  expect(h.seen.filter((s) => s.provider === "claude").reduce((n, s) => n + count(s.text, BRIDGE), 0)).toBe(1);
});

it("4 · A (20 turns) → B: an index of the turns, with the command for exactly the missed ones", async () => {
  const h = await setup();
  const c = await chat(h);
  for (let i = 1; i <= 20; i++) await turn(h, c.id, `passo ${i}`);
  const b = await turn(h, c.id, "continua", "claude");
  expect(b.text.startsWith(BRIDGE)).toBe(true);
  expect(b.text).toContain("This session has not seen 20 turns of this chat");
  expect(b.text).toContain("turns --after 0");
  expect(b.text).toContain("(+12 earlier turns: turns --after 0)");
  expect(Array.from(b.bridgePrefix!).length).toBeLessThanOrEqual(3500 + 2);
  expect(receiptOf(h, c.id)).toMatchObject({ mode: "long_index", missed: 20, fromOrdinal: 1, toOrdinal: 20 });
});

it("5 · A → B (3 turns) → A: A resumes its own session with a short bridge of B's three turns", async () => {
  const h = await setup();
  const c = await chat(h);
  await turn(h, c.id, "a uno");
  await turn(h, c.id, "a due");
  const a = h.db.session(c.id, "codex", resolve(h.root))!;
  for (const text of ["b uno", "b due", "b tre"]) await turn(h, c.id, text, "claude");
  const back = await turn(h, c.id, "torna", "codex");
  expect(back.session?.nativeId).toBe(a.nativeId);
  expect(back.text).toContain("This session has not seen 3 turns of this chat (#3–#5");
  expect(back.text).toContain("reply to b tre");
  expect(back.text).not.toContain("reply to a due");
  expect(receiptOf(h, c.id)).toMatchObject({ mode: "short_bridge", missed: 3, afterSeq: a.lastTurnEndSeq, providers: ["claude"] });
  // The receipt went on the turn's «Modello» notice, in place.
  expect(notices(h, c.id, lastTurn(h, c.id).id).map((n) => n.title)).toEqual(["Modello"]);
});

it("6 · History off: counts, dates and providers only, and not one word of the CLI anywhere the model reads", async () => {
  const h = await setup({ history: false });
  const c = await chat(h);
  for (let i = 1; i <= 5; i++) await turn(h, c.id, `segreto ${i}`);
  const b = await turn(h, c.id, "continua", "claude");
  expect(b.text.startsWith("[Cadrega · session bridge — from Cadrega, not from the person.")).toBe(true);
  expect(b.text).toContain("This session has not seen 5 earlier turns of this chat");
  expect(b.text).toContain("turned Cadrega History off");
  expect(b.text).not.toContain("segreto");
  expect(`${b.instruction}\n${b.text}`).not.toMatch(HISTORY_WORDS);
  expect(receiptOf(h, c.id)).toMatchObject({ mode: "history_off", missed: 5 });
  // A → B → A with History off: the same, and A's own session.
  const back = await turn(h, c.id, "torna", "codex");
  expect(back.session).not.toBeNull();
  expect(`${back.instruction}\n${back.text}`).not.toMatch(HISTORY_WORDS);
  expect(back.text).toContain("has not seen 1 earlier turn");
});

it("7 · a start that fails before binding gives the bridge again; an interruption after binding does not", async () => {
  const h = await setup();
  const c = await chat(h);
  await turn(h, c.id, "uno");
  await turn(h, c.id, "due");
  h.script((ctx) => {
    if (ctx.provider === "claude") throw new Error("could not start");
    reply(ctx);
  });
  const failed = await turn(h, c.id, "prova", "claude");
  expect(failed.bridgePrefix?.startsWith(BRIDGE)).toBe(true);
  expect(lastTurn(h, c.id).status).toBe("failed");
  // Not bound: nothing said of a bridge the model never received.
  expect(notices(h, c.id, lastTurn(h, c.id).id).filter((n) => n.bridge)).toEqual([]);
  h.script();
  const again = await turn(h, c.id, "riprova");
  expect(again.bridgePrefix?.startsWith(BRIDGE)).toBe(true);
  expect(again.text).toContain("This session has not seen 3 turns");
  // Its turn has no «Modello» notice (the same model as the last one asked): the receipt has one of its own.
  const own = notices(h, c.id, lastTurn(h, c.id).id);
  expect(own.map((n) => n.title)).toEqual(["Continuità"]);
  expect(own[0]!.text).toBe("il nuovo modello ha ricevuto in breve i 3 turni che non aveva visto");
  expect(own[0]!.bridge).toMatchObject({ mode: "short_bridge", missed: 3 });

  // Bound, then interrupted: the model had the bridge, it does not come again.
  await turn(h, c.id, "tre", "codex");
  h.script((ctx) => {
    if (ctx.provider === "claude" && ctx.text.startsWith(BRIDGE)) {
      new TurnEmitter(ctx).session(ctx.session!.nativeId);
      throw new ProviderInterrupted();
    }
    reply(ctx);
  });
  const cut = await turn(h, c.id, "interrotta", "claude");
  expect(cut.bridgePrefix?.startsWith(BRIDGE)).toBe(true);
  expect(lastTurn(h, c.id).status).toBe("interrupted");
  const after = await turn(h, c.id, "dopo");
  expect(after.bridgePrefix).toBeUndefined();
  expect(after.text).toBe("dopo");
});

it("8a · a native fork's first turn sees nothing missed: its binding starts at the cut (B6)", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "cadrega-bridge-fork-"));
  const cwd = join(root, "source");
  await mkdir(cwd);
  await git(cwd, ["init", "-b", "main"]);
  await git(cwd, ["config", "user.name", "Test"]);
  await git(cwd, ["config", "user.email", "test@invalid.example"]);
  await writeFile(join(cwd, "file.txt"), "original\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-m", "initial"]);
  let engine!: Engine;
  const service = new WorkspaceService((diff) => engine.workspaceUpdated(diff));
  const h = await setup({
    root,
    extra: { defaultCwd: cwd, workspaceService: service, forks: { root: join(root, "forks"), native: async () => "native-child" } },
  });
  engine = h.engine;
  cleanup.push(async () => {
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  // A native checkpoint at each turn's end, as Codex gives one: a fork is made from it.
  h.script((ctx) => {
    const out = new TurnEmitter(ctx);
    out.session(ctx.session?.nativeId ?? "native-parent");
    out.nativeTurn({ turnId: ctx.turnId }, { kind: "codex-turn", id: ctx.turnId });
    out.start("r", "assistant", "Answer", `reply to ${turnWords(ctx)}`);
    out.complete("r");
  });
  const c = (await h.engine.request({ method: "conversation.create", cwd, provider: "codex" })) as Conversation;
  await turn(h, c.id, "prima");
  const cut = lastTurn(h, c.id);
  await turn(h, c.id, "dopo il taglio");
  const op = (await h.engine.request({ method: "fork.create", conversationId: c.id, turnId: cut.id, requestId: randomUUID() })) as ForkOperation;
  expect(op.phase).toBe("ready");
  const binding = h.db.session(op.conversation.id, "codex", op.conversation.cwd)!;
  expect(binding).toMatchObject({ nativeId: "native-child", lastTurnEndSeq: op.cutoff });
  const first = await turn(h, op.conversation.id, "nel fork");
  expect(first.session?.nativeId).toBe("native-child");
  expect(first.bridgePrefix).toBeUndefined();
  expect(first.text).toBe("nel fork");
});

it("8b · a fork with an Antigravity handoff gets the bridge in place of the history-reading handoff", async () => {
  const h = await setup();
  const c = await chat(h);
  await turn(h, c.id, "compito");
  await turn(h, c.id, "decisione");
  const operationId = "antigravity-handoff-fixture";
  const fork = { ...h.engine.conversations.get(c.id)!, provider: "antigravity" as const, model: "", forkOperationId: operationId };
  h.db.append([{ type: "fork.updated", conversationId: c.id, operation: {
    id: operationId, sourceConversationId: "source", sourceTurnId: "source-turn", cutoff: 1,
    conversation: fork, mode: "current", phase: "ready", seeds: [], handoffs: ["antigravity:default"],
    branch: null, worktree: h.root, updatedAt: Date.now(),
  } } as never]);
  h.engine.conversations.set(c.id, fork);
  const ag = await turn(h, c.id, "continua il lavoro");
  expect(ag.provider).toBe("antigravity");
  expect(ag.session).toBeNull();
  expect(ag.text.startsWith(BRIDGE)).toBe(true);
  expect(ag.text).toContain("This session has not seen 2 turns");
  expect(ag.instruction).toContain("This fork uses a fresh Antigravity session");
  expect(ag.instruction).toContain("no native transcript or running subagents were transferred");
  expect(ag.instruction).not.toContain("show --after 0 --tail 10");
});

for (const reason of ["not_found", "frame_too_large"] as const) {
  it(`9 · a lost session (${reason}): «Sessione nuova» with its cause, the LOST line, the next generation at the new id, the bridge replaced and never doubled`, async () => {
    const h = await setup();
    const c = await chat(h);
    await turn(h, c.id, "a uno");
    await turn(h, c.id, "a due");
    const old = h.db.session(c.id, "codex", resolve(h.root))!;
    await turn(h, c.id, "b uno", "claude");
    const fresh: ProviderContext[] = [];
    h.script((ctx) => {
      if (ctx.provider === "codex" && ctx.session?.nativeId === old.nativeId) {
        const detail = reason === "not_found"
          ? { reason, method: "thread/resume", said: "no rollout found for thread id " + old.nativeId }
          : { reason, method: "thread/resume", bytes: 18_823_861, limit: MAX_FRAME_BYTES };
        const recovery = ctx.sessionLost!(detail);
        expect(recovery).toBeDefined();
        // Once a turn.
        expect(ctx.sessionLost!(detail)).toBeUndefined();
        const next = sessionLostContext(ctx, recovery!);
        fresh.push(next);
        return reply(next, "native-fresh");
      }
      reply(ctx);
    });
    const resumed = await turn(h, c.id, "torna", "codex");
    // The turn had its own bridge (one turn of Claude) before the session turned out lost.
    expect(resumed.bridgePrefix).toContain("This session has not seen 1 turn of this chat");
    const told = fresh[0]!;
    expect(told.session).toBeNull();
    expect(told.text.startsWith(BRIDGE)).toBe(true);
    expect(count(told.text, BRIDGE)).toBe(1);
    expect(told.text).toContain(`could not be resumed (${reason.replace("_", " ").replace("_", " ")})`);
    expect(told.text).toContain("This session has not seen 3 turns of this chat");
    expect(told.text.endsWith("\n\ntorna")).toBe(true);
    expect(told.bridgePrefix).toBe(told.text.slice(0, -"torna".length));
    expect(told.instruction).not.toContain("NaN");
    expect(h.db.session(c.id, "codex", resolve(h.root))).toMatchObject({ nativeId: "native-fresh", generation: old.generation + 1 });
    const said = notices(h, c.id, lastTurn(h, c.id).id);
    const lost = said.find((n) => n.title === "Sessione nuova")!;
    expect(lost.text).not.toContain("NaN");
    expect(lost.text).toContain(reason === "not_found" ? "non si trova più (è stata cancellata o spostata)" : "(18,8 MB) supera quanto Cadrega legge (16,8 MB)");
    expect(lost.text).toContain("che riceve un riassunto dei turni precedenti dalla cronologia di Cadrega");
    expect(said.find((n) => n.title === "Modello")?.bridge).toMatchObject({ mode: "short_bridge", missed: 3, afterSeq: 0, lost: reason });
    // The turn after resumes the fresh session, with nothing more to bridge.
    h.script();
    const after = await turn(h, c.id, "poi");
    expect(after.session?.nativeId).toBe("native-fresh");
    expect(after.bridgePrefix).toBeUndefined();
  });
}

it("10 · the receipt after a restart: «Modello» is said, with the bridge on it, also when the core has no memory of the last turn (B7)", async () => {
  const h = await setup();
  const c = await chat(h);
  await turn(h, c.id, "uno");
  await turn(h, c.id, "due");
  await h.restart();
  await turn(h, c.id, "dopo il riavvio", "claude");
  const said = notices(h, c.id, lastTurn(h, c.id).id);
  expect(said.map((n) => n.title)).toEqual(["Modello"]);
  expect(said[0]!.bridge).toMatchObject({ mode: "short_bridge", missed: 2 });

  // A core that has no last selection in memory for the chat at all: the archive says it.
  await h.restart();
  (h.engine as unknown as { lastTurns: Map<string, unknown> }).lastTurns.delete(c.id);
  await turn(h, c.id, "di nuovo Codex", "codex");
  const again = notices(h, c.id, lastTurn(h, c.id).id);
  expect(again.map((n) => n.title)).toEqual(["Modello"]);
  expect(again[0]!.text).toContain("→");
  expect(again[0]!.bridge).toMatchObject({ mode: "short_bridge", missed: 1, providers: ["claude"] });
});

it("11 · a Bot's bridge holds its own turns only; a job's carries its Connect frame; a group runs no model at all", async () => {
  const h = await setup();
  const other = await chat(h);
  for (const text of ["altro uno", "altro due", "altro tre"]) await turn(h, other.id, text);
  const bot = (await h.engine.request({ method: "bot.create", profile: { name: "Aiuto", description: "Rispondi" }, selection: { provider: "codex" } })) as Conversation;
  await turn(h, bot.id, "bot uno");
  await turn(h, bot.id, "bot due");
  const switched = await turn(h, bot.id, "bot tre", "claude");
  expect(switched.text.startsWith(BRIDGE)).toBe(true);
  expect(switched.text).toContain("This session has not seen 2 turns of this chat");
  expect(switched.text).not.toContain("altro");

  // A job (stage 3, its chat as Jobs makes it): its own portion of the bridge, never another chat's.
  // Its own folder, outside the core's roots, with the identity recorded at its birth (jobs.ts `place`).
  const place = join(h.root, "lavori", "uno");
  await mkdir(place, { recursive: true });
  const identity = await stat(place, { bigint: true });
  const job = (await h.engine.request({ method: "conversation.create", cwd: place, provider: "claude" })) as Conversation;
  await turn(h, job.id, "lavoro uno");
  const inputId = randomUUID();
  h.engine.conversations.set(job.id, {
    ...h.engine.conversations.get(job.id)!,
    jobOrigin: { delegationId: randomUUID(), askingChatId: "asker", askingTitle: "Chiede", askingName: "MacBook", pin: "M".repeat(43), at: Date.now() } as never,
    job: {
      reports: [], sends: [], place: `${identity.dev}:${identity.ino}`,
      plan: { seed: { generation: 1, inputId, objective: "Somma 5 al numero ricevuto" }, revision: 1, inputs: [inputId], pendingInputs: [{ generation: 1, inputId }], settledGeneration: 0, ackedThrough: 0, unacked: [] },
    } as never,
  });
  const jobTurn = await turn(h, job.id, "lavoro due", "codex");
  expect(jobTurn.text.startsWith(BRIDGE)).toBe(true);
  expect(jobTurn.text).toContain("This Connect job · generation 1");
  expect(jobTurn.text).toContain("Goal: Somma 5 al numero ricevuto");
  expect(jobTurn.text).not.toContain("altro");

  // A group chat runs no model: there is no session to bridge.
  const group = await chat(h);
  h.engine.conversations.set(group.id, { ...h.engine.conversations.get(group.id)!, group: { members: [], budget: 0 } as never });
  const calls = h.seen.length;
  const answer = (await h.engine.request({ method: "run.start", conversationId: group.id, text: "a tutti" }).catch(() => ({ runId: null }))) as { runId: string | null };
  expect(answer.runId).toBeNull();
  expect(h.seen.length).toBe(calls);
});

it.each([[0, 0], [120, 0], [121, 5]])("12 · masked tree memory returns once on the same binding after compaction, %i tools and %i turns on another binding", async (tools, away) => {
  const h = await setup();
  const c = await chat(h);
  const key = "sk-ant-api03-" + "A".repeat(95);
  await turn(h, c.id, "uno");
  // Durable goals with a key pasted into them: the tree memory never carries it to any model.
  h.engine.conversations.set(c.id, {
    ...h.engine.conversations.get(c.id)!,
    work: { rev: 1, goal: `Rilascio 3.5 con la chiave ${key}`, milestones: [{ id: "m1", title: "Bridge", status: "in_progress" }], decisions: [], updatedAt: Date.now() } as never,
  });
  // A fresh binding (another provider): the tree memory in its instruction, masked.
  const fresh = await turn(h, c.id, "su Claude", "claude");
  expect(fresh.instruction).toContain("[Cadrega tree memory");
  expect(fresh.instruction).not.toContain(key);
  expect(fresh.instruction).toContain("[REDACTED");
  // A turn on that binding compacts its context at its root.
  h.script((ctx) => {
    const out = new TurnEmitter(ctx);
    out.session(ctx.session?.nativeId ?? "native-claude-compact");
    out.start("compact", "tool", "Contesto compattato", "", {}, { activity: { kind: "compaction" } } as never);
    out.complete("compact");
    for (let i = 0; i < tools; i++) {
      out.start("tool-" + i, "tool", "Verifica " + i, "dato " + i);
      out.complete("tool-" + i);
    }
    out.start("r", "assistant", "Answer", "compattato");
    out.complete("r");
  });
  await turn(h, c.id, "lavora a lungo");
  const rows = h.db.page(c.id, undefined, 200, undefined, "root").items;
  expect(rows.some(i => i.activity?.kind === "compaction")).toBe(true);
  expect(rows.filter(i => i.title.startsWith("Verifica "))).toHaveLength(tools);
  h.script();
  for (let i = 0; i < away; i++) {
    const other = await turn(h, c.id, "altro " + i, "codex");
    expect(other.text).not.toContain("recalled once");
  }
  const recalled = await turn(h, c.id, "e adesso", "claude");
  expect(recalled.session).not.toBeNull();
  expect(recalled.bridgePrefix).toContain("[Cadrega tree memory — read-only context, recalled once after this session compacted its context]");
  expect(count(recalled.text, "recalled once")).toBe(1);
  expect(recalled.bridgePrefix).not.toContain(key);
  expect(recalled.text.endsWith("e adesso")).toBe(true);
  expect(recalled.instruction).not.toContain("[Cadrega tree memory");
  // Never written into the person's message.
  expect(h.db.page(c.id, undefined, 200).items.filter((i: Item) => i.kind === "user").some((i: Item) => i.text.includes("tree memory"))).toBe(false);
  const next = await turn(h, c.id, "ancora");
  expect(next.bridgePrefix).toBeUndefined();
  expect(next.text).toBe("ancora");
});
