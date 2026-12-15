import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "../test/headless-chromium";

/**
 * bot-remoto (REVISION 2): a Bot's header has no Riepilogo, so its panel's «Lavori affidati» carries
 * the jobs it entrusted with the Riepilogo's OWN rows (ActivityDelegations), the ended ones its core
 * keeps too («Fermato»). On a paired Computer's panel page, in the repository's headless shell with
 * real React and DOM: the rows as `delegation.list` gives them, «Ferma» armed and sent as
 * `delegation.stop` with the drawn subject, «Apri» as `remote.panel {op: "job"}` for the panel the
 * shell says (`remotePanel`).
 */
const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Client } from "@cadrega/client";
import { BotPanelBody } from "./apps/renderer/src/bots/BotPanel";
import { surfaceContext } from "./apps/renderer/src/surfaces/context";

window.cadregaDesktop = { inWindow: true, computer: "Mac mini" };
window.shellSent = [];
const $ = (s) => document.querySelector(s);
const after = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const press = (el) => {
  el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
};
const D1 = "00112233-4455-4677-8899-aabbccddeeff";
const D2 = "99887766-5544-4332-8110-ffeeddccbbaa";
const STUDIO = "S".repeat(43);
const bot = {
  id: "bot-mini-1", cwd: "/w/ada", title: "Ada", provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1, botRevision: 1,
  bot: { name: "Ada", label: "", description: "", shape: "hex", color: "violet", photo: "", display: "messages" },
};
const subject = { kind: "job", parent: bot.id, delegationId: D1, phase: "working", since: 1764460000000 };
const rows = [
  { delegationId: D1, targetPin: STUDIO, targetName: "Studio", jobChatId: "job-1", jobTitle: "Test suite", phase: "working", since: 1764460000000,
    reach: "reachable", lastHeardAt: 1764460000000, delivered: false, createdAt: 1764459990000, stopSubject: subject },
  { delegationId: D2, targetPin: STUDIO, targetName: "Studio", jobChatId: "job-2", jobTitle: "Altro", phase: "stopped", since: 1764460005000,
    reach: "reachable", delivered: true, createdAt: 1764459980000 },
];
const sent = [];
const client = new Client({
  request: (cmd) => {
    sent.push(cmd);
    if (cmd.method === "delegation.list") return Promise.resolve({ revision: 3, rows });
    if (cmd.method === "delegation.stop") return Promise.resolve({ stop: "asked" });
    return new Promise(() => {});
  },
  subscribe: () => () => {},
});
client.connected.set(true);
client.conversations.set([bot]);
const seen = {};
(async () => {
  try {
    surfaceContext.set({ visible: true, sight: "shown", remotePanel: { owner: bot.id, exposure: 3, executionId: null } });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    flushSync(() => root.render(<aside className="bp"><div className="bp-inner"><BotPanelBody client={client} conversation={bot} onClose={() => {}} onSelect={() => {}} /></div></aside>));
    for (let i = 0; i < 100 && !$("[data-delegation-row]"); i++) await after(10);
    const section = $("[data-bot-delegations]");
    seen.title = section?.querySelector(".ba-head")?.textContent ?? null;
    seen.rows = [...document.querySelectorAll("[data-delegation-row]")].map((r) => ({
      id: r.dataset.delegationRow,
      label: r.querySelector(".activity-delegation-phase")?.textContent,
      stop: !!r.querySelector("[data-delegation-stop]"),
      open: !!r.querySelector("[data-delegation-open]"),
    }));
    seen.read = sent.filter((c) => c.method === "delegation.list").map((c) => c.conversationId);
    // A press before the row has been still: nothing.
    press($("[data-delegation-stop]"));
    await after();
    seen.early = sent.filter((c) => c.method === "delegation.stop").length;
    await after(500);
    press($("[data-delegation-stop]"));
    for (let i = 0; i < 50 && !sent.some((c) => c.method === "delegation.stop"); i++) await after(10);
    seen.stop = sent.find((c) => c.method === "delegation.stop") ?? null;
    await after(500);
    press($("[data-delegation-open]"));
    for (let i = 0; i < 50 && !window.shellSent.length; i++) await after(10);
    seen.open = window.shellSent[0] ?? null;
    root.unmount();
    host.remove();
  } catch (error) {
    seen.error = String(error?.stack || error);
  }
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

const bridge = `
  export const shell = { request: async (r) => { window.shellSent.push(r); return {}; }, present: true };
  export const FILL_CHANNEL = "cadrega-surface-fills";
  export { surfaceContext } from "./apps/renderer/src/surfaces/context";
  export const SURFACE = null;
  export const SIDE_COMPOSER = false;
  export const fieldRendered = () => {};
`;

const check = it.skipIf(!headless.binary);

check("a Bot panel's «Lavori affidati» is the Riepilogo's rows: «Fermato» kept, «Ferma» armed, «Apri» for the panel shown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-bot-panel-jobs-"));
  try {
    const bundle = await build({
      stdin: { contents: page, resolveDir: process.cwd(), loader: "tsx" },
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      jsx: "automatic",
      loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty", ".html": "text", ".wgsl": "text" },
      alias: {
        react: join(process.cwd(), "node_modules/react"),
        "react-dom": join(process.cwd(), "node_modules/react-dom"),
        "@cadrega/contracts": join(process.cwd(), "packages/contracts/src/index.ts"),
        "@cadrega/client": join(process.cwd(), "packages/client/src/index.ts"),
      },
      plugins: [
        {
          name: "bot-panel-jobs-fixture",
          setup(plugin) {
            // The shell's side of the page (surfaces/bridge.ts, however it is imported): what it is asked, recorded.
            plugin.onResolve({ filter: /(^|\/)bridge$/ }, (args) =>
              resolve(dirname(args.importer), args.path) === join(process.cwd(), "apps/renderer/src/surfaces/bridge")
                ? { namespace: "bot-panel-jobs-fixture", path: "bridge" }
                : undefined,
            );
            plugin.onLoad({ filter: /.*/, namespace: "bot-panel-jobs-fixture" }, () => ({ contents: bridge, resolveDir: process.cwd(), loader: "js" }));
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

    expect(seen.title).toBe("Lavori affidati");
    expect(seen.read).toEqual(["bot-mini-1"]);
    expect(seen.rows).toEqual([
      { id: "00112233-4455-4677-8899-aabbccddeeff", label: "Al lavoro", stop: true, open: true },
      { id: "99887766-5544-4332-8110-ffeeddccbbaa", label: "Fermato", stop: false, open: expect.any(Boolean) },
    ]);
    expect(seen.early, "a press on a row not yet still sends nothing").toBe(0);
    expect(seen.stop).toEqual({
      method: "delegation.stop",
      conversationId: "bot-mini-1",
      subject: { kind: "job", parent: "bot-mini-1", delegationId: "00112233-4455-4677-8899-aabbccddeeff", phase: "working", since: 1764460000000 },
    });
    expect(seen.open).toEqual({ action: "remote.panel", owner: "bot-mini-1", exposure: 3, op: "job", delegationId: "00112233-4455-4677-8899-aabbccddeeff" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 40_000);
