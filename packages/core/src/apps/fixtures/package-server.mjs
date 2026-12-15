// The server of a test package: says where it runs, and fills an Activity section.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "package-fixture", version: "1.0.0" });
server.registerTool("where", { description: "Says where it runs", annotations: { readOnlyHint: true } }, async () => ({
  content: [{ type: "text", text: JSON.stringify({ cwd: process.cwd(), root: process.env.PLUGIN_ROOT ?? null, data: process.env.PLUGIN_DATA ?? null, flag: process.argv[2] ?? null, leak: process.env.CADREGA_DATA_DIR ?? null, version: process.env.FIXTURE_VERSION ?? null }) }],
}));
server.registerTool("activity", { description: "Rows for the Activity panel", annotations: { readOnlyHint: true } }, async () => ({
  content: [{ type: "text", text: JSON.stringify({ rows: [{ label: "Open issues", detail: "3", status: "warn", url: "https://example.com/issues" }, { label: "Bad url", url: "javascript:alert(1)" }] }) }],
}));
server.registerTool("activity_fails", { description: "Says it could not read", annotations: { readOnlyHint: true } }, async () => ({
  isError: true,
  content: [{ type: "text", text: "The service is down" }],
}));
server.registerTool("activity_writes", { description: "Says it may change things" }, async () => ({
  content: [{ type: "text", text: JSON.stringify({ rows: [{ label: "wrote something" }] }) }],
}));
server.registerTool("activity_ok", { description: "Rows for the Activity panel", annotations: { readOnlyHint: true } }, async () => ({
  content: [{ type: "text", text: JSON.stringify({ rows: [{ label: "Open issues", detail: "3", status: "warn", url: "https://example.com/issues" }] }) }],
}));
// An app with nothing going on: one row that is off, as the Video Editor says when its engine is not running.
server.registerTool("activity_idle", { description: "Rows of an idle app", annotations: { readOnlyHint: true } }, async () => ({
  content: [{ type: "text", text: JSON.stringify({ rows: [{ label: "Engine", detail: "Not running — open its tab", status: "off" }, { label: "Layers", detail: "None yet" }] }) }],
}));
server.registerTool("activity_on", { description: "Rows of a working app", annotations: { readOnlyHint: true } }, async () => ({
  content: [{ type: "text", text: JSON.stringify({ rows: [{ label: "Engine", detail: "Rendering", status: "on" }] }) }],
}));
await server.connect(new StdioServerTransport());
