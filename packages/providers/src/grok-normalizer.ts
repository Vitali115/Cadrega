import type {
  Activity,
  ItemDetail,
  NativeReferences,
} from "@cadrega/contracts";
import { type KnownAgent, TurnEmitter } from "./types";
import { json, part, toolActivity } from "./activity";
import { dataURL, imageOf, keepResultImages } from "./media";
import { array, number, record, string, grokChildId } from "./grok-protocol";
import { isAbsolute } from "node:path";

const toolNames: Record<string, string> = {
  read: "read_file",
  edit: "Edit",
  delete: "Edit",
  move: "Edit",
  search: "search",
  execute: "shell",
};
/** What Grok writes where an MCP result held an image too large to inline. */
const WITHHELD = "[image content will be provided separately]";
/**
 * The text of Grok's record of an MCP call, {type:"MCP", output:{OkayOutput}}
 * or {…output:{Error}} for a tool that said it failed; null for anything else.
 */
function mcpResult(raw: unknown): string | null {
  const result = record(raw),
    output = record(result.output);
  if (result.type !== "MCP") return null;
  const text = output.OkayOutput ?? output.Error;
  return typeof text === "string" ? text : null;
}
/**
 * A search Grok's backend runs (the web's, X's): its call names no tool and no
 * query, only `variant`; what was searched comes with the result alone. Null
 * for any other call. `read` once the result was understood.
 */
function backendSearch(input: Record<string, any>, raw: Record<string, any>) {
  if (input.variant !== "WebSearch" && input.variant !== "XSearch") return null;
  const x = input.variant === "XSearch";
  const found = {
    tool: x ? "x_search" : "web_search",
    title: x ? "X search" : "Web search",
    queries: [] as string[],
    urls: [] as string[],
    input: undefined as unknown,
    body: "",
    read: false,
  };
  const action = record(raw.action);
  if (string(action.type)) {
    // {type:"search", query, sources} | {type:"open_page", url} | {type:"find_in_page", url, pattern}
    const query = string(action.query) ?? string(action.pattern),
      url = string(action.url);
    if (query) found.queries.push(query);
    if (url) found.urls.push(url);
    const named = (what: string, name?: string) =>
      name ? `${what}: ${name}` : what;
    found.title =
      action.type === "search"
        ? named("Web search", query)
        : action.type === "find_in_page"
          ? named("Find in page", query ?? url)
          : named("Open page", url);
    found.body = array(action.sources)
      .flatMap((source) => (string(source?.url) ? [source.url] : []))
      .join("\n");
    const { sources: _sources, ...asked } = action;
    found.input = asked;
    found.read = true;
  } else if (string(raw.name) && typeof raw.input === "string") {
    // X: {name:"x_keyword_search", input:"<the arguments, as JSON>"}
    let asked: Record<string, any> = {};
    try {
      asked = record(JSON.parse(raw.input));
    } catch {
      // Not JSON: the row keeps the tool's name alone.
    }
    const query = string(asked.query) ?? string(asked.username);
    if (query) found.queries.push(query);
    found.tool = raw.name;
    found.title = query ? `X search: ${query}` : "X search";
    found.input = Object.keys(asked).length ? asked : raw.input;
    found.read = true;
  }
  return found;
}
/** A grep's matches, file by file, as Grok's own output lists them. */
function grepMatches(raw: Record<string, any>) {
  return array(raw.file_matches)
    .filter((file) => string(file?.path))
    .map((file) =>
      [
        file.path,
        ...array(file.matches).map(
          (match) => `${match?.line_number ?? ""}:${match?.content ?? ""}`,
        ),
      ].join("\n"),
    );
}
/**
 * The text of a result Grok hands with no content block, only its own record:
 * a folder listed, a task's output waited for, a task stopped, the scheduler's
 * list. Null for any other, which goes as it came.
 */
function plainOutput(raw: Record<string, any>): string | null {
  if (raw.type === "ListDir") {
    const listed = record(raw.Content).content ?? raw.NotFound;
    return typeof listed === "string" ? listed : null;
  }
  if (raw.type === "KillTask") {
    const result = record(raw.Result);
    return string(result.message) ?? string(result.outcome) ?? null;
  }
  if (raw.type === "SchedulerList")
    return array(raw.tasks).length ? null : "No scheduled tasks";
  if (raw.type === "TaskOutput") {
    const many = record(raw.MultiResult);
    const results = raw.Result ? [record(raw.Result)] : array(many.results);
    if (!results.length) return string(many.summary) ?? null;
    const one = (result: Record<string, any>) => {
      const outcome = [
        string(result.status),
        typeof result.exit_code === "number" ? `exit ${result.exit_code}` : "",
      ]
        .filter(Boolean)
        .join(", ");
      const head = [
        string(result.command) ?? string(result.task_id) ?? "Task",
        outcome,
      ]
        .filter(Boolean)
        .join(" · ");
      return typeof result.output === "string" && result.output.trim()
        ? `${head}\n${result.output.trimEnd()}`
        : head;
    };
    return [string(many.summary), ...results.map((r) => one(record(r)))]
      .filter(Boolean)
      .join("\n\n");
  }
  return null;
}
export class GrokNormalizer {
  promptIndex: number | null = null;
  private streams = new Map<
    string,
    { key: string; kind: "assistant" | "reasoning" }
  >();
  private sequence = 0;
  private tools = new Map<string, Record<string, any>>();
  private agents = new Map<
    string,
    { key: string; name: string; done: boolean; agentId: string }
  >();
  private commands = new Map<
    string,
    { key: string; sessionId: string; done: boolean }
  >();
  private seen = new Set<string>();
  private compactions = new Map<string, string>();
  constructor(
    readonly emit: TurnEmitter,
    readonly sessionId: string,
    private model: string,
    private capacity: number | null,
  ) {}
  seed(agents: KnownAgent[]) {
    for (const agent of agents) {
      if (agent.kind === "command") {
        if (agent.taskId)
          this.command(this.sessionId, {
            task_id: agent.taskId,
            command: agent.name,
            status: "running",
          });
        continue;
      }
      const id = agent.nativeThreadId ?? agent.taskId;
      if (!id) continue;
      const key = `${this.sessionId}:tool:${agent.toolUseIds.at(-1) ?? id}`;
      this.agents.set(id, {
        key,
        name: agent.name,
        done: false,
        agentId: agent.agentId,
      });
      this.emit.start(
        key,
        "tool",
        agent.name,
        "",
        {
          sessionId: this.sessionId,
          threadId: id,
          itemId: agent.toolUseIds.at(-1),
        },
        {
          activity: {
            kind: "agent",
            agentId: agent.agentId,
            agentStatus: "running",
            taskId: id,
            background: true,
          },
        },
      );
    }
  }
  liveAgents() {
    return [...this.agents.values()].filter((a) => !a.done).length;
  }
  agentIds() {
    return [...this.agents].filter(([, a]) => !a.done).map(([id]) => id);
  }
  ownsSession(id: string) {
    return id === this.sessionId || this.agents.has(id);
  }
  private detail(sessionId: string): ItemDetail {
    const a = this.agents.get(sessionId);
    return a
      ? {
          agent: { id: a.agentId, name: a.name, nativeThreadId: sessionId },
          parentItemId: this.emit.id(a.key),
        }
      : {};
  }
  private boundary(sessionId: string) {
    const old = this.streams.get(sessionId);
    if (old) this.emit.complete(old.key);
    this.streams.delete(sessionId);
  }
  update(params: any) {
    const sid = string(params.sessionId);
    if (!sid || !this.ownsSession(sid)) return;
    const u = record(params.update),
      meta = record(u._meta);
    if (record(params._meta).isReplay === true) return;
    const eventId =
      string(record(params._meta).eventId) ?? string(meta.eventId);
    if (eventId) {
      const id = `${sid}:${eventId}`;
      if (this.seen.has(id)) return;
      this.seen.add(id);
      if (this.seen.size > 10000)
        this.seen.delete(this.seen.values().next().value!);
    }
    if (sid === this.sessionId) {
      const index = number(meta.promptIndex);
      if (index !== null && Number.isSafeInteger(index))
        this.promptIndex = index;
      const used =
        u.sessionUpdate === "usage_update"
          ? number(u.used)
          : number(record(params._meta).totalTokens);
      if (used !== null) this.context(used, number(u.size));
    }
    const native: NativeReferences = {
      sessionId: sid,
      threadId: sid,
      ...(string(meta.messageId) ? { messageId: meta.messageId } : {}),
    };
    const detail = this.detail(sid);
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const content = record(u.content);
        if (typeof content.text !== "string") return;
        const kind =
          u.sessionUpdate === "agent_message_chunk" ? "assistant" : "reasoning";
        let stream = this.streams.get(sid);
        if (stream?.kind !== kind) {
          this.boundary(sid);
          stream = undefined;
        }
        if (!stream) {
          stream = { key: `${sid}:text:${++this.sequence}`, kind };
          this.streams.set(sid, stream);
          this.emit.start(
            stream.key,
            kind,
            kind === "assistant" ? "Grok" : "Reasoning",
            "",
            native,
            detail,
          );
        }
        this.emit.delta(stream.key, content.text);
        return;
      }
      case "tool_call":
      case "tool_call_update":
        this.boundary(sid);
        this.tool(sid, u, detail);
        return;
      case "plan":
        this.plan(sid, native, detail, array(u.entries));
        return;
      case "compaction":
      case "context_compaction": {
        this.boundary(sid);
        const key = `${sid}:compaction:${this.sequence++}`;
        this.emit.start(key, "tool", "Context compaction", "", native, {
          ...detail,
          activity: { kind: "compaction" },
        });
        this.emit.complete(key);
        return;
      }
    }
  }
  /**
   * The to-do list: one row a turn, as it stands after each write. It is the
   * turn's own (scope "turn"), so it ends with the turn, never interrupted.
   */
  private plan(
    sid: string,
    native: NativeReferences,
    detail: ItemDetail,
    entries: any[],
  ) {
    const key = `${sid}:plan`;
    this.emit.start(key, "tool", "Plan", "", native, {
      ...detail,
      activity: { kind: "plan", scope: "turn", planActionable: false },
    });
    this.emit.snapshot(
      key,
      part("plan", "plan", "json"),
      json(entries.map((e) => ({ step: e?.content, status: e?.status }))),
    );
  }
  /** The background command a call's row became, while it still runs. */
  private running(key: string) {
    for (const task of this.commands.values())
      if (task.key === key && !task.done) return task;
    return undefined;
  }
  context(used: number, capacity: number | null = this.capacity) {
    this.emit.observeContext({
      used,
      capacity: capacity && capacity > 0 ? capacity : this.capacity,
      effectiveLimit: null,
      autoCompactThreshold: null,
      autoCompactEnabled: null,
      categories: {},
      method: "grok-context-usage",
      model: this.model,
    });
  }
  private tool(sid: string, update: Record<string, any>, detail: ItemDetail) {
    const id = string(update.toolCallId);
    if (!id) return;
    const key = `${sid}:tool:${id}`;
    const previous = this.tools.get(key) ?? {};
    const u: Record<string, any> = {
      ...previous,
      ...update,
      _meta: { ...record(previous._meta), ...record(update._meta) },
    };
    // Retain only metadata/input, never repeated full output snapshots.
    const { content: _content, rawOutput: _output, ...retained } = u;
    this.tools.set(key, retained);
    const input = record(u.rawInput),
      meta = record(u._meta),
      raw = record(update.rawOutput);
    const tool = record(meta["x.ai/tool"]);
    const name =
      string(tool.name) ??
      string(meta.toolName) ??
      string(meta.name) ??
      string(u.toolName) ??
      toolNames[u.kind] ??
      string(u.title) ??
      "Tool";
    // The to-do list is one row a turn, the plan Grok reports after each write
    // (`plan`): the call that wrote it is not a second one. Its own record of
    // the list stands until that report comes. A write that failed stays, as
    // any tool's failure.
    if (name === "todo_write" && u.status !== "failed") {
      const written = record(raw.TodosUpdated);
      const state = Object.values(record(record(written.state).todos));
      const todos = state.length ? state : array(written.todos);
      if (todos.length)
        this.plan(sid, { sessionId: sid, threadId: sid }, detail, todos);
      return;
    }
    const search = backendSearch(input, raw);
    const activity: Activity = {
      ...toolActivity(name, input),
      nativeType: u.kind,
    };
    if (u.kind === "execute" || name === "run_terminal_command")
      activity.kind = "command";
    if (u.kind === "read" || /^list_dir(ectory)?$/.test(name))
      activity.kind = "file.read";
    if (["edit", "delete", "move"].includes(u.kind))
      activity.kind = "file.change";
    if (u.kind === "search") activity.kind = "search";
    if (u.kind === "fetch") activity.kind = "web";
    if (search) {
      // The web, not the workspace; what was searched is known with the result.
      activity.kind = "web";
      activity.tool = search.tool;
      if (search.queries.length) activity.queries = search.queries;
      if (search.urls.length) activity.urls = search.urls;
    }
    if (u.kind === "think") activity.kind = "tool";
    const spawn = /spawn_subagent|spawn_agent|^Agent$/.test(name);
    // The spawn invocation is a tool; an identified native child is an agent.
    // The separate spawned notification can arrive before the tool result.
    if (spawn) activity.kind = "tool";
    if (/todo|plan/i.test(name) && name !== "todo_write") {
      activity.kind = "plan";
      activity.planActionable = false;
    }
    if (
      tool.namespace === "mcp" ||
      /mcp/i.test(name) ||
      (name === "use_tool" &&
        typeof input.tool_name === "string" &&
        input.tool_name.includes("__")) ||
      meta.mcpServer ||
      record(meta.mcp).serverName
    ) {
      activity.kind = "mcp";
      activity.server =
        string(tool.server) ??
        string(meta.mcpServer) ??
        string(record(meta.mcp).serverName) ??
        (name === "use_tool"
          ? string(input.tool_name)?.split("__")[0]
          : undefined);
      if (name === "use_tool") activity.tool = string(input.tool_name) ?? name;
    }
    const locations = array(u.locations)
      .flatMap((l) =>
        string(l.path) ? [{ path: l.path, operation: u.kind }] : [],
      )
      .slice(0, 32);
    if (locations.length) activity.files = locations;
    this.emit.start(
      key,
      "tool",
      search?.title ?? string(u.title) ?? name,
      "",
      { sessionId: sid, threadId: sid, itemId: id },
      { ...detail, activity },
    );
    this.emit.update(key, { activity });
    if (search) {
      // Its own input says only that the backend searched: what it asked for.
      if (search.input !== undefined)
        this.emit.snapshot(
          key,
          part("input", "input", "json"),
          json(search.input),
        );
    } else if (u.rawInput !== undefined)
      this.emit.snapshot(key, part("input", "input", "json"), json(u.rawInput));
    if (search?.read) {
      if (search.body)
        this.emit.snapshot(key, part("body", "output"), search.body);
    } else if (update.content !== undefined) {
      const texts: string[] = [];
      const diffs: string[] = [];
      // ACP wraps each block in {type:"content"}: its images show on the activity.
      const images = array(update.content)
        .filter((block) => block.type === "content" && imageOf(block.content))
        .map((block) => block.content);
      const kept =
        images.length &&
        keepResultImages(
          this.emit,
          key,
          images,
          activity.kind === "file.read" ? "read" : "created",
        ) !== null;
      for (const block of array(update.content)) {
        if (kept && block.type === "content" && imageOf(block.content))
          continue;
        if (block.type === "content" && typeof block.content?.text === "string")
          texts.push(block.content.text);
        else if (block.type === "diff")
          diffs.push(
            [
              `--- ${block.path}`,
              `+++ ${block.path}`,
              // A file that was not there has no lines to take away.
              ...(typeof block.oldText === "string" && block.oldText
                ? block.oldText.split("\n").map((l: string) => `-${l}`)
                : []),
              ...String(block.newText ?? "")
                .split("\n")
                .map((l) => `+${l}`),
            ].join("\n"),
          );
        else if (block.type === "terminal")
          texts.push(`Terminal: ${block.terminalId}`);
        else texts.push(json(block));
      }
      // A grep's content is its count alone; the matches are in its record.
      if (raw.type === "GrepSearch") texts.push(...grepMatches(raw));
      // Before a command runs, Grok sends its description where its output
      // will be: that is no output of the command's.
      const described =
        activity.kind === "command" &&
        update.rawOutput === undefined &&
        texts.length === 1 &&
        texts[0] === input.description;
      if (!described && (!kept || texts.length))
        this.emit.snapshot(key, part("body", "output"), texts.join("\n\n"));
      if (diffs.length)
        this.emit.snapshot(
          key,
          part("diff", "diff", "diff"),
          diffs.join("\n\n"),
        );
    } else if (update.rawOutput !== undefined) {
      const result = mcpResult(update.rawOutput),
        plain = result === null ? plainOutput(raw) : null;
      if (result !== null) this.mcpOutput(key, result, activity);
      else if (plain !== null)
        this.emit.snapshot(key, part("body", "output"), plain);
      else
        this.emit.snapshot(
          key,
          part(
            "body",
            "output",
            typeof update.rawOutput === "string" ? "text" : "json",
          ),
          typeof update.rawOutput === "string"
            ? update.rawOutput
            : json(update.rawOutput),
        );
    }
    // A picture Grok made or edited is a file of its session, named in the
    // result alone: it shows on the activity, as a tool's image does.
    if (
      (raw.type === "ImageGen" || raw.type === "ImageEdit") &&
      typeof raw.path === "string" &&
      isAbsolute(raw.path)
    ) {
      const path: string = raw.path;
      this.emit.media(
        key,
        [{ block: `path:${path}`, keep: (sink) => sink.file(path) }],
        "generated",
      );
    }
    const childId = grokChildId(update);
    if (spawn && childId) {
      const old = this.agents.get(childId);
      this.agents.set(childId, {
        key: old?.key ?? key,
        name:
          old?.name ??
          string(input.description) ??
          string(input.name) ??
          "Grok agent",
        done: old?.done ?? false,
        agentId: old?.agentId ?? this.emit.id(key),
      });
      if (!old || old.key === key)
        this.emit.update(key, {
          activity: {
            ...activity,
            kind: "agent",
            taskId: childId,
            agentId: old?.agentId ?? this.emit.id(key),
            agentStatus: old?.done ? "completed" : "running",
            background: true,
          },
          native: { threadId: childId },
        });
    }
    // A command sent to the background: its call returns at once ("started",
    // or "still running… moved to the background"), the command goes on. Its
    // row is the task's from here: its output comes later and its end is the
    // task's (`command`), not the call's.
    if (raw.type === "BackgroundTaskStarted" && string(raw.task_id))
      this.command(sid, {
        task_id: raw.task_id,
        tool_call_id: id,
        command: string(raw.command) ?? string(input.command),
        description: string(input.description),
        status: "running",
      });
    // The update that ends a call says so itself; one that comes after (a
    // background command's output) only carries the status kept from before.
    if (
      (update.status !== "completed" && update.status !== "failed") ||
      raw.type === "BackgroundTaskStarted" ||
      this.running(key)
    )
      return;
    // How a command ended is in its record alone: Grok calls a command that
    // exited with an error "completed".
    let failed = update.status === "failed";
    if (raw.type === "Bash") {
      const exit = typeof raw.exit_code === "number" ? raw.exit_code : null;
      this.emit.update(key, {
        activity: {
          ...activity,
          ...(exit !== null ? { exitCode: exit } : {}),
          ...(string(raw.current_dir) ? { cwd: raw.current_dir } : {}),
        },
      });
      failed ||= (exit !== null && exit !== 0) || !!raw.signal;
    }
    this.emit.complete(key, failed);
  }
  /**
   * What an MCP tool returned, as the tool said it: Grok hands the result's
   * blocks joined by line, a small image among them as a data URL on a line of
   * its own. The images show on the activity and their bytes stay out of the
   * output. A larger image Grok withholds ("provided separately", and never
   * sent): one Cadrega's own canvas rendered is read from where it was saved.
   */
  private mcpOutput(key: string, text: string, activity: Activity) {
    const blocks: any[] = [];
    let images = 0;
    for (const line of text.split("\n")) {
      const image = dataURL(line);
      const last = blocks.at(-1);
      if (image) {
        images++;
        blocks.push({ type: "image", data: image.data, mimeType: image.type });
      } else if (last?.type === "text") last.text += `\n${line}`;
      else blocks.push({ type: "text", text: line });
    }
    let body = images ? keepResultImages(this.emit, key, blocks) : text;
    // Not kept (no store for them here): the output still goes without their bytes.
    body ??= blocks
      .map((b) => (b.type === "text" ? b.text : "[image]"))
      .join("\n");
    const lines = body.split("\n");
    if (activity.server === "cadrega_canvas" && lines.includes(WITHHELD)) {
      let path: unknown;
      try {
        path = JSON.parse(lines.find((l) => l.startsWith("{")) ?? "").screenshotPath;
      } catch {
        // No report to read a path from.
      }
      if (typeof path === "string" && isAbsolute(path)) {
        const file = path;
        const kept = this.emit.media(
          key,
          [{ block: `path:${file}`, keep: (sink) => sink.file(file) }],
          "created",
        );
        if (kept) body = lines.filter((l) => l !== WITHHELD).join("\n");
      }
    }
    // Nothing but its images: they are the output.
    if (body || !images) this.emit.snapshot(key, part("body", "output"), body);
  }
  notification(params: any) {
    if (!this.ownsSession(params.sessionId)) return;
    const u = record(params.update);
    if (
      [
        "auto_compact_started",
        "auto_compact_completed",
        "auto_compact_failed",
      ].includes(u.sessionUpdate)
    ) {
      const sid = params.sessionId;
      const key =
        this.compactions.get(sid) ?? `${sid}:compaction:${++this.sequence}`;
      this.compactions.set(sid, key);
      this.boundary(sid);
      this.emit.start(
        key,
        "tool",
        "Context compaction",
        "",
        { sessionId: sid, threadId: sid },
        { ...this.detail(sid), activity: { kind: "compaction" } },
      );
      if (u.sessionUpdate !== "auto_compact_started") {
        const failed = u.sessionUpdate === "auto_compact_failed";
        const text = string(failed ? u.error : u.summary_preview);
        if (text)
          this.emit.snapshot(
            key,
            part("body", failed ? "error" : "summary"),
            text,
          );
        this.emit.complete(key, failed);
        this.compactions.delete(sid);
        if (
          !failed &&
          sid === this.sessionId &&
          number(u.tokens_after) !== null
        )
          this.context(u.tokens_after);
      }
      return;
    }
    if (u.sessionUpdate === "subagent_progress") {
      const agent = this.agents.get(u.subagent_id);
      if (agent && !agent.done)
        this.emit.update(agent.key, {
          activity: {
            kind: "agent",
            elapsedMs: number(u.duration_ms) ?? undefined,
          },
        });
      return;
    }
    if (u.sessionUpdate === "task_backgrounded") {
      this.command(params.sessionId, { ...u, status: "running" });
      return;
    }
    if (u.sessionUpdate === "task_completed") {
      this.command(params.sessionId, {
        ...record(u.task_snapshot),
        completed: true,
      });
      return;
    }
    if (u.sessionUpdate === "background_tasks") {
      for (const task of array(u.tasks)) this.command(params.sessionId, task);
      // A missing row is not evidence of success. Truncated lists say nothing
      // about membership outside the delivered page.
      if (!u.truncated)
        for (const [id, task] of this.commands) {
          if (
            !task.done &&
            task.sessionId === params.sessionId &&
            !array(u.tasks).some((t) => t.task_id === id)
          ) {
            task.done = true;
            this.emit.update(task.key, {
              activity: {
                ...this.emit.items.get(task.key)?.detail.activity!,
                kind: "command",
                agentStatus: "unobserved",
                resolution: "provider",
              },
            });
            this.emit.complete(task.key, "interrupted");
          }
        }
      return;
    }
    if (
      u.sessionUpdate === "subagent_spawned" &&
      !this.agents.has(u.subagent_id)
    ) {
      const id = string(u.subagent_id);
      if (!id) return;
      const key = `agent:${id}`;
      const name = string(u.description) ?? "Grok agent";
      this.agents.set(id, {
        key,
        name,
        done: false,
        agentId: this.emit.id(key),
      });
      this.emit.start(
        key,
        "tool",
        name,
        "",
        { sessionId: params.sessionId, threadId: id },
        {
          ...this.detail(params.sessionId),
          activity: {
            kind: "agent",
            agentId: this.emit.id(key),
            taskId: id,
            agentStatus: "running",
            background: true,
          },
        },
      );
      return;
    }
    if (u.sessionUpdate !== "subagent_finished") return;
    const id =
      string(u.subagent_id) ??
      string(u.subagentId) ??
      string(u.child_session_id) ??
      string(u.childSessionId);
    const agent = id ? this.agents.get(id) : undefined;
    if (!id || !agent || agent.done) return;
    agent.done = true;
    const last = this.streams.get(id);
    const output = string(u.output) ?? string(u.summary) ?? string(u.result);
    if (output) {
      const key = last?.kind === "assistant" ? last.key : `${id}:final`;
      this.emit.start(
        key,
        "assistant",
        agent.name,
        "",
        { sessionId: id, threadId: id },
        { ...this.detail(id), responsePhase: "final" },
      );
      this.emit.final(key, output);
      this.emit.update(key, { responsePhase: "final" });
      this.emit.complete(key);
    }
    this.boundary(id);
    const stopped = /cancelled|canceled/.test(u.status ?? "");
    const failed = /failed|error/.test(u.status ?? "");
    this.emit.update(agent.key, {
      activity: {
        ...this.emit.items.get(agent.key)?.detail.activity!,
        kind: "agent",
        agentStatus: stopped ? "stopped" : failed ? "failed" : "completed",
        resolution: "provider",
      },
    });
    this.emit.complete(agent.key, stopped ? "interrupted" : failed);
  }
  private command(sid: string, task: Record<string, any>) {
    const id = string(task.task_id);
    if (!id) return;
    let entry = this.commands.get(id);
    if (entry?.done) {
      if (typeof task.output === "string" && task.output)
        this.emit.snapshot(entry.key, part("body", "output"), task.output);
      return;
    }
    if (!entry) {
      entry = {
        key: task.tool_call_id
          ? `${sid}:tool:${task.tool_call_id}`
          : `${sid}:background:${id}`,
        sessionId: sid,
        done: false,
      };
      this.commands.set(id, entry);
    }
    const failed =
      task.status === "failed" ||
      (typeof task.exit_code === "number" && task.exit_code !== 0) ||
      !!task.signal;
    const done =
      task.completed === true || ["completed", "failed"].includes(task.status);
    const activity: Activity = {
      ...this.emit.items.get(entry.key)?.detail.activity,
      kind: "command",
      taskId: id,
      command: string(task.display_command) ?? string(task.command),
      cwd: string(task.cwd),
      background: true,
      ...(typeof task.exit_code === "number"
        ? { exitCode: task.exit_code }
        : {}),
      agentStatus: task.explicitly_killed
        ? "stopped"
        : failed
          ? "failed"
          : done
            ? "completed"
            : "running",
      resolution: done ? "provider" : "session",
    };
    this.emit.start(
      entry.key,
      "tool",
      string(task.description) ?? activity.command ?? "Background command",
      "",
      { sessionId: sid, threadId: sid, itemId: task.tool_call_id ?? id },
      { ...this.detail(sid), activity },
    );
    if (!entry.done) this.emit.update(entry.key, { activity });
    if (typeof task.output === "string" && task.output)
      this.emit.snapshot(entry.key, part("body", "output"), task.output);
    if (done) {
      entry.done = true;
      this.emit.complete(
        entry.key,
        task.explicitly_killed ? "interrupted" : failed,
      );
    }
  }
  finish() {
    const last = this.streams.get(this.sessionId);
    if (last?.kind === "assistant")
      this.emit.update(last.key, { responsePhase: "final" });
    for (const sid of this.streams.keys()) this.boundary(sid);
  }
}
