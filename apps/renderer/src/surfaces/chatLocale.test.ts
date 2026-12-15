import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "../test/headless-chromium";

const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { setLocale } from "./apps/renderer/src/i18n";
import { BranchDialog } from "./apps/renderer/src/BranchDialog";
import { StoreCard } from "./apps/renderer/src/AttemptRow";
import { FILTER_LABELS } from "./apps/renderer/src/sidebarView";
import { STATE_WORD } from "./apps/renderer/src/orchestraWords";
import { foldWords, headWords, rowAlert, rowWord, scoreDone } from "./apps/renderer/src/orchestraTree";
import { forkWords } from "./apps/renderer/src/activity/format";
import { rowLine } from "./apps/renderer/src/attempt";
const root = createRoot(document.querySelector("main"));
flushSync(() => root.render(<>
  <BranchDialog current="main" onClose={() => {}} onCreate={async () => {}} />
  <StoreCard name="Studio" asking={false} onAsk={() => {}} onStartAgain={() => {}} />
</>));
const input = document.getElementById("fc-branch-name");
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "draft branch");
input.dispatchEvent(new Event("input", { bubbles: true }));
const done = { chat: { id: "a", state: "completed" }, children: [], depth: 0 };
const queued = { chat: { id: "b", state: "queued", priority: 1, overBudget: true }, children: [], depth: 0 };
const treeLabels = () => [
  headWords([done]), headWords([done, { ...done, chat: { ...done.chat, id: "c" } }], undefined, { startedAt: 0, endedAt: 60000 }),
  headWords([done, queued]), foldWords([done]), rowWord(queued), rowAlert(queued)?.word,
  scoreDone({ tasks: [{ chat: "a" }, { chat: "b" }] }, [done, queued]),
];
const read = () => [
  document.querySelector("[role=dialog]").getAttribute("aria-label"),
  document.querySelector(".composer-attempt-button").textContent,
  FILTER_LABELS.attention, STATE_WORD.queued, forkWords(1), forkWords(2),
  rowLine("Studio", undefined, true), treeLabels(),
  document.getElementById("fc-branch-name") === input && input.value
];
const before = read();
flushSync(() => setLocale("en"));
const english = read();
flushSync(() => setLocale("it"));
document.querySelector("pre").textContent = JSON.stringify([before, english, read()]);
`;

it.skipIf(!headless.binary)("switches chat and helper labels in both directions while the branch draft stays mounted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-chat-locale-"));
  try {
    const bundle = await build({
      stdin: { contents: page, resolveDir: process.cwd(), loader: "tsx" },
      bundle: true,
      write: false,
      loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty" },
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const file = join(dir, "page.html");
    await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
    await writeFile(file, '<!doctype html><meta charset="utf-8"><main></main><pre></pre><script src="page.js"></script>');
    const run = await dumpDom(file, { virtualTimeMs: 2000, limitMs: 30_000 });
    const result = /<pre>([^<]+)<\/pre>/.exec(run.stdout)?.[1];
    expect(result, run.stderr.slice(-800)).toBeTruthy();
    const [before, english, after] = JSON.parse(result!);
    expect(before).toEqual([
      "Crea ramo ed esegui checkout", "Ricomincia da vuoto…", "Richiede input", "In coda", "1 fork", "2 fork", "In invio su Studio…",
      ["Finito · 1 chat", "Finito · 2 chat in 1 min", "1 in coda · 1 finita", "1 finita", "In coda · prima", "Oltre il budget", "1 di 2"],
      "draft branch",
    ]);
    expect(english).toEqual([
      "Create and check out branch", "Start over with an empty draft…", "Needs input", "Queued", "1 fork", "2 forks", "Sending on Studio…",
      ["Finished · 1 chat", "Finished · 2 chats in 1 min", "1 queued · 1 finished", "1 finished", "Queued · first", "Over budget", "1 of 2"],
      "draft branch",
    ]);
    expect(after).toEqual(before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 40_000);
