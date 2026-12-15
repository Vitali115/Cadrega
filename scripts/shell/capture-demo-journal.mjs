// Captures what the demo provider (CADREGA_DEMO=1's `demo`) emits for a few of its modes,
// run in this process with its real timers, into crates/transcript/fixtures/demo-journal.json:
// the timeline fixtures replay it as journals the core would have saved.
//
//   node scripts/shell/capture-demo-journal.mjs     (about twenty seconds)
//
// Inputs only: what the TypeScript answers for them is written by write-transcript-fixtures.mjs.
// Ids are renamed in order of appearance and times kept relative to the turn's start, so a new
// capture differs only where the provider changed.
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = await mkdtemp(join(tmpdir(), "cadrega-demo-"));
const MODES = [
  { name: "a plain turn", text: "hello" },
  { name: "a silent thought", text: "silent" },
  { name: "an approval", text: "approval" },
  { name: "agents", text: "agents 3" },
  { name: "waiting for agents", text: "attesa 3 2" },
  { name: "a question", text: "question" },
];
try {
  const bundle = join(scratch, "demo.mjs");
  await build({
    entryPoints: [join(root, "packages/providers/src/demo.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: bundle,
    absWorkingDir: root,
    alias: { "@cadrega/contracts": "./packages/contracts/src/index.ts", "@cadrega/i18n": "./packages/i18n/src/index.ts" },
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    logLevel: "warning",
  });
  const { demo } = await import(pathToFileURL(bundle).href);
  const out = [];
  for (const mode of MODES) {
    const events = [];
    const started = Date.now();
    const ids = new Map();
    const rename = (id) => {
      if (!ids.has(id)) ids.set(id, `${mode.text.split(" ")[0]}-${ids.size + 1}`);
      return ids.get(id);
    };
    const context = {
      conversationId: "c",
      runId: "run",
      turnId: "turn",
      provider: "demo",
      cwd: "/w",
      model: "",
      text: mode.text,
      instruction: mode.text,
      session: null,
      signal: new AbortController().signal,
      emit: (event) => events.push({ at: Math.round((Date.now() - started) / 10) * 10, event: structuredClone(event) }),
      approve: async (request) => ({ allow: true, answers: request.questions ? { [request.questions[0].id]: [request.questions[0].options[0]] } : undefined }),
      inputState: () => {},
    };
    await demo(context);
    // Stable ids: in order of appearance, whatever randomUUID gave.
    const text = JSON.stringify(events).replace(/"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/g, (m) => JSON.stringify(rename(JSON.parse(m))));
    out.push({ name: mode.name, text: mode.text, events: JSON.parse(text) });
    console.log(`${mode.name}: ${events.length} events in ${Date.now() - started} ms`);
  }
  const file = join(root, "crates/transcript/fixtures/demo-journal.json");
  await writeFile(file, JSON.stringify(out, null, 1) + "\n");
  console.log(`wrote ${file}`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
