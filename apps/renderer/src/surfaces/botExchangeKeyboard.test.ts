import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { drivePage, headless } from "../test/headless-chromium";

/**
 * bot-remoto, REVISION 3 (GPT-6.2 Sol's second reading of 32606fba, its proof adopted): while a paired
 * Bot's read-only exchange is open in its timeline page, the composer page's field is out of reach —
 * a trusted Return (the browser's own key events) sends nothing and the draft stays; closed, the field
 * is back with the draft, and a Return sends it once.
 */
const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Cell, Client } from "@cadrega/client";
import { ComputerBotChatSurface } from "./apps/renderer/src/surfaces/BotChatPage";
import { ChatFooter } from "./apps/renderer/src/ChatColumn";
import { REPLY_CHANNEL, botReply, useHandedReplies } from "./apps/renderer/src/bots/BotReactions";
import { useArming } from "./apps/renderer/src/surfaces/arming";
import { botThread } from "./apps/renderer/src/bots/BotThread";
import { threadsElsewhere, useThreadsElsewhere } from "./apps/renderer/src/bots/threadElsewhere";

window.cadregaDesktop = { inWindow: true, computer: "Mac mini" };
// The pages' channel (one origin's BroadcastChannel) in this document: the browser's own crosses its
// browser process, which the shell's virtual time does not wait for (a message could land after the
// read: Sol's two failed runs). This one delivers in the page's own task queue, as the real one does
// between the pages: every other open channel of the name hears a copy, never the one that posted.
const rooms = new Map();
class PageChannel {
  constructor(name) {
    this.name = name;
    this.onmessage = null;
    this.closed = false;
    if (!rooms.has(name)) rooms.set(name, new Set());
    rooms.get(name).add(this);
  }
  postMessage(data) {
    if (this.closed) throw new DOMException("closed", "InvalidStateError");
    const copy = structuredClone(data);
    for (const other of rooms.get(this.name)) if (other !== this) setTimeout(() => { if (!other.closed) other.onmessage?.({ data: copy }); }, 0);
  }
  close() {
    this.closed = true;
    rooms.get(this.name)?.delete(this);
  }
}
window.BroadcastChannel = PageChannel;
const $ = (s, root = document) => root.querySelector(s);
const after = (ms = 40) => new Promise((r) => setTimeout(r, ms));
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
const {client, sent} = fixture();
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
flushSync(() => root.render(<section className="leaf only-pane bot-chat"><ChatFooter client={client} conversation={bot} focusInput onSelect={() => {}} /></section>));
const field = () => $("textarea.composer-input");
window.proof = {
  open: () => flushSync(() => threadsElsewhere.set(new Set([bot.id]))),
  staleReturn: () => field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
  close: () => flushSync(() => threadsElsewhere.set(new Set())),
  focus: () => field().focus(),
  state: () => ({
    text: field().value,
    focused: document.activeElement === field(),
    inert: !!field().closest("[inert]"),
    rendered: field().getClientRects().length > 0,
    commands: sent.filter(c => c.method === "queue.add" || c.method === "run.start"),
  }),
};
`;

const bridge = `
  export const shell = { request: async (r) => { (window.botChatFixture.requests ??= []).push(r); return {}; } };
`;
// The page's hooks to the shell and its client are this fixture's; the rest is the real code.
const hooks = `
  import { useEffect, useSyncExternalStore } from "react";
  export const useSurfaceClient = () => window.botChatFixture.client;
  export const useSurfaceContext = () => {
    const cell = window.botChatFixture.context;
    return useSyncExternalStore((f) => cell.subscribe(f), () => cell.get());
  };
  export const useFollowedChat = (_client, chat, visible) => {
    useEffect(() => void window.botChatFixture.followed.push([chat, visible]), [chat, visible]);
    // How many times its timeline's page was read: the fixture's, else read once.
    const reads = window.botChatFixture.reads;
    return useSyncExternalStore((f) => (reads ? reads.subscribe(f) : () => {}), () => (reads ? reads.get() : 1));
  };
  export const selectChat = (id) => void window.botChatFixture.selected.push(id);
  export const useObstacleReport = () => {};
  export const useOccludedReport = () => {};
  export const useScrollerReport = () => {};
  export const useShellShortcuts = () => {};
`;

const check = it.skipIf(!headless.binary);

async function sample() {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-bot-chat-page-"));
  try {
    const bundle = await build({
      stdin: { contents: page, resolveDir: process.cwd(), loader: "tsx" },
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      jsx: "automatic",
      loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty", ".html": "text", ".wgsl": "text", ".json": "json" },
      alias: {
        react: join(process.cwd(), "node_modules/react"),
        "react-dom": join(process.cwd(), "node_modules/react-dom"),
        "@cadrega/contracts": join(process.cwd(), "packages/contracts/src/index.ts"),
        "@cadrega/client": join(process.cwd(), "packages/client/src/index.ts"),
      },
      plugins: [
        {
          name: "bot-chat-fixture",
          setup(plugin) {
            plugin.onResolve({ filter: /^\.\/(hooks|bridge)$/ }, (args) =>
              args.importer.endsWith("/surfaces/BotChatPage.tsx") ? { namespace: "bot-chat-fixture", path: args.path.slice(2) } : undefined,
            );
            plugin.onLoad({ filter: /.*/, namespace: "bot-chat-fixture" }, ({ path }) => ({ contents: path === "bridge" ? bridge : hooks, resolveDir: process.cwd(), loader: "tsx" }));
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
    const driven = await drivePage(html, { limitMs: 18000 });
    try {
      const evalAt = async (expression: string) => {
        const result = await driven.send("Runtime.evaluate", { expression, returnByValue: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
        return result.result.value;
      };
      const state = () => evalAt("window.proof.state()");
      for (let i = 0; i < 100 && !await evalAt("!!window.proof"); i++) await new Promise(r => setTimeout(r, 20));
      await evalAt("window.proof.focus()");
      await driven.send("Input.insertText", { text: "Bozza da tenere" });
      expect(await state()).toMatchObject({ focused: true, text: "Bozza da tenere" });
      const pressReturn = async () => {
        await driven.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
        await driven.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      };
      await evalAt("window.proof.open()");
      expect(await state()).toMatchObject({ inert: true, rendered: false });
      // Force the stale focus path even when Chromium has already moved focus.
      await evalAt("window.proof.staleReturn()");
      await pressReturn();
      expect(await state()).toMatchObject({ commands: [], text: "Bozza da tenere" });
      await evalAt("window.proof.close()");
      expect(await state()).toMatchObject({ inert: false, rendered: true, text: "Bozza da tenere" });
      await evalAt("window.proof.focus()");
      await pressReturn();
      expect(await state()).toMatchObject({ commands: [{ method: "queue.add", text: "Bozza da tenere" }] });
    } finally {
      await driven.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
check("trusted Return does not send in an exchange and the draft sends after closing", sample, 25000);
