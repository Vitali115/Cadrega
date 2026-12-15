import { z } from "zod";
import { serveMcpAuthority, type McpTool } from "../mcp-authority";
import type { Importer } from "./importer";

/**
 * The agent's way in (docs/import.md): a person pastes a ChatGPT/Codex link in
 * a chat and says «importami questa». Two short tools, offered only to the
 * person's own chats (not to Bots, not to chats an agent started): every
 * server costs every session its definitions.
 */
export const IMPORT_SERVER = "cadrega_import";
export const IMPORT_INSTRUCTION = `To bring a chat of the Codex/ChatGPT app into Cadrega (a codex://threads/… link, or the person asks for their Codex chats), use the cadrega_import tools: import_chat with the link or id, importable_chats to see what a folder or a search has.`;

const TOOLS = {
  import_chat: {
    description:
      "Imports one thread of the Codex/ChatGPT app on this computer as a Cadrega chat, by its link (codex://threads/<id>) or id: its whole history, in the project of its folder (or without a project until one is made for that folder). Importing again brings only what the thread gained since. Returns the chat's id and title; a long thread goes on importing after the answer.",
    input: z.object({ link: z.string().trim().min(1).max(300).describe("codex://threads/<id>, or the thread id") }),
    annotations: { title: "Import a Codex chat", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  importable_chats: {
    description:
      "Lists the Codex/ChatGPT app's threads on this computer that a search or a folder has: id, link, title, folder, date, and whether each can be imported, is already in Cadrega, or cannot be (and why).",
    input: z.object({
      search: z.string().max(200).optional().describe("Words of the title or folder"),
      folder: z.string().max(4096).optional().describe("Exactly this folder"),
      limit: z.number().int().min(1).max(50).default(20),
    }),
    annotations: { title: "List importable Codex chats", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
} satisfies Record<string, McpTool>;
export const IMPORT_TOOL_NAMES = Object.keys(TOOLS);

const STATES = { new: "da importare", imported: "già importata", behind: "già importata, il thread è andato avanti", cadrega: "già in Cadrega", unavailable: "non importabile" } as const;

/** Runs one call; shared by the MCP server and the tests. */
export async function runImportTool(importer: Importer, name: string, input: unknown) {
  if (name === "import_chat") {
    const { link } = TOOLS.import_chat.input.parse(input);
    const result = await importer.importRef(link, 25_000);
    return {
      chat: result.conversationId,
      title: result.title,
      outcome: result.outcome,
      turns: result.turns,
      state: result.state,
      ...(result.note ? { note: result.note } : {}),
    };
  }
  if (name === "importable_chats") {
    const args = TOOLS.importable_chats.input.parse(input);
    const list = await importer.list({ ...(args.search ? { search: args.search } : {}), ...(args.folder ? { folder: args.folder } : {}), limit: args.limit });
    return {
      total: list.total,
      threads: list.threads.map((t) => ({
        id: t.id,
        link: `codex://threads/${t.id}`,
        title: t.title,
        folder: t.folder,
        updated: new Date(t.updatedAt).toISOString().slice(0, 10),
        state: t.changed ? "già importata, il thread è cambiato" : STATES[t.state],
        ...(t.reason ? { why: t.reason } : {}),
        ...(t.conversationId ? { chat: t.conversationId } : {}),
      })),
    };
  }
  throw new Error(`Unknown tool ${name}`);
}

export async function serveImportMcp() {
  return serveMcpAuthority<{ conversationId: string }>({ name: IMPORT_SERVER, tools: TOOLS, requestTimeoutMs: 60_000 });
}
