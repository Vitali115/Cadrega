import type { Command, Item, Page } from "@cadrega/contracts";
import { Cell } from "./cell";
import { mergeItemEvent, itemEventId, type ItemEvent } from "./items";
import { cutRuns, fitWindow, TIMELINE_PAGE, TIMELINE_WINDOW } from "./window";

/** The records a lane keeps in memory, as the root timeline does. */
export const LANE_WINDOW = TIMELINE_WINDOW;

/**
 * One agent's timeline: the same bounded, sliding window as the root chat,
 * with its own cells, cursors and layout clock, fed only by the events of its
 * scope. Nothing here notifies the root transcript.
 */
export class LaneWindow {
  readonly ids = new Cell<string[]>([]);
  readonly items = new Map<string, Cell<Item>>();
  /** Structure only: starts, metadata and completion. Tokens never notify it. */
  readonly layout = new Cell(0);
  readonly before = new Cell<number | null>(null);
  readonly after = new Cell<number | null>(null);
  readonly live = new Cell(true);
  readonly error = new Cell<string | null>(null);
  /**
   * Whether its first page has been read (or its read failed): until then having no record
   * says nothing, and a view of it says neither «waiting for the first activity» nor «none».
   */
  readonly read = new Cell(false);
  /** Runs the lane holds only in part, and which end of them is missing. */
  readonly cut = new Cell<ReadonlyMap<string, "head" | "tail">>(new Map());
  window = LANE_WINDOW;
  followTail = true;
  private loading = false;
  private buffer: ItemEvent[] = [];
  private bufferBytes = 0;
  private generation = 0;
  /** The read whose page the lane shows; a page of an older read never replaces it. */
  private merged = 0;
  /** Reads of the latest page still on their way: the lane loads until the last one is back. */
  private reading = 0;
  /** Reads started before the lane was let go: what they bring is no one's. */
  private disposed = 0;
  private failure: string | null = null;
  private paging = false;
  constructor(
    private request: <T>(command: Command) => Promise<T>,
    readonly conversationId: string,
    readonly scope: string,
  ) {}
  /**
   * Reads the latest page. Reads may overlap (a lane read again while its first read is on its
   * way): the events that come meanwhile wait for the last of them, never dropped by a later one,
   * and are applied over the newest page that came (their seq says what it already holds). A page
   * of an older read is taken only while no newer one has come, so a newer read that fails leaves
   * what an older one brought, never an empty lane.
   */
  async open() {
    const generation = ++this.generation;
    this.reading++;
    this.loading = true;
    this.followTail = true;
    this.live.set(true);
    try {
      const page = await this.request<Page>({
        method: "timeline.page",
        conversationId: this.conversationId,
        scope: this.scope,
        limit: TIMELINE_PAGE,
        wholeRuns: true,
      });
      if (generation <= this.disposed || generation <= this.merged) return;
      this.merged = generation;
      this.mergePage(page, "latest");
      if (generation === this.generation) this.failure = null;
    } catch (error) {
      if (generation > this.disposed && generation === this.generation) this.failure = String(error);
    } finally {
      if (generation > this.disposed && !--this.reading) {
        this.loading = false;
        // What the newest read said: its failure, unless a page as new as it came.
        this.error.set(this.merged < this.generation ? this.failure : null);
        const buffered = this.buffer;
        this.buffer = [];
        this.bufferBytes = 0;
        this.apply(buffered);
        this.read.set(true);
      }
    }
  }
  latest() {
    return this.open();
  }
  async older() {
    if (this.before.get() === null || this.paging || this.loading) return;
    const generation = this.generation;
    this.paging = true;
    try {
      const page = await this.request<Page>({
        method: "timeline.page",
        conversationId: this.conversationId,
        scope: this.scope,
        before: this.before.get()!,
        limit: TIMELINE_PAGE,
        wholeRuns: true,
      });
      if (generation === this.generation) this.mergePage(page, "older");
    } finally {
      this.paging = false;
    }
  }
  async newer() {
    if (this.after.get() === null || this.paging || this.loading) return;
    const generation = this.generation;
    this.paging = true;
    this.loading = true;
    try {
      const page = await this.request<Page>({
        method: "timeline.page",
        conversationId: this.conversationId,
        scope: this.scope,
        after: this.after.get()!,
        limit: TIMELINE_PAGE,
        wholeRuns: true,
      });
      if (generation !== this.generation) return;
      this.mergePage(page, "newer");
    } finally {
      this.paging = false;
      if (generation === this.generation) {
        this.loading = false;
        const buffered = this.buffer;
        this.buffer = [];
        this.bufferBytes = 0;
        this.apply(buffered);
      }
    }
  }
  private mergePage(page: Page, direction: "latest" | "older" | "newer") {
    const older = direction === "older";
    if (direction === "latest") this.items.clear();
    for (const item of page.items) {
      const existing = this.items.get(item.id);
      if (!existing) this.items.set(item.id, new Cell(item));
      else if (existing.get().seq < item.seq) existing.set(item);
    }
    const all = [...this.items.values()]
      .map((c) => c.get())
      .sort((a, b) => a.order - b.order);
    const kept = fitWindow(all, older ? "head" : "tail", this.window);
    const keep = new Set(kept.map((i) => i.id));
    for (const id of this.items.keys())
      if (!keep.has(id)) this.items.delete(id);
    const trimmed = all.length > kept.length;
    if (direction === "newer") {
      if (trimmed) this.before.set(kept[0]!.order);
      this.after.set(page.after ?? null);
    } else {
      this.before.set(page.before);
      if (direction === "latest") this.after.set(null);
      else if (trimmed) this.after.set(kept.at(-1)!.order);
    }
    this.live.set(this.after.get() === null);
    this.cut.set(cutRuns(this.cut.get(), page, direction, kept));
    this.ids.set(kept.map((i) => i.id));
    this.layout.set(this.layout.get() + 1);
  }
  /** Events of this scope, in journal order, already batched by the client's frame. */
  apply(events: ItemEvent[]) {
    if (!events.length) return;
    if (this.loading) {
      for (const e of events) {
        this.bufferBytes += JSON.stringify(e).length;
        this.buffer.push(e);
      }
      // Too much held back: a new page covers it all.
      if (this.bufferBytes > 2_000_000) {
        this.buffer = [];
        this.bufferBytes = 0;
        void this.open();
      }
      return;
    }
    const changed = new Map<string, Item>();
    let ids = this.ids.get();
    let idsChanged = false;
    let layoutChanged = false;
    for (const e of events) {
      const id = itemEventId(e);
      const merged = mergeItemEvent(
        changed.get(id) ?? this.items.get(id)?.get(),
        e,
      );
      if (merged === "stale" || merged === undefined) continue;
      if (merged === "resync") {
        void this.open();
        return;
      }
      if (e.type === "item.start") {
        if (!this.live.get()) continue;
        if (!this.items.has(id)) {
          this.items.set(id, new Cell(merged));
          ids = [...ids, id];
          idsChanged = true;
        }
      } else if (e.type === "item.update" || e.type === "item.complete")
        layoutChanged = true;
      changed.set(id, merged);
    }
    for (const [id, item] of changed) this.items.get(id)?.set(item);
    if (idsChanged) {
      // As in the chat: old runs leave only while the view follows the tail.
      if (ids.length > this.window && this.followTail) {
        const all = ids.map((id) => this.items.get(id)!.get());
        const kept = fitWindow(all, "tail", this.window, all.at(-1)?.runId);
        if (kept.length < all.length) {
          const keep = new Set(kept.map((i) => i.id));
          for (const id of ids) if (!keep.has(id)) this.items.delete(id);
          ids = kept.map((i) => i.id);
          this.before.set(kept[0]!.order);
        }
      }
      this.ids.set(ids);
    }
    if (layoutChanged) this.layout.set(this.layout.get() + 1);
  }
  dispose() {
    this.disposed = ++this.generation;
    this.reading = 0;
    this.loading = false;
    this.bufferBytes = 0;
    this.items.clear();
    this.ids.set([]);
    this.buffer = [];
  }
}
