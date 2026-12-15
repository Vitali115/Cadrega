import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ROUTINES_SERVER, type Conversation, type Item, type Turn } from "@cadrega/contracts";
import { botItems, botRows } from "../../../client/src/bot-timeline";
import { Cell } from "../../../client/src/index";
import { ClaudeSession } from "../../../providers/src/claude-session";
import { BotActivity } from "../../../../apps/renderer/src/bots/routines/BotActivity";
import { workItemShape } from "../../../../apps/renderer/src/workLogRules";

const native = vi.hoisted(() => ({ options: undefined as { allowedTools?: string[] } | undefined }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: { options: { allowedTools?: string[] } }) => {
    native.options = options;
    return { close() {} };
  },
}));
vi.mock("../../../../apps/renderer/src/bots/routines/askAgent", () => ({ askInComposer: () => {} }));
afterEach(() => vi.unstubAllGlobals());

const item = (id: string, order: number, kind: Item["kind"], patch: Partial<Item> = {}): Item => ({
  id, kind, order, seq: order, conversationId: "chat", runId: "run", turnId: "turn",
  text: id, title: id, status: "completed", provider: "claude", length: id.length, ...patch,
});
const opening = item("opening", 1, "notice", { routine: { id: "rt_1", name: "Review", event: "run", runId: "receipt" } });
const turns = new Map([["run", { status: "completed" } as Turn]]);

it("keeps a routine notice as a dedicated row in both Bot and WorkLog projections", () => {
  const shown = botItems([opening], turns);
  expect(botRows(shown)).toEqual([{ type: "routine", id: opening.id, item: opening }]);
  expect(workItemShape(opening, false, "compact", false).body).toBe("routine");
});

it("preserves a reported Bot answer with routine_finish as the final tool", () => {
  const report = item("Today the work is ready.", 2, "assistant");
  const finish = item("routine_finish", 3, "tool", { activity: { kind: "mcp", server: ROUTINES_SERVER, tool: "routine_finish" } });
  expect(botItems([opening, report, finish], turns, "final")).toEqual([opening, report]);
});

it("does not suggest a group automation that the group cannot create", () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  const html = renderToStaticMarkup(createElement(BotActivity, {
    // bot-remoto (REVISION 2): «Lavori affidati» reads the Bot's jobs, which follow the client's link.
    client: { connected: new Cell(false) } as never,
    conversation: { id: "group", title: "Group" } as Conversation,
    group: true,
    onRoutine: () => {},
    onSettings: () => {},
  }));
  expect(html).not.toContain("Crea una routine del gruppo");
});

it("preapproves only routine reads and finish in Claude ask mode", async () => {
  const session = await ClaudeSession.open({
    cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask",
    wallet: { token: "test-token", servers: [{ name: ROUTINES_SERVER, label: "Routine", url: "http://127.0.0.1:1/routines" }] },
  }, "hello");
  try {
    expect(native.options?.allowedTools).toEqual([
      "routines_catalog", "routines_list", "routines_get", "routines_preview", "routines_history", "routine_finish",
    ].map((name) => `mcp__cadrega_routines__${name}`));
  } finally {
    await session.close();
  }
});
