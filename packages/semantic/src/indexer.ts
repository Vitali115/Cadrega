import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { scrubSecrets } from "../../shared/src/secrets";
import type { Embedder } from "./engines";
import type { IndexedRow, VectorStore } from "./store";

/** Shorter than this says nothing a search could use: "ok", "vai". */
const MIN_LENGTH = 30;
/** A message's start stands for it: mostly they are far shorter (median 149 characters). */
const MAX_CHARACTERS = 1500;
const PAGE = 64;
const BATCH = 4;
/** Between batches, however fast the machine: this work has no reason to hurry. */
const PAUSE_MS = 3;
/** What a message becomes in the index: masked, its start, and the hash that names it. */
export function textHash(raw: string) {
  const text = scrubSecrets(raw).slice(0, MAX_CHARACTERS).trim();
  return { text, hash: createHash("sha1").update(text).digest("hex") };
}
export interface IndexProgress {
  indexed: number;
  share: number;
  cursor: number;
  pace?: number;
}
/**
 * The dialogue only: the person's messages and the main agent's. Tools and
 * subagents are most of the history and little of what anyone looks for. Text
 * is masked before it is embedded, whatever the setting, so that no secret
 * ends up in a vector. Walks by `ord`, stopping before any running turn, whose
 * rows are not settled yet; a row changed later keeps its first vector, and
 * shows its current text when read.
 */
export class Indexer {
  private stopped = false;
  constructor(
    private db: DatabaseSync,
    private store: VectorStore,
    private embedder: Embedder,
    private options: { paused(): boolean; progress(progress: IndexProgress): void; pauseMs?: number },
  ) {}
  stop() {
    this.stopped = true;
  }
  private range() {
    const bounds = this.db.prepare("SELECT coalesce(min(ord),0) AS low,coalesce(max(ord),0) AS high FROM items").get()!;
    const running = this.db.prepare("SELECT min(start_seq) AS seq FROM turns WHERE status='running'").get()!;
    const high = running.seq === null ? Number(bounds.high) + 1 : Number(running.seq);
    return { low: Number(bounds.low), high };
  }
  /** Runs until the history is covered as far as it can be; true if it got there. */
  async run(): Promise<boolean> {
    const page = this.db.prepare(
      `SELECT id,conversation_id,ord,text FROM items
       WHERE ord>? AND ord<? AND kind IN ('user','assistant') AND scope_id='root' AND status<>'running' AND length(text)>=?
       ORDER BY ord LIMIT ?`,
    );
    const started = performance.now();
    let done = 0;
    let { low, high } = this.range();
    let cursor = this.store.cursor;
    const pauseMs = this.options.pauseMs ?? PAUSE_MS;
    for (;;) {
      if (this.stopped || this.options.paused()) return false;
      const found = page.all(cursor, high, MIN_LENGTH, PAGE);
      if (!found.length) {
        const fresh = this.range();
        if (fresh.high <= high) {
          this.options.progress({ indexed: this.store.texts, share: 1, cursor: Math.max(cursor, high - 1) });
          return true;
        }
        ({ low, high } = fresh);
        continue;
      }
      const rows: IndexedRow[] = [];
      const pending = new Map<string, string>();
      for (const row of found) {
        const { text, hash } = textHash(String(row.text));
        rows.push({ id: String(row.id), conversationId: String(row.conversation_id), ord: Number(row.ord), hash });
        if (!this.store.has(hash)) pending.set(hash, text);
      }
      const vectors = new Map<string, Float32Array>();
      // Similar lengths together: a batch costs what its longest text costs.
      const todo = [...pending].sort((a, b) => a[1].length - b[1].length);
      for (let i = 0; i < todo.length; i += BATCH) {
        if (this.stopped || this.options.paused()) return false;
        const batch = todo.slice(i, i + BATCH);
        const embedded = await this.embedder.embed(batch.map(([, text]) => text), "passage");
        batch.forEach(([hash], n) => vectors.set(hash, embedded[n]!));
        done += batch.length;
        await new Promise((resolve) => setTimeout(resolve, pauseMs));
      }
      cursor = Number(found.at(-1)!.ord);
      this.store.add(rows, vectors, cursor);
      const seconds = (performance.now() - started) / 1000;
      this.options.progress({
        indexed: this.store.texts,
        share: Math.min(0.999, (cursor - low) / Math.max(1, high - low)),
        cursor,
        ...(seconds > 1 && done ? { pace: Math.round(done / seconds) } : {}),
      });
    }
  }
}
