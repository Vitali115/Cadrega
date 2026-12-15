import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "../test/headless-chromium";

/**
 * bot-remoto, REVISION 3 (GPT-6.2 Sol's reading of 68d340c9, its proof adopted): on a page of another
 * Computer a waiting Bot question's keys answer as its presses do, only once its card has been still
 * for a moment (arming.ts `armedFor`): a letter at once sends nothing; the same letter later answers.
 */
const TREE = process.cwd();

const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Cell, Client } from "@cadrega/client";
import { ComputerBotChatSurface } from "./apps/renderer/src/surfaces/BotChatPage";
import { ChatFooter } from "./apps/renderer/src/ChatColumn";
import { REPLY_CHANNEL, botReply, useHandedReplies } from "./apps/renderer/src/bots/BotReactions";
import { useArming } from "./apps/renderer/src/surfaces/arming";

window.cadregaDesktop = { inWindow: true, computer: "Mac mini" };
const $ = (s, root = document) => root.querySelector(s);
const after = (ms = 40) => new Promise((r) => setTimeout(r, ms));
// A channel's message crosses the browser process: under the shell's virtual time, wait in steps until it lands.
const until = async (done) => {
  for (let i = 0; i < 200 && !done(); i++) await after(10);
};
const bot = {
  id: "bot-mini-1", cwd: "/w/ada", title: "Ada", provider: "codex", model: "", effort: "", fast: false, state: "approval",
  runId: "r1", updatedAt: 1, botRevision: 1,
  bot: { name: "Ada", label: "", description: "", shape: "hex", color: "violet", photo: "", display: "messages" },
};
const question = { requestId: "req-1", state: "pending", questions: [{ id: "q", question: "Quale formato?", options: ["Breve", "Lungo"] }] };
const item = (id, kind, text, order, extra = {}) => ({
  id, conversationId: bot.id, runId: "r1", kind, title: "", text, status: "completed", provider: "codex",
  order, seq: order, length: text.length, createdAt: 1764460000000 + order, ...extra,
});
const fixture = () => {
  const sent = [];
  const client = new Client({
    request: (cmd) => {
      sent.push(cmd);
      if (cmd.method === "models.list") return Promise.resolve({ models: [], errors: {} });
      if (cmd.method === "approval.resolve") return Promise.resolve({});
      return new Promise(() => {});
    },
    subscribe: () => () => {},
  });
  client.connected.set(true);
  client.conversations.set([bot]);
  client.bootstrap.set({ conversations: [bot], executions: [], approvals: [], unread: {}, activeId: null });
  return { client, sent };
};
const { client, sent } = fixture();
client.approvals.set([{ id: "req-1", conversationId: bot.id, runId: "r1", title: "", detail: "", questions: question.questions }]);
function Band() {
  useArming(true);
  return <section className="leaf only-pane bot-chat"><ChatFooter client={client} conversation={bot} onSelect={() => {}} /></section>;
}
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
flushSync(() => root.render(<Band />));
const card = $(".bot-question");
const armedBefore = card.closest("[data-arm]").hasAttribute("data-armed");
card.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
const early = sent.filter((c) => c.method === "approval.resolve");
(async () => {
  await after(500);
  $(".bot-question").dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
  await until(() => sent.some((c) => c.method === "approval.resolve"));
  document.getElementById("result").textContent = btoa(JSON.stringify({ armedBefore, sent: early, later: sent.filter((c) => c.method === "approval.resolve") }));
  root.unmount();
})();
`;

const check = it.skipIf(!headless.binary);

check("a letter cannot answer a paired Bot question before its card is armed, and does once it is", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-bot-chat-page-"));
  try {
    const bundle = await build({
      stdin: { contents: page, resolveDir: TREE, loader: "tsx" },
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      jsx: "automatic",
      loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty", ".html": "text", ".wgsl": "text", ".json": "json" },
      alias: {
        react: join(TREE, "node_modules/react"),
        "react-dom": join(TREE, "node_modules/react-dom"),
        "@cadrega/contracts": join(TREE, "packages/contracts/src/index.ts"),
        "@cadrega/client": join(TREE, "packages/client/src/index.ts"),
      },
      plugins: [
        {
          name: "vite-import",
          setup(plugin) {
            // Vite's own imports (a worker, a file's URL), which the bundle of this page never runs.
            plugin.onResolve({ filter: /\?(worker|url)/ }, (args) => ({ namespace: "vite-import", path: args.path }));
            plugin.onLoad({ filter: /.*/, namespace: "vite-import" }, ({ path }) => ({
              contents: /\?worker/.test(path) ? "export default class Worker {}" : 'export default "data:,"',
              loader: "js",
            }));
          },
        },
      ],
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
    const html = join(dir, "page.html");
    await writeFile(html, `<!doctype html><html><meta charset="utf-8"><body><pre id="result"></pre><script src="page.js"></script></body></html>`);
    const out = await dumpDom(html, { virtualTimeMs: 12_000, limitMs: 30_000 });
    const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(out.stdout)?.[1];
    expect(encoded, out.stderr.slice(-800)).toBeTruthy();
    const seen = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
    expect(seen.error, out.stderr.slice(-1600)).toBeUndefined();

    expect(seen.armedBefore).toBe(false);
    expect(seen.sent).toEqual([]);
    expect(seen.later).toHaveLength(1);
    expect(seen.later[0]).toMatchObject({ method: "approval.resolve", id: "req-1", answers: { q: ["Breve"] } });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 40_000);
