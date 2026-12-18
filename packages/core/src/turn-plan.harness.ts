/**
 * A core for the turn plan's tests (docs/piano-di-turno.md): a real engine on an in-memory database
 * with the REAL cadrega_turn server, synthetic adapters that do what a provider does (report the
 * raw call of `update_plan` as a tool row, then call the server with the session's token, naming
 * the tool use in `_meta` as Claude Code does), and the readings the tests make: the record as a
 * window is told it, the journal, the timeline's checklist rebuilt from the journal, the pushes.
 */
import { randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { turnPlanSteps, type Conversation, type Item, type Push, type SavedEvent } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { latestChecklist } from "../../client/src/work-log";
import { serveTurnMcp } from "./turn-plan";

export const ROOT = process.cwd();
const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
export const FIVE = ["Read the code", "Find the cause", "Fix it", "Run the tests", "Update the docs"].map((content, i) => ({ content, status: i === 0 ? "in_progress" : "pending" }));

type Cleanup = Array<() => Promise<unknown>>;
type Providers = "claude" | "codex" | "grok" | "mistral" | "demo";

export async function turnCore(cleanup: Cleanup, adapters: Partial<Record<Providers, Adapter>>, options: { apps?: { on: Set<string> }; browser?: unknown } = {}) {
  const db = new Database(":memory:");
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const turnMcp = await serveTurnMcp();
  const apps = options.apps;
  const appsStub = apps
    ? ({ active: () => new Set(apps.on), enabled: (id: string) => apps.on.has(id), listeners: new Set(), sessionServers: async () => [], instruction: async () => "" } as never)
    : undefined;
  const engine = new Engine(storage, adapters as never, {
    defaultCwd: ROOT,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
    turnMcp,
    ...(appsStub ? { apps: appsStub } : {}),
    ...(options.browser ? { browser: options.browser as never } : {}),
  });
  await engine.init();
  const pushes: Push[] = [];
  engine.listeners.add((push) => pushes.push(push));
  cleanup.push(async () => {
    await engine.close().catch(() => {});
    await turnMcp.close();
    db.close();
  });
  const chat = async (provider: Providers) => (await engine.request({ method: "conversation.create", cwd: ROOT, provider })) as Conversation;
  const run = async (c: Conversation, text = "work") => {
    await engine.request({ method: "run.start", conversationId: c.id, text });
    await vi.waitFor(() => expect(engine.runs.get(c.id)).toBeTruthy());
    return engine.runs.get(c.id)!;
  };
  const finish = async (c: Conversation) => {
    await engine.runs.get(c.id)?.done;
    await engine.flush();
  };
  const journal = (c: Conversation) => db.journal(c.id, 0, 5000);
  /** The chat's record as a window is told it: the open run's list is live state (the engine's `published`). */
  const shown = (id: string) => (engine as unknown as { published(c: Conversation): Conversation }).published(engine.conversations.get(id)!);
  return { engine, db, chat, run, finish, journal, shown, pushes, turnMcp };
}

/** A provider's session with the tool: its raw call reported as a row, then the real server called. */
export async function planner(cleanup: Cleanup, ctx: ProviderContext) {
  const emit = new TurnEmitter(ctx);
  const transport = new StreamableHTTPClientTransport(new URL(ctx.turn!.url), { requestInit: { headers: { Authorization: `Bearer ${ctx.turn!.token}` } } });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  cleanup.push(() => client.close());
  let n = 0;
  /** A row for a call: its tool use, a sub-agent's or not. */
  const row = (id: string, args: unknown, sub = false) => {
    const key = `call:${id}`;
    emit.start(key, "tool", "mcp__cadrega_turn__update_plan", "", { itemId: id }, {
      activity: { kind: "mcp", server: "cadrega_turn", tool: "mcp__cadrega_turn__update_plan" },
      ...(sub ? { agent: { id: "agent-1", name: "Explore" } } : {}),
    } as never);
    emit.snapshot(key, { id: "input", kind: "input", format: "json" }, JSON.stringify(args));
  };
  /** The server's answer to a call that names `id` (no row unless asked). */
  const send = async (args: Record<string, unknown>, id?: string) => {
    const result = await client.callTool({ name: "update_plan", arguments: args, ...(id ? { _meta: { "claudecode/toolUseId": id } } : {}) });
    return { text: (result.content as Array<{ text: string }>)[0]!.text, error: !!result.isError };
  };
  /** A call as Claude Code makes one: its row first, then the call naming the same tool use. */
  const call = async (args: Record<string, unknown>, id = `toolu_${randomUUID().slice(0, 8)}_${++n}`) => {
    row(id, args);
    return send(args, id);
  };
  /** The same JSON-RPC request, in the same MCP session, sent as it is: what a retry of the transport is. */
  const raw = async (id: number | string, args: Record<string, unknown>, signal?: AbortSignal) => {
    const response = await fetch(ctx.turn!.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ctx.turn!.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-session-id": transport.sessionId!,
        "mcp-protocol-version": transport.protocolVersion ?? "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "update_plan", arguments: args } }),
      ...(signal ? { signal } : {}),
    });
    const body = (await response.json().catch(() => ({}))) as { result?: { content: Array<{ text: string }>; isError?: boolean } };
    return { status: response.status, text: body.result?.content[0]?.text ?? "", error: !!body.result?.isError };
  };
  /** A row of work beside the call, as the message's other tool. */
  const work = (name: string) => {
    emit.start(`work:${name}`, "tool", "Bash", "", {}, { activity: { kind: "command", command: name } });
    emit.complete(`work:${name}`);
  };
  return { emit, row, send, call, raw, work, client, transport };
}

export const statuses = (steps: { status: string }[] | undefined) => (steps ?? []).map((s) => s.status);

/** The items of a chat's journal, rebuilt as a window's client merges them (start, parts, updates). */
export function itemsOf(events: SavedEvent[]): Item[] {
  const items = new Map<string, Item & { parts: NonNullable<Item["parts"]> & { text: string }[] }>();
  let order = 0;
  for (const e of events) {
    if (e.type === "item.start") items.set(e.item.id, { ...(e.item as Item), order: order++, seq: e.seq, length: 0, parts: [] } as never);
    else if (e.type === "item.part") {
      const item = items.get(e.itemId);
      if (!item) continue;
      const at = item.parts.findIndex((p) => p.id === e.part.id);
      const text = e.operation === "append" && at >= 0 ? item.parts[at]!.text + e.text : e.text;
      const part = { ...e.part, revision: e.revision, length: text.length, text } as never;
      if (at >= 0) item.parts[at] = part;
      else item.parts.push(part);
    } else if (e.type === "item.update") {
      const item = items.get(e.itemId);
      if (item) Object.assign(item, e.patch);
    }
  }
  return [...items.values()];
}
/** The timeline's checklist of a run (`latestChecklist`, the live row's list) as its steps' states and words. */
export function checklistOf(events: SavedEvent[], runId: string) {
  const list = latestChecklist(itemsOf(events).filter((i) => i.runId === runId));
  const part = list?.parts?.find((p) => p.kind === "plan" && p.format === "json") as { text?: string } | undefined;
  return part?.text ? turnPlanSteps(part.text) : undefined;
}
