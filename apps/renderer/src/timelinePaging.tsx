import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Cell } from "@cadrega/client";
import { useCell } from "./ui";

/** What a scrolling timeline pages: the chat's client, or one agent's lane. */
export interface TimelineStore {
  readonly ids: Cell<string[]>;
  readonly before: Cell<number | null>;
  readonly after: Cell<number | null>;
  readonly live: Cell<boolean>;
  readonly error: Cell<string | null>;
  older(): Promise<void>;
  newer(): Promise<void>;
}

/** A row (`data-anchor-id`) or a record inside one (`data-item-id`), and where it sat. */
type Anchor = { id: string; top: number; row: boolean };

/**
 * The paging every timeline shares (chat, floating chat, Bot chat, agent lane).
 *
 * Earlier records arrive by themselves well before the reader reaches the top,
 * later ones as they come back towards a window that slid away from the tail.
 * The check runs on scroll, on every new window and whenever the content
 * changes size, so a window shorter than the view still fills it: there is no
 * button to press and no state to get stuck in.
 *
 * Records entering or leaving above the view never move what is being read:
 * before the new window renders, the rows on screen are noted; after it lays
 * out, the scroll is corrected until two frames agree (rows below may still be
 * measuring). A reader who keeps scrolling moves the note with them.
 */
export function useTimelinePaging({
  scroller,
  store,
  anchors: selector,
  holdsPosition = () => true,
  onMoved,
  virtual,
}: {
  scroller: RefObject<HTMLElement | null>;
  store: TimelineStore;
  /** What to hold still: rows carrying `data-anchor-id`, records carrying `data-item-id`. */
  anchors: string;
  /** False while the view follows the tail: then the tail, not a row, holds still. */
  holdsPosition?: () => boolean;
  /** A correction moved the scroll: the host's own scroll bookkeeping follows. */
  onMoved?: (top: number) => void;
  /**
   * A virtual list may not mount the held row after rows arrive above it: the
   * element holding the rows, and where a row starts in it by the list's own
   * measurements.
   */
  virtual?: { list: string; start: (id: string) => number | undefined };
}) {
  const ids = useCell(store.ids);
  const [loading, setLoading] = useState<"older" | "newer" | null>(null);
  const busy = useRef(false);
  const direction = useRef<"up" | "down">("down");
  const lastTop = useRef(0);
  const page = () => {
    const e = scroller.current;
    if (!e || busy.current || !e.clientHeight) return;
    const reach = Math.max(1200, e.clientHeight * 1.5);
    const nearTop = e.scrollTop < reach;
    const nearEnd = e.scrollHeight - e.scrollTop - e.clientHeight < reach;
    const canOlder = nearTop && store.before.get() !== null;
    const canNewer = nearEnd && store.after.get() !== null;
    // Both ends in reach (a short window): the way the reader is going wins.
    const which =
      canOlder && (!canNewer || direction.current === "up")
        ? "older"
        : canNewer
          ? "newer"
          : null;
    if (!which) return;
    busy.current = true;
    setLoading(which);
    void (which === "older" ? store.older() : store.newer())
      .then(() => {
        // A successful page may have landed without changing the window's size.
        requestAnimationFrame(page);
      }, (error) => {
        // The client owns a damaged-record notice for the chat that requested it.
        if (error?.status !== 422) store.error.set(String(error));
      })
      .finally(() => {
        busy.current = false;
        setLoading(null);
      });
  };
  const pageRef = useRef(page);
  pageRef.current = page;
  // Content that grows or shrinks (a turn folding, a card opening, images) can
  // bring an end into reach without a scroll event.
  useEffect(() => {
    const e = scroller.current;
    if (!e) return;
    const observer = new ResizeObserver(() => pageRef.current());
    observer.observe(e);
    for (const child of e.children) observer.observe(child);
    return () => observer.disconnect();
  }, [scroller]);
  useEffect(() => page(), [ids]);

  const noted = useRef<{ list: Anchor[]; until: number } | null>(null);

  useEffect(() => {
    let first = store.ids.get()[0];
    return store.ids.subscribe(() => {
      const next = store.ids.get()[0];
      const moved = next !== first;
      first = next;
      const e = scroller.current;
      // This runs before React renders the new window: the old layout is measured.
      if (!moved || !e || !holdsPosition()) return;
      const top = e.getBoundingClientRect().top;
      const list: Anchor[] = [];
      for (const el of e.querySelectorAll<HTMLElement>(selector)) {
        const rect = el.getBoundingClientRect();
        // The first row still (partly) on screen, then the ones after it.
        if (rect.bottom <= top) continue;
        const row = el.dataset.anchorId !== undefined;
        list.push({
          id: row ? el.dataset.anchorId! : el.dataset.itemId!,
          top: rect.top - top,
          row,
        });
        if (list.length === 12) break;
      }
      noted.current = list.length
        ? { list, until: performance.now() + 1500 }
        : null;
    });
  }, [store, scroller, selector]);
  const restore = () => {
    const note = noted.current,
      e = scroller.current;
    if (!note || !e) return false;
    if (performance.now() > note.until) {
      noted.current = null;
      return false;
    }
    const top = e.getBoundingClientRect().top;
    const move = (shift: number) => {
      if (Math.abs(shift) <= 0.5) return false;
      e.scrollTop += shift;
      lastTop.current = e.scrollTop;
      onMoved?.(e.scrollTop);
      return true;
    };
    // A record is the finest hold; its row stands in when it is not mounted.
    for (const anchor of [
      ...note.list.filter((a) => !a.row),
      ...note.list.filter((a) => a.row),
    ]) {
      const el = e.querySelector<HTMLElement>(
        anchor.row
          ? `[data-anchor-id="${CSS.escape(anchor.id)}"]`
          : `[data-item-id="${CSS.escape(anchor.id)}"]`,
      );
      if (el) return move(el.getBoundingClientRect().top - top - anchor.top);
    }
    const row = note.list.find((a) => a.row);
    const list = virtual && e.querySelector<HTMLElement>(virtual.list);
    const start = row && virtual?.start(row.id);
    if (!row || !list || start === undefined) return false;
    const offset = list.getBoundingClientRect().top - top + e.scrollTop;
    return move(offset + start - row.top - e.scrollTop);
  };
  useLayoutEffect(() => {
    if (!noted.current) return;
    restore();
    // Rows around the anchor settle their measured size over the next frames.
    let calm = 0,
      frame = requestAnimationFrame(function settle() {
        if (!noted.current) return;
        calm = restore() ? 0 : calm + 1;
        if (calm >= 2) noted.current = null;
        else frame = requestAnimationFrame(settle);
      });
    return () => cancelAnimationFrame(frame);
  });
  return {
    loading,
    page,
    /** For the host's onScroll: tracks the reader's direction, then pages. */
    onScroll() {
      const e = scroller.current;
      if (!e) return;
      const moved = e.scrollTop - lastTop.current;
      lastTop.current = e.scrollTop;
      if (Math.abs(moved) > 1) direction.current = moved < 0 ? "up" : "down";
      page();
    },
    /** The reader scrolls while a page lands: the noted rows move with them. */
    onWheel(deltaY: number) {
      for (const anchor of noted.current?.list ?? []) anchor.top -= deltaY;
    },
    /** A dragged scrollbar or a key takes over from any held position. */
    release() {
      noted.current = null;
    },
  };
}

/** Where earlier records are still arriving: a quiet line, only while they load. */
export function HistoryEdge({
  loading,
  label,
}: {
  loading: boolean;
  label: string;
}) {
  return (
    <div className="history-edge" aria-live="polite">
      {loading && <span className="work-shimmer">{label}</span>}
    </div>
  );
}
