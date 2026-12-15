import type { DatabaseSync } from "node:sqlite";
import type { HistorySearchHit, HistorySearchScope } from "@cadrega/contracts";

/** How far down the ranking a word search reads before it answers with what it has. */
const RANK_SCAN_LIMIT = 2000;
/**
 * Records by relevance to any of the words (bm25), read from the chats' database
 * without writing to it. Ranking a common word reads tens of thousands of rows:
 * it runs in this process so that nothing waits on it, least of all the chats.
 */
export function rankedWords(db: DatabaseSync, expression: string, scope: HistorySearchScope, limit: number): HistorySearchHit[] {
  const links = (scope.chains ?? []).flatMap((chain) => chain.map((link) => ({ ...link, chat: chain[0]!.id })));
  const kinds = scope.dialog ? ["user", "assistant"] : (scope.kinds ?? []);
  // In the query, not after it: tools are most of the history and would fill the ranking.
  const where = [
    links.length ? `AND (${links.map(() => "(i.conversation_id=? AND i.ord<=?)").join(" OR ")})` : "",
    kinds.length ? `AND i.kind IN (${kinds.map(() => "?").join(",")})` : "",
    scope.dialog ? "AND i.scope_id='root'" : "",
  ].join(" ");
  const exclude = new Set(scope.exclude);
  const seen = new Set<string>();
  const hits: HistorySearchHit[] = [];
  let scanned = 0;
  for (const row of db
    .prepare(
      `SELECT i.id,i.conversation_id AS owner,i.ord,i.kind,length(i.text) AS length,substr(i.text,1,240) AS head
       FROM item_search CROSS JOIN items i ON i.ord=item_search.rowid
       WHERE item_search MATCH ? ${where} ORDER BY item_search.rank`,
    )
    .iterate(expression, ...links.flatMap((link) => [link.id, link.bound]), ...kinds)) {
    if (++scanned > RANK_SCAN_LIMIT) break;
    const owner = String(row.owner);
    if (exclude.has(owner)) continue;
    // Old forks hold copies under other ids: the same words count once.
    const key = `${row.kind}\0${row.length}\0${row.head}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const link = links.find((l) => l.id === owner && Number(row.ord) <= l.bound);
    hits.push({ id: String(row.id), chat: link?.chat ?? owner, by: "words" });
    if (hits.length >= limit) break;
  }
  return hits;
}
/** Reciprocal rank fusion: what both lists rank well comes first, with no scores to reconcile. */
export function fuse(words: HistorySearchHit[], meaning: HistorySearchHit[], limit: number, k = 60): HistorySearchHit[] {
  const fused = new Map<string, { hit: HistorySearchHit; score: number }>();
  const add = (list: HistorySearchHit[]) =>
    list.forEach((hit, rank) => {
      const known = fused.get(hit.id);
      if (known) {
        known.score += 1 / (k + rank);
        known.hit = { ...known.hit, by: "both" };
      } else fused.set(hit.id, { hit, score: 1 / (k + rank) });
    });
  add(words);
  add(meaning);
  return [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.hit);
}
