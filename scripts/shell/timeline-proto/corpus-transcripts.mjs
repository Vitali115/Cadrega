// The corpus's chats as transcripts for `cadrega-shell --timeline-proto`: each chat's rows as
// the reference names them, with the text the native prototype lays out (a person's
// message, an answer's Markdown), read from a core serving a copy of the corpus
// (scripts/shell/timeline-corpus.mjs) as the page reads it (`timeline.page`).
//
//   node scripts/shell/timeline-proto/corpus-transcripts.mjs [corpus=.test-data/timeline-corpus] [out=.test-data/timeline-proto/corpus]
//
// Writes `<chat>.json`: `{ chat, rows: [{ key, type, messages: [{ role, id, text }] }] }`, a
// work row keyed `work:<runId>` with its answers in order. The native run places each row
// where the reference's geometry has it (`--anchor`): the work log around an answer is not
// part of the prototype, so an answer is held to the web from where the web put it.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const corpus = resolve(option("corpus", ".test-data/timeline-corpus"));
const out = resolve(option("out", ".test-data/timeline-proto/corpus"));
mkdirSync(out, { recursive: true });
const meta = JSON.parse(readFileSync(join(corpus, "corpus.json"), "utf8"));
const scratch = mkdtempSync(join(tmpdir(), "cadrega-proto-corpus-"));
cpSync(join(corpus, "data"), join(scratch, "data"), { recursive: true });
const core = spawn(process.execPath, ["dist/core/core.mjs"], {
  env: { ...process.env, CADREGA_DATA_DIR: join(scratch, "data"), CADREGA_PORT: "0", CADREGA_FROZEN_RUNS: "1" },
  stdio: ["ignore", "pipe", "inherit"],
});
try {
  const address = await new Promise((ok, fail) => {
    let text = "";
    core.stdout.on("data", (chunk) => {
      text += chunk;
      const m = /(http:\/\/127\.0\.0\.1:\d+)\/#(\S+)/.exec(text);
      if (m) ok({ origin: m[1], token: m[2] });
    });
    core.on("exit", (code) => fail(new Error(`the core ended (${code})`)));
  });
  const rpc = async (method, params = {}) => {
    const r = await fetch(`${address.origin}/rpc`, { method: "POST", headers: { authorization: `Bearer ${address.token}`, "content-type": "application/json" }, body: JSON.stringify({ method, ...params }) });
    const answer = await r.json();
    if (answer.error) throw new Error(`${method}: ${JSON.stringify(answer.error)}`);
    return answer.result;
  };
  for (const chat of meta.chats) {
    // Newest page first, then older ones before it, as the page reads them.
    let page = await rpc("timeline.page", { conversationId: chat.id, scope: "root", limit: 100, wholeRuns: true });
    let items = page.items;
    while (page.before !== null && page.before !== undefined) {
      page = await rpc("timeline.page", { conversationId: chat.id, scope: "root", limit: 100, wholeRuns: true, before: page.before });
      items = [...page.items, ...items];
    }
    const rows = [];
    for (const item of items) {
      if (item.kind === "user" && !item.botMessage) rows.push({ key: item.id, type: "user", messages: [{ role: "user", id: item.id, text: item.text }] });
      else if (item.kind === "assistant" && !item.agent && !item.parentItemId) {
        const key = `work:${item.runId}`;
        let row = rows.findLast((r) => r.key === key);
        if (!row) rows.push((row = { key, type: "work", messages: [] }));
        row.messages.push({ role: "assistant", id: item.id, text: item.text, status: item.status });
      }
    }
    writeFileSync(join(out, `${chat.id}.json`), JSON.stringify({ chat: chat.id, name: chat.id, rows }, null, 1));
    console.log(`${chat.id}: ${rows.length} rows, ${rows.reduce((n, r) => n + r.messages.length, 0)} messages`);
  }
} finally {
  core.kill();
  await new Promise((ok) => core.once("exit", ok));
  rmSync(scratch, { recursive: true, force: true });
}
