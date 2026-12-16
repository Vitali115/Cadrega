import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ModelSelection, SlashCommand } from "@cadrega/contracts";
import { setLocale } from "../i18n";
import {
  applyCommand,
  commandRequest,
  matchesCommand,
  ModeButtons,
  slashQuery,
  toggleMode,
} from "../ComposerCommands";
import { MessageQueue } from "../queue";
import { followUp } from "../attempt";
import { listComposerCommands } from "../../../../packages/core/src/composer-commands";

const plan: SlashCommand = {
  id: "plan",
  command: "/plan",
  mode: "plan",
  kind: "mode",
  title: "Plan",
  description: "",
};
const goal: SlashCommand = {
  ...plan,
  id: "goal",
  command: "/goal",
  mode: "goal",
  title: "Goal",
};
const selection = {
  provider: "claude",
  model: "m",
  effort: "high",
  fast: false,
} as ModelSelection;

describe("composer commands", () => {
  it("only completes a leading slash token and keeps existing arguments", () => {
    expect(slashQuery("/", 1)).toBe("");
    expect(slashQuery("/pla", 4)).toBe("pla");
    expect(slashQuery("x /pla", 6)).toBeNull();
    expect(slashQuery("/tmp/file", 9)).toBeNull();
    expect(slashQuery("/plan ", 6)).toBeNull();
    expect(applyCommand("/pla draft", [], plan, true)).toEqual({
      text: "draft",
      modes: ["plan"],
    });
    const skill: SlashCommand = {
      id: "review",
      command: "/review",
      title: "Review",
      description: "",
      kind: "skill",
    };
    expect(applyCommand("/rev draft", [], skill, true).text).toBe(
      "/review draft",
    );
    expect(applyCommand("draft", [], skill, false).text).toBe("/review draft");
  });
  it("matches the localized title and original command slug", () => {
    setLocale("it");
    expect(matchesCommand(goal, "ob")).toBe(true);
    expect(matchesCommand(goal, "go")).toBe(true);
    expect(matchesCommand(plan, "pla")).toBe(true);
    expect(matchesCommand(plan, "ob")).toBe(false);
  });
  it("uses the current provider and folder when the model changes", async () => {
    const first = commandRequest(selection, "/a", "chat");
    const next = commandRequest(
      { ...selection, provider: "codex" },
      "/b",
      "chat",
    );
    expect(next).toEqual({
      method: "composer.commands",
      provider: "codex",
      cwd: "/b",
      conversationId: "chat",
    });
    expect(
      (await listComposerCommands(first)).commands.some(
        (c) => c.id === "memory",
      ),
    ).toBe(true);
    expect(
      (await listComposerCommands(next)).commands.some(
        (c) => c.id === "memory",
      ),
    ).toBe(false);
  });
  it("renders removable pills, sends both modes and explicitly clears them on edit", async () => {
    const modes = applyCommand("draft", ["plan"], goal, false).modes;
    const markup = renderToStaticMarkup(
      createElement(ModeButtons, { modes, remove: vi.fn(), disabled: false }),
    );
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(toggleMode(modes, "plan")).toEqual(["goal"]);
    expect(
      followUp(
        { runId: "turn", canSteer: true, provider: "claude", state: "running" },
        selection,
        false,
        modes,
      ),
    ).toEqual({ mode: "queue" });
    const request = vi.fn(async (cmd: Record<string, unknown>) => ({
      ...cmd,
      revision: 1,
    }));
    const queue = new MessageQueue({ request, mergeQueued: vi.fn() } as never);
    const msg = { text: "draft", attachments: [], selection, modes };
    const row = await queue.add("chat", msg);
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      method: "queue.add",
      modes: ["plan", "goal"],
    });
    await queue.edit(row, { ...msg, modes: [] });
    expect(request.mock.calls[1]?.[0]).toMatchObject({
      method: "queue.edit",
      modes: [],
    });
  });
});
