import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LegacyArchive } from "./fixtures/legacy-archive";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { Database } from "./database";
import { InvalidStorageRow } from "./decode";
import { registerSqlField, sqlField } from "./sql-field";

it("keeps SQLite's historical extraction semantics, including JSON5, JSONB and null", () => {
  const sql = new DatabaseSync(":memory:");
  try {
    sql.exec("CREATE TABLE items(id TEXT PRIMARY KEY,detail)");
    registerSqlField(sql);
    const put = sql.prepare("INSERT OR REPLACE INTO items VALUES('key',?)");
    const read = sql.prepare(
      `SELECT json_extract(detail,'$.value') AS installed,${sqlField("items", "value")} AS current FROM items`,
    );
    for (const input of [
      null,
      "null",
      "{}",
      "42",
      "[]",
      '{"value":false}',
      "{value:'historical',}",
      '{"value":{"nested":1}}',
      sql.prepare("SELECT jsonb('{value:34}') AS b").get()!.b!,
    ]) {
      put.run(input);
      const row = read.get()!;
      expect(row.current).toEqual(row.installed);
    }
  } finally {
    sql.close();
  }
});

it("names SQL field failures at the physical key on an actual read request", () => {
  const sql = new DatabaseSync(":memory:"),
    db = new Database(sql);
  try {
    sql
      .prepare("INSERT INTO workspace_diffs VALUES('run','c','t',?)")
      .run("private malformed text");
    expect(() => db.workspaceBranches()).toThrow(
      expect.objectContaining({ table: "workspace_diffs", key: "run" }),
    );
    try {
      db.workspaceBranches();
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidStorageRow);
      expect(String(error)).not.toContain("private malformed text");
    }
  } finally {
    db.close();
  }
});

it("indexes an existing archive repeatedly and defers bad diffs to the addressed read", () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-branch-index-"));
  const file = join(dir, "old.sqlite");
  try {
    const old = new LegacyArchive(file);
    try {
      const insert = old.db.prepare("INSERT INTO workspace_diffs VALUES(?,'c','t',?)");
      insert.run("bad", "{broken");
      insert.run("missing", "{}");
      insert.run("plain", JSON.stringify({ environment: { worktree: "/repo", branch: "topic" }, updatedAt: 1 }));
      insert.run("five", "{environment:{worktree:'/repo',branch:'topic'},updatedAt:2,}");
    } finally { old.close(); }
    const result = (at: number) => [{ conversationId: "c", worktree: "/repo", branch: "topic", at }];
    for (let open = 0; open < 2; open++) {
      const sql = new DatabaseSync(file);
      const db = new Database(sql);
      try {
        expect(sql.prepare("PRAGMA synchronous").get()?.synchronous).toBe(2);
        expect(sql.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
        if (!open) {
          expect(() => db.workspaceBranches()).toThrow(expect.objectContaining({ table: "workspace_diffs", key: "bad" }));
          sql.exec("DELETE FROM workspace_diffs WHERE run_id='bad'");
          expect(db.workspaceBranches()).toEqual(result(2));
          sql.exec("INSERT INTO workspace_diffs VALUES('bad-blob','c','t',x'1c01')");
          expect(() => db.workspaceBranches()).toThrow(expect.objectContaining({ table: "workspace_diffs", key: "bad-blob" }));
          sql.exec("DELETE FROM workspace_diffs WHERE run_id='bad-blob'");
          sql.prepare("INSERT INTO workspace_diffs VALUES('blob','c','t',jsonb(?))")
            .run("{environment:{worktree:'/repo',branch:'topic'},updatedAt:3}");
        }
        expect(db.workspaceBranches()).toEqual(result(3));
        expect(sql.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
      } finally { db.close(); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
