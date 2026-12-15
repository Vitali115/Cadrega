/**
 * Orchestra on large trees, end to end in the real engine (research history-orchestra-v2/
 * 02-orchestra-scale-and-multidevice.md §§1, 5, 6.4): the tokens a new session is issued (compact,
 * bounded pages: `listVersion` 2), the tree memory of a fresh session over 60 live chats (every one
 * accounted for, masked), its recall once after a compaction, a worktree of Orchestra's own without
 * a fork (bound, checked before each turn, kept across a restart), and a started chat's live
 * question that goes into its starter's turn only while it is still the one to give.
 *
 * Fake adapters; the real archive with every method the production client exposes; a stand-in of
 * the MCP authority that, as the real one, names each call by the owner its token was issued to.
 */
import { expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { orchestraSettingsSchema, type Conversation, type Item, type OrchestraSettings } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { git } from "../../workspace/src/git";
import { Engine } from "./engine";
import { parseOrchestraCall, type OrchestraOwner, type OrchestraToolName, type OrchestraToolRunner } from "./orchestra-mcp";
import { PAGE_BYTES, resultBytes } from "./orchestra-pages";
import { PACE, children, cleanup, held, say, until } from "./orchestra.harness";
import { planTreeMemory } from "./work-compose";
import { scrubTreeMemory } from "./session-bridge";

const KEY = "sk-ant-api03-" + "Q".repeat(95);

function fullStorage(db: Database): AsyncPersistence {
  return new Proxy({} as AsyncPersistence, {
    get: (_target, key) => {
      const value = (db as unknown as Record<PropertyKey, unknown>)[key];
      return typeof value === "function" ? async (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(db, args) : undefined;
    },
  });
}

/** The MCP authority as the real one: a call is its token's owner's, as it was issued (listVersion and all). */
function issuingMcp() {
  let runner: OrchestraToolRunner | undefined;
  const owners = new Map<string, OrchestraOwner>();
  return {
    owners,
    call: (conversationId: string, name: OrchestraToolName, args: Record<string, unknown> = {}) =>
      runner!(owners.get(conversationId) ?? { conversationId }, name, parseOrchestraCall(name, args).args as never, new AbortController().signal, { raw: args }) as Promise<any>,
    mcp: {
      issue: (owner: OrchestraOwner) => {
        owners.set(owner.conversationId, owner);
        return { access: { url: "http://127.0.0.1:1/mcp", token: owner.conversationId }, revoke() {} };
      },
      bind: (run: OrchestraToolRunner) => void (runner = run),
      offer: () => {},
    },
  };
}
type Mcp = ReturnType<typeof issuingMcp>;

async function setup(
  script: (c: ProviderContext, o: Mcp, h: { engine: Engine; parent?: string }) => Promise<void>,
  settings: Partial<OrchestraSettings> = {},
  extra: Partial<ConstructorParameters<typeof Engine>[2]> = {},
  root?: string,
) {
  root ??= await mkdtemp(join(realpathSync(tmpdir()), "cadrega-scale-"));
  const db = new Database(join(root, "test.sqlite"));
  db.recover();
  const o = issuingMcp();
  const seen: ProviderContext[] = [];
  const values = orchestraSettingsSchema.parse({ enabled: true, ...settings });
  const state: { engine: Engine; parent?: string } = {} as never;
  const run: Adapter = async (c) => {
    seen.push(c);
    await script(c, o, state);
  };
  const make = () =>
    new Engine(fullStorage(db), { codex: run, claude: run }, {
      defaultCwd: root,
      orchestraMcp: o.mcp,
      orchestraPace: PACE,
      orchestraSettings: { get: async () => values, save: async (v: OrchestraSettings) => void Object.assign(values, v) },
      history: () => ({ instruction: "Use the scoped history CLI", env: {}, revoke() {} }),
      ...extra,
    } as ConstructorParameters<typeof Engine>[2]);
  state.engine = make();
  await state.engine.init();
  const h = {
    root,
    db,
    o,
    seen,
    state,
    get engine() {
      return state.engine;
    },
    async restart() {
      await state.engine.close();
      state.engine = make();
      await state.engine.init();
    },
  };
  cleanup.push(async () => {
    await state.engine.close();
    db.close();
    await rm(root!, { recursive: true, force: true });
  });
  return h;
}
type H = Awaited<ReturnType<typeof setup>>;

const chat = (h: H, cwd = h.root) =>
  h.engine.request({ method: "conversation.create", title: "Direttore", cwd, provider: "codex", permissions: { codex: "fullAccess", claude: "fullAccess" } }) as Promise<Conversation>;
async function turn(h: H, id: string, text: string, provider?: "codex" | "claude") {
  if (provider && h.engine.conversations.get(id)?.provider !== provider)
    await h.engine.request({ method: "conversation.configure", conversationId: id, provider, model: "", effort: "", fast: false });
  await h.engine.request({ method: "run.start", conversationId: id, text });
  await h.engine.runs.get(id)?.done;
  await h.engine.flush();
  return h.seen.filter((c) => c.conversationId === id).at(-1)!;
}

it("a new session lists in compact bounded pages, and a fresh session's tree memory accounts for all 60 live chats, masked, recalled once after a compaction", async () => {
  const gates = new Map<string, () => void>();
  const lists: any[] = [];
  const h = await setup(async (c, o, s) => {
    if (c.conversationId !== s.parent) {
      // Every started chat stays at work: live for the whole test.
      await held(c, gates, c.conversationId).catch(() => {});
      return;
    }
    if (c.text === "avvia") {
      for (let i = 0; i < 60; i++) await o.call(c.conversationId, "orchestra_start", { key: `parte-${i}`, title: `Parte ${i}`, prompt: `fai la parte ${i}` });
      lists.push(await o.call(c.conversationId, "orchestra_list", {}));
      return say(c, "r", "avviate");
    }
    if (c.text.endsWith("compatta")) {
      const out = new TurnEmitter(c);
      out.session(c.session?.nativeId ?? "native-claude-x");
      out.start("compact", "tool", "Contesto compattato", "", {}, { activity: { kind: "compaction" } } as never);
      out.complete("compact");
      return say(c, "r", "compattato");
    }
    const out = new TurnEmitter(c);
    out.session(c.session?.nativeId ?? `native-${c.provider}-parent`);
    out.start("r", "assistant", "Answer", "ok");
    out.complete("r");
  }, { parallel: 0, total: 0, depth: 0, wakes: 0 });
  const parent = await chat(h);
  h.state.parent = parent.id;
  await turn(h, parent.id, "avvia");
  // The token of the new session: compact, bounded pages.
  expect(h.o.owners.get(parent.id)).toMatchObject({ conversationId: parent.id, listVersion: 2 });
  expect(lists[0].page).toBeDefined();
  expect(resultBytes(lists[0])).toBeLessThanOrEqual(PAGE_BYTES);
  await until(() => children(h.engine, parent.id).length === 60 && gates.size === 60, "60 chats at work", 15_000);

  // Durable goals with a key pasted in: never carried to a model.
  h.engine.conversations.set(parent.id, {
    ...h.engine.conversations.get(parent.id)!,
    work: { rev: 3, goal: `Rilascio con ${KEY}`, milestones: [{ id: "m1", title: "Integrazione", status: "in_progress" }], decisions: ["Un solo writer per file"], updatedAt: Date.now() },
  });
  const fresh = await turn(h, parent.id, "riprendi", "claude");
  expect(fresh.session).toBeNull();
  const cur = h.engine.conversations.get(parent.id)!;
  const plan = planTreeMemory(cur, children(h.engine, parent.id), h.engine.orchestra.scoresOf(parent.id), { jobs: [], asks: [], fallbackTitle: cur.title });
  expect(plan).toBeDefined();
  const entries = [...plan!.rendered, ...plan!.omitted].filter((e) => e.kind === "chat");
  // 60/60: every live chat is a row or is counted in the footer, none is lost.
  expect(entries).toHaveLength(60);
  expect(entries.filter((e) => e.live)).toHaveLength(60);
  const masked = scrubTreeMemory(plan!.text).text;
  expect(fresh.instruction).toContain(masked);
  expect(fresh.instruction).not.toContain(KEY);
  expect(fresh.instruction).toContain(`Omitted: chats ${plan!.omitted.filter((e) => e.kind === "chat").length}`);
  expect(Array.from(masked).length).toBeLessThanOrEqual(1400);

  // The same binding compacts its context: once more, in the turn's text, and not the turn after.
  await turn(h, parent.id, "lavora e compatta");
  const recalled = await turn(h, parent.id, "e ora");
  expect(recalled.session).not.toBeNull();
  expect(recalled.bridgePrefix).toContain("[Cadrega tree memory — read-only context, recalled once after this session compacted its context]");
  expect(recalled.bridgePrefix).not.toContain(KEY);
  expect(recalled.instruction).not.toContain("[Cadrega tree memory");
  expect(recalled.text.endsWith("e ora")).toBe(true);
  const after = await turn(h, parent.id, "ancora");
  expect(after.bridgePrefix).toBeUndefined();
  for (const release of gates.values()) release();
});

it("a worktree of Orchestra's own without a fork: a clean checkout bound to its chat, checked before every turn, kept across a restart", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "cadrega-scale-wt-"));
  const project = join(root, "progetto");
  await mkdir(project);
  await git(project, ["init", "-b", "main"]);
  await git(project, ["config", "user.name", "Test"]);
  await git(project, ["config", "user.email", "test@invalid.example"]);
  await writeFile(join(project, "file.txt"), "base\n");
  await git(project, ["add", "."]);
  await git(project, ["commit", "-m", "base"]);
  // Dirty work of the person's: never copied into the worktree.
  await writeFile(join(project, "bozza.txt"), "non mia\n");
  const cwds: string[] = [];
  const h = await setup(async (c, o, s) => {
    if (c.conversationId === s.parent) {
      if (c.text === "delega") await o.call(c.conversationId, "orchestra_start", { key: "wt", title: "Nel worktree", prompt: "lavora nel worktree", workspace: "worktree" });
      return say(c, "r", "ok");
    }
    cwds.push(c.cwd);
    await writeFile(join(c.cwd, "lavoro.txt"), "fatto\n");
    const out = new TurnEmitter(c);
    out.session(c.session?.nativeId ?? "native-wt");
    out.start("r", "assistant", "Answer", "fatto nel worktree");
    out.complete("r");
  }, {}, { defaultCwd: project, forks: { root: join(root, "worktrees"), native: async () => "unused" } }, root);
  const parent = await chat(h, project);
  h.state.parent = parent.id;
  await turn(h, parent.id, "delega");
  const child = await until(() => children(h.engine, parent.id).find((c) => c.orchestra?.report?.status === "completed"), "the worktree chat's answer");
  const worktrees = realpathSync(join(root, "worktrees"));
  expect(child.cwd).toBe(join(worktrees, `cadrega-orch-${child.id}`));
  expect(child.projectCwd).toBe(realpathSync(project));
  expect(child.forkOperationId).toBeUndefined();
  expect(cwds[0]).toBe(child.cwd);
  expect((await git(child.cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim()).toMatch(/^cadrega\/orch-wt-[0-9a-f]{12}$/);
  expect(existsSync(join(child.cwd, "bozza.txt"))).toBe(false);
  expect(existsSync(join(project, "lavoro.txt"))).toBe(false);
  const manifest = JSON.parse(await readFile(join(worktrees, ".cadrega-orchestra", `${child.id}.json`), "utf8"));
  expect(manifest).toMatchObject({ id: child.id, parentId: parent.id, key: "wt", state: "bound", worktree: child.cwd });

  // A restart reconciles it as bound, and the next turn works in the same checkout.
  await h.restart();
  await turn(h, child.id, "ancora");
  expect(h.db.turns(child.id).at(-1)?.status).toBe("completed");
  expect(cwds.at(-1)).toBe(child.cwd);
  expect(JSON.parse(await readFile(join(worktrees, ".cadrega-orchestra", `${child.id}.json`), "utf8")).state).toBe("bound");

  // A checkout that is no longer the one made for it: the turn does not run there, nothing is recreated.
  await rm(join(child.cwd, ".git"), { force: true });
  const before = cwds.length;
  await turn(h, child.id, "di nuovo");
  expect(cwds).toHaveLength(before);
  expect(h.db.turns(child.id).at(-1)?.status).toBe("failed");
  const said = h.db.page(child.id, undefined, 200).items.filter((i: Item) => i.kind === "notice").at(-1)!;
  expect(said.text).toContain("Worktree Orchestra non verificabile");
});

const QUESTION = { title: "Domanda", detail: "", questions: [{ id: "q1", question: "Quale branch uso?", options: ["main", "dev"] }] };

it("a live question goes into the starter's turn as soon as that turn can take a steer, and only while it is still open", async () => {
  for (const personFirst of [false, true]) {
    const steered: string[] = [];
    const got: unknown[] = [];
    let childId = "";
    const h = await setup(async (c, o, s) => {
      if (c.conversationId !== s.parent) {
        childId = c.conversationId;
        got.push((await c.approve(QUESTION)).answers);
        return say(c, "r", "risposto");
      }
      if (c.text !== "delega") return say(c, "r", "visto");
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito con domanda" });
      const open = () => [...s.engine.approvals.values()].find((a) => a.data.conversationId === childId);
      await until(() => open(), "the started chat's question");
      if (personFirst) {
        // The person answers first, in that chat: the agent's chance has gone.
        const q = open()!.data;
        await s.engine.request({ method: "approval.resolve", conversationId: q.conversationId, runId: q.runId, id: q.id, allow: true, answers: { q1: ["main"] }, skipped: [], details: "", attachments: [] });
        await until(() => got.length === 1, "the person's answer");
      }
      // Only now can this turn take a steer (`canSteerChanged`): the question is looked at again.
      let took!: () => void;
      const taken = new Promise<void>((r) => (took = r));
      c.registerSteer!(async (input) => {
        steered.push(input.text);
        took();
        return { delivery: "provider" as const };
      });
      if (!personFirst) {
        await taken;
        await o.call(c.conversationId, "orchestra_answer", { to: "a", answers: ["dev"] });
        await until(() => got.length === 1, "the agent's answer");
      } else await new Promise((r) => setTimeout(r, 300));
      say(c, "r", "fatto");
    }, { answers: "starter" });
    const parent = await chat(h);
    h.state.parent = parent.id;
    await turn(h, parent.id, "delega");
    await until(async () => {
      await h.engine.flush();
      return !h.engine.runs.size;
    }, "every turn to end");
    if (!personFirst) {
      expect(steered).toHaveLength(1);
      expect(steered[0]).toContain('"A" (key a), a chat you started, is asking a question');
      expect(steered[0]).toContain("Quale branch uso?");
      expect(got[0]).toEqual({ q1: ["dev"] });
    } else {
      expect(steered.filter((t) => t.includes("is asking a question"))).toEqual([]);
      expect(got[0]).toEqual({ q1: ["main"] });
      // Nor a turn of its own for a question already closed.
      expect(h.seen.filter((c) => c.conversationId === parent.id && c.text.includes("is asking a question"))).toEqual([]);
    }
  }
});
