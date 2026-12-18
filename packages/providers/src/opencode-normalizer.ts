import { patchStats, toolsGateActivity, TURN_SERVER, type Activity, type ItemDetail, type NativeReferences } from "@cadrega/contracts";
import { TurnEmitter } from "./types";
import { json, part, toolActivity } from "./activity";
import { dataURL, keepResultImages } from "./media";
import type { OpenCodeEvent } from "./opencode-client";
import { OPENCODE_GATE_CALL, opencodeAborted, splitOpencodeTool } from "./opencode-protocol";
import { ORCHESTRA_SERVER } from "./orchestra-tools";
import { COMPUTERS_SERVER } from "./computers-tools";
import { ANTIGRAVITY_GATE, antigravityGateCall } from "./antigravity-mcp-gate";

/**
 * OpenCode 1.x events of one Cadrega turn → the TurnEmitter. One root session and the child sessions
 * its `task` tool opens (same `/event` stream, told apart by `sessionID`). Parts are keyed by their
 * ids, so a snapshot after its deltas (or a replay after a reconnection) only adds what is new.
 */

const record = (value: unknown): Record<string, any> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const MAX_EARLY_BYTES = 4_000_000;
const MAX_HELD = 4000;
/** Built-in tools whose rows Cadrega draws from another source (the plan, the question card). */
const HIDDEN = new Set(["todowrite", "todoread", "question", "invalid"]);
/** Cadrega's MCP servers, as every provider sees them (opencode-protocol.ts `opencodeMcpServers`). */
const CADREGA_SERVERS = [
  "cadrega_browser", "cadrega_canvas", "cadrega_bots", "cadrega_pull_requests", "cadrega_import", "cadrega_devices",
  ORCHESTRA_SERVER, COMPUTERS_SERVER, TURN_SERVER, ANTIGRAVITY_GATE,
];
const BUILTIN = new Set([
  "bash", "read", "write", "edit", "multiedit", "apply_patch", "patch", "glob", "grep", "list", "ls",
  "webfetch", "websearch", "codesearch", "task", "todowrite", "todoread", "question", "skill", "lsp", "batch", "invalid",
]);

/**
 * The call a `cadrega_tools_call` makes: its input once whole, else (while it is written) its server
 * and tool as far as the raw text says them, and `written`, the arguments' text so far, which only
 * grows (a page is drawn as it is written).
 */
function gateCallOf(input: Record<string, any>, raw?: string): { server: string; tool: string; arguments?: unknown; written?: string } | undefined {
  const whole = antigravityGateCall(OPENCODE_GATE_CALL, input, OPENCODE_GATE_CALL);
  if (whole) {
    let args = whole.arguments;
    if (typeof args === "string")
      try {
        args = JSON.parse(args);
      } catch {
        /* shown as it was sent */
      }
    if (!raw) return { ...whole, arguments: args };
  }
  if (!raw) return undefined;
  const field = (name: string) => new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)+)"`).exec(raw)?.[1];
  const server = whole?.server ?? field("server"), tool = whole?.tool ?? field("tool");
  if (!server || !tool) return undefined;
  const at = /"arguments"\s*:\s*/.exec(raw);
  let written = at ? raw.slice(at.index + at[0].length) : undefined;
  if (written !== undefined)
    try {
      JSON.parse(raw);
      // The call's own closing brace is not the arguments'.
      written = written.replace(/\}\s*$/, "");
    } catch {
      /* still being written */
    }
  return { server, tool, ...(whole ? { arguments: whole.arguments } : {}), ...(written !== undefined ? { written } : {}) };
}

interface MessageState {
  id: string;
  sessionID: string;
  role: "user" | "assistant";
  parentID?: string;
  /** OpenCode's own compaction message: its request or its summary, never the conversation's. */
  internal?: boolean;
  completed?: number;
  finish?: string;
  error?: unknown;
  model?: string;
}
interface PartState {
  key: string;
  kind: "assistant" | "reasoning";
  sessionID: string;
  messageID: string;
  started: boolean;
}
interface TaskState {
  key: string;
  sessionID: string;
  callID: string;
  description: string;
  subagent?: string;
  childId?: string;
  done: boolean;
}
interface ChildState {
  id: string;
  parentID: string;
  title: string;
  task?: string;
}

export interface OpenCodeNormalizerOptions {
  rootId: string;
  model?: string;
  /** The model's context window and input limit, when the catalog said. */
  capacity?: number | null;
  effectiveLimit?: number | null;
  /** MCP server names this session knows: Cadrega's and the person's own (`GET /mcp`). */
  servers?: () => Iterable<string>;
}

export class OpenCodeNormalizer {
  readonly rootId: string;
  private model?: string;
  private capacity: number | null;
  private effectiveLimit: number | null;
  private servers: () => Iterable<string>;
  private messages = new Map<string, MessageState>();
  private parts = new Map<string, PartState>();
  private early = new Map<string, string[]>();
  private earlyBytes = 0;
  private held = new Map<string, Record<string, any>[]>();
  private heldCount = 0;
  private children = new Map<string, ChildState>();
  /** Events of a child whose `task` row is not known yet, replayed once it is. */
  private waiting = new Map<string, OpenCodeEvent[]>();
  private tasks = new Map<string, TaskState>();
  private usage = new Set<string>();
  private retries = new Set<string>();
  private toolNames = new Map<string, string>();
  /** Sessions OpenCode reports busy (root and children). */
  readonly busy = new Set<string>();
  /** The last error each session reported (`session.error`, or its assistant's). */
  readonly errors = new Map<string, unknown>();
  /** The session compacted after an overflow: the overflow error is no longer the turn's. */
  compacted = false;
  /**
   * OpenCode's compaction messages (OpenCode 1.19.6 `SessionCompaction`): the request it writes, a user
   * message with a `compaction` part, and the summary that answers it, an assistant `summary: true`,
   * mode and agent `compaction` (its «## Objective … ## Next Move» text). Neither is shown: the
   * compaction's row stands for them.
   */
  private internal = new Set<string>();
  /** The root's compaction rows by their request; `signaled` once `session.compacted` told of it. */
  private compactions = new Map<string, { key: string; signaled: boolean }>();
  /** A row `session.compacted` opened before its request was seen (a lost stream): the request takes it. */
  private unbound?: { key: string; signaled: boolean };
  private compactionCount = 0;
  /** Calls through `cadrega_tools` by their tool key: the call they make (antigravity-mcp-gate.ts). */
  private gateCalls = new Map<string, { server: string; tool: string; arguments?: unknown }>();
  /** A user message of this turn was persisted (prompt admission; steers are confirmed by it). */
  onUserMessage?: (messageID: string, sessionID: string) => void;
  /** An assistant message answering `parentID` started: the model read that user message. */
  onAnswer?: (parentID: string) => void;
  /** The model the root actually ran. */
  onModel?: (model: string) => void;
  /** A child session appeared: its ruleset must be installed now. */
  onChild?: (child: { id: string; parentID: string; permission?: unknown }) => void;
  /** A session went idle. */
  onIdle?: (sessionID: string) => void;
  /**
   * OpenCode compacted again on the first answer after a compaction: what every request carries
   * (instructions, tool schemas) is past the model's threshold by itself, and it would never stop.
   */
  onCompactionLoop?: () => void;

  constructor(
    readonly emit: TurnEmitter,
    options: OpenCodeNormalizerOptions,
  ) {
    this.rootId = options.rootId;
    this.model = options.model;
    this.capacity = options.capacity ?? null;
    this.effectiveLimit = options.effectiveLimit ?? null;
    this.servers = options.servers ?? (() => []);
  }
  setModel(model: string, capacity?: number | null, effectiveLimit?: number | null) {
    this.model = model;
    if (capacity !== undefined) this.capacity = capacity;
    if (effectiveLimit !== undefined) this.effectiveLimit = effectiveLimit;
  }
  /** Root or one of its children (at any depth). */
  owns(sessionID: unknown): sessionID is string {
    return typeof sessionID === "string" && (sessionID === this.rootId || this.children.has(sessionID));
  }
  /** Child sessions still busy: what a turn waits for after its root went idle. */
  busyChildren() {
    return [...this.children.keys()].filter((id) => this.busy.has(id));
  }
  childIds() {
    return [...this.children.keys()];
  }
  /** The child session an agent row stands for: by its thread, or by its task (the call's id). */
  childOf(native: { taskId?: string; threadId?: string }) {
    if (native.threadId && this.children.has(native.threadId)) return native.threadId;
    for (const task of this.tasks.values()) if (task.callID === native.taskId && task.childId) return task.childId;
    return undefined;
  }
  /** The root's latest assistant message (ids order in time). */
  lastAssistant(): MessageState | undefined {
    let last: MessageState | undefined;
    for (const m of this.messages.values())
      if (m.sessionID === this.rootId && m.role === "assistant" && (!last || m.id > last.id)) last = m;
    return last;
  }
  message(id: string) {
    return this.messages.get(id);
  }
  /**
   * A user message of the root OpenCode wrote itself for a compaction after `after` (the turn's last
   * own message): the compaction's request, its «Continue», or the message it replays.
   */
  compactionFollowUp(messageID: string, after: string) {
    const message = this.messages.get(messageID);
    if (message?.role !== "user" || message.sessionID !== this.rootId) return false;
    for (const request of this.compactions.keys()) if (request > after && messageID >= request) return true;
    return false;
  }
  /** The call a `cadrega_tools_call` of this session makes, once its input is known. */
  gateCall(sessionID: unknown, callID: string) {
    return typeof sessionID === "string" ? this.gateCalls.get(`oc:${sessionID}:tool:${callID}`) : undefined;
  }

  event(e: OpenCodeEvent) {
    const p = e.properties;
    switch (e.type) {
      case "session.created":
      case "session.updated":
        this.session(record(p.info));
        return;
      case "session.status": {
        if (!this.owns(p.sessionID)) return;
        const type = record(p.status).type;
        if (type === "busy" || type === "retry") this.busy.add(p.sessionID);
        if (type === "idle") {
          this.busy.delete(p.sessionID);
          this.onIdle?.(p.sessionID);
        }
        if (type === "retry") this.retry(p.sessionID, record(p.status));
        return;
      }
      case "session.idle":
        if (!this.owns(p.sessionID)) return;
        this.busy.delete(p.sessionID);
        this.onIdle?.(p.sessionID);
        return;
      case "session.error":
        if (!this.owns(p.sessionID) || !p.error) return;
        this.errors.set(p.sessionID, p.error);
        return;
      case "session.compacted":
        if (p.sessionID !== this.rootId) return;
        this.compacted = true;
        this.compactionDone();
        return;
      case "todo.updated":
        if (p.sessionID === this.rootId && Array.isArray(p.todos)) this.plan(p.todos);
        return;
      case "message.updated":
      case "message.part.updated":
      case "message.part.delta": {
        const sessionID = text(p.sessionID) ?? text(record(p.info).sessionID) ?? text(record(p.part).sessionID);
        if (!this.owns(sessionID)) return;
        if (sessionID !== this.rootId && !this.boundTask(sessionID)) {
          this.wait(sessionID, e);
          return;
        }
        if (e.type === "message.updated") this.messageInfo(record(p.info));
        else if (e.type === "message.part.updated") this.part(record(p.part));
        else this.delta(p);
        return;
      }
    }
  }

  /* ----------------------------------------------------------- sessions */

  private session(info: Record<string, any>) {
    const id = text(info.id), parentID = text(info.parentID);
    if (!id || id === this.rootId || !parentID || !this.owns(parentID)) return;
    const known = this.children.get(id);
    if (known) {
      if (typeof info.title === "string") known.title = info.title;
      return;
    }
    if (this.children.size >= 256) throw new Error("OpenCode exceeded 256 child sessions in one turn");
    this.children.set(id, { id, parentID, title: text(info.title) ?? "" });
    this.onChild?.({ id, parentID, permission: info.permission });
    this.bind(id);
  }
  /** A child's `task` row: named by the task's metadata, else the open task its title names. */
  private bind(childId: string, task?: TaskState) {
    const child = this.children.get(childId);
    if (!child || child.task) return;
    const open = task
      ? [task]
      : [...this.tasks.values()].filter((t) => t.sessionID === child.parentID && !t.childId && !t.done);
    const chosen =
      open.find((t) => t.description && child.title.startsWith(t.description)) ?? (task ? task : open.length === 1 ? open[0] : undefined);
    if (!chosen) return;
    chosen.childId = childId;
    child.task = `${chosen.sessionID}:${chosen.callID}`;
    this.emit.update(chosen.key, { activity: { kind: "agent", agentId: childId }, native: { agentThreadId: childId } });
    const events = this.waiting.get(childId) ?? [];
    this.waiting.delete(childId);
    for (const event of events) this.event(event);
  }
  private boundTask(sessionID: string) {
    const task = this.children.get(sessionID)?.task;
    return task ? this.tasks.get(task) : undefined;
  }
  private wait(sessionID: string, e: OpenCodeEvent) {
    const list = this.waiting.get(sessionID) ?? [];
    // A sub-agent never placed under its task keeps only its latest events.
    if (list.length >= 2000) list.shift();
    list.push(e);
    this.waiting.set(sessionID, list);
  }
  /** The lane of a session's rows: nothing for the root, its agent for a child. */
  lane(sessionID: string): ItemDetail {
    if (sessionID === this.rootId) return {};
    const task = this.boundTask(sessionID);
    const item = task && this.emit.items.get(task.key);
    if (!task || !item) return {};
    const parent = this.lane(task.sessionID);
    return {
      parentItemId: item.id,
      agent: {
        id: sessionID,
        activationId: item.id,
        name: task.subagent ?? task.description ?? "Agent",
        nativeThreadId: sessionID,
        ...(parent.agent ? { parentAgentId: parent.agent.id } : {}),
      },
    };
  }
  private native(sessionID: string, extra: NativeReferences = {}): NativeReferences {
    return { sessionId: this.rootId, threadId: sessionID, ...extra };
  }

  /* ----------------------------------------------------------- messages */

  private messageInfo(info: Record<string, any>) {
    const id = text(info.id), sessionID = text(info.sessionID);
    if (!id || !sessionID || (info.role !== "user" && info.role !== "assistant")) return;
    const old = this.messages.get(id);
    if (!old && this.messages.size >= 100_000) throw new Error("OpenCode exceeded the message identity budget");
    const time = record(info.time);
    const model = info.role === "assistant" && text(info.providerID) && text(info.modelID) ? `${info.providerID}/${info.modelID}` : undefined;
    // A user message's `summary` is its changes (an object): only an assistant's `true` is a compaction's.
    const internal =
      this.internal.has(id) ||
      (info.role === "assistant" && (info.summary === true || info.mode === "compaction" || info.agent === "compaction"));
    if (internal) this.internal.add(id);
    const state: MessageState = {
      id,
      sessionID,
      role: info.role,
      ...(internal ? { internal: true } : {}),
      ...(text(info.parentID) ? { parentID: info.parentID } : {}),
      ...(typeof time.completed === "number" ? { completed: time.completed } : {}),
      ...(text(info.finish) ? { finish: info.finish } : {}),
      ...(info.error ? { error: info.error } : {}),
      ...(model ? { model } : {}),
    };
    this.messages.set(id, state);
    if (!old && state.role === "user") this.onUserMessage?.(id, sessionID);
    if (internal && state.role === "assistant") {
      // The summary: never shown, its end ends the compaction's row (an error, a failed one).
      if (info.error && !opencodeAborted(info.error) && sessionID === this.rootId) this.errors.set(sessionID, info.error);
      if (sessionID === this.rootId) this.summary(state);
    } else if (!old && state.role === "assistant" && state.parentID) this.onAnswer?.(state.parentID);
    if (!internal && state.role === "assistant" && sessionID === this.rootId) {
      if (model && model !== this.model) {
        this.model = model;
        this.onModel?.(model);
      }
      if (info.error && !opencodeAborted(info.error)) this.errors.set(sessionID, info.error);
    }
    if (!internal && state.role === "assistant" && sessionID !== this.rootId && model) {
      const task = this.boundTask(sessionID);
      if (task) this.emit.update(task.key, { activity: { kind: "agent", model } });
    }
    const held = this.held.get(id);
    if (held) {
      this.held.delete(id);
      this.heldCount -= held.length;
      if (state.role === "assistant") for (const p of held) this.part(p);
    }
  }

  private part(p: Record<string, any>) {
    const messageID = text(p.messageID), sessionID = text(p.sessionID), id = text(p.id);
    if (!messageID || !sessionID || !id) return;
    if (p.type === "compaction") {
      this.compactionRequest(messageID, sessionID);
      return;
    }
    if (this.internal.has(messageID)) {
      // The summary's words, reasoning and usage are OpenCode's bookkeeping; only a retry is news.
      if (p.type === "retry") this.retry(sessionID, { attempt: p.attempt, message: record(record(p.error).data).message ?? record(p.error).message });
      return;
    }
    const message = this.messages.get(messageID);
    if (!message) {
      // Its message's role is not known yet: held until it is (a user's words are never shown).
      if (this.heldCount >= MAX_HELD) return;
      const list = this.held.get(messageID) ?? [];
      list.push(p);
      this.held.set(messageID, list);
      this.heldCount++;
      return;
    }
    if (message.role !== "assistant") return;
    switch (p.type) {
      case "text":
        if (p.synthetic === true || p.ignored === true) return;
        this.body(p, "assistant");
        return;
      case "reasoning":
        this.body(p, "reasoning");
        return;
      case "tool":
        this.tool(p);
        return;
      case "step-finish":
        if (sessionID === this.rootId) this.stepUsage(id, record(p.tokens));
        return;
      case "file": {
        const image = dataURL(p.url);
        if (!image) return;
        const key = `oc:${sessionID}:file:${id}`;
        this.emit.start(key, "assistant", "OpenCode", "", this.native(sessionID, { itemId: id, messageId: messageID }), this.lane(sessionID));
        keepResultImages(this.emit, key, [{ type: "image", mimeType: image.type, data: image.data }], "created");
        this.emit.complete(key);
        return;
      }
      case "retry":
        this.retry(sessionID, { attempt: p.attempt, message: record(record(p.error).data).message ?? record(p.error).message });
        return;
    }
  }

  /** Text or reasoning: started when it has words, written as deltas or snapshots, closed at its end. */
  private body(p: Record<string, any>, kind: "assistant" | "reasoning") {
    const id = p.id as string, sessionID = p.sessionID as string;
    let state = this.parts.get(id);
    if (!state) {
      state = { key: `oc:${sessionID}:${kind}:${id}`, kind, sessionID, messageID: p.messageID, started: false };
      this.parts.set(id, state);
    }
    const value = text(p.text) ?? "";
    const early = this.early.get(id);
    if (early) {
      this.early.delete(id);
      for (const d of early) this.earlyBytes -= d.length;
    }
    if (value) {
      this.open(state);
      this.emit.snapshot(state.key, this.emit.descriptor(state.key), value);
    } else if (early?.length) {
      this.open(state);
      for (const d of early) this.emit.delta(state.key, d);
    }
    if (typeof record(p.time).end === "number" && state.started) this.emit.complete(state.key);
  }
  private open(state: PartState) {
    if (state.started) return;
    state.started = true;
    this.emit.start(
      state.key,
      state.kind,
      state.kind === "assistant" ? "OpenCode" : "Reasoning",
      "",
      this.native(state.sessionID, { itemId: state.key.split(":").at(-1), messageId: state.messageID }),
      this.lane(state.sessionID),
    );
  }
  private delta(p: Record<string, any>) {
    const id = text(p.partID), delta = text(p.delta);
    if (!id || !delta || (p.field !== undefined && p.field !== "text")) return;
    if (typeof p.messageID === "string" && this.internal.has(p.messageID)) return;
    const state = this.parts.get(id);
    if (!state) {
      // Before its part: kept until the part says what it is (text or reasoning).
      if (this.earlyBytes + delta.length > MAX_EARLY_BYTES) return;
      const list = this.early.get(id) ?? [];
      list.push(delta);
      this.early.set(id, list);
      this.earlyBytes += delta.length;
      return;
    }
    this.open(state);
    this.emit.delta(state.key, delta);
  }
  /**
   * A steered message joined the run: what was being written closes, so the answer to the steer
   * starts a row of its own after the message the chat shows.
   */
  steered() {
    for (const state of this.parts.values())
      if (state.sessionID === this.rootId && state.started && !this.emit.items.get(state.key)?.done) this.emit.complete(state.key);
  }

  /* ----------------------------------------------------------- tools */

  private tool(p: Record<string, any>) {
    const sessionID = p.sessionID as string;
    const callID = text(p.callID) ?? (p.id as string);
    const name = text(p.tool) ?? "tool";
    const state = record(p.state);
    const input = record(state.input);
    const metadata = record(state.metadata);
    if (HIDDEN.has(name)) return;
    if (name === "task") return this.task(p, sessionID, callID, state, input, metadata);
    const key = `oc:${sessionID}:tool:${callID}`;
    const raw = text(state.raw);
    // A call through cadrega_tools is shown as the call it makes, once its server and tool are written.
    const rawThrough = name === OPENCODE_GATE_CALL ? gateCallOf(input, state.status === "pending" ? raw : undefined) : undefined;
    if (name === OPENCODE_GATE_CALL && !rawThrough && state.status === "pending") return;
    if (!this.toolNames.has(key) && this.toolNames.size >= 10_000) throw new Error("OpenCode exceeded 10,000 tool calls in a turn");
    this.toolNames.set(key, name);
    if (rawThrough && this.gateCalls.size < 10_000) this.gateCalls.set(key, { server: rawThrough.server, tool: rawThrough.tool, arguments: rawThrough.arguments });
    const throughActivity = rawThrough && toolsGateActivity({ kind: "mcp", nativeType: name }, rawThrough);
    const through = throughActivity ? rawThrough : undefined;
    const activity: Activity = throughActivity ?? this.activity(name, input);
    if (name === "bash" && typeof metadata.exit === "number" && Number.isSafeInteger(metadata.exit)) activity.exitCode = metadata.exit;
    const title =
      text(state.title) ||
      (name === "bash" ? text(input.description) || text(input.command) : undefined) ||
      (activity.kind === "mcp" ? `${activity.server} · ${activity.tool}` : name);
    this.emit.start(key, "tool", title, "", this.native(sessionID, { itemId: callID, messageId: p.messageID }), {
      ...this.lane(sessionID),
      activity,
    });
    // The arguments: their raw stream while pending (a page drawn as it is written), then whole.
    const shown = through ? record(through.arguments) : input;
    if (state.status === "pending" && (through ? through.written !== undefined : raw))
      this.emit.snapshot(key, part("input", "input", "json"), through ? through.written! : raw!);
    else if (Object.keys(shown).length) {
      const old = this.emit.items.get(key)?.parts.get("input")?.text;
      let whole = json(shown);
      if (old) {
        try {
          if (JSON.stringify(JSON.parse(old)) === JSON.stringify(shown)) whole = old;
        } catch {
          /* a partial raw text: replaced by the whole input */
        }
      }
      this.emit.snapshot(key, part("input", "input", "json"), whole);
    }
    if (activity.kind === "file.change") this.fileChange(key, name, input, metadata, state.status === "completed");
    if (state.status === "completed") {
      const output = this.output(name, text(state.output) ?? "");
      const attachments = Array.isArray(state.attachments) ? state.attachments : [];
      const images = attachments.flatMap((a: any) => {
        const image = dataURL(a?.url);
        return image ? [{ type: "image", mimeType: image.type, data: image.data }] : [];
      });
      const kept = images.length ? keepResultImages(this.emit, key, images, activity.kind === "file.read" ? "read" : "created") : null;
      const body = output || kept || "";
      if (body) this.emit.snapshot(key, part("output", "output", "text"), body);
      const failed = name === "bash" && typeof metadata.exit === "number" && metadata.exit !== 0;
      this.emit.complete(key, failed);
    } else if (state.status === "error") {
      const error = text(state.error) ?? "Tool failed";
      this.emit.snapshot(key, part("error", "error", "text"), error);
      const interrupted =
        metadata.interrupted === true || error === "Tool execution aborted" || /rejected permission|user dismissed|aborted/i.test(error);
      this.emit.complete(key, interrupted ? "interrupted" : true);
    }
  }

  /** Activity by OpenCode's tool identity; an MCP tool by its server's name. */
  private activity(name: string, input: Record<string, any>): Activity {
    const path = text(input.filePath) ?? text(input.path);
    const known: Record<string, string> = {
      bash: "bash", read: "read", write: "write", edit: "edit", multiedit: "multiedit", apply_patch: "apply_patch", patch: "apply_patch",
      glob: "glob", grep: "grep", list: "glob", ls: "glob", webfetch: "webfetch", websearch: "websearch", codesearch: "search",
    };
    if (known[name]) {
      const activity = toolActivity(known[name]!, {
        ...input,
        ...(path ? { file_path: path } : {}),
        ...(text(input.workdir) ? { cwd: input.workdir } : {}),
      });
      activity.tool = name;
      activity.nativeType = name;
      if (activity.kind === "file.change" && activity.files?.[0]) activity.files[0].operation = name === "write" ? "write" : "modify";
      return activity;
    }
    if (!BUILTIN.has(name)) {
      // Cadrega's own servers are known by name even before the session's list is read.
      const split = splitOpencodeTool(name, [...this.servers(), ...CADREGA_SERVERS]);
      if (split) return { kind: "mcp", server: split.server.slice(0, 160), tool: split.tool.slice(0, 160), nativeType: name.slice(0, 160) };
    }
    return { kind: "tool", tool: name.slice(0, 160), nativeType: name.slice(0, 160) };
  }

  /** A tool's output as the person reads it: `read`'s file without its wrapper. */
  private output(name: string, output: string) {
    if (name === "read") {
      const match = /<content>\r?\n?([\s\S]*?)\r?\n?<\/content>/.exec(output);
      if (match) return match[1]!;
    }
    return output;
  }

  /** Edits as Cadrega's file diffs: OpenCode's own patch, never a file read by Cadrega. */
  private fileChange(key: string, name: string, input: Record<string, any>, metadata: Record<string, any>, done: boolean) {
    const files: NonNullable<Activity["files"]> = [];
    const diffs: Array<{ path: string; patch: string }> = [];
    const add = (path: string | undefined, patch: string | undefined, operation: string, stats?: { additions?: unknown; deletions?: unknown }) => {
      if (!path || files.length >= 32) return;
      const counted =
        typeof stats?.additions === "number" && typeof stats?.deletions === "number"
          ? { additions: stats.additions, deletions: stats.deletions }
          : patch
            ? patchStats(patch)
            : null;
      files.push({ path: path.slice(0, 2048), operation, diff: counted });
      if (patch) diffs.push({ path, patch });
    };
    const listed = Array.isArray(metadata.files) ? metadata.files : [];
    for (const f of listed) {
      const file = record(f);
      add(
        text(file.filePath) ?? text(file.file) ?? text(file.path) ?? text(file.relativePath),
        text(file.patch) ?? text(file.diff),
        text(file.type) ?? "modify",
        file,
      );
    }
    const filediff = record(metadata.filediff);
    if (!files.length && (text(filediff.file) || text(filediff.patch)))
      add(text(filediff.file) ?? text(input.filePath), text(filediff.patch) ?? text(metadata.diff), "modify", filediff);
    if (!files.length && text(metadata.diff)) add(text(input.filePath), text(metadata.diff), "modify");
    if (!files.length && name === "write" && typeof input.content === "string" && text(input.filePath)) {
      const content: string = input.content;
      if (metadata.exists === false || (done && metadata.exists !== true)) {
        const lines = content === "" ? [] : content.replace(/\n$/, "").split("\n");
        const patch = content.length <= 512_000 ? `--- /dev/null\n+++ ${String(input.filePath).startsWith("/") ? "" : "b/"}${input.filePath}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}` : undefined;
        add(input.filePath, patch, "create", { additions: lines.length, deletions: 0 });
      } else if (done) {
        // Overwritten: OpenCode keeps no before; the new content is shown, without counts.
        files.push({ path: String(input.filePath).slice(0, 2048), operation: "write", diff: null });
        if (content.length <= 512_000) this.emit.snapshot(key, part("after", "diff", "diff", "After"), content);
      }
    }
    if (!files.length && name === "apply_patch" && typeof (input.patchText ?? input.patch) === "string") {
      const patch: string = input.patchText ?? input.patch;
      this.emit.snapshot(key, part("diff:0", "diff", "diff"), patch);
      return;
    }
    if (!files.length && name === "edit" && done && (typeof input.oldString === "string" || typeof input.newString === "string")) {
      if (typeof input.oldString === "string") this.emit.snapshot(key, part("before", "diff", "diff", "Before"), input.oldString);
      if (typeof input.newString === "string") this.emit.snapshot(key, part("after", "diff", "diff", "After"), input.newString);
      return;
    }
    if (!files.length) return;
    const activity = this.emit.items.get(key)?.detail.activity;
    if (activity) this.emit.update(key, { activity: { ...activity, files } });
    diffs.forEach((d, i) => this.emit.snapshot(key, part(`diff:${i}`, "diff", "diff", d.path), d.patch));
  }

  /** The `task` tool: one agent row, its child session's rows beneath it. */
  private task(p: Record<string, any>, sessionID: string, callID: string, state: Record<string, any>, input: Record<string, any>, metadata: Record<string, any>) {
    const id = `${sessionID}:${callID}`;
    const key = `oc:${sessionID}:task:${callID}`;
    let task = this.tasks.get(id);
    if (!task) {
      if (this.tasks.size >= 1000) throw new Error("OpenCode exceeded 1,000 sub-agents in a turn");
      task = { key, sessionID, callID, description: "", done: false };
      this.tasks.set(id, task);
    }
    if (text(input.description)) task.description = input.description;
    if (text(input.subagent_type)) task.subagent = input.subagent_type;
    const childId = text(metadata.sessionId) ?? text(metadata.sessionID);
    const status = state.status;
    const agentStatus: Activity["agentStatus"] =
      status === "completed" ? "completed" : status === "error" ? (/cancel|abort/i.test(text(state.error) ?? "") ? "stopped" : "failed") : "running";
    const requested = record(metadata.model);
    const activity: Activity = {
      kind: "agent",
      tool: "task",
      nativeType: "task",
      agentStatus,
      taskId: callID,
      ...(task.subagent ? { taskType: task.subagent.slice(0, 80) } : {}),
      ...(childId ?? task.childId ? { agentId: (childId ?? task.childId)! } : {}),
      ...(text(input.model) ? { requestedModel: String(input.model).slice(0, 120) } : {}),
      ...(text(requested.modelID) ? { model: `${requested.providerID ?? ""}/${requested.modelID}`.replace(/^\//, "").slice(0, 160) } : {}),
      depth: this.depth(sessionID) + 1,
      ...(metadata.background === true ? { background: true } : {}),
      ...(status === "completed" || status === "error" ? { resolution: "provider" as const } : {}),
    };
    const title = text(state.title) || task.description || task.subagent || "Agent";
    this.emit.start(key, "tool", title, "", this.native(sessionID, { itemId: callID, messageId: p.messageID, ...(childId ? { agentThreadId: childId } : {}) }), {
      ...this.lane(sessionID),
      activity,
    });
    if (text(input.prompt)) this.emit.snapshot(key, part("input", "input", "text"), input.prompt);
    if (childId && !this.children.has(childId)) this.session({ id: childId, parentID: sessionID, title: task.description });
    if (childId && task.childId !== childId) {
      const child = this.children.get(childId);
      if (child && !child.task) this.bind(childId, task);
    }
    if (status === "completed" || status === "error") {
      task.done = true;
      const output = text(state.output) ?? text(state.error) ?? "";
      const result = /<task_result>\r?\n?([\s\S]*?)\r?\n?<\/task_result>/.exec(output)?.[1] ?? output;
      if (result) this.emit.snapshot(key, part("output", "output", "text"), result);
      this.emit.complete(key, agentStatus === "completed" ? false : agentStatus === "stopped" ? "interrupted" : true);
    }
  }
  private depth(sessionID: string): number {
    let depth = 0;
    for (let at = this.children.get(sessionID); at && depth < 8; at = this.children.get(at.parentID)) depth++;
    return depth;
  }

  /* ----------------------------------------------------------- plan, usage, notices */

  /** OpenCode's own to-do list (`todo.updated`): one row a turn, as it stands; cancelled steps dropped. */
  private plan(todos: unknown[]) {
    const key = `oc:${this.rootId}:plan`;
    this.emit.start(key, "tool", "Plan", "", this.native(this.rootId), {
      activity: { kind: "plan", scope: "turn", planActionable: false },
    });
    this.emit.snapshot(
      key,
      part("plan", "plan", "json"),
      json(
        todos
          .map(record)
          .filter((t) => t.status !== "cancelled")
          .map((t) => ({ step: text(t.content) ?? "", status: text(t.status) ?? "pending" })),
      ),
    );
  }
  /** One step's tokens: what the next request carries is its input (cache included) and its output. */
  private stepUsage(id: string, tokens: Record<string, any>) {
    if (this.usage.has(id)) return;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
    const cache = record(tokens.cache);
    const used = n(tokens.input) + n(cache.read) + n(cache.write) + n(tokens.output);
    if (!used) return;
    if (this.usage.size >= 100_000) this.usage.clear();
    this.usage.add(id);
    this.emit.observeContext({
      used,
      capacity: this.capacity && this.capacity > 0 ? this.capacity : null,
      effectiveLimit: this.effectiveLimit && this.effectiveLimit > 0 ? this.effectiveLimit : null,
      autoCompactThreshold: null,
      autoCompactEnabled: null,
      categories: {},
      ...(this.model ? { model: this.model } : {}),
      method: "opencode-context-usage",
    });
  }
  private retry(sessionID: string, status: Record<string, any>) {
    const attempt = typeof status.attempt === "number" ? status.attempt : 0;
    const key = `oc:${sessionID}:retry:${attempt}`;
    if (this.retries.has(key) || this.retries.size >= 200) return;
    this.retries.add(key);
    const message = text(status.message) ?? "";
    this.emit.start(key, "notice", `OpenCode riprova${attempt ? ` (tentativo ${attempt})` : ""}`, message, this.native(sessionID), this.lane(sessionID));
    this.emit.complete(key);
  }
  /**
   * OpenCode asked itself to compact (a user message with a `compaction` part): one row, running
   * until the summary is written. Found again in a read-back, or after `session.compacted` told of
   * it first, it is the same row.
   */
  private compactionRequest(messageID: string, sessionID: string) {
    this.internal.add(messageID);
    const known = this.messages.get(messageID);
    if (known) known.internal = true;
    if (sessionID !== this.rootId || this.compactions.has(messageID)) return;
    const previous = [...this.compactions.keys()].filter((request) => request < messageID).sort().at(-1);
    if (this.unbound) {
      this.compactions.set(messageID, this.unbound);
      this.unbound = undefined;
    } else {
      const row = { key: `oc:${this.rootId}:compaction:${messageID}`, signaled: false };
      this.compactions.set(messageID, row);
      this.emit.start(row.key, "tool", "Contesto compattato", "", this.native(this.rootId, { messageId: messageID }), { activity: { kind: "compaction" } });
    }
    // One answer only since the last compaction, and it filled the window again: a loop.
    if (previous) {
      let answers = 0;
      for (const m of this.messages.values())
        if (m.sessionID === this.rootId && m.role === "assistant" && !m.internal && m.id > previous && m.id < messageID) answers++;
      if (answers === 1) this.onCompactionLoop?.();
    }
  }
  /** The summary of a compaction: written, the row is done; failed, the row failed. */
  private summary(state: MessageState) {
    const row = state.parentID ? this.compactions.get(state.parentID) : undefined;
    if (!row) return;
    if (state.error) this.emit.complete(row.key, opencodeAborted(state.error) ? "interrupted" : true);
    else if (state.completed !== undefined && state.finish && state.finish !== "error") {
      this.compacted = true;
      this.emit.complete(row.key);
    }
  }
  /** `session.compacted`: the compaction it ends is done; one never seen opens and ends its own row. */
  private compactionDone() {
    const row = [...this.compactions.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).find(([, r]) => !r.signaled)?.[1];
    if (row) {
      row.signaled = true;
      this.emit.complete(row.key);
      return;
    }
    const key = `oc:${this.rootId}:compaction:event:${++this.compactionCount}`;
    this.unbound = { key, signaled: true };
    this.emit.start(key, "tool", "Contesto compattato", "", this.native(this.rootId), { activity: { kind: "compaction" } });
    this.emit.complete(key);
  }
  /** The turn ended well: the last answer is the final one. */
  finish() {
    for (const state of this.parts.values())
      if (state.started && state.sessionID === this.rootId && !this.emit.items.get(state.key)?.done) this.emit.complete(state.key);
    let last: string | undefined;
    for (const [key, item] of this.emit.items) if (item.kind === "assistant" && !item.detail.agent && !item.detail.parentItemId) last = key;
    if (last) this.emit.update(last, { responsePhase: "final" });
  }
}
