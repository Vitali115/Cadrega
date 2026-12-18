import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { TURN_SERVER, toolsGateCall } from "@cadrega/contracts";
import { ORCHESTRA_SERVER } from "./orchestra-tools";
import { COMPUTERS_SERVER } from "./computers-tools";

/** One HTTP MCP server as ACP's `session/new` takes it (antigravity-protocol.ts `antigravityMcp`). */
export type AntigravityMcpServer = {
  type: string;
  name: string;
  url: string;
  headers: { name: string; value: string }[];
};
type Tool = { name: string; description?: string; inputSchema?: unknown };

/**
 * `agy acp` declares MCP tools to the model smallest schema first, until their schemas weigh about
 * 57 KB. A tool past that is written to its profile and never declared, and ACP has no lazy call to
 * reach it: it is gone (probed on 1.5.25, 2026-12-08: the cut fell between 56.5 and 59.8 KB on
 * three sets, the same on Gemini and Claude models; no field of `session/new` or `mcp_config.json`
 * lifts it). A Wallet server with hundreds of small tools so takes the place of `orchestra_start`,
 * `browser` and `set_goals`, the largest schemas.
 *
 * Cadrega therefore decides what is declared. It gives agy whole servers, its own first, while
 * their schemas fit under this weight, and one more, `cadrega_tools`, whose three tools list,
 * describe and call the tools of every server it kept back. Nothing is lost and nothing is
 * declared by chance. The margin under agy's cut covers the gate's own tools and a weight that
 * agy may count a little differently than its files.
 */
export const ANTIGRAVITY_EAGER_BYTES = 48_000;
export const ANTIGRAVITY_GATE = "cadrega_tools";
/** What the gate's own three tools may weigh: their catalog of kept-back servers is bounded below. */
const GATE_BYTES = 4_000;
const CATALOG_CHARS = 2_400;
/** A server's tool names are written out up to this length; past it, their count. */
const NAMES_CHARS = 900;
/** Declared first: what the app itself reads (the plan), then what a turn most often needs. */
const FIRST = [
  TURN_SERVER,
  ORCHESTRA_SERVER,
  "cadrega_browser",
  "cadrega_bots",
  "cadrega_pull_requests",
  "cadrega_import",
  "cadrega_devices",
  COMPUTERS_SERVER,
  "cadrega_canvas",
];
const LIST_MS = 8_000;
/** cadrega_computers' job_wait may wait 120 s (session-mcp.ts `UPSTREAM_MS`). */
const CALL_MS = 150_000;

const listing = z.looseObject({
  tools: z.array(z.looseObject({ name: z.string() })),
  nextCursor: z.string().optional(),
});
const anything = z.looseObject({});

/** As agy writes a tool to `<appDataDir>/mcp/<server>/<tool>.json`, the file its cut weighs. */
export const antigravityToolBytes = (tool: Tool) =>
  Buffer.byteLength(
    JSON.stringify({
      name: tool.name,
      description: tool.description ?? "",
      parameters: tool.inputSchema ?? {},
    }),
  );

/**
 * The servers kept back. Everything is declared when it all fits. Otherwise each server, in order
 * of `FIRST` and then as given, is declared whole if it still fits. One that could not be listed
 * is declared if it is Cadrega's own (agy will list it itself) and kept back otherwise.
 */
export function antigravityHeldServers(
  servers: { name: string; bytes: number | undefined }[],
  budget = ANTIGRAVITY_EAGER_BYTES,
) {
  const held = new Set<string>();
  const known = servers.every((server) => server.bytes !== undefined);
  if (known && servers.reduce((sum, server) => sum + server.bytes!, 0) <= budget)
    return held;
  const rank = (name: string) => {
    const index = FIRST.indexOf(name);
    return index < 0 ? FIRST.length : index;
  };
  let room = budget - GATE_BYTES;
  for (const server of [...servers].sort((a, b) => rank(a.name) - rank(b.name))) {
    if (server.bytes === undefined) {
      if (!FIRST.includes(server.name)) held.add(server.name);
    } else if (server.bytes <= room) room -= server.bytes;
    else held.add(server.name);
  }
  return held;
}

const summary = (description: string | undefined) => {
  const line = (description ?? "").trim().split(/\n|(?<=[.!?])\s/)[0] ?? "";
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
};
const failure = (text: string) => ({
  isError: true,
  content: [{ type: "text", text }],
});
const words = (text: string) => ({ content: [{ type: "text", text }] });

/**
 * A call through the gate read as the call it makes, for the timeline and for an approval: the
 * person sees the tool that runs, not the gate. Two records of it reach Cadrega. The agy CLI names
 * the tool (`name`, `mcp_<server>_<tool>`) and gives the gate's input, `{server, tool, arguments}`
 * (probed on 1.5.25, 2026-12-08); OpenCode names the same tool `cadrega_tools_call`
 * (opencode-protocol.ts `OPENCODE_GATE_CALL`). agy's own record of an MCP call names no tool but
 * the server and tool themselves around the input, `{ServerName: "cadrega_tools", ToolName:
 * "call", Arguments: {server, tool, arguments}}`, titled «MCP Tool call» (seen on 2026-12-18, the
 * page it showed never reached the chat). The arguments are an object, read out of their JSON text
 * when a model sent them so (visual.ts `toolsGateCall`).
 */
const OWN_RECORD_NAMES = new Set(["MCP Tool call", "call_mcp_tool"]);

export function antigravityGateCall(
  name: unknown,
  input: unknown,
  callName = `mcp_${ANTIGRAVITY_GATE}_call`,
) {
  let raw = input;
  if (typeof raw === "string")
    try {
      raw = JSON.parse(raw);
    } catch {
      return undefined;
    }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(record, key);
  const serverName = has("ServerName")
    ? record.ServerName
    : has("serverName")
      ? record.serverName
      : undefined;
  const toolName = has("ToolName")
    ? record.ToolName
    : has("toolName")
      ? record.toolName
      : undefined;
  const own = serverName === ANTIGRAVITY_GATE && toolName === "call";
  // Never let a ServerName/ToolName payload spoof a different explicitly-named tool.
  const ownAllowed =
    name === undefined ||
    name === null ||
    name === "" ||
    name === callName ||
    (typeof name === "string" && OWN_RECORD_NAMES.has(name));
  if (name !== callName && !(own && ownAllowed)) return undefined;
  const call = toolsGateCall(record);
  return call && { server: call.server, tool: call.tool, arguments: call.arguments };
}

export class AntigravityMcpGate {
  private token = randomBytes(32).toString("base64url");
  private origin = "";
  private closed = false;
  private held = new Set<string>();
  private listed = new Map<string, Tool[] | undefined>();
  private clients = new Map<
    string,
    Promise<{ client: Client; transport: StreamableHTTPClientTransport }>
  >();
  private server = createServer((req, res) => {
    void this.handle(req, res);
  });
  private constructor(private readonly servers: AntigravityMcpServer[]) {}

  /**
   * What to give agy for these servers: all of them when they fit, else those that fit and the
   * gate to the rest. Each server is listed once here, as agy lists it a moment later.
   */
  static async open(
    servers: AntigravityMcpServer[],
    signal: AbortSignal,
    budget = ANTIGRAVITY_EAGER_BYTES,
  ): Promise<{ gate?: AntigravityMcpGate; servers: AntigravityMcpServer[] }> {
    if (!servers.length || servers.some((server) => server.name === ANTIGRAVITY_GATE))
      return { servers };
    const gate = new AntigravityMcpGate(servers);
    try {
      await Promise.all(
        servers.map(async (server) =>
          gate.listed.set(
            server.name,
            await gate.list(server, signal).catch(() => undefined),
          ),
        ),
      );
      signal.throwIfAborted();
      gate.held = antigravityHeldServers(
        servers.map((server) => ({
          name: server.name,
          bytes: gate.listed
            .get(server.name)
            ?.reduce((sum, tool) => sum + antigravityToolBytes(tool), 0),
        })),
        budget,
      );
      if (!gate.held.size) {
        await gate.close();
        return { servers };
      }
      await gate.start();
      // What agy lists itself needs no connection of ours.
      for (const server of servers)
        if (!gate.held.has(server.name)) gate.drop(server.name);
      return {
        gate,
        servers: [
          ...servers.filter((server) => !gate.held.has(server.name)),
          {
            type: "http",
            name: ANTIGRAVITY_GATE,
            url: `${gate.origin}/mcp`,
            headers: [{ name: "Authorization", value: `Bearer ${gate.token}` }],
          },
        ],
      };
    } catch (error) {
      await gate.close();
      throw error;
    }
  }

  /** The names kept back, as declared in the gate's `call`. */
  heldServers() {
    return [...this.held];
  }

  /** A core MCP session belongs to one turn's token (mcp-authority.ts): each turn connects anew. */
  turn() {
    for (const name of [...this.clients.keys()]) this.drop(name);
  }

  private async start() {
    this.server.maxConnections = 64;
    this.server.headersTimeout = 10_000;
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    const address = this.server.address();
    if (!address || typeof address === "string")
      throw new Error("MCP gate failed to bind");
    this.origin = `http://127.0.0.1:${address.port}`;
  }

  private connect(server: AntigravityMcpServer) {
    let entry = this.clients.get(server.name);
    if (!entry) {
      entry = (async () => {
        const client = new Client({ name: "cadrega-antigravity", version: "1" });
        const transport = new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: {
            headers: Object.fromEntries(
              server.headers.map(({ name, value }) => [name, value]),
            ),
          },
        });
        await client.connect(transport, { timeout: LIST_MS });
        return { client, transport };
      })();
      this.clients.set(server.name, entry);
      entry.catch(() => {
        if (this.clients.get(server.name) === entry) this.clients.delete(server.name);
      });
    }
    return entry;
  }

  private drop(name: string) {
    const entry = this.clients.get(name);
    if (!entry) return;
    this.clients.delete(name);
    void entry
      .then(async ({ client, transport }) => {
        if (transport.sessionId) await transport.terminateSession().catch(() => {});
        await client.close();
      })
      .catch(() => {});
  }

  private async list(server: AntigravityMcpServer, signal: AbortSignal) {
    try {
      const { client } = await this.connect(server);
      const tools: Tool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.request(
          { method: "tools/list", params: cursor ? { cursor } : {} },
          listing,
          { signal, timeout: LIST_MS },
        );
        tools.push(...(page.tools as Tool[]));
        cursor = page.nextCursor;
      } while (cursor && tools.length < 4_000);
      return tools;
    } catch (error) {
      this.drop(server.name);
      throw error;
    }
  }

  /** A server's tools: as listed at the start, or listed now when that failed or a tool is missing. */
  private async tools(server: AntigravityMcpServer, signal: AbortSignal, need?: string) {
    const known = this.listed.get(server.name);
    if (known && (!need || known.some((tool) => tool.name === need))) return known;
    const fresh = await this.list(server, signal);
    this.listed.set(server.name, fresh);
    return fresh;
  }

  /** The kept-back servers with their tools' names, shortened to counts where the names are many. */
  private catalog() {
    const rows = [...this.held].map((name) => {
      const tools = this.listed.get(name);
      const names = tools?.map((tool) => tool.name).join(", ");
      return {
        name,
        count: tools?.length,
        names: names !== undefined && names.length <= NAMES_CHARS ? names : undefined,
      };
    });
    const text = () =>
      rows
        .map(({ name, count, names }) =>
          names !== undefined
            ? `${name} (${names})`
            : count !== undefined
              ? `${name} (${count} tools)`
              : name,
        )
        .join("; ");
    while (text().length > CATALOG_CHARS) {
      const longest = rows
        .filter((row) => row.names !== undefined)
        .sort((a, b) => b.names!.length - a.names!.length)[0];
      if (!longest) break;
      longest.names = undefined;
    }
    return text();
  }

  private declared() {
    const server = {
      type: "string",
      description: "The server's name, as listed.",
    };
    const tool = { type: "string", description: "The tool's name on that server." };
    return [
      {
        name: "call",
        description: `Calls a tool of an MCP server of this chat that is not declared to you directly. Only this tool reaches these servers: ${this.catalog()}. Before the first call of a tool, read its input with \`schema\`; \`list\` finds tools. The result is the tool's own.`,
        inputSchema: {
          type: "object",
          properties: {
            server,
            tool,
            arguments: {
              type: "object",
              description: "The tool's input, as its schema asks.",
            },
          },
          required: ["server", "tool"],
        },
      },
      {
        name: "schema",
        description:
          "Returns the description and the JSON input schema of one tool reached through `call`.",
        inputSchema: {
          type: "object",
          properties: { server, tool },
          required: ["server", "tool"],
        },
      },
      {
        name: "list",
        description:
          "Lists tools reached through `call`, each with a line of description: those of one `server`, or those matching `query` on every server. With neither, lists the servers.",
        inputSchema: {
          type: "object",
          properties: {
            server,
            query: {
              type: "string",
              description: "Words to find in tool names and descriptions.",
            },
          },
        },
      },
    ];
  }

  private find(name: unknown) {
    const server =
      typeof name === "string"
        ? this.servers.find((entry) => entry.name === name)
        : undefined;
    if (server) return { server };
    return {
      refusal: failure(
        `Unknown server ${JSON.stringify(name ?? null)}. Servers reached through call: ${[...this.held].join(", ")}.`,
      ),
    };
  }

  private async run(params: unknown, signal: AbortSignal) {
    const { name, arguments: given } = (params ?? {}) as Record<string, unknown>;
    const input = (given && typeof given === "object" ? given : {}) as Record<string, unknown>;
    if (name === "list") {
      const query =
        typeof input.query === "string"
          ? input.query.toLowerCase().split(/\s+/).filter(Boolean)
          : [];
      if (input.server === undefined && !query.length)
        return words(
          [...this.held]
            .map((held) => {
              const count = this.listed.get(held)?.length;
              return count === undefined ? held : `${held}: ${count} tools`;
            })
            .join("\n"),
        );
      const found = input.server === undefined ? undefined : this.find(input.server);
      if (found?.refusal) return found.refusal;
      const servers = found
        ? [found.server]
        : this.servers.filter((server) => this.held.has(server.name));
      const lines: string[] = [];
      for (const server of servers) {
        const tools = await this.tools(server, signal).catch(() => undefined);
        if (!tools) {
          if (found) return failure(`${server.name} could not be listed right now.`);
          continue;
        }
        for (const tool of tools) {
          const text = `${server.name} ${tool.name} ${tool.description ?? ""}`.toLowerCase();
          if (query.every((word) => text.includes(word)))
            lines.push(`${server.name}/${tool.name}: ${summary(tool.description)}`);
        }
      }
      if (!lines.length) return words("No tool matches.");
      const shown = lines.slice(0, found && !query.length ? 400 : 60);
      return words(
        shown.join("\n") +
          (lines.length > shown.length
            ? `\n${lines.length - shown.length} more: narrow the query.`
            : ""),
      );
    }
    if (name !== "schema" && name !== "call")
      return failure(`Unknown tool ${JSON.stringify(name ?? null)}.`);
    const found = this.find(input.server);
    if (found.refusal) return found.refusal;
    const { server } = found;
    if (typeof input.tool !== "string" || !input.tool)
      return failure("A tool name is needed.");
    if (name === "schema") {
      const tools = await this.tools(server, signal, input.tool).catch(() => undefined);
      const tool = tools?.find((entry) => entry.name === input.tool);
      if (!tool)
        return failure(
          tools
            ? `${server.name} has no tool ${input.tool}. Its tools: ${tools.map((entry) => entry.name).join(", ")}.`
            : `${server.name} could not be listed right now.`,
        );
      return words(
        JSON.stringify({
          server: server.name,
          tool: tool.name,
          description: tool.description ?? "",
          inputSchema: tool.inputSchema ?? {},
        }),
      );
    }
    // A model may send the input as JSON text: it is the same input.
    let sent: unknown = input.arguments ?? {};
    if (typeof sent === "string")
      try {
        sent = JSON.parse(sent);
      } catch {
        return failure("arguments must be an object.");
      }
    if (!sent || typeof sent !== "object" || Array.isArray(sent))
      return failure("arguments must be an object.");
    try {
      const { client } = await this.connect(server);
      return await client.request(
        { method: "tools/call", params: { name: input.tool, arguments: sent } },
        anything,
        { signal, timeout: CALL_MS },
      );
    } catch (error) {
      // Never sent again from here: the server may have run it.
      this.drop(server.name);
      return failure(
        `${server.name}.${input.tool} did not answer: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async answer(message: Record<string, any>, signal: AbortSignal) {
    const result = (value: unknown) => ({ jsonrpc: "2.0", id: message.id, result: value });
    switch (message.method) {
      case "initialize":
        return result({
          protocolVersion:
            typeof message.params?.protocolVersion === "string"
              ? message.params.protocolVersion
              : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: ANTIGRAVITY_GATE, version: "1" },
        });
      case "ping":
        return result({});
      case "tools/list":
        return result({ tools: this.declared() });
      case "tools/call":
        return result(await this.run(message.params, signal));
      default:
        return {
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "Method not found" },
        };
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const send = (code: number, body?: unknown) => {
      res.writeHead(code, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const expected = Buffer.from(`Bearer ${this.token}`),
      actual = Buffer.from(req.headers.authorization ?? "");
    if (
      this.closed ||
      req.headers.host !== new URL(this.origin).host ||
      req.headers.origin ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    )
      return send(403, { error: "MCP access denied" });
    if (req.url !== "/mcp") return send(404, { error: "Unknown server" });
    // No stream and no session of its own: every answer is the reply to its request.
    if (req.method !== "POST") return send(405, { error: "Method not allowed" });
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 8_000_000) return send(413, { error: "Request too large" });
        chunks.push(chunk);
      }
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const messages = (Array.isArray(parsed) ? parsed : [parsed]).filter(
        (message): message is Record<string, any> =>
          !!message && typeof message === "object",
      );
      const answers = [];
      for (const message of messages)
        if (message.id !== undefined && message.id !== null && typeof message.method === "string")
          answers.push(await this.answer(message, controller.signal));
      if (!answers.length) return send(202);
      send(200, Array.isArray(parsed) ? answers : answers[0]);
    } catch {
      if (!res.headersSent) send(400, { error: "Invalid MCP request" });
      else res.destroy();
    }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.turn();
    if (!this.server.listening) return;
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
