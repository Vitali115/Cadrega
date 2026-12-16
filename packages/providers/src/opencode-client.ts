/**
 * OpenCode 1.x's HTTP + SSE wire, and nothing else: Basic auth, `?directory=`, typed calls, the
 * event stream with its heartbeat watchdog and reconnection. No SDK, no dependency. The normalizer
 * and the session only ever see `OpenCodeEvent`s and these calls: an OpenCode 2 client (`/api/*`)
 * can stand beside this file without touching them.
 */

/** One event of `GET /event`: `{id?, type, properties}`. */
export interface OpenCodeEvent {
  id?: string;
  type: string;
  properties: Record<string, any>;
}

export type OpenCodeRule = { permission: string; pattern: string; action: "allow" | "deny" | "ask" };

export interface OpenCodePromptBody {
  messageID?: string;
  model?: { providerID: string; modelID: string };
  agent?: string;
  noReply?: boolean;
  system?: string;
  variant?: string;
  tools?: Record<string, boolean>;
  parts: Array<Record<string, unknown>>;
}

/** A non-2xx answer: its status and a bounded body (never echoed with credentials). */
export class OpenCodeHttpError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`OpenCode ${method} ${path} answered HTTP ${status}${body ? `: ${body.slice(0, 300)}` : ""}`);
    this.name = "OpenCodeHttpError";
  }
}

/** The most of one answer read (a session's message page, `/provider` is multi-MB). */
const MAX_ANSWER_BYTES = 64 * 1024 * 1024;
/** The most one SSE frame may hold before the stream is dropped as broken. */
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

async function bounded(response: Response, max = MAX_ANSWER_BYTES) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error("OpenCode answer exceeded its size limit");
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

/**
 * An SSE parser over arbitrary chunk boundaries (`\n`, `\r\n` or `\r`): `data:` lines joined with a
 * newline, comments (`:` heartbeats of proxies) and other fields ignored, one frame per blank line.
 */
export class SseParser {
  private buffer = "";
  private data: string[] = [];
  private bytes = 0;
  feed(chunk: string): string[] {
    this.buffer += chunk;
    const frames: string[] = [];
    for (;;) {
      const match = /\r\n|\r|\n/.exec(this.buffer);
      if (!match) break;
      // A lone CR at the very end may be the first half of a CRLF still to come.
      if (match[0] === "\r" && match.index === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      if (line === "") {
        if (this.data.length) frames.push(this.data.join("\n"));
        this.data = [];
        this.bytes = 0;
        continue;
      }
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") {
        this.bytes += value.length;
        if (this.bytes > MAX_FRAME_BYTES) throw new Error("OpenCode event exceeded its size limit");
        this.data.push(value);
      }
    }
    if (this.buffer.length > MAX_FRAME_BYTES) throw new Error("OpenCode event line exceeded its size limit");
    return frames;
  }
}

/** A frame's event, or undefined for anything that is not one (never thrown: one bad frame is skipped). */
export function opencodeEventOf(frame: string): OpenCodeEvent | undefined {
  try {
    const value = JSON.parse(frame);
    // `/global/event` wraps each event: `{directory, payload}`.
    const event = value && typeof value === "object" && value.payload && typeof value.payload === "object" ? value.payload : value;
    if (!event || typeof event.type !== "string") return undefined;
    return {
      ...(typeof event.id === "string" ? { id: event.id } : {}),
      type: event.type,
      properties: event.properties && typeof event.properties === "object" ? event.properties : {},
    };
  } catch {
    return undefined;
  }
}

export interface OpenCodeClientOptions {
  baseUrl: string;
  password: string;
  /** The instance every call is scoped to: an absolute real path. */
  directory: string;
  fetch?: typeof fetch;
}

export class OpenCodeClient {
  readonly baseUrl: string;
  readonly directory: string;
  private password: string;
  private fetcher: typeof fetch;
  constructor(options: OpenCodeClientOptions) {
    const url = new URL(options.baseUrl);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
      throw new Error("OpenCode is only reached on this Mac's loopback");
    this.baseUrl = url.origin;
    this.directory = options.directory;
    this.password = options.password;
    this.fetcher = options.fetch ?? fetch;
  }
  get authorization() {
    return `Basic ${Buffer.from(`opencode:${this.password}`).toString("base64")}`;
  }
  url(path: string, query: Record<string, string | number | undefined> = {}) {
    const url = new URL(path, this.baseUrl);
    url.searchParams.set("directory", this.directory);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    return url;
  }
  async request<T = unknown>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    options: { body?: unknown; query?: Record<string, string | number | undefined>; signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    const signals = [AbortSignal.timeout(options.timeoutMs ?? 30_000), ...(options.signal ? [options.signal] : [])];
    const response = await this.fetcher(this.url(path, options.query), {
      method,
      headers: {
        Authorization: this.authorization,
        Accept: "application/json",
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      redirect: "error",
      signal: AbortSignal.any(signals),
    });
    const text = await bounded(response);
    if (!response.ok) throw new OpenCodeHttpError(method, path, response.status, text.slice(0, 2000));
    if (!text.trim()) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`OpenCode ${method} ${path} did not answer JSON`);
    }
  }
  /* ------------------------------------------------------------ typed calls */
  health() {
    return this.request<{ healthy: boolean; version: string }>("GET", "/global/health");
  }
  configProviders(signal?: AbortSignal) {
    return this.request<{ providers: any[]; default: Record<string, string> }>("GET", "/config/providers", { signal, timeoutMs: 60_000 });
  }
  providers(signal?: AbortSignal) {
    return this.request<{ all: any[]; default: Record<string, string>; connected: string[] }>("GET", "/provider", { signal, timeoutMs: 60_000 });
  }
  agents() {
    return this.request<any[]>("GET", "/agent");
  }
  createSession(body: { parentID?: string; title?: string; permission?: OpenCodeRule[] }, signal?: AbortSignal) {
    return this.request<{ id: string; [key: string]: any }>("POST", "/session", { body, signal });
  }
  getSession(id: string, signal?: AbortSignal) {
    return this.request<{ id: string; parentID?: string; permission?: OpenCodeRule[]; [key: string]: any }>("GET", `/session/${encodeURIComponent(id)}`, { signal });
  }
  updateSession(id: string, body: { title?: string; permission?: OpenCodeRule[] }, signal?: AbortSignal) {
    return this.request<any>("PATCH", `/session/${encodeURIComponent(id)}`, { body, signal });
  }
  sessionStatus(signal?: AbortSignal) {
    return this.request<Record<string, { type: string; [key: string]: any }>>("GET", "/session/status", { signal });
  }
  messages(id: string, limit?: number, signal?: AbortSignal) {
    return this.request<Array<{ info: any; parts: any[] }>>("GET", `/session/${encodeURIComponent(id)}/message`, { query: { limit }, signal, timeoutMs: 60_000 });
  }
  children(id: string, signal?: AbortSignal) {
    return this.request<any[]>("GET", `/session/${encodeURIComponent(id)}/children`, { signal });
  }
  todo(id: string) {
    return this.request<any[]>("GET", `/session/${encodeURIComponent(id)}/todo`);
  }
  diff(id: string, messageID?: string) {
    return this.request<any[]>("GET", `/session/${encodeURIComponent(id)}/diff`, { query: { messageID } });
  }
  /** Fire and forget: 204 once the user message is persisted; the run streams on `/event`. */
  promptAsync(id: string, body: OpenCodePromptBody, signal?: AbortSignal) {
    return this.request<void>("POST", `/session/${encodeURIComponent(id)}/prompt_async`, { body, signal, timeoutMs: 60_000 });
  }
  summarize(id: string, model: { providerID: string; modelID: string }, signal?: AbortSignal) {
    return this.request<boolean>("POST", `/session/${encodeURIComponent(id)}/summarize`, {
      body: { ...model, auto: false }, signal, timeoutMs: 300_000,
    });
  }
  abort(id: string, signal?: AbortSignal) {
    return this.request<boolean>("POST", `/session/${encodeURIComponent(id)}/abort`, { signal, timeoutMs: 10_000 });
  }
  fork(id: string, messageID?: string, signal?: AbortSignal) {
    return this.request<{ id: string; [key: string]: any }>("POST", `/session/${encodeURIComponent(id)}/fork`, {
      body: messageID ? { messageID } : {},
      signal,
      timeoutMs: 60_000,
    });
  }
  pendingPermissions(signal?: AbortSignal) {
    return this.request<any[]>("GET", "/permission", { signal });
  }
  replyPermission(requestID: string, reply: "once" | "always" | "reject", message?: string) {
    return this.request<boolean>("POST", `/permission/${encodeURIComponent(requestID)}/reply`, {
      body: { reply, ...(message ? { message } : {}) },
    });
  }
  pendingQuestions(signal?: AbortSignal) {
    return this.request<any[]>("GET", "/question", { signal });
  }
  replyQuestion(requestID: string, answers: string[][]) {
    return this.request<boolean>("POST", `/question/${encodeURIComponent(requestID)}/reply`, { body: { answers } });
  }
  rejectQuestion(requestID: string) {
    return this.request<boolean>("POST", `/question/${encodeURIComponent(requestID)}/reject`);
  }
  mcpStatus(signal?: AbortSignal) {
    return this.request<Record<string, { status: string; error?: string }>>("GET", "/mcp", { signal });
  }
  addMcp(name: string, config: Record<string, unknown>) {
    return this.request<Record<string, { status: string; error?: string }>>("POST", "/mcp", { body: { name, config } });
  }
  connectMcp(name: string) {
    return this.request<boolean>("POST", `/mcp/${encodeURIComponent(name)}/connect`);
  }
  /** The live event stream of this directory's instance. */
  events(handlers: OpenCodeStreamHandlers, options?: OpenCodeStreamOptions) {
    return new OpenCodeEventStream(this, this.fetcher, handlers, options);
  }
}

export interface OpenCodeStreamHandlers {
  onEvent(event: OpenCodeEvent): void;
  /** Connected (again, when `reconnected`): what was missed must be read back by the caller. */
  onOpen?(reconnected: boolean): void;
  /** Lost, and a reconnection is being tried. */
  onDrop?(error: Error): void;
  /** Gone for good: every reconnection failed. Never called after `close()`. */
  onEnd?(error: Error): void;
}
export interface OpenCodeStreamOptions {
  /** Silence longer than this is a dead stream (OpenCode beats every 10 s). */
  heartbeatMs?: number;
  /** Waits between reconnection attempts; past the last, the stream ends. */
  backoff?: number[];
}

/** `GET /event` held open: heartbeat watchdog, reconnection with backoff, clean close. */
export class OpenCodeEventStream {
  private controller?: AbortController;
  private closed = false;
  private opened = false;
  private watchdog?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private readonly heartbeatMs: number;
  private readonly backoff: number[];
  constructor(
    private client: OpenCodeClient,
    private fetcher: typeof fetch,
    private handlers: OpenCodeStreamHandlers,
    options: OpenCodeStreamOptions = {},
  ) {
    this.heartbeatMs = options.heartbeatMs ?? 30_000;
    this.backoff = options.backoff ?? [250, 1000, 2500, 5000];
  }
  /** Resolves once the first connection answered (its headers), rejects if it never could. */
  start(): Promise<void> {
    let ready!: () => void, refused!: (error: Error) => void;
    const first = new Promise<void>((resolve, reject) => {
      ready = resolve;
      refused = reject;
    });
    this.running = this.loop(ready, refused);
    return first;
  }
  private arm() {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.controller?.abort(new Error("OpenCode event stream went silent")), this.heartbeatMs);
    this.watchdog.unref?.();
  }
  private async loop(ready: () => void, refused: (error: Error) => void) {
    let attempt = 0;
    while (!this.closed) {
      const controller = (this.controller = new AbortController());
      let error: Error;
      try {
        const response = await this.fetcher(this.client.url("/event"), {
          headers: { Authorization: this.client.authorization, Accept: "text/event-stream", "Cache-Control": "no-cache" },
          redirect: "error",
          signal: controller.signal,
        });
        if (!response.ok || !response.body) throw new OpenCodeHttpError("GET", "/event", response.status, "");
        const reconnected = this.opened;
        this.opened = true;
        attempt = 0;
        ready();
        this.handlers.onOpen?.(reconnected);
        this.arm();
        const parser = new SseParser();
        const decoder = new TextDecoder();
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          this.arm();
          for (const frame of parser.feed(decoder.decode(value, { stream: true }))) {
            const event = opencodeEventOf(frame);
            if (event && !this.closed) this.handlers.onEvent(event);
          }
        }
        error = new Error("OpenCode event stream ended");
      } catch (caught) {
        error = caught instanceof Error ? caught : new Error(String(caught));
        if (controller.signal.aborted && controller.signal.reason instanceof Error) error = controller.signal.reason;
      } finally {
        clearTimeout(this.watchdog);
      }
      if (this.closed) {
        if (!this.opened) refused(new Error("OpenCode event stream was closed"));
        return;
      }
      if (!this.opened) {
        // The very first connection: retried as any, but its failure is the start's.
        if (attempt >= this.backoff.length) {
          refused(error);
          return;
        }
      } else if (attempt === 0) this.handlers.onDrop?.(error);
      if (attempt >= this.backoff.length) {
        this.handlers.onEnd?.(error);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, this.backoff[attempt++]));
    }
    if (!this.opened) refused(new Error("OpenCode event stream was closed"));
  }
  close() {
    this.closed = true;
    clearTimeout(this.watchdog);
    this.controller?.abort();
    return this.running?.catch(() => {});
  }
}
