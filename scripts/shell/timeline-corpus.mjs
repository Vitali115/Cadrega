// The timeline corpus (docs/shell.md, "The timeline: the corpus and the judge"): writes the
// corpus's chats into a data folder the core can serve, with the core's own storage.
//
//   node scripts/shell/timeline-corpus.mjs [dir]        (default .test-data/timeline-corpus)
//
// Writes <dir>/data (a core's data folder: cadrega.sqlite, attachments, the look) and
// <dir>/corpus.json (the moment the corpus is seen, its time zone, and each chat with what it
// covers and the transcript views to draw it in). Serve it with
//
//   CADREGA_DATA_DIR=<copy of dir/data> CADREGA_DEMO=1 CADREGA_FROZEN_RUNS=1 node dist/core/core.mjs
//
// (a copy: the core writes to its folder). CADREGA_FROZEN_RUNS keeps the streaming chats'
// runs open, as they were frozen. The same files come out on every run.
import { build } from "esbuild";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(new URL("../..", import.meta.url).pathname);
const out = resolve(process.argv[2] ?? join(root, ".test-data/timeline-corpus"));
const data = join(out, "data");
// Only a folder this script made (or an empty one) is written over.
if (existsSync(out) && readdirSync(out).length && !existsSync(join(out, "corpus.json"))) {
  console.error(`${out} is not empty and holds no corpus.json: not writing over it`);
  process.exit(1);
}
rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true });
const bundle = join(root, ".test-data/timeline-corpus-bundle/corpus.mjs");
await build({
  entryPoints: [join(root, "scripts/shell/timeline-corpus/corpus.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  outfile: bundle,
  logLevel: "warning",
  alias: { "@cadrega/contracts": join(root, "packages/contracts/src/index.ts"), "@cadrega/i18n": join(root, "packages/i18n/src/index.ts") },
  external: ["better-sqlite3"],
});
const { writeCorpus } = await import(pathToFileURL(bundle).href);
const corpus = writeCorpus(data, join(root, "scripts/shell/timeline-corpus"));
writeFileSync(join(out, "corpus.json"), JSON.stringify(corpus, null, 2) + "\n");
console.log(`${out}: ${corpus.chats.length} chats, ${corpus.chats.reduce((n, c) => n + c.views.length, 0)} renders a width and theme`);
for (const chat of corpus.chats) console.log(`  ${chat.id.padEnd(18)} ${chat.views.join(",").padEnd(26)} ${chat.title}`);
