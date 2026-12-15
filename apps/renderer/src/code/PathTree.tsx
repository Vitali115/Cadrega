/**
 * The only wrapper of @pierre/trees: the file list beside a review and the File
 * tab's tree. Codex's look (video-review.md §6): «Filtra file...» on top, rows of
 * 33.3 px, folders bright and files quiet, indent guides, coloured file icons,
 * Git status as outlined squares and a dim dot on folders holding changes.
 *
 * The model is Pierre's (expansion, focus, selection, filtering live there);
 * this component keeps it in step with the paths, statuses and selection it is
 * given, without rebuilding it, so open folders stay open.
 */
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from "react";
import {
  preparePresortedFileTreeInput,
  type FileTree as FileTreeModel,
  type FileTreeDirectoryHandle,
  type FileTreeItemHandle,
  type FileTreePreparedInput,
  type FileTreeRowDecoration,
} from "@pierre/trees";
import { FileTree, useFileTree, useFileTreeSelector } from "@pierre/trees/react";
import { useT } from "../i18n";
import { TREE_CLIP_CSS, TREE_CSS, TREE_ICONS, TREE_METRICS, pathUpdates, useCodeTheme, type PathStatus } from "./pierre";
import "./code.css";

export interface PathTreeHandle {
  /** Opens the folders above a path, selects it and scrolls it into view. */
  reveal(path: string): boolean;
  /** Puts the cursor in the filter (the review's "search files" button). */
  focusFilter(): void;
  model: FileTreeModel;
}

export interface PathTreeProps {
  /**
   * Paths relative to the root; folders end in "/". Prepared input (from
   * `prepareFileTreeInput` in the core) skips sorting here.
   */
  paths: readonly string[] | FileTreePreparedInput;
  /** The string list is already in tree order (the core prepared it). */
  presorted?: boolean;
  status?: ReadonlyMap<string, PathStatus>;
  /** "+a −d" at the right of a row. */
  counts?: ReadonlyMap<string, { additions: number; deletions: number }>;
  selected?: string | null;
  onSelect?(path: string): void;
  /** The file row under the pointer, for hover cards. */
  onHover?(hover: { path: string; rect: DOMRect } | null): void;
  /** Report folder rows ("dir/") to onHover too (the File tab's path tooltip). */
  hoverFolders?: boolean;
  /** A file row was double-clicked (the File tab keeps its preview tab). */
  onOpen?(path: string): void;
  /** Names cut hard at the row's edge, with no «…» (the File tab, as Codex). Read once. */
  clipNames?: boolean;
  /** Row pitch; the File tab's rows are 32 px, the review's 33.3 (TREE_METRICS). */
  rowHeight?: number;
  /**
   * A listed folder ("dir/") with unknown children was opened: return its
   * children as full paths (folders ending in "/").
   */
  onExpandDirectory?(dir: string): Promise<readonly string[]> | readonly string[];
  initialExpansion?: "open" | "closed" | number;
  /** Controlled filter text; the tree keeps its own when undefined. */
  filter?: string;
  onFilterChange?(value: string): void;
  showFilter?: boolean;
  filterPlaceholder?: string;
  emptyText?: string;
  noMatchText?: string;
  label?: string;
  className?: string;
  style?: CSSProperties;
  ref?: Ref<PathTreeHandle>;
}

/** Past this many paths the filter waits for a pause in typing: a broad query costs ~300 ms at 100k. */
export const FILTER_DEBOUNCE_PATHS = 5000;
const FILTER_DEBOUNCE_MS = 150;
/** Reconcile path lists by adds/removes up to this size; above, reset (keeping open folders). */
const RECONCILE_LIMIT = 20_000;

const pathsOf = (input: PathTreeProps["paths"]): readonly string[] =>
  "paths" in input && !Array.isArray(input) ? (input as FileTreePreparedInput).paths : (input as readonly string[]);

export function PathTree({
  paths,
  presorted = false,
  status,
  counts,
  selected,
  onSelect,
  onHover,
  hoverFolders = false,
  onOpen,
  rowHeight = TREE_METRICS.rowHeight,
  clipNames = false,
  onExpandDirectory,
  initialExpansion = "closed",
  filter: controlledFilter,
  onFilterChange,
  showFilter = true,
  filterPlaceholder,
  emptyText,
  noMatchText,
  label,
  className,
  style,
  ref,
}: PathTreeProps) {
  const t = useT();
  const resolvedFilterPlaceholder = filterPlaceholder ?? t("code.tree.filterPlaceholder");
  const resolvedEmptyText = emptyText ?? t("code.tree.empty");
  const resolvedNoMatchText = noMatchText ?? t("code.tree.noMatch");
  const resolvedLabel = label ?? t("code.tree.label");
  const theme = useCodeTheme();
  const callbacks = useRef({ onSelect, onHover, onOpen, onExpandDirectory });
  callbacks.current = { onSelect, onHover, onOpen, onExpandDirectory };
  const countsRef = useRef(counts);
  countsRef.current = counts;
  const loading = useRef(new Set<string>());
  const echo = useRef(false);

  const { model } = useFileTree({
    paths: [],
    itemHeight: rowHeight,
    initialExpansion,
    // Lazily listed folders would fold into their only child and look closed again.
    flattenEmptyDirectories: false,
    icons: TREE_ICONS,
    search: false,
    fileTreeSearchMode: "hide-non-matches",
    unsafeCSS: clipNames ? TREE_CSS + TREE_CLIP_CSS : TREE_CSS,
    // Called for every mounted row on every render: map lookups only.
    renderRowDecoration: ({ item }): FileTreeRowDecoration | null => {
      if (loading.current.has(item.path)) return { text: "…", title: t("code.tree.loading") };
      const c = countsRef.current?.get(item.path);
      if (!c) return null;
      return {
        text: `+${c.additions} -${c.deletions}`,
        title: t("code.diff.countsAria", { additions: c.additions, deletions: c.deletions }),
        parts: [
          { text: `+${c.additions}`, color: "var(--code-addition)" },
          // A plain leading space is collapsed by the row: a no-break one is not.
          { text: ` -${c.deletions}`, color: "var(--code-deletion)" },
        ],
      };
    },
    onSelectionChange: (selection) => {
      if (echo.current) return;
      const last = selection.at(-1);
      if (last && !last.endsWith("/")) callbacks.current.onSelect?.(last);
    },
  });

  const repaint = useCallback(() => model.setComposition(model.getComposition()), [model]);

  // ── Paths ──
  const shown = useRef<readonly string[] | null>(null);
  const activeQuery = useRef("");
  const unlisted = useRef(new Set<string>());
  useEffect(() => {
    const list = pathsOf(paths);
    const prepared = Array.isArray(paths) ? undefined : (paths as FileTreePreparedInput);
    const previous = shown.current;
    if (previous === null) {
      if (prepared) model.resetPaths({ preparedInput: prepared });
      else if (presorted) model.resetPaths({ preparedInput: preparePresortedFileTreeInput(list) });
      else model.resetPaths(list);
    } else if (previous.length <= RECONCILE_LIMIT && list.length <= RECONCILE_LIMIT && !prepared) {
      model.batch(pathUpdates(previous, list));
    } else {
      const initialExpandedPaths = openFolders(model, previous);
      model.resetPaths({
        preparedInput: prepared ?? preparePresortedFileTreeInput(presorted ? list : [...list].sort()),
        initialExpandedPaths,
      });
    }
    // Pierre keeps a search's matches from when it was set: a new list under
    // an open filter (a file created while filtering) must be searched again.
    const query = activeQuery.current;
    if (previous !== null && query && model.isSearchOpen()) {
      model.closeSearch();
      model.setSearch(query);
    }
    shown.current = list;
    unlisted.current = new Set(
      callbacks.current.onExpandDirectory ? list.filter((p) => p.endsWith("/")) : [],
    );
  }, [model, paths, presorted]);

  // Folders listed as "dir/" get their children the first time they open.
  useEffect(
    () =>
      model.subscribe(() => {
        if (!unlisted.current.size || model.isSearchOpen()) return;
        for (const dir of unlisted.current) {
          const item = model.getItem(dir);
          if (!isFolder(item) || !item.isExpanded() || loading.current.has(dir)) continue;
          const load = callbacks.current.onExpandDirectory;
          if (!load) return;
          loading.current.add(dir);
          repaint();
          void Promise.resolve(load(dir))
            .then((children) => {
              const ops = children
                .filter((path) => !model.getItem(path))
                .map((path) => ({ type: "add" as const, path }));
              for (const op of ops) if (op.path.endsWith("/")) unlisted.current.add(op.path);
              unlisted.current.delete(dir);
              if (ops.length) model.batch(ops);
            })
            .catch(() => {})
            .finally(() => {
              loading.current.delete(dir);
              repaint();
            });
        }
      }),
    [model, repaint],
  );

  // ── Status, counts ──
  useEffect(() => {
    model.setGitStatus(status ? [...status].map(([path, value]) => ({ path, status: value })) : undefined);
  }, [model, status]);
  useEffect(() => {
    repaint();
  }, [counts, t, repaint]);

  // ── Selection ──
  const reveal = useCallback(
    (path: string) => {
      const item = model.getItem(path);
      if (!item) return false;
      echo.current = true;
      for (const other of model.getSelectedPaths()) if (other !== path) model.getItem(other)?.deselect();
      let dir = "";
      for (const segment of path.split("/").slice(0, path.endsWith("/") ? -2 : -1)) {
        dir += `${segment}/`;
        const folder = model.getItem(dir);
        if (isFolder(folder)) folder.expand();
      }
      if (!item.isSelected()) item.select();
      model.scrollToPath(path, { offset: "nearest", focus: false });
      queueMicrotask(() => (echo.current = false));
      return true;
    },
    [model],
  );
  // A new selection is revealed once; a live list (a new array every 400 ms in
  // a running turn) only retries a selection not in the tree yet, so folders
  // the reader closed stay closed and the tree does not scroll back to it.
  const revealed = useRef<{ path: string; found: boolean } | null>(null);
  useEffect(() => {
    if (!selected) {
      revealed.current = null;
      return;
    }
    const last = revealed.current;
    if (last?.path === selected && last.found) return;
    revealed.current = { path: selected, found: reveal(selected) };
  }, [selected, reveal, paths]);

  // ── Filter ──
  const [ownFilter, setOwnFilter] = useState("");
  const filter = controlledFilter ?? ownFilter;
  const setFilter = (value: string) => {
    if (controlledFilter === undefined) setOwnFilter(value);
    onFilterChange?.(value);
  };
  const count = pathsOf(paths).length;
  useEffect(() => {
    const query = filter.trim();
    const apply = () => {
      activeQuery.current = query;
      if (query) model.setSearch(query);
      else model.closeSearch();
    };
    if (count < FILTER_DEBOUNCE_PATHS || !query) return apply();
    const timer = setTimeout(apply, FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [model, filter, count]);
  const matches = useFileTreeSelector(model, (m) => (m.isSearchOpen() ? m.getSearchMatchingPaths().length : -1));

  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ reveal, focusFilter: () => input.current?.focus(), model }), [reveal, model]);

  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hostStyle = useMemo<CSSProperties>(() => ({ height: "100%", colorScheme: theme }), [theme]);
  // Pierre filters by hiding non-matches, and with no match at all it shows everything.
  const noMatch = matches === 0 && !!filter.trim();
  return (
    <div className={`code-tree${className ? ` ${className}` : ""}`} style={style}>
      {showFilter && (
        <label className="code-tree-filter">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="m11 11 3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            ref={input}
            type="text"
            value={filter}
            placeholder={resolvedFilterPlaceholder}
            aria-label={resolvedFilterPlaceholder}
            spellCheck={false}
            onChange={(e) => setFilter(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && filter) {
                e.stopPropagation();
                setFilter("");
              }
            }}
          />
        </label>
      )}
      {count === 0 && <div className="code-tree-empty">{resolvedEmptyText}</div>}
      {noMatch && <div className="code-tree-empty">{resolvedNoMatchText}</div>}
      <div className={`code-tree-host${count === 0 || noMatch ? " is-hidden" : ""}`}>
        <FileTree
          model={model}
          aria-label={resolvedLabel}
          style={hostStyle}
          onClickCapture={(e) => {
            // Pierre reports nothing when the only selected row is clicked again.
            const only = model.getSelectedPaths();
            const hit = rowAt(e.nativeEvent);
            if (only.length === 1 && hit?.path === only[0] && !hit.path.endsWith("/"))
              callbacks.current.onSelect?.(hit.path);
          }}
          onPointerOver={(e) => {
            if (!callbacks.current.onHover) return;
            const hit = rowAt(e.nativeEvent);
            clearTimeout(hoverTimer.current);
            if (!hit || (!hoverFolders && hit.path.endsWith("/"))) return callbacks.current.onHover(null);
            const rect = hit.row.getBoundingClientRect();
            hoverTimer.current = setTimeout(() => callbacks.current.onHover?.({ path: hit.path, rect }), 0);
          }}
          onDoubleClick={(e) => {
            const hit = rowAt(e.nativeEvent);
            if (hit && !hit.path.endsWith("/")) callbacks.current.onOpen?.(hit.path);
          }}
          onPointerLeave={() => {
            clearTimeout(hoverTimer.current);
            callbacks.current.onHover?.(null);
          }}
        />
      </div>
    </div>
  );
}

const isFolder = (item: FileTreeItemHandle | null | undefined): item is FileTreeDirectoryHandle =>
  !!item && "expand" in item;

/** The row under an event: rows live in an open shadow root and carry their path. */
function rowAt(event: Event): { path: string; row: HTMLElement } | null {
  for (const node of event.composedPath())
    if (node instanceof HTMLElement && node.dataset.itemPath) return { path: node.dataset.itemPath, row: node };
  return null;
}

/** The folders open now, to reopen after a reset. */
function openFolders(model: FileTreeModel, paths: readonly string[]): string[] {
  const folders = new Set<string>();
  for (const path of paths) {
    let cut = path.indexOf("/");
    while (cut !== -1 && cut < path.length - 1) {
      folders.add(path.slice(0, cut + 1));
      cut = path.indexOf("/", cut + 1);
    }
    if (path.endsWith("/")) folders.add(path);
  }
  return [...folders].filter((dir) => {
    const item = model.getItem(dir);
    return isFolder(item) && item.isExpanded();
  });
}
