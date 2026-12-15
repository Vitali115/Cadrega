/**
 * The address field's suggestions (docs/browser.md, «Suggerimenti nel campo indirizzo»): what
 * the person types, matched against the pages they went to and the searches they made, ranked
 * by how often and how recently they went there, the best completed inline. Pure and local:
 * the web build's field runs it in its page, the desktop helper for the native shell's row.
 * Nothing leaves the Mac: no suggestion service, no keystroke sent anywhere.
 */

/** A page of the history as the field reads it. */
export interface OmniboxPage {
  url: string;
  title: string;
  favicon?: string;
  /** How many times the person went there (a page only an agent has seen has 0). */
  visits: number;
  /** How many of them they typed in the field, or chose from its suggestions. */
  typed: number;
  /** The last visit, ms since the epoch. */
  at: number;
}

/** A search the person made from the field. */
export interface OmniboxSearch {
  query: string;
  count: number;
  at: number;
}

/** An open tab of the same chat: «Passa alla scheda» instead of opening the page again. */
export interface OmniboxTab {
  id: string;
  url: string;
  title: string;
}

/** Stretches of a text to emphasise: [start, end) in its UTF-16 units. */
export type Marks = [number, number][];

export type OmniboxRow =
  | {
      kind: "page";
      url: string;
      title: string;
      /** The address as the row writes it: no scheme, no «www.», the host in its own script. */
      display: string;
      favicon?: string;
      titleMarks: Marks;
      displayMarks: Marks;
      /** The best match, completed in the field. */
      inline?: boolean;
      /** An open tab of the chat shows this page: «Passa alla scheda». */
      tabId?: string;
    }
  | { kind: "search"; query: string; marks: Marks; past: true }
  /** The last row: the typed text as a web search, with the browser's own engine. */
  | { kind: "search"; query: string; marks: Marks; past?: false };

export interface Suggestions {
  rows: OmniboxRow[];
  /** What completes the typed text in the field, selected: «fa» → «cebook.com». */
  completion: string;
}

// ── Folding: lower case, no accents, compatibility forms ───────────────────────────────────

/** A text folded for matching, with where each of its UTF-16 units came from in the original. */
export interface Folded {
  text: string;
  /** For each unit of `text`, its source's index; one more at the end, the source's length. */
  map: number[];
}

export function fold(source: string): Folded {
  let text = "";
  const map: number[] = [];
  let at = 0;
  for (const ch of source) {
    const folded = ch.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    for (let k = 0; k < folded.length; k++) map.push(at);
    text += folded;
    at += ch.length;
  }
  map.push(at);
  return { text, map };
}

// ── Addresses ──────────────────────────────────────────────────────────────────────────────

/** RFC 3492: a label's Punycode («xn--bcher-kva» → «bücher»). */
export function decodePunycode(input: string): string {
  const base = 36,
    tMin = 1,
    tMax = 26,
    skew = 38,
    damp = 700;
  const adapt = (delta: number, points: number, first: boolean) => {
    delta = first ? Math.floor(delta / damp) : delta >> 1;
    delta += Math.floor(delta / points);
    let k = 0;
    while (delta > ((base - tMin) * tMax) >> 1) {
      delta = Math.floor(delta / (base - tMin));
      k += base;
    }
    return k + Math.floor(((base - tMin + 1) * delta) / (delta + skew));
  };
  const output: number[] = [];
  const basic = Math.max(0, input.lastIndexOf("-"));
  for (let j = 0; j < basic; j++) output.push(input.charCodeAt(j));
  let i = 0,
    n = 128,
    bias = 72;
  for (let index = basic > 0 ? basic + 1 : 0; index < input.length; ) {
    const old = i;
    for (let w = 1, k = base; ; k += base) {
      if (index >= input.length) throw new Error("Punycode ends early");
      const c = input.charCodeAt(index++);
      const digit = c - 48 < 10 ? c - 22 : c - 65 < 26 ? c - 65 : c - 97 < 26 ? c - 97 : base;
      if (digit >= base) throw new Error("Not Punycode");
      i += digit * w;
      const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
      if (digit < t) break;
      w *= base - t;
    }
    const length = output.length + 1;
    bias = adapt(i - old, length, old === 0);
    n += Math.floor(i / length);
    i %= length;
    output.splice(i++, 0, n);
  }
  return String.fromCodePoint(...output);
}

/** A host in its own script: «xn--bcher-kva.de» → «bücher.de». */
export function unicodeHost(host: string) {
  return host
    .split(".")
    .map((label) => {
      if (!/^xn--/i.test(label)) return label;
      try {
        return decodePunycode(label.slice(4).toLowerCase());
      } catch {
        return label;
      }
    })
    .join(".");
}

const decoded = (part: string) => {
  try {
    return decodeURI(part);
  } catch {
    return part;
  }
};

/** An address as the rows write it: no scheme, no «www.», no lone trailing slash, the host in
 *  its own script and the path readable. */
export function displayUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol)) throw new Error("not the web");
    const host = unicodeHost(url.hostname).replace(/^www\./i, "") + (url.port ? `:${url.port}` : "");
    // A lone «/» goes; before a query or a fragment (a hash-routed app's page) it stays.
    const rest = decoded(url.pathname === "/" && !url.search && !url.hash ? "" : url.pathname) + decoded(url.search) + decoded(url.hash);
    return host + rest;
  } catch {
    return raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
  }
}

// ── The history, as pages and searches ──────────────────────────────────────────────────────

const GOOGLE = /(^|\.)google\.[a-z.]+$/i;
/** The query of a web search with the browser's engine, or null for any other page. */
export function searchQuery(raw: string) {
  try {
    const url = new URL(raw);
    if (!GOOGLE.test(url.hostname) || url.pathname !== "/search") return null;
    const q = url.searchParams.get("q")?.trim();
    return q ? q : null;
  } catch {
    return null;
  }
}
/** The web search for a text, with the engine the browser already uses. */
export const searchUrl = (query: string) => "https://www.google.com/search?q=" + encodeURIComponent(query);

/** A visit as the history keeps it (contracts `BrowserVisit`). */
export interface HistoryVisit {
  url: string;
  title: string;
  visitedAt: number;
  favicon?: string;
  visits?: number;
  typed?: number;
}

/** The history as the field reads it: its pages, and its searches (the engine's pages, by their
 *  query). A page recorded before visits were counted reads as one visit. */
export function historyOf(visits: HistoryVisit[]): { pages: OmniboxPage[]; searches: OmniboxSearch[] } {
  const pages: OmniboxPage[] = [];
  const searches: OmniboxSearch[] = [];
  for (const v of visits) {
    const count = v.visits ?? 1;
    const query = searchQuery(v.url);
    if (query !== null) {
      if (count > 0 || (v.typed ?? 0) > 0) searches.push({ query, count: Math.max(count, v.typed ?? 0), at: v.visitedAt });
    } else pages.push({ url: v.url, title: v.title, ...(v.favicon ? { favicon: v.favicon } : {}), visits: count, typed: v.typed ?? 0, at: v.visitedAt });
  }
  return { pages, searches };
}

// ── Ranking ────────────────────────────────────────────────────────────────────────────────

const DAY = 86_400_000;
/** How fast a visit's weight fades: half every two weeks, never under a twentieth. */
const HALF_LIFE = 14 * DAY;

/**
 * How much the person goes to a page: every visit counts once, a typed one three times (once
 * as a visit, twice more as typed), and all of it fades with the last visit's age.
 *
 *   frecency = (1 + visits + 2 · typed) · max(0.05, 0.5 ^ (age / 14 days))
 */
export function frecency(page: Pick<OmniboxPage, "visits" | "typed" | "at">, now: number) {
  const age = Math.max(0, now - page.at);
  return (1 + page.visits + 2 * page.typed) * Math.max(0.05, 0.5 ** (age / HALF_LIFE));
}

/**
 * How well a page matches, times its frecency:
 *
 *   4: its address starts with what was typed («fa» and facebook.com, the host's start);
 *   2: every word typed starts a word of its title or a part of its address;
 *   1: every word typed is somewhere in its title or address.
 */
export const MATCH = { hostPrefix: 4, wordStart: 2, inside: 1 } as const;

interface Prepared {
  page: OmniboxPage;
  display: string;
  /** The host's part of the display, «facebook.com» or «localhost:3000». */
  host: string;
  title: Folded;
  shown: Folded;
}

/** A history made ready for keystrokes: folded once, matched at each key. */
export interface PreparedHistory {
  pages: Prepared[];
  searches: { search: OmniboxSearch; folded: Folded }[];
}

/** Only the person's own pages: one an agent opened or drove, never chosen by them, is not here. */
export function prepare(pages: OmniboxPage[], searches: OmniboxSearch[]): PreparedHistory {
  const seen = new Set<string>();
  const out: Prepared[] = [];
  for (const page of pages) {
    if (page.visits <= 0 && page.typed <= 0) continue;
    if (seen.has(page.url)) continue;
    seen.add(page.url);
    const display = displayUrl(page.url);
    const slash = display.indexOf("/");
    out.push({ page, display, host: slash < 0 ? display : display.slice(0, slash), title: fold(page.title), shown: fold(display) });
  }
  const queries = new Map<string, OmniboxSearch>();
  for (const search of searches) {
    const key = fold(search.query.trim()).text;
    if (!key) continue;
    const before = queries.get(key);
    if (!before || before.at < search.at) queries.set(key, { ...search, count: search.count + (before?.count ?? 0) });
    else before.count += search.count;
  }
  return { pages: out, searches: [...queries.values()].map((search) => ({ search, folded: fold(search.query) })) };
}

/** Where a word may start: the text's start, after a space, a slash, a dot, a dash… */
const boundary = (text: string, at: number) => at === 0 || /[\s/.\-_?=&#:+,;|()[\]]/.test(text[at - 1]!);

/** The first place `word` starts a word of `text`, else anywhere in it, else -1. */
function find(text: string, word: string): { at: number; start: boolean } | null {
  let from = 0,
    first = -1;
  for (;;) {
    const at = text.indexOf(word, from);
    if (at < 0) break;
    if (first < 0) first = at;
    if (boundary(text, at)) return { at, start: true };
    from = at + 1;
  }
  return first < 0 ? null : { at: first, start: false };
}

/** Back from folded positions to the original text's. */
const toSource = (folded: Folded, at: number, length: number): [number, number] => [folded.map[at]!, folded.map[at + length] ?? folded.map[folded.map.length - 1]!];

function merge(marks: Marks): Marks {
  const sorted = [...marks].sort((a, b) => a[0] - b[0]);
  const out: Marks = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** Each word typed in a text: where it is, emphasised. */
function marksIn(folded: Folded, words: string[]): Marks {
  const out: Marks = [];
  for (const word of words) {
    const hit = find(folded.text, word);
    if (hit) out.push(toSource(folded, hit.at, word.length));
  }
  return merge(out);
}

const searchSchemes = /^(?:https?:\/\/)?(?:www\.)?/i;
/** What was typed, folded for the addresses: no scheme, no «www.». */
function addressQuery(typed: string) {
  return fold(typed.trim().replace(searchSchemes, "")).text;
}

export interface SuggestOptions {
  now: number;
  /** Open tabs of the same chat: a page one of them shows is «Passa alla scheda». */
  tabs?: OmniboxTab[];
  /** The tab the field belongs to: never offered as a tab to switch to. */
  self?: string;
  /** No inline completion: the person just took one away (⌫) and has not typed since. */
  noCompletion?: boolean;
  /** How many rows at most, the typed text's search included. */
  max?: number;
}

/**
 * The rows under the field, in their order: the best match (completed inline when the typed
 * text starts its address), the pages the person went to, the searches they made, and last the
 * typed text as a web search. With nothing typed: the pages they go to most, then their searches.
 */
export function suggest(history: PreparedHistory, typed: string, options: SuggestOptions): Suggestions {
  const max = options.max ?? 8;
  const raw = typed.trim();
  const words = fold(raw).text.split(/\s+/).filter(Boolean);
  // What is emphasised in a row: the words, without a scheme or «www.» typed before them.
  const shownWords = words.map((w) => w.replace(searchSchemes, "")).filter(Boolean);
  const tabs = new Map((options.tabs ?? []).filter((t) => t.id !== options.self).map((t) => [t.url, t.id]));
  const row = (p: Prepared, wordsShown: string[], inline = false): OmniboxRow => ({
    kind: "page",
    url: p.page.url,
    title: p.page.title || p.host,
    display: p.display,
    ...(p.page.favicon ? { favicon: p.page.favicon } : {}),
    titleMarks: marksIn(p.title, wordsShown),
    displayMarks: marksIn(p.shown, wordsShown),
    ...(inline ? { inline: true } : {}),
    ...(tabs.has(p.page.url) ? { tabId: tabs.get(p.page.url) } : {}),
  });
  if (!words.length) {
    const pages = [...history.pages].sort((a, b) => frecency(b.page, options.now) - frecency(a.page, options.now)).slice(0, 6);
    const searches = [...history.searches]
      .sort((a, b) => frecency({ visits: b.search.count, typed: 0, at: b.search.at }, options.now) - frecency({ visits: a.search.count, typed: 0, at: a.search.at }, options.now))
      .slice(0, Math.max(0, max - pages.length));
    return { rows: [...pages.map((p) => row(p, [])), ...searches.map(({ search }) => ({ kind: "search" as const, query: search.query, marks: [], past: true as const }))], completion: "" };
  }
  const address = addressQuery(raw);
  const prefixable = !!address && !/\s/.test(address);
  // One pass: the few best pages kept as they come, and the inline candidates beside them.
  const KEEP = 6;
  const top: { p: Prepared; score: number }[] = [];
  const better = (a: { p: Prepared; score: number }, b: { p: Prepared; score: number }) =>
    a.score > b.score || (a.score === b.score && a.p.display.length < b.p.display.length);
  let candidate: { p: Prepared; score: number } | undefined;
  const roots = new Map<string, Prepared>();
  for (const p of history.pages) {
    let relevance: number = MATCH.hostPrefix;
    const prefix = prefixable && p.shown.text.startsWith(address);
    if (!prefix) {
      let starts = true,
        all = true;
      for (const word of words) {
        const inTitle = find(p.title.text, word);
        const inShown = inTitle?.start ? inTitle : find(p.shown.text, word);
        if (!inTitle && !inShown) {
          all = false;
          break;
        }
        if (!inTitle?.start && !inShown?.start) starts = false;
      }
      if (!all) continue;
      relevance = starts ? MATCH.wordStart : MATCH.inside;
    }
    const entry = { p, score: relevance * frecency(p.page, options.now) };
    if (prefix) {
      if (p.display === p.host) roots.set(p.host, p);
      if ((p.page.typed > 0 || p.page.visits >= 2 || p.display === p.host) && (!candidate || better(entry, candidate))) candidate = entry;
    }
    if (top.length < KEEP || better(entry, top[top.length - 1]!)) {
      let at = top.length;
      while (at > 0 && better(entry, top[at - 1]!)) at--;
      top.splice(at, 0, entry);
      if (top.length > KEEP) top.pop();
    }
  }
  // The inline completion: a page whose address starts with what was typed, one the person typed
  // before or went to twice, or a site's own root; up to the host while only the host is typed.
  let completion = "";
  let best: Prepared | undefined;
  if (!options.noCompletion && candidate && !/\s/.test(raw)) {
    // While only the host is typed, its root when the person went there: Enter goes to the host.
    best = (address.includes("/") ? undefined : roots.get(candidate.p.host)) ?? candidate.p;
    const shown = address.includes("/") ? best.display : best.host;
    // The rest of the address after what was typed, in its own letters.
    const cut = best.shown.map[address.length] ?? shown.length;
    if (shown.length > cut && fold(shown).text.startsWith(address)) completion = shown.slice(cut);
  }
  const scored = top;
  const pageRows = (best ? [best, ...scored.map((s) => s.p).filter((p) => p !== best)] : scored.map((s) => s.p))
    .slice(0, best ? 5 : 4)
    .map((p) => row(p, shownWords, p === best));
  const searches = history.searches
    .map(({ search, folded }) => ({ search, folded, hit: folded.text.startsWith(words.join(" ")) || words.every((w) => find(folded.text, w)?.start) }))
    .filter((s) => s.hit && s.folded.text !== words.join(" "))
    .sort((a, b) => frecency({ visits: b.search.count, typed: 0, at: b.search.at }, options.now) - frecency({ visits: a.search.count, typed: 0, at: a.search.at }, options.now))
    .slice(0, 2)
    .map(({ search, folded }) => ({ kind: "search" as const, query: search.query, marks: marksIn(folded, words), past: true as const }));
  const room = Math.max(0, max - 1 - searches.length);
  const rows: OmniboxRow[] = [...pageRows.slice(0, room), ...searches, { kind: "search", query: raw, marks: [] }];
  return { rows, completion };
}

// ── Keys ───────────────────────────────────────────────────────────────────────────────────

/** The field while the person writes in it: what they typed, its inline completion (selected,
 *  after it), whether the list is open and which row is chosen (-1: none, Enter goes to the text). */
export interface FieldState {
  typed: string;
  completion: string;
  open: boolean;
  highlight: number;
  /** The completion was taken away (⌫, Esc) and stays away until more is typed. */
  held: boolean;
}

export const idleField = (text = ""): FieldState => ({ typed: text, completion: "", open: false, highlight: -1, held: false });

/**
 * The person changed the text (`text`, without the completion): an insertion at its end brings a
 * completion back, a deletion keeps it away.
 */
export function edited(_state: FieldState, text: string, inserting: boolean): FieldState {
  // No row chosen: Enter goes to what was typed (with its completion), as an address or a search.
  return { typed: text, completion: "", open: true, highlight: -1, held: !inserting };
}

/** The completion the suggestions made for the text now, if the field may show one. */
export function completed(state: FieldState, completion: string): FieldState {
  return state.held ? state : { ...state, completion };
}

export type FieldKey = "ArrowDown" | "ArrowUp" | "ArrowRight" | "End" | "Escape" | "Enter" | "Backspace" | "Delete" | "ShiftDelete";

/** What a key asks of whoever holds the field, besides the new state. */
export type FieldEffect =
  | { kind: "open"; row: number }
  /** Enter with no row chosen: the text, completion included, as an address or a search. */
  | { kind: "go"; text: string }
  /** ⇧⌦ on a chosen row: forget it. */
  | { kind: "forget"; row: number }
  /** Esc with the list closed: the page's address back, and the field let go. */
  | { kind: "leave" }
  | null;

/** A key in the field. `rows`: how many rows the list has now. Null: the field does the key itself. */
export function keyed(state: FieldState, key: FieldKey, rows: number): { state: FieldState; effect: FieldEffect } | null {
  switch (key) {
    case "ArrowDown":
    case "ArrowUp": {
      if (!state.open) return { state: { ...state, open: true, highlight: -1 }, effect: null };
      if (!rows) return { state, effect: null };
      const next = key === "ArrowDown" ? Math.min(rows - 1, state.highlight + 1) : Math.max(-1, state.highlight - 1);
      return { state: { ...state, highlight: next }, effect: null };
    }
    case "ArrowRight":
    case "End":
      // The completion accepted: it is typed now, the caret at its end.
      if (!state.completion) return null;
      return { state: { ...state, typed: state.typed + state.completion, completion: "" }, effect: null };
    case "Backspace":
    case "Delete":
      // The first delete takes the completion away, and it stays away until more is typed.
      if (!state.completion) return null;
      return { state: { ...state, completion: "", held: true }, effect: null };
    case "Escape":
      if (state.open || state.completion) return { state: { ...state, completion: "", open: false, highlight: -1, held: true }, effect: null };
      return { state: idleField(), effect: { kind: "leave" } };
    case "Enter":
      if (state.open && state.highlight >= 0 && state.highlight < rows) return { state: idleField(), effect: { kind: "open", row: state.highlight } };
      return { state: idleField(), effect: { kind: "go", text: state.typed + state.completion } };
    case "ShiftDelete":
      if (!state.open || state.highlight < 0) return null;
      return { state, effect: { kind: "forget", row: state.highlight } };
  }
}
