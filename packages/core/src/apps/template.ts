/** What a new agent-made app starts from: a page that already talks to Cadrega and keeps its data. */
const HOST_JS = `// The page's way to Cadrega: MCP Apps over postMessage. Keep this file; build on the functions it exports.
let next = 1;
const waiting = new Map();
const post = (message) => parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
const ask = (method, params) =>
  new Promise((ok, no) => {
    const id = next++;
    waiting.set(id, { ok, no });
    post({ id, method, params });
  });
addEventListener("message", (event) => {
  const message = event.data;
  if (!message || message.jsonrpc !== "2.0" || message.id === undefined || !waiting.has(message.id)) return;
  const { ok, no } = waiting.get(message.id);
  waiting.delete(message.id);
  message.error ? no(new Error(message.error.message)) : ok(message.result);
});
/** Call once. Resolves with the host's context: theme, display mode, sizes. */
export async function connect() {
  const { hostContext } = await ask("ui/initialize", { protocolVersion: "2026-01-26", appCapabilities: {}, clientInfo: { name: "app", version: "1.0.0" } });
  post({ method: "ui/notifications/initialized" });
  return hostContext ?? {};
}
/** A tool of this app's server, or app_data_get / app_data_set. */
export const callTool = (name, args = {}) => ask("tools/call", { name, arguments: args });
/** Kept on this computer, readable by agents too. A value of null removes the key. */
export const load = async (key) => (await callTool("app_data_get", { key })).structuredContent?.value ?? null;
export const save = (key, value) => callTool("app_data_set", { key, value });
/** Tells the agent in the chat what the page shows now. Each call replaces the last. */
export const tellAgent = (text) => ask("ui/update-model-context", { content: [{ type: "text", text }] });
/** Asks to send a message to the chat. The person sees it and decides. */
export const sendMessage = (text) => ask("ui/message", { role: "user", content: { type: "text", text } });
`;
const INDEX = (name: string) => `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${name.replace(/[<&"]/g, "")}</title>
    <style>
      body {
        margin: 0;
        padding: 16px;
        color: var(--color-text-primary);
        font-family: var(--font-sans);
      }
    </style>
  </head>
  <body>
    <h1 id="title">${name.replace(/[<&"]/g, "")}</h1>
    <script type="module">
      import { connect } from "./host.js";
      await connect();
    </script>
  </body>
</html>
`;
export const templateFiles = (name: string) => ({ "view/index.html": INDEX(name), "view/host.js": HOST_JS });

export const BUILDER_INSTRUCTION = (name: string, id: string) => `\nThis folder is the source of the Cadrega app ${name} (id ${id}), which you are building for the person. It is an Agent Plugins package:
- plugin.json names it. com.cadrega/app.json says what it shows: surfaces.tab.entry is its page, surfaces.activity a section of the Activity panel filled by a read-only tool of its server (rows of {label, detail, status, url}), csp the addresses the page may reach, checks what must keep working.
- view/ is the page. It runs in a sandboxed frame with an opaque origin: no cookies, no localStorage, no network unless declared in csp, no peer connections unless the app says "peerConnections": true and the person allows them. view/host.js is how it talks to Cadrega: connect, callTool, load and save for its data, tellAgent, sendMessage. Style it with the person's theme variables (--color-text-primary, --color-background-primary, --font-sans…).
- mcp.json and a server give every agent tools, in any chat, through the person's Wallet. skills/<name>/SKILL.md gives them instructions. Add them only if the app needs them. "providers": ["claude"] in com.cadrega/app.json keeps its tools and skills to those agents.
Work like this. Before writing, say in a few short lines what the app will do and ask if something is unclear. Add to com.cadrega/app.json what must keep working, run by Cadrega in a hidden window, with steps among click, type, expect, wait and reopen: "checks": [{"id": "adds-one", "steps": [{"click": "#add"}, {"type": ["#name", "Ada"]}, {"expect": {"selector": "#n", "text": "1"}}, {"wait": 100}, {"reopen": true}, {"expect": {"selector": "#n", "text": "1"}}]}]. Each check starts from a fresh page with empty data; reopen closes the page and opens it again with its data.
When a change is ready, call apps_check of the cadrega_apps server: it runs the gates and, if they pass, keeps an immutable version. Fix what it reports; never remove a check to pass, because checks of published versions keep running. Then apps_preview opens that version beside the chat for the person to try. Publish with apps_publish only when the person asks. A new page reaching nothing new is yours to publish. If the app reaches a new address, or its server's code or its skills changed, the person publishes it themselves in My apps, and until then its preview has its own empty data and no tools. If a server needs a secret, it has to start without one and say so when called, since the gates run it with none.`;
