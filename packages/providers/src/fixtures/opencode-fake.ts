import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * A stand-in for OpenCode 1.x in tests: the HTTP + SSE API answered in-process, and a stand-in
 * binary that only prints the ready line naming that server (and dumps its environment), then
 * sleeps until it is ended. Nothing of the person's OpenCode is ever run or read.
 */

export interface FakeRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: any;
  auth?: string;
}

export interface FakeEvent {
  type: string;
  properties: Record<string, any>;
}

const FAKE_BINARY = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "1.19.6"; exit 0; fi
if [ "$1" = "models" ]; then
  if [ -n "$FAKE_OPENCODE_MODELS" ]; then cat "$FAKE_OPENCODE_MODELS"; exit 0; fi
  echo "opencode/big-pickle"; exit 0
fi
if [ -n "$FAKE_OPENCODE_ENV_DIR" ]; then env > "$FAKE_OPENCODE_ENV_DIR/$$.env"; fi
if [ -n "$FAKE_OPENCODE_STDERR" ]; then echo "$FAKE_OPENCODE_STDERR" >&2; exit 1; fi
echo "opencode server listening on http://127.0.0.1:$FAKE_OPENCODE_PORT"
exec sleep 600
`;

/** A folder with the stand-in binary and a place for the environments it was started with. */
export async function fakeOpencodeHome() {
  const root = await mkdtemp(join(process.env.TMPDIR || "/tmp", "w9-opencode-fake-"));
  const binary = join(root, "opencode");
  await writeFile(binary, FAKE_BINARY, { mode: 0o755 });
  await chmod(binary, 0o755);
  const envs = join(root, "envs");
  await (await import("node:fs/promises")).mkdir(envs);
  const work = join(root, "work");
  await (await import("node:fs/promises")).mkdir(work);
  return {
    root,
    binary,
    envs,
    work,
    /** Each started process: its pid and the environment it saw. */
    async started(): Promise<Array<{ pid: number; env: Record<string, string> }>> {
      const out = [];
      for (const name of await readdir(envs)) {
        const text = await readFile(join(envs, name), "utf8");
        const env: Record<string, string> = {};
        // `env` prints NAME=value lines; a value may hold newlines (the JSON is one line).
        for (const line of text.split("\n")) {
          const at = line.indexOf("=");
          if (at > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(line.slice(0, at))) env[line.slice(0, at)] = line.slice(at + 1);
        }
        out.push({ pid: Number(name.replace(/\.env$/, "")), env });
      }
      return out;
    },
    dispose: () => rm(root, { recursive: true, force: true }),
  };
}

/**
 * A loopback MCP server (Streamable HTTP, JSON answers) with `count` tools whose descriptions weigh
 * `bytes` each: it lists them and records each call. Names `tool_<n>` unless given.
 */
export async function fakeMcpServer(count: number, bytes: number, names?: string[]) {
  const tools = Array.from({ length: count }, (_, index) => ({
    name: names?.[index] ?? `tool_${index}`,
    description: "d".repeat(bytes),
    inputSchema: { type: "object", properties: {} },
  }));
  const calls: Array<{ name: string; arguments: unknown; auth?: string }> = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method !== "POST") return void res.writeHead(405).end();
      const message = body ? JSON.parse(body) : {};
      if (message.id === undefined) return void res.writeHead(202).end();
      if (message.method === "tools/call") calls.push({ name: message.params?.name, arguments: message.params?.arguments, auth: req.headers.authorization });
      const result =
        message.method === "initialize"
          ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } }
          : message.method === "tools/list"
            ? { tools }
            : message.method === "tools/call"
              ? { content: [{ type: "text", text: `ran ${message.params?.name}` }] }
              : {};
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
    tools,
    calls,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Whether a process is still there (signal 0). */
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class FakeOpencode {
  private server: Server;
  port = 0;
  readonly requests: FakeRequest[] = [];
  private streams = new Set<ServerResponse>();
  private waiters: Array<{ test: () => boolean; resolve: () => void }> = [];
  private counter = 0;
  status: Record<string, { type: string }> = {};
  readonly sessions = new Map<string, { id: string; parentID?: string; title?: string; permission?: any[] }>();
  messages = new Map<string, Array<{ info: any; parts: any[] }>>();
  pendingPermissions: any[] = [];
  pendingQuestions: any[] = [];
  configProviders: any = {
    providers: [
      {
        id: "stub",
        models: {
          m1: { id: "m1", limit: { context: 100_000, input: 90_000, output: 4000 }, capabilities: { attachment: true, input: { image: true } } },
        },
      },
    ],
    default: { stub: "m1" },
  };
  mcp: Record<string, { status: string }> = { cadrega_canvas: { status: "connected" } };
  /** Called for each prompt_async, after its 204. */
  onPrompt?: (sessionID: string, body: any) => void | Promise<void>;
  onAbort?: (sessionID: string) => void;
  onPermissionReply?: (id: string, body: any) => void;
  onQuestionReply?: (id: string, body: any, rejected: boolean) => void;
  /** The fork answer: messages kept are copied under a new id. */
  onFork?: (sessionID: string, messageID?: string) => string;

  constructor() {
    this.server = createServer((req, res) => void this.handle(req, res));
  }
  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("fake opencode did not bind");
    this.port = address.port;
    return this;
  }
  async close() {
    for (const s of this.streams) s.destroy();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
  private stamp = 0n;
  id(prefix: string) {
    // Ascending like OpenCode's `Identifier.ascending` (and Cadrega's opencodeMessageId): six bytes,
    // twelve hex characters, of milliseconds × 4096 + a counter, so ids compare with Cadrega's by time.
    const now = BigInt(Date.now()) * 0x1000n;
    this.stamp = this.stamp >= now ? this.stamp + 1n : now;
    return `${prefix}_${(this.stamp & 0xffffffffffffn).toString(16).padStart(12, "0")}${String(++this.counter).padStart(14, "0")}`;
  }
  /** Pushes one event to every open `/event` stream. */
  emit(type: string, properties: Record<string, any> = {}) {
    const frame = `data: ${JSON.stringify({ id: this.id("evt"), type, properties })}\n\n`;
    for (const s of this.streams) s.write(frame);
  }
  /** Ends every open stream (a lost connection). */
  drop() {
    for (const s of this.streams) s.destroy();
    this.streams.clear();
  }
  get streamCount() {
    return this.streams.size;
  }
  until(test: () => boolean, ms = 5000) {
    if (test()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("fake opencode: waited too long")), ms);
      this.waiters.push({ test, resolve: () => (clearTimeout(timer), resolve()) });
    });
  }
  private wake() {
    for (const w of [...this.waiters]) if (w.test()) {
      this.waiters.splice(this.waiters.indexOf(w), 1);
      w.resolve();
    }
  }
  find(method: string, path: string | RegExp) {
    return this.requests.filter((r) => r.method === method && (typeof path === "string" ? r.path === path : path.test(r.path)));
  }

  /* --------------------------------------------- scripted assistant messages */

  /** An assistant message answering `parentID`, with its parts, streamed as OpenCode 1.19.6 does. */
  answer(sessionID: string, parentID: string, options: { text?: string; deltas?: string[]; finish?: string; tokens?: any; error?: any; parts?: any[]; idle?: boolean } = {}) {
    const id = this.id("msg");
    const info = { id, sessionID, role: "assistant", parentID, providerID: "stub", modelID: "m1", time: { created: Date.now() }, tokens: options.tokens };
    this.emit("message.updated", { sessionID, info });
    const parts: any[] = [];
    if (options.text !== undefined) {
      const partID = this.id("prt");
      this.emit("message.part.updated", { sessionID, part: { id: partID, sessionID, messageID: id, type: "text", text: "", time: { start: Date.now() } } });
      for (const delta of options.deltas ?? [options.text]) this.emit("message.part.delta", { sessionID, messageID: id, partID, field: "text", delta });
      const part = { id: partID, sessionID, messageID: id, type: "text", text: options.text, time: { start: Date.now(), end: Date.now() } };
      this.emit("message.part.updated", { sessionID, part });
      parts.push(part);
    }
    for (const p of options.parts ?? []) {
      const part = { id: this.id("prt"), sessionID, messageID: id, ...p };
      this.emit("message.part.updated", { sessionID, part });
      parts.push(part);
    }
    if (options.tokens) {
      const part = { id: this.id("prt"), sessionID, messageID: id, type: "step-finish", reason: options.finish ?? "stop", cost: 0, tokens: options.tokens };
      this.emit("message.part.updated", { sessionID, part });
    }
    const done = { ...info, time: { created: info.time.created, completed: Date.now() }, finish: options.finish ?? "stop", ...(options.error ? { error: options.error } : {}) };
    this.emit("message.updated", { sessionID, info: done });
    const list = this.messages.get(sessionID) ?? [];
    list.push({ info: done, parts });
    this.messages.set(sessionID, list);
    if (options.idle !== false) this.idle(sessionID);
    return id;
  }
  /** The user message's echo, as OpenCode persists a prompt. */
  echo(sessionID: string, messageID: string) {
    const info = { id: messageID, sessionID, role: "user", time: { created: Date.now() }, agent: "build", model: { providerID: "stub", modelID: "m1" } };
    this.emit("message.updated", { sessionID, info });
    this.emit("message.part.updated", { sessionID, part: { id: this.id("prt"), sessionID, messageID, type: "text", text: "the person's words" } });
    const list = this.messages.get(sessionID) ?? [];
    list.push({ info, parts: [] });
    this.messages.set(sessionID, list);
  }
  /**
   * An auto-compaction as OpenCode 1.19.6 writes it (`SessionCompaction.create` then `process`): its
   * request (a user message with a `compaction` part), the summary answering it (an assistant
   * `summary: true`, mode and agent `compaction`, streamed like any answer), `session.compacted`,
   * then its synthetic «Continue» user message. The session stays busy: the loop goes on.
   */
  compaction(sessionID: string, options: { summary?: string; compacted?: boolean } = {}) {
    const list = this.messages.get(sessionID) ?? [];
    const request = this.id("msg");
    const requestInfo = { id: request, sessionID, role: "user", agent: "build", model: { providerID: "stub", modelID: "m1" }, time: { created: Date.now() } };
    const compactionPart = { id: this.id("prt"), sessionID, messageID: request, type: "compaction", auto: true };
    this.emit("message.updated", { sessionID, info: requestInfo });
    this.emit("message.part.updated", { sessionID, part: compactionPart });
    list.push({ info: requestInfo, parts: [compactionPart] });
    const summary = this.id("msg");
    const words = options.summary ?? "## Objective\n- (none)\n\n## Work State\n- greeted\n\n## Next Move\n- wait";
    const base = { id: summary, sessionID, role: "assistant", parentID: request, mode: "compaction", agent: "compaction", summary: true, providerID: "stub", modelID: "m1", time: { created: Date.now() } };
    this.emit("message.updated", { sessionID, info: base });
    const reasoning = { id: this.id("prt"), sessionID, messageID: summary, type: "reasoning", text: "summarising", time: { start: Date.now(), end: Date.now() } };
    this.emit("message.part.updated", { sessionID, part: { ...reasoning, text: "", time: { start: Date.now() } } });
    this.emit("message.part.delta", { sessionID, messageID: summary, partID: reasoning.id, field: "text", delta: "summarising" });
    this.emit("message.part.updated", { sessionID, part: reasoning });
    const partID = this.id("prt");
    this.emit("message.part.updated", { sessionID, part: { id: partID, sessionID, messageID: summary, type: "text", text: "", time: { start: Date.now() } } });
    for (const delta of words.match(/[\s\S]{1,12}/g) ?? []) this.emit("message.part.delta", { sessionID, messageID: summary, partID, field: "text", delta });
    const text = { id: partID, sessionID, messageID: summary, type: "text", text: words, time: { start: Date.now(), end: Date.now() } };
    this.emit("message.part.updated", { sessionID, part: text });
    const step = { id: this.id("prt"), sessionID, messageID: summary, type: "step-finish", reason: "stop", cost: 0, tokens: { input: 900, output: 80, reasoning: 0, cache: { read: 0, write: 0 } } };
    this.emit("message.part.updated", { sessionID, part: step });
    const done = { ...base, time: { created: base.time.created, completed: Date.now() }, finish: "stop", tokens: step.tokens };
    this.emit("message.updated", { sessionID, info: done });
    list.push({ info: done, parts: [reasoning, text, step] });
    const follow = this.id("msg");
    const followInfo = { id: follow, sessionID, role: "user", agent: "build", model: { providerID: "stub", modelID: "m1" }, time: { created: Date.now() } };
    const followPart = { id: this.id("prt"), sessionID, messageID: follow, type: "text", synthetic: true, metadata: { compaction_continue: true }, text: "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed." };
    this.emit("message.updated", { sessionID, info: followInfo });
    this.emit("message.part.updated", { sessionID, part: followPart });
    list.push({ info: followInfo, parts: [followPart] });
    if (options.compacted !== false) this.emit("session.compacted", { sessionID });
    this.messages.set(sessionID, list);
    return { request, summary, follow };
  }
  busy(sessionID: string) {
    this.status[sessionID] = { type: "busy" };
    this.emit("session.status", { sessionID, status: { type: "busy" } });
  }
  idle(sessionID: string) {
    delete this.status[sessionID];
    this.emit("session.status", { sessionID, status: { type: "idle" } });
    this.emit("session.idle", { sessionID });
  }

  /* --------------------------------------------- the API */

  private json(res: ServerResponse, status: number, value?: unknown) {
    if (value === undefined) {
      res.writeHead(status).end();
      return;
    }
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  }
  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.port}`);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: any = undefined;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = raw;
    }
    const request: FakeRequest = { method: req.method ?? "GET", path: url.pathname, query: url.searchParams, body, auth: req.headers.authorization };
    this.requests.push(request);
    const path = url.pathname;
    let m: RegExpMatchArray | null;
    try {
      if (!req.headers.authorization?.startsWith("Basic ")) return this.json(res, 401, { error: "unauthorized" });
      if (path === "/global/health") return this.json(res, 200, { healthy: true, version: "1.19.6" });
      if (path === "/event") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write(`data: ${JSON.stringify({ type: "server.connected", properties: {} })}\n\n`);
        this.streams.add(res);
        res.on("close", () => this.streams.delete(res));
        return;
      }
      if (path === "/config/providers") return this.json(res, 200, this.configProviders);
      if (path === "/mcp" && req.method === "GET") return this.json(res, 200, this.mcp);
      if (path === "/session/status") return this.json(res, 200, this.status);
      if (path === "/permission" && req.method === "GET") return this.json(res, 200, this.pendingPermissions);
      if (path === "/question" && req.method === "GET") return this.json(res, 200, this.pendingQuestions);
      if (path === "/session" && req.method === "POST") {
        const id = this.id("ses");
        this.sessions.set(id, { id, ...(body ?? {}) });
        return this.json(res, 200, { id, title: body?.title ?? "", directory: url.searchParams.get("directory") });
      }
      if ((m = path.match(/^\/session\/([^/]+)$/))) {
        const id = decodeURIComponent(m[1]!);
        if (req.method === "GET") {
          const s = this.sessions.get(id);
          return s ? this.json(res, 200, s) : this.json(res, 404, { name: "NotFoundError" });
        }
        if (req.method === "PATCH") {
          const s = this.sessions.get(id) ?? { id };
          Object.assign(s, body ?? {});
          this.sessions.set(id, s);
          return this.json(res, 200, s);
        }
      }
      if ((m = path.match(/^\/session\/([^/]+)\/summarize$/))) {
        this.emit("session.compacted", { sessionID: decodeURIComponent(m[1]!) });
        return this.json(res, 200, true);
      }
      if ((m = path.match(/^\/session\/([^/]+)\/prompt_async$/))) {
        const id = decodeURIComponent(m[1]!);
        this.json(res, 204);
        setTimeout(() => void this.onPrompt?.(id, body), 5);
        return;
      }
      if ((m = path.match(/^\/session\/([^/]+)\/abort$/))) {
        const id = decodeURIComponent(m[1]!);
        this.json(res, 200, true);
        setTimeout(() => this.onAbort?.(id), 5);
        return;
      }
      if ((m = path.match(/^\/session\/([^/]+)\/message$/))) {
        const id = decodeURIComponent(m[1]!);
        const all = this.messages.get(id) ?? [];
        const limit = Number(url.searchParams.get("limit") || 0);
        return this.json(res, 200, limit ? all.slice(-limit) : all);
      }
      if ((m = path.match(/^\/session\/([^/]+)\/fork$/))) {
        const id = decodeURIComponent(m[1]!);
        const fork = this.onFork?.(id, body?.messageID) ?? this.id("ses");
        return this.json(res, 200, { id: fork, title: "fork" });
      }
      if ((m = path.match(/^\/permission\/([^/]+)\/reply$/))) {
        const id = decodeURIComponent(m[1]!);
        this.json(res, 200, true);
        setTimeout(() => this.onPermissionReply?.(id, body), 5);
        return;
      }
      if ((m = path.match(/^\/question\/([^/]+)\/(reply|reject)$/))) {
        const id = decodeURIComponent(m[1]!);
        this.json(res, 200, true);
        setTimeout(() => this.onQuestionReply?.(id, body, m![2] === "reject"), 5);
        return;
      }
      return this.json(res, 404, { name: "NotFound", path });
    } finally {
      this.wake();
    }
  }
}
