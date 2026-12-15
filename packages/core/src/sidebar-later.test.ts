// «Per dopo» in the core (docs/sidebar.md «Per dopo»): the exits that are the core's own, decision 4
// of the plan. A saved chat leaves when the PERSON writes in it, a message sent or queued (a steer
// is a queued message sent into the turn), and when it is archived; never by what an agent, a Bot,
// a routine, Orchestra or another Computer's job writes there. The chat brought to the front after
// its time is the windows' op (`chat.later.take`), applied as any op. Nothing here waits for a
// time: the core keeps no timer for a reminder. Synthetic data only.
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { orchestraSettingsSchema, sidebarStateSchema, type Conversation, type Push, type SidebarOp, type SidebarState } from "@cadrega/contracts";
import * as before from "../../contracts/src/fixtures/sidebar-state-dc86d03db";
import { Engine } from "./engine";
import { LATER_UNSAVEABLE_WORDS, sidebarDocument } from "./shared-documents";
import { jsonFile } from "./json-file";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { open, setup, chat as orchestraChat, children, idle, say, texts, until } from "./orchestra.harness";
import { MACBOOK, MINI, chatOn, computers, jobsOn, type Script } from "./delegations.harness";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
const HOUR = 3_600_000;

/**
 * `sidebar.json` in memory, kept across a restart of the core: what it holds and how often it was
 * written. `gate`, while set, holds every write until it is let go.
 */
function sidebarFile(saved: unknown = null) {
  const file = { value: saved as SidebarState | null, writes: 0, gate: undefined as Promise<void> | undefined };
  const document = () =>
    sidebarDocument({
      get: async () => file.value,
      save: async (next) => {
        await file.gate;
        file.value = next;
        file.writes++;
      },
    });
  return { file, document };
}
const savedIds = (e: Engine) => (e.request({ method: "sidebar.get" }) as Promise<{ sidebar: SidebarState }>).then((s) => s.sidebar.later.map((l) => l.id));
const apply = (e: Engine, ...ops: SidebarOp[]) => e.request({ method: "sidebar.apply", ops });
const save = (e: Engine, id: string, until?: number) =>
  apply(e, until === undefined ? { type: "chat.later", id, later: true, at: Date.now() } : { type: "chat.remind", id, until, at: Date.now() });
/** The sidebar's batches already sent are written: what an exit queued has landed. */
const written = (e: Engine) => (e as unknown as { options: { sidebar: { idle(): Promise<unknown> } } }).options.sidebar.idle();
/** Every turn has ended, and what they queued is written. */
const settled = async (e: Engine) => {
  for (let i = 0; i < 50 && e.runs.size; i++) {
    await Promise.all([...e.runs.values()].map((r) => r.done.catch(() => {})));
    await e.flush();
  }
  await written(e);
};

/** A core of this Mac whose provider says a word, or holds its turn until `release` is called. */
async function core(saved = sidebarFile()) {
  const db = new Database(":memory:");
  cleanup.push(() => db.close());
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const holds: Array<() => void> = [];
  const steered: string[] = [];
  const codex: Adapter = async (ctx) => {
    const out = new TurnEmitter(ctx);
    if (ctx.text.includes("tieni")) {
      // Takes steers while it works, as Codex does.
      ctx.registerSteer!(async (input) => {
        steered.push(input.text);
        return { delivery: "provider" };
      });
      await new Promise<void>((resolve) => holds.push(resolve));
    }
    out.start("a", "assistant", "Synthetic", "ok");
    out.complete("a");
  };
  const engine = new Engine(storage, { codex }, { defaultCwd: process.cwd(), sidebar: saved.document(), history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await engine.init();
  cleanup.push(async () => {
    for (const release of holds.splice(0)) release();
    await engine.close().catch(() => {});
  });
  const pushes: Push[] = [];
  engine.listeners.add((push) => void pushes.push(push));
  const chat = () => engine.request({ method: "conversation.create", cwd: process.cwd(), provider: "codex" }) as Promise<Conversation>;
  const release = () => holds.splice(0).forEach((r) => r());
  return { engine, file: saved.file, chat, release, holds, steered, pushes };
}

it("the person's message, sent, takes a saved chat up: saved without a time, with a time to come, with a time come", async () => {
  const { engine, chat } = await core();
  const [a, b, c, other] = [await chat(), await chat(), await chat(), await chat()];
  await save(engine, a.id);
  await save(engine, b.id, Date.now() + HOUR);
  await save(engine, c.id, Date.now() - HOUR);
  await save(engine, other.id);
  for (const x of [a, b, c]) await engine.request({ method: "run.start", conversationId: x.id, text: "riprendo" });
  await settled(engine);
  expect(await savedIds(engine)).toEqual([other.id]);
});

it("the person's message queued while the chat works takes it up, and its steer does nothing more", async () => {
  const { engine, chat, holds, steered, release } = await core();
  const a = await chat();
  await engine.request({ method: "run.start", conversationId: a.id, text: "tieni" });
  await until(() => holds.length === 1, "the turn at work");
  // Saved while its turn works: the turn's own words are the agent's.
  await save(engine, a.id);
  const id = randomUUID();
  const queued = (await engine.request({
    method: "queue.add",
    id,
    conversationId: a.id,
    text: "e poi questo",
    selection: { provider: "codex", model: "", effort: "", fast: false },
  })) as { revision: number };
  await written(engine);
  expect(await savedIds(engine)).toEqual([]);
  // Saved again, then the queued message steered into the turn: it was the person's when queued.
  await save(engine, a.id);
  await engine.request({ method: "queue.send", conversationId: a.id, id, revision: queued.revision, mode: "steer" });
  expect(steered).toEqual([expect.stringContaining("e poi questo")]);
  release();
  await settled(engine);
  expect(await savedIds(engine)).toEqual([a.id]);
});

it("a send that is refused takes nothing up, nor the agent's own words to their end", async () => {
  const { engine, chat, holds, release } = await core();
  const a = await chat();
  await save(engine, a.id);
  await expect(engine.request({ method: "run.start", conversationId: a.id, text: "" })).rejects.toThrow();
  await settled(engine);
  expect(await savedIds(engine)).toEqual([a.id]);
  // A turn the person opened before the save: what its agent says, and its end, leave the save.
  const b = await chat();
  await engine.request({ method: "run.start", conversationId: b.id, text: "tieni" });
  await until(() => holds.length === 1, "the turn at work");
  await save(engine, b.id, Date.now() - 1);
  release();
  await settled(engine);
  expect((await savedIds(engine)).sort()).toEqual([a.id, b.id].sort());
});

it("refuses a save the core cannot keep, with its reason and nothing written; an archive drops the save", async () => {
  const { engine, chat, file } = await core();
  const refusal = (p: Promise<unknown>) => p.then(() => undefined, (e: { code?: string }) => e.code);
  // A chat of another Computer, or none: «Per dopo» is this Computer's own (decision 3).
  expect(await refusal(save(engine, "chat-of-another-computer"))).toBe("wrong_chat");
  expect(await refusal(save(engine, "chat-of-another-computer", Date.now()))).toBe("wrong_chat");
  const a = await chat();
  await apply(engine, { type: "chat.archive", id: a.id, archived: true });
  const writes = file.writes;
  expect(await refusal(save(engine, a.id))).toBe("later_archived");
  expect(file.writes).toBe(writes);
  await apply(engine, { type: "chat.archive", id: a.id, archived: false });
  await save(engine, a.id, Date.now() + HOUR);
  await apply(engine, { type: "chat.pin", id: a.id, pinned: true }, { type: "chat.archive", id: a.id, archived: true });
  expect(file.value).toMatchObject({ pinned: [], later: [], archived: [a.id] });
  // Taking one away never needs the chat.
  await apply(engine, { type: "chat.later", id: "chat-of-another-computer", later: false, at: Date.now() });
});

it("a reminder is taken by the windows' op, once its time has come; the core does nothing by itself at that time", async () => {
  const { engine, chat, file, pushes } = await core();
  const [a, b] = [await chat(), await chat()];
  const now = Date.now();
  await save(engine, a.id, now - 1);
  await save(engine, b.id, now + 60);
  const writes = file.writes,
    seen = pushes.filter((p) => p.type === "sidebar").length;
  // Past b's time: no timer took it, nothing was written or pushed.
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect([file.writes, pushes.filter((p) => p.type === "sidebar").length]).toEqual([writes, seen]);
  expect((await savedIds(engine)).sort()).toEqual([a.id, b.id].sort());
  // A read of the chat is not a take (the conductor's rule: only bringing it to the front is).
  await engine.request({ method: "conversation.read", conversationId: a.id, through: 0 });
  expect((await savedIds(engine)).sort()).toEqual([a.id, b.id].sort());
  await apply(engine, { type: "chat.later.take", id: a.id, at: Date.now() }, { type: "chat.later.take", id: b.id, at: now });
  expect(await savedIds(engine)).toEqual([b.id]);
});

it("a start with today's sidebar.json loads it unchanged, writing nothing", async () => {
  const today = before.sidebarStateSchema.parse({
    pinned: ["p"],
    archived: ["x"],
    projectOrder: ["/w"],
    view: { groupBy: "status", byComputer: true },
    width: 300,
    openFamilies: ["f"],
  });
  const { engine, file } = await core(sidebarFile(JSON.parse(JSON.stringify(today))));
  const read = ((await engine.request({ method: "sidebar.get" })) as { sidebar: SidebarState }).sidebar;
  expect(read).toEqual({ ...today, later: [] });
  expect("later" in read.view).toBe(false);
  expect([file.writes, file.value]).toEqual([0, today]);
});

it("a Bot's message into a saved chat leaves it saved", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-later-bot-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const db = new Database(join(root, "test.sqlite"));
  cleanup.push(() => db.close());
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  let runner: ((owner: { conversationId: string }, name: string, args: Record<string, unknown>) => Promise<unknown>) | undefined;
  const ids: { chat?: string } = {};
  let engine!: Engine;
  const run: Adapter = async (c) => {
    const out = new TurnEmitter(c);
    if (c.conversationId !== ids.chat && c.text.includes("[Messaggio dalla chat «")) {
      // The chat is saved before the Bot answers it.
      await engine.request({ method: "sidebar.apply", ops: [{ type: "chat.later", id: ids.chat!, later: true, at: Date.now() }] });
      await runner!({ conversationId: c.conversationId }, "bots_send", { to: [ids.chat!], text: "Esce il 3 ottobre." });
    } else if (c.text === "chiedi al Bot") await runner!({ conversationId: c.conversationId }, "bots_send", { to: ["Ricerca"], text: "Quando esce?" });
    out.start("a", "assistant", "Answer", "ok");
    out.complete("a");
  };
  const settings = { chatMessages: true, botColor: true };
  engine = new Engine(storage, { codex: run }, {
    botsRoot: join(root, "bots"),
    defaultCwd: root,
    botsMcp: { issue: (owner: { conversationId: string }) => ({ access: { url: "http://127.0.0.1:1/mcp", token: owner.conversationId }, revoke() {} }), bind: (r: typeof runner) => void (runner = r) },
    botsSettings: { get: async () => settings, save: async () => {} },
    sidebar: sidebarFile().document(),
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  } as never);
  await engine.init();
  cleanup.push(() => engine.close().catch(() => {}));
  await engine.request({ method: "bot.create", profile: { name: "Ricerca" }, selection: { provider: "codex" } });
  const chat = (await engine.request({ method: "conversation.create", provider: "codex", cwd: root })) as Conversation;
  ids.chat = chat.id;
  await engine.request({ method: "run.start", conversationId: chat.id, text: "chiedi al Bot" });
  await until(async () => {
    await settled(engine);
    const items = ((await engine.request({ method: "timeline.page", conversationId: chat.id })) as { items: Array<{ botMessage?: { direction: string } }> }).items;
    return items.some((i) => i.botMessage?.direction === "in");
  }, "the Bot's message in the chat");
  await settled(engine);
  expect(await savedIds(engine)).toEqual([chat.id]);
});

it("a routine's turn in a saved chat leaves it saved", async () => {
  const { engine, chat } = await core();
  const a = await chat();
  await save(engine, a.id, Date.now() + HOUR);
  const routine = engine.routines.create(a.id, { name: "Controllo", instruction: "Guarda i test", triggers: [{ id: "five", kind: "every", minutes: 5 }] }, { kind: "person" });
  await engine.request({ method: "routine.action", conversationId: a.id, routineId: routine.id, action: "run" });
  await settled(engine);
  // Its run opened a turn in the chat and delivered it.
  expect(engine.routines.get(a.id, routine.id).runs!.at(-1)).toMatchObject({ state: "delivered" });
  expect(await savedIds(engine)).toEqual([a.id]);
});

it("Orchestra's words leave a saved chat saved: the starter woken by an answer, a started chat sent more", async () => {
  const file = sidebarFile();
  const seen: ProviderContext[] = [];
  const ids: { parent?: string } = {};
  let engine!: Engine;
  const opened = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "r", title: "Revisione", prompt: "Rivedi il modulo X." });
        return say(c, "a", "Avviata.");
      }
      if (c.text.includes("Rivedi il modulo X.")) {
        // Both saved while the started chat works: the starter by the person, the started chat too,
        // shown in the sidebar first («Mostra nella sidebar»: one that is no row is never saved).
        await engine.request({ method: "orchestra.show", conversationId: c.conversationId, shown: true });
        await engine.request({ method: "sidebar.apply", ops: [{ type: "chat.later", id: ids.parent!, later: true, at: Date.now() }, { type: "chat.later", id: c.conversationId, later: true, at: Date.now() }] });
        return say(c, "r", "Tutto in ordine.");
      }
      if (c.conversationId === ids.parent && c.text.includes("Tutto in ordine.")) {
        await o.call(c.conversationId, "orchestra_send", { to: "r", text: "ancora una cosa" });
        return say(c, "w", "Mandato.");
      }
      say(c, "x", "Visto.");
    },
    {},
    { sidebar: file.document() },
  );
  engine = opened.engine;
  const parent = await orchestraChat(engine, opened.root);
  ids.parent = parent.id;
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const [child] = await until(() => (children(engine, parent.id).length ? children(engine, parent.id) : undefined), "the started chat");
  await until(() => texts(seen, child!.id).some((t) => t.includes("ancora una cosa")), "the started chat sent more");
  await idle(engine);
  await written(engine);
  expect((await savedIds(engine)).sort()).toEqual([parent.id, child!.id].sort());
});

it("Orchestra's resume after a restart is not the person's: a started chat saved stays saved", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-later-resume-"));
  const file = sidebarFile();
  const settings = orchestraSettingsSchema.parse({ enabled: true });
  const seen: ProviderContext[] = [];
  let hang = true;
  const adapter = async (c: ProviderContext, o: Parameters<Parameters<typeof open>[1]>[1]) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
      return say(c, "w", "Aspetto.");
    }
    if (c.text.includes("compito a") || c.text.includes("Cadrega was restarted")) {
      c.emit({ type: "session", conversationId: c.conversationId, provider: c.provider, nativeId: "native-a", watermark: 0 } as never);
      if (hang) await new Promise((_, reject) => c.signal.addEventListener("abort", () => reject(new Error("closed"))));
      return say(c, "r", "fatto");
    }
    say(c, "x", "Visto.");
  };
  const first = await open(root, adapter, settings, { sidebar: file.document() });
  const parent = await orchestraChat(first.engine, root);
  await first.engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const a = await until(() => children(first.engine, parent.id)[0], "the started chat");
  await until(() => first.engine.runs.has(a.id) && !first.engine.runs.has(parent.id), "its turn at work, the starter's ended");
  // Shown in the sidebar, then saved (one that is no row is never saved).
  await first.engine.request({ method: "orchestra.show", conversationId: a.id, shown: true });
  await first.engine.request({ method: "sidebar.apply", ops: [{ type: "chat.later", id: a.id, later: true, at: Date.now() }] });
  await first.engine.close();
  first.db.close();
  hang = false;
  const second = await open(root, adapter, settings, { sidebar: file.document() });
  cleanup.push(async () => {
    await second.engine.close();
    second.db.close();
    await rm(root, { recursive: true, force: true });
  });
  await until(() => seen.some((c) => c.conversationId === a.id && c.text.includes("Cadrega was restarted")), "Orchestra to resume it");
  await idle(second.engine);
  await written(second.engine);
  expect(await savedIds(second.engine)).toEqual([a.id]);
});

it("a paired Computer's job: the asker's words into the job's chat, saved here, leave it saved", async () => {
  const asker: Script = async (c, { computers: tools }) => {
    const m = /^affida (.*)$/s.exec(c.text);
    if (m) await tools.call(c.conversationId, "job_start", { computer: "Mac mini", task: m[1]! });
    say(c, "r", "ok");
  };
  const runner: Script = async (c) => {
    c.emit({ type: "session", conversationId: c.conversationId, provider: c.provider, nativeId: `native-${c.conversationId}`, watermark: 0 } as never);
    if (/lavora/.test(c.text)) await new Promise((resolve) => setTimeout(resolve, 200));
    say(c, "r", "Fatto.");
  };
  // One document for the two cores of the test: only the Mac mini's chats are saved in it.
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, { [MACBOOK]: { [MINI]: "Mac mini" }, [MINI]: { [MACBOOK]: "MacBook" } }, {}, undefined, { sidebar: sidebarFile().document() });
  const mb = net.side(MACBOOK),
    mini = net.side(MINI);
  const chat = await chatOn(mb);
  await mb.engine.request({ method: "run.start", conversationId: chat.id, text: "affida lavora marcatore A", attachments: [] });
  const job = await until(() => jobsOn(mini)[0], "the job on the Mac mini");
  await mini.engine.request({ method: "sidebar.apply", ops: [{ type: "chat.later", id: job.id, later: true, at: Date.now() }] });
  const started = mb.engine.conversations.get(chat.id)!.delegations![0]!;
  await until(() => !mini.engine.runs.has(job.id), "the job's first turn to end");
  await mb.computers.call(chat.id, "job_send", { job: started.id, text: "marcatore B" });
  await until(() => mini.seen.some((c) => c.conversationId === job.id && c.text.includes("marcatore B")), "the asker's words in the job");
  await until(() => !mini.engine.runs.has(job.id), "its turn to end");
  await mini.engine.flush();
  expect(await savedIds(mini.engine)).toEqual([job.id]);
});

it("a retried queue.add finds its row again and takes up nothing: a save made since stays, note and all", async () => {
  const { engine, chat, holds, release } = await core();
  const a = await chat();
  await engine.request({ method: "run.start", conversationId: a.id, text: "tieni" });
  await until(() => holds.length === 1, "the turn at work");
  const add = { method: "queue.add", id: randomUUID(), conversationId: a.id, text: "e poi questo", selection: { provider: "codex", model: "", effort: "", fast: false } };
  await engine.request(add);
  await written(engine);
  // Saved again after the message, with a note; then the window sends the same message again.
  await save(engine, a.id, Date.now() + HOUR);
  await apply(engine, { type: "chat.later.note", id: a.id, note: "dopo la riunione" });
  await engine.request(add);
  await written(engine);
  const read = ((await engine.request({ method: "sidebar.get" })) as { sidebar: SidebarState }).sidebar;
  expect(read.later).toMatchObject([{ id: a.id, note: "dopo la riunione" }]);
  release();
  await settled(engine);
});

it("a message accepted while the save of its chat is still being written takes it up once that save lands", async () => {
  const saved = sidebarFile();
  const { engine, chat } = await core(saved);
  const a = await chat();
  let open!: () => void;
  saved.file.gate = new Promise((resolve) => (open = resolve));
  const saving = save(engine, a.id);
  await engine.request({ method: "run.start", conversationId: a.id, text: "riprendo" });
  saved.file.gate = undefined;
  open();
  await saving;
  await settled(engine);
  expect(await savedIds(engine)).toEqual([]);
});

/** A chat whose turn asks one question and waits for its answer, its native session bound. */
async function asking(extra: Record<string, unknown>) {
  let ask!: () => void;
  const asked = new Promise<void>((resolve) => (ask = resolve));
  const opened = await setup(async (c) => {
    if (!c.text.includes("Ask me")) return say(c, "x", "Fatto.");
    new TurnEmitter(c).session("native-question-session");
    const pending = c.approve({ title: "Choose", detail: "Native AskUserQuestion", questions: [{ id: "q", question: "Which files?", options: ["A", "B"] }] });
    ask();
    await pending;
    say(c, "a", "Grazie.");
  }, {}, extra);
  const c = await orchestraChat(opened.engine, opened.root, "claude");
  await opened.engine.request({ method: "run.start", conversationId: c.id, text: "Ask me" });
  await asked;
  await opened.engine.flush();
  return { ...opened, c };
}
const theQuestion = (e: Engine, id: string) => [...e.approvals.values()].map((p) => p.data).find((a) => a.conversationId === id)!;

it("the person's live answer, or written details, take the chat up; an empty skip does not", async () => {
  for (const [name, answer, taken] of [
    ["an answer", { answers: { q: "A" } }, true],
    ["details only, the question skipped", { skipped: ["q"], details: "guarda anche i test" }, true],
    ["an empty skip", { skipped: ["q"] }, false],
  ] as const) {
    const file = sidebarFile();
    const { engine, c } = await asking({ sidebar: file.document() });
    await save(engine, c.id, Date.now() - 1);
    const q = theQuestion(engine, c.id);
    await engine.request({ method: "approval.resolve", conversationId: c.id, runId: q.runId, id: q.id, allow: true, ...answer });
    await idle(engine);
    await written(engine);
    expect(await savedIds(engine), name).toEqual(taken ? [] : [c.id]);
  }
});

it("a permission's click takes nothing up", async () => {
  let ask!: () => void;
  const asked = new Promise<void>((resolve) => (ask = resolve));
  const opened = await setup(async (c) => {
    const pending = c.approve({ title: "Bash", detail: "ls" });
    ask();
    await pending;
    say(c, "a", "Fatto.");
  }, {}, { sidebar: sidebarFile().document() });
  const c = await orchestraChat(opened.engine, opened.root);
  await opened.engine.request({ method: "run.start", conversationId: c.id, text: "lavora" });
  await asked;
  await save(opened.engine, c.id);
  const p = theQuestion(opened.engine, c.id);
  await opened.engine.request({ method: "approval.resolve", conversationId: c.id, runId: p.runId, id: p.id, allow: true });
  await idle(opened.engine);
  await written(opened.engine);
  expect(await savedIds(opened.engine)).toEqual([c.id]);
});

it("a question restored after a restart follows the same rule: answered it takes the chat up, skipped empty it does not", async () => {
  for (const [name, answer, taken] of [
    ["an answer", { answers: { q: "B" } }, true],
    ["an empty skip", { skipped: ["q"] }, false],
  ] as const) {
    const first = await asking({});
    const root = await mkdtemp(join(tmpdir(), "cadrega-later-question-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const copy = new Database(join(root, "test.sqlite"));
    copy.append(first.db.journal(first.c.id));
    copy.close();
    const file = sidebarFile(sidebarStateSchema.parse({ later: [{ id: first.c.id, at: 1, until: 2 }] }));
    const second = await open(root, async (pc) => say(pc, "a", "Continuo."), first.settings, { sidebar: file.document() });
    cleanup.push(async () => {
      await second.engine.close();
      second.db.close();
    });
    const q = theQuestion(second.engine, first.c.id);
    expect(q, name).toMatchObject({ recovery: "new_turn" });
    await second.engine.request({ method: "approval.resolve", conversationId: first.c.id, runId: q.runId, id: q.id, allow: true, ...answer });
    await idle(second.engine);
    await written(second.engine);
    expect(await savedIds(second.engine), name).toEqual(taken ? [] : [first.c.id]);
  }
});

it("a save list the file cannot hold whole costs only its own entries: pins, archive and order stay, nothing is rewritten at load", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-later-file-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const many = Array.from({ length: 501 }, (_, i) => ({ id: `chat-${i}`, at: 1_000 + i }));
  const text = JSON.stringify({
    pinned: ["p1", "p2"],
    archived: ["x1"],
    projectOrder: ["/w/b", "/w/a"],
    view: { groupBy: "status" },
    width: 300,
    later: [{ id: "twice", at: 9, note: "la prima" }, { id: "twice", at: 1 }, { id: "", at: 1 }, { id: "neg", at: -5 }, "?", ...many],
  });
  await writeFile(join(dir, "sidebar.json"), text);
  const document = sidebarDocument(jsonFile(dir, "sidebar", sidebarStateSchema));
  const read = (await document.get()).doc;
  expect(read).toMatchObject({ pinned: ["p1", "p2"], archived: ["x1"], projectOrder: ["/w/b", "/w/a"], view: { groupBy: "status" }, width: 300 });
  expect([read.later.length, read.later[0], read.later.at(-1)!.id]).toEqual([500, { id: "twice", at: 9, note: "la prima" }, "chat-498"]);
  // Read as it is: the file untouched, no copy kept beside it as unreadable.
  expect(await readFile(join(dir, "sidebar.json"), "utf8")).toBe(text);
  expect((await readdir(dir)).filter((f) => f.includes("unreadable"))).toEqual([]);
  // The next change keeps the arrangement, and the saves as read.
  await document.apply({ ops: [{ type: "width.set", width: 320 }] });
  const written = JSON.parse(await readFile(join(dir, "sidebar.json"), "utf8")) as SidebarState;
  expect(written).toMatchObject({ pinned: ["p1", "p2"], archived: ["x1"], projectOrder: ["/w/b", "/w/a"], width: 320 });
  expect(written.later.length).toBe(500);
});

it("refuses a save «Per dopo» would never list: a Bot, a group, a chat an agent started that is no row; a shown one it takes", async () => {
  const botsRoot = await mkdtemp(join(tmpdir(), "cadrega-later-bots-"));
  cleanup.push(() => rm(botsRoot, { recursive: true, force: true }));
  const opened = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "h", title: "Nascosta", prompt: "lavora" });
      await o.call(c.conversationId, "orchestra_start", { key: "v", title: "Mostrata", prompt: "lavora" });
    }
    say(c, "x", "Fatto.");
  }, {}, { sidebar: sidebarFile().document(), botsRoot });
  const { engine } = opened;
  const parent = await orchestraChat(engine, opened.root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const started = await until(() => (children(engine, parent.id).length === 2 ? children(engine, parent.id) : undefined), "the started chats");
  await idle(engine);
  // «Mostra nella sidebar» on one of them: a row like any.
  const hidden = started.find((c) => c.orchestra!.key === "h")!,
    shown = started.find((c) => c.orchestra!.key === "v")!;
  await engine.request({ method: "orchestra.show", conversationId: shown.id, shown: true });
  const bot = (await engine.request({ method: "bot.create", profile: { name: "Ricerca" }, selection: { provider: "codex" } })) as Conversation;
  const refusal = (p: Promise<unknown>) => p.then(() => undefined, (e: { code?: string; message?: string }) => [e.code, e.message]);
  for (const id of [hidden.id, bot.id]) {
    for (const op of [{ type: "chat.later", id, later: true, at: Date.now() }, { type: "chat.remind", id, until: Date.now(), at: Date.now() }] as SidebarOp[])
      expect(await refusal(apply(engine, op)), id).toEqual(["later_unsaveable", LATER_UNSAVEABLE_WORDS]);
  }
  expect(await savedIds(engine)).toEqual([]);
  // One shown in the sidebar is a row like any: saved.
  await save(engine, shown.id);
  expect(await savedIds(engine)).toEqual([shown.id]);
});
