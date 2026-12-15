// Importing Codex chats through the real core (docs/import.md): its own core from dist/, on a
// temporary data folder, with a Codex home of its own. Without arguments the home is synthetic
// (scripts/import-fixtures.mjs): list, import one by link, import it again, plan and import all,
// a project made afterwards that takes its chats, a restart in the middle of a batch, and the
// home byte for byte as it was. With --home a COPY of a real home is read instead (never
// ~/.codex itself), and --thread measures the import of one thread: time, database growth,
// rows, the largest row. Nothing is printed of any thread's content.
//
//   pnpm build && node scripts/smoke-import.mjs [--home <copy of a Codex home>] [--thread <id>] [--report <file>]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, fork } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { IDS, extendPlain, syntheticHome } from "./import-fixtures.mjs";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const realHome = arg("--home") ? resolve(arg("--home")) : undefined;
const measure = arg("--thread");
const reportPath = arg("--report") ?? ".test-data/reports/import-smoke.json";
if (realHome && resolve(realHome) === resolve(homedir(), ".codex"))
  throw new Error("Use a copy of the Codex home (cp -cR ~/.codex /tmp/…), never ~/.codex itself.");

const dir = await mkdtemp(join(tmpdir(), "cadrega-import-smoke-"));
const data = join(dir, "data"),
  workspace = join(dir, "workspace"),
  project = join(dir, "progetto"),
  gone = join(dir, "non-ancora");
await mkdir(data, { recursive: true });
await mkdir(workspace);
await mkdir(project);
const home = realHome ?? join(dir, "codex-home");
if (!realHome) syntheticHome(home, { project, gone });

/** Every file of the home with its bytes' hash and time: an import must leave it as it was. */
async function fingerprint(root) {
  const out = {};
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) {
        const s = await stat(p);
        out[p.slice(root.length)] = `${s.size}:${s.mtimeMs}:${createHash("sha256").update(await readFile(p)).digest("hex")}`;
      }
    }
  };
  await walk(root);
  return out;
}
const t0 = Date.now();
const note = (text) => console.error(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${text}`);
note(`fingerprinting ${realHome ? "the copied" : "the synthetic"} home`);
const before = await fingerprint(home);

// A shell inside Cadrega carries the running app's own variables: a core started with them
// would take the app's socket and data for its own.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CODEX_HOME")),
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: workspace,
  CADREGA_BOTS_DIR: join(dir, "bots"),
  CADREGA_CHATS_DIR: join(dir, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
  CADREGA_DEMO: "1",
  CADREGA_PORT: "0",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_DESKTOP_BROWSER: "0",
  // The default Codex account reads this home: the import's only source here.
  CODEX_HOME: home,
  // No Codex process of the core (models, limits) runs on the home: what changes there is the import's doing alone.
  CADREGA_CODEX_BINARY: "/usr/bin/false",
};
let core;
let diagnostic = "";
async function start() {
  core = fork(resolve("dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "pipe", "ipc"], env });
  core.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-6000)));
  const ready = await new Promise((done, reject) => {
    core.once("message", done);
    core.once("error", reject);
    core.once("exit", (code) => reject(new Error(`Core stopped ${code}: ${diagnostic}`)));
  });
  note(`core ready at ${ready.url}`);
  return async (command) => {
    const response = await fetch(ready.url + "/rpc", { method: "POST", headers: { Authorization: `Bearer ${ready.token}`, "Content-Type": "application/json" }, body: JSON.stringify(command) });
    const body = await response.json();
    if (body.error) throw new Error(body.error);
    return body.result;
  };
}
async function stop() {
  const child = core;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  note("stopping core");
  child.kill("SIGTERM");
  const timer = setTimeout(() => (note("core did not stop in 10 s"), child.kill("SIGKILL")), 10_000);
  await exited;
  clearTimeout(timer);
}
const report = { date: new Date().toISOString(), mode: realHome ? "copied-home" : "synthetic", steps: [] };
const step = async (name, fn) => {
  const s = Date.now();
  try {
    const result = await fn();
    report.steps.push({ name, ms: Date.now() - s, ...(result ?? {}) });
    note(`ok ${name} (${Date.now() - s} ms)`);
    return result;
  } catch (error) {
    report.steps.push({ name, ms: Date.now() - s, error: String(error?.stack ?? error) });
    throw error;
  }
};
const dbBytes = async () => {
  let n = 0;
  for (const f of ["cadrega.sqlite", "cadrega.sqlite-wal"]) n += (await stat(join(data, f)).catch(() => ({ size: 0 }))).size;
  return n;
};
const dirBytes = async (d) => {
  let n = 0;
  const walk = async (x) => {
    for (const e of await readdir(x, { withFileTypes: true }).catch(() => [])) {
      const p = join(x, e.name);
      if (e.isDirectory()) await walk(p);
      else n += (await stat(p)).size;
    }
  };
  await walk(d);
  return n;
};
const untilDone = async (rpc, ms = 600_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const job = await rpc({ method: "import.status" });
    if (!job || !["running", "stopping"].includes(job.state)) return job;
    if (Date.now() > end) throw new Error("The batch did not finish");
    await delay(200);
  }
};

try {
  let rpc = await start();
  const chats = async () => (await rpc({ method: "bootstrap" })).conversations;
  if (realHome && measure && process.argv.includes("--crash")) {
    // The same thread imported twice, in two data folders: once whole, once killed right
    // after a chunk of a large turn is in the journal, then started again (the import goes
    // on by itself). The chat's rows must be the same, row by row.
    const dump = async (folder) => {
      const db = new DatabaseSync(join(folder, "cadrega.sqlite"));
      try {
        const chat = db.prepare("SELECT id FROM conversations WHERE json_extract(data,'$.imported.threadId')=?").get(measure);
        const q = (sql) => db.prepare(sql).all(chat.id).map((r) => JSON.stringify(r));
        return {
          turns: q("SELECT id, status, json_extract(data,'$.startedAt') AS a, json_extract(data,'$.endedAt') AS b FROM turns WHERE conversation_id=? ORDER BY id"),
          items: q("SELECT id, kind, title, text, status, turn_id, detail, attachments, native FROM items WHERE conversation_id=? ORDER BY id"),
          parts: q("SELECT p.item_id, p.id, p.kind, p.format, p.text FROM item_parts p JOIN items i ON i.id=p.item_id WHERE i.conversation_id=? ORDER BY p.item_id, p.id"),
          state: JSON.parse(String(db.prepare("SELECT json_extract(data,'$.imported') AS i FROM conversations WHERE id=?").get(chat.id).i)),
        };
      } finally {
        db.close();
      }
    };
    await stop();
    const whole = join(dir, "data-whole"),
      cut = join(dir, "data-cut");
    await step("import whole", async () => {
      env.CADREGA_DATA_DIR = whole;
      const r = await start();
      const result = await r({ method: "import.thread", ref: `codex://threads/${measure}` });
      for (;;) {
        const chat = (await r({ method: "bootstrap" })).conversations.find((c) => c.id === result.conversationId);
        if (chat?.imported?.state === "ready") break;
        await delay(300);
      }
      await stop();
      return {};
    });
    const killed = await step("import killed in the middle of a large turn, then resumed", async () => {
      env.CADREGA_DATA_DIR = cut;
      // --in-child: small chunks, and the kill comes while a sub-agent's turn is open (a start
      // mark without its end in the checkpoint), inside its work.
      if (process.argv.includes("--in-child")) env.CADREGA_IMPORT_STEP_BYTES = "20000";
      let r = await start();
      void r({ method: "import.thread", ref: `codex://threads/${measure}` }).catch(() => {});
      let partial;
      for (let i = 0; i < 2000 && !partial; i++) {
        const chats = (await r({ method: "bootstrap" }).catch(() => ({ conversations: [] }))).conversations;
        partial = chats.find((c) => c.imported?.threadId === measure && c.imported.partial && (!process.argv.includes("--in-child") || (c.imported.partial.marks ?? []).length % 2 === 1))?.imported;
        if (!partial) await delay(10);
      }
      if (!partial) throw new Error("No chunk of a large turn was seen before the import ended");
      const child = core;
      const exited = new Promise((done) => child.once("exit", done));
      child.kill("SIGKILL");
      await exited;
      delete env.CADREGA_IMPORT_STEP_BYTES;
      r = await start();
      for (let i = 0; ; i++) {
        const chat = (await r({ method: "bootstrap" })).conversations.find((c) => c.imported?.threadId === measure);
        if (chat?.imported?.state === "ready") break;
        if (i > 3000) throw new Error("The resumed import did not end");
        await delay(200);
      }
      await stop();
      return { killedAt: { turns: partial.turns, part: partial.partial.part, recordsWritten: partial.partial.done.length, childTurnsOpen: (partial.partial.marks ?? []).length % 2 } };
    });
    await step("the two chats are the same, row by row", async () => {
      const [a, b] = await Promise.all([dump(whole), dump(cut)]);
      const diff = (x, y) => {
        const sx = new Set(x), sy = new Set(y);
        return { only: x.filter((r) => !sy.has(r)).length, missing: y.filter((r) => !sx.has(r)).length };
      };
      const result = { turns: [a.turns.length, b.turns.length, diff(a.turns, b.turns)], items: [a.items.length, b.items.length, diff(a.items, b.items)], parts: [a.parts.length, b.parts.length, diff(a.parts, b.parts)], state: [a.state.state, b.state.state, a.state.turns, b.state.turns, a.state.lastTurn === b.state.lastTurn] };
      for (const key of ["turns", "items", "parts"]) {
        const [n, m, d] = result[key];
        assert.equal(n, m, key);
        assert.deepEqual(d, { only: 0, missing: 0 }, key);
      }
      return { ...result, killed };
    });
  } else if (realHome) {
    const listed = await step("list a copied home", async () => {
      const first = Date.now();
      const all = await rpc({ method: "import.list", limit: 100 });
      const cold = Date.now() - first;
      const again = Date.now();
      await rpc({ method: "import.list", limit: 100, search: "a" });
      return { threads: all.total, counts: all.counts, folders: all.folders.length, coldMs: cold, warmMs: Date.now() - again, readMs: all.readMs };
    });
    if (measure) {
      const size0 = await dbBytes();
      await step("import one long thread", async () => {
        const s = Date.now();
        // The core keeps answering while it imports: a cheap request every 25 ms, its slowest answer.
        const waits = [];
        let probing = true;
        // The core's memory while it imports (resident size, sampled every 200 ms).
        let rss = 0;
        const sample = () => {
          try {
            rss = Math.max(rss, Number(execFileSync("ps", ["-o", "rss=", "-p", String(core.pid)]).toString().trim()) * 1024);
          } catch {
            /* the core may be between samples */
          }
        };
        sample();
        const rssBefore = rss;
        const sampler = setInterval(sample, 200);
        const probe = (async () => {
          while (probing) {
            const q = performance.now();
            await rpc({ method: "import.status" });
            waits.push(performance.now() - q);
            await delay(25);
          }
        })();
        const result = await rpc({ method: "import.thread", ref: `codex://threads/${measure}` });
        let chat = (await chats()).find((c) => c.id === result.conversationId);
        while (chat?.imported?.state === "importing") {
          await delay(500);
          chat = (await chats()).find((c) => c.id === result.conversationId);
        }
        const ms = Date.now() - s;
        probing = false;
        clearInterval(sampler);
        sample();
        await probe;
        waits.sort((a, b) => a - b);
        const answers = { requests: waits.length, p50Ms: Math.round(waits[waits.length >> 1]), p99Ms: Math.round(waits[Math.floor(waits.length * 0.99)]), maxMs: Math.round(waits.at(-1)) };
        await stop();
        const db = new DatabaseSync(join(data, "cadrega.sqlite"));
        const items = db.prepare("SELECT count(*) AS n, max(length(text)) AS longest FROM items WHERE conversation_id=?").get(result.conversationId);
        const parts = db.prepare("SELECT max(total) AS m FROM (SELECT sum(length(p.text)) AS total FROM item_parts p JOIN items i ON i.id=p.item_id WHERE i.conversation_id=? GROUP BY p.item_id)").get(result.conversationId);
        const turns = db.prepare("SELECT count(*) AS n FROM turns WHERE conversation_id=?").get(result.conversationId);
        const events = db.prepare("SELECT count(*) AS n, sum(length(data)) AS bytes FROM events WHERE conversation_id=?").get(result.conversationId);
        db.close();
        rpc = await start();
        return {
          ms,
          state: chat?.imported?.state,
          turns: Number(turns.n),
          items: Number(items.n),
          events: Number(events.n),
          journalBytes: Number(events.bytes),
          largestItemChars: Number(parts.m ?? items.longest),
          databaseGrowthBytes: (await dbBytes()) - size0,
          attachmentsBytes: await dirBytes(join(data, "attachments")),
          sidebarRow: { projectless: !!chat?.projectless, folderKept: chat?.imported?.folder !== undefined },
          coreAnswersWhileImporting: answers,
          corePeakRssBytes: rss,
          coreRssBeforeBytes: rssBefore,
        };
      });
    }
    report.listed = listed;
    if (process.argv.includes("--all")) {
      await step("plan and import every thread of the copy", async () => {
        const plan = await rpc({ method: "import.plan", selection: { all: true } });
        const size0 = await dbBytes();
        const s = Date.now();
        await rpc({ method: "import.start", selection: { all: true } });
        let last = 0;
        const job = await (async () => {
          for (;;) {
            const j = await rpc({ method: "import.status" });
            if (j.done + j.failed >= last + 100) {
              last = j.done + j.failed;
              note(`${last}/${j.total}`);
            }
            if (!["running", "stopping"].includes(j.state)) return j;
            await delay(1000);
          }
        })();
        // Errors by message only: a title is the person's.
        const errors = {};
        for (const e of job.errors) errors[e.error.slice(0, 160)] = (errors[e.error.slice(0, 160)] ?? 0) + 1;
        const sidebar = JSON.parse(await readFile(join(data, "sidebar.json"), "utf8").catch(() => "{}"));
        const all = (await chats()).filter((c) => c.imported);
        const archived = new Set(sidebar.archived ?? []);
        const visible = all.filter((c) => !archived.has(c.id));
        const kinds = { legacy: all.filter((c) => c.imported.legacy).length, legacyTurns: all.reduce((n, c) => n + (c.imported.legacy ?? 0), 0), missing: all.filter((c) => c.imported.missing).length, diverged: all.filter((c) => c.imported.diverged).length, notReady: all.filter((c) => c.imported.state !== "ready").length };
        return { kinds, sidebar: { imported: all.length, archived: all.length - visible.length, visible: visible.length, visibleProjects: new Set(visible.filter((c) => !c.projectless).map((c) => c.cwd)).size, visibleProjectless: visible.filter((c) => c.projectless).length }, planned: { threads: plan.threads, archived: plan.archived, projects: plan.projects.length, projectless: plan.projectless, bytes: plan.bytes, ms: plan.ms, skipped: plan.skipped }, done: job.done, failed: job.failed, ms: Date.now() - s, databaseGrowthBytes: (await dbBytes()) - size0, attachmentsBytes: await dirBytes(join(data, "attachments")), errors };
      }, 0);
    }
  } else {
    await step("list", async () => {
      const list = await rpc({ method: "import.list", limit: 100 });
      assert.equal(list.total, 7);
      assert.equal(list.counts.new, 6);
      assert.equal(list.counts.unavailable, 1);
      return { total: list.total, counts: list.counts, readMs: list.readMs };
    });
    const one = await step("import one by its link", async () => {
      const r = await rpc({ method: "import.thread", ref: `codex://threads/${IDS.plain}` });
      assert.equal(r.outcome, "created");
      assert.equal(r.turns, 2);
      const chat = (await chats()).find((c) => c.id === r.conversationId);
      assert.equal(chat.cwd, project);
      const page = await rpc({ method: "timeline.page", conversationId: r.conversationId, scope: "root", limit: 100 });
      assert.deepEqual(page.items.filter((i) => i.kind === "user").map((i) => i.text), ["Prima domanda sul progetto", "Seconda domanda"]);
      assert.ok(page.items.some((i) => i.activity?.kind === "agent"), "the sub-agent's row");
      const media = await rpc({ method: "media.list", conversationId: r.conversationId }).catch(() => null);
      return { conversationId: r.conversationId, rows: page.items.length, media: media?.length ?? null };
    });
    await step("import it again", async () => {
      const r = await rpc({ method: "import.thread", ref: IDS.plain });
      assert.equal(r.outcome, "unchanged");
      assert.equal(r.conversationId, one.conversationId);
      extendPlain(home, Date.parse("2026-10-03T10:00:00Z"));
      const behind = await rpc({ method: "import.list", search: IDS.plain, refresh: true });
      assert.equal(behind.threads[0].state, "behind");
      const u = await rpc({ method: "import.thread", ref: IDS.plain });
      assert.equal(u.outcome, "updated");
      assert.equal(u.turns, 3);
      return { updatedTurns: u.turns };
    });
    const plan = await step("plan all", async () => {
      const p = await rpc({ method: "import.plan", selection: { all: true } });
      assert.equal(p.threads, 4);
      assert.equal(p.projectless, 1);
      return p;
    });
    await step("import all, with a restart in the middle", async () => {
      await rpc({ method: "import.start", selection: { all: true } });
      // Stop the core at once: the batch must go on at the next start.
      await stop();
      rpc = await start();
      const job = await untilDone(rpc, 120_000);
      assert.equal(job.state, "done");
      assert.equal(job.failed, 0);
      const list = await rpc({ method: "import.list", limit: 100 });
      assert.equal(list.counts.new, 1, "Cadrega's own thread stays out of «all»");
      return { done: job.done, planned: plan.threads };
    });
    await step("a project made afterwards takes its chats", async () => {
      const waiting = (await chats()).find((c) => c.imported?.threadId === IDS.missingFolder);
      assert.equal(waiting.projectless, true);
      await mkdir(gone);
      await rpc({ method: "conversation.create", cwd: gone, provider: "codex" });
      const moved = (await chats()).find((c) => c.id === waiting.id);
      assert.equal(moved.cwd, gone);
      assert.equal(moved.projectless, undefined);
      return { moved: moved.id };
    });
  }
  await stop();
  await step("the Codex home is byte for byte as it was", async () => {
    const after = await fingerprint(home);
    // The synthetic home grew by the segment this smoke added on purpose (extendPlain).
    const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    const expected = realHome ? [] : changed.filter((k) => /11111111-1111-7111-8111-1111111111c3|state_5\.sqlite$/.test(k));
    assert.deepEqual(changed, expected);
    return { files: Object.keys(after).length, changedByTheSmokeItself: expected.length };
  });
  report.ok = true;
} catch (error) {
  report.ok = false;
  report.error = String(error?.stack ?? error);
  console.error(error);
  console.error("core stderr:", diagnostic.slice(-3000));
} finally {
  await stop();
  await mkdir(".test-data/reports", { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  if (process.argv.includes("--keep")) note(`kept ${dir}`);
  else await rm(dir, { recursive: true, force: true });
  note(`report: ${reportPath}`);
  process.exitCode = report.ok ? 0 : 1;
}
