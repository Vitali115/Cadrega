import { expect, it } from "vitest";
import type { Item, Turn } from "@cadrega/contracts";
import {
  activityHeadline,
  isSilentThought,
  activityPhrase,
  activitySummary,
  groupPhrase,
  transcriptRows,
  messageEssence,
  cardKind,
  cardText,
  workDuration,
  workEntries,
  joinNames,
  workSectionEligible,
} from "./work-log";
const item = (
  id: string,
  kind: Item["kind"] = "tool",
  patch: Partial<Item> = {},
): Item => ({
  id,
  kind,
  runId: "r",
  conversationId: "c",
  text: id,
  title: id,
  status: "completed",
  provider: "codex",
  length: id.length,
  order: 1,
  seq: 1,
  ...patch,
});
const turn = (patch: Partial<Turn> = {}): Turn => ({
  id: "t",
  runId: "r",
  conversationId: "c",
  selection: { provider: "codex", model: "", effort: "", fast: false },
  effectiveModel: null,
  workspace: "/tmp",
  providerInstanceId: "codex:default",
  sessionBindingId: null,
  sessionGeneration: null,
  status: "completed",
  startedAt: 1000,
  endedAt: 1382000,
  startSeq: 1,
  endSeq: 20,
  native: {},
  checkpoint: null,
  legacy: false,
  ...patch,
});
it("hides only a legacy empty cleared-goal placeholder and preserves a real cleared goal", () => {
  const goalItem = (id: string, value: object) => {
    const text = JSON.stringify(value);
    return item(id, "tool", {
      activity: { kind: "goal", goalStatus: "cleared" },
      parts: [
        {
          id: "goal",
          kind: "progress",
          format: "json",
          text,
          length: text.length,
          revision: 1,
          order: 1,
          seq: 1,
        },
      ],
    });
  };
  const empty = goalItem("empty", { status: "cleared" });
  const real = goalItem("real", {
    objective: "Verify changes",
    status: "cleared",
  });
  expect(workEntries([empty, real]).flatMap((e) => e.ids)).toEqual(["real"]);
  expect(empty.parts?.[0]?.text).toBe('{"status":"cleared"}');
});
it("keeps live narration in place and exposes a completed actionable plan alongside the final answer", () => {
  const items = [
    item("intro", "assistant"),
    item("todo", "tool", { activity: { kind: "plan", planActionable: false } }),
    item("plan", "tool", { activity: { kind: "plan", planActionable: true } }),
    item("answer", "assistant"),
  ];
  const live = transcriptRows(
    items,
    new Map([["r", turn({ status: "running", endedAt: null })]]),
  )[0]!;
  expect(live.type === "work" && live.tail).toEqual([]);
  const done = transcriptRows(items, new Map([["r", turn()]]))[0]!;
  expect(done.type === "work" && done.tail.map((e) => e.id)).toEqual([
    "plan",
    "answer",
  ]);
});
it("keeps live steers in their journal position with unique work rows and only the final segment in the terminal tail", () => {
  const items = [
    item("original", "user", { order: 1 }),
    item("narration", "assistant", { order: 2 }),
    item("steer", "user", {
      order: 3,
      userInput: { queueId: "queued", delivery: "provider" },
    }),
    item("tool", "tool", { order: 4 }),
    item("answer", "assistant", { order: 5 }),
  ];
  const rows = transcriptRows(items, new Map([["r", turn()]]));
  expect(rows.map((r) => r.id)).toEqual([
    "original",
    "work:r",
    "steer",
    "work:r:input:steer",
  ]);
  expect(
    rows.filter((r) => r.type === "work").map((r) => r.continuation),
  ).toEqual([false, true]);
  expect(
    rows
      .filter((r) => r.type === "work")
      .map((r) => r.tail.flatMap((e) => e.ids)),
  ).toEqual([[], ["answer"]]);
});
it("keeps one work-duration header and the original clock across a question answer and resumed work", () => {
  const running = turn({ status: "running", endedAt: null });
  const questionnaire = {
    requestId: "question",
    questions: [{ id: "q", question: "Which?", options: ["A", "B"] }],
    state: "pending" as const,
  };
  const receipt = item("question", "tool", { order: 2, questionnaire });
  const original = item("original", "user", { order: 1 });
  const before = transcriptRows([original, receipt], new Map([["r", running]]));
  const answered = {
    ...questionnaire,
    state: "answered" as const,
    answers: { q: ["A"] },
  };
  const after = transcriptRows(
    [
      original,
      { ...receipt, questionnaire: answered },
      item("answer-receipt", "user", { order: 3, questionnaire: answered }),
      item("resumed-tool", "tool", { order: 4 }),
    ],
    new Map([["r", running]]),
  );
  const work = after.filter((r) => r.type === "work");
  expect(work.map((r) => r.id)).toEqual([
    before[1]!.id,
    "work:r:input:answer-receipt",
  ]);
  expect(work.map((r) => [r.continuation, r.hasRunWork])).toEqual([
    [false, true],
    [true, true],
  ]);
  expect(work[0]!.entries).toEqual([]); // Hidden answered tool receipt retains header eligibility.
  expect(
    work.filter(
      (r) =>
        !r.continuation && workSectionEligible(running, r.hasRunWork, 9000),
    ),
  ).toHaveLength(1);
  expect(workDuration(running, 9000)).toBe("8s");
  expect(workDuration(running, 10000)).toBe("9s");
  const finalOnly = transcriptRows(
    [item("final", "assistant")],
    new Map([["r", turn()]]),
  );
  expect(finalOnly[0]?.type === "work" && finalOnly[0].hasRunWork).toBe(false);
});
it("applies the 6s work threshold without hiding short-turn activity or inventing a live final answer", () => {
  const running = turn({ status: "running", endedAt: null });
  expect(workSectionEligible(running, true, 6999)).toBe(false);
  expect(workSectionEligible(running, true, 7000)).toBe(true);
  expect(workSectionEligible(running, false, 99999)).toBe(false);
  expect(workSectionEligible(turn({ endedAt: 6999 }), true, 99999)).toBe(false);
  const first = transcriptRows(
    [item("narration", "assistant")],
    new Map([["r", running]]),
  )[0]!;
  expect(first.type === "work" && first.entries.map((e) => e.id)).toEqual([
    "narration",
  ]);
  const next = transcriptRows(
    [item("narration", "assistant"), item("tool")],
    new Map([["r", running]]),
  )[0]!;
  expect(next.type === "work" && next.entries[0]?.id).toBe("narration");
});
it("keeps narration and consecutive tool groups in order, with only the final answer outside the work disclosure", () => {
  const rows = transcriptRows(
    [
      item("u", "user"),
      item("intro", "assistant"),
      item("a"),
      item("b"),
      item("update", "assistant"),
      item("failure", "tool", { status: "failed" }),
      item("answer", "assistant"),
    ],
    new Map([["r", turn()]]),
  );
  const work = rows[1]!;
  expect(work.type).toBe("work");
  if (work.type !== "work") throw new Error("Expected work");
  expect(work.entries.map((e) => e.ids)).toEqual([
    ["intro"],
    ["a", "b"],
    ["update"],
    ["failure"],
  ]);
  expect(work.tail.map((e) => e.ids)).toEqual([["answer"]]);
});
it("preserves interrupted turns and child answers, without labeling a child message as the root's final answer", () => {
  const rows = transcriptRows(
    [
      item("u", "user"),
      item("root narration", "assistant"),
      item("tool"),
      item("child", "assistant", { agent: { id: "agent" } }),
    ],
    new Map([["r", turn({ status: "running", endedAt: null })]]),
  );
  const work = rows[1]!;
  if (work.type !== "work") throw new Error("Expected work");
  expect(work.tail).toEqual([]);
  expect(work.entries.flatMap((e) => e.ids)).toEqual([
    "root narration",
    "tool",
    "child",
  ]);
});
it("does not group across narration, agent activations, approvals without provenance or turn boundaries", () => {
  const rows = workEntries([
    item("a"),
    item("b"),
    item("child", "tool", { agent: { id: "agent", activationId: "1" } }),
    item("child2", "tool", { agent: { id: "agent", activationId: "2" } }),
    item("receipt", "tool", {
      activity: { kind: "approval", decision: "allowed" },
    }),
    item("c"),
    item("d", "tool", { runId: "other" }),
  ]);
  expect(rows.map((r) => r.ids)).toEqual([
    ["a", "b"],
    ["child"],
    ["child2"],
    ["receipt"],
    ["c"],
    ["d"],
  ]);
});
it("joins agents started together and agents finished together on one line, per turn", () => {
  const start = (id: string, agentId: string, runId = "r") =>
    item(id, "tool", {
      runId,
      activity: { kind: "agent", agentId, agentStatus: "running" },
    });
  const finish = (id: string, agentId: string) =>
    item(id, "tool", {
      activity: {
        kind: "tool",
        agentId,
        collaboration: { operation: "finished" },
      },
    });
  const rows = workEntries([
    item("read"),
    start("s1", "uno"),
    start("s2", "due"),
    start("s3", "tre"),
    item("grep"),
    item("cat"),
    finish("f2", "due"),
    start("s2b", "due"),
    finish("f1", "uno"),
    finish("f2b", "due"),
    finish("f3", "tre"),
    start("s4", "quattro", "other"),
  ]);
  expect(rows.map((r) => [r.kind ?? "", r.ids])).toEqual([
    ["", ["read"]],
    ["agents-start", ["s1", "s2", "s3"]],
    ["", ["grep", "cat"]],
    ["agents-finish", ["f2"]],
    ["agents-start", ["s2b"]],
    ["agents-finish", ["f1", "f2b", "f3"]],
    ["agents-start", ["s4"]],
  ]);
  expect(joinNames(["Agente uno", "Agente due", "Agente tre"])).toBe(
    "Agente uno, Agente due e Agente tre",
  );
  expect(joinNames(["Agente uno"])).toBe("Agente uno");
});
it("keeps the approval of an agent started or finished in view: the agents' line draws none", () => {
  const start = (id: string, itemId: string, agentId: string) =>
    item(id, "tool", { native: { itemId }, activity: { kind: "agent", agentId, agentStatus: "running" } });
  const approved = (id: string, itemId: string) =>
    item(id, "tool", { native: { itemId }, activity: { kind: "approval", decision: "allowed" } });
  const rows = workEntries([
    start("s1", "n1", "uno"),
    start("s2", "n2", "due"),
    approved("ok2", "n2"),
    start("s3", "n3", "tre"),
    approved("ok3", "n3"),
    item("f1", "tool", { native: { itemId: "n4" }, activity: { kind: "tool", agentId: "uno", collaboration: { operation: "finished" } } }),
    approved("ok4", "n4"),
    item("write", "tool", { native: { itemId: "n5" }, activity: { kind: "file.change", files: [{ path: "a.md" }] } }),
    approved("ok5", "n5"),
  ]);
  expect(rows.map((r) => [r.kind ?? "", r.ids, r.approvals])).toEqual([
    ["agents-start", ["s1", "s2"], {}],
    ["", ["ok2"], {}],
    ["agents-start", ["s3"], {}],
    ["", ["ok3"], {}],
    ["agents-finish", ["f1"], {}],
    ["", ["ok4"], {}],
    // A tool still keeps its receipt under it.
    ["", ["write"], { write: ["ok5"] }],
  ]);
});
it("attaches exact native approval receipts without counting a second tool, while preserving unlinked old approvals", () => {
  const write = item("write", "tool", {
    native: { itemId: "native", threadId: "root" },
    activity: { kind: "file.change", files: [{ path: "conferma.md" }] },
  });
  const approval = item("approval", "tool", {
    native: write.native,
    activity: { kind: "approval", decision: "allowed" },
  });
  const unrelated = item("other-receipt", "tool", {
    native: { itemId: "native", threadId: "child" },
    activity: { kind: "approval", decision: "allowed" },
  });
  const rows = workEntries([write, approval, unrelated]);
  expect(rows.map((r) => r.ids)).toEqual([["write"], ["other-receipt"]]);
  expect(rows[0]?.approvals.write).toEqual(["approval"]);
  expect(activitySummary([write, approval])).toBe("1 file modified");
  expect(activityHeadline(approval).title).toContain("Approved");
});
it("counts unique modified paths and commands, without conflating failures or multiple writes to the same file", () => {
  const file = { kind: "file.change" as const, files: [{ path: "one.md" }] };
  expect(
    activitySummary([
      item("f1", "tool", { activity: file }),
      item("f2", "tool", { activity: file }),
      item("shell", "tool", {
        activity: { kind: "command" },
        status: "failed",
      }),
    ]),
  ).toBe("1 file modified and 1 command executed · 1 failed");
});
it("uses durable elapsed time after completion and never invents timing for legacy turns", () => {
  expect(workDuration(turn(), 99999999)).toBe("23m 1s");
  expect(workDuration(turn({ status: "running", endedAt: null }), 15001)).toBe(
    "14s",
  );
  expect(workDuration(turn({ legacy: true }), Date.now())).toBeNull();
  expect(workDuration(turn({ endedAt: null }), Date.now())).toBeNull();
  expect(
    workDuration(turn({ status: "interrupted", endedAt: 2000 }), Date.now()),
  ).toBe("1s");
});
it("keeps headers for stopped empty turns separate from subsequent provider runs and partial pages", () => {
  const rows = transcriptRows(
    [
      item("u", "user"),
      item("u2", "user", { runId: "r2" }),
      item("result", "assistant", { runId: "r2" }),
    ],
    new Map([
      ["r", turn({ status: "interrupted" })],
      ["r2", turn({ id: "t2", runId: "r2" })],
    ]),
  );
  expect(rows.map((r) => r.id)).toEqual(["u", "work:r", "u2", "work:r2"]);
  expect(
    transcriptRows([item("mid-run")], new Map([["r", turn()]]))[0]?.id,
  ).toBe("work:r");
});

it("words rows and groups as a verb and a quieter detail", () => {
  const make = (
    id: string,
    activity: NonNullable<Item["activity"]>,
    status: Item["status"] = "completed",
  ) =>
    ({
      id,
      conversationId: "c",
      runId: "r",
      kind: "tool",
      title: "Tool",
      text: "",
      status,
      provider: "codex",
      order: 1,
      seq: 1,
      length: 0,
      activity,
    }) as Item;
  const read = make("a", {
    kind: "file.read",
    files: [{ path: "src/index.html" }],
  } as NonNullable<Item["activity"]>);
  const search = make("b", {
    kind: "search",
    queries: ["README*"],
  } as NonNullable<Item["activity"]>);
  const command = make("c", {
    kind: "command",
    command: "ls -la",
  } as NonNullable<Item["activity"]>);
  expect(activityPhrase(read)).toEqual({ verb: "Read", detail: "index.html" });
  expect(activityPhrase(read, true).verb).toBe("Reading");
  expect(activityPhrase(command)).toEqual({ verb: "Ran", detail: "ls -la" });
  expect(groupPhrase([read, search, search, command])).toEqual({
    verb: "Explored",
    detail: "index.html, 2 searches, ran 1 command",
  });
  expect(groupPhrase([read, search], true).verb).toBe("Exploring");
  const edit = make("d", {
    kind: "file.change",
    files: [{ path: "a.ts" }, { path: "b.ts" }],
  } as NonNullable<Item["activity"]>);
  expect(groupPhrase([edit, read])).toEqual({
    verb: "Edited",
    detail: "2 files, read index.html",
  });
});

it("words an edit without a file's name as an edit, and one file as one", () => {
  const tool = (id: string, activity: NonNullable<Item["activity"]>) => item(id, "tool", { activity });
  const unnamedEdit = tool("e", { kind: "file.change" });
  const namedEdit = tool("n", { kind: "file.change", files: [{ path: "src/a.ts" }] });
  const unnamedRead = tool("r", { kind: "file.read" });
  const namedRead = tool("x", { kind: "file.read", files: [{ path: "x.ts" }] });
  const command = tool("c", { kind: "command", command: "ls" });
  expect(groupPhrase([unnamedEdit, command])).toEqual({ verb: "Edited", detail: "1 file, ran 1 command" });
  expect(groupPhrase([unnamedEdit, command], true)).toEqual({ verb: "Editing", detail: "1 file, running 1 command" });
  expect(groupPhrase([namedEdit, unnamedEdit])).toEqual({ verb: "Edited", detail: "2 files" });
  expect(groupPhrase([namedEdit, unnamedRead])).toEqual({ verb: "Edited", detail: "a.ts, read 1 file" });
  expect(groupPhrase([unnamedRead, command])).toEqual({ verb: "Explored", detail: "1 file, ran 1 command" });
  // As they were: names, and counts past one.
  expect(groupPhrase([unnamedRead, unnamedRead])).toEqual({ verb: "Explored", detail: "2 files" });
  expect(groupPhrase([namedRead, unnamedRead])).toEqual({ verb: "Explored", detail: "2 files" });
  expect(groupPhrase([namedEdit, namedRead])).toEqual({ verb: "Edited", detail: "a.ts, read x.ts" });
});

it("drops a finished thought the provider never exposed, and regroups around it", () => {
  const tool = (id: string, order: number) =>
    item(id, "tool", {
      order,
      activity: { kind: "command", command: id },
    });
  const silent = (id: string, order: number, patch: Partial<Item> = {}) =>
    item(id, "reasoning", { order, text: "", ...patch });
  const items = [
    item("u", "user", { order: 1 }),
    tool("a", 2),
    silent("think", 3),
    tool("b", 4),
  ];
  const done = transcriptRows(items, new Map([["r", turn()]]));
  const work = done.find((row) => row.type === "work")!;
  if (work.type !== "work") throw new Error("expected work");
  // No row for the thought, and the two commands are one group again.
  expect(work.entries.map((entry) => entry.ids)).toEqual([["a", "b"]]);

  // A thought with content stays, exposed as text or as parts.
  expect(isSilentThought(silent("x", 1, { text: "because" }))).toBe(false);
  expect(
    isSilentThought(
      silent("y", 1, {
        parts: [
          {
            id: "p",
            kind: "summary",
            format: "text",
            text: "plan",
            length: 4,
            revision: 1,
            order: 1,
            seq: 1,
          },
        ],
      }),
    ),
  ).toBe(false);
  expect(isSilentThought(silent("z", 1, { status: "running" }))).toBe(false);

  // While the turn runs and the silent thought is its newest event, it stays as
  // the thinking indicator; the next event removes it.
  const running = new Map([
    ["r", turn({ status: "running", endedAt: null, endSeq: null })],
  ]);
  const tailIds = (list: Item[]) => {
    const row = transcriptRows(list, running).find((r) => r.type === "work")!;
    return row.type === "work" ? row.entries.flatMap((e) => e.ids) : [];
  };
  expect(tailIds(items.slice(0, 3))).toEqual(["a", "think"]);
  expect(tailIds(items)).toEqual(["a", "b"]);
});

it("does not count a provider's turn diff as another changed file or tool execution", () => {
  const edit = item("edit", "tool", {
    activity: {
      kind: "file.change",
      files: [{ path: "second.txt", diff: { additions: 1, deletions: 1 } }],
    },
  });
  const aggregate = item("diff", "tool", {
    activity: { kind: "file.change", scope: "turn" },
  });
  const command = item("cmd", "tool", {
    activity: { kind: "command", command: "check" },
  });
  expect(activitySummary([edit, aggregate, command])).toBe(
    "1 file modified and 1 command executed",
  );
  expect(groupPhrase([edit, aggregate, command], false)).toEqual({
    verb: "Edited",
    detail: "second.txt, ran 1 command",
  });
  expect(activityPhrase(aggregate, false)).toEqual({
    verb: "Updated",
    detail: "turn diff",
  });
});
it("keeps permission receipts out of the timeline so approved tools stay one group", () => {
  const command = (id: string, order: number) =>
    item(id, "tool", { order, activity: { kind: "command", command: id } });
  const rows = transcriptRows(
    [
      command("a", 1),
      item("permission-answer:1", "notice", {
        order: 2,
        title: "Consenti una volta",
      }),
      command("b", 3),
      item("permission-answer:2", "notice", { order: 4 }),
    ],
    new Map([["r", turn({ status: "running", endedAt: null })]]),
  );
  expect(rows).toHaveLength(1);
  const row = rows[0] as Extract<(typeof rows)[number], { type: "work" }>;
  expect(row.entries.map((entry) => entry.ids)).toEqual([["a", "b"]]);
});

it("reports the executions still at work and formats their elapsed time", async () => {
  const { isLiveExecution, waitOrder, waitMarksShown, formatElapsed, executionOfItem } = await import(
    "./work-log"
  );
  const base = {
    conversationId: "c",
    kind: "agent" as const,
    parentId: null,
    startSeq: 1,
    endSeq: null,
    lastSeq: 5,
    startedAt: 0,
    endedAt: null,
    items: 0,
    tools: 0,
    pending: 0,
  };
  const executions = [
    {
      ...base,
      id: "a",
      runId: "r1",
      name: "Alfa",
      status: "running" as const,
      activations: [],
    },
    {
      ...base,
      id: "b",
      runId: "r0",
      name: "Bravo",
      status: "waiting" as const,
      activations: [
        {
          id: "b2",
          runId: "r1",
          status: "waiting" as const,
          startSeq: 3,
          endSeq: null,
          startedAt: null,
          endedAt: null,
        },
      ],
    },
    {
      ...base,
      id: "c",
      runId: "r1",
      name: "Charlie",
      status: "completed" as const,
      activations: [],
    },
  ];
  expect(executions.filter(isLiveExecution).map((e) => e.id)).toEqual(["a", "b"]);
  // Agents first, then the terminals and the rest, each kind by age.
  expect(
    waitOrder([
      { ...base, id: "shell", name: "", runId: "r", status: "running", activations: [], kind: "background-command", startSeq: 1 },
      { ...base, id: "late", name: "", runId: "r", status: "running", activations: [], startSeq: 9 },
      { ...base, id: "monitor", name: "", runId: "r", status: "running", activations: [], kind: "background-command", tool: "Monitor", startSeq: 2 },
      { ...base, id: "early", name: "", runId: "r", status: "running", activations: [], startSeq: 3 },
    ]).map((e) => e.id),
  ).toEqual(["early", "late", "shell", "monitor"]);
  expect([1, 3, 4, 7, 8, 30].map(waitMarksShown)).toEqual([3, 3, 3, 3, 5, 5]);
  expect([
    formatElapsed(4_000),
    formatElapsed(235_000),
    formatElapsed(3_725_000),
  ]).toEqual(["4s", "3m 55s", "1h 2m 5s"]);
  expect(
    executionOfItem({
      ...item("spawn"),
      activity: { kind: "agent", agentId: "canonical" },
    }),
  ).toBe("canonical");
  expect(
    executionOfItem({
      ...item("spawn"),
      activity: { kind: "agent" },
    }),
  ).toBe("spawn");
  expect(executionOfItem(item("cmd"))).toBe(null);
});

it("splits an agent's lane into activation blocks with narration, tools, events and the running thought in journal order", async () => {
  const { laneBlocks, relativeTime } = await import("./work-log");
  const lane = (
    id: string,
    kind: Item["kind"],
    activation: string,
    patch: Partial<Item> = {},
  ) =>
    item(id, kind, { agent: { id: "A", activationId: activation }, ...patch });
  const rows = (list: import("./work-log").LaneRow[]) =>
    list.map((r) =>
      r.type === "event" ? `event:${r.item.id}` : r.entry.ids.join("+"),
    );
  const items = [
    lane("start", "assistant", "a1", { text: "I'll start by reading." }),
    lane("read", "tool", "a1", {
      activity: { kind: "file.read", files: [{ path: "x.ts" }] },
    }),
    lane("grep", "tool", "a1", { activity: { kind: "search" } }),
    lane("found", "assistant", "a1", { text: "Found it." }),
    lane("send", "tool", "a1", {
      title: "SendMessage",
      activity: { kind: "tool" },
    }),
    lane("bash", "tool", "a1", {
      activity: { kind: "command", command: "ls" },
    }),
    lane("silent", "reasoning", "a1", { text: "" }),
    lane("thought", "reasoning", "a1", { text: "Compare both." }),
    lane("report1", "assistant", "a1", { native: { messageId: "m" } }),
    lane("report2", "assistant", "a1", { native: { messageId: "m" } }),
    lane("read2", "tool", "a2", { activity: { kind: "file.read" } }),
    lane("said", "assistant", "a2", { text: "Now the store." }),
    lane("thinking", "reasoning", "a2", { status: "running", text: "" }),
  ];
  const blocks = laneBlocks(items);
  expect(blocks.map((b) => b.activationId)).toEqual(["a1", "a2"]);
  // Words stay between the tools they came between; only the reply is outside.
  expect(rows(blocks[0]!.rows)).toEqual([
    "start",
    "read+grep",
    "found",
    "event:send",
    "bash",
    "thought",
  ]);
  expect(rows(blocks[0]!.tail)).toEqual(["report1", "report2"]);
  expect(blocks[0]!.thinking).toBeNull();
  expect(blocks[0]!.live).toBe(false);
  // A working activation keeps its last words in place: nothing is final yet.
  expect(rows(blocks[1]!.rows)).toEqual(["read2", "said"]);
  expect(blocks[1]!.tail).toEqual([]);
  expect(blocks[1]!.thinking?.id).toBe("thinking");
  expect(blocks[1]!.live).toBe(true);
  // The execution's own state wins over the records' when it is known.
  const told = laneBlocks(items, (id) => (id === "a1" ? true : undefined));
  expect(told[0]!.live).toBe(true);
  expect(told[0]!.tail).toEqual([]);
  expect(rows(told[0]!.rows).slice(-2)).toEqual(["report1", "report2"]);
  expect([
    relativeTime(0, 30_000),
    relativeTime(0, 180_000),
    relativeTime(0, 7_200_000),
    relativeTime(0, 172_800_000),
  ]).toEqual(["adesso", "3 m fa", "2 h fa", "2 g fa"]);
});

it("shows the parent's reply outside collapsed work only while it waits for agents", () => {
  const items = [
    item("spawn", "tool", { activity: { kind: "agent" } }),
    item("standby", "assistant"),
  ];
  const waiting = turn({
    status: "running",
    endedAt: null,
    phase: "waiting_for_agents",
  });
  const rows = transcriptRows(items, new Map([["r", waiting]]));
  expect(rows[0]?.type === "work" && rows[0].tail.map((e) => e.id)).toEqual([
    "standby",
  ]);
  const working = transcriptRows(
    items,
    new Map([["r", { ...waiting, phase: "working" }]]),
  );
  expect(working[0]?.type === "work" && working[0].tail).toEqual([]);
});

it("keeps commentary and agent tools in the collapsible work section while waiting", () => {
  const rows = transcriptRows(
    [
      item("intro", "assistant", { responsePhase: "commentary" }),
      item("agent", "tool", {
        activity: { kind: "agent", agentStatus: "running" },
      }),
      item("wait", "tool", { status: "running" }),
    ],
    new Map([
      [
        "r",
        turn({ status: "running", phase: "waiting_for_agents", endedAt: null }),
      ],
    ]),
  );
  expect(rows[0]?.type === "work" && rows[0].tail).toEqual([]);
  expect(
    rows[0]?.type === "work" && rows[0].entries.flatMap((e) => e.ids),
  ).toEqual(["intro", "agent", "wait"]);
});
it("gives every segment of a voice call a row of its own and keeps what the voice says out of the work section", () => {
  const running = turn({ status: "running", endedAt: null });
  const voice = (id: string, kind: Item["kind"], order: number) => item(id, kind, { order, voice: true, text: id });
  const items = [
    voice("u1", "user", 1),
    voice("a1", "assistant", 2),
    voice("u2", "user", 3),
    voice("a2", "assistant", 4),
    item("cmd", "tool", { order: 5 }),
    item("codex-answer", "assistant", { order: 6 }),
    voice("u3", "user", 7),
  ];
  const rows = transcriptRows(items, new Map([["r", running]]));
  const ids = rows.map((r) => r.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(rows.map((r) => (r.type !== "work" ? `user:${r.id}` : `${r.id}|${r.entries.flatMap((e) => e.ids).join(",")}|${r.tail.flatMap((e) => e.ids).join(",")}`))).toEqual([
    "user:u1",
    "work:r:say:a1||a1",
    "user:u2",
    "work:r:say:a2||a2",
    "work:r:said:a2|cmd,codex-answer|",
    "user:u3",
  ]);
});
it("places what is said in a call where it ends and folds each request's work above it, written answer included", () => {
  const running = turn({ status: "running", endedAt: null, startedAt: 0 });
  const said = (id: string, kind: Item["kind"], order: number, createdAt: number, saidAt?: number) =>
    item(id, kind, { order, voice: true, text: id, createdAt, ...(saidAt ? { saidAt } : { status: "running" }) });
  // Codex's work on the request the voice handed over: one native turn.
  const step = (id: string, kind: Item["kind"], order: number, createdAt: number, patch: Partial<Item> = {}) =>
    item(id, kind, { order, createdAt, native: { turnId: "job" }, ...patch });
  const rowsOf = (items: Item[], now = 60_000) => transcriptRows(items, new Map([["r", running]]), now);
  const describe = (items: Item[], now?: number) =>
    rowsOf(items, now).map((r) =>
      r.type !== "work"
        ? `user:${r.id}`
        : r.voice
          ? `work[${r.voice.state}]:${r.entries.flatMap((e) => e.ids).join(",")}`
          : `say:${r.tail.flatMap((e) => e.ids).join(",")}`,
    );
  const question = said("u1", "user", 1, 1_000, 1_500);
  const note = step("note", "assistant", 3, 3_000, { responsePhase: "commentary" });
  const working = step("cmd", "tool", 4, 3_500, { status: "running" });
  const cmd = step("cmd", "tool", 4, 3_500);
  const answer = step("answer", "assistant", 5, 9_000, { responsePhase: "final" });
  // The voice starts a long sentence and Codex works while it is being said.
  expect(describe([question, said("a1", "assistant", 2, 2_000), note, working])).toEqual([
    "user:u1",
    // Codex's written words wait in the fold while the voice tells them.
    "work[active]:cmd",
    // The sentence still being said, long after Codex started, stays below the work.
    "say:a1",
  ]);
  // Just after Codex starts, a sentence being said stays above its first
  // steps: if it ends now, as an "Ok, un attimo…" does, nothing moves.
  expect(describe([question, said("a1", "assistant", 2, 2_000), note, working], 3_600)).toEqual([
    "user:u1",
    "say:a1",
    "work[active]:cmd",
  ]);
  expect(describe([question, said("a1", "assistant", 2, 2_000, 3_600), note, working])).toEqual([
    "user:u1",
    "say:a1",
    "work[active]:cmd",
  ]);
  // Codex has answered: the work folds with the answer inside, and the
  // sentence, said after it, stays below in one piece.
  expect(describe([question, said("a1", "assistant", 2, 2_000, 12_000), note, cmd, answer])).toEqual([
    "user:u1",
    "work[done]:note,cmd,answer",
    "say:a1",
  ]);
  // A short sentence that ends just as Codex starts stays before Codex's work.
  expect(describe([question, said("a1", "assistant", 2, 2_000, 3_100), note, cmd, answer])).toEqual([
    "user:u1",
    "say:a1",
    "work[done]:note,cmd,answer",
  ]);
  // The voice speaks while Codex works: the request keeps one fold, still
  // working, where its work began; what comes later joins it.
  expect(describe([question, note, said("a1", "assistant", 2, 2_000, 5_000), step("later", "tool", 7, 6_000, { status: "running" })])).toEqual([
    "user:u1",
    "work[active]:later",
    "say:a1",
  ]);
  const rows = rowsOf([question, step("think", "reasoning", 2, 2_900, { text: "" }), note, said("a1", "assistant", 6, 3_100, 6_000), cmd, answer]);
  expect(rows.map((r) => r.id)).toEqual(["u1", "work:r:voice:u1", "work:r:say:a1"]);
  // Thinking counts: the clock starts with it and stops at Codex's answer.
  expect(rows[1]?.type === "work" && [rows[1].voice, rows[1].tail.length]).toEqual([{ state: "done", since: 2_900, until: 9_000 }, 0]);
  // Codex moving on to another request ends the previous one, answer or not.
  expect(
    describe([question, note, said("a1", "assistant", 6, 3_100, 4_000), step("next", "tool", 7, 5_000, { native: { turnId: "other" }, status: "running" })]),
  ).toEqual(["user:u1", "work[done]:note", "say:a1", "work[active]:next"]);
  // A silent thought between two sentences leaves no empty row.
  expect(
    describe([question, item("think", "reasoning", { order: 2, createdAt: 1_600, text: "" }), said("a2", "assistant", 3, 1_700, 4_000)]),
  ).toEqual(["user:u1", "say:a2"]);
  // A run without a call keeps its final answer.
  const plain = transcriptRows(
    [item("q", "user", { order: 1 }), item("t", "tool", { order: 2 }), item("ans", "assistant", { order: 3 })],
    new Map([["r", turn({ status: "completed" })]]),
  );
  expect(plain[1]?.type === "work" && [plain[1].voice, plain[1].tail.flatMap((e) => e.ids)]).toEqual([undefined, ["ans"]]);
});
it("never repeats a row key, even for steers the journal did not mark", () => {
  const running = turn({ status: "running", endedAt: null });
  const items = [
    item("first", "user", { order: 1 }),
    item("t1", "tool", { order: 2 }),
    item("again", "user", { order: 3 }),
    item("t2", "tool", { order: 4 }),
  ];
  const ids = transcriptRows(items, new Map([["r", running]])).map((r) => r.id);
  expect(new Set(ids).size).toBe(ids.length);
});

// ── Carte: messages between chats (docs/timeline.md) ──
describeCards();
function describeCards() {
  let n = 0;
  const at = (id: string, kind: Item["kind"] = "tool", patch: Partial<Item> = {}) => item(id, kind, { order: ++n, seq: n, ...patch });
  const got = (id: string, text = id) => at(id, "user", { botMessage: { direction: "in", peers: ["child"], text, hop: 0, kind: "note" } });
  const shape = (rows: ReturnType<typeof transcriptRows>) =>
    rows.map((r) => (r.type === "messages" ? `band ${r.direction} ${r.ids.join("+")}` : r.type === "user" ? `user ${r.id}` : `${r.id}${r.fold ? ` fold=${r.fold}` : ""}${r.answer ? ` answer=${r.answer}` : ""} [${r.entries.flatMap((e) => e.ids)}|${r.tail.flatMap((e) => e.ids)}]`));
  it("cards: two messages that open a turn are one band, and no empty work row comes between", () => {
    n = 0;
    const items = [got("a"), got("b"), at("t1", "tool"), at("ans", "assistant")];
    expect(shape(transcriptRows(items, new Map([["r", turn()]])))).toEqual(["band in a+b", "work:r [t1|ans]"]);
  });
  it("cards: segments split only by bands fold with the run's header; a person's message ends that", () => {
    n = 0;
    const items = [at("u", "user"), at("t1"), got("n1"), at("t2"), at("steer", "user", { userInput: { queueId: "q", delivery: "input_channel" } }), at("t3"), got("n2"), at("t4"), at("ans", "assistant")];
    expect(shape(transcriptRows(items, new Map([["r", turn()]])))).toEqual([
      "user u",
      "work:r [t1|]",
      "band in n1",
      "work:r:messages:n1 fold=work:r [t2|]",
      "user steer",
      "work:r:input:steer [t3|]",
      "band in n2",
      "work:r:messages:n2 [t4|ans]",
    ]);
  });
  it("cards: an answer followed by a band stays its segment's tail, and the run's last row names it", () => {
    n = 0;
    const items = [at("u", "user"), at("t1"), at("ans", "assistant"), at("d", "notice", { botMessage: { direction: "out", peers: ["child"], text: "vai", hop: 0, kind: "message" } })];
    expect(shape(transcriptRows(items, new Map([["r", turn()]])))).toEqual(["user u", "work:r [t1|ans]", "band out d", "work:r:messages:d fold=work:r answer=ans [|]"]);
  });
  it("cards: a call is hidden only when an out row names it by id, and only once it answered", () => {
    n = 0;
    const call = (id: string, status: Item["status"] = "completed") => at(id, "tool", { status, title: "mcp__cadrega_orchestra__orchestra_send" });
    const told = (id: string, callId?: string) => at(id, "notice", { botMessage: { direction: "out", peers: ["child"], text: id, hop: 0, kind: "message", ...(callId ? { call: callId } : {}) } });
    const items = [at("u", "user"), call("c1"), told("o1", "c1"), call("c2"), told("o2"), call("c3", "running"), told("o3", "c3")];
    const drawn = transcriptRows(items, new Map([["r", turn()]])).flatMap((r) => (r.type === "work" ? [...r.entries, ...r.tail].flatMap((e) => e.ids) : []));
    expect(drawn).toEqual(["c2", "c3"]);
  });
}

it("cards: a message's essence; a long line keeps its remainder; «Nota» of an old row only from a chat", () => {
  expect(messageEssence("Nota: **MERGE** per `x`. Niente.")).toEqual({ title: "MERGE", rest: "per `x`. Niente." });
  expect(messageEssence("## Esito: tutto bene\n\n- uno")).toEqual({ title: "Esito: tutto bene", rest: "- uno" });
  expect(messageEssence("Una frase (con. punti) che finisce qui. Poi il resto.")).toEqual({ title: "Una frase (con. punti) che finisce qui", rest: "Poi il resto." });
  const long = "x".repeat(2000);
  const e = messageEssence(long);
  expect(e.title).toBe(`${"x".repeat(150)}…`);
  expect(e.rest).toBe("x".repeat(1850));
  const old = { botMessage: { direction: "in" as const, peers: ["p"], text: "Nota: ciao", hop: 0 } };
  expect([cardKind(old, false), cardKind(old, true)]).toEqual(["note", undefined]);
});

it("cards: a sent card draws its message; a received one the longer when whole, and says where the rest is", () => {
  const m = (text: string, patch: Record<string, unknown> = {}) => ({ direction: "in" as const, peers: ["p"], text, hop: 0, ...patch });
  const out = (text: string, patch: Record<string, unknown> = {}) => ({ ...m(text, patch), direction: "out" as const });
  const task = "x".repeat(20_000);
  // A started chat's task, whole in its row: drawn whole, nothing more.
  expect(cardText({ text: task, length: 20_000, botMessage: m("x".repeat(12_000), { kind: "task", cut: true }) })).toEqual({ text: task, more: false, line: null });
  // Only its latest part loaded: the copy, and «Testo abbreviato» (the peer holds no more).
  expect(cardText({ text: "x".repeat(4_000), length: 20_000, botMessage: m("x".repeat(12_000), { kind: "task", cut: true }) })).toEqual({ text: "x".repeat(12_000), more: true, line: "short" });
  // An answer cut at its share, then bounded: the share, and the rest is in the chat.
  expect(cardText({ text: "字".repeat(9_000), length: 9_000, botMessage: m("字".repeat(5_332), { kind: "answer", cut: true, rest: true }) })).toEqual({ text: "字".repeat(9_000), more: true, line: "chat" });
  // A delegation row: never its input part, always the message.
  expect(cardText({ text: "字".repeat(8_000), length: 8_000, botMessage: out("字".repeat(5_332), { kind: "task", cut: true }) })).toEqual({ text: "字".repeat(5_332), more: true, line: "chat" });
  // A fork's copy: the row holds the original task and the send; the card, the send.
  expect(cardText({ text: "prima\n\ndopo", length: 11, botMessage: out("dopo", { kind: "message" }) })).toEqual({ text: "dopo", more: false, line: null });
});
