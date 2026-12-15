import { expect, it } from "vitest";
import { inspectAddresses } from "../../../scripts/archive-addresses";
import { placed, readTurn } from "../../core/src/startup-read";
import { Database } from "./database";
import { diagnosticJSON, InvalidStorageRow } from "./decode";
import { fromStorageReply, storageReplyFailure } from "./errors";

function fixture(
  work: (db: Database, sql: import("node:sqlite").DatabaseSync) => void,
) {
  const db = new Database(":memory:");
  try {
    work(db, (db as unknown as { db: import("node:sqlite").DatabaseSync }).db);
  } finally {
    db.close();
  }
}

it("names the physical turn that failed, by asking the storage after the failure (the reply carries no key)", async () => {
  const db = new Database(":memory:");
  try {
    const sql = (db as unknown as { db: import("node:sqlite").DatabaseSync }).db;
    sql.prepare("INSERT INTO conversations VALUES('chat',?,1)").run('{"id":"chat","cwd":"/fixture","updatedAt":1}');
    sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('turn','chat','run','completed',1,1,?)")
      .run('{"id":[{"note":"fixture private bytes"}],"conversationId":"chat","runId":"run","selection":null}');
    const rows = structuredClone(db.turns("chat", undefined, 20));
    let failure;
    try {
      readTurn(rows, rows.length - 1, () => rows.at(-1)!.selection.provider, ["chat", undefined, 20]);
    } catch (error) {
      failure = storageReplyFailure(await placed(db, error));
    }
    expect(failure).toMatchObject({ kind: "row", table: "turns", key: "turn" });
    expect(JSON.stringify(failure)).not.toContain("fixture private bytes");
  } finally {
    db.close();
  }
});

it("formats only scalar identifiers and numeric keys, including in composite SQLite keys", () => {
  const values: [unknown, string][] = [
    ["id:part-1.a", "id:part-1.a"],
    ["private text", "stringa di 12 caratteri"],
    ["x".repeat(4812), "stringa di 4812 caratteri"],
    [4, "4"],
    [1.5, "1.5"],
    [-0, "-0"],
    [9007199254740993n, "9007199254740993"],
    [Uint8Array.of(1, 2, 3), "blob di 3 byte"],
    [null, "null"],
    [true, "booleano"],
    [undefined, "undefined"],
    [{ note: "private text" }, "oggetto"],
    [[{ note: "private text" }, 1, 2], "elenco di 3 elementi"],
  ];
  for (const [value, key] of values) {
    const error = new InvalidStorageRow("turns", value, "campo selection");
    expect(fromStorageReply(storageReplyFailure(error))).toMatchObject({ key });
  }
  expect(
    new InvalidStorageRow("item_versions", ["item", 7], "campo parts").key,
  ).toBe('["item",7]');
  expect(
    new InvalidStorageRow(
      "executions",
      ["chat", { note: "private text" }],
      "campo data",
    ).key,
  ).toBe('["chat","oggetto"]');
});

it("validates composite components again when a storage reply is reconstructed", () => {
  const row = {
    kind: "row" as const,
    table: "executions",
    key: '["chat","private words"]',
    // A problem crosses as its code and field (decode.ts PROBLEMS); its text is rebuilt here.
    problem: 2,
    field: "data",
  };
  expect(fromStorageReply(row)).toMatchObject({
    key: '["chat","stringa di 13 caratteri"]',
    problem: "campo data mancante o non valido",
  });
});

it("bounds a decoded diagnostic without invoking hooks, accessors or proxy traps", () => {
  let calls = 0;
  const hook = () => {
    calls++;
    throw new Error("outside budget");
  };
  for (const value of [
    { toJSON: hook },
    Object.defineProperty({}, "id", { get: hook }),
    new Proxy({}, { get: hook, getOwnPropertyDescriptor: hook, ownKeys: hook }),
    { text: "x".repeat(16385) },
    Array(257),
    { id: { toJSON: hook } },
  ])
    expect(() => diagnosticJSON(value)).toThrow();
  const circle: { pending?: unknown } = {};
  circle.pending = circle;
  expect(() => diagnosticJSON(circle)).toThrow();
  const nested = Array.from({ length: 30 }).reduce<object>(
    (v) => ({ pending: v }),
    {},
  );
  expect(() => diagnosticJSON(nested)).toThrow();
  expect(diagnosticJSON({ id: "present", toString: hook })).toEqual({
    id: "present",
  });
  expect(calls).toBe(0);
});


it("checks the same turn owner JavaScript reads past SQLite JSON1 depth and duplicate keys", () =>
  fixture((db, sql) => {
    sql
      .prepare("INSERT INTO conversations VALUES('chat',?,1)")
      .run('{"id":"chat","cwd":"/fixture","updatedAt":1}');
    const deep = "[".repeat(12000) + "0" + "]".repeat(12000);
    sql
      .prepare(
        "INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('turn','chat','run','completed',1,1,?)",
      )
      .run(
        '{"id":"turn","conversationId":"chat","conversationId":"other","runId":"run","selection":{},"extra":' +
          deep +
          "}",
      );
    sql
      .prepare(
        "INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('second','chat','r2','completed',2,2,?)",
      )
      .run(
        '{"id":"second","conversationId":"chat","conversationId":"other","runId":"r2"}',
      );
    expect(db.turns("chat")).toHaveLength(2);
    const reports: unknown[] = [];
    inspectAddresses(sql, (issue) => reports.push(issue.details));
    for (const key of ["turn", "second"])
      expect(reports).toContainEqual({
        table: "turns",
        key,
        problem: expect.stringContaining("campo conversationId"),
      });
  }));
