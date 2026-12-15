import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { setImmediate as next } from "node:timers/promises";
import { durable } from "./trials.mjs";
import { pairlessRow } from "./wire4.mjs";
import { eventOf } from "./samples.mjs";

export const startupFamilies = [
  "parent identity",
  "optional recent turn",
  "inventory cursor",
  "starter lookup rejected",
  "moving inbox lookup rejected",
  "starter malformed turn",
  "moving inbox malformed turn",
];
export async function startupTrial(Database, Engine, family) {
  if (family.startsWith("starter ") || family.startsWith("moving inbox "))
    return inboxTrial(Database, Engine, family);

  const db = new Database(":memory:", () => {});
  const sql = db.db;
  const chat = (id) => ({
    id,
    cwd: "/fixture",
    title: id,
    updatedAt: 1,
    provider: "demo",
    model: "",
    state: "idle",
    runId: null,
  });
  const parent = chat("parent"),
    child = chat("child");
  const wrongOwner = family !== "optional recent turn";
  let tracked = true;
  if (wrongOwner)
    child.orchestra = {
      parent: parent.id,
      root: parent.id,
      depth: 1,
      key: "task",
      context: "prompt",
      live: {
        runId: "prior",
        turnId: "prior-turn",
        startedAt: 1,
        by: "starter",
      },
    };
  db.append(
    (wrongOwner ? [parent, child] : [parent]).map((conversation) => ({
      type: "conversation",
      conversation,
    })),
  );
  if (wrongOwner)
    sql
      .prepare("UPDATE conversations SET data=? WHERE id=?")
      .run(JSON.stringify({ ...parent, id: child.id }), parent.id);
  else {
    const turn = {
      ...eventOf("turn.started").turn,
      id: "old-turn",
      conversationId: parent.id,
      runId: "r",
      status: "completed",
      selection: null,
    };
    sql
      .prepare(
        "INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES(?,?,?,'completed',1,1,?)",
      )
      .run(turn.id, parent.id, turn.runId, JSON.stringify(turn));
  }
  db.recover();
  const storage = Object.fromEntries(
    [
      "inventoryPage",
      "turns",
      "session",
      "questions",
      "outbox",
      "append",
      "executions",
      // D only, after a failure: the physical key of a reply's row.
      ...(typeof db.locate === "function" ? ["locate"] : []),
    ].map((key) => [key, async (...args) => db[key](...args)]),
  );
  const cursors = [];
  const repeated = new Error(
    "bounded probe observed the same inventory request twice",
  );
  storage.inventoryPage = async (after) => {
    // Repeating the same predicate on this unchanged database must return the
    // same page. Stop the baseline at the proof, without running an infinite loop.
    const cursor = typeof after === "object" ? after.after : after;
    const key = cursor && typeof cursor==="object" ? (cursor.text ? Buffer.from(cursor.value).toString() : cursor.rowid) : cursor ?? null;
    cursors.push(key);
    if (cursors.slice(0, -1).includes(key)) throw repeated;
    return db.inventoryPage(after);
  };
  const engine = new Engine(
    storage,
    {},
    {
      defaultCwd: "/fixture",
      history: () => ({ instruction: "", env: {}, revoke() {} }),
      pullRequests: {
        listeners: new Set(),
        retain(ids) {
          tracked = new Set(ids).has(parent.id);
        },
      },
    },
  );
  try {
    if (family === "parent identity")
      db.append([{ type: "conversation", conversation: chat("z") }]);
    const before = durable(sql);
    let status = "completed",
      diagnosis;
    try {
      await engine.init();
    } catch (error) {
      diagnosis = error.details;
      status = error === repeated ? "did not terminate" : "threw";
    }
    return {
      status,
      ...(diagnosis ? { diagnosis } : {}),
      cursors,
      affected: sql
        .prepare(
          "SELECT id,data FROM conversations WHERE id IN ('parent','child') ORDER BY id",
        )
        .all()
        // Wire 4's declared departure (wire4.mjs): a chat's record is compared without its pair.
        .map(pairlessRow),
      before,
      after: durable(sql),
      tracked,
      live: !!engine.conversations.get(child.id)?.orchestra?.live,
      notices: [...(engine.startupWarnings ?? [])],
    };
  } finally {
    try {
      await engine.close();
    } finally {
      db.close();
    }
  }
}

// Run the two reported inbox races on both engines. A rejected storage request
// and a successful request returning unusable data are different installed paths.
async function inboxTrial(Database, Engine, family) {
  const starter = family.startsWith("starter");
  const malformed = family.endsWith("malformed turn");
  const original = crypto.randomUUID;
  let sequence = 0;
  crypto.randomUUID = () =>
    "00000000-0000-4000-8000-" + String(++sequence).padStart(12, "0");
  syncBuiltinESMExports();
  const db = new Database(":memory:", () => {});
  let engine, release;
  const adapter = new Promise((resolve) => {
    release = resolve;
  });
  try {
    const chat = (id) => ({
      id,
      cwd: "/fixture",
      title: id,
      updatedAt: 1,
      provider: "demo",
      model: starter ? "fixture" : "default",
      state: "idle",
      runId: null,
    });
    const parent = chat(starter ? "parent" : "chat"),
      child = chat("child");
    if (!starter) parent.title = "";
    parent.inbox = [
      {
        id: starter ? "inbox" : "message",
        text: "synthetic",
        at: starter ? 2 : 1,
        hop: 1,
        from: "sender",
      },
    ];
    child.orchestra = {
      parent: parent.id,
      root: parent.id,
      key: "task",
      depth: 1,
      context: "prompt",
    };
    const prior = {
      ...eventOf("turn.started").turn,
      id: "old-turn",
      runId: "old-run",
      conversationId: parent.id,
    };
    db.append([
      { type: "conversation", conversation: parent },
      ...(starter ? [{ type: "conversation", conversation: child }] : []),
      ...(starter || malformed
        ? [
            { type: "turn.started", conversationId: parent.id, turn: prior },
            {
              type: "turn.completed",
              conversationId: parent.id,
              turnId: prior.id,
              status: "completed",
              endedAt: 2,
            },
          ]
        : []),
    ]);
    if (malformed)
      db.db
        .prepare(
          "UPDATE turns SET data=json_set(data,'$.selection',null) WHERE id=?",
        )
        .run(prior.id);
    const methods = [
      "inventoryPage",
      "questions",
      "outbox",
      "append",
      ...(starter ? ["session", "executions"] : []),
      ...(typeof db.locate === "function" ? ["locate"] : []),
    ];
    const storage = Object.fromEntries(
      methods.map((method) => [method, async (...args) => db[method](...args)]),
    );
    storage.turns = async (id, before, limit) => {
      if (!malformed && (starter ? id === parent.id && limit === 1 : true))
        throw Error("synthetic optional query rejection");
      return db.turns(id, before, limit);
    };
    let providerCalls = 0;
    engine = new Engine(
      storage,
      {
        demo: async () => {
          providerCalls++;
          await adapter;
        },
      },
      {
        defaultCwd: "/fixture",
        history: () => ({ instruction: "", env: {}, revoke() {} }),
      },
    );
    const before = durable(db.db);
    let status = "completed",
      diagnosis;
    try {
      await engine.init();
    } catch (error) {
      status = "threw";
      diagnosis = error.details;
    }
    release();
    let linkedToNewest;
    if (status === "completed") {
      for (
        let n = 0;
        engine.conversations.get(parent.id)?.runId && n < 5000;
        n++
      )
        await next();
      if (engine.conversations.get(parent.id)?.runId)
        throw Error("Fixture turn did not settle");
      await engine.flush();
      if (starter) {
        const newest = db.turns(parent.id, undefined, 1).at(-1);
        const id = engine.orchestra.openRow(
          engine.conversations.get(parent.id),
          engine.conversations.get(child.id),
          "next task",
          "waiting",
        );
        await engine.flush();
        const item = db.page(parent.id).items.find((item) => item.id === id);
        linkedToNewest =
          newest.id !== prior.id &&
          item.turnId === newest.id &&
          item.runId === newest.runId;
      }
    }
    return {
      status,
      before,
      after: durable(db.db),
      providerCalls,
      ...(starter && status === "completed" ? { linkedToNewest } : {}),
      ...(diagnosis ? { diagnosis } : {}),
    };
  } finally {
    release();
    try {
      await engine?.close();
    } finally {
      db.close();
      crypto.randomUUID = original;
      syncBuiltinESMExports();
    }
  }
}
