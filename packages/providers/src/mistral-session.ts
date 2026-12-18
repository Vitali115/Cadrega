import { MISTRAL_VIBE_MODES, type PermissionMode } from "@cadrega/contracts";
import { personEnvironment } from "../../shared/src/person-environment";
import { RpcRequestError, type RpcMessage } from "./json-rpc";
import { SessionMcp } from "./session-mcp";
import type { Credential } from "./failure";
import {
  closeMistralSession,
  mistralConfig,
  mistralEfforts,
  mistralOption,
  record,
  startMistral,
  type MistralConfigOption,
  type MistralProcess,
} from "./mistral-protocol";
import { mistralSessions } from "./mistral-subagents";
import type { ProviderContext, SessionRuntime } from "./types";

/** What wakes a kept session: work Vibe began by itself, or a request it waits on. Its bookkeeping does not. */
const WORK = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan"]);

/**
 * One `vibe-acp` process for one Cadrega chat, on its own VIBE_HOME (mistral-protocol.ts), with
 * Cadrega's MCP tools behind a loopback bridge whose credentials stay stable for the session. It
 * lives as long as the turn, and past it only while it still works (the core keeps it); it always
 * ends with `session/close`, so the next process resumes the session without -31011.
 */
export class MistralSession implements SessionRuntime {
  readonly key: string;
  proc?: MistralProcess;
  sessionId = "";
  model = "";
  effort = "";
  config: MistralConfigOption[] = [];
  initialized: Record<string, any> = {};
  /** What the session signs in with (`_auth/status`): decides what a refused credential needs. */
  credential?: Credential;
  /** The model the person's config.toml names: the overlay leaves it out, the session starts on it. */
  preferred?: string;
  closed = false;
  private bridge?: SessionMcp;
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
      "mistral",
      context.cwd,
      context.model,
      context.effort ?? "",
      context.permissionMode ?? "ask",
      ...(context.bot ? ["bot"] : []),
      ...(context.browser ? ["browser"] : []),
      ...(context.canvas ? ["canvas"] : []),
      ...(context.bots ? ["bots"] : []),
      ...(context.pullRequests ? ["pullRequests"] : []),
      ...(context.imports ? ["imports"] : []),
      ...(context.devices ? ["devices"] : []),
      ...(context.orchestra ? ["orchestra"] : []),
      ...(context.computers ? ["computers"] : []),
      ...(context.turn ? ["turn"] : []),
      ...(context.wallet?.servers.map((server) => `wallet:${server.name}`) ?? []),
    ].join("|");
  }
  get rpc() {
    return this.proc?.rpc;
  }
  /** Where Vibe keeps this process's sessions, children included (mistral-subagents.ts reads them). */
  get sessions() {
    return this.proc ? mistralSessions(this.proc.home.logs) : undefined;
  }
  async open() {
    const proc = await startMistral(this.context.cwd, { ...personEnvironment(), ...this.context.env });
    if (this.closed || this.context.signal.aborted) {
      await proc.dispose();
      throw new Error("The Mistral Vibe session was closed before it started");
    }
    this.proc = proc;
    this.preferred = proc.home.activeModel;
    proc.rpc.onExit = (error) => {
      if (this.closed) return;
      this.error = error;
      this.onFailure?.(error);
      this.onExit?.(error);
      void this.close();
    };
    proc.rpc.onMessage = (message) => {
      if (this.closed) return;
      const p = record(message.params);
      // Another session of the process (the child of a fork, one closed before): not this chat's.
      if (message.id === undefined && this.sessionId && p.sessionId && p.sessionId !== this.sessionId) return;
      if (this.sink) {
        this.sink(message);
        return;
      }
      const update = record(p.update).sessionUpdate;
      if (message.id === undefined) {
        if (update === "config_option_update") this.config = mistralConfig(record(p.update).configOptions);
        if (message.method !== "session/update" || !WORK.has(update)) return;
      }
      const bytes = Buffer.byteLength(JSON.stringify(message));
      if (this.buffered.length >= 4000 || this.bytes + bytes > 8_000_000) {
        const error = new Error("Mistral Vibe exceeded the idle activity buffer");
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
  /** Cadrega's tools for this turn: the bridge the session was given at its start, leased to this turn. */
  async mcpAccess(c: ProviderContext) {
    if (!c.browser && !c.canvas && !c.bots && !c.pullRequests && !c.imports && !c.devices && !c.orchestra && !c.computers && !c.turn) return {};
    if (!this.bridge) {
      const prepared = await SessionMcp.open(c, c.signal);
      if (!prepared) return {};
      this.bridge = prepared.bridge;
      this.bridge.onActivity = () => this.onContinuation?.();
      if (this.closed) await this.bridge.close();
      return prepared.access;
    }
    return this.bridge.attach(c, c.signal);
  }
  private async configure(configId: string, value: string) {
    const result = record(await this.rpc!.request("session/set_config_option", { sessionId: this.sessionId, configId, value }, 30_000));
    const config = mistralConfig(result.configOptions);
    if (config.length) this.config = config;
  }
  /**
   * Vibe's approval policy for Cadrega's mode (MISTRAL_VIBE_MODES), set and acknowledged: a new or
   * resumed session starts on accept-edits whatever the chat says. False: Vibe does not offer it.
   */
  async setMode(mode: PermissionMode): Promise<boolean> {
    if (!this.rpc || !this.sessionId || this.closed) return false;
    const native = (MISTRAL_VIBE_MODES as Record<string, string>)[mode];
    if (!native) return false;
    const option = mistralOption(this.config, "mode");
    if (option && !option.options.some((choice) => choice.value === native)) return false;
    if (option?.currentValue === native) return true;
    try {
      await this.configure("mode", native);
    } catch (error) {
      // A runtime without the `mode` option takes the ACP mode instead (it answers nothing to check).
      if (!(error instanceof RpcRequestError) || error.code !== -32602 || option) throw error;
      await this.rpc.request("session/set_mode", { sessionId: this.sessionId, modeId: native }, 30_000);
      return true;
    }
    return mistralOption(this.config, "mode")?.currentValue === native;
  }
  /** The chat's permissions while the session is kept: taken alive, or false (the core retires it). */
  async setPermissionMode(mode: PermissionMode) {
    return this.setMode(mode).catch(() => false);
  }
  /**
   * The chat's model and thinking level, set and acknowledged. No model: the one the person's Vibe
   * names, else the session's own. No effort: the model's own default.
   */
  async applyModel(model: string | undefined, effort: string | undefined) {
    if (!this.rpc || !this.sessionId) throw new Error("The Mistral Vibe session is not open");
    const option = mistralOption(this.config, "model");
    const offered = (value: string | undefined) => !!value && !!option?.options.some((choice) => choice.value === value);
    const target = model || (offered(this.preferred) ? this.preferred : undefined) || option?.currentValue;
    if (!target) throw new Error("Mistral Vibe did not report its model");
    if (option && !offered(target))
      throw new Error(`Mistral Vibe does not offer ${target} to this account. Refresh the models in Settings.`);
    if (option?.currentValue !== target) {
      await this.configure("model", target);
      if (mistralOption(this.config, "model")?.currentValue !== target) throw new Error("Mistral Vibe did not acknowledge the selected model");
    }
    this.model = target;
    if (effort) {
      const levels = mistralEfforts(mistralOption(this.config, "model")?.options.find((choice) => choice.value === target));
      const thinking = mistralOption(this.config, "thinking");
      const allowed = levels.length ? levels : (thinking?.options.map((choice) => choice.value) ?? []);
      if (!allowed.includes(effort)) throw new Error(`Mistral Vibe does not offer thinking level ${effort} for ${target}`);
      if (thinking?.currentValue !== effort) {
        await this.configure("thinking", effort);
        if (mistralOption(this.config, "thinking")?.currentValue !== effort)
          throw new Error("Mistral Vibe did not acknowledge the selected thinking level");
      }
    }
    this.effort = mistralOption(this.config, "thinking")?.currentValue ?? effort ?? "";
  }
  /** Model and effort changed while kept: tried alive, and what the session is on afterwards. */
  async setModel(selection: { model: string; effort?: string; fast?: boolean }) {
    await this.applyModel(selection.model, selection.effort).catch(() => {});
    return this.model ? { model: this.model, effort: this.effort } : undefined;
  }
  // Vibe's subagents (`agents.spawn`) run in the background of this process, and ACP says nothing
  // of them once they started: neither their end nor their answer (verified live on 3.2.4, 18 Dec
  // 2026: an idle session stays silent while its subagent works, and the answer reaches the model
  // with the next prompt). Their work and their end are read from Vibe's own store while the turn
  // runs (mistral-subagents.ts), but no session is kept for them: a subagent the model did not wait
  // for ends with the turn's process, and its row says its outcome was not observed
  // (mistral-normalizer.ts, types.ts `seal`).
  liveTasks() {
    return 0;
  }
  async stopTask(_taskId: string): Promise<void> {
    throw new Error("Mistral Vibe does not stop a single agent: stop the turn instead.");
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
        if (this.proc && this.sessionId && !this.error) await closeMistralSession(this.proc.rpc, this.sessionId);
        await this.bridge?.close();
      } finally {
        await this.proc?.dispose();
      }
    })());
  }
}
