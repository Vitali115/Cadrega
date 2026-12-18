import {
  toolsGateActivity,
  TURN_GOALS_TOOL,
  TURN_QUESTION_TOOL,
  TURN_PLAN_TOOL,
  TURN_SERVER,
  type Activity,
  type ItemDetail,
  type NativeReferences,
} from "@cadrega/contracts";
import { TurnEmitter } from "./types";
import { json, part, toolActivity } from "./activity";
import { imageOf, keepResultImages } from "./media";
import { antigravityGateCall } from "./antigravity-mcp-gate";

const record = (value: unknown): Record<string, any> =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
const parseObject = (value: unknown): Record<string, any> => {
  if (typeof value !== "string") return record(value);
  try {
    return record(JSON.parse(value));
  } catch {
    return {};
  }
};
const text = (value: unknown) =>
  typeof value === "string" ? value : undefined;
const rows = (value: unknown): any[] => (Array.isArray(value) ? value : []);

/** One ACP session. Foreign sessions and historical replay never enter this turn. */
export class AntigravityNormalizer {
  private stream?: { key: string; kind: "assistant" | "reasoning" };
  private sequence = 0;
  private tools = new Map<string, Record<string, any>>();
  private seen = new Set<string>();
  constructor(
    readonly emit: TurnEmitter,
    readonly sessionId: string,
    private model: string,
  ) {}
  // Hold only a potential trailing marker across ACP chunks. A literal
  // marker inside prose must still be shown once more text follows it.
  private tail = "";
  private assistantChunk(key: string, text: string) {
    const marker = "<!-- GOAL_COMPLETE -->";
    const value = this.tail + text;
    const end = value.trimEnd();
    let length = Math.min(end.length, marker.length);
    while (length && !end.endsWith(marker.slice(0, length))) length--;
    const visible = end.slice(0, end.length - length).trimEnd();
    this.tail = value.slice(visible.length);
    if (visible) this.emit.delta(key, visible);
  }
  private boundary() {
    if (this.stream && this.tail && !this.tail.trim().endsWith("<!-- GOAL_COMPLETE -->"))
      this.emit.delta(this.stream.key, this.tail);
    this.tail = "";
    if (this.stream) this.emit.complete(this.stream.key);
    this.stream = undefined;
  }
  update(params: unknown) {
    const p = record(params);
    if (p.sessionId !== this.sessionId || record(p._meta).isReplay === true)
      return;
    const u = record(p.update);
    const id = text(record(p._meta).eventId) ?? text(record(u._meta).eventId);
    if (id) {
      if (this.seen.has(id)) return;
      if (this.seen.size >= 100_000)
        throw new Error("Antigravity exceeded the event identity budget");
      this.seen.add(id);
    }
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const content = record(u.content);
        const kind =
          u.sessionUpdate === "agent_message_chunk" ? "assistant" : "reasoning";
        if (this.stream?.kind !== kind) this.boundary();
        if (!this.stream) {
          const key = `antigravity:${this.sessionId}:text:${++this.sequence}`;
          this.emit.start(
            key,
            kind,
            kind === "assistant" ? "Antigravity" : "Reasoning",
            "",
            {},
            {},
          );
          this.stream = { key, kind };
        }
        if (content.type === "text" && typeof content.text === "string") {
          if (kind === "assistant") this.assistantChunk(this.stream.key, content.text);
          else this.emit.delta(this.stream.key, content.text);
        } else if (imageOf(content))
          keepResultImages(this.emit, this.stream.key, [content]);
        else if (
          content.type === "resource_link" ||
          content.type === "resource"
        )
          this.emit.snapshot(
            this.stream.key,
            part(`resource:${this.sequence}`, "output", "json"),
            json(content),
          );
        return;
      }
      case "tool_call":
      case "tool_call_update":
        this.boundary();
        this.tool(u);
        return;
      case "plan": {
        this.boundary();
        const key = `antigravity:${this.sessionId}:plan`;
        this.emit.start(
          key,
          "tool",
          "Plan",
          "",
          {},
          { activity: { kind: "plan", planActionable: false } },
        );
        this.emit.snapshot(
          key,
          part("plan", "plan", "json"),
          json(
            rows(u.entries).map((entry) => ({
              step: entry.content,
              status: entry.status,
            })),
          ),
        );
        this.emit.complete(key);
        return;
      }
      case "usage_update":
        if (
          typeof u.used === "number" &&
          Number.isFinite(u.used) &&
          u.used >= 0
        )
          this.emit.observeContext({
            used: u.used,
            capacity:
              typeof u.size === "number" &&
              Number.isFinite(u.size) &&
              u.size > 0
                ? u.size
                : null,
            effectiveLimit: null,
            autoCompactThreshold: null,
            autoCompactEnabled: null,
            categories: {},
            model: this.model,
            method: "antigravity-context-usage",
          });
        return;
    }
  }
  setModel(model: string) {
    this.model = model;
  }
  /**
   * A steered message joined the turn. agy echoes no user chunk for it and goes on in the
   * same stream (the step it is on, then the answer), so what follows starts a new item,
   * after the steered message the chat shows.
   */
  steered() {
    this.boundary();
  }
  private tool(update: Record<string, any>) {
    const id = text(update.toolCallId);
    if (!id) return;
    if (!this.tools.has(id) && this.tools.size >= 10_000)
      throw new Error("Antigravity exceeded 10,000 tool calls in a turn");
    const old = this.tools.get(id) ?? {};
    // Do not let an empty/null placeholder rawInput on a completion update wipe out the call's input.
    const emptyInput =
      update.rawInput === null ||
      (update.rawInput !== undefined &&
        typeof update.rawInput === "object" &&
        !Array.isArray(update.rawInput) &&
        Object.keys(update.rawInput).length === 0);
    const preserveInput = old.rawInput !== undefined && emptyInput;
    const u: Record<string, any> = {
      ...old,
      ...update,
      ...(preserveInput ? { rawInput: old.rawInput } : {}),
      _meta: { ...record(old._meta), ...record(update._meta) },
    };
    this.tools.set(id, u);
    const key = `antigravity:${this.sessionId}:tool:${id}`;
    const input = record(u.rawInput),
      output = record(u.rawOutput);
    const native: NativeReferences = {
      sessionId: this.sessionId,
      threadId: this.sessionId,
      itemId: id,
    };
    const command =
      text(input.CommandLine) ??
      text(input.command_line) ??
      text(input.commandLine) ??
      text(input.command) ??
      text(output.commandLine);
    const cwd =
      text(input.Cwd) ??
      text(input.WorkingDirectory) ??
      text(input.working_dir) ??
      text(input.workingDir) ??
      text(input.cwd);
    const nativeKind = text(u.kind);
    const kind =
      nativeKind === "read"
        ? "Read"
        : nativeKind === "edit" ||
            nativeKind === "delete" ||
            nativeKind === "move"
          ? "Edit"
          : nativeKind === "search"
            ? "search"
            : nativeKind === "fetch"
              ? "web_fetch"
              : nativeKind === "execute" || command
                ? "exec_command"
                : (text(u.title) ?? "Tool");
    const activity: Activity = {
      ...toolActivity(kind, {
        ...input,
        ...(command !== undefined ? { command } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
      }),
      ...(nativeKind ? { nativeType: nativeKind } : {}),
    };
    if (u._meta.is_mcp_tool_call === true) {
      activity.kind = "mcp";
      const mcpInput = parseObject(u.rawInput);
      const mcpServer = text(mcpInput.ServerName) ?? text(mcpInput.serverName);
      const mcpTool = text(mcpInput.ToolName) ?? text(mcpInput.toolName);
      if (mcpServer && !activity.server) activity.server = mcpServer.slice(0, 160);
      if (mcpTool) activity.tool = mcpTool.slice(0, 160);
    }
    // A tool reached through cadrega_tools reads as the tool it calls (antigravity-mcp-gate.ts),
    // never a forged visual tool name (`toolsGateActivity`) and never from a non-MCP command row.
    const rawThrough =
      u.name !== undefined ||
      u._meta.is_mcp_tool_call === true ||
      (!command &&
        (!nativeKind || nativeKind === "other") &&
        (u.title === "MCP Tool call" || u.title === "call_mcp_tool"))
        ? antigravityGateCall(u.name, u.rawInput)
        : undefined;
    const throughActivity =
      rawThrough && toolsGateActivity(activity, rawThrough);
    const through = throughActivity ? rawThrough : undefined;
    if (throughActivity) {
      activity.kind = throughActivity.kind;
      activity.server = throughActivity.server;
      activity.tool = throughActivity.tool;
    }
    // The agy CLI names a declared MCP tool `mcp_<server>_<tool>`; the registry runtime titled it bare.
    const directTurnTool = [
      activity.tool,
      text(u.title),
      text(u.name)?.replace(/^mcp_/, ""),
    ].find(
      (name): name is string =>
        name === `${TURN_SERVER}_${TURN_GOALS_TOOL}` ||
        name === `${TURN_SERVER}_${TURN_QUESTION_TOOL}` ||
        name === `${TURN_SERVER}_${TURN_PLAN_TOOL}`,
    );
    if (directTurnTool && !activity.server) {
      activity.kind = "mcp";
      activity.server = TURN_SERVER;
      activity.tool = directTurnTool.slice(TURN_SERVER.length + 1);
    }
    // ACP exposes these as a batch tool, without child IDs or individual controls.
    // Its completion acknowledges the batch call, not every agent's success.
    const batch =
      u._meta.is_mcp_tool_call !== true &&
      (!nativeKind || nativeKind === "other") &&
      ["Running start_subagent", "Run start_subagent?"].includes(u.title);
    if (batch) {
      activity.kind = "tool";
      activity.nativeType = "subagent-batch";
    }
    const exit = output.exitCode ?? output.exit_code;
    if (typeof exit === "number" && Number.isSafeInteger(exit))
      activity.exitCode = exit;
    const paths = rows(u.locations).flatMap((location) =>
      typeof location?.path === "string"
        ? [{ path: location.path.slice(0, 2048) }]
        : [],
    );
    if (paths.length && !activity.files?.length)
      activity.files = paths.slice(0, 32);
    const detail: ItemDetail = { activity };
    this.emit.start(
      key,
      "tool",
      through
        ? `Run mcp_${through.server}_${through.tool}`
        : (text(u.title) ?? kind),
      "",
      native,
      detail,
    );
    // A call through the gate shows the input of the tool it runs, as its approval does: the page
    // of show_widget is drawn from it as it comes, and found again by it (canvas-show.ts `recall`).
    const given = through ? (through.arguments ?? {}) : update.rawInput;
    if (update.rawInput !== undefined && !preserveInput)
      this.emit.snapshot(
        key,
        part("input", "input", typeof given === "string" ? "text" : "json"),
        typeof given === "string" ? given : json(given),
      );
    if (update.rawOutput !== undefined) {
      const body = output.combinedOutput ?? output.combined_output;
      const kept = keepResultImages(
        this.emit,
        key,
        update.rawOutput,
        activity.kind === "file.read" ? "read" : "created",
      );
      this.emit.snapshot(
        key,
        part(
          "output",
          "output",
          typeof update.rawOutput === "string" ||
            typeof body === "string" ||
            kept !== null
            ? "text"
            : "json",
        ),
        kept ??
          (typeof body === "string"
            ? body
            : typeof update.rawOutput === "string"
              ? update.rawOutput
              : json(update.rawOutput)),
      );
    }
    if (update.content !== undefined) {
      const contents = rows(update.content);
      const blocks = contents.flatMap((entry) =>
        entry?.type === "content" ? [entry.content] : [],
      );
      const kept = keepResultImages(
        this.emit,
        key,
        blocks,
        activity.kind === "file.read" ? "read" : "created",
      );
      const body =
        kept ??
        blocks
          .flatMap((block) =>
            block?.type === "text" && typeof block.text === "string"
              ? [block.text]
              : [],
          )
          .join("\n");
      if (body) this.emit.snapshot(key, part("content", "output"), body);
      for (const [index, entry] of contents.entries()) {
        if (
          entry?.type !== "diff" ||
          typeof entry.path !== "string" ||
          typeof entry.newText !== "string"
        )
          continue;
        const before: string =
          typeof entry.oldText === "string" ? entry.oldText : "";
        this.emit.snapshot(
          key,
          part(`diff:${index}`, "diff", "diff"),
          `--- ${entry.path}\n+++ ${entry.path}\n${before
            .split("\n")
            .map((line) => `-${line}`)
            .join("\n")}\n${entry.newText
            .split("\n")
            .map((line: string) => `+${line}`)
            .join("\n")}`,
        );
      }
    }
    if (["completed", "failed", "cancelled"].includes(u.status))
      this.emit.complete(
        key,
        u.status === "cancelled" ? "interrupted" : u.status === "failed",
      );
  }
  finish() {
    this.boundary();
    const last = [...this.emit.items.entries()].at(-1);
    if (last?.[1].kind === "assistant")
      this.emit.update(last[0], { responsePhase: "final" });
  }
}
