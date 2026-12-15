// Feeds captured raw provider frames (captured from a provider CLI run) through
// the current normalizers and writes a replay file for the diagnostic provider
// (CADREGA_REPLAY), so a chat can be rendered again after a normalizer change
// without spending provider tokens.
// Usage: node_modules/.bin/esbuild scripts/frames-to-replay.ts --bundle --platform=node --format=esm "--external:node:*" --outfile=/tmp/frames-to-replay.mjs && node /tmp/frames-to-replay.mjs <claude|codex> <capture.jsonl> <out.json>
import { readFile, writeFile } from "node:fs/promises";
import { TurnEmitter } from "../packages/providers/src/types";
import { ClaudeNormalizer } from "../packages/providers/src/claude-normalizer";
import { CodexNormalizer } from "../packages/providers/src/codex-normalizer";
const [provider, input, out] = process.argv.slice(2);
const lines = (await readFile(input!, "utf8"))
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const events: any[] = [];
let at = 0;
const emit = new TurnEmitter({
  conversationId: "c",
  runId: "r",
  turnId: "t",
  provider: provider as any,
  cwd: "/tmp",
  model: "",
  text: "",
  instruction: "",
  session: null,
  signal: new AbortController().signal,
  env: {},
  approve: async () => ({ allow: false }),
  emit: (e: any) => events.push({ ...e, at }),
} as any);
const claude = new ClaudeNormalizer(emit);
const codex = new CodexNormalizer(emit);
let root: string | null = null;
for (const line of lines) {
  if (line.direction !== "in") continue;
  at = line.at;
  const f = line.frame;
  if (provider === "claude") claude.accept(f);
  else {
    if (!root && f.method === "thread/started") {
      root = f.params.thread.id;
      codex.setRoot(root!);
    }
    if (f.method) codex.accept(f);
  }
}
emit.seal("completed");
// Only item events replay under the new turn's identity.
const keep = new Set([
  "item.start",
  "item.delta",
  "item.part",
  "item.update",
  "item.complete",
]);
await writeFile(out!, JSON.stringify(events.filter((e) => keep.has(e.type))));
const items = events.filter((e) => e.type === "item.start");
console.log(
  JSON.stringify({
    events: events.length,
    items: items.length,
    finished: items
      .filter((e) => e.item.activity?.collaboration?.operation === "finished")
      .map((e) => e.item.title),
    agents: items
      .filter((e) => e.item.activity?.kind === "agent")
      .map((e) => e.item.title),
  }),
);
