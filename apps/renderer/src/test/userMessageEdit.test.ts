import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "./headless-chromium";

/**
 * Artefatti v3, the independent reading of round two, finding 7: a sent message is reopened in its
 * editor by a click on its bubble. One of pictures or artifacts alone has no bubble, and a click on a
 * picture or a tile opens it: its way to the editor is «Modifica messaggio» in its actions row, beside
 * copy and fork. A message with words keeps its bubble and no second way; a steer has neither.
 * In a real page (the actions row keeps a clock a server render cannot draw).
 */
const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Cell, Client } from "@cadrega/client";
import { UserMessage } from "./apps/renderer/src/UserMessage";
import { TurnActions } from "./apps/renderer/src/TurnActions";

const client = new Client({ request: () => Promise.resolve({ key: "k" }), subscribe: () => () => {}, attachmentURL: (id) => "/a/" + id });
const conversation = { id: "chat-1", provider: "claude", cwd: "/p", title: "Chat" };
const message = (over) => ({ id: "m1", conversationId: "chat-1", runId: "r1", kind: "user", title: "", text: "", status: "completed", provider: "claude", order: 1, seq: 1, length: 0, ...over });
const page = { kind: "page", id: "pg_1", title: "Piano" };
const cases = {
  artifacts: message({ artifacts: [page] }),
  pictures: message({ attachments: [{ id: "a1", name: "x.png", size: 1, type: "image/png" }] }),
  goal: message({ text: "Ship", modes: ["goal"] }),
  plan: message({ text: "Plan", modes: ["plan"] }),
  words: message({ text: "Ciao", artifacts: [page] }),
  steer: message({ artifacts: [page], userInput: { delivery: "input_channel" } }),
};
const seen = {};
try {
  for (const [name, item] of Object.entries(cases)) {
    const edited = [];
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    flushSync(() => root.render(<UserMessage cell={new Cell(item)} client={client} conversation={conversation} editing={false} onEdit={(id) => edited.push(id)} onClose={() => {}} />));
    if (item.modes) seen[name + "Caption"] = host.querySelector(".goal-sent")?.textContent ?? null;
    const edit = host.querySelector('[aria-label="Modifica messaggio"]');
    edit?.click();
    seen[name] = {
      bubble: !!host.querySelector(".user-message"),
      edit: !!edit,
      edited,
      tile: !!host.querySelector('[aria-label="Apri pagina Piano"]'),
    };
    root.unmount();
    host.remove();
  }
  const answer = new Cell(message({ id:"response", text:"Done", kind:"assistant" }));
  client.items.set("response", answer);
  const host = document.createElement("div");
  const root = createRoot(host);
  flushSync(() => root.render(<TurnActions client={client} answer={["response"]} turn={{ startedAt: 1 }} latest fork={false} />));
  seen.before = host.querySelector(".goal-achieved")?.textContent ?? null;
  flushSync(() => answer.set({...answer.get(), goalCompleted:{elapsedSeconds:9}}));
  seen.after = host.querySelector(".goal-achieved")?.textContent;
  root.unmount();
} catch (error) {
  seen.error = String(error?.stack || error);
}
document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
`;

const check = it.skipIf(!headless.binary);

check("a message of pictures or artifacts alone reaches its editor from its actions row; one with words by its bubble", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-user-message-edit-"));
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
    const out = await dumpDom(html, { virtualTimeMs: 8_000, limitMs: 40_000 });
    const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(out.stdout)?.[1];
    expect(encoded, out.stderr.slice(-800)).toBeTruthy();
    const seen = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
    expect(seen.error, out.stderr.slice(-1600)).toBeUndefined();
    expect(seen.goalCaption).toBe("Inviato come obiettivo");
    expect(seen.planCaption).toBeNull();
    expect(seen.before).toBeNull();
    expect(seen.after).toBe("Obiettivo raggiunto in 9s");
    expect(seen.artifacts).toEqual({ bubble: false, edit: true, edited: ["m1"], tile: true });
    expect(seen.pictures).toEqual({ bubble: false, edit: true, edited: ["m1"], tile: false });
    expect(seen.words).toEqual({ bubble: true, edit: false, edited: [], tile: true });
    expect(seen.steer).toEqual({ bubble: false, edit: false, edited: [], tile: true });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
