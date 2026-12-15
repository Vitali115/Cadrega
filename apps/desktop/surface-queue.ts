/**
 * The helper's messages for each surface (docs/shell.md, «Surfaces that must show»).
 *
 * Strict order, no overtaking: what changes a page's state or carries the person's input
 * (contexts, sizes, focus, keys, presses, text, the Edit menu's commands, selections) reaches it
 * in the order the shell sent it, always. What must not hold the stream is a wait, not a message:
 * a question whose answer is optional (the caret, the focus's follow-up, whether it drew) is asked
 * and the stream goes on; its answer is taken when it comes, if it is still for the state the page
 * is in. A step that does need an answer before the next (a selection set before the text that
 * replaces it, a picture taken before the page rests) waits a short bounded time of its own; and
 * every step's turn ends after `holdMs` whatever it waits for, so a message whose answer never
 * comes cannot hold the page for good: the rest go on in order, and the shell is told.
 *
 * As before 2026-11-17 the turn had no end: a key, a caret, the keyboard given or a picture asked
 * of a page that draws no frame held everything after it, sizes and contexts included (the
 * composer's footer not laid out until the shell opened its page again, the overlay never told to
 * show the image viewer). A first fix let sizes skip the queue and contexts go past a slow answer,
 * and a review showed what overtaking does: an Escape meant for the Usage panel reached the image
 * viewer opened since, text typed for one chat landed in the next. Epochs (shell-host.ts) now
 * say which state each message was made for; nothing overtakes.
 */
export type QueueOptions = {
  /** The longest a step's turn lasts. */
  holdMs: number;
  /** A step's turn ran out: the shell is told, the log says so. */
  held: (id: string, type: string, ms: number) => void;
  log: (line: string) => void;
  /** Nothing more waits for this surface. */
  idle?: (id: string) => void;
};

/** The messages that keep their turn however long they take: the next ones need what they make, or end with them. */
export const UNBOUNDED = new Set(["surface.open", "surface.browser", "surface.close"]);

/**
 * What only the last of a run matters of: a size still waiting when the next size for the same
 * page comes, with nothing sent between them, is never applied (the next one is, in its own
 * turn). Nothing overtakes anything: a size with a context, a key or anything else between it
 * and the next is applied as it always was. A window resized under load no longer lays a page
 * out at every width it went through (drag_freeze.rs in apps/shell, for a divider held).
 * Contexts are never dropped: each carries only the keys that changed.
 */
export const LATEST = new Set(["surface.size"]);

/** The person's input to a page: delivered only in the state (epoch) it was made for. */
export const INPUT = new Set(["surface.input", "surface.key", "surface.scroll", "surface.pinch", "surface.compose", "surface.commit", "surface.edit", "surface.drag"]);

/**
 * What the person is told of an input that was not delivered: a press or a command key (Return,
 * Escape, a shortcut, an Edit menu command), so they can do it again. Never text, moves or
 * scrolls.
 */
export function gestureOf(type: string, event?: { type?: unknown; keyCode?: unknown; key?: unknown }): "click" | "key" | "edit" | null {
  if (type === "surface.key") return "key";
  if (type === "surface.edit") return "edit";
  if (type !== "surface.input" || !event) return null;
  if (event.type === "mouseDown") return "click";
  const key = String(event.keyCode ?? event.key ?? "");
  if ((event.type === "keyDown" || event.type === "rawKeyDown") && /^(Return|Enter|Escape|Esc)$/i.test(key)) return "key";
  return null;
}

/** Whether an answer came within `ms`: the answer, or nothing (the question goes on unheard). */
export function within<T>(answer: Promise<T>, ms: number): Promise<{ value: T } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    answer.then((value) => ({ value }), () => ({ value: undefined as T })),
    new Promise<null>((done) => (timer = setTimeout(() => done(null), ms))),
  ]).finally(() => clearTimeout(timer));
}

export class SurfaceQueue {
  private queues = new Map<string, Promise<void>>();
  /** The last message pushed for each page, until it has run: a size waiting there may be superseded. */
  private tails = new Map<string, { type: string; started: boolean; superseded: boolean }>();
  private now: () => number;

  constructor(private options: QueueOptions & { now?: () => number }) {
    this.now = options.now ?? Date.now;
  }

  /** Runs a message for surface `id` in its turn, after every message sent before it: at once when none waits. */
  push(id: string, type: string, run: () => Promise<void>) {
    const entry = { type, started: false, superseded: false };
    const tail = this.tails.get(id);
    if (tail && !tail.started && tail.type === type && LATEST.has(type)) tail.superseded = true;
    this.tails.set(id, entry);
    const turn = UNBOUNDED.has(type) ? run : () => this.bounded(id, type, run());
    const step = () => {
      entry.started = true;
      if (this.tails.get(id) === entry) this.tails.delete(id);
      return entry.superseded ? Promise.resolve() : turn();
    };
    const waiting = this.queues.get(id);
    const next = waiting ? waiting.then(step) : step();
    this.queues.set(id, next);
    void next.then(() => {
      if (this.queues.get(id) !== next) return;
      this.queues.delete(id);
      this.options.idle?.(id);
    });
  }

  /** Whether a message for this surface waits or runs. */
  busy(id: string) {
    return this.queues.has(id);
  }

  /** A step's turn, `holdMs` at most. */
  private bounded(id: string, type: string, running: Promise<void>) {
    const started = this.now();
    return within(running, this.options.holdMs).then((answered) => {
      if (answered) return;
      this.options.log(`Shell: ${id}: ${type} unanswered after ${this.options.holdMs} ms; the messages after it go on, in order`);
      this.options.held(id, type, this.options.holdMs);
      void running.then(() => this.options.log(`Shell: ${id}: ${type} answered after ${this.now() - started} ms`));
    });
  }
}

/** A CSS colour as RGBA from 0 to 1, when it is an opaque one: a page's ground worth showing under it. */
export function opaqueColour(css: string | undefined): [number, number, number, number] | undefined {
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec((css ?? "").trim());
  if (!m) return undefined;
  const alpha = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
  // A translucent ground under a page that paints the same ground over it would show twice.
  if (alpha < 1) return undefined;
  return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255, 1];
}
