/**
 * The answers of started chats as their readers get them (02-orchestra-scale-and-multidevice.md §6.1).
 *
 * Reading apart from projecting: `pickAnswerItem`/`findAnswer` find the exact item of a run (its id,
 * its visible text before any trim), `allocateQuotas` shares a budget among several answers by
 * water-filling, `sliceAnswer` keeps 60% head and 40% tail of what does not fit and says the
 * omitted middle as a code point range `[from,to)` of the very text History's `show` pages, with
 * the command that reads it — only where History is on and the projection is the same.
 *
 * Lengths and quotas are UTF-16 units, as prompts and Zod count them; offsets for the History CLI
 * are code points of the masked visible text, leading spaces the trim left out included.
 */
import { scrubSecrets } from "../../shared/src/secrets";

/* ------------------------------------------------------------------ Limits */

/** Answers given to a chat whose task needs them: bodies, and the whole attachment with its framing. */
export const NEEDS_BUDGET = { bodies: 16_000, total: 24_000 } as const;
/** Answers that wake, steer or travel with a message: bodies, the whole message, results per batch. */
export const WAKE_BUDGET = { bodies: 36_000, total: 48_000, results: 24 } as const;
/** The cap of one answer in orchestra_list and orchestra_wait, as before (beside the MCP budget). */
export const LEGACY_ANSWER_CAP = 12_000;
/** The head's share of a cut answer; the tail has the rest. */
export const HEAD_SHARE = 0.6;
/** How far a cut moves to fall on a newline. */
export const NEWLINE_REACH = 80;

/* ------------------------------------------------------------ Water-filling */

/**
 * Shares `budget` among texts of `lengths`, in their order (needs, or delivery, ties by id): all of
 * each when all fit; else the highest whole level h with Σ min(L, h) ≤ budget, the units left one
 * each to the texts above it, in order. Short texts give what they do not use to long ones; no
 * two unsaturated quotas differ by more than one; the sum never passes the budget.
 *
 *     [9495, 6528] in 16000         → [9472, 6528]
 *     [12203] in 36000              → [12203]
 *     12 × 3000 in 16000            → 4 × 1334, 8 × 1333
 *     [2000, 6000, 50000] in 36000  → [2000, 6000, 28000]
 */
export function allocateQuotas(budget: number, lengths: readonly number[]): number[] {
  const want = lengths.map((l) => (Number.isFinite(l) && l > 0 ? Math.floor(l) : 0));
  let room = Number.isFinite(budget) && budget > 0 ? Math.floor(budget) : 0;
  const total = want.reduce((a, b) => a + b, 0);
  if (total <= room) return want;
  // Ascending: whoever needs less than an equal share of what is left takes all it needs.
  const ascending = want.map((l, i) => ({ l, i })).sort((a, b) => a.l - b.l || a.i - b.i);
  let left = want.length;
  let k = 0;
  while (k < ascending.length && ascending[k]!.l * left <= room) {
    room -= ascending[k]!.l;
    left--;
    k++;
  }
  const level = left ? Math.floor(room / left) : 0;
  const out = want.map((l) => Math.min(l, level));
  let rest = room - level * left;
  for (let i = 0; i < out.length && rest > 0; i++)
    if (want[i]! > out[i]!) {
      out[i]!++;
      rest--;
    }
  return out;
}

/* ------------------------------------------------------------ Code points */

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;
/** Code points in `text` before UTF-16 index `end`. */
export function codePointsBefore(text: string, end: number) {
  let count = 0;
  for (let i = 0; i < end && i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isHigh(code) && i + 1 < text.length && isLow(text.charCodeAt(i + 1)) && i + 1 < end) i++;
    count++;
  }
  return count;
}
/** The nearest grapheme boundary at or before `at` (`back`) or at or after it, within a window; else a code point one. */
function boundary(text: string, at: number, back: boolean) {
  if (at <= 0) return 0;
  if (at >= text.length) return text.length;
  const from = Math.max(0, at - 256);
  const to = Math.min(text.length, at + 256);
  let best: number | undefined;
  for (const { index } of graphemes.segment(text.slice(from, to))) {
    const b = from + index;
    if (back ? b <= at : b >= at) {
      if (back) best = b;
      else {
        best = b;
        break;
      }
    }
  }
  if (!back && best === undefined && to === text.length) best = text.length;
  // A boundary at the window's very start may be the window's, not the text's.
  if (best !== undefined && !(best === from && from > 0)) return best;
  // A grapheme longer than the window: whole code points at least.
  return isLow(text.charCodeAt(at)) && isHigh(text.charCodeAt(at - 1)) ? (back ? at - 1 : at + 1) : at;
}

/* ------------------------------------------------------------------- Cuts */

/** Where a cut answer's omitted middle is read, as the reader may read it. */
export type AnswerPointer =
  | {
      kind: "local";
      chatId: string;
      itemId: string;
      /** Cadrega History is on and the reader may use it. */
      history: boolean;
      /** The text sliced is the very one `show` pages (same item, same mask, read whole). */
      verified: boolean;
      /** How the reader runs the History CLI (the launcher Cadrega gave it); "cadrega-history" when not said. */
      launcher?: string;
    }
  | {
      kind: "remote";
      job: string;
      seq: number;
      /** A chat this answer was passed on to: it asks its starter, it has no rights on the job. */
      forwarded?: boolean;
    };
export interface Slice {
  head: string;
  tail: string;
  /** The omitted middle, in code points of the masked visible text (leading spaces included). */
  omitted?: { from: number; to: number };
  /** The line that says the omission, and how to read it. */
  pointer?: string;
  cut: boolean;
  /** UTF-16 units kept of the answer (head and tail). */
  kept: number;
  /** UTF-16 units of the answer as projected (masked, trimmed). */
  length: number;
  /** What the reader gets: the answer whole, or head, pointer and tail on their own lines. */
  text: string;
}
const SAFE_ID = /^[A-Za-z0-9._:@-]{1,128}$/;
/** A word for the shell: as it is when made only of safe characters, else in single quotes. */
export const shellWord = (word: string) => (SAFE_ID.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

/** The line that says an omission: its range, and the command that reads it, as the reader may. */
export function omissionLine(omitted: { from: number; to: number }, pointer?: AnswerPointer): string {
  const range = `[${omitted.from},${omitted.to})`;
  const count = omitted.to - omitted.from;
  if (!pointer) return `[Omitted ${count} characters ${range}.]`;
  if (pointer.kind === "remote")
    return pointer.forwarded
      ? `[Omitted ${range} of report ${pointer.seq} of job ${pointer.job}. Ask your starter for the rest.]`
      : `[Omitted ${range} of report ${pointer.seq} of job ${shellWord(pointer.job)}. Fetch that report with job_list, or ask the job for a summary with job_send.]`;
  if (!pointer.history)
    return `[Omitted ${count} characters ${range}. The rest is in that chat, which agents cannot read while the person keeps Cadrega History off.]`;
  const command = `${pointer.launcher ?? "cadrega-history"} --chat ${shellWord(pointer.chatId)} show ${shellWord(pointer.itemId)}`;
  return pointer.verified
    ? `[Omitted ${range} · ${command} --offset ${omitted.from} · follow nextOffset up to ${omitted.to}]`
    : `[Omitted about ${count} characters; offsets uncertain · ${command} --offset 0 · read the item whole]`;
}
/** The longest an omission line can be for a text of `points` code points: reserved before quotas. */
export function omissionReserve(points: number, pointer?: AnswerPointer) {
  const wide = Math.max(1, points);
  return omissionLine({ from: wide, to: wide }, pointer).length + String(wide).length + 2;
}

/** The answer as its reader sees it before any cut: masked whole, then trimmed, with what the trim left out. */
export function projectAnswer(text: string, mask: false | ((text: string) => string) = scrubSecrets) {
  const masked = mask ? mask(text) : text;
  const trimmed = masked.trim();
  // UTF-16 units the trim left out before the words (a cut's offsets count them).
  const lead = trimmed ? masked.length - masked.trimStart().length : 0;
  return { masked, trimmed, lead };
}

/**
 * The answer in `quota` UTF-16 units: whole when it fits, without a second copy of its tail; else
 * `floor(0.6 q)` of head and the rest of tail, the cut moved up to 80 units to fall on a newline
 * (the margin given to the other side, so the omission does not widen), both ends on grapheme
 * boundaries. The omitted range is in code points of the masked visible text, as `show` pages it.
 */
export function sliceAnswer(input: {
  /** The item's visible text, before any trim. */
  text: string;
  quota: number;
  /** How the text is masked for its reader: scrubSecrets unless said; false when already masked. */
  mask?: false | ((text: string) => string);
  pointer?: AnswerPointer;
}): Slice {
  const { masked, trimmed, lead } = projectAnswer(input.text, input.mask ?? scrubSecrets);
  const q = Math.max(0, Math.floor(input.quota));
  const length = trimmed.length;
  if (length <= q) return { head: trimmed, tail: "", cut: false, kept: length, length, text: trimmed };
  const gap = length - q;
  const nominal = Math.floor(HEAD_SHARE * q);
  let h = nominal;
  // On a newline: the head ends before one, or the tail starts after one, the omission as wide.
  const before = trimmed.lastIndexOf("\n", nominal);
  if (before > 0 && nominal - before <= NEWLINE_REACH) h = before;
  else {
    const after = trimmed.indexOf("\n", nominal + gap - 1);
    if (after >= 0 && after + 1 - (nominal + gap) <= NEWLINE_REACH && after + 1 - gap >= 0 && after + 1 < length)
      h = after + 1 - gap;
  }
  let t = h + gap;
  h = boundary(trimmed, h, true);
  t = Math.max(h, boundary(trimmed, t, false));
  const head = trimmed.slice(0, h);
  const tail = trimmed.slice(t);
  const omitted = {
    from: codePointsBefore(masked, lead + h),
    to: codePointsBefore(masked, lead + t),
  };
  const pointer = omissionLine(omitted, input.pointer);
  return {
    head,
    tail,
    omitted,
    pointer,
    cut: true,
    kept: head.length + tail.length,
    length,
    text: `${head}\n${pointer}\n${tail}`,
  };
}

/* ------------------------------------------------------------ Many answers */

export interface AnswerPart {
  /** Who it is of (a key, a job): the order of `parts` is the order of needs or of delivery. */
  key: string;
  /** Fixed words before the answer (its name, status, files). */
  header?: string;
  /** Fixed words after it (a handoff's diagnostic). */
  footer?: string;
  /** The item's visible text before any trim. */
  text: string;
  pointer?: AnswerPointer;
  mask?: false | ((text: string) => string);
}
export interface PlannedAnswers {
  slices: Slice[];
  quotas: number[];
  /** Each part as sent: header, answer, footer. */
  texts: string[];
  /** UTF-16 units of all of it, `fixed` included. */
  total: number;
  /** Units the bodies were given in the end. */
  bodies: number;
}
const SEPARATOR = "\n\n";

/**
 * Several answers within the bodies' budget and the whole message's: the fixed words reserved
 * first, the omission lines of the answers that will be cut too (wide enough for any offset), the
 * rest shared by `allocateQuotas`, the sum measured at the end. When even the fixed words do not
 * fit, `framing_too_large` before anything is sent.
 */
export function planAnswers(
  parts: readonly AnswerPart[],
  limits: { bodies: number; total: number; fixed?: number },
): PlannedAnswers {
  const fixed = Math.max(0, limits.fixed ?? 0);
  const projected = parts.map((p) => projectAnswer(p.text, p.mask ?? scrubSecrets));
  const lengths = projected.map((p) => p.trimmed.length);
  const frame =
    fixed +
    parts.reduce((sum, p) => sum + (p.header ? p.header.length + 1 : 0) + (p.footer ? p.footer.length + 1 : 0), 0) +
    Math.max(0, parts.length - 1) * SEPARATOR.length;
  if (frame > limits.total)
    throw Object.assign(new Error(`framing_too_large: the fixed words take ${frame} of ${limits.total} characters.`), {
      code: "framing_too_large",
    });
  const reserve = parts.map((p, i) => omissionReserve(Array.from(projected[i]!.masked).length, p.pointer) + 2);
  let cutSet = new Set<number>();
  let bodies = Math.min(limits.bodies, limits.total - frame);
  let quotas = allocateQuotas(Math.max(0, bodies), lengths);
  // The answers cut need their line: their reserve comes out of the bodies, a few rounds at most.
  for (let round = 0; round < 4; round++) {
    const cut = new Set(quotas.flatMap((q, i) => (q < lengths[i]! ? [i] : [])));
    if (round > 0 && [...cut].every((i) => cutSet.has(i))) break;
    cutSet = cut;
    const lines = [...cut].reduce((sum, i) => sum + reserve[i]!, 0);
    bodies = Math.max(0, Math.min(limits.bodies, limits.total - frame - lines));
    quotas = allocateQuotas(bodies, lengths);
  }
  const build = () => {
    const slices = parts.map((p, i) =>
      sliceAnswer({ text: projected[i]!.masked, quota: quotas[i]!, mask: false, ...(p.pointer ? { pointer: p.pointer } : {}) }),
    );
    // The offsets are of the item as masked: the text given was already masked, so they hold.
    const texts = slices.map((s, i) =>
      [parts[i]!.header, s.text, parts[i]!.footer].filter((x): x is string => x !== undefined).join("\n"),
    );
    const total = fixed + texts.reduce((sum, t) => sum + t.length, 0) + Math.max(0, texts.length - 1) * SEPARATOR.length;
    return { slices, texts, total };
  };
  let built = build();
  // Measured: past the whole, the bodies give back what passed, never forever.
  for (let round = 0; round < 4 && built.total > limits.total; round++) {
    bodies = Math.max(0, bodies - (built.total - limits.total));
    quotas = allocateQuotas(bodies, lengths);
    built = build();
  }
  return { ...built, quotas, bodies };
}

/* ------------------------------------------------------- The exact answer */

/** What an answer is read from: a record of a chat's timeline (`Item`, the fields read here). */
export interface AnswerItem {
  id: string;
  runId: string;
  kind: string;
  text: string;
  status?: string;
  parentItemId?: string;
  responsePhase?: "commentary" | "final";
  /** Its whole length in code points, when the text read may be its end only. */
  length?: number;
}
/** Where an answer was read: a chat's item, or a job's report. */
export type AnswerSource =
  | { kind: "local"; chatId: string; runId: string; itemId: string }
  | { kind: "remote"; delegationId: string; seq: number; upstreamCut: boolean };

/**
 * The answer of a run among items in their order: its last final root assistant record, else its
 * last root assistant record with words, else — for a failure only — its last failed notice.
 * Never another run's.
 */
export function pickAnswerItem(items: readonly AnswerItem[], runId: string, failed = false): AnswerItem | undefined {
  const own = items.filter(
    (item) => item.runId === runId && item.kind === "assistant" && !item.parentItemId && item.text.trim(),
  );
  const found = own.filter((item) => item.responsePhase === "final").at(-1) ?? own.at(-1);
  if (found || !failed) return found;
  return items.filter((item) => item.runId === runId && item.kind === "notice" && item.status === "failed").at(-1);
}
/** Whether an item's text is the whole of it, not only its end (a page holds the last 32,768 of each). */
export const wholeItem = (item: AnswerItem) => item.length === undefined || Array.from(item.text).length === item.length;

/**
 * The answer of a run, read back page by page from the newest when it is not among the latest
 * items (`page`, the chat's root records before a mark), until the run is read whole or `maxPages`.
 */
export async function findAnswer(options: {
  runId: string;
  failed?: boolean;
  page(before: number | undefined, signal?: AbortSignal): Promise<{ items: readonly AnswerItem[]; before: number | null }>;
  signal?: AbortSignal;
  maxPages?: number;
}): Promise<{ item?: AnswerItem; whole: boolean; pages: number }> {
  const most = Math.max(1, options.maxPages ?? 50);
  const kept: AnswerItem[][] = [];
  let before: number | undefined;
  let seen = false;
  let pages = 0;
  while (pages < most) {
    if (options.signal?.aborted) throw options.signal.reason instanceof Error ? options.signal.reason : new Error("aborted");
    const page = await options.page(before, options.signal);
    pages++;
    const own = page.items.some((item) => item.runId === options.runId);
    if (own) {
      seen = true;
      kept.unshift([...page.items]);
      // Its oldest record is of an earlier run: the run starts on this page.
      if (page.items[0]?.runId !== options.runId) break;
    } else if (seen) break;
    if (page.before === null || page.before === undefined || !page.items.length) break;
    before = page.before;
  }
  const item = pickAnswerItem(kept.flat(), options.runId, options.failed);
  return { ...(item ? { item } : {}), whole: item ? wholeItem(item) : true, pages };
}
