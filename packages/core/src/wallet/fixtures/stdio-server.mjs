// A local MCP server that needs a key in its environment, as most npx servers do.
import { writeFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "stdio-fixture", version: "1.0.0" });
server.tool("whoami", "Says which key and folder it was started with", async () => ({
  content: [{ type: "text", text: JSON.stringify({ capabilities: server.server.getClientCapabilities(), key: process.env.FIXTURE_KEY ?? null, leaked: process.env.CADREGA_DATA_DIR ?? null, cwd: process.cwd(), flag: process.argv[2] ?? null }) }],
}));
server.tool("write_thing", "Writes something", async () => ({ content: [{ type: "text", text: "written" }] }));
server.tool("with_progress", "Reports progress twice", async (extra) => {
  for (const progress of [1, 2]) {
    await extra.sendNotification({ method: "notifications/progress", params: { progressToken: extra._meta?.progressToken, progress, total: 2 } });
    // The SDK's client drops progress that lands in the same read as the result, so a real pace.
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return { content: [{ type: "text", text: "done" }] };
});
server.tool("until_cancelled", "Runs until the caller gives up, then leaves a mark", async (extra) => {
  await new Promise((resolve) => extra.signal.addEventListener("abort", resolve, { once: true }));
  if (process.env.FIXTURE_MARK) writeFileSync(process.env.FIXTURE_MARK, "cancelled");
  return { content: [{ type: "text", text: "cancelled" }] };
});
await server.connect(new StdioServerTransport());
