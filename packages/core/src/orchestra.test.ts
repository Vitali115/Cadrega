import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "./engine";
import { ORCHESTRA_TOOL_DEFINITIONS, ORCHESTRA_TOOL_NAMES } from "./orchestra-mcp";
import { ORCHESTRA_TOOLS } from "../../providers/src/orchestra-tools";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { orchestraSettingsSchema, type Conversation } from "@cadrega/contracts";
import { ProviderFailure } from "../../providers/src/failure";
import {
  TurnEmitter,
  type Adapter,
  type ProviderContext,
} from "../../providers/src/types";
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
  texts,
  model,
  held,
  task,
  account,
  accounts,
  THREE,
  opusOnAll,
  fails,
  type Fake,
} from "./orchestra.harness";
import { approvalSubject, shownStopTarget } from "@cadrega/contracts";

/** Wire 4: what a page names with a Stop or an answer, from the chat and the requests as this core holds them. */
const openSubject = (e: { approvals: Map<string, { data: { id: string; conversationId: string; runId: string } }> }, id: string) => approvalSubject([...e.approvals.values()].map((p) => p.data), id);
it("declares exactly the tools the providers pre-approve", () => {
  expect(ORCHESTRA_TOOL_NAMES).toEqual([...ORCHESTRA_TOOLS]);
});


it("starts a chat on another provider, and its answer wakes the starter", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root, orchestra } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      const result = await o.call(c.conversationId, "orchestra_start", {
        key: "review",
        title: "Revisione",
        prompt: "Rivedi il modulo X.",
        provider: "claude",
        role: "review",
      });
      expect(result.started).toEqual([
        expect.objectContaining({
          key: "review",
          title: "Revisione",
          provider: "claude",
          state: "running",
        }),
      ]);
      expect(result.next).toContain("End your turn");
      // The same key finds the same chat: a retry starts nothing.
      const again = await o.call(c.conversationId, "orchestra_start", {
        key: "review",
        title: "Revisione",
        prompt: "Rivedi il modulo X.",
        provider: "claude",
      });
      expect(again.started[0].id).toBe(result.started[0].id);
      say(c, "a", "Ho avviato la revisione.");
    } else if (c.text.includes("Rivedi il modulo X."))
      say(c, "r", "Tutto in ordine: nessun difetto.");
    else say(c, "w", "Ricevuto.");
  });
  const parent = await chat(engine, root, "codex", {
    codex: "auto",
    claude: "fullAccess",
  });
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () => texts(seen, parent.id).length === 2,
    "the starter to be woken",
  );
  await idle(engine);

  const [child] = children(engine, parent.id);
  expect(child).toMatchObject({
    title: "Revisione",
    provider: "claude",
    cwd: root,
    orchestra: {
      parent: parent.id,
      root: parent.id,
      depth: 1,
      key: "review",
      role: "review",
      context: "prompt",
    },
  });
  // Its permissions do not exceed its starter's: "auto" on Codex is "auto" on Claude, never full access.
  expect(child!.permissions).toEqual({ claude: "auto" });
  // The parent got the tools, was told how to use them, and the child (depth 1 of 2) too.
  expect(seen[0]!.orchestra).toEqual({
    url: "http://127.0.0.1:1/mcp",
    token: parent.id,
  });
  expect(seen[0]!.instruction).toContain("cadrega_orchestra");
  expect(orchestra.issued).toContain(child!.id);
  // The child read a framed task; the starter was woken by a message that is not the person's.
  const task = texts(seen, child!.id)[0]!;
  expect(task).toContain(`[Task from the chat "Direttore" (id ${parent.id})`);
  expect(task).toContain("Rivedi il modulo X.");
  const wake = texts(seen, parent.id)[1]!;
  expect(wake).toContain("[Orchestra: a chat you started has ended.");
  expect(wake).toContain(
    `"Revisione" (key review, claude, id ${child!.id}) finished in`,
  );
  expect(wake).toContain("Tutto in ordine: nessun difetto.");
  expect(wake).toContain("No chat you started is working now.");
  // The report is read, and the wake counted.
  expect(engine.conversations.get(child!.id)!.orchestra!.report).toMatchObject({
    status: "completed",
    read: true,
  });
  expect(engine.conversations.get(parent.id)!.orchestraWakes).toBe(1);

  // In the starter's chat: one agent row that stands for the chat, then its answer as a message from it.
  const rows = await page(engine, parent.id);
  const row = rows.find((i) => i.activity?.chat);
  expect(row).toMatchObject({
    kind: "tool",
    title: "Revisione",
    provider: "claude",
    activity: {
      kind: "agent",
      agentId: child!.id,
      agentStatus: "completed",
      chat: { id: child!.id, key: "review", role: "review", depth: 1 },
    },
  });
  expect(rows.filter((i) => i.botMessage?.direction === "in")).toEqual([
    expect.objectContaining({
      kind: "user",
      title: "Revisione",
      text: "Tutto in ordine: nessun difetto.",
      botMessage: expect.objectContaining({
        direction: "in",
        peers: [child!.id],
      }),
    }),
  ]);
  // And the task, in the started chat, as a message from its starter.
  expect(
    (await page(engine, child!.id)).find((i) => i.botMessage),
  ).toMatchObject({
    kind: "user",
    title: "Direttore",
    text: "Rivedi il modulo X.",
    botMessage: { direction: "in", peers: [parent.id] },
  });
  // The summaries show it as an execution with the chat's own state.
  expect(await executions(engine, parent.id)).toEqual([
    expect.objectContaining({
      id: child!.id,
      kind: "agent",
      name: "Revisione",
      status: "completed",
      provider: "claude",
      chat: expect.objectContaining({
        id: child!.id,
        title: "Revisione",
        provider: "claude",
        state: "completed",
        key: "review",
      }),
    }),
  ]);
});

it("tells answers that end together in one message", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "b",
        title: "B",
        prompt: "compito b",
      });
    } else if (c.text.includes("compito"))
      say(c, "r", `fatto ${c.text.slice(-1)}`);
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => texts(seen, parent.id).length === 2, "the wake");
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  const wakes = texts(seen, parent.id).slice(1);
  expect(wakes).toHaveLength(1);
  expect(wakes[0]).toContain("[Orchestra: 2 chats you started have ended.");
  expect(wakes[0]).toContain("fatto a");
  expect(wakes[0]).toContain("fatto b");
  expect(
    (await page(engine, parent.id))
      .filter((i) => i.botMessage?.direction === "in")
      .map((i) => i.title)
      .sort(),
  ).toEqual(["A", "B"]);
});

it("queues chats beyond the places allowed and starts them as places free", async () => {
  const gates = new Map<string, () => void>();
  const order: string[] = [];
  const { engine, root, orchestra } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        for (const key of ["a", "b", "c"])
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: key.toUpperCase(),
            prompt: `compito ${key}`,
          });
        return;
      }
      const key = /compito (\w)/.exec(c.text)?.[1];
      if (!key) return;
      order.push(key);
      await new Promise<void>((r) => gates.set(key, r));
      say(c, "r", `fatto ${key}`);
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () => gates.has("a") && !engine.runs.has(parent.id),
    "the first to work alone",
  );
  expect(order).toEqual(["a"]);
  const states = () =>
    Object.fromEntries(
      children(engine, parent.id).map((c) => [
        c.orchestra!.key,
        c.orchestra!.live
          ? "running"
          : c.orchestra!.pending
            ? "queued"
            : (c.orchestra!.report?.status ?? "idle"),
      ]),
    );
  expect(states()).toEqual({ a: "running", b: "queued", c: "queued" });
  // The summaries say who works and who waits, from the chats themselves.
  expect(
    (await executions(engine, parent.id)).map((e) => [e.name, e.status]).sort(),
  ).toEqual([
    ["A", "running"],
    ["B", "waiting"],
    ["C", "waiting"],
  ]);
  // The waiting ones are stopped without ever starting; the starter did it itself, so nothing is told.
  gates.get("a")!();
  await until(() => gates.has("b"), "the second to start");
  expect(states()).toMatchObject({ a: "completed", b: "running", c: "queued" });
  gates.get("b")!();
  await until(() => gates.has("c"), "the third to start");
  gates.get("c")!();
  await idle(engine);
  expect(order).toEqual(["a", "b", "c"]);
  expect(orchestra.issued.length).toBeGreaterThan(0);
});

it("returns answers to a wait, and does not tell them again", async () => {
  const seen: ProviderContext[] = [];
  let waited: any;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      waited = await o.call(c.conversationId, "orchestra_wait", { seconds: 5 });
      say(c, "done", "Ho la risposta.");
    } else if (c.text.includes("compito")) {
      await new Promise((r) => setTimeout(r, 30));
      say(c, "r", "risposta a");
    }
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  expect(waited.finished).toEqual([
    expect.objectContaining({
      key: "a",
      state: "completed",
      answer: "risposta a",
    }),
  ]);
  expect(waited.working).toEqual([]);
  // One turn only: what a wait returned is read, and wakes nobody.
  expect(texts(seen, parent.id)).toEqual(["delega"]);
});

it("steers an answer into the starter's turn while it still works", async () => {
  const steered: string[] = [];
  let release!: () => void;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      c.registerSteer!(async (input) => {
        steered.push(input.text);
        release();
        return { delivery: "provider" as const };
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await new Promise<void>((r) => (release = r));
      say(c, "done", "Integrato.");
    } else if (c.text.includes("compito")) say(c, "r", "risposta a");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await idle(engine);
  expect(steered).toHaveLength(1);
  expect(steered[0]).toContain("[Orchestra: a chat you started has ended.");
  expect(steered[0]).toContain("risposta a");
  // It joined the turn: no wake was needed, none counted.
  expect(engine.conversations.get(parent.id)!.orchestraWakes).toBeUndefined();
  expect((await page(engine, parent.id)).filter((i) => i.botMessage?.direction === "in")).toEqual([
    expect.objectContaining({ title: "A", status: "completed" }),
  ]);
});

it("tells an answer again when the starter's model never took the steer", async () => {
  const seen: ProviderContext[] = [];
  const steered: string[] = [];
  let release!: () => void;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      // Like Claude's queue: the words are held, and here the turn ends before the model reads them.
      c.registerSteer!(async (input) => {
        steered.push(input.text);
        c.inputState?.(input.id, "queued", Date.now());
        setTimeout(() => {
          c.inputState?.(input.id, "dropped", Date.now());
          release();
        }, 30);
        return { delivery: "input_channel" as const, awaiting: true };
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await new Promise<void>((r) => (release = r));
    } else if (c.text.includes("compito")) say(c, "r", "risposta a");
    else say(c, "w", "Ricevuta.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () => texts(seen, parent.id).length === 2,
    "the answer to be told again",
  );
  await idle(engine);
  // It was steered once and dropped; nothing was marked read, so the turn's end woke the starter with it.
  expect(steered).toHaveLength(1);
  expect(texts(seen, parent.id)[1]).toContain("risposta a");
  expect(
    engine.conversations.get(children(engine, parent.id)[0]!.id)!.orchestra!
      .report,
  ).toMatchObject({ read: true });
  expect(engine.conversations.get(parent.id)!.orchestraWakes).toBe(1);
  // The row of the steer that was lost says so; the one that arrived is complete.
  expect(
    (await page(engine, parent.id))
      .filter((i) => i.botMessage?.direction === "in")
      .map((i) => i.status),
  ).toEqual(["interrupted", "completed"]);
});

it("does not steer answers into a provider that cannot say whether its model took them", async () => {
  const seen: ProviderContext[] = [];
  const steered: string[] = [];
  let release!: () => void;
  const root = await mkdtemp(join(tmpdir(), "cadrega-orchestra-"));
  const settings = orchestraSettingsSchema.parse({ enabled: true });
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    STORAGE.map((method) => [
      method,
      async (...args: any[]) => (db as any)[method](...args),
    ]),
  ) as AsyncPersistence;
  const orchestra = fakeMcp();
  const adapter: Adapter = async (c) => {
    seen.push(c);
    if (c.text === "delega") {
      c.registerSteer!(async (input) => {
        steered.push(input.text);
        return { delivery: "provider" as const };
      });
      await orchestra.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
        provider: "codex",
      });
      await new Promise<void>((r) => (release = r));
    } else if (c.text.includes("compito")) say(c, "r", "risposta a");
    else say(c, "w", "Ricevuta.");
  };
  const engine = new Engine(
    storage,
    { codex: adapter, meta: adapter },
    {
      defaultCwd: root,
      orchestraMcp: orchestra.mcp,
      orchestraPace: PACE,
      orchestraSettings: { get: async () => settings, save: async () => {} },
      history: () => ({ instruction: "", env: {}, revoke() {} }),
    },
  );
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const parent = (await engine.request({
    method: "conversation.create",
    title: "Direttore",
    cwd: root,
    provider: "meta",
    permissions: { meta: "fullAccess", codex: "fullAccess" },
  })) as Conversation;
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () => children(engine, parent.id)[0]?.orchestra?.report,
    "the chat to finish while its starter works",
  );
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 80));
  // Meta acknowledges a steer and may never read it: the answer waits for the turn to end.
  expect(steered).toEqual([]);
  expect(
    children(engine, parent.id)[0]!.orchestra!.report!.read,
  ).toBeUndefined();
  release();
  await until(
    () => texts(seen, parent.id).length === 2,
    "the wake after the turn",
  );
  await idle(engine);
  expect(texts(seen, parent.id)[1]).toContain("risposta a");
});

it("stops every started chat when the idle starter is stopped, and wakes nobody", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "b",
        title: "B",
        prompt: "compito b",
      });
    } else if (c.text.includes("compito"))
      await new Promise((_, reject) =>
        c.signal.addEventListener("abort", () => reject(new Error("stopped"))),
      );
    else say(c, "ok", "Va bene.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () =>
      !engine.runs.has(parent.id) &&
      children(engine, parent.id).every((c) => c.orchestra!.live),
    "the chats to work alone",
  );
  // Wire 4: a Stop names its object, never the chat as a whole: an idle starter shows none. The
  // person stops the chats it started with their own control (the composer's «Ferma le chat
  // avviate»): `orchestra.stopStarted` on the starter.
  expect(shownStopTarget(engine.conversations.get(parent.id)!)).toBeUndefined();
  // It names the starter's last turn as the page was told it.
  const drawn = ((await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] }).conversations.find((c) => c.id === parent.id)!;
  expect(
    await engine.request({ method: "orchestra.stopStarted", conversationId: parent.id, turnId: drawn.lastTurnId! }),
  ).toEqual({ stopped: expect.arrayContaining(children(engine, parent.id).map((c) => c.id)) });
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  expect(children(engine, parent.id).map((c) => c.orchestra!.report)).toEqual([
    expect.objectContaining({ status: "interrupted", reason: "person" }),
    expect.objectContaining({ status: "interrupted", reason: "person" }),
  ]);
  expect((await executions(engine, parent.id)).map((e) => e.status)).toEqual([
    "stopped",
    "stopped",
  ]);
  expect(texts(seen, parent.id)).toEqual(["delega"]);
  // The person's next message carries what happened to them.
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "e adesso?",
  });
  await idle(engine);
  const next = texts(seen, parent.id)[1]!;
  expect(next).toContain(
    "[Orchestra: since your last turn 2 chats you started have ended.",
  );
  expect(next).toContain("was stopped by the person");
  expect(next.endsWith("e adesso?")).toBe(true);
});

it("lets only as many levels start chats as the person allows", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root, orchestra } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega")
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito con delega",
        });
      else if (c.text.includes("compito con delega"))
        await o.call(c.conversationId, "orchestra_start", {
          key: "n",
          title: "Nipote",
          prompt: "compito finale",
        });
      else if (c.text.includes("compito finale")) {
        await expect(
          o.call(c.conversationId, "orchestra_start", {
            key: "x",
            title: "X",
            prompt: "ancora",
          }),
        ).rejects.toThrow(/cannot start chats of its own/);
        say(c, "r", "fatto");
      }
    },
    { depth: 2 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () => seen.some((c) => c.text.includes("compito finale")),
    "the grandchild",
  );
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  const child = children(engine, parent.id)[0]!;
  const grandchild = children(engine, child.id)[0]!;
  expect(grandchild.orchestra).toMatchObject({
    parent: child.id,
    root: parent.id,
    depth: 2,
  });
  // The deepest level starts nothing: it is given orchestra_note alone (B1), and reads only about it.
  expect(
    seen.find((c) => c.conversationId === child.id)!.orchestra,
  ).toBeDefined();
  const deepest = seen.find((c) => c.conversationId === grandchild.id)!;
  expect(deepest.orchestra).toBeDefined();
  expect(orchestra.offered(grandchild.id)).toEqual(["orchestra_note"]);
  expect(deepest.instruction).toContain("orchestra_note");
  expect(deepest.instruction).not.toContain("orchestra_start");
  expect(orchestra.offered(child.id)).toContain("orchestra_start");
  expect(orchestra.offered(child.id)).toContain("orchestra_note");
  // The person's chat has no starter to tell.
  expect(orchestra.offered(parent.id)).not.toContain("orchestra_note");
  // Each answer went one level up: the grandchild's to the child, the child's to the first chat.
  expect(
    texts(seen, child.id).some(
      (t) => t.includes("[Orchestra:") && t.includes("Nipote"),
    ),
  ).toBe(true);
  expect(
    texts(seen, parent.id).some(
      (t) => t.includes("[Orchestra:") && t.includes('"A"'),
    ),
  ).toBe(true);
  // The tree as the panels read it.
  const tree = (await engine.request({
    method: "orchestra.chats",
    conversationId: parent.id,
  })) as { chats: any[] };
  expect(tree.chats).toEqual([
    expect.objectContaining({
      id: child.id,
      depth: 1,
      under: [
        expect.objectContaining({ id: grandchild.id, depth: 2, under: [] }),
      ],
    }),
  ]);
});

it("reports a chat that started chats of its own only when they have finished too", async () => {
  const seen: ProviderContext[] = [];
  let release!: () => void;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega")
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito con delega",
      });
    else if (c.text.includes("compito con delega")) {
      await o.call(c.conversationId, "orchestra_start", {
        key: "n",
        title: "Nipote",
        prompt: "compito finale",
      });
      say(c, "r", "Ho avviato una chat e aspetto.");
    } else if (c.text.includes("compito finale")) {
      await new Promise<void>((r) => (release = r));
      say(c, "r", "risultato del nipote");
    } else if (
      c.text.includes("[Orchestra:") &&
      c.text.includes("risultato del nipote")
    )
      say(c, "r", "Integrato: il nipote dice 42.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  const child = await until(
    () => children(engine, parent.id).find((c) => c.orchestra!.held),
    "the chat to wait for its own",
  );
  // Its turn has ended, but it has not finished: nothing is told, and its starter sees it still at work.
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  expect(texts(seen, parent.id)).toEqual(["delega"]);
  expect(child.orchestra!.report).toBeUndefined();
  expect((await executions(engine, parent.id))[0]).toMatchObject({
    status: "running",
    chat: { state: "waiting", chats: 1 },
  });
  release();
  await until(
    () => texts(seen, parent.id).length === 2,
    "the first chat to be told",
  );
  await idle(engine);
  // One message, with the answer the chat wrote once it had its own chat's result.
  expect(texts(seen, parent.id)[1]).toContain("Integrato: il nipote dice 42.");
  expect(texts(seen, parent.id)[1]).not.toContain(
    "Ho avviato una chat e aspetto.",
  );
  expect(engine.conversations.get(child.id)!.orchestra).toMatchObject({
    report: { status: "completed", read: true },
  });
  expect(engine.conversations.get(child.id)!.orchestra!.held).toBeUndefined();
  // The turn that woke it went on under the same row: one activation, closed when the chat finished, with its time.
  const [execution] = await executions(engine, parent.id);
  expect(execution).toMatchObject({
    status: "completed",
    endedAt: expect.any(Number),
  });
  expect(execution!.activations).toEqual([
    expect.objectContaining({
      status: "completed",
      endedAt: expect.any(Number),
    }),
  ]);
  expect(
    (await page(engine, parent.id)).filter((i) => i.activity?.chat),
  ).toHaveLength(1);
});

it("stops one started chat from its row, and shows it in the sidebar when asked", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "b",
        title: "B",
        prompt: "compito b",
      });
    } else if (c.text.includes("compito a"))
      await new Promise((_, reject) =>
        c.signal.addEventListener("abort", () => reject(new Error("stopped"))),
      );
    else if (c.text.includes("compito b")) {
      await new Promise((r) => setTimeout(r, 150));
      say(c, "r", "fatto b");
    }
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  const a = await until(
    () =>
      children(engine, parent.id).find(
        (c) => c.orchestra!.key === "a" && c.orchestra!.live,
      ),
    "the first chat to work",
  );
  // Promoted, it is a row of the sidebar; the summaries say so.
  expect(
    await engine.request({
      method: "orchestra.show",
      conversationId: a.id,
      shown: true,
    }),
  ).toEqual({ shown: true });
  expect(engine.conversations.get(a.id)!.orchestra!.shown).toBe(true);
  // The stop of its row in the starter's summaries is the chat's own Stop, by the person.
  expect(
    await engine.request({
      method: "execution.stop",
      conversationId: parent.id,
      executionId: a.id,
    }),
  ).toEqual({ accepted: true });
  await until(
    () => texts(seen, parent.id).length === 2,
    "the starter to be told about the other",
  );
  await idle(engine);
  expect(engine.conversations.get(a.id)!.orchestra!.report).toMatchObject({
    status: "interrupted",
    reason: "person",
  });
  // The one the person stopped is not worth a message; it travels with the answer that is.
  const told = texts(seen, parent.id)[1]!;
  expect(told).toContain("fatto b");
  expect(told).toContain('"A" (key a');
  expect(told).toContain("was stopped by the person");
  expect(
    (await executions(engine, parent.id))
      .map((e) => [e.name, e.status, !!e.chat?.shown])
      .sort(),
  ).toEqual([
    ["A", "stopped", true],
    ["B", "completed", false],
  ]);
});

it("carries out a score: each task starts when what it needs has completed, and its writer is told once", async () => {
  const seen: ProviderContext[] = [];
  const order: string[] = [];
  const gates = new Map<string, () => void>();
  let declared: any;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "piano") {
      declared = await o.call(c.conversationId, "orchestra_score", {
        key: "rilascio",
        title: "Rilascio",
        tasks: [
          {
            id: "d",
            title: "Verifica",
            prompt: "compito d",
            needs: ["b", "c"],
          },
          { id: "a", title: "Analisi", prompt: "compito a" },
          {
            id: "b",
            title: "Codice",
            prompt: "compito b",
            needs: ["a"],
            provider: "claude",
          },
          { id: "c", title: "Test", prompt: "compito c", needs: ["a"] },
        ],
      });
      return;
    }
    const task = /compito (\w)/.exec(c.text)?.[1];
    if (!task) return say(c, "w", "Ricevuto il rilascio.");
    order.push(task);
    await new Promise<void>((r) => gates.set(task, r));
    say(c, "r", `esito di ${task}`);
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "piano",
  });
  await until(
    () => gates.has("a") && !engine.runs.has(parent.id),
    "the first task to work alone",
  );
  // Only what needs nothing has started; the rest waits for it, and is no chat yet.
  expect(order).toEqual(["a"]);
  expect(declared.score).toMatchObject({ key: "rilascio", state: "going" });
  expect(declared.next).toContain("when the whole score has ended");
  expect(children(engine, parent.id).map((c) => c.orchestra!.key)).toEqual([
    "rilascio:a",
  ]);
  gates.get("a")!();
  await until(
    () => gates.has("b") && gates.has("c"),
    "the two that needed the first",
  );
  expect(order.slice(1).sort()).toEqual(["b", "c"]);
  // Nobody was told about the first task: the score has not ended.
  expect(texts(seen, parent.id)).toEqual(["piano"]);
  // A task is given the answers of what it needed, and may read those chats.
  const b = seen.find((c) => c.text.includes("compito b"))!;
  expect(b.provider).toBe("claude");
  expect(b.text).toContain(
    "[These tasks of the same work completed before yours",
  );
  expect(b.text).toContain("esito di a");
  gates.get("b")!();
  await new Promise((r) => setTimeout(r, 60));
  expect(order).not.toContain("d");
  gates.get("c")!();
  await until(() => gates.has("d"), "the last task");
  const d = seen.find((c) => c.text.includes("compito d"))!;
  expect(d.text).toContain("esito di b");
  expect(d.text).toContain("esito di c");
  gates.get("d")!();
  await until(
    () => texts(seen, parent.id).length === 2,
    "the writer to be told",
  );
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  // One message, at the end, with every answer and what the score came to.
  const told = texts(seen, parent.id);
  expect(told).toHaveLength(2);
  expect(told[1]).toContain(
    'Your score "Rilascio" (key rilascio) has ended: 4 completed.',
  );
  for (const task of ["a", "b", "c", "d"])
    expect(told[1]).toContain(`esito di ${task}`);
  const tree = (await engine.request({
    method: "orchestra.chats",
    conversationId: parent.id,
  })) as { chats: any[]; scores: any[] };
  expect(tree.scores[0]).toMatchObject({
    id: "rilascio",
    endedAt: expect.any(Number),
    tasks: expect.arrayContaining([
      expect.objectContaining({ id: "d", state: "started", needs: ["b", "c"] }),
    ]),
  });
  expect(tree.chats.map((c) => c.score.task).sort()).toEqual([
    "a",
    "b",
    "c",
    "d",
  ]);
  // Tasks that started between the writer's turns have their rows in its last turn, not in a turn of their own.
  const turns = (
    (await engine.request({
      method: "turns.list",
      conversationId: parent.id,
    })) as { runId: string }[]
  ).map((t) => t.runId);
  const taskRows = (await page(engine, parent.id)).filter(
    (i) => i.activity?.chat,
  );
  expect(taskRows).toHaveLength(4);
  expect(taskRows.every((i) => i.runId === turns[0])).toBe(true);
});

it("skips what needed a task that failed, and refuses a score that could never run", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "piano") {
      await expect(
        o.call(c.conversationId, "orchestra_score", {
          key: "x",
          title: "X",
          tasks: [
            { id: "a", title: "A", prompt: "p", needs: ["b"] },
            { id: "b", title: "B", prompt: "p", needs: ["a"] },
          ],
        }),
      ).rejects.toThrow(/need each other in a circle: a → b → a/);
      await expect(
        o.call(c.conversationId, "orchestra_score", {
          key: "x",
          title: "X",
          tasks: [{ id: "a", title: "A", prompt: "p", needs: ["z"] }],
        }),
      ).rejects.toThrow(/needs "z", which is not a task/);
      await o.call(c.conversationId, "orchestra_score", {
        key: "catena",
        title: "Catena",
        tasks: [
          { id: "a", title: "A", prompt: "compito a" },
          { id: "b", title: "B", prompt: "compito b", needs: ["a"] },
          { id: "c", title: "C", prompt: "compito c", needs: ["b"] },
          { id: "solo", title: "Solo", prompt: "compito solo" },
        ],
      });
    } else if (c.text.includes("compito a"))
      throw new Error("il modello non risponde");
    else if (c.text.includes("compito")) say(c, "r", "fatto");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "piano",
  });
  await until(
    () => texts(seen, parent.id).length === 2,
    "the writer to be told",
  );
  await idle(engine);
  // What needed the failed task never became a chat; what did not, ran.
  expect(
    children(engine, parent.id)
      .map((c) => c.orchestra!.key)
      .sort(),
  ).toEqual(["catena:a", "catena:solo"]);
  const told = texts(seen, parent.id)[1]!;
  expect(told).toContain(
    'Your score "Catena" (key catena) has ended: 1 completed, 1 did not (a), 2 never started because what they needed did not complete (b: "a" did not complete, c: "b" did not complete).',
  );
  expect(told).toContain("il modello non risponde");
});

const QUESTION = {
  title: "Domanda",
  detail: "",
  questions: [
    { id: "q1", question: "Quale branch uso?", options: ["main", "dev"] },
  ],
};

it("passes a started chat's question to its starter's agent where the person allows it, a few times", async () => {
  const seen: ProviderContext[] = [];
  const got: unknown[] = [];
  let refusal = "";
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega")
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito con domanda",
        });
      else if (c.text.includes("compito con domanda")) {
        // The same question twice: the second is not the agent's to answer again.
        got.push((await c.approve(QUESTION)).answers);
        got.push((await c.approve(QUESTION)).answers);
        say(c, "r", "fatto con le risposte");
      } else if (c.text.includes("is asking a question")) {
        const answered = await o.call(c.conversationId, "orchestra_answer", {
          to: "a",
          answers: ["dev"],
        });
        expect(answered.left_in_this_turn).toBe(2);
        await until(
          async () =>
            (await engine.orchestra.chats(c.conversationId))[0]?.question &&
            !got[1] &&
            got.length === 1,
          "the same question again",
        );
        refusal = await o
          .call(c.conversationId, "orchestra_answer", {
            to: "a",
            answers: ["dev"],
          })
          .then(
            () => "",
            (e: Error) => e.message,
          );
      }
    },
    { answers: "starter" },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => refusal, "the second answer to be refused");
  // The agent was asked with the question and its options, and its answer reached the chat as the person's would.
  const asked = texts(seen, parent.id)[1]!;
  expect(asked).toContain(
    '"A" (key a), a chat you started, is asking a question',
  );
  expect(asked).toContain("Quale branch uso?");
  expect(asked).toContain('Options: "main", "dev"');
  expect(got[0]).toEqual({ q1: ["dev"] });
  expect(refusal).toContain(
    "It asks again what you already answered: this one is the person's.",
  );
  // The person answers the one the agent may not.
  const [child] = children(engine, parent.id);
  expect((await executions(engine, parent.id))[0]!.chat).toMatchObject({
    state: "approval",
    asks: true,
    question: "Quale branch uso?",
  });
  const pending = [...engine.approvals.values()].find(
    (a) => a.data.conversationId === child!.id,
  )!;
  await engine.request({
    method: "approval.resolve",
    ...openSubject(engine, pending.data.id),
    id: pending.data.id,
    allow: true,
    answers: { q1: "main" },
  });
  await until(
    () =>
      texts(seen, parent.id).some((t) => t.includes("fatto con le risposte")),
    "the chat's answer",
  );
  await idle(engine);
  expect(got[1]).toEqual({ q1: ["main"] });
});

it("leaves a started chat's question to the person by default, and ends its starter's wait", async () => {
  let waited: any;
  let refusal = "";
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito con domanda",
      });
      waited = await o.call(c.conversationId, "orchestra_wait", {
        seconds: 20,
      });
      refusal = await o
        .call(c.conversationId, "orchestra_answer", {
          to: "a",
          answers: ["dev"],
        })
        .then(
          () => "",
          (e: Error) => e.message,
        );
    } else if (c.text.includes("compito con domanda")) {
      await c.approve(QUESTION);
      say(c, "r", "fatto");
    }
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => refusal, "the wait to end on the question");
  // The wait did not run its twenty seconds: a chat that asks will not finish by waiting.
  expect(waited.finished).toEqual([]);
  expect(waited.asking).toEqual([
    expect.objectContaining({
      key: "a",
      asks: expect.stringContaining("Quale branch uso?"),
      note: expect.stringContaining("The person answers the questions"),
    }),
  ]);
  expect(refusal).toContain(
    "The person answers the questions of the chats you start",
  );
  const [child] = children(engine, parent.id);
  const pending = [...engine.approvals.values()].find(
    (a) => a.data.conversationId === child!.id,
  )!;
  await engine.request({
    method: "approval.resolve",
    ...openSubject(engine, pending.data.id),
    id: pending.data.id,
    allow: true,
    answers: { q1: "main" },
  });
  await idle(engine);
});

it("detaches a started chat: it is the person's own, and its starter is told once", async () => {
  const seen: ProviderContext[] = [];
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "b",
        title: "B",
        prompt: "compito b",
      });
    } else if (c.text.includes("compito")) {
      const key = /compito (\w)/.exec(c.text)![1]!;
      await new Promise<void>((r) => gates.set(key, r));
      say(c, "r", `fatto ${key}`);
    } else say(c, "w", "Ricevuto.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () => gates.has("a") && gates.has("b") && !engine.runs.has(parent.id),
    "both chats to work alone",
  );
  const a = children(engine, parent.id).find((c) => c.orchestra!.key === "a")!;
  expect(
    await engine.request({ method: "orchestra.detach", conversationId: a.id }),
  ).toEqual({ detached: true });
  // A chat like any other: no tie, only where it came from. Its starter's row says so and still opens it.
  expect(engine.conversations.get(a.id)).toMatchObject({
    orchestraWas: { parent: parent.id, key: "a" },
  });
  expect(engine.conversations.get(a.id)!.orchestra).toBeUndefined();
  expect(children(engine, parent.id).map((c) => c.orchestra!.key)).toEqual([
    "b",
  ]);
  expect(
    (await executions(engine, parent.id))
      .map((e) => [e.name, e.chat?.state])
      .sort(),
  ).toEqual([
    ["A", "detached"],
    ["B", "running"],
  ]);
  // It goes on and ends, and nobody is told: only the other one's answer wakes the starter, with the news of the first.
  gates.get("a")!();
  await until(() => !engine.runs.has(a.id), "the detached chat to end");
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  expect(texts(seen, parent.id)).toEqual(["delega"]);
  gates.get("b")!();
  await until(
    () => texts(seen, parent.id).length === 2,
    "the starter to be told",
  );
  await idle(engine);
  const told = texts(seen, parent.id)[1]!;
  expect(told).toContain("fatto b");
  expect(told).not.toContain("fatto a");
  expect(told).toContain(
    'The person detached "A" (key a) from your work: it is their own chat now.',
  );
  expect(engine.conversations.get(a.id)!.orchestraWas!.told).toBe(true);
});

it("opens a new chat for the person when asked: nothing comes back from it", async () => {
  const seen: ProviderContext[] = [];
  let result: any;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "apri")
      result = await o.call(c.conversationId, "orchestra_start", {
        key: "idea",
        title: "Un'altra idea",
        prompt: "esplora l'idea",
        provider: "claude",
        detached: true,
      });
    else if (c.text.includes("esplora")) say(c, "r", "ecco l'idea");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "apri",
  });
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  expect(result.started).toEqual([
    expect.objectContaining({
      key: "idea",
      state: "detached",
      provider: "claude",
    }),
  ]);
  expect(result.next).toBeUndefined();
  const made = [...engine.conversations.values()].find(
    (c) => c.title === "Un'altra idea",
  )!;
  expect(made).toMatchObject({
    provider: "claude",
    orchestraWas: { parent: parent.id, born: true },
  });
  expect(made.orchestra).toBeUndefined();
  // It was told whose chat it is, and its starter was not woken by its answer.
  expect(texts(seen, made.id)[0]).toContain("This is the person's own chat");
  expect(texts(seen, parent.id)).toEqual(["apri"]);
  expect((await executions(engine, parent.id))[0]).toMatchObject({
    name: "Un'altra idea",
    status: "completed",
    chat: { state: "detached" },
  });
});


it("starts a chat on the model, effort and account named, and on the account that has the model", async () => {
  const seen: ProviderContext[] = [];
  const errors: string[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text !== "delega") return say(c, "r", "fatto");
      const fails = async (args: Record<string, unknown>) =>
        errors.push(
          await o
            .call(c.conversationId, "orchestra_start", {
              title: "X",
              prompt: "compito",
              ...args,
            })
            .then(
              () => "started",
              (e: Error) => e.message,
            ),
        );
      await fails({ key: "x1", provider: "claude", model: "nessuno" });
      await fails({
        key: "x2",
        provider: "claude",
        model: "opus",
        effort: "ultra",
      });
      await fails({ key: "x3", provider: "claude", account: "claude:altro" });
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
        provider: "claude",
        model: "opus",
        effort: "high",
      });
      // Only the second account has this model: the chat runs there, not on the default one.
      await o.call(c.conversationId, "orchestra_start", {
        key: "b",
        title: "B",
        prompt: "compito b",
        provider: "claude",
        model: "solo-lavoro",
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "c",
        title: "C",
        prompt: "compito c",
        provider: "claude",
        model: "opus",
        account: "claude:lavoro",
      });
      // Nothing named: the starter's own model, with its effort.
      await o.call(c.conversationId, "orchestra_start", {
        key: "d",
        title: "D",
        prompt: "compito d",
      });
    },
    { parallel: 8 },
    {
      catalog: async () => ({
        errors: {},
        models: [
          model("codex", "gpt", undefined, ["low", "high"], true),
          model("claude", "sonnet", undefined, ["low", "high"], true),
          model("claude", "opus"),
          model("claude", "opus", "claude:lavoro"),
          model("claude", "solo-lavoro", "claude:lavoro"),
        ],
      }),
    },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
    selection: { provider: "codex", model: "gpt", effort: "high" },
  });
  await until(
    () => children(engine, parent.id).length === 4 && !engine.runs.size,
    "the four chats",
  );
  expect(errors[0]).toContain(
    'claude has no model "nessuno". Some it has: sonnet, opus',
  );
  expect(errors[1]).toContain('opus has no effort "ultra". It has: low, high');
  expect(errors[2]).toContain('No account "claude:altro" of claude');
  const by = Object.fromEntries(
    children(engine, parent.id).map((c) => [c.orchestra!.key, c]),
  );
  expect(by.a).toMatchObject({
    provider: "claude",
    model: "opus",
    effort: "high",
  });
  expect(by.a!.providerInstanceId).toBeUndefined();
  expect(by.b).toMatchObject({
    provider: "claude",
    model: "solo-lavoro",
    providerInstanceId: "claude:lavoro",
  });
  expect(by.c).toMatchObject({
    provider: "claude",
    model: "opus",
    providerInstanceId: "claude:lavoro",
  });
  expect(by.d).toMatchObject({
    provider: "codex",
    model: "gpt",
    effort: "high",
  });
  // What each turn ran on is what was chosen.
  expect(seen.find((c) => c.conversationId === by.a!.id)).toMatchObject({
    provider: "claude",
    model: "opus",
    effort: "high",
  });
});

it("keeps a steered answer unread until the model takes it, and tells it once", async () => {
  const seen: ProviderContext[] = [];
  let take: (() => void) | undefined;
  let release!: () => void;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      c.registerSteer!(async (input) => {
        c.inputState?.(input.id, "queued", Date.now());
        take = () => c.inputState?.(input.id, "seen", Date.now());
        return { delivery: "input_channel" as const, awaiting: true };
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await new Promise<void>((r) => (release = r));
    } else if (c.text.includes("compito")) say(c, "r", "risposta a");
    else say(c, "w", "Ricevuta.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => take, "the answer to be held by the provider");
  await new Promise((r) => setTimeout(r, PACE.cohortMax));
  const report = () =>
    engine.conversations.get(children(engine, parent.id)[0]!.id)!.orchestra!
      .report!;
  // Sent, held, not yet taken by the model: not read.
  expect(report().read).toBeUndefined();
  take!();
  await until(
    () => report().read,
    "the answer to be read once the model has it",
  );
  release();
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  // The model had it in its turn: nothing wakes the starter with it again.
  expect(texts(seen, parent.id)).toEqual(["delega"]);
  expect(
    (await page(engine, parent.id))
      .filter((i) => i.botMessage?.direction === "in")
      .map((i) => i.status),
  ).toEqual(["completed"]);
});

it("returns each answer of a wait once: it is not told into the turn meanwhile", async () => {
  const seen: ProviderContext[] = [];
  const steered: string[] = [];
  const gates = new Map<string, () => void>();
  let first: any, second: any;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      c.registerSteer!(async (input) => {
        steered.push(input.text);
        return { delivery: "provider" as const };
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "b",
        title: "B",
        prompt: "compito b",
      });
      first = await o.call(c.conversationId, "orchestra_wait", { seconds: 20 });
      // Both were returned: waiting again has nothing new to say.
      second = await o.call(c.conversationId, "orchestra_wait", {
        seconds: 1,
        until: "any",
      });
    } else if (c.text.includes("compito")) {
      const key = /compito (\w)/.exec(c.text)![1]!;
      await new Promise<void>((r) => gates.set(key, r));
      say(c, "r", `risposta ${key}`);
    }
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => gates.has("a") && gates.has("b"), "both chats to work");
  gates.get("a")!();
  // The first has ended while the wait goes on for both: its answer stays for the wait.
  await until(
    () =>
      children(engine, parent.id).find((c) => c.orchestra!.key === "a")!
        .orchestra!.report,
    "the first to end",
  );
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 80));
  expect(steered).toEqual([]);
  gates.get("b")!();
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 80));
  await idle(engine);
  expect(first.finished.map((f: any) => [f.key, f.answer]).sort()).toEqual([
    ["a", "risposta a"],
    ["b", "risposta b"],
  ]);
  expect(second).toMatchObject({
    finished: [],
    working: [],
    already_told: ["a", "b"],
  });
  expect(steered).toEqual([]);
  expect(texts(seen, parent.id)).toEqual(["delega"]);
});

it("ends a score when a task still waiting for a place is stopped", async () => {
  const seen: ProviderContext[] = [];
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "piano")
        return void (await o.call(c.conversationId, "orchestra_score", {
          key: "s",
          title: "Piano",
          tasks: [
            { id: "a", title: "A", prompt: "compito a" },
            { id: "b", title: "B", prompt: "compito b" },
            { id: "c", title: "C", prompt: "compito c", needs: ["b"] },
          ],
        }));
      const key = /compito (\w)/.exec(c.text)?.[1];
      if (!key) return say(c, "w", "Ricevuto.");
      await new Promise<void>((r) => gates.set(key, r));
      say(c, "r", `fatto ${key}`);
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "piano",
  });
  await until(
    () => gates.has("a") && !engine.runs.has(parent.id),
    "the first task to work alone",
  );
  // The second task has a chat but no place yet. Stopped there, it must not leave the score waiting for it for ever.
  const b = children(engine, parent.id).find(
    (c) => c.orchestra!.key === "s:b",
  )!;
  expect(b.orchestra!.pending).toBeDefined();
  await engine.request({ method: "orchestra.stop", conversationId: b.id });
  gates.get("a")!();
  await until(
    () => texts(seen, parent.id).length === 2,
    "the writer to be told the score ended",
  );
  await idle(engine);
  const told = texts(seen, parent.id)[1]!;
  expect(told).toContain(
    'Your score "Piano" (key s) has ended: 1 completed, 1 did not (b), 1 never started because what they needed did not complete (c: "b" did not complete).',
  );
  expect(told).toContain("fatto a");
  expect(
    seen.some(
      (c) => c.text.includes("compito b") || c.text.includes("compito c"),
    ),
  ).toBe(false);
});

it("does not report a chat whose own chat has just answered until it has been told that answer", async () => {
  const seen: ProviderContext[] = [];
  let release!: () => void;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega")
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito con delega",
      });
    else if (c.text.includes("compito con delega")) {
      // It cannot be steered: its chat's answer arrives while it still works, and waits for its turn to end.
      await o.call(c.conversationId, "orchestra_start", {
        key: "n",
        title: "Nipote",
        prompt: "compito finale",
      });
      await new Promise<void>((r) => (release = r));
      say(c, "r", "Non ho ancora la risposta del nipote.");
    } else if (c.text.includes("compito finale"))
      say(c, "r", "risultato del nipote");
    else if (
      c.text.includes("[Orchestra:") &&
      c.text.includes("risultato del nipote")
    )
      say(c, "r", "Integrato: 42.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  const child = await until(() => children(engine, parent.id)[0], "the chat");
  await until(
    () => children(engine, child.id)[0]?.orchestra?.report,
    "its own chat to answer while it works",
  );
  release();
  await until(
    () => texts(seen, parent.id).length === 2,
    "the first chat to be told",
  );
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 80));
  await idle(engine);
  // One message to the first chat, with what the middle one wrote once it knew.
  expect(texts(seen, parent.id)).toHaveLength(2);
  expect(texts(seen, parent.id)[1]).toContain("Integrato: 42.");
  expect(texts(seen, parent.id)[1]).not.toContain("Non ho ancora la risposta");
});

it("says when a started chat has answered and only waits for what it left running", async () => {
  const seen: ProviderContext[] = [];
  let release!: () => void;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega")
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
    else if (c.text.includes("compito a")) {
      // The task tells it to leave nothing running behind its answer.
      expect(c.text).toContain(
        "leave no background command, watcher or sleep behind",
      );
      const e = new TurnEmitter(c);
      e.start("r", "assistant", "Answer", "risposta a");
      e.complete("r");
      // As Claude and Codex do when the model has ended and a background job of its is still alive.
      e.phase("waiting_for_agents");
      await new Promise<void>((r) => (release = r));
    } else say(c, "w", "Ricevuta.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    async () => (await executions(engine, parent.id))[0]?.chat?.lingers,
    "the chat to linger",
  );
  // It has answered, but its turn is open: nothing is told yet, and its starter can see why.
  expect((await executions(engine, parent.id))[0]).toMatchObject({
    status: "running",
    chat: { state: "running", lingers: true },
  });
  expect(texts(seen, parent.id)).toEqual(["delega"]);
  release();
  await until(
    () => texts(seen, parent.id).length === 2,
    "the answer, once its turn ends",
  );
  await idle(engine);
  expect(texts(seen, parent.id)[1]).toContain("risposta a");
  expect(
    (await executions(engine, parent.id))[0]!.chat!.lingers,
  ).toBeUndefined();
});

it("gives no tools while Orchestra is off", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root, orchestra } = await setup(
    async (c) => void seen.push(c),
    { enabled: false },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "ciao",
  });
  await idle(engine);
  expect(seen[0]!.orchestra).toBeUndefined();
  expect(seen[0]!.instruction).not.toContain("cadrega_orchestra");
  expect(orchestra.issued).toEqual([]);
});

it("stops asking the starter after too many wakes, until the person writes", async () => {
  const seen: ProviderContext[] = [];
  let n = 0;
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text.includes("compito")) return say(c, "r", "fatto");
      // Every turn of the starter, woken or not, starts one more chat.
      if (!c.text.endsWith("basta"))
        await o.call(c.conversationId, "orchestra_start", {
          key: `k${n++}`,
          title: `K${n}`,
          prompt: "compito",
        });
    },
    { wakes: 2 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "via",
  });
  await until(
    () => children(engine, parent.id).length === 3 && !engine.runs.size,
    "three chats",
  );
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 100));
  await idle(engine);
  // Two wakes, then the third answer waits.
  expect(texts(seen, parent.id)).toHaveLength(3);
  expect(engine.conversations.get(parent.id)!.orchestraWakes).toBe(2);
  expect(
    children(engine, parent.id).filter(
      (c) => c.orchestra!.report && !c.orchestra!.report.read,
    ),
  ).toHaveLength(1);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "basta",
  });
  await idle(engine);
  expect(texts(seen, parent.id)[3]).toContain(
    "[Orchestra: since your last turn a chat you started has ended.",
  );
  expect(engine.conversations.get(parent.id)!.orchestraWakes).toBeUndefined();
});

it("goes on with a started chat that a restart cut off, and tells its starter in the end", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-orchestra-"));
  const settings = orchestraSettingsSchema.parse({ enabled: true });
  let hang = true;
  const seen: ProviderContext[] = [];
  const adapter = async (c: ProviderContext, o: Fake) => {
    seen.push(c);
    const e = new TurnEmitter(c);
    if (c.text === "delega")
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito lungo",
      });
    else if (
      c.text.includes("compito lungo") ||
      c.text.includes("Cadrega was restarted")
    ) {
      // A native session, so the turn can be taken up again.
      c.emit({
        type: "session",
        conversationId: c.conversationId,
        provider: c.provider,
        nativeId: "native-a",
        watermark: 0,
      });
      if (hang)
        await new Promise((_, reject) =>
          c.signal.addEventListener("abort", () => reject(new Error("closed"))),
        );
      e.start("r", "assistant", "Answer", "finito dopo il riavvio");
      e.complete("r");
    }
  };
  const first = await open(root, adapter, settings);
  const parent = await chat(first.engine, root);
  await first.engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  const child = await until(
    () =>
      children(first.engine, parent.id).find(
        (c) => c.orchestra!.live && !first.engine.runs.has(parent.id),
      ),
    "the chat to work alone",
  );
  // The app quits in the middle of the chat's turn.
  await first.engine.close();
  first.db.close();
  hang = false;
  const second = await open(root, adapter, settings);
  cleanup.push(async () => {
    await second.engine.close();
    second.db.close();
    await rm(root, { recursive: true, force: true });
  });
  await until(
    () => texts(seen, parent.id).length === 2,
    "the starter to be woken after the restart",
  );
  await idle(second.engine);
  const resumed = texts(seen, child.id);
  expect(resumed).toHaveLength(2);
  expect(resumed[1]).toContain("Cadrega was restarted while you were working");
  expect(resumed[1]).toContain("check whether it had already taken effect");
  expect(texts(seen, parent.id)[1]).toContain("finito dopo il riavvio");
  expect(second.engine.conversations.get(child.id)!.orchestra).toMatchObject({
    report: { status: "completed", read: true },
    resumed: [expect.any(Number)],
  });
  expect((await executions(second.engine, parent.id))[0]).toMatchObject({
    status: "completed",
    chat: { state: "completed" },
  });
});

it("writes to a started chat: a new turn when it has finished, with a row of its own", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega")
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
    else if (
      c.text.includes("[Orchestra:") &&
      c.text.includes("prima risposta")
    ) {
      const sent = await o.call(c.conversationId, "orchestra_send", {
        to: "a",
        text: "Ora correggi il titolo.",
      });
      expect(sent.sent).toMatchObject({
        key: "a",
        delivery: "started a new turn",
      });
    } else if (c.text.includes("compito a")) say(c, "r", "prima risposta");
    else if (c.text.includes("Ora correggi il titolo."))
      say(c, "r2", "titolo corretto");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () => texts(seen, parent.id).length === 3,
    "the second answer to wake the starter",
  );
  await idle(engine);
  const child = children(engine, parent.id)[0]!;
  expect(texts(seen, child.id)).toHaveLength(2);
  expect(texts(seen, parent.id)[2]).toContain("titolo corretto");
  // One execution, two activations: the chat is the same, each turn has its row.
  const [execution] = await executions(engine, parent.id);
  expect(execution).toMatchObject({ id: child.id, status: "completed" });
  expect(execution!.activations.map((a) => a.status)).toEqual([
    "completed",
    "completed",
  ]);
  expect(
    child.orchestra!.turns ??
      engine.conversations.get(child.id)!.orchestra!.turns,
  ).toBe(2);
});

/* ------------------------------------------- The review of 13 November 2026 */


it("asks in its schemas only for what has no default", () => {
  const schema = Object.fromEntries(
    ORCHESTRA_TOOL_DEFINITIONS.map((tool) => [tool.name, tool.inputSchema]),
  ) as Record<string, any>;
  expect(schema.orchestra_wait.required ?? []).toEqual([]);
  expect(schema.orchestra_list.required ?? []).toEqual([]);
  expect(schema.orchestra_catalog.required ?? []).toEqual([]);
  expect(schema.orchestra_start.required).toEqual(["key", "title", "prompt"]);
  expect(schema.orchestra_stop.required).toEqual(["of"]);
  expect(schema.orchestra_score.required).toEqual(["key", "title", "tasks"]);
  expect(schema.orchestra_score.properties.tasks.items.required).toEqual([
    "id",
    "title",
    "prompt",
  ]);
  // The default is still said, for whoever reads the schema.
  expect(schema.orchestra_wait.properties.seconds.default).toBe(30);
  // Every field of a score's task says what it is, and what happens to answers past the limit.
  const task = schema.orchestra_score.properties.tasks.items.properties;
  for (const field of Object.keys(task))
    if (field !== "title") expect(task[field].description).toBeTruthy();
  expect(task.prompt.description).toContain(
    "is cut, with a line saying where to read the rest",
  );
  expect(schema.orchestra_start.properties.workspace.description).toContain(
    "Cadrega makes a branch cadrega/fork-<id> and a Git worktree",
  );
});

it("tells a started chat that ending its turn does not report it, and the person's chat only to end it", async () => {
  const seen: ProviderContext[] = [];
  const next: Record<string, string> = {};
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      next.parent = (
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito con delega",
        })
      ).next;
    } else if (c.text.includes("compito con delega")) {
      next.child = (
        await o.call(c.conversationId, "orchestra_start", {
          key: "n",
          title: "Nipote",
          prompt: "compito finale",
        })
      ).next;
    } else if (c.text.includes("compito finale")) say(c, "r", "fatto");
    else say(c, "w", "Integrato.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => texts(seen, parent.id).length === 2, "the first chat told");
  await idle(engine);
  const child = children(engine, parent.id)[0]!;
  const grandchild = children(engine, child.id)[0]!;
  const said = (id: string) => seen.find((c) => c.conversationId === id)!;
  // The person's chat: end the turn, the answers come.
  expect(next.parent).toContain(
    "End your turn when you have nothing else to do: their answers come to you as messages.",
  );
  expect(next.parent).not.toContain("started chat");
  expect(said(parent.id).instruction).toContain("You do not wait for them.");
  expect(said(parent.id).instruction).not.toContain("You are a started chat");
  // A started chat: ending its turn is not finishing, and the turn after is what its starter gets.
  expect(next.child).toContain(
    "End your turn when you have nothing else to do: that does not report you as finished and frees your place; you are woken with their answers.",
  );
  // Nothing in a result forbids the wait the instruction allows.
  expect(next.parent).not.toContain("Do not wait");
  expect(next.child).not.toContain("Do not wait");
  expect(said(child.id).instruction).toContain(
    "You are a started chat yourself: ending your turn while chats you started still work does not report you as finished",
  );
  expect(said(child.id).text).toContain(
    "Chats you start with the cadrega_orchestra tools are not sub-agents",
  );
  // The deepest chat has no tools, and its task says nothing about chats of its own.
  expect(said(grandchild.id).text).not.toContain("cadrega_orchestra");
  // And it is so: the middle chat ended its turn, was woken, and that turn's answer is the one told.
  expect(texts(seen, child.id)).toHaveLength(2);
  expect(texts(seen, parent.id)[1]).toContain("Integrato.");
});

it("says where a queued chat stands, keeps queued apart from working, and its times apart", async () => {
  const gates = new Map<string, () => void>();
  let listed: any, waited: any, again: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        for (const key of ["a", "b", "c"])
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: key.toUpperCase(),
            prompt: `compito ${key}`,
          });
        listed = await o.call(c.conversationId, "orchestra_list", {});
        waited = await o.call(c.conversationId, "orchestra_wait", {
          seconds: 1,
        });
        return say(c, "ok", "Avviate.");
      }
      if (c.text.includes("[Orchestra:")) return say(c, "ok", "Visto.");
      if (c.text === "come è andata?") {
        again = await o.call(c.conversationId, "orchestra_list", {});
        return say(c, "ok", "Bene.");
      }
      const key = /compito (\w)/.exec(c.text)?.[1];
      if (!key) return;
      if (key === "a") await held(c, gates, key);
      say(c, "r", `fatto ${key}`);
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => waited, "the wait");
  const by = (list: any[]) =>
    Object.fromEntries(list.map((c: any) => [c.key, c]));
  const chats = by(listed.chats);
  expect(chats.a).toMatchObject({ state: "running", working_for: "0s" });
  expect(chats.b).toMatchObject({
    state: "queued",
    queued_for: "0s",
    ahead: 0,
  });
  expect(chats.b.note).toBe(
    'Waiting for a place: 1 chat of this work works at once: the chats you started and the ones they started, at any depth, not this chat of yours. Places taken: 1 of 1 ("A" (key a)). The branches take turns for the places, the one holding fewest first. It is first in the queue: it starts as soon as a place frees.',
  );
  expect(chats.c).toMatchObject({ state: "queued", ahead: 1 });
  expect(chats.c.note).toContain(
    "1 queued before it (ahead counts only the queue, not the chats at work: it falls as they start).",
  );
  // The wait says who works and who only waits for a place.
  expect(waited.working.map((c: any) => c.key)).toEqual(["a"]);
  expect(waited.queued.map((c: any) => c.key)).toEqual(["b", "c"]);
  expect(waited.next).toMatch(/^1 still working, 2 queued for a place\. /);
  // Times are said apart: b queued while a worked, then worked itself.
  await new Promise((r) => setTimeout(r, 1100));
  gates.get("a")!();
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "come è andata?",
  });
  await idle(engine);
  const after = by(again.chats);
  expect(after.a.time).toMatch(/^\d+s at work$/);
  expect(after.b.time).toMatch(/^\d+s in all: [1-9]\d*s queued, \d+s at work$/);
  expect(after.b.finished).toMatch(/^\d+s ago$/);
  // And the message that told it.
  const b = children(engine, parent.id).find((c) => c.orchestra!.key === "b")!;
  expect(b.orchestra!.report!.queued).toBeGreaterThanOrEqual(1000);
});

it("lends a waiting chat's place to the chats it waits for", async () => {
  let waited: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega")
        return void (await o.call(c.conversationId, "orchestra_start", {
          key: "m",
          title: "Mezzo",
          prompt: "compito con attesa",
        }));
      if (c.text.includes("compito con attesa")) {
        await o.call(c.conversationId, "orchestra_start", {
          key: "n",
          title: "Nipote",
          prompt: "compito finale",
        });
        // Every place is its own: without lending it, its chat could never start during the wait.
        waited = await o.call(c.conversationId, "orchestra_wait", {
          seconds: 3,
        });
        return say(c, "r", "Ho la risposta del nipote.");
      }
      if (c.text.includes("compito finale")) return say(c, "r", "42");
      say(c, "ok", "Ricevuto.");
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => waited, "the middle chat's wait");
  await idle(engine);
  expect(waited.finished).toEqual([
    expect.objectContaining({ key: "n", state: "completed", answer: "42" }),
  ]);
  expect(waited.queued).toBeUndefined();
});

it("says what each stopped chat was, stops nothing that had finished, and who stopped it", async () => {
  const gates = new Map<string, () => void>();
  let stopped: any, listed: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "f",
          title: "F",
          prompt: "compito f",
        });
        await o.call(c.conversationId, "orchestra_wait", { of: ["f"] });
        for (const key of ["a", "b"])
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: key.toUpperCase(),
            prompt: `compito ${key}`,
          });
        await until(() => gates.has("a"), "a at work");
        stopped = await o.call(c.conversationId, "orchestra_stop", {
          of: ["f", "a", "b"],
        });
        listed = await o.call(c.conversationId, "orchestra_list", {});
        return say(c, "ok", "Fermate.");
      }
      const key = /compito (\w)/.exec(c.text)?.[1];
      if (key === "a") await held(c, gates, key);
      say(c, "r", `fatto ${key}`);
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => listed, "the stop");
  await idle(engine);
  expect(stopped.stopped).toEqual([
    expect.objectContaining({ key: "a", was: "working" }),
    expect.objectContaining({ key: "b", was: "queued: it never started" }),
  ]);
  expect(stopped.not_stopped).toEqual([
    {
      key: "f",
      title: "F",
      state: "completed",
      note: "It had already finished: nothing was stopped.",
    },
  ]);
  const by = Object.fromEntries(listed.chats.map((c: any) => [c.key, c]));
  expect(by.f).toMatchObject({ state: "completed" });
  expect(by.a).toMatchObject({ state: "stopped", stopped_by: "you" });
  expect(by.b).toMatchObject({
    state: "stopped",
    stopped_by: "you",
    time: "0s queued, never at work",
    note: "Stopped while it waited for a place: it never started and did nothing.",
  });
  // The row of the chat that never started says it took no time.
  const b = children(engine, parent.id).find((c) => c.orchestra!.key === "b")!;
  expect(b.orchestra!.report).toMatchObject({
    status: "interrupted",
    reason: "starter",
    unstarted: true,
  });
  expect(b.orchestra!.report!.at).toBe(b.orchestra!.report!.startedAt);
});

it("names a score and its tasks not started yet: wait, list, write to them and stop them", async () => {
  const seen: ProviderContext[] = [];
  const gates = new Map<string, () => void>();
  const got: Record<string, any> = {};
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "piano") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "Spartito",
        tasks: [
          { id: "a", title: "A", prompt: "compito a" },
          { id: "b", title: "B", prompt: "compito b", needs: ["a"] },
          { id: "c", title: "C", prompt: "compito c", needs: ["b"] },
        ],
      });
      got.early = await o.call(c.conversationId, "orchestra_wait", {
        of: ["s:b"],
        seconds: 1,
      });
      got.list = await o.call(c.conversationId, "orchestra_list", {
        of: ["s"],
      });
      got.sent = await o.call(c.conversationId, "orchestra_send", {
        to: "s:b",
        text: "Aggiungi anche il conteggio dei byte.",
      });
      got.stop = await o.call(c.conversationId, "orchestra_stop", {
        of: ["s:c"],
      });
      gates.get("a")!();
      got.all = await o.call(c.conversationId, "orchestra_wait", {
        of: ["s"],
        seconds: 10,
      });
      return say(c, "ok", "Spartito finito.");
    }
    const key = /compito (\w)/.exec(c.text)?.[1];
    if (!key) return say(c, "w", "Ricevuto.");
    if (key === "a") await held(c, gates, key);
    say(c, "r", `esito di ${key}`);
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "piano",
  });
  await until(() => got.all, "the wait for the whole score");
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  // A task with no chat yet is waited for: until it starts and ends.
  expect(got.early).toMatchObject({
    finished: [],
    not_started: ["s:b"],
  });
  expect(got.early.next).toMatch(/^1 score task not started yet\. /);
  expect(got.list.chats.map((c: any) => c.key)).toEqual(["s:a"]);
  expect(got.list.scores.map((s: any) => s.key)).toEqual(["s"]);
  expect(got.sent.sent).toMatchObject({
    key: "s:b",
    state: "not started",
    delivery: "added to what it starts with, once what it needs has completed",
  });
  expect(got.stop).toMatchObject({
    stopped: [],
    will_not_start: ["s:c (you stopped it before it started)"],
    scores: [
      {
        key: "s",
        state:
          "going: 1 will never start, 1 at work, 1 waiting for what they need",
      },
    ],
  });
  expect(got.all.finished.map((f: any) => [f.key, f.answer])).toEqual([
    ["s:a", "esito di a"],
    ["s:b", "esito di b"],
  ]);
  expect(got.all.scores).toEqual([
    {
      key: "s",
      title: "Spartito",
      state: "ended: 2 completed, 1 will never start",
    },
  ]);
  // The words written to the task before it started are in its prompt; c never ran.
  expect(seen.find((c) => c.text.includes("compito b"))!.text).toContain(
    "Aggiungi anche il conteggio dei byte.",
  );
  expect(seen.some((c) => c.text.includes("compito c"))).toBe(false);
  // The wait took every answer: nothing is told again.
  expect(texts(seen, parent.id)).toEqual(["piano"]);
});

it("stops a whole score by its key", async () => {
  let stopped: any;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "piano") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        tasks: [
          { id: "x", title: "X", prompt: "compito x" },
          { id: "y", title: "Y", prompt: "compito y", needs: ["x"] },
        ],
      });
      stopped = await o.call(c.conversationId, "orchestra_stop", {
        of: ["s"],
      });
      return say(c, "ok", "Fermato.");
    }
    if (c.text.includes("compito x"))
      await new Promise((_, reject) =>
        c.signal.addEventListener("abort", () => reject(new Error("stopped"))),
      );
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "piano",
  });
  await until(() => stopped, "the stop");
  await idle(engine);
  expect(stopped.stopped).toEqual([
    expect.objectContaining({ key: "s:x", was: "working" }),
  ]);
  expect(stopped.will_not_start).toHaveLength(1);
  expect(stopped.will_not_start[0]).toMatch(/^s:y \(/);
  expect(stopped.scores).toEqual([
    {
      key: "s",
      title: "S",
      state: "ended: 1 stopped or failed, 1 will never start",
    },
  ]);
});

it("returns no answer to a wait that is already on its way into the turn as a message", async () => {
  const seen: ProviderContext[] = [];
  const steered: string[] = [];
  let take: (() => void) | undefined;
  let waited: any;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      c.registerSteer!(async (input) => {
        steered.push(input.text);
        c.inputState?.(input.id, "queued", Date.now());
        take = () => c.inputState?.(input.id, "seen", Date.now());
        return { delivery: "input_channel" as const, awaiting: true };
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await until(() => take, "the answer to be steered");
      waited = await o.call(c.conversationId, "orchestra_wait", { seconds: 2 });
      take!();
      await until(
        () => children(engine, c.conversationId)[0]!.orchestra!.report?.read,
        "the steer to be read",
      );
      return say(c, "ok", "Letto.");
    }
    if (c.text.includes("compito")) say(c, "r", "risposta a");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => waited, "the wait");
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  // Once, in the message: not in the wait too.
  expect(steered).toHaveLength(1);
  expect(steered[0]).toContain("risposta a");
  expect(waited.finished).toEqual([]);
  expect(waited.sent_as_message).toEqual(["a"]);
  expect(texts(seen, parent.id)).toEqual(["delega"]);
});

it("with tell each, tells each task's answer as it ends, unless a wait took it", async () => {
  const seen: ProviderContext[] = [];
  const gates = new Map<string, () => void>();
  let waited: any;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "piano") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        tell: "each",
        tasks: [
          { id: "a", title: "A", prompt: "compito a" },
          { id: "b", title: "B", prompt: "compito b" },
        ],
      });
      waited = await o.call(c.conversationId, "orchestra_wait", {
        of: ["s:a"],
        seconds: 5,
      });
      return say(c, "ok", "Ho la prima.");
    }
    const key = /compito (\w)/.exec(c.text)?.[1];
    if (!key) return say(c, "w", "Ricevuto.");
    if (key === "b") await held(c, gates, key);
    say(c, "r", `esito di ${key}`);
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "piano",
  });
  await until(() => waited && !engine.runs.has(parent.id), "the first turn");
  gates.get("b")!();
  await until(() => texts(seen, parent.id).length === 2, "the second answer");
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  expect(waited.finished.map((f: any) => f.key)).toEqual(["s:a"]);
  const told = texts(seen, parent.id);
  expect(told).toHaveLength(2);
  expect(told[1]).toContain("esito di b");
  expect(told[1]).not.toContain("esito di a");
  expect(told[1]).toContain('Your score "S" (key s) has ended: 2 completed.');
});

it("starts a score's next task in the place its need leaves, before chats asked for later", async () => {
  const gates = new Map<string, () => void>();
  const order: string[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "piano") {
        // All three requests belong to the same wall-clock millisecond.
        const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
        try {
          await o.call(c.conversationId, "orchestra_score", {
            key: "s",
            title: "S",
            tasks: [
              { id: "a", title: "A", prompt: "compito a" },
              { id: "b", title: "B", prompt: "compito b", needs: ["a"] },
            ],
          });
          await o.call(c.conversationId, "orchestra_start", {
            key: "x",
            title: "X",
            prompt: "compito x",
          });
          await o.call(c.conversationId, "orchestra_score", {
            key: "later", title: "Later", tasks: [{ id: "y", title: "Y", prompt: "compito y" }],
          });
        } finally {
          clock.mockRestore();
        }
        return say(c, "ok", "Avviato.");
      }
      const key = /compito (\w)/.exec(c.text)?.[1];
      if (!key) return say(c, "w", "Ricevuto.");
      order.push(key);
      if (key === "a") await held(c, gates, key);
      say(c, "r", `esito di ${key}`);
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "piano",
  });
  await until(() => gates.has("a") && !engine.runs.has(parent.id), "a alone");
  gates.get("a")!();
  await until(() => order.length === 4, "all four");
  await idle(engine);
  expect(order).toEqual(["a", "b", "x", "y"]);
});

it.each(["saved order", "legacy timestamp"])("keeps a reopened score ahead of new requests after a clock change (%s)", async format => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-score-order-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const high = Date.now() + 60_000;
  const parent: Conversation = {
    id: crypto.randomUUID(), title: "Starter", cwd: root, provider: "demo", model: "", state: "idle", runId: null, updatedAt: 1,
    scores: [{
      id: "previous", title: "Previous", onFailure: "continue", tell: "end", tasks: [], endedAt: high,
      createdAt: format === "legacy timestamp" ? high : 1, ...(format === "saved order" ? { order: high } : {}),
    }],
  };
  const stored = new Database(join(root, "test.sqlite"));
  stored.append([{ type: "conversation", conversation: parent }]);
  stored.close();
  const { engine, db } = await open(root, async (c, o) => {
    if (c.text === "piano") await o.call(c.conversationId, "orchestra_score", {
      key: "new", title: "New", tasks: [{ id: "a", title: "A", prompt: "work" }],
    });
    say(c, "r", "Done");
  }, orchestraSettingsSchema.parse({ enabled: true }));
  cleanup.push(async () => { await engine.close(); db.close(); });
  await engine.request({ method: "run.start", conversationId: parent.id, text: "piano" });
  await idle(engine);
  expect(engine.conversations.get(parent.id)?.scores?.find(score => score.id === "new")?.order).toBeGreaterThan(high);
});

it("shows the end of what a long chat has written, and how long ago it last did something", async () => {
  const gates = new Map<string, () => void>();
  let plain: any, tailed: any;
  const long = `${"x".repeat(2000)} fine del testo`;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await until(() => gates.has("a"), "a to write");
      await new Promise((r) => setTimeout(r, 1100));
      plain = await o.call(c.conversationId, "orchestra_list", {});
      tailed = await o.call(c.conversationId, "orchestra_list", {
        of: ["a"],
        tail: true,
      });
      gates.get("a")!();
      return say(c, "ok", "Visto.");
    }
    if (c.text.includes("compito a")) {
      const e = new TurnEmitter(c);
      e.start("t", "assistant", "Answer", "");
      e.delta("t", long);
      await held(c, gates, "a");
      e.complete("t");
      return;
    }
    say(c, "w", "Ricevuto.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => tailed, "the lists");
  await idle(engine);
  const a = plain.chats[0];
  expect(a.tail).toBeUndefined();
  expect(a.working_for).toMatch(/^[1-9]\d*s$/);
  expect(a.last_activity).toMatch(/^[1-9]\d*s ago$/);
  const t = tailed.chats[0].tail as string;
  expect(t.startsWith("…")).toBe(true);
  expect(t.endsWith("fine del testo")).toBe(true);
  expect(t.length).toBe(1501);
});

it("says when a chat finished with one of its own chats stopped", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega")
      return void (await o.call(c.conversationId, "orchestra_start", {
        key: "m",
        title: "Mezzo",
        prompt: "compito con delega",
      }));
    if (c.text.includes("compito con delega")) {
      await o.call(c.conversationId, "orchestra_start", {
        key: "n1",
        title: "N1",
        prompt: "compito veloce",
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "n2",
        title: "N2",
        prompt: "compito lungo",
      });
      await o.call(c.conversationId, "orchestra_stop", { of: ["n2"] });
      return say(c, "r", "Ho fatto metà.");
    }
    if (c.text.includes("compito veloce")) return say(c, "r", "fatto n1");
    if (c.text.includes("compito lungo"))
      await new Promise((_, reject) =>
        c.signal.addEventListener("abort", () => reject(new Error("stopped"))),
      );
    if (c.text.includes("[Orchestra:"))
      return say(c, "r", "Finito, n2 fermata.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => texts(seen, parent.id).length === 2, "the first chat told");
  await idle(engine);
  expect(texts(seen, parent.id)[1]).toMatch(
    /"Mezzo" \(key m, codex, id [^)]+\) finished in \d+s; 1 of its 2 chats was stopped\n/,
  );
});

it("tells a task its score stopped apart from one the starter stopped", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "piano")
      return void (await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        on_failure: "stop",
        tasks: [
          { id: "a", title: "A", prompt: "compito a" },
          { id: "b", title: "B", prompt: "compito b" },
        ],
      }));
    if (c.text.includes("compito a")) {
      await new Promise((r) => setTimeout(r, 50));
      throw new Error("il modello non risponde");
    }
    if (c.text.includes("compito b"))
      await new Promise((_, reject) =>
        c.signal.addEventListener("abort", () => reject(new Error("stopped"))),
      );
    else say(c, "w", "Ricevuto.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "piano",
  });
  await until(() => texts(seen, parent.id).length === 2, "the writer told");
  await idle(engine);
  expect(texts(seen, parent.id)[1]).toContain(
    "was stopped by its score: a task failed and on_failure is stop",
  );
});

it("lists what a catalog query finds, the model a provider takes by default, and its limits as numbers", async () => {
  let full: any, none: any, haiku: any, deep: any;
  const errors: string[] = [];
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        full = await o.call(c.conversationId, "orchestra_catalog", {});
        none = await o.call(c.conversationId, "orchestra_catalog", {
          query: "zzz",
        });
        haiku = await o.call(c.conversationId, "orchestra_catalog", {
          query: "haiku",
        });
        // The id "default" and the id it stands for both start that model.
        await o.call(c.conversationId, "orchestra_start", {
          key: "f1",
          title: "F1",
          prompt: "compito f1",
          provider: "claude",
          model: "default",
        });
        // Every place is taken now: what cannot run is refused at once all the same, not queued.
        for (const args of [
          { key: "x1", provider: "claude", model: "nessuno" },
          { key: "x2", provider: "claude", model: "opus", effort: "ultra" },
        ])
          errors.push(
            await o
              .call(c.conversationId, "orchestra_start", {
                title: "X",
                prompt: "p",
                ...args,
              })
              .then(
                () => "started",
                (e: Error) => e.message,
              ),
          );
        errors.push(
          await o
            .call(c.conversationId, "orchestra_score", {
              key: "s",
              title: "S",
              tasks: [
                {
                  id: "a",
                  title: "A",
                  prompt: "p",
                  provider: "claude",
                  model: "opus",
                  effort: "ultra",
                },
              ],
            })
            .then(
              () => "declared",
              (e: Error) => e.message,
            ),
        );
        await o.call(c.conversationId, "orchestra_start", {
          key: "f2",
          title: "F2",
          prompt: "compito con catalogo",
          provider: "claude",
          model: "claude-fable-5-2",
        });
        return;
      }
      if (c.text.includes("compito con catalogo")) {
        deep = await o.call(c.conversationId, "orchestra_catalog", {});
        return say(c, "r", "fatto");
      }
      if (c.text.includes("compito f1")) await held(c, gates, "f1");
      say(c, "r", "fatto");
    },
    { parallel: 1 },
    {
      catalog: async () => ({
        errors: {},
        models: [
          model(
            "codex",
            "gpt",
            undefined,
            ["xhigh", "high", "medium", "low"],
            true,
          ),
          {
            ...model("claude", "default", undefined, ["low", "high"], true),
            label: "Fable 5.2",
            resolvedModel: "claude-fable-5-2",
          },
          model("claude", "opus"),
          { ...model("claude", "claude-haiku-old"), secondary: true },
        ],
      }),
    },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () => gates.has("f1") && !engine.runs.has(parent.id),
    "f1 at work",
  );
  gates.get("f1")!();
  await until(() => deep, "the started chat's catalog");
  await idle(engine);
  const claude = full.providers.find((p: any) => p.provider === "claude");
  expect(claude).toEqual({
    provider: "claude",
    default_model: "claude-fable-5-2",
    message_while_working: "joins its turn",
    models: [
      {
        model: "claude-fable-5-2",
        label: "Fable 5.2",
        efforts: ["low", "high"],
      },
      { model: "opus", label: "opus", efforts: ["low", "high"] },
    ],
    more: "1 more, older ones included: pass query",
  });
  expect(
    full.providers.find((p: any) => p.provider === "codex").models[0].efforts,
  ).toEqual(["low", "medium", "high", "xhigh"]);
  expect(full.limits).toMatchObject({
    at_once: { working: 0, queued: 0, limit: 1 },
    in_all: { used: 0, limit: 24, you_may_start: 24 },
    depth: { you: 0, limit: 2 },
  });
  expect(full.limits.in_all.set_aside_for_you).toBeUndefined();
  expect(full.limits.at_once.counts).toContain("not this chat of yours");
  expect(full.limits.at_once.counts).toContain(
    "The branches take turns for the places, the one holding fewest first.",
  );
  expect(full.limits.in_all.counts).toContain(
    "a stop gives back only a chat that never worked",
  );
  expect(none.providers).toEqual([]);
  expect(haiku.providers).toEqual([
    {
      provider: "claude",
      default_model: "claude-fable-5-2",
      message_while_working: "joins its turn",
      models: [
        {
          model: "claude-haiku-old",
          label: "claude-haiku-old",
          efforts: ["low", "high"],
          older: true,
        },
      ],
    },
  ]);
  expect(errors[0]).toContain('claude has no model "nessuno". Some it has:');
  // The ids as the catalogue shows them: the alias "default" by what it resolves to.
  expect(errors[0]).toContain("claude-fable-5-2");
  expect(errors[0]).not.toMatch(/Some it has:[^.]*\bdefault\b/);
  expect(errors[1]).toContain('opus has no effort "ultra". It has: low, high');
  expect(errors[2]).toContain('opus has no effort "ultra". It has: low, high');
  const by = Object.fromEntries(
    children(engine, parent.id).map((c) => [c.orchestra!.key, c]),
  );
  expect(Object.keys(by).sort()).toEqual(["f1", "f2"]);
  // Both are saved as the real id "default" stood for when they started: a chat keeps its
  // model when the provider's default moves (docs/settings.md › «Modello della chat»).
  expect(by.f1!.model).toBe("claude-fable-5-2");
  expect(by.f2!.model).toBe("claude-fable-5-2");
  // A started chat reads where it is, and that it counts itself.
  expect(deep.limits.depth).toMatchObject({ you: 1, limit: 2 });
  expect(deep.limits.depth.counts).toContain("cannot start chats");
  // f1 has ended when f2 starts on the one place: f2 alone shares what is left (24 − 2 = 22).
  expect(deep.limits.in_all).toMatchObject({
    used: 2,
    limit: 24,
    you_may_start: 22,
    set_aside_for_you: 22,
  });
  expect(deep.limits.at_once.counts).toContain("you included");
});

it("says what a message to a finished chat does when no place is free", async () => {
  const gates = new Map<string, () => void>();
  let sent: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "f",
          title: "F",
          prompt: "compito f",
        });
        await o.call(c.conversationId, "orchestra_wait", { of: ["f"] });
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito a",
        });
        sent = await o.call(c.conversationId, "orchestra_send", {
          to: "f",
          text: "ancora una cosa",
        });
        gates.get("a")?.();
        return say(c, "ok", "Scritto.");
      }
      if (c.text.includes("compito a")) await held(c, gates, "a");
      if (c.text.includes("[Orchestra:")) return say(c, "ok", "Visto.");
      say(c, "r", "fatto");
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => sent, "the message");
  await idle(engine);
  expect(sent.sent.state).toBe("queued");
  expect(sent.sent.delivery).toBe(
    "It had finished: this opens a new turn as soon as a place is free. A new turn queues like a new chat, behind those asked for before it (it is first in the queue).",
  );
});

it("lists a score whose task's chat the person detached", async () => {
  let listed: any;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "piano")
      return void (await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        tasks: [{ id: "a", title: "A", prompt: "compito a" }],
      }));
    if (c.text.includes("elenca")) {
      listed = await o.call(c.conversationId, "orchestra_list", {});
      return say(c, "ok", "Elencato.");
    }
    if (c.text.includes("compito a")) return say(c, "r", "fatto");
    say(c, "w", "Ricevuto.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "piano",
  });
  await idle(engine);
  const task = await until(() => children(engine, parent.id)[0], "the task");
  await engine.request({ method: "orchestra.detach", conversationId: task.id });
  await idle(engine);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "elenca",
  });
  await idle(engine);
  expect(listed.scores[0].tasks[0]).toMatchObject({
    id: "a",
    state: "detached",
    key: "s:a",
  });
});

/* ------------------------------------- The second review of 13 November 2026 */

it("keeps a chat's last answer when a turn it was given later is stopped in the queue", async () => {
  const gates = new Map<string, () => void>();
  let listed: any,
    waited: any,
    waitedMs = 0;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "f",
          title: "F",
          prompt: "compito f",
        });
        await o.call(c.conversationId, "orchestra_wait", { of: ["f"] });
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito a",
        });
        await o.call(c.conversationId, "orchestra_send", {
          to: "f",
          text: "conta anche le righe vuote",
        });
        // A wait for the queued turn ends when that turn is stopped, not when it runs out.
        const t0 = Date.now();
        const wait = o.call(c.conversationId, "orchestra_wait", {
          of: ["f"],
          seconds: 5,
        });
        await new Promise((r) => setTimeout(r, 50));
        await o.call(c.conversationId, "orchestra_stop", { of: ["f"] });
        waited = await wait;
        waitedMs = Date.now() - t0;
        listed = await o.call(c.conversationId, "orchestra_list", {
          of: ["f"],
          answers: true,
        });
        gates.get("a")?.();
        return say(c, "ok", "Fatto.");
      }
      if (c.text.includes("compito a")) await held(c, gates, "a");
      if (c.text.includes("compito f")) return say(c, "r", "34 righe");
      say(c, "r", "fatto");
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => listed, "the list");
  await idle(engine);
  expect(waitedMs).toBeLessThan(2000);
  expect(waited.working).toEqual([]);
  const f = listed.chats[0];
  expect(f).toMatchObject({ key: "f", state: "completed", answer: "34 righe" });
  expect(f.note).toBe(
    "The turn you gave it later was stopped while it waited for a place: that turn never started. The answer here is from its last turn.",
  );
});

it("counts the places so they add up: a chat inside a wait lends its own, and each occupant is named as the reader can address it", async () => {
  const gates = new Map<string, () => void>();
  let first: any, second: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "m",
          title: "Mezzo",
          prompt: "compito con attesa",
        });
        // The middle chat's own chat starts only on the place it lends while it waits.
        await until(() => gates.has("n"), "the grandchild on the lent place");
        await o.call(c.conversationId, "orchestra_start", {
          key: "x",
          title: "X",
          prompt: "compito x",
        });
        first = await o.call(c.conversationId, "orchestra_list", {
          of: ["x"],
        });
        // Its wait runs out with its chat still at work: both work now, one more than the places.
        await until(() => gates.has("m"), "the middle chat back at work");
        second = await o.call(c.conversationId, "orchestra_list", {
          of: ["x"],
        });
        gates.get("n")!();
        gates.get("m")!();
        return say(c, "ok", "Visto.");
      }
      if (c.text.includes("compito con attesa")) {
        await o.call(c.conversationId, "orchestra_start", {
          key: "n",
          title: "Nipote",
          prompt: "compito nipote",
        });
        await o.call(c.conversationId, "orchestra_wait", { seconds: 1 });
        await held(c, gates, "m");
        return say(c, "r", "fatto m");
      }
      if (c.text.includes("compito nipote")) await held(c, gates, "n");
      if (c.text.includes("[Orchestra:")) return say(c, "ok", "Ricevuto.");
      say(c, "r", "fatto");
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => second, "the two lists");
  await idle(engine);
  const x1 = first.chats[0];
  expect(x1).toMatchObject({ key: "x", state: "queued", ahead: 0 });
  expect(x1.note).toContain('Places taken: 1 of 1 (not yours: "Nipote").');
  expect(x1.note).toContain(
    'Inside orchestra_wait, so lending their place and not counted: "Mezzo" (key m).',
  );
  const x2 = second.chats[0];
  expect(x2.note).toContain(
    'Places taken: 2 of 1 ("Mezzo" (key m); not yours: "Nipote"). One more than the places: a chat that lent its place inside orchestra_wait is back at work. Nothing starts until fewer work.',
  );
  expect(x2.note).not.toContain("Inside orchestra_wait");
});

it("gives a queued score task its place in the queue, as a chat", async () => {
  const gates = new Map<string, () => void>();
  let listed: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "piano") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito a",
        });
        await o.call(c.conversationId, "orchestra_score", {
          key: "s",
          title: "S",
          tasks: [{ id: "t", title: "T", prompt: "compito t" }],
        });
        listed = await o.call(c.conversationId, "orchestra_list", {
          of: ["s"],
        });
        gates.get("a")?.();
        return say(c, "ok", "Visto.");
      }
      if (c.text.includes("compito a")) await held(c, gates, "a");
      if (c.text.includes("[Orchestra:")) return say(c, "ok", "Ricevuto.");
      say(c, "r", "fatto");
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "piano",
  });
  await until(() => listed, "the list");
  await idle(engine);
  expect(listed.scores[0].tasks[0]).toMatchObject({
    id: "t",
    state: "queued",
    ahead: 0,
    queued_for: "0s",
  });
  expect(listed.scores[0].tasks[0].note).toContain(
    'Places taken: 1 of 1 ("A" (key a)).',
  );
});

it("tells what is left as it stands when the message leaves, and an answer of a turn that is not the last as such", async () => {
  const seen: ProviderContext[] = [];
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "f",
          title: "F",
          prompt: "compito f",
        });
        await until(
          () => children(engine, c.conversationId)[0]?.orchestra?.report,
          "f's first answer",
        );
        await o.call(c.conversationId, "orchestra_send", {
          to: "f",
          text: "seconda parte",
        });
        await o.call(c.conversationId, "orchestra_start", {
          key: "g",
          title: "G",
          prompt: "compito g",
        });
        await o.call(c.conversationId, "orchestra_start", {
          key: "q",
          title: "Q",
          prompt: "compito q",
        });
        await o.call(c.conversationId, "orchestra_score", {
          key: "s",
          title: "S",
          tasks: [
            { id: "u", title: "U", prompt: "compito u" },
            { id: "t", title: "T", prompt: "compito t", needs: ["u"] },
          ],
        });
        return say(c, "ok", "Avviate.");
      }
      if (c.text.includes("[Orchestra:")) return say(c, "ok", "Visto.");
      if (c.text.includes("seconda parte")) await held(c, gates, "f2");
      else if (c.text.includes("compito f"))
        return say(c, "r", "Prima parte fatta; il resto alla consegna.");
      if (c.text.includes("compito g")) await held(c, gates, "g");
      say(c, "r", "fatto");
    },
    { parallel: 2 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => texts(seen, parent.id).length === 2, "the message");
  const told = texts(seen, parent.id)[1]!;
  for (const gate of gates.values()) gate();
  await idle(engine);
  expect(told).toMatch(
    /"F" \(key f, codex, id [^)]+\) ended a turn in \d+s; it was given more work and works again, so this is that turn's answer and its final answer is still to come\n/,
  );
  expect(told).toContain(
    'Still working: "F" (key f), "G" (key g). Queued for a place: "Q" (key q), "U" (key s:u). Score tasks not started yet: s:t. Their answers will reach you the same way',
  );
});

it("says what a chat does in plain words, and its last steps before it writes", async () => {
  const gates = new Map<string, () => void>();
  let first: any, second: any;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await until(() => gates.has("a1"), "a's first step");
      first = await o.call(c.conversationId, "orchestra_list", {
        of: ["a"],
        tail: true,
      });
      gates.get("a1")!();
      await until(() => gates.has("a2"), "a's second step");
      second = await o.call(c.conversationId, "orchestra_list", {});
      gates.get("a2")!();
      return say(c, "ok", "Visto.");
    }
    if (c.text.includes("compito a")) {
      const e = new TurnEmitter(c);
      e.start("r", "tool", "reminderChild", "", {}, {
        activity: { kind: "tool" },
      } as never);
      await held(c, gates, "a1");
      e.start("cmd", "tool", "Run", "", {}, {
        activity: { kind: "command", command: "pnpm test" },
      } as never);
      await held(c, gates, "a2");
      return say(c, "r", "fatto");
    }
    say(c, "w", "Ricevuto.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => second, "the lists");
  await idle(engine);
  expect(first.chats[0].doing).toBe("using a tool");
  expect(first.chats[0].tail).toMatch(
    /^\(nothing written yet in this turn; its last steps:\)\n\d+s ago: using a tool$/,
  );
  expect(JSON.stringify(first)).not.toContain("reminderChild");
  expect(second.chats[0].doing).toBe("running: pnpm test");
});

it("says when a list hands answers over, and gives an answer told before again", async () => {
  let listed: any, waited: any, again: any;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await until(
        () => children(engine, c.conversationId)[0]?.orchestra?.report,
        "a's answer",
      );
      listed = await o.call(c.conversationId, "orchestra_list", {
        answers: true,
      });
      waited = await o.call(c.conversationId, "orchestra_wait", {
        of: ["a"],
      });
      again = await o.call(c.conversationId, "orchestra_list", {
        of: ["a"],
        answers: true,
      });
      return say(c, "ok", "Visto.");
    }
    say(c, "r", "risposta a");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => again, "the reads");
  await idle(engine);
  expect(listed.told).toBe(
    "The answers of a are yours now: they will not be sent to you again as messages. orchestra_list with of and answers shows them again whenever you need.",
  );
  expect(waited).toMatchObject({ finished: [], already_told: ["a"] });
  expect(waited.already_told_note).toContain(
    "orchestra_list with of naming them and answers shows them again",
  );
  expect(again.chats[0].answer).toBe("risposta a");
  expect(again.told).toBeUndefined();
});

/* ------------------------------------------- The elastic tree (14 November 2026) */


it("gives the places to the branches in turn, the one holding fewest first, and says ahead in that order", async () => {
  const gates = new Map<string, () => void>();
  const order: string[] = [];
  let lists: any, listd: any;
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        for (const key of ["L1", "L2", "L3", "L4"])
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: key,
            prompt: `ramo ${key}`,
          });
        return say(c, "ok", "Avviati.");
      }
      // L1 and L2 start their chats once the four branches hold the four places.
      const four = () =>
        until(
          () =>
            [...engine.conversations.values()].filter(
              (x) => /^L\d$/.test(x.orchestra?.key ?? "") && x.orchestra!.live,
            ).length === 4,
          "the four branches at work",
        );
      if (t === "ramo L1") {
        await four();
        for (const key of ["c1", "c2", "c3"])
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: key,
            prompt: `compito ${key}`,
          });
        await until(
          () => [...engine.conversations.values()].some((x) => x.orchestra?.key === "d1"),
          "d1 queued",
        );
        lists = await o.call(c.conversationId, "orchestra_list", {});
        await held(c, gates, "L1");
        return say(c, "r", "fatto L1");
      }
      if (t === "ramo L2") {
        await four();
        await until(() => children(engine, c.conversationId).length === 0 &&
          [...engine.conversations.values()].filter((x) => /^c\d$/.test(x.orchestra?.key ?? "")).length === 3,
          "L1's three chats queued",
        );
        await o.call(c.conversationId, "orchestra_start", {
          key: "d1",
          title: "d1",
          prompt: "compito d1",
        });
        listd = await o.call(c.conversationId, "orchestra_list", {});
        await held(c, gates, "L2");
        return say(c, "r", "fatto L2");
      }
      const key = /^(?:ramo|compito) (\w+)$/.exec(t)?.[1];
      if (key) {
        order.push(key);
        await held(c, gates, key);
        return say(c, "r", `fatto ${key}`);
      }
      say(c, "ok", "Ricevuto.");
    },
    { parallel: 4 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => lists && listd && gates.has("L3") && gates.has("L4"), "the four branches at work");
  // Every place is taken by L1..L4. Queued, the first to ask first: c1, c2, c3, d1.
  // Claims (places held in L1's or L2's branch, then in the chat's own): c1 [1,0], c2 [1,0], c3 [1,0], d1 [1,0].
  // c1 goes first (equal claims: the queue's order); then L1's branch holds 2, so c2 [2,0] and c3 [2,0] come after d1 [1,0].
  // As things stand: c1, d1, c2, c3. Ahead: c1 0, d1 1, c2 2, c3 3 (first come, first served, d1 would be 3).
  const ahead = (list: any) =>
    Object.fromEntries(list.chats.map((x: any) => [x.key, x.ahead]));
  expect(ahead(lists)).toEqual({ c1: 0, c2: 2, c3: 3 });
  expect(ahead(listd)).toEqual({ d1: 1 });
  expect(listd.chats[0].note).toContain(
    "The branches take turns for the places, the one holding fewest first. 1 queued before it",
  );
  expect(order).toEqual(["L3", "L4"]);
  // One place frees: c1, by the queue's order.
  gates.get("L3")!();
  await until(() => order.length === 3, "a chat on L3's place");
  expect(order[2]).toBe("c1");
  // Another: d1, before c2, since L1's branch holds two places and L2's one.
  gates.get("L4")!();
  await until(() => order.length === 4, "a chat on L4's place");
  expect(order[3]).toBe("d1");
  for (const key of ["c1", "d1", "L1", "L2"]) gates.get(key)!();
  await until(() => gates.has("c2"), "c2 at work");
  gates.get("c2")!();
  await until(() => gates.has("c3"), "c3 at work");
  gates.get("c3")!();
  await idle(engine);
  expect(order).toEqual(["L3", "L4", "c1", "d1", "c2", "c3"]);
});

it("keeps a branch given at_once 1 to one place while the others take theirs", async () => {
  const gates = new Map<string, () => void>();
  const order: string[] = [];
  let most = 0;
  let listed: any;
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      const a = [...engine.conversations.values()].find((x) => x.orchestra?.key === "A");
      // At every turn that opens: how many of A's branch are at work.
      if (a)
        most = Math.max(
          most,
          [...engine.conversations.values()].filter(
            (x) =>
              x.orchestra?.live &&
              (x.id === a.id || x.orchestra.parent === a.id),
          ).length,
        );
      if (c.text === "delega") {
        const started = await o.call(c.conversationId, "orchestra_start", {
          key: "A",
          title: "A",
          prompt: "ramo A",
          at_once: 1,
        });
        expect(started.started[0].at_once).toBe(1);
        await o.call(c.conversationId, "orchestra_start", {
          key: "B",
          title: "B",
          prompt: "ramo B",
        });
        await until(() => gates.has("b2") && gates.has("a1"), "b1, b2 and a1 at work");
        listed = await o.call(c.conversationId, "orchestra_list", {});
        return say(c, "ok", "Avviati.");
      }
      if (t === "ramo A") {
        // A works itself: its branch holds its one place, so a1 and a2 wait.
        for (const key of ["a1", "a2"])
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: key,
            prompt: `compito ${key}`,
          });
        return say(c, "r", "Avviati a1 e a2.");
      }
      if (t === "ramo B") {
        await until(() => gates.has("a1"), "a1 at work");
        for (const key of ["b1", "b2", "b3"])
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: key,
            prompt: `compito ${key}`,
          });
        return say(c, "r", "Avviati.");
      }
      const key = /^compito (\w+)$/.exec(t)?.[1];
      if (key) {
        order.push(key);
        await held(c, gates, key);
        return say(c, "r", `fatto ${key}`);
      }
      say(c, "ok", "Ricevuto.");
    },
    { parallel: 4 },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => listed, "the list");
  // Places: a1, b1, b2 and B while it starts them (A has ended its turn). b3 waits for a place,
  // a2 for its branch: A's branch has its one place.
  const all: any[] = [];
  const flat = (list: any[]) => list.forEach((x) => (all.push(x), flat(x.chats ?? [])));
  flat(listed.chats);
  const a2 = all.find((x) => x.key === "a2");
  expect(a2.state).toBe("queued");
  expect(a2.note).toContain(
    'The branch of "A" may have 1 chat at work at once (at_once), and has: it starts when one of them is done.',
  );
  // A place frees: b3 takes it, a2 is passed over.
  gates.get("b1")!();
  await until(() => order.includes("b3"), "b3 at work");
  expect(order).not.toContain("a2");
  gates.get("a1")!();
  await until(() => order.includes("a2"), "a2 at work");
  for (const key of ["a2", "b2", "b3"]) gates.get(key)!();
  await idle(engine);
  expect(most).toBe(1);
});

it("sets a share aside for each branch: a fifth of what is left for four, more when one ends", async () => {
  const gates = new Map<string, () => void>();
  const catalogs = new Map<string, any>();
  let refused = "",
    later: any,
    again = "",
    fullAfter: unknown = "unset";
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        for (const key of ["R1", "R2", "R3", "R4"])
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: key,
            prompt: `revisore ${key}`,
          });
        return say(c, "ok", "Avviati.");
      }
      const r = /^revisore (R\d)$/.exec(t)?.[1];
      if (r) {
        const parent = engine.conversations.get(c.conversationId)!.orchestra!.parent;
        await until(() => children(engine, parent).length === 4, "the four reviewers");
        // The conductor's turn has ended: no share is kept for chats it may still start.
        await until(() => !engine.runs.has(parent), "the conductor's turn to end");
        catalogs.set(r, (await o.call(c.conversationId, "orchestra_catalog", {})).limits.in_all);
        await until(() => catalogs.size === 4, "the four catalogs");
        if (r === "R1") {
          for (let i = 1; i <= 5; i++)
            await o.call(c.conversationId, "orchestra_start", {
              key: `x${i}`,
              title: `x${i}`,
              prompt: `controllo x${i}`,
            });
          refused = await o
            .call(c.conversationId, "orchestra_start", { key: "x6", title: "x6", prompt: "controllo x6" })
            .then(() => "started", (e: Error) => e.message);
          fullAfter = engine.conversations.get(parent)!.orchestraFull;
          (await until(() => gates.get("R2go"), "R2 ready"))();
          // R2's branch ends: what it did not use goes back to the others.
          await until(() => {
            const r2 = children(engine, parent).find((x) => x.orchestra!.key === "R2")!;
            return r2.orchestra!.report && !r2.orchestra!.live && !r2.orchestra!.held && !r2.orchestra!.pending;
          }, "R2's branch to end");
          later = (await o.call(c.conversationId, "orchestra_catalog", {})).limits.in_all;
          await o.call(c.conversationId, "orchestra_start", { key: "x6", title: "x6", prompt: "controllo x6" });
          again = await o
            .call(c.conversationId, "orchestra_start", { key: "x7", title: "x7", prompt: "controllo x7" })
            .then(() => "started", (e: Error) => e.message);
          for (const key of ["R3", "R4"]) (await until(() => gates.get(key), key))();
          return say(c, "r", "fatto R1");
        }
        if (r === "R2") {
          await held(c, gates, "R2go");
          for (const key of ["y1", "y2"])
            await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `controllo ${key}` });
          return say(c, "r", "fatto R2");
        }
        await held(c, gates, r);
        return say(c, "r", `fatto ${r}`);
      }
      if (t.startsWith("controllo")) return say(c, "r", "ok");
      say(c, "ok", "Ricevuto.");
    },
    { parallel: 16 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => again, "R1's last start");
  await idle(engine);
  // Limit 24, four chats started: 20 left, a share of 5 each (pool 24 − 4 = 20, 20 / 4).
  for (const r of ["R1", "R2", "R3", "R4"])
    expect(catalogs.get(r)).toMatchObject({ used: 4, limit: 24, you_may_start: 5, set_aside_for_you: 5 });
  // R1 used its 5: the 15 left are the others' shares. Not the person's business: nothing is full.
  expect(refused).toContain("Your branch has started 5 chats under you: all that is set aside for it now.");
  expect(refused).toContain("The work may still start 15 more");
  expect(refused).toContain("your starter can give a new chat a larger reserve");
  expect(fullAfter).toBeUndefined();
  // R2 started 2 and its branch ended: used 11, 13 left. Pool 24 − 4 − 2 (R2's, ended) = 18 for R1, R3, R4:
  // a share of 6. R1 has used 5: 1 more (R3 and R4 keep 6 each, 13 − 1 − 12 = 0 free).
  expect(later).toMatchObject({ used: 11, you_may_start: 1, set_aside_for_you: 6 });
  expect(again).toContain("Your branch has started 6 chats under you");
});

it("lets a branch borrow only what no branch beside it has set aside", async () => {
  const gates = new Map<string, () => void>();
  let seen: any, refused = "";
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        for (let i = 0; i < 10; i++)
          await o.call(c.conversationId, "orchestra_start", { key: `W${i}`, title: `W${i}`, prompt: `operaio W${i}` });
        return say(c, "ok", "Avviati.");
      }
      const w = /^operaio (W\d)$/.exec(t)?.[1];
      if (w === "W0") {
        const parent = engine.conversations.get(c.conversationId)!.orchestra!.parent;
        await until(() => children(engine, parent).length === 10, "the ten workers");
        await until(() => !engine.runs.has(parent), "the starter's turn to end");
        seen = (await o.call(c.conversationId, "orchestra_catalog", {})).limits.in_all;
        for (let i = 1; i <= 5; i++)
          await o.call(c.conversationId, "orchestra_start", { key: `z${i}`, title: `z${i}`, prompt: `pezzo z${i}` });
        refused = await o
          .call(c.conversationId, "orchestra_start", { key: "z6", title: "z6", prompt: "pezzo z6" })
          .then(() => "started", (e: Error) => e.message);
        for (let i = 1; i < 10; i++) (await until(() => gates.get(`W${i}`), `W${i}`))();
        return say(c, "r", "fatto W0");
      }
      if (w) {
        await held(c, gates, w);
        return say(c, "r", `fatto ${w}`);
      }
      if (t.startsWith("pezzo")) return say(c, "r", "ok");
      say(c, "ok", "Ricevuto.");
    },
    { parallel: 16 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => refused, "the sixth start");
  await idle(engine);
  // Ten chats, 14 left: a share of 1 each (14 / 10), and 14 − 10 = 4 set aside by nobody.
  // W0 may start its 1 and the 4 free: 5. Then the nine others' shares are all that is left.
  expect(seen).toMatchObject({ used: 10, you_may_start: 5, set_aside_for_you: 1 });
  expect(refused).toContain("Your branch has started 5 chats under you");
  expect(refused).toContain("The work may still start 9 more");
});

it("lets a starter outrank its chats' shares and honours the reserves it gave, cut to what it can give", async () => {
  const gates = new Map<string, () => void>();
  let first: any, b: any, after: any, refused = "", aSees: any;
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        const a = await o.call(c.conversationId, "orchestra_start", {
          key: "A", title: "A", prompt: "ramo A", reserve: 10,
        });
        expect(a.started[0].reserve).toEqual({ asked: 10, granted: 10 });
        first = (await o.call(c.conversationId, "orchestra_catalog", {})).limits.in_all;
        b = (await o.call(c.conversationId, "orchestra_start", {
          key: "B", title: "B", prompt: "ramo B", reserve: 30,
        })).started[0];
        after = (await o.call(c.conversationId, "orchestra_catalog", {})).limits.in_all;
        refused = await o
          .call(c.conversationId, "orchestra_start", { key: "C", title: "C", prompt: "ramo C" })
          .then(() => "started", (e: Error) => e.message);
        await until(() => aSees, "A's catalog");
        for (const key of ["A", "B"]) (await until(() => gates.get(key), key))();
        return say(c, "ok", "Avviati.");
      }
      if (t === "ramo A") {
        await until(() => b, "B started");
        aSees = (await o.call(c.conversationId, "orchestra_catalog", {})).limits.in_all;
        await held(c, gates, "A");
        return say(c, "r", "fatto A");
      }
      if (t === "ramo B") {
        await held(c, gates, "B");
        return say(c, "r", "fatto B");
      }
      say(c, "ok", "Ricevuto.");
    },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => refused, "the third start");
  await idle(engine);
  // Limit 24, A started with 10 set aside: 23 left, 10 of them A's. The root may start 13.
  expect(first).toMatchObject({ used: 1, you_may_start: 13 });
  // B asked 30 of those 13: B itself is one, so 12 can be set aside for it.
  expect(b.reserve).toEqual({
    asked: 30,
    granted: 12,
    note: "Cut to what you could give: you could start 13 more, this chat being one of them.",
  });
  expect(children(engine, parent.id).find((x) => x.orchestra!.key === "B")!.orchestra!.grant).toEqual({ chats: 12 });
  // 22 left, all set aside (10 + 12): the root may start none, and says why.
  expect(after).toMatchObject({ used: 2, you_may_start: 0 });
  expect(refused).toContain("What you may still start (22 chats) is set aside as the reserves you gave");
  // A reads its reserve: 10 set aside, all 10 its own to start.
  expect(aSees).toMatchObject({ set_aside_for_you: 10, you_may_start: 10 });
});

it("says a full tree to the person, who allows it more: the refused starter is told once, and woken", async () => {
  const seen: ProviderContext[] = [];
  let refused = "";
  let late: any;
  const { engine, root, pushes } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega") {
        for (const key of ["a", "b", "c"])
          await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `compito ${key}` });
        refused = await o
          .call(c.conversationId, "orchestra_start", { key: "d", title: "d", prompt: "compito d" })
          .then(() => "started", (e: Error) => e.message);
        return say(c, "ok", "Tre avviati.");
      }
      if (c.text.includes("the person allows this work")) {
        late = await o.call(c.conversationId, "orchestra_start", { key: "d", title: "d", prompt: "compito d" });
        return say(c, "ok", "Avviato d.");
      }
      if (task(c).startsWith("compito")) return say(c, "r", "fatto");
      say(c, "ok", "Visto.");
    },
    { total: 3 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => refused, "the fourth start");
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  expect(refused).toContain("This work has started 3 chats, the most the person allows (3).");
  expect(refused).toContain("end your turn rather than retry");
  const full = engine.conversations.get(parent.id)!.orchestraFull;
  expect(full?.at).toBeGreaterThan(0);
  expect(
    pushes.some((p) => p.type === "events" && JSON.stringify(p).includes('"orchestraFull"')),
  ).toBe(true);
  const before = (await engine.request({ method: "orchestra.chats", conversationId: parent.id })) as any;
  expect(before.tree).toEqual({
    chats: { used: 3, limit: 3, more: 0 },
    atOnce: { working: 0, queued: 0, limit: 4 },
    depth: { used: 1, limit: 2 },
    full: { at: full!.at },
    // The work as a whole (orchestra-finiti.test.ts): its three chats have all ended.
    work: { startedAt: expect.any(Number), chats: 3, atWork: 0, endedAt: expect.any(Number) },
  });
  const wakes = texts(seen, parent.id).length;
  // From one of the started chats: the tree is the same.
  const a = children(engine, parent.id)[0]!;
  expect(await engine.request({ method: "orchestra.more", conversationId: a.id, chats: 2 })).toEqual({ limit: 5 });
  expect(engine.conversations.get(parent.id)!.orchestraFull).toBeUndefined();
  expect(engine.conversations.get(parent.id)!.orchestraMore).toBe(2);
  await until(() => late, "the start after the allowance");
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  // Its turn had ended: the allowance woke it, in a message of its own, told once.
  expect(texts(seen, parent.id)[wakes]).toBe(
    "[Orchestra: the person allows this work 2 more chats: 5 in all now.]",
  );
  expect(texts(seen, parent.id).filter((t) => t.includes("the person allows this work"))).toHaveLength(1);
  expect(late.started[0]).toMatchObject({ key: "d" });
  const after = (await engine.request({ method: "orchestra.chats", conversationId: parent.id })) as any;
  expect(after.tree).toEqual({
    chats: { used: 4, limit: 5, more: 2 },
    atOnce: { working: 0, queued: 0, limit: 4 },
    depth: { used: 1, limit: 2 },
    work: { startedAt: expect.any(Number), chats: 4, atWork: 0, endedAt: expect.any(Number) },
  });
});

it("tells a starter from three quarters of the limit how near the work is to it", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega") {
        for (const key of ["a", "b", "c"])
          await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `compito ${key}` });
        return say(c, "ok", "Avviati.");
      }
      if (task(c).startsWith("compito")) return say(c, "r", "fatto");
      say(c, "ok", "Visto.");
    },
    { total: 4 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => texts(seen, parent.id).length >= 2, "the wake");
  await idle(engine);
  // 3 of 4 is three quarters: the line is there. 1 is left, and the root may start it.
  expect(texts(seen, parent.id)[1]).toContain(
    "This work has started 3 of its 4 chats; you may start 1 more.",
  );
});

it("gives a score's task the reserve and at_once its writer set", async () => {
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "piano") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        tasks: [
          { id: "t1", title: "T1", prompt: "compito t1", reserve: 3, at_once: 1 },
          { id: "t2", title: "T2", prompt: "compito t2", needs: ["t1"] },
        ],
      });
      return say(c, "ok", "Dichiarato.");
    }
    if (task(c).startsWith("compito")) return say(c, "r", "fatto");
    say(c, "ok", "Visto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "piano" });
  await until(() => children(engine, parent.id).length === 2, "both tasks");
  await idle(engine);
  const by = Object.fromEntries(children(engine, parent.id).map((x) => [x.orchestra!.key, x]));
  expect(by["s:t1"]!.orchestra!.grant).toEqual({ chats: 3, atOnce: 1 });
  expect(by["s:t2"]!.orchestra!.grant).toBeUndefined();
  expect(engine.conversations.get(parent.id)!.scores![0]!.tasks[0]!.grant).toEqual({ chats: 3, atOnce: 1 });
});

/* ---------------------------------------- The third review (14 November 2026) */

it("counts a score's tasks from its declaration, so none is skipped for the budget, and gives no reserve to a chat that cannot start chats", async () => {
  const gates = new Map<string, () => void>();
  let x: any, declared: any, y1 = "", y2 = "";
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        for (const key of ["G1", "G2", "G3", "G4"])
          await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `ramo ${key}` });
        return say(c, "ok", "Avviati.");
      }
      if (t === "ramo G1") {
        const parent = engine.conversations.get(c.conversationId)!.orchestra!.parent;
        await until(() => !engine.runs.has(parent), "the conductor's turn to end");
        // X would be at the deepest level: a reserve is no use to it. Its at_once still holds.
        x = (await o.call(c.conversationId, "orchestra_start", {
          key: "x", title: "X", prompt: "lavoro x", reserve: 50, at_once: 1,
        })).started[0];
        declared = await o.call(c.conversationId, "orchestra_score", {
          key: "s",
          title: "S",
          tasks: [
            { id: "t1", title: "T1", prompt: "conta t1" },
            { id: "t2", title: "T2", prompt: "conta t2" },
            { id: "t3", title: "T3", prompt: "confronta t3", needs: ["t1", "t2"] },
          ],
        });
        const attempt = (key: string) =>
          o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `lavoro ${key}` })
            .then(() => "started", (e: Error) => e.message);
        y1 = await attempt("y1");
        y2 = await attempt("y2");
        return say(c, "r", "fatto G1");
      }
      if (/^ramo G[234]$/.test(t)) {
        await held(c, gates, t);
        return say(c, "r", "fatto");
      }
      if (t) return say(c, "r", "ok");
      say(c, "ok", "Visto.");
    },
    { parallel: 8 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => y2, "G1's last start");
  for (const key of ["ramo G2", "ramo G3", "ramo G4"]) (await until(() => gates.get(key), key))();
  const g1 = children(engine, parent.id).find((k) => k.orchestra!.key === "G1")!;
  await until(() => engine.conversations.get(g1.id)!.scores?.[0]?.endedAt, "the score to end");
  await idle(engine);
  expect(x.reserve).toEqual({
    asked: 50,
    granted: 0,
    note: "It is at the deepest level and cannot start chats: nothing is set aside for it.",
  });
  const xc = children(engine, g1.id).find((k) => k.orchestra!.key === "x")!;
  expect(xc.orchestra!.grant).toEqual({ atOnce: 1 });
  // Limit 24, four branches, the conductor's turn ended: a share of 5 for G1 (20 / 4).
  // X takes 1; the score's three tasks are G1's from the declaration: 4 of 5. y1 takes the last; y2 is refused.
  expect(declared.score.tasks.map((t: any) => t.id)).toEqual(["t1", "t2", "t3"]);
  expect(y1).toBe("started");
  expect(y2).toContain("Your branch has started 5 chats under you");
  // And the third task, which needed the other two, ran: none skipped.
  const score = engine.conversations.get(g1.id)!.scores![0]!;
  expect(score.tasks.map((t) => t.state)).toEqual(["started", "started", "started"]);
  expect(
    score.tasks.map((t) => engine.conversations.get(t.chat!)!.orchestra!.report!.status),
  ).toEqual(["completed", "completed", "completed"]);
});

it("does not say a score ended while one of its tasks' chats works again, and tails a score's tasks", async () => {
  const gates = new Map<string, () => void>();
  let during: any, after: any;
  const { engine, root } = await setup(async (c, o) => {
    const t = task(c);
    if (c.text === "piano") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        tasks: [{ id: "t1", title: "T1", prompt: "compito t1" }],
      });
      return say(c, "ok", "Dichiarato.");
    }
    // The person's words may follow a note of Orchestra's.
    if (c.text.endsWith("ancora")) {
      await o.call(c.conversationId, "orchestra_send", { to: "s:t1", text: "un altro giro" });
      await until(() => gates.has("t1"), "t1 at work again");
      // Read once what it writes has been kept.
      await until(async () => {
        during = await o.call(c.conversationId, "orchestra_list", { of: ["s"], tail: true });
        return during.chats[0]?.tail?.includes("secondo giro in corso");
      }, "t1's words in its tail");
      gates.get("t1")!();
      return say(c, "ok", "Mandato.");
    }
    if (c.text.endsWith("e ora?")) {
      after = await o.call(c.conversationId, "orchestra_list", { of: ["s"] });
      return say(c, "ok", "Visto.");
    }
    if (t === "compito t1") return say(c, "r", "primo giro");
    if (c.text.includes("un altro giro")) {
      const e = new TurnEmitter(c);
      e.start("w", "assistant", "Answer", "secondo giro in corso");
      e.complete("w");
      await held(c, gates, "t1");
      return say(c, "r", "secondo giro");
    }
    say(c, "ok", "Visto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "piano" });
  await until(() => engine.conversations.get(parent.id)!.scores?.[0]?.endedAt, "the score to end");
  await idle(engine);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "ancora" });
  await until(() => during, "the list while t1 works");
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "e ora?" });
  await idle(engine);
  // Its writer was told it ended; its task's chat was given more work since, and works.
  expect(during.scores[0]).toMatchObject({ key: "s", state: "going" });
  expect(during.scores[0].tasks[0]).toMatchObject({ id: "t1", state: "running" });
  // tail with the score's key reaches its task's chat.
  expect(during.chats[0].tail).toContain("secondo giro in corso");
  expect(after.scores[0]).toMatchObject({ state: "ended" });
});

it("keeps the share of a chat whole while its starter is still starting chats, and grows it when the starter stops short", async () => {
  const reads: any[] = [];
  const gates = new Map<string, () => void>();
  let starting = 4;
  const { engine, root } = await setup(async (c, o) => {
    const t = task(c);
    if (c.text === "delega" || c.text === "delega due") {
      starting = c.text === "delega" ? 4 : 2;
      for (let i = 1; i <= starting; i++) {
        await o.call(c.conversationId, "orchestra_start", { key: `R${i}`, title: `R${i}`, prompt: `revisore R${i}` });
        // With four, R1 reads after each start; with two, once both are started.
        if (starting === 4) await until(() => reads.length === i, `R1's read ${i}`);
      }
      if (starting === 2) await until(() => reads.length === 1, "R1's read with two");
      return say(c, "ok", "Avviati.");
    }
    if (t === "revisore R1") {
      const parent = engine.conversations.get(c.conversationId)!.orchestra!.parent;
      const read = async () =>
        reads.push((await o.call(c.conversationId, "orchestra_catalog", {})).limits.in_all);
      for (let n = starting === 4 ? 1 : 2; n <= starting; n++) {
        await until(() => children(engine, parent).length === n, `${n} chats started`);
        await read();
      }
      await until(() => !engine.runs.has(parent), "the conductor's turn to end");
      await read();
      for (const [key, open] of gates) if (key !== "done") open();
      return say(c, "r", "fatto R1");
    }
    // The other reviewers work until R1 has read: their branches stay open.
    if (t) {
      await held(c, gates, `${c.conversationId}`);
      return say(c, "r", "fatto");
    }
    say(c, "ok", "Visto.");
  });
  // Four reviewers, limit 24, 4 places, depth 2, the conductor's turn open while it starts them.
  // With n started, the conductor may still start 4 − n at once: each of those is kept, a chat and a share.
  //   n = 1: pool = 24 − 1 − 3 = 20, share = 20 / 4 = 5; room 23, kept 5 + 3 × (5 + 1) = 23, free 0.
  //   n = 2: pool = 24 − 2 − 2 = 20, share 5; room 22, kept 10 + 12 = 22, free 0.
  //   n = 3: pool = 24 − 3 − 1 = 20, share 5; room 21, kept 15 + 6 = 21, free 0.
  //   n = 4: pool = 20, share 5; room 20, kept 20, free 0. Its turn ended: the same.
  // R1 reads 5 set aside and 5 it may start at every step (it read 23, then 5, before).
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => reads.length === 5, "R1's five reads");
  await idle(engine);
  expect(reads).toEqual(
    [1, 2, 3, 4, 4].map((used) => expect.objectContaining({ used, set_aside_for_you: 5, you_may_start: 5 })),
  );
  // A conductor that ends its turn after two: while open, 2 kept for the two it may still start
  // (pool 24 − 2 − 2 = 20, share 5, free 22 − 10 − 12 = 0); ended, 22 / 2 = 11 each.
  reads.length = 0;
  const second = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: second.id, text: "delega due" });
  await until(() => reads.length === 2, "R1's reads with two");
  await idle(engine);
  expect(reads[0]).toMatchObject({ used: 2, set_aside_for_you: 5, you_may_start: 5 });
  expect(reads[1]).toMatchObject({ used: 2, set_aside_for_you: 11, you_may_start: 11 });
});

it("keeps a free place a few seconds for the chats the person's chat is still starting", async () => {
  const gates = new Map<string, () => void>();
  let listed: any, d: any;
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        for (const key of ["a", "b", "c"])
          await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `ramo ${key}` });
        await until(() => [...engine.conversations.values()].some((x) => x.orchestra?.key === "a1"), "a1 asked for");
        listed = await o.call(c.conversationId, "orchestra_list", {});
        d = (await o.call(c.conversationId, "orchestra_start", { key: "d", title: "d", prompt: "ramo d" })).started[0];
        return say(c, "ok", "Avviati.");
      }
      if (t === "ramo a")
        await o.call(c.conversationId, "orchestra_start", { key: "a1", title: "a1", prompt: "ramo a1" });
      const key = /^ramo (\w+)$/.exec(t)?.[1];
      if (key) {
        await held(c, gates, key);
        return say(c, "r", `fatto ${key}`);
      }
      say(c, "ok", "Visto.");
    },
    { parallel: 4 },
    { orchestraPace: { ...PACE, grace: 2000 } },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => d, "the fourth chat");
  // a, b, c hold three of four places; the root may start one more, so the fourth place is kept:
  // a1, a's own chat, waits, and the root's fourth chat takes the place at once.
  const a1 = listed.chats.find((x: any) => x.key === "a").chats[0];
  expect(a1).toMatchObject({ key: "a1", state: "queued" });
  expect(a1.note).toContain(
    "A place is free, but kept a few seconds for the chats the person's chat is still starting",
  );
  expect(d.state).toBe("running");
  const of = (key: string) => [...engine.conversations.values()].find((x) => x.orchestra?.key === key)!;
  expect(of("a1").orchestra!.pending).toBeTruthy();
  for (const key of ["a", "b", "c", "d"]) (await until(() => gates.get(key), key))();
  (await until(() => gates.get("a1"), "a1 at work"))();
  await idle(engine);
});

it("lets a waiting chat have the kept place once the seconds are over", async () => {
  const gates = new Map<string, () => void>();
  let lastStart = 0,
    a1At = 0;
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        for (const key of ["a", "b", "c"]) {
          await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `ramo ${key}` });
          lastStart = Date.now();
        }
        // The root's turn stays open, and it starts no fourth chat.
        await until(() => a1At, "a1 at work", 4000);
        return say(c, "ok", "Avviati.");
      }
      if (t === "ramo a")
        await o.call(c.conversationId, "orchestra_start", { key: "a1", title: "a1", prompt: "ramo a1" });
      if (t === "ramo a1") a1At = Date.now();
      const key = /^ramo (\w+)$/.exec(t)?.[1];
      if (key) {
        await held(c, gates, key);
        return say(c, "r", `fatto ${key}`);
      }
      say(c, "ok", "Visto.");
    },
    { parallel: 4 },
    { orchestraPace: { ...PACE, grace: 400 } },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => a1At, "a1 at work");
  // It started on the kept place only once the 400 ms after the root's last start were over.
  expect(a1At - lastStart).toBeGreaterThanOrEqual(350);
  for (const key of ["a", "b", "c", "a1"]) (await until(() => gates.get(key), key))();
  await idle(engine);
});

it("gives back a chat stopped before it ever worked, and says what a stopped chat had done", async () => {
  const gates = new Map<string, () => void>();
  let first: any, second: any, seen: any, more = "", last = "";
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        for (const key of ["a", "b"])
          await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `lavoro ${key}` });
        await until(() => gates.has("a"), "a at work");
        first = await o.call(c.conversationId, "orchestra_stop", { of: ["b"] });
        seen = (await o.call(c.conversationId, "orchestra_catalog", {})).limits.in_all;
        second = await o.call(c.conversationId, "orchestra_stop", { of: ["a"] });
        const attempt = (key: string) =>
          o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `veloce ${key}` })
            .then(() => "started", (e: Error) => e.message);
        more = await attempt("c");
        await attempt("d");
        last = await attempt("e");
        return say(c, "ok", "Fatto.");
      }
      if (t === "lavoro a") {
        const e = new TurnEmitter(c);
        e.start("w", "assistant", "Answer", "metà del lavoro fatta");
        e.complete("w");
        await held(c, gates, "a");
        return say(c, "r", "fatto a");
      }
      if (t) return say(c, "r", "ok");
      say(c, "ok", "Visto.");
    },
    { parallel: 1, total: 3 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => last, "the last start");
  await idle(engine);
  // b waited for the one place and never worked: stopped, it is given back. 1 used of 3.
  expect(first.stopped).toEqual([expect.objectContaining({ key: "b", given_back: true })]);
  expect(first.stopped[0].tail).toBeUndefined();
  expect(first.given_back_note).toContain("a chat stopped before it ever worked no longer counts");
  expect(seen).toMatchObject({ used: 1, limit: 3, you_may_start: 2 });
  // a had worked: it still counts, and its starter reads what it had written.
  expect(second.stopped).toEqual([
    expect.objectContaining({ key: "a", was: "working", given_back: false, tail: "metà del lavoro fatta" }),
  ]);
  // a, c and d make 3 of 3: e is refused.
  expect(more).toBe("started");
  expect(last).toContain("This work has started 3 chats, the most the person allows (3).");
});

it("offers the diagnostic provider only where it is named or asked from", async () => {
  let plain: any, refused = "", named: any, fromDemo: any;
  const { engine, root, settings } = await setup(async (c, o) => {
    if (c.text === "catalogo") {
      plain = await o.call(c.conversationId, "orchestra_catalog", {});
      refused = await o
        .call(c.conversationId, "orchestra_start", { key: "d", title: "D", prompt: "p", provider: "demo" })
        .then(() => "started", (e: Error) => e.message);
      return say(c, "ok", "Visto.");
    }
    if (c.text === "con demo") {
      named = await o.call(c.conversationId, "orchestra_catalog", {});
      return say(c, "ok", "Visto.");
    }
    if (c.text === "da demo") {
      fromDemo = await o.call(c.conversationId, "orchestra_start", { key: "d", title: "D", prompt: "compito demo" });
      return say(c, "ok", "Avviato.");
    }
    say(c, "r", "fatto");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "catalogo" });
  await idle(engine);
  expect(plain.providers.map((p: any) => p.provider)).not.toContain("demo");
  expect(refused).toContain('No chat can be started on "demo"');
  settings.providers = ["codex", "demo"];
  await engine.request({ method: "run.start", conversationId: parent.id, text: "con demo" });
  await idle(engine);
  expect(named.providers.map((p: any) => p.provider)).toContain("demo");
  settings.providers = [];
  // A chat on the diagnostic provider starts its chats there: the smokes and the benches do.
  const demo = (await engine.request({
    method: "conversation.create",
    title: "Diagnostica",
    cwd: root,
    provider: "demo",
    permissions: { demo: "ask" },
  })) as Conversation;
  await engine.request({ method: "run.start", conversationId: demo.id, text: "da demo", selection: { provider: "demo", model: "" } });
  await until(() => fromDemo, "the start from the demo chat");
  await idle(engine);
  expect(fromDemo.started[0]).toMatchObject({ key: "d", provider: "demo" });
});

/* ---------------------------------------------- Accounts (A), notes and time (B) */


// A2, A3, A5: the owner, on 14 November 2026: "not on the API key, nor always the same one".
it("runs started chats on the accounts the person lets them use, the least used first, never on an API key not allowed", async () => {
  const gates = new Map<string, () => void>();
  const errors: string[] = [];
  let started: any[] = [];
  let listed: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        const start = (key: string, more: Record<string, unknown> = {}) =>
          o.call(c.conversationId, "orchestra_start", {
            key,
            title: key.toUpperCase(),
            prompt: `compito ${key}`,
            provider: "claude",
            model: "opus",
            ...more,
          });
        // Two at once: the second does not take the account the first has just taken.
        const pair = await Promise.all([start("a"), start("b")]);
        const third = await start("c");
        const named = await start("d", { account: "claude:lavoro" });
        started = [...pair, third, named].map((r) => r.started[0]);
        for (const name of ["claude:chiave", "claude:spento", "claude:nessuno"])
          errors.push(await fails(start(`x-${name}`, { account: name })));
        listed = await o.call(c.conversationId, "orchestra_list", {});
        return say(c, "ok", "Avviate.");
      }
      const key = c.text.match(/compito (\w)\b/)?.[1];
      if (key) {
        await held(c, gates, key);
        return say(c, "r", "fatto");
      }
      say(c, "w", "Ricevuto.");
    },
    { parallel: 8 },
    { ...accounts(THREE), catalog: opusOnAll },
  );
  const parent = await chat(engine, root, "claude");
  // The starter itself runs on the API key, which the person has not allowed: it is never passed on.
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
    selection: {
      provider: "claude",
      providerInstanceId: "claude:chiave",
      model: "opus",
    },
  });
  await until(() => listed && gates.size === 4, "four chats at work");
  const by = Object.fromEntries(
    children(engine, parent.id).map((c) => [c.orchestra!.key, c]),
  );
  const on = (key: string) => by[key]!.providerInstanceId ?? "claude:default";
  // A3: fewest at work first, then the accounts' order; a named account is taken as named.
  expect(new Set([on("a"), on("b")])).toEqual(
    new Set(["claude:default", "claude:lavoro"]),
  );
  expect(on("c")).toBe("claude:default");
  expect(on("d")).toBe("claude:lavoro");
  expect(Object.values(by).map((c) => c.providerInstanceId)).not.toContain(
    "claude:chiave",
  );
  // A2: an account named must be one a started chat may use; the error names those.
  expect(errors[0]).toContain(
    'Account "claude:chiave" cannot run started chats: it is an API key, billed per use, and the person has not allowed it for started chats (Settings › Orchestra)',
  );
  expect(errors[0]).toContain(
    "claude:default (Personale, subscription), claude:lavoro (Lavoro, subscription)",
  );
  expect(errors[1]).toContain("turned it off in Settings › Providers");
  expect(errors[2]).toContain('claude has no account "claude:nessuno"');
  // A5: the start's result, the list and the summaries say the account, named or chosen.
  const name = (key: string) =>
    on(key) === "claude:lavoro" ? "Lavoro" : "Personale";
  expect(started.map((s) => s.account)).toEqual(
    ["a", "b", "c", "d"].map(name),
  );
  expect(listed.chats.map((c: any) => c.account)).toEqual(
    ["a", "b", "c", "d"].map(name),
  );
  const summaries = await executions(engine, parent.id);
  expect(
    summaries.find((e) => e.chat?.id === by.d!.id)!.chat!.account,
  ).toBe("Lavoro");
  for (const gate of gates.values()) gate();
  await idle(engine);
});

// A3: "starter" keeps the starter's own account where it can; an API key only when the person allows it.
it("runs a started chat on its starter's own account when the person sets it so", async () => {
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        for (const [key, more] of [
          ["a", {}],
          ["b", { model: "solo-lavoro" }],
          ["c", { provider: "codex", model: "gpt" }],
        ] as const)
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: key,
            prompt: `compito ${key}`,
            ...more,
          });
        return say(c, "ok", "Avviate.");
      }
      say(c, "r", "fatto");
    },
    { accounts: "starter", accountsAllowed: { "claude:chiave": true } },
    { ...accounts(THREE), catalog: opusOnAll },
  );
  const parent = await chat(engine, root, "claude");
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
    selection: {
      provider: "claude",
      providerInstanceId: "claude:chiave",
      model: "opus",
    },
  });
  await until(() => children(engine, parent.id).length === 3, "three chats");
  await idle(engine);
  const by = Object.fromEntries(
    children(engine, parent.id).map((c) => [c.orchestra!.key, c]),
  );
  expect(by.a!.providerInstanceId).toBe("claude:chiave");
  // Its own account lacks the model: the spread picks one that has it.
  expect(by.b!.providerInstanceId).toBe("claude:lavoro");
  // A provider the host knows no accounts for behaves as before.
  expect(by.c).toMatchObject({ provider: "codex", model: "gpt" });
  expect(by.c!.providerInstanceId).toBeUndefined();
});

// A4, A3: the catalogue lists the accounts a started chat may use, and a provider with none as unavailable.
it("lists a provider's accounts in the catalogue with their kind, and none usable as unavailable", async () => {
  let shown: any, none: any, refused = "";
  const { engine, root, settings } = await setup(
    async (c, o) => {
      if (c.text !== "delega") return say(c, "r", "fatto");
      shown = await o.call(c.conversationId, "orchestra_catalog", {});
      settings.accountsAllowed = {
        "claude:default": false,
        "claude:lavoro": false,
        "claude:chiave": false,
      };
      none = await o.call(c.conversationId, "orchestra_catalog", {});
      refused = await fails(
        o.call(c.conversationId, "orchestra_start", {
          key: "x",
          title: "X",
          prompt: "p",
          provider: "claude",
        }),
      );
      say(c, "ok", "Visto.");
    },
    { accountsAllowed: { "claude:chiave": true } },
    { ...accounts(THREE), catalog: opusOnAll },
  );
  const parent = await chat(engine, root, "claude");
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
    selection: {
      provider: "claude",
      providerInstanceId: "claude:lavoro",
      model: "opus",
    },
  });
  await until(() => refused, "the catalogues");
  await idle(engine);
  const claude = shown.providers.find((p: any) => p.provider === "claude");
  expect(claude.accounts).toEqual([
    {
      id: "claude:default",
      name: "Personale",
      kind: "subscription",
      plan: "max",
    },
    { id: "claude:lavoro", name: "Lavoro", kind: "subscription", yours: true },
    { id: "claude:chiave", name: "Chiave", kind: "api key, billed per use" },
  ]);
  expect(claude.account_when_omitted).toContain("fewest chats of this work");
  // Codex: the host knows no accounts of it, so the catalogue says none.
  expect(
    shown.providers.find((p: any) => p.provider === "codex").accounts,
  ).toBeUndefined();
  const reason =
    "the person allows none of its accounts for started chats (Settings › Orchestra)";
  expect(none.unavailable).toEqual({ claude: reason });
  expect(none.providers.map((p: any) => p.provider)).not.toContain("claude");
  expect(refused).toBe(`No chat can be started on claude now: ${reason}.`);
  expect(children(engine, parent.id)).toEqual([]);
});

// A6: on 14 November 2026, opened from the Dock, the app listed grok as a raw ENOENT and left Codex out without a word.
it("says why a provider cannot run, and refuses a start or a score on it at once", async () => {
  let shown: any;
  const errors: string[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text !== "delega") return say(c, "r", "fatto");
      shown = await o.call(c.conversationId, "orchestra_catalog", {});
      for (const provider of ["codex", "claude"])
        errors.push(
          await fails(
            o.call(c.conversationId, "orchestra_start", {
              key: provider,
              title: provider,
              prompt: "p",
              provider,
            }),
          ),
        );
      errors.push(
        await fails(
          o.call(c.conversationId, "orchestra_score", {
            key: "s",
            title: "S",
            tasks: [{ id: "a", title: "A", prompt: "p", provider: "claude" }],
          }),
        ),
      );
      say(c, "ok", "Visto.");
    },
    {},
    {
      ...accounts([account("claude:default", "Personale")]),
      catalog: async () => ({
        errors: { codex: "Error: spawn codex ENOENT" },
        accountErrors: {
          "claude:default": "Catalogo Claude non disponibile.",
        },
        models: [],
      }),
    },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => errors.length === 3, "the refusals");
  await idle(engine);
  const codex =
    "its command (codex) was not found on the app's PATH; the person can reopen Cadrega or check the provider in Settings › Providers (Error: spawn codex ENOENT)";
  const claude =
    "it lists no models now: its accounts may be signed out, or its command not on the app's PATH; the person can reopen Cadrega or check the provider in Settings › Providers (Personale: Catalogo Claude non disponibile.)";
  expect(shown.unavailable).toEqual({ codex, claude });
  expect(shown.providers).toEqual([]);
  expect(errors[0]).toBe(`No chat can be started on codex now: ${codex}.`);
  expect(errors[1]).toBe(`No chat can be started on claude now: ${claude}.`);
  expect(errors[2]).toBe(`No chat can be started on claude now: ${claude}.`);
  // Nothing was queued to fail at its first turn, and no score was kept.
  expect(children(engine, parent.id)).toEqual([]);
  expect(engine.conversations.get(parent.id)!.scores ?? []).toEqual([]);
});

// B1: notes that are not urgent show once in the starter's list and travel with the next message.
it("shows a started chat's notes in its starter's list once, and carries the rest with its answer", async () => {
  const gates = new Map<string, () => void>();
  const seen: ProviderContext[] = [];
  let first: any, second: any, count: number | undefined, sent: any;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await until(() => gates.has("a"), "a to send its notes");
      count = (await engine.orchestra.chats(c.conversationId))
        .find((k) => k.key === "a")?.notes;
      first = await o.call(c.conversationId, "orchestra_list", {});
      second = await o.call(c.conversationId, "orchestra_list", {});
      gates.get("a")!();
      return say(c, "ok", "Visto.");
    }
    if (c.text.includes("compito a")) {
      // The framing of its task says when to use a note.
      expect(c.text).toContain("tell it with orchestra_note");
      sent = await o.call(c.conversationId, "orchestra_note", {
        text: "prima nota",
      });
      await o.call(c.conversationId, "orchestra_note", {
        text: "seconda nota",
      });
      await held(c, gates, "a");
      await o.call(c.conversationId, "orchestra_note", { text: "terza nota" });
      return say(c, "r", "fatto");
    }
    say(c, "w", "Ricevuto.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => texts(seen, parent.id).length === 2, "the answer");
  await idle(engine);
  expect(sent.delivery).toContain("shows in your starter's orchestra_list");
  expect(count).toBe(2);
  expect(first.chats[0].notes).toEqual([
    { ago: expect.stringMatching(/ago$/), text: "prima nota" },
    { ago: expect.stringMatching(/ago$/), text: "seconda nota" },
  ]);
  // Shown once: read now.
  expect(second.chats[0].notes).toBeUndefined();
  // The one sent after travels with the answer, and only it.
  const wake = texts(seen, parent.id)[1]!;
  expect(wake).toContain('[Orchestra: a note from "a" (A): terza nota]');
  expect(wake).not.toContain("prima nota");
  expect(wake).toContain("fatto");
  const child = children(engine, parent.id)[0]!;
  expect(child.orchestra!.notes!.every((note) => note.read)).toBe(true);
  expect(
    (await engine.orchestra.chats(parent.id)).find((k) => k.key === "a")!.notes,
  ).toBeUndefined();
});

// B1: an urgent note ends a wait for its chat, wakes a starter whose turn has ended, three a turn at most.
it("brings an urgent note to its starter at once, through a wait or a wake, three a turn", async () => {
  const seen: ProviderContext[] = [];
  let waited: any;
  const results: any[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      waited = await o.call(c.conversationId, "orchestra_wait", {
        of: ["a"],
        seconds: 20,
      });
      return say(c, "ok", "Aspetto.");
    }
    if (c.text.includes("compito a")) {
      const note = (text: string) =>
        o
          .call(c.conversationId, "orchestra_note", { text, urgent: true })
          .then((r) => void results.push(r));
      const parent = seen[0]!.conversationId;
      await note("serve una decisione");
      await until(() => waited, "the wait");
      await until(() => !engine.runs.has(parent), "the starter's turn to end");
      await note("seconda urgente");
      await until(
        () => texts(seen, parent).some((t) => t.includes("seconda urgente")),
        "the starter to be woken",
      );
      await note("terza urgente");
      await note("quarta urgente");
      return say(c, "r", "fatto");
    }
    say(c, "w", "Ricevuto.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => results.length === 4, "four notes");
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
  // The wait returned at once with it, not after its 20 seconds.
  expect(waited.notes).toEqual([
    {
      key: "a",
      title: "A",
      notes: [
        {
          ago: expect.stringMatching(/ago$/),
          text: "serve una decisione",
          urgent: true,
        },
      ],
    },
  ]);
  expect(waited.working).toHaveLength(1);
  const told = texts(seen, parent.id);
  // Woken by it, in the words a model reads as news, not an answer.
  expect(told[1]).toContain(
    '[Orchestra: a note from "a" (A), still at work: seconda urgente]',
  );
  expect(told[1]).toContain("This message is from Cadrega, not from the person.");
  expect(told.filter((t) => t.includes("serve una decisione"))).toHaveLength(0);
  expect(results.slice(0, 3).map((r) => r.delivery)).toEqual(
    Array(3).fill("On its way to your starter now: into its turn, or waking it."),
  );
  expect(results[3].delivery).toContain(
    "Kept as an ordinary note: you have sent 3 urgent notes in this turn.",
  );
  expect(told.some((t) => t.includes("quarta urgente"))).toBe(true);
  expect(
    children(engine, parent.id)[0]!.orchestra!.notes!.find(
      (n) => n.text === "quarta urgente",
    )!.urgent,
  ).toBeUndefined();
});

// B2: a chat at work that shows no step is told to its starter once a turn; the summaries say since when.
it("tells a starter once when a chat shows no step for the minutes set, and keeps no timer at rest", async () => {
  const seen: ProviderContext[] = [];
  let stalled: number | undefined, after: number | undefined;
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito a",
        });
        return say(c, "ok", "Avviata.");
      }
      if (c.text.includes("compito a")) {
        const parent = seen[0]!.conversationId;
        await until(() => texts(seen, parent).length === 2, "the notice");
        stalled = (await engine.orchestra.chats(parent))[0]!.stalled;
        // It steps again: the summaries no longer say it shows none.
        const e = new TurnEmitter(c);
        e.start("t", "assistant", "Answer", "eccomi");
        await until(async () => !(await engine.orchestra.chats(parent))[0]!.stalled, "the step");
        after = (await engine.orchestra.chats(parent))[0]!.stalled;
        // Quiet again for longer than the minutes: not told again in this turn.
        await new Promise((r) => setTimeout(r, 300));
        e.complete("t");
        return;
      }
      say(c, "w", "Ricevuto.");
    },
    { stallMinutes: 1 },
    { orchestraPace: { ...PACE, stall: 15, minute: 80 } },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => texts(seen, parent.id).length === 3, "the answer");
  await idle(engine);
  const told = texts(seen, parent.id);
  expect(told[1]).toMatch(
    /\[Orchestra: "A" \(key a\), a chat you started, has shown no step for \d+s; it has worked for \d+s in this turn\. orchestra_list with of \["a"\] and tail shows its last steps; orchestra_send can ask it where it is; orchestra_stop ends it\./,
  );
  expect(told[1]).toContain("This message is from Cadrega, not from the person.");
  expect(told[2]).toContain("eccomi");
  expect(told[2]).not.toContain("shown no step");
  expect(typeof stalled).toBe("number");
  expect(after).toBeUndefined();
  expect(children(engine, parent.id)[0]!.orchestra!.stalled).toMatchObject({
    at: expect.any(Number),
  });
  // Nothing works: no timer is left.
  expect((engine.orchestra as any).stallTimers.size).toBe(0);
});

// B3: a turn at work past its starter's limit is stopped, "time", and its starter is told with what it had written.
it("stops a turn at its time limit and tells its starter what it had written", async () => {
  const seen: ProviderContext[] = [];
  let listed: any;
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega") {
        const result = await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito lungo",
          minutes: 1,
        });
        expect(result.started[0].time_limit).toBe("1 minute a turn");
        await o.call(c.conversationId, "orchestra_score", {
          key: "s",
          title: "S",
          tasks: [{ id: "t", title: "T", prompt: "compito breve", minutes: 5 }],
        });
        return say(c, "ok", "Avviate.");
      }
      if (c.text.includes("compito lungo")) {
        const e = new TurnEmitter(c);
        e.start("t", "assistant", "Answer", "a metà del lavoro");
        await new Promise((_, reject) =>
          c.signal.addEventListener("abort", () => reject(new Error("stopped"))),
        );
        return;
      }
      if (c.text.includes("compito breve")) return say(c, "r", "breve fatto");
      if (c.text.includes("[Orchestra:") && c.text.includes("limit"))
        listed = await o.call(c.conversationId, "orchestra_list", { of: ["a"] });
      say(c, "w", "Ricevuto.");
    },
    {},
    { orchestraPace: { ...PACE, minute: 150 } },
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(() => listed, "the starter told of the stop");
  await idle(engine);
  const by = Object.fromEntries(
    children(engine, parent.id).map((c) => [c.orchestra!.key, c]),
  );
  expect(by.a!.orchestra).toMatchObject({
    minutes: 1,
    report: { status: "interrupted", reason: "time" },
  });
  expect(by["s:t"]!.orchestra!.minutes).toBe(5);
  const told = texts(seen, parent.id).find((t) => t.includes("limit"))!;
  expect(told).toContain(
    '"A" (key a, codex, id ' +
      by.a!.id +
      ") was stopped at its limit of 1 minute a turn; what it had written follows",
  );
  expect(told).toContain("a metà del lavoro");
  expect(listed.chats[0]).toMatchObject({
    state: "stopped",
    stopped_by: "its time limit of 1 minute a turn",
  });
});

// B3: after a restart the limit is counted from the turn's start, not from the restart.
it("sets a time limit again after a restart from the turn's start", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-orchestra-"));
  const settings = orchestraSettingsSchema.parse({ enabled: true });
  const seen: ProviderContext[] = [];
  const adapter = async (c: ProviderContext, o: Fake) => {
    seen.push(c);
    if (c.text === "delega")
      return void (await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito lungo",
        minutes: 1,
      }));
    if (c.text.includes("compito lungo") || c.text.includes("Cadrega was restarted")) {
      c.emit({
        type: "session",
        conversationId: c.conversationId,
        provider: c.provider,
        nativeId: "native-a",
        watermark: 0,
      });
      await new Promise((_, reject) =>
        c.signal.addEventListener("abort", () => reject(new Error("closed"))),
      );
      return;
    }
    say(c, "w", "Ricevuto.");
  };
  const pace = { orchestraPace: { ...PACE, minute: 1_500 } };
  const first = await open(root, adapter, settings, pace);
  const parent = await chat(first.engine, root);
  await first.engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  const child = await until(
    () =>
      children(first.engine, parent.id).find(
        (c) => c.orchestra!.live && !first.engine.runs.has(parent.id),
      ),
    "the chat at work",
  );
  const began = child.orchestra!.live!.startedAt;
  await first.engine.close();
  first.db.close();
  const second = await open(root, adapter, settings, pace);
  cleanup.push(async () => {
    await second.engine.close();
    second.db.close();
    await rm(root, { recursive: true, force: true });
  });
  await until(
    () => second.engine.conversations.get(child.id)!.orchestra!.report,
    "the stop at its limit",
    6000,
  );
  const report = second.engine.conversations.get(child.id)!.orchestra!.report!;
  expect(texts(seen, child.id)[1]).toContain("Cadrega was restarted");
  expect(report).toMatchObject({ status: "interrupted", reason: "time" });
  // Counted from when the turn began before the restart: 1.5 seconds, give or take a tick.
  expect(report.at - began).toBeGreaterThanOrEqual(1_400);
  expect(report.at - began).toBeLessThan(3_500);
  await idle(second.engine);
});

it("orchestra_list with of does not consume unread answers or notes of other children", async () => {
  const seen: ProviderContext[] = [];
  let listA: any;
  let bReportReadAfterListA: boolean | undefined;
  let bNoteReadAfterListA: boolean | undefined;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
      });
      await o.call(c.conversationId, "orchestra_start", {
        key: "b",
        title: "B",
        prompt: "compito b",
      });
      await until(
        () =>
          children(engine, c.conversationId).filter(
            (ch) => ch.orchestra?.report && !ch.orchestra.live,
          ).length === 2,
        "both children finished",
      );
      listA = await o.call(c.conversationId, "orchestra_list", {
        of: ["a"],
        answers: true,
      });
      const b = children(engine, c.conversationId).find(
        (ch) => ch.orchestra?.key === "b",
      )!;
      bReportReadAfterListA = b.orchestra!.report?.read;
      bNoteReadAfterListA = b.orchestra!.notes?.[0]?.read;
      return say(c, "ok", "Letto solo A.");
    }
    if (c.text.includes("compito a")) {
      return say(c, "ra", "Risposta di A");
    }
    if (c.text.includes("compito b")) {
      await o.call(c.conversationId, "orchestra_note", {
        text: "Nota non letta di B",
      });
      return say(c, "rb", "Risposta di B");
    }
    return say(c, "w", "Ricevuto B.");
  });
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () => texts(seen, parent.id).some((t) => t.includes("Risposta di B")),
    "parent woken with B's unread answer",
  );
  await idle(engine);
  expect(listA.chats.map((ch: any) => ch.key)).toEqual(["a"]);
  expect(bReportReadAfterListA).not.toBe(true);
  expect(bNoteReadAfterListA).not.toBe(true);
  // B's unread answer and note must still be delivered to parent in its wake turn!
  const parentTexts = texts(seen, parent.id);
  expect(parentTexts.some((t) => t.includes("Risposta di B"))).toBe(true);
  expect(parentTexts.some((t) => t.includes("Nota non letta di B"))).toBe(true);
});

it("deliver:person holds answers visibly in orchestraHeld and orchestra.deliver delivers them with turnId idempotency", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito a",
        });
        return say(c, "ok", "Avviata A.");
      }
      if (c.text.includes("compito a")) return say(c, "ra", "Risposta manuale di A");
      return say(c, "w", "Ricevuta A.");
    },
    orchestraSettingsSchema.parse({ enabled: true, deliver: "person" }),
  );
  const parent = await chat(engine, root);
  await engine.request({
    method: "run.start",
    conversationId: parent.id,
    text: "delega",
  });
  await until(
    () => children(engine, parent.id).some((ch) => ch.orchestra?.report?.status === "completed"),
    "child A completed",
  );
  await idle(engine);
  // Under deliver:"person", parent is NOT woken automatically and publishes orchestraHeld reason:"manual".
  const snap = (await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] };
  const drawn = snap.conversations.find((c) => c.id === parent.id)!;
  expect(drawn.orchestraHeld).toMatchObject({ count: 1, reason: "manual" });
  expect(texts(seen, parent.id)).toHaveLength(1);
  // Stale turnId is refused without delivering.
  await expect(
    engine.request({ method: "orchestra.deliver", conversationId: parent.id, turnId: "stale-turn" }),
  ).rejects.toThrow();
  expect(texts(seen, parent.id)).toHaveLength(1);
  // Matching turnId delivers immediately and clears orchestraHeld.
  const res = (await engine.request({
    method: "orchestra.deliver",
    conversationId: parent.id,
    turnId: drawn.lastTurnId,
  })) as { delivered: boolean };
  expect(res.delivered).toBe(true);
  await until(() => texts(seen, parent.id).some((t) => t.includes("Risposta manuale di A")), "delivered A");
  await idle(engine);
  const after = (await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] };
  expect(after.conversations.find((c) => c.id === parent.id)?.orchestraHeld).toBeUndefined();
});

it("orchestra_score pauses advancement when parent is orchestraPaused and resumes cleanly on orchestra.resume", async () => {
  const gates = new Map<string, () => void>();
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "spartito") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        tasks: [
          { id: "t1", title: "T1", prompt: "lavoro uno" },
          { id: "t2", title: "T2", prompt: "lavoro due", needs: ["t1"] },
        ],
      });
      await held(c, gates, "parent");
      return say(c, "ok", "Spartito avviato.");
    }
    if (c.text.includes("lavoro uno")) {
      await held(c, gates, "t1");
      return say(c, "r1", "Uno fatto");
    }
    if (c.text.includes("lavoro due")) return say(c, "r2", "Due fatto");
    return say(c, "w", "Finito.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "spartito" });
  await until(() => gates.has("parent") && gates.has("t1"), "parent and t1 running");
  // Person presses Stop on parent while t1 is running -> sets orchestraPaused.
  const runId = engine.conversations.get(parent.id)!.runId!;
  await engine.request({ method: "run.cancel", conversationId: parent.id, target: { kind: "run", runId } });
  await until(() => !engine.runs.has(parent.id), "parent stopped");
  expect(engine.conversations.get(parent.id)!.orchestraPaused).toBe(true);
  // Now t1 finishes while parent is paused: t2 MUST NOT start yet and MUST stay blocked (not skipped).
  gates.get("t1")!();
  await until(
    () => children(engine, parent.id).find((ch) => ch.orchestra?.key === "s:t1")?.orchestra?.report?.status === "completed",
    "t1 completed",
  );
  await new Promise((r) => setTimeout(r, 150));
  const pausedScore = engine.conversations.get(parent.id)!.scores!.find((s) => s.id === "s")!;
  expect(pausedScore.endedAt).toBeUndefined();
  expect(pausedScore.tasks.find((t) => t.id === "t2")?.state).toBe("blocked");
  // Resuming via orchestra.resume clears pause, launches t2, and delivers the completed score to parent.
  await engine.request({ method: "orchestra.resume", conversationId: parent.id });
  await until(
    () => texts(seen, parent.id).some((t) => t.includes("Due fatto")),
    "t2 ran and score delivered to parent",
  );
  await idle(engine);
  expect(engine.conversations.get(parent.id)!.orchestraPaused).toBeUndefined();
});

it("personStopped does not set orchestraPaused when all previously started chats are finished and read", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "prima") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
      return say(c, "ok", "Avviata A.");
    }
    if (c.text.includes("compito a")) return say(c, "ra", "Fatto A.");
    if (c.text.includes("seconda")) {
      await held(c, gates, "seconda");
      return say(c, "ok2", "Fatto seconda.");
    }
    return say(c, "w", "Ricevuta A.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "prima" });
  await until(
    () => children(engine, parent.id).some((ch) => ch.orchestra?.report?.read === true),
    "child A completed and read by parent",
  );
  await idle(engine);
  // Start a brand-new unrelated turn after A already finished and was read, then press Stop.
  await engine.request({ method: "run.start", conversationId: parent.id, text: "seconda" });
  await until(() => gates.has("seconda"), "seconda running");
  const runId = engine.conversations.get(parent.id)!.runId!;
  await engine.request({ method: "run.cancel", conversationId: parent.id, target: { kind: "run", runId } });
  await idle(engine);
  expect(engine.conversations.get(parent.id)!.orchestraPaused).toBeUndefined();
});

it("non-steering director receives a lightweight unread_answers notice on orchestra_start when another child finished", async () => {
  let startBResult: any;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
      await until(
        () => children(engine, c.conversationId).some((ch) => ch.orchestra?.key === "a" && ch.orchestra.report?.status === "completed"),
        "a finished during parent turn",
      );
      startBResult = await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "compito b" });
      return say(c, "ok", "Fatto.");
    }
    if (c.text.includes("compito a")) return say(c, "ra", "Risposta di A");
    if (c.text.includes("compito b")) return say(c, "rb", "Risposta di B");
    return say(c, "w", "Ricevute.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await idle(engine);
  expect(startBResult?.unread_answers).toContain("1 started chat answer is ready (a)");
});

it("retries delivery on transient transport failure with backoff on the same account, and recovers cleanly", async () => {
  const gates = new Map<string, () => void>();
  let wakeAttempts = 0;
  let heldRetryAt: number | undefined;
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
        await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "compito b" });
        await until(
          () => children(engine, c.conversationId).some((ch) => ch.orchestra?.key === "a" && ch.orchestra.report?.status === "completed"),
          "a completed before parent fails",
        );
        throw new ProviderFailure({
          class: "transport",
          message: "socket hang up",
          evidence: "structured",
          retryable: true,
        });
      }
      if (c.text.includes("compito a")) return say(c, "ra", "Risposta di A");
      if (c.text.includes("compito b")) {
        await held(c, gates, "b");
        return say(c, "rb", "Risposta di B");
      }
      if (c.text.includes("[Orchestra:") && c.text.includes("Risposta di A")) {
        wakeAttempts++;
        // First retry also fails transiently with rate_limit; release B so second backoff attempt recovers.
        gates.get("b")?.();
        throw new ProviderFailure({
          class: "rate_limit",
          message: "429 overloaded",
          evidence: "structured",
          retryable: true,
        });
      }
      if (c.text.includes("[Orchestra:") && c.text.includes("Risposta di B")) {
        wakeAttempts++;
        return say(c, "ok", "Recuperato.");
      }
      return say(c, "ok", "Ok.");
    },
    {},
    { orchestraPace: { ...PACE, retry: 45 } },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  // Wait for orchestraHeld to publish a scheduled retryAt during the transient failure window.
  await until(() => {
    const h = engine.orchestra.heldOf(parent.id);
    if (h?.reason === "failed" && h.retryAt) heldRetryAt = h.retryAt;
    return !!heldRetryAt;
  }, "held retryAt exposed");
  await until(
    () => texts(seen, parent.id).some((t) => t.includes("Risposta di B")) && engine.conversations.get(parent.id)!.state === "completed",
    "transient retries recovered and delivered B",
    6_000,
  );
  await idle(engine);
  expect(heldRetryAt).toBeGreaterThan(0);
  expect(wakeAttempts).toBe(2);
  expect(children(engine, parent.id).every((ch) => ch.orchestra!.report!.read)).toBe(true);
});

it("holds delivery on shared usage_limit capacity block with retryAt and wakes automatically after resetAt", async () => {
  const seen: ProviderContext[] = [];
  const resetAt = Date.now() + 350;
  let heldSnapshot: any;
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito quota",
          provider: "claude",
          model: "opus",
          account: "claude:lavoro",
        });
        return say(c, "ok", "Avviata.");
      }
      if (c.text.includes("compito quota")) {
        throw new ProviderFailure({
          class: "usage_limit",
          message: "You've hit your limit",
          resetAt,
          evidence: "structured",
          retryable: false,
        });
      }
      return say(c, "ok", "Ricevuta dopo reset.");
    },
    {},
    {
      ...accounts([
        account("claude:lavoro", "Lavoro"),
        account("claude:alias", "Alias"),
      ]),
      catalog: async () => ({
        errors: {},
        models: [
          model("claude", "opus", "claude:lavoro", ["low", "high"], true),
          model("claude", "opus", "claude:alias", ["low", "high"], true),
        ],
      }),
      usage: {
        listeners: new Set(),
        turnEnded() {},
        snapshot: () => ({
          scannedAt: Date.now(),
          scanning: false,
          timeZone: "Europe/Rome",
          accounts: [
            { instanceId: "claude:lavoro", provider: "claude", limits: null, tokens: null, sharedWith: ["claude:alias"] },
            { instanceId: "claude:alias", provider: "claude", limits: null, tokens: null, sharedWith: ["claude:lavoro"] },
          ],
        }),
      },
      orchestraPace: { ...PACE, cohort: 15, retry: 40 },
    },
  );
  const parent = (await engine.request({
    method: "conversation.create",
    title: "Direttore",
    cwd: root,
    provider: "claude",
    providerInstanceId: "claude:alias",
    model: "opus",
    permissions: { claude: "fullAccess" },
  })) as Conversation;
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  // Wait for child to fail with usage_limit on claude:lavoro (shared with parent's claude:alias).
  await until(
    () => {
      heldSnapshot = engine.orchestra.heldOf(parent.id);
      return heldSnapshot?.reason === "quota";
    },
    "parent held on shared quota block",
  );
  expect(heldSnapshot).toMatchObject({ count: 1, reason: "quota", retryAt: resetAt });
  // Parent must NOT have been woken yet before resetAt!
  expect(texts(seen, parent.id).length).toBe(1);
  // After resetAt + 1s timer elapses, Orchestra wakes parent automatically.
  await until(
    () => texts(seen, parent.id).some((t) => t.includes("usage limit")),
    "parent woken automatically after resetAt",
    5_000,
  );
  await idle(engine);
  expect(engine.orchestra.heldOf(parent.id)).toBeUndefined();
});
