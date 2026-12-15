// What `timeline.page` costs, part by part, on a copy of a real database (docs/shell.md, "The
// timeline: read and laid out ahead"). The database is opened as the core opens it; each chat's
// latest page is read as the native timeline asks it (100 records, whole runs), timed whole and
// by its parts (the rows, their parts, the runs' turns and diffs, the context, a fork's overlay).
//
//   node scripts/core/page-bench.mjs <copy of cadrega.sqlite> [--chats 20] [--repeat 2] [--ids a,b]
//
// Open it on a fresh APFS clone (`cp -c`) for cold reads: macOS caches a file's pages by file, so
// a new clone starts with nothing read. The copy is written to (WAL, the core's pragmas): never
// point it at the live database.
import { build } from "esbuild";
import { resolve, join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const path = resolve(args[0] ?? "");
if (!args[0] || path.endsWith("/.cadrega/cadrega.sqlite")) {
  console.error("usage: page-bench.mjs <a copy of cadrega.sqlite> (never the live one)");
  process.exit(2);
}
const root = resolve(new URL("../..", import.meta.url).pathname);
const out = join(mkdtempSync(join(tmpdir(), "page-bench-")), "database.mjs");
await build({
  // `--source <file>`: another version of database.ts (beside it, for its imports), to compare.
  entryPoints: [resolve(flag("--source", join(root, "packages/persistence/src/database.ts")))],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  outfile: out,
  logLevel: "warning",
  alias: { "@cadrega/contracts": join(root, "packages/contracts/src/index.ts"), "@cadrega/i18n": join(root, "packages/i18n/src/index.ts") },
  // Everything but Node's own in the bundle: it runs from a temporary folder, away from node_modules.
  external: ["node:*"],
});
const { Database } = await import(out);

const opened = performance.now();
const db = new Database(path);
console.log(`opened in ${(performance.now() - opened).toFixed(0)} ms`);

// Each part timed where the page calls it.
const spent = new Map();
const time = (object, name, label = name) => {
  const original = object[name];
  object[name] = function (...a) {
    const t = performance.now();
    try {
      return original.apply(this, a);
    } finally {
      spent.set(label, (spent.get(label) ?? 0) + performance.now() - t);
    }
  };
};
const proto = Object.getPrototypeOf(db);
for (const name of ["turnsOf", "workspaceDiff", "contextView", "overlay", "chain", "visible"]) time(proto, name);
time(db.parts, "page", "parts.page");

const sql = db.db;
// `--mmap <bytes>`: the database read through memory mapping, to compare.
if (flag("--mmap", "")) sql.exec(`PRAGMA mmap_size=${Number(flag("--mmap", "0"))}`);
// `--sql`: each statement's time, the slowest of each page said.
const statements = new Map();
if (args.includes("--sql")) {
  const prepare = sql.prepare.bind(sql);
  sql.prepare = (text) => {
    const statement = prepare(text);
    for (const run of ["all", "get"]) {
      const original = statement[run].bind(statement);
      statement[run] = (...a) => {
        const t = performance.now();
        try {
          return original(...a);
        } finally {
          const key = text.replace(/\s+/g, " ").slice(0, 160);
          statements.set(key, (statements.get(key) ?? 0) + performance.now() - t);
        }
      };
    }
    return statement;
  };
}
const ids = flag("--ids", "")
  .split(",")
  .filter(Boolean);
const chats = ids.length
  ? ids
  : sql
      .prepare("SELECT id FROM conversations ORDER BY updated_at DESC LIMIT ?")
      .all(Number(flag("--chats", "20")))
      .map((r) => String(r.id));
const repeat = Number(flag("--repeat", "2"));
const rows = [];
// `--dump <file>`: every page read, for comparing two versions' answers.
const dumped = {};
for (let round = 0; round < repeat; round++) {
  for (const id of chats) {
    spent.clear();
    const t = performance.now();
    const page = db.page(id, undefined, 100, undefined, "root", true);
    const ms = performance.now() - t;
    // `--executions`: the agents' list the timeline asks next (`executions.list`).
    if (args.includes("--executions")) {
      const e = performance.now();
      const list = db.executions(id);
      spent.set("executions", performance.now() - e);
      spent.set("agents", list.length);
    }
    const parts = [...spent].map(([k, v]) => `${k} ${v.toFixed(0)}`).join(", ");
    if (round === 0) dumped[id] = page;
    const runs = new Set(page.items.map((i) => i.runId)).size;
    const bytes = JSON.stringify(page).length;
    rows.push({ round, id, ms, items: page.items.length, runs, bytes });
    const slow = [...statements].sort((a, b) => b[1] - a[1]).slice(0, 3).filter(([, v]) => v > 5);
    statements.clear();
    for (const [text, v] of slow) console.log(`      ${v.toFixed(0).padStart(5)} ms  ${text}`);
    console.log(`${round ? "warm" : "cold"} ${id.slice(-6)} ${ms.toFixed(0).padStart(5)} ms  ${String(page.items.length).padStart(5)} items  ${runs} runs  ${(bytes / 1024).toFixed(0)} KB  | ${parts}`);
  }
}
for (let round = 0; round < repeat; round++) {
  const r = rows.filter((x) => x.round === round).map((x) => x.ms).sort((a, b) => a - b);
  const q = (p) => r[Math.min(r.length - 1, Math.floor(r.length * p))];
  console.log(`${round ? "warm" : "cold"}: median ${q(0.5).toFixed(0)} ms, p90 ${q(0.9).toFixed(0)}, max ${r.at(-1).toFixed(0)}, total ${r.reduce((a, b) => a + b, 0).toFixed(0)} ms over ${r.length}`);
}
if (flag("--dump", "")) (await import("node:fs")).writeFileSync(flag("--dump", ""), JSON.stringify(dumped));
