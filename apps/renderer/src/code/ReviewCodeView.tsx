/**
 * The only wrapper of Pierre's CodeView: every diff and file list in the app
 * (the Revisione tab, the turn card's hover preview, the File tab) is this one
 * component with a few per-surface choices, so they share the look, the
 * metrics, the worker pool and its content-keyed cache.
 *
 * Codex paints a black frame and then uncoloured text before its highlighting
 * lands (video-review.md §5.1). Here a skeleton stays over the viewer until the
 * pool is up and the first item's highlighted rows are in the DOM.
 */
import {
  Component,
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ErrorInfo,
  type ReactNode,
  type Ref,
} from "react";
import {
  getFiletypeFromFileName,
  preloadHighlighter,
  type CodeViewItem,
  type FileContents,
  type FileDiffContentsLoader,
  type FileDiffMetadata,
  type SelectedLineRange,
} from "@pierre/diffs";
import {
  CodeView,
  WorkerPoolContext,
  type CodeViewHandle,
  type CodeViewItemEditCompleteHandler,
  type CodeViewReactOptions,
  type CodeViewProps,
} from "@pierre/diffs/react";
import type { WorkerPoolManager } from "@pierre/diffs/worker";
import { createFileTreeIconResolver, getBuiltInSpriteSheet } from "@pierre/trees";
import { useT } from "../i18n";
import { useCodePool } from "./CodePool";
import { EditBoundary, useEditState } from "./EditBoundary";
import {
  CADREGA_CODE_CSS,
  CODE_CONTAINER_STYLE,
  CODE_LAYOUT,
  CODE_THEMES,
  HIGHLIGHTER,
  TREE_ICONS,
  codeItemMetrics,
  diffGetsColours,
  diffStats,
  fileGetsColours,
  isPlaceholderDiff,
  iconColor,
  localizeSeparators,
  rawPatchOf,
  skeletonWidths,
  splitPath,
  useCodeTheme,
  type CodeSeparators,
} from "./pierre";
import "./code.css";

/** Choices that differ between surfaces; everything else is shared. */
export interface CodeSurfaceOptions {
  /** Revisione: "line-info-basic" (expandable); hover preview: "simple". */
  separators?: CodeSeparators;
  stickyHeaders?: boolean;
  /** Wrap long lines instead of scrolling them sideways. */
  wrap?: boolean;
  diffStyle?: "unified" | "split";
  /** File headers above each item. */
  header?: boolean;
  expandUnchanged?: boolean;
  collapsedContextThreshold?: number;
  lineHoverHighlight?: "disabled" | "both" | "number" | "line";
  enableLineSelection?: boolean;
  enableGutterUtility?: boolean;
  /**
   * No padding above the first line and below the last (the hover preview:
   * Codex puts line 1 right under its header). The surface must also set
   * `--diffs-gap-block: 0px` in its CSS, which is what Pierre paints.
   */
  flush?: boolean;
  /**
   * Text size and row pitch of this surface instead of CODE_METRICS (the File
   * tab's editor: 15 px on 26.3 px rows, video-files.md §2.9). The rows'
   * height and the CSS move together, so the virtual list stays aligned.
   */
  metrics?: { fontSize: number; lineHeight: number };
}

type Managed =
  | "theme"
  | "themeType"
  | "preferredHighlighter"
  | "diffIndicators"
  | "overflow"
  | "hunkSeparators"
  | "stickyHeaders"
  | "disableFileHeader"
  | "itemMetrics"
  | "layout"
  | "unsafeCSS"
  | "loadDiffFiles"
  | "diffStyle"
  | "onItemEditChange"
  | "onItemEditComplete"
  | "getEditStateKey";

export interface ReviewCodeViewProps<A = undefined> {
  /** Diff and file items (pierre.ts toDiffItem / toFileItem keep versions right). */
  items: readonly CodeViewItem<A>[];
  surface?: CodeSurfaceOptions;
  /** Anything else CodeView takes (line events, gutter clicks…), memoised by the caller. */
  options?: Omit<CodeViewReactOptions<A, undefined>, Managed>;
  /** Replaces Cadrega's file header for an item. */
  renderHeader?(item: CodeViewItem<A>): ReactNode;
  /** Before the icon in Cadrega's header (a collapse chevron, say). */
  renderHeaderPrefix?(item: CodeViewItem<A>): ReactNode;
  /** At the right end of Cadrega's header. */
  renderHeaderMetadata?(item: CodeViewItem<A>): ReactNode;
  renderAnnotation?: CodeViewProps<A, undefined>["renderAnnotation"];
  renderGutterUtility?: CodeViewProps<A, undefined>["renderGutterUtility"];
  /** Full old/new contents of a partial diff: "show unchanged lines" and editing. */
  loadDiffFiles?: FileDiffContentsLoader;
  editorOptions?: CodeViewProps<A, undefined>["editorOptions"];
  getEditStateKey?(item: CodeViewItem<A>): string | undefined;
  onItemEditChange?: CodeViewProps<A, undefined>["onItemEditChange"];
  onItemEditComplete?: CodeViewItemEditCompleteHandler<A, undefined>;
  /** Load the editor before any item asks for it. */
  editable?: boolean;
  selectedLines?: CodeViewProps<A, undefined>["selectedLines"];
  onSelectedLinesChange?: CodeViewProps<A, undefined>["onSelectedLinesChange"];
  onScroll?: CodeViewProps<A, undefined>["onScroll"];
  containerRef?: CodeViewProps<A, undefined>["containerRef"];
  /** The items highlighted before the skeleton goes (default: the first). */
  primeIds?: readonly string[];
  /** Shown as text if the renderer fails twice (default: the items' own text). */
  fallbackText?: string;
  /** The viewer is on screen, coloured: times since mount, for measurements. */
  onReady?(timing: { poolMs: number; primedMs: number; readyMs: number }): void;
  className?: string;
  style?: CSSProperties;
  ref?: Ref<CodeViewHandle<A, undefined>>;
}

/** Past this the skeleton goes anyway: plain text beats an endless placeholder. */
const PRIME_TIMEOUT_MS = 2500;
const REVEAL_TIMEOUT_MS = 800;

export function ReviewCodeView<A = undefined>(props: ReviewCodeViewProps<A>) {
  const pool = useCodePool();
  const editable = !!props.editable || props.items.some((item) => item.edit);
  const fallback = () => (
    <pre className="code-raw">{props.fallbackText ?? itemsText(props.items)}</pre>
  );
  return (
    <CodeErrorBoundary fallback={fallback}>
      <WorkerPoolContext value={pool}>
        <EditBoundary active={editable}>
          <Viewer {...props} pool={pool} />
        </EditBoundary>
      </WorkerPoolContext>
    </CodeErrorBoundary>
  );
}

function Viewer<A>({
  pool,
  items,
  surface = {},
  options: extra,
  renderHeader,
  renderHeaderPrefix,
  renderHeaderMetadata,
  loadDiffFiles,
  getEditStateKey,
  onItemEditChange,
  onItemEditComplete,
  primeIds,
  onReady,
  className,
  style,
  ref,
  editable: _editable,
  fallbackText: _fallbackText,
  ...rest
}: ReviewCodeViewProps<A> & { pool: WorkerPoolManager | undefined }) {
  const t = useT();
  const theme = useCodeTheme();
  const edit = useEditState();
  const mountedAt = useRef(performance.now());
  const timing = useRef({ poolMs: 0, primedMs: 0, readyMs: 0 });
  const [primed, setPrimed] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const revealedRef = useRef(false);

  // Callbacks from props go through refs: a new function identity would make a
  // new options object, and CodeView re-renders every item on new options.
  const latest = useRef({ loadDiffFiles, getEditStateKey, onItemEditChange, onItemEditComplete, onReady, extra });
  latest.current = { loadDiffFiles, getEditStateKey, onItemEditChange, onItemEditComplete, onReady, extra };

  // 1. The pool is up and the first items are highlighted into its cache.
  const primeKey = (primeIds ?? items.slice(0, 1).map((item) => item.id)).join("\n");
  useEffect(() => {
    if (primed || !pool) return;
    let live = true;
    const ids = new Set(primeKey.split("\n"));
    const targets = items.filter((item) => ids.has(item.id));
    const work = (async () => {
      await pool.initialize().catch(() => {});
      timing.current.poolMs = performance.now() - mountedAt.current;
      await Promise.all(targets.map((item) => primeItem(pool, item)));
    })();
    void Promise.race([work, delay(PRIME_TIMEOUT_MS)]).then(() => {
      if (!live) return;
      timing.current.primedMs = performance.now() - mountedAt.current;
      setPrimed(true);
    });
    return () => {
      live = false;
    };
    // Items are read once, for the first paint; later items render normally.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pool, primed, primeKey]);

  // 2. The editor code is loaded before an item enters edit mode.
  const needsEdit = items.some((item) => item.edit);
  const canMount = primed && (!needsEdit || edit.ready || edit.failed);

  const reveal = useCallback(() => {
    if (revealedRef.current) return;
    revealedRef.current = true;
    requestAnimationFrame(() => {
      timing.current.readyMs = performance.now() - mountedAt.current;
      setRevealed(true);
      latest.current.onReady?.({ ...timing.current });
    });
  }, []);
  useEffect(() => {
    if (!canMount || revealed) return;
    const timer = setTimeout(reveal, REVEAL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [canMount, revealed, reveal]);

  const separators = surface.separators ?? "line-info-basic";
  const lineHeight = surface.metrics?.lineHeight;
  const fontSize = surface.metrics?.fontSize;
  const surfaceStyle = useMemo(
    () =>
      lineHeight === undefined && fontSize === undefined
        ? style
        : ({
            ...style,
            ...(fontSize !== undefined ? { "--code-font-size": `${fontSize}px` } : {}),
            ...(lineHeight !== undefined ? { "--code-line-height": `${lineHeight}px` } : {}),
          } as CSSProperties),
    [style, fontSize, lineHeight],
  );
  const header = surface.header ?? true;
  const hasLoader = !!loadDiffFiles;
  const options = useMemo<CodeViewReactOptions<A, undefined>>(() => {
    const own = latest.current.extra;
    return {
      ...own,
      theme: CODE_THEMES,
      themeType: theme,
      preferredHighlighter: HIGHLIGHTER,
      lineDiffType: "word-alt",
      diffStyle: surface.diffStyle ?? "unified",
      diffIndicators: "bars",
      overflow: surface.wrap ? "wrap" : "scroll",
      hunkSeparators: separators,
      stickyHeaders: surface.stickyHeaders ?? false,
      disableFileHeader: !header,
      itemMetrics: {
        ...codeItemMetrics(separators, header),
        ...(surface.flush ? { paddingTop: 0, paddingBottom: 0 } : {}),
        ...(lineHeight !== undefined ? { lineHeight } : {}),
      },
      layout: CODE_LAYOUT,
      unsafeCSS: CADREGA_CODE_CSS,
      lineHoverHighlight: surface.lineHoverHighlight ?? "disabled",
      expandUnchanged: surface.expandUnchanged,
      collapsedContextThreshold: surface.collapsedContextThreshold,
      enableLineSelection: surface.enableLineSelection,
      enableGutterUtility: surface.enableGutterUtility,
      loadDiffFiles: hasLoader ? (fileDiff) => latest.current.loadDiffFiles!(fileDiff) : undefined,
      onPostRender: ((node: HTMLElement, instance: unknown, phase: string, context: unknown) => {
        (own?.onPostRender as ((...args: unknown[]) => unknown) | undefined)?.(node, instance, phase, context);
        // Hosts are recycled between items: the marks are set or cleared on every render.
        if (phase !== "unmount") {
          node.toggleAttribute(
            "data-code-placeholder",
            isPlaceholderDiff((instance as { fileDiff?: FileDiffMetadata } | undefined)?.fileDiff),
          );
          markCold(node, instance, pool);
        } else markCold(node, undefined, pool);
        if (node.shadowRoot) localizeSeparators(node.shadowRoot);
        if (!revealedRef.current && phase !== "unmount" && showsColours(node, instance, pool)) reveal();
      }) as CodeViewReactOptions<A, undefined>["onPostRender"],
    };
  }, [
    theme,
    separators,
    header,
    hasLoader,
    surface.diffStyle,
    surface.wrap,
    surface.stickyHeaders,
    surface.lineHoverHighlight,
    surface.expandUnchanged,
    surface.collapsedContextThreshold,
    surface.enableLineSelection,
    surface.enableGutterUtility,
    surface.flush,
    lineHeight,
    extra,
    pool,
    reveal,
  ]);

  // Items that want to edit before the editor is loaded wait as read-only; the
  // version moves so CodeView notices when they switch.
  const shown = useMemo(
    () =>
      edit.ready
        ? items
        : items.map((item) =>
            item.edit ? { ...item, edit: false, version: (item.version ?? 0) + 0.5 } : item,
          ),
    [items, edit.ready],
  );

  const customHeader = useCallback(
    (item: CodeViewItem<A>) =>
      renderHeader ? (
        renderHeader(item)
      ) : (
        <ItemHeader
          item={item}
          prefix={renderHeaderPrefix?.(item)}
          end={renderHeaderMetadata?.(item)}
        />
      ),
    [renderHeader, renderHeaderPrefix, renderHeaderMetadata],
  );
  const stableEditKey = useCallback(
    (item: CodeViewItem<A>) => latest.current.getEditStateKey?.(item),
    [],
  );
  const stableEditChange = useCallback<NonNullable<CodeViewProps<A, undefined>["onItemEditChange"]>>(
    (event, item) => latest.current.onItemEditChange?.(event, item),
    [],
  );
  const stableEditComplete = useCallback<CodeViewItemEditCompleteHandler<A, undefined>>(
    (event, item, nextItem) => latest.current.onItemEditComplete?.(event, item, nextItem) ?? "reject",
    [],
  );

  const pending = !revealed;
  // The skeleton stands for the item that is primed first (a restored scroll
  // position may put another than the first on screen), with the same header.
  const firstPrime = primeIds?.[0];
  const skeletonItem = (firstPrime !== undefined && items.find((item) => item.id === firstPrime)) || items[0];
  return (
    <div className={`code-surface${pending ? " is-pending" : ""}${className ? ` ${className}` : ""}`} style={surfaceStyle}>
      {canMount && (
        <CodeView<A>
          ref={ref}
          items={shown}
          options={options}
          className="code-view"
          style={CODE_CONTAINER_STYLE}
          renderCustomHeader={header ? customHeader : undefined}
          getEditStateKey={stableEditKey}
          onItemEditChange={stableEditChange}
          onItemEditComplete={stableEditComplete}
          {...rest}
        />
      )}
      {pending && (
        <CodeSkeletonView
          seed={skeletonItem ? itemPath(skeletonItem) : ""}
          header={header && skeletonItem ? customHeader(skeletonItem) : null}
        />
      )}
      {needsEdit && edit.failed && (
        <div className="code-notice" role="alert">
          {t("code.surface.editorLoadError")}
          <button type="button" onClick={edit.retry}>
            {t("common.retry")}
          </button>
        </div>
      )}
    </div>
  );
}

async function primeItem<A>(pool: WorkerPoolManager, item: CodeViewItem<A>) {
  try {
    // An item in edit mode is highlighted by the editor on the main thread, not
    // by the workers: what it needs first is its grammar there.
    if (item.edit) {
      const name = item.type === "diff" ? item.fileDiff.name : item.file.name;
      await preloadHighlighter({
        themes: [CODE_THEMES.dark, CODE_THEMES.light],
        langs: [getFiletypeFromFileName(name)],
        preferredHighlighter: HIGHLIGHTER,
      });
    } else if (item.type === "diff") {
      if (item.fileDiff.cacheKey && !pool.getDiffResultCache(item.fileDiff))
        await pool.primeDiffHighlightCache(item.fileDiff);
    } else if (item.file.cacheKey && !pool.getFileResultCache(item.file))
      await pool.primeFileHighlightCache(item.file);
  } catch {
    // The viewer highlights it itself; the skeleton only waits less.
  }
}

/** What onPostRender hands over: Pierre's FileDiff or File, read defensively. */
type RenderedView =
  | {
      fileDiff?: FileDiffMetadata;
      file?: FileContents;
      editor?: unknown;
      hunksRenderer?: { renderCache?: { highlighted?: boolean } };
    }
  | undefined;

/** A cold render left unhighlighted this long shows its plain text after all (a worker that never answers). */
const COLD_MAX_MS = 2000;
const coldTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
/**
 * Marks a diff host whose rows were just painted without highlighting although
 * they will get it (the pool's cache let the result go, and the worker is
 * highlighting it again): CADREGA_CODE_CSS paints such rows as skeleton bars
 * until the highlighted render clears the mark. Reads the renderer's own
 * `renderCache.highlighted`; a Pierre without it simply never marks. The
 * same rule as the reveal below (showsColours): a diff the workers never
 * colour (diffGetsColours) or one the pool's cache holds is never cold.
 */
function markCold(node: HTMLElement, instance: unknown, pool: WorkerPoolManager | undefined) {
  clearTimeout(coldTimers.get(node));
  const view = instance as RenderedView;
  const cold =
    !!pool?.isWorkingPool() &&
    !!view?.fileDiff &&
    !view.editor &&
    !isPlaceholderDiff(view.fileDiff) &&
    view.hunksRenderer?.renderCache?.highlighted === false &&
    diffGetsColours(view.fileDiff) &&
    !pool.getDiffResultCache(view.fileDiff);
  node.toggleAttribute("data-code-cold", cold);
  if (cold) coldTimers.set(node, setTimeout(() => node.removeAttribute("data-code-cold"), COLD_MAX_MS));
}

/**
 * Whether a rendered item is as coloured as it will get, so the skeleton can
 * go: no worker pool (the main thread colours it in the same render), an item
 * the workers never colour (plain text such as a .txt, empty, past the
 * tokenizer's limit: no --diffs-token spans will ever come, so waiting for
 * them only cost REVEAL_TIMEOUT_MS), or one whose result is in the pool's
 * cache (the render used it). Otherwise the DOM decides: highlighted rows
 * carry the theme's token colours as custom properties. A placeholder waits
 * for its patch: it is skeleton bars, not the file.
 */
function showsColours(node: HTMLElement, instance: unknown, pool: WorkerPoolManager | undefined) {
  if (!pool?.isWorkingPool()) return true;
  const view = instance as RenderedView;
  if (view?.fileDiff) {
    if (isPlaceholderDiff(view.fileDiff)) return false;
    if (!diffGetsColours(view.fileDiff)) return true;
    if (!view.editor && pool.getDiffResultCache(view.fileDiff)) return true;
  } else if (view?.file) {
    if (!fileGetsColours(view.file)) return true;
    if (!view.editor && pool.getFileResultCache(view.file)) return true;
  }
  const root = node.shadowRoot ?? node;
  // No line in view (an empty file, a collapsed item): nothing to wait for.
  return !root.querySelector("[data-line]") || !!root.querySelector("[data-line] span[style*='--diffs-token']");
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function itemsText<A>(items: readonly CodeViewItem<A>[]) {
  return items
    .map((item) =>
      item.type === "diff"
        ? (rawPatchOf(item.fileDiff) ?? `${item.fileDiff.prevName ?? item.fileDiff.name} → ${item.fileDiff.name}`)
        : item.file.contents,
    )
    .join("\n");
}

// ── Header ──────────────────────────────────────────────────────────────────

function ItemHeader<A>({ item, prefix, end }: { item: CodeViewItem<A>; prefix?: ReactNode; end?: ReactNode }) {
  if (item.type === "file") return <CodeFileHeader path={item.file.name} prefix={prefix} end={end} />;
  const { additions, deletions } = diffStats(item.fileDiff);
  return (
    <CodeFileHeader
      path={item.fileDiff.name}
      previousPath={item.fileDiff.prevName}
      additions={additions}
      deletions={deletions}
      prefix={prefix}
      end={end}
    />
  );
}

/** Codex's file header: type icon, the folder dimmed, the name bright, then +n −m. */
export function CodeFileHeader({
  path,
  previousPath,
  additions,
  deletions,
  prefix,
  end,
}: {
  path: string;
  previousPath?: string;
  additions?: number;
  deletions?: number;
  prefix?: ReactNode;
  end?: ReactNode;
}) {
  const { dir, base } = splitPath(path);
  return (
    <div className="code-file-header">
      {prefix}
      <FileIcon path={path} />
      <span className="code-file-path" title={previousPath ? `${previousPath} → ${path}` : path}>
        {previousPath && <span className="code-file-prev">{previousPath} →&nbsp;</span>}
        {dir && (
          <span className="code-file-dir">
            <bdi>{dir}</bdi>
          </span>
        )}
        <span className="code-file-base">{base}</span>
      </span>
      {additions !== undefined && (
        <span className="code-file-counts">
          <span className="is-added">+{additions}</span>
          <span className="is-deleted">-{deletions ?? 0}</span>
        </span>
      )}
      {end && <span className="code-file-end">{end}</span>}
    </div>
  );
}

const icons = createFileTreeIconResolver(TREE_ICONS);
let spriteMounted = false;
/** The tree's file-type icons, drawn outside a tree: its sprite goes into the page once. */
export function FileIcon({ path, className = "code-file-icon" }: { path: string; className?: string }) {
  useEffect(() => {
    if (spriteMounted) return;
    spriteMounted = true;
    const holder = document.createElement("div");
    holder.hidden = true;
    holder.setAttribute("aria-hidden", "true");
    holder.innerHTML = getBuiltInSpriteSheet("complete");
    document.body.append(holder);
  }, []);
  const icon = icons.resolveIcon("file-tree-icon-file", path);
  return (
    <svg className={className} viewBox={icon.viewBox ?? "0 0 16 16"} style={{ color: iconColor(icon.token) }} aria-hidden="true">
      <use href={`#${icon.name}`} />
    </svg>
  );
}

// ── Skeleton ────────────────────────────────────────────────────────────────

const itemPath = <A,>(item: CodeViewItem<A>) => (item.type === "diff" ? item.fileDiff.name : item.file.name);

/**
 * The placeholder of a code surface: its header, then grey bars 16 px tall
 * every 25 px. Exported so a surface that is still fetching what it will show
 * (the Revisione tab before its first patch) paints the very same frame the
 * viewer's own skeleton continues.
 */
export function CodeSkeletonView({ seed, header }: { seed: string; header?: ReactNode }) {
  const t = useT();
  const widths = useMemo(() => skeletonWidths(seed, 64), [seed]);
  return (
    <div className="code-skeleton" aria-busy="true" aria-label={t("code.surface.loadingCode")}>
      {header}
      <div className="code-skeleton-body">
        {widths.map((width, index) => (
          <div key={index} className="code-skeleton-bar" style={{ width: `${width}%` }} />
        ))}
      </div>
    </div>
  );
}

// ── Errors ──────────────────────────────────────────────────────────────────

/**
 * Pierre can throw on a render racing a newer one (#1158: "deletionLine and
 * additionLine are null"). The first error remounts the viewer; a second one
 * shows the text, so the change can still be read.
 */
class CodeErrorBoundary extends Component<
  { fallback: () => ReactNode; children: ReactNode },
  { errors: number; failing: boolean }
> {
  state = { errors: 0, failing: false };
  static getDerivedStateFromError() {
    return { failing: true };
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.warn("Code view failed", error, info.componentStack);
    this.setState((s) => ({ errors: s.errors + 1, failing: false }));
  }
  render() {
    if (this.state.errors >= 2) return this.props.fallback();
    if (this.state.failing) return null;
    return <Fragment key={this.state.errors}>{this.props.children}</Fragment>;
  }
}

export type { CodeViewHandle, SelectedLineRange };
