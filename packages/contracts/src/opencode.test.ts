import { expect, it } from "vitest";
import { commandSchema, permissionPreferencesSchema, providerSchema, selectionSchema } from "./index";
import { APP_PROVIDERS } from "./apps";
import { BOT_PROVIDERS } from "./bot-door";
import { contextObservationSchema } from "./context";
import { permissionModeFor, permissionModes } from "./permissions";
import { isTurnGoalsTool } from "./turn-plan";
import { isVisualTool } from "./visual";
import type { Activity } from "./index";

it("adds opencode as a provider without changing the others", () => {
  expect(providerSchema.options).toEqual(["codex", "claude", "grok", "meta", "antigravity", "opencode", "mistral", "demo"]);
  expect(selectionSchema.parse({ provider: "opencode" })).toMatchObject({ provider: "opencode", model: "", effort: "" });
  expect(BOT_PROVIDERS).toContain("opencode");
  expect(APP_PROVIDERS).toContain("opencode");
});

it("offers OpenCode ask, acceptEdits and fullAccess, never auto", () => {
  expect(permissionModes("opencode").map((o) => o.id)).toEqual(["ask", "acceptEdits", "fullAccess"]);
  expect(permissionModeFor(undefined, "opencode")).toBe("ask");
  expect(permissionModeFor({ opencode: "acceptEdits" }, "opencode")).toBe("acceptEdits");
  expect(permissionPreferencesSchema.safeParse({ opencode: "auto" }).success).toBe(false);
  expect(
    commandSchema.parse({ method: "permissions.configure", conversationId: "c", provider: "opencode", mode: "fullAccess" }),
  ).toMatchObject({ provider: "opencode", mode: "fullAccess" });
});

it("recognises OpenCode's <server>_<tool> names for set_goals and the canvas", () => {
  const goals = { tool: "cadrega_turn_set_goals", server: "cadrega_turn" };
  expect(isTurnGoalsTool(goals, "opencode")).toBe(true);
  expect(isTurnGoalsTool({ tool: "cadrega_turn_set_goals" }, "opencode")).toBe(true);
  expect(isTurnGoalsTool({ tool: "other_set_goals", server: "other" }, "opencode")).toBe(false);
  expect(isTurnGoalsTool({ tool: "cadrega_turn_set_goals", server: "cadrega_turn" }, "codex")).toBe(false);
  const visual = { kind: "mcp", tool: "cadrega_canvas_show_widget", server: "cadrega_canvas" } as Activity;
  expect(isVisualTool(visual)).toBe(true);
});

it("accepts an OpenCode context observation", () => {
  const observation = {
    status: "observed",
    source: "provider",
    method: "opencode-context-usage",
    measuredAt: 1,
    model: "opencode/big-pickle",
    nativeSessionId: "ses_1",
    used: 10,
    capacity: 200_000,
    effectiveLimit: null,
    autoCompactThreshold: null,
    autoCompactEnabled: null,
    categories: {},
  };
  expect(contextObservationSchema.safeParse(observation).success).toBe(true);
});
