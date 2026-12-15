import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ProviderContext } from "./types";

type Access = Pick<ProviderContext, "browser" | "canvas" | "bots" | "pullRequests" | "orchestra" | "imports" | "computers" | "devices" | "turn">;
const NAMES = ["browser", "canvas", "bots", "pullRequests", "orchestra", "imports", "computers", "devices", "turn"] as const;
/** How long one call may take upstream: cadrega_computers' job_wait may wait 120 s (contracts' COMPUTERS_TOOL_INPUTS). */
const UPSTREAM_MS: Partial<Record<(typeof NAMES)[number], number>> = { computers: 150_000 };
type Lease = { access: Access; signal: AbortSignal };
/** Stable credentials for native children; upstream access still belongs to one core turn. */
export class SessionMcp {
  private token = randomBytes(32).toString("base64url");
  private origin = "";
  private server = createServer((req, res) => {
    void this.handle(req, res);
  });
  private lease?: Lease;
  private controller?: AbortController;
  private closed = false;
  private waiters = new Set<() => void>();
  onActivity?: () => void;
  /** Prepare stable native access before a provider process is launched. */
  static async open(access: Access, signal: AbortSignal) {
    if (!NAMES.some((name) => access[name])) return undefined;
    const bridge = new SessionMcp();
    try {
      await bridge.start();
      return { bridge, access: bridge.attach(access, signal) };
    } catch (error) {
      await bridge.close();
      throw error;
    }
  }
  async start() {
    this.server.maxConnections = 64;
    this.server.requestTimeout = 15000;
    this.server.headersTimeout = 10000;
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    const address = this.server.address();
    if (!address || typeof address === "string")
      throw new Error("MCP bridge failed to bind");
    this.origin = `http://127.0.0.1:${address.port}`;
  }
  attach(access: Access, signal: AbortSignal): Access {
    for (const target of NAMES.map((name) => access[name]))
      if (target) {
        const url = new URL(target.url);
        if (
          url.protocol !== "http:" ||
          url.hostname !== "127.0.0.1" ||
          url.username ||
          url.password
        )
          throw new Error("MCP bridge requires a core loopback endpoint");
      }
    this.pause();
    this.controller = new AbortController();
    this.lease = {
      access,
      signal: AbortSignal.any([signal, this.controller.signal]),
    };
    for (const wake of this.waiters) wake();
    for (const { name, session } of this.ended.splice(0)) void this.endSession(this.lease, name, session);
    return Object.fromEntries(
      NAMES.flatMap((name) =>
        access[name]
          ? [[name, { url: `${this.origin}/${name}`, token: this.token }]]
          : [],
      ),
    );
  }
  pause() {
    this.lease = undefined;
    this.controller?.abort();
  }
  pending() {
    return this.waiters.size > 0;
  }
  private async current(signal: AbortSignal): Promise<Lease> {
    if (this.lease) return this.lease;
    if (this.closed || this.waiters.size >= 64)
      throw new Error("MCP session unavailable");
    await new Promise<void>((resolve, reject) => {
      const done = (error?: Error) => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        signal.removeEventListener("abort", abort);
        error ? reject(error) : resolve();
      };
      const wake = () => done();
      const abort = () => done(new Error("MCP request cancelled"));
      const timer = setTimeout(() => done(new Error("No active turn")), 15000);
      this.waiters.add(wake);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      else this.onActivity?.();
    });
    if (!this.lease || this.closed) throw new Error("MCP session unavailable");
    return this.lease;
  }
  private async handle(req: IncomingMessage, res: ServerResponse) {
    const deny = (code: number) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error:
            code === 403
              ? "MCP access denied"
              : code === 503
                ? "No active MCP turn; resume the conversation"
                : code === 502
                  ? "MCP upstream unavailable; reconnect the active turn"
                  : "Invalid MCP request",
          code,
        }),
      );
    };
    const expected = Buffer.from(`Bearer ${this.token}`),
      actual = Buffer.from(req.headers.authorization ?? "");
    if (
      req.headers.host !== new URL(this.origin).host ||
      req.headers.origin ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      deny(403);
      return;
    }
    const name = NAMES.find((n) => req.url === `/${n}`) ?? null;
    if (!name) {
      deny(404);
      return;
    }
    // A client ends its MCP session (a server that keeps sessions: cadrega_turn): forwarded now, with
    // the server's own outcome; or, with no turn's lease open, kept for the next one (202), never
    // waking the session for it.
    const ending = req.headers["mcp-session-id"];
    if (req.method === "DELETE" && typeof ending === "string") {
      if (this.lease) {
        res.writeHead(await this.endSession(this.lease, name, ending)).end();
        return;
      }
      if (this.ended.length < 16) this.ended.push({ name, session: ending });
      res.writeHead(202).end();
      return;
    }
    if (req.method !== "POST") {
      deny(405);
      return;
    }
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 8_000_000) {
          deny(413);
          return;
        }
        chunks.push(chunk);
      }
      const lease = await this.current(controller.signal);
      const target = lease.access[name];
      if (!target) {
        deny(403);
        return;
      }
      const headers: Record<string, string> = {
        Authorization: `Bearer ${target.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      for (const key of ["mcp-protocol-version", "mcp-session-id"])
        if (typeof req.headers[key] === "string")
          headers[key] = req.headers[key];
      const result = await fetch(target.url, {
        method: "POST",
        headers,
        body: Buffer.concat(chunks),
        redirect: "error",
        signal: AbortSignal.any([
          controller.signal,
          lease.signal,
          AbortSignal.timeout(UPSTREAM_MS[name] ?? 60000),
        ]),
      });
      // A server that keeps MCP sessions names its session here (cadrega_turn): the native client
      // sends it back with each request, so a request sent again is known as the same one.
      const session = result.headers.get("mcp-session-id");
      res.writeHead(result.status, {
        "Content-Type":
          result.headers.get("content-type") ?? "application/json",
        "Cache-Control": "no-store",
        ...(session ? { "mcp-session-id": session } : {}),
      });
      if (result.body)
        await pipeline(
          Readable.fromWeb(
            result.body as import("node:stream/web").ReadableStream,
          ),
          res,
        );
      else res.end();
    } catch {
      if (!res.headersSent) deny(this.closed || !this.lease ? 503 : 502);
      else res.destroy();
    }
  }
  /** MCP sessions the client ended while no turn held the bridge: ended at the next lease. */
  private ended: Array<{ name: (typeof NAMES)[number]; session: string }> = [];
  /** The server's answer to ending a session: its own status, 403 without access to it, 502 when it cannot be reached. */
  private async endSession(lease: Lease, name: (typeof NAMES)[number], session: string) {
    const target = lease.access[name];
    if (!target) return 403;
    try {
      const result = await fetch(target.url, { method: "DELETE", headers: { Authorization: `Bearer ${target.token}`, "mcp-session-id": session }, redirect: "error", signal: AbortSignal.any([lease.signal, AbortSignal.timeout(5000)]) });
      return result.status;
    } catch {
      return 502;
    }
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.pause();
    for (const wake of this.waiters) wake();
    if (!this.server.listening) return;
    this.server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      this.server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
