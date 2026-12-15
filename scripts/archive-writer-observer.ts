import { AsyncLocalStorage } from "node:async_hooks";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, vi } from "vitest";
import { Engine } from "../packages/core/src/engine";
import { Database } from "../packages/persistence/src/database";
import { lintRow as storedRow } from "../packages/persistence/src/lint/shapes";
import { lintIngress as ingressEvent } from "../packages/persistence/src/lint/events";
import type { Conversation, ForkOperation, Turn } from "@cadrega/contracts";
import type { Writer } from "./archive-writer-inventory";

const publication = new AsyncLocalStorage<Writer>();
const tables = [
  "conversations",
  "turns",
  "fork_operations",
  "outbox",
  "pending_questions",
] as const;
type Table = (typeof tables)[number];
const directories = new WeakSet<DatabaseSync>();
function attach(sql: DatabaseSync) {
  if (directories.has(sql)) return;
  sql.exec(
    "CREATE TEMP TABLE writer_receipts(seq INTEGER PRIMARY KEY, t TEXT, k TEXT, data TEXT)",
  );
  for (const table of tables)
    for (const event of ["INSERT", "UPDATE"])
      sql.exec(`CREATE TEMP TRIGGER watch_${table}_${event} AFTER ${event} ON main.${table}
      BEGIN INSERT INTO writer_receipts(t,k,data) VALUES('${table}',NEW.id,NEW.data); END`);
  directories.add(sql);
}

function classify(table: Table, key: string, raw: unknown) {
  if (table === "turns")
    return ["turn-" + storedRow<Turn>(table, key, raw).status];
  if (table === "fork_operations")
    return ["fork-" + storedRow<ForkOperation>(table, key, raw).phase];
  if (table !== "conversations") {
    storedRow(table, key, raw);
    return [table === "outbox" ? "outbox" : "question"];
  }
  const c = storedRow<Conversation>(table, key, raw);
  const marks = [];
  if (c.bot) marks.push("bot");
  if (c.group) marks.push("group");
  if (c.inbox?.length) marks.push("inbox");
  if (c.scores?.length) marks.push("score");
  if (c.orchestra?.held) marks.push("report-held");
  const report = c.orchestra?.report;
  if (report)
    marks.push("report-" + (report.unstarted ? "unstarted" : report.status));
  return marks;
}

const observed = new Set<string>();
function capture<T>(
  db: Database,
  writer: Writer | undefined,
  operation: () => T,
): T {
  const sql = (db as unknown as { db: DatabaseSync }).db;
  attach(sql);
  const before = Number(
    sql.prepare("SELECT coalesce(max(seq),0) AS n FROM writer_receipts").get()!
      .n,
  );
  const result = operation();
  for (const row of sql
    .prepare("SELECT t,k,data FROM writer_receipts WHERE seq>?")
    .iterate(before)) {
    for (const kind of classify(row.t as Table, String(row.k), row.data)) {
      const label = (writer ?? "fixture") + "--" + kind;
      if (!observed.has(label)) {
        observed.add(label);
        writeFileSync(join(process.env.CADREGA_TEST_WRITER_KINDS!, label), "");
      }
    }
  }
  sql.prepare("DELETE FROM writer_receipts WHERE seq>?").run(before);
  return result;
}

const { append, forkHistory, recover } = Database.prototype;
const flush = Engine.prototype.flush;
beforeAll(() => {
  vi.spyOn(Engine.prototype, "flush").mockImplementation(function (
    this: Engine,
  ) {
    return publication.run("Engine.flush", () => flush.call(this));
  });
  vi.spyOn(Database.prototype, "append").mockImplementation(function (
    this: Database,
    events,
  ) {
    return capture(this, publication.getStore(), () => {
      const saved = append.call(this, events);
      const read = (this as unknown as { db: DatabaseSync }).db.prepare(
        "SELECT seq,event_id,data FROM events WHERE seq=?",
      );
      for (const event of saved) {
        const row = read.get(event.seq)!;
        ingressEvent(row.seq, row.event_id, row.data);
      }
      return saved;
    });
  });
  vi.spyOn(Database.prototype, "forkHistory").mockImplementation(function (
    this: Database,
    ...args
  ) {
    return publication.run("Database.forkHistory", () =>
      capture(this, "Database.forkHistory", () =>
        forkHistory.apply(this, args),
      ),
    );
  });
  vi.spyOn(Database.prototype, "recover").mockImplementation(function (
    this: Database,
    ...args
  ) {
    return publication.run("Database.recover", () =>
      capture(this, "Database.recover", () => recover.apply(this, args)),
    );
  });
});
afterAll(() => vi.restoreAllMocks());
