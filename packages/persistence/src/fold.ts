/**
 * The journal of a finished turn written again in fewer events, as Redis rewrites its
 * append-only file: what the projections end up with is the same, and so is everything read
 * at a turn's edge (docs/events.md, «Il journal ripiegato»).
 *
 * A tool's input streams a token at a time, and the engine merges only what arrives within one
 * 32 ms flush: 7.6 M of 10.2 M events were 10 to 20 characters inside 500 bytes of envelope. A
 * run of appends to one part, with revisions that follow each other, becomes one append at the
 * run's last event: the texts joined, the first's base revision, the last's revision, seq,
 * identity and time. The projector takes that shape already (it is what `mergePart` makes).
 *
 * What stays as it is, so that a rebuild projects the same rows:
 * - every event that is not such an append, at its seq;
 * - a part's first append (`item_parts.ord` is its seq) and every append until the part has
 *   text (a subagent's prompt is the first text its `input` part had);
 * - the appends of a row the turn did not start (a late summary on an older row);
 * - a run across anything else of its row: an update, a delta, its end, a replace;
 * - legacy events (schema 1), whose identity is their seq.
 */

/** A merged append stays readable in one piece: past this many characters it starts another. */
export const FOLD_TEXT = 262_144;

/** What a fold carries from one slice of a turn to the next. */
export interface FoldState {
  /** Rows the turn started (their `item.start` was in it). */
  started: Set<string>;
  /** Parts (`item\0part`) that have text already. */
  spoken: Set<string>;
}

export interface FoldResult {
  /** Events rewritten in place: a run's last, now holding the whole run. */
  rewrite: { seq: number; data: string }[];
  /** Events the runs no longer need. */
  remove: number[];
}

interface Run {
  key: string;
  item: string;
  context: string;
  revision: number;
  base: number;
  texts: string[];
  length: number;
  seqs: number[];
  last: Record<string, unknown>;
}

/**
 * Folds events of one finished turn, in seq order. Runs end with the slice: a run the next
 * slice continues is folded there on its own, which is only less compact.
 */
export function foldEvents(rows: Iterable<{ seq: number; data: string }>, state: FoldState): FoldResult {
  const result: FoldResult = { rewrite: [], remove: [] };
  const open = new Map<string, Run>();
  const close = (run: Run | undefined) => {
    if (!run) return;
    open.delete(run.key);
    if (run.seqs.length < 2) return;
    const last = run.seqs.at(-1)!;
    // The last event's own fields, in their order: only the base and the text change.
    result.rewrite.push({ seq: last, data: JSON.stringify({ ...run.last, baseRevision: run.base, text: run.texts.join("") }) });
    result.remove.push(...run.seqs.slice(0, -1));
  };
  const closeItem = (item: string) => {
    for (const run of [...open.values()]) if (run.item === item) close(run);
  };
  for (const { seq, data } of rows) {
    // Only item events can touch a run; the rest pass unread.
    if (!data.startsWith('{"type":"item.')) continue;
    const event = JSON.parse(data) as Record<string, any>;
    if (event.type === "item.start") {
      const id = String(event.item?.id ?? "");
      state.started.add(id);
      closeItem(id);
      continue;
    }
    const item = String(event.itemId ?? "");
    if (event.type !== "item.part") {
      if (item) closeItem(item);
      continue;
    }
    const key = `${item}\0${event.part?.id}`;
    const run = open.get(key);
    const foldable =
      event.operation === "append" &&
      event.schemaVersion === 2 &&
      event.baseRevision > 0 &&
      state.started.has(item) &&
      state.spoken.has(key);
    const text = String(event.text ?? "");
    const context = JSON.stringify(event.context ?? null);
    if (foldable && run && run.revision === event.baseRevision && run.context === context && run.length + text.length <= FOLD_TEXT) {
      run.texts.push(text);
      run.length += text.length;
      run.revision = event.revision;
      run.seqs.push(seq);
      run.last = event;
    } else {
      close(run);
      if (foldable)
        open.set(key, { key, item, context, revision: event.revision, base: event.baseRevision, texts: [text], length: text.length, seqs: [seq], last: event });
    }
    // A replace sets the text; an append adds to it. Either way, past here the part has text if
    // this one gave it some (what the projector trims before taking a prompt).
    if (event.operation === "replace") {
      if (text.trim()) state.spoken.add(key);
      else state.spoken.delete(key);
    } else if (text.trim()) state.spoken.add(key);
  }
  for (const run of [...open.values()]) close(run);
  return result;
}
