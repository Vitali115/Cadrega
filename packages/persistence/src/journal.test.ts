import { afterEach, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Conversation,
  Event,
  Session,
  Turn,
  ContextObservation,
} from "@cadrega/contracts";
import { journalEvent } from "../../contracts/src/journal";
import { Database } from "./database";

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn()),
);
function database(path = ":memory:") {
  const db = new Database(path);
  cleanup.push(() => db.close());
  return db;
}
const conversation: Conversation = {
  id: "c",
  cwd: "/tmp",
  title: "Test",
  provider: "codex",
  model: "selected",
  state: "running",
  runId: "r",
  updatedAt: 1,
};
const session: Session = {
  bindingId: "s",
  conversationId: "c",
  provider: "codex",
  providerInstanceId: "codex:default",
  workspace: "/tmp",
  generation: 1,
  nativeId: "native-session",
  runtimeSignature: "codex:app-server",
  model: "actual",
  lastTurnEndSeq: 0,
  legacy: false,
};
const turn: Omit<Turn, "startSeq" | "endSeq"> = {
  id: "t",
  conversationId: "c",
  runId: "r",
  selection: {
    provider: "codex",
    model: "selected",
    effort: "high",
    fast: false,
  },
  effectiveModel: null,
  workspace: "/tmp",
  providerInstanceId: "codex:default",
  sessionBindingId: null,
  sessionGeneration: null,
  status: "running",
  startedAt: 1,
  endedAt: null,
  native: {},
  checkpoint: null,
  legacy: false,
};
const context = {
  turnId: "t",
  runId: "r",
  sessionBindingId: "s",
  sessionGeneration: 1,
};
function begin(db: Database) {
  db.append([
    { type: "conversation", conversation },
    { type: "turn.started", conversationId: "c", turn },
    { type: "session.bound", conversationId: "c", session, context },
    {
      type: "item.start",
      context,
      item: {
        id: "i",
        conversationId: "c",
        runId: "r",
        turnId: "t",
        provider: "codex",
        kind: "tool",
        title: "Command",
        text: "",
        status: "running",
        native: { itemId: "native-item" },
      },
    },
  ]);
}

it("persists context by native generation, invalidates compaction, and replays without changing history", () => {
  const db = database();
  begin(db);
  const observation: ContextObservation = {
    status: "observed",
    source: "provider",
    method: "codex-last-request",
    measuredAt: 100,
    model: "actual",
    nativeSessionId: session.nativeId,
    used: 300,
    capacity: 1000,
    effectiveLimit: null,
    autoCompactThreshold: null,
    autoCompactEnabled: null,
    categories: {},
  };
  const event = journalEvent({
    type: "context.updated",
    conversationId: "c",
    context,
    observation,
  });
  if (event.type !== "context.updated") throw new Error("Unexpected event");
  db.append([event, event]);
  expect(db.contextView("c").sessions[0]?.snapshot).toMatchObject({
    used: 300,
    sessionBindingId: "s",
    sessionGeneration: 1,
  });
  expect(
    db.journal("c").filter((e) => e.type === "context.updated"),
  ).toHaveLength(1);
  expect(() =>
    db.append([
      {
        ...event,
        eventId: "bad-session",
        observation: { ...observation, nativeSessionId: "other" },
      },
    ]),
  ).toThrow("native session/turn");
  expect(() =>
    db.append([
      {
        ...event,
        eventId: "bad-turn",
        observation: { ...observation, nativeTurnId: "old" },
      },
    ]),
  ).toThrow("native session/turn");
  expect(() =>
    db.append([
      {
        ...event,
        eventId: "bad-generation",
        context: { ...context, sessionGeneration: 2 },
      },
    ]),
  ).toThrow("generation");
  db.append([
    {
      type: "context.updated",
      conversationId: "c",
      context,
      observation: {
        ...observation,
        status: "invalidated",
        source: "unknown",
        method: "compaction",
        used: null,
        categories: {},
      },
    },
  ]);
  const before = db.page("c");
  db.rebuild();
  expect(db.page("c")).toEqual(before);
  expect(db.contextView("c").sessions[0]?.snapshot?.status).toBe("invalidated");
  db.append([
    {
      type: "turn.completed",
      conversationId: "c",
      context,
      turnId: "t",
      status: "completed",
      endedAt: 200,
    },
  ]);
  expect(() => db.append([{ ...event, eventId: "late" }])).toThrow(
    "active run",
  );
  expect(db.contextView("c").activeTurn).toBeNull();
});

it("returns durable clocks for a partial transcript page and preserves them through replay", () => {
  const db = database();
  begin(db);
  db.append([
    {
      type: "item.complete",
      conversationId: "c",
      itemId: "i",
      status: "completed",
      context,
    },
    {
      type: "turn.completed",
      conversationId: "c",
      turnId: "t",
      status: "completed",
      endedAt: 12001,
      context,
    },
  ]);
  const page = db.page("c", undefined, 1);
  expect(page.turns).toHaveLength(1);
  expect(page.turns?.[0]).toMatchObject({
    runId: "r",
    startedAt: 1,
    endedAt: 12001,
    status: "completed",
  });
  expect(db.page("other").turns).toEqual([]);
  db.rebuild();
  expect(db.page("c", undefined, 1)).toEqual(page);
});
const delta = (text: string): Event => ({
  type: "item.delta",
  conversationId: "c",
  itemId: "i",
  text,
  context,
});
const complete: Event = {
  type: "item.complete",
  conversationId: "c",
  itemId: "i",
  status: "completed",
  context,
};
const finish: Event = {
  type: "turn.completed",
  conversationId: "c",
  turnId: "t",
  status: "completed",
  endedAt: 2,
  context,
};
const snapshot = (db: Database) => ({
  page: db.page("c"),
  turns: db.turns("c"),
  session: db.session("c", "codex"),
  stats: db.history("c", "stats"),
  search: db.history("c", "search", "hello"),
  reads: db.reads("s"),
  conversations: db.list(),
});

it("commits stable event identities once, preserving equal but distinct text fragments", () => {
  const db = database();
  begin(db);
  const events = [delta("hello "), delta("hello "), complete, finish].map(
    journalEvent,
  );
  const saved = db.append(events);
  const before = snapshot(db);
  expect(db.append(events)).toEqual(saved);
  expect(db.append(saved)).toEqual(saved);
  expect(snapshot(db)).toEqual(before);
  expect(db.page("c").items[0]?.text).toBe("hello hello ");
  const { eventId, ...reordered } = events[0]!;
  expect(db.append([{ eventId, ...reordered }])[0]?.seq).toBe(saved[0]?.seq);
  expect(db.journal("c")).toHaveLength(8);
});

it("rejects conflicting event identities and future schema versions atomically", () => {
  const db = database();
  begin(db);
  const first = journalEvent(delta("hello"));
  db.append([first]);
  const before = snapshot(db);
  expect(() =>
    db.append([delta("discard"), { ...first, text: "different" } as Event]),
  ).toThrow("identity reused");
  expect(() =>
    db.append([{ ...delta("future"), schemaVersion: 3 } as unknown as Event]),
  ).toThrow();
  expect(snapshot(db)).toEqual(before);
  expect(db.journal("c")).toHaveLength(5);
});

it("rebuilds journal projections including native checkpoints and exact history reads", () => {
  const db = database();
  begin(db);
  db.append([
    delta("hello 🪑à"),
    complete,
    {
      type: "turn.native",
      conversationId: "c",
      turnId: "t",
      native: { threadId: "native-session", turnId: "native-turn" },
      checkpoint: { kind: "codex-turn", id: "native-turn" },
      context,
    },
  ]);
  const access = { runId: "r", turnId: "t", sessionBindingId: "s" };
  db.history("c", "show", "", "i", 6, 10, 0, access);
  db.history("c", "search", "hello", "", 0, 10, 0, access);
  expect(db.reads("s")).toMatchObject([
    {
      type: "history.read",
      reads: [{ itemId: "i", kind: "content", offset: 6, count: 2, length: 8 }],
    },
    {
      type: "history.read",
      reads: [{ itemId: "i", kind: "excerpt", offset: null }],
    },
  ]);
  expect(db.session("c", "codex")?.lastTurnEndSeq).toBe(0);
  db.append([
    finish,
    {
      type: "conversation",
      conversation: { ...conversation, state: "completed", runId: null },
    },
  ]);
  const before = snapshot(db);
  db.rebuild();
  expect(snapshot(db)).toEqual(before);
  expect(db.turns("c")[0]).toMatchObject({
    sessionBindingId: "s",
    native: { sessionId: "native-session", turnId: "native-turn" },
    checkpoint: { kind: "codex-turn", id: "native-turn" },
  });
  expect(() => db.history("c", "show", "", "i", 0, 10, 0, access)).toThrow(
    "active session",
  );
});

it("keeps session identities immutable and rejects foreign run generations", () => {
  const db = database();
  begin(db);
  expect(() =>
    db.append([
      {
        type: "session.bound",
        conversationId: "c",
        session: { ...session, nativeId: "unexpected" },
        context,
      },
    ]),
  ).toThrow("identity cannot change");
  expect(() =>
    db.append([
      { ...delta("stale"), context: { ...context, sessionGeneration: 2 } },
    ]),
  ).toThrow("generation mismatch");
  expect(() =>
    db.append([
      { ...delta("wrong run"), context: { ...context, runId: "other" } },
    ]),
  ).toThrow("active run");
  db.append([delta("hello"), complete, finish]);
  expect(db.session("c", "codex", "/another-worktree")).toBeNull();
  expect(db.session("c", "codex", "/tmp", "codex:another-account")).toBeNull();
  expect(db.page("c").items[0]?.text).toBe("hello");
});

it("recovers interrupted turns once, retaining their binding but withholding fork checkpoints", () => {
  const db = database();
  begin(db);
  db.append([
    delta("partial"),
    {
      type: "turn.native",
      conversationId: "c",
      turnId: "t",
      native: { turnId: "native-turn" },
      checkpoint: { kind: "codex-turn", id: "native-turn" },
      context,
    },
  ]);
  db.recover();
  expect(db.turns("c")[0]).toMatchObject({
    status: "interrupted",
    checkpoint: null,
    native: { turnId: "native-turn" },
  });
  expect(db.session("c", "codex")?.nativeId).toBe("native-session");
  expect(db.page("c").items[0]!.seq).toBeLessThan(db.turns("c")[0]!.endSeq!);
  const before = snapshot(db),
    count = db.journal("c").length;
  db.recover();
  expect(snapshot(db)).toEqual(before);
  expect(db.journal("c")).toHaveLength(count);
});

it("migrates a real v4 journal without rewriting old events or inventing native turn addresses", () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-v4-"));
  cleanup.push(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "old.sqlite"),
    old = new DatabaseSync(path);
  old.exec(`CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,conversation_id TEXT NOT NULL,data TEXT NOT NULL);
    CREATE TABLE conversations(id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE items(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,run_id TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,provider TEXT NOT NULL,ord INTEGER NOT NULL,seq INTEGER NOT NULL,attachments TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE sessions(conversation_id TEXT NOT NULL,provider TEXT NOT NULL,native_id TEXT NOT NULL,watermark INTEGER NOT NULL,PRIMARY KEY(conversation_id,provider));
    CREATE TABLE conversation_stats(conversation_id TEXT PRIMARY KEY,items INTEGER NOT NULL,characters INTEGER NOT NULL,watermark INTEGER NOT NULL);
    CREATE VIRTUAL TABLE item_search USING fts5(text,content='items',content_rowid='ord'); PRAGMA user_version=4;`);
  const c = { ...conversation, state: "completed" as const, runId: null };
  const attachments = [
    { id: "file-1", name: "context.txt", size: 5, type: "text/plain" },
  ];
  const legacy: Event[] = [
    { type: "conversation", conversation: c },
    {
      type: "item.start",
      item: {
        id: "old",
        conversationId: "c",
        runId: "old-run",
        kind: "user",
        title: "You",
        text: "hello",
        status: "completed",
        provider: "codex",
        attachments,
      },
    },
    {
      type: "session",
      conversationId: "c",
      provider: "codex",
      nativeId: "native-old",
      watermark: 2,
    },
  ];
  for (const event of legacy)
    old
      .prepare("INSERT INTO events(conversation_id,data) VALUES('c',?)")
      .run(JSON.stringify(event));
  old
    .prepare("INSERT INTO conversations VALUES('c',?,1)")
    .run(JSON.stringify(c));
  old
    .prepare(
      "INSERT INTO items VALUES('old','c','old-run','user','You','hello','completed','codex',2,2,?)",
    )
    .run(JSON.stringify(attachments));
  old.exec(
    "INSERT INTO sessions VALUES('c','codex','native-old',2); INSERT INTO conversation_stats VALUES('c',1,5,2); INSERT INTO item_search(rowid,text) VALUES(2,'hello');",
  );
  old.close();
  const db = database(path);
  expect(db.page("c").items[0]).toMatchObject({
    text: "hello",
    attachments,
    native: {},
  });
  expect(db.turns("c")[0]).toMatchObject({
    legacy: true,
    status: "unknown",
    native: {},
    checkpoint: null,
    selection: { model: "" },
  });
  const inherited = db.session("c", "codex", "/tmp")!;
  expect(inherited).toMatchObject({
    legacy: true,
    nativeId: "native-old",
    lastTurnEndSeq: 2,
  });
  db.append([
    { type: "turn.started", conversationId: "c", turn },
    {
      type: "session.bound",
      conversationId: "c",
      session: inherited,
      context: { ...context, sessionBindingId: inherited.bindingId },
    },
    {
      ...finish,
      context: { ...context, sessionBindingId: inherited.bindingId },
    },
  ]);
  const before = snapshot(db);
  db.rebuild();
  expect(snapshot(db)).toEqual(before);
  const inspect = new DatabaseSync(path, { readOnly: true });
  expect(
    inspect
      .prepare("SELECT data FROM events WHERE seq<=3 ORDER BY seq")
      .all()
      .map((r) => JSON.parse(String(r.data))),
  ).toEqual(legacy);
  expect(inspect.prepare("PRAGMA user_version").get()?.user_version).toBe(15);
  inspect.close();
});

it("migrates a v5 database without inventing typed parts for previously combined tool text", () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-v5-")),
    path = join(dir, "db.sqlite");
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const previous = new Database(path);
  previous.append([
    { type: "conversation", conversation },
    { type: "turn.started", conversationId: "c", turn },
    {
      type: "item.start",
      item: {
        id: "combined",
        conversationId: "c",
        runId: "r",
        turnId: "t",
        kind: "tool",
        title: "Legacy tool",
        text: "arguments and output combined",
        status: "completed",
        provider: "codex",
      },
    },
  ]);
  const old = previous.page("c"),
    events = previous.journal("c");
  previous.close();
  const v5 = new DatabaseSync(path);
  v5.exec(
    "DROP TABLE outbox; DROP TABLE pending_questions; DROP TABLE event_ingress; DROP TABLE item_parts; DROP TABLE executions; DROP TABLE activations; DROP INDEX items_scope; DROP INDEX items_run; ALTER TABLE items DROP COLUMN scope_id; ALTER TABLE items DROP COLUMN detail; PRAGMA user_version=5;",
  );
  v5.close();
  const upgraded = database(path);
  expect(upgraded.page("c")).toEqual(old);
  expect(upgraded.journal("c")).toEqual(events);
  expect(upgraded.page("c").items[0]?.parts).toBeUndefined();
  upgraded.rebuild();
  expect(upgraded.page("c")).toEqual(old);
});
