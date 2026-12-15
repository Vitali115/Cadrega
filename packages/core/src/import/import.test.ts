import { afterEach, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importRef, type Conversation, type ImportListResult, type ImportResult } from "@cadrega/contracts";
import { Engine } from "../engine";
import { Database } from "../../../persistence/src/database";
import type { AsyncPersistence } from "../../../persistence/src/client";
import type { Adapter, MediaSink, ProviderContext } from "../../../providers/src/types";
// @ts-expect-error a plain ES module shared with scripts/smoke-import.mjs
import { IDS, extendPlain, syntheticHome } from "../../../../scripts/import-fixtures.mjs";
import { sidebarDocument } from "../shared-documents";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** Every file of a folder with its bytes' hash: the home must read the same after. */
async function fingerprint(dir: string) {
  const out: Record<string, string> = {};
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else out[p.slice(dir.length)] = createHash("sha256").update(await readFile(p)).digest("hex") + ":" + (await stat(p)).mtimeMs;
    }
  };
  await walk(dir);
  return out;
}

async function setup(options: { adapters?: Partial<Record<"codex" | "claude", Adapter>>; nativeFork?: (seed: any, cwd: string) => Promise<string> } = {}) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-import-test-"));
  const home = join(root, "codex-home"),
    project = join(root, "progetto"),
    gone = join(root, "non-ancora");
  await mkdir(project);
  syntheticHome(home, { project, gone });
  const db = new Database(":memory:");
  const storage = new Proxy({}, { get: (_, method) => async (...args: any[]) => (db as any)[method](...args) }) as AsyncPersistence;
  const kept: string[] = [];
  const media: MediaSink = {
    bytes: (data, name) => {
      kept.push(name);
      return { id: randomUUID(), name, size: data.length, type: "image/png", width: 1, height: 1 };
    },
    file: () => null,
  };
  let sidebar: unknown = {};
  const engine = new Engine(storage, options.adapters ?? {}, {
    defaultCwd: "/tmp",
    media,
    history: () => ({ instruction: "Use the scoped history CLI", env: {}, revoke: () => {} }),
    sidebar: sidebarDocument({ get: async () => sidebar as any, save: async (doc) => void (sidebar = doc) }),
    imports: { root: join(root, "imports"), homes: () => [{ path: home, label: "Codex", instanceId: "codex:default" }] },
    ...(options.nativeFork ? { forks: { root: join(root, "worktrees"), native: options.nativeFork } } : {}),
  });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const rpc = (command: any) => engine.request(command) as Promise<any>;
  const rows = async (id: string) => (await rpc({ method: "timeline.page", conversationId: id, scope: "root", limit: 100 })).items as any[];
  const chat = async (id: string) => ((await rpc({ method: "bootstrap" })).conversations as Conversation[]).find((c) => c.id === id)!;
  return { chat, engine, db, rpc, rows, home, project, gone, root, kept, sidebar: () => sidebar as any };
}

it("reads a link the ChatGPT app copies, and a bare id", () => {
  expect(importRef(`codex://threads/${IDS.plain}`)).toEqual({ source: "codex", id: IDS.plain });
  expect(importRef(` ${IDS.plain.toUpperCase()} `)).toEqual({ source: "codex", id: IDS.plain });
  expect(importRef("https://example.com")).toBeNull();
});

it("lists every thread with its state and reason, and leaves Codex's home byte for byte as it was", async () => {
  const t = await setup();
  const before = await fingerprint(t.home);
  const list: ImportListResult = await t.rpc({ method: "import.list", limit: 500, subagents: true });
  const by = Object.fromEntries(list.threads.map((x) => [x.id, x]));
  expect(by[IDS.plain]).toMatchObject({ state: "new", title: "Thread semplice", folder: t.project, folderExists: true, origin: "App Codex" });
  expect(by[IDS.paged]!.title).toBe("Il nome dato");
  expect(by[IDS.nameless]).toMatchObject({ state: "new", title: "Dal session index", origin: "Codex CLI" });
  expect(by[IDS.child]).toMatchObject({ state: "unavailable", parentId: IDS.plain });
  expect(by[IDS.child]!.reason).toContain("«Thread semplice»");
  expect(by[IDS.empty]).toMatchObject({ state: "unavailable", reason: "È vuota: nessun messaggio." });
  expect(by[IDS.missingFolder]).toMatchObject({ state: "new", folderExists: false, archived: true });
  // Without sub-agents the page shows the chats only.
  const chats: ImportListResult = await t.rpc({ method: "import.list", limit: 500 });
  expect(chats.threads.some((x) => x.id === IDS.child)).toBe(false);
  // Import everything there is to import, then check again.
  await t.rpc({ method: "import.start", selection: { all: true } });
  for (let i = 0; i < 200 && (await t.rpc({ method: "import.status" }))?.state === "running"; i++) await new Promise((r) => setTimeout(r, 25));
  const job = await t.rpc({ method: "import.status" });
  expect(job).toMatchObject({ state: "done", done: 5, failed: 0 });
  expect(await fingerprint(t.home)).toEqual(before);
});

it("imports a thread as real turns: messages, tools cut to their head and tail, images kept apart, Codex's _meta left out", async () => {
  const t = await setup();
  const result: ImportResult = await t.rpc({ method: "import.thread", ref: `codex://threads/${IDS.plain}` });
  expect(result).toMatchObject({ outcome: "created", turns: 2, state: "ready" });
  const chat = (await t.chat(result.conversationId));
  expect(chat).toMatchObject({ cwd: t.project, provider: "codex", title: "Thread semplice" });
  expect(chat.projectless).toBeUndefined();
  expect(chat.imported).toMatchObject({ source: "codex", threadId: IDS.plain, turns: 2, lastTurn: "p-t2", state: "ready", folder: t.project });
  // Its date is its thread's, not the import's, and it is not news.
  expect(chat.updatedAt).toBeLessThan(Date.parse("2026-10-02"));
  expect(chat.readAt).toBeGreaterThanOrEqual(chat.turnEndedAt!);
  const items = await t.rows(chat.id);
  const kinds = items.map((i) => `${i.kind}:${i.title}`);
  expect(kinds).toContain("user:You");
  expect(items.find((i) => i.kind === "user")!.text).toBe("Prima domanda sul progetto");
  expect(items.filter((i) => i.kind === "assistant").map((i) => i.text)).toEqual(["Prima risposta", "Seconda risposta con un sotto-agente"]);
  expect(items.find((i) => i.kind === "user")!.createdAt).toBeLessThan(Date.parse("2026-10-02"));
  const command = items.find((i) => i.activity?.kind === "command")!;
  expect(command.title).toBe("ls -la");
  const output = command.parts.find((p: any) => p.kind === "output");
  expect(output.length).toBeLessThan(9000);
  expect(output.text).toContain("caratteri non importati: sono nel thread originale di Codex");
  const mcp = items.find((i) => i.activity?.kind === "mcp")!;
  expect(mcp.media?.length).toBe(1);
  expect(t.kept.length).toBe(1);
  expect(JSON.stringify(await t.db.journal(chat.id, 0, 10_000))).not.toContain("toolSurface");
  expect(items.some((i) => i.kind === "reasoning")).toBe(true);
  // The sub-agent's work: an agent row in the chat and its own lane with what it did.
  const agent = items.find((i) => i.activity?.kind === "agent")!;
  expect(agent.title).toBe("esploratore");
  const lane = (await t.rpc({ method: "timeline.page", conversationId: chat.id, scope: agent.activity.agentId ?? agent.id, limit: 50 })).items as any[];
  expect(lane.map((i) => i.activity?.kind ?? i.kind)).toEqual(expect.arrayContaining(["command", "assistant"]));
  // Usage: its turns are a copy of the app's, with no native session of Cadrega's.
  const attribution = t.db.usageAttribution();
  const turns = attribution.turns.filter((x) => x.conversationId === chat.id);
  expect(turns).toHaveLength(2);
  expect(turns.every((x) => x.copy && !x.session)).toBe(true);
});

it("reads paginated and compressed threads, and a fork with the history it inherited", async () => {
  const t = await setup();
  const paged: ImportResult = await t.rpc({ method: "import.thread", ref: IDS.paged });
  expect(paged.turns).toBe(2);
  expect((await t.rows(paged.conversationId)).filter((i) => i.kind === "user").map((i) => i.text)).toEqual(["Pagina uno", "Pagina due"]);
  const fork: ImportResult = await t.rpc({ method: "import.thread", ref: IDS.fork });
  expect((await t.rows(fork.conversationId)).filter((i) => i.kind === "user").map((i) => i.text)).toEqual(["Pagina uno", "Dal fork"]);
});

it("importing again finds the chat; a thread that went on brings only its new turns", async () => {
  const t = await setup();
  const first: ImportResult = await t.rpc({ method: "import.thread", ref: IDS.plain });
  const again: ImportResult = await t.rpc({ method: "import.thread", ref: IDS.plain });
  expect(again).toMatchObject({ conversationId: first.conversationId, outcome: "unchanged", turns: 2 });
  extendPlain(t.home, Date.parse("2026-10-03T10:00:00Z"));
  const list: ImportListResult = await t.rpc({ method: "import.list", refresh: true, search: IDS.plain });
  expect(list.threads[0]).toMatchObject({ state: "behind", conversationId: first.conversationId });
  const update: ImportResult = await t.rpc({ method: "import.thread", ref: IDS.plain });
  expect(update).toMatchObject({ conversationId: first.conversationId, outcome: "updated", turns: 3 });
  expect((await t.rows(first.conversationId)).filter((i) => i.kind === "user").map((i) => i.text)).toEqual(["Prima domanda sul progetto", "Seconda domanda", "Terza domanda"]);
});

it("a thread whose folder is missing waits without a project, and moves in once a project is made for it", async () => {
  const t = await setup();
  const result: ImportResult = await t.rpc({ method: "import.thread", ref: IDS.missingFolder });
  let chat = (await t.chat(result.conversationId));
  expect(chat.projectless).toBe(true);
  expect(chat.imported).toMatchObject({ folder: t.gone, placeholder: chat.cwd });
  // Archived in the app, archived here.
  expect(t.sidebar().archived).toContain(chat.id);
  await mkdir(t.gone);
  await t.rpc({ method: "conversation.create", cwd: t.gone, provider: "codex" });
  chat = (await t.chat(result.conversationId));
  expect(chat.cwd).toBe(t.gone);
  expect(chat.projectless).toBeUndefined();
  expect(chat.imported!.homed).toBeGreaterThan(0);
});

it("a folder shown as a project takes its chats too", async () => {
  const t = await setup();
  const result: ImportResult = await t.rpc({ method: "import.thread", ref: IDS.missingFolder });
  await mkdir(t.gone);
  await t.rpc({ method: "sidebar.apply", ops: [{ type: "project.hide", cwd: t.gone, hidden: false }] });
  expect((await t.chat(result.conversationId)).cwd).toBe(t.gone);
});

it("plans a batch before it runs: chats, projects, size and time; Cadrega's own threads only one by one", async () => {
  const t = await setup();
  const plan = await t.rpc({ method: "import.plan", selection: { all: true } });
  expect(plan.threads).toBe(5);
  expect(plan.projects).toEqual([{ folder: t.project, chats: 4 }]);
  expect(plan.projectless).toBe(1);
  expect(plan.archived).toBe(1);
  expect(plan.bytes).toBeGreaterThan(0);
  expect(plan.skipped).toEqual(expect.arrayContaining([{ reason: "Nate in Cadrega: si importano scegliendole una per una.", threads: 1 }]));
});

it("goes on with Codex natively: a fork of the thread at its last imported turn, bound to the chat", async () => {
  const seeds: any[] = [];
  const contexts: ProviderContext[] = [];
  const t = await setup({
    nativeFork: async (seed) => {
      seeds.push(seed);
      return "forked-thread";
    },
    adapters: {
      codex: async (c) => {
        contexts.push(c);
      },
    },
  });
  const result: ImportResult = await t.rpc({ method: "import.thread", ref: IDS.plain });
  await t.rpc({ method: "run.start", conversationId: result.conversationId, text: "Continua" });
  for (let i = 0; i < 100 && !contexts.length; i++) await new Promise((r) => setTimeout(r, 20));
  expect(seeds).toEqual([expect.objectContaining({ provider: "codex", sourceSessionId: IDS.plain, checkpoint: { kind: "codex-turn", id: "p-t2" } })]);
  expect(contexts[0]!.session).toMatchObject({ nativeId: "forked-thread", runtimeSignature: "codex:import-fork" });
  expect(contexts[0]!.session!.lastTurnEndSeq).toBeGreaterThan(0);
  expect(contexts[0]!.instruction).not.toContain("imported from the Codex app");
  const chat = (await t.chat(result.conversationId));
  expect(chat.imported!.native).toMatchObject({ mode: "fork", threadId: "forked-thread" });
});

it("with another provider it goes on from Cadrega's history, and says so once", async () => {
  const contexts: ProviderContext[] = [];
  const t = await setup({
    adapters: {
      claude: async (c) => {
        contexts.push(c);
      },
    },
  });
  const result: ImportResult = await t.rpc({ method: "import.thread", ref: IDS.plain });
  await t.rpc({ method: "conversation.configure", conversationId: result.conversationId, provider: "claude", model: "" });
  await t.rpc({ method: "run.start", conversationId: result.conversationId, text: "Continua" });
  for (let i = 0; i < 100 && !contexts.length; i++) await new Promise((r) => setTimeout(r, 20));
  expect(contexts[0]!.session).toBeNull();
  expect(contexts[0]!.instruction).toContain("imported from the Codex app");
  const notices = (await t.rows(result.conversationId)).filter((i) => i.kind === "notice" && i.title === "Chat importata");
  expect(notices).toHaveLength(1);
});

it("the agent's tools: a link pasted in a chat is imported, and a folder's threads are listed", async () => {
  const t = await setup();
  const { runImportTool } = await import("./mcp");
  const importer = (t.engine as any).importer;
  const listed: any = await runImportTool(importer, "importable_chats", { folder: t.project, limit: 50 });
  expect(listed.threads.find((x: any) => x.id === IDS.plain)).toMatchObject({ link: `codex://threads/${IDS.plain}`, state: "da importare" });
  const imported: any = await runImportTool(importer, "import_chat", { link: `codex://threads/${IDS.plain}` });
  expect(imported).toMatchObject({ title: "Thread semplice", outcome: "created", state: "ready", turns: 2 });
  await expect(runImportTool(importer, "import_chat", { link: `codex://threads/${IDS.child}` })).rejects.toThrow(/sotto-agente/);
});

it("offers cadrega_import to the person's own chats, with its instruction", async () => {
  const contexts: ProviderContext[] = [];
  const issued: string[] = [];
  const root = await mkdtemp(join(tmpdir(), "cadrega-import-mcp-"));
  const db = new Database(":memory:");
  const storage = new Proxy({}, { get: (_, method) => async (...args: any[]) => (db as any)[method](...args) }) as AsyncPersistence;
  const engine = new Engine(storage, { codex: async (c) => void contexts.push(c) }, {
    defaultCwd: "/tmp",
    history: () => ({ instruction: "", env: {}, revoke: () => {} }),
    imports: { root, homes: () => [] },
    importMcp: { issue: (owner) => (issued.push(owner.conversationId), { access: { url: "http://127.0.0.1:1/mcp", token: "t" }, revoke: () => {} }), bind: () => {} },
  });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const chat = (await engine.request({ method: "conversation.create", cwd: "/tmp", provider: "codex" })) as Conversation;
  await engine.request({ method: "run.start", conversationId: chat.id, text: "ciao" });
  for (let i = 0; i < 100 && !contexts.length; i++) await new Promise((r) => setTimeout(r, 20));
  expect(issued).toEqual([chat.id]);
  expect(contexts[0]!.imports).toEqual({ url: "http://127.0.0.1:1/mcp", token: "t" });
  expect(contexts[0]!.instruction).toContain("cadrega_import");
});

it("an item Codex writes after its turn ended joins the turn under way; no turn is given twice", async () => {
  const { turnRecords, writeRollout } = await import("../../../../scripts/import-fixtures.mjs" as string);
  const { scanRollouts } = await import("./codex/files");
  const { threadTurns } = await import("./codex/rollout");
  const home = await mkdtemp(join(tmpdir(), "cadrega-import-late-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const id = "99999999-9999-7999-8999-999999999999";
  const at = Date.parse("2026-10-01T08:00:00Z");
  const a = turnRecords({ threadId: id, turnId: "t1", at, ordinal: 1, user: "uno", answer: "uno" });
  const b = turnRecords({ threadId: id, turnId: "t2", at: a.at + 1000, ordinal: a.ordinal, user: "due", answer: "due" });
  const late = { timestamp: new Date(b.at).toISOString(), ordinal: b.ordinal, type: "event_msg", payload: { type: "item_completed", thread_id: id, turn_id: "t1", item: { type: "AgentMessage", id: "late", content: [{ type: "Text", text: "tardi" }], phase: "commentary" } } };
  // The late item lands in the middle of t2: before t2's last records.
  const records = [...a.records, ...b.records.slice(0, 4), late, ...b.records.slice(4)];
  writeRollout(home, { threadId: id, at, records: [{ timestamp: new Date(at).toISOString(), ordinal: 0, type: "session_meta", payload: { id, cwd: "/tmp" } }, ...records] });
  const turns = [];
  for await (const turn of threadTurns(await scanRollouts(home), id, { cut: { chars: 0 } })) turns.push(turn);
  expect(turns.map((t) => t.id)).toEqual(["t1", "t2"]);
  expect(turns[1]!.frames.some((f) => f.message.params.item.id === "late")).toBe(true);
});

it("a large batch brings its old chats archived, so the sidebar does not fill; a single import never", async () => {
  const t = await setup();
  const { turnRecords, writeRollout } = await import("../../../../scripts/import-fixtures.mjs" as string);
  const at = Date.parse("2026-09-01T08:00:00Z");
  for (let i = 0; i < 24; i++) {
    const id = `aaaaaaaa-aaaa-7aaa-8aaa-${String(i).padStart(12, "0")}`;
    const r = turnRecords({ threadId: id, turnId: `x-${i}`, at: at + i * 60_000, ordinal: 1, user: `Vecchia ${i}`, answer: "ok" });
    const path = writeRollout(t.home, { threadId: id, at: at + i * 60_000, records: [{ timestamp: new Date(at).toISOString(), ordinal: 0, type: "session_meta", payload: { id, cwd: t.project, originator: "Codex Desktop", source: "vscode" } }, ...r.records] });
    // Without a row in Codex's table, a thread's last activity is its file's time.
    utimesSync(path, new Date(at), new Date(at));
  }
  const single: ImportResult = await t.rpc({ method: "import.thread", ref: IDS.plain });
  expect(t.sidebar().archived ?? []).not.toContain(single.conversationId);
  const plan = await t.rpc({ method: "import.plan", selection: { all: true } });
  expect(plan.threads).toBe(28);
  // All but the one written just now (`nameless`, whose file is new).
  expect(plan.archived).toBe(27);
  await t.rpc({ method: "import.list", refresh: true });
  const job = await t.rpc({ method: "import.start", selection: { all: true } });
  expect(job.archiveBefore).toBeGreaterThan(0);
  for (let i = 0; i < 300 && (await t.rpc({ method: "import.status" }))?.state === "running"; i++) await new Promise((r) => setTimeout(r, 25));
  const done = await t.rpc({ method: "import.status" });
  expect(done).toMatchObject({ state: "done", done: 28 });
  const archived = new Set(t.sidebar().archived);
  expect(done.chats.filter((c: { conversationId: string }) => archived.has(c.conversationId))).toHaveLength(27);
});
