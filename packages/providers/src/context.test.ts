import { expect, it, vi } from "vitest";
import { codexContext, claudeContext, ContextSampler } from "./context";
import { TurnEmitter } from "./types";
import { ClaudeNormalizer } from "./claude-normalizer";
import type { Event } from "@cadrega/contracts";

it("invalidates parent context on root compaction only and closes its observation channel at seal", () => {
  const events: Event[] = [];
  const emitter = new TurnEmitter({
    conversationId: "c",
    turnId: "t",
    runId: "r",
    provider: "claude",
    cwd: "/tmp",
    model: "default",
    text: "test",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    approve: async () => ({ allow: false }),
    emit: (event) => {
      events.push(event);
    },
  });
  const normalizer = new ClaudeNormalizer(emitter);
  normalizer.accept({
    type: "system",
    subtype: "init",
    session_id: "native",
    model: "actual",
  });
  normalizer.accept({
    type: "system",
    subtype: "compact_boundary",
    parent_tool_use_id: "child",
  });
  expect(emitter.contextEpoch).toBe(0);
  normalizer.accept({
    type: "system",
    subtype: "status",
    status: "compacting",
  });
  normalizer.accept({ type: "system", subtype: "compact_boundary" });
  expect(emitter.contextEpoch).toBe(2);
  expect(events.filter((e) => e.type === "context.updated")).toMatchObject([
    {
      observation: {
        status: "invalidated",
        used: null,
        nativeSessionId: "native",
      },
    },
    {
      observation: {
        status: "invalidated",
        used: null,
        nativeSessionId: "native",
      },
    },
  ]);
  emitter.seal("completed");
  const count = events.length;
  emitter.observeContext(codexContext({ last: { totalTokens: 1 } })!);
  expect(events).toHaveLength(count);
});

it("uses Codex's last request without double counting cache/reasoning or substituting cumulative usage", () => {
  expect(
    codexContext({
      total: { totalTokens: 900000 },
      modelContextWindow: 256000,
    }),
  ).toBeNull();
  expect(
    codexContext({
      last: {
        totalTokens: 23000,
        cachedInputTokens: 10000,
        reasoningOutputTokens: 2000,
      },
      total: { totalTokens: 900000 },
      modelContextWindow: 256000,
    }),
  ).toMatchObject({
    used: 23000,
    capacity: 256000,
    categories: {},
    autoCompactThreshold: null,
  });
  expect(codexContext({ last: { totalTokens: 0 } })).toMatchObject({
    used: 0,
    capacity: null,
  });
  for (const totalTokens of [-1, NaN, Infinity, "100", null])
    expect(codexContext({ last: { totalTokens } })).toBeNull();
});

it("keeps Claude capacity and compaction separate; ignores nested and deferred category duplicates", () => {
  const raw = {
    totalTokens: 18647,
    rawMaxTokens: 200000,
    maxTokens: 200000,
    autoCompactThreshold: 167000,
    model: "claude-haiku-4-5",
    isAutoCompactEnabled: true,
    categories: [
      { name: "System tools", tokens: 15504 },
      { name: "System tools (deferred)", tokens: 11735, isDeferred: true },
      { name: "MCP tools", tokens: 588 },
      { name: "Skills", tokens: 1121 },
      { name: "Messages", tokens: 1839 },
      { name: "Free space", tokens: 180948 },
    ],
    skills: { tokens: 1121 },
    apiUsage: { input_tokens: 10000 },
    agents: [{ tokens: 50000 }],
  };
  expect(claudeContext(raw)).toMatchObject({
    used: 18647,
    capacity: 200000,
    autoCompactThreshold: 167000,
    categories: {
      toolDefinitions: 15504,
      mcp: 588,
      skills: 1121,
      conversation: 1839,
    },
  });
  expect(claudeContext({ ...raw, totalTokens: undefined })).toBeNull();
  expect(
    claudeContext({
      totalTokens: 1,
      categories: [{ name: "New category", tokens: 1 }],
    })?.categories,
  ).toEqual({});
});

it("bounds slow context controls, discards pre-compaction results and suppresses late callbacks", async () => {
  vi.useFakeTimers();
  try {
    let resolve!: (v: unknown) => void,
      epoch = 0;
    const read = vi.fn(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      ),
      accept = vi.fn();
    const sampler = new ContextSampler(read, () => epoch, accept, 50);
    const pending = sampler.sample(true);
    await vi.advanceTimersByTimeAsync(51);
    await pending;
    const second = sampler.sample(true);
    await vi.advanceTimersByTimeAsync(51);
    await second;
    expect(read).toHaveBeenCalledTimes(1);
    epoch++;
    resolve({ used: 50 });
    await vi.advanceTimersByTimeAsync(0);
    expect(accept).not.toHaveBeenCalled();
    const final = sampler.sample(true);
    await vi.advanceTimersByTimeAsync(0);
    sampler.stop();
    resolve({ used: 1 });
    await final;
    expect(accept).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
