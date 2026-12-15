// A data folder with chats and tabs, to see the panel's chrome in the shell and in the web
// build alike (docs/shell.md, "The panel's chrome"):
//
//   pnpm build && node scripts/shell/demo-panel.mjs .test-data/shell-panel
//
// Starts the core alone on that folder (CADREGA_DEMO=1), makes three chats that answer at
// once (so they are Completate, the moveset's spaces), and gives tabs to the new chat's page
// and to each chat: beside the chat, crowded past what the strip holds, and over the whole
// workspace with the chat as a tab. It prints the chats' ids. Then
//
//   CADREGA_DATA_DIR=<copy of it> cargo run --release -p cadrega-shell -- [--chat <id>] [--open pano] --shot shell.png 8
//   env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/shell/capture-web.mjs web.png data=<it> [select=<title>]
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const dir = resolve(process.argv[2] ?? ".test-data/shell-panel");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

const core = spawn("node", ["dist/core/core.mjs"], {
  env: { ...process.env, CADREGA_DATA_DIR: dir, CADREGA_DEMO: "1", ELECTRON_RUN_AS_NODE: undefined },
  stdio: ["ignore", "pipe", "inherit"],
});
const address = await new Promise((done, fail) => {
  let text = "";
  core.stdout.on("data", (chunk) => {
    text += chunk;
    const found = /Cadrega 3: (\S+)/.exec(text);
    if (found) done(found[1]);
  });
  core.on("exit", (code) => fail(new Error(`the core stopped (${code})`)));
});
const [origin, token] = address.split("/#");
let seq = 0;
async function rpc(body) {
  const response = await fetch(`${origin}/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok || json.error) throw new Error(`${body.method}: ${JSON.stringify(json.error ?? json)}`);
  return json.result;
}
const apply = (ops) => rpc({ method: "workspace.apply", ops, clientId: "demo-panel", seq: ++seq });
const id = () => randomUUID();

try {
  const cwd = resolve(".");
  const chats = [];
  for (const title of ["Sistemare il login", "Nuovo onboarding", "Report trimestrale"]) {
    const chat = await rpc({ method: "conversation.create", provider: "demo", cwd, title });
    await rpc({ method: "run.start", conversationId: chat.id, text: "Ciao" });
    chats.push(chat);
  }
  // The demo agent answers at once: wait for the three turns to end.
  for (let i = 0; i < 50; i++) {
    const boot = await rpc({ method: "bootstrap" });
    const done = chats.every((c) => boot.conversations.find((x) => x.id === c.id)?.state !== "running");
    if (done) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  for (const chat of chats) await rpc({ method: "conversation.rename", conversationId: chat.id, title: chat.title });
  const [login, onboarding, report] = chats;

  // The new chat's page: four tabs beside it, the canvas in front.
  const canvas = id();
  await apply([
    { type: "tool.open", owner: "new", tool: "canvas", id: canvas },
    { type: "file.open", owner: "new", path: "apps/shell/src/shell.rs", cwd, preview: false, id: id() },
    { type: "tool.open", owner: "new", tool: "terminal", id: id() },
    { type: "tab.new", owner: "new", id: id() },
    { type: "tab.select", owner: "new", tabId: canvas },
  ]);
  // A chat with more tabs than the strip holds beside it, one pinned.
  const review = id();
  await apply([
    { type: "tool.open", owner: login.id, tool: "review", id: review },
    { type: "file.open", owner: login.id, path: "docs/shell.md", cwd, preview: false, id: id() },
    { type: "file.open", owner: login.id, path: "package.json", cwd, preview: false, id: id() },
    { type: "tool.open", owner: login.id, tool: "terminal", id: id() },
    { type: "tool.open", owner: login.id, tool: "agents", id: id() },
    { type: "tool.open", owner: login.id, tool: "media", id: id() },
    { type: "tab.new", owner: login.id, id: id() },
    { type: "tab.select", owner: login.id, tabId: review },
  ]);
  // A chat over the whole workspace, the chat itself in front.
  await apply([
    { type: "tool.open", owner: onboarding.id, tool: "canvas", id: id() },
    { type: "file.open", owner: onboarding.id, path: "README.md", cwd, preview: false, id: id() },
    { type: "view.set", owner: onboarding.id, view: "full", id: id() },
    { type: "tab.select", owner: onboarding.id, tabId: "chat" },
  ]);
  // A page beside its chat, in front: the browser's row over it.
  const page = id();
  await apply([
    { type: "tool.open", owner: report.id, tool: "page", id: id() },
    { type: "browser.sync", scope: report.id, first: false, pages: [{ id: page, conversationId: report.id, url: "https://example.com/", title: "Example Domain" }] },
  ]);
  const doc = (await rpc({ method: "workspace.get" })).workspace;
  const pageTab = doc.tabs.find((t) => t.browser?.tabId === page);
  if (pageTab) await apply([{ type: "tab.select", owner: report.id, tabId: pageTab.id }]);
  for (const chat of chats) console.log(`${chat.id}  ${chat.title}`);
} finally {
  await new Promise((done) => {
    core.once("exit", done);
    core.kill();
  });
}
