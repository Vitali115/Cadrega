import { expect, it } from "vitest";
import type { Event } from "@cadrega/contracts";
import { TurnEmitter, type ProviderContext } from "./types";
import { MetaNormalizer } from "./meta-normalizer";
function setup() {
  const events: Event[] = [];
  const emit = new TurnEmitter({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "meta",
    cwd: "/tmp",
    model: "muse",
    text: "",
    instruction: "",
    session: null,
    env: {},
    approve: async () => ({ allow: false }),
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
  } as ProviderContext);
  emit.session("root", "muse");
  const n = new MetaNormalizer(emit, "root", "muse");
  let cursor = 0;
  const item = (value: any, sid = "root") =>
    n.event({
      method: value.status === "inProgress" ? "item/started" : "item/completed",
      params: {
        sessionId: sid,
        viewCursor: String(++cursor),
        item: { revision: 1, status: "inProgress", ...value },
      },
    });
  const delta = (itemId: string, delta: string, field = "text", sid = "root") =>
    n.event({
      method: "item/delta",
      params: {
        sessionId: sid,
        itemId,
        delta,
        field,
        viewCursor: String(++cursor),
      },
    });
  return { events, emit, n, item, delta };
}
it("keeps native item order, rejects stale revisions and reconciles authoritative text without duplicating deltas", () => {
  const { events, emit, n, item, delta } = setup();
  item({ itemId: "think", kind: "reasoning" });
  delta("think", "Consider", "summary.0");
  item({
    itemId: "think",
    kind: "reasoning",
    revision: 2,
    status: "completed",
    summary: ["Consider"],
  });
  item({
    itemId: "read",
    kind: "toolCall",
    tool: "read_file",
    args: '{"path":"a.ts"}',
  });
  item({
    itemId: "read",
    kind: "toolCall",
    tool: "read_file",
    revision: 2,
    status: "completed",
    visibleOutput: "contents",
  });
  item({ itemId: "answer", kind: "agentMessage" });
  delta("answer", "Hel");
  delta("answer", "lo");
  item({
    itemId: "answer",
    kind: "agentMessage",
    revision: 2,
    status: "completed",
    text: "Hello!",
  });
  item({ itemId: "answer", kind: "agentMessage", revision: 1, text: "stale" });
  n.finish();
  emit.seal("completed");
  expect(
    events.filter((e) => e.type === "item.start").map((e) => e.item.kind),
  ).toEqual(["reasoning", "tool", "assistant"]);
  const text = events
    .filter((e) => e.type === "item.part")
    .filter((e) => e.itemId === emit.id("root:answer"));
  expect(text.map((e) => e.text).join("")).toBe("Hello!");
  expect(
    events.some(
      (e) => e.type === "item.update" && e.patch.responsePhase === "final",
    ),
  ).toBe(true);
});
it("keeps child and nested activity separate from the parent Bot answer, including colliding native item ids", () => {
  const { events, n, item } = setup();
  n.child({
    sessionId: "child",
    parentSessionId: "root",
    item: {
      itemId: "spawn",
      kind: "subagent",
      subagentId: "agent",
      childSessionId: "child",
      revision: 1,
      status: "inProgress",
      role: "Research",
    },
  });
  n.child({
    sessionId: "nested",
    parentSessionId: "child",
    item: {
      itemId: "spawn2",
      kind: "subagent",
      subagentId: "nested-agent",
      childSessionId: "nested",
      revision: 1,
      status: "inProgress",
      role: "Nested",
    },
  });
  item(
    {
      itemId: "same",
      kind: "agentMessage",
      status: "completed",
      text: "CHILD",
    },
    "child",
  );
  item(
    {
      itemId: "same",
      kind: "agentMessage",
      status: "completed",
      text: "NESTED",
    },
    "nested",
  );
  item({
    itemId: "same",
    kind: "agentMessage",
    status: "completed",
    text: "ROOT",
  });
  const rows = events.filter((e) => e.type === "item.start");
  expect(new Set(rows.map((e) => e.item.id)).size).toBe(5);
  expect(rows[2]!.item.agent?.id).toBe("agent");
  expect(rows[2]!.item.agent?.activationId).toBe(rows[0]!.item.id);
  expect(rows[2]!.item.parentItemId).toBe(rows[0]!.item.id);
  expect(rows[3]!.item.agent?.parentAgentId).toBe("agent");
  expect(rows[3]!.item.agent?.activationId).toBe(rows[1]!.item.id);
  expect(rows[4]!.item.agent).toBeUndefined();
});
it("preserves partial output on cancellation and exposes unsupported native item kinds", () => {
  const { events, emit, item, delta } = setup();
  item({
    itemId: "tool",
    kind: "toolCall",
    tool: "exec_command",
    args: '{"cmd":"sleep 30"}',
  });
  delta("tool", "working", "output");
  item({
    itemId: "future",
    kind: "new-native-kind",
    status: "completed",
    fallbackText: "Native detail",
  });
  emit.seal("interrupted");
  delta("tool", "late", "output");
  expect(
    events.filter((e) => e.type === "item.start")[1]!.item.activity,
  ).toMatchObject({ kind: "unknown", nativeType: "new-native-kind" });
  expect(
    events.filter((e) => e.type === "item.part").some((e) => e.text === "late"),
  ).toBe(false);
  expect(
    events.some(
      (e) => e.type === "item.complete" && e.status === "interrupted",
    ),
  ).toBe(true);
});
it("uses context occupancy rather than cumulative billing usage", () => {
  const { n, events } = setup();
  n.event({
    method: "session/tokenUsage",
    params: { sessionId: "root", cumulative: { inputTokens: 999999 } },
  });
  n.event({
    method: "session/contextUsage",
    params: { sessionId: "root", usedTokens: 120, windowTokens: 1000 },
  });
  const contexts = events.filter((e) => e.type === "context.updated");
  expect(contexts).toHaveLength(1);
  expect(contexts[0]!.observation).toMatchObject({
    used: 120,
    capacity: 1000,
    method: "meta-context-usage",
  });
});
