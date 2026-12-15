/**
 * A provider's own items are never touched by the turn plan (docs/piano-di-turno.md, the conductor's
 * decision A of 1 Dec 2026): what a provider's normalizer emits reaches the journal through
 * `Engine.emit` exactly as on the main line dc86d03d, with the app «plan» on or off. The fixture
 * `fixtures/turn-plan-native-journal.json` was written by THIS file run on dc86d03d
 * (TURN_PLAN_JOURNAL_FIXTURE=<path>); here the same runs are compared with it.
 *
 * The runs: Codex with a 13-step native plan (12 done, the 13th in progress) and its `explanation`,
 * updated once; Grok through its real normalizer with a failed `enter_plan_mode` (a tool its
 * normalizer classifies as plan activity), a native list, and an unnamed `use_tool` cut by a lost
 * transport. Only what the journal holds of items is compared, without ids and stamps.
 */
import { afterEach, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Conversation, SavedEvent } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../providers/src/types";
import { GrokNormalizer } from "../../providers/src/grok-normalizer";

const ROOT = process.cwd();
const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
const FIXTURE = new URL("./fixtures/turn-plan-native-journal.json", import.meta.url);
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const codex: Adapter = async (ctx) => {
  const e = new TurnEmitter(ctx);
  const steps = Array.from({ length: 13 }, (_, i) => ({ step: `native step ${i + 1} ${"of a long description ".repeat(i === 3 ? 20 : 0)}`.trim(), status: i < 12 ? "completed" : "inProgress" }));
  e.start("plan", "tool", "Plan", "", { itemId: "native-plan" }, { activity: { kind: "plan", scope: "turn", planActionable: false } });
  e.snapshot("plan", { id: "plan", kind: "plan", format: "json" }, JSON.stringify({ explanation: "Twelve done, the thirteenth at work.", steps: steps.slice(0, 12) }));
  e.snapshot("plan", { id: "plan", kind: "plan", format: "json" }, JSON.stringify({ explanation: "Twelve done, the thirteenth at work.", steps }));
  e.start("cmd", "tool", "Bash", "", { itemId: "cmd" }, { activity: { kind: "command", command: "ls" } });
  e.complete("cmd");
  e.complete("plan");
};
const grok: Adapter = async (ctx) => {
  const n = new GrokNormalizer(new TurnEmitter(ctx), "root", "grok-real", 500000);
  const update = (u: object) => n.update({ sessionId: "root", update: u, _meta: {} });
  update({ sessionUpdate: "tool_call", kind: "other", toolCallId: "plan-mode", title: "enter_plan_mode", _meta: { "x.ai/tool": { name: "enter_plan_mode" } } });
  update({ sessionUpdate: "tool_call_update", toolCallId: "plan-mode", status: "failed" });
  update({ sessionUpdate: "plan", entries: [{ content: "Read", status: "completed", priority: "medium" }, { content: "Write", status: "in_progress", priority: "medium" }] });
  update({ sessionUpdate: "tool_call", kind: "other", toolCallId: "unresolved", title: "use_tool", _meta: { "x.ai/tool": { name: "use_tool" } } });
  n.finish();
  throw new Error("transport lost");
};

/** The journal's item events without ids, stamps and run identity, with each event's scope: what a provider wrote, as it reached the journal. */
function itemsWritten(events: SavedEvent[]) {
  const ids = new Map<string, string>();
  const id = (raw: string) => ids.get(raw) ?? (ids.set(raw, `item-${ids.size + 1}`), ids.get(raw)!);
  return events.flatMap((e): unknown[] => {
    if (e.type === "item.start") {
      const { id: raw, conversationId: _c, runId: _r, turnId: _t, createdAt: _at, ...item } = e.item as typeof e.item & { createdAt?: number };
      return [{ type: e.type, id: id(raw), scope: e.context?.scope, item }];
    }
    if (e.type === "item.part" || e.type === "item.update" || e.type === "item.complete" || e.type === "item.delta") {
      const { eventId: _e, occurredAt: _o, seq: _s, context: _x, conversationId: _c, schemaVersion: _v, itemId, ...rest } = e as unknown as Record<string, unknown> & { itemId: string };
      return [{ ...rest, itemId: id(itemId), scope: (e.context as { scope?: string } | undefined)?.scope }];
    }
    return [];
  });
}

async function journals(plan: "on" | "off") {
  const db = new Database(":memory:");
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  // The turn plan's server where this code has one (not on dc86d03d), as the core serves it.
  const turn = await import("./turn-plan").then((m: { serveTurnMcp?: () => Promise<{ close(): Promise<void> }> }) => m.serveTurnMcp?.()).catch(() => undefined);
  const on = new Set(plan === "on" ? ["plan"] : []);
  const apps = { active: () => new Set(on), enabled: (x: string) => on.has(x), listeners: new Set(), sessionServers: async () => [], instruction: async () => "" };
  const engine = new Engine(storage, { codex, grok } as never, { defaultCwd: ROOT, history: () => ({ instruction: "", env: {}, revoke() {} }), apps: apps as never, ...(turn ? { turnMcp: turn as never } : {}) });
  await engine.init();
  cleanup.push(async () => {
    await engine.close().catch(() => {});
    await turn?.close();
    db.close();
  });
  const out: Record<string, unknown> = {};
  for (const provider of ["codex", "grok"] as const) {
    const c = (await engine.request({ method: "conversation.create", cwd: ROOT, provider })) as Conversation;
    await engine.request({ method: "run.start", conversationId: c.id, text: "work" });
    for (let i = 0; i < 200 && !engine.runs.get(c.id); i++) await new Promise((r) => setTimeout(r, 5));
    await engine.runs.get(c.id)?.done;
    await engine.flush();
    out[provider] = itemsWritten(db.journal(c.id, 0, 5000));
  }
  return out;
}

it("a provider's own items reach the journal exactly as on dc86d03d, with the app «plan» on and off", async () => {
  const written = process.env.TURN_PLAN_JOURNAL_FIXTURE;
  if (written) {
    // On dc86d03d: the reference.
    mkdirSync(dirname(written), { recursive: true });
    writeFileSync(written, JSON.stringify(await journals("off"), null, 1) + "\n");
    return;
  }
  const reference = JSON.parse(readFileSync(FIXTURE, "utf8"));
  // The 13th step, the explanation and the long words are in the reference itself.
  expect(JSON.stringify(reference)).toContain("native step 13");
  expect(JSON.stringify(reference)).toContain("Twelve done, the thirteenth at work.");
  expect(JSON.stringify(reference)).toContain("plan-mode");
  expect(JSON.stringify(reference)).toContain("unresolved");
  expect(await journals("off")).toEqual(reference);
  expect(await journals("on")).toEqual(reference);
});
