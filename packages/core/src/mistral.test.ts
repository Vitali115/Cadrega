/**
 * Mistral Vibe (provider "mistral") in the core: the real engine and Orchestra, a fake adapter
 * that answers as the Vibe adapter does (its session, its answer, the boundary its last assistant
 * message names, `mistral-assistant`).
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  orchestraSettingsSchema,
  type Bootstrap,
  type Conversation,
  type ForkOperation,
  type ForkProviderSeed,
  type Provider,
  type QueuedMessage,
} from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import type { Workspace } from "../../workspace/src/client";
import { ProviderInterrupted, TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { mistralMcp } from "../../providers/src/mistral-protocol";
import { fakeMcp, PACE, STORAGE, children, idle, task, until, type Fake } from "./orchestra.harness";
import { jobRunner, providerLabel } from "./jobs";
import { destinationReserved, providerHomes } from "./reserved";
import { listComposerCommands } from "./composer-commands";
import { providerName } from "./realtime/prompt";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

/** What the engine asks of a workspace, none of it watched. */
const WORKSPACE = {
  begin: async (_cwd: string, conversationId: string, runId: string, turnId: string) => ({
    conversationId,
    runId,
    turnId,
    revision: 1,
    state: "incomplete",
    attribution: "workspace-observed",
    files: 0,
    additions: 0,
    deletions: 0,
    binaryFiles: 0,
    updatedAt: Date.now(),
  }),
  finish: async () => undefined,
  unwatch: () => {},
  restore: async () => {},
} as unknown as Workspace;

/** A turn as Vibe's adapter ends it: its session bound, an answer, its last assistant message as the boundary. */
function vibe(c: ProviderContext) {
  const e = new TurnEmitter(c);
  const session = c.session?.nativeId ?? `vibe-${c.conversationId}`;
  e.session(session, c.model);
  e.start("a", "assistant", "Answer", `ok: ${task(c) || c.text}`);
  e.complete("a");
  if (c.provider === "mistral") e.nativeTurn({ sessionId: session, threadId: session }, { kind: "mistral-assistant", id: `assistant-${randomUUID()}` });
  else e.nativeTurn({ turnId: c.turnId }, { kind: "codex-turn", id: c.turnId });
}

async function core(adapter: (c: ProviderContext, o: Fake) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-mistral-core-"));
  const db = new Database(join(root, "test.sqlite"));
  db.recover();
  const storage = Object.fromEntries(
    [...STORAGE, "forkPoint", "forkHistory"].map((method) => [method, async (...args: any[]) => (db as any)[method](...args)]),
  ) as AsyncPersistence;
  const orchestra = fakeMcp();
  const settings = orchestraSettingsSchema.parse({ enabled: true });
  const natives: ForkProviderSeed[] = [];
  const run: Adapter = (c) => adapter(c, orchestra);
  const engine = new Engine(
    storage,
    { codex: run, mistral: run },
    {
      defaultCwd: root,
      orchestraMcp: orchestra.mcp,
      orchestraPace: PACE,
      orchestraSettings: { get: async () => settings, save: async (value) => void Object.assign(settings, value) },
      history: () => ({ instruction: "", env: {}, revoke() {} }),
      workspaceService: WORKSPACE,
      botsRoot: join(root, "bots"),
      forks: {
        root: join(root, "forks"),
        native: async (seed) => {
          natives.push(seed);
          return `vibe-fork-${natives.length}`;
        },
      },
    },
  );
  await engine.init();
  cleanups.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const create = (provider: Provider, more: Record<string, unknown> = {}) =>
    engine.request({
      method: "conversation.create",
      title: provider === "mistral" ? "Vibe" : "Codex",
      cwd: root,
      provider,
      model: provider === "mistral" ? "mistral-5-0-nano" : "gpt",
      ...more,
    }) as Promise<Conversation>;
  const turn = async (conversationId: string, text: string) => {
    const started = (await engine.request({ method: "run.start", conversationId, text })) as { runId: string; turnId: string };
    await idle(engine);
    return started;
  };
  return { root, db, engine, natives, create, turn };
}

describe("a Mistral Vibe chat", () => {
  it("runs on its adapter with its mode, keeps its session and boundary, and signs its runtime", async () => {
    const seen: ProviderContext[] = [];
    const s = await core(async (c) => {
      seen.push(c);
      vibe(c);
    });
    const boot = (await s.engine.request({ method: "bootstrap" })) as Bootstrap;
    expect(boot.providers).toContainEqual({ id: "mistral", label: "Mistral Vibe", available: true });
    const chat = await s.create("mistral", { permissions: { mistral: "acceptEdits" } });
    await s.turn(chat.id, "uno");
    await s.turn(chat.id, "due");
    expect(seen.map((c) => [c.provider, c.permissionMode])).toEqual([
      ["mistral", "acceptEdits"],
      ["mistral", "acceptEdits"],
    ]);
    // The second turn resumes the session the first one opened.
    expect(seen[0]!.session?.nativeId).toBeUndefined();
    expect(seen[1]!.session?.nativeId).toBe(`vibe-${chat.id}`);
    expect(s.db.turns(chat.id).map((t) => t.checkpoint?.kind)).toEqual(["mistral-assistant", "mistral-assistant"]);
    expect(s.db.session(chat.id, "mistral", s.root)).toMatchObject({ nativeId: `vibe-${chat.id}`, runtimeSignature: "mistral:acp" });
  });

  it("is stopped and sent on with «Interrompi e invia», its next turn resuming the same session", async () => {
    const seen: ProviderContext[] = [];
    const s = await core(async (c) => {
      seen.push(c);
      if (c.text !== "lungo") return vibe(c);
      new TurnEmitter(c).session(`vibe-${c.conversationId}`, c.model);
      // Vibe takes no steer: the adapter's Stop cancels the prompt and the turn ends interrupted.
      await new Promise<void>((_, reject) =>
        c.signal.addEventListener("abort", () => reject(new ProviderInterrupted("Mistral Vibe turn interrupted")), { once: true }),
      );
    });
    const chat = await s.create("mistral", { permissions: { mistral: "fullAccess" } });
    await s.engine.request({ method: "run.start", conversationId: chat.id, text: "lungo" });
    await until(() => seen.length === 1 && s.engine.conversations.get(chat.id)?.state === "running", "the long turn");
    const running = s.engine.conversations.get(chat.id)!;
    expect(running).toMatchObject({ canInterruptAndSend: true, canSteer: false });
    const queued = (await s.engine.request({
      method: "queue.add",
      id: randomUUID(),
      conversationId: chat.id,
      text: "cambia rotta",
      attachments: [],
      selection: { provider: "mistral", model: "mistral-5-0-nano" },
    })) as QueuedMessage;
    const sent = (await s.engine.request({
      method: "queue.send",
      conversationId: chat.id,
      id: queued.id,
      revision: queued.revision,
      mode: "interrupt_and_send",
      expectedRunId: running.runId!,
    })) as QueuedMessage;
    expect(sent).toMatchObject({ state: "sent", delivery: "new_turn" });
    await idle(s.engine);
    const next = seen.find((c) => c.text.includes("cambia rotta"))!;
    expect(next.session?.nativeId).toBe(`vibe-${chat.id}`);
    expect(next.text).toContain("interrupted your previous turn early");
    expect(s.engine.conversations.get(chat.id)!.canInterruptAndSend).toBeFalsy();
  });

  it("hands the next turn the agents its subagents ran: a message to one stays the same execution", async () => {
    const seen: ProviderContext[] = [];
    const child = "child-6babeb9f713949bb067262cf";
    const s = await core(async (c) => {
      seen.push(c);
      const e = new TurnEmitter(c);
      const session = c.session?.nativeId ?? `vibe-${c.conversationId}`;
      e.session(session, c.model);
      // Vibe's `agents.spawn`, its child session as the task (mistral-normalizer.ts), its end read from that session.
      if (seen.length === 1) {
        e.start("spawn", "tool", "ciao-1", "", { itemId: "effect-a3cc" }, { activity: { kind: "agent", tool: "agents.spawn", taskId: child, agentStatus: "completed", resolution: "provider", background: true } });
        e.complete("spawn");
      }
      e.start("a", "assistant", "Answer", "ok");
      e.complete("a");
      e.nativeTurn({ sessionId: session, threadId: session }, { kind: "mistral-assistant", id: `assistant-${randomUUID()}` });
    });
    const chat = await s.create("mistral");
    await s.turn(chat.id, "spawn ciao-1");
    await s.turn(chat.id, "write to ciao-1 again");
    const [agent] = s.db.executions(chat.id);
    expect(seen[0]!.agents).toEqual([]);
    expect(seen[1]!.agents).toEqual([
      { agentId: agent!.id, name: "ciao-1", taskId: child, toolUseIds: ["effect-a3cc"], kind: "agent", activationId: agent!.activations.at(-1)!.id },
    ]);
  });

  it("forks natively at the boundary its turn named", async () => {
    const s = await core(async (c) => vibe(c));
    const chat = await s.create("mistral");
    const { turnId } = await s.turn(chat.id, "uno");
    const [done] = s.db.turns(chat.id);
    expect(done!.checkpoint).toEqual({ kind: "mistral-assistant", id: expect.stringMatching(/^assistant-[0-9a-f-]{36}$/) });
    const op = (await s.engine.request({ method: "fork.create", conversationId: chat.id, turnId, mode: "current", requestId: randomUUID() })) as ForkOperation;
    await until(() => s.natives.length, "the native fork");
    expect(s.natives).toEqual([expect.objectContaining({ provider: "mistral", sourceSessionId: `vibe-${chat.id}`, checkpoint: done!.checkpoint })]);
    expect(op.conversation.provider).toBe("mistral");
  });

  it("is a Bot with full access, told Vibe's own question tool", async () => {
    const seen: ProviderContext[] = [];
    const s = await core(async (c) => {
      seen.push(c);
      vibe(c);
    });
    const bot = (await s.engine.request({
      method: "bot.create",
      profile: { name: "Vibe" },
      selection: { provider: "mistral", model: "mistral-5-0-nano", effort: "", fast: false },
    })) as Conversation;
    expect(bot.permissions).toMatchObject({ mistral: "fullAccess" });
    await s.turn(bot.id, "ciao");
    expect(seen[0]).toMatchObject({ provider: "mistral", permissionMode: "fullAccess", bot: true });
    expect(seen[0]!.instruction).toContain("use the native ask_user_question tool");
  });
});

describe("Mistral Vibe in Orchestra, both ways", () => {
  it("is started as a worker, starts chats itself over cadrega_orchestra, and copies itself at its boundary", async () => {
    const seen: ProviderContext[] = [];
    const s = await core(async (c, o) => {
      seen.push(c);
      if (c.text === "delega a vibe")
        await o.call(c.conversationId, "orchestra_start", { key: "v", title: "Vibe", prompt: "lavora", provider: "mistral", model: "mistral-5-0-nano" });
      else if (c.text === "delega a codex")
        await o.call(c.conversationId, "orchestra_start", { key: "c", title: "Codex", prompt: "lavora", provider: "codex", model: "gpt" });
      else if (c.text === "copiati") await o.call(c.conversationId, "orchestra_start", { key: "f", title: "Copia", prompt: "lavora", context: "fork" });
      vibe(c);
    });

    // A Codex director starts a Mistral Vibe worker.
    const director = await s.create("codex", { permissions: { codex: "fullAccess" } });
    await s.engine.request({ method: "run.start", conversationId: director.id, text: "delega a vibe" });
    const worker = await until(() => children(s.engine, director.id).find((c) => c.orchestra!.report?.read), "the Mistral worker's answer");
    expect(worker).toMatchObject({ provider: "mistral", model: "mistral-5-0-nano" });
    expect(seen.find((c) => c.conversationId === worker.id)).toMatchObject({ provider: "mistral", permissionMode: expect.any(String) });
    await idle(s.engine);

    // A Mistral Vibe director starts a Codex worker: its turn holds cadrega_orchestra, which Vibe reaches over HTTP MCP.
    const vibeDirector = await s.create("mistral", { permissions: { mistral: "fullAccess" } });
    await s.turn(vibeDirector.id, "prima");
    await s.engine.request({ method: "run.start", conversationId: vibeDirector.id, text: "delega a codex" });
    const codex = await until(() => children(s.engine, vibeDirector.id).find((c) => c.orchestra!.key === "c" && c.orchestra!.report?.read), "the Codex worker's answer");
    expect(codex.provider).toBe("codex");
    const asked = seen.find((c) => c.conversationId === vibeDirector.id && c.text === "delega a codex")!;
    expect(asked.orchestra).toEqual({ url: "http://127.0.0.1:1/mcp", token: vibeDirector.id });
    expect(mistralMcp(asked)).toContainEqual({
      type: "http",
      name: "cadrega_orchestra",
      url: "http://127.0.0.1:1/mcp",
      headers: [{ name: "Authorization", value: `Bearer ${vibeDirector.id}` }],
    });
    await idle(s.engine);

    // A copy of itself: forked natively at its last finished turn's mistral-assistant boundary.
    const before = s.db.turns(vibeDirector.id).at(-1)!;
    await s.engine.request({ method: "run.start", conversationId: vibeDirector.id, text: "copiati" });
    const copy = await until(() => children(s.engine, vibeDirector.id).find((c) => c.orchestra!.key === "f" && c.orchestra!.report?.read), "the copy's answer");
    expect(copy.provider).toBe("mistral");
    expect(s.natives).toContainEqual(expect.objectContaining({ provider: "mistral", sourceSessionId: `vibe-${vibeDirector.id}`, checkpoint: before.checkpoint }));
    expect(before.checkpoint?.kind).toBe("mistral-assistant");
    await idle(s.engine);
  });
});

describe("Mistral Vibe's names, jobs, commands and folders", () => {
  it("runs jobs and is named Mistral Vibe", () => {
    expect(jobRunner("mistral")).toEqual({ runs: true });
    expect(providerLabel("mistral")).toBe("Mistral Vibe");
    expect(providerName("mistral")).toBe("Mistral Vibe");
  });

  it("offers Vibe's commands and the person's own Vibe skills", async () => {
    const home = await mkdtemp(join(tmpdir(), "cadrega-mistral-home-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    await mkdir(join(home, ".vibe/skills/rilascia"), { recursive: true });
    await writeFile(join(home, ".vibe/skills/rilascia/SKILL.md"), "---\nname: rilascia\ndescription: Prepare a release.\n---\n");
    const listed = await listComposerCommands({ provider: "mistral", home });
    expect(listed.commands.filter((c) => c.kind === "native").map((c) => c.command)).toEqual(["/compact", "/retry", "/usage", "/reload"]);
    expect(listed.commands).toContainEqual(expect.objectContaining({ id: "rilascia", kind: "skill", source: "user", description: "Prepare a release." }));
    // Another provider does not read Vibe's skills.
    expect((await listComposerCommands({ provider: "grok", home })).commands.some((c) => c.id === "rilascia")).toBe(false);
  });

  it("keeps clones out of its session folder, shared by every Cadrega of the account", () => {
    const home = "/Users/someone";
    const data = join(home, "Library", "Cadrega");
    expect(providerHomes(data, {}, home).mistral).toBe(join(home, ".cadrega", "mistral"));
    expect(providerHomes(data, { CADREGA_MISTRAL_DIR: "/srv/vibe" }, home).mistral).toBe("/srv/vibe");
    expect(destinationReserved(data, {}, home)).toContainEqual({ path: join(home, ".cadrega", "mistral") });
  });
});
