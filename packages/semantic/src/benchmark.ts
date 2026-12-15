import type { DatabaseSync } from "node:sqlite";
import type { HistoryBenchmark } from "@cadrega/contracts";
import type { Embedder } from "./engines";
import { textHash } from "./indexer";
import type { VectorStore } from "./store";

const MIN_LENGTH = 30;
/**
 * The person's own messages asked to the index, to see whether the answer they
 * got comes back among the first ten: needs nothing written by hand, and runs on
 * any history. A question finds itself first, so it does not count.
 */
export async function askOwnMessages(db: DatabaseSync, store: VectorStore, embedder: Embedder, samples = 100, now = Date.now()): Promise<HistoryBenchmark> {
  const seen = new Set<string>();
  const asked: { text: string; turn: string; hash: string }[] = [];
  for (const row of db
    .prepare("SELECT text,turn_id FROM items WHERE kind='user' AND scope_id='root' AND status<>'running' AND turn_id IS NOT NULL AND length(text)>=? ORDER BY ord")
    .iterate(MIN_LENGTH)) {
    const { hash } = textHash(String(row.text));
    if (seen.has(hash)) continue;
    seen.add(hash);
    asked.push({ text: String(row.text), turn: String(row.turn_id), hash });
  }
  // Through the turn's place in the history: no index reads items by turn alone.
  const turn = db.prepare("SELECT start_seq,end_seq FROM turns WHERE id=?");
  const answers = db.prepare("SELECT text FROM items WHERE ord>=? AND ord<=? AND turn_id=? AND kind='assistant' AND scope_id='root' AND length(text)>=?");
  const step = Math.max(1, Math.floor(asked.length / samples));
  const ranks: number[] = [];
  const times: number[] = [];
  let tried = 0;
  for (let i = 0; i < asked.length && tried < samples; i += step) {
    const question = asked[i]!;
    const wanted = new Set<number>();
    const place = turn.get(question.turn);
    if (!place) continue;
    for (const row of answers.iterate(Number(place.start_seq), Number(place.end_seq ?? Number.MAX_SAFE_INTEGER), question.turn, MIN_LENGTH)) {
      const slot = store.slot(textHash(String(row.text)).hash);
      if (slot !== undefined) wanted.add(slot);
    }
    if (!wanted.size) continue;
    tried++;
    const own = store.slot(question.hash);
    const started = performance.now();
    const [vector] = await embedder.embed([textHash(question.text).text], "query");
    const nearest = store.nearestSlots(vector!, 11).filter((slot) => slot !== own).slice(0, 10);
    times.push(performance.now() - started);
    const at = nearest.findIndex((slot) => wanted.has(slot));
    if (at >= 0) ranks.push(at + 1);
    // The lowest priority is not reason enough to hold the thread for long.
    await new Promise((resolve) => setImmediate(resolve));
  }
  ranks.sort((a, b) => a - b);
  times.sort((a, b) => a - b);
  return { at: now, asked: tried, found: ranks.length, medianRank: ranks[ranks.length >> 1] ?? 0, medianMs: Math.round(times[times.length >> 1] ?? 0) };
}
