import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { commandSchema } from "@cadrega/contracts";
import { dumpDom, headless } from "./headless-chromium";

it.skipIf(!headless.binary)("keeps deferred questions optional, behind active permissions, and replies in order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-questions-"));
  const queue = [
    { id: "96f6192c-c769-4711-b677-c87b2e907201", runId: "old", title: "Breve o estesa?", options: ["Breve", "Estesa"] },
    { id: "96f6192c-c769-4711-b677-c87b2e907202", runId: "old", title: "Quale formato?" },
    { id: "96f6192c-c769-4711-b677-c87b2e907203", runId: "next", title: "A".repeat(300) },
  ];
  try {
    const bundle = await build({
      stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { Client } from "@cadrega/client";
        import { Approvals } from "./apps/renderer/src/Approvals";
        import "./apps/renderer/src/design.css";
        import "./apps/renderer/src/runtime.css";
        const seen = { requests: [] };
        const client = new Client({
          subscribe: () => () => {},
          request: async command => {
            if (command.method !== "question.reply" && command.method !== "approval.resolve") return null;
            seen.requests.push(command);
            if (seen.requests.length === 2) throw new Error("offline");
          }
        });
        const chat = { id: "chat", provider: "codex", runId: "current", canSteer: false };
        client.conversations.set([chat]);
        client.approvals.set([{ conversationId: "other" }]);
        const root = createRoot(document.querySelector("#root"));
        const draw = deferred => flushSync(() => root.render(<Approvals client={client} conversationId="chat" deferred={deferred} />));
        const get = selector => document.querySelector(selector);
        const click = selector => flushSync(() => get(selector).click());
        const queue = ${JSON.stringify(queue)};
        const fold = ".question-later";
        const send = ".question-continue";
        const interrupt = () => {
          flushSync(() => client.approvals.set([{ conversationId: "chat", id: "ask", runId: "current", title: "Permesso", detail: "" }]));
          const visible = [!!get(".permission-card")?.getClientRects().length, !!get(fold)?.getClientRects().length];
          flushSync(() => client.approvals.set([]));
          return visible;
        };
        async function run() {
          get("textarea").focus();
          draw(queue.slice(0, 2));
          seen.folded = [get(fold).getAttribute("aria-expanded"), get(fold + " span").textContent, document.activeElement.tagName];
          click(fold);
          seen.choice = [get(send).disabled, get(send).textContent, !!get(".question-composer")];
          click(".question-option:nth-child(2)");
          seen.priority = interrupt();
          click(fold);
          draw(queue);
          seen.added = get(fold + " span").textContent;
          click(fold);
          seen.selected = get('[role=radio][aria-checked=true] .question-option-copy').textContent;
          click(send);
          click(send);
          seen.busy = get(send).disabled;

          flushSync(() => client.conversations.set([{ ...chat, canSteer: true }]));
          draw(queue.slice(1));
          seen.next = [get(fold).getAttribute("aria-expanded"), get(fold + " span").textContent];
          click(fold);
          const input = get(".question-other input");
          seen.write = [input.value, input.maxLength, get(send).textContent, get(send).disabled];
          flushSync(() => input.focus());
          flushSync(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "  PDF  ");
            input.dispatchEvent(new Event("input", { bubbles: true }));
          });
          interrupt();
          seen.draft = get(".question-other input").value;
          flushSync(() => input.focus());
          flushSync(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
          await new Promise(resolve => setTimeout(resolve, 100));
          seen.retry = [client.error.get(), input.value, get(send).disabled];
          click(send);
          draw(queue.slice(2));
          click(fold);
          const title = get(".question-prompt");
          seen.wrap = [get("#root").scrollWidth, title.scrollHeight > title.clientHeight, getComputedStyle(title).overflowY];
          click(".question-skip");
          draw([]);
          seen.empty = !get(".question-card");
        }
        run().catch(error => seen.error = String(error)).finally(() => {
          get("#result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
        });
      ` },
      bundle: true, platform: "browser", format: "iife", jsx: "automatic", write: false, outdir: dir,
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "worklet-url", setup(builder) {
        builder.onLoad({ filter: /dictation-tap\.js$/ }, async ({ path }) => ({ contents: await readFile(path), loader: "file" }));
      } }],
    });
    for (const file of bundle.outputFiles) await writeFile(file.path, file.contents);
    await writeFile(join(dir, "page.html"), `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="stdin.css">
      <div id="root" class="followup-wrap" style="width:270px"></div><textarea>Bozza</textarea><pre id="result"></pre><script src="stdin.js"></script>`);
    const run = await dumpDom(join(dir, "page.html"), { virtualTimeMs: 2000, limitMs: 15000 });
    const data = /<pre id="result">([^<]+)<\/pre>/.exec(run.stdout)?.[1];
    expect(data, run.stderr.slice(-800)).toBeTruthy();
    const seen = JSON.parse(Buffer.from(data!, "base64").toString());
    const reply = (index: number, answer: string | null) => commandSchema.parse({
      method: "question.reply", conversationId: "chat", id: queue[index]!.id, runId: queue[index]!.runId, answer,
    });
    expect(seen).toEqual({
      folded: ["false", "2 domande · Breve o estesa?", "TEXTAREA"],
      priority: [true, false],
      choice: [true, "Accoda↵", false],
      added: "3 domande · Breve o estesa?",
      selected: "Estesa", busy: true,
      next: ["false", "2 domande · Quale formato?"],
      write: ["", 24000, "Rispondi↵", true],
      draft: "  PDF  ",
      retry: ["Error: offline", "  PDF  ", false],
      wrap: [270, true, "auto"],
      requests: [reply(0, "Estesa"), reply(1, "PDF"), reply(1, "PDF"), reply(2, null)],
      empty: true,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
