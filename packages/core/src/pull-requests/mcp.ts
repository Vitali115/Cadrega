import { createServer, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { PullRequestService } from "./service";

/**
 * The agent's side of a chat's pull requests: the cadrega_pull_requests MCP
 * tools, Codex's attach_artifact / list_artifacts / remove_artifact and T3
 * Code's link_pull_request / list_thread_pull_requests / unlink_pull_request.
 * A pull request the agent links shows on its chat whatever branch the folder
 * is on afterwards (docs/pull-requests.md).
 */

export const PULL_REQUESTS_INSTRUCTION = `Every time you create a pull request, register it on this chat with the cadrega_pull_requests link_pull_request tool, with its URL, whatever command created it (gh pr create, the GitHub API, a git push that printed it); register each one when you create several. Also register an existing pull request when the person asks you to review, update or continue it. Cadrega then shows it on this chat with its live state.`;

const url = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .describe("The pull request's address, e.g. https://github.com/owner/repo/pull/12");

const TOOLS = {
  link_pull_request: {
    description:
      "Attaches a pull request to the current chat, so Cadrega shows it in the sidebar and in the chat's summary panel with its live state. After successfully creating a pull request, always call this tool with its URL, regardless of which command or tool created it. Attach every created pull request when a task produces more than one. Also attach an existing pull request when the person asks you to review, update or continue working on it. Do not attach pull requests used only as examples or references. Returns the pull request as GitHub reports it, or pending when GitHub cannot be read right now.",
    input: z.object({ url }),
    annotations: { title: "Link a pull request", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  list_pull_requests: {
    description:
      "Lists the pull requests attached to the current chat: address, number, title, state (open, draft, merged, closed), branches, and how each was attached (branch the chat worked on, agent, person).",
    input: z.object({}),
    annotations: { title: "List the chat's pull requests", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  unlink_pull_request: {
    description:
      "Removes a pull request from the current chat, as the person's \"Rimuovi la PR dall'attività\" does: the chat stops showing it until it is linked again. The pull request itself is not touched.",
    input: z.object({ url }),
    annotations: { title: "Unlink a pull request", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
} as const;
export type PullRequestToolName = keyof typeof TOOLS;
export const PULL_REQUEST_TOOL_NAMES = Object.keys(TOOLS) as PullRequestToolName[];
/** Flat JSON schemas: Claude rejects a top-level anyOf. */
export const PULL_REQUEST_TOOL_DEFINITIONS = Object.entries(TOOLS).map(([name, tool]) => ({
  name,
  description: tool.description,
  annotations: tool.annotations,
  inputSchema: z.toJSONSchema(tool.input) as { type: "object"; [key: string]: unknown },
}));

/** Who is calling: always the chat the token was issued to, never an argument. */
export interface PullRequestsOwner {
  conversationId: string;
  /** The chat's folder: where gh runs for a link. */
  cwd: string;
}

/** Runs one call; shared by the MCP server and the tests. */
export async function runPullRequestTool(service: PullRequestService, owner: PullRequestsOwner, name: string, input: unknown) {
  const tool = TOOLS[name as PullRequestToolName];
  if (!tool) throw new Error(`Unknown tool ${name}`);
  const args = tool.input.parse(input ?? {}) as { url?: string };
  const row = (c: ReturnType<PullRequestService["listOf"]>[number]) => ({
    url: c.pullRequest.url,
    number: c.pullRequest.number,
    repository: c.pullRequest.repository,
    title: c.pullRequest.title || null,
    state: c.pending ? "pending" : c.pullRequest.state === "open" && c.pullRequest.isDraft ? "draft" : c.pullRequest.state,
    head: c.pullRequest.headBranch || null,
    base: c.pullRequest.baseBranch || null,
    attached: c.source === "branch" ? `branch ${c.branch}` : c.source,
  });
  switch (name as PullRequestToolName) {
    case "link_pull_request": {
      const result = await service.link(owner.conversationId, args.url!, "agent", owner.cwd);
      const shown = service.listOf(owner.conversationId).find((c) => c.pullRequest.url.toLowerCase() === result.url.toLowerCase());
      return { linked: true, ...(shown ? row(shown) : { url: result.url, state: "pending" }), ...(result.note ? { note: result.note } : {}) };
    }
    case "list_pull_requests":
      return { pullRequests: service.listOf(owner.conversationId).map(row) };
    case "unlink_pull_request":
      service.dismiss(owner.conversationId, args.url!);
      return { unlinked: true, url: args.url };
  }
}

/**
 * One loopback MCP authority for the core's lifetime, as cadrega_bots: a token
 * belongs to one chat and dies with the provider session it was given to.
 */
export async function servePullRequestsMcp(service: PullRequestService) {
  const tokens = new Map<string, PullRequestsOwner>();
  const connections = new Set<ServerResponse>();
  const transports = new Set<StreamableHTTPServerTransport>();
  let closed = false;
  const ownerOf = (header: string | undefined) => {
    const supplied = Buffer.from(header ?? "");
    for (const [token, owner] of tokens) {
      const expected = Buffer.from(`Bearer ${token}`);
      if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) return owner;
    }
    return undefined;
  };
  const server = createServer(async (req, res) => {
    const address = server.address();
    const host = typeof address === "object" && address ? `127.0.0.1:${address.port}` : "";
    const owner = ownerOf(req.headers.authorization);
    if (closed || req.headers.host !== host || req.headers.origin || !owner) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== "POST" || req.url !== "/mcp") {
      res.writeHead(405).end();
      return;
    }
    if (connections.size >= 32) {
      res.writeHead(429).end();
      return;
    }
    connections.add(res);
    const mcp = new Server({ name: "cadrega_pull_requests", version: "1.0.0" }, { capabilities: { tools: {} } });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    transports.add(transport);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      connections.delete(res);
      transports.delete(transport);
      void mcp.close().catch(() => {});
    };
    res.once("close", dispose);
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: PULL_REQUEST_TOOL_DEFINITIONS }));
    mcp.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
      try {
        const result = await runPullRequestTool(service, owner, request.params.name, request.params.arguments);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : String(error),
            },
          ],
        };
      }
    });
    try {
      req.setEncoding("utf8");
      let body = "", bytes = 0;
      for await (const chunk of req) {
        body += chunk;
        bytes += Buffer.byteLength(chunk);
        if (bytes > 1_000_000) {
          res.writeHead(413).end();
          return;
        }
      }
      await mcp.connect(transport);
      await transport.handleRequest(req, res, JSON.parse(body));
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    } finally {
      if (res.writableEnded) dispose();
    }
  });
  server.requestTimeout = 60000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 1000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Pull requests server did not bind");
  const endpoint = `http://127.0.0.1:${address.port}/mcp`;
  return {
    url: endpoint,
    /** A token for one chat's provider session. Revoke it when the session ends. */
    issue(owner: PullRequestsOwner) {
      const token = randomBytes(32).toString("hex");
      tokens.set(token, { ...owner });
      return {
        access: { url: endpoint, token },
        revoke() {
          tokens.delete(token);
        },
      };
    },
    diagnostics: () => ({ tokens: tokens.size, requests: connections.size }),
    async close() {
      closed = true;
      tokens.clear();
      const done = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const res of connections) res.destroy();
      server.closeAllConnections();
      await Promise.allSettled([...transports].map((t) => t.close()));
      await done;
    },
  };
}
export type PullRequestsMcp = Awaited<ReturnType<typeof servePullRequestsMcp>>;
