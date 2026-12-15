/**
 * Orchestra's lists in pages that fit one MCP result (02-orchestra-scale-and-multidevice.md §2).
 *
 * Pure parts, integrated by orchestra.ts (B0) and orchestra-mcp.ts (B1):
 * - the bounds of the Orchestra server (`ORCHESTRA_BOUNDS`): 24,576 UTF-8 bytes per result, measured
 *   with the very encoder the authority sends with, 2,048 per failure, at most five suggestions;
 * - the list's input as the agent gave it (`normalizeListInput`): omitted apart from false, the
 *   options a cursor was made with apart from the ones given again (`listConflicts`);
 * - the cursors (`PageCursors`): a selection frozen once, 128 random bits per position, bound to its
 *   owner, tool, options and position, ten minutes from the last use, four per chat and 32 MiB in all;
 * - what a page consumes (`planReceipts`) and the page itself (`composePage`): the rows that fit, the
 *   receipts of those rows only, a text too long for any page in fragments that confirm only at the last.
 *
 * Nothing here reads or marks a report or a note: the receipts are what the caller commits, after
 * the last await, once the page is encoded (§2.8).
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  toolResult,
  toolResultBytes,
  type McpBounds,
} from "./mcp-authority";

/* ------------------------------------------------------------------ Bounds */

/** Most UTF-8 bytes of one Orchestra MCP result, its text encoded twice (`toolResultBytes`). */
export const PAGE_BYTES = 24_576;
/**
 * Most UTF-8 bytes of one Orchestra MCP result for Antigravity, whose ACP client truncates tool
 * output around ~9–10 KB: keeping pages within 9,216 bytes ensures compact pages and cursors
 * arrive whole without triggering client-side truncation.
 */
export const ANTIGRAVITY_PAGE_BYTES = 9_216;
/** Page byte budget for a caller's provider (tighter for Antigravity, `PAGE_BYTES` for all others). */
export function pageBudgetFor(provider?: string): number {
  return provider === "antigravity" ? ANTIGRAVITY_PAGE_BYTES : PAGE_BYTES;
}
/**
 * Serializes `page` as the first property of a plain object result so even if an external client
 * truncates the tail of an MCP payload, `page.next_cursor` and pagination state stay at the head.
 */
export function hoistPage<R>(result: R): R {
  if (!result || typeof result !== "object" || Array.isArray(result) || !Object.hasOwn(result, "page"))
    return result;
  const { page, ...rest } = result as Record<string, unknown>;
  return (page === undefined ? rest : { page, ...rest }) as R;
}
/** Kept apart for the JSON-RPC envelope around the result, on the wire: a frame stays within PAGE_BYTES + this. */
export const FRAME_RESERVE = 1_024;
/** Most UTF-8 bytes of one Orchestra failure. */
export const ERROR_BYTES = 2_048;
/** Most names a failure suggests. */
export const MAX_SUGGESTIONS = 5;
/** A list's page: 1–50 rows, 20 when not said. */
export const LIST_LIMIT = { min: 1, max: 50, default: 20 } as const;
/** Most characters of a cursor as the agent gives it back. */
export const CURSOR_MAX_CHARS = 256;
/** A cursor lives this long after its selection was last used. */
export const CURSOR_TTL_MS = 10 * 60_000;
/** Selections kept for one chat, the least recently used let go first. */
export const SNAPSHOTS_PER_CHAT = 4;
/** Memory all selections may take, as counted by `PageCursors`. */
export const SNAPSHOT_BYTES = 32 * 1024 * 1024;

/** UTF-8 bytes of what `result` is sent as: the measure every page and failure is fitted with. */
export const resultBytes = (result: unknown) => toolResultBytes(toolResult(result));

/* ------------------------------------------------------------------ Failures */

export type OrchestraErrorCode =
  | "cursor_mismatch"
  | "cursor_expired"
  | "scope_too_large"
  | "page_too_small"
  | "unknown_ref"
  | "invalid_input"
  | (string & {});

/**
 * A failure of an Orchestra tool said by its code, in a few words, with at most five suggestions:
 * never the prompt it was given, never the whole inventory.
 */
export class OrchestraToolError extends Error {
  readonly suggestions: readonly string[];
  constructor(
    readonly code: OrchestraErrorCode,
    message: string,
    suggestions: readonly string[] = [],
  ) {
    super(message);
    this.name = "OrchestraToolError";
    this.suggestions = suggestions.slice(0, MAX_SUGGESTIONS);
  }
}
const oneLine = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  const points = Array.from(line);
  return points.length > max ? `${points.slice(0, max - 1).join("")}…` : line;
};
/**
 * What an Orchestra failure says (`McpBounds.failure`). A domain failure: its code, its words, up to
 * five suggestions of 120 characters. A validation failure: its first issues, by path, never a value given.
 */
export function orchestraFailure(error: unknown, _tool?: string): string {
  if (error instanceof OrchestraToolError) {
    const tries = error.suggestions.map((s) => oneLine(s, 120)).filter(Boolean);
    return `${error.code}: ${error.message}${tries.length ? `\nTry: ${tries.join(" · ")}` : ""}`;
  }
  if (error instanceof z.ZodError) {
    const issues = error.issues.slice(0, MAX_SUGGESTIONS).map((issue) => {
      const path = issue.path.length ? issue.path.map(String).join(".") : "(arguments)";
      return `${oneLine(path, 80)}: ${oneLine(issue.message, 160)}`;
    });
    const more = error.issues.length - issues.length;
    return `invalid_input: ${issues.join("; ")}${more > 0 ? ` (and ${more} more)` : ""}`;
  }
  return error instanceof Error ? error.message : String(error);
}
/** A result past the bound once done (a stop of all, a long plan): a receipt that sends to the list, never a retry. */
export function orchestraOversize(_result: unknown, tool: string, bytes: number, limit = PAGE_BYTES) {
  return {
    done: true,
    result_too_large: { bytes, limit },
    next: `${tool} was carried out. Its result is too long to return whole: do not call it again for this; read where things stand with orchestra_list (with of, a limit and its cursor).`,
  };
}
/** The bounds of the Orchestra server: `serveMcpAuthority({ …, bounds: ORCHESTRA_BOUNDS })`. */
export const ORCHESTRA_BOUNDS: McpBounds = {
  resultBytes: PAGE_BYTES,
  errorBytes: ERROR_BYTES,
  failure: orchestraFailure,
  oversize: orchestraOversize,
};

/**
 * A name nobody has: up to five of the names there are, the closest first, so the agent can
 * correct it without the inventory (the old failure listed every chat).
 */
export function unknownRef(ref: string, known: Iterable<string>, what = "chat, score or task") {
  const wanted = ref.toLowerCase();
  const scored: Array<{ name: string; score: number; at: number }> = [];
  let at = 0;
  for (const name of known) {
    const lower = name.toLowerCase();
    const score =
      lower === wanted
        ? 0
        : lower.startsWith(wanted) || wanted.startsWith(lower)
          ? 1
          : lower.includes(wanted) || wanted.includes(lower)
            ? 2
            : 3 + distance(lower, wanted);
    scored.push({ name, score, at: at++ });
  }
  scored.sort((a, b) => a.score - b.score || a.at - b.at);
  return new OrchestraToolError(
    "unknown_ref",
    `No ${what} is named "${oneLine(ref, 80)}" among yours.`,
    scored.slice(0, MAX_SUGGESTIONS).map((s) => s.name),
  );
}
/** Edit distance on at most 64 characters of each, enough to rank. */
function distance(a: string, b: string) {
  const x = a.slice(0, 64);
  const y = b.slice(0, 64);
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++)
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    row = next;
  }
  return row[y.length]!;
}

/* ------------------------------------------------------------- List input */

export type ListView = "compact" | "full";
export type ListState = "active" | "unread" | "failed" | "all";
/** A list's options once normalized: what a cursor is bound to. */
export interface ListOptions {
  /** The refs named, trimmed, each once, sorted: resolved to ids by the caller. */
  of?: readonly string[];
  answers: boolean;
  tail: boolean;
  state: ListState;
  /** With a state other than all and unread: both hold. */
  unread: boolean;
  limit: number;
  view: ListView;
}
export type ListOption = keyof ListOptions;
export interface ListRequest {
  options: ListOptions;
  /** The options the agent gave, apart from those left to their defaults. */
  explicit: ReadonlySet<ListOption>;
  cursor?: string;
  /** Answers or tails asked: shown in any view (an explicit view rules the metadata, never these). */
  detail: boolean;
}
const STATES = new Set<ListState>(["active", "unread", "failed", "all"]);
const VIEWS = new Set<ListView>(["compact", "full"]);
const bad = (message: string) => new OrchestraToolError("invalid_input", message);
/**
 * A list's arguments as the agent gave them (`McpCall.raw`), before any default: `listVersion` 2
 * (new sessions) lists compact unless of, answers or tail ask for detail; 1 (older tokens and
 * harnesses) lists full as before.
 */
export function normalizeListInput(raw: unknown, profile: { listVersion: 1 | 2 } = { listVersion: 2 }): ListRequest {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const explicit = new Set<ListOption>();
  const given = (key: string) => Object.hasOwn(input, key) && input[key] !== undefined;
  let of: string[] | undefined;
  if (given("of")) {
    if (!Array.isArray(input.of) || input.of.some((ref) => typeof ref !== "string"))
      throw bad("of: a list of names (keys, ids, score or score:task).");
    of = [...new Set((input.of as string[]).map((ref) => ref.trim()).filter(Boolean))].sort();
    if (!of.length) of = undefined;
    else explicit.add("of");
  }
  const flag = (key: "answers" | "tail" | "unread") => {
    if (!given(key)) return false;
    if (typeof input[key] !== "boolean") throw bad(`${key}: true or false.`);
    explicit.add(key);
    return input[key] as boolean;
  };
  const answers = flag("answers");
  const tail = flag("tail");
  let unread = flag("unread");
  let state: ListState = "all";
  if (given("state")) {
    if (!STATES.has(input.state as ListState)) throw bad('state: "active", "unread", "failed" or "all".');
    state = input.state as ListState;
    explicit.add("state");
  }
  // unread:true alone is state unread; with another state, both hold; false filters nothing.
  if (unread && (state === "all" || state === "unread")) {
    state = "unread";
    unread = false;
  }
  let limit: number = LIST_LIMIT.default;
  if (given("limit")) {
    const n = input.limit;
    if (typeof n !== "number" || !Number.isInteger(n) || n < LIST_LIMIT.min || n > LIST_LIMIT.max)
      throw bad(`limit: a whole number from ${LIST_LIMIT.min} to ${LIST_LIMIT.max}.`);
    limit = n;
    explicit.add("limit");
  }
  const detail = answers || tail;
  let view: ListView = profile.listVersion === 1 || detail || !!of ? "full" : "compact";
  if (given("view")) {
    if (!VIEWS.has(input.view as ListView)) throw bad('view: "compact" or "full".');
    view = input.view as ListView;
    explicit.add("view");
  }
  let cursor: string | undefined;
  if (given("cursor")) {
    if (typeof input.cursor !== "string" || !input.cursor.length || input.cursor.length > CURSOR_MAX_CHARS)
      throw bad(`cursor: the next_cursor of a page, as it was given (1–${CURSOR_MAX_CHARS} characters).`);
    cursor = input.cursor;
  }
  return {
    options: { ...(of ? { of } : {}), answers, tail, state, unread, limit, view },
    explicit,
    ...(cursor ? { cursor } : {}),
    detail,
  };
}
/** The options a list's cursor is bound to, as one string. */
export const listKey = (options: ListOptions) =>
  JSON.stringify([options.of ?? [], options.answers, options.tail, options.state, options.unread, options.limit, options.view]);
/** The options given again with a cursor that differ from those it was made with. */
export function listConflicts(request: ListRequest, stored: ListOptions): ListOption[] {
  const out: ListOption[] = [];
  for (const key of request.explicit) {
    const mine = request.options[key];
    const theirs = stored[key];
    if (JSON.stringify(mine ?? null) !== JSON.stringify(theirs ?? null)) out.push(key);
  }
  return out;
}

/* ---------------------------------------------------------------- Cursors */

/** Where a page starts: a unit of the selection, and inside its text when it travels in fragments. */
export interface PagePosition {
  index: number;
  /** Code point of the unit's text the next fragment starts at. */
  offset?: number;
  /** The number of that fragment, from 1. */
  part?: number;
  /** The version of the text the fragments are of: another version starts nothing consumable. */
  version?: string;
}
/** One unit of a frozen selection: an id and a light version, never a prompt or a body. */
export interface SnapshotUnit {
  id: string;
  version?: string;
}
export interface CursorBinding<O> {
  /** Who listed: the chat the token belongs to. */
  owner: string;
  tool: string;
  /** The options normalized (`ListOptions`, a catalog's query), kept to resume with. */
  options: O;
  /** The same options as one string (`listKey`). */
  key: string;
}
export interface FrozenSelection<O> {
  readonly id: string;
  readonly binding: Readonly<CursorBinding<O>>;
  readonly units: readonly SnapshotUnit[];
  /** When the selection was frozen. */
  readonly at: number;
}
/** A selection held while a page is composed: never let go before `release`. */
export interface CursorLease<O> {
  readonly selection: FrozenSelection<O>;
  readonly position: PagePosition;
  /** A token for the page that follows (128 random bits); none is kept for a selection never marked. */
  mint(position: PagePosition): string;
  release(): void;
}
interface Held<O> extends FrozenSelection<O> {
  used: number;
  bytes: number;
  pins: number;
  kept: boolean;
  tokens: Map<string, PagePosition>;
}
const TOKEN_PREFIX = "oc1_";
/** Characters of every token: a placeholder of this length weighs what the token will. */
export const CURSOR_TOKEN_LENGTH = TOKEN_PREFIX.length + 32;
const randomToken = () => TOKEN_PREFIX + randomBytes(16).toString("hex");
/** What a selection is counted to weigh: its ids and versions, its tokens, the binding. */
const unitBytes = (unit: SnapshotUnit) => 2 * (unit.id.length + (unit.version?.length ?? 0)) + 48;
const TOKEN_BYTES = 2 * CURSOR_TOKEN_LENGTH + 96;

/**
 * The cursors of the lists of one core, in memory: a restart forgets them (`cursor_expired`, list
 * again with the same options). Never trusts an index from the agent, only its own tokens.
 */
export class PageCursors<O = unknown> {
  private readonly held = new Map<string, Held<O>>();
  private readonly byToken = new Map<string, string>();
  private bytes = 0;
  private serial = 0;
  private readonly ttl: number;
  private readonly perOwner: number;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly token: () => string;
  constructor(options: { ttlMs?: number; perOwner?: number; maxBytes?: number; now?: () => number; token?: () => string } = {}) {
    this.ttl = options.ttlMs ?? CURSOR_TTL_MS;
    this.perOwner = options.perOwner ?? SNAPSHOTS_PER_CHAT;
    this.maxBytes = options.maxBytes ?? SNAPSHOT_BYTES;
    this.now = options.now ?? Date.now;
    this.token = options.token ?? randomToken;
  }

  /**
   * Freezes a selection for a first page. Past the memory all selections may take, refused with
   * `scope_too_large` before any token: narrower filters list it.
   */
  freeze(binding: CursorBinding<O>, units: readonly SnapshotUnit[], suggest: readonly string[] = []): CursorLease<O> {
    this.sweep();
    const copy = units.map((u) => (u.version === undefined ? { id: u.id } : { id: u.id, version: u.version }));
    const bytes = copy.reduce((sum, u) => sum + unitBytes(u), 256 + 2 * binding.key.length);
    if (bytes > this.maxBytes)
      throw new OrchestraToolError(
        "scope_too_large",
        `This selection holds ${copy.length} rows, more than a list can page through. Narrow it.`,
        suggest.length ? suggest : ['state: "active"', 'state: "unread"', "of: the keys or scores you need"],
      );
    const now = this.now();
    const held: Held<O> = {
      id: `s${++this.serial}`,
      binding: { ...binding },
      units: copy,
      at: now,
      used: now,
      bytes,
      pins: 1,
      kept: false,
      tokens: new Map(),
    };
    this.held.set(held.id, held);
    return this.lease(held, { index: 0 });
  }

  /**
   * The selection and position a token stands for. Another chat's or tool's token, or options
   * given again that differ, are `cursor_mismatch`; one past its time, let go or from before a
   * restart is `cursor_expired`.
   */
  resume(token: string, ask: { owner: string; tool: string; conflicts?: (stored: O) => readonly string[] }): CursorLease<O> {
    this.sweep();
    const id = this.byToken.get(token);
    const held = id ? this.held.get(id) : undefined;
    const position = held?.tokens.get(token);
    if (!held || !position)
      throw new OrchestraToolError(
        "cursor_expired",
        "This cursor is no longer kept (ten minutes unused, or Cadrega restarted). List again with the same options, without cursor.",
      );
    if (held.binding.owner !== ask.owner || held.binding.tool !== ask.tool)
      throw new OrchestraToolError("cursor_mismatch", "This cursor belongs to another list. Use the next_cursor of your own last page.");
    const conflicts = ask.conflicts?.(held.binding.options) ?? [];
    if (conflicts.length)
      throw new OrchestraToolError(
        "cursor_mismatch",
        `A cursor goes on with the options it was made with; these differ: ${conflicts.slice(0, MAX_SUGGESTIONS).join(", ")}. Give only the cursor, or list again without it.`,
      );
    held.used = this.now();
    held.pins++;
    return this.lease(held, { ...position });
  }

  /** A chat's selections end with it (its session or the chat closed). */
  drop(owner: string) {
    for (const held of [...this.held.values()]) if (held.binding.owner === owner && !held.pins) this.forget(held);
  }
  diagnostics() {
    this.sweep();
    return { selections: this.held.size, tokens: this.byToken.size, bytes: this.bytes };
  }

  private lease(held: Held<O>, position: PagePosition): CursorLease<O> {
    let released = false;
    return {
      selection: held,
      position,
      mint: (next) => {
        if (released) throw new Error("A page's cursor is minted before its selection is released");
        const token = this.token();
        held.tokens.set(token, { ...next });
        this.byToken.set(token, held.id);
        held.bytes += TOKEN_BYTES;
        if (held.kept) this.bytes += TOKEN_BYTES;
        else {
          held.kept = true;
          this.bytes += held.bytes;
        }
        return token;
      },
      release: () => {
        if (released) return;
        released = true;
        held.pins--;
        held.used = this.now();
        // A selection no page goes on from is not kept.
        if (!held.kept) {
          if (!held.pins) this.held.delete(held.id);
          return;
        }
        this.trim(held.binding.owner);
      },
    };
  }
  /** The least recently used selections go, of this chat past four, of all past the memory; never one held. */
  private trim(owner: string) {
    const kept = (filter: (h: Held<O>) => boolean) =>
      [...this.held.values()].filter((h) => h.kept && filter(h)).sort((a, b) => a.used - b.used);
    const mine = kept((h) => h.binding.owner === owner);
    for (const held of mine) {
      if (mine.filter((h) => this.held.has(h.id)).length <= this.perOwner) break;
      if (!held.pins) this.forget(held);
    }
    for (const held of kept(() => true)) {
      if (this.bytes <= this.maxBytes) break;
      if (!held.pins) this.forget(held);
    }
  }
  private sweep() {
    const now = this.now();
    for (const held of [...this.held.values()]) if (!held.pins && now - held.used > this.ttl) this.forget(held);
  }
  private forget(held: Held<O>) {
    this.held.delete(held.id);
    for (const token of held.tokens.keys()) this.byToken.delete(token);
    if (held.kept) this.bytes -= held.bytes;
  }
}

/* --------------------------------------------------------------- Receipts */

/** What a page consumes once committed: the reports and notes its rows returned whole. */
export interface Receipts {
  reports: Array<[chatId: string, reportKey: string]>;
  notes: Array<[chatId: string, noteId: string]>;
}
export const noReceipts = (): Receipts => ({ reports: [], notes: [] });
/** What one row would consume, by the rules of §2.7: the row's facts, as the caller read them. */
export interface ReceiptFacts {
  chatId: string;
  /** A chat the caller started itself: a grandchild's notes and answers are its own starter's. */
  direct: boolean;
  /** At work, or with something on its way (`flying`, `flyingNotes`): nothing of it is read now. */
  busy?: boolean;
  flying?: boolean;
  /** A job of another Computer: its delivery is Connect's, never a list's. */
  job?: boolean;
  /** Left out by a filter, or shown only as context: nothing to consume. */
  excluded?: boolean;
  view: ListView;
  /** A list of an older client (listVersion 1): notes are shown whole, as before. */
  legacy?: boolean;
  /** The list asked for answers. */
  answers: boolean;
  /** The answer the row returns for this report, when it does. */
  answer?: { reportKey: string; rendered: boolean; unavailable?: boolean };
  /** The notes the row shows, and whether whole. */
  notes?: ReadonlyArray<{ id: string; whole: boolean }>;
}
/**
 * The receipts of one row. Compact counts consume no note; a tail alone consumes no report; an
 * answer storage could not read (`unavailable`) consumes nothing; grandchildren, busy, flying,
 * excluded rows and jobs never.
 */
export function planReceipts(facts: ReceiptFacts): Receipts {
  const out = noReceipts();
  if (!facts.direct || facts.busy || facts.flying || facts.job || facts.excluded) return out;
  const a = facts.answer;
  if (facts.answers && a?.rendered && !a.unavailable && a.reportKey) out.reports.push([facts.chatId, a.reportKey]);
  if (facts.view === "full" || facts.legacy)
    for (const note of facts.notes ?? []) if (note.whole) out.notes.push([facts.chatId, note.id]);
  return out;
}
const addReceipts = (into: Receipts, more?: Partial<Receipts>) => {
  for (const r of more?.reports ?? []) into.reports.push([r[0], r[1]]);
  for (const n of more?.notes ?? []) into.notes.push([n[0], n[1]]);
};

/* ------------------------------------------------------------------ Pages */

export type Row = Record<string, unknown>;
/** One unit of the selection, loaded for the page: its row, and what returning it whole consumes. */
export interface PageUnit {
  id: string;
  row: Row;
  /** The row without optional metadata: tried when the row alone does not fit an empty page. */
  minimal?: Row;
  receipts?: Partial<Receipts>;
  /**
   * The one long text of the row that may travel in fragments when even the minimal row does
   * not fit a page alone: its field, its value as shown, the version a cursor is bound to.
   */
  text?: { field: string; value: string; version: string };
  /** The unit changed since the selection was frozen: a marker row, nothing to consume. */
  changed?: boolean;
}
/** How a page tells where it is (`ResultPage.page`). */
export interface PageInfo {
  matched: number;
  returned: number;
  remaining: number;
  next_cursor?: string;
  snapshot_at: number;
  changed?: number;
}
/** Where a fragment sits in its text, in code points. */
export interface FragmentInfo {
  part: number;
  offset: number;
  next_offset?: number;
  total: number;
}
export interface ComposeOptions<R> {
  /** The frozen selection, in order. */
  units: readonly SnapshotUnit[];
  start?: PagePosition;
  limit: number;
  /** Bytes of the result (PAGE_BYTES, or a lower bound an adapter is known to have). */
  budget?: number;
  /** A unit read for this page: undefined when it is gone or no longer the caller's (counted as changed). */
  load(unit: SnapshotUnit, signal?: AbortSignal): Promise<PageUnit | undefined>;
  /** The whole result around the rows: measured at every row with its page info. */
  shape(rows: Row[], page: PageInfo): R;
  /** The token of the page that follows; asked once, when one follows. */
  mint?(next: PagePosition): string;
  snapshotAt: number;
  signal?: AbortSignal;
  /** Reads in flight at once (at most two, §2.6). */
  concurrency?: number;
}
export interface ComposedPage<R> {
  result: R;
  /** Of the units returned whole on this page, or whose last fragment it returns: nothing else. */
  receipts: Receipts;
  page: PageInfo;
  next?: PagePosition;
  bytes: number;
  /** The units this page returned whole or ended. */
  completed: string[];
}

const PLACEHOLDER = "x".repeat(CURSOR_TOKEN_LENGTH);
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
const aborted = (signal?: AbortSignal) => {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("The list was interrupted");
};
/** A changed unit, as a page shows it: its id, and that it changed. */
const changedRow = (id: string): Row => ({ id, changed: true });

/**
 * One page: rows in order while the encoded result stays within the budget, measured with its
 * final page info at every row; a row that does not fit a page already holding rows waits for
 * the next. Alone on a page, a row is tried without its optional metadata, then its long text
 * in fragments of whole graphemes (at least one code point a page). Receipts only for what the
 * page returned, a fragmented text's at its last fragment only.
 */
export async function composePage<R>(options: ComposeOptions<R>): Promise<ComposedPage<R>> {
  const budget = Math.min(options.budget ?? PAGE_BYTES, PAGE_BYTES);
  const limit = Math.max(1, Math.floor(options.limit));
  const units = options.units;
  const start = options.start ?? { index: 0 };
  const width = Math.max(1, Math.min(2, options.concurrency ?? 2));
  // Reads ahead: the unit to place and the one after, never more.
  const loads = new Map<number, Promise<PageUnit | undefined>>();
  const loadAt = (i: number) => {
    if (i >= units.length || loads.has(i)) return;
    const unit = units[i]!;
    loads.set(i, options.load(unit, options.signal).catch(() => undefined));
  };
  const take = async (i: number, lastAllowed: number) => {
    for (let k = i; k < Math.min(i + width, lastAllowed + 1); k++) loadAt(k);
    const got = await loads.get(i)!;
    loads.delete(i);
    return got;
  };

  /** A row placed: where it started, where the next starts, and whether it was a change marker. */
  type Placed = { row: Row; receipts: Receipts; completed?: string; at: PagePosition; after: PagePosition; marker?: boolean };
  const placed: Placed[] = [];
  let changed = 0;
  /** Units found gone, by index: counted once, even when the row before them moves to the next page. */
  const gone: number[] = [];
  let index = start.index;
  let next: PagePosition | undefined;
  const info = (rows: number, nextAt: PagePosition | undefined, cursor: string | undefined): PageInfo => {
    const remaining = nextAt ? Math.max(0, units.length - nextAt.index) : 0;
    return {
      matched: units.length,
      returned: rows,
      remaining,
      ...(cursor ? { next_cursor: cursor } : {}),
      snapshot_at: options.snapshotAt,
      ...(changed ? { changed } : {}),
    };
  };
  // Measured as the page will be sent, a placeholder of the token's length standing for it.
  const weigh = (rows: Row[], nextAt: PagePosition | undefined) =>
    resultBytes(hoistPage(options.shape(rows, info(rows.length, nextAt, nextAt ? PLACEHOLDER : undefined))));
  const fits = (rows: Row[], nextAt: PagePosition | undefined) => weigh(rows, nextAt) <= budget;
  const rowsOf = () => placed.map((p) => p.row);

  // The page's rows: whole units first, a fragment only alone.
  while (placed.length < limit && index < units.length) {
    aborted(options.signal);
    const unit = await take(index, index + (limit - placed.length) - 1);
    aborted(options.signal);
    const resumed = index === start.index && start.offset !== undefined && start.offset > 0;
    const at: PagePosition = resumed ? { ...start } : { index };
    const after: PagePosition = { index: index + 1 };
    if (!unit) {
      changed++;
      gone.push(index);
      index++;
      continue;
    }
    // A text whose fragments were going on changed meanwhile: a marker, nothing consumed.
    const brokenFragments = resumed && unit.text?.version !== start.version;
    if (unit.changed || brokenFragments) {
      changed++;
      const marker = changedRow(unit.id);
      if (!fits([...rowsOf(), marker], after) && placed.length) {
        changed--;
        break;
      }
      placed.push({ row: marker, receipts: noReceipts(), at, after, marker: true });
      index++;
      continue;
    }
    if (!resumed) {
      const own = noReceipts();
      addReceipts(own, unit.receipts);
      if (fits([...rowsOf(), unit.row], after)) {
        placed.push({ row: unit.row, receipts: own, completed: unit.id, at, after });
        index++;
        continue;
      }
      // A row that does not fit a page with rows already waits for the next page.
      if (placed.length) break;
      if (unit.minimal && fits([unit.minimal], after)) {
        placed.push({ row: unit.minimal, receipts: own, completed: unit.id, at, after });
        index++;
        continue;
      }
    }
    if (!unit.text)
      throw new OrchestraToolError(
        "page_too_small",
        `One row (${unit.id}) does not fit a page even alone. List it apart with of, or with a lower limit.`,
      );
    // Fragments: as much of the text from where the last fragment ended as fits, alone on the page.
    const piece = fragment(unit, resumed ? start : { index, offset: 0, part: 1, version: unit.text.version }, (row, nextAt) =>
      fits([row], nextAt),
    );
    if (!piece)
      throw new OrchestraToolError(
        "page_too_small",
        `Not even one character of ${unit.id}'s text fits a page with its row. List it with view "compact".`,
      );
    const own = noReceipts();
    if (piece.last) addReceipts(own, unit.receipts);
    placed.push({ row: piece.row, receipts: own, ...(piece.last ? { completed: unit.id } : {}), at, after: piece.after });
    index = piece.after.index;
    if (!piece.last) {
      next = piece.after;
      break;
    }
  }
  if (!next && index < units.length) next = { index };

  // The final measure, with the page info as sent: a row that no longer fits goes to the next page.
  while (placed.length > 1 && !fits(rowsOf(), next)) {
    const dropped = placed.pop()!;
    if (dropped.marker) changed--;
    // Units gone past it are seen again from the next page: counted there.
    while (gone.length && gone.at(-1)! >= dropped.at.index) {
      gone.pop();
      changed--;
    }
    next = dropped.at;
  }
  const cursor = next && options.mint ? options.mint(next) : undefined;
  const rows = rowsOf();
  const page = info(rows.length, next, cursor ?? (next ? PLACEHOLDER : undefined));
  if (!cursor && next) delete page.next_cursor;
  const result = hoistPage(options.shape(rows, page));
  const bytes = resultBytes(result);
  if (bytes > budget)
    throw new OrchestraToolError("page_too_small", "A page could not be made within the bound of one result. List with a lower limit.");
  const receipts = noReceipts();
  for (const p of placed) addReceipts(receipts, p.receipts);
  return {
    result,
    receipts,
    page,
    ...(next ? { next } : {}),
    bytes,
    completed: placed.flatMap((p) => (p.completed ? [p.completed] : [])),
  };
}

/**
 * The longest fragment of the unit's text from `at` that fits, ended on a grapheme boundary
 * (one code point at least, so every page moves on).
 */
function fragment(
  unit: PageUnit,
  at: PagePosition,
  fits: (row: Row, next: PagePosition | undefined) => boolean,
): { row: Row; after: PagePosition; last: boolean } | undefined {
  const text = unit.text!;
  const points = Array.from(text.value);
  const total = points.length;
  const from = Math.min(at.offset ?? 0, total);
  const part = at.part ?? 1;
  const base = unit.minimal ?? unit.row;
  // Grapheme ends after `from`, in code points.
  const rest = points.slice(from).join("");
  const ends: number[] = [];
  let count = 0;
  for (const { segment } of graphemes.segment(rest)) {
    count += Array.from(segment).length;
    ends.push(from + count);
  }
  const build = (end: number) => {
    const last = end >= total;
    const info: FragmentInfo = { part, offset: from, ...(last ? {} : { next_offset: end }), total };
    const row: Row = { ...base, [text.field]: points.slice(from, end).join(""), fragment: info };
    const after: PagePosition = last
      ? { index: at.index + 1 }
      : { index: at.index, offset: end, part: part + 1, version: text.version };
    return { row, after, last };
  };
  const ok = (end: number) => {
    const b = build(end);
    return fits(b.row, b.last ? undefined : b.after);
  };
  // The furthest grapheme end that fits.
  let low = -1;
  let high = ends.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high + 1) / 2);
    if (ok(ends[mid]!)) low = mid;
    else high = mid - 1;
  }
  if (low >= 0) return build(ends[low]!);
  // A first grapheme too long for a page: one code point at a time inside it.
  let lo = from;
  let hi = Math.min(ends[0] ?? total, total) - 1;
  if (hi <= from) return ok(from + 1) ? build(from + 1) : undefined;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi + 1) / 2);
    if (ok(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo > from ? build(lo) : ok(from + 1) ? build(from + 1) : undefined;
}

/* -------------------------------------------------------- The full view */

/**
 * Rows of a page nested as the full view shows them: under their parent when it is on the page;
 * under minimal ancestors (`context_only`, no payload, no receipt) when it is not, as far as
 * `chain` names them; else at the top with their `parent_id`.
 */
export function nestRows(
  rows: readonly Row[],
  options: {
    root: string;
    idOf?: (row: Row) => string;
    parentOf: (row: Row) => string | undefined;
    /** The ancestors of a chat from below the root down to its parent: id and key. */
    chain?: (id: string) => ReadonlyArray<{ id: string; key: string }> | undefined;
    field?: string;
  },
): Row[] {
  const field = options.field ?? "chats";
  const idOf = options.idOf ?? ((row: Row) => String(row.id));
  const top: Row[] = [];
  const nodes = new Map<string, Row>();
  const childrenOf = (node: Row) => {
    if (!Array.isArray(node[field])) node[field] = [];
    return node[field] as Row[];
  };
  for (const row of rows) {
    const node: Row = { ...row };
    const parent = options.parentOf(row);
    nodes.set(idOf(row), node);
    if (!parent || parent === options.root) {
      top.push(node);
      continue;
    }
    const onPage = nodes.get(parent);
    if (onPage) {
      childrenOf(onPage).push(node);
      continue;
    }
    const chain = options.chain?.(parent);
    if (!chain?.length || chain.at(-1)!.id !== parent) {
      top.push({ ...node, parent_id: parent });
      continue;
    }
    let holder: Row[] = top;
    for (const link of chain) {
      let ctx = nodes.get(link.id);
      if (!ctx) {
        ctx = { id: link.id, key: link.key, context_only: true };
        nodes.set(link.id, ctx);
        holder.push(ctx);
      }
      holder = childrenOf(ctx);
    }
    holder.push(node);
  }
  return top;
}

/* ------------------------------------------------------------ Serialized */

/**
 * One commit at a time per owner (§2.8): a page's reservation, its last checks and its receipts,
 * never two of the same chat interleaved.
 */
export class OwnerQueue {
  private readonly tails = new Map<string, Promise<unknown>>();
  run<T>(owner: string, work: () => Promise<T> | T): Promise<T> {
    const before = this.tails.get(owner) ?? Promise.resolve();
    const mine = before.then(work, work);
    const tail = mine.catch(() => undefined);
    this.tails.set(owner, tail);
    void tail.then(() => {
      if (this.tails.get(owner) === tail) this.tails.delete(owner);
    });
    return mine;
  }
  get size() {
    return this.tails.size;
  }
}
