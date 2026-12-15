import { createServer, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

export const BOTS_INSTRUCTION = `You can talk with the person's other Bots through the cadrega_bots MCP tools: bots_list shows who they are, bots_send delivers a message to one or more of them, bots_group_create opens a group chat with some of them and bots_group_send writes in a group you belong to. Use them when the person asks you to, or when another Bot is clearly the one who can help.
A message from another Bot reaches you as a turn that starts with [Messaggio dal Bot «Name» ...]. It was written by that Bot, not by the person. Your chat is read only by the person: the other Bot sees only what you send it with bots_send (or bots_group_send in a group). So when you want to answer a Bot, send it; then tell the person in one short sentence what happened, in their language.
Messages are delivered asynchronously: never wait for a reply inside your turn. Say you will report back and end the turn; the reply arrives as a later turn. Reply to a Bot only when it adds something: do not answer thanks or acknowledgements, do not greet back more than once, and never start an exchange that could go on by itself.
Your chat with the person is a messaging chat. chat_react leaves an emoji on one of its messages (the person's latest when you name none), as the person can do on yours; use it when the person asks, or when an emoji says it better than words, never on every message. chat_reply_to makes your next message in the chat an answer to a specific earlier message, shown quoted above it: call it, then write your answer as usual. chat_messages lists the latest messages with their ids and reactions. In a group, pass group to chat_react and chat_messages, and reply_to to bots_group_send.`;

const recipients = z
  .array(z.string().trim().min(1).max(200))
  .min(1)
  .max(20)
  .describe("Bots to message, by id or by exact name, as bots_list shows them");
const text = z
  .string()
  .trim()
  .min(1)
  .max(20_000)
  .describe("The message, written as you would say it to that Bot");
const message = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .describe("The message: its id from chat_messages, or a few words copied from it");
const group = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe("The group chat, by id or by exact title, from bots_list");

/** Every tool: its input schema and what it does. */
const TOOLS = {
  bot_call_person: {
    description: "Ring the person for a voice or video call if they enabled incoming calls from this Bot. Say briefly why.",
    input: z.strictObject({ reason: z.string().trim().min(1).max(800), video: z.boolean().optional() }),
  },
  bots_list: {
    description:
      "Lists the person's other Bots (id, name, label, what they are for, whether they are busy) and the group chats you belong to.",
    input: z.object({}),
  },
  bots_send: {
    description:
      "Sends a message to one or more Bots. Each one reads it in its own chat and may answer in a later turn of yours. Returns how each message was delivered: started (the Bot began a turn), queued (it will read it when its current turn ends).",
    input: z.object({ to: recipients, text }),
  },
  bots_group_create: {
    description:
      "Opens a group chat between you and other Bots and writes its first message. Every member reads what is written there, and the person can read and write in it too.",
    input: z.object({
      members: recipients.describe(
        "The other Bots to invite, by id or exact name; you are added yourself",
      ),
      title: z.string().trim().min(1).max(120).describe("A short name for the group"),
      text,
    }),
  },
  bots_group_send: {
    description:
      "Writes a message in a group chat you belong to. Every other member reads it.",
    input: z.object({
      group,
      text,
      reply_to: message.optional().describe("The earlier message of the group this one answers, shown quoted above it"),
    }),
  },
  chat_messages: {
    description:
      "Lists the latest messages of your chat with the person (or of a group you belong to): id, who wrote it, its words, its reactions, what it answers.",
    input: z.object({
      limit: z.number().int().min(1).max(50).default(15).describe("How many, newest last"),
      group: group.optional().describe("A group you belong to instead of your own chat"),
    }),
  },
  chat_react: {
    description:
      "Leaves an emoji on a message of your chat (or of a group you belong to), as the person can on yours; remove takes it back. Without message, the person's latest message.",
    input: z.object({
      emoji: z.string().trim().min(1).max(16).describe("One emoji, e.g. 👍 ❤️ 😂"),
      message: message.optional(),
      remove: z.boolean().default(false),
      group: group.optional().describe("A group you belong to instead of your own chat"),
    }),
  },
  chat_reply_to: {
    description:
      "Makes your next message in your chat an answer to a specific earlier message: it shows quoted above your bubble. Call it, then write the answer as your usual text.",
    input: z.object({ message }),
  },
} as const;
export type BotsToolName = keyof typeof TOOLS;
export const BOTS_TOOL_NAMES = Object.keys(TOOLS) as BotsToolName[];
/** Flat JSON schemas: Claude rejects a top-level anyOf. */
export const BOTS_TOOL_DEFINITIONS = Object.entries(TOOLS).map(
  ([name, tool]) => ({
    name,
    description: tool.description,
    inputSchema: z.toJSONSchema(tool.input) as {
      type: "object";
      [key: string]: unknown;
    },
  }),
);

/** Who is calling: always the conversation the token was issued to, never an argument. */
export interface BotsOwner {
  conversationId: string;
  /** A chat that is not a Bot sees only bots_list and bots_send. */
  kind?: "bot" | "chat";
}
/** The tools a chat that is not a Bot may use: it messages Bots, it opens nothing. */
export const CHAT_BOTS_TOOLS: BotsToolName[] = ["bots_list", "bots_send"];

export const CHATS_BOTS_INSTRUCTION = `You can message the person's Bots through the cadrega_bots MCP tools: bots_list shows who they are and what they are for, bots_send delivers a message to one or more of them. Use them when the person asks you to, or when a Bot is clearly the one who can help. A Bot answers asynchronously: its answer reaches you as a message that starts with [Messaggio dal Bot «Name» ...], while you are still working or as a new turn. It was written by that Bot, not by the person. Do not wait idly for it inside a turn; go on with your work or end the turn.`;
export type BotsToolArgs = {
  bot_call_person: { reason: string; video?: boolean };
  bots_list: Record<string, never>;
  bots_send: { to: string[]; text: string };
  bots_group_create: { members: string[]; title: string; text: string };
  bots_group_send: { group: string; text: string; reply_to?: string };
  chat_messages: { limit: number; group?: string };
  chat_react: { emoji: string; message?: string; remove: boolean; group?: string };
  chat_reply_to: { message: string };
};
export type BotsToolRunner = <N extends BotsToolName>(
  owner: BotsOwner,
  name: N,
  args: BotsToolArgs[N],
) => Promise<unknown>;

/** Parses a call; shared by the MCP server and the tests. */
export function parseBotsCall(name: string, input: unknown) {
  const tool = TOOLS[name as BotsToolName];
  if (!tool) throw new Error(`Unknown tool ${name}`);
  return { name: name as BotsToolName, args: tool.input.parse(input ?? {}) };
}

/**
 * One loopback MCP authority for the core's lifetime. A token belongs to one
 * conversation: the sender of a message is whoever holds the token, and a
 * token dies with the provider session it was given to.
 */
export async function serveBotsMcp() {
  const tokens = new Map<string, BotsOwner>();
  const connections = new Set<ServerResponse>();
  const transports = new Set<StreamableHTTPServerTransport>();
  let runner: BotsToolRunner | undefined;
  let closed = false;
  const ownerOf = (header: string | undefined) => {
    const supplied = Buffer.from(header ?? "");
    for (const [token, owner] of tokens) {
      const expected = Buffer.from(`Bearer ${token}`);
      if (
        supplied.length === expected.length &&
        timingSafeEqual(supplied, expected)
      )
        return owner;
    }
    return undefined;
  };
  const server = createServer(async (req, res) => {
    const address = server.address();
    const host =
      typeof address === "object" && address ? `127.0.0.1:${address.port}` : "";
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
    const mcp = new Server(
      { name: "cadrega_bots", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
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
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools:
        owner.kind === "chat"
          ? BOTS_TOOL_DEFINITIONS.filter((t) => CHAT_BOTS_TOOLS.includes(t.name as BotsToolName))
          : BOTS_TOOL_DEFINITIONS,
    }));
    mcp.setRequestHandler(
      CallToolRequestSchema,
      async (request): Promise<CallToolResult> => {
        try {
          if (!runner) throw new Error("Bots are unavailable");
          const call = parseBotsCall(request.params.name, request.params.arguments);
          const result = await runner(owner, call.name, call.args as never);
          return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          };
        } catch (error) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text:
                  error instanceof z.ZodError
                    ? z.prettifyError(error)
                    : error instanceof Error
                      ? error.message
                      : String(error),
              },
            ],
          };
        }
      },
    );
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
  if (!address || typeof address === "string")
    throw new Error("Bots server did not bind");
  const url = `http://127.0.0.1:${address.port}/mcp`;
  return {
    url,
    /** The engine answers the calls; it exists only after this server. */
    bind(run: BotsToolRunner) {
      runner = run;
    },
    /** A token for one conversation's provider session. Revoke it when the session ends. */
    issue(owner: BotsOwner) {
      const token = randomBytes(32).toString("hex");
      tokens.set(token, { ...owner });
      return {
        access: { url, token },
        revoke() {
          tokens.delete(token);
        },
      };
    },
    diagnostics: () => ({ tokens: tokens.size, requests: connections.size }),
    async close() {
      closed = true;
      tokens.clear();
      const done = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      for (const res of connections) res.destroy();
      server.closeAllConnections();
      await Promise.allSettled([...transports].map((t) => t.close()));
      await done;
    },
  };
}
export type BotsMcp = Awaited<ReturnType<typeof serveBotsMcp>>;
