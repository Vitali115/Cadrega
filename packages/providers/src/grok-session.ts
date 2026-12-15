import { personEnvironment } from "../../shared/src/person-environment";
import { SessionMcp } from "./session-mcp";
import type { RpcMessage } from "./json-rpc";
import {
  grokProcess,
  record,
  string,
  array,
  grokChildId,
  grokResult,
} from "./grok-protocol";
import type { ProviderContext, SessionRuntime } from "./types";
import type { Credential } from "./failure";

/** One owned process; late child activity waits for a core continuation turn. */
export class GrokSession implements SessionRuntime {
  readonly key: string;
  readonly rpc;
  private mcp?: SessionMcp;
  sessionId = "";
  /** What the session signed in with (`initializeGrok`): decides what a refused credential needs. */
  credential?: Credential;
  model = "";
  modelState: any;
  images = false;
  parentWorking = false;
  closed = false;
  private sink?: (message: RpcMessage) => void;
  private buffered: RpcMessage[] = [];
  private bytes = 0;
  private completed = new Set<string>();
  private tasks = new Map<string, "agent" | "command">();
  private commandOwners = new Map<string, string>();
  private knownSessions = new Set<string>();
  private endedTasks = new Set<string>();
  onContinuation?: () => void;
  onExit?: (error?: Error) => void;
  onFailure?: (error: Error) => void;
  constructor(c: ProviderContext) {
    this.key = [
      "grok",
      c.cwd,
      c.model,
      c.effort ?? "",
      c.fastTier ?? "",
      c.permissionMode ?? "ask",
      c.bot ? "bot" : "",
      c.browser ? "browser" : "",
      c.canvas ? "canvas" : "",
      ...(c.bots ? ["bots"] : []),
      ...(c.pullRequests ? ["pullRequests"] : []),
      ...(c.imports ? ["imports"] : []),
      ...(c.devices ? ["devices"] : []),
      ...(c.orchestra ? ["orchestra"] : []),
      ...(c.computers ? ["computers"] : []),
    ].join("|");
    this.rpc = grokProcess(
      c.cwd,
      { ...personEnvironment(), ...c.env },
      c.permissionMode,
    );
    this.rpc.onExit = (error) => {
      this.closed = true;
      this.onFailure?.(error);
      this.onExit?.(error);
    };
    this.rpc.onMessage = (message) => {
      if (this.closed) return;
      if (message.params?._meta?.isReplay === true) return;
      const sid = message.params?.sessionId;
      if (
        message.id === undefined &&
        sid &&
        this.sessionId &&
        sid !== this.sessionId &&
        !this.knownSessions.has(sid)
      )
        return;
      this.track(message);
      if (this.sink) {
        this.sink(message);
        return;
      }
      const method = message.method?.replace(/^_/, "");
      if (message.id === undefined) {
        const update = message.params?.update?.sessionUpdate;
        if (
          method === "x.ai/session/prompt_complete" &&
          this.completed.has(message.params?.promptId)
        )
          return;
        if (
          ![
            "session/update",
            "x.ai/session/update",
            "x.ai/session_notification",
            "x.ai/session/prompt_complete",
            "x.ai/task_backgrounded",
            "x.ai/task_completed",
          ].includes(method ?? "")
        )
          return;
        if (
          update &&
          ![
            "agent_message_chunk",
            "agent_thought_chunk",
            "tool_call",
            "tool_call_update",
            "subagent_spawned",
            "subagent_finished",
            "background_tasks",
            "task_backgrounded",
            "task_completed",
            "turn_completed",
          ].includes(update)
        )
          return;
        if (
          update === "turn_completed" &&
          this.completed.has(message.params?.update?.prompt_id)
        )
          return;
        // Completion incrementals carry will_wake; a roster alone cannot tell
        // whether the native parent is about to resume.
        if (update === "background_tasks" && !this.tasks.size) return;
      }
      this.bytes += JSON.stringify(message).length;
      if (this.buffered.length >= 4000 || this.bytes > 8_000_000) {
        const error = new Error("Grok exceeded the idle activity buffer");
        this.onFailure?.(error);
        this.onExit?.(error);
        void this.close();
        return;
      }
      this.buffered.push(message);
      this.onContinuation?.();
    };
  }
  private track(m: RpcMessage) {
    const p = record(m.params),
      u = record(p.update);
    if (p._meta?.isReplay) return;
    if (
      p.sessionId &&
      this.sessionId &&
      p.sessionId !== this.sessionId &&
      !this.tasks.has(p.sessionId)
    )
      return;
    if (
      p.sessionId === this.sessionId &&
      m.method?.replace(/^_/, "") === "x.ai/queue/changed"
    )
      this.parentWorking = !!p.runningPromptId;
    if (
      p.sessionId === this.sessionId &&
      m.method?.replace(/^_/, "") === "x.ai/session/prompt_complete"
    )
      this.parentWorking = false;
    if (p.sessionId === this.sessionId && u.sessionUpdate === "turn_completed")
      this.parentWorking = false;
    const child = grokChildId(u);
    if (child) {
      if (!this.endedTasks.has(child)) this.tasks.set(child, "agent");
      this.knownSessions.add(child);
    }
    if (u.sessionUpdate === "subagent_spawned" && string(u.subagent_id)) {
      if (!this.endedTasks.has(u.subagent_id))
        this.tasks.set(u.subagent_id, "agent");
      this.knownSessions.add(u.subagent_id);
    }
    if (u.sessionUpdate === "subagent_finished") {
      const id =
        string(u.subagent_id) ??
        string(u.subagentId) ??
        string(u.child_session_id) ??
        string(u.childSessionId);
      if (id) {
        this.tasks.delete(id);
        this.endedTasks.add(id);
      }
    }
    if (
      u.sessionUpdate === "task_backgrounded" &&
      string(u.task_id) &&
      !this.endedTasks.has(u.task_id)
    ) {
      this.tasks.set(u.task_id, "command");
      this.commandOwners.set(u.task_id, p.sessionId);
    }
    if (
      u.sessionUpdate === "task_completed" &&
      string(u.task_snapshot?.task_id)
    ) {
      this.tasks.delete(u.task_snapshot.task_id);
      this.endedTasks.add(u.task_snapshot.task_id);
    }
    if (u.sessionUpdate === "background_tasks") {
      if (!u.truncated)
        for (const [id, type] of this.tasks)
          if (type === "command" && this.commandOwners.get(id) === p.sessionId)
            this.tasks.delete(id);
      for (const task of array(u.tasks)) {
        const id =
          string(task.taskId) ?? string(task.task_id) ?? string(task.id);
        if (id) {
          if (task.status === "running" && !this.endedTasks.has(id)) {
            this.tasks.set(id, "command");
            this.commandOwners.set(id, p.sessionId);
          } else this.tasks.delete(id);
        }
      }
    }
  }
  completedPrompt(id: string | undefined) {
    if (!id) return;
    this.completed.add(id);
    if (this.completed.size > 128)
      this.completed.delete(this.completed.values().next().value!);
  }
  attach(sink: (message: RpcMessage) => void) {
    this.sink = sink;
    const messages = this.buffered.splice(0);
    this.bytes = 0;
    for (const m of messages) sink(m);
  }
  detach() {
    this.sink = undefined;
  }
  async mcpAccess(c: ProviderContext) {
    if (!c.browser && !c.canvas && !c.bots && !c.pullRequests && !c.imports && !c.devices && !c.orchestra && !c.computers) return {};
    if (!this.mcp) {
      this.mcp = new SessionMcp();
      this.mcp.onActivity = () => this.onContinuation?.();
      await this.mcp.start();
    }
    return this.mcp.attach(c, c.signal);
  }
  pauseMcp() {
    this.mcp?.pause();
  }
  liveTasks() {
    return this.tasks.size;
  }
  pendingFor(id: string) {
    return this.buffered.some(
      (m) =>
        m.params?.sessionId === id ||
        m.params?.update?.subagent_id === id ||
        m.params?.update?.child_session_id === id ||
        m.params?.update?.task_snapshot?.task_id === id,
    );
  }
  isLive(id: string) {
    return this.tasks.has(id);
  }
  pendingActivity() {
    return this.buffered.length > 0 || !!this.mcp?.pending();
  }
  async stopTask(taskId: string) {
    const agent = this.tasks.get(taskId) === "agent";
    const value = grokResult(
      await this.rpc.request(
        agent ? "_x.ai/subagent/cancel" : "_x.ai/task/kill",
        agent
          ? { subagentId: taskId }
          : {
              sessionId: this.commandOwners.get(taskId) ?? this.sessionId,
              taskId,
            },
      ),
    );
    const accepted = agent
      ? value.cancelled === true || value.outcome?.kind === "already_finished"
      : ["killed", "already_exited"].includes(value.outcome);
    if (!accepted)
      throw new Error("Grok did not acknowledge stopping this execution");
  }
  async close() {
    await this.mcp?.close();
    if (this.closed) {
      await this.rpc.dispose();
      return;
    }
    this.closed = true;
    this.buffered = [];
    this.bytes = 0;
    await this.rpc.dispose();
  }
}
