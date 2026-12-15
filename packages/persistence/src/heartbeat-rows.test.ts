/**
 * Rows the Claude normalizer made, until 2026-11-17, out of the progress heartbeats of a
 * running Agent call (Claude Code 2.1.321 gives each its own id, "<call id>-heartbeat-N"):
 * the owner saw twenty «Agent · Running · 30s…570s» sub-agents under a chat running one, and
 * «39 subagenti terminati» after. They stay in old journals and are read as nothing.
 */
import { afterEach, expect, it } from "vitest";
import type { Conversation, Event } from "@cadrega/contracts";
import { Database } from "./database";
import { DatabaseSync } from "node:sqlite";
import { HEARTBEAT_ROW_SQL, heartbeatRow, registerHeartbeatRow } from "./executions";
import { TurnEmitter } from "../../providers/src/types";
import { part } from "../../providers/src/activity";

const open: Database[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

/** A journal as the old normalizer wrote it: one real agent, its heartbeats as rows, real tools. */
function journal() {
  const db = new Database(":memory:");
  open.push(db);
  const conversation: Conversation = { id: "c", title: "Chat", cwd: "/tmp", provider: "claude", model: "", state: "running", runId: "r", updatedAt: 1 };
  db.append([
    { type: "conversation", conversation },
    {
      type: "turn.started",
      conversationId: "c",
      turn: {
        id: "t",
        conversationId: "c",
        runId: "r",
        selection: { provider: "claude", model: "", effort: "", fast: false },
        effectiveModel: null,
        workspace: "/tmp",
        providerInstanceId: "claude:default",
        sessionBindingId: null,
        sessionGeneration: null,
        status: "running",
        startedAt: 1,
        endedAt: null,
        native: {},
        checkpoint: null,
        legacy: false,
      },
    },
  ]);
  const e = new TurnEmitter({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "claude",
    cwd: "/tmp",
    model: "",
    text: "",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    approve: async () => ({ allow: false }),
    emit: (event: Event) => void db.append([event]),
  });
  const call = "toolu_01EREFxEAaguD3J3AhzmjV3o";
  // The real sub-agent: its Agent call, with its input, running.
  e.start(`tool:${call}`, "tool", "Native shell surfaces that don't show", "", { itemId: call }, { activity: { kind: "agent", agentStatus: "running", taskId: "a4856b6c0fbceb824" } });
  e.snapshot(`tool:${call}`, part("input", "input", "json"), '{"description":"Native shell surfaces"}');
  const agent = e.items.get(`tool:${call}`)!;
  const lane = { agent: { id: agent.id, activationId: agent.id, name: agent.title }, parentItemId: agent.id };
  // Its heartbeats, each made into a row of its own, in its lane, titled with the tool's name.
  for (let n = 0; n < 4; n++) {
    const key = `tool:${call}-heartbeat-${n}`;
    e.start(key, "tool", "Agent", "", { itemId: `${call}-heartbeat-${n}` }, { ...lane, activity: { kind: "agent", agentStatus: "running", elapsedMs: (n + 1) * 30_000 } });
    e.snapshot(key, part("progress", "progress"), `Running · ${(n + 1) * 30}s`);
    if (n < 2) e.complete(key);
  }
  // A real tool of the sub-agent, and one whose id merely looks like a heartbeat's: both have input.
  e.start("tool:toolu_bash", "tool", "Bash", "", { itemId: "toolu_bash" }, { ...lane, activity: { kind: "command", command: "ls" } });
  e.snapshot("tool:toolu_bash", part("input", "input", "json"), '{"command":"ls"}');
  e.start("tool:toolu_x-heartbeat-7", "tool", "Agent", "", { itemId: "toolu_x-heartbeat-7" }, { activity: { kind: "agent", agentStatus: "running" } });
  e.snapshot("tool:toolu_x-heartbeat-7", part("input", "input", "json"), '{"description":"a real call"}');
  // A task the CLI reported under such an id would be real too.
  e.start("task:b1", "tool", "Background command", "", { itemId: "toolu_y-heartbeat-1" }, { activity: { kind: "command", background: true, taskId: "b1" } });
  return { db, agent };
}

it("reads the rows made of heartbeats in an old journal as nothing: not on the timeline, not a sub-agent", () => {
  const { db, agent } = journal();
  const items = db.page("c", undefined, 100).items;
  expect(items.filter((i) => i.title === "Agent" && i.text.startsWith("Running ·"))).toEqual([]);
  expect(items.map((i) => i.native?.itemId)).toEqual([
    "toolu_01EREFxEAaguD3J3AhzmjV3o",
    "toolu_bash",
    "toolu_x-heartbeat-7",
    "toolu_y-heartbeat-1",
  ]);
  // The agent's lane, paged alone, has its real tool and nothing else.
  expect(db.page("c", undefined, 100, undefined, agent.id).items.map((i) => i.title)).toEqual(["Bash"]);
  // As sub-agents: the real one, the call with input, and the task; never a heartbeat.
  const executions = db.executions("c");
  expect(executions.filter((x) => x.kind === "agent").map((x) => x.name).sort()).toEqual(["Agent", "Native shell surfaces that don't show"]);
  expect(executions.filter((x) => x.kind === "agent" && x.status === "running")).toHaveLength(2);
  expect(executions.filter((x) => x.kind === "background-command")).toHaveLength(1);
  // The same after the projection is rebuilt from the journal.
  db.rebuild();
  expect(db.executions("c").map((x) => x.id).sort()).toEqual(executions.map((x) => x.id).sort());
});

it("tells a heartbeat row by every sign together, so that it cannot hide a real tool", () => {
  const row = { kind: "tool", title: "Agent", provider: "claude", native: { itemId: "toolu_01EREFxEAaguD3J3AhzmjV3o-heartbeat-12" }, activity: {}, parts: [{ kind: "progress" }] };
  expect(heartbeatRow(row)).toBe(true);
  expect(heartbeatRow({ ...row, activity: { taskId: "" } })).toBe(true);
  expect(heartbeatRow({ ...row, parts: [{ kind: "input" }, { kind: "progress" }] })).toBe(false);
  expect(heartbeatRow({ ...row, activity: { taskId: "b1" } })).toBe(false);
  expect(heartbeatRow({ ...row, native: { itemId: "toolu_A" } })).toBe(false);
  expect(heartbeatRow({ ...row, native: { itemId: "toolu_A-heartbeat-x" } })).toBe(false);
  expect(heartbeatRow({ ...row, native: { itemId: "toolu_A-heartbeat-12tail" } })).toBe(false);
  // The review of 17 November 2026: a real Codex web search with no input and such an id.
  expect(heartbeatRow({ ...row, provider: "codex", title: "Web search", native: { itemId: "search-heartbeat-7" } })).toBe(false);
  expect(heartbeatRow({ ...row, native: { itemId: "search-heartbeat-7" } })).toBe(false);
  expect(heartbeatRow({ ...row, provider: "codex" })).toBe(false);
  expect(heartbeatRow({ ...row, title: "Bash" })).toBe(false);
  expect(heartbeatRow({ ...row, kind: "assistant" })).toBe(false);
});

/** Each field the rule reads, with the values that could make SQL and TypeScript part ways. */
function generated() {
  const ids: Array<string | null | undefined> = [
    undefined, null, "", "toolu_01EREFxEAaguD3J3AhzmjV3o-heartbeat-0", "toolu_abc-heartbeat-12", "toolu_abc-heartbeat-01",
    "toolu_ABC-HEARTBEAT-1", "TOOLU_abc-heartbeat-1", "toolu_abc-Heartbeat-1", "toolu_abc-heartbeat-", "toolu_abc-heartbeat-12tail",
    "toolu_abc-heartbeat-1.2", "toolu_abc-heartbeat-1\nx", "toolu_abc-heartbeat-1 ", " toolu_abc-heartbeat-1", "toolu_-heartbeat-1",
    "toolu_a%b-heartbeat-1", "toolu_a_b-heartbeat-1", "toolu_a*b-heartbeat-1", "toolu_a[b]-heartbeat-1", "toolu_%-heartbeat-1",
    "toolu_abc-heartbeat-[0-9]", "toolu_abc-heartbeat-%", "toolu_abc-heartbeat-*", "toolu_abc-heartbeat-_", "x%_[*]-heartbeat-1",
    "call-heartbeat-1", "search-heartbeat-7", "toolu_abc", "toolu_abc-heartbeat-1-heartbeat-2",
  ];
  const tasks: unknown[] = ["absent", null, "", "task", 0];
  const rows: Array<{ id: string; kind: string | null; title: string | null; provider: string | null; native: string | null; detail: string | null; input: boolean }> = [];
  let n = 0;
  for (const kind of ["tool", "assistant", null])
    for (const title of ["Agent", "agent", "Task", "", null])
      for (const provider of ["claude", "codex", null])
        for (const id of ids)
          for (const task of tasks)
            for (const input of [false, true]) {
              // A few rows keep a native or a detail that is not JSON, or none at all.
              const native = n % 97 === 0 ? "not json" : n % 89 === 0 ? null : JSON.stringify(id === undefined ? {} : { itemId: id });
              const detail = n % 83 === 0 ? "{" : n % 79 === 0 ? null : JSON.stringify(task === "absent" ? { activity: {} } : { activity: { taskId: task } });
              rows.push({ id: `row-${n++}`, kind, title, provider, native, detail, input });
            }
  return rows;
}

it("reads every generated row the same in SQL and in TypeScript: the SQL calls the one rule", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE items(id TEXT PRIMARY KEY,kind TEXT,title TEXT,provider TEXT,native TEXT,detail TEXT);CREATE TABLE item_parts(item_id TEXT,kind TEXT,ord INTEGER);CREATE INDEX item_parts_order ON item_parts(item_id,ord);");
    registerHeartbeatRow(db);
    const rows = generated();
    const item = db.prepare("INSERT INTO items VALUES(?,?,?,?,?,?)"),
      part = db.prepare("INSERT INTO item_parts VALUES(?,?,0)");
    db.exec("BEGIN");
    for (const r of rows) {
      item.run(r.id, r.kind, r.title, r.provider, r.native, r.detail);
      part.run(r.id, r.input ? "input" : "progress");
    }
    db.exec("COMMIT");
    const sql = new Map(db.prepare(`SELECT id, ${HEARTBEAT_ROW_SQL("i")} AS hidden FROM items i`).all().map((r) => [String(r.id), Number(r.hidden)]));
    const json = (text: string | null) => {
      try {
        return text === null ? null : JSON.parse(text);
      } catch {
        return null;
      }
    };
    const differ = rows.filter((r) => {
      const ts = heartbeatRow({ kind: r.kind, title: r.title, provider: r.provider, native: json(r.native), activity: json(r.detail)?.activity, parts: [{ kind: r.input ? "input" : "progress" }] });
      return sql.get(r.id) !== (ts ? 1 : 0);
    });
    expect(rows.length).toBeGreaterThan(5000);
    expect(differ).toEqual([]);
    // The only rows read as heartbeats: Claude, "Agent", a Claude tool id with a numeric suffix, no input, no task.
    const hidden = rows.filter((r) => sql.get(r.id) === 1);
    expect(hidden.length).toBeGreaterThan(0);
    for (const r of hidden) {
      expect([r.kind, r.title, r.provider, r.input]).toEqual(["tool", "Agent", "claude", false]);
      expect(json(r.native).itemId).toMatch(/^toolu_[A-Za-z0-9]+-heartbeat-[0-9]+$/);
    }
    // And no NULL comes out of it, for a missing row either.
    expect(db.prepare(`SELECT ${HEARTBEAT_ROW_SQL("i")} AS hidden FROM (SELECT NULL AS id, NULL AS kind, NULL AS title, NULL AS provider, NULL AS native, NULL AS detail) i`).get()!.hidden).toBe(0);
  } finally {
    db.close();
  }
});
