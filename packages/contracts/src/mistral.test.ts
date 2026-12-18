import { expect, it } from "vitest";
import { APP_PROVIDERS, cadregaAppSchema } from "./apps";
import { BOT_PROVIDERS, botSelectionSchema } from "./bot-door";
import { contextObservationSchema } from "./context";
import { commandSchema, permissionPreferencesSchema, providerSchema, selectionSchema } from "./index";
import {
  MISTRAL_VIBE_MODES,
  assertPermissionMode,
  mistralPermissionMode,
  permissionModeFor,
  permissionModes,
} from "./permissions";
import { isTurnGoalsTool, isTurnPlanTool, isTurnQuestionTool, turnProvider } from "./turn-plan";
import { isAppOrWalletTool, isAppTool, isVisualTool, isWalletTool } from "./visual";
import type { Activity } from "./index";

/** Mistral Vibe (`vibe-acp`) as the provider "mistral": what crosses for it, and nothing more. */

const mcp = (tool: string, server?: string) => ({ kind: "mcp", tool, ...(server ? { server } : {}) }) as Activity;

it("is a provider a chat, a Bot and an app can choose, the diagnostic one still last", () => {
  expect(providerSchema.options).toEqual(["codex", "claude", "grok", "meta", "antigravity", "opencode", "mistral", "demo"]);
  expect(selectionSchema.parse({ provider: "mistral", model: "mistral-5-0-nano", effort: "low" })).toMatchObject({
    provider: "mistral",
    model: "mistral-5-0-nano",
    effort: "low",
    fast: false,
  });
  expect(selectionSchema.parse({ provider: "mistral", providerInstanceId: "mistral:default" }).providerInstanceId).toBe("mistral:default");
  expect(BOT_PROVIDERS).toContain("mistral");
  expect(botSelectionSchema.parse({ provider: "mistral", model: "mistral-large-4-0", effort: "high" }).provider).toBe("mistral");
  expect(
    commandSchema.parse({
      method: "bot.create",
      selection: { provider: "mistral", model: "mistral-5-0-flash", effort: "high" },
    }),
  ).toMatchObject({ selection: { provider: "mistral" } });
  expect(APP_PROVIDERS).toContain("mistral");
  expect(cadregaAppSchema.parse({ providers: ["mistral"] }).providers).toEqual(["mistral"]);
  // Its own list of steps is its own (ACP `plan`): Cadrega's update_plan is not offered to it.
  expect(turnProvider("mistral")).toBe(false);
  // A name close to it is still no provider.
  expect(providerSchema.safeParse("vibe").success).toBe(false);
});

it("offers Vibe's three approval policies, never smart-approve, and maps them to its mode ids", () => {
  expect(permissionModes("mistral").map((o) => o.id)).toEqual(["ask", "acceptEdits", "fullAccess"]);
  expect(MISTRAL_VIBE_MODES).toEqual({ ask: "ask", acceptEdits: "accept-edits", fullAccess: "auto-approve" });
  expect(["ask", "accept-edits", "auto-approve", "smart-approve", "", "Ask"].map(mistralPermissionMode)).toEqual([
    "ask",
    "acceptEdits",
    "fullAccess",
    undefined,
    undefined,
    undefined,
  ]);
  // Every Cadrega mode it offers has a Vibe id, and back.
  for (const { id } of permissionModes("mistral"))
    expect(mistralPermissionMode(MISTRAL_VIBE_MODES[id as keyof typeof MISTRAL_VIBE_MODES])).toBe(id);
  expect(permissionModeFor(undefined, "mistral")).toBe("ask");
  expect(permissionModeFor({ mistral: "fullAccess" }, "mistral")).toBe("fullAccess");
  expect(permissionModeFor({ mistral: "acceptEdits" }, "mistral")).toBe("acceptEdits");
  // Another provider's preference is not Mistral's.
  expect(permissionModeFor({ antigravity: "fullAccess", opencode: "fullAccess" }, "mistral")).toBe("ask");
  expect(() => assertPermissionMode("mistral", "auto")).toThrow(/Unsupported permission mode for mistral/);
  for (const mode of ["ask", "acceptEdits", "fullAccess"])
    expect(permissionPreferencesSchema.safeParse({ mistral: mode }).success).toBe(true);
  expect(permissionPreferencesSchema.safeParse({ mistral: "auto" }).success).toBe(false);
  expect(permissionPreferencesSchema.safeParse({ mistral: "auto-approve" }).success).toBe(false);
  expect(
    commandSchema.parse({ method: "permissions.configure", conversationId: "c", provider: "mistral", mode: "fullAccess" }),
  ).toMatchObject({ provider: "mistral", mode: "fullAccess" });
});

it("recognises Cadrega's turn tools under Vibe's MCP names (mcp_<server>.<tool>)", () => {
  const goals = { tool: "mcp_cadrega_turn.set_goals" };
  expect(isTurnGoalsTool(goals, "mistral")).toBe(true);
  expect(isTurnGoalsTool({ ...goals, server: "cadrega_turn" }, "mistral")).toBe(true);
  // Split by the normalizer into server and tool, as for the other providers.
  expect(isTurnGoalsTool({ server: "cadrega_turn", tool: "set_goals" }, "mistral")).toBe(true);
  expect(isTurnQuestionTool({ tool: "mcp_cadrega_turn.ask_async" }, "mistral")).toBe(true);
  expect(isTurnQuestionTool({ server: "cadrega_turn", tool: "ask_async" }, "mistral")).toBe(true);
  // Vibe's naming is Vibe's only, and another server's tool is not ours.
  expect(isTurnGoalsTool(goals, "claude")).toBe(false);
  expect(isTurnGoalsTool(goals, "opencode")).toBe(false);
  expect(isTurnGoalsTool({ server: "cadrega_probe", tool: "mcp_cadrega_turn.set_goals" }, "mistral")).toBe(false);
  expect(isTurnGoalsTool({ tool: "mcp_cadrega_turn_set_goals" }, "mistral")).toBe(false);
  expect(isTurnGoalsTool({ tool: "mcp_other.set_goals" }, "mistral")).toBe(false);
  // Cadrega's own plan tool is never offered to it.
  expect(isTurnPlanTool({ server: "cadrega_turn", tool: "mcp_cadrega_turn.update_plan" }, "mistral")).toBe(false);
});

it("recognises the canvas, Wallet and App servers under Vibe's MCP names", () => {
  expect(isVisualTool(mcp("mcp_cadrega_canvas.show_widget", "cadrega_canvas"))).toBe(true);
  expect(isVisualTool(mcp("mcp_cadrega_canvas.show_widget"))).toBe(true);
  expect(isVisualTool(mcp("mcp_cadrega_canvas.canvas_show"))).toBe(true);
  expect(isVisualTool(mcp("mcp_other.show_widget"))).toBe(false);
  expect(isVisualTool(mcp("mcp_cadrega_canvas.canvas_read"))).toBe(false);

  expect(isWalletTool(mcp("mcp_wallet_vercel.list_projects"))).toBe(true);
  expect(isWalletTool(mcp("list_projects", "wallet_vercel"))).toBe(true);

  expect(isAppTool(mcp("mcp_app_video_editor.command_run"))).toBe(true);
  expect(isAppTool(mcp("command_run", "app_video_editor"))).toBe(true);
  expect(isAppOrWalletTool(mcp("mcp_app_video_editor.render_frame"))).toBe(true);
  // A server whose name only starts like an app's is not one.
  expect(isAppTool(mcp("mcp_apple_notes.read"))).toBe(false);
  expect(isAppTool(mcp("mcp_cadrega_canvas.show_widget"))).toBe(false);
  expect(isAppTool(mcp("mcp_app_video_editor.command_run", "cadrega_canvas"))).toBe(false);
  // The names the other providers give keep their meaning.
  expect(isAppTool(mcp("mcp__app_video_editor__command_run"))).toBe(true);
  expect(isAppTool(mcp("app_video_editor_command_run"))).toBe(true);
});

it("keeps Vibe's context observations", () => {
  const observation = {
    status: "observed",
    source: "provider",
    method: "mistral-context-usage",
    measuredAt: 1,
    model: "mistral-5-0-nano",
    nativeSessionId: "71272e3c-5175-369a-11cf-b6333e073292",
    // usage_update: used, and size = Vibe's auto-compact threshold (400000 on a 1M model).
    used: 10338,
    capacity: 1_048_576,
    effectiveLimit: 400_000,
    autoCompactThreshold: 400_000,
    autoCompactEnabled: true,
    categories: {},
  };
  expect(contextObservationSchema.parse(observation).method).toBe("mistral-context-usage");
  expect(contextObservationSchema.safeParse({ ...observation, method: "vibe-context-usage" }).success).toBe(false);
});

it("reads usage of Vibe's plan and of Vibe's own CLI", () => {
  expect(
    commandSchema.parse({
      method: "usage.report",
      sinceDay: "2026-12-01",
      untilDay: "2026-12-18",
      resolution: "day",
      filter: { environment: "vibe-cli", series: "mistral:default" },
    }),
  ).toMatchObject({ filter: { environment: "vibe-cli", series: "mistral:default" } });
  expect(commandSchema.parse({ method: "usage.refresh", instanceId: "mistral:default" })).toMatchObject({ instanceId: "mistral:default" });
});

it("checks, installs and chooses Vibe's own command like the other CLIs", () => {
  expect(commandSchema.parse({ method: "provider.cli.update", provider: "mistral" })).toMatchObject({ provider: "mistral" });
  expect(commandSchema.parse({ method: "provider.cli.update", provider: "mistral", action: "install" })).toMatchObject({ action: "install" });
  expect(commandSchema.parse({ method: "provider.cli.binary.set", provider: "mistral", path: "/Users/me/.local/bin/vibe-acp" })).toMatchObject({
    provider: "mistral",
  });
  expect(commandSchema.parse({ method: "provider.cli.binary.set", provider: "mistral", path: null })).toMatchObject({ path: null });
});
