import { mkdirSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { HistorySearchHit, HistorySearchScope } from "@cadrega/contracts";
import { semanticEngine } from "../../contracts/src/semantic-engines";
import { askOwnMessages } from "./benchmark";
import { openModel, openNative, type Embedder } from "./engines";
import { Indexer } from "./indexer";
import { fuse, rankedWords } from "./rank";
import { VectorStore } from "./store";

/**
 * The process that ranks and indexes, at background priority and with its own
 * read-only connection: however long it takes, the chats neither wait for it
 * nor share a core with it. It holds a model only while it needs one and leaves
 * when there is nothing to do. docs/cronologia.md
 */
const { database, root, idleMs } = JSON.parse(process.argv[2]!) as { database: string; root: string; idleMs: number };
const here = dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(database, { readOnly: true });
type Incoming =
  | { type: "configure"; engine: string | null; paused: boolean }
  | { type: "search"; id: number; text: string; expression: string | null; scope: HistorySearchScope; limit: number; meaning: boolean }
  | { type: "benchmark"; id: number }
  | { type: "stop" };
const send = (message: unknown) => process.send?.(message);
let engineId: string | null = null;
let paused = false;
let embedder: Embedder | undefined;
let store: VectorStore | undefined;
let indexer: Indexer | undefined;
let running: Promise<void> | undefined;
let lastUse = Date.now();
const statusFile = (id: string) => join(root, id, "status.json");
const report = (id: string, progress: { indexed: number; share: number; cursor?: number; pace?: number; error?: string }) => {
  send({ type: "progress", engine: id, memory: process.memoryUsage().rss, ...progress });
  // What the settings show while this process is gone.
  const file = statusFile(id);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", JSON.stringify({ indexed: progress.indexed, share: progress.share, cursor: progress.cursor, error: progress.error }));
  renameSync(file + ".tmp", file);
};
async function openEmbedder(id: string) {
  const engine = semanticEngine(id)!;
  if (engine.kind !== "native") return openModel(engine, join(root, id, "model"));
  try {
    return await openNative(join(here, "../desktop/nlembed.node"));
  } catch (error) {
    send({ type: "native-unavailable" });
    throw error;
  }
}
function openStore(id: string) {
  const engine = semanticEngine(id);
  if (!engine) throw new Error(`Unknown engine ${id}`);
  mkdirSync(join(root, id), { recursive: true });
  return new VectorStore(join(root, id, "index.sqlite"), engine.dimensions);
}
async function release() {
  indexer?.stop();
  await running?.catch(() => {});
  await embedder?.close().catch(() => {});
  store?.close();
  embedder = undefined;
  store = undefined;
  indexer = undefined;
}
async function configure(next: string | null, nextPaused: boolean) {
  paused = nextPaused;
  if (next !== engineId) {
    await release();
    engineId = next;
  }
  if (!engineId || paused || running) return;
  const id = engineId;
  running = (async () => {
    try {
      store ??= openStore(id);
      embedder ??= await openEmbedder(id);
      indexer = new Indexer(db, store, embedder, {
        paused: () => paused,
        progress: (progress) => {
          lastUse = Date.now();
          report(id, progress);
        },
      });
      await indexer.run();
    } catch (error) {
      report(id, { indexed: store?.texts ?? 0, share: 0, error: error instanceof Error ? error.message : String(error) });
    } finally {
      running = undefined;
      indexer = undefined;
    }
  })();
}
async function search(message: Extract<Incoming, { type: "search" }>) {
  lastUse = Date.now();
  const words = message.expression ? rankedWords(db, message.expression, message.scope, message.limit * 3) : [];
  let meaning: HistorySearchHit[] = [];
  if (message.meaning && engineId) {
    store ??= openStore(engineId);
    if (store.indexed) {
      embedder ??= await openEmbedder(engineId);
      const [vector] = await embedder.embed([message.text.slice(0, 1500)], "query");
      meaning = store.nearest(vector!, message.scope, message.limit * 3);
    }
  }
  return meaning.length ? fuse(words, meaning, message.limit) : words.slice(0, message.limit);
}
/** One at a time: an engine must not change under a search, or a vector meet another engine's. */
let queue: Promise<unknown> = Promise.resolve();
const inTurn = <T>(work: () => Promise<T>) => {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
};
async function benchmark() {
  lastUse = Date.now();
  if (!engineId) throw new Error("No engine in use");
  store ??= openStore(engineId);
  embedder ??= await openEmbedder(engineId);
  return askOwnMessages(db, store, embedder);
}
process.on("message", (message: Incoming) => {
  if (message.type === "benchmark") {
    void inTurn(benchmark).then(
      (value) => send({ type: "result", id: message.id, value }),
      (error) => send({ type: "result", id: message.id, error: error instanceof Error ? error.message : String(error) }),
    );
  } else if (message.type === "stop") {
    void inTurn(release).finally(() => process.exit(0));
  } else if (message.type === "configure") {
    void inTurn(() => configure(message.engine, message.paused));
  } else if (message.type === "search") {
    void inTurn(() => search(message)).then(
      (hits) => send({ type: "result", id: message.id, hits }),
      (error) => send({ type: "result", id: message.id, error: error instanceof Error ? error.message : String(error) }),
    );
  }
});
// Nothing to do: the memory goes back. The core starts this again when it needs it.
setInterval(() => {
  if (!running && Date.now() - lastUse > idleMs) void inTurn(release).finally(() => process.exit(0));
}, Math.min(idleMs, 10_000)).unref?.();
process.on("disconnect", () => process.exit(0));
send({ type: "started" });
