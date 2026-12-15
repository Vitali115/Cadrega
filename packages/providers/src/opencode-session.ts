import { realpath } from "node:fs/promises";
import { personEnvironment } from "../../shared/src/person-environment";
import type { ProviderContext, SessionRuntime } from "./types";
import { SessionMcp } from "./session-mcp";
import { OpenCodeClient, type OpenCodeEvent, type OpenCodeEventStream } from "./opencode-client";
import { findOpencodeBinary, OpenCodeServer } from "./opencode-runtime";
import { AntigravityMcpGate } from "./antigravity-mcp-gate";
import {
  OPENCODE_EAGER_BYTES,
  opencodeGatedServers,
  opencodeGateInstruction,
  opencodeGateServers,
  opencodeMcpConfig,
  opencodeMcpServers,
  splitOpencodeModel,
} from "./opencode-protocol";

/** What the catalog says of the model a session runs: its window, its input limit, whether it sees images. */
export interface OpenCodeModelInfo {
  capacity: number | null;
  effectiveLimit: number | null;
  images: boolean;
  /** The provider is not among those OpenCode can run (not connected, not configured). */
  unavailable?: boolean;
}

/** The message shown when OpenCode is not on this Mac. */
export const OPENCODE_MISSING =
  "OpenCode non è installato su questo Mac: installalo da opencode.ai (o imposta CADREGA_OPENCODE_BINARY) e aggiorna i modelli in Impostazioni.";

/**
 * One Cadrega chat's OpenCode: its own `opencode serve` (the MCP registry of a process is the
 * process's, so two chats never share one and a Bearer token never crosses chats), the event
 * stream of its directory, and the bridge that keeps Cadrega's MCP URLs stable for the process.
 */
export class OpenCodeSession implements SessionRuntime {
  readonly key: string;
  server?: OpenCodeServer;
  client?: OpenCodeClient;
  sessionId = "";
  directory = "";
  /** MCP server names the session knows: Cadrega's own and the person's (`GET /mcp`). */
  readonly servers = new Set<string>();
  /** Servers reached through `cadrega_tools`, never declared to the model (antigravity-mcp-gate.ts). */
  held: string[] = [];
  closed = false;
  private stream?: OpenCodeEventStream;
  private bridge?: SessionMcp;
  private gate?: AntigravityMcpGate;
  private sink?: (event: OpenCodeEvent) => void;
  private buffered: OpenCodeEvent[] = [];
  private bytes = 0;
  private error?: Error;
  private closing?: Promise<void>;
  private models = new Map<string, Promise<OpenCodeModelInfo>>();
  /** Child sessions of the root and whether each is busy, across turns. */
  private children = new Map<string, boolean>();
  onFailure?: (error: Error) => void;
  /** The stream came back after a loss: what was missed is read back by the turn. */
  onReconnect?: () => void;
  onExit?: (error?: Error) => void;
  onContinuation?: () => void;
  constructor(readonly context: ProviderContext) {
    this.key = [
      "opencode",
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
      ...(context.turn ? ["turn"] : []),
      ...(context.wallet?.servers.map((s) => `wallet:${s.name}`) ?? []),
      ...(context.bot ? ["bot"] : []),
    ].join("|");
  }

  private fail(error: Error) {
    if (this.closed) return;
    this.error = error;
    this.onFailure?.(error);
    this.onExit?.(error);
    void this.close();
  }

  /** The person's OpenCode, started for this chat with Cadrega's MCP servers, its stream open. */
  async open(c: ProviderContext = this.context) {
    const env = { ...personEnvironment(), ...c.env };
    const binary = await findOpencodeBinary(env);
    if (!binary) throw new Error(OPENCODE_MISSING);
    // OpenCode's instances are keyed by the real path (/private/tmp, not /tmp): one spelling only.
    this.directory = await realpath(c.cwd);
    const access = await this.mcpAccess(c);
    const offered = opencodeMcpServers({ ...access, ...(c.wallet ? { wallet: c.wallet } : {}) });
    const servers = await this.mcpServers(offered, c.signal);
    for (const server of [...offered, ...servers]) this.servers.add(server.name);
    const server = await OpenCodeServer.start({
      binary,
      cwd: this.directory,
      env,
      config: opencodeMcpConfig(servers),
      signal: c.signal,
    });
    if (this.closed || c.signal.aborted) {
      await server.close();
      throw new Error("OpenCode session was closed before it started");
    }
    this.server = server;
    server.onExit = (error) => this.fail(error);
    this.client = new OpenCodeClient({ baseUrl: server.url, password: server.password, directory: this.directory });
    this.stream = this.client.events({
      onEvent: (event) => this.dispatch(event),
      onOpen: (reconnected) => {
        if (reconnected) this.onReconnect?.();
      },
      onEnd: (error) => this.fail(new Error(`OpenCode's event stream was lost: ${error.message}`)),
    });
    await this.stream.start();
    // The person's own servers too, so their tools read as MCP; never fatal.
    try {
      const status = await this.client.mcpStatus(c.signal);
      for (const name of Object.keys(status ?? {})) this.servers.add(name);
    } catch {
      /* the list is a nicety: Cadrega's names are known already */
    }
  }

  private dispatch(event: OpenCodeEvent) {
    if (this.closed) return;
    const p = event.properties;
    // Children of the root, busy or not, for `liveTasks` across turns.
    if ((event.type === "session.created" || event.type === "session.updated") && p.info?.parentID) {
      const parent = p.info.parentID;
      if (parent === this.sessionId || this.children.has(parent))
        if (!this.children.has(p.info.id)) this.children.set(p.info.id, false);
    }
    if (event.type === "session.status" && this.children.has(p.sessionID)) this.children.set(p.sessionID, p.status?.type !== "idle");
    if (event.type === "session.idle" && this.children.has(p.sessionID)) this.children.set(p.sessionID, false);
    if (this.sink) {
      this.sink(event);
      return;
    }
    if (event.type === "server.heartbeat" || event.type === "server.connected" || event.type === "plugin.added") return;
    const bytes = Buffer.byteLength(JSON.stringify(event));
    if (this.buffered.length >= 4000 || this.bytes + bytes > 8_000_000) {
      this.fail(new Error("OpenCode exceeded the idle activity buffer"));
      return;
    }
    this.buffered.push(event);
    this.bytes += bytes;
    this.onContinuation?.();
  }
  attach(sink: (event: OpenCodeEvent) => void) {
    if (this.error) throw this.error;
    this.sink = sink;
    const buffered = this.buffered.splice(0);
    this.bytes = 0;
    for (const event of buffered) sink(event);
  }
  detach() {
    this.sink = undefined;
    this.bridge?.pause();
  }

  /**
   * The servers OpenCode declares whole, and the gate to the others: OpenCode sends every schema it
   * is given with every request (opencode-protocol.ts `OPENCODE_EAGER_BYTES`).
   */
  private async mcpServers(offered: ReturnType<typeof opencodeMcpServers>, signal: AbortSignal) {
    if (!offered.length) return offered;
    const planned = await AntigravityMcpGate.open(opencodeGateServers(offered), signal, OPENCODE_EAGER_BYTES);
    this.gate = planned.gate;
    this.held = planned.gate?.heldServers() ?? [];
    if (this.closed) await this.gate?.close();
    return planned.gate ? opencodeGatedServers(planned.servers) : offered;
  }
  /** What the model must know of the servers behind the gate, for the prompt's system text. */
  gateInstruction() {
    return opencodeGateInstruction(this.held);
  }

  async mcpAccess(c: ProviderContext) {
    // A core MCP session belongs to one turn's token: the gate connects anew for each turn.
    this.gate?.turn();
    if (!c.browser && !c.canvas && !c.bots && !c.pullRequests && !c.imports && !c.devices && !c.orchestra && !c.computers && !c.turn) return {};
    if (!this.bridge) {
      const prepared = await SessionMcp.open(c, c.signal);
      if (!prepared) return {};
      this.bridge = prepared.bridge;
      this.bridge.onActivity = () => this.onContinuation?.();
      return prepared.access;
    }
    return this.bridge.attach(c, c.signal);
  }

  /** The model's limits and image input, from the connected providers (`GET /config/providers`), once. */
  modelInfo(model: string, signal?: AbortSignal): Promise<OpenCodeModelInfo> {
    const unknown: OpenCodeModelInfo = { capacity: null, effectiveLimit: null, images: true };
    const selected = splitOpencodeModel(model);
    if (!selected || !this.client) return Promise.resolve(unknown);
    let info = this.models.get(model);
    if (!info) {
      info = this.client.configProviders(signal).then(
        (answer) => {
          const providers = Array.isArray(answer?.providers) ? answer.providers : [];
          const provider = providers.find((p: any) => p?.id === selected.providerID);
          if (!provider) return { ...unknown, unavailable: providers.length > 0 };
          const models = provider.models && typeof provider.models === "object" ? provider.models : {};
          const entry = Array.isArray(models) ? models.find((m: any) => m?.id === selected.modelID) : models[selected.modelID];
          if (!entry) return unknown;
          const limit = entry.limit ?? {};
          const capabilities = entry.capabilities ?? {};
          const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
          return {
            capacity: number(limit.context),
            effectiveLimit: number(limit.input),
            // Said yes either way: images. Said no: none. Not said: sent, OpenCode drops what a model cannot read.
            images:
              capabilities.input?.image === true || capabilities.attachment === true
                ? true
                : !(capabilities.input?.image === false || capabilities.attachment === false),
          };
        },
        () => unknown,
      );
      this.models.set(model, info);
    }
    return info;
  }

  /** Children still busy: a kept session goes on running them. */
  liveTasks() {
    return [...this.children.values()].filter(Boolean).length;
  }
  async stopTask(id: string): Promise<void> {
    if (!this.client || !this.children.has(id)) throw new Error("OpenCode does not know this sub-agent");
    await this.client.abort(id);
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
        await this.stream?.close();
        await this.gate?.close();
        await this.bridge?.close();
      } finally {
        await this.server?.close();
      }
    })());
  }
}
