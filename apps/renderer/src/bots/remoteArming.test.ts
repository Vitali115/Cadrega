import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "../test/headless-chromium";

/**
 * bot-remoto, REVISION 3 (Sol's reading): on a page of another Computer every consequential control
 * of a Bot's pages carries the arming markers (arming.ts): a reaction under a bubble (`item.react`)
 * and a routine's switch and actions (`routine.action`) act only once what shows them has been still
 * for a moment. Real React and DOM in the headless shell; every request answered by this fixture.
 */
const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Client } from "@cadrega/client";
import { Reactions } from "./apps/renderer/src/bots/BotReactions";
import { BotActivity } from "./apps/renderer/src/bots/routines/BotActivity";
import { RoutineDetail } from "./apps/renderer/src/bots/routines/RoutineDetail";
import { useArming } from "./apps/renderer/src/surfaces/arming";

window.cadregaDesktop = { inWindow: true, computer: "Mac mini" };
const $ = (s) => document.querySelector(s);
const after = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const press = (el) => {
  el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
};
const routine = {
  id: "r-1", name: "Buongiorno", instruction: "Saluta", enabled: true, revision: 2, createdAt: 1, updatedAt: 1,
  triggers: [{ id: "t-1", kind: "every", minutes: 60 }], runs: [],
};
const bot = {
  id: "bot-mini-1", cwd: "/w/ada", title: "Ada", provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1,
  bot: { name: "Ada", label: "", description: "", shape: "hex", color: "violet", photo: "", display: "messages" },
  routines: [routine],
};
const item = {
  id: "3a1f5e2d-7b4c-4d8e-a9f0-1b2c3d4e5f60", conversationId: bot.id, runId: "r1", kind: "assistant", title: "", text: "Ciao",
  status: "completed", provider: "codex", order: 1, seq: 1, length: 4, reactions: [{ emoji: "👍", by: "person" }],
};
const sent = [];
const client = new Client({
  request: (cmd) => {
    if (cmd.method === "delegation.list") return Promise.resolve({ revision: 0, rows: [] });
    sent.push(cmd);
    return Promise.resolve({});
  },
  subscribe: () => () => {},
});
client.connected.set(true);
client.conversations.set([bot]);
function Page() {
  useArming(true);
  return (
    <div>
      <Reactions client={client} item={item} />
      <BotActivity client={client} conversation={bot} group={false} onRoutine={() => {}} onSettings={() => {}} />
      <RoutineDetail client={client} conversation={bot} routine={routine} onBack={() => {}} />
    </div>
  );
}
const seen = {};
(async () => {
  try {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    flushSync(() => root.render(<Page />));
    const controls = () => ({
      reaction: $(".bot-reaction"),
      rowSwitch: $("[data-routine] .ba-toggle"),
      detailSwitch: $("[data-routine-detail] .ba-row .ba-toggle"),
      runNow: $('[aria-label="Esegui ora"]'),
    });
    // At once: nothing still yet, nothing sent.
    for (const el of Object.values(controls())) press(el);
    await after();
    seen.early = sent.map((c) => c.method);
    seen.marked = Object.fromEntries(Object.entries(controls()).map(([k, el]) => [k, el.hasAttribute("data-arm-control") && !!el.closest("[data-arm]")]));
    // Still for a moment: each press acts.
    await after(500);
    for (const el of Object.values(controls())) press(el);
    for (let i = 0; i < 50 && sent.length < 4; i++) await after(10);
    seen.later = sent.map((c) => ({ method: c.method, action: c.action, emoji: c.emoji }));
    root.unmount();
  } catch (error) {
    seen.error = String(error?.stack || error);
  }
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

const check = it.skipIf(!headless.binary);

check("a paired Bot's reactions and routine actions act only once armed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-bot-remote-arming-"));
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
          name: "vite-import",
          setup(plugin) {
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

    expect(seen.marked).toEqual({ reaction: true, rowSwitch: true, detailSwitch: true, runNow: true });
    expect(seen.early, "a press on what has not been still sends nothing").toEqual([]);
    expect(seen.later).toEqual([
      { method: "item.react", emoji: "👍" },
      { method: "routine.action", action: "disable" },
      { method: "routine.action", action: "disable" },
      { method: "routine.action", action: "run" },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 40_000);
