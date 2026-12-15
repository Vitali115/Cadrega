export interface ReplicaOptions<Doc, Op> {
  /** The reducer the core runs too. */
  apply(doc: Doc, op: Op): Doc;
  /** Sends a batch; the core answers with the revision it made, or had made
   * when the batch comes a second time. */
  send(batch: { ops: Op[]; seq: number }): Promise<{ revision: number }>;
  /** The document as the core holds it now; null where it keeps none. */
  fetch(): Promise<{ doc: Doc; revision: number } | null>;
  /** This page's id, as the pushes its batches cause carry it. */
  clientId?: string;
  /** Two ops waiting to leave as one: a value set twice keeps the last. */
  merge?(a: Op, b: Op): Op | undefined;
  /** The core's document with the copy's objects where nothing changed: what
   * did not change is not drawn again. The previous document when all is the same. */
  reuse?(previous: Doc, next: Doc): Doc;
  /** The copy changed from elsewhere: a push, a read, a batch the core refused. */
  onChange(doc: Doc): void;
  onError(error: unknown): void;
}
/** What one request carries at most: the core takes 500 ops and reads 256 kB. */
const BATCH_OPS = 200,
  BATCH_CHARS = 100_000;
/** A batch that cannot reach the core is sent again, for about half a minute. */
const ATTEMPTS = 10;
/** No answer at all (the core restarting, a timeout), as opposed to the core's own refusal. */
const unanswered = (error: unknown) =>
  error instanceof TypeError ||
  ["TimeoutError", "AbortError"].includes((error as { name?: string } | null)?.name ?? "");

/**
 * A page's copy of a document the core holds for every page (the workspace,
 * the sidebar). A change applies here at once, with the reducer the core runs,
 * and travels to the core as an op. What the core sends back (a push, a read
 * after a reconnection) replaces the copy, and the ops of this page the core
 * has not shown yet are applied again on top. One batch travels at a time, so
 * the core receives a page's ops in the order they were made.
 */
export class Replica<Doc, Op> {
  /** The document as this page shows it: the core's, with its own ops on top. */
  doc: Doc;
  private base: Doc;
  private revision = -Infinity;
  /** Batches the core answered for, until a document at least that new arrives. */
  private acked: { ops: Op[]; revision: number }[] = [];
  /** The batch on its way; `echoed` once its push came before the answer. */
  private sending: { ops: Op[]; echoed: boolean } | null = null;
  private queued: Op[] = [];
  private seq = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(
    initial: Doc,
    private options: ReplicaOptions<Doc, Op>,
  ) {
    this.doc = this.base = initial;
  }
  /** Applies a change here and sends it. False when it changed nothing: it is not sent. */
  apply(op: Op): boolean {
    const next = this.options.apply(this.doc, op);
    if (next === this.doc) return false;
    this.doc = next;
    const last = this.queued.at(-1),
      merged = last === undefined ? undefined : this.options.merge?.(last, op);
    if (merged) this.queued[this.queued.length - 1] = merged;
    else this.queued.push(op);
    // The changes made in one go leave together.
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, 0);
    return true;
  }
  /** The document the core sent: a push (with the page that caused it) or a read. */
  receive(doc: Doc, revision: number, clientId?: string) {
    if (revision <= this.revision) return;
    // This page's push before the answer: the batch on its way is in it. Its
    // earlier batches are older than the copy or answered with their revision.
    if (
      clientId &&
      clientId === this.options.clientId &&
      this.sending &&
      !this.acked.some((batch) => batch.revision === revision)
    )
      this.sending.echoed = true;
    this.base = doc;
    this.revision = revision;
    this.acked = this.acked.filter((batch) => batch.revision > revision);
    this.rebase();
  }
  /** Reads the core's document again, after the batches already on their way. */
  load(): Promise<void> {
    const read = this.chain.then(async () => {
      const current = await this.options.fetch();
      if (current) this.receive(current.doc, current.revision);
    });
    this.chain = read.catch(() => {});
    return read;
  }
  private flush() {
    if (this.sending || !this.queued.length) return;
    let size = 0,
      count = 0;
    while (count < Math.min(this.queued.length, BATCH_OPS) && (!count || size < BATCH_CHARS))
      size += JSON.stringify(this.queued[count++]).length;
    const ops = this.queued.splice(0, count),
      batch = { ops, seq: ++this.seq };
    this.sending = { ops, echoed: false };
    this.chain = this.chain.then(() => this.deliver(batch));
  }
  private async deliver(batch: { ops: Op[]; seq: number }) {
    for (let attempt = 1; ; attempt++) {
      try {
        const { revision } = await this.options.send(batch);
        const sent = this.sending!;
        this.sending = null;
        if (sent.echoed) {
          // Already in the copy's base.
        } else if (revision > this.revision) this.acked.push({ ops: sent.ops, revision });
        // A document at least that new arrived first: the ops are in it.
        else this.rebase();
        break;
      } catch (error) {
        if (unanswered(error) && attempt < ATTEMPTS) {
          // The same number again: if the first reached the core, it is not applied twice.
          await new Promise((resolve) => setTimeout(resolve, Math.min(5000, 250 * 2 ** attempt)));
          continue;
        }
        // Refused, or the core is gone: the copy goes back to what the core holds.
        this.sending = null;
        this.rebase();
        this.options.onError(error);
        void this.load().catch(() => {});
        break;
      }
    }
    this.flush();
  }
  /** The core's document, with this page's ops it has not shown yet on top. */
  private rebase() {
    let doc = this.base;
    for (const batch of this.acked)
      for (const op of batch.ops) doc = this.options.apply(doc, op);
    if (this.sending && !this.sending.echoed)
      for (const op of this.sending.ops) doc = this.options.apply(doc, op);
    for (const op of this.queued) doc = this.options.apply(doc, op);
    const next = this.options.reuse ? this.options.reuse(this.doc, doc) : doc;
    if (next === this.doc) return;
    this.doc = next;
    this.options.onChange(next);
  }
}

/** Plain JSON values equal, with fields left undefined counted as absent, as
 * JSON leaves them. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a))
    return a.length === (b as unknown[]).length && a.every((v, i) => sameJson(v, (b as unknown[])[i]));
  const keys = (o: object) => Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined);
  const ka = keys(a),
    kb = keys(b);
  return (
    ka.length === kb.length &&
    ka.every((k) => sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}
