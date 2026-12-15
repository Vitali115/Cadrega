import { DatabaseSync } from "node:sqlite";
import type { HistorySearchHit, HistorySearchScope } from "@cadrega/contracts";

const MIN_VECTOR_SLOTS = 1024;

export interface IndexedRow {
  id: string;
  conversationId: string;
  ord: number;
  hash: string;
}
/**
 * One engine's index, a file of its own beside the chats' database: deleting it
 * loses nothing, and writing it never waits on or holds up the chats. The same
 * text shown by many rows (the copies old forks hold) has one vector.
 */
export class VectorStore {
  private db: DatabaseSync;
  private vectors = new Float32Array(0);
  private count = 0;
  private index = new Map<string, number>();
  private rows: { id: string; chat: string; ord: number; vector: number }[] = [];
  private seen = new Set<string>();
  constructor(path: string, readonly dimensions: number) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS vectors(hash TEXT PRIMARY KEY, vector BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS rows(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, ord INTEGER NOT NULL, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    this.load();
  }
  private load() {
    const total = Number(this.db.prepare("SELECT count(*) AS n FROM vectors").get()!.n);
    this.vectors = new Float32Array(Math.max(total, MIN_VECTOR_SLOTS) * this.dimensions);
    for (const row of this.db.prepare("SELECT hash,vector FROM vectors").iterate()) {
      const blob = row.vector as Uint8Array;
      this.vectors.set(new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4), this.count * this.dimensions);
      this.index.set(String(row.hash), this.count++);
    }
    for (const row of this.db.prepare("SELECT id,conversation_id,ord,hash FROM rows ORDER BY ord").iterate()) {
      const vector = this.index.get(String(row.hash));
      if (vector === undefined) continue;
      this.rows.push({ id: String(row.id), chat: String(row.conversation_id), ord: Number(row.ord), vector });
      this.seen.add(String(row.id));
    }
  }
  /** Rows it can propose: copies of the same text included. */
  get indexed() {
    return this.rows.length;
  }
  /** Different texts it holds: what a person would call messages. */
  get texts() {
    return this.count;
  }
  get cursor() {
    const row = this.db.prepare("SELECT value FROM meta WHERE key='cursor'").get();
    return row ? Number(row.value) : 0;
  }
  has(hash: string) {
    return this.index.has(hash);
  }
  /** Where a text's vector is. */
  slot(hash: string) {
    return this.index.get(hash);
  }
  /** The vectors nearest a query, whoever may read them: for measuring, not for answering. */
  nearestSlots(query: Float32Array, limit: number) {
    const { dimensions, vectors } = this;
    const scored: [number, number][] = [];
    for (let slot = 0; slot < this.count; slot++) {
      let score = 0;
      const at = slot * dimensions;
      for (let i = 0; i < dimensions; i++) score += vectors[at + i]! * query[i]!;
      scored.push([score, slot]);
    }
    return scored
      .sort((a, b) => b[0] - a[0])
      .slice(0, limit)
      .map(([, slot]) => slot);
  }
  /** Rows and their new vectors, with how far the walk has gone: all or nothing. */
  add(rows: IndexedRow[], vectors: Map<string, Float32Array>, cursor: number) {
    const addVector = this.db.prepare("INSERT OR IGNORE INTO vectors VALUES(?,?)"),
      addRow = this.db.prepare("INSERT OR REPLACE INTO rows VALUES(?,?,?,?)");
    let needed = this.count;
    this.db.exec("BEGIN");
    try {
      for (const [hash, vector] of vectors) {
        if (this.index.has(hash)) continue;
        addVector.run(hash, new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength));
        needed++;
      }
      for (const row of rows) addRow.run(row.id, row.conversationId, row.ord, row.hash);
      this.db.prepare("INSERT OR REPLACE INTO meta VALUES('cursor',?)").run(String(cursor));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    // A reopened index is full. Reserve once per batch, leaving a quarter extra
    // for a large index without doubling it on the first new text.
    const capacity = this.vectors.length / this.dimensions;
    if (needed > capacity) {
      const extra = Math.max(MIN_VECTOR_SLOTS, Math.ceil(capacity / 4));
      const grown = new Float32Array(Math.max(needed, capacity + extra) * this.dimensions);
      grown.set(this.vectors);
      this.vectors = grown;
    }
    for (const [hash, vector] of vectors) {
      if (this.index.has(hash)) continue;
      this.vectors.set(vector, this.count * this.dimensions);
      this.index.set(hash, this.count++);
    }
    for (const row of rows) {
      if (this.seen.has(row.id)) continue;
      this.seen.add(row.id);
      this.rows.push({ id: row.id, chat: row.conversationId, ord: row.ord, vector: this.index.get(row.hash)! });
    }
  }
  /**
   * The nearest texts a reader may see. Each scored once however many rows show
   * it; of those, the newest row in scope stands for it. What a chain's fork
   * shows of a row changed after its cut is the database's to say, when the row
   * is read: this only proposes.
   */
  nearest(query: Float32Array, scope: HistorySearchScope, limit: number): HistorySearchHit[] {
    const bounds = new Map<string, { chat: string; bound: number }[]>();
    for (const chain of scope.chains ?? [])
      for (const link of chain)
        (bounds.get(link.id) ?? bounds.set(link.id, []).get(link.id)!).push({ chat: chain[0]!.id, bound: link.bound });
    const exclude = new Set(scope.exclude);
    // The newest row of each vector the reader may see.
    const best = new Map<number, { id: string; chat: string }>();
    for (const row of this.rows) {
      if (exclude.has(row.chat)) continue;
      if (!scope.chains) {
        best.set(row.vector, { id: row.id, chat: row.chat });
        continue;
      }
      const link = bounds.get(row.chat)?.find((l) => row.ord <= l.bound);
      if (link) best.set(row.vector, { id: row.id, chat: link.chat });
    }
    const scored: [number, number][] = [];
    const { dimensions, vectors } = this;
    for (const vector of best.keys()) {
      let score = 0;
      const at = vector * dimensions;
      for (let i = 0; i < dimensions; i++) score += vectors[at + i]! * query[i]!;
      scored.push([score, vector]);
    }
    return scored
      .sort((a, b) => b[0] - a[0])
      .slice(0, limit)
      .map(([, vector]) => ({ ...best.get(vector)!, by: "meaning" as const }));
  }
  close() {
    this.db.close();
  }
}
