import { expect, it } from "vitest";
import type { Item, ItemPart, Turn } from "@cadrega/contracts";
import {
  formatTokens,
  latestChecklist,
  runOutputTokens,
  runStatus,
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
  provider: "claude",
  length: id.length,
  order: 1,
  seq: 1,
  ...patch,
});
const part = (
  id: string,
  kind: ItemPart["kind"],
  text: string,
  patch: Partial<ItemPart> = {},
): ItemPart =>
  ({
    id,
    kind,
    format: "text",
    text,
    length: text.length,
    revision: 1,
    ...patch,
  }) as ItemPart;
const turn = (patch: Partial<Turn> = {}): Turn => ({
  id: "t",
  runId: "r",
  conversationId: "c",
  selection: { provider: "claude", model: "", effort: "", fast: false },
  effectiveModel: null,
  workspace: "/tmp",
  providerInstanceId: "claude:default",
  sessionBindingId: null,
  sessionGeneration: null,
  status: "running",
  startedAt: 1000,
  endedAt: null,
  startSeq: 1,
  endSeq: null,
  native: {},
  checkpoint: null,
  legacy: false,
  ...patch,
});

it("counts what the model wrote: messages, thoughts and tool inputs, four characters a token", () => {
  const items = [
    item("a", "assistant", { text: "x".repeat(40), length: 400 }),
    // A thought's parts count instead of its text, once.
    item("b", "reasoning", {
      text: "",
      length: 0,
      parts: [part("summary-0", "summary", "y".repeat(100), { length: 200 })],
    }),
    item("c", "tool", {
      length: 9999,
      parts: [
        part("input", "input", "{}", { length: 200, format: "json" }),
        part("stdout", "output", "z".repeat(5000)),
      ],
    }),
    item("d", "user", { length: 4000 }),
  ];
  expect(runOutputTokens(items)).toBe(200);
});

it("writes token counts as Claude's live row does", () => {
  expect(formatTokens(0)).toBe("0 tokens");
  expect(formatTokens(1)).toBe("1 token");
  expect(formatTokens(961)).toBe("961 tokens");
  expect(formatTokens(2300)).toBe("2.3k tokens");
  expect(formatTokens(13_400)).toBe("13.4k tokens");
  expect(formatTokens(250_000)).toBe("250k tokens");
  expect(formatTokens(1_200_000)).toBe("1.2M tokens");
});

it("writes a count that rounds to a thousand thousands as a million", () => {
  expect(formatTokens(999_499)).toBe("999k tokens");
  expect(formatTokens(999_500)).toBe("1M tokens");
  expect(formatTokens(999_999)).toBe("1M tokens");
  expect(formatTokens(1_000_000)).toBe("1M tokens");
  // Below a hundred thousand the decimal rounds up to the next unit's look already.
  expect(formatTokens(99_950)).toBe("100k tokens");
});

it("says what the run is doing now", () => {
  const command = item("cmd", "tool", {
    status: "running",
    activity: { kind: "command", command: "pnpm test" },
  });
  expect(runStatus([], turn())).toBe("Thinking");
  expect(runStatus([command], turn())).toBe("Running pnpm test");
  expect(
    runStatus([command, item("t", "reasoning", { status: "running" })], turn()),
  ).toBe("Thinking");
  expect(
    runStatus([item("a", "assistant", { status: "running" })], turn()),
  ).toBe("Writing");
  // An agent's work is told by its own lane, not by the caller's live row.
  expect(runStatus([{ ...command, agent: { id: "x" } }], turn())).toBe(
    "Thinking",
  );
  expect(runStatus([command], turn({ phase: "waiting_for_agents" }))).toBe(
    "In attesa",
  );
});

it("finds the newest to-do list of the run, never a proposed plan", () => {
  const todos = (id: string) =>
    item(id, "tool", {
      activity: { kind: "plan" },
      parts: [
        part(
          "plan",
          "plan",
          JSON.stringify([{ content: id, status: "pending" }]),
          {
            format: "json",
          },
        ),
      ],
    });
  const proposed = item("p", "tool", {
    activity: { kind: "plan", planActionable: true },
    parts: [part("plan", "plan", "[]", { format: "json" })],
  });
  expect(latestChecklist([todos("one"), todos("two"), proposed])?.id).toBe(
    "two",
  );
  expect(latestChecklist([proposed])).toBeUndefined();
});
