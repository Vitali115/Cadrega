import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { WalletOwner } from "../wallet/proxy";
import { APPS_SERVER, type AppService } from "./service";
import type { AppViews } from "./views";

const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required, additionalProperties: false });
const TOOLS = [
  {
    name: "apps_list",
    description: "List the apps the person installed that bring skills, with each skill's name and what it is for.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: "apps_skill",
    description: "Read a skill of an installed app, or a file beside it. Read it before doing what it describes. The answer says which other files the skill has and the folder they are in.",
    inputSchema: object(
      {
        app: { type: "string", description: "The app's id, from your instructions or apps_list" },
        skill: { type: "string", description: "The skill's name" },
        file: { type: "string", description: "A file of the skill, relative to its folder. Default SKILL.md" },
      },
      ["app", "skill"],
    ),
    annotations: { readOnlyHint: true },
  },
];
const DATA_TOOLS = [
  {
    name: "apps_data_get",
    description: "Read the data an app made for the person keeps: one key, or everything when no key is given.",
    inputSchema: object({ app: { type: "string", description: "The app's id" }, key: { type: "string" } }, ["app"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "apps_data_set",
    description: "Change a value of the data an app made for the person keeps. A value of null removes the key.",
    inputSchema: object({ app: { type: "string", description: "The app's id" }, key: { type: "string" }, value: {} }, ["app", "key"]),
  },
];
/** Only for a chat working in the app's own source folder. */
const BUILDER_TOOLS = [
  {
    name: "apps_check",
    description: "Run the gates on the app in this folder: the package, its page, secrets, addresses it does not declare, its server, its page in a hidden window with every check of published versions. If they pass it keeps an immutable version, ready for apps_preview and apps_publish. Nothing in use changes either way.",
    inputSchema: object({}),
  },
  {
    name: "apps_preview",
    description: "Open the latest version that passed apps_check beside this chat, for the person to try. Everyone else keeps the version in use.",
    inputSchema: object({}),
  },
  {
    name: "apps_publish",
    description: "Make the latest version that passed apps_check the one in use. Only when the person asks. If it reaches more than the version in use, the person has to do it in My apps.",
    inputSchema: object({}),
  },
  {
    name: "apps_versions",
    description: "The versions of the app in this folder, which is in use and which is waiting.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: "apps_rollback",
    description: "Go back to a version that was in use before. Only when the person asks.",
    inputSchema: object({ version: { type: "string", description: "The version's id, from apps_versions" } }, ["version"]),
  },
];
/** Read-only, and Claude would ask for each: see claude-session.ts. */
export const APPS_READ_TOOLS = TOOLS.map((tool) => `mcp__${APPS_SERVER}__${tool.name}`);

/** The `/apps` route of the Wallet's proxy. Stateless, with the session's own token. */
export function appsRoute(apps: AppService, views?: AppViews) {
  return async (owner: WalletOwner, req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1_000_000) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      res.writeHead(400).end();
      return;
    }
    const mcp = new Server({ name: APPS_SERVER, version: "1.0.0" }, { capabilities: { tools: {} } });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once("close", () => void mcp.close().catch(() => {}));
    const builder = apps.builtAt(owner.cwd);
    const madeForPerson = (id: unknown) => {
      const app = typeof id === "string" ? apps.get(id) : undefined;
      if (!app || app.tier !== "built" || !app.enabled) throw new Error("There is no such app, or it is turned off.");
      return app;
    };
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...TOOLS, ...(views ? DATA_TOOLS : []), ...(builder && views ? BUILDER_TOOLS : [])] }));
    mcp.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      try {
        if (request.params.name === "apps_list") return { content: [{ type: "text", text: JSON.stringify(await apps.listForAgent(owner.provider), null, 2) }] };
        if (request.params.name === "apps_skill") {
          if (typeof args.app !== "string" || typeof args.skill !== "string" || (args.file !== undefined && typeof args.file !== "string")) throw new Error("apps_skill needs app and skill.");
          const { text, ...about } = await apps.skill(args.app, args.skill, args.file as string | undefined, owner.provider);
          return { content: [{ type: "text", text }, { type: "text", text: JSON.stringify(about) }] };
        }
        if (views && request.params.name === "apps_data_get") {
          const answer = await views.readData(madeForPerson(args.app).id, args.key);
          return { content: [{ type: "text", text: JSON.stringify(answer) }] };
        }
        if (views && request.params.name === "apps_data_set") {
          const answer = await views.writeData(madeForPerson(args.app).id, args.key, args.value);
          return { content: [{ type: "text", text: JSON.stringify(answer) }] };
        }
        if (builder && views) {
          // Named by the folder the chat works in, never by an argument: a builder reaches its own app.
          const id = builder.id;
          if (request.params.name === "apps_check") {
            const report = await apps.checkBuilt(id, views.pageChecker(id));
            return { ...(report.passed ? {} : { isError: true }), content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
          }
          if (request.params.name === "apps_preview") {
            const app = apps.get(id)!;
            const version = app.next ?? app.current;
            if (!version) throw new Error("There is no version yet. Run apps_check first.");
            apps.requestOpen(owner.conversationId, { kind: "package", appId: id, version }, app.name);
            const wider = (await apps.widens(app, version)).length > 0;
            return { content: [{ type: "text", text: JSON.stringify({ opened: true, version, ...(wider ? { note: "It reaches more than the version in use, so this preview has its own empty data and no tools until the person publishes it." } : {}) }) }] };
          }
          if (request.params.name === "apps_publish") return { content: [{ type: "text", text: JSON.stringify(await apps.publishAsAgent(id)) }] };
          if (request.params.name === "apps_versions") {
            const app = apps.get(id)!;
            return { content: [{ type: "text", text: JSON.stringify({ current: app.current, next: app.next, versions: app.versions }) }] };
          }
          if (request.params.name === "apps_rollback") {
            if (typeof args.version !== "string") throw new Error("apps_rollback needs a version.");
            return { content: [{ type: "text", text: JSON.stringify(await apps.rollbackAsAgent(id, args.version)) }] };
          }
        }
        throw new Error(`There is no tool called ${request.params.name}.`);
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
      }
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  };
}
