/**
 * The hover preview of a turn card's file (design §6, video-card-hover.md
 * §3–8): one popover per card, in a portal, over the chat. It shows the file's
 * change with one line of context, in the same renderer and metrics as the
 * Revisione tab, under a header with the full path and the counts.
 *
 * The card decides when it is open and which row it follows (its timers live
 * there); this module does the Pierre side: fetching, parsing and highlighting
 * a preview ahead of time (`preparePreview`), and showing it without a frame
 * of skeleton or uncoloured text. A new file is mounted hidden next to the one
 * on screen and swapped in, re-anchored, once it is highlighted, so the
 * popover never goes empty and never flashes (Codex shows one uncoloured frame
 * on a cold switch, §5; the pool's cache avoids it here).
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { Client } from "@cadrega/client";
import type { DiffScope, ReviewFile } from "@cadrega/contracts";
import type { FileDiffMetadata } from "@pierre/diffs";
import { useT } from "../i18n";
import { acquireCodePool, getCodePool, primeDiff } from "./CodePool";
import { ReviewCodeView, type CodeSurfaceOptions } from "./ReviewCodeView";
import { parseReviewPatch, toDiffItem } from "./pierre";
import { PREVIEW_GEOMETRY, placePreview, previewBodyHeight, slicePatch } from "./previewGeometry";
import {
  ReviewRequestCancelled,
  isReviewCancel,
  reviewFileKey,
  reviewStore,
  type PatchPriority,
} from "./reviewStore";
import "./diff-preview.css";

/** `review.patch` context of the preview: Codex shows one line around each change. */
export const PREVIEW_CONTEXT = 1;
/** What a card knows about its comparison. */
export interface PreviewSource {
  client: Client;
  scope: DiffScope;
  summaryKey: string;
}
/** A row's preview, ready to paint: null diff for a file with no text change. */
export interface PreparedPreview {
  file: ReviewFile;
  fileDiff: FileDiffMetadata | null;
  /** The patch could not be read: a line of text says so. */
  failed?: boolean;
}

/**
 * Starts the highlighting workers (themes, grammars, wasm) without
 * highlighting anything, while the pointer is over a card: the first preview
 * of the session then pays none of it after its 700 ms delay. The pool stays
 * warm for its idle time and closes if nothing uses it.
 */
export function warmPreview(): Promise<void> {
  const { pool, release } = acquireCodePool();
  return pool.initialize().catch(() => {}).finally(release);
}

/**
 * A fetched patch as the preview shows it: its first rows only (a large file
 * is parsed and highlighted as far as a preview can show), null when it has
 * no hunk to draw. A cut patch has its own parse and highlight entries.
 */
function parsePreview(source: PreviewSource, file: ReviewFile, text: string) {
  const key = reviewStore(source.client).patchKey(source.scope, source.summaryKey, file, PREVIEW_CONTEXT);
  const slice = slicePatch(text);
  const fileDiff =
    parseReviewPatch(
      slice.text,
      slice.sliced ? `${key}\0slice` : key,
      `u${PREVIEW_CONTEXT}${slice.sliced ? "s" : ""}`,
    ).files[0] ?? null;
  return fileDiff?.hunks.length ? fileDiff : null;
}

/**
 * Fetches, parses and highlights a file's preview into the shared caches, so
 * the popover opens coloured (hover intent, and the first rows when the
 * pointer enters the card). Every step is cached by content: calling it again
 * for a ready file costs a map lookup. An abort before the highlight skips it:
 * a row the pointer only crossed must not take a worker from the one it rests on.
 */
export async function preparePreview(
  source: PreviewSource,
  file: ReviewFile,
  priority: PatchPriority,
  signal?: AbortSignal,
): Promise<PreparedPreview> {
  const patch = await reviewStore(source.client).patch(source.scope, source.summaryKey, file, {
    context: PREVIEW_CONTEXT,
    priority,
    signal,
  });
  if (signal?.aborted) throw new ReviewRequestCancelled("aborted");
  const fileDiff = parsePreview(source, file, patch.text);
  if (fileDiff) await primeDiff(fileDiff);
  return { file, fileDiff };
}
/** The same, when everything is already cached: the first frame needs no wait. */
function preparedNow(source: PreviewSource, file: ReviewFile): PreparedPreview | null {
  const patch = reviewStore(source.client).peekPatch(source.scope, source.summaryKey, file, PREVIEW_CONTEXT);
  if (!patch) return null;
  const fileDiff = parsePreview(source, file, patch.text);
  if (!fileDiff) return { file, fileDiff: null };
  return getCodePool()?.getDiffResultCache(fileDiff) ? { file, fileDiff } : null;
}

/**
 * The window, less the tool panel when it is open beside the chat: a browser
 * page there is a native view that would paint over the popover's overhang.
 * The chat's column is App's #agents, the panel the rest of #workspace. The
 * sidebar is ordinary DOM and does not bound it: the spec's 48 px overhang
 * (§4.2, limited by the window) would otherwise shrink on every preview to
 * the ~20 px between the transcript and the column's left edge.
 */
function previewBounds(card: HTMLElement) {
  let left = 0,
    right = window.innerWidth;
  const column = card.closest("#agents"),
    workspace = column?.parentElement;
  if (column && workspace) {
    const c = column.getBoundingClientRect(),
      w = workspace.getBoundingClientRect();
    if (c.right < w.right - 1) right = Math.min(right, c.right);
    if (c.left > w.left + 1) left = Math.max(left, c.left);
  }
  return { left, right, height: window.innerHeight };
}

const SURFACE: CodeSurfaceOptions = { separators: "simple", header: false, flush: true };

interface Layer {
  /** The file and the parsed object: a new answer for the same file is a new layer. */
  id: string;
  target: string;
  prepared: PreparedPreview;
  row: HTMLElement;
  /** Highlighted and on screen; the others wait hidden. */
  ready: boolean;
}
let layers = 0;

export interface DiffPreviewCardProps extends PreviewSource {
  /** The row the preview follows; it re-anchors when the new file is shown. */
  file: ReviewFile;
  row: HTMLElement;
  /** The card, which the popover is centred on. */
  card: HTMLElement;
  onPointerEnter?(): void;
  onPointerLeave?(): void;
  /** The row it belongs to moved under it (the chat scrolled): close it. */
  onDismiss?(): void;
}

export function DiffPreviewCard({
  client,
  scope,
  summaryKey,
  file,
  row,
  card,
  onPointerEnter,
  onPointerLeave,
  onDismiss,
}: DiffPreviewCardProps) {
  const t = useT();
  const [stack, setStack] = useState<Layer[]>([]);
  const source = useRef<PreviewSource>({ client, scope, summaryKey });
  source.current = { client, scope, summaryKey };

  // A new target: prepared (usually already, from hover intent), then mounted
  // hidden beside the shown one, which stays until the new one is coloured.
  const target = reviewFileKey(file);
  useEffect(() => {
    const controller = new AbortController();
    const place = (prepared: PreparedPreview) =>
      setStack((current) => {
        const shown = current.find((layer) => layer.ready);
        if (shown?.target === target && shown.prepared.fileDiff === prepared.fileDiff)
          return [{ ...shown, row }];
        const next: Layer = {
          id: `${++layers}`,
          target,
          prepared,
          row,
          // Text without a diff shows at once; a diff waits for its colours.
          ready: !prepared.fileDiff,
        };
        if (next.ready) return [next];
        return shown ? [shown, next] : [next];
      });
    const hit = preparedNow(source.current, file);
    if (hit) place(hit);
    else
      preparePreview(source.current, file, "hover", controller.signal).then(
        (prepared) => {
          if (!controller.signal.aborted) place(prepared);
        },
        (error) => {
          if (isReviewCancel(error) || controller.signal.aborted) return;
          console.warn("Diff preview failed", error);
          place({ file, fileDiff: null, failed: true });
        },
      );
    return () => controller.abort();
    // The file's identity is `target`; `file` is read for its fields only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, row, summaryKey]);

  // Placed from the layer on screen, or, before there is one, from the layer
  // being highlighted, so it renders at its real size while still hidden.
  const shown = stack.find((layer) => layer.ready);
  const lead = shown ?? stack[0];
  const leadHeight = previewBodyHeight(lead?.prepared.fileDiff ?? null);
  const [box, setBox] = useState<ReturnType<typeof placePreview> | null>(null);
  const leadRow = lead?.row;
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useLayoutEffect(() => {
    if (!leadRow) return;
    /** Where the row was when the popover was last placed on it. */
    let anchor: DOMRect | undefined;
    const place = () => {
      // A row the card no longer shows (another page of files) measures as
      // zeros: the popover stays where it was until the card closes it.
      if (!leadRow.isConnected) return;
      anchor = leadRow.getBoundingClientRect();
      const next = placePreview(card.getBoundingClientRect(), anchor, leadHeight, previewBounds(card));
      setBox((current) =>
        current &&
        current.left === next.left &&
        current.top === next.top &&
        current.width === next.width &&
        current.height === next.height &&
        current.side === next.side
          ? current
          : next,
      );
    };
    place();
    // The chat column moves or narrows without a scroll or a window resize
    // (the sidebar, a tool panel opening beside the chat): the popover follows
    // its row and keeps out of the panel, where a native page would cover it.
    const column = card.closest("#agents");
    const observer = new ResizeObserver(place);
    for (const node of [card, column, column?.parentElement])
      if (node instanceof Element) observer.observe(node);
    // A scroll closes it only when it moved the row (the reader scrolled the
    // chat, §5): a scroll elsewhere, or the chat keeping its place while a
    // turn finishes, leaves it open. Scrolls do not bubble: caught on the way
    // down, measured once per frame.
    let frame = 0;
    const check = () => {
      frame = 0;
      if (!anchor) return;
      const now = leadRow.getBoundingClientRect();
      if (!leadRow.isConnected || Math.abs(now.top - anchor.top) > 0.5 || Math.abs(now.left - anchor.left) > 0.5)
        dismiss.current?.();
    };
    const onScroll = (event: Event) => {
      const node = event.target;
      if (node instanceof Element && node.closest(".diff-preview")) return;
      frame ||= requestAnimationFrame(check);
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [lead?.id, leadRow, card, leadHeight]);

  // Clicking in the preview focuses its scroller; when it closes, the focus
  // goes back where it was (the composer), not to the page's body. The layer
  // that took the focus may go first (the preview followed another row and
  // dropped it): the focus then fell to the body, and still belongs here.
  const rootRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  /** The focus is in the preview, or fell out of it with nowhere else to go. */
  const holdsFocus = useRef(false);
  const noteFocus = (candidate: EventTarget | null) => {
    if (returnFocus.current || !(candidate instanceof HTMLElement)) return;
    if (candidate === document.body || rootRef.current?.contains(candidate)) return;
    returnFocus.current = candidate;
  };
  const leaveFocus = (next: EventTarget | null) => {
    // Focus given to something else on the page is the reader's choice.
    if (!(next instanceof Node) || rootRef.current?.contains(next)) return;
    holdsFocus.current = false;
    returnFocus.current = null;
  };
  useLayoutEffect(() => {
    // A press anywhere else hands the focus on (or drops it on purpose).
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) leaveFocus(event.target);
    };
    document.addEventListener("pointerdown", onDown, { capture: true });
    return () => {
      document.removeEventListener("pointerdown", onDown, { capture: true });
      // Runs before the portal leaves the page: the focus is still inside it.
      const root = rootRef.current,
        back = returnFocus.current,
        active = document.activeElement;
      if (!root || !back?.isConnected) return;
      const lost = holdsFocus.current && (!active || active === document.body);
      if (lost || root.contains(active)) back.focus({ preventScroll: true });
    };
  }, []);

  const markReady = (id: string) =>
    setStack((current) => {
      const next = current.find((layer) => layer.id === id);
      return next ? [{ ...next, ready: true }] : current;
    });

  if (!lead || !box) return null;
  const g = PREVIEW_GEOMETRY;
  const body = box.height - g.border * 2 - g.header - g.rule;
  const style: CSSProperties = {
    left: box.left,
    top: box.top,
    width: box.width,
    height: box.height,
  };
  const { path, previousPath, additions, deletions } = lead.prepared.file;
  return createPortal(
    <div
      className="diff-preview"
      data-side={box.side}
      data-pending={shown ? undefined : ""}
      // Not "dialog": chatOverlay.ts takes a dialog for a modal layer and hides
      // the native pages under it, which a hover must not do.
      role="tooltip"
      // Belongs to the chat that opened it: the floating chat stays open and the
      // view over a native page keeps its room while the pointer is on it.
      data-popover-keep=""
      aria-hidden={shown ? undefined : true}
      aria-label={t("code.diff.previewAria", { path })}
      ref={rootRef}
      style={style}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerDownCapture={() => noteFocus(document.activeElement)}
      onFocusCapture={(event) => {
        noteFocus(event.relatedTarget);
        holdsFocus.current = true;
      }}
      onBlurCapture={(event) => leaveFocus(event.relatedTarget)}
    >
      <div className="diff-preview__header">
        <span className="diff-preview__path" title={previousPath ? `${previousPath} → ${path}` : path}>
          <bdi>
            {previousPath && <span className="diff-preview__previous">{previousPath} → </span>}
            {path}
          </bdi>
        </span>
        {additions !== null && deletions !== null && (
          <span className="diff-preview__counts">
            <span className="is-added">+{additions}</span>
            <span className="is-deleted">-{deletions}</span>
          </span>
        )}
      </div>
      <div className="diff-preview__body" style={{ height: body }}>
        {stack.map((layer) => (
          <PreviewBody
            key={layer.id}
            layer={layer}
            height={
              layer === lead ? body : Math.min(body, previewBodyHeight(layer.prepared.fileDiff))
            }
            onReady={markReady}
          />
        ))}
      </div>
    </div>,
    document.body,
  );
}

function PreviewBody({
  layer,
  height,
  onReady,
}: {
  layer: Layer;
  height: number;
  onReady(id: string): void;
}) {
  const t = useT();
  const { fileDiff, file } = layer.prepared;
  // One item per file object: CodeView keeps its DOM while the object is the same.
  const [items] = useState(() => (fileDiff ? [toDiffItem(fileDiff)] : []));
  return (
    <div
      className="diff-preview__layer"
      data-hidden={layer.ready ? undefined : ""}
      style={{ height }}
    >
      {fileDiff ? (
        <ReviewCodeView items={items} surface={SURFACE} onReady={() => onReady(layer.id)} />
      ) : (
        <p className="diff-preview__empty">
          {layer.prepared.failed
            ? t("code.diff.previewUnavailable")
            : file.binary
              ? t("code.diff.binaryFile")
              : t("code.diff.noTextChanges")}
        </p>
      )}
    </div>
  );
}
