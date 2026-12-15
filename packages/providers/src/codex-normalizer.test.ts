import { expect, it } from "vitest";
import type { Event } from "@cadrega/contracts";
import { TurnEmitter, type ProviderContext } from "./types";
import { CodexNormalizer, normalizeCodex } from "./codex-normalizer";
it("keeps incremental command output ordered and does not replay the final aggregate", () => {
  const events: Event[] = [];
  const emitter = new TurnEmitter({
    conversationId: "c",
    runId: "r",
    turnId: "turn-r",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "test",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    approve: async () => ({ allow: false }),
    emit: (e) => {
      events.push(e);
    },
  } as ProviderContext);
  for (const m of [
    {
      method: "item/started",
      params: {
        item: { id: "tool", type: "commandExecution", command: "pnpm test" },
      },
    },
    {
      method: "item/commandExecution/outputDelta",
      params: { itemId: "tool", delta: "PASS " },
    },
    {
      method: "item/commandExecution/outputDelta",
      params: { itemId: "tool", delta: "tests\n" },
    },
    {
      method: "item/completed",
      params: {
        item: {
          id: "tool",
          type: "commandExecution",
          status: "completed",
          aggregatedOutput: "PASS tests\n",
        },
      },
    },
  ])
    normalizeCodex(m, emitter);
  expect(events.filter((e) => e.type === "item.start")).toHaveLength(1);
  expect(events.filter((e) => e.type === "item.complete")).toHaveLength(1);
  expect(events[0]).toMatchObject({
    type: "item.start",
    item: { turnId: "turn-r", native: { itemId: "tool" } },
  });
  expect(
    events
      .filter(
        (e): e is Extract<Event, { type: "item.part" }> =>
          e.type === "item.part" && e.part.kind === "output",
      )
      .map((e) => e.text)
      .join(""),
  ).toBe("PASS tests\n");
});
it("shows failed tools and file diffs independently of assistant messages", () => {
  const events: Event[] = [];
  const emitter = new TurnEmitter({
    conversationId: "c",
    runId: "r",
    turnId: "turn-r",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "test",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    approve: async () => ({ allow: false }),
    emit: (e) => {
      events.push(e);
    },
  } as ProviderContext);
  normalizeCodex(
    {
      method: "item/completed",
      params: {
        item: {
          id: "f",
          type: "fileChange",
          status: "failed",
          changes: [{ path: "a.ts", diff: "-a\n+b" }],
        },
      },
    },
    emitter,
  );
  expect(events[0]).toMatchObject({
    type: "item.start",
    item: { kind: "tool", title: "File changes" },
  });
  expect(events.at(-1)).toMatchObject({
    type: "item.complete",
    status: "failed",
  });
  expect(
    events
      .filter((e) => e.type === "item.part")
      .map((e) => e.text)
      .join(""),
  ).toContain("-a\n+b");
  expect(events[0]).toMatchObject({
    item: { activity: { kind: "file.change", files: [{ path: "a.ts" }] } },
  });
});

it("splits large deltas without breaking Unicode and releases completed text buffers", () => {
  const events: Event[] = [];
  const emitter = new TurnEmitter({
    conversationId: "c",
    runId: "r",
    turnId: "turn-r",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    approve: async () => ({ allow: false }),
    emit: (e) => {
      events.push(e);
    },
  });
  const text = "x".repeat(16383) + "🪑".repeat(9000);
  emitter.start("unicode", "tool", "Unicode");
  emitter.delta("unicode", text);
  emitter.complete("unicode");
  const chunks = events
    .filter((e) => e.type === "item.part")
    .map((e) => e.text);
  expect(chunks.every((c) => Buffer.from(c).toString() === c)).toBe(true);
  expect(chunks.join("")).toBe(text);
  expect(emitter.items.get("unicode")?.text).toBe("");
});
it("keeps 256 frames of an agent it cannot place yet, drops the rest and says it once, and the turn goes on", () => {
  // 2026-10-28: a forked Codex chat's 26-minute turn failed on a child's frames that no spawn placed.
  const events: Event[] = [];
  const emitter = new TurnEmitter({
    conversationId: "c", runId: "r", turnId: "turn-r", provider: "codex", cwd: "/tmp", model: "", text: "test",
    instruction: "", session: null, signal: new AbortController().signal, env: {}, approve: async () => ({ allow: false }),
    emit: (e) => { events.push(e); },
  } as ProviderContext);
  const normalizer = new CodexNormalizer(emitter);
  normalizer.setRoot("root");
  const child = (n: number) => ({
    method: n % 2 ? "item/completed" : "item/started",
    params: { threadId: "lost", item: { id: `cmd-${Math.floor(n / 2)}`, type: "commandExecution", command: "ls", status: "completed", aggregatedOutput: "" } },
  });
  for (let n = 0; n < 400; n++) expect(() => normalizer.accept(child(n))).not.toThrow();
  const notices = events.filter((e) => e.type === "item.start" && e.item.kind === "notice");
  expect(notices).toMatchObject([{ item: { title: "Attività di un agente non mostrata" } }]);
  // The root goes on.
  normalizer.accept({ method: "item/completed", params: { threadId: "root", item: { id: "a", type: "agentMessage", text: "fatto" } } });
  expect(events.some((e) => e.type === "item.start" && e.item.kind === "assistant")).toBe(true);
  // Placed later, the agent's first 256 frames are shown: 128 commands.
  normalizer.accept({ method: "item/completed", params: { threadId: "root", item: { id: "spawn", type: "collabAgentToolCall", tool: "spawnAgent", receiverThreadIds: ["lost"] } } });
  const placed = events.filter((e) => e.type === "item.start" && e.item.kind === "tool" && e.item.native?.threadId === "lost");
  expect(placed).toHaveLength(128);
});
