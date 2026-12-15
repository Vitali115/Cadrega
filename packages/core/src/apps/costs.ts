import type { AppTool } from "@cadrega/contracts";
import { CANVAS_ONLY_INSTRUCTION, CANVAS_TOOL_DEFINITIONS, VISUAL_INSTRUCTION, VISUAL_TOOL_NAMES } from "../canvas-mcp";
import { SPAZIO_INSTRUCTION, SPAZIO_TOOL_DEFINITIONS } from "../spazio-tools";
import { STYLE_INSTRUCTION, STYLE_TOOL_DEFINITIONS } from "../style-tools";
import { BOTS_TOOL_DEFINITIONS, CHAT_BOTS_TOOLS, CHATS_BOTS_INSTRUCTION } from "../bots-mcp";
import { PULL_REQUEST_TOOL_DEFINITIONS, PULL_REQUESTS_INSTRUCTION } from "../pull-requests/mcp";
import { BROWSER_INSTRUCTION, BROWSER_TOOL_INPUT_SCHEMA } from "../../../browser/src/mcp";
import { TURN_TOOL_DEFINITIONS, turnPlanInstruction } from "../turn-plan";

/** Characters over four: the same rough measure for every app, to compare them. */
const tokens = (instruction: string, tools: unknown) => Math.round((instruction.length + JSON.stringify(tools).length) / 4);
const isVisual = (tool: { name: string }) => VISUAL_TOOL_NAMES.includes(tool.name);

/** Tools of the certified apps that change nothing. Ours carry no annotation saying so, so an app's page reads it here. */
const ONLY_READ = new Set(["canvas_list", "canvas_read", "canvas_context", "canvas_inspect", "canvas_render", "canvas_check", "canvas_test", "page_list", "page_read", "style_list", "style_read", "style_history", "list_pull_requests", "bots_list"]);
const listed = (tools: readonly { name: string; description?: string }[]): AppTool[] =>
  tools.map((tool) => ({ name: tool.name, ...(tool.description ? { text: tool.description.split(/(?<=\.)\s/)[0]!.slice(0, 200) } : {}), readOnly: ONLY_READ.has(tool.name) }));

let toolLists: Readonly<Record<string, readonly AppTool[]>> | undefined;
/** What agents get from each certified app, from the definitions they really receive. */
export function certifiedAppTools() {
  return (toolLists ??= {
    canvas: listed(CANVAS_TOOL_DEFINITIONS.filter((tool) => !isVisual(tool))),
    visual: listed(CANVAS_TOOL_DEFINITIONS.filter(isVisual)),
    pages: listed(SPAZIO_TOOL_DEFINITIONS),
    styles: listed(STYLE_TOOL_DEFINITIONS),
    bots: listed(BOTS_TOOL_DEFINITIONS.filter((tool) => CHAT_BOTS_TOOLS.includes(tool.name as never))),
    "pull-requests": listed(PULL_REQUEST_TOOL_DEFINITIONS),
    browser: [{ name: "browser", text: "Tabs and pages of the integrated browser: read, click and type.", readOnly: false }],
    plan: listed(TURN_TOOL_DEFINITIONS),
  });
}

let measured: Readonly<Record<string, number>> | undefined;
export function certifiedAppCosts() {
  return (measured ??= {
    canvas: tokens(CANVAS_ONLY_INSTRUCTION, CANVAS_TOOL_DEFINITIONS.filter((tool) => !isVisual(tool))),
    visual: tokens(VISUAL_INSTRUCTION, CANVAS_TOOL_DEFINITIONS.filter(isVisual)),
    pages: tokens(SPAZIO_INSTRUCTION, SPAZIO_TOOL_DEFINITIONS),
    styles: tokens(STYLE_INSTRUCTION, STYLE_TOOL_DEFINITIONS),
    bots: tokens(CHATS_BOTS_INSTRUCTION, BOTS_TOOL_DEFINITIONS.filter((tool) => CHAT_BOTS_TOOLS.includes(tool.name as never))),
    "pull-requests": tokens(PULL_REQUESTS_INSTRUCTION, PULL_REQUEST_TOOL_DEFINITIONS),
    browser: tokens(BROWSER_INSTRUCTION, BROWSER_TOOL_INPUT_SCHEMA),
    plan: tokens(turnPlanInstruction("claude"), TURN_TOOL_DEFINITIONS),
  });
}
