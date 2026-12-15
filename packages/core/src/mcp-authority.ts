import { createServer, type ServerResponse } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

export interface McpTool {
  description: string;
  input: z.ZodType;
  annotations?: Record<string, unknown>;
  /** The definition's `_meta` (Claude Code reads `anthropic/alwaysLoad` there). */
  meta?: Record<string, unknown>;
}
/**
 * Flat JSON schemas: Claude rejects a top-level anyOf. Read as input: a field
 * with a default is optional to whoever calls, as the canvas and style tools
 * already give theirs, so a schema never asks for what its text says may be left out.
 */
export const toolDefinitions = (tools: Record<string, McpTool>) =>
  Object.entries(tools).map(([name, tool]) => ({
    name,
    description: tool.description,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
    ...(tool.meta ? { _meta: tool.meta } : {}),
    inputSchema: z.toJSONSchema(tool.input, { io: "input" }) as {
      type: "object";
      [key: string]: unknown;
    },
  }));

/** What the transport says of one tool call beside its arguments. */
export interface McpCall {
  /** The call's `_meta` (Claude Code names its tool use there). */
  meta?: unknown;
  /** The MCP session it came in, on a server that keeps sessions (`sessions`). */
  session?: string;
  /** Its JSON-RPC request id: with the session, what makes a resent request the same request. */
  requestId?: string | number;
  /**
   * The arguments as they came, before the schema filled its defaults: what tells a field left
   * out from one given its default value. Only on a server with `bounds`.
   */
  raw?: unknown;
}

/* ------------------------------------------------ The encoder all calls share */

/** The text a result travels as: a string as it is, anything else as JSON indented by two spaces. */
export const toolResultText = (result: unknown) =>
  typeof result === "string" ? result : JSON.stringify(result, null, 2);
/** The MCP result that carries what a tool returned. */
export const toolResult = (result: unknown): CallToolResult => ({
  content: [{ type: "text", text: toolResultText(result) }],
});
/** The MCP result of a failure. */
export const toolError = (text: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text }],
});
/**
 * UTF-8 bytes of an MCP result as it leaves: the tool's result encoded twice, once into its
 * text and once with the result around it. The JSON-RPC envelope is outside (`bounds`).
 */
export const toolResultBytes = (result: CallToolResult) =>
  Buffer.byteLength(JSON.stringify(result), "utf8");

/**
 * The longest start of `text` that keeps `fits` true, cut between code points and ended by
 * "…" when cut. Bytes grow with the text, so a binary search over code points finds it.
 */
export function fitText(text: string, fits: (candidate: string) => boolean): string {
  if (fits(text)) return text;
  const points = Array.from(text);
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(`${points.slice(0, mid).join("")}…`)) low = mid;
    else high = mid - 1;
  }
  return `${points.slice(0, low).join("")}…`;
}
/** A failure whose whole MCP result stays within `maxBytes`, its text cut when needed. */
export const boundedError = (text: string, maxBytes: number) =>
  toolError(fitText(text, (candidate) => toolResultBytes(toolError(candidate)) <= maxBytes));

/**
 * Bounds a server may take on (Orchestra does; every other server is served as it always was):
 * what a result and a failure may weigh once encoded, and how a failure is said.
 */
export interface McpBounds {
  /** Most UTF-8 bytes of a result's MCP result (`toolResultBytes`). */
  resultBytes: number;
  /** Most UTF-8 bytes of a failure's MCP result, its text cut to fit. */
  errorBytes: number;
  /** What a failure says, from what was thrown (a validation or a domain error); cut to `errorBytes` after. */
  failure?(error: unknown, tool: string): string;
  /**
   * What is sent in place of a result past `resultBytes`: the operation is done, so never a
   * failure an agent would try again. Measured again; past the bound still, a short notice.
   */
  oversize?(result: unknown, tool: string, bytes: number): unknown;
}
/** What a bounded server sends for a result: within its bound, whatever was returned. */
export function boundedResult(result: unknown, tool: string, bounds: McpBounds): CallToolResult {
  const sent = toolResult(result);
  const bytes = toolResultBytes(sent);
  if (bytes <= bounds.resultBytes) return sent;
  const smaller = bounds.oversize ? toolResult(bounds.oversize(result, tool, bytes)) : undefined;
  if (smaller && toolResultBytes(smaller) <= bounds.resultBytes) return smaller;
  return toolResult(
    `${tool} was carried out, but what it returned (${bytes} bytes) is past what one call returns (${bounds.resultBytes}). Do not call it again for this: read the state with a list.`,
  );
}
const failureText = (error: unknown) =>
  error instanceof z.ZodError
    ? z.prettifyError(error)
    : error instanceof Error
      ? error.message
      : String(error);
type Runner<Owner> = (owner: Owner, name: string, args: unknown, signal: AbortSignal, call: McpCall) => Promise<unknown>;

/**
 * One loopback MCP authority for the core's lifetime, the way cadrega_bots is
 * served. A token belongs to one owner: who calls is whoever holds the token,
 * never an argument, and a token dies with the provider session it was given to.
 *
 * `sessions`: the server keeps MCP sessions (Streamable HTTP's `Mcp-Session-Id`), each bound to the
 * token that opened it and closed with it, so a call is known by its session and JSON-RPC id: a
 * request sent again is the same request (turn-plan.ts). Without it every request stands alone, as
 * the other built-in servers have always been served.
 */
export async function serveMcpAuthority<Owner extends object>(options: {
  name: string;
  tools: Record<string, McpTool>;
  /** The tools this owner sees; all of them when absent. */
  offered?: (owner: Owner) => readonly string[] | undefined;
  /** How long one call may hold its request open. */
  requestTimeoutMs?: number;
  maxConnections?: number;
  sessions?: boolean;
  /** What a result and a failure may weigh, and the raw arguments given to the runner (`McpBounds`). */
  bounds?: McpBounds;
}) {
  const bounds = options.bounds;
  const definitions = toolDefinitions(options.tools);
  const tokens = new Map<string, Owner>();
  const connections = new Set<ServerResponse>();
  const transports = new Set<StreamableHTTPServerTransport>();
  /** Open MCP sessions (`sessions`), by id: the token that opened it, its server and transport. */
  const sessions = new Map<string, { token: string; mcp: Server; transport: StreamableHTTPServerTransport }>();
  const SESSIONS_PER_TOKEN = 8;
  let runner: Runner<Owner> | undefined;
  let closed = false;
  const holderOf = (header: string | undefined) => {
    const supplied = Buffer.from(header ?? "");
    for (const [token, owner] of tokens) {
      const expected = Buffer.from(`Bearer ${token}`);
      if (
        supplied.length === expected.length &&
        timingSafeEqual(supplied, expected)
      )
        return { token, owner };
    }
    return undefined;
  };
  const endSession = (id: string) => {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    transports.delete(session.transport);
    void session.transport.close().catch(() => {});
    void session.mcp.close().catch(() => {});
  };
  /** One MCP server with this authority's tools, answering `owner`. */
  const serve = (owner: Owner, signal?: AbortSignal) => {
    const mcp = new Server(
      { name: options.name, version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    mcp.setRequestHandler(ListToolsRequestSchema, async () => {
      const offered = options.offered?.(owner);
      return {
        tools: offered
          ? definitions.filter((tool) => offered.includes(tool.name))
          : definitions,
      };
    });
    mcp.setRequestHandler(
      CallToolRequestSchema,
      async (request, extra): Promise<CallToolResult> => {
        try {
          if (!runner) throw new Error(`${options.name} is unavailable`);
          const tool = options.tools[request.params.name];
          const offered = options.offered?.(owner);
          if (!tool || (offered && !offered.includes(request.params.name)))
            throw new Error(`Unknown tool ${request.params.name}`);
          const result = await runner(
            owner,
            request.params.name,
            tool.input.parse(request.params.arguments ?? {}),
            // A caller that goes away ends what its call was waiting for.
            signal ? AbortSignal.any([signal, extra.signal]) : extra.signal,
            {
              meta: request.params._meta,
              session: extra.sessionId,
              requestId: extra.requestId,
              ...(bounds ? { raw: request.params.arguments } : {}),
            },
          );
          return bounds ? boundedResult(result, request.params.name, bounds) : toolResult(result);
        } catch (error) {
          if (!bounds) return toolError(failureText(error));
          let text: string;
          try {
            text = bounds.failure ? bounds.failure(error, request.params.name) : failureText(error);
          } catch {
            text = failureText(error);
          }
          return boundedError(text, bounds.errorBytes);
        }
      },
    );
    return mcp;
  };
  const server = createServer(async (req, res) => {
    const address = server.address();
    const host =
      typeof address === "object" && address ? `127.0.0.1:${address.port}` : "";
    const holder = holderOf(req.headers.authorization);
    if (closed || req.headers.host !== host || req.headers.origin || !holder) {
      res.writeHead(403).end();
      return;
    }
    const { owner, token } = holder;
    const sessionId = req.headers["mcp-session-id"];
    const session = options.sessions && typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    // A session is its token's: another token's request, or one that is gone, starts again (404).
    if (options.sessions && typeof sessionId === "string" && (!session || session.token !== token)) {
      res.writeHead(404).end();
      return;
    }
    if (req.url !== "/mcp" || (req.method !== "POST" && !(session && req.method === "DELETE"))) {
      res.writeHead(405).end();
      return;
    }
    if (session && req.method === "DELETE") {
      endSession(sessionId as string);
      res.writeHead(200).end();
      return;
    }
    if (connections.size >= (options.maxConnections ?? 64)) {
      res.writeHead(429).end();
      return;
    }
    connections.add(res);
    // A request of an open session goes to its transport; any other is a server of its own, kept as a
    // session only when it opens one (an initialize request on a server that keeps sessions).
    const gone = new AbortController();
    const mcp = session ? session.mcp : serve(owner, options.sessions ? undefined : gone.signal);
    const transport =
      session?.transport ??
      new StreamableHTTPServerTransport({
        sessionIdGenerator: options.sessions ? () => randomUUID() : undefined,
        enableJsonResponse: true,
      });
    if (!session) transports.add(transport);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      gone.abort();
      connections.delete(res);
      if (session || (transport.sessionId && sessions.get(transport.sessionId)?.transport === transport)) return;
      transports.delete(transport);
      void mcp.close().catch(() => {});
    };
    res.once("close", dispose);
    try {
      req.setEncoding("utf8");
      let body = "",
        bytes = 0;
      for await (const chunk of req) {
        body += chunk;
        bytes += Buffer.byteLength(chunk);
        if (bytes > 1_000_000) {
          res.writeHead(413).end();
          return;
        }
      }
      if (!session) await mcp.connect(transport);
      await transport.handleRequest(req, res, JSON.parse(body));
      // An initialize request opened a session: kept for this token, the oldest let go past the bound.
      if (!session && transport.sessionId && !sessions.has(transport.sessionId) && tokens.has(token)) {
        const mine = [...sessions].filter(([, s]) => s.token === token);
        if (mine.length >= SESSIONS_PER_TOKEN) endSession(mine[0]![0]);
        sessions.set(transport.sessionId, { token, mcp, transport });
      }
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    } finally {
      if (res.writableEnded) dispose();
    }
  });
  server.requestTimeout = options.requestTimeoutMs ?? 60_000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 1000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error(`${options.name} did not bind`);
  const url = `http://127.0.0.1:${address.port}/mcp`;
  return {
    url,
    /** The engine answers the calls; it exists only after this server. */
    bind(run: Runner<Owner>) {
      runner = run;
    },
    /** A token for one provider session. Revoke it when the session ends: its MCP sessions end with it. */
    issue(owner: Owner) {
      const token = randomBytes(32).toString("hex");
      tokens.set(token, { ...owner });
      return {
        access: { url, token },
        revoke() {
          tokens.delete(token);
          for (const [id, session] of sessions) if (session.token === token) endSession(id);
        },
      };
    },
    diagnostics: () => ({ tokens: tokens.size, requests: connections.size, sessions: sessions.size }),
    async close() {
      closed = true;
      tokens.clear();
      const done = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      for (const res of connections) res.destroy();
      server.closeAllConnections();
      for (const id of [...sessions.keys()]) endSession(id);
      await Promise.allSettled([...transports].map((t) => t.close()));
      await done;
    },
  };
}
