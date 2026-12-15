/** Words that say nothing on their own: searched with "any of the words" they match everything. */
const STOP_WORDS = new Set(
  "il lo la le gli un una uno di del dello della dei degli delle da dal dallo dalla dai dagli dalle in nel nello nella nei negli nelle su sul sullo sulla sui sugli sulle per con tra fra che chi cui non piu più come dove quando perché perche the a an of to in on at for from and or not with this that these those what which who how why when where is are was were be".split(
    " ",
  ),
);
export type SearchMatch = "all" | "any" | "phrase";
export interface SearchTerms {
  /** The FTS5 expression. */
  fts: string | null;
  /** The same terms in plain text, for a version the index does not hold. */
  plain: string[];
  /** Exact, case-sensitive checks for punctuation lost by unicode61. */
  literals: string[];
  any: boolean;
}
export class SearchQueryError extends Error {
  readonly code = "INVALID_SEARCH_QUERY";
  constructor() {
    super("Search needs at least one word or symbol");
  }
}
const quoted = (term: string) => `"${term.replaceAll('"', '""')}"`;
/**
 * A search as the person would mean it: every word anywhere in the record (or
 * any of them, or the exact phrase), "quoted words" kept together, a trailing *
 * for a prefix (contratt*, which Italian needs: the index has no stemming).
 */
export function searchTerms(query: string, match: SearchMatch = "all"): SearchTerms {
  const tokens = match === "phrase"
    ? [{ text: query.trim().replace(/^"([\s\S]*)"$/, "$1"), prefix: false }]
    : [...query.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => {
        const word = m[1] ?? m[2]!;
        const prefix = m[1] === undefined && word.endsWith("*");
        return { text: prefix ? word.slice(0, -1) : word, prefix };
      });
  const expressions: string[] = [], plain: string[] = [], literals: string[] = [];
  for (const { text, prefix } of tokens) {
    if (!/[^"\s*]/u.test(text)) continue;
    const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu);
    const literal = /[^\p{L}\p{N}\p{M}\s]/u.test(text) || !words;
    if (literal) literals.push(text);
    if (!words) continue;
    // Keep words in a single token adjacent, as for a quoted phrase.
    expressions.push(quoted(words.join(" ")) + (prefix ? "*" : ""));
    if (literal) plain.push(...words);
    else plain.push(text);
  }
  if (!expressions.length && !literals.length) throw new SearchQueryError();
  const any = match === "any";
  return { fts: expressions.join(any ? " OR " : " ") || null, plain, literals, any };
}
/**
 * The same search widened to its words that mean something, for ranking by
 * relevance. A question in plain language becomes its few useful words.
 */
export function rankingExpression(query: string): string | null {
  const words = [...query.matchAll(/[\p{L}\p{N}][\p{L}\p{N}_-]*\*?/gu)]
    .map((m) => m[0])
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word.toLowerCase()));
  return words.length
    ? [...new Set(words)]
        .slice(0, 40)
        .map((word) => (word.endsWith("*") ? `${quoted(word.slice(0, -1))}*` : quoted(word)))
        .join(" OR ")
    : null;
}
