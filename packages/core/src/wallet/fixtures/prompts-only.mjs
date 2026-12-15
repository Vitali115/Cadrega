// A local MCP server with prompts and no tools at all.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "prompts-fixture", version: "1.0.0" });
server.prompt("hello", "Says hello", async () => ({ messages: [{ role: "user", content: { type: "text", text: "hello" } }] }));
await server.connect(new StdioServerTransport());
