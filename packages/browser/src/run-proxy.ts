import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import type { BrowserOwner, BrowserRunAccess } from "../../contracts/src/browser";
import type { DesktopLink } from "../../shared/src/desktop-link";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { browserMcpServer } from "./mcp";
import { BrowserError } from "./errors";

type Run = {
  owner: BrowserOwner;
  /** The run's endpoint in the desktop, and which desktop gave it. */
  upstream?: { access: BrowserRunAccess; generation: number };
  binding?: Promise<BrowserRunAccess>;
};

/**
 * The browser's MCP endpoint as the core hands it to a turn, when the desktop that holds
 * the browser may restart (the shell's helper; docs/shell.md, "Resilience"). The turn keeps
 * one address and token for its whole life, which a provider may have baked into its
 * session. Behind it each request goes to the run's endpoint in the desktop as it is now:
 * a desktop that came back binds the run again on its first request. While none is there a
 * request waits for one as long as the link waits; then, and when the desktop went in the
 * middle of a call, the agent gets the browser tool's own error, saying whether the call
 * may have acted. The pages the desktop had open are gone with it.
 */
export class BrowserRunProxy {
  private server?: Server;
  private starting?: Promise<void>;
  private host = "";
  /** By the token handed to the turn. */
  private runs = new Map<string, Run>();
  constructor(
    private link: DesktopLink,
    private bind: (owner: BrowserOwner) => Promise<BrowserRunAccess>,
  ) {}

  /** A turn's address, with its endpoint in the desktop if it was bound already. */
  async open(owner: BrowserOwner, upstream?: BrowserRunAccess): Promise<BrowserRunAccess> {
    await (this.starting ??= this.start());
    const token = randomBytes(32).toString("hex");
    this.runs.set(token, { owner, ...(upstream ? { upstream: { access: upstream, generation: this.link.generation } } : {}) });
    return { url: `http://${this.host}/mcp`, token };
  }

  /** The turn ended: its address answers no more. Says whether it is bound in the desktop now. */
  async close(token: string) {
    const run = this.runs.get(token);
    this.runs.delete(token);
    if (!run) return false;
    await run.binding?.catch(() => {});
    return !!run.upstream && run.upstream.generation === this.link.generation && this.link.up;
  }

  async dispose() {
    this.runs.clear();
    const server = this.server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async start() {
    const server = createServer((req, res) => void this.handle(req, res));
    server.requestTimeout = 75000;
    server.headersTimeout = 5000;
    server.keepAliveTimeout = 1000;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("The browser proxy did not bind");
    this.host = `127.0.0.1:${address.port}`;
    this.server = server;
  }

  /** The run's endpoint in the desktop there now, bound again if it came after the run's. */
  private async upstream(run: Run, signal: AbortSignal) {
    if (!this.link.up) await this.link.whenUp(signal);
    if (run.upstream && run.upstream.generation === this.link.generation) return run.upstream.access;
    const generation = this.link.generation;
    run.binding ??= this.bind(run.owner)
      .then((access) => {
        run.upstream = { access, generation };
        return access;
      })
      .finally(() => (run.binding = undefined));
    return run.binding;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    // The same gate as the desktop's own endpoint: this host, no page, the turn's token.
    const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? "")?.[1];
    const run = token ? this.runs.get(token) : undefined;
    if (req.headers.host !== this.host || req.headers.origin || !run) return void res.writeHead(403).end();
    if (req.method !== "POST" || req.url !== "/mcp") return void res.writeHead(405).end();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > 1_000_000) return void res.writeHead(413).end();
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    // Providers negotiate and list tools on every ordinary chat turn. The stateless SDK
    // handles that exchange here. Only a browser invocation needs a desktop endpoint.
    let rpc;
    try {
      rpc = JSON.parse(body.toString("utf8"));
    } catch {
      return void res.writeHead(400).end();
    }
    if (rpc?.method !== "tools/call" || rpc.params?.name !== "browser") {
      const mcp = browserMcpServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      try {
        await mcp.connect(transport);
        await transport.handleRequest(req, res, rpc);
      } catch {
        if (!res.headersSent) res.writeHead(400);
        res.end();
      } finally {
        await mcp.close();
      }
      return;
    }
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    // A call that never reached a desktop did nothing, and goes to the next one; one the
    // desktop had when it went may have acted.
    for (let attempt = 0; ; attempt++) {
      let access: BrowserRunAccess;
      try {
        access = await this.upstream(run, controller.signal);
      } catch {
        return unavailable(res, body, false);
      }
      const generation = this.link.generation;
      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${access.token}`,
          "Content-Type": req.headers["content-type"] ?? "application/json",
          Accept: req.headers.accept ?? "application/json, text/event-stream",
        };
        for (const key of ["mcp-protocol-version", "mcp-session-id"])
          if (typeof req.headers[key] === "string") headers[key] = req.headers[key];
        const response = await fetch(access.url, {
          method: "POST",
          headers,
          body,
          redirect: "error",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(70000)]),
        });
        const data = Buffer.from(await response.arrayBuffer());
        res.writeHead(response.status, {
          "Content-Type": response.headers.get("content-type") ?? "application/json",
          "Cache-Control": "no-store",
        });
        return void res.end(data);
      } catch (error) {
        if (controller.signal.aborted) return void res.destroy();
        const refused = (error as { cause?: { code?: string } })?.cause?.code === "ECONNREFUSED";
        if (refused && attempt === 0) {
          // The desktop went before the link said so: wait for the next one.
          await new Promise((resolve) => setTimeout(resolve, 250));
          if (this.link.generation !== generation || !this.link.up) continue;
        }
        return unavailable(res, body, !refused);
      }
    }
  }
}

/**
 * No desktop to answer: a tool call gets the browser tool's error, as JSON-RPC; any other
 * request a JSON-RPC error; a notification is taken.
 */
function unavailable(res: ServerResponse, body: Buffer, committed: boolean) {
  let request: { id?: unknown; method?: unknown } | undefined;
  try {
    request = JSON.parse(body.toString("utf8"));
  } catch {}
  const error = new BrowserError(
    "SurfaceUnavailable",
    committed
      ? "The browser restarted while this ran, and its pages closed. Look at the tabs again before going on."
      : "The browser is restarting. Try again in a few seconds; its pages will have closed.",
    { phase: "routing", retryable: true, effectMayHaveCommitted: committed },
  );
  if (request?.id === undefined || request?.id === null) return void res.writeHead(request?.method ? 202 : 503).end();
  const answer =
    request.method === "tools/call"
      ? { jsonrpc: "2.0", id: request.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ error: error.toJSON() }) }] } }
      : { jsonrpc: "2.0", id: request.id, error: { code: -32000, message: error.message } };
  res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(answer));
}
