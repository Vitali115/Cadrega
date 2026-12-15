import { expect, it } from "vitest";
import type { Item, Turn } from "@cadrega/contracts";
import { botActivity, botDate, botItems, botRows } from "./bot-timeline";
const item = (
  id: string,
  kind: Item["kind"],
  order: number,
  patch: Partial<Item> = {},
): Item => ({
  id,
  kind,
  order,
  seq: order,
  conversationId: "c",
  runId: "r",
  text: id,
  title: id,
  status: "completed",
  provider: "codex",
  length: id.length,
  ...patch,
});
const turns = (status: Turn["status"]) => new Map([["r", { status } as Turn]]);
it.each(["final", "messages"] as const)("isolates speech in %s mode while preserving typed text, activity, questions and results", display => {
  const all = [
    item("typed", "user", 1),
    item("spoken", "user", 2, { voice: true }),
    item("delegated", "user", 3, { voiceCallId: "call" }),
    item("work", "tool", 4, { status: "running", activity: { kind: "file.change", files: [{ path: "ciao.txt" }] } }),
  ];
  expect(botActivity(all, "r")).toContain("ciao.txt");
  const waiting = item("permission", "tool", 5, {
    status: "running", activity: { kind: "approval", decision: "pending" },
    questionnaire: { state: "pending", requestId: "q", questions: [] },
  });
  expect(botActivity([...all, waiting], "r")).toBe("Aspetto la tua risposta");
  expect(botItems([...all, waiting], turns("running"), display).map(i => i.id)).toEqual(["typed", "permission"]);
  const done = [
    ...all, item("result", "assistant", 6), item("goodbye", "assistant", 7, { voice: true }),
    item("card", "notice", 8, { call: {
      callId: "call", kind: "bot", direction: "outgoing", engine: "grok", voice: "eve", videoEnabled: false,
      startedAt: 1, durationMs: 2000, entryCount: 2, status: "ended", summaryStatus: "pending",
    } }),
  ];
  expect(botItems(done, turns("completed"), display).map(i => i.id)).toEqual(["typed", "result", "card"]);
});

it("waits for turn completion and then shows only root final text, keeping the original activity intact", () => {
  const all = [
    item("user", "user", 1),
    item("progress", "assistant", 2, { responsePhase: "commentary" }),
    item("tool", "tool", 3),
    item("child", "assistant", 4, { agent: { id: "child" } }),
    item("final", "assistant", 5, { responsePhase: "final" }),
  ];
  expect(botItems(all, turns("running")).map((i) => i.id)).toEqual([
    "user",
  ]);
  expect(botItems(all, turns("completed")).map((i) => i.id)).toEqual([
    "user",
    "final",
  ]);
  expect(all).toHaveLength(5);
});
it("retains all text blocks of Claude's last message, excluding earlier narration", () => {
  const all = [
    item("first", "assistant", 1, {
      provider: "claude",
      native: { messageId: "a" },
    }),
    item("tool", "tool", 2),
    item("part1", "assistant", 3, {
      provider: "claude",
      native: { messageId: "b" },
    }),
    item("part2", "assistant", 4, {
      provider: "claude",
      native: { messageId: "b" },
    }),
  ];
  expect(botItems(all, turns("completed")).map((i) => i.id)).toEqual([
    "part1",
    "part2",
  ]);
});

it("keeps every explicit native final message so a following acknowledgement cannot hide a question", () => {
  const all = [item("question", "assistant", 1, { responsePhase: "final" }), item("waiting", "assistant", 2, { responsePhase: "final" })];
  expect(botItems(all, turns("running"))).toEqual([]);
  expect(botItems(all, turns("completed")).map(i => i.id)).toEqual(["question", "waiting"]);
});
it("does not present abandoned commentary or a failed partial response as a final answer", () => {
  const all = [item("comment", "assistant", 1), item("tool", "tool", 2)];
  expect(botItems(all, turns("completed"))).toEqual([]);
  expect(
    botItems(
      [
        item("partial", "assistant", 1),
        item("error", "notice", 2, { status: "failed" }),
      ],
      turns("failed"),
    ).map((i) => i.id),
  ).toEqual(["error"]);
  expect(
    botItems(
      [item("comment", "assistant", 1, { responsePhase: "commentary" })],
      turns("completed"),
    ),
  ).toEqual([]);
});
it("keeps submitted questionnaires and hides pending tool details in final-only mode", () => {
  const questionnaire = {
    requestId: "q",
    state: "answered" as const,
    questions: [],
    answers: {},
  };
  const all = [
    item("question", "tool", 1),
    item("answer", "user", 2, { questionnaire }),
  ];
  expect(botItems(all, turns("running")).map((i) => i.id)).toEqual([
    "answer",
  ]);
});
it("shows every root text once whole in messages mode, leaving tools and sub-agents in history", () => {
  const all = [
    item("user", "user", 1),
    item("progress", "assistant", 2, { responsePhase: "commentary" }),
    item("tool", "tool", 3),
    item("thought", "reasoning", 4),
    item("child", "assistant", 5, { agent: { id: "child" } }),
    item("streaming", "assistant", 6, { status: "running", text: "Sto scri" }),
    item("empty", "assistant", 7, { text: " " }),
    item("sent", "notice", 8, { botMessage: { direction: "out", peers: ["b"], text: "ciao", hop: 1 } }),
  ];
  expect(botItems(all, turns("running"), "messages").map((i) => i.id)).toEqual([
    "user",
    "progress",
    "sent",
  ]);
});
it("folds Bot messages between two bubbles into one line, and dates and marks what is new", () => {
  const out = (id: string, order: number, at: number) =>
    item(id, "notice", order, { createdAt: at, botMessage: { direction: "out", peers: ["b"], text: id, hop: 1 } });
  const inbound = (id: string, order: number, at: number) =>
    item(id, "user", order, { createdAt: at, botMessage: { direction: "in", peers: ["b"], text: id, hop: 2 } });
  const day = new Date(2026, 8, 23, 3, 4).getTime();
  const all = [
    item("old", "assistant", 1, { createdAt: day - 26 * 3600_000 }),
    item("mine", "user", 2, { createdAt: day }),
    item("reply", "assistant", 3, { createdAt: day + 30_000 }),
    out("to-b", 4, day + 40_000),
    item("waiting", "assistant", 5, { createdAt: day + 50_000 }),
    inbound("from-b", 6, day + 90_000),
    item("heard", "assistant", 7, { createdAt: day + 95_000 }),
    out("back", 8, day + 96_000),
    inbound("again", 9, day + 120_000),
    item("closed", "assistant", 10, { createdAt: day + 125_000 }),
  ];
  const rows = botRows(all, { after: day + 60_000, until: day + 200_000 });
  expect(rows.map((r) => (r.type === "notice" ? r.items.map((i) => i.id).join("+") : r.type === "item" ? r.id : r.type))).toEqual([
    "date", "old", "date", "mine", "reply", "to-b", "waiting", "new", "from-b", "heard", "back+again", "closed",
  ]);
  // Arrived while the chat was open: no divider.
  expect(botRows(all, { after: day + 60_000, until: day + 60_000 }).some((r) => r.type === "new")).toBe(false);
  expect(botDate(day, day + 60_000)).toBe("Oggi 3:04");
  expect(botDate(day - 24 * 3600_000, day)).toBe("Ieri 3:04");
  expect(botDate(new Date(2026, 8, 21, 2, 24).getTime(), day)).toBe("lun 21 set 2:24");
  expect(botDate(new Date(2025, 8, 21, 2, 24).getTime(), day)).toBe("21 set 2025 2:24");
});
it("places a question in the chat while it waits, then lets the answer take its place", () => {
  const questionnaire = (state: "pending" | "answered" | "interrupted") => ({
    requestId: "q",
    state,
    questions: [],
  });
  const ids = (state: "pending" | "answered" | "interrupted", rest: Item[] = []) =>
    botItems(
      [item("q", "tool", 1, { questionnaire: questionnaire(state) }), ...rest],
      turns("running"),
    ).map((i) => i.id);
  expect(ids("pending")).toEqual(["q"]);
  expect(ids("interrupted")).toEqual(["q"]);
  expect(
    ids("answered", [
      item("answer:q", "user", 2, { questionnaire: questionnaire("answered") }),
    ]),
  ).toEqual(["answer:q"]);
});
it("names the current activity in the chat's words, and thinks between tools", () => {
  const running = (id: string, kind: Item["kind"], order: number, patch: Partial<Item> = {}) =>
    item(id, kind, order, { status: "running", ...patch });
  expect(botActivity([], null)).toBe("");
  expect(botActivity([item("done", "tool", 1)], "r")).toBe("Sta pensando…");
  expect(botActivity([item("done", "tool", 1)], "r", "waiting_for_agents")).toBe("In attesa…");
  expect(botActivity([running("t", "reasoning", 1)], "r")).toBe("Sta pensando…");
  expect(botActivity([running("a", "assistant", 1)], "r")).toBe("Sta scrivendo…");
  expect(
    botActivity([running("r", "tool", 1, { activity: { kind: "file.read", files: [{ path: "src/a/catalog.ts" }] } })], "r"),
  ).toBe("Sta leggendo catalog.ts");
  expect(
    botActivity([running("c", "tool", 1, { activity: { kind: "command", command: "pnpm test\n--watch" } })], "r"),
  ).toBe("Sta eseguendo pnpm test");
  expect(botActivity([running("w", "tool", 1, { activity: { kind: "web", queries: ["cadrega"] } })], "r")).toBe(
    "Sta cercando sul web cadrega",
  );
  expect(
    botActivity([running("q", "tool", 1, { activity: { kind: "approval", decision: "pending" } })], "r"),
  ).toBe("Aspetto la tua risposta");
  // A sub-agent's own rows never speak for the Bot; the latest root item does.
  expect(
    botActivity(
      [
        running("m", "tool", 1, { activity: { kind: "mcp", tool: "browser" } }),
        running("child", "tool", 2, { agent: { id: "x" }, activity: { kind: "command", command: "ls" } }),
      ],
      "r",
    ),
  ).toBe("Sta usando browser");
});
