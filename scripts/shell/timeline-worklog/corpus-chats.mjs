// The corpus's chats as the native work log reads them: every record of the chat's root
// timeline, its turns and its agents (`executions.list`), read from a core serving a copy of
// the corpus (scripts/shell/timeline-corpus.mjs) as the page reads them (`timeline.page`,
// newest page first, then older ones).
//
//   node scripts/shell/timeline-worklog/corpus-chats.mjs [corpus=.test-data/timeline-corpus] [out=.test-data/timeline-worklog/corpus]
//
// Writes `<chat>.json`: `{ chat, now, timeZone, items, turns, executions, diffs, history,
// conversations, attachments }`: each turn's diff with its files, a cut part's first page,
// the chats (a Bot's name and face), the attachments' folder. The native run
// (`cadrega-shell --timeline-proto --corpus … --worklog`) makes the rows from them with
// `cadrega-transcript`, at the corpus's moment, as the page does.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const corpus = resolve(option("corpus", ".test-data/timeline-corpus"));
const out = resolve(option("out", ".test-data/timeline-worklog/corpus"));
mkdirSync(out, { recursive: true });
const meta = JSON.parse(readFileSync(join(corpus, "corpus.json"), "utf8"));
const scratch = mkdtempSync(join(tmpdir(), "cadrega-worklog-corpus-"));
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
  // The chats a Bot's message names, as the page knows them (a Bot's name, its face).
  const boot = await rpc("bootstrap");
  const peers = (boot.conversations ?? []).map((c) => ({ id: c.id, title: c.title, provider: c.provider, ...(c.bot ? { bot: { name: c.bot.name, shape: c.bot.shape, color: c.bot.color } } : {}) }));
  for (const chat of meta.chats) {
    let page = await rpc("timeline.page", { conversationId: chat.id, scope: "root", limit: 100, wholeRuns: true });
    let items = page.items;
    const turns = new Map((page.turns ?? []).map((t) => [t.runId, t]));
    while (page.before !== null && page.before !== undefined) {
      page = await rpc("timeline.page", { conversationId: chat.id, scope: "root", limit: 100, wholeRuns: true, before: page.before });
      items = [...page.items, ...items];
      for (const t of page.turns ?? []) if (!turns.has(t.runId)) turns.set(t.runId, t);
    }
    const executions = await rpc("executions.list", { conversationId: chat.id }).catch(() => []);
    // Each turn's workspace diff and, with one, the review's list of its files (WorkspaceDiffCard).
    const diffs = {};
    for (const t of turns.values()) {
      const diff = await rpc("workspace.diff", { conversationId: chat.id, runId: t.runId }).catch(() => null);
      if (!diff) continue;
      const summary = await rpc("review.summary", { scope: { kind: "turn", conversationId: chat.id, runId: t.runId } }).catch((e) => ({ error: String(e.message ?? e) }));
      diffs[t.runId] = { diff, summary };
    }
    // A record's cut parts read from their beginning (ActivityDetails' "Read from beginning").
    const history = {};
    for (const item of items)
      for (const part of item.parts ?? [])
        if ([...part.text].length < part.length)
          history[`${item.id}:${part.id}`] = await rpc("history", { action: "show", conversationId: chat.id, itemId: item.id, partId: part.id, offset: 0 }).catch(() => null);
    writeFileSync(join(out, `${chat.id}.json`), JSON.stringify({ chat: chat.id, now: meta.now, timeZone: meta.timeZone, items, turns: [...turns.values()], executions, diffs, history, conversations: peers, attachments: join(corpus, "data", "attachments") }, null, 1));
    console.log(`${chat.id}: ${items.length} records, ${turns.size} turns, ${executions.length} agents`);
  }
} finally {
  core.kill();
  await new Promise((ok) => core.once("exit", ok));
  rmSync(scratch, { recursive: true, force: true });
}
