import { eventOf, stamp } from "./samples.mjs";

// Each physical record and its potential victim have distinct bytes. The same setup is
// used to record and reproduce the installed behavior, including a wrong destination.
const members = {
  conversations: ["id"],
  turns: ["id", "conversationId", "runId", "sessionBindingId"],
  pending_questions: ["approval.id"],
  outbox: ["id"],
  session_bindings: ["bindingId", "conversationId"],
  fork_operations: ["id", "conversation.id"],
  workspace_diffs: ["runId", "conversationId", "turnId"],
};
export const identities = Object.entries(members).flatMap(([table, fields]) =>
  fields.map((f) => table + "." + f),
);
export function identityTrial(Database, family, pending = false) {
  const [table, ...parts] = family.split("."),
    field = parts.join(".");
  const warnings = [];
  const db = new Database(
    ":memory:",
    () => {},
    (issue) => warnings.push(issue.details),
  );
  const sql = db.db;
  try {
    const key = table === "workspace_diffs" ? "run_id" : "id";
    const chat = (id) => ({
      id,
      provider: "demo",
      cwd: "/fixture",
      title: id,
      updatedAt: 1,
      createdAt: 1,
      state: "idle",
      runId: null,
    });
    db.append(
      ["a", "b"].map((id) =>
        stamp({ type: "conversation", conversation: chat(id) }, "seed-" + id),
      ),
    );
    const prefix = {
      conversations: "",
      turns: "t-",
      pending_questions: "q-",
      outbox: "m-",
      session_bindings: "s-",
      fork_operations: "op-",
      workspace_diffs: "r-",
    }[table];
    for (const id of ["a", "b"]) {
      const data = (body) => JSON.stringify(body);
      if (table === "turns")
        sql
          .prepare(
            "INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,session_binding_id,data) VALUES(?,?,?,'completed',1,2,?,?)",
          )
          .run(
            "t-" + id,
            id,
            "r-" + id,
            "s-" + id,
            data({
              ...eventOf("turn.started").turn,
              id: "t-" + id,
              conversationId: id,
              runId: "r-" + id,
              sessionBindingId: "s-" + id,
              status: "completed",
            }),
          );
      if (table === "pending_questions")
        sql.prepare("INSERT INTO pending_questions VALUES(?,?)").run(
          "q-" + id,
          data({
            approval: { id: "q-" + id, conversationId: id, questions: [] },
          }),
        );
      if (table === "outbox")
        sql.prepare("INSERT INTO outbox VALUES(?,'queued',?)").run(
          "m-" + id,
          data({
            id: "m-" + id,
            conversationId: id,
            state: "queued",
            revision: 1,
          }),
        );
      if (table === "fork_operations")
        sql
          .prepare("INSERT INTO fork_operations VALUES(?,?,?)")
          .run(
            "op-" + id,
            id,
            data({ id: "op-" + id, phase: "ready", conversation: chat(id) }),
          );
      if (table === "session_bindings")
        sql
          .prepare(
            "INSERT INTO session_bindings VALUES(?,?,'demo','demo:default','/fixture',1,1,?)",
          )
          .run(
            "s-" + id,
            id,
            data({ bindingId: "s-" + id, conversationId: id }),
          );
      if (table === "workspace_diffs")
        sql.prepare("INSERT INTO workspace_diffs VALUES(?,?,?,?)").run(
          "r-" + id,
          id,
          "t-" + id,
          data({
            runId: "r-" + id,
            conversationId: id,
            turnId: "t-" + id,
            state: "incomplete",
            revision: 1,
          }),
        );
    }
    const get = sql.prepare(`SELECT data FROM ${table} WHERE ${key}=?`),
      bad = prefix + "a",
      good = prefix + "b";
    const payload = JSON.parse(get.get(bad).data),
      other = JSON.parse(get.get(good).data);
    if (field === "approval.id") payload.approval.id = other.approval.id;
    else if (field === "conversation.id")
      payload.conversation.id = other.conversation.id;
    else payload[field] = other[field];
    if (table === "conversations")
      Object.assign(payload, {
        title: "written for A",
        runId: "r-a",
        state: "running",
      });
    sql
      .prepare(`UPDATE ${table} SET data=? WHERE ${key}=?`)
      .run(JSON.stringify(payload), bad);
    const capture = () => [get.get(bad).data, get.get(good).data];
    if (pending)
      db.stageIngress([
        stamp(
          { type: "conversation", conversation: chat("independent") },
          "prefix",
        ),
        stamp({ type: "conversation", conversation: chat("a") }, "target"),
      ]);
    const before = capture(),
      errorOf = (e) => e?.details ?? { type: e?.name };
    let error, visible;
    try {
      db.replayIngress(false);
      db.recover();
      const chats = db.list().map((c) => c.id);
      switch (table) {
        case "conversations":
          visible = chats;
          break;
        case "turns":
          visible = db.turns("a").map((t) => t.id);
          break;
        case "outbox":
          visible = db.outbox(bad).map((m) => m.id);
          break;
        case "pending_questions":
          visible = db.questions().map((q) => q.approval.id);
          break;
        case "fork_operations":
          visible = db.forkOperation(bad)?.id;
          break;
        case "workspace_diffs":
          visible = db.workspaceDiff("a", bad)?.runId;
          break;
        case "session_bindings":
          visible = db.session("a", "demo", "/fixture")?.bindingId;
          break;
      }
    } catch (e) {
      error = errorOf(e);
    }
    return {
      before,
      after: capture(),
      visible: visible ?? null,
      warnings,
      error: error ?? null,
      pending: sql
        .prepare("SELECT event_id FROM event_ingress ORDER BY sequence")
        .all()
        .map((r) => r.event_id),
      independent: !!sql
        .prepare("SELECT 1 FROM conversations WHERE id='independent'")
        .get(),
    };
  } finally {
    db.close();
  }
}

export function journalAlias(Database) {
  const db = new Database(
      ":memory:",
      () => {},
      () => {},
    ),
    sql = db.db;
  try {
    const write = sql.prepare(
      "INSERT INTO event_ingress(event_id,data) VALUES(?,?)",
    );
    const event = (id, chat) =>
      stamp(
        {
          type: "conversation",
          conversation: {
            id: chat,
            title: chat,
            cwd: "/fixture",
            provider: "demo",
            state: "idle",
            updatedAt: 1,
          },
        },
        id,
      );
    write.run("prefix", JSON.stringify(event("prefix", "independent")));
    write.run("physical-A", JSON.stringify(event("payload-B", "target")));
    const ingress = () =>
      sql
        .prepare(
          "SELECT sequence,event_id,data FROM event_ingress ORDER BY sequence",
        )
        .all();
    const before = ingress();
    let failure;
    try {
      db.replayIngress(false);
    } catch (e) {
      failure = e.details ?? e.name;
    }
    return {
      before,
      after: ingress(),
      failure: failure ?? null,
      addresses: sql
        .prepare("SELECT event_id FROM events ORDER BY seq")
        .all()
        .map((r) => r.event_id),
    };
  } finally {
    db.close();
  }
}

// The offline compactor replays committed events into a scratch archive by sequence.
export function rebuildOwner(Database) {
  const db = new Database(":memory:"),
    sql = db.db;
  const chat = (id) => ({
    id,
    cwd: "/fixture",
    state: "idle",
    title: id,
    provider: "demo",
    updatedAt: 1,
  });
  try {
    db.append(
      ["b", "a"].map((id) =>
        stamp({ type: "conversation", conversation: chat(id) }, "seed-" + id),
      ),
    );
    const held = sql
      .prepare("SELECT seq,data FROM events WHERE conversation_id='a'")
      .get();
    const wrong = JSON.parse(held.data);
    wrong.conversation = { ...chat("b"), title: "published from a" };
    sql
      .prepare("UPDATE events SET data=? WHERE seq=?")
      .run(JSON.stringify(wrong), held.seq);
    const read = () =>
      sql.prepare("SELECT id,data FROM conversations ORDER BY id").all();
    const before = read();
    let failure = null;
    try {
      db.rebuild();
    } catch (error) {
      failure = error.details ?? error.name;
    }
    return {
      before,
      after: read(),
      failure,
      retained:
        sql.prepare("SELECT data FROM events WHERE seq=?").get(held.seq)
          .data === JSON.stringify(wrong),
    };
  } finally {
    db.close();
  }
}
