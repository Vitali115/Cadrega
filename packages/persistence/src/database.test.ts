import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";
import { Database } from "./database";
import type { Conversation, Event, ForkOperation } from "@cadrega/contracts";
const databases: Database[] = [];
const create = () => {
  const db = new Database(":memory:");
  databases.push(db);
  return db;
};
afterEach(() => databases.splice(0).forEach((db) => db.close()));
const conversation: Conversation = {
  id: "c",
  cwd: "/tmp",
  title: "Test",
  provider: "codex",
  model: "",
  state: "running",
  runId: "r",
  updatedAt: 1,
};
const item = (id: string, text = "", cid = "c"): Event => ({
  type: "item.start",
  item: {
    id,
    conversationId: cid,
    runId: "r",
    kind: "tool",
    title: "Command",
    text,
    status: "running",
    provider: "codex",
  },
});
describe("durable event projection", () => {
  it("lists a background process with its command and folder, an agent without", () => {
    const db = create();
    const start = (id: string, activity: object): Event => ({
      type: "item.start",
      item: {
        id,
        conversationId: "c",
        runId: "r",
        kind: "tool",
        title: id,
        text: "",
        status: "running",
        provider: "claude",
        activity,
      } as never,
    });
    db.append([
      { type: "conversation", conversation },
      start("shell", { kind: "command", tool: "Bash", command: "pnpm test", cwd: "/repo", background: true, taskId: "bka2poepe", taskType: "local_bash" }),
      start("agent", { kind: "agent", agentStatus: "running", taskId: "a1", command: "never shown" }),
      start("foreground", { kind: "command", command: "ls" }),
    ]);
    const listed = Object.fromEntries(db.executions("c").map((e) => [e.id, e]));
    expect(Object.keys(listed).sort()).toEqual(["agent", "shell"]);
    expect(listed.shell).toMatchObject({ kind: "background-command", command: "pnpm test", cwd: "/repo", tool: "Bash", provider: "claude" });
    expect(listed.agent!.provider).toBe("claude");
    expect(listed.agent!.command).toBeUndefined();
  });
  it("a command moved to the background began with its row, and an agent reports its tokens", () => {
    const db = create();
    const started = (id: string, activity: object): Event => ({
      type: "item.start",
      item: { id, conversationId: "c", runId: "r", kind: "tool", title: id, text: "", status: "running", provider: "claude", createdAt: 123, activity } as never,
    });
    db.append([
      { type: "conversation", conversation },
      started("shell", { kind: "command", command: "sleep 1" }),
      { type: "item.update", conversationId: "c", itemId: "shell", patch: { activity: { kind: "command", command: "sleep 1", background: true } } },
      started("agent", { kind: "agent", agentStatus: "running" }),
      { type: "item.update", conversationId: "c", itemId: "agent", patch: { activity: { kind: "agent", agentStatus: "running", tokens: 2400 } } },
    ]);
    const listed = Object.fromEntries(db.executions("c").map((e) => [e.id, e]));
    expect(listed.shell!.startedAt).toBe(123);
    expect(listed.agent!.tokens).toBe(2400);
  });
  it("recovers legacy creation dates from the first journal event across later updates and rebuilds", () => {
    const db = create();
    db.append([{ type: "conversation", conversation }]);
    db.append([{ type: "conversation", conversation: { ...conversation, updatedAt: 900, title: "Renamed" } }]);
    expect(db.list()[0]).toMatchObject({ createdAt: 1, updatedAt: 900, title: "Renamed" });
    db.rebuild();
    expect(db.list()[0]).toMatchObject({ createdAt: 1, updatedAt: 900 });
    db.append([{ type: "conversation", conversation: { ...conversation, createdAt: 40, updatedAt: 1000 } }]);
    expect(db.list()[0]).toMatchObject({ createdAt: 40, updatedAt: 1000 });
  });
  it("links forks made before forkOf to their source and their family's first chat", () => {
    const db = create();
    const fork = (id: string, source: string): Event[] => {
      const child = { ...conversation, id, title: `${source} (fork)` };
      const operation = { id: `op-${id}`, sourceConversationId: source, sourceTurnId: "t", cutoff: 1, conversation: child, branch: null, worktree: "/tmp", phase: "ready", seeds: [], updatedAt: 1 } as ForkOperation;
      return [{ type: "conversation", conversation: child }, { type: "fork.updated", conversationId: id, operation }];
    };
    db.append([{ type: "conversation", conversation: { ...conversation, id: "root" } }, ...fork("a", "root"), ...fork("b", "a")]);
    db.append([{ type: "conversation", conversation: { ...conversation, id: "new", forkOf: "b", forkRoot: "root" } }]);
    const listed = new Map(db.list().map((c) => [c.id, c]));
    expect(listed.get("root")).not.toHaveProperty("forkOf");
    expect(listed.get("a")).toMatchObject({ forkOf: "root", forkRoot: "root" });
    expect(listed.get("b")).toMatchObject({ forkOf: "a", forkRoot: "root" });
    expect(listed.get("new")).toMatchObject({ forkOf: "b", forkRoot: "root" });
  });
  it("commits ordered deltas and completion atomically and pages without overlap", () => {
    const db = create();
    db.append([
      { type: "conversation", conversation },
      item("1"),
      { type: "item.delta", conversationId: "c", itemId: "1", text: "hello " },
      { type: "item.delta", conversationId: "c", itemId: "1", text: "world" },
      {
        type: "item.complete",
        conversationId: "c",
        itemId: "1",
        status: "completed",
      },
      item("2"),
      item("3"),
    ]);
    const p = db.page("c", undefined, 2);
    expect(p.items.map((i) => i.id)).toEqual(["2", "3"]);
    expect(db.page("c", p.before!, 2).items[0]).toMatchObject({
      text: "hello world",
      status: "completed",
    });
  });
  it("lists a chat's turns as chapters: the person's message, the answer's last reply, cut", () => {
    const db = create();
    const say = (id: string, runId: string, kind: "user" | "assistant", text: string, provider = "codex"): Event => ({
      type: "item.start",
      item: { id, conversationId: "c", runId, kind, title: "", text, status: "completed", provider } as never,
    });
    db.append([
      { type: "conversation", conversation },
      say("u1", "r1", "user", "Prima domanda"),
      say("a1", "r1", "assistant", "Prima parte"),
      say("a2", "r1", "assistant", "Risposta finale"),
      say("u2", "r2", "user", "x".repeat(500), "claude"),
      item("t"),
    ]);
    const chapters = db.chapters("c");
    expect(chapters.map((c) => [c.itemId, c.runId, c.answer])).toEqual([
      ["u1", "r1", "Risposta finale"],
      ["u2", "r2", ""],
    ]);
    expect(chapters[1]!.text).toHaveLength(400);
    expect(chapters[1]!.provider).toBe("claude");
  });
  it("keeps what was said in a voice call marked as such after a reload", () => {
    const db = create();
    const said = item("v");
    if (said.type === "item.start") Object.assign(said.item, { kind: "assistant", voice: true });
    db.append([{ type: "conversation", conversation }, said]);
    expect(db.page("c", undefined, 5).items[0]).toMatchObject({ id: "v", voice: true });
  });
  it("pages forward from a loaded window up to the tail", () => {
    const db = create();
    db.append([
      { type: "conversation", conversation },
      ...["1", "2", "3", "4", "5"].map((id) => item(id)),
    ]);
    const first = db.page("c", undefined, 5).items[0]!;
    const next = db.page("c", undefined, 2, first.order);
    expect(next.items.map((i) => i.id)).toEqual(["2", "3"]);
    expect(next.after).toBe(next.items[1]!.order);
    const tail = db.page("c", undefined, 2, next.after!);
    expect(tail.items.map((i) => i.id)).toEqual(["4", "5"]);
    expect(tail.after).toBeNull();
    expect(db.page("c", undefined, 2, tail.items[1]!.order)).toMatchObject({
      items: [],
      after: null,
    });
  });
  it("reads whole runs when asked, and says which run a capped page cut", () => {
    const db = create();
    const inRun = (id: string, runId: string): Event => ({
      type: "item.start",
      item: { ...(item(id) as Extract<Event, { type: "item.start" }>).item, runId },
    });
    db.append([
      { type: "conversation", conversation },
      ...["a1", "a2", "a3"].map((id) => inRun(id, "a")),
      ...["b1", "b2", "b3", "b4", "b5"].map((id) => inRun(id, "b")),
      ...["c1", "c2"].map((id) => inRun(id, "c")),
    ]);
    const ids = (p: { items: { id: string }[] }) => p.items.map((i) => i.id);
    // Three records end inside run b: the page takes the rest of it.
    const latest = db.page("c", undefined, 3, undefined, undefined, true);
    expect(ids(latest)).toEqual(["b1", "b2", "b3", "b4", "b5", "c1", "c2"]);
    expect(latest.cut).toBeUndefined();
    const older = db.page("c", latest.before!, 1, undefined, undefined, true);
    expect(ids(older)).toEqual(["a1", "a2", "a3"]);
    expect(older.before).toBeNull();
    // Forward, the page runs to the end of the run it reached.
    const first = db.page("c", undefined, 10).items[0]!.order;
    const next = db.page("c", undefined, 2, first, undefined, true);
    expect(ids(next)).toEqual(["a2", "a3"]);
    const across = db.page("c", undefined, 2, next.after!, undefined, true);
    expect(ids(across)).toEqual(["b1", "b2", "b3", "b4", "b5"]);
    expect(across.after).toBe(across.items.at(-1)!.order);
    // Past the cap the run stays cut, and the page names it.
    const capped = db.page("c", undefined, 3, undefined, undefined, 5);
    expect(ids(capped)).toEqual(["b3", "b4", "b5", "c1", "c2"]);
    expect(capped.cut).toBe("b");
    expect(capped.before).toBe(capped.items[0]!.order);
    // Without the flag nothing changes.
    expect(ids(db.page("c", undefined, 3))).toEqual(["b5", "c1", "c2"]);
  });
  it("rolls back the journal and projection together if an event is invalid", () => {
    const db = create();
    expect(() =>
      db.append([
        item("first"),
        {
          type: "item.delta",
          conversationId: "c",
          itemId: "missing",
          text: "bad",
        },
      ]),
    ).toThrow();
    expect(db.page("c").items).toEqual([]);
    expect(db.append([item("ok")])[0]!.seq).toBe(1);
  });
  it("returns bounded views and reconstructs exact original Unicode history with offsets", () => {
    const db = create(),
      text = "ab🪑à\n".repeat(15000);
    db.append([item("large", text), item("private", "secret", "other")]);
    expect(db.page("c").items[0]!.text.length).toBeLessThanOrEqual(65536);
    let reconstructed = "",
      offset: number | null = 0;
    while (offset !== null) {
      const page = db.history("c", "show", "", "large", offset) as {
        text: string;
        nextOffset: number | null;
      };
      reconstructed += page.text;
      offset = page.nextOffset;
    }
    expect(reconstructed).toBe(text);
    expect(() => db.history("c", "show", "", "private")).toThrow("not found");
  });
  it("marks unfinished runs and tools interrupted after recovery, leaving sessions available", () => {
    const db = create();
    db.append([
      { type: "conversation", conversation },
      item("1"),
      {
        type: "session",
        conversationId: "c",
        provider: "codex",
        nativeId: "native-a",
        watermark: 3,
      },
    ]);
    db.recover();
    expect(db.list()[0]).toMatchObject({ state: "interrupted", runId: null });
    expect(db.page("c").items[0]!.status).toBe("interrupted");
    expect(db.session("c", "codex")?.nativeId).toBe("native-a");
    expect(db.session("c", "claude")).toBe(null);
    db.recover();
    expect(db.page("c").items).toHaveLength(1);
  });
});

it("indexes completed tool text once and scopes literal phrase search to the conversation", () => {
  const db = create();
  db.append([
    item("tool"),
    item("other", "private-marker", "other"),
    {
      type: "item.delta",
      conversationId: "c",
      itemId: "tool",
      text: "before CADREGA_SWITCH_CHAIR_42 after",
    },
  ]);
  expect(db.history("c", "search", "CADREGA_SWITCH_CHAIR_42")).toEqual([]);
  db.append([
    {
      type: "item.complete",
      conversationId: "c",
      itemId: "tool",
      status: "completed",
    },
  ]);
  expect(db.history("c", "search", "CADREGA_SWITCH_CHAIR_42")).toMatchObject([
    { id: "tool" },
  ]);
  expect(db.history("other", "search", "CADREGA_SWITCH_CHAIR_42")).toEqual([]);
  expect(() => db.history("c", "search", '" OR *')).not.toThrow();
});

it("uses a history sequence to read only newer conversation activity", () => {
  const db = create();
  db.append([item("first", "old")]);
  const watermark = (db.history("c", "stats") as { watermark: number })
    .watermark;
  db.append([
    item("second", "new"),
    {
      type: "item.complete",
      conversationId: "c",
      itemId: "second",
      status: "completed",
    },
  ]);
  expect(db.history("c", "show", "", "", 0, 10, watermark)).toMatchObject([
    { id: "second" },
  ]);
  expect(db.history("c", "search", "new", "", 0, 10, watermark)).toMatchObject([
    { id: "second" },
  ]);
});

it("migrates an earlier Cadrega 3 database and indexes interrupted records during recovery", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "cadrega-migration-")),
    path = join(dir, "old.sqlite");
  const old = new DatabaseSync(path);
  old.exec(
    `CREATE TABLE items(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,run_id TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,provider TEXT NOT NULL,ord INTEGER NOT NULL,seq INTEGER NOT NULL);CREATE TABLE conversations(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at INTEGER NOT NULL);PRAGMA user_version=1;`,
  );
  old
    .prepare("INSERT INTO conversations VALUES(?,?,?)")
    .run("c", JSON.stringify(conversation), 1);
  old
    .prepare("INSERT INTO items VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(
      "legacy",
      "c",
      "r",
      "tool",
      "Old tool",
      "recoverable output",
      "running",
      "codex",
      1,
      1,
    );
  old.close();
  const db = new Database(path);
  try {
    expect(db.history("c", "stats")).toMatchObject({
      items: 1,
      characters: 18,
    });
    db.recover();
    expect(db.page("c").items[0]?.status).toBe("interrupted");
    expect(db.history("c", "search", "recoverable")).toMatchObject([
      { id: "legacy" },
    ]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true });
  }
});

it("reads again the reference of a page saved without it, from the result still recorded", () => {
  const db = create();
  const visual = { kind: "widget", sha256: "e".repeat(64), width: 916, height: 230, posters: {}, title: "Widget" };
  // As Grok records an MCP call: the tool's text inside its own wrapper.
  const wrapped = JSON.stringify({ type: "MCP", tool_name: "show_widget", server_name: "cadrega_canvas", output: { OkayOutput: JSON.stringify({ shown: true, visual }) } });
  const call = (id: string, activity: object, output: string, status: "completed" | "failed" = "completed"): Event[] => [
    { type: "item.start", item: { id, conversationId: "c", runId: "r", kind: "tool", title: id, text: "", status: "running", provider: "grok", activity } as never },
    { type: "item.part", conversationId: "c", itemId: id, part: { id: "body", kind: "output", format: "json" }, operation: "replace", baseRevision: 0, revision: 1, text: output },
    { type: "item.complete", conversationId: "c", itemId: id, status },
  ];
  const shown = { kind: "mcp", server: "cadrega_canvas", tool: "cadrega_canvas__show_widget" };
  db.append([
    { type: "conversation", conversation },
    ...call("widget", shown, wrapped),
    ...call("failed", shown, wrapped, "failed"),
    ...call("other", { kind: "mcp", server: "someone_else", tool: "someone_else__show_widget" }, wrapped),
    ...call("unread", shown, "Shown"),
  ]);
  const read = Object.fromEntries(db.page("c").items.map((i) => [i.id, i.visual]));
  expect(read).toEqual({ widget: visual, failed: undefined, other: undefined, unread: undefined });
});

it("reads a call through the gate saved as the gate's as the call it made, and the page it showed", () => {
  const db = create();
  const visual = { kind: "widget", sha256: "c".repeat(64), width: 729, height: 876, posters: {}, title: "Gatti" };
  const shown = JSON.stringify({ shown: true, visual, note: "Shown in the chat above your final answer" });
  // As Cadrega 3.5.3 saved agy's record of a call through the gate (2026-12-18): the gate's own activity.
  const gateActivity = { kind: "mcp", server: "cadrega_tools", tool: "call" };
  const record = (inner: object) => JSON.stringify({ Arguments: inner, ServerName: "cadrega_tools", ToolName: "call" }, null, 2);
  const call = (id: string, activity: object, input: string, status: "completed" | "failed" = "completed"): Event[] => [
    { type: "item.start", item: { id, conversationId: "c", runId: "r", kind: "tool", title: "MCP Tool call", text: "", status: "running", provider: "antigravity", activity } as never },
    { type: "item.part", conversationId: "c", itemId: id, part: { id: "input", kind: "input", format: "json" }, operation: "replace", baseRevision: 0, revision: 1, text: input },
    { type: "item.part", conversationId: "c", itemId: id, part: { id: "output", kind: "output", format: "text" }, operation: "replace", baseRevision: 0, revision: 1, text: shown },
    { type: "item.complete", conversationId: "c", itemId: id, status },
  ];
  const args = { sourcePath: "/tmp/cats.html", title: "Gatti" };
  // An inline HTML widget larger than VISIBLE_TEXT_LIMIT / 2 so parts.page() trims its input to the tail.
  const bigInput = record({ arguments: { html: `<p>${"x".repeat(20_000)}</p>`, title: "Big" }, server: "cadrega_canvas", tool: "show_widget" });
  const camelInput = JSON.stringify({ serverName: "cadrega_tools", toolName: "call", arguments: { server: "cadrega_canvas", tool: "show_widget", arguments: JSON.stringify(args) } });
  db.append([
    { type: "conversation", conversation },
    ...call("cats", gateActivity, record({ arguments: args, server: "cadrega_canvas", tool: "show_widget" })),
    ...call("text", gateActivity, record({ arguments: JSON.stringify(args), server: "cadrega_canvas", tool: "canvas_show" })),
    ...call("big", gateActivity, bigInput),
    ...call("camel", gateActivity, camelInput),
    ...call("broken", gateActivity, "{not valid json"),
    ...call("read", gateActivity, record({ arguments: { pageId: "p" }, server: "cadrega_canvas", tool: "page_read" })),
    ...call("forged", gateActivity, record({ arguments: args, server: "cadrega_canvas", tool: "x__show_widget" })),
    ...call("failed", gateActivity, record({ arguments: args, server: "cadrega_canvas", tool: "show_widget" }), "failed"),
    ...call("other", { kind: "mcp", server: "someone_else", tool: "call" }, JSON.stringify({ arguments: args, server: "cadrega_canvas", tool: "show_widget" })),
  ]);
  const read = Object.fromEntries(db.page("c").items.map((i) => [i.id, { call: `${i.activity?.server} ${i.activity?.tool}`, visual: i.visual }]));
  expect(read).toEqual({
    cats: { call: "cadrega_canvas show_widget", visual },
    text: { call: "cadrega_canvas canvas_show", visual },
    big: { call: "cadrega_canvas show_widget", visual },
    camel: { call: "cadrega_canvas show_widget", visual },
    broken: { call: "cadrega_tools call", visual: undefined },
    read: { call: "cadrega_canvas page_read", visual: undefined },
    forged: { call: "cadrega_tools call", visual: undefined },
    failed: { call: "cadrega_canvas show_widget", visual: undefined },
    other: { call: "someone_else call", visual: undefined },
  });
  // Read-back never mutates the stored SQLite rows.
  expect(db.page("c").items.find((i) => i.id === "big")?.visual).toEqual(visual);
  const rawStored = (db as any).db.prepare("SELECT detail FROM items WHERE id=?").get("cats");
  expect(JSON.parse(String(rawStored.detail)).activity).toEqual(gateActivity);
});

it("reads a closed legacy item as an unknown turn and a pre-budget Bot group as stored", () => {
  const db = create();
  const early = { ...conversation, runId: null, group: { members: ["bot"], createdBy: "me" } };
  db.append([{ type: "conversation", conversation: early as Conversation }, item("legacy-item")]);
  db.recover();
  expect(db.turns("c")[0]?.status).toBe("unknown");
  // The installed read returns the stored group: no budget is added on the way out.
  expect(db.conversation("c")?.group).toEqual({ members: ["bot"], createdBy: "me" });
});

it.each(["[]", "0", '""', "{}"])("still projects an item patch against historical JSON detail %s and null native data", (detail) => {
  const sql = new DatabaseSync(":memory:");
  const db = new Database(sql);
  try {
    db.append([{ type: "conversation", conversation }, item("old")]);
    sql.prepare("UPDATE items SET detail=?,native='null' WHERE id='old'").run(detail);
    db.append([{type:"item.update",conversationId:"c",itemId:"old",patch:{title:"Patched"}}]);
    expect(sql.prepare("SELECT title,native FROM items WHERE id='old'").get()).toMatchObject({title:"Patched",native:"{}"});
  } finally { db.close(); }
});

it("uses the partial indexes for branch history, recovery and both fold selections", () => {
  const sql = new DatabaseSync(":memory:");
  const db = new Database(sql);
  const spy = vi.spyOn(sql, "prepare");
  try {
    db.workspaceBranches();
    db.recover();
    db.foldJournal(1000);
    const reads = spy.mock.calls.map(([text]) => text);
    spy.mockRestore();
    const plans = reads.filter(text => /workspace_diffs WHERE|turns WHERE status='running'|FROM turns t WHERE end_seq/.test(text))
      .map(text => sql.prepare("EXPLAIN QUERY PLAN " + text).all().map(row => row.detail).join(" "));
    expect(plans).toHaveLength(5);
    expect(plans.join(" ")).not.toContain("TEMP B-TREE");
    expect(plans).toEqual(expect.arrayContaining([
      expect.stringContaining("USING INDEX workspace_branches"),
      expect.stringContaining("USING INDEX workspace_other"),
      expect.stringContaining("USING INDEX turns_running"),
      expect.stringContaining("USING INDEX turns_finished (end_seq>?)"),
    ]));
    expect(plans.filter(p => p.includes("USING INDEX turns_finished (end_seq>?)"))).toHaveLength(2);
  } finally { spy.mockRestore(); db.close(); }
});

it("resolves tied fold keys in rowid order and wraps for older turns inserted during a pass", () => {
  const sql = new DatabaseSync(":memory:");
  const db = new Database(sql);
  try {
    sql.exec(`
      INSERT INTO turns VALUES('b','c','b','completed',5,9,NULL,'{}'),('a','c','a','failed',4,9,NULL,'{}');
      CREATE TRIGGER earlier AFTER INSERT ON journal_folds WHEN NEW.turn_id='b'
      BEGIN INSERT INTO turns VALUES('old','c','old','interrupted',1,3,NULL,'{}'); END;
    `);
    expect(db.foldJournal(1000)).toEqual({ turns: 3, removed: 0, more: false });
    expect(sql.prepare("SELECT turn_id FROM journal_folds ORDER BY rowid").all().map(r => r.turn_id)).toEqual(["b", "a", "old"]);
    expect(db.foldJournal(1000).turns).toBe(0);
  } finally { db.close(); }
});

it("resumes after a failed fold transaction and never folds through a lineage cut", () => {
  const sql = new DatabaseSync(":memory:");
  const db = new Database(sql);
  try {
    sql.exec(`
      INSERT INTO turns VALUES('cut','c','one','completed',1,3,NULL,'{}'),
        ('bad','c','two','completed',4,6,NULL,'{}'), ('next','c','three','completed',7,9,NULL,'{}');
      INSERT INTO lineage VALUES('child','c',2);
      CREATE TRIGGER reject_fold BEFORE INSERT ON journal_folds WHEN NEW.turn_id='bad' AND NEW.removed>=0
      BEGIN SELECT RAISE(ABORT,'rollback'); END;
    `);
    expect(() => db.foldJournal(1000)).toThrow("rollback");
    expect(db.foldJournal(1000)).toEqual({ turns: 1, removed: 0, more: false });
    expect(sql.prepare("SELECT * FROM journal_folds ORDER BY rowid").all()).toEqual([
      { turn_id: "cut", removed: -1 }, { turn_id: "bad", removed: -1 }, { turn_id: "next", removed: 0 },
    ]);
  } finally { db.close(); }
});

it("prepares the admission, journal and delta statements once across batches", () => {
  const sql = new DatabaseSync(":memory:");
  const db = new Database(sql);
  const spy = vi.spyOn(sql, "prepare");
  try {
    db.ingest([item("i")]);
    for (const text of ["one", "two", "three"])
      db.ingest([{ type: "item.delta", conversationId: "c", itemId: "i", text }]);
    const reads = spy.mock.calls.map(([text]) => text);
    for (const prefix of ["SELECT data FROM event_ingress", "INSERT OR IGNORE INTO event_ingress",
      "SELECT sequence,data FROM event_ingress", "DELETE FROM event_ingress", "SELECT seq,data FROM events",
      "INSERT INTO events", "UPDATE items SET text=text||", "UPDATE conversation_stats SET characters"])
      expect(reads.filter(text => text.startsWith(prefix)), prefix).toHaveLength(1);
    expect(db.page("c").items[0]?.text).toBe("onetwothree");
  } finally { spy.mockRestore(); db.close(); }
});
