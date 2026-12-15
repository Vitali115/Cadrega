import { pairlessRow } from "./wire4.mjs";
import { createHash } from "node:crypto";
import {
  chat,
  diff,
  eventOf,
  events,
  item,
  message,
  operation,
  prepareEvent,
  question,
  session,
  sibling,
  stamp,
  turn,
  variants,
} from "./samples.mjs";

const held = {
  id: "part",
  kind: "text",
  format: "text",
  label: "label",
  text: "content",
  revision: 1,
  ord: 1,
  seq: 1,
};
const activation = { nativeItemId: "native", prompt: "hello" };
const fields = {
  "conversations.data": chat,
  "turns.data": turn,
  "pending_questions.data": question,
  "outbox.data": message,
  "session_bindings.data": session,
  "fork_operations.data": operation,
  "workspace_diffs.data": diff,
  "executions.data": { command: "echo", tokens: 1 },
  "activations.data": activation,
  "items.native": { itemId: "native" },
  "items.detail": { activity: { kind: "command" } },
  "items.attachments": [],
  "item_versions.native": { itemId: "native" },
  "item_versions.detail": { activity: { kind: "command" } },
  "item_versions.attachments": [],
  "item_versions.parts": [held],
  "item_overrides.native": { itemId: "native" },
  "item_overrides.detail": { activity: { kind: "command" } },
  "history_reads.data": stamp(eventOf("history.read"), "history"),
  "context_snapshots.data": { bindingId: "s", nativeSessionId: "n" },
  "events.data": stamp(eventOf("turn.started"), "saved"),
  "event_ingress.data": stamp(eventOf("turn.started"), "admitted"),
};

export const families = [
  ...Object.keys(events).map((type) => "replay/" + type),
  "owners/turns.data",
  ...Object.keys(fields).map((name) => "read/" + name),
  ...[
    "conversations.data",
    "turns.data",
    "outbox.data",
    "workspace_diffs.data",
    "fork_operations.data",
    "items.detail",
  ].map((name) => "recover/" + name),
];
export function* cases(family) {
  const [op, name] = family.split("/");
  if (family === "read/turns.data") {
    const extras = {
      "unused deeply nested field": "[".repeat(12000) + "0" + "]".repeat(12000),
      "deep objects": '{"child":'.repeat(12000) + "0" + "}".repeat(12000),
      "very long string": JSON.stringify("a".repeat(128000)),
      "very long array": "[" + "0,".repeat(32767) + "1]",
      "positive overflow": "1e400", "negative overflow": "-1e400", underflow: "1e-400",
      "negative zero": "-0", "integer past precision": "9007199254740993",
      "lone surrogate": '"\\ud800"', "prototype key": '{"__proto__":{"id":9}}',
      "constructor key": '{"constructor":1}', "serializer key": '{"toJSON":true}',
      "duplicate keys": '{"key":1,"key":2}',
    };
    for (const [label, extra] of Object.entries(extras))
      yield [label, JSON.stringify(turn).slice(0,-1) + ',"extra":' + extra + "}"];
  }
  if (family === "owners/turns.data") {
    // Each pair goes through separate real JSON parses, as in the installed recovery Map.
    const pairs = {
      "opposite infinities": ["1e400", "-1e400"], "same infinity": ["-1e400", "-1e999"],
      "signed zero": ["-0", "0"], underflow: ["1e-400","0"],
      "rounded integers": ["9007199254740993","9007199254740992"],
      "distinct integers": ["9007199254740994","9007199254740992"],
      "number and string": ["1", '"1"'], "boolean and string": ["true", '"true"'],
      "null and missing": ["null", null], "both missing": [null,null],
      "separate arrays": ["[]","[]"], "separate objects": ["{}","{}"],
      "lone surrogates": ['"\\ud800"', '"\\ud801"'], "same lone surrogate": ['"\\ud800"','"\\ud800"'],
      "embedded NUL": ['"a\\u0000b"','"a"'],
    };
    yield* Object.entries(pairs);
    return;
  }
  yield* variants(
    op === "replay" ? stamp(eventOf(name), "admitted") : fields[name],
  );
}

export function readTrial(db, name, raw) {
  const sql = db.db;
  const [table, column] = name.split(".");
  const first = stamp(
    {
      type: "conversation",
      conversation: {
        id: "c",
        cwd: "/fixture",
        title: "Target",
        provider: "demo",
        updatedAt: 1,
      },
    },
    "seed",
  );
  db.append([first]);
  switch (table) {
    case "event_ingress":
      sql
        .prepare(
          "INSERT INTO event_ingress(event_id,data) VALUES('admitted',?)",
        )
        .run(raw);
      return () => db.replayIngress();
    case "context_snapshots":
      sql
        .prepare(
          "INSERT INTO session_bindings VALUES('s','c','demo','demo:default','/fixture',1,1,?)",
        )
        .run(JSON.stringify(session));
      sql.prepare("INSERT INTO context_snapshots VALUES('s',?)").run(raw);
      return () => db.contextView("c");
    case "history_reads":
      sql.prepare("INSERT INTO history_reads VALUES(1,'c','s',?)").run(raw);
      return () => db.reads("s");
    case "events":
      sql.prepare("UPDATE events SET data=?").run(raw);
      return () => db.journal("c");
    case "conversations":
      sql.prepare("UPDATE conversations SET data=? WHERE id='c'").run(raw);
      return () => db.conversation("c");
    case "pending_questions":
      sql.prepare("INSERT INTO pending_questions VALUES('q',?)").run(raw);
      return () => db.questions();
    case "outbox":
      sql.prepare("INSERT INTO outbox VALUES('m','queued',?)").run(raw);
      return () => db.outbox();
    case "turns":
      sql
        .prepare(
          "INSERT INTO turns(id,conversation_id,run_id,start_seq,end_seq,status,data) VALUES('t','c','r',1,NULL,'running',?)",
        )
        .run(raw);
      return () => db.turns("c");
    case "session_bindings":
      sql
        .prepare(
          "INSERT INTO session_bindings VALUES('s','c','demo','demo:default','/fixture',1,1,?)",
        )
        .run(raw);
      return () => db.session("c", "demo", "/fixture");
    case "workspace_diffs":
      sql.prepare("INSERT INTO workspace_diffs VALUES('r','c','t',?)").run(raw);
      return () => db.workspaceDiff("c", "r");
    case "fork_operations":
      sql.prepare("INSERT INTO fork_operations VALUES('op','c',?)").run(raw);
      return () => db.forkOperation("op");
    case "executions":
    case "activations":
      sql
        .prepare(
          "INSERT INTO executions VALUES('x','c','r','agent','name',NULL,'running',1,NULL,1,1,NULL,?)",
        )
        .run(table === "executions" ? raw : "{}");
      sql
        .prepare(
          "INSERT INTO activations VALUES('i','x','c','r','running',1,NULL,0,NULL,?)",
        )
        .run(table === "activations" ? raw : "{}");
      return () => db.executions("c");
    case "items":
      db.append([stamp(eventOf("item.start"), "item")]);
      sql.prepare(`UPDATE items SET ${column}=? WHERE id='i'`).run(raw);
      return () => db.page("c");
    case "item_versions":
    case "item_overrides": {
      db.append([stamp(eventOf("item.start"), "item")]);
      const cut = Number(
        sql.prepare("SELECT max(seq) AS n FROM events").get().n,
      );
      sql
        .prepare(
          "INSERT INTO turns(id,conversation_id,run_id,start_seq,end_seq,status,data) VALUES('t','c','r',1,?,'completed',?)",
        )
        .run(
          cut,
          JSON.stringify({
            ...turn,
            status: "completed",
            startSeq: 1,
            endSeq: cut,
          }),
        );
      sql.prepare("INSERT INTO lineage VALUES('fork','c',?)").run(cut);
      db.append([
        stamp(
          {
            type: "item.update",
            conversationId: "c",
            itemId: item.id,
            patch: { title: "Updated" },
          },
          "updated",
        ),
      ]);
      if (table === "item_versions") {
        const changed = sql
          .prepare(`UPDATE item_versions SET ${column}=?`)
          .run(raw);
        if (!changed.changes)
          throw Error("fixture did not freeze the source item");
      } else {
        sql
          .prepare("INSERT INTO item_overrides VALUES('fork','i',NULL,?,?,1)")
          .run(
            column === "native" ? raw : "{}",
            column === "detail" ? raw : "{}",
          );
      }
      return () => db.page("fork");
    }
    default:
      throw new Error("Missing read fixture: " + name);
  }
}

// Normalize only generated envelope IDs/times. Preserve JSON types, columns, row counts and
// every application-owned table, including pending ingress. SQLite's regenerated FTS pages
// and its internal counter tables are implementation details rather than journal records.
// A typed canonical form: every value carries its type, so a tag can never equal a stored value
// (a literal {"oracleNumber":"Infinity"} is not Infinity); object keys are sorted; long chains of
// one-child objects or singleton arrays are kept as their depth and leaf (lossless).
function canonical(value) {
  if (value === undefined) return { u: 1 };
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return "s" + value;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0) ? value : { n: Object.is(value, -0) ? "-0" : String(value) };
  if (typeof value === "bigint") return { b: String(value) };
  if (value instanceof Uint8Array) return { x: Buffer.from(value).toString("hex") };
  if (Array.isArray(value)) {
    let inner = value, depth = 0;
    while (Array.isArray(inner) && inner.length === 1) { depth++; inner = inner[0]; }
    if (depth > 100) return { singletons: depth, leaf: canonical(inner) };
    return { a: value.map(canonical) };
  }
  if (typeof value === "object") {
    if (Object.hasOwn(value, "child")) {
      let inner = value, depth = 0;
      while (inner && typeof inner === "object" && Object.keys(inner).length === 1 && Object.hasOwn(inner, "child")) { depth++; inner = inner.child; }
      if (depth > 100) return { children: depth, leaf: canonical(inner) };
    }
    return { o: Object.keys(value).sort().map((k) => [k, canonical(value[k])]) };
  }
  return { f: typeof value };
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function normalize(row) {
  // Wire 4's declared departure (wire4.mjs): a chat's record is compared without its pair.
  const result = pairlessRow({ ...row });
  for (const [column, value] of Object.entries(result)) {
    if (column === "event_id" && uuid.test(value))
      result[column] = "<generated>";
    if (
      typeof value !== "string" ||
      !["data", "native", "detail", "attachments", "parts"].includes(column)
    )
      continue;
    try {
      const body = JSON.parse(value);
      let raw = value;
      if (body && typeof body === "object" && uuid.test(body.eventId)) {
        raw = raw.split(body.eventId).join("<generated>");
        body.eventId = "<generated>";
      }
      // The raw bytes too: SQLite reads the first of two equal keys, JSON.parse the last.
      result[column] = { json: body, raw };
    } catch {
      result[column] = { raw: value };
    }
  }
  return canonical(result);
}
export const sameResult = (a, b) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
export const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function durable(db) {
  const rows = {};
  for (const { name } of db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'item_search%' ORDER BY name",
    )
    .all()) {
    const values = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
    if (values.length) rows[name] = values.map(normalize);
  }
  return rows;
}

// Determine the separate physical-identity outcome from the input before either build acts.
function recoveryIdentity(name, before) {
  const table = name.split(".")[0];
  const copies = {
    pending_questions: { "approval.id": "id" },
    session_bindings: { bindingId: "id", conversationId: "conversation_id" },
    conversations: { id: "id" },
    turns: {
      id: "id",
      conversationId: "conversation_id",
      runId: "run_id",
      sessionBindingId: "session_binding_id",
    },
    workspace_diffs: {
      conversationId: "conversation_id",
      runId: "run_id",
      turnId: "turn_id",
    },
    fork_operations: { id: "id", "conversation.id": "conversation_id" },
    outbox: { id: "id" },
  };
  for (const row of before[table] ?? []) {
    for (const [path, column] of Object.entries(copies[table] ?? {})) {
      const value = path
        .split(".")
        .reduce((parent, k) => parent?.[k], row.data?.json);
      if (value !== undefined && value !== row[column])
        return [
          table,
          String(row[table === "workspace_diffs" ? "run_id" : "id"]),
        ];
    }
  }
}
export function runCase(Database, family, raw) {
  const db = new Database(":memory:", () => {});
  try {
    const sql = db.db,
      [op, name] = family.split("/");
    let act;
    if (op === "replay") {
      prepareEvent(db, name);
      const put = sql.prepare(
        "INSERT INTO event_ingress(event_id,data) VALUES(?,?)",
      );
      put.run("sibling", JSON.stringify(stamp(sibling, "sibling")));
      put.run("admitted", raw);
      act = () => db.replayIngress();
    } else if (op === "owners") {
      const [owner, reference] = raw;
      const field = (name, text) => text === null ? "" : JSON.stringify(name) + ":" + text + ",";
      sql.prepare("INSERT INTO conversations VALUES('chat',?,1)").run("{" + field("id", owner) + '"title":"synthetic","cwd":"/fixture","updatedAt":1,"provider":"demo","runId":null,"state":"idle"}');
      sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('turn','chat','run','running',1,1,?)")
        .run("{" + field("conversationId", reference) + '"id":"turn","runId":"run","status":"running"}');
      act = () => db.recover();
    } else {
      act = readTrial(db, name, raw);
      if (op === "recover") {
        if (name === "items.detail")
          sql.exec(
            "UPDATE conversations SET data=json_set(data,'$.runId','r')",
          );
        act = () => db.recover();
      }
    }
    const before = op === "recover" || op === "read" ? durable(sql) : undefined;
    let result;
    let status = "completed",
      reason;
    try {
      result = act();
    } catch (error) {
      status = "threw";
      reason = error;
    }
    return {
      status,
      reason,
      result:
        op === "read" && status === "completed" ? canonical(result) : undefined,
      before,
      identity: before ? recoveryIdentity(name, before) : undefined,
      rows: durable(sql),
    };
  } finally {
    db.close();
  }
}
