import { personEnvironment } from "../../shared/src/person-environment";
import type { JsonRpcProcess, RpcMessage } from "./json-rpc";
import type { ProviderContext, SessionRuntime } from "./types";
import { SessionMcp } from "./session-mcp";
import {
  AntigravityMcpGate,
  type AntigravityMcpServer,
} from "./antigravity-mcp-gate";
import {
  antigravityProcess,
  antigravityRecord,
  type AntigravityConfigOption,
} from "./antigravity-protocol";

/** Resources belong to one Cadrega conversation, independent of every other CLI. */
export class AntigravitySession implements SessionRuntime {
  readonly key: string;
  rpc?: JsonRpcProcess;
  sessionId = "";
  model = "";
  initialized: Record<string, any> = {};
  config: AntigravityConfigOption[] = [];
  setup: Record<string, any> = {};
  closed = false;
  private bridge?: SessionMcp;
  private gate?: AntigravityMcpGate;
  private sink?: (message: RpcMessage) => void;
  private buffered: RpcMessage[] = [];
  private bytes = 0;
  private error?: Error;
  private closing?: Promise<void>;
  onFailure?: (error: Error) => void;
  onExit?: (error?: Error) => void;
  onContinuation?: () => void;
  constructor(readonly context: ProviderContext) {
    this.key = [
      "antigravity",
      context.cwd,
      context.model,
      context.effort ?? "",
      context.permissionMode ?? "ask",
      ...(context.browser ? ["browser"] : []),
      ...(context.canvas ? ["canvas"] : []),
      ...(context.bots ? ["bots"] : []),
      ...(context.pullRequests ? ["pullRequests"] : []),
      ...(context.imports ? ["imports"] : []),
      ...(context.devices ? ["devices"] : []),
      ...(context.orchestra ? ["orchestra"] : []),
      ...(context.computers ? ["computers"] : []),
      ...(context.bot ? ["bot"] : []),
    ].join("|");
  }
  async open() {
    const rpc = await antigravityProcess(this.context.cwd, {
      ...personEnvironment(),
      ...this.context.env,
    });
    if (this.closed || this.context.signal.aborted) {
      await rpc.dispose();
      throw new Error("Antigravity session was closed before initialization");
    }
    this.rpc = rpc;
    rpc.onExit = (error) => {
      if (this.closed) return;
      this.error = error;
      this.onFailure?.(error);
      this.onExit?.(error);
      void this.close();
    };
    rpc.onMessage = (message) => {
      if (this.closed) return;
      const p = antigravityRecord(message.params);
      if (
        message.id === undefined &&
        this.sessionId &&
        p.sessionId &&
        p.sessionId !== this.sessionId
      )
        return;
      if (this.sink) {
        this.sink(message);
        return;
      }
      const bytes = Buffer.byteLength(JSON.stringify(message));
      if (this.buffered.length >= 4000 || this.bytes + bytes > 8_000_000) {
        const error = new Error(
          "Antigravity exceeded the idle activity buffer",
        );
        this.error = error;
        this.onFailure?.(error);
        this.onExit?.(error);
        void this.close();
        return;
      }
      this.buffered.push(message);
      this.bytes += bytes;
      this.onContinuation?.();
    };
  }
  attach(sink: (message: RpcMessage) => void) {
    if (this.error) throw this.error;
    this.sink = sink;
    const buffered = this.buffered.splice(0);
    this.bytes = 0;
    for (const message of buffered) sink(message);
  }
  detach() {
    this.sink = undefined;
    this.bridge?.pause();
  }
  /** The servers agy can declare whole, and the gate to the others (antigravity-mcp-gate.ts). */
  async mcpServers(servers: AntigravityMcpServer[], signal: AbortSignal) {
    await this.gate?.close();
    const planned = await AntigravityMcpGate.open(servers, signal);
    this.gate = planned.gate;
    if (this.closed) await this.gate?.close();
    return planned.servers;
  }
  async mcpAccess(c: ProviderContext) {
    this.gate?.turn();
    if (!c.browser && !c.canvas && !c.bots && !c.pullRequests && !c.imports && !c.devices && !c.orchestra && !c.computers) return {};
    if (!this.bridge) {
      const prepared = await SessionMcp.open(c, c.signal);
      if (!prepared) return {};
      this.bridge = prepared.bridge;
      this.bridge.onActivity = () => this.onContinuation?.();
      return prepared.access;
    }
    return this.bridge.attach(c, c.signal);
  }
  // ACP exposes subagents as batch tool calls, without individual task IDs,
  // lifecycle subscriptions or a stop RPC. Never invent process identities.
  liveTasks() {
    return 0;
  }
  async stopTask(_id: string): Promise<void> {
    throw new Error(
      "Antigravity ACP does not support stopping individual subagents. Stop the turn instead.",
    );
  }
  pendingActivity() {
    return this.buffered.length > 0 || !!this.bridge?.pending();
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.sink = undefined;
    this.buffered = [];
    this.bytes = 0;
    return (this.closing = (async () => {
      try {
        await this.gate?.close();
        await this.bridge?.close();
      } finally {
        await this.rpc?.dispose();
      }
    })());
  }
}
