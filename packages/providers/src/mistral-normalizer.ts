// Mistral Vibe's ACP session updates as Cadrega's activity (vibe-acp 3.2.x, vibe/acp/session_updates.py).
import type { Activity, NativeReferences } from "@cadrega/contracts";
import { json, part, toolActivity } from "./activity";
import { imageOf, keepResultImages } from "./media";
import { array, number, record, string } from "./mistral-protocol";
import type { MistralSubagents } from "./mistral-subagents";
import type { KnownAgent, TurnEmitter } from "./types";

/** Vibe names a tool of an MCP server `mcp_<server>.<tool>` (`_meta.tool_name`): its server and its own name. */
export function mistralMcpTool(name: string | undefined): { server: string; tool: string } | undefined {
  const match = name ? /^mcp_([^.]+)\.(.+)$/.exec(name) : null;
  return match ? { server: match[1]!, tool: match[2]! } : undefined;
}

/** The agent a spawn names: Vibe's display says «Starting ciao-1» while it starts it, «Started ciao-1» after (vibe-acp 3.2.4). */
export function mistralAgentName(title: string | undefined): string | undefined {
  const name = title ? /^(?:Starting|Started)\s+(.+?)\s*$/.exec(title)?.[1] : undefined;
  return name && name.length <= 200 ? name : undefined;
}
/** The agent a message goes to: the last step of its path in the session's tree (`/root/ciao-1`). */
export function mistralAgentPath(path: unknown): string | undefined {
  const name = typeof path === "string" ? path.split("/").filter(Boolean).at(-1) : undefined;
  return name && name.length <= 200 ? name : undefined;
}
/** Vibe's message to an agent it already runs: a new turn of that agent. */
const MESSAGE = "agents.send_message";
/** Vibe's builtins by name, when their effect is the generic one (`effect_kind` "tool", as `run_typescript` calls them). */
const BUILTIN_KINDS: Record<string, Activity["kind"]> = {
  bash: "command",
  read_file: "file.read",
  write_file: "file.change",
  edit: "file.change",
};

/**
 * A tool of Vibe as Cadrega's activity: by its effect kind (`_meta.effect_kind`), by ACP's kind
 * without one, and a builtin by its name when its effect is the generic "tool".
 */
export function mistralToolActivity(name: string, effect: string | undefined, kind: string | undefined, input: Record<string, any>): Activity {
  const activity: Activity = { ...toolActivity(name, input), nativeType: effect ?? kind ?? "other" };
  switch (effect ?? `acp:${kind}`) {
    case "shell":
    case "process":
    case "acp:execute":
      activity.kind = "command";
      break;
    case "file_read":
    case "acp:read":
      activity.kind = "file.read";
      break;
    case "file_edit":
    case "file_write":
    case "acp:edit":
      activity.kind = "file.change";
      break;
    case "file_search":
    case "acp:search":
      activity.kind = "search";
      break;
    case "web_search":
    case "web_fetch":
    case "acp:fetch":
      activity.kind = "web";
      break;
    case "todo":
      activity.kind = "plan";
      activity.planActionable = false;
      break;
    default:
      activity.kind = (effect === "tool" || effect === undefined) && BUILTIN_KINDS[name] ? BUILTIN_KINDS[name]! : "tool";
  }
  return activity;
}

/** Vibe's tool discovery before it calls an MCP tool: shown compact, its result (tool schemas) left out. */
const DISCOVERY = "search_tool_functions";
/** The fixed titles of Vibe's `/compact` (vibe/acp/utils.py `compact_*_update`). */
const COMPACTING = /^(?:Compacting conversation history|Compacted conversation history|Compaction failed)\b/;
/** Text Vibe repeats beside an output it already streamed (a result's display) is not added twice. */
const REPEATED = 24;

/** Tokens Vibe counted: the turn's (`PromptResponse.usage`) and the session's (`usage_update`). */
export interface MistralBilling {
  turn?: { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number; totalTokens?: number };
  session?: { promptTokens?: number; completionTokens?: number; cachedTokens?: number; totalTokens?: number; steps?: number };
  cost?: { amount: number; currency: string };
}
const counts = <K extends string>(source: Record<string, any>, keys: readonly K[]) => {
  const out: Partial<Record<K, number>> = {};
  for (const key of keys) {
    const value = number(source[key]);
    if (value !== null) out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
};

interface ToolState {
  key: string;
  /** The call as Vibe described it (title, kind, rawInput, locations, _meta), never its output. */
  call: Record<string, any>;
  /** What the call streamed: Vibe sends only what is new in each update. */
  text: string;
  last?: string;
  done: boolean;
  /** When Cadrega first saw the call. */
  at: number;
  /** A message's agent, named once: its identity, its child session when known. */
  who?: { name: string; agentId: string; child?: string; taskType?: string };
  /** The agent's turn is followed (mistral-subagents.ts); its prompt was shown. */
  activated?: boolean;
  prompted?: boolean;
}
/** A field Vibe sent, null meaning «unchanged». */
const sent = (value: unknown) => value !== undefined && value !== null;

/** A unified diff of one ACP `diff` block; a file that was not there has no lines to take away. */
export function mistralDiff(block: Record<string, any>): string {
  const path = string(block.path) ?? "file";
  return [
    `--- ${path}`,
    `+++ ${path}`,
    ...(typeof block.oldText === "string" && block.oldText ? block.oldText.split("\n").map((line: string) => `-${line}`) : []),
    ...String(block.newText ?? "")
      .split("\n")
      .map((line) => `+${line}`),
  ].join("\n");
}

/** A finished call's own output, as Vibe recorded it (`rawOutput`): a command's transcript, an agent's answer, a text. */
function recorded(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw || undefined;
  const r = record(raw);
  if (typeof r.output === "string" && r.output) return r.output;
  if (typeof r.stdout === "string" || typeof r.stderr === "string") {
    const out = typeof r.stdout === "string" ? r.stdout : "",
      err = typeof r.stderr === "string" ? r.stderr : "";
    return out && err && !out.endsWith("\n") ? `${out}\n${err}` : out + err || undefined;
  }
  for (const key of ["response", "text", "content", "message"]) if (typeof r[key] === "string" && r[key]) return r[key];
  return undefined;
}
/** Why a call failed, when its record says it (`{message}` of its error). */
const failureText = (raw: unknown) => (typeof raw === "string" ? raw : string(record(raw).message) ?? string(record(record(raw).error).message));

export class MistralNormalizer {
  /** The last assistant message of the session in this turn (`assistant-<uuid>`): the turn's checkpoint. */
  lastAssistantId?: string;
  billing: MistralBilling = {};
  private stream?: { key: string; kind: "assistant" | "reasoning"; messageId?: string };
  /** The assistant message no call has followed yet: the turn's answer, when the turn ends there. */
  private answer?: string;
  private sequence = 0;
  private tools = new Map<string, ToolState>();
  private context?: { used: number; size: number | null };
  /** Agents the session ran in earlier turns (the core's executions): a message to one is that agent again. */
  private known: KnownAgent[] = [];
  /** Agents this turn spawned, by name. */
  private spawned = new Map<string, { agentId: string; child: string; taskType?: string }>();
  constructor(
    readonly emit: TurnEmitter,
    readonly sessionId: string,
    private model: string,
    /** Follows the child sessions of the subagents this turn activates; none: their rows only. */
    readonly subagents?: MistralSubagents,
  ) {}
  seed(agents: KnownAgent[]) {
    this.known = agents.filter((agent) => agent.kind !== "command");
  }
  ownsSession(id: unknown) {
    return id === this.sessionId;
  }
  /** The agent a message names: one this turn spawned, else the one the registry or the core knows by that name. */
  private identify(key: string, name: string): NonNullable<ToolState["who"]> {
    const here = this.spawned.get(name);
    if (here) return { name, ...here };
    const child = this.subagents?.registry.get(name);
    const known =
      (child ? this.known.find((agent) => agent.taskId === child) : undefined) ??
      this.known.find((agent) => (mistralAgentName(agent.name) ?? agent.name) === name && (!child || !agent.taskId || agent.taskId === child));
    const session = child ?? known?.taskId;
    return { name, agentId: known?.agentId ?? this.emit.id(key), ...(session ? { child: session } : {}) };
  }
  setModel(model: string) {
    this.model = model;
  }
  /** The call a permission request names (Vibe sends only its id for the session's own calls). */
  call(toolCallId: string | undefined): Record<string, any> | undefined {
    return toolCallId ? this.tools.get(this.key(toolCallId))?.call : undefined;
  }
  private key(toolCallId: string) {
    return `${this.sessionId}:tool:${toolCallId}`;
  }
  private native(extra: NativeReferences = {}): NativeReferences {
    return { sessionId: this.sessionId, threadId: this.sessionId, ...extra };
  }
  private boundary() {
    if (this.stream) this.emit.complete(this.stream.key);
    this.stream = undefined;
  }
  update(params: any) {
    if (!this.ownsSession(params?.sessionId) || record(params._meta).isReplay === true) return;
    const u = record(params.update);
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
        this.text("assistant", u);
        return;
      case "agent_thought_chunk":
        this.text("reasoning", u);
        return;
      case "tool_call":
      case "tool_call_update":
        this.boundary();
        this.tool(u);
        return;
      case "plan":
        this.plan(array(u.entries));
        return;
      case "usage_update":
        this.usage(u);
        return;
    }
  }
  private text(kind: "assistant" | "reasoning", u: Record<string, any>) {
    const content = record(u.content);
    if (content.type !== "text" || typeof content.text !== "string") return;
    const messageId = string(u.messageId);
    if (kind === "assistant" && messageId) this.lastAssistantId = messageId;
    if (this.stream && (this.stream.kind !== kind || (messageId && this.stream.messageId && messageId !== this.stream.messageId))) this.boundary();
    if (!this.stream) {
      this.stream = { key: `${this.sessionId}:text:${++this.sequence}`, kind, ...(messageId ? { messageId } : {}) };
      this.emit.start(this.stream.key, kind, kind === "assistant" ? "Mistral Vibe" : "Reasoning", "", this.native(messageId ? { messageId } : {}));
      if (kind === "assistant") this.answer = this.stream.key;
    }
    this.emit.delta(this.stream.key, content.text);
  }
  /** Vibe's to-do list: one row a turn, as it stands after each write (scope "turn": it ends with the turn). */
  private plan(entries: any[]) {
    const key = `${this.sessionId}:plan`;
    this.emit.start(key, "tool", "Plan", "", this.native(), { activity: { kind: "plan", scope: "turn", planActionable: false } });
    this.emit.snapshot(key, part("plan", "plan", "json"), json(entries.map((e) => ({ step: e?.content, status: e?.status }))));
  }
  private usage(u: Record<string, any>) {
    const meta = record(u._meta);
    const session = counts(meta, ["promptTokens", "completionTokens", "cachedTokens", "totalTokens", "steps"] as const);
    if (session) this.billing.session = session;
    const cost = record(u.cost);
    if (number(cost.amount) !== null && string(cost.currency)) this.billing.cost = { amount: cost.amount, currency: cost.currency };
    const used = number(u.used);
    if (used === null) return;
    const size = number(u.size);
    this.context = { used, size: size && size > 0 ? size : null };
    this.observe();
  }
  /** The last context Vibe reported, again (a context read of the core). */
  observe() {
    if (!this.context) return;
    this.emit.observeContext({
      used: this.context.used,
      // Vibe's `size` is the window it compacts at (400 000 of Large 4's 1M): the context it works with.
      capacity: this.context.size,
      effectiveLimit: null,
      autoCompactThreshold: null,
      autoCompactEnabled: null,
      categories: {},
      method: "mistral-context-usage",
      model: this.model,
    });
  }
  /** `PromptResponse.usage`: what this turn used. */
  prompt(usage: unknown) {
    const turn = counts(record(usage), ["inputTokens", "outputTokens", "cachedReadTokens", "totalTokens"] as const);
    if (turn) this.billing.turn = turn;
  }
  private activity(state: ToolState): { activity: Activity; title: string; compact: boolean; hidden: boolean; agent: boolean; message?: boolean } {
    const call = state.call,
      meta = record(call._meta),
      input = record(call.rawInput);
    const effect = string(meta.effect_kind);
    const name = string(meta.tool_name) ?? string(call.title) ?? "Tool";
    const title = string(call.title) ?? name;
    const checkpoint = string(meta.checkpoint_kind);
    const mcp = mistralMcpTool(string(meta.tool_name));
    if (checkpoint === "compaction" || (!effect && COMPACTING.test(title)))
      return { activity: { kind: "compaction", nativeType: "compaction" }, title: "Context compaction", compact: false, hidden: false, agent: false };
    if (checkpoint)
      return { activity: { kind: "tool", tool: checkpoint, nativeType: `checkpoint:${checkpoint}` }, title, compact: false, hidden: false, agent: false };
    if (mcp)
      return { activity: { kind: "mcp", server: mcp.server, tool: mcp.tool, nativeType: string(call.kind) ?? "other" }, title, compact: false, hidden: false, agent: false };
    // A message to an agent Vibe runs (`agents.send_message`, its path in `rawInput`): that agent's next
    // turn, a new activation of the same agent (as Claude's SendMessage is).
    const target = name === MESSAGE ? mistralAgentPath(input.agent_path) : undefined;
    if (target) {
      const who = (state.who ??= this.identify(state.key, target));
      return {
        activity: {
          kind: "agent",
          tool: name,
          nativeType: "subagent",
          agentId: who.agentId,
          ...(who.child ? { taskId: who.child } : {}),
          ...(who.taskType ? { taskType: who.taskType } : {}),
        },
        title: who.name,
        compact: false,
        hidden: false,
        agent: true,
        message: true,
      };
    }
    if (effect === "subagent" || (call.kind === "think" && !effect)) {
      const agent = string(meta.agent) ?? string(input.agent);
      return {
        activity: {
          kind: "agent",
          tool: name,
          nativeType: "subagent",
          agentId: this.emit.id(state.key),
          ...(string(meta.child_session_id) ? { taskId: meta.child_session_id } : {}),
          ...(agent ? { taskType: agent } : {}),
        },
        // The agent's own name (`ciao-1`), not Vibe's «Starting ciao-1»: its task is the activation's prompt.
        title: mistralAgentName(string(call.title)) ?? string(call.title) ?? string(meta.task) ?? string(input.task) ?? "Mistral Vibe agent",
        compact: false,
        hidden: false,
        agent: true,
      };
    }
    const activity = mistralToolActivity(name, effect, string(call.kind), input);
    if (typeof meta.query === "string" && meta.query) activity.queries = [meta.query.slice(0, 2048)];
    const files: NonNullable<Activity["files"]> = [];
    const urls: string[] = [];
    for (const location of array(call.locations)) {
      const path = string(location?.path);
      if (!path) continue;
      if (record(location._meta).type === "url" || /^https?:\/\//.test(path)) urls.push(path.slice(0, 2048));
      else files.push({ path: path.slice(0, 2048), operation: effect ?? string(call.kind) ?? "other" });
    }
    if (files.length) activity.files = files.slice(0, 32);
    if (urls.length) activity.urls = [...new Set([...(activity.urls ?? []), ...urls])].slice(0, 32);
    // The to-do list's own call: the turn's plan row (`plan`) shows it.
    return { activity, title, compact: name === DISCOVERY, hidden: effect === "todo", agent: false };
  }
  private tool(u: Record<string, any>) {
    const id = string(u.toolCallId);
    if (!id) return;
    const key = this.key(id);
    let state = this.tools.get(key);
    const fresh = !state;
    if (!state) {
      if (this.tools.size >= 10_000) return;
      state = { key, call: {}, text: "", done: false, at: Date.now() };
      this.tools.set(key, state);
    }
    const { content: _content, rawOutput: _output, ...call } = u;
    for (const [field, value] of Object.entries(call)) if (sent(value) && field !== "_meta") state.call[field] = value;
    state.call._meta = { ...record(state.call._meta), ...record(u._meta) };
    if (state.done) return;
    const status = string(u.status);
    const terminal = status === "completed" || status === "failed";
    const failed = status === "failed";
    const { activity, title, compact, hidden, agent, message } = this.activity(state);
    if (hidden && !failed) {
      if (terminal) state.done = true;
      return;
    }
    // A call after an assistant message makes that message commentary, not the turn's answer.
    if (fresh) this.answer = undefined;
    const input = record(state.call.rawInput),
      said = record(state.call._meta);
    if (message) {
      // The message starts the agent's next turn in the background of the process; its turn is
      // read from the child's session (mistral-subagents.ts). A message Vibe refused starts none.
      Object.assign(activity, failed ? { agentStatus: "failed", resolution: "provider" } : { agentStatus: "running", background: true });
      if (failed) this.subagents?.drop(key);
      else if (!state.activated && state.who) {
        state.activated = true;
        this.subagents?.activate({ key, agentId: state.who.agentId, name: state.who.name, child: state.who.child, kind: "message", prompt: string(input.message), at: state.at });
      }
    } else if (agent) {
      // A subagent's call ends in one of two ways. One that ran the subagent itself records its
      // answer (`_meta.response`, `turn_count`): the agent's end. Vibe's `agents.spawn` (3.2.x)
      // returns as soon as the subagent is started, naming its session and no answer: the subagent
      // works on in the background of the process and nothing more of it comes over ACP (its result
      // reaches the model as a runtime notification). That one is only the start: the row stays
      // running, its turn read from the child's session (mistral-subagents.ts), and a turn still
      // running when this one ends says its outcome was not observed (types.ts `seal`).
      const answered = typeof said.response === "string" || number(said.turn_count) !== null;
      const child = string(said.child_session_id);
      const started = terminal && !failed && !answered && !!child;
      Object.assign(
        activity,
        started
          ? { agentStatus: "running", background: true }
          : { agentStatus: terminal ? (failed ? "failed" : "completed") : "running", ...(terminal ? { resolution: "provider" } : {}) },
      );
      if (started && !state.activated) {
        state.activated = true;
        const agentId = activity.agentId ?? this.emit.id(key);
        this.spawned.set(title, { agentId, child: child!, ...(activity.taskType ? { taskType: activity.taskType } : {}) });
        this.subagents?.activate({ key, agentId, name: title, child, kind: "spawn", prompt: string(input.task) ?? string(said.task), at: state.at });
      }
    }
    // The turn's end read from the child's session stays, whatever the call says after it.
    const read = agent ? this.subagents?.outcome(key) : undefined;
    if (read) Object.assign(activity, { agentStatus: read, resolution: "provider" });
    this.emit.start(key, "tool", title, "", this.native({ itemId: id }), { activity });
    if (sent(u.rawInput)) this.emit.snapshot(key, part("input", "input", "json"), json(u.rawInput));
    // What the agent was asked, as its activation's opening message (the Subagenti tab's prompt).
    const prompt = agent ? (message ? string(input.message) : (string(input.task) ?? string(said.task))) : undefined;
    if (prompt && !state.prompted) {
      state.prompted = true;
      this.emit.snapshot(key, part("prompt", "input"), prompt);
    }
    // What this update carries: diffs replace the diff shown, text adds to the output.
    const diffs: string[] = [];
    const texts: string[] = [];
    const images: unknown[] = [];
    for (const block of array(u.content)) {
      if (block?.type === "diff") diffs.push(mistralDiff(block));
      else if (block?.type === "content") {
        const inner = record(block.content);
        if (inner.type === "text" && typeof inner.text === "string") texts.push(inner.text);
        else if (imageOf(inner)) images.push(inner);
        else if (inner.type === "resource_link" && string(inner.uri)) texts.push(inner.uri);
        else texts.push(json(inner));
      } else if (block?.type === "terminal") texts.push(`Terminal: ${string(block.terminalId) ?? ""}`);
    }
    if (diffs.length) this.emit.snapshot(key, part("diff", "diff", "diff"), diffs.join("\n\n"));
    for (const [index, piece] of texts.entries()) {
      if (!piece) continue;
      // A result's display beside an output it repeats; a call's description sent again.
      if (piece.length >= REPEATED && (piece === state.last || (terminal && state.text.endsWith(piece)))) continue;
      state.text += terminal && index > 0 && state.text && !state.text.endsWith("\n") ? `\n${piece}` : piece;
      state.last = piece;
    }
    if (images.length) keepResultImages(this.emit, key, images);
    let body = state.text;
    if (terminal) {
      const raw = u.rawOutput;
      const meta = record(state.call._meta);
      const content = array(record(raw).content);
      if (content.some((block) => imageOf(block) || block?.type === "text")) {
        // An MCP result: its images show on the activity, its text is the output.
        const rest = keepResultImages(this.emit, key, content);
        body = rest ?? content.map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : json(block))).join("\n");
      } else if (agent) body = string(meta.response) ?? recorded(raw) ?? body;
      else if (activity.kind === "command") body = recorded(raw) ?? body;
      else if (!body && sent(raw)) body = recorded(raw) ?? json(raw);
      const reason = failed ? failureText(raw) : undefined;
      if (reason && !body.includes(reason)) body = body ? `${body}\n${reason}` : reason;
    }
    if (body && (!compact || failed)) this.emit.snapshot(key, part("body", "output"), body);
    if (!terminal) return;
    state.done = true;
    this.emit.complete(key, failed);
  }
  /** The turn ended: its last assistant message, when no call followed it, is the answer. */
  finish() {
    this.boundary();
    if (this.answer) this.emit.update(this.answer, { responsePhase: "final" });
  }
}
