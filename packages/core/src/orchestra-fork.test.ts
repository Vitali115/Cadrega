/**
 * Orchestra: what the chats of a tree ask the person, kept on its first chat,
 * and forks of a chat that started chats, which bring copies of them along or
 * leave them with the original (docs/orchestra.md, «Le domande» and «Fork di
 * una chat che ne ha avviate»). The real engine, fake adapters.
 */
import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import type { Workspace } from "../../workspace/src/client";
import {
  orchestraSettingsSchema,
  type Conversation,
  type ForkOperation,
  type Item,
  type OrchestraSettings,
  type OrchestraTreeState,
  type Push,
} from "@cadrega/contracts";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { ProviderFailure } from "../../providers/src/failure";
import {
  cleanup,
  fakeMcp,
  PACE,
  STORAGE,
  open,
  setup,
  chat,
  page,
  executions,
  say,
  until,
  idle,
  children,
  held,
  task,
  type Fake,
} from "./orchestra.harness";
import { approvalSubject, shownStopTarget } from "@cadrega/contracts";

/** Wire 4: what a page names with a Stop or an answer, from the chat and the requests as this core holds them. */
const openSubject = (e: { approvals: Map<string, { data: { id: string; conversationId: string; runId: string } }> }, id: string) => approvalSubject([...e.approvals.values()].map((p) => p.data), id);

const QUESTION = {
  title: "Domanda",
  detail: "",
  questions: [
    { id: "q1", question: "Quale branch uso?", options: ["main", "dev"] },
  ],
};
const LEAVE = { title: "Bash", detail: "rm -rf build" };

/** A started chat that asks the person: "domanda" a question, "permesso" leave; "nidifica" starts one that asks. */
const asking = async (c: ProviderContext, o: Fake) => {
  const words = task(c) || c.text;
  if (c.text === "delega") {
    await o.call(c.conversationId, "orchestra_start", {
      key: "nidi",
      title: "Nidificata",
      prompt: "nidifica",
    });
    await o.call(c.conversationId, "orchestra_start", {
      key: "perm",
      title: "Permesso",
      prompt: "permesso",
    });
  } else if (words === "nidifica")
    await o.call(c.conversationId, "orchestra_start", {
      key: "dom",
      title: "Domanda",
      prompt: "domanda",
    });
  else if (words === "domanda") {
    // A native session: a question it asks is kept for a new turn if the app dies meanwhile.
    new TurnEmitter(c).session(c.session?.nativeId ?? `native-${c.conversationId}`);
    const got = await c.approve(QUESTION);
    say(c, "r", `risposto ${JSON.stringify(got.answers ?? {})}`);
  } else if (words === "permesso") {
    const got = await c.approve(LEAVE);
    say(c, "r", got.allow ? "permesso avuto" : "permesso negato");
  }
};

const treeOf = async (engine: { request(cmd: any): Promise<unknown> }, id: string) =>
  ((await engine.request({ method: "orchestra.chats", conversationId: id })) as { tree: OrchestraTreeState }).tree;

/** The conversation events of one chat among the pushes. */
const conversationPushes = (pushes: Push[], id: string) =>
  pushes.flatMap((push) =>
    push.type === "events"
      ? push.events.flatMap((event) =>
          event.type === "conversation" && event.conversation.id === id ? [event.conversation as Conversation] : [],
        )
      : [],
  );

it("keeps what the chats of a tree ask the person on its first chat, at any depth, until each is answered", async () => {
  const { engine, root, pushes } = await setup(asking, { answers: "starter" });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const asks = await until(
    () => (engine.conversations.get(parent.id)!.orchestraAsks?.length === 2 ? engine.conversations.get(parent.id)!.orchestraAsks : undefined),
    "two asks on the first chat",
  );
  const nested = children(engine, parent.id).find((c) => c.orchestra!.key === "nidi")!;
  const deep = children(engine, nested.id)[0]!;
  const leave = children(engine, parent.id).find((c) => c.orchestra!.key === "perm")!;
  // The oldest first; the question of a chat two levels down is there, offered to its starter's agent
  // (answers: "starter") and shown all the same; a permission is never offered.
  expect([...asks].sort((a, b) => a.at - b.at)).toEqual(asks);
  expect(asks.find((a) => a.chat === deep.id)).toMatchObject({
    kind: "question",
    question: "Quale branch uso?",
    offered: true,
    approval: expect.any(String),
  });
  const permission = asks.find((a) => a.chat === leave.id)!;
  expect(permission).toMatchObject({ kind: "permission", question: "Bash: rm -rf build", approval: expect.any(String) });
  expect(permission.offered).toBeUndefined();
  // The panels read them in the tree's state, from any chat of the tree.
  expect((await treeOf(engine, parent.id)).asks).toEqual(asks);
  expect((await treeOf(engine, deep.id)).asks).toEqual(asks);
  // Each change is one conversation push of the first chat, and nothing comes while nothing changes.
  const before = conversationPushes(pushes, parent.id).length;
  await new Promise((r) => setTimeout(r, 150));
  expect(conversationPushes(pushes, parent.id).length).toBe(before);
  // The person allows the permission: that ask goes, in one push of the first chat.
  await engine.request({ method: "approval.resolve", ...openSubject(engine, permission.approval!), id: permission.approval!, allow: true });
  await until(() => engine.conversations.get(parent.id)!.orchestraAsks?.length === 1, "the permission's ask to go");
  const changed = conversationPushes(pushes, parent.id).slice(before).filter((c) => (c.orchestraAsks?.length ?? 0) === 1);
  expect(changed).toHaveLength(1);
  // The person answers the question before the starter's agent does: it goes too.
  const question = asks.find((a) => a.chat === deep.id)!;
  await engine.request({ method: "approval.resolve", ...openSubject(engine, question.approval!), id: question.approval!, allow: true, answers: { q1: "main" } });
  await until(() => !engine.conversations.get(parent.id)!.orchestraAsks, "the question's ask to go");
  expect((await treeOf(engine, parent.id)).asks).toBeUndefined();
  await idle(engine);
});

it("shows an ask on the first chat in the same push as the asking chat's own state, before the approval is told, and drops it as it is resolved", async () => {
  const { engine, root, pushes } = await setup(asking);
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const leave = await until(() => children(engine, parent.id).find((c) => c.orchestra!.key === "perm" && c.state === "approval"), "the permission");
  const approval = await until(
    () => engine.conversations.get(parent.id)!.orchestraAsks?.find((a) => a.chat === leave.id)?.approval,
    "the permission's ask",
  );
  const events = (push: Push) => (push.type === "events" ? push.events : []);
  const asksIn = (push: Push) =>
    events(push).find((e) => e.type === "conversation" && e.conversation.id === parent.id && e.conversation.orchestraAsks?.some((a) => a.approval === approval));
  const shown = pushes.findIndex((push) => asksIn(push));
  const told = pushes.findIndex((push) => push.type === "approvals" && push.approvals.some((a) => a.id === approval));
  // One flush carries the chat's own state and its first chat's ask; the approval is told right after.
  expect(shown).toBeGreaterThanOrEqual(0);
  expect(events(pushes[shown]!).some((e) => e.type === "conversation" && e.conversation.id === leave.id && e.conversation.state === "approval")).toBe(true);
  expect(told).toBeGreaterThan(shown);
  const before = pushes.length;
  await engine.request({ method: "approval.resolve", ...openSubject(engine, approval), id: approval, allow: true });
  await until(() => !engine.conversations.get(parent.id)!.orchestraAsks?.some((a) => a.approval === approval), "the ask to go");
  await until(() => leave.id && engine.conversations.get(leave.id)!.orchestra!.report, "the chat's turn to end");
  await engine.flush();
  const later = pushes.slice(before);
  const gone = later.findIndex((push) =>
    events(push).some((e) => e.type === "conversation" && e.conversation.id === parent.id && !e.conversation.orchestraAsks?.some((a) => a.approval === approval)),
  );
  const ended = later.findIndex((push) => events(push).some((e) => e.type === "turn.completed" && e.conversationId === leave.id));
  // Gone as soon as it is resolved: before the chat that asked has even ended its turn.
  expect(gone).toBeGreaterThanOrEqual(0);
  expect(gone).toBeLessThan(ended);
});

it("drops what a chat asked when it is stopped or detached, and gives a detached chat the asks of its own chats", async () => {
  const { engine, root } = await setup(asking);
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => engine.conversations.get(parent.id)!.orchestraAsks?.length === 2, "two asks");
  const nested = children(engine, parent.id).find((c) => c.orchestra!.key === "nidi")!;
  const deep = children(engine, nested.id)[0]!;
  const leave = children(engine, parent.id).find((c) => c.orchestra!.key === "perm")!;
  // A question left to the person (the default) is not offered.
  expect(engine.conversations.get(parent.id)!.orchestraAsks!.find((a) => a.chat === deep.id)!.offered).toBeUndefined();
  // Stopped: its permission is asked no more.
  await engine.request({ method: "orchestra.stop", conversationId: leave.id });
  await until(
    () => engine.conversations.get(parent.id)!.orchestraAsks?.every((a) => a.chat !== leave.id),
    "the stopped chat's ask to go",
  );
  // Detached: the chat it started asks the detached chat now, the first chat of their tree.
  await engine.request({ method: "orchestra.detach", conversationId: nested.id });
  expect(engine.conversations.get(parent.id)!.orchestraAsks).toBeUndefined();
  expect(engine.conversations.get(nested.id)!.orchestraAsks).toEqual([
    expect.objectContaining({ chat: deep.id, kind: "question" }),
  ]);
  expect((await treeOf(engine, deep.id)).asks).toHaveLength(1);
  // Its turn ends (stopped by the person in its own chat): nothing is asked any more.
  await engine.request({ method: "run.cancel", conversationId: deep.id, target: shownStopTarget(engine.conversations.get(deep.id)!)! });
  await until(() => !engine.conversations.get(nested.id)!.orchestraAsks, "the ended turn's ask to go");
  await idle(engine);
});

it("keeps a started chat's question across a restart as long as its approval, and never a permission", async () => {
  const first = await setup(asking);
  const parent = await chat(first.engine, first.root);
  await first.engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => first.engine.conversations.get(parent.id)!.orchestraAsks?.length === 2, "two asks");
  await first.engine.flush();
  // The app dies here: its journal, as it was, is all the next start has.
  const root = await mkdtemp(join(tmpdir(), "cadrega-orchestra-crash-"));
  const copy = new Database(join(root, "test.sqlite"));
  for (const c of first.engine.conversations.values())
    for (let after = 0; ; ) {
      const events = first.db.journal(c.id, after, 1000);
      if (!events.length) break;
      copy.append(events);
      after = events.at(-1)!.seq;
    }
  copy.close();
  // Not taken up again by itself: a chat that goes on in a new turn leaves the old question behind.
  const settings = orchestraSettingsSchema.parse({ enabled: true, resume: false });
  const second = await open(root, asking, settings);
  cleanup.push(async () => {
    await second.engine.close();
    second.db.close();
    await rm(root, { recursive: true, force: true });
  });
  const deep = [...second.engine.conversations.values()].find((c) => c.orchestra?.key === "dom")!;
  // The question's approval came back for a new turn; the permission's did not.
  const kept = second.engine.conversations.get(parent.id)!.orchestraAsks!;
  expect(kept).toEqual([expect.objectContaining({ chat: deep.id, kind: "question" })]);
  expect(second.engine.approvals.has(kept[0]!.approval!)).toBe(true);
  // Answered after the restart: its new turn goes on with the answer, and the first chat shows it no more.
  await second.engine.request({ method: "approval.resolve", ...openSubject(second.engine, kept[0]!.approval!), id: kept[0]!.approval!, allow: true, answers: { q1: "dev" } });
  await until(() => !second.engine.conversations.get(parent.id)!.orchestraAsks, "the answered question to go");
});

/* ------------------------------------------------------------------ Forks */

/**
 * The harness's engine with forks: a workspace that records nothing, native
 * forks the test counts, holds or fails, and a restart on the same database.
 */
async function forking(
  adapter: (c: ProviderContext, o: Fake) => Promise<void>,
  overrides: Partial<OrchestraSettings> = {},
  nativeMs = 15,
  hooks: {
    native?: (session: string) => Promise<void>;
    forkHistory?: (op: ForkOperation) => void;
    settings?: () => Promise<void>;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-orchestra-fork-"));
  const settings = orchestraSettingsSchema.parse({ enabled: true, ...overrides });
  const natives = { calls: [] as Array<{ session: string; cwd: string }>, busy: 0, most: 0, fail: false };
  const workspace = {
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
  const pushes: Push[] = [];
  let current: { engine: Engine; db: Database } | undefined;
  const start = async () => {
    const db = new Database(join(root, "test.sqlite"));
    db.recover();
    const storage = Object.fromEntries(
      [...STORAGE, "forkPoint", "forkHistory"].map((method) => [
        method,
        async (...args: any[]) => {
          if (method === "forkHistory") hooks.forkHistory?.(args[0]);
          return (db as any)[method](...args);
        },
      ]),
    ) as AsyncPersistence;
    const orchestra = fakeMcp();
    const run: Adapter = (c) => adapter(c, orchestra);
    const engine = new Engine(
      storage,
      { codex: run, claude: run },
      {
        defaultCwd: root,
        orchestraMcp: orchestra.mcp,
        orchestraPace: PACE,
        orchestraSettings: {
          get: async () => {
            await hooks.settings?.();
            return settings;
          },
          save: async (value) => void Object.assign(settings, value),
        },
        history: () => ({ instruction: "", env: {}, revoke() {} }),
        workspaceService: workspace,
        forks: {
          root: join(root, "forks"),
          native: async (seed, cwd) => {
            natives.busy++;
            natives.most = Math.max(natives.most, natives.busy);
            try {
              await hooks.native?.(seed.sourceSessionId);
              await new Promise((r) => setTimeout(r, nativeMs));
              if (natives.fail) throw new Error("native fork failed (test)");
            } finally {
              natives.busy--;
            }
            natives.calls.push({ session: seed.sourceSessionId, cwd });
            return `native-fork-${natives.calls.length}`;
          },
        },
      },
    );
    await engine.init();
    engine.listeners.add((push) => void pushes.push(push));
    current = { engine, db };
    return current;
  };
  const { engine, db } = await start();
  cleanup.push(async () => {
    if (current) {
      await current.engine.close();
      current.db.close();
    }
    await rm(root, { recursive: true, force: true });
  });
  /** The app quits with nothing at work, and starts again on the same data. */
  const restart = async () => {
    await current!.engine.close();
    current!.db.close();
    current = undefined;
    return start();
  };
  return { root, engine, db, settings, natives, pushes, restart };
}

/** Every turn has a native session and checkpoint, as a real provider's: the chats can be forked. */
const forkable = (c: ProviderContext) => {
  const e = new TurnEmitter(c);
  e.session(c.session?.nativeId ?? `native-${c.conversationId}`);
  e.nativeTurn({ turnId: c.turnId }, { kind: "codex-turn", id: c.turnId });
};

/**
 * A tree to fork: "a" finished, "b" finished with "b1" under it, "c" finished
 * a first turn and works on a second, a score whose first task works on its
 * first turn and whose second waits for it.
 */
function tree(gates: Map<string, () => void>, seen: ProviderContext[], after?: (c: ProviderContext, o: Fake) => Promise<boolean>) {
  let resent = false;
  return async (c: ProviderContext, o: Fake) => {
    seen.push(c);
    forkable(c);
    const words = task(c) || c.text;
    if (after && (await after(c, o))) return;
    if (c.text === "delega") {
      for (const [key, prompt] of [["a", "veloce"], ["b", "nidifica"], ["c", "veloce"]])
        await o.call(c.conversationId, "orchestra_start", { key, title: `Chat ${key}`, prompt, role: `ruolo ${key}` });
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "Spartito",
        tasks: [
          { id: "t1", title: "Primo", prompt: "lungo" },
          { id: "t2", title: "Secondo", prompt: "veloce", needs: ["t1"] },
        ],
      });
      say(c, "r", "avviate");
    } else if (words === "nidifica") {
      await o.call(c.conversationId, "orchestra_start", { key: "b1", title: "Chat b1", prompt: "veloce" });
      say(c, "r", "avviata");
    } else if (words === "lungo") {
      await held(c, gates, c.conversationId);
      say(c, "r", "lungo finito");
    } else if (words === "veloce" || words === "ancora") say(c, "r", `fatto: ${words}`);
    else if (c.text.startsWith("[Orchestra:") && c.text.includes('"Chat c"') && !resent) {
      // Its answers wake it once: "c" is given a second turn, which is still at work at the fork.
      resent = true;
      await o.call(c.conversationId, "orchestra_send", { to: "c", text: "lungo" });
      say(c, "r", "c lavora ancora");
    } else say(c, "r", "ok");
  };
}

/** The tree above, grown until its first chat rests with "c" and the score's first task at work. */
async function grown(engine: Engine, root: string) {
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const byKey = (key: string) => [...engine.conversations.values()].find((c) => c.orchestra?.key === key)!;
  await until(
    () =>
      byKey("c")?.orchestra?.live &&
      (byKey("c").orchestra!.turns ?? 0) === 2 &&
      byKey("s:t1")?.orchestra?.live &&
      byKey("a")?.orchestra?.report?.read &&
      byKey("b")?.orchestra?.report?.read &&
      !engine.runs.has(parent.id),
    "the tree to rest with c and the score's first task at work",
  );
  await engine.flush();
  return { parent, byKey };
}

const lastTurn = async (engine: Engine, id: string) =>
  ((await engine.request({ method: "timeline.page", conversationId: id })) as { turns: Array<{ id: string; status: string; endSeq: number | null }> }).turns
    .filter((t) => t.status === "completed" && t.endSeq !== null)
    .at(-1)!;

it("brings copies of the chats a forked chat started along, at rest, with the tree's shape, and leads the fork's rows to them", async () => {
  const gates = new Map<string, () => void>();
  const seen: ProviderContext[] = [];
  const { engine, root, natives, db } = await forking(tree(gates, seen));
  const { parent, byKey } = await grown(engine, root);
  const turn = await lastTurn(engine, parent.id);
  const op = (await engine.request({
    method: "fork.create",
    conversationId: parent.id,
    turnId: turn.id,
    requestId: randomUUID(),
    mode: "current",
  })) as ForkOperation;
  const fork = engine.conversations.get(op.conversation.id)!;
  // The setting (copy, by default) chose: each chat the forked chat had started has its copy.
  expect(fork.orchestraForked).toMatchObject({
    mode: "copy",
    chats: [
      { id: byKey("a").id, key: "a", state: "completed", copy: expect.any(String) },
      { id: byKey("b").id, key: "b", state: "completed", copy: expect.any(String) },
      // A copy's state is its copy's: "c" was cut at the fork, "s:t1" never started.
      { id: byKey("c").id, key: "c", state: "interrupted", copy: expect.any(String) },
      { id: byKey("s:t1").id, key: "s:t1", state: "interrupted", copy: expect.any(String) },
    ],
  });
  expect(fork.orchestraForked!.told).toBeUndefined();
  const copies = children(engine, fork.id);
  const copy = (key: string) => copies.find((c) => c.orchestra!.key === key)!;
  expect(copies.map((c) => c.orchestra!.key).sort()).toEqual(["a", "b", "c", "s:t1"]);
  for (const c of copies) {
    const original = byKey(c.orchestra!.key);
    // The tree's shape: the fork as root, depth, key, role, its own title (no "(fork)"), provider and model.
    expect(c).toMatchObject({
      title: original.title,
      provider: original.provider,
      model: original.model,
      orchestra: {
        parent: fork.id,
        root: fork.id,
        depth: 1,
        key: original.orchestra!.key,
        copyOf: original.id,
        report: { read: true },
      },
    });
    // At rest: nothing live, queued or held, and no turn of it opened.
    expect(c.orchestra).not.toHaveProperty("live");
    expect(c.orchestra).not.toHaveProperty("pending");
    expect(c.orchestra).not.toHaveProperty("held");
    expect(engine.runs.has(c.id)).toBe(false);
  }
  expect(copy("a").orchestra!.role).toBe("ruolo a");
  expect(copy("a").orchestra!.report).toMatchObject({ status: "completed" });
  // At work at the cut: up to its last ended turn, stopped by the fork. Never ended a turn: never started.
  expect(copy("c").orchestra!.report).toMatchObject({ status: "interrupted", reason: "fork" });
  expect(copy("s:t1").orchestra!.report).toMatchObject({ status: "interrupted", reason: "fork", unstarted: true });
  expect(copy("s:t1").forkOperationId).toBeUndefined();
  expect(copy("c").forkOperationId).toBeDefined();
  // A copy's own chats come along under it.
  const [deep] = children(engine, copy("b").id);
  expect(deep).toMatchObject({ orchestra: { key: "b1", depth: 2, root: fork.id, copyOf: byKey("b1").id } });
  // The score: its started task's chat is the copy, the task that never started stays so and starts by nothing.
  expect(fork.scores).toEqual([
    expect.objectContaining({
      id: "s",
      endedAt: expect.any(Number),
      tasks: [
        expect.objectContaining({ id: "t1", state: "started", chat: copy("s:t1").id }),
        expect.objectContaining({ id: "t2", state: "skipped", error: expect.stringContaining("not started when this chat was forked") }),
      ],
    }),
  ]);
  expect(copy("s:t1").orchestra!.score).toEqual({ id: "s", task: "t1" });
  // The fork's rows lead to the copies, with their providers: no row names an original.
  const originals = new Set(["a", "b", "c", "s:t1"].map((key) => byKey(key).id));
  const items = (await page(engine, fork.id)).filter((i) => i.activity?.kind === "agent" && i.activity.chat);
  expect(items.length).toBeGreaterThanOrEqual(4);
  for (const item of items) {
    expect(originals.has(item.activity!.chat!.id)).toBe(false);
    expect(item.activity!.agentId).toBe(item.activity!.chat!.id);
  }
  const rows = (await executions(engine, fork.id)).filter((e) => e.chat);
  expect(rows.map((e) => e.id).sort()).toEqual(copies.map((c) => c.id).sort());
  for (const e of rows) {
    expect(e.provider).toBe("codex");
    expect(e.chat).toMatchObject({ id: e.id, provider: "codex", state: expect.stringMatching(/completed|interrupted/) });
  }
  // The original keeps its own chats, untouched.
  expect(children(engine, parent.id)).toHaveLength(4);
  expect(byKey("c").orchestra!.live).toBeDefined();
  // A copy counts once it is given a turn: none yet.
  const tree0 = (await engine.request({ method: "orchestra.chats", conversationId: fork.id })) as { tree: OrchestraTreeState; chats: unknown[] };
  expect(tree0.tree.chats.used).toBe(0);
  expect(tree0.chats).toHaveLength(4);
  // Nobody woke the fork, and its native sessions were made one at a time, after it.
  expect(engine.runs.has(fork.id)).toBe(false);
  await until(
    async () => {
      for (const c of [copy("a"), copy("b"), copy("c"), deep!])
        if ((await db.forkOperation(c.forkOperationId!))?.phase !== "ready") return false;
      return true;
    },
    "the copies' native sessions",
  );
  expect(natives.most).toBe(1);
  expect(seen.some((c) => c.conversationId === fork.id)).toBe(false);
  // The same operation again (the fork command and Orchestra's own call may both come): nothing more.
  const calls = natives.calls.length;
  await engine.orchestra.forked(op, "copy");
  await engine.orchestra.forked(op, "leave");
  expect(children(engine, fork.id)).toHaveLength(4);
  expect(engine.conversations.get(fork.id)!.orchestraForked!.mode).toBe("copy");
  expect(natives.calls.length).toBe(calls);
  for (const g of gates.values()) g();
});

it("lets the fork's agent reach its copies by their keys, tells it once what came along, and counts a copy once it works", async () => {
  const gates = new Map<string, () => void>();
  const seen: ProviderContext[] = [];
  const results: Record<string, unknown> = {};
  const { engine, root, natives } = await forking(
    tree(gates, seen, async (c, o) => {
      if (c.text.endsWith("manda ad a")) {
        results.listed = await o.call(c.conversationId, "orchestra_list", {});
        results.sent = await o.call(c.conversationId, "orchestra_send", { to: "c", text: "ancora" });
        say(c, "r", "mandato");
        return true;
      }
      if (c.text.endsWith("ferma b")) {
        results.stopped = await o.call(c.conversationId, "orchestra_stop", { of: ["b"] });
        say(c, "r", "fermata");
        return true;
      }
      return false;
    }),
    {},
    60,
  );
  const { parent, byKey } = await grown(engine, root);
  const turn = await lastTurn(engine, parent.id);
  const op = (await engine.request({
    method: "fork.create",
    conversationId: parent.id,
    turnId: turn.id,
    requestId: randomUUID(),
    mode: "current",
    orchestra: "copy",
  })) as ForkOperation;
  const fork = op.conversation.id;
  const copyOf = (key: string) => children(engine, fork).find((c) => c.orchestra!.key === key)!;
  // The person writes to the fork at once: "c"'s native session is made before its turn, ahead of the others still waiting.
  await engine.request({ method: "run.start", conversationId: fork, text: "manda ad a" });
  await until(() => results.sent, "the message to the copy");
  const first = seen.filter((c) => c.conversationId === fork)[0]!;
  expect(first.text).toContain("this chat is a fork of");
  expect(first.text).toContain('came along as copies, under the same keys: "a" (Chat a), "b" (Chat b), "c" (Chat c), "s:t1" (Primo)');
  expect(first.text).toContain('"c" (Chat c) was at work at that point and stopped there');
  expect(first.text).toContain('"s:t1" (Primo) had not started yet');
  expect((results.listed as any).chats.map((c: any) => c.key).sort()).toEqual(["a", "b", "c", "s:t1"]);
  expect((results.listed as any).chats.find((c: any) => c.key === "c")).toMatchObject({ state: "stopped", stopped_by: expect.stringContaining("the fork") });
  // The copy works with its native memory: the session its original had, forked, made before the others still waiting.
  await until(() => seen.find((c) => c.conversationId === copyOf("c").id), "the copy's turn");
  const copyTurn = seen.find((c) => c.conversationId === copyOf("c").id)!;
  expect(copyTurn.session?.nativeId).toMatch(/^native-fork-/);
  expect(task(copyTurn)).toBe("ancora");
  expect(natives.calls.findIndex((call) => call.session === `native-${byKey("c").id}`)).toBeLessThanOrEqual(2);
  await until(() => copyOf("c").orchestra!.report?.status === "completed" && !copyOf("c").orchestra!.live, "the copy's answer");
  // Its original still works on its own turn, untouched.
  expect(byKey("c").orchestra!.live).toBeDefined();
  // Now it counts: one chat of the fork's tree; its original's turns are not its own.
  const state = (await engine.request({ method: "orchestra.chats", conversationId: fork })) as { tree: OrchestraTreeState };
  expect(state.tree.chats.used).toBe(1);
  // Told once: the next message does not say it again.
  await until(() => !engine.runs.has(fork), "the fork's turns to end");
  await engine.request({ method: "run.start", conversationId: fork, text: "ferma b" });
  await until(() => results.stopped, "the stop");
  const later = seen.filter((c) => c.conversationId === fork && c.text.endsWith("ferma b"))[0]!;
  expect(later.text).not.toContain("this chat is a fork of");
  expect(engine.conversations.get(fork)!.orchestraForked!.told).toBe(true);
  // orchestra_stop reaches a copy: one at rest had nothing to stop, and says so.
  expect(results.stopped).toMatchObject({ stopped: [], not_stopped: [{ key: "b", state: "completed" }] });
  for (const g of gates.values()) g();
});

it("leaves the chats with the original when asked: the fork's rows remember them, and no tool reaches them", async () => {
  const gates = new Map<string, () => void>();
  const seen: ProviderContext[] = [];
  let refused = "";
  const { engine, root, natives } = await forking(
    tree(gates, seen, async (c, o) => {
      if (c.text.endsWith("manda ad a")) {
        refused = await o.call(c.conversationId, "orchestra_send", { to: "a", text: "ancora" }).then(
          () => "sent",
          (e: Error) => e.message,
        );
        say(c, "r", "provato");
        return true;
      }
      return false;
    }),
    { forkChats: "copy" },
  );
  const { parent, byKey } = await grown(engine, root);
  const turn = await lastTurn(engine, parent.id);
  // What the person allowed the original's work stays with it.
  await engine.request({ method: "orchestra.more", conversationId: parent.id, chats: 2 });
  expect(engine.conversations.get(parent.id)!.orchestraMore).toBe(2);
  const before = natives.calls.length;
  const op = (await engine.request({
    method: "fork.create",
    conversationId: parent.id,
    turnId: turn.id,
    requestId: randomUUID(),
    mode: "current",
    orchestra: "leave",
  })) as ForkOperation;
  const fork = engine.conversations.get(op.conversation.id)!;
  // The fork menu said leave, over the setting: nothing is copied, and only the fork's own session was made.
  expect(children(engine, fork.id)).toHaveLength(0);
  expect(natives.calls.length - before).toBe(1);
  expect(fork.orchestraForked).toMatchObject({ mode: "leave", chats: [{ key: "a" }, { key: "b" }, { key: "c" }, { key: "s:t1" }] });
  expect(fork.orchestraForked!.chats.every((c) => !c.copy)).toBe(true);
  expect(fork.scores).toBeUndefined();
  expect(fork.orchestraMore).toBeUndefined();
  // Its rows are memories: the original's id, title, provider and model, and the state each had at the cut.
  const rows = (await executions(engine, fork.id)).filter((e) => e.chat);
  expect(rows.map((e) => e.chat!.elsewhere).sort()).toEqual(["a", "b", "c", "s:t1"].map((k) => byKey(k).id).sort());
  for (const e of rows) {
    const original = byKey(e.chat!.key);
    expect(e.provider).toBe(original.provider);
    expect(e.chat).toMatchObject({ id: original.id, title: original.title, provider: original.provider, ...(original.model ? { model: original.model } : {}) });
    // Never live in the fork, whatever it was doing then.
    expect(["running", "waiting"]).not.toContain(e.status);
  }
  expect(rows.find((e) => e.chat!.key === "a")!.chat!.state).toBe("completed");
  expect(rows.find((e) => e.chat!.key === "c")!.chat!.state).toBe("running");
  // Not the fork's: not in its tree nor its counts.
  const state = (await engine.request({ method: "orchestra.chats", conversationId: fork.id })) as { tree: OrchestraTreeState; chats: unknown[] };
  expect(state.chats).toEqual([]);
  expect(state.tree.chats.used).toBe(0);
  // Its agent is told with its first message, and a tool given one of their keys says where it is.
  await engine.request({ method: "run.start", conversationId: fork.id, text: "manda ad a" });
  await until(() => refused, "the refusal");
  expect(refused).toContain('"a" (Chat a) stayed with the chat this one was forked from');
  const first = seen.filter((c) => c.conversationId === fork.id)[0]!;
  expect(first.text).toContain('The chats you had started by then stayed with that chat: "a" (Chat a)');
  for (const g of gates.values()) g();
});

it("leaves its source's chats where they are in a fork Orchestra makes itself, and tells the fork with its task", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await forking(async (c, o) => {
    seen.push(c);
    forkable(c);
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "Chat a", prompt: "veloce" });
      say(c, "r", "avviata");
    } else if (c.text === "forka") {
      await o.call(c.conversationId, "orchestra_start", { key: "f", title: "Fork", prompt: "veloce", context: "fork" });
      say(c, "r", "forkata");
    } else if (words === "veloce") say(c, "r", "fatto");
    else say(c, "r", "ok");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const a = await until(() => children(engine, parent.id).find((c) => c.orchestra!.report?.read), "a's answer read");
  await until(() => !engine.runs.has(parent.id), "the first chat to rest");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "forka" });
  const f = await until(() => children(engine, parent.id).find((c) => c.orchestra!.key === "f" && c.orchestra!.report), "the fork's answer");
  // Nothing came along with it: its row of "a" is a memory, with a's provider.
  expect(children(engine, f.id)).toHaveLength(0);
  expect(f.orchestraForked).toMatchObject({ mode: "leave", chats: [{ id: a.id, key: "a", state: "completed" }] });
  const rows = (await executions(engine, f.id)).filter((e) => e.chat);
  expect(rows).toEqual([expect.objectContaining({ provider: "codex", chat: expect.objectContaining({ elsewhere: a.id, state: "completed" }) })]);
  const taskText = seen.find((c) => c.conversationId === f.id)!.text;
  expect(taskText).toContain('The chats you had started by then stayed with that chat: "a" (Chat a)');
  expect(engine.conversations.get(f.id)!.orchestraForked!.told).toBe(true);
  await idle(engine);
});

it("makes a fork of a chat with eight started chats without waiting for their native forks", async () => {
  const { engine, root, natives, db } = await forking(
    async (c, o) => {
      forkable(c);
      if (c.text === "otto") {
        for (let i = 1; i <= 8; i++)
          await o.call(c.conversationId, "orchestra_start", { key: `c${i}`, title: `Chat ${i}`, prompt: "veloce" });
        say(c, "r", "avviate");
      } else say(c, "r", "fatto");
    },
    { parallel: 8 },
    100,
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "otto" });
  await until(() => children(engine, parent.id).length === 8 && children(engine, parent.id).every((c) => c.orchestra!.report?.read), "eight answers read", 8000);
  await idle(engine);
  const turn = await lastTurn(engine, parent.id);
  const started = performance.now();
  const op = (await engine.request({
    method: "fork.create",
    conversationId: parent.id,
    turnId: turn.id,
    requestId: randomUUID(),
    mode: "current",
  })) as ForkOperation;
  const forked = performance.now() - started;
  const copies = children(engine, op.conversation.id);
  // The fork waited for its own native session alone: the eight copies' come after, one at a time.
  expect(copies).toHaveLength(8);
  expect(natives.calls).toHaveLength(1);
  await until(
    async () => {
      for (const c of copies) if ((await db.forkOperation(c.forkOperationId!))?.phase !== "ready") return false;
      return true;
    },
    "the eight native sessions",
    8000,
  );
  const ready = performance.now() - started;
  expect(natives.calls).toHaveLength(9);
  expect(natives.most).toBe(1);
  if (process.env.ORCHESTRA_MEASURE) process.stderr.write(`fork with 8 started chats: fork.create ${forked.toFixed(0)} ms, all 8 native sessions ready ${ready.toFixed(0)} ms (100 ms a native fork)\n`);
});

/* ------------------------------------------- The review of the fork part */

it("makes a fork the person makes of a started chat the person's own: no link, no report to its starter after a restart, the original's row untouched", async () => {
  const gates = new Map<string, () => void>();
  const seen: ProviderContext[] = [];
  const adapter = async (c: ProviderContext, o: Fake) => {
    seen.push(c);
    forkable(c);
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "Chat a", prompt: "nidifica" });
      say(c, "r", "avviata");
    } else if (c.text === "ancora") {
      await o.call(c.conversationId, "orchestra_send", { to: "a", text: "lungo" });
      say(c, "r", "mandato");
    } else if (words === "nidifica") {
      await o.call(c.conversationId, "orchestra_start", { key: "a1", title: "Chat a1", prompt: "veloce" });
      say(c, "r", "fatto primo");
    } else if (words === "lungo") {
      await held(c, gates, c.conversationId);
      say(c, "r", "lungo finito");
    } else say(c, "r", "ok");
  };
  const { engine, root, restart } = await forking(adapter);
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const a = await until(() => children(engine, parent.id).find((c) => c.orchestra!.report?.read && c.orchestra!.report.status === "completed"), "a's first answer read");
  await idle(engine);
  const first = await lastTurn(engine, a.id);
  // The starter gives "a" a second turn; while it works, the person forks "a" at its first.
  await engine.request({ method: "run.start", conversationId: parent.id, text: "ancora" });
  await until(() => engine.conversations.get(a.id)!.orchestra!.live && gates.has(a.id), "a's second turn at work");
  const secondRow = engine.conversations.get(a.id)!.orchestra!.row!;
  const op = (await engine.request({
    method: "fork.create",
    conversationId: a.id,
    turnId: first.id,
    requestId: randomUUID(),
    mode: "current",
  })) as ForkOperation;
  const fork = engine.conversations.get(op.conversation.id)!;
  // The person's own chat, as a detached one: no link, where it came from, a row of the sidebar.
  expect(fork.orchestra).toBeUndefined();
  expect(op.conversation.orchestra).toBeUndefined();
  expect(fork.orchestraWas).toMatchObject({ parent: parent.id, key: "a", told: true });
  // The first chat of its own tree: the chat "a" had started came along under it (the setting: copy).
  expect(children(engine, fork.id)).toEqual([expect.objectContaining({ orchestra: expect.objectContaining({ key: "a1", root: fork.id, depth: 1 }) })]);
  gates.get(a.id)!();
  await until(() => engine.conversations.get(a.id)!.orchestra!.report?.read && !engine.conversations.get(a.id)!.orchestra!.live, "a's second answer read");
  await idle(engine);
  const before = seen.filter((c) => c.conversationId === parent.id).length;
  const second = await restart();
  await new Promise((r) => setTimeout(r, 300));
  await idle(second.engine);
  // Nothing of its own happened to the starter: not woken, one chat called "a", the original's row completed.
  expect(seen.filter((c) => c.conversationId === parent.id).length).toBe(before);
  expect(children(second.engine, parent.id).filter((c) => c.orchestra!.key === "a")).toHaveLength(1);
  expect((await page(second.engine, parent.id)).find((i) => i.id === secondRow)?.activity?.agentStatus).toBe("completed");
  expect(second.engine.conversations.get(fork.id)!.orchestra).toBeUndefined();
});

it("leaves a fork whose native fork fails with none of its source's work, so no score task of the source starts under it after a restart", async () => {
  const gates = new Map<string, () => void>();
  const adapter = async (c: ProviderContext, o: Fake) => {
    forkable(c);
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "Spartito",
        tasks: [
          { id: "t1", title: "Primo", prompt: "lungo" },
          { id: "t2", title: "Secondo", prompt: "veloce", needs: ["t1"] },
        ],
      });
      say(c, "r", "dichiarato");
    } else if (words === "lungo") {
      await held(c, gates, c.conversationId);
      say(c, "r", "lungo finito");
    } else say(c, "r", "ok");
  };
  const { engine, root, natives, restart } = await forking(adapter);
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const t1 = await until(() => children(engine, parent.id).find((c) => c.orchestra!.key === "s:t1" && gates.has(c.id)), "t1 at work");
  await until(() => !engine.runs.has(parent.id), "the first chat to rest");
  await engine.flush();
  const turn = await lastTurn(engine, parent.id);
  natives.fail = true;
  const failed = await engine
    .request({ method: "fork.create", conversationId: parent.id, turnId: turn.id, requestId: randomUUID(), mode: "current" })
    .then(() => "made", (e: Error) => e.message);
  natives.fail = false;
  expect(failed).toContain("native fork failed");
  const fork = [...engine.conversations.values()].find((c) => c.forkOf === parent.id)!;
  // Its source's work stayed behind from the start: no score, no asks, no flags.
  expect(fork.scores).toBeUndefined();
  expect(fork.orchestraForked).toBeUndefined();
  gates.get(t1.id)!();
  await until(() => engine.conversations.get(parent.id)!.scores?.[0]?.endedAt, "the original's score to end");
  await idle(engine);
  const second = await restart();
  await new Promise((r) => setTimeout(r, 300));
  await idle(second.engine);
  expect(children(second.engine, fork.id)).toEqual([]);
});

it("finishes at the next start a fork whose source's chats a quit left neither copied nor left", async () => {
  const { engine, root, restart } = await forking(async (c, o) => {
    forkable(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "Chat a", prompt: "veloce" });
      say(c, "r", "avviata");
    } else say(c, "r", "fatto");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => children(engine, parent.id).find((c) => c.orchestra!.report?.read), "a's answer read");
  await idle(engine);
  const turn = await lastTurn(engine, parent.id);
  // The fork's operation is ready, and the app quits before its chats are handled.
  const op = await (engine as any).forks.create(engine.conversations.get(parent.id), turn.id, randomUUID(), "current", await engine.orchestra.forkExtra("copy"));
  expect(op.orchestra).toEqual({ mode: "copy" });
  expect(children(engine, op.conversation.id)).toHaveLength(0);
  const second = await restart();
  await until(() => second.engine.conversations.get(op.conversation.id)?.orchestraForked, "the fork's chats to be handled at the start");
  expect(children(second.engine, op.conversation.id)).toEqual([expect.objectContaining({ orchestra: expect.objectContaining({ key: "a" }) })]);
  expect((await second.db.forkOperation(op.id))!.orchestra).toEqual({ mode: "copy", done: true });
});

it("lets the fork's agent reach a copy by the id it remembers, the original's, as by the key", async () => {
  const results: Record<string, unknown> = {};
  let originalId = "";
  const { engine, root } = await forking(async (c, o) => {
    forkable(c);
    const words = task(c) || c.text;
    if (c.text === "delega") {
      const started = await o.call(c.conversationId, "orchestra_start", { key: "a", title: "Chat a", prompt: "veloce" });
      originalId = started.started[0].id;
      say(c, "r", "avviata");
    } else if (c.text.endsWith("per id")) {
      results.sent = await o.call(c.conversationId, "orchestra_send", { to: originalId, text: "ancora" }).then(() => "sent", (e: Error) => e.message);
      results.listed = await o.call(c.conversationId, "orchestra_list", { of: [originalId] }).then((r: any) => r.chats.map((x: any) => x.key), (e: Error) => e.message);
      say(c, "r", "provato");
    } else say(c, "r", `fatto: ${words}`);
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => children(engine, parent.id).find((c) => c.orchestra!.report?.read), "a's answer read");
  await idle(engine);
  const op = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: (await lastTurn(engine, parent.id)).id, requestId: randomUUID(), mode: "current" })) as ForkOperation;
  await engine.request({ method: "run.start", conversationId: op.conversation.id, text: "manda per id" });
  await until(() => results.listed, "the calls by id");
  await idle(engine);
  expect(results).toEqual({ sent: "sent", listed: ["a"] });
});

it("brings the copies along while two other forks are being prepared, and says a copy that could not be made as such", async () => {
  const gates = new Map<string, () => void>();
  const entered = new Set<string>();
  const holds = new Set<string>();
  let armed: (() => Promise<void>) | undefined;
  let refuse = "";
  const results: Record<string, string> = {};
  const { engine, root } = await forking(
    async (c, o) => {
      forkable(c);
      const words = task(c) || c.text;
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "Chat a", prompt: "veloce" });
        say(c, "r", "avviata");
      } else if (c.text.endsWith("manda ad a")) {
        results.sent = await o.call(c.conversationId, "orchestra_send", { to: "a", text: "ancora" }).then(() => "sent", (e: Error) => e.message);
        say(c, "r", "provato");
      } else say(c, "r", `fatto: ${words}`);
    },
    {},
    15,
    {
      settings: async () => {
        const go = armed;
        armed = undefined;
        await go?.();
      },
      native: async (session) => {
        entered.add(session);
        if (holds.has(session)) await new Promise<void>((resolve) => gates.set(session, resolve));
      },
      forkHistory: (op) => {
        if (op.sourceConversationId === refuse) throw new Error("its history could not be read (test)");
      },
    },
  );
  const tree = async (text: string) => {
    const p = await chat(engine, root);
    await engine.request({ method: "run.start", conversationId: p.id, text });
    if (text === "delega") await until(() => children(engine, p.id).find((c) => c.orchestra!.report?.read), "its chat read");
    await idle(engine);
    return p;
  };
  const p1 = await tree("delega"), p2 = await tree("delega"), p3 = await tree("solo"), p4 = await tree("delega");
  const a1 = children(engine, p1.id)[0]!;
  // Fork 1 of p1: its copy's native session, made in the background, takes a while.
  holds.add(`native-${a1.id}`);
  await engine.request({ method: "fork.create", conversationId: p1.id, turnId: (await lastTurn(engine, p1.id)).id, requestId: randomUUID(), mode: "current" });
  await until(() => entered.has(`native-${a1.id}`), "fork 1's copy being prepared");
  // Fork 2 of p2; as it brings its copies along another fork (of p3) is asked for, as an agent's could be.
  holds.add(`native-${p3.id}`);
  armed = async () => {
    void engine.request({ method: "fork.create", conversationId: p3.id, turnId: (await lastTurn(engine, p3.id)).id, requestId: randomUUID(), mode: "current" }).catch(() => {});
    await until(() => entered.has(`native-${p3.id}`), "fork 3 being prepared");
  };
  const op2 = (await engine.request({ method: "fork.create", conversationId: p2.id, turnId: (await lastTurn(engine, p2.id)).id, requestId: randomUUID(), mode: "current" })) as ForkOperation;
  // The copies' lane takes neither place: fork 2 brought its copy along.
  expect(engine.conversations.get(op2.conversation.id)!.orchestraForked).toMatchObject({ mode: "copy", chats: [{ copy: expect.any(String) }] });
  for (const g of gates.values()) g();
  holds.clear();
  // A copy that cannot be made is said so, never as one that stayed with the original.
  const a4 = children(engine, p4.id)[0]!;
  refuse = a4.id;
  const op4 = (await engine.request({ method: "fork.create", conversationId: p4.id, turnId: (await lastTurn(engine, p4.id)).id, requestId: randomUUID(), mode: "current" })) as ForkOperation;
  const forked = engine.conversations.get(op4.conversation.id)!.orchestraForked!;
  expect(forked.mode).toBe("copy");
  // Closed words (docs/archive-compatibility.md, "Closed words"): the failure's own message is not kept.
  expect(forked.chats).toEqual([expect.objectContaining({ key: "a", error: "The copy could not be made (Error)" })]);
  expect(forked.chats[0]!.copy).toBeUndefined();
  await engine.request({ method: "run.start", conversationId: op4.conversation.id, text: "manda ad a" });
  await until(() => results.sent, "the send");
  expect(results.sent).toContain("could not be copied when this chat was forked");
  expect(results.sent).not.toContain("stayed with");
  await idle(engine).catch(() => {});
});

it("copies a score that ended with its tasks never started, so more work for a copied task that failed starts nothing", async () => {
  const ran: string[] = [];
  const { engine, root } = await forking(async (c, o) => {
    forkable(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        tasks: [
          { id: "a", title: "A", prompt: "fail" },
          { id: "b", title: "B", prompt: "never", needs: ["a"] },
        ],
      });
      await o.call(c.conversationId, "orchestra_wait", { of: ["s"], seconds: 1 });
    } else if (task(c) === "fail") throw new Error("transport failure");
    else if (c.text.endsWith("riprova")) {
      await o.call(c.conversationId, "orchestra_send", { to: "s:a", text: "retry", provider: "claude", model: "opus" });
      await o.call(c.conversationId, "orchestra_wait", { of: ["s"], seconds: 1 });
    } else if (c.text.includes("[Task from") && c.text.includes("never")) ran.push(c.conversationId);
    say(c, "r", "done");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await idle(engine);
  expect(engine.conversations.get(parent.id)!.scores![0]!.tasks[1]!.skippedFor).toBe("a");
  const op = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: (await lastTurn(engine, parent.id)).id, requestId: randomUUID(), mode: "current", orchestra: "copy" })) as ForkOperation;
  const copied = engine.conversations.get(op.conversation.id)!.scores![0]!;
  expect(copied.endedAt).toBeDefined();
  expect(copied.tasks[1]).toMatchObject({ state: "skipped", error: expect.stringContaining("not started when this chat was forked") });
  expect(copied.tasks[1]!.skippedFor).toBeUndefined();
  await engine.request({ method: "run.start", conversationId: op.conversation.id, text: "riprova" });
  await idle(engine);
  expect(ran).toEqual([]);
});

it("gives a fork of a fork copies of its own, not the earlier fork's account of them", async () => {
  const { engine, root } = await forking(async (c, o) => {
    forkable(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "work" });
      await o.call(c.conversationId, "orchestra_wait", { of: ["a"], seconds: 1 });
    }
    say(c, "r", "done");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await idle(engine);
  const fork = async (id: string) =>
    (await engine.request({ method: "fork.create", conversationId: id, turnId: (await lastTurn(engine, id)).id, requestId: randomUUID(), mode: "current", orchestra: "copy" })) as ForkOperation;
  const first = await fork(parent.id);
  const [copy1] = children(engine, first.conversation.id);
  const second = await fork(first.conversation.id);
  const [copy2] = children(engine, second.conversation.id);
  expect(copy2).toMatchObject({ orchestra: { key: "a", copyOf: copy1!.id, root: second.conversation.id } });
  expect(engine.conversations.get(second.conversation.id)!.orchestraForked!.chats).toEqual([expect.objectContaining({ id: copy1!.id, copy: copy2!.id })]);
});

it("ends a copy at the turn it really has: the failure of a turn that failed, the answer of the last ended one when it was cut", async () => {
  const gates = new Map<string, () => void>();
  const results: Record<string, any> = {};
  const { engine, root } = await forking(async (c, o) => {
    forkable(c);
    const words = task(c) || c.text;
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "f", title: "Chat f", prompt: "limite" });
      await o.call(c.conversationId, "orchestra_start", { key: "w", title: "Chat w", prompt: "veloce" });
      say(c, "r", "avviate");
    } else if (words === "limite")
      throw new ProviderFailure({ class: "usage_limit", message: "You've hit your limit", resetAt: 1_900_000_000_000, evidence: "structured", retryable: false }, { kind: "codex-turn", id: c.turnId });
    else if (words === "lungo") {
      await held(c, gates, c.conversationId);
      say(c, "r", "lungo finito");
    } else if (c.text.startsWith("[Orchestra:") && c.text.includes('"Chat w"') && !results.resent) {
      results.resent = true;
      await o.call(c.conversationId, "orchestra_send", { to: "w", text: "lungo" });
      say(c, "r", "w lavora ancora");
    } else if (c.text.endsWith("elenca")) {
      results.listed = await o.call(c.conversationId, "orchestra_list", { of: ["w", "f"], answers: true });
      say(c, "r", "elencate");
    } else say(c, "r", `fatto: ${words}`);
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const byKey = (key: string) => children(engine, parent.id).find((c) => c.orchestra!.key === key)!;
  await until(() => byKey("w")?.orchestra?.live && byKey("w").orchestra!.turns === 2 && byKey("f")?.orchestra?.report && !engine.runs.has(parent.id), "w at work again and f failed");
  await engine.flush();
  const op = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: (await lastTurn(engine, parent.id)).id, requestId: randomUUID(), mode: "current" })) as ForkOperation;
  const copy = (key: string) => children(engine, op.conversation.id).find((c) => c.orchestra!.key === key)!;
  // The limit it failed on comes along, its class and when it resets.
  expect(copy("f").orchestra!.report).toMatchObject({ status: "failed", failure: { class: "usage_limit", resetAt: 1_900_000_000_000 } });
  // Cut at the fork, it names the turn it has, and its state is that turn's.
  const w = await lastTurn(engine, byKey("w").id);
  expect(copy("w").orchestra!.report).toMatchObject({ status: "interrupted", reason: "fork", turnId: w.id });
  expect(engine.conversations.get(op.conversation.id)!.orchestraForked!.chats.find((c) => c.key === "w")!.state).toBe("interrupted");
  await engine.request({ method: "run.start", conversationId: op.conversation.id, text: "elenca" });
  await until(() => results.listed, "the list");
  expect(results.listed.chats.find((c: any) => c.key === "w").answer).toContain("fatto: veloce");
  for (const g of gates.values()) g();
});

it("carries a never-started copy's task, so its first turn in the fork begins with it", async () => {
  const gates = new Map<string, () => void>();
  const seen: ProviderContext[] = [];
  const { engine, root } = await forking(
    tree(gates, seen, async (c, o) => {
      if (c.text.endsWith("manda al primo")) {
        await o.call(c.conversationId, "orchestra_send", { to: "s:t1", text: "e poi questo" });
        say(c, "r", "mandato");
        return true;
      }
      return false;
    }),
  );
  const { parent, byKey } = await grown(engine, root);
  const op = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: (await lastTurn(engine, parent.id)).id, requestId: randomUUID(), mode: "current" })) as ForkOperation;
  const copy = children(engine, op.conversation.id).find((c) => c.orchestra!.key === "s:t1")!;
  expect(copy.orchestra).toMatchObject({ task: "lungo", report: { unstarted: true } });
  // Nothing starts it by itself.
  expect(copy.orchestra!.pending).toBeUndefined();
  await engine.request({ method: "run.start", conversationId: op.conversation.id, text: "manda al primo" });
  const started = await until(() => seen.find((c) => c.conversationId === copy.id), "the copy's first turn");
  expect(task(started)).toBe("lungo\n\ne poi questo");
  expect(engine.conversations.get(copy.id)!.orchestra!.task).toBeUndefined();
  expect(byKey("s:t1").orchestra!.live).toBeDefined();
  for (const g of gates.values()) g();
});

it("keeps the first request's choice when the fork is resumed, and never handles a copy's own preparation as a fork", async () => {
  const { engine, root, natives } = await forking(async (c, o) => {
    forkable(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "Chat a", prompt: "veloce" });
      say(c, "r", "avviata");
    } else say(c, "r", "fatto");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => children(engine, parent.id).find((c) => c.orchestra!.report?.read), "a's answer read");
  await idle(engine);
  const turn = await lastTurn(engine, parent.id);
  const requestId = randomUUID();
  natives.fail = true;
  await engine.request({ method: "fork.create", conversationId: parent.id, turnId: turn.id, requestId, mode: "current", orchestra: "leave" }).catch(() => {});
  natives.fail = false;
  // «Riprendi» sends the same request again, with nothing for the chats: the setting (copy) does not take over.
  const op = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: turn.id, requestId, mode: "current" })) as ForkOperation;
  expect(op.orchestra?.mode).toBe("leave");
  expect(children(engine, op.conversation.id)).toHaveLength(0);
  expect(engine.conversations.get(op.conversation.id)!.orchestraForked!.mode).toBe("leave");
  // A copy's own preparation resumed by the same command is not a fork of a first chat.
  const copied = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: turn.id, requestId: randomUUID(), mode: "current", orchestra: "copy" })) as ForkOperation;
  const [copy] = children(engine, copied.conversation.id);
  const own = (await engine.request({ method: "fork.get", requestId: copy!.forkOperationId! })) as ForkOperation;
  // Orchestra prepares the copy's native session in its own lane; the person's «Riprendi» of it is
  // refused while that lane holds it (docs/notch.md, «A fork's outcome»), so it is sent once it ends.
  await (engine as any).orchestra.nativeOf(copy!.id);
  await engine.request({ method: "fork.create", conversationId: own.sourceConversationId, turnId: own.sourceTurnId, requestId: own.id, mode: "current" });
  expect(engine.conversations.get(copy!.id)!.orchestraForked).toBeUndefined();
  expect(engine.conversations.get(copy!.id)!.orchestra).toMatchObject({ copyOf: children(engine, parent.id)[0]!.id });
});

it("lets a copy whose native session cannot be made go on elsewhere with its history, and the person write in it", async () => {
  const seen: ProviderContext[] = [];
  const results: Record<string, unknown> = {};
  let failing = "";
  const { engine, root } = await forking(
    async (c, o) => {
      seen.push(c);
      forkable(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "Chat a", prompt: "veloce" });
        await o.call(c.conversationId, "orchestra_start", { key: "b", title: "Chat b", prompt: "veloce" });
        say(c, "r", "avviate");
      } else if (c.text.endsWith("manda")) {
        results.same = await o.call(c.conversationId, "orchestra_send", { to: "a", text: "ancora" }).then(() => "sent", (e: Error) => e.message);
        results.elsewhere = await o.call(c.conversationId, "orchestra_send", { to: "a", text: "altrove", provider: "claude" }).then(() => "sent", (e: Error) => e.message);
        say(c, "r", "mandato");
      } else say(c, "r", "fatto");
    },
    {},
    15,
    {
      native: async (session) => {
        if (failing && session.includes(failing)) throw new Error("its account is gone (test)");
      },
    },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => children(engine, parent.id).length === 2 && children(engine, parent.id).every((c) => c.orchestra!.report?.read), "both answers read");
  await idle(engine);
  const a = children(engine, parent.id).find((c) => c.orchestra!.key === "a")!;
  failing = a!.id;
  const op = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: (await lastTurn(engine, parent.id)).id, requestId: randomUUID(), mode: "current" })) as ForkOperation;
  const copy = (key: string) => children(engine, op.conversation.id).find((c) => c.orchestra!.key === key)!;
  await engine.request({ method: "run.start", conversationId: op.conversation.id, text: "manda" });
  await until(() => results.elsewhere, "the two sends");
  // Its own provider needs its native memory, which cannot be made: said; another provider reads the history.
  expect(results.same).toContain("its native memory could not be prepared");
  expect(results.elsewhere).toBe("sent");
  await until(() => seen.find((c) => c.conversationId === copy("a").id), "a's copy at work elsewhere");
  expect(seen.find((c) => c.conversationId === copy("a").id)!.provider).toBe("claude");
  // The person writes in "b"'s copy while its native session cannot be made: it goes on with its history, told so.
  await idle(engine);
  failing = copy("b").orchestra!.copyOf!;
  // (b's was made already in the background: a fresh fork of b's whose native fails shows the person's path.)
  const op2 = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: (await lastTurn(engine, parent.id)).id, requestId: randomUUID(), mode: "current" })) as ForkOperation;
  const b2 = children(engine, op2.conversation.id).find((c) => c.orchestra!.key === "b")!;
  await engine.request({ method: "run.start", conversationId: b2.id, text: "scrivo io" });
  const wrote = await until(() => seen.find((c) => c.conversationId === b2.id), "the person's turn in the copy");
  expect(wrote.text).toContain("your native memory of this chat could not be prepared");
  expect(wrote.text).toContain("scrivo io");
  await idle(engine);
});

it("closes a kept question's approval with its ask when its chat goes on by itself after a restart", async () => {
  const first = await setup(asking);
  const parent = await chat(first.engine, first.root);
  await first.engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => first.engine.conversations.get(parent.id)!.orchestraAsks?.length === 2, "two asks");
  await first.engine.flush();
  const root = await mkdtemp(join(tmpdir(), "cadrega-orchestra-crash-"));
  const copy = new Database(join(root, "test.sqlite"));
  for (const c of first.engine.conversations.values())
    for (let after = 0; ; ) {
      const events = first.db.journal(c.id, after, 1000);
      if (!events.length) break;
      copy.append(events);
      after = events.at(-1)!.seq;
    }
  copy.close();
  const asked = first.engine.conversations.get(parent.id)!.orchestraAsks!.find((a) => a.kind === "question")!;
  // Taken up again by itself (resume, the default): the cut turn's question can be answered nowhere.
  const second = await open(root, async () => {}, orchestraSettingsSchema.parse({ enabled: true }));
  cleanup.push(async () => {
    await second.engine.close();
    second.db.close();
    await rm(root, { recursive: true, force: true });
  });
  await until(() => !second.engine.conversations.get(parent.id)!.orchestraAsks?.some((a) => a.approval === asked.approval), "the ask to go");
  expect(second.engine.approvals.has(asked.approval!)).toBe(false);
  expect(second.db.questions().some((q) => q.approval.id === asked.approval)).toBe(false);
});

it("keeps one entry per approval when a chat asks twice at once, and drops only the one answered", async () => {
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") await o.call(c.conversationId, "orchestra_start", { key: "d", title: "Doppia", prompt: "due" });
    else if (task(c) === "due") {
      await Promise.all([c.approve({ title: "Bash", detail: "uno" }), c.approve(QUESTION)]);
      say(c, "r", "fatto");
    }
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const asks = await until(() => (engine.conversations.get(parent.id)!.orchestraAsks?.length === 2 ? engine.conversations.get(parent.id)!.orchestraAsks : undefined), "both asks");
  expect(asks.map((a) => a.kind).sort()).toEqual(["permission", "question"]);
  await engine.request({ method: "approval.resolve", ...openSubject(engine, asks.find((a) => a.kind === "permission")!.approval!), id: asks.find((a) => a.kind === "permission")!.approval!, allow: true });
  await until(() => engine.conversations.get(parent.id)!.orchestraAsks?.length === 1, "one ask left");
  expect(engine.conversations.get(parent.id)!.orchestraAsks).toEqual([expect.objectContaining({ kind: "question", question: "Quale branch uso?" })]);
  await engine.request({ method: "approval.resolve", ...openSubject(engine, asks.find((a) => a.kind === "question")!.approval!), id: asks.find((a) => a.kind === "question")!.approval!, allow: true, answers: { q1: "main" } });
  await until(() => !engine.conversations.get(parent.id)!.orchestraAsks, "none left");
  await idle(engine);
});


/* ---------------------------------------- What the shell found on the real core */

it("names the same chat for a fork's row whichever way it is read: the copy with copies, the original without", async () => {
  const { engine, root, pushes } = await forking(async (c, o) => {
    forkable(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "Chat a", prompt: "veloce" });
      say(c, "r", "avviata");
    } else say(c, "r", "fatto");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const a = await until(() => children(engine, parent.id).find((c) => c.orchestra!.report?.read), "a's answer read");
  await idle(engine);
  const turn = await lastTurn(engine, parent.id);
  /** Every chat id a fork's rows name, read each way a reader has. */
  const read = async (fork: string) => {
    const named = (items: Item[]) =>
      items.flatMap((i) => [
        ...(i.activity?.kind === "agent" && i.activity.chat ? [`chat:${i.activity.chat.id}`, `agent:${i.activity.agentId}`] : []),
        ...(i.botMessage?.peers ?? []).map((peer) => `said:${peer}`),
      ]);
    const page = (cmd: Record<string, unknown>) =>
      engine.request({ method: "timeline.page", conversationId: fork, ...cmd }).then((p: any) => named(p.items));
    const pushed = pushes.filter((p): p is Extract<Push, { type: "executions" }> => p.type === "executions" && p.conversationId === fork).at(-1);
    return {
      latest: await page({}),
      forward: await page({ after: 1, limit: 100 }),
      older: await page({ before: Number.MAX_SAFE_INTEGER, limit: 100 }),
      lane: await page({ scope: "root", limit: 100 }),
      whole: await page({ wholeRuns: true }),
      summaries: (await executions(engine, fork)).filter((e) => e.chat).map((e) => `${e.id}=${e.chat!.id}`),
      pushed: (pushed?.executions ?? []).filter((e) => e.chat).map((e) => `${e.id}=${e.chat!.id}`),
      tree: ((await engine.request({ method: "orchestra.chats", conversationId: fork })) as { chats: Array<{ id: string }> }).chats.map((c) => c.id),
    };
  };
  const copied = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: turn.id, requestId: randomUUID(), mode: "current", orchestra: "copy" })) as ForkOperation;
  const copy = children(engine, copied.conversation.id)[0]!;
  const summed = (fork: string) => until(() => pushes.some((p) => p.type === "executions" && p.conversationId === fork && p.executions.some((e) => e.chat)), "the fork's summaries pushed");
  await summed(copied.conversation.id);
  const withCopies = await read(copied.conversation.id);
  // The delegation row and the answer's «Messaggio da»: the copy, every way.
  for (const way of ["latest", "forward", "older", "lane", "whole"] as const) {
    expect(withCopies[way], way).toEqual(expect.arrayContaining([`chat:${copy.id}`, `agent:${copy.id}`, `said:${copy.id}`]));
    expect(withCopies[way].join(), way).not.toContain(a.id);
  }
  expect(withCopies.summaries).toEqual([`${copy.id}=${copy.id}`]);
  expect(withCopies.pushed).toEqual([`${copy.id}=${copy.id}`]);
  expect(withCopies.tree).toEqual([copy.id]);
  // Listed before its copies existed, the fork is read again by every window once they do.
  const made = pushes.findIndex((p) => p.type === "events" && p.events.some((e) => e.type === "conversation" && e.conversation.id === copy.id));
  expect(pushes.findIndex((p, i) => i > made && p.type === "reset")).toBeGreaterThan(made);
  // Without copies the rows remember the original, every way, and nobody is told to read again.
  const resets = pushes.filter((p) => p.type === "reset").length;
  const left = (await engine.request({ method: "fork.create", conversationId: parent.id, turnId: turn.id, requestId: randomUUID(), mode: "current", orchestra: "leave" })) as ForkOperation;
  await summed(left.conversation.id);
  const without = await read(left.conversation.id);
  for (const way of ["latest", "forward", "older", "lane", "whole"] as const)
    expect(without[way], way).toEqual(expect.arrayContaining([`chat:${a.id}`, `agent:${a.id}`, `said:${a.id}`]));
  expect(without.summaries).toEqual([`${a.id}=${a.id}`]);
  expect(without.pushed).toEqual([`${a.id}=${a.id}`]);
  expect((await executions(engine, left.conversation.id)).find((e) => e.chat)!.chat!.elsewhere).toBe(a.id);
  expect(without.tree).toEqual([]);
  // The fork's own listing (a reset as it is made, as any fork's) and no more.
  expect(pushes.filter((p) => p.type === "reset").length - resets).toBeLessThanOrEqual(2);
});

it("says a started chat's question and permission in plain words while they wait and after the answer, never its tool's name", async () => {
  const gates = new Map<string, () => void>();
  const results: Record<string, unknown> = {};
  const { engine, root } = await setup(async (c, o) => {
    const words = task(c) || c.text;
    if (c.text === "delega") {
      for (const [key, prompt] of [["claude", "chiedi AskUserQuestion"], ["codex", "chiedi request_user_input"], ["perm", "permesso"]])
        await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt });
      say(c, "r", "avviate");
    } else if (words.startsWith("chiedi ")) {
      await c.approve({ ...QUESTION, title: words.slice(7) });
      await held(c, gates, c.conversationId);
      say(c, "r", "fatto");
    } else if (words === "permesso") {
      await c.approve({ title: "Bash", detail: "rm -rf build" });
      await held(c, gates, c.conversationId);
      say(c, "r", "fatto");
    } else if (c.text.endsWith("elenca")) {
      results.listed = await o.call(c.conversationId, "orchestra_list", {});
      say(c, "r", "elencate");
    }
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const presence = async () =>
    Object.fromEntries((await executions(engine, parent.id)).filter((e) => e.chat).map((e) => [e.chat!.key, e.chat!.doing]));
  const waiting = await until(async () => {
    const now = await presence();
    return Object.values(now).filter(Boolean).length === 3 ? now : undefined;
  }, "three chats asking");
  expect(waiting).toEqual({ claude: "Chiede una risposta", codex: "Chiede una risposta", perm: "Chiede un permesso" });
  for (const ask of engine.conversations.get(parent.id)!.orchestraAsks!)
    await engine.request({ method: "approval.resolve", ...openSubject(engine, ask.approval!), id: ask.approval!, allow: true, ...(ask.kind === "question" ? { answers: { q1: "main" } } : {}) });
  const after = await until(async () => {
    const now = await presence();
    return Object.values(now).every((d) => d && !String(d).startsWith("Chiede")) ? now : undefined;
  }, "the answers");
  expect(after).toEqual({ claude: "Ha avuto la risposta", codex: "Ha avuto la risposta", perm: "Permesso deciso" });
  // Its starter's agent reads it in plain words too.
  await until(() => !engine.runs.has(parent.id), "the first chat to rest");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "elenca" });
  await until(() => results.listed, "the list");
  const doing = Object.fromEntries((results.listed as any).chats.map((c: any) => [c.key, c.doing]));
  expect(doing).toEqual({ claude: "the person answered its question", codex: "the person answered its question", perm: "the person decided on its permission" });
  expect(JSON.stringify(results.listed)).not.toMatch(/AskUserQuestion|request_user_input/);
  for (const g of gates.values()) g();
  await idle(engine);
});
