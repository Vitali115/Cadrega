import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { delimiter, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ListToolsRequestSchema, ResultSchema, type Notification, type Request } from "@modelcontextprotocol/sdk/types.js";
import { scrubSecrets } from "../../../shared/src/secrets";
import { personEnvironment } from "../../../shared/src/person-environment";
import { withNodeRuntimeEnv } from "../../../shared/src/processes";
import { HOST_CAPABILITIES } from "./capabilities";
import type { WalletConnectionRecord } from "@cadrega/contracts";
import { fillSecrets, rpcError } from "./protocol";
import type { WalletStore } from "./store";

/**
 * A package writes `node`, and should run on a computer without one: Cadrega carries its own runtime.
 * The person's comes first, since a server may have native modules built for it. Its environment
 * stays narrow and explicit (the SDK's few variables, the server's own, its secrets); the one thing
 * of the person's it is given is their PATH (unless the server names its own), where `node`, `npx`
 * and `uvx` are found (packages/shared/src/person-environment.ts): the core's own PATH is the system's.
 */
export function runnable(command: string, env: Record<string, string>) {
  // ONE PATH per server: its own when it names one, else the person's; the same looked in for `node`
  // and given to the start.
  const path = env.PATH ?? personEnvironment().PATH ?? "";
  const effective = { ...env, PATH: path };
  if (command !== "node" || path.split(delimiter).some((directory) => directory && existsSync(join(directory, "node")))) return { command, env: effective };
  return { command: process.execPath, env: withNodeRuntimeEnv(effective) };
}

const IDLE_MS = 10 * 60_000;
const SESSIONS_PER_CONNECTION = 32;
const CHILDREN = 16;
/** A tool may run long; its session still has the provider's own timeout. */
const CALL_TIMEOUT_MS = 30 * 60_000;
const START_TIMEOUT_MS = 60_000;

type Child = { key: string; client: Client; lastUsed: number; busy: number; stderr: () => string };
type Facade = { connectionId: string; key: string; server: Server; transport: StreamableHTTPServerTransport };
type LocalUiCall = (connection: WalletConnectionRecord, tool: string, args: unknown, result: unknown) => Promise<void>;
type Extra = { signal: AbortSignal; sendNotification(notification: never): Promise<void> };

/**
 * A stdio server the Wallet starts itself, so that its keys stay out of the
 * provider's process tree, exposed on the same HTTP route as a remote one. One
 * child per connection and folder, because a server may read its working
 * directory. It stops when idle and starts again on the next call: the provider's
 * session lives on the facade, not in the child.
 */
export class WalletStdioPool {
  private children = new Map<string, Promise<Child>>();
  /** Still shaking hands: closing it now is what makes the start give up, rather than a minute's wait. */
  private starting = new Map<string, Client>();
  private sessions = new Map<string, Facade>();
  private sweeper: NodeJS.Timeout;
  private closed = false;

  constructor(
    private store: WalletStore,
    private onFailure: (connectionId: string, message: string) => void,
  ) {
    this.sweeper = setInterval(() => void this.sweep(), 60_000);
    this.sweeper.unref();
  }

  /** A child answering a call is not idle, however long the call has been running. */
  async sweep(now = Date.now()) {
    for (const [key, child] of this.children) {
      const live = await child.catch(() => undefined);
      if (live && !live.busy && now - live.lastUsed > IDLE_MS) await this.stop(key);
    }
  }
  private async stop(key: string) {
    const child = this.children.get(key);
    this.children.delete(key);
    await this.starting.get(key)?.close().catch(() => {});
    const live = await child?.catch(() => undefined);
    await live?.client.close().catch(() => {});
  }

  /** Only ours: the Wallet's values and the small set of variables the SDK passes. */
  private async start(connection: WalletConnectionRecord, cwd: string, key: string): Promise<Child> {
    if (connection.transport.kind !== "stdio") throw new Error("Not a local server");
    if (this.children.size > CHILDREN) throw new Error("Too many local servers are running.");
    const { values } = await this.store.secrets(connection.id);
    const env = {
      ...connection.transport.env,
      ...Object.fromEntries(
        Object.entries(values ?? {})
          .filter(([name]) => name.startsWith("env:"))
          .map(([name, value]) => [name.slice(4), value]),
      ),
    };
    const transport = new StdioClientTransport({
      ...runnable(connection.transport.command, env),
      args: connection.transport.args.map((arg) => fillSecrets(arg, values)),
      cwd,
      stderr: "pipe",
    });
    let tail = "";
    const client = new Client({ name: "cadrega-wallet", version: "1.0.0" }, { capabilities: HOST_CAPABILITIES });
    client.fallbackNotificationHandler = async (notification: Notification) => {
      for (const facade of this.sessions.values())
        if (facade.key === key) await facade.server.notification(notification as never).catch(() => {});
    };
    client.onclose = () => {
      void this.forget(key, client);
    };
    const child: Child = { key, client, lastUsed: Date.now(), busy: 0, stderr: () => tail };
    this.starting.set(key, client);
    const connecting = client.connect(transport, { timeout: START_TIMEOUT_MS });
    transport.stderr?.on("data", (chunk) => {
      tail = (tail + chunk).slice(-1500);
    });
    try {
      await connecting;
    } finally {
      if (this.starting.get(key) === client) this.starting.delete(key);
    }
    return child;
  }
  private async forget(key: string, client: Client) {
    const current = await this.children.get(key)?.catch(() => undefined);
    if (current?.client === client) this.children.delete(key);
  }
  private child(connection: WalletConnectionRecord, cwd: string) {
    const key = `${connection.id}\n${cwd}`;
    let child = this.children.get(key);
    if (!child) {
      child = this.start(connection, cwd, key);
      this.children.set(key, child);
      const started = child;
      child.catch((error) => {
        // Not ours any more: it was stopped on purpose, and a newer one may hold this key.
        if (this.children.get(key) !== started) return;
        this.children.delete(key);
        this.onFailure(connection.id, `The local server could not start: ${scrubSecrets(String(error?.message ?? error)).slice(0, 400)}`);
      });
    }
    return child;
  }
  private async using<T>(connection: WalletConnectionRecord, cwd: string, work: (client: Client) => Promise<T>) {
    const child = await this.child(connection, cwd);
    child.busy++;
    try {
      return await work(child.client);
    } finally {
      child.busy--;
      child.lastUsed = Date.now();
    }
  }

  private openFacade(connection: WalletConnectionRecord, cwd: string, blocked: () => { has(name: string): boolean }, capabilities: { tools?: object } & Record<string, unknown>, info: { name: string; version: string }, onUiCall: LocalUiCall | undefined) {
    const key = `${connection.id}\n${cwd}`;
    const server = new Server(info, { capabilities });
    // The SDK refuses a handler for a capability the server does not have.
    if (capabilities.tools)
      server.setRequestHandler(ListToolsRequestSchema, async (request) => {
        const list = await this.using(connection, cwd, (client) => client.listTools(request.params));
        const hidden = blocked();
        return { ...list, tools: list.tools.filter((tool) => !hidden.has(tool.name)) };
      });
    server.fallbackRequestHandler = async (request: Request, extra: unknown) => {
      const { signal, sendNotification } = extra as Extra;
      const progressToken = (request.params as { _meta?: { progressToken?: string | number } } | undefined)?._meta?.progressToken;
      const answer = await this.using(connection, cwd, (client) =>
        client.request(request as never, ResultSchema, {
          timeout: CALL_TIMEOUT_MS,
          maxTotalTimeout: CALL_TIMEOUT_MS,
          signal,
          ...(progressToken === undefined
            ? {}
            : {
                resetTimeoutOnProgress: true,
                // The client numbers progress itself: this puts back the token the provider asked with.
                onprogress: (progress) => void sendNotification({ method: "notifications/progress", params: { ...progress, progressToken } } as never).catch(() => {}),
              }),
        }),
      );
      // A tool with a page: as on the remote route, kept for the page, and the answer goes on unchanged.
      const called = request.method === "tools/call" ? (request.params as { name?: string; arguments?: unknown }) : undefined;
      const current = this.store.get(connection.id) ?? connection;
      if (called?.name && onUiCall && current.tools.find((tool) => tool.name === called.name)?.ui?.resourceUri) await onUiCall(current, called.name, called.arguments, answer).catch(() => {});
      return answer;
    };
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        this.sessions.set(id, facade);
        this.trim(connection.id);
      },
      onsessionclosed: (id) => {
        this.sessions.delete(id);
      },
    });
    const facade: Facade = { connectionId: connection.id, key, server, transport };
    transport.onclose = () => {
      if (transport.sessionId) this.sessions.delete(transport.sessionId);
    };
    return facade;
  }
  /** Sessions of a provider that went away without saying so. */
  private trim(connectionId: string) {
    const own = [...this.sessions.entries()].filter(([, facade]) => facade.connectionId === connectionId);
    for (const [id, facade] of own.slice(0, Math.max(0, own.length - SESSIONS_PER_CONNECTION))) {
      this.sessions.delete(id);
      void facade.server.close().catch(() => {});
    }
  }

  async handle(connection: WalletConnectionRecord, chatFolder: string, req: IncomingMessage, res: ServerResponse, body: unknown, blocked: () => { has(name: string): boolean }, onUiCall?: LocalUiCall) {
    const cwd = (connection.transport.kind === "stdio" && connection.transport.cwd) || chatFolder;
    const sessionId = req.headers["mcp-session-id"];
    if (typeof sessionId === "string") {
      const facade = this.sessions.get(sessionId);
      if (!facade || facade.connectionId !== connection.id) {
        // The spec's word for a session that ended: the client opens a new one.
        res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify(rpcError(null, -32001, "Session not found")));
        return;
      }
      await facade.transport.handleRequest(req, res, body);
      return;
    }
    if (req.method !== "POST" || !isInitialize(body)) {
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify(rpcError(null, -32000, "Open a session first")));
      return;
    }
    let child: Child;
    try {
      child = await this.child(connection, cwd);
      child.lastUsed = Date.now();
    } catch (error) {
      const id = (body as { id?: string | number }).id ?? null;
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify(rpcError(id, -32002, `The local server could not start: ${scrubSecrets(String((error as Error)?.message ?? error)).slice(0, 400)}`)),
      );
      return;
    }
    const facade = this.openFacade(connection, cwd, blocked, (child.client.getServerCapabilities() ?? {}) as Record<string, unknown>, child.client.getServerVersion() ?? { name: connection.slug, version: "1.0.0" }, onUiCall);
    await facade.server.connect(facade.transport);
    await facade.transport.handleRequest(req, res, body);
  }

  /** The connection changed or went away: its keys may be different now. */
  async evict(connectionId: string) {
    for (const [id, facade] of [...this.sessions])
      if (facade.connectionId === connectionId) {
        this.sessions.delete(id);
        await facade.server.close().catch(() => {});
      }
    await Promise.all(
      [...this.children.keys()].filter((key) => key.startsWith(`${connectionId}\n`)).map((key) => this.stop(key)),
    );
  }
  running() {
    return this.children.size;
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.sweeper);
    await Promise.all([...this.sessions.values()].map((facade) => facade.server.close().catch(() => {})));
    this.sessions.clear();
    await Promise.all([...this.children.keys()].map((key) => this.stop(key)));
  }
}

const isInitialize = (body: unknown) => !Array.isArray(body) && (body as { method?: string } | undefined)?.method === "initialize";
