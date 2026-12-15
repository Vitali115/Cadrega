import { registerSqlField, sqlField } from "./sql-field";
import { DIAGNOSTIC } from "./decode";
import { storedRow, useRow, InvalidStorageRow } from "./stored-row";
import type { DatabaseSync } from "node:sqlite";
import type {
  ExecutionActivation,
  ExecutionSummary,
  Item,
  ItemDetail,
  StartedChat,
} from "@cadrega/contracts";

/** A row's activity in a few words, for the summary of the lane it belongs to. */
const describe = (item: Pick<Item, "title" | "activity">) => {
  const a = item.activity;
  const names = a?.files
    ?.map((f) => f.path.split(/[\\/]/).at(-1))
    .filter(Boolean)
    .join(", ");
  switch (a?.kind) {
    case "command":
      return (a.command ?? item.title)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 160);
    case "file.read":
      return `Read ${names || item.title}`;
    case "file.change":
      return `Edited ${names || item.title}`;
    case "search":
      return `Searched ${a.queries?.join(", ") || "workspace"}`;
    case "web":
      return `Searched web${a.queries?.length ? ` · ${a.queries.join(", ")}` : ""}`;
    case "mcp":
      return `${a.server} · ${a.tool}`;
    case "agent":
      return `Delegated to ${item.title}`;
    default:
      return item.title.slice(0, 160);
  }
};
/**
 * A row the Claude normalizer made, until 2026-11-17, out of a progress heartbeat of a running
 * Agent call: Claude Code 2.1.321 gives each heartbeat an id of its own, "<call id>-heartbeat-N",
 * and every one became a tool row «Agent · Running · 30s» counted as a sub-agent (the owner saw
 * twenty under a chat running one). Such rows stay in old journals; they are not read as
 * anything. All of it holds for them and, together, for no real tool: a Claude tool row titled
 * with the Agent tool's name (its sub-agent calls are named "Agent" in every capture since
 * September 2026, fixtures/agents), whose own id is a Claude tool id with the heartbeat's suffix
 * (no call has one), with no input (every real call has its own) and no task. The review of
 * 17 November 2026 proved a looser rule hid a real Codex web search with no input.
 *
 * The one rule: SQL calls it as a function of the connection (`registerHeartbeatRow`), so that
 * the timeline and the executions read the same.
 */
const HEARTBEAT_ID = /^toolu_[A-Za-z0-9]+-heartbeat-[0-9]+$/;
export const heartbeatRow = (item: {
  kind: unknown;
  title?: unknown;
  provider?: unknown;
  native?: { itemId?: unknown } | null;
  activity?: { taskId?: unknown } | null;
  parts?: ReadonlyArray<{ kind: string }>;
}) =>
  item.kind === "tool" &&
  item.provider === "claude" &&
  item.title === "Agent" &&
  typeof item.native?.itemId === "string" &&
  HEARTBEAT_ID.test(item.native.itemId) &&
  // An empty task id is none.
  !item.activity?.taskId &&
  !item.parts?.some((p) => p.kind === "input");
const HEARTBEAT_ROW_FUNCTION = "cadrega_heartbeat_row";
const parsed = (text: unknown) => {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text) as Record<string, any> | null;
  } catch {
    return null;
  }
};
/** `heartbeatRow` as an SQL function of this connection, for `HEARTBEAT_ROW_SQL`. */
export function registerHeartbeatRow(db: DatabaseSync) {
  registerSqlField(db);
  // Keep SQLite's own predicate and short-circuit semantics for older frozen rows.
  // Prepared at its first use (a page read of frozen rows), never at the start.
  let frozenInput: ReturnType<DatabaseSync["prepare"]> | undefined;
  db.function("cadrega_frozen_input", {deterministic:true,useBigIntArguments:true}, (id,until,parts) => {
    try { return (frozenInput ??= db.prepare("SELECT EXISTS(SELECT 1 FROM json_each(?) hp WHERE json_extract(hp.value,'$.kind')='input') AS present")).get(parts)!.present!; }
    catch (error) {
      if (error instanceof Error && error.message === "malformed JSON")
        throw new InvalidStorageRow("item_versions",[id,until],"JSON non valido nella colonna parts");
      throw error;
    }
  });
  db.function(HEARTBEAT_ROW_FUNCTION, { deterministic: true }, (kind, title, provider, native, detail, input) =>
    heartbeatRow({
      kind,
      title,
      provider,
      native: parsed(native),
      activity: parsed(detail)?.activity,
      parts: input ? [{ kind: "input" }] : [],
    })
      ? 1
      : 0,
  );
}
/**
 * 1 for a heartbeat's row in table (or alias) `t`, else 0, never NULL; the row may be missing.
 * A saved version (`item_versions`, a fork's row as it stood at its cut) is judged by its own
 * fields and its own frozen parts, a live row by its live parts: the review of a2c87507 showed a
 * fork's frozen row judged by an input its source's row gained after the cut.
 */
export const HEARTBEAT_ROW_SQL = (t: string) =>
  `${HEARTBEAT_ROW_FUNCTION}(${t}.kind,${t}.title,${t}.provider,${t}.native,${t}.detail,${
    t === "item_versions"
      ? `cadrega_frozen_input(${t}.id,${t}.seq_to,${t}.parts)`
      : `EXISTS(SELECT 1 FROM item_parts hp WHERE hp.item_id=${t}.id AND hp.kind='input')`
  })`;
/** The scope an item belongs to: its agent lane, or the root conversation. */
export const scopeOf = (detail: ItemDetail) => detail.agent?.id ?? "root";
/** The stable execution an agent row activates: the canonical agent, not this activation. */
const executionOf = (detail: ItemDetail, itemId: string) =>
  detail.activity?.kind === "agent"
    ? (detail.activity.agentId ?? itemId)
    : detail.activity?.kind === "command" && detail.activity.background
      ? itemId
      : null;
export const summaryStatus = (
  detail: ItemDetail,
  status: Item["status"],
): ExecutionSummary["status"] => {
  const agent = detail.activity?.agentStatus;
  // The row closed with its turn, but the session still runs the agent.
  if (agent === "running" && detail.activity?.resolution === "session")
    return "running";
  if (agent && agent !== "running" && agent !== "waiting") return agent;
  if (status === "running") return agent ?? "running";
  return status === "completed"
    ? "completed"
    : status === "failed"
      ? "failed"
      : "stopped";
};

/**
 * Agents and background work of a conversation, kept apart from the timeline
 * pages: a summary per execution and one row per activation, updated by the
 * same events that build the items. No transcript is copied here.
 *
 * An execution is identified within its conversation: a fork inherits the
 * agent ids of its source, and providers may reuse native ids, so every read,
 * write and aggregate is keyed by (conversation, id).
 */
export class ExecutionProjection {
  constructor(private db: DatabaseSync) {
    registerHeartbeatRow(db);
  }
  static schema = `CREATE TABLE IF NOT EXISTS executions(id TEXT NOT NULL,conversation_id TEXT NOT NULL,run_id TEXT NOT NULL,kind TEXT NOT NULL,name TEXT NOT NULL,parent_id TEXT,status TEXT NOT NULL,start_seq INTEGER NOT NULL,end_seq INTEGER,last_seq INTEGER NOT NULL,started_at INTEGER,ended_at INTEGER,data TEXT NOT NULL,PRIMARY KEY(conversation_id,id));
    CREATE INDEX IF NOT EXISTS executions_conversation ON executions(conversation_id,last_seq);
    CREATE TABLE IF NOT EXISTS activations(id TEXT PRIMARY KEY,execution_id TEXT NOT NULL,conversation_id TEXT NOT NULL,run_id TEXT NOT NULL,status TEXT NOT NULL,start_seq INTEGER NOT NULL,end_seq INTEGER,started_at INTEGER,ended_at INTEGER,data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS activations_execution ON activations(conversation_id,execution_id,start_seq);`;
  /**
   * Keys both tables by conversation. Executions whose id only one
   * conversation ever used are kept as they are; the conversations that share
   * an id (a fork and its source, mostly) are derived again from their items.
   * The rows of every execution are already listed in `activations`, so no
   * full scan of the items is needed.
   */
  migrate() {
    const executions = this.db.prepare("SELECT * FROM executions").all();
    const activations = this.db.prepare("SELECT * FROM activations").all();
    const owners = new Map<string, Set<string>>();
    const own = (id: unknown, cid: unknown) => {
      const set = owners.get(String(id)) ?? new Set<string>();
      owners.set(String(id), set.add(String(cid)));
    };
    for (const r of executions) own(r.id, r.conversation_id);
    for (const r of activations) own(r.execution_id, r.conversation_id);
    for (const r of this.db
      .prepare(
        "SELECT DISTINCT conversation_id,scope_id FROM items WHERE scope_id<>'root'",
      )
      .all())
      own(r.scope_id, r.conversation_id);
    const shared = new Set<string>();
    for (const conversations of owners.values())
      if (conversations.size > 1)
        for (const cid of conversations) shared.add(cid);
    this.db.exec(
      `DROP TABLE executions; DROP TABLE activations; ${ExecutionProjection.schema}`,
    );
    const kept = (r: Record<string, unknown>) =>
      !shared.has(String(r.conversation_id));
    const executionRow = this.db.prepare(
      "INSERT INTO executions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
    );
    for (const r of executions.filter(kept))
      executionRow.run(
        r.id as string,
        r.conversation_id as string,
        r.run_id as string,
        r.kind as string,
        r.name as string,
        r.parent_id as string | null,
        r.status as string,
        r.start_seq as number,
        r.end_seq as number | null,
        r.last_seq as number,
        r.started_at as number | null,
        r.ended_at as number | null,
        r.data as string,
      );
    const activationRow = this.db.prepare(
      "INSERT INTO activations VALUES(?,?,?,?,?,?,?,?,?,?)",
    );
    for (const r of activations.filter(kept))
      activationRow.run(
        r.id as string,
        r.execution_id as string,
        r.conversation_id as string,
        r.run_id as string,
        r.status as string,
        r.start_seq as number,
        r.end_seq as number | null,
        r.started_at as number | null,
        r.ended_at as number | null,
        r.data as string,
      );
    const rows = this.db.prepare(
      "SELECT id,conversation_id,run_id,kind,title,status,seq,ord,native,detail FROM items WHERE id=?",
    );
    this.derive(
      activations
        .filter((r) => !kept(r))
        .map((r) => rows.get(String(r.id)))
        .filter((r): r is NonNullable<typeof r> => !!r)
        .sort((a, b) => Number(a.ord) - Number(b.ord)),
      [...shared].flatMap((cid) =>
        this.db
          .prepare(
            "SELECT DISTINCT conversation_id,scope_id FROM items WHERE conversation_id=? AND scope_id<>'root'",
          )
          .all(cid),
      ),
    );
  }
  private read(conversationId: string, id: string) {
    const row = this.db
      .prepare("SELECT data FROM executions WHERE conversation_id=? AND id=?")
      .get(conversationId, id);
    return row ? storedRow<ExecutionData>("executions", [conversationId, id], row.data) : null;
  }
  private write(conversationId: string, id: string, data: ExecutionData) {
    this.db
      .prepare("UPDATE executions SET data=? WHERE conversation_id=? AND id=?")
      .run(JSON.stringify(data), conversationId, id);
  }
  /** An item started: an agent row opens an activation; a child row counts for its lane. */
  start(
    item: Omit<Item, "length" | "order" | "seq">,
    seq: number,
    at: number | undefined,
    /** False when the row was already counted in its lane, at its own start. */
    count = true,
  ) {
    const execution = executionOf(item, item.id);
    const cid = item.conversationId;
    if (execution) {
      const existing = this.read(cid, execution);
      const data: ExecutionData = {
        ...(existing ?? { items: 0, tools: 0, pending: 0 }),
        ...(item.activity?.taskId ? { taskId: item.activity.taskId } : {}),
        ...(item.activity?.taskType
          ? { taskType: item.activity.taskType }
          : {}),
        ...(item.activity?.background !== undefined
          ? { background: item.activity.background }
          : {}),
        ...(item.activity?.depth ? { depth: item.activity.depth } : {}),
        ...(item.activity?.model ? { model: item.activity.model } : {}),
        ...(item.activity?.requestedModel
          ? { requestedModel: item.activity.requestedModel }
          : {}),
        ...(item.activity?.effort ? { effort: item.activity.effort } : {}),
        ...(item.activity?.chat ? { chat: item.activity.chat } : {}),
        // A row read back whole (migration, promotion) carries what updates added.
        ...(item.activity?.resolution
          ? { resolution: item.activity.resolution }
          : {}),
        ...(item.activity?.control ? { control: item.activity.control } : {}),
        ...(item.native?.agentThreadId
          ? { nativeThreadId: item.native.agentThreadId }
          : {}),
      };
      if (existing)
        this.db
          .prepare(
            "UPDATE executions SET name=?,status=?,end_seq=NULL,ended_at=NULL,last_seq=?,data=? WHERE conversation_id=? AND id=?",
          )
          .run(
            item.title,
            summaryStatus(item, item.status),
            seq,
            JSON.stringify(data),
            cid,
            execution,
          );
      else
        this.db
          .prepare(
            "INSERT INTO executions VALUES(?,?,?,?,?,?,?,?,NULL,?,?,NULL,?)",
          )
          .run(
            execution,
            cid,
            item.runId,
            item.activity?.kind === "agent" ? "agent" : "background-command",
            item.title,
            item.agent?.id ?? null,
            summaryStatus(item, item.status),
            seq,
            seq,
            at ?? null,
            JSON.stringify(data),
          );
      this.db
        .prepare(
          "INSERT OR IGNORE INTO activations VALUES(?,?,?,?,?,?,NULL,?,NULL,?)",
        )
        .run(
          item.id,
          execution,
          cid,
          item.runId,
          summaryStatus(item, item.status),
          seq,
          at ?? null,
          JSON.stringify({
            ...(item.activity?.activationId
              ? { activationId: item.activity.activationId }
              : {}),
            ...(item.native?.itemId
              ? { nativeItemId: item.native.itemId }
              : {}),
          }),
        );
    }
    if (count) this.touch(item, seq, item.kind === "tool" ? 1 : 0);
  }
  /** The activation that speaks for the execution: the one started last. */
  private latest(conversationId: string, execution: string, itemId: string) {
    const row = this.db
      .prepare(
        "SELECT id FROM activations WHERE conversation_id=? AND execution_id=? ORDER BY start_seq DESC LIMIT 1",
      )
      .get(conversationId, execution);
    return !row || String(row.id) === itemId;
  }
  /** Metadata changed: an agent's status, a command moved to the background, a request decided. */
  update(
    itemId: string,
    conversationId: string,
    previous: ItemDetail,
    merged: ItemDetail,
    title: string,
    native: Item["native"],
    seq: number,
    at?: number,
  ) {
    const item = {
      ...merged,
      id: itemId,
      conversationId,
      title,
      native,
    } as Item;
    const execution = executionOf(merged, itemId);
    const before = executionOf(previous, itemId);
    if (execution && before && execution !== before) {
      // The row names its agent only now: its activation moves to that
      // execution, and an execution left without activations goes.
      this.db.prepare("DELETE FROM activations WHERE id=?").run(itemId);
      if (
        !this.db
          .prepare(
            "SELECT 1 FROM activations WHERE conversation_id=? AND execution_id=?",
          )
          .get(conversationId, before)
      )
        this.db
          .prepare("DELETE FROM executions WHERE conversation_id=? AND id=?")
          .run(conversationId, before);
    }
    if (execution && execution !== before) {
      const row = this.db
        .prepare("SELECT run_id,status,kind FROM items WHERE id=?")
        .get(itemId);
      if (row)
        this.start(
          {
            ...item,
            runId: String(row.run_id),
            status: row.status as Item["status"],
            kind: row.kind as Item["kind"],
          },
          seq,
          // It began with its row, not when it moved to the background.
          merged.createdAt,
          false,
        );
      return;
    }
    if (execution) {
      const status = summaryStatus(merged, "running");
      this.db
        .prepare("UPDATE activations SET status=? WHERE id=?")
        .run(status, itemId);
      // A row that closed with its turn while its agent went on (a session's
      // agent, a chat the agent started) ends here, when the agent does: the
      // row's own completion came earlier and left it open.
      const ended =
        status !== "running" &&
        status !== "waiting" &&
        this.db.prepare("SELECT status FROM items WHERE id=?").get(itemId)
          ?.status !== "running";
      if (ended)
        this.db
          .prepare(
            "UPDATE activations SET end_seq=COALESCE(end_seq,?),ended_at=COALESCE(ended_at,?) WHERE id=?",
          )
          .run(seq, at ?? null, itemId);
      // Open again (taken up after a restart had closed it): the end it was given is not its end.
      else if (status === "running" || status === "waiting")
        this.db
          .prepare("UPDATE activations SET end_seq=NULL,ended_at=NULL WHERE id=?")
          .run(itemId);
      if (!this.latest(conversationId, execution, itemId)) return;
      if (!ended && (status === "running" || status === "waiting"))
        this.db
          .prepare(
            "UPDATE executions SET end_seq=NULL,ended_at=NULL WHERE conversation_id=? AND id=?",
          )
          .run(conversationId, execution);
      if (ended)
        this.db
          .prepare(
            "UPDATE executions SET end_seq=COALESCE(end_seq,?),ended_at=COALESCE(ended_at,?) WHERE conversation_id=? AND id=?",
          )
          .run(seq, at ?? null, conversationId, execution);
      const data = {
        ...(this.read(conversationId, execution) ?? {
          items: 0,
          tools: 0,
          pending: 0,
        }),
        ...(merged.activity?.taskId ? { taskId: merged.activity.taskId } : {}),
        ...(merged.activity?.taskType
          ? { taskType: merged.activity.taskType }
          : {}),
        ...(merged.activity?.background !== undefined
          ? { background: merged.activity.background }
          : {}),
        ...(merged.activity?.depth ? { depth: merged.activity.depth } : {}),
        ...(merged.activity?.model ? { model: merged.activity.model } : {}),
        ...(merged.activity?.requestedModel
          ? { requestedModel: merged.activity.requestedModel }
          : {}),
        ...(merged.activity?.effort ? { effort: merged.activity.effort } : {}),
        ...(merged.activity?.chat ? { chat: merged.activity.chat } : {}),
        ...(merged.activity?.tokens !== undefined
          ? { tokens: merged.activity.tokens }
          : {}),
        ...(merged.activity?.resolution
          ? { resolution: merged.activity.resolution }
          : {}),
        ...(merged.activity?.control
          ? { control: merged.activity.control }
          : {}),
        ...(native?.agentThreadId
          ? { nativeThreadId: native.agentThreadId }
          : {}),
      };
      this.db
        .prepare(
          "UPDATE executions SET name=?,status=?,last_seq=?,data=? WHERE conversation_id=? AND id=?",
        )
        .run(title, status, seq, JSON.stringify(data), conversationId, execution);
    }
    const scope = scopeOf(merged);
    if (
      scope !== "root" &&
      merged.activity?.kind === "approval" &&
      previous.activity?.decision === "pending" &&
      merged.activity.decision !== "pending"
    ) {
      const data = this.read(conversationId, scope);
      if (data)
        this.write(conversationId, scope, {
          ...data,
          pending: Math.max(0, data.pending - 1),
        });
    }
    if (scopeOf(previous) !== scope)
      this.db
        .prepare("UPDATE items SET scope_id=? WHERE id=?")
        .run(scope, itemId);
  }
  complete(
    itemId: string,
    conversationId: string,
    detail: ItemDetail,
    status: Item["status"],
    seq: number,
    at: number | undefined,
  ) {
    const execution = executionOf(detail, itemId);
    if (execution) {
      const final = summaryStatus(detail, status);
      const open = final === "running" || final === "waiting";
      this.db
        .prepare(
          "UPDATE activations SET status=?,end_seq=?,ended_at=? WHERE id=?",
        )
        .run(final, open ? null : seq, open ? null : (at ?? null), itemId);
      if (this.latest(conversationId, execution, itemId))
        this.db
          .prepare(
            "UPDATE executions SET status=?,end_seq=?,ended_at=?,last_seq=? WHERE conversation_id=? AND id=?",
          )
          .run(
            final,
            open ? null : seq,
            open ? null : (at ?? null),
            seq,
            conversationId,
            execution,
          );
    }
    const scope = scopeOf(detail);
    if (scope !== "root") {
      this.db
        .prepare(
          "UPDATE executions SET last_seq=? WHERE conversation_id=? AND id=?",
        )
        .run(seq, conversationId, scope);
      if (
        detail.activity?.kind === "approval" &&
        detail.activity.decision === "pending"
      ) {
        const data = this.read(conversationId, scope);
        if (data)
          this.write(conversationId, scope, {
            ...data,
            pending: Math.max(0, data.pending - 1),
          });
      }
    }
  }
  private touch(
    item: Omit<Item, "length" | "order" | "seq">,
    seq: number,
    tools: number,
  ) {
    const scope = scopeOf(item);
    if (scope === "root") return;
    const cid = item.conversationId;
    const data = this.read(cid, scope);
    if (!data) return;
    this.write(cid, scope, {
      ...data,
      items: data.items + 1,
      tools: data.tools + tools,
      pending:
        data.pending +
        (item.activity?.kind === "approval" &&
        item.activity.decision === "pending"
          ? 1
          : 0),
      ...(item.kind === "tool" && item.activity?.kind !== "approval"
        ? { lastTitle: item.title.slice(0, 200), lastActivity: describe(item) }
        : {}),
    });
    this.db
      .prepare(
        "UPDATE executions SET last_seq=? WHERE conversation_id=? AND id=?",
      )
      .run(seq, cid, scope);
  }
  /**
   * A typed part landed: the activation's instruction becomes the lane's
   * opening message, the provider's progress line becomes the summary's.
   */
  part(itemId: string, part: { id: string; kind: string }, seq: number) {
    if (part.kind !== "progress" && part.kind !== "input") return;
    const activation = this.db
      .prepare(
        "SELECT execution_id,conversation_id,data FROM activations WHERE id=?",
      )
      .get(itemId);
    if (!activation) return;
    const row = this.db
      .prepare(
        "SELECT substr(text,1,4000) AS text FROM item_parts WHERE item_id=? AND id=?",
      )
      .get(itemId, part.id);
    const text = String(row?.text ?? "").trim();
    if (!text) return;
    const execution = String(activation.execution_id);
    const cid = String(activation.conversation_id);
    if (part.kind === "progress") {
      const data = this.read(cid, execution);
      if (data)
        this.write(cid, execution, {
          ...data,
          lastProgress: text.slice(0, 200),
        });
      this.db
        .prepare(
          "UPDATE executions SET last_seq=? WHERE conversation_id=? AND id=?",
        )
        .run(seq, cid, execution);
    } else if (part.id === "prompt" || part.id === "input") {
      const data = storedRow<{prompt?: string}>("activations", itemId, activation.data);
      if (part.id === "input" && useRow("activations",itemId,activation.data,() => data.prompt)) return;
      this.db
        .prepare("UPDATE activations SET data=? WHERE id=?")
        .run(JSON.stringify({ ...data, prompt: text }), itemId);
    }
  }
  /** Executions still running or waiting, each with the activation that speaks for it. */
  open(conversationId: string) {
    return this.db
      .prepare(
        `SELECT x.id,x.kind,(SELECT a.id FROM activations a WHERE a.conversation_id=x.conversation_id AND a.execution_id=x.id ORDER BY a.start_seq DESC LIMIT 1) AS activation
         FROM executions x WHERE x.conversation_id=? AND x.status IN ('running','waiting')`,
      )
      .all(conversationId)
      .flatMap((r) =>
        r.activation === null
          ? []
          : [
              {
                id: String(r.id),
                kind: r.kind as ExecutionSummary["kind"],
                activationId: String(r.activation),
              },
            ],
      );
  }
  /**
   * A conversation's executions. With `view`, those of a fork's source seen
   * from the fork through the cut: what had started by then, and what still
   * ran then unobserved, its outcome staying with the source.
   */
  private records(conversationId: string, before: number | undefined, limit: number, bound?: number) {
    const field = (name:string, diagnose:boolean) => diagnose ? sqlField("items","activity."+name,"i") : `json_extract(i.detail,'$.activity.${name}')`;
    const query = (diagnose:boolean) => this.db
      .prepare(
        `${diagnose ? DIAGNOSTIC + " " : ""}SELECT e.*,
          CASE WHEN e.kind<>'agent' THEN substr(${field("command",diagnose)},1,2000) END AS command,
          CASE WHEN e.kind<>'agent' THEN ${field("cwd",diagnose)} END AS cwd,
          CASE WHEN e.kind<>'agent' THEN ${field("tool",diagnose)} END AS tool,
          i.provider AS provider
        FROM executions e LEFT JOIN items i ON i.id=e.id
        WHERE e.conversation_id=? AND ${bound !== undefined ? "e.start_seq<=? AND min(e.last_seq,?)" : "e.last_seq"}<? AND NOT ${HEARTBEAT_ROW_SQL("i")} ORDER BY e.last_seq DESC LIMIT ?`,
      )
      .all(
        conversationId,
        ...(bound !== undefined ? [bound, bound] : []),
        before ?? Number.MAX_SAFE_INTEGER,
        Math.min(limit, 200),
      );
    try {return query(false);} catch(error) {
      if (error instanceof Error && error.message==="malformed JSON") query(true);
      throw error;
    }
  }
  private activationRecords(conversationId: string, execution: string, bound?: number) {
    return this.db
        .prepare(
          `SELECT id,run_id,status,start_seq,end_seq,started_at,ended_at,data FROM activations WHERE conversation_id=? AND execution_id=? ${bound !== undefined ? "AND start_seq<=? " : ""}ORDER BY start_seq`,
        )
        .all(conversationId, execution, ...(bound !== undefined ? [bound] : []));
  }
  list(
    conversationId: string,
    before?: number,
    limit = 60,
    view?: {
      bound: number;
      as: string;
      /** Each activation's state at the cut, read off its row as it stood there. */
      at: Map<string, { status: ExecutionSummary["status"]; resolution?: string; seq: number; open: boolean }>;
    },
  ): ExecutionSummary[] {
    const rows = this.records(conversationId,before,limit,view?.bound);
    // Ended by the cut, an activation is as it ended; still going, it was
    // unobserved there. An execution is as its last activation by then.
    const seen = (id: unknown) => view?.at.get(String(id));
    return rows.map((r) => {
      const data = storedRow<ExecutionData>("executions", [conversationId, r.id], r.data);
      const activations: ExecutionActivation[] = this.activationRecords(conversationId,String(r.id),view?.bound)
        .map((a) => useRow("activations", a.id, a.data, () => {
          const receipt = storedRow<{ nativeItemId?: string; prompt?: string }>("activations", a.id, a.data);
          return {
            id: String(a.id),
            runId: String(a.run_id),
            ...(receipt.nativeItemId
              ? { nativeItemId: String(receipt.nativeItemId) }
              : {}),
            ...(receipt.prompt
              ? { prompt: String(receipt.prompt) }
              : {}),
            ...(view
              ? (() => {
                  const at = seen(a.id);
                  const ended = at && !at.open;
                  return {
                    status: (ended ? at.status : "unobserved") as ExecutionSummary["status"],
                    startSeq: Number(a.start_seq),
                    // Ended by the cut, perhaps closed again later: its end is its row's last change by then.
                    endSeq: ended ? (a.end_seq !== null && Number(a.end_seq) <= view.bound ? Number(a.end_seq) : at.seq) : null,
                    startedAt: a.started_at === null ? null : Number(a.started_at),
                    endedAt: ended && a.end_seq !== null && Number(a.end_seq) <= view.bound && a.ended_at !== null ? Number(a.ended_at) : null,
                  };
                })()
              : {
                  status: a.status as ExecutionSummary["status"],
                  startSeq: Number(a.start_seq),
                  endSeq: a.end_seq === null ? null : Number(a.end_seq),
                  startedAt: a.started_at === null ? null : Number(a.started_at),
                  endedAt: a.ended_at === null ? null : Number(a.ended_at),
                }),
          };
        }));
      const summary: ExecutionSummary = {
        id: String(r.id),
        conversationId: String(r.conversation_id),
        runId: String(r.run_id),
        kind: r.kind as ExecutionSummary["kind"],
        name: String(r.name),
        parentId: r.parent_id === null ? null : String(r.parent_id),
        status: r.status as ExecutionSummary["status"],
        startSeq: Number(r.start_seq),
        endSeq: r.end_seq === null ? null : Number(r.end_seq),
        lastSeq: Number(r.last_seq),
        startedAt: r.started_at === null ? null : Number(r.started_at),
        endedAt: r.ended_at === null ? null : Number(r.ended_at),
        activations,
        ...(typeof r.command === "string" && r.command
          ? { command: r.command }
          : {}),
        ...(typeof r.cwd === "string" && r.cwd ? { cwd: r.cwd } : {}),
        ...(typeof r.tool === "string" && r.tool ? { tool: r.tool } : {}),
        ...(typeof r.provider === "string" && r.provider
          ? { provider: r.provider as ExecutionSummary["provider"] }
          : {}),
        ...data,
      };
      if (!view) return summary;
      const last = activations.at(-1);
      const at = last && seen(last.id);
      const { resolution: _resolution, ...rest } = summary;
      return {
        ...rest,
        conversationId: view.as,
        lastSeq: Math.min(summary.lastSeq, view.bound),
        ...(!last || !at || at.open
          ? { status: "unobserved" as const, resolution: "fork", endSeq: null, endedAt: null }
          : {
              status: last.status,
              ...(at.resolution ? { resolution: at.resolution } : {}),
              endSeq: last.endSeq,
              endedAt: last.endedAt,
            }),
      };
    });
  }
  /**
   * Derives scopes and executions from the item rows already saved: the
   * migration and a rebuild share this rule with the live projection.
   */
  backfill() {
    this.db.exec(
      "UPDATE items SET scope_id=coalesce(json_extract(detail,'$.agent.id'),'root'); DELETE FROM executions; DELETE FROM activations;",
    );
    this.derive(
      this.db
        .prepare(
          "SELECT id,conversation_id,run_id,kind,title,status,seq,ord,native,detail FROM items WHERE json_extract(detail,'$.activity.kind')='agent' OR json_extract(detail,'$.activity.background')=1 ORDER BY ord",
        )
        .all(),
      this.db
        .prepare(
          "SELECT DISTINCT conversation_id,scope_id FROM items WHERE scope_id<>'root'",
        )
        .all(),
    );
  }
  /**
   * Executions and activations from their rows, in journal order, then the
   * counts of each lane (conversation, scope) from the rows it holds.
   */
  private derive(
    rows: Record<string, unknown>[],
    lanes: Record<string, unknown>[],
  ) {
    for (const r of rows) {
      const detail = storedRow<ItemDetail>("items",r.id,r.detail,"detail");
      const item = {
        ...detail,
        id: String(r.id),
        conversationId: String(r.conversation_id),
        runId: String(r.run_id),
        kind: r.kind as Item["kind"],
        title: String(r.title),
        status: r.status as Item["status"],
        native: storedRow("items",r.id,r.native,"native"),
      } as Item;
      // Lane counts come from the rows below, not from each start.
      this.start(item, Number(r.ord), undefined, false);
      if (item.status !== "running")
        this.complete(
          item.id,
          item.conversationId,
          detail,
          item.status,
          Number(r.seq),
          undefined,
        );
      for (const part of this.db
        .prepare(
          "SELECT id,kind FROM item_parts WHERE item_id=? AND kind IN ('input','progress') ORDER BY ord",
        )
        .all(item.id))
        this.part(
          item.id,
          { id: String(part.id), kind: String(part.kind) },
          Number(r.seq),
        );
    }
    const count = this.db.prepare(
      "SELECT count(*) AS items,coalesce(sum(kind='tool'),0) AS tools,max(seq) AS last_seq,coalesce(sum(json_extract(detail,'$.activity.kind')='approval' AND json_extract(detail,'$.activity.decision')='pending'),0) AS pending FROM items WHERE conversation_id=? AND scope_id=?",
    );
    const latest = this.db.prepare(
      "SELECT id,title,detail FROM items WHERE conversation_id=? AND scope_id=? AND kind='tool' AND json_extract(detail,'$.activity.kind')<>'approval' ORDER BY ord DESC LIMIT 1",
    );
    // The key is read only to name a failure: read as a BigInt it cannot itself fail.
    latest.setReadBigInts(true);
    for (const lane of lanes) {
      const cid = String(lane.conversation_id),
        scope = String(lane.scope_id);
      const data = this.read(cid, scope);
      if (!data) continue;
      const r = count.get(cid, scope)!;
      const last = latest.get(cid, scope);
      this.write(cid, scope, {
        ...data,
        items: Number(r.items),
        tools: Number(r.tools),
        pending: Number(r.pending),
        ...(last
          ? {
              lastTitle: String(last.title).slice(0, 200),
              lastActivity: describe({
                title: String(last.title),
                activity: useRow("items",last.id,last.detail,() => storedRow<ItemDetail>("items",last.id,last.detail,"detail").activity,"detail"),
              }),
            }
          : {}),
      });
      this.db
        .prepare(
          "UPDATE executions SET last_seq=max(last_seq,?) WHERE conversation_id=? AND id=?",
        )
        .run(Number(r.last_seq), cid, scope);
    }
  }
}
interface ExecutionData {
  items: number;
  tools: number;
  pending: number;
  lastTitle?: string;
  lastActivity?: string;
  lastProgress?: string;
  tokens?: number;
  taskId?: string;
  taskType?: string;
  nativeThreadId?: string;
  background?: boolean;
  depth?: number;
  model?: string;
  requestedModel?: string;
  effort?: string;
  resolution?: string;
  control?: {
    stop: "requested" | "accepted" | "failed";
    at: number;
    error?: string;
  };
  /** The row stands for a whole chat the agent started (docs/orchestra.md). */
  chat?: StartedChat;
}
