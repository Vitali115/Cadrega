// The cases two independent reviews of the import found (docs/import.md, «Verifica»), kept as
// tests. Restarts are simulated as the reviews did: an append that fails after its COMMIT, and
// the real Database.recover() that the persistence worker runs at every start.
import { afterEach, expect, it, vi } from "vitest";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { zstdDecompressSync } from "node:zlib";
import { utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Conversation, Event } from "@cadrega/contracts";
import { Engine } from "../engine";
import { Database } from "../../../persistence/src/database";
import type { AsyncPersistence } from "../../../persistence/src/client";
import type { MediaSink } from "../../../providers/src/types";
import { AttachmentStore } from "../attachments";
import { Importer, chatKey, type ImportHost } from "./importer";
import { derivedUuid } from "./source";
import { CodexSource } from "./codex/source";
import { scanRollouts } from "./codex/files";
import { threadRecords, threadTurns } from "./codex/rollout";
// @ts-expect-error a plain ES module shared with the smokes: synthetic threads, no real Codex data
import { IDS, PNG, turnRecords, writeRollout } from "../../../../scripts/import-fixtures.mjs";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const AT = Date.parse("2026-10-01T08:00:00Z");
const ID = "aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa";
const CHILD = "bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb";

/* ----------------------------------------- through the engine (first review) */

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-import-review-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "source"),
    project = join(root, "project");
  await mkdir(home);
  await mkdir(project);
  const meta = (id = ID, ordinal = 0) => ({ timestamp: new Date(AT).toISOString(), ordinal, type: "session_meta", payload: { id, cwd: project, timestamp: new Date(AT).toISOString(), originator: "codex_cli_rs", source: "cli" } });
  const write = (records: any[], options: any = {}) => writeRollout(home, { threadId: ID, at: AT, records: [meta(), ...records], ...options });
  return { root, home, project, meta, write };
}
async function engine(f: Awaited<ReturnType<typeof fixture>>, options: { media?: MediaSink; loseAck?: boolean } = {}) {
  const db = new Database(":memory:");
  let loseAck = !!options.loseAck;
  const storage = new Proxy({}, {
    get: (_, method) => async (...args: any[]) => {
      const result = (db as any)[method](...args);
      if (loseAck && method === "append" && args[0].some((e: any) => e.type === "turn.started")) {
        loseAck = false;
        throw new Error("synthetic interruption after turn commit, before cursor acknowledgement");
      }
      return result;
    },
  }) as AsyncPersistence;
  const e = new Engine(storage, {}, {
    defaultCwd: f.project,
    history: () => ({ instruction: "", env: {}, revoke: () => {} }),
    ...(options.media ? { media: options.media } : {}),
    imports: { root: join(f.root, "imports"), homes: () => [{ path: f.home, label: "synthetic", instanceId: "codex:default" }] },
  });
  await e.init();
  cleanup.push(async () => {
    await e.close();
    db.close();
  });
  const rpc = (command: any) => e.request(command) as Promise<any>;
  const rows = async (id: string) => (await rpc({ method: "timeline.page", conversationId: id, scope: "root", limit: 100 })).items as any[];
  return { db, engine: e, rpc, rows };
}
const modern = (id = "t1", extra: any = {}) => turnRecords({ threadId: ID, turnId: id, at: AT, ordinal: 1, user: "Synthetic question", answer: "Synthetic answer", ...extra });
async function turnsOf(home: string, id = ID, after?: string) {
  const out = [];
  for await (const t of threadTurns(await scanRollouts(home), id, { after, children: true, cut: { chars: 0 } })) out.push(t);
  return out;
}

it("older rollouts (user_message, agent_message, response items, no item_completed) import as turns", async () => {
  const f = await fixture();
  const event = (type: string, payload: any) => ({ timestamp: new Date(AT).toISOString(), type, payload });
  f.write([
    event("event_msg", { type: "task_started", turn_id: "old-turn" }),
    event("turn_context", { turn_id: "old-turn", cwd: f.project, model: "gpt-5-codex" }),
    event("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Historical question" }] }),
    event("event_msg", { type: "user_message", message: "Historical question", images: [] }),
    event("response_item", { type: "function_call", call_id: "call-1", name: "shell_command", arguments: '{"command":"pwd"}' }),
    event("response_item", { type: "function_call_output", call_id: "call-1", output: "/synthetic-project" }),
    event("event_msg", { type: "agent_message", message: "Historical answer", phase: "final_answer" }),
    event("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Historical answer" }], phase: "final_answer" }),
    event("event_msg", { type: "task_complete", turn_id: "old-turn", last_agent_message: "Historical answer" }),
  ]);
  const t = await engine(f);
  const result = await t.rpc({ method: "import.thread", ref: ID });
  expect(result).toMatchObject({ state: "ready", turns: 1 });
  const rows = await t.rows(result.conversationId);
  expect(rows.filter((r) => r.kind === "user").map((r) => r.text)).toEqual(["Historical question"]);
  // Said once, though the thread has it in two shapes; the shell call is a command row.
  expect(rows.filter((r) => r.kind === "assistant").map((r) => r.text)).toEqual(["Historical answer"]);
  expect(rows.find((r) => r.activity?.kind === "command")?.title).toBe("pwd");
});

it("a thread begun before an upgrade (no turn lifecycle) keeps its older part before the newer one", async () => {
  // Codex rust-v0.99.0 rollout/policy.rs persists UserMessage/AgentMessage and ResponseItem,
  // not TurnStarted/TurnComplete (and ItemCompleted only for plans).
  const f = await fixture();
  const rec = (type: string, payload: any) => ({ timestamp: new Date(AT).toISOString(), type, payload });
  f.write([
    rec("turn_context", { cwd: f.project, model: "gpt-5-codex", approval_policy: "never", sandbox_policy: { type: "danger-full-access" }, summary: "auto" }),
    rec("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Before upgrade" }] }),
    rec("event_msg", { type: "user_message", message: "Before upgrade", images: [] }),
    rec("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Earlier answer" }] }),
    rec("event_msg", { type: "agent_message", message: "Earlier answer" }),
    ...modern("new-turn", { at: AT + 60_000, user: "After upgrade" }).records,
  ]);
  const t = await engine(f);
  const result = await t.rpc({ method: "import.thread", ref: ID });
  expect(result.state).toBe("ready");
  const rows = await t.rows(result.conversationId);
  expect(rows.filter((r) => r.kind === "user").map((r) => r.text)).toEqual(["Before upgrade", "After upgrade"]);
  expect(rows.filter((r) => r.kind === "assistant").map((r) => r.text)).toEqual(["Earlier answer", "Synthetic answer"]);
});

it("a committed turn with images whose acknowledgement was lost: its cursor was committed with it, and a retry ends ready", async () => {
  const f = await fixture();
  f.write(modern("t1", { mcp: true }).records);
  const media = new AttachmentStore(join(f.root, "attachments"));
  cleanup.push(() => media.drain());
  const t = await engine(f, { loseAck: true, media });
  await expect(t.rpc({ method: "import.thread", ref: ID })).rejects.toMatchObject({ detail: expect.stringContaining("synthetic interruption") });
  expect(t.db.usageAttribution().turns).toHaveLength(1);
  const chat = [...t.engine.conversations.values()][0]!;
  // The turn and its cursor are one transaction: the chat says what the journal holds.
  expect(chat.imported?.lastTurn).toBe("t1");
  await expect(t.rpc({ method: "import.thread", ref: ID })).resolves.toMatchObject({ turns: 1, state: "ready" });
  expect(await readdir(media.root)).toHaveLength(1);
});

it("an open turn quiet for ten minutes gets its end at the next import, without repeating what came", async () => {
  const f = await fixture();
  const all = modern().records;
  const cut = all.findIndex((r: any) => r.payload.type === "AgentMessage" || r.payload.item?.type === "AgentMessage");
  const path = f.write(all.slice(0, cut));
  await utimes(path, new Date(AT), new Date(AT));
  const t = await engine(f);
  const first = await t.rpc({ method: "import.thread", ref: ID });
  await appendFile(path, all.slice(cut).map((r: any) => JSON.stringify(r)).join("\n") + "\n");
  await t.rpc({ method: "import.list", refresh: true });
  await t.rpc({ method: "import.thread", ref: ID });
  const rows = await t.rows(first.conversationId);
  expect(rows.filter((r) => r.kind === "assistant").map((r) => r.text)).toEqual(["Synthetic answer"]);
  expect(rows.filter((r) => r.kind === "user").map((r) => r.text)).toEqual(["Synthetic question"]);
});

it("a rollout link pointing outside the source's home is not read", async () => {
  const f = await fixture();
  const outside = join(f.root, "private-outside");
  await mkdir(outside);
  const path = writeRollout(outside, { threadId: ID, at: AT, records: [f.meta(), ...modern().records] });
  const target = join(f.home, "sessions", "rollout-2026-10-01T08-00-00-" + ID + ".jsonl");
  await mkdir(dirname(target), { recursive: true });
  await symlink(path, target);
  expect((await scanRollouts(f.home)).has(ID)).toBe(false);
});

it("an image path from the thread outside the source's home is never read; the chat says it was left out", async () => {
  const f = await fixture();
  const outside = join(f.root, "private-image.png");
  await writeFile(outside, Buffer.from(PNG, "base64"));
  const records = modern().records;
  records.splice(3, 0, { timestamp: new Date(AT).toISOString(), type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "ImageView", id: "outside", path: outside } } });
  f.write(records);
  const media = new AttachmentStore(join(f.root, "attachments"));
  cleanup.push(() => media.drain());
  const t = await engine(f, { media });
  const result = await t.rpc({ method: "import.thread", ref: ID });
  const rows = await t.rows(result.conversationId);
  const item = rows.find((r) => r.native?.itemId === "outside");
  expect(item).toBeDefined();
  expect(item.media ?? []).toHaveLength(0);
  expect(rows.find((r) => r.kind === "notice" && r.title === "Immagini non importate")?.text).toContain("private-image.png");
});

it("an image inside the source's home is kept, under the same attachment when the turn is written again", async () => {
  const f = await fixture();
  const inside = join(f.home, "attachments", "shot.png");
  await mkdir(dirname(inside), { recursive: true });
  await writeFile(inside, Buffer.from(PNG, "base64"));
  const records = modern().records;
  records.splice(3, 0, { timestamp: new Date(AT).toISOString(), type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "ImageView", id: "inside", path: inside } } });
  f.write(records);
  const media = new AttachmentStore(join(f.root, "attachments"));
  cleanup.push(() => media.drain());
  const t = await engine(f, { media });
  const result = await t.rpc({ method: "import.thread", ref: ID });
  expect((await t.rows(result.conversationId)).find((r) => r.native?.itemId === "inside")?.media).toHaveLength(1);
});

it("a resumed reading gives a later turn the same sub-agent frames as a whole reading", async () => {
  const f = await fixture();
  const first = modern("t1");
  first.records.splice(3, 0, { timestamp: new Date(AT + 3000).toISOString(), type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "SubAgentActivity", id: "spawn", kind: "started", agent_thread_id: CHILD, agent_path: "/root/helper" } } });
  const second = modern("t2", { at: AT + 120_000, ordinal: 100 });
  second.records.splice(3, 0, { timestamp: new Date(AT + 124_000).toISOString(), type: "event_msg", payload: { type: "item_completed", turn_id: "t2", item: { type: "SubAgentActivity", id: "done", kind: "completed", agent_thread_id: CHILD, agent_path: "/root/helper" } } });
  f.write([...first.records, ...second.records]);
  const child = turnRecords({ threadId: CHILD, turnId: "ct", at: AT + 90_000, ordinal: 1, user: "child", answer: "Child's later result" });
  writeRollout(f.home, { threadId: CHILD, at: AT, records: [f.meta(CHILD), ...child.records] });
  const full = (await turnsOf(f.home)).find((t) => t.id === "t2")!;
  const resumed = (await turnsOf(f.home, ID, "t1"))[0]!;
  expect(full.frames.some((r) => r.message.params.threadId === CHILD)).toBe(true);
  expect(resumed.frames).toEqual(full.frames);
});

it("an older state table without the message columns is not taken for an empty chat", async () => {
  const f = await fixture();
  f.write(modern().records);
  const state = new DatabaseSync(join(f.home, "state_5.sqlite"));
  state.exec("CREATE TABLE threads (id TEXT, created_at INTEGER, updated_at INTEGER, title TEXT, cwd TEXT, has_user_event INTEGER)");
  state.prepare("INSERT INTO threads VALUES (?,?,?,?,?,?)").run(ID, AT / 1000, AT / 1000, "A nonempty thread", f.project, 1);
  state.close();
  const t = await engine(f);
  const list = await t.rpc({ method: "import.list" });
  expect(list.threads[0]).toMatchObject({ state: "new", title: "A nonempty thread" });
  await expect(t.rpc({ method: "import.thread", ref: ID })).resolves.toMatchObject({ state: "ready", turns: 1 });
});

it("a thread the table calls empty is tried by its link, and its rollout decides", async () => {
  const f = await fixture();
  f.write(modern().records);
  const state = new DatabaseSync(join(f.home, "state_5.sqlite"));
  state.exec("CREATE TABLE threads (id TEXT, created_at INTEGER, updated_at INTEGER, title TEXT, cwd TEXT, has_user_event INTEGER, first_user_message TEXT, preview TEXT)");
  state.prepare("INSERT INTO threads VALUES (?,?,?,?,?,?,?,?)").run(ID, AT / 1000, AT / 1000, "", f.project, 0, "", "");
  state.close();
  const t = await engine(f);
  // The list already looked at the rollout: it has a message.
  expect((await t.rpc({ method: "import.list" })).threads[0].state).toBe("new");
  await expect(t.rpc({ method: "import.thread", ref: ID })).resolves.toMatchObject({ state: "ready", turns: 1 });
});

it("a rollback in the thread takes its turns away before any is given", async () => {
  const f = await fixture();
  f.write([
    ...modern("t1").records,
    ...modern("t2", { at: AT + 60_000, ordinal: 100, user: "Discarded question" }).records,
    { timestamp: new Date(AT + 100_000).toISOString(), type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
    ...modern("t3", { at: AT + 120_000, ordinal: 200, user: "Replacement question" }).records,
  ]);
  expect((await turnsOf(f.home)).map((t) => t.id)).toEqual(["t1", "t3"]);
});

it("a rollback of turns already imported is said, and those turns stay", async () => {
  const f = await fixture();
  const path = f.write([...modern("t1").records, ...modern("t2", { at: AT + 60_000, ordinal: 100, user: "Later taken back" }).records]);
  const t = await engine(f);
  const first = await t.rpc({ method: "import.thread", ref: ID });
  await appendFile(path, [{ timestamp: new Date(AT + 100_000).toISOString(), type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } }, ...modern("t3", { at: AT + 120_000, ordinal: 200, user: "Instead" }).records].map((r: any) => JSON.stringify(r)).join("\n") + "\n");
  await t.rpc({ method: "import.list", refresh: true });
  const again = await t.rpc({ method: "import.thread", ref: ID });
  expect(again.note).toContain("annullato un turno");
  const chat = [...t.engine.conversations.values()].find((c) => c.id === first.conversationId)!;
  expect(chat.imported!.diverged?.turns).toBe(1);
  expect((await t.rows(first.conversationId)).filter((r) => r.kind === "user").map((r) => r.text)).toEqual(["Synthetic question", "Later taken back", "Instead"]);
});

it("a large turn left half written by a restart is finished whole: the journal keeps an import's open turn out of recovery", async () => {
  const f = await fixture();
  const all = modern().records;
  const many = Array.from({ length: 4000 }, (_, i) => ({ timestamp: new Date(AT + 4000).toISOString(), type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "AgentMessage", id: `message-${i}`, content: [{ type: "Text", text: "A".repeat(1000) }], phase: "commentary" } } }));
  all.splice(3, 0, ...many);
  f.write(all);
  const t = await engine(f, { loseAck: true });
  await expect(t.rpc({ method: "import.thread", ref: ID })).rejects.toMatchObject({ detail: expect.stringContaining("synthetic interruption") });
  const chat = [...t.engine.conversations.values()][0]!;
  expect(t.db.turns(chat.id)[0]!.status).toBe("running"); // first chunk committed, the rest absent
  expect(chat.imported!.partial).toMatchObject({ turn: "t1", part: 0 });
  t.db.recover(); // what the persistence worker does at every start
  expect(t.db.turns(chat.id)[0]!.status).toBe("running");
  await expect(t.rpc({ method: "import.thread", ref: ID })).resolves.toMatchObject({ state: "ready", turns: 1 });
  expect(t.db.turns(chat.id).map((x) => x.status)).toEqual(["completed"]);
  expect((await t.rows(chat.id)).length).toBeGreaterThan(50);
});

it("two batch starts at once: one runs, the other is refused as already running", async () => {
  const f = await fixture();
  f.write(modern().records);
  const t = await engine(f);
  const results = await Promise.allSettled([
    t.rpc({ method: "import.start", selection: { threads: [ID] } }),
    t.rpc({ method: "import.start", selection: { threads: [ID] } }),
  ]);
  await (t.engine as any).importer.running?.catch(() => {});
  const refused = results.filter((r) => r.status === "rejected");
  expect(refused).toHaveLength(1);
  expect(String((refused[0] as PromiseRejectedResult).reason)).toContain("già in corso");
});

it("a chat whose import failed is released when the person writes to it", async () => {
  const f = await fixture();
  const all = modern().records;
  const many = Array.from({ length: 4000 }, (_, i) => ({ timestamp: new Date(AT + 4000).toISOString(), type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "AgentMessage", id: `message-${i}`, content: [{ type: "Text", text: "A".repeat(1000) }], phase: "commentary" } } }));
  all.splice(3, 0, ...many);
  f.write(all);
  const t = await engine(f, { loseAck: true });
  await expect(t.rpc({ method: "import.thread", ref: ID })).rejects.toThrow();
  const chat = [...t.engine.conversations.values()][0]!;
  expect(chat.imported!.state).toBe("failed");
  await t.rpc({ method: "run.start", conversationId: chat.id, text: "Vado avanti" }).catch(() => {});
  const after = t.engine.conversations.get(chat.id)!;
  expect(after.imported).toMatchObject({ state: "ready" });
  expect(after.imported!.missing).toContain("L'importazione si era fermata");
  expect(t.db.turns(chat.id)[0]!.status).toBe("interrupted");
});

/* ---------------------------------------------- through a host (second review) */

async function hosted() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-import-review-host-"));
  const home = join(root, "synthetic-codex");
  const project = join(root, "project");
  await mkdir(home);
  await mkdir(project);
  const db = new Database(":memory:");
  const media = new AttachmentStore(join(root, "attachments"));
  const chats = new Map<string, Conversation>();
  let appendHook: ((events: Event[]) => void) | undefined;
  const host: ImportHost = {
    conversations: () => [...chats.values()],
    get: (id) => chats.get(id),
    save: async (c) => {
      chats.set(c.id, c);
      db.append([{ type: "conversation", conversation: c }]);
    },
    // As the engine's: the chat's checkpoint in the same transaction, and the chat held is
    // what the journal holds even when the acknowledgement is lost after the commit.
    append: async (events, conversation) => {
      const saved = db.append(conversation ? [...events, { type: "conversation", conversation }] : events);
      if (conversation) chats.set(conversation.id, conversation);
      appendHook?.(events);
      return saved;
    },
    persist: async (event) => {
      db.append([event]);
    },
    archive: async () => {},
    turns: async (id) => db.turns(id, undefined, 100),
    boundSessions: async () => new Map(),
    homes: () => [{ path: home, label: "Synthetic", instanceId: "codex:default" }],
    media,
  };
  const source = new CodexSource({ homes: () => host.homes(), scratch: join(root, "scratch") });
  const importer = new Importer(host, [source], join(root, "imports"));
  await importer.start();
  cleanup.push(async () => {
    await importer.close();
    await media.drain();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const rollout = (opts: { id?: string; turn?: string; mcp?: boolean; open?: boolean; answer?: string; records?: any[] } = {}) => {
    const id = opts.id ?? IDS.plain;
    const turn = turnRecords({ threadId: id, turnId: opts.turn ?? "t1", at: AT, ordinal: 1, user: "Question", answer: opts.answer ?? "Answer", mcp: opts.mcp, open: opts.open });
    const records = [{ timestamp: new Date(AT).toISOString(), ordinal: 0, type: "session_meta", payload: { id, cwd: project, timestamp: new Date(AT).toISOString(), originator: "Codex Desktop" } }, ...(opts.records ?? turn.records)];
    const path = writeRollout(home, { threadId: id, at: AT, records });
    return { id, path, records, turn };
  };
  return { root, home, project, db, media, host, chats, source, importer, rollout, hook: (fn?: (events: Event[]) => void) => (appendHook = fn) };
}

it("a rollout link escaping the home is refused by the scan", async () => {
  const t = await hosted();
  const outside = join(t.root, "outside-source");
  await mkdir(outside);
  const path = writeRollout(outside, { threadId: IDS.plain, at: AT, records: [{ type: "session_meta", payload: { id: IDS.plain, cwd: t.project } }] });
  const sessions = join(t.home, "sessions");
  await mkdir(sessions);
  await symlink(path, join(sessions, path.split("/").at(-1)!));
  expect((await scanRollouts(t.home)).has(IDS.plain)).toBe(false);
});

it("an image turn committed before its acknowledgement: the retry neither repeats it nor keeps new images", async () => {
  const t = await hosted();
  t.rollout({ mcp: true });
  let first = true;
  t.hook(() => {
    if (first) {
      first = false;
      throw new Error("restart after COMMIT");
    }
  });
  await expect(t.importer.importThread("codex", IDS.plain)).rejects.toMatchObject({ detail: expect.stringContaining("restart after COMMIT") });
  const chat = [...t.chats.values()][0]!;
  expect(chat.imported).toMatchObject({ lastTurn: "t1", turns: 1 });
  expect(t.db.turns(chat.id)).toHaveLength(1);
  const kept = await readdir(t.media.root);
  t.hook();
  await expect(t.importer.importThread("codex", IDS.plain)).resolves.toMatchObject({ turns: 1 });
  expect(t.db.turns(chat.id)).toHaveLength(1);
  expect(await readdir(t.media.root)).toEqual(kept);
});

it("a turn split in chunks and cut by a restart is finished after the database's recovery, as one turn", async () => {
  const t = await hosted();
  const turn = turnRecords({ threadId: IDS.plain, turnId: "large", at: AT, ordinal: 1, user: "Question", answer: "Answer" });
  const insertAt = turn.records.findIndex((r: any) => r.payload?.type === "task_complete");
  const extra = Array.from({ length: 2600 }, (_, i) => ({ timestamp: new Date(AT + 5000).toISOString(), type: "event_msg", payload: { type: "item_completed", turn_id: "large", item: { type: "CommandExecution", id: `cmd-${i}`, command: ["echo", "ok"], aggregated_output: "x".repeat(3072), status: "completed", exit_code: 0 } } }));
  turn.records.splice(insertAt, 0, ...extra);
  t.rollout({ records: turn.records });
  let batches = 0;
  t.hook((events) => {
    batches++;
    if (batches === 1) {
      expect(events.some((e) => e.type === "turn.completed")).toBe(false);
      throw new Error("restart between chunks");
    }
  });
  await expect(t.importer.importThread("codex", IDS.plain)).rejects.toMatchObject({ detail: expect.stringContaining("restart between chunks") });
  const chat = [...t.chats.values()][0]!;
  expect(t.db.turns(chat.id)[0]!.status).toBe("running");
  t.db.recover(); // the operation the persistence worker performs at startup
  expect(t.db.turns(chat.id)[0]!.status).toBe("running");
  t.hook();
  await expect(t.importer.importThread("codex", IDS.plain)).resolves.toMatchObject({ turns: 1 });
  expect(t.db.turns(chat.id).map((x) => x.status)).toEqual(["completed"]);
});

it("the rest of an open turn that only looked idle arrives at the next import", async () => {
  const t = await hosted();
  const fixtureRollout = t.rollout({ open: true, answer: "Partial answer" });
  utimesSync(fixtureRollout.path, new Date(AT), new Date(AT));
  const initial = await t.importer.importThread("codex", IDS.plain);
  expect(t.db.turns(initial.conversationId)[0]!.status).toBe("interrupted");
  const later = [
    { timestamp: new Date(AT + 30_000).toISOString(), type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "AgentMessage", id: "later-answer", content: [{ type: "Text", text: "The final answer after approval" }], phase: "final_answer" } } },
    { timestamp: new Date(AT + 31_000).toISOString(), type: "event_msg", payload: { type: "task_complete", turn_id: "t1" } },
  ];
  await writeFile(fixtureRollout.path, [...fixtureRollout.records, ...later].map((r) => JSON.stringify(r)).join("\n") + "\n");
  await t.source.list(true);
  await t.importer.importThread("codex", IDS.plain);
  const journal = JSON.stringify(t.db.journal(initial.conversationId, 0, 10000));
  expect(journal.includes("The final answer after approval")).toBe(true);
  // What the first import showed is not shown twice.
  expect(journal.split("Partial answer").length - 1).toBeLessThanOrEqual(2);
  expect(t.chats.get(initial.conversationId)!.imported).toMatchObject({ lastTurn: "t1", turns: 1 });
});

it("«Riprendi» tries again the threads that failed", async () => {
  const t = await hosted();
  const fixtureRollout = t.rollout();
  await t.source.list(true);
  t.hook(() => {
    throw new Error("temporary failure");
  });
  await t.importer.startJob({ threads: [fixtureRollout.id] });
  await (t.importer as any).running;
  expect(t.importer.status()).toMatchObject({ state: "failed", failed: 1, done: 0 });
  // The person reads the import's own words; the technical message stays beside them.
  expect(t.importer.status()!.errors[0]).toMatchObject({ threadId: fixtureRollout.id, error: expect.stringMatching(/^Un errore inatteso/), detail: "temporary failure" });
  t.hook();
  await t.importer.resume();
  await (t.importer as any).running;
  expect(t.importer.status()).toMatchObject({ state: "done", done: 1 });
});

it("of two batch starts at once exactly one takes the batch", async () => {
  const t = await hosted();
  t.rollout();
  await t.source.list(true);
  const results = await Promise.allSettled([t.importer.startJob({ threads: [IDS.plain] }), t.importer.startJob({ threads: [IDS.plain] })]);
  await (t.importer as any).running;
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  expect(String(refused?.reason)).toContain("già in corso");
});

it("a person's local image named by the thread outside the home is not copied", async () => {
  const t = await hosted();
  const external = join(t.root, "outside-source-private.png");
  await writeFile(external, Buffer.from(PNG, "base64"));
  const turn = turnRecords({ threadId: IDS.plain, turnId: "t1", at: AT, ordinal: 1, user: "Question", answer: "Answer" });
  turn.records.find((r: any) => r.payload?.item?.type === "UserMessage").payload.item.content.push({ type: "local_image", path: external });
  t.rollout({ records: turn.records });
  await t.importer.importThread("codex", IDS.plain);
  expect(await readdir(t.media.root).catch(() => [])).toHaveLength(0);
});

it("no turn of the person's can start while the chat is being filled", async () => {
  const t = await hosted();
  const one = turnRecords({ threadId: IDS.plain, turnId: "t1", at: AT, ordinal: 1, user: "First old question", answer: "First old answer" });
  const two = turnRecords({ threadId: IDS.plain, turnId: "t2", at: one.at + 10000, ordinal: one.ordinal, user: "Second old question", answer: "Second old answer" });
  t.rollout({ records: [...one.records, ...two.records] });
  const storage = new Proxy({}, { get: (_, method) => async (...args: any[]) => (t.db as any)[method](...args) }) as AsyncPersistence;
  const e = new Engine(storage, { codex: async () => {} }, { defaultCwd: t.project, history: () => ({ instruction: "Synthetic history", env: {}, revoke() {} }), imports: { root: join(t.root, "engine-imports"), homes: t.host.homes } });
  await e.init();
  cleanup.push(() => e.close());
  const importer = (e as any).importer;
  const append = importer.host.append;
  let ready!: () => void, release!: () => void;
  const reached = new Promise<void>((r) => (ready = r));
  const gate = new Promise<void>((r) => (release = r));
  let first = true;
  importer.host.append = async (events: Event[], conversation?: Conversation) => {
    const result = await append(events, conversation);
    if (first) {
      first = false;
      ready();
      await gate;
    }
    return result;
  };
  const importing = e.request({ method: "import.thread", ref: IDS.plain });
  await reached;
  let refusal = "";
  const chatId = [...e.conversations.values()][0]!.id;
  try {
    const chat = [...e.conversations.values()][0]!;
    expect(chat.imported?.state).toBe("importing");
    await e.request({ method: "run.start", conversationId: chat.id, text: "Continue now" }).catch((error: Error) => (refusal = error.message));
  } finally {
    release();
    await importing;
  }
  expect(refusal).toContain("si sta ancora importando");
  expect(t.db.turns(chatId).map((turn) => (turn.id.length === 64 ? "imported" : "live"))).toEqual(["imported", "imported"]);
  expect(t.db.usageAttribution().turns.filter((turn) => turn.conversationId === chatId).every((turn) => turn.copy)).toBe(true);
});

it("a batch the person stopped stays stopped across a restart, and so does its chat", async () => {
  const t = await hosted();
  const one = turnRecords({ threadId: IDS.plain, turnId: "t1", at: AT, ordinal: 1, user: "First", answer: "First" });
  const two = turnRecords({ threadId: IDS.plain, turnId: "t2", at: one.at + 10000, ordinal: one.ordinal, user: "Second", answer: "Second" });
  t.rollout({ records: [...one.records, ...two.records] });
  t.hook(() => {
    (t.importer as any).stopping = true; // stop's flag, between turns
  });
  await t.importer.startJob({ threads: [IDS.plain] });
  await (t.importer as any).running;
  expect(t.importer.status()!.state).toBe("stopped");
  expect([...t.chats.values()][0]!.imported!.state).toBe("importing");
  const restarted = new Importer(t.host, [t.source], join(t.root, "imports"));
  cleanup.push(() => restarted.close());
  let automaticImports = 0;
  restarted.importThread = async () => {
    automaticImports++;
    return { conversationId: "unused", outcome: "unchanged", turns: 1, items: 0, title: "unused" };
  };
  await restarted.start();
  (restarted as any).resumeTimer?._onTimeout();
  expect(automaticImports).toBe(0);
  expect(restarted.status()!.state).toBe("stopped");
});

it("a chat waiting for a folder joins the project whose folder is that folder through a link", async () => {
  const t = await hosted();
  const fixtureRollout = t.rollout();
  const alias = join(t.root, "not-yet-existing-alias");
  fixtureRollout.records[0].payload.cwd = alias;
  await writeFile(fixtureRollout.path, fixtureRollout.records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const imported = await t.importer.importThread("codex", IDS.plain);
  expect(t.chats.get(imported.conversationId)!.projectless).toBe(true);
  await symlink(t.project, alias);
  await t.importer.rehome(t.project);
  const chat = t.chats.get(imported.conversationId)!;
  expect(chat.projectless).toBeUndefined();
  expect(chat.cwd).toBe(t.project);
  expect(chat.imported!.folder).toBe(alias);
});

it("two imports of the same thread at once make one chat", async () => {
  const t = await hosted();
  t.rollout();
  const [one, two] = await Promise.all([t.importer.importThread("codex", IDS.plain), t.importer.importThread("codex", IDS.plain)]);
  expect(one.conversationId).toBe(two.conversationId);
  expect(t.chats.size).toBe(1);
  expect(t.db.turns(one.conversationId)).toHaveLength(1);
});

it("another account goes on from the history without calling the native fork", async () => {
  const t = await hosted();
  t.rollout();
  const result = await t.importer.importThread("codex", IDS.plain);
  let forks = 0;
  t.host.nativeFork = async () => {
    forks++;
    return "unused";
  };
  const continued = await t.importer.continueNatively({ ...t.chats.get(result.conversationId)!, providerInstanceId: "codex:other" });
  expect(continued.session).toBeNull();
  expect(continued.notice).toContain("account di Codex diverso");
  expect(continued.instruction).toContain("history CLI");
  expect(forks).toBe(0);
});

it("a turn without images committed before its acknowledgement replays safely", async () => {
  const t = await hosted();
  t.rollout();
  let first = true;
  t.hook(() => {
    if (first) {
      first = false;
      throw new Error("restart after COMMIT");
    }
  });
  await expect(t.importer.importThread("codex", IDS.plain)).rejects.toMatchObject({ detail: expect.stringContaining("restart after COMMIT") });
  t.hook();
  await expect(t.importer.importThread("codex", IDS.plain)).resolves.toMatchObject({ turns: 1 });
});

it("a rollout that is not really zstd is refused without leaving a chat", async () => {
  const t = await hosted();
  const fixtureRollout = t.rollout();
  await rm(fixtureRollout.path);
  await writeFile(fixtureRollout.path + ".zst", "this is not compressed data");
  await expect(t.importer.importThread("codex", IDS.plain)).rejects.toThrow();
  expect(t.chats.size).toBe(0);
});

it("the same thread id in two homes is two threads, each imported into a chat of its own", async () => {
  const t = await hosted();
  t.rollout();
  const second = join(t.root, "second-home");
  await mkdir(second);
  writeRollout(second, { threadId: IDS.plain, at: AT, records: [{ timestamp: new Date(AT).toISOString(), ordinal: 0, type: "session_meta", payload: { id: IDS.plain, cwd: t.project } }, ...turnRecords({ threadId: IDS.plain, turnId: "t1", at: AT, ordinal: 1, user: "Other home", answer: "Ok" }).records] });
  t.host.homes = () => [{ path: t.home, label: "Synthetic", instanceId: "codex:default" }, { path: second, label: "Second", instanceId: "codex:second" }];
  await t.source.list(true);
  const a = await t.importer.importThread("codex", IDS.plain, undefined, undefined, t.home);
  const b = await t.importer.importThread("codex", IDS.plain, undefined, undefined, second);
  expect(a.conversationId).not.toBe(b.conversationId);
  expect(t.chats.get(b.conversationId)!.imported!.home).toBe(second);
});

/* ------------------------------------------- after the fixes (first review, again) */

const recAt = (type: string, payload: any, at = AT) => ({ timestamp: new Date(at).toISOString(), type, payload });
const itemOf = (value: any, at = AT + 5000, turn = "t1") => recAt("event_msg", { type: "item_completed", turn_id: turn, item: value }, at);
const answerOf = (id: string, text: string, at = AT + 5000) => itemOf({ type: "AgentMessage", id, content: [{ type: "Text", text }], phase: "commentary" }, at);
const questionOf = (id: string, text: string, at = AT + 1000) => itemOf({ type: "UserMessage", id, content: [{ type: "text", text }] }, at);
const modernTurn = (extra: any = {}) => turnRecords({ threadId: ID, turnId: "t1", at: AT, ordinal: 1, user: "Question", answer: "Answer", ...extra }).records;
const longAnswers = () => Array.from({ length: 1600 }, (_, i) => answerOf(`long-${i}`, "A".repeat(1800)));
async function fixtureC() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-import-review-c-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home"),
    project = join(root, "project");
  await mkdir(home);
  await mkdir(project);
  const meta = (id = ID) => recAt("session_meta", { id, cwd: project, timestamp: new Date(AT).toISOString(), source: "cli", originator: "codex_cli_rs" });
  const write = (records: any[], id = ID, extra: any = {}) => writeRollout(home, { threadId: id, at: AT, records: [meta(id), ...records], ...extra });
  return { root, home, project, meta, write };
}
async function engineC(f: Awaited<ReturnType<typeof fixtureC>>, loseAck = false, suffix = "") {
  const db = new Database(":memory:");
  const media = new AttachmentStore(join(f.root, "attachments" + suffix));
  const storage = new Proxy({}, {
    get: (_, method) => async (...args: any[]) => {
      const result = (db as any)[method](...args);
      if (loseAck && method === "append" && args[0].some((e: any) => e.type === "turn.started")) {
        loseAck = false;
        throw new Error("synthetic loss of commit acknowledgement");
      }
      return result;
    },
  }) as AsyncPersistence;
  const e = new Engine(storage, { codex: async () => {} }, {
    defaultCwd: f.project,
    media,
    history: () => ({ instruction: "synthetic history", env: {}, revoke() {} }),
    imports: { root: join(f.root, "imports" + suffix), homes: () => [{ path: f.home, label: "synthetic", instanceId: "codex:default" }] },
  });
  await e.init();
  cleanup.push(async () => {
    await e.close();
    await media.drain();
    db.close();
  });
  const rpc = (cmd: any) => e.request(cmd) as Promise<any>;
  const load = () => rpc({ method: "import.thread", ref: ID });
  const rows = async (id: string) => (await rpc({ method: "timeline.page", conversationId: id, scope: "root", limit: 100 })).items as any[];
  return { e, db, media, rpc, load, rows };
}
const appendRecords = (path: string, records: any[]) => appendFile(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n");

it("a turn with images whose acknowledgement was lost ends ready, with its one image", async () => {
  const f = await fixtureC();
  f.write(modernTurn({ mcp: true }));
  const t = await engineC(f, true);
  await expect(t.load()).rejects.toMatchObject({ detail: expect.stringContaining("synthetic loss") });
  expect([...t.e.conversations.values()][0]!.imported?.lastTurn).toBe("t1");
  await expect(t.load()).resolves.toMatchObject({ state: "ready", turns: 1 });
  expect(await readdir(t.media.root)).toHaveLength(1);
});

it("a large turn cut after its first chunk survives the database's recovery and is finished", async () => {
  const f = await fixtureC();
  const records = modernTurn();
  records.splice(3, 0, ...longAnswers());
  f.write(records);
  const t = await engineC(f, true);
  await expect(t.load()).rejects.toMatchObject({ detail: expect.stringContaining("synthetic loss") });
  const chat = [...t.e.conversations.values()][0]!;
  t.db.recover();
  expect(t.db.turns(chat.id)[0]!.status).toBe("running");
  await expect(t.load()).resolves.toMatchObject({ state: "ready", turns: 1 });
  expect(t.db.turns(chat.id)[0]!.status).toBe("completed");
});

it("an older rollout's plan does not hide the answers and the tools around it", async () => {
  const f = await fixtureC();
  f.write([
    recAt("event_msg", { type: "user_message", message: "Legacy question", images: [] }),
    recAt("event_msg", { type: "agent_message", message: "Before plan" }),
    recAt("event_msg", { type: "item_completed", thread_id: ID, turn_id: "legacy-native-turn", item: { type: "Plan", id: "plan", text: "Plan text" } }),
    recAt("response_item", { type: "function_call", name: "shell_command", call_id: "shell", arguments: '{"command":"pwd"}' }),
    recAt("response_item", { type: "function_call_output", call_id: "shell", output: "synthetic result" }),
    recAt("event_msg", { type: "agent_message", message: "After plan" }),
  ]);
  const turns: any[] = [];
  for await (const turn of threadTurns(await scanRollouts(f.home), ID, { now: Infinity, children: true, cut: { chars: 0 } })) turns.push(turn);
  const items = turns.flatMap((x) => x.frames.map((fr: any) => fr.message.params.item));
  expect(turns).toHaveLength(1);
  expect(items.filter((i) => i.type === "agentMessage").map((i) => i.text)).toEqual(["Before plan", "After plan"]);
  expect(items.some((i) => i.type === "commandExecution")).toBe(true);
  expect(items.some((i) => i.type === "plan")).toBe(true);
});

it("a half-written turn that gained a steer while Cadrega was stopped is finished, the steer in its place", async () => {
  const f = await fixtureC();
  const path = f.write([recAt("event_msg", { type: "task_started", turn_id: "t1" }), questionOf("u", "Question"), ...longAnswers()]);
  await utimes(path, new Date(AT), new Date(AT));
  const t = await engineC(f, true);
  await expect(t.load()).rejects.toMatchObject({ detail: expect.stringContaining("synthetic loss") });
  const chat = [...t.e.conversations.values()][0]!;
  expect(chat.imported?.partial).toBeDefined();
  t.db.recover();
  await appendRecords(path, [questionOf("steer", "New steer", AT + 20_000), answerOf("final", "Final answer", AT + 21_000), recAt("event_msg", { type: "task_complete", turn_id: "t1" }, AT + 22_000)]);
  await t.rpc({ method: "import.list", refresh: true });
  await expect(t.load()).resolves.toMatchObject({ state: "ready", turns: 1 });
  expect(t.db.turns(chat.id).map((x) => x.status)).toEqual(["completed"]);
  // The rows as the journal projects them (a journal read stops at 1,000 events).
  const texts = ((t.db as any).db.prepare("SELECT kind, text FROM items WHERE conversation_id=? ORDER BY ord").all(chat.id) as { kind: string; text: string }[]);
  expect(texts.filter((r) => r.kind === "user").map((r) => r.text)).toEqual(["Question", "New steer"]);
  expect(texts.filter((r) => r.text === "Final answer")).toHaveLength(1);
  expect(texts.filter((r) => r.kind === "assistant")).toHaveLength(1601);
});

it("a turn of the chat's own after a failed import keeps the chat released, and the import does not come back", async () => {
  const f = await fixtureC();
  const records = modernTurn();
  records.splice(3, 0, ...longAnswers());
  f.write(records);
  const t = await engineC(f, true);
  await expect(t.load()).rejects.toMatchObject({ detail: expect.stringContaining("synthetic loss") });
  const id = [...t.e.conversations.values()][0]!.id;
  await t.rpc({ method: "run.start", conversationId: id, text: "Continue with what arrived" });
  await (t.e as any).runs.get(id)?.done;
  expect(t.e.conversations.get(id)!.imported).toMatchObject({ state: "ready" });
  expect(t.e.conversations.get(id)!.imported!.partial).toBeUndefined();
  expect(t.e.conversations.get(id)!.imported?.missing).toContain("L'importazione si era fermata");
  const before = t.db.turns(id).map((turn) => turn.id);
  await expect(t.load()).resolves.toMatchObject({ outcome: "unchanged" });
  expect(t.db.turns(id).map((turn) => turn.id)).toEqual(before);
});

it("a sessions folder that is a link out of the home is not read", async () => {
  const f = await fixtureC();
  const external = join(f.root, "private-outside");
  await mkdir(external);
  writeRollout(external, { threadId: ID, at: AT, records: [f.meta(), ...modernTurn()] });
  await symlink(join(external, "sessions"), join(f.home, "sessions"));
  expect((await scanRollouts(f.home)).has(ID)).toBe(false);
});

it("an image half kept by a crash (bytes without metadata) is made again whole", async () => {
  const f = await fixtureC();
  const records = modernTurn();
  records[2].payload.item.content.push({ type: "image", image_url: "data:image/png;base64," + PNG });
  f.write(records);
  const t = await engineC(f);
  // The id the image takes: the record that carried it (the person's message, ordinal 3) and its place there.
  const id = derivedUuid("import-media", "codex", chatKey(f.home, ID), `${ID}:item:t1-u`, "0");
  const content = join(t.media.root, id, "content");
  await mkdir(content, { recursive: true });
  await writeFile(join(content, "immagine-2.png"), Buffer.from(PNG, "base64"));
  const imported = await t.load();
  expect(imported.state).toBe("ready");
  await t.load();
  expect((await t.rows(imported.conversationId)).find((row) => row.kind === "user")?.attachments ?? []).toHaveLength(1);
  expect(await readdir(t.media.root)).toContain(id);
  expect(await readdir(join(t.media.root, id))).toContain(".metadata.json");
});

it("an open parent gets its child's completion and its own end, nothing twice", async () => {
  const f = await fixtureC();
  const path = f.write([
    recAt("event_msg", { type: "task_started", turn_id: "t1" }),
    questionOf("u", "Question"),
    itemOf({ type: "SubAgentActivity", id: "spawn", kind: "started", agent_thread_id: CHILD, agent_path: "/root/helper" }, AT + 2000),
    answerOf("parent", "Parent partial", AT + 10_000),
  ]);
  const child = f.write([
    recAt("event_msg", { type: "task_started", turn_id: "child-turn" }, AT + 3000),
    itemOf({ type: "AgentMessage", id: "ca", content: [{ type: "Text", text: "Child partial" }] }, AT + 4000, "child-turn"),
  ], CHILD);
  await utimes(path, new Date(AT), new Date(AT));
  await utimes(child, new Date(AT), new Date(AT));
  const t = await engineC(f);
  const first = await t.load();
  await appendRecords(child, [itemOf({ type: "AgentMessage", id: "cb", content: [{ type: "Text", text: "Child final" }] }, AT + 8000, "child-turn"), recAt("event_msg", { type: "task_complete", turn_id: "child-turn" }, AT + 9000)]);
  await appendRecords(path, [recAt("event_msg", { type: "task_complete", turn_id: "t1" }, AT + 20_000)]);
  await t.rpc({ method: "import.list", refresh: true });
  await t.load();
  await t.load();
  const journal = JSON.stringify(t.db.journal(first.conversationId, 0, 10000));
  expect(journal.includes("Child final")).toBe(true);
  expect(journal.split('"text":"Child partial"').length - 1).toBe(1);
  expect((await t.rows(first.conversationId)).filter((r) => r.kind === "assistant").map((r) => r.text)).toEqual(["Parent partial"]);
  expect(t.e.conversations.get(first.conversationId)!.imported).toMatchObject({ lastTurn: "t1", turns: 1, state: "ready" });
});

it("a home reached through an alias is still read", async () => {
  const f = await fixtureC();
  f.write(modernTurn());
  const alias = join(f.root, "home-alias");
  await symlink(f.home, alias);
  expect((await scanRollouts(alias)).has(ID)).toBe(true);
});

it("in a modern plan-mode turn the plan stands for the answer, which is not imported twice", async () => {
  // Found on the owner's threads: Codex's plan mode keeps the plan as an item and the raw
  // answer only as a response item. A turn its own task_started opened is modern, plan and all.
  const f = await fixtureC();
  f.write([
    recAt("event_msg", { type: "task_started", turn_id: "t1" }),
    questionOf("u", "Plan this"),
    itemOf({ type: "Plan", id: "plan", text: "1. Read\n2. Write" }, AT + 3000),
    recAt("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "<proposed_plan>1. Read\n2. Write</proposed_plan>" }] }, AT + 3000),
    recAt("event_msg", { type: "task_complete", turn_id: "t1" }, AT + 4000),
  ]);
  const turns: any[] = [];
  for await (const turn of threadTurns(await scanRollouts(f.home), ID, { now: Infinity, children: true, cut: { chars: 0 } })) turns.push(turn);
  expect(turns[0].frames.map((fr: any) => fr.message.params.item.type)).toEqual(["plan"]);
});

/* ---------------------------------------------------- third read (first review) */

const parentWithChild = () => {
  const first = turnRecords({ threadId: ID, turnId: "t1", at: AT, ordinal: 1, user: "Question", answer: "Answer" });
  const second = turnRecords({ threadId: ID, turnId: "t2", at: AT + 60_000, ordinal: first.ordinal, user: "Delegate", answer: "Parent done", sub: CHILD });
  return { first, second };
};
async function turnsOfC(home: string) {
  const out = [];
  for await (const t of threadTurns(await scanRollouts(home), ID, { now: Infinity, children: true, cut: { chars: 0 } })) out.push(t);
  return out;
}

it("a released chat has no checkpoint left, and a later import finds it unchanged", async () => {
  const f = await fixtureC();
  const records = modernTurn();
  records.splice(3, 0, ...longAnswers());
  f.write(records);
  const t = await engineC(f, true);
  await expect(t.load()).rejects.toMatchObject({ detail: expect.stringContaining("synthetic loss") });
  const id = [...t.e.conversations.values()][0]!.id;
  await t.rpc({ method: "run.start", conversationId: id, text: "Continue" });
  await (t.e as any).runs.get(id)?.done;
  const imp = t.e.conversations.get(id)!.imported!;
  expect(imp.state).toBe("ready");
  expect(imp.partial).toBeUndefined();
  expect(imp.missing).toContain("L'importazione si era fermata");
  const before = t.db.turns(id).map((turn) => turn.id);
  expect(await t.load()).toMatchObject({ outcome: "unchanged" });
  expect(t.db.turns(id).map((turn) => turn.id)).toEqual(before);
});

it("a child whose history_base points into its parent is read without the parent's records: a first import of a thread at rest works", async () => {
  const f = await fixtureC();
  const { first, second } = parentWithChild();
  f.write([...first.records, ...second.records]);
  const childMeta = f.meta(CHILD);
  Object.assign(childMeta.payload, { history_base: { thread_id: ID, end_ordinal_exclusive: first.ordinal }, forked_from_id: ID });
  writeRollout(f.home, { threadId: CHILD, at: AT + 65_000, records: [childMeta, ...turnRecords({ threadId: CHILD, turnId: "ct", at: AT + 65_000, ordinal: 1, user: "Do delegated work", answer: "Child done" }).records] });
  const t = await engineC(f);
  const result = await t.load();
  expect(result).toMatchObject({ state: "ready", turns: 2 });
  const lane = (await t.rows(result.conversationId)).find((row) => row.activity?.kind === "agent");
  const rows = (await t.rpc({ method: "timeline.page", conversationId: result.conversationId, scope: lane.activity.agentId ?? lane.id, limit: 100 })).items;
  expect(rows.filter((r: any) => r.kind === "assistant").map((r: any) => r.text)).toEqual(["Child done"]);
});

it("a child's copied context below subagent_history_start_ordinal is not shown as its own work", async () => {
  const f = await fixtureC();
  const { first, second } = parentWithChild();
  f.write([...first.records, ...second.records]);
  const childMeta = { ...f.meta(CHILD), ordinal: 0 };
  Object.assign(childMeta.payload, { source: { subagent: { thread_spawn: { parent_thread_id: ID, depth: 1 } } }, thread_source: "subagent", subagent_history_start_ordinal: first.ordinal, forked_from_id: ID });
  writeRollout(f.home, { threadId: CHILD, at: AT + 65_000, records: [childMeta, ...first.records, ...turnRecords({ threadId: CHILD, turnId: "ct", at: AT + 65_000, ordinal: first.ordinal, user: "Do delegated work", answer: "Child done" }).records] });
  const t = await engineC(f);
  const result = await t.load();
  const lane = (await t.rows(result.conversationId)).find((row) => row.activity?.kind === "agent");
  const rows = (await t.rpc({ method: "timeline.page", conversationId: result.conversationId, scope: lane.activity.agentId ?? lane.id, limit: 100 })).items;
  expect(rows.filter((r: any) => r.kind === "assistant").map((r: any) => r.text)).toEqual(["Child done"]);
});

it.each(["insert-context", "add-ordinals"])("a file Codex rewrites (%s) keeps its rows once: records are known by their content", async (rewrite) => {
  const f = await fixtureC();
  const records = [recAt("event_msg", { type: "task_started", turn_id: "t1" }), questionOf("u", "Question"), answerOf("a", "A"), answerOf("b", "B")];
  const path = f.write(records);
  await utimes(path, new Date(AT), new Date(AT));
  const t = await engineC(f);
  const result = await t.load();
  const rewritten =
    rewrite === "insert-context"
      ? [f.meta(), records[0], recAt("turn_context", { turn_id: "t1", cwd: f.project }), ...records.slice(1), answerOf("c", "C"), recAt("event_msg", { type: "task_complete", turn_id: "t1" })]
      : [f.meta(), ...records, answerOf("c", "C"), recAt("event_msg", { type: "task_complete", turn_id: "t1" })].map((r, ordinal) => ({ ...r, ordinal }));
  await writeFile(path, rewritten.map((r) => JSON.stringify(r)).join("\n") + "\n");
  await t.rpc({ method: "import.list", refresh: true });
  await t.load();
  await t.load();
  expect((await t.rows(result.conversationId)).filter((r) => r.kind === "assistant").map((r) => r.text)).toEqual(["A", "B", "C"]);
});

it("a thread Codex changed so that written records are gone: the chat says so, and importing it again from scratch replaces it", async () => {
  const f = await fixtureC();
  const records = [recAt("event_msg", { type: "task_started", turn_id: "t1" }), questionOf("u", "Question"), answerOf("a", "A"), answerOf("b", "B")];
  const path = f.write(records);
  await utimes(path, new Date(AT), new Date(AT));
  const t = await engineC(f);
  const first = await t.load();
  // B is no longer there: a rewrite that cannot be reconciled by content.
  await writeFile(path, [f.meta(), records[0], records[1], records[2], answerOf("c", "C"), recAt("event_msg", { type: "task_complete", turn_id: "t1" })].map((r) => JSON.stringify(r)).join("\n") + "\n");
  await t.rpc({ method: "import.list", refresh: true });
  const again = await t.load();
  expect(again.note).toContain("da capo");
  expect(t.e.conversations.get(first.conversationId)!.imported).toMatchObject({ changed: true });
  expect((await t.rows(first.conversationId)).filter((r) => r.kind === "assistant").map((r) => r.text)).toEqual(["A", "B"]);
  const fresh = await t.rpc({ method: "import.thread", ref: ID, fresh: true });
  expect(fresh.conversationId).not.toBe(first.conversationId);
  expect((await t.rows(fresh.conversationId)).filter((r) => r.kind === "assistant").map((r) => r.text)).toEqual(["A", "C"]);
  expect(t.e.conversations.get(first.conversationId)!.imported!.replacedBy).toBe(fresh.conversationId);
  const list = await t.rpc({ method: "import.list", search: ID });
  expect(list.threads[0].conversationId).toBe(fresh.conversationId);
});

it("a crash inside a child's work ends with the same activations as an uninterrupted import", async () => {
  const f = await fixtureC();
  f.write([recAt("event_msg", { type: "task_started", turn_id: "t1" }), questionOf("u", "Question"), itemOf({ type: "SubAgentActivity", id: "spawn", kind: "started", agent_thread_id: CHILD, agent_path: "/root/helper" }, AT + 2000), answerOf("parent", "Parent done", AT + 20_000), recAt("event_msg", { type: "task_complete", turn_id: "t1" }, AT + 21_000)]);
  f.write([recAt("event_msg", { type: "task_started", turn_id: "ct" }, AT + 3000), ...Array.from({ length: 1600 }, (_, i) => itemOf({ type: "AgentMessage", id: `c-${i}`, content: [{ type: "Text", text: "C".repeat(1800) }], phase: "commentary" }, AT + 4000, "ct")), recAt("event_msg", { type: "task_complete", turn_id: "ct" }, AT + 10_000)], CHILD);
  const full = await engineC(f, false, "-full");
  const result = await full.load();
  const resumed = await engineC(f, true, "-resumed");
  await expect(resumed.load()).rejects.toMatchObject({ detail: expect.stringContaining("synthetic loss") });
  resumed.db.recover();
  const end = await resumed.load();
  const shape = (db: Database, id: string) => db.executions(id).map((e: any) => ({ status: e.status, activations: e.activations.map((a: any) => ({ status: a.status, resolution: a.resolution })) }));
  expect(shape(resumed.db, end.conversationId)).toEqual(shape(full.db, result.conversationId));
  resumed.db.recover();
  expect((await resumed.rows(end.conversationId)).filter((r) => r.status === "running")).toHaveLength(0);
});

it("keepAs repairs the image under the id its record gives it", async () => {
  const f = await fixtureC();
  const records = modernTurn();
  records[2].payload.item.content.push({ type: "image", image_url: "data:image/png;base64," + PNG });
  f.write(records);
  const t = await engineC(f);
  const id = derivedUuid("import-media", "codex", chatKey(f.home, ID), `${ID}:item:t1-u`, "0");
  const content = join(t.media.root, id, "content");
  await mkdir(content, { recursive: true });
  await writeFile(join(content, "immagine-2.png"), Buffer.from(PNG, "base64"));
  const result = await t.load();
  const row = (await t.rows(result.conversationId)).find((r) => r.kind === "user");
  expect(row.attachments).toHaveLength(1);
  expect(row.attachments[0].id).toBe(id);
  expect(await readdir(t.media.root)).toEqual([id]);
});

it("a turn a person's message opened, with modern items, keeps its modern answer once", async () => {
  const f = await fixtureC();
  f.write([
    recAt("event_msg", { type: "user_message", message: "Question" }),
    questionOf("u", "Question"),
    recAt("event_msg", { type: "agent_message", message: "Answer" }),
    answerOf("a", "Answer"),
    recAt("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Answer" }] }),
  ]);
  const got = await turnsOfC(f.home);
  expect(got).toHaveLength(1);
  expect(got[0]!.messages.map((m) => m.text)).toEqual(["Question"]);
  expect(got[0]!.frames.map((fr) => fr.message.params.item.text)).toEqual(["Answer"]);
});

it("plan mode imports the plan once, without its raw copy", async () => {
  const f = await fixtureC();
  f.write([recAt("event_msg", { type: "task_started", turn_id: "t1" }), questionOf("u", "Question"), itemOf({ type: "Plan", id: "p", text: "1. Inspect\n2. Implement" }), recAt("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "<proposed_plan>1. Inspect\n2. Implement</proposed_plan>" }] }), recAt("event_msg", { type: "task_complete", turn_id: "t1" })]);
  const got = await turnsOfC(f.home);
  expect(got[0]!.frames.map((fr) => fr.message.params.item)).toMatchObject([{ type: "plan", text: "1. Inspect\n2. Implement" }]);
});

it("an older plan with no agent_message: its raw copy is taken out of the answer, and only it", async () => {
  const f = await fixtureC();
  f.write([
    recAt("event_msg", { type: "user_message", message: "Plan this" }),
    recAt("event_msg", { type: "item_completed", thread_id: ID, turn_id: "native-old", item: { type: "Plan", id: "p", text: "1. Inspect\n2. Implement" } }, AT + 5000),
    recAt("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "<proposed_plan>1. Inspect\n2. Implement</proposed_plan>" }] }, AT + 6000),
    recAt("event_msg", { type: "user_message", message: "And again" }, AT + 10_000),
    recAt("event_msg", { type: "item_completed", thread_id: ID, turn_id: "native-old-2", item: { type: "Plan", id: "p2", text: "1. Test" } }, AT + 11_000),
    recAt("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Here it is.\n<proposed_plan>\n1. Test\n</proposed_plan>\nTell me if it works." }] }, AT + 12_000),
  ]);
  const got = await turnsOfC(f.home);
  expect(got[0]!.frames.map((fr) => fr.message.params.item)).toMatchObject([{ type: "plan", text: "1. Inspect\n2. Implement" }]);
  expect(got[1]!.frames.map((fr) => fr.message.params.item.text)).toEqual(["1. Test", "Here it is.\n\nTell me if it works."]);
});

it("inflating a compressed rollout keeps every record's key", async () => {
  const f = await fixtureC();
  const path = f.write([recAt("event_msg", { type: "task_started", turn_id: "t1" }), questionOf("u", "Question"), answerOf("a", "A")], ID, { zst: true });
  const keys = async () => {
    const out: string[] = [];
    for await (const r of threadRecords(await scanRollouts(f.home), ID)) out.push(r.key);
    return out;
  };
  const before = await keys();
  await writeFile(path.slice(0, -4), zstdDecompressSync(await readFile(path)));
  await rm(path);
  expect(await keys()).toEqual(before);
});

it("the checkpoint of twenty thousand records is 420 KB (each key with its content's fingerprint), and goes when the turn ends", async () => {
  const f = await fixtureC();
  const path = f.write([recAt("event_msg", { type: "task_started", turn_id: "t1" }), questionOf("u", "Question"), ...Array.from({ length: 20_000 }, (_, i) => answerOf(`a${i}`, `Answer ${i}`))]);
  await utimes(path, new Date(AT), new Date(AT));
  const t = await engineC(f);
  const result = await t.load();
  const done = t.e.conversations.get(result.conversationId)!.imported!.partial!.done;
  expect(done).toHaveLength(20_001);
  expect(done.every((key) => key.length === 18)).toBe(true);
  expect(JSON.stringify(done).length).toBe(420_022);
  await appendRecords(path, [recAt("event_msg", { type: "task_complete", turn_id: "t1" })]);
  await t.rpc({ method: "import.list", refresh: true });
  await t.load();
  expect(t.e.conversations.get(result.conversationId)!.imported!.partial).toBeUndefined();
}, 30_000);

it("three imports of a turn still at work keep every text once, in three parts of one source turn", async () => {
  const f = await fixtureC();
  const path = f.write([recAt("event_msg", { type: "task_started", turn_id: "t1" }), questionOf("u", "Question"), answerOf("a", "A")]);
  await utimes(path, new Date(AT), new Date(AT));
  const t = await engineC(f);
  const result = await t.load();
  await appendRecords(path, [answerOf("b", "B", AT + 6000)]);
  await utimes(path, new Date(AT), new Date(AT));
  await t.rpc({ method: "import.list", refresh: true });
  await t.load();
  await appendRecords(path, [answerOf("c", "C", AT + 7000), recAt("event_msg", { type: "task_complete", turn_id: "t1" }, AT + 8000)]);
  await t.rpc({ method: "import.list", refresh: true });
  await t.load();
  const whole = await engineC(f, false, "-whole");
  const all = await whole.load();
  const text = async (host: typeof t, id: string) => (await host.rows(id)).filter((r) => ["user", "assistant"].includes(r.kind)).map((r) => [r.kind, r.text]);
  expect(await text(t, result.conversationId)).toEqual(await text(whole, all.conversationId));
  expect(t.db.turns(result.conversationId).map((turn) => turn.status)).toEqual(["interrupted", "interrupted", "completed"]);
  expect(whole.db.turns(all.conversationId)).toHaveLength(1);
  expect(t.e.conversations.get(result.conversationId)!.imported!.turns).toBe(1);
});

/* ------------------------------------------------ fourth read (first review): E0–E10 */

const answerE = (id: string, text: string, at = AT + 5000, turn = "t1") => itemOf({ type: "AgentMessage", id, content: [{ type: "Text", text }], phase: "commentary" }, at, turn);
const modernE = (extra: any = {}) => turnRecords({ threadId: ID, turnId: "t1", at: AT, ordinal: 1, user: "Question", answer: "Answer", ...extra });
async function engineE(
  f: Awaited<ReturnType<typeof fixtureC>>,
  options: { loseAck?: boolean; before?: (method: string, args: any[]) => Promise<void>; after?: (method: string, args: any[], db: Database) => void; provider?: () => Promise<void>; homes?: string[] } = {},
) {
  const db = new Database(":memory:");
  const media = new AttachmentStore(join(f.root, "attachments"));
  let loseAck = !!options.loseAck;
  const storage = new Proxy({}, {
    get: (_, method) => async (...args: any[]) => {
      await options.before?.(String(method), args);
      const result = (db as any)[method](...args);
      options.after?.(String(method), args, db);
      if (loseAck && method === "append" && args[0].some((e: any) => e.type === "turn.started")) {
        loseAck = false;
        throw new Error("synthetic loss of commit acknowledgement");
      }
      return result;
    },
  }) as AsyncPersistence;
  const e = new Engine(storage, { codex: options.provider ?? (async () => {}) }, {
    defaultCwd: f.project,
    media,
    history: () => ({ instruction: "synthetic history", env: {}, revoke() {} }),
    imports: { root: join(f.root, "imports"), homes: () => (options.homes ?? [f.home]).map((path) => ({ path, label: "synthetic", instanceId: "codex:default" })) },
  });
  await e.init();
  cleanup.push(async () => {
    await e.close();
    await media.drain();
    db.close();
  });
  const rpc = (cmd: any) => e.request(cmd) as Promise<any>;
  const load = () => rpc({ method: "import.thread", ref: ID });
  const rows = async (id: string) => (await rpc({ method: "timeline.page", conversationId: id, scope: "root", limit: 100 })).items as any[];
  return { e, db, media, rpc, load, rows };
}
const rewrite = (path: string, records: any[]) => writeFile(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n");

it("E0 an image directory lacking metadata is repaired under the id its record gives it", async () => {
  const f = await fixtureC();
  const records = modernE().records;
  records[2].payload.item.content.push({ type: "image", image_url: "data:image/png;base64," + PNG });
  f.write(records);
  const t = await engineE(f);
  const id = derivedUuid("import-media", "codex", chatKey(f.home, ID), `${ID}:item:t1-u`, "0");
  const content = join(t.media.root, id, "content");
  await mkdir(content, { recursive: true });
  await writeFile(join(content, "immagine-2.png"), Buffer.from(PNG, "base64"));
  const result = await t.load();
  const row = (await t.rows(result.conversationId)).find((r) => r.kind === "user");
  expect(row.attachments).toHaveLength(1);
  expect(row.attachments[0].id).toBe(id);
  expect(await readdir(t.media.root)).toEqual([id]);
});

it("E1 identical legacy messages, summaries and calls without ids keep distinct identities on a first import", async () => {
  const f = await fixtureC();
  const path = f.write([
    recAt("event_msg", { type: "user_message", message: "Again" }),
    ...[0, 1].flatMap((i) => [
      recAt("event_msg", { type: "agent_message", message: "Repeated deliberately" }, AT + i * 1000),
      recAt("response_item", { type: "reasoning", summary: [{ type: "summary_text", text: "Repeated thought" }] }, AT + i * 1000),
      recAt("response_item", { type: "function_call", name: "shell_command", arguments: '{"command":"pwd"}' }, AT + i * 1000),
    ]),
    recAt("event_msg", { type: "user_message", message: "Again" }, AT + 10_000),
    recAt("event_msg", { type: "agent_message", message: "Repeated deliberately" }, AT + 11_000),
  ]);
  await utimes(path, new Date(AT), new Date(AT));
  const keys = (await turnsOfC(f.home)).flatMap((turn) => [...turn.messages, ...turn.frames].map((r) => r.key));
  expect(new Set(keys).size).toBe(keys.length);
  const t = await engineE(f);
  const result = await t.load();
  const rows = await t.rows(result.conversationId);
  expect(rows.filter((r) => r.kind === "assistant").map((r) => r.text)).toEqual(Array(3).fill("Repeated deliberately"));
  expect(rows.filter((r) => r.kind === "user").map((r) => r.text)).toEqual(["Again", "Again"]);
  expect(rows.filter((r) => r.kind === "reasoning")).toHaveLength(2);
  expect(rows.filter((r) => r.activity?.kind === "command")).toHaveLength(2);
});

it("E2 an item imported already whose content changed under the same id: the thread changed, and the chat keeps what it had", async () => {
  const f = await fixtureC();
  const start = recAt("event_msg", { type: "task_started", turn_id: "t1" });
  const path = f.write([start, questionOf("u", "Question"), answerE("a", "Original")]);
  await utimes(path, new Date(AT), new Date(AT));
  const t = await engineE(f);
  const result = await t.load();
  await rewrite(path, [f.meta(), start, questionOf("u", "Question"), answerE("a", "Corrected"), answerE("b", "New answer"), recAt("event_msg", { type: "task_complete", turn_id: "t1" })]);
  await t.rpc({ method: "import.list", refresh: true });
  const again = await t.load();
  expect((await t.rows(result.conversationId)).filter((r) => r.kind === "assistant").map((r) => r.text)).toEqual(["Original"]);
  expect(t.e.conversations.get(result.conversationId)!.imported!.changed).toBe(true);
  expect(again.note).toContain("1 record già importato ha un contenuto diverso");
  // The same way out as for records that are gone: imported again from scratch, it is as it is now.
  const fresh = await t.rpc({ method: "import.thread", ref: ID, fresh: true });
  expect((await t.rows(fresh.conversationId)).filter((r) => r.kind === "assistant").map((r) => r.text)).toEqual(["Corrected", "New answer"]);
  expect(t.e.conversations.get(result.conversationId)!.imported!.replacedBy).toBe(fresh.conversationId);
});

it("E3 «da capo» is refused, with why, on a chat holding the person's own turns: nothing is replaced or archived", async () => {
  const f = await fixtureC();
  const start = recAt("event_msg", { type: "task_started", turn_id: "t1" });
  const path = f.write([start, questionOf("u", "Question"), answerE("a", "A"), answerE("b", "B")]);
  await utimes(path, new Date(AT), new Date(AT));
  const t = await engineE(f);
  const original = await t.load();
  await rewrite(path, [f.meta(), start, questionOf("u", "Question"), answerE("a", "A"), answerE("c", "C"), recAt("event_msg", { type: "task_complete", turn_id: "t1" })]);
  await t.rpc({ method: "import.list", refresh: true });
  await t.load();
  expect(t.e.conversations.get(original.conversationId)!.imported!.changed).toBe(true);
  await t.rpc({ method: "run.start", conversationId: original.conversationId, text: "My work after importing" });
  await (t.e as any).runs.get(original.conversationId)?.done;
  const archive: string[] = [];
  (t.e as any).importer.host.archive = async (id: string) => {
    archive.push(id);
  };
  const before = t.e.conversations.size;
  await expect(t.rpc({ method: "import.thread", ref: ID, fresh: true })).rejects.toThrow("andata avanti in Cadrega con turni tuoi");
  expect((await t.rows(original.conversationId)).some((r) => r.text === "My work after importing")).toBe(true);
  expect(archive).toEqual([]);
  expect(t.e.conversations.get(original.conversationId)!.imported!.replacedBy).toBeUndefined();
  expect(t.e.conversations.size).toBe(before);
});

it("E4 «da capo» refuses a chat at work", async () => {
  const f = await fixtureC();
  f.write(modernE().records);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const t = await engineE(f, { provider: () => gate });
  const old = await t.load();
  try {
    await t.rpc({ method: "run.start", conversationId: old.conversationId, text: "Own turn" });
    await expect(t.rpc({ method: "import.thread", ref: ID, fresh: true })).rejects.toThrow("sta lavorando");
  } finally {
    release();
    await (t.e as any).runs.get(old.conversationId)?.done;
  }
});

it("E5 a turn begun in the old chat while «da capo» was writing: the old chat is neither replaced nor archived", async () => {
  const f = await fixtureC();
  f.write(modernE().records);
  let releaseRun!: () => void;
  const runGate = new Promise<void>((r) => (releaseRun = r));
  const t = await engineE(f, { provider: () => runGate });
  const old = await t.load();
  const host = (t.e as any).importer.host;
  const save = host.save;
  let reached!: () => void, releaseSave!: () => void;
  const waiting = new Promise<void>((r) => (reached = r));
  const saveGate = new Promise<void>((r) => (releaseSave = r));
  host.save = async (chat: any) => {
    if (chat.imported?.generation === 1) {
      reached();
      await saveGate;
    }
    return save(chat);
  };
  const archived: { id: string; busy: boolean }[] = [];
  host.archive = async (id: string, value = true) => {
    if (value) archived.push({ id, busy: host.busy(id) });
  };
  const fresh = t.rpc({ method: "import.thread", ref: ID, fresh: true });
  try {
    await waiting;
    await t.rpc({ method: "run.start", conversationId: old.conversationId, text: "Own turn while import reads" });
    releaseSave();
    await expect(fresh).rejects.toThrow("sta lavorando");
    expect(archived.filter((a) => a.busy)).toEqual([]);
    expect(archived.map((a) => a.id)).not.toContain(old.conversationId);
    expect(t.e.conversations.get(old.conversationId)!.imported!.replacedBy).toBeUndefined();
    expect((await t.rpc({ method: "import.list", search: ID })).threads[0].conversationId).toBe(old.conversationId);
  } finally {
    releaseSave();
    releaseRun();
    await fresh.catch(() => {});
    await (t.e as any).runs.get(old.conversationId)?.done;
  }
});

it("E6 a new generation that fails replaces nothing, and stays out of the sidebar", async () => {
  const f = await fixtureC();
  f.write(modernE().records);
  let failing = false;
  const t = await engineE(f, {
    before: async (method, args) => {
      if (failing && method === "append" && args[0].some((e: any) => e.type === "turn.started")) throw new Error("synthetic disk failure before first new turn");
    },
  });
  const old = await t.load();
  const archived: string[] = [];
  (t.e as any).importer.host.archive = async (id: string, value = true) => {
    if (value) archived.push(id);
  };
  failing = true;
  await expect(t.rpc({ method: "import.thread", ref: ID, fresh: true })).rejects.toMatchObject({ detail: expect.stringContaining("synthetic disk failure") });
  expect(t.e.conversations.get(old.conversationId)!.imported!.replacedBy).toBeUndefined();
  const attempt = [...t.e.conversations.values()].find((c) => c.imported?.replaces === old.conversationId)!;
  expect(attempt.imported!.state).toBe("failed");
  expect(t.db.turns(attempt.id)).toHaveLength(0);
  expect(archived).toEqual([attempt.id]);
  expect((await t.rpc({ method: "import.list", search: ID })).threads[0].conversationId).toBe(old.conversationId);
  // Tried again, it takes ids of its own and the place of the old chat.
  failing = false;
  const fresh = await t.rpc({ method: "import.thread", ref: ID, fresh: true });
  expect(t.e.conversations.get(fresh.conversationId)!.imported!.generation).toBe(2);
  expect(t.e.conversations.get(old.conversationId)!.imported!.replacedBy).toBe(fresh.conversationId);
});

it("E7 simultaneous «da capo» requests serialize into distinct isolated generations", async () => {
  const f = await fixtureC();
  f.write(modernE().records);
  const t = await engineE(f);
  await t.load();
  // Which of the two takes the lock first is not promised (each reads the thread before asking for it): by generation.
  const both = await Promise.all([t.rpc({ method: "import.thread", ref: ID, fresh: true }), t.rpc({ method: "import.thread", ref: ID, fresh: true })]);
  const [one, two] = both.sort((a, b) => t.e.conversations.get(a.conversationId)!.imported!.generation! - t.e.conversations.get(b.conversationId)!.imported!.generation!);
  expect(one.conversationId).not.toBe(two.conversationId);
  expect(t.e.conversations.get(one.conversationId)!.imported).toMatchObject({ generation: 1, replacedBy: two.conversationId, state: "ready" });
  expect(t.e.conversations.get(two.conversationId)!.imported).toMatchObject({ generation: 2, state: "ready" });
  expect(t.db.turns(one.conversationId)[0]!.id).not.toBe(t.db.turns(two.conversationId)[0]!.id);
  expect(t.db.usageAttribution().turns.every((turn) => turn.copy && !turn.session)).toBe(true);
});

it("E8 a silent replay does not keep an image already committed again under another id", async () => {
  const f = await fixtureC();
  const records = modernE({ mcp: true }).records;
  const index = records.findIndex((r: any) => r.payload.item?.type === "McpToolCall");
  records.splice(index + 1, 0, ...longAnswers());
  f.write(records);
  const t = await engineE(f, { loseAck: true });
  await expect(t.load()).rejects.toMatchObject({ detail: expect.stringContaining("synthetic loss") });
  const before = await readdir(t.media.root);
  expect(before).toHaveLength(1);
  t.db.recover();
  await t.load();
  expect(await readdir(t.media.root)).toEqual(before);
});

it("E9 a parent and two identically named children keep distinct lanes across later turns", async () => {
  const OTHER = "cccccccc-cccc-7ccc-8ccc-cccccccccccc";
  const f = await fixtureC();
  const first = modernE();
  first.records.splice(3, 0,
    itemOf({ type: "SubAgentActivity", id: "s1", kind: "started", agent_thread_id: CHILD, agent_path: "/root/helper" }, AT + 2500),
    itemOf({ type: "SubAgentActivity", id: "s2", kind: "started", agent_thread_id: OTHER, agent_path: "/root/helper" }, AT + 2600));
  const second = turnRecords({ threadId: ID, turnId: "t2", at: AT + 60_000, ordinal: 100, user: "Continue", answer: "Parent second" });
  f.write([...first.records, ...second.records]);
  for (const [child, text] of [[CHILD, "First child's result"], [OTHER, "Other child's result"]] as const)
    f.write([recAt("event_msg", { type: "task_started", turn_id: "ct" }, AT + 30_000), answerE("t2-a", text, AT + 31_000, "ct"), recAt("event_msg", { type: "task_complete", turn_id: "ct" }, AT + 32_000)], child);
  const t = await engineE(f);
  const result = await t.load();
  const executions = t.db.executions(result.conversationId);
  expect(executions).toHaveLength(2);
  for (const [child, text] of [[CHILD, "First child's result"], [OTHER, "Other child's result"]] as const) {
    const lane = executions.find((e) => e.nativeThreadId === child)!;
    const rows = (await t.rpc({ method: "timeline.page", conversationId: result.conversationId, scope: lane.id, limit: 100 })).items;
    expect(rows.filter((r: any) => r.kind === "assistant").map((r: any) => r.text)).toEqual([text]);
    expect(lane.activations).toHaveLength(2);
  }
  expect(t.db.usageAttribution().turns.every((turn) => turn.copy && !turn.session)).toBe(true);
});

it("E10 a first import keeps the later work of an agent beyond the newest 200 executions", async () => {
  const f = await fixtureC();
  const records: any[] = [];
  // One child kept, and 200 short-lived ones opened and closed one by one in successive turns.
  for (let i = 0; i < 201; i++) {
    const tid = `t${i}`,
      at = AT + i * 60_000;
    const child = i === 0 ? CHILD : `cccccccc-cccc-7ccc-8ccc-${String(i).padStart(12, "0")}`;
    records.push(
      recAt("event_msg", { type: "task_started", turn_id: tid }, at),
      itemOf({ type: "UserMessage", id: `u${i}`, content: [{ type: "text", text: "Delegate" }] }, at + 1000, tid),
      itemOf({ type: "SubAgentActivity", id: `spawn-${i}`, kind: "started", agent_thread_id: child, agent_path: `/root/helper-${i}` }, at + 2000, tid),
    );
    if (i) records.push(itemOf({ type: "CollabAgentToolCall", id: `close-${i}`, tool: "closeAgent", status: "completed", receiver_thread_ids: [child] }, at + 4000, tid));
    records.push(recAt("event_msg", { type: "task_complete", turn_id: tid }, at + 5000));
  }
  const lastAt = AT + 201 * 60_000;
  const last = turnRecords({ threadId: ID, turnId: "last", at: lastAt, ordinal: 2000, user: "Collect", answer: "Parent last" });
  last.records.splice(3, 0, itemOf({ type: "CollabAgentToolCall", id: "followup", tool: "sendInput", status: "completed", receiver_thread_ids: [CHILD], prompt: "Follow up" }, lastAt + 3500, "last"));
  records.push(...last.records);
  f.write(records);
  f.write([
    recAt("event_msg", { type: "task_started", turn_id: "initial" }, AT + 3000), answerE("initial", "Initial acknowledgement", AT + 3500, "initial"), recAt("event_msg", { type: "task_complete", turn_id: "initial" }, AT + 4000),
    recAt("event_msg", { type: "task_started", turn_id: "ct" }, lastAt + 4000), answerE("late", "Important earlier agent result", lastAt + 5000, "ct"), recAt("event_msg", { type: "task_complete", turn_id: "ct" }, lastAt + 6000),
  ], CHILD);
  expect((await turnsOfC(f.home)).at(-1)!.frames.some((frame) => frame.message.params.threadId === CHILD)).toBe(true);
  const t = await engineE(f);
  const result = await t.load();
  const newest = t.db.executions(result.conversationId, undefined, 200);
  const all = [...newest, ...t.db.executions(result.conversationId, newest.at(-1)!.lastSeq, 200)];
  expect(all).toHaveLength(201);
  const lane = all.find((e) => e.nativeThreadId === CHILD)!;
  const rows = (await t.rpc({ method: "timeline.page", conversationId: result.conversationId, scope: lane.id, limit: 100 })).items;
  expect(rows.filter((r: any) => r.kind === "assistant").map((r: any) => r.text)).toEqual(["Initial acknowledgement", "Important earlier agent result"]);
}, 30_000);

/* ------------------------------------------------ fifth read (first review): F2, F5 */

it("F2 reordering only payload properties does not change the conversation's content", async () => {
  const f = await fixtureC();
  const records = modernE({ open: true }).records;
  const path = f.write(records);
  await utimes(path, new Date(AT), new Date(AT));
  const t = await engineE(f);
  const first = await t.load();
  const reordered = [f.meta(), ...records].map((r) => ({ ...r, payload: Object.fromEntries(Object.entries(r.payload).reverse()) }));
  await rewrite(path, reordered);
  await utimes(path, new Date(AT), new Date(AT));
  await t.rpc({ method: "import.list", refresh: true });
  await t.load();
  expect(t.e.conversations.get(first.conversationId)!.imported!.changed).toBeUndefined();
});

/** A «da capo» cut by a quit in the middle of a turn: its committed state, the turn left open, and an importer started again. */
async function interruptedAttempt(beforeRestart?: (t: Awaited<ReturnType<typeof engineE>>, old: string) => Promise<void>) {
  const f = await fixtureC();
  const records = modernE().records;
  records.splice(3, 0, ...longAnswers());
  f.write(records);
  let interrupt = false,
    atCrash: any;
  const t = await engineE(f, {
    after: (method, args, db) => {
      if (interrupt && method === "append" && args[0].some((e: any) => e.type === "conversation" && e.conversation.imported?.generation === 1 && e.conversation.imported.partial)) {
        interrupt = false;
        atCrash = structuredClone(db.list().find((c) => c.imported?.generation === 1));
        throw new Error("synthetic crash during pending generation");
      }
    },
  });
  const old = await t.load();
  interrupt = true;
  await expect(t.rpc({ method: "import.thread", ref: ID, fresh: true })).rejects.toMatchObject({ detail: expect.stringContaining("synthetic crash") });
  // The committed state as SIGKILL would leave it, before the catch could save it failed.
  t.db.append([{ type: "conversation", conversation: atCrash }]);
  t.e.conversations.set(atCrash.id, atCrash);
  t.db.recover();
  expect(t.db.turns(atCrash.id)[0]!.status).toBe("running");
  await beforeRestart?.(t, old.conversationId);
  const original = (t.e as any).importer;
  const restarted = new Importer(original.host, [...original.sources.values()], join(f.root, "imports"));
  vi.useFakeTimers();
  try {
    await restarted.start();
    await vi.advanceTimersByTimeAsync(10_000);
    await (restarted as any).lock;
  } finally {
    await restarted.close();
    vi.useRealTimers();
  }
  return { t, old: old.conversationId, attempt: atCrash.id as string };
}

it("F5 a «da capo» a quit cut goes on at start-up by its own id, and then takes the old chat's place", async () => {
  const { t, old, attempt } = await interruptedAttempt();
  expect(t.e.conversations.get(attempt)!.imported).toMatchObject({ state: "ready", turns: 1 });
  expect(t.db.turns(attempt).map((turn) => turn.status)).toEqual(["completed"]);
  expect(t.e.conversations.get(old)!.imported!.replacedBy).toBe(attempt);
  expect((await t.rpc({ method: "import.list", refresh: true })).threads[0].conversationId).toBe(attempt);
  const texts = async (id: string) => (await t.rows(id)).filter((r) => r.kind === "assistant").map((r) => r.text);
  expect(await texts(attempt)).toEqual(await texts(old));
  await expect(t.rpc({ method: "run.start", conversationId: attempt, text: "Continue the finished attempt" })).resolves.toBeTruthy();
}, 60_000);

it("F5 an attempt whose old chat the person went on with meanwhile ends whole, archived, and replaces nothing", async () => {
  const { t, old, attempt } = await interruptedAttempt(async (t, old) => {
    await t.rpc({ method: "run.start", conversationId: old, text: "My own work after the quit" });
    await (t.e as any).runs.get(old)?.done;
  });
  expect(t.e.conversations.get(attempt)!.imported).toMatchObject({ state: "ready", replaces: old });
  expect(t.db.turns(attempt).map((turn) => turn.status)).toEqual(["completed"]);
  expect(t.e.conversations.get(old)!.imported!.replacedBy).toBeUndefined();
  expect((await t.rpc({ method: "import.list", refresh: true })).threads[0].conversationId).toBe(old);
  // What remains is a chat like any other, archived: it can be restored and taken on.
  await expect(t.rpc({ method: "run.start", conversationId: attempt, text: "Taken on from the archive" })).resolves.toBeTruthy();
}, 60_000);

/* ------------------------------------------------- what a real core showed (the page's review) */

const OTHER_ID = "dddddddd-dddd-7ddd-8ddd-dddddddddddd";

it("G1 a chat whose thread changed is imported, not «to update»: out of the counts, the folders and «tutte», with a reason true for it", async () => {
  const f = await fixtureC();
  const start = recAt("event_msg", { type: "task_started", turn_id: "t1" });
  const path = f.write([start, questionOf("u", "Question"), answerE("a", "A"), answerE("b", "B")]);
  await utimes(path, new Date(AT), new Date(AT));
  const t = await engineE(f);
  const first = await t.load();
  await rewrite(path, [f.meta(), start, questionOf("u", "Question"), answerE("a", "A"), answerE("c", "C"), recAt("event_msg", { type: "task_complete", turn_id: "t1" }, AT + 9000)]);
  await t.rpc({ method: "import.list", refresh: true });
  await t.load();
  expect(t.e.conversations.get(first.conversationId)!.imported!.changed).toBe(true);
  const list = await t.rpc({ method: "import.list", refresh: true });
  expect(list.threads[0]).toMatchObject({ state: "imported", changed: true, fresh: true, conversationId: first.conversationId });
  expect(list.threads[0].reason).toContain("«Importa di nuovo da capo» ne fa una chat nuova");
  expect(list).toMatchObject({ counts: { behind: 0, imported: 1 }, importable: 0 });
  expect(list.folders[0].ready).toBe(0);
  expect((await t.rpc({ method: "import.plan", selection: { all: true } })).threads).toBe(0);
  // Named on purpose, it is left out all the same, and the plan says why.
  expect(await t.rpc({ method: "import.plan", selection: { threads: [ID] } })).toMatchObject({ threads: 0, skipped: [{ reason: expect.stringContaining("da capo"), threads: 1 }] });
  // The chat's own words say what happened, not a way out that may not be true later.
  expect(t.e.conversations.get(first.conversationId)!.imported!.missing).not.toContain("da capo");
  // With a turn of the person's own, the way out is to go on here: the row and the note say so.
  await t.rpc({ method: "run.start", conversationId: first.conversationId, text: "Mine" });
  await (t.e as any).runs.get(first.conversationId)?.done;
  const row = (await t.rpc({ method: "import.list" })).threads[0];
  expect(row).toMatchObject({ state: "imported", changed: true, fresh: false });
  expect(row.reason).toContain("continua qui; il thread com'è ora è nell'app di Codex");
  const again = await t.load();
  expect(again.note).toContain("continua qui; il thread com'è ora è nell'app di Codex");
  expect(again.note).not.toContain("«Importa di nuovo da capo»");
});

it("G2 a chat continued here whose thread went on is imported, with why, and «tutte» leaves it alone", async () => {
  const f = await fixtureC();
  const path = f.write(modernE().records);
  const t = await engineE(f);
  const first = await t.load();
  await t.rpc({ method: "run.start", conversationId: first.conversationId, text: "Mine" });
  await (t.e as any).runs.get(first.conversationId)?.done;
  await appendRecords(path, turnRecords({ threadId: ID, turnId: "t2", at: AT + 60_000, ordinal: 100, user: "More", answer: "More done" }).records);
  const later = new Date(Date.now() + 60_000);
  await utimes(path, later, later);
  const list = await t.rpc({ method: "import.list", refresh: true });
  expect(list.threads[0]).toMatchObject({ state: "imported", conversationId: first.conversationId, reason: expect.stringContaining("continuata qui con turni tuoi") });
  expect(list).toMatchObject({ counts: { behind: 0 }, importable: 0 });
  expect((await t.rpc({ method: "import.plan", selection: { all: true } })).threads).toBe(0);
});

it("G3 a broken compressed file: the person reads what it means, the technical message stays beside it", async () => {
  const f = await fixtureC();
  // A first file whole, then a later segment Codex left broken.
  f.write(modernE().records);
  const broken = f.write(turnRecords({ threadId: ID, turnId: "t2", at: AT + 60_000, ordinal: 100, user: "Next", answer: "Later" }).records, ID, { segment: "eeeeeeee-0000-7000-8000-000000000001", zst: true });
  await writeFile(broken, Buffer.from("not a zstd frame at all"));
  // And a thread that is nothing but a broken compressed file.
  const lost = f.write(modernE().records, OTHER_ID, { zst: true });
  await writeFile(lost, Buffer.from("still not a zstd frame"));
  const t = await engineE(f);
  const failed = await t.load().catch((error: any) => error);
  expect(failed.message).toMatch(/^Il file compresso del thread è rovinato o incompleto/);
  expect(failed.detail).toContain("Unknown frame descriptor");
  const chat = [...t.e.conversations.values()].find((c) => c.imported?.threadId === ID)!;
  expect(chat.imported).toMatchObject({ state: "failed", error: expect.stringMatching(/^Il file compresso/), errorDetail: expect.stringContaining("Unknown frame descriptor") });
  const row = (await t.rpc({ method: "import.list", search: ID })).threads[0];
  expect(row.reason).toMatch(/^L'importazione si è fermata: Il file compresso del thread è rovinato/);
  expect(row.reason).not.toContain("Unknown");
  // In a batch, the same words, the technical message beside them.
  await t.rpc({ method: "import.start", selection: { threads: [OTHER_ID] } });
  await (t.e as any).importer.running;
  const job = await t.rpc({ method: "import.status" });
  expect(job.errors).toEqual([expect.objectContaining({ threadId: OTHER_ID, error: expect.stringMatching(/^Il file compresso/), detail: expect.stringContaining("Unknown frame descriptor") })]);
});

it("G4 the plan's size holds for many small chats: a floor per chat and per record, the exact size of a compressed file, said to be an estimate", async () => {
  const f = await fixtureC();
  const texts: number[] = [];
  for (let i = 0; i < 40; i++) {
    const id = `ffffffff-ffff-7fff-8fff-${String(i).padStart(12, "0")}`;
    const records = [f.meta(id), ...turnRecords({ threadId: id, turnId: `t${i}`, at: AT, ordinal: 1, user: `Question ${i}`, answer: "Answer" }).records];
    writeRollout(f.home, { threadId: id, at: AT, records, zst: i % 2 === 0 });
    texts.push(Buffer.byteLength(records.map((r) => JSON.stringify(r)).join("\n") + "\n"));
  }
  const t = await engineE(f);
  // A compressed file's size is what its zstd header says, not a guess.
  const listing = await (t.e as any).importer.sources.get("codex").list(true);
  expect(listing.threads.find((x: any) => x.id.endsWith("000000000000")).rawBytes).toBe(texts[0]);
  const plan = await t.rpc({ method: "import.plan", selection: { all: true } });
  expect(plan.threads).toBe(40);
  // Each a chat of its own rows: never a few hundred bytes, as their files alone would say.
  expect(plan.bytes).toBeGreaterThanOrEqual(40 * 14_000);
  expect(plan.bytes).toBeLessThan(40 * 40_000);
  expect(plan.estimate).toMatch(/stime/);
});

it("G5 one number for what «tutte» imports, the same in the list and the plan; Cadrega's own threads counted apart, with why", async () => {
  const f = await fixtureC();
  f.write(modernE().records);
  const own = turnRecords({ threadId: OTHER_ID, turnId: "o1", at: AT, ordinal: 1, user: "A smoke of Cadrega", answer: "Done" });
  writeRollout(f.home, { threadId: OTHER_ID, at: AT, records: [recAt("session_meta", { id: OTHER_ID, cwd: f.project, timestamp: new Date(AT).toISOString(), source: "cli", originator: "cadrega_smoke" }), ...own.records] });
  const t = await engineE(f);
  const list = await t.rpc({ method: "import.list", refresh: true });
  expect(list.counts.new).toBe(2);
  expect(list.importable).toBe(1);
  expect(list.leftOut).toEqual([{ reason: "Nate in Cadrega: si importano scegliendole una per una.", threads: 1 }]);
  expect(list.folders).toEqual([expect.objectContaining({ total: 2, ready: 1 })]);
  expect(list.threads.find((x: any) => x.id === OTHER_ID).reason).toContain("«Importa tutte» la lascia fuori");
  const plan = await t.rpc({ method: "import.plan", selection: { all: true } });
  expect(plan.threads).toBe(list.importable);
  expect(plan.skipped).toEqual([{ reason: "Nate in Cadrega: si importano scegliendole una per una.", threads: 1 }]);
  // Chosen, it comes.
  expect((await t.rpc({ method: "import.plan", selection: { threads: [OTHER_ID] } })).threads).toBe(1);
});

it("G6 a Codex home that does not exist is no home: the list says where it looked", async () => {
  const f = await fixtureC();
  f.write(modernE().records);
  const nowhere = join(f.root, "no-codex-here");
  const t = await engineE(f, { homes: [f.home, nowhere] });
  const list = await t.rpc({ method: "import.list", refresh: true });
  expect(list.homes.map((h: any) => h.path)).toEqual([f.home]);
  expect(list.searched).toEqual([f.home, nowhere]);
  const none = await engineE(f, { homes: [nowhere] });
  const empty = await none.rpc({ method: "import.list", refresh: true });
  expect(empty).toMatchObject({ homes: [], searched: [nowhere], total: 0 });
});

it("G7 a batch a quit cut says when it goes on, and «Ferma» in that wait stops it for good", async () => {
  const f = await fixtureC();
  f.write(modernE().records);
  const t = await engineE(f);
  const root = join(f.root, "imports");
  const now = Date.now();
  await writeFile(join(root, "job.json"), JSON.stringify({ id: "j", state: "running", total: 1, done: 0, failed: 0, skipped: 0, chats: [], errors: [], startedAt: now, updatedAt: now, queue: [{ source: "codex", threadId: ID, home: f.home }], failedQueue: [] }));
  const original = (t.e as any).importer;
  const restarted = new Importer(original.host, [...original.sources.values()], root);
  vi.useFakeTimers();
  try {
    await restarted.start();
    const waiting = restarted.status()!;
    expect(waiting.state).toBe("running");
    expect(waiting.resumesAt).toBeGreaterThan(Date.now());
    expect((await restarted.stop())!.state).toBe("stopped");
    await vi.advanceTimersByTimeAsync(10_000);
    await (restarted as any).lock;
    expect(restarted.status()).toMatchObject({ state: "stopped", done: 0 });
    expect(restarted.status()!.resumesAt).toBeUndefined();
    expect([...t.e.conversations.values()].some((c) => c.imported?.threadId === ID)).toBe(false);
  } finally {
    await restarted.close();
    vi.useRealTimers();
  }
});

/* ------------------------------------------------ the thread under way, across a kill */

/**
 * A batch of three threads (one turn, three turns, one turn), oldest first, «killed» when its storage
 * is asked `at`: the call never returns, as a process gone. What a restart has is what was on disk
 * then: `job.json` and the journal. A second importer starts from them, as the next run of the app.
 */
async function killedBatch(at: (events: any[], count: number) => boolean) {
  const f = await fixtureC();
  const ids = ["11111111-aaaa-7aaa-8aaa-aaaaaaaaaaaa", "22222222-aaaa-7aaa-8aaa-aaaaaaaaaaaa", "33333333-aaaa-7aaa-8aaa-aaaaaaaaaaaa"];
  const turns = [1, 3, 1];
  for (const [i, id] of ids.entries()) {
    const records: any[] = [];
    let ordinal = 1;
    for (let k = 0; k < turns[i]!; k++) {
      const r = turnRecords({ threadId: id, turnId: `${i}-t${k}`, at: AT + i * 3_600_000 + k * 60_000, ordinal, user: `Thread ${i} turn ${k}`, answer: `Answer ${i}.${k}` });
      records.push(...r.records);
      ordinal = r.ordinal;
    }
    const path = f.write(records, id);
    const when = new Date(AT + i * 3_600_000 + 600_000);
    await utimes(path, when, when);
  }
  let kill: (() => void) | undefined;
  let killed = false,
    appends = 0;
  const gone = new Promise<void>((_, reject) => (kill = () => reject(new Error("the old process is gone"))));
  gone.catch(() => {});
  const t = await engineE(f, {
    before: async (method, args) => {
      if (method !== "append" || killed) return;
      if (at(args[0], appends++)) {
        killed = true;
        await gone;
      }
    },
  });
  const old = (t.e as any).importer;
  await t.rpc({ method: "import.start", selection: { all: true } });
  await vi.waitFor(() => expect(killed).toBe(true), { timeout: 10_000 });
  await old.saving;
  // The old process is gone: nothing more of it reaches the disk.
  old.closed = true;
  old.saveJob = async () => {};
  const restarted = new Importer(old.host, [...old.sources.values()], join(f.root, "imports"));
  cleanup.push(async () => {
    kill!();
    await restarted.close();
  });
  return { t, ids, restarted, threadOf: (id: string) => [...t.e.conversations.values()].find((c) => c.imported?.threadId === id && c.imported.source === "codex") };
}

/** Restarts it, reads the status in the wait and after the resume. */
async function restartAndResume(k: Awaited<ReturnType<typeof killedBatch>>) {
  vi.useFakeTimers();
  try {
    await k.restarted.start();
    const waiting = k.restarted.status()!;
    await vi.advanceTimersByTimeAsync(5_000);
    const later = k.restarted.status()!;
    await vi.advanceTimersByTimeAsync(5_000);
    await (k.restarted as any).running;
    return { waiting, later, after: k.restarted.status()! };
  } finally {
    vi.useRealTimers();
  }
}

it("H1 killed between two threads: after the restart the thread under way is the one taken up first, never the one just made", async () => {
  // The kill comes as the second thread's first turn is written: the first is whole and among the chats made.
  const k = await killedBatch((events) => events.some((e: any) => e.type === "turn.started" && e.turn?.selection && /Thread 1/.test(JSON.stringify(events))));
  // What the app finds on the disk after the kill.
  const onDisk = JSON.parse(await readFile(join((k.restarted as any).root, "job.json"), "utf8"));
  expect(onDisk.chats.map((c: any) => c.threadId)).toEqual([k.ids[0]]);
  expect(onDisk.current).toMatchObject({ threadId: k.ids[1], turns: 0 });
  const { waiting, later, after } = await restartAndResume(k);
  for (const status of [waiting, later]) {
    expect(status).toMatchObject({ state: "running", current: { threadId: k.ids[1], turns: 0 }, done: 1 });
    expect(status.resumesAt).toBeDefined();
  }
  expect(after).toMatchObject({ state: "done", done: 3 });
  expect(after.current).toBeUndefined();
  expect(after.chats.map((c) => c.threadId)).toEqual([k.ids[2], k.ids[1], k.ids[0]]);
  expect(k.threadOf(k.ids[1])!.imported).toMatchObject({ state: "ready", turns: 3 });
});

it("H2 killed in the middle of a thread: after the restart the thread under way is the one half way, with the turns its chat has", async () => {
  // The kill comes as the second thread's second turn is written: its chat has one turn, still importing.
  const k = await killedBatch((events) => events.some((e: any) => e.type === "turn.started") && /Thread 1 turn 1/.test(JSON.stringify(events)));
  expect(k.threadOf(k.ids[1])!.imported).toMatchObject({ state: "importing", turns: 1 });
  const { waiting, later, after } = await restartAndResume(k);
  for (const status of [waiting, later]) {
    expect(status).toMatchObject({ state: "running", current: { threadId: k.ids[1], title: expect.any(String), turns: 1 }, done: 1 });
    expect(status.chats.map((c) => c.threadId)).toEqual([k.ids[0]]);
  }
  expect(after).toMatchObject({ state: "done", done: 3 });
  expect(after.current).toBeUndefined();
  expect(k.threadOf(k.ids[1])!.imported).toMatchObject({ state: "ready", turns: 3 });
});

it("H3 a name the file kept from before (saved late) is dropped at the restart, never shown as the thread under way", async () => {
  const f = await fixtureC();
  f.write(modernE().records);
  const t = await engineE(f);
  const root = join(f.root, "imports");
  const now = Date.now();
  // A finished thread still named, and the queue's first one with no chat yet.
  await writeFile(join(root, "job.json"), JSON.stringify({ id: "j", state: "stopped", total: 2, done: 1, failed: 0, skipped: 0, chats: [{ threadId: OTHER_ID, conversationId: "x", title: "Done one" }], errors: [], startedAt: now, updatedAt: now, current: { threadId: OTHER_ID, title: "Done one", turns: 1 }, queue: [{ source: "codex", threadId: ID, home: f.home }], failedQueue: [] }));
  const original = (t.e as any).importer;
  const restarted = new Importer(original.host, [...original.sources.values()], root);
  try {
    await restarted.start();
    expect(restarted.status()).toMatchObject({ state: "stopped" });
    expect(restarted.status()!.current).toBeUndefined();
  } finally {
    await restarted.close();
  }
});
