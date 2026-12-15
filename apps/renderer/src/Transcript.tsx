import { useT } from "./i18n";
import { useContext, useState, useEffect, useRef, useMemo } from "react";
import { ImportedBanner } from "./ImportedBanner";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { transcriptRows } from "../../../packages/client/src/work-log";
import { ForkRecovery } from "./WorkspaceDiffCard";
import { WorkLog } from "./WorkLog";
import { UserMessage } from "./UserMessage";
import { MessageBand } from "./MessageBand";
import { Icon, useCell } from "./ui";
import { HistoryEdge, useTimelinePaging } from "./timelinePaging";
import { TranscriptNudge } from "./TranscriptNudge";
import { useTranscriptView } from "./transcriptView";
import { TabParked } from "./tabParked";
import { SearchingChat } from "./chatFind";
import { followLimit } from "./visual/visualGate";
import { followTail } from "./followTail";
import { chatDisclosures, pruneDisclosures, rowPlaces, type DisclosureState } from "./workLogRules";
import type { TimelinePlace } from "./surfaces/memory";

// What the person opened or closed in a chat outlives the timeline, which is
// built again on every switch: back on the chat, the same boxes are open.
const disclosed = new Map<string, DisclosureState>();
/** Keys that scroll the focused timeline. */
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);
/** Where the reader was, for a page that may be closed and opened again (a surface of the native shell). */
export interface TranscriptPlace {
  initial: TimelinePlace;
  onChange: (place: TimelinePlace) => void;
}
export function Transcript({
  client,
  conversation,
  onFork,
  place,
}: {
  client: Client;
  conversation?: Conversation;
  onFork: (id: string) => void;
  place?: TranscriptPlace;
}) {
  const t = useT();
  const ids = useCell(client.ids),
    before = useCell(client.before),
    live = useCell(client.live),
    cut = useCell(client.cut);
  const layout = useCell(client.layout);
  const view = useTranscriptView(client, conversation?.id);
  const rows = useMemo(
    () =>
      transcriptRows(
        ids.map((id) => client.items.get(id)!.get()),
        new Map([...client.turns].map(([id, cell]) => [id, cell.get()])),
      ),
    [ids, layout, client],
  );
  const places = useMemo(() => rowPlaces(rows, cut, live, conversation?.runId), [rows, cut, live, conversation?.runId]);
  // The latest DELEGATION row of each started chat (§7 v): its sent card reads the chat's live
  // state, older ones how their turn ended; a send joined to a turn is no delegation.
  const latestSent = useMemo(() => {
    const latest = new Map<string, string>();
    for (const id of ids) {
      const peer = client.items.get(id)?.get().activity?.chat?.id;
      if (peer) latest.set(peer, id);
    }
    return latest;
  }, [ids, client]);
  // The person has seen how the last turn ended: the chat leaves Completate. A side
  // chat's tab kept out of sight has not been seen, until it comes back.
  const id = conversation?.id,
    ended = conversation?.turnEndedAt,
    parked = useContext(TabParked);
  useEffect(() => {
    if (!id || parked) return;
    const mark = () => {
      const c = client.conversations.get().find((x) => x.id === id);
      if (!c?.turnEndedAt || c.turnEndedAt <= (c.readAt ?? 0)) return;
      if (document.visibilityState !== "visible" || !document.hasFocus())
        return;
      void client
        .request({ method: "conversation.read", conversationId: id })
        .catch(() => {});
    };
    mark();
    window.addEventListener("focus", mark);
    document.addEventListener("visibilitychange", mark);
    return () => {
      window.removeEventListener("focus", mark);
      document.removeEventListener("visibilitychange", mark);
    };
  }, [client, id, ended, parked]);
  const chat = useRef<ReturnType<typeof chatDisclosures>>(null);
  if (!chat.current || chat.current.id !== id) chat.current = chatDisclosures(disclosed, id);
  const disclosures = chat.current.state;
  useEffect(() => {
    // Prune only against this chat's own window, once it has one.
    const first = ids[0] ? client.items.get(ids[0])?.get() : undefined;
    if (first?.conversationId !== id) return;
    pruneDisclosures(disclosures, rows);
  }, [rows, ids, client, id, disclosures]);
  const parent = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // The follow glide resting at the end, woken when the reader returns to it.
  const wakeFollow = useRef<(() => void) | undefined>(undefined);
  // The client evicts from the head only while the view follows the tail.
  const setPinned = (value: boolean) => {
    pinned.current = value;
    if (value) wakeFollow.current?.();
    client.followTail = value;
    // Read by the visual blocks' gate; set here, never rendered.
    parent.current?.toggleAttribute("data-pinned", value);
  };
  const streaming = [...client.turns.values()].some(
    (cell) => cell.get().status === "running",
  );
  // The end of a turn still moves the layout: the work log folds, the diff card arrives.
  const [following, setFollowing] = useState(streaming);
  useEffect(() => {
    if (streaming) return setFollowing(true);
    const timer = window.setTimeout(() => setFollowing(false), 700);
    return () => clearTimeout(timer);
  }, [streaming]);
  const lastTop = useRef(0);
  // The reader's own hand on the timeline: the wheel, a key, a touch, the
  // scrollbar held. Only it unpins. Layout lowers the position too, when a row
  // loses a few pixels as a taller one lands, with nothing read above.
  const reading = useRef(0);
  const dragging = useRef(false);
  // A wheel over a live visual block goes to its frame, never to this element:
  // the pointer resting on a frame stands in for the reader's hand.
  const overFrame = useRef(false);
  const read = () => (reading.current = performance.now());
  useEffect(() => {
    const release = (event: PointerEvent) => {
      if (event.type !== "pointermove" || !event.buttons)
        dragging.current = false;
    };
    for (const type of ["pointerup", "pointercancel", "pointermove"] as const)
      window.addEventListener(type, release, { passive: true });
    return () => {
      for (const type of ["pointerup", "pointercancel", "pointermove"] as const)
        window.removeEventListener(type, release);
    };
  }, []);
  const followingNow = useRef(following);
  followingNow.current = following;
  // While a turn streams, the view glides to the end frame by frame instead of
  // jumping there one render after each new line (followTail.ts). Settled at the
  // end, it rests until something moves: the content grows or resizes, a visual's
  // drawing changes, the view scrolls, or the reader returns to the end (setPinned).
  useEffect(() => {
    const e = parent.current;
    if (!following || !live || !e) return;
    const follow = followTail({
      element: () => parent.current,
      pinned: () => pinned.current,
      limit: followLimit,
      moved: (top) => (lastTop.current = top),
    });
    const wake = () => follow.wake();
    const resized = new ResizeObserver(wake);
    resized.observe(e);
    for (const child of e.children) resized.observe(child);
    const changed = new MutationObserver(wake);
    changed.observe(e, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["style", "data-drawing"],
    });
    e.addEventListener("scroll", wake, { passive: true });
    wakeFollow.current = wake;
    return () => {
      wakeFollow.current = undefined;
      e.removeEventListener("scroll", wake);
      changed.disconnect();
      resized.disconnect();
      follow.stop();
    };
  }, [following, live, client]);
  // Away from the end, the timeline dissolves into the composer and offers a way back.
  const [atEnd, setAtEnd] = useState(true);
  const measureEnd = () => {
    const e = parent.current;
    // A view that follows a stream is at its end, even mid-glide.
    if (e)
      setAtEnd(
        e.scrollHeight - e.scrollTop - e.clientHeight < 24 ||
          (pinned.current && followingNow.current),
      );
  };
  const [editingId, setEditingId] = useState<string | null>(null);
  // The edited text goes out as a new turn at the end: follow it there.
  const closeEdit = useRef((sent?: boolean) => {
    setEditingId(null);
    if (sent) {
      setPinned(true);
      requestAnimationFrame(() =>
        parent.current?.scrollTo({ top: parent.current.scrollHeight }),
      );
    }
  }).current;
  // Messages that open a turn. A steer or an answer given mid-turn is part of
  // the flow: it scrolls with it and never bounds an edited message's track.
  const sendIndexes = useMemo(
    () =>
      rows.flatMap((row, i) => {
        // A band of messages from other chats opens a turn as the person's message does.
        if (row.type === "messages") return row.direction === "in" ? [i] : [];
        if (row.type !== "user") return [];
        const item = client.items.get(row.id)?.get();
        return item && !item.userInput && !item.questionnaire ? [i] : [];
      }),
    [rows, client],
  );
  // The message being edited pins to the top and outlives its own row: keep it
  // mounted however long the turn below it is.
  const keep = useRef(-1);
  keep.current = rows.findIndex((row) => row.id === editingId);
  const searching = useContext(SearchingChat);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parent.current,
    estimateSize: () => 120,
    getItemKey: (i) => rows[i]!.id,
    overscan: searching ? rows.length : 5,
    rangeExtractor: (range) => {
      const visible = defaultRangeExtractor(range);
      const i = keep.current;
      return i < 0 || i >= range.count || visible.includes(i)
        ? visible
        : [...visible, i].sort((a, b) => a - b);
    },
  });
  // A turn is one tall row that grows at its end. Compensate the scroll only for
  // rows wholly above the view, or reading earlier work drifts while a turn streams.
  virtual.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
    item.end <= (instance.scrollOffset ?? 0);
  const total = virtual.getTotalSize();
  const items = virtual.getVirtualItems();
  // An edited message stays pinned until the next turn; its track spans its own.
  const trackEnd = (index: number) => {
    const next = sendIndexes.find((i) => i > index);
    return next === undefined
      ? total
      : (virtual.measurementsCache[next]?.start ?? total);
  };
  useEffect(() => {
    setEditingId(null);
    setPinned(true);
  }, [conversation?.id]);
  // A find jump is a reader scroll too. The streaming glide must not undo it.
  useEffect(() => {
    const e = parent.current;
    if (searching) setPinned(false);
    else if (e && e.scrollHeight - e.scrollTop - e.clientHeight < 100) setPinned(true);
  }, [searching]);
  // Rows settle their measured height without a scroll event; re-check each render.
  useEffect(measureEnd);
  // Earlier and later records arrive by themselves; what is read holds still.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const paging = useTimelinePaging({
    scroller: parent,
    store: client,
    anchors: "[data-anchor-id],[data-item-id]",
    holdsPosition: () => !(pinned.current && client.live.get()),
    onMoved: (top) => (lastTop.current = top),
    virtual: {
      list: ".runtime-rows",
      start: (id) =>
        virtual.measurementsCache[
          rowsRef.current.findIndex((row) => row.id === id)
        ]?.start,
    },
  });
  useEffect(() => {
    // The turn that streams is followed frame by frame; anything else lands at
    // once: new records, and rows settling their measured height at the end.
    if (pinned.current && live && !following)
      parent.current?.scrollTo({ top: total + 300 });
    measureEnd();
  }, [total, ids, live, following]);
  // Back where the reader was: on the same row, when it is among the records read;
  // otherwise at the end, as any chat opens. Kept once it is settled, as they read.
  const placing = useRef(place);
  placing.current = place;
  const placed = useRef(!place?.initial),
    saving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const initial = placing.current?.initial;
    if (placed.current || !initial || !rows.length) return;
    placed.current = true;
    // A card is found by its item id, whatever band holds it now and wherever it wrapped.
    const card = initial.row.startsWith("card:") ? initial.row.slice(5) : undefined;
    const index = card ? rows.findIndex((row) => row.type === "messages" && row.ids.includes(card)) : rows.findIndex((row) => row.id === initial.row);
    if (index < 0) return;
    setPinned(false);
    virtual.scrollToIndex(index, { align: "start" });
    requestAnimationFrame(() => {
      const e = parent.current,
        start = virtual.measurementsCache[index]?.start;
      if (!e || start === undefined) return;
      const at = card ? e.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(card)}"]`) : null;
      e.scrollTop = (at ? at.getBoundingClientRect().top - e.getBoundingClientRect().top + e.scrollTop : start) + initial.offset;
      lastTop.current = e.scrollTop;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
  useEffect(() => () => clearTimeout(saving.current), []);
  const remember = () => {
    if (!placing.current || !placed.current) return;
    clearTimeout(saving.current);
    saving.current = setTimeout(() => {
      const e = parent.current;
      if (!e) return;
      const top = e.scrollTop,
        item = pinned.current ? undefined : virtual.getVirtualItems().find((v) => v.end > top),
        row = item && rowsRef.current[item.index];
      // In a band, the first card still in view, by its item id and its own offset.
      if (row?.type === "messages") {
        const box = e.getBoundingClientRect().top - e.scrollTop;
        const cards = [...e.querySelectorAll<HTMLElement>(`[data-index="${item!.index}"] [data-item-id]`)];
        const seen = cards.find((c) => c.getBoundingClientRect().bottom - box > top);
        if (seen) return placing.current?.onChange({ row: `card:${seen.dataset.itemId}`, offset: Math.round(top - (seen.getBoundingClientRect().top - box)) });
      }
      placing.current?.onChange(item && row ? { row: row.id, offset: Math.round(top - item.start) } : null);
    }, 250);
  };
  return (
    <>
      <div
        className="chat-scroll"
        ref={parent}
        tabIndex={0}
        aria-label={t("chat.transcript.conversationTimeline")}
        // Visual blocks stay stills while the view follows a streaming turn.
        data-following={(following && live) || undefined}
        onPointerDownCapture={(event) => {
          if ((event.target as HTMLElement).closest("button[aria-expanded]"))
            setPinned(false);
          // A dragged scrollbar reports no wheel: stop holding the anchor.
          if (event.target === parent.current) {
            dragging.current = true;
            paging.release();
          }
        }}
        onKeyDownCapture={(event) => {
          if (
            ["Enter", " "].includes(event.key) &&
            (event.target as HTMLElement).closest("button[aria-expanded]")
          )
            setPinned(false);
          if (
            SCROLL_KEYS.has(event.key) &&
            !(event.target as HTMLElement).closest(
              "input, textarea, [contenteditable]",
            )
          )
            read();
          if (event.target === parent.current) paging.release();
        }}
        onWheel={(event) => {
          read();
          paging.onWheel(event.deltaY);
        }}
        onTouchMove={read}
        onPointerOver={(event) => {
          overFrame.current = /^(?:IFRAME|WEBVIEW)$/.test((event.target as HTMLElement).tagName);
        }}
        onPointerLeave={() => (overFrame.current = false)}
        onScroll={() => {
          const e = parent.current!;
          const moved = e.scrollTop - lastTop.current;
          lastTop.current = e.scrollTop;
          // Only the reader scrolls up; growth below the view never unpins it.
          if (!searching && e.scrollHeight - e.scrollTop - e.clientHeight < 100)
            setPinned(true);
          else if (
            moved < -1 &&
            (dragging.current ||
              overFrame.current ||
              performance.now() - reading.current < 400)
          )
            setPinned(false);
          measureEnd();
          paging.onScroll();
          remember();
        }}
      >
        <div className="message-list runtime-timeline">
          {conversation?.forkOperationId && <ForkRecovery client={client} operationId={conversation.forkOperationId} onReady={onFork} />}
          {conversation?.imported && <ImportedBanner client={client} conversation={conversation} onOpen={onFork} />}
          {before !== null && (
            <HistoryEdge
              loading={paging.loading === "older"}
              label={t("chat.transcript.loadingEarlierActivity")}
            />
          )}
          <div
            className="runtime-rows"
            style={{ height: total, position: "relative", width: "100%" }}
          >
            {items.map((row) =>
              rows[row.index]!.type === "user" ? (
                // Native sticky needs a real layout position and a tall parent:
                // the track is placed with `top`, the message inside is measured.
                // Only a message being edited pins, so only its track is tall.
                <div
                  key={row.key}
                  data-anchor-id={row.key}
                  className="user-turn-track"
                  data-editing={editingId === rows[row.index]!.id || undefined}
                  style={{
                    top: row.start,
                    height:
                      editingId === rows[row.index]!.id
                        ? Math.max(row.size, trackEnd(row.index) - row.start)
                        : row.size,
                  }}
                >
                  <div
                    data-index={row.index}
                    ref={virtual.measureElement}
                    className="user-turn-pin"
                  >
                    <UserMessage
                      client={client}
                      conversation={conversation}
                      cell={client.items.get(rows[row.index]!.id)!}
                      editing={editingId === rows[row.index]!.id}
                      onEdit={setEditingId}
                      onClose={closeEdit}
                      onFork={onFork}
                    />
                  </div>
                </div>
              ) : rows[row.index]!.type === "messages" ? (
                // A band's id changes when an earlier card joins it: what holds the reading place is
                // its cards' item ids (`data-item-id`), never the band's (§7 u).
                <div
                  key={row.key}
                  data-index={row.index}
                  ref={virtual.measureElement}
                  style={{
                    position: "absolute",
                    top: row.start,
                    left: 0,
                    width: "100%",
                  }}
                >
                  <MessageBand
                    client={client}
                    row={rows[row.index] as Extract<(typeof rows)[number], { type: "messages" }>}
                    disclosures={disclosures}
                    latest={latestSent}
                    onOpen={onFork}
                  />
                </div>
              ) : (
                <div
                  key={row.key}
                  data-anchor-id={row.key}
                  data-index={row.index}
                  ref={virtual.measureElement}
                  style={{
                    position: "absolute",
                    top: row.start,
                    left: 0,
                    width: "100%",
                  }}
                >
                  <WorkLog
                    client={client}
                    view={view}
                    onFork={onFork}
                    lastSegment={places[row.index]!.lastSegment}
                    edge={places[row.index]!.edge}
                    latest={places[row.index]!.latest}
                    row={
                      rows[row.index] as Extract<
                        (typeof rows)[number],
                        { type: "work" }
                      >
                    }
                    disclosures={disclosures}
                    partial={places[row.index]!.partial}
                  />
                </div>
              ),
            )}
          </div>
          {!ids.length && (
            <div className="timeline-empty">{t("chat.transcript.noMessagesYet")}</div>
          )}
          <div
            className="timeline-foot"
            data-at-end={(atEnd && live) || undefined}
          >
            <div className="timeline-fade" />
            <button
              type="button"
              className="jump-latest"
              aria-label={t("chat.transcript.scrollToLatest")}
              tabIndex={atEnd && live ? -1 : 0}
              onClick={() => {
                setPinned(true);
                if (!client.live.get()) {
                  // The window slid away from the tail: bring the tail back.
                  void client
                    .latest()
                    .catch((error) => client.error.set(String(error)));
                  return;
                }
                // The virtualizer settles unmeasured rows; then include the padding.
                virtual.scrollToIndex(rows.length - 1, { align: "end" });
                requestAnimationFrame(() =>
                  parent.current?.scrollTo({
                    top: parent.current.scrollHeight,
                  }),
                );
              }}
            >
              <Icon name="arrowDown" />
            </button>
          </div>
          <TranscriptNudge client={client} />
        </div>
      </div>
    </>
  );
}
