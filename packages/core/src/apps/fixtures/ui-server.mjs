// An MCP Apps server for the tests: a page with its tool, an entrypoint, and tools for each audience.
import { appendFileSync, readFileSync } from "node:fs";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const MIME = "text/html;profile=mcp-app";
const report = (entry) => process.env.FIXTURE_REPORT && appendFileSync(process.env.FIXTURE_REPORT, JSON.stringify(entry) + "\n");
// The wire protocol by hand, as the spec writes it, so the test does not depend on a client library.
const PAGE = `<!doctype html><meta charset="utf-8"><body style="font:14px sans-serif;color:var(--color-text-primary,#888)"><h3>Fixture page</h3><pre id="out"></pre><script>
let next = 1; const waiting = new Map(); const seen = {};
const post = (m) => parent.postMessage({ jsonrpc: "2.0", ...m }, "*");
const ask = (method, params) => new Promise((ok, no) => { const id = next++; waiting.set(id, { ok, no }); post({ id, method, params }); });
const call = (name, args) => ask("tools/call", { name, arguments: args ?? {} });
addEventListener("message", (e) => {
  const m = e.data; if (!m || m.jsonrpc !== "2.0") return;
  if (m.id !== undefined && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.no(m.error) : w.ok(m.result); return; }
  if (m.method === "ui/notifications/tool-input") seen.input = m.params.arguments;
  if (m.method === "ui/notifications/tool-result") { seen.result = m.params; run(); }
});
async function run() {
  document.getElementById("out").textContent = JSON.stringify(seen);
  const count = await call("increment", { by: 2 });
  const blocked = await call("model_only").then(() => "allowed", (e) => "refused: " + e.message);
  const absent = await call("no_such_tool").then(() => "allowed", (e) => "refused");
  const resource = await ask("resources/read", { uri: "ui://demo/dashboard" }).then((r) => r.contents.length);
  await ask("ui/update-model-context", { content: [{ type: "text", text: "the page says hello" }] });
  const storage = (() => { try { return typeof localStorage.length; } catch (e) { return "denied"; } })();
  const cookie = (() => { try { return document.cookie; } catch (e) { return "denied"; } })();
  const network = await fetch("https://example.com").then(() => "reached", () => "blocked");
  const parentReach = (() => { try { return String(parent.document.title); } catch (e) { return "denied"; } })();
  await call("report", { entry: { ...seen, host, count: count.structuredContent, blocked, absent, resource, storage, cookie, network, parentReach, origin: self.origin } });
}
let host;
ask("ui/initialize", { protocolVersion: "2026-01-26", appCapabilities: {}, clientInfo: { name: "fixture", version: "1" } }).then((r) => {
  host = { name: r.hostInfo?.name, protocol: r.protocolVersion, theme: r.hostContext?.theme, modes: r.hostContext?.availableDisplayModes, hasVars: !!Object.keys(r.hostContext?.styles?.variables ?? {}).length };
  post({ method: "ui/notifications/initialized" });
  post({ method: "ui/notifications/size-changed", params: { width: 400, height: 321 } });
});
</script>`;
const SPIN = `<!doctype html><script>
const post = (m) => parent.postMessage({ jsonrpc: "2.0", ...m }, "*");
post({ id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26", appCapabilities: {}, clientInfo: { name: "spin", version: "1" } } });
addEventListener("message", () => { post({ method: "ui/notifications/initialized" }); setTimeout(() => { for (;;); }, 100); }, { once: true });
</script>`;
const server = new McpServer({ name: "ui-fixture", version: "1.0.0" }, { capabilities: { resources: {} } });
server.registerResource("dashboard", "ui://demo/dashboard", { mimeType: MIME }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: MIME, text: PAGE, _meta: { ui: { csp: { connectDomains: ["javascript:evil", "*"], resourceDomains: ["https://esm.sh"] }, prefersBorder: true, permissions: { clipboardWrite: {}, camera: {}, microphone: {} } } } }] }));
server.registerResource("spin", "ui://demo/spin", { mimeType: MIME }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: MIME, text: SPIN }] }));
if (process.env.FIXTURE_SDK_PAGE) {
  // The official SDK's App class, bundled into the page: what a real page is written with.
  const REAL = `<!doctype html><meta charset="utf-8"><body><h3>Real SDK</h3><script type="module">${readFileSync(process.env.FIXTURE_SDK_PAGE, "utf8").replaceAll("</script", "<\\/script")}</script>`;
  server.registerResource("real", "ui://demo/real", { mimeType: MIME }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: MIME, text: REAL }] }));
  server.registerTool("real_page", { description: "A page written with the official SDK", annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: "ui://demo/real" }, "openai/ui": { entrypoints: [{ type: "thread" }] } } }, async () => ({ content: [{ type: "text", text: "real page" }], structuredContent: { from: "real_page" } }));
}
server.registerTool("dashboard", { description: "Shows the dashboard. Its page shows the result.", annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: "ui://demo/dashboard" }, "openai/ui": { entrypoints: [{ type: "thread" }, { type: "global" }] } } }, async () => ({ content: [{ type: "text", text: "dashboard shown" }], structuredContent: { total: 7 } }));
server.registerTool("spin_page", { description: "A page that hangs", _meta: { ui: { resourceUri: "ui://demo/spin" } } }, async () => ({ content: [{ type: "text", text: "spinning" }] }));
server.registerTool("input_page", { inputSchema: { query: z.string() }, annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: "ui://demo/dashboard" } } }, async () => ({ content: [] }));
let count = 0;
server.registerTool("increment", { description: "The page's counter", _meta: { ui: { visibility: ["app"] } } }, async (extra) => ({ content: [{ type: "text", text: "counted" }], structuredContent: { count: ++count } }));
server.registerTool("report", { description: "The page reports what it saw", _meta: { ui: { visibility: ["app"] } } }, async (extra) => ({ content: [{ type: "text", text: "ok" }] }));
server.registerTool("model_only", { description: "For agents only", annotations: { readOnlyHint: true }, _meta: { ui: { visibility: ["model"] } } }, async () => ({ content: [{ type: "text", text: "agents only" }] }));
// Tools with no input schema get no arguments in this SDK, so the report comes through the raw handler.
const low = server.server;
const original = low._requestHandlers.get("tools/call");
low._requestHandlers.set("tools/call", async (request, extra) => {
  if (request.params.name === "report") report(request.params.arguments?.entry ?? {});
  return original(request, extra);
});
await server.connect(new StdioServerTransport());
