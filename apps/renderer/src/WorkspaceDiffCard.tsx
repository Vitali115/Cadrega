import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import NumericText from "@numeric-text/react";
import type { Client } from "@cadrega/client";
import type { DiffFile, DiffScope, ForkOperation, ReviewFile, Turn } from "@cadrega/contracts";
import { Icon, useCell } from "./ui";
import { DiffNumbers } from "./DiffNumbers";
import { RunFileSummaryDocumentIcon } from "./RunFileSummaryDocumentIcon";
import { splitPath } from "./code/diffPath";
export { splitPath } from "./code/diffPath";
import { reviewFileKey, useReviewSummary } from "./code/reviewStore";
import { workspaceStore } from "./workspaceState";
import { t, tPlural, useT } from "./i18n";
import "./workspace-diff.css";

/**
 * The hover preview is Pierre code in its own chunk: a transcript of finished
 * turns fetches, parses and highlights nothing until someone hovers a card.
 * The chunk's JavaScript alone is loaded when the browser is idle after the
 * first card with files, and at the latest on the first pointer over a card,
 * so the first preview of the session opens at 700 ms like the others.
 *
 * Held as a module, not React.lazy: a lazy component suspends on its first
 * render even when its chunk is already loaded, and React 19 holds a Suspense
 * boundary's content back until 300 ms after its fallback showed, so the first
 * preview of a session opened at ~1 s instead of 700 ms. The open timer waits
 * for the module instead.
 */
type PreviewModule = typeof import("./code/DiffPreviewCard");
let previewModule: PreviewModule | undefined;
let previewLoad: Promise<PreviewModule> | undefined;
/** The preview's module once loaded (the shell's diff island draws the same preview). */
export const previewModuleNow = () => previewModule;
export const loadPreview = () =>
  (previewLoad ??= import("./code/DiffPreviewCard").then(
    (m) => (previewModule = m),
    (error) => {
      // A failed chunk (an update replaced it) may be asked again.
      previewLoad = undefined;
      throw error;
    },
  ));
let preloadScheduled = false;
export function preloadPreviewWhenIdle() {
  if (preloadScheduled || previewModule) return;
  preloadScheduled = true;
  const run = () => void loadPreview().catch(() => (preloadScheduled = false));
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 1500);
}

/**
 * Whether a pointermove is the pointer moving. Chromium sends pointer events
 * to what a scroll brings under a pointer at rest (enter, over, and a move at
 * the same place for the hover state): those are not a reader pointing at a
 * card, and must fetch nothing. Recorded on the window before any handler.
 */
const pointer = { x: NaN, y: NaN, moved: false };
if (typeof window !== "undefined")
  window.addEventListener(
    "pointermove",
    (event) => {
      pointer.moved = event.screenX !== pointer.x || event.screenY !== pointer.y;
      pointer.x = event.screenX;
      pointer.y = event.screenY;
    },
    { capture: true, passive: true },
  );

/** Rows shown before the rest fold behind "Mostra altri N file". */
const FIRST_ROWS = 3;
/** Rows per page once the card is expanded. */
const PAGE_ROWS = 50;
/** Rows whose previews are prepared when the pointer enters the card. */
const PREFETCH_ROWS = 3;
/**
 * Larger files (changed lines) are not fetched ahead from the card: the
 * preview shows a slice of them, and only the row the pointer rests on pays
 * for the patch.
 */
const PREFETCH_MAX_LINES = 2000;
/**
 * Hover timings of the preview (video-card-hover.md §3, §5): Radix HoverCard's
 * open and close delays, which fit the recording, and the settle before the
 * open preview follows another row (Codex switches 66 ms after the row).
 */
export const PREVIEW_OPEN_MS = 700;
export const PREVIEW_SWITCH_MS = 40;
export const PREVIEW_CLOSE_MS = 300;
/**
 * How long the pointer rests on a row of a closed card before its preview is
 * fetched and highlighted: a sweep across the rows passes each one in far less,
 * and should cost nothing; a rest leaves the 700 ms open delay to hide the work.
 */
export const PREVIEW_INTENT_MS = 120;
function diffStateLabel(state: "live" | "reconciling" | "incomplete"): string {
  switch (state) {
    case "live":
      return t("workspace.diff.state.live");
    case "reconciling":
      return t("workspace.diff.state.reconciling");
    case "incomplete":
      return t("workspace.diff.state.incomplete");
  }
}

export function DiffFileRow({
  file,
  open,
  onClick,
  onPointerMove,
  onPointerLeave,
  tooltip = true,
}: {
  file: DiffFile;
  open?: boolean;
  onClick?: () => void;
  /** The pointer moving over the row (not content scrolled under a still one). */
  onPointerMove?: (row: HTMLButtonElement) => void;
  onPointerLeave?: () => void;
  /** The native path tooltip; off where a hover preview already shows the path. */
  tooltip?: boolean;
}) {
  const t = useT();
  const { dir, name } = splitPath(file.path);
  return (
    <button
      type="button"
      className="diff-card__file"
      aria-expanded={open}
      title={
        tooltip
          ? file.previousPath
            ? `${file.previousPath} → ${file.path}`
            : file.path
          : undefined
      }
      onClick={onClick}
      onPointerMove={onPointerMove && ((event) => onPointerMove(event.currentTarget))}
      onPointerLeave={onPointerLeave}
    >
      <span className="diff-card__path">
        <span className="diff-card__dir">
          {file.previousPath ? `${file.previousPath} → ` : ""}
          {dir}
        </span>
        <span className="diff-card__name">{name}</span>
      </span>
      {file.binary ? (
        <span className="diff-card__binary">{t("workspace.diff.binary")}</span>
      ) : file.additions === null || file.deletions === null ? (
        // A large untracked file is listed without reading it: no count, not «+0 -0».
        <span className="diff-card__binary">{t("workspace.diff.uncounted")}</span>
      ) : (
        <DiffNumbers diff={{ additions: file.additions, deletions: file.deletions }} />
      )}
    </button>
  );
}

/** The Revisione tab is on screen: the diff is already there, so no preview (§3). */
export function reviewVisible(client: Client) {
  const s = workspaceStore(client).state.get();
  return s.open && s.tabs.find((tab) => tab.id === s.active)?.type === "review";
}

/**
 * The files a finished turn changed, after the reference and Cadrega-2: a
 * heading band with the count and «Controllo», the first rows, and a band
 * that shows the rest. The heading, «Controllo» and a row open the Revisione
 * tab on this turn; resting on a row shows its diff in a preview above it
 * (design §6, video-card-hover.md §3–5).
 *
 * The rows are the review store's turn summary, the entry the preview, the
 * live pill and the Revisione tab share; the heading's counts follow the
 * turn's diff pushes, as before. The heading's click is a pointer shortcut
 * for «Controllo», which is the same action as a real button in the same band,
 * so the keyboard reaches it there and the heading adds no second tab stop.
 */
export const WorkspaceDiffCard = memo(function WorkspaceDiffCard({
  client,
  turn,
}: {
  client: Client;
  turn: Turn;
}) {
  const t = useT();
  const diff = useCell(client.diffCell(turn.runId));
  const finished = turn.status !== "running";
  const [all, setAll] = useState(false),
    [offset, setOffset] = useState(0);
  useEffect(() => setOffset(0), [diff?.revision]);
  const hasFiles = finished && !!diff?.files && diff.state !== "unavailable";
  const scope = useMemo<DiffScope | null>(
    () =>
      hasFiles ? { kind: "turn", conversationId: turn.conversationId, runId: turn.runId } : null,
    [hasFiles, turn.conversationId, turn.runId],
  );
  const review = useReviewSummary(client, scope);
  const summary = review.summary;
  const cardRef = useRef<HTMLElement>(null);

  // What the preview needs to fetch a row, read by the hover handlers when
  // they fire, so they stay stable and hovering one row re-renders none.
  const source = useRef<{ scope: DiffScope; summaryKey: string } | null>(null);
  source.current = scope && summary ? { scope, summaryKey: summary.key } : null;
  const prepare = useCallback(
    (file: ReviewFile, signal: AbortSignal) => {
      const current = source.current;
      if (!current || file.binary) return;
      void loadPreview()
        .then((m) => m.preparePreview({ client, ...current }, file, "hover", signal))
        .catch(() => {});
    },
    [client],
  );
  const { target, close, dismiss, moveRow, leaveRow, enterPreview, leavePreview } = usePreview(
    client,
    prepare,
  );
  useEffect(() => {
    if (hasFiles) preloadPreviewWhenIdle();
  }, [hasFiles]);

  const openReview = useCallback(
    (path?: string) => {
      close();
      workspaceStore(client).openReview({
        scope: "turn",
        runId: turn.runId,
        ...(path ? { path } : {}),
      });
    },
    [client, turn.runId, close],
  );
  // The pointer moves over the card: the preview's module loads, the
  // highlighter starts (workers, wasm, grammars: ~80 ms on a cold page,
  // measured) beside the patch requests, and the first rows are fetched and
  // coloured, so the 700 ms before a preview opens hide all of it. A real
  // move only: a transcript scrolled under a still pointer prepares nothing.
  // Leaving the card drops what is still queued.
  const prefetched = useRef(""),
    prefetch = useRef<AbortController>(undefined);
  const onCardMove = () => {
    if (!pointer.moved || !scope || !summary || prefetched.current === summary.key) return;
    // With Revisione in front no preview opens (§3): nothing to prepare.
    if (reviewVisible(client)) return;
    prefetched.current = summary.key;
    prefetch.current?.abort();
    const controller = (prefetch.current = new AbortController());
    prefetchCard(client, scope, summary, controller.signal);
  };
  const onCardLeave = () => {
    prefetch.current?.abort();
    prefetch.current = undefined;
    prefetched.current = "";
  };
  useEffect(() => () => prefetch.current?.abort(), []);
  const onRowMove = useCallback(
    (file: ReviewFile, row: HTMLElement) => {
      if (source.current) moveRow(file, row);
    },
    [moveRow],
  );

  if (
    !finished ||
    !diff ||
    diff.state === "unavailable" ||
    (diff.state === "complete" && !diff.files)
  )
    return null;
  const files = summary?.files ?? [],
    total = summary ? files.length : diff.files,
    rows = all ? files.slice(offset, offset + PAGE_ROWS) : files.slice(0, FIRST_ROWS),
    // Rows keep their place while the summary loads, so the transcript does
    // not grow under the reader when it arrives.
    placeholders = summary || review.error ? 0 : Math.min(FIRST_ROWS, diff.files),
    hidden = Math.max(0, total - FIRST_ROWS);
  return (
    <article
      ref={cardRef}
      className="diff-card"
      data-state={diff.state}
      onPointerMove={onCardMove}
      onPointerLeave={onCardLeave}
    >
      <header
        className="diff-card__header"
        onClick={hasFiles ? () => openReview() : undefined}
      >
        <span className="diff-card__icon" aria-hidden="true">
          <RunFileSummaryDocumentIcon />
        </span>
        <span className="diff-card__heading">
          <span className="diff-card__title">
            <NumericText
              value={tPlural("workspace.diff.filesChanged", diff.files)}
              respectMotionPreference
            />
          </span>
          <span className="diff-card__summary">
            <DiffNumbers diff={diff} />
            {diff.binaryFiles > 0 && (
              <span>{tPlural("workspace.diff.binaryFiles", diff.binaryFiles)}</span>
            )}
            {diff.state !== "complete" && (
              <span role="status">{diffStateLabel(diff.state)}</span>
            )}
          </span>
        </span>
        <button
          type="button"
          className="diff-card__review"
          onClick={(event) => {
            event.stopPropagation();
            openReview();
          }}
        >
          {t("workspace.diff.reviewButton")}
        </button>
      </header>
      {(rows.length > 0 || placeholders > 0) && (
        <div className="diff-card__files">
          {rows.map((file) => (
            <CardRow
              key={reviewFileKey(file)}
              file={file}
              onMove={onRowMove}
              onLeave={leaveRow}
              onOpen={openReview}
            />
          ))}
          {Array.from({ length: placeholders }, (_, i) => (
            <div key={i} className="diff-card__file" aria-hidden="true" />
          ))}
        </div>
      )}
      {!all && hidden > 0 && (
        <button
          type="button"
          className="diff-card__more"
          disabled={!summary}
          onClick={() => setAll(true)}
        >
          <NumericText
            value={tPlural("workspace.diff.showMoreFiles", hidden)}
            respectMotionPreference
          />
          <Icon name="down" />
        </button>
      )}
      {all && total > PAGE_ROWS && (
        <nav className="diff-card__pages" aria-label={t("workspace.diff.filePagesAria")}>
          <button
            type="button"
            disabled={!offset}
            onClick={() => setOffset(Math.max(0, offset - PAGE_ROWS))}
          >
            {t("workspace.diff.previous")}
          </button>
          <span>
            {t("workspace.diff.pageRange", {
              start: offset + 1,
              end: offset + rows.length,
              total,
            })}
          </span>
          <button
            type="button"
            disabled={offset + PAGE_ROWS >= total}
            onClick={() => setOffset(offset + PAGE_ROWS)}
          >
            {t("workspace.diff.next")}
          </button>
        </nav>
      )}
      {!!diff.sharedWith?.length && (
        <p className="diff-card__note">
          {tPlural("workspace.diff.sharedFolderNote", diff.sharedWith.length)}
        </p>
      )}
      {summary?.truncated && (
        <p className="diff-card__note">{t("workspace.diff.truncatedNote")}</p>
      )}
      {(diff.error || (!summary && review.error)) && (
        <p className="diff-card__note" role="status">
          {diff.error || review.error}
        </p>
      )}
      {target && scope && summary && cardRef.current && previewModule && (
        <previewModule.DiffPreviewCard
          client={client}
          scope={scope}
          summaryKey={summary.key}
          file={target.file}
          row={target.row}
          card={cardRef.current}
          onPointerEnter={enterPreview}
          onPointerLeave={leavePreview}
          onDismiss={dismiss}
        />
      )}
    </article>
  );
});

/**
 * The pointer came onto a card: the preview's module loads, the highlighter starts, and the
 * first rows (not the larger files) are fetched and coloured, until `signal` drops them.
 */
export function prefetchCard(client: Client, scope: DiffScope, summary: { key: string; files: ReviewFile[] }, signal: AbortSignal) {
  const first = summary.files
    .slice(0, PREFETCH_ROWS)
    .filter(
      (file) =>
        !file.binary &&
        file.additions !== null &&
        file.deletions !== null &&
        file.additions + file.deletions <= PREFETCH_MAX_LINES,
    );
  const current = { client, scope, summaryKey: summary.key };
  void loadPreview()
    .then((m) => {
      if (signal.aborted) return;
      void m.warmPreview();
      for (const file of first) m.preparePreview(current, file, "near", signal).catch(() => {});
    })
    .catch(() => {});
}

/** A card row: stable callbacks, so hovering one row re-renders none. */
const CardRow = memo(function CardRow({
  file,
  onMove,
  onLeave,
  onOpen,
}: {
  file: ReviewFile;
  onMove(file: ReviewFile, row: HTMLElement): void;
  onLeave(): void;
  onOpen(path: string): void;
}) {
  return (
    <DiffFileRow
      file={file}
      tooltip={false}
      onClick={() => onOpen(file.path)}
      onPointerMove={(row) => onMove(file, row)}
      onPointerLeave={onLeave}
    />
  );
});

/**
 * When the card's preview is open and which row it follows (§5, §8.2), from
 * the pointer moving onto a row (content scrolled under a still pointer is not
 * a hover): closed → a row rested on for 120 ms → its preview is prepared
 * (aborted if the pointer moves on first) → rested on for 700 ms → open on it;
 * open → another
 * row → follow it after 40 ms (the preview keeps the old file until the new one
 * is coloured); the pointer in the preview keeps it; 300 ms away from the rows
 * and the preview, Escape, a scroll that moves its row (the preview watches
 * that), a resize, a blur, or the Revisione tab coming forward close it; after
 * all but Escape a real move on the same row opens it again. The card
 * unmounting takes the portal with it and aborts what the hover asked for.
 */
export function usePreview(client: Client, prepare: (file: ReviewFile, signal: AbortSignal) => void) {
  const [target, setTarget] = useState<{ file: ReviewFile; row: HTMLElement } | null>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined),
    intentTimer = useRef<ReturnType<typeof setTimeout>>(undefined),
    switchTimer = useRef<ReturnType<typeof setTimeout>>(undefined),
    closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined),
    intent = useRef<AbortController>(undefined),
    /** The row under the pointer, for a timer that fires after it left. */
    hovered = useRef<HTMLElement | null>(null),
    isOpen = useRef(false),
    prepareRef = useRef(prepare);
  isOpen.current = !!target;
  prepareRef.current = prepare;

  const handlers = useMemo(() => {
    // The hover's prefetch belongs to the row under the pointer: leaving the
    // row drops it from the queue (and skips its highlight) unless the open
    // preview asked for the same file, which holds its own request.
    const dropIntent = () => {
      clearTimeout(intentTimer.current);
      intent.current?.abort();
      intent.current = undefined;
    };
    const clear = () => {
      dropIntent();
      clearTimeout(openTimer.current);
      clearTimeout(switchTimer.current);
      clearTimeout(closeTimer.current);
    };
    const close = () => {
      clear();
      setTarget(null);
    };
    // Closed by the page rather than by the reader (a scroll, a resize, the
    // window's focus, Revisione): the row still under the pointer is no longer
    // taken as hovered, so the next real move on it opens the preview again.
    // Escape keeps it, as Radix does: the reader dismissed that row.
    const dismiss = () => {
      hovered.current = null;
      close();
    };
    const scheduleClose = () => {
      clearTimeout(closeTimer.current);
      closeTimer.current = setTimeout(close, PREVIEW_CLOSE_MS);
    };
    return {
      clear,
      close,
      dismiss,
      /** Every pointermove over a row; only the first real one on a row counts (`moved`:
       * the pointer moved, rather than the content under it; the shell's list says so). */
      moveRow(file: ReviewFile, row: HTMLElement, moved = pointer.moved) {
        if (hovered.current === row || !moved) return;
        hovered.current = row;
        clearTimeout(closeTimer.current);
        dropIntent();
        if (isOpen.current) {
          // The open preview fetches the file it follows, and aborts it when
          // it follows another: nothing to prefetch here.
          clearTimeout(switchTimer.current);
          switchTimer.current = setTimeout(() => setTarget({ file, row }), PREVIEW_SWITCH_MS);
          return;
        }
        clearTimeout(openTimer.current);
        intentTimer.current = setTimeout(() => {
          if (reviewVisible(client)) return;
          const controller = new AbortController();
          intent.current = controller;
          prepareRef.current(file, controller.signal);
        }, PREVIEW_INTENT_MS);
        const show = () => {
          if (hovered.current === row && row.isConnected && !reviewVisible(client))
            setTarget({ file, row });
        };
        openTimer.current = setTimeout(
          () => (previewModule ? show() : void loadPreview().then(show, () => {})),
          PREVIEW_OPEN_MS,
        );
      },
      leaveRow() {
        hovered.current = null;
        dropIntent();
        clearTimeout(openTimer.current);
        clearTimeout(switchTimer.current);
        if (isOpen.current) scheduleClose();
      },
      enterPreview() {
        clearTimeout(closeTimer.current);
        // Crossing into the preview over the next row does not switch it.
        clearTimeout(switchTimer.current);
      },
      leavePreview: scheduleClose,
    };
  }, [client]);

  useEffect(() => handlers.clear, [handlers]);
  const open = !!target;
  useEffect(() => {
    if (!open) return;
    // Captured at the window, before the transcript's and the composer's own
    // Escape (which cancels an edit): the press that dismisses the preview does
    // only that.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      handlers.close();
    };
    const unsubscribe = workspaceStore(client).state.subscribe(() => {
      if (reviewVisible(client)) handlers.dismiss();
    });
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("resize", handlers.dismiss);
    window.addEventListener("blur", handlers.dismiss);
    return () => {
      unsubscribe();
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("resize", handlers.dismiss);
      window.removeEventListener("blur", handlers.dismiss);
    };
  }, [open, client, handlers]);

  return { target, ...handlers };
}

/** A preparation that has not moved for this long stopped (a restart, mostly): it can be resumed. */
const FORK_STALLED_MS = 30_000;
const forkStep: Record<ForkOperation["phase"], string> = {
  get preparing() {
    return t("workspace.diff.fork.step.preparing");
  },
  get history_ready() {
    return t("workspace.diff.fork.step.historyReady");
  },
  get workspace_ready() {
    return t("workspace.diff.fork.step.workspaceReady");
  },
  get native_ready() {
    return t("workspace.diff.fork.step.nativeReady");
  },
  ready: "",
  get failed() {
    return t("workspace.diff.fork.step.failed");
  },
};
const aboutSeconds = (s: number) =>
  s < 60
    ? t("workspace.diff.fork.aboutSeconds", { seconds: Math.max(1, Math.round(s)) })
    : t("workspace.diff.fork.aboutMinutes", { minutes: Math.round(s / 60) });

/**
 * A fork still being prepared: its step, the share of the history copied and
 * the time left at the pace measured here. Resuming is offered once it failed
 * or stopped moving; it continues from the last step that was saved.
 */
export function ForkRecovery({
  client,
  operationId,
  onReady,
}: {
  client: Client;
  operationId: string;
  onReady: (id: string) => void;
}) {
  const t = typeof useT === "function" ? useT() : (((key: string) => key) as ReturnType<typeof useT>);
  // `refused`: what a press of «Riprendi» was answered, with the operation's state it was given in:
  // shown only while the operation is still there (docs/notch.md, «A fork's outcome»), so a moment's
  // refusal never outlives it, nor hides the cause the operation itself says now. `unread`: the
  // operation could not be read (again): said alone, or beside what was last known of it, until a read succeeds.
  const [operation, setOperation] = useState<ForkOperation | null>(null),
    [busy, setBusy] = useState(false),
    [refused, setRefused] = useState<{ text: string; phase: ForkOperation["phase"]; updatedAt: number } | null>(null),
    [unread, setUnread] = useState(""),
    [now, setNow] = useState(() => Date.now());
  // The first copy count this view saw: the pace is measured from it.
  const start = useRef<{ at: number; copied: number } | null>(null);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const op = await client.request<ForkOperation>({
          method: "fork.get",
          requestId: operationId,
        });
        if (disposed) return;
        setOperation(op);
        // Read again: the read's error, if one was shown, is over.
        setUnread("");
        setNow(Date.now());
        if (op?.history && !start.current)
          start.current = { at: Date.now(), copied: op.history.copied };
        if (op && op.phase !== "ready")
          timer = setTimeout(() => void read(), op.phase === "failed" ? 5000 : 1000);
      } catch (e) {
        if (!disposed) setUnread(String(e));
      }
    };
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [client, operationId]);
  if (!operation) return unread ? <p role="alert">{unread}</p> : null;
  // Ready: nothing left to say here.
  if (operation.phase === "ready") return null;
  // The answer to a press, only while the operation is as it was then; otherwise what it says now.
  const answer = refused && refused.phase === operation.phase && refused.updatedAt === operation.updatedAt ? refused.text : "";
  const history = operation.history;
  const copying = operation.phase === "preparing" && !!history && history.total > 0;
  const share = copying ? Math.min(1, history.copied / history.total) : 0;
  const first = start.current;
  const pace =
    copying && first && now - first.at >= 2000
      ? (history.copied - first.copied) / (now - first.at)
      : 0;
  const stalled =
    operation.phase !== "failed" && now - operation.updatedAt > FORK_STALLED_MS;
  const resumable = operation.phase === "failed" || stalled;
  return (
    <div className="workspace-fork-recovery" role="status">
      <p>
        {stalled
          ? t("workspace.diff.fork.stalled")
          : copying
            ? pace > 0
              ? t("workspace.diff.fork.copyingEta", {
                  percent: Math.floor(share * 100),
                  eta: aboutSeconds((history.total - history.copied) / pace / 1000),
                })
              : t("workspace.diff.fork.copying", { percent: Math.floor(share * 100) })
            : forkStep[operation.phase]}{" "}
        {answer || operation.error}
      </p>
      {/* The operation could not be read again: said beside what was last known of it. */}
      {unread && <p role="alert">{unread}</p>}
      {copying && !stalled && (
        <div className="fork-progress" aria-hidden="true">
          <span style={{ width: `${share * 100}%` }} />
        </div>
      )}
      {resumable && <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setRefused(null);
          // The state this press was made in: its answer is about it.
          const pressed = { phase: operation.phase, updatedAt: operation.updatedAt };
          try {
            const op = await client.request<ForkOperation>({
              method: "fork.create",
              conversationId: operation.sourceConversationId,
              turnId: operation.sourceTurnId,
              requestId: operation.id,
              mode: operation.mode ?? "worktree",
              // The first choice for the chats its chat started, when the fork already says it.
              ...(operation.conversation.orchestraForked ? { orchestra: operation.conversation.orchestraForked.mode } : {}),
            });
            setOperation(op);
            await client.refresh();
            onReady(op.conversation.id);
          } catch (e) {
            setRefused({ text: String(e), ...pressed });
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? t("workspace.diff.fork.resuming") : t("workspace.diff.fork.resume")}
      </button>}
      {resumable && <p>{t("workspace.diff.fork.resumeHint")}</p>}
    </div>
  );
}
