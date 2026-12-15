import { t, tPlural, useLocale, useT } from "./i18n";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import NumericText from "@numeric-text/react";
import type { Attachment, StashEntry } from "@cadrega/contracts";
import { Client } from "@cadrega/client";
import { Icon } from "./ui";
import { Popover } from "./Popover";
import { menuBounds } from "./menuBounds";
import { stashAge } from "./stashAge";
import {
  stashContentY,
  stashDragStarted,
  stashInsertionIndex,
  stashInsertionLine,
  type StashBand,
} from "./stashReorder";
import "./stash.css";

/** On the right edge of what it opens from, nine rows and a half: the last one says it scrolls. */
const PANEL_WIDTH = 440,
  PANEL_HEIGHT = 366;
/** Tiles a row shows before the rest collapse into "+N". */
const ROW_TILES = 2;
/** The hover card, on Cadrega-2's constants; its 520px ceiling at this scale. */
const PREVIEW_OPEN_MS = 380,
  PREVIEW_CLOSE_MS = 120,
  PREVIEW_GAP = 8,
  PREVIEW_MARGIN = 8,
  PREVIEW_MAX_HEIGHT = 624;
const IMAGE = /^image\/(png|jpeg|gif|webp)$/;
const untitledLabel = () => t("composer.stashPanel.noText");
const shortcut = () =>
  /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘S" : "Ctrl+S";

/** The count: a segment of the model's pill in a chat, a chip of the bar in a new one. Absent at zero. */
export function StashPill({
  count,
  open,
  inTray,
  onOpen,
  onClose,
}: {
  count: number;
  open: boolean;
  /** A chip of the new chat's bar, rather than a segment of the model's pill. */
  inTray: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const t = useT();
  // The panel closes itself on the press, so the click that follows must not reopen it.
  const wasOpen = useRef(false);
  return (
    <button
      type="button"
      className={inTray ? "cb-chip stash-chip" : "stash-pill"}
      aria-label={t("composer.stashPanel.showNotes")}
      aria-haspopup="dialog"
      aria-expanded={open}
      title={stashCountWords(count)}
      // The textarea keeps the focus: the next ⌘S still lands in the composer.
      onPointerDown={(e) => {
        e.preventDefault();
        wasOpen.current = open;
      }}
      onClick={() => {
        if (open) onClose();
        else if (!wasOpen.current) onOpen();
        wasOpen.current = false;
      }}
    >
      <Icon name="stash" />
      <span className={inTray ? "cb-label" : "stash-pill__count"}>
        <NumericText value={count} respectMotionPreference />
      </span>
    </button>
  );
}

/** The button's words under the pointer: «Notes» with none, else how many. */
export function stashCountWords(count: number) {
  return count === 0 ? t("composer.stashPanel.notes") : tPlural("composer.stashPanel.note", count);
}

/** One line whatever the prompt's own breaks, so every row keeps one height. */
export function stashSnippet(text: string) {
  const line = text.trim().replace(/\s+/g, " ");
  return line.length > 90
    ? line.slice(0, 90).replace(/[\uD800-\uDBFF]$/, "") + "…"
    : line;
}

/** A row's place on screen, and the panel's bottom edge the card stays above. */
interface PreviewAnchor {
  id: string;
  top: number;
  left: number;
  right: number;
  floor: number;
}
/**
 * Left of the row; right of it only when the left has no room and the right
 * does; then clamped into the viewport. Level with the row's top, lifted to stay
 * above the panel's bottom edge.
 */
export function stashPreviewPosition(
  anchor: Omit<PreviewAnchor, "id">,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  const beside = anchor.left - PREVIEW_GAP - card.width,
    flipped = anchor.right + PREVIEW_GAP,
    left =
      beside < PREVIEW_MARGIN &&
      flipped + card.width + PREVIEW_MARGIN <= viewport.width
        ? flipped
        : beside,
    floor = Math.min(anchor.floor, viewport.height);
  return {
    left: Math.min(
      Math.max(PREVIEW_MARGIN, left),
      Math.max(PREVIEW_MARGIN, viewport.width - card.width - PREVIEW_MARGIN),
    ),
    top: Math.min(
      Math.max(PREVIEW_MARGIN, anchor.top),
      Math.max(PREVIEW_MARGIN, floor - card.height - PREVIEW_MARGIN),
    ),
  };
}

const extension = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .match(/\.([a-z0-9]{1,5})$/)?.[1] ?? "file";

/**
 * An attachment in miniature: the image, a blank tile while it loads, a dashed
 * cross once its bytes are gone, or the extension for anything else. A broken
 * tile never stands in the way of restoring the text.
 */
export function StashTile({
  file,
  url,
  large = false,
  onMissing,
}: {
  file: Attachment;
  url?: string;
  large?: boolean;
  /** The bytes are gone: the panel keeps them out of a restore. */
  onMissing?: (id: string) => void;
}) {
  const t = useT();
  const [state, setState] = useState<"loading" | "image" | "unavailable">(
    "loading",
  );
  const className = `stash-tile${large ? " stash-tile--large" : ""}`;
  if (!url || !IMAGE.test(file.type))
    return (
      <span className={className} data-tile-state="label" title={file.name}>
        {extension(file.name)}
      </span>
    );
  if (state === "unavailable")
    return (
      <span
        className={className}
        data-tile-state="unavailable"
        title={t("composer.stashPanel.fileUnavailable", { name: file.name })}
        aria-label={t("composer.stashPanel.fileUnavailableWithValue", { name: file.name })}
      >
        <Icon name="close" />
      </span>
    );
  return (
    <span className={className} data-tile-state={state} title={file.name}>
      <img
        src={url}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={() => setState("image")}
        onError={() => {
          setState("unavailable");
          onMissing?.(file.id);
        }}
      />
    </span>
  );
}

export function StashRow({
  entry,
  now,
  url,
  active = false,
  dragging = false,
  register,
  onRestore,
  onArchive,
  onMissing,
  events,
}: {
  entry: StashEntry;
  now: number;
  url: (id: string) => string | undefined;
  active?: boolean;
  dragging?: boolean;
  register?: (row: HTMLDivElement | null) => void;
  onRestore: () => void;
  onArchive: () => void;
  onMissing?: (id: string) => void;
  events?: {
    onPointerDown(e: ReactPointerEvent<HTMLDivElement>): void;
    onPointerMove(e: ReactPointerEvent<HTMLDivElement>): void;
    onPointerUp(e: ReactPointerEvent<HTMLDivElement>): void;
    onPointerCancel(e: ReactPointerEvent<HTMLDivElement>): void;
    onPointerEnter(e: ReactPointerEvent<HTMLDivElement>): void;
    onPointerLeave(): void;
    onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>): void;
  };
}) {
  const t = useT();
  const label =
      useMemo(() => stashSnippet(entry.text), [entry.text]) || untitledLabel(),
    tiles = entry.attachments.slice(0, ROW_TILES),
    more = entry.attachments.length - tiles.length;
  return (
    <div
      ref={register}
      className="stash-row"
      role="button"
      tabIndex={0}
      aria-label={t("composer.stashPanel.restore", { label })}
      data-stash-row={entry.id}
      data-has-media={tiles.length ? "true" : "false"}
      data-dragging={dragging || undefined}
      data-keyboard-active={active || undefined}
      onClick={onRestore}
      {...events}
    >
      <span className="stash-row__preview" data-untitled={label === untitledLabel() || undefined}>
        {label}
      </span>
      <span className="stash-row__age">{stashAge(entry.savedAt, now)}</span>
      {tiles.length > 0 && (
        <span className="stash-row__media">
          {tiles.map((file) => (
            <StashTile
              key={file.id}
              file={file}
              url={url(file.id)}
              onMissing={onMissing}
            />
          ))}
          {more > 0 && <span className="stash-row__overflow">+{more}</span>}
        </span>
      )}
      <button
        type="button"
        className="stash-row__archive"
        aria-label={t("composer.stashPanel.archive")}
        title={t("composer.stashPanel.archive")}
        onClick={(e) => {
          e.stopPropagation();
          onArchive();
        }}
      >
        <Icon name="archive" />
      </button>
    </div>
  );
}

/** The whole prompt and every attachment, beside the panel, before it is taken back. */
function StashPreview({
  entry,
  anchor,
  url,
  onEnter,
  onLeave,
  onMissing,
}: {
  entry: StashEntry;
  anchor: PreviewAnchor;
  url: (id: string) => string | undefined;
  onEnter: () => void;
  onLeave: () => void;
  onMissing: (id: string) => void;
}) {
  useLocale();
  const card = useRef<HTMLDivElement>(null),
    [position, setPosition] = useState<{ left: number; top: number } | null>(
      null,
    );
  useLayoutEffect(() => {
    const el = card.current;
    // Layout sizes: the entry animation scales the box it would otherwise report.
    if (el)
      setPosition(
        stashPreviewPosition(
          anchor,
          { width: el.offsetWidth, height: el.offsetHeight },
          // The room the panel has (menuBounds.ts): what of the page shows.
          (() => {
            const b = menuBounds(el.closest(".stash-panel"));
            return { width: b.right, height: b.bottom };
          })(),
        ),
      );
  }, [anchor, entry.id]);
  const text = entry.text.trim();
  // Outside the front-only rule: a card of the stash panel, closed with it when its footer is parked (Composer.tsx).
  return createPortal(
    <div
      ref={card}
      className="stash-preview"
      role="tooltip"
      // Part of the panel: pointing or clicking here must not close it.
      data-popover-keep=""
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        maxHeight: Math.max(
          96,
          Math.min(PREVIEW_MAX_HEIGHT, anchor.floor - PREVIEW_MARGIN * 2),
        ),
        // Hidden until placed, so it never flashes at the corner first.
        visibility: position ? "visible" : "hidden",
      }}
    >
      <p className="stash-preview__text">{text || untitledLabel()}</p>
      {entry.attachments.length > 0 && (
        <div className="stash-preview__media">
          {entry.attachments.map((file) => (
            <StashTile
              key={file.id}
              file={file}
              url={url(file.id)}
              onMissing={onMissing}
              large
            />
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}

interface Drag {
  id: string;
  pointer: number;
  x: number;
  y: number;
  bands: StashBand[];
  listTop: number;
  active: boolean;
  index: number;
}

/**
 * The Notes (what ⌘S put aside), over the composer's right edge, or over its bar in a new chat. A click takes a note back
 * into the composer; the row leaves the list. Rows reorder by dragging or with
 * Alt+↑/↓, and archive from the button that appears on hover.
 */
export function StashPanel({
  client,
  entries,
  composer,
  anchor,
  onRestore,
  onArchive,
  onMove,
  onClose,
}: {
  client: Client;
  entries: StashEntry[];
  /** What the panel sits over: the composer, or the bar on top of it. */
  composer: HTMLElement;
  /** Its textarea: where focus returns when the panel is dismissed. */
  anchor: HTMLElement;
  /** `missing` holds the attachments whose tiles found no file behind them. */
  onRestore: (id: string, missing: ReadonlySet<string>) => void;
  onArchive: (id: string) => void;
  onMove: (id: string, index: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  const list = useRef<HTMLDivElement>(null),
    rows = useRef(new Map<string, HTMLDivElement>()),
    // A drag ends in a click on the row it started from; that click is not a restore.
    swallow = useRef(false),
    refocus = useRef<string | null>(null),
    missing = useRef(new Set<string>()),
    openTimer = useRef<ReturnType<typeof setTimeout>>(undefined),
    closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [now, setNow] = useState(Date.now),
    [drag, setDrag] = useState<Drag | null>(null),
    [preview, setPreview] = useState<PreviewAnchor | null>(null),
    [active, setActive] = useState<string | null>(null);
  const dragging = !!drag?.active,
    ids = entries.map((entry) => entry.id),
    url = useCallback(
      (id: string) => client.transport.attachmentURL?.(id),
      [client],
    ),
    lost = useCallback((id: string) => missing.current.add(id), []);

  // Ages move on while the panel is open, and only then.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const cancelPreview = useCallback(() => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
    setPreview(null);
  }, []);
  const keepPreview = () => clearTimeout(closeTimer.current);
  const leavePreview = () => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setPreview(null), PREVIEW_CLOSE_MS);
  };
  useEffect(() => cancelPreview, [cancelPreview]);
  // A card beside a row in flight is noise, and its rectangle is already stale.
  useEffect(() => {
    if (dragging) cancelPreview();
  }, [dragging, cancelPreview]);
  const place = (id: string, row: HTMLElement): PreviewAnchor => {
    const r = row.getBoundingClientRect();
    return {
      id,
      top: r.top,
      left: r.left,
      right: r.right,
      floor:
        row.closest(".stash-panel")?.getBoundingClientRect().bottom ??
        innerHeight,
    };
  };

  // Another composer can take the dragged or highlighted entry mid-gesture.
  useEffect(() => {
    if (drag && !ids.includes(drag.id)) setDrag(null);
    if (active && !ids.includes(active)) setActive(null);
  });

  useEffect(() => {
    if (!dragging) return;
    const { userSelect, cursor } = document.body.style;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";
    return () => {
      document.body.style.userSelect = userSelect;
      document.body.style.cursor = cursor;
    };
  }, [dragging]);

  const activate = (id: string) => {
    const row = rows.current.get(id);
    if (!row) return;
    cancelPreview();
    setActive(id);
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: "nearest" });
    setPreview(place(id, row));
  };
  // ↑/↓ walk the rows, showing each one's card at once. Only inside the panel:
  // in the textarea the arrows still move the caret.
  useEffect(() => {
    if (dragging) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target?.closest(".stash-panel") || !entries.length) return;
      const current =
          target.closest<HTMLElement>("[data-stash-row]")?.dataset.stashRow ??
          active,
        i = entries.findIndex((entry) => entry.id === current),
        step = e.key === "ArrowDown" ? 1 : entries.length - 1,
        next =
          i < 0
            ? e.key === "ArrowDown"
              ? 0
              : entries.length - 1
            : (i + step) % entries.length;
      e.preventDefault();
      activate(entries[next]!.id);
    };
    // Outside the front-only rule: the panel is closed by the composer when its footer is parked, and these keys act only inside it.
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });
  // A row moved with Alt+↑/↓ keeps the focus, and its card follows it.
  useLayoutEffect(() => {
    const id = refocus.current;
    refocus.current = null;
    if (id && rows.current.has(id)) activate(id);
  }, [entries]);

  const restore = (id: string) => {
    if (swallow.current) {
      swallow.current = false;
      return;
    }
    onRestore(id, missing.current);
  };
  const rowEvents = (entry: StashEntry, index: number) => ({
    onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
      swallow.current = false;
      // The row is the handle; the archive button inside it is not.
      if (e.button !== 0 || (e.target as Element).closest("button")) return;
      const el = list.current;
      if (!el) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      cancelPreview();
      // Measured once, in the list's content space: see StashBand.
      const bands = entries.flatMap((other) => {
        const row = rows.current.get(other.id);
        return row
          ? [
              {
                id: other.id,
                top: row.offsetTop,
                bottom: row.offsetTop + row.offsetHeight,
              },
            ]
          : [];
      });
      setDrag({
        id: entry.id,
        pointer: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        bands,
        listTop: el.getBoundingClientRect().top,
        active: false,
        index,
      });
    },
    onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
      if (!drag || drag.pointer !== e.pointerId) return;
      if (
        !drag.active &&
        !stashDragStarted(e.clientX - drag.x, e.clientY - drag.y)
      )
        return;
      const at = stashInsertionIndex(
        ids,
        drag.bands,
        stashContentY(e.clientY, drag.listTop, list.current?.scrollTop ?? 0),
        drag.id,
      );
      if (!drag.active || drag.index !== at)
        setDrag({ ...drag, active: true, index: at });
    },
    onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
      if (!drag || drag.pointer !== e.pointerId) return;
      if (drag.active) {
        swallow.current = true;
        // The click, if any, comes in this same gesture; nothing later is swallowed.
        setTimeout(() => (swallow.current = false));
        // Committed by id: an index alone would land wherever the list has shifted.
        onMove(drag.id, drag.index);
      }
      setDrag(null);
    },
    onPointerCancel(e: ReactPointerEvent<HTMLDivElement>) {
      if (drag?.pointer === e.pointerId) setDrag(null);
    },
    onPointerEnter(e: ReactPointerEvent<HTMLDivElement>) {
      if (dragging) return;
      const row = e.currentTarget;
      setActive(null);
      // Moving between rows keeps the current card until the next one is due.
      clearTimeout(closeTimer.current);
      clearTimeout(openTimer.current);
      openTimer.current = setTimeout(
        () => setPreview(place(entry.id, row)),
        PREVIEW_OPEN_MS,
      );
    },
    onPointerLeave: leavePreview,
    onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
      // Keys on the archive button are its own.
      if (e.target !== e.currentTarget) return;
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        const to = index + (e.key === "ArrowUp" ? -1 : 1);
        if (to < 0 || to >= entries.length) return;
        refocus.current = entry.id;
        onMove(entry.id, to);
      } else if (
        (e.key === "Enter" || e.key === " ") &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey
      ) {
        e.preventDefault();
        restore(entry.id);
      }
    },
  });

  const line =
    dragging && drag
      ? stashInsertionLine(ids, drag.bands, drag.index, drag.id)
      : null;
  const previewed = preview && entries.find((entry) => entry.id === preview.id);
  return (
    <Popover
      anchor={anchor}
      fitTo={composer}
      fitWidth={PANEL_WIDTH}
      fitHeight={PANEL_HEIGHT}
      onClose={onClose}
      className="stash-panel"
      label={t("composer.stashPanel.notes")}
    >
      <div className="stash-panel__header">
        <span className="stash-panel__title">
          {t("composer.stashPanel.notes")}
          <small>
            <NumericText value={entries.length} respectMotionPreference />
          </small>
        </span>
        <button
          type="button"
          className="stash-panel__close"
          aria-label={t("composer.stashPanel.closeNotes")}
          onClick={() => {
            onClose();
            anchor.focus({ preventScroll: true });
          }}
        >
          <Icon name="close" />
        </button>
      </div>
      <div ref={list} className="stash-panel__list">
        {line !== null && (
          <div
            className="stash-drop-line"
            style={{ top: line - 1 }}
            aria-hidden="true"
          />
        )}
        {entries.length ? (
          entries.map((entry, index) => (
            <StashRow
              key={entry.id}
              entry={entry}
              now={now}
              url={url}
              active={active === entry.id}
              dragging={dragging && drag?.id === entry.id}
              register={(row) => {
                if (row) rows.current.set(entry.id, row);
                else rows.current.delete(entry.id);
              }}
              onRestore={() => restore(entry.id)}
              onArchive={() => {
                // The row and its button leave; the keyboard stays in the panel.
                list.current
                  ?.closest<HTMLElement>(".stash-panel")
                  ?.focus({ preventScroll: true });
                onArchive(entry.id);
              }}
              onMissing={lost}
              events={rowEvents(entry, index)}
            />
          ))
        ) : (
          <p className="stash-panel__empty">
            {t("composer.stashPanel.youHaventSavedAnythingYetPress")} {shortcut()} {t("composer.stashPanel.inTheComposerToSetANote")}
          </p>
        )}
      </div>
      {preview && previewed && (
        <StashPreview
          entry={previewed}
          anchor={preview}
          url={url}
          onEnter={keepPreview}
          onLeave={leavePreview}
          onMissing={lost}
        />
      )}
    </Popover>
  );
}
