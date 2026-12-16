/**
 * The Revisione tab (design §5; Codex's recordings 14.22.32 / 14.22.48,
 * docs/review-files.md): a header row
 * with the repository, the level pill, the counters and seven tools; the
 * branch breadcrumb; the diff on the left and the changed files' tree, 285 px,
 * on the right.
 *
 * Everything comes from the shared review store: one summary per comparison,
 * patches fetched per file as the reader nears them (four at a time, the
 * nearest first), each highlighted into the worker pool before it replaces
 * its placeholder, so the list shows skeleton bars and then coloured code,
 * never Codex's black frame or its white uncoloured text. Past a size the
 * list would not stay smooth with, it shows one file at a time under Codex's
 * banner, chosen from the tree or with ‹ ›.
 */
import { EmptyGlyph } from "../EmptyState";
import {
  useContext,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { TabParked } from "../tabParked";
import type { Client } from "@cadrega/client";
import type {
  Conversation,
  DiffScope,
  Push,
  ReviewBases,
  ReviewFile,
  ReviewSummary,
} from "@cadrega/contracts";
import type { CodeViewItem, FileDiffMetadata } from "@pierre/diffs";
import { CxMenu, type CxItem } from "../CxMenu";
import { Icon, basename } from "../ui";
import { workspaceStore, type WorkspaceTab } from "../workspaceState";
import { formatTime, useT } from "../i18n";
import { getCodePool, primeDiff } from "./CodePool";
import { PathTree, type PathTreeHandle } from "./PathTree";
import {
  CodeFileHeader,
  CodeSkeletonView,
  ReviewCodeView,
  type CodeSurfaceOptions,
  type CodeViewHandle,
} from "./ReviewCodeView";
import {
  hashNumber,
  isPlaceholderDiff,
  parseReviewPatch,
  placeholderDiff,
  toDiffItem,
  type PathStatus,
} from "./pierre";
import {
  isReviewCancel,
  latestChangedRun,
  reviewScopeKey,
  reviewStore,
  toDiffScope,
  useReviewSummary,
  type PatchPriority,
  type ReviewScopeKind,
} from "./reviewStore";
import {
  effectiveLevel,
  estimateRows,
  fileNote,
  fileStatus,
  formatCount,
  isLargeReview,
  isNotRepository,
  levelLabel,
  levelsFor,
  incompletePatchNote,
  neighbourFile,
  olderTurnLabel,
} from "./reviewTabModel";
import "./review-tab.css";

export interface ReviewTabProps {
  client: Client;
  /** The chat in front: the turn and chat levels need it, the Git ones do not. */
  conversation?: Conversation;
  /** The chat's folder as the core resolves it (the Git levels, the watch lease). */
  cwd: string;
  /** Its `review` field is the level chosen (workspaceStore.setReviewScope). */
  tab: WorkspaceTab;
}

// ── What survives the tab going to the back (it unmounts) ───────────────────

/** Per tab and comparison: where the reader was, which files are folded. */
interface ScopeMemory {
  /** The list: the item at the top (its id and its file) and how far into it. */
  top?: { id: string; path: string; offset: number };
  /** One file at a time: the file shown and each file's scroll position. */
  file?: string;
  fileTop: Map<string, number>;
  collapsed: ReadonlySet<string>;
}
const memories = new Map<string, ScopeMemory>();
function memoryFor(key: string): ScopeMemory {
  let memory = memories.get(key);
  if (memory) memories.delete(key);
  else memory = { fileTop: new Map(), collapsed: new Set() };
  // Most recently used last; a hundred comparisons is plenty to come back to.
  memories.set(key, memory);
  for (const old of memories.keys()) {
    if (memories.size <= 100) break;
    memories.delete(old);
  }
  return memory;
}

/** The view's own choices, the same in every tab: a per-window convenience. */
interface ViewPrefs {
  wrap: boolean;
  split: boolean;
  tree: boolean;
}
const PREFS_KEY = "cadrega.review.view";
function readPrefs(): ViewPrefs {
  const fallback = { wrap: false, split: false, tree: true };
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<ViewPrefs>) };
  } catch {
    return fallback;
  }
}
function writePrefs(prefs: ViewPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage off: the choice lasts until the window closes.
  }
}

/**
 * The run of «Ultimo turno»: the latest turn of the chat that changed files,
 * read again when the transcript or a turn's diff changes.
 */
function useLatestRun(client: Client, conversationId: string | undefined) {
  const [, setTick] = useState(0);
  // Parked, it follows nothing; it reads the transcript when it comes back.
  const parked = useContext(TabParked);
  useEffect(() => {
    if (!conversationId || parked) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The client files a diff into its cell after the push listeners run.
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setTick((n) => n + 1), 0);
    };
    const offLayout = client.layout.subscribe(bump);
    const onPush = (push: Push) => {
      if (push.type === "events" && push.events.some((event) => event.type === "workspace.diff")) bump();
    };
    client.pushes.add(onPush);
    return () => {
      clearTimeout(timer);
      offLayout();
      client.pushes.delete(onPush);
    };
  }, [client, conversationId, parked]);
  return conversationId ? latestChangedRun(client, conversationId) : null;
}

/** A new chat's transcript may stay empty: past this the default is saved anyway. */
const TRANSCRIPT_WAIT_MS = 1200;
/**
 * Whether the chat's turns are known: true without a chat, once the transcript
 * holds items, or after TRANSCRIPT_WAIT_MS. The client offers no "page loaded"
 * signal; before its first page, `ids` is empty and the diffs are not there.
 */
function useTranscriptSettled(client: Client, conversationId: string | undefined) {
  const [waited, setWaited] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!conversationId) return;
    const timer = setTimeout(() => setWaited(conversationId), TRANSCRIPT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [conversationId]);
  // Read on every render: useLatestRun re-renders on each transcript change.
  return !conversationId || waited === conversationId || client.ids.get().length > 0;
}

/** «19:40», the time a turn started (or last changed files), for its labels. */
function turnTime(client: Client, runId: string | undefined) {
  if (!runId) return "";
  const at = client.turns.get(runId)?.get()?.startedAt ?? client.diffs.get(runId)?.get()?.updatedAt;
  return at ? formatTime(at) : "";
}

/** How long a passing remark stays under the header. */
const NOTICE_MS = 6000;

const cleanError = (error: unknown) =>
  String(error).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, "");

// ── The tab ─────────────────────────────────────────────────────────────────

export function ReviewTab({ client, conversation, cwd, tab }: ReviewTabProps) {
  const t = useT();
  const workspace = workspaceStore(client);
  const store = reviewStore(client);
  const conversationId = conversation?.id;
  const latestRun = useLatestRun(client, conversationId);
  const chosen = tab.review;
  const level = effectiveLevel(chosen?.scope, !!conversation, latestRun);
  // Design §5: the default applies at the first opening only; from then on the
  // tab keeps its level, so a turn that starts changing files later does not
  // pull a reader of «Non committate» away. It is saved once the chat's
  // transcript is in (its turns decide the default), or after a moment for a
  // chat that has none yet.
  const transcriptIn = useTranscriptSettled(client, conversationId);
  useEffect(() => {
    if (chosen?.scope || !transcriptIn) return;
    workspace.setReviewScope(tab.id, { scope: level });
  }, [chosen?.scope, transcriptIn, level, tab.id, workspace]);
  const pinnedRun = level === "turn" && chosen?.scope === "turn" ? chosen.runId : undefined;
  const runId = level === "turn" ? (pinnedRun ?? latestRun ?? undefined) : undefined;
  // A turn card's row or «Controllo» shows that turn, which may not be the latest.
  const olderTurn = !!pinnedRun && pinnedRun !== latestRun;
  const scope = toDiffScope({ kind: level, conversationId, runId, cwd, base: chosen?.base });
  const scopeKey = scope ? reviewScopeKey(scope) : "";
  const { summary, error, live, loading } = useReviewSummary(client, scope);
  const memory = useMemo(() => memoryFor(`${tab.id}\0${scopeKey}`), [tab.id, scopeKey]);

  const [prefs, setPrefs] = useState(readPrefs);
  const updatePrefs = useCallback(
    (patch: Partial<ViewPrefs>) =>
      setPrefs((previous) => {
        const next = { ...previous, ...patch };
        writePrefs(next);
        return next;
      }),
    [],
  );

  const files = summary?.files;
  const large = !!summary && isLargeReview(summary);

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(memory.collapsed);
  useEffect(() => setCollapsed(memory.collapsed), [memory]);
  const toggleFile = useCallback(
    (path: string) =>
      setCollapsed((previous) => {
        const next = new Set(previous);
        if (!next.delete(path)) next.add(path);
        memory.collapsed = next;
        return next;
      }),
    [memory],
  );
  const allCollapsed = !!files?.length && files.every((file) => collapsed.has(file.path));
  const collapseAll = () => {
    const next = allCollapsed ? new Set<string>() : new Set(files?.map((file) => file.path));
    memory.collapsed = next;
    setCollapsed(next);
  };

  // The file on screen: the tree's selection, and in the one-file mode the file shown.
  const [visible, setVisible] = useState<string | null>(memory.file ?? null);
  useEffect(() => setVisible(memory.file ?? null), [memory]);
  // A live comparison crossing the one-file threshold remounts the list in the
  // other mode: it opens on the file being read, not where that mode was last.
  const lastLarge = useRef(large);
  if (lastLarge.current !== large) {
    lastLarge.current = large;
    const reading = memory.file ?? visible;
    if (!large && reading && files?.some((file) => file.path === reading))
      memory.top = { id: reading, path: reading, offset: memory.fileTop.get(reading) ?? 0 };
    else if (large && visible) memory.file = visible;
  }
  const current =
    large && files?.length ? (files.find((file) => file.path === visible)?.path ?? files[0]!.path) : null;
  useEffect(() => {
    if (current) memory.file = current;
  }, [current, memory]);

  const list = useRef<DiffListHandle>(null);
  const tree = useRef<PathTreeHandle>(null);
  const select = useCallback(
    (path: string) => {
      setVisible(path);
      memory.file = path;
      if (!large) list.current?.reveal(path);
    },
    [large, memory],
  );

  // A row of the turn card asked for a file: shown once, then forgotten, so
  // coming back to the tab restores where the reader left off instead.
  const asked = chosen?.path;
  // The list mounted with it starts there; later lists (another level) start
  // where the reader left them.
  const [initialPath, setInitialPath] = useState(asked);
  useEffect(() => {
    if (!asked || !files?.some((file) => file.path === asked)) return;
    // The list may still be waiting for its first patch (or the viewer for its
    // highlighting) after a change of level: `reveal` then becomes where the
    // list starts, so the request is kept by the list until it is on screen.
    if (asked !== initialPath || large) select(asked);
    workspace.setReviewScope(tab.id, { path: undefined });
    setInitialPath(undefined);
  }, [asked, files, initialPath, large, select, tab.id, workspace]);

  const setLevel = (kind: ReviewScopeKind) =>
    workspace.setReviewScope(tab.id, {
      scope: kind,
      // «Ultimo turno» chosen from the menu follows the latest turn.
      ...(kind === "turn" ? { runId: undefined } : {}),
    });

  // A passing remark (an incomplete «Copia patch»): it goes by itself.
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const repoPath = summary?.worktree ?? cwd;
  const failed = !summary && !!error;
  const notRepository = isNotRepository(error);

  const status = useMemo(() => {
    const map = new Map<string, PathStatus>();
    for (const file of files ?? []) map.set(file.path, fileStatus(file));
    return map;
  }, [files]);
  const paths = useMemo(() => files?.map((file) => file.path) ?? [], [files]);

  let body: ReactNode;
  if (!scope)
    body = (
      <ReviewEmpty
        title={t("code.review.empty.noTurnsTitle")}
        detail={t("code.review.empty.noTurnsDetail")}
      />
    );
  else if (failed)
    body = notRepository ? (
      <ReviewEmpty title={t("code.review.empty.noRepoTitle")} detail={t("code.review.empty.noRepoDetail")} />
    ) : (
      <ReviewEmpty title={t("code.review.empty.readErrorTitle")} detail={error!}>
        <button type="button" className="rv-retry" onClick={() => store.refresh(scope)}>
          {t("common.retry")}
        </button>
      </ReviewEmpty>
    );
  else if (!summary || loading)
    body = (
      <div className="rv-diff">
        <CodeSkeletonView seed={scopeKey} />
      </div>
    );
  else if (!summary.files.length)
    body = (
      <ReviewEmpty
        title={t("code.review.empty.noChangesTitle")}
        detail={
          level === "turn"
            ? t("code.review.empty.noChangesTurn")
            : level === "branch"
              ? t("code.review.empty.noChangesBranch")
              : t("code.review.empty.noChangesDefault")
        }
      />
    );
  else
    body = (
      <>
        <div className="rv-diff">
          <DiffList
            key={`${scopeKey}\0${large ? "one" : "all"}`}
            ref={list}
            client={client}
            scope={scope}
            summary={summary}
            current={current}
            memory={memory}
            initialPath={initialPath}
            collapsed={collapsed}
            onToggle={toggleFile}
            wrap={prefs.wrap}
            split={prefs.split}
            onVisible={setVisible}
          />
        </div>
        {prefs.tree && (
          <aside className="rv-tree" aria-label={t("code.review.changedFiles")}>
            <PathTree
              ref={tree}
              paths={paths}
              presorted
              status={status}
              selected={large ? current : visible}
              onSelect={select}
              initialExpansion="open"
              label={t("code.review.changedFiles")}
              emptyText={t("code.tree.empty")}
            />
          </aside>
        )}
      </>
    );

  return (
    <div className="rv-tab">
      <ReviewHeader
        client={client}
        repoName={basename(repoPath) || repoPath}
        repoPath={repoPath}
        level={level}
        levelText={olderTurn ? olderTurnLabel(turnTime(client, pinnedRun)) : levelLabel(level)}
        followsLatest={!olderTurn}
        hasChat={!!conversation}
        onLevel={setLevel}
        summary={failed ? null : summary}
        prefs={prefs}
        onPrefs={updatePrefs}
        canCollapse={!!files?.length}
        allCollapsed={allCollapsed}
        onCollapseAll={collapseAll}
        onRefresh={() => scope && store.refresh(scope)}
        onSearch={() => {
          if (!prefs.tree) updatePrefs({ tree: true });
          // The tree mounts with the preference: its filter exists a frame later.
          requestAnimationFrame(() => tree.current?.focusFilter());
        }}
        onCopyPatch={() => {
          if (!scope || !summary) return;
          void copyPatch(client, scope, summary, large ? current : null).then((result) =>
            setNotice(result && incompletePatchNote(result)),
          );
        }}
      />
      <Breadcrumb
        client={client}
        cwd={cwd}
        level={level}
        summary={failed ? null : summary}
        chosenBase={chosen?.base}
        runId={runId}
        live={live}
        onBase={(base) => workspace.setReviewScope(tab.id, { base })}
      />
      {large && files && (
        <LargeBanner
          onPrevious={
            neighbourFile(files, current, -1) ? () => select(neighbourFile(files, current, -1)!.path) : undefined
          }
          onNext={neighbourFile(files, current, 1) ? () => select(neighbourFile(files, current, 1)!.path) : undefined}
        />
      )}
      {summary?.truncated && !failed && (
        <p className="rv-note">{t("code.review.tooManyUntracked")}</p>
      )}
      {notice && (
        <p className="rv-note" role="status">
          {notice}
        </p>
      )}
      <div className={`rv-body${prefs.tree ? "" : " is-treeless"}`}>{body}</div>
    </div>
  );
}
export default ReviewTab;

function ReviewEmpty({ title, detail, children }: { title: string; detail: string; children?: ReactNode }) {
  return (
    <div className="rv-empty">
      <EmptyGlyph kind="review" size={46} className="rv-empty-icon" />
      <p className="rv-empty-title">{title}</p>
      <p className="rv-empty-detail">{detail}</p>
      {children}
    </div>
  );
}

/**
 * «Copia patch»: the comparison's patch, or the file shown when one is shown at
 * a time. The per-file patches carry no binary data and stop at the store's
 * size cap, so what they leave out is counted: the tab says the copy is
 * incomplete instead of handing over a patch that silently misses files.
 * Resolves to the files left out or cut, or null when nothing was copied.
 */
async function copyPatch(
  client: Client,
  scope: DiffScope,
  summary: ReviewSummary,
  only: string | null,
): Promise<{ excluded: number; cut: number } | null> {
  const store = reviewStore(client);
  const targets = only ? summary.files.filter((file) => file.path === only) : summary.files;
  const text = targets.filter((file) => !file.binary);
  try {
    const patches = await Promise.all(
      text.map((file) => store.patch(scope, summary.key, file, { priority: "background" })),
    );
    await navigator.clipboard.writeText(patches.map((patch) => patch.text).join(""));
    return { excluded: targets.length - text.length, cut: patches.filter((patch) => patch.truncated).length };
  } catch (error) {
    if (!isReviewCancel(error)) client.error.set(cleanError(error));
    return null;
  }
}


// ── Header row: repository, level, counters, tools ──────────────────────────

type HeaderMenu = "repo" | "level" | "more";

function ReviewHeader({
  client,
  repoName,
  repoPath,
  level,
  levelText,
  followsLatest,
  hasChat,
  onLevel,
  summary,
  prefs,
  onPrefs,
  canCollapse,
  allCollapsed,
  onCollapseAll,
  onRefresh,
  onSearch,
  onCopyPatch,
}: {
  client: Client;
  repoName: string;
  repoPath: string;
  level: ReviewScopeKind;
  /** The pill's text: the level's name, or the older turn shown. */
  levelText: string;
  /** False while an older turn is pinned: «Ultimo turno» is then not the one shown. */
  followsLatest: boolean;
  hasChat: boolean;
  onLevel(kind: ReviewScopeKind): void;
  summary: ReviewSummary | null;
  prefs: ViewPrefs;
  onPrefs(patch: Partial<ViewPrefs>): void;
  canCollapse: boolean;
  allCollapsed: boolean;
  onCollapseAll(): void;
  onRefresh(): void;
  onSearch(): void;
  onCopyPatch(): void;
}) {
  const t = useT();
  const [menu, setMenu] = useState<{ which: HeaderMenu; anchor: HTMLElement } | null>(null);
  const toggle = (which: HeaderMenu) => (event: React.MouseEvent<HTMLElement>) => {
    const anchor = event.currentTarget;
    setMenu((open) => (open?.which === which ? null : { which, anchor }));
  };
  const canOpen = !!window.cadregaDesktop?.openWith;
  const reveal = () =>
    void window.cadregaDesktop?.openWith?.("finder", repoPath).catch((error) => client.error.set(cleanError(error)));
  const copyPath = () =>
    void navigator.clipboard.writeText(repoPath).catch((error) => client.error.set(cleanError(error)));
  const check = <Icon name="check" className="rv-menu-check" />;
  const items: CxItem[] =
    menu?.which === "repo"
      ? [
          { label: t("code.review.menu.copyPath"), icon: "cxCopy", onSelect: copyPath },
          { label: t("code.review.menu.openInFinder"), icon: "cxFolderOpen", disabled: !canOpen, onSelect: reveal },
        ]
      : menu?.which === "level"
        ? levelsFor(hasChat).map((option) => ({
            key: option.kind,
            label: option.label,
            trailing: option.kind === level && (option.kind !== "turn" || followsLatest) ? check : undefined,
            onSelect: () => onLevel(option.kind),
          }))
        : [
            {
              label: t("code.review.wrap"),
              icon: "text",
              trailing: prefs.wrap ? check : undefined,
              onSelect: () => onPrefs({ wrap: !prefs.wrap }),
            },
            { label: t("code.review.menu.copyPatch"), icon: "cxCopy", disabled: !summary?.files.length, onSelect: onCopyPatch },
            { kind: "separator" },
            { label: t("code.review.menu.openInFinder"), icon: "cxFolderOpen", disabled: !canOpen, onSelect: reveal },
          ];
  return (
    <div className="rv-head">
      <button
        type="button"
        className={`rv-repo${menu?.which === "repo" ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={menu?.which === "repo"}
        title={repoPath}
        onClick={toggle("repo")}
      >
        <span className="rv-repo-name">{repoName}</span>
        <Chevron />
      </button>
      <button
        type="button"
        className={`rv-level${menu?.which === "level" ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={menu?.which === "level"}
        aria-label={t("code.review.levelAria", { level: levelText })}
        onClick={toggle("level")}
      >
        <span>{levelText}</span>
        <Chevron small />
      </button>
      {summary && (
        <span className="rv-counts" aria-label={t("code.diff.countsAria", { additions: summary.additions, deletions: summary.deletions })}>
          <span className="is-added">+{formatCount(summary.additions)}</span>
          <span className="is-deleted">-{formatCount(summary.deletions)}</span>
        </span>
      )}
      <div className="rv-tools" role="toolbar" aria-label={t("code.review.toolbarAria")}>
        <ToolButton label={t("code.review.moreActions")} open={menu?.which === "more"} onClick={toggle("more")} menu muted>
          <Icon name="dots" className="rv-dots" />
        </ToolButton>
        <ToolButton label={t("code.review.searchFiles")} onClick={onSearch} muted>
          <FileSearchGlyph />
        </ToolButton>
        <ToolButton label={t("code.review.refresh")} onClick={onRefresh}>
          <Icon name="refresh" />
        </ToolButton>
        <ToolButton label={t("code.review.wrap")} active={prefs.wrap} onClick={() => onPrefs({ wrap: !prefs.wrap })}>
          <WrapGlyph />
        </ToolButton>
        <ToolButton
          label={allCollapsed ? t("code.review.expandAllDiffs") : t("code.review.collapseAllDiffs")}
          disabled={!canCollapse}
          onClick={onCollapseAll}
        >
          <CollapseGlyph expand={allCollapsed} />
        </ToolButton>
        <ToolButton
          label={prefs.split ? t("code.review.unifiedView") : t("code.review.splitView")}
          onClick={() => onPrefs({ split: !prefs.split })}
        >
          <StyleGlyph split={prefs.split} />
        </ToolButton>
        <ToolButton
          label={prefs.tree ? t("code.review.hideTree") : t("code.review.showTree")}
          active={prefs.tree}
          onClick={() => onPrefs({ tree: !prefs.tree })}
        >
          <Icon name="cxFiles" />
        </ToolButton>
      </div>
      {menu && (
        <CxMenu
          anchor={menu.anchor}
          items={items}
          align={menu.which === "more" ? "end" : "start"}
          width={menu.which === "more" ? 250 : 220}
          label={
            menu.which === "repo"
              ? t("code.review.menu.repository")
              : menu.which === "level"
                ? t("code.review.menu.levelLabel")
                : t("code.review.moreActions")
          }
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function ToolButton({
  label,
  active,
  open,
  muted,
  menu,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  open?: boolean;
  muted?: boolean;
  menu?: boolean;
  disabled?: boolean;
  onClick(event: React.MouseEvent<HTMLElement>): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`rv-tool${active ? " is-active" : ""}${open ? " is-open" : ""}${muted ? " is-muted" : ""}`}
      aria-label={label}
      aria-pressed={active}
      aria-haspopup={menu ? "menu" : undefined}
      aria-expanded={menu ? !!open : undefined}
      // Codex puts the review toolbar's tooltips above it (rev-19).
      data-tip={label}
      data-tip-place="above"
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

// Codex's glyphs (rev-07, rev-08), redrawn on the 24-unit grid of icons.ts.
const Chevron = ({ small }: { small?: boolean }) => (
  <svg className={small ? "rv-chevron is-small" : "rv-chevron"} viewBox="0 0 12 8" aria-hidden="true">
    <path
      d="M1.5 1.75 6 6.25l4.5-4.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
const glyph = (children: ReactNode) => (
  <svg
    className="icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);
const FileSearchGlyph = () =>
  glyph(
    <>
      <path d="M11.6 20.5H7A2.5 2.5 0 0 1 4.5 18V5.8A2.3 2.3 0 0 1 6.8 3.5h5.9l4.8 4.9v2.6" />
      <path d="M12.6 3.7v3.4a1.6 1.6 0 0 0 1.6 1.6h3.3" />
      <circle cx="16.1" cy="16.2" r="2.9" />
      <path d="m18.2 18.3 2.3 2.3" />
    </>,
  );
const WrapGlyph = () =>
  glyph(
    <>
      <path d="M3.5 12h16" />
      <path d="m15.6 8.1 3.9 3.9-3.9 3.9" />
      <path d="M11 4.5v3.4M11 16.1v3.4" />
    </>,
  );
const CollapseGlyph = ({ expand }: { expand: boolean }) =>
  glyph(
    expand ? (
      <>
        <path d="M7 10.2V3.8M4.3 6.4 7 3.7l2.7 2.7M7 13.8v6.4M4.3 17.6 7 20.3l2.7-2.7" />
        <path d="M13.5 9.5h7M13.5 14.5h7" />
      </>
    ) : (
      <>
        <path d="M7 3.5v6.4M4.3 7.2 7 9.9l2.7-2.7M7 20.5v-6.4M4.3 16.8 7 14.1l2.7 2.7" />
        <path d="M13.5 9.5h7M13.5 14.5h7" />
      </>
    ),
  );
/** Unified: red over green; split: red beside green, in the diff's own colours. */
const StyleGlyph = ({ split }: { split: boolean }) => (
  <svg className="icon rv-style-glyph" viewBox="0 0 24 24" aria-hidden="true">
    {split ? (
      <>
        <path d="M6.4 4.6h5.6v14.8H6.4a1.8 1.8 0 0 1-1.8-1.8V6.4a1.8 1.8 0 0 1 1.8-1.8Z" className="is-deleted" />
        <path d="M12 4.6h5.6a1.8 1.8 0 0 1 1.8 1.8v11.2a1.8 1.8 0 0 1-1.8 1.8H12Z" className="is-added" />
      </>
    ) : (
      <>
        <path d="M4.6 6.4a1.8 1.8 0 0 1 1.8-1.8h11.2a1.8 1.8 0 0 1 1.8 1.8V12H4.6Z" className="is-deleted" />
        <path d="M4.6 12h14.8v5.6a1.8 1.8 0 0 1-1.8 1.8H6.4a1.8 1.8 0 0 1-1.8-1.8Z" className="is-added" />
      </>
    )}
    <rect x="4.6" y="4.6" width="14.8" height="14.8" rx="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" />
  </svg>
);

// ── Breadcrumb: branch → base, or what the level compares ──────────────────

function Breadcrumb({
  client,
  cwd,
  level,
  summary,
  chosenBase,
  runId,
  live,
  onBase,
}: {
  client: Client;
  cwd: string;
  level: ReviewScopeKind;
  summary: ReviewSummary | null;
  chosenBase?: string;
  runId?: string;
  live: boolean;
  onBase(base: string): void;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [bases, setBases] = useState<ReviewBases | null>(null);
  const [basesError, setBasesError] = useState<string | null>(null);
  useEffect(() => {
    if (!anchor) return;
    let current = true;
    setBasesError(null);
    client
      .request<ReviewBases>({ method: "review.bases", cwd })
      .then((value) => {
        if (current) setBases(value);
      })
      .catch((error) => {
        if (current) setBasesError(cleanError(error));
      });
    return () => {
      current = false;
    };
  }, [anchor, client, cwd]);

  const branch = summary
    ? (summary.branch ?? (summary.head ? summary.head.slice(0, 8) : t("code.review.breadcrumb.noCommits")))
    : "";
  if (level === "branch") {
    const base = summary?.base ?? chosenBase ?? bases?.defaultBase ?? "";
    const pick = (name: string): CxItem => ({
      key: name,
      label: name,
      trailing: name === base ? <Icon name="check" className="rv-menu-check" /> : undefined,
      onSelect: () => onBase(name),
    });
    const items: CxItem[] = basesError
      ? [{ label: basesError, disabled: true }]
      : !bases
        ? [{ label: t("common.loading"), disabled: true }]
        : [
            ...(bases.remote.length
              ? [{ kind: "heading" as const, key: "remote", label: t("code.review.breadcrumb.remoteBranches") }, ...bases.remote.map(pick)]
              : []),
            ...(bases.local.length
              ? [{ kind: "heading" as const, key: "local", label: t("code.review.breadcrumb.localBranches") }, ...bases.local.map(pick)]
              : []),
            ...(bases.truncated ? [{ label: t("code.review.breadcrumb.moreBranches"), disabled: true }] : []),
          ];
    return (
      <div className="rv-crumbs">
        {branch && <span className="rv-crumb">{branch}</span>}
        {branch && <Icon name="forward" className="rv-crumb-arrow" />}
        <button
          type="button"
          className={`rv-base${anchor ? " is-open" : ""}`}
          aria-haspopup="menu"
          aria-expanded={!!anchor}
          aria-label={base ? t("code.review.breadcrumb.baseAria", { base }) : t("code.review.breadcrumb.baseAriaDefault")}
          onClick={(event) => {
            const el = event.currentTarget;
            setAnchor((open) => (open ? null : el));
          }}
        >
          <span className="rv-crumb">{base || t("code.review.breadcrumb.defaultBase")}</span>
          <Chevron />
        </button>
        {anchor && (
          <CxMenu
            anchor={anchor}
            items={items}
            width={320}
            className="rv-base-menu"
            label={t("code.review.breadcrumb.baseLabel")}
            onClose={() => setAnchor(null)}
          />
        )}
      </div>
    );
  }
  const time = turnTime(client, runId);
  const what =
    level === "turn"
      ? time
        ? live
          ? t("code.review.breadcrumb.turnAtLive", { time })
          : t("code.review.turnAt", { time })
        : live
          ? t("code.review.breadcrumb.lastTurnLive")
          : t("code.review.level.turn")
      : level === "chat"
        ? live
          ? t("code.review.breadcrumb.allTurnsLive")
          : t("code.review.breadcrumb.allTurns")
        : level === "staged"
          ? t("code.review.breadcrumb.staged")
          : level === "unstaged"
            ? t("code.review.breadcrumb.unstaged")
            : t("code.review.breadcrumb.uncommitted");
  return (
    <div className="rv-crumbs">
      {branch && <span className="rv-crumb">{branch}</span>}
      {branch && <span className="rv-crumb-dot" aria-hidden="true" />}
      <span className="rv-crumb">{what}</span>
    </div>
  );
}

function LargeBanner({ onPrevious, onNext }: { onPrevious?: () => void; onNext?: () => void }) {
  const t = useT();
  return (
    <div className="rv-banner" role="status">
      <Icon name="info" className="rv-banner-icon" />
      <span className="rv-banner-text">{t("code.review.largeBanner")}</span>
      <button
        type="button"
        className="rv-banner-step"
        aria-label={t("code.review.previousFile")}
        data-tip={t("code.review.previousFile")}
        disabled={!onPrevious}
        onClick={onPrevious}
      >
        <Icon name="left" />
      </button>
      <button
        type="button"
        className="rv-banner-step"
        aria-label={t("code.review.nextFile")}
        data-tip={t("code.review.nextFile")}
        disabled={!onNext}
        onClick={onNext}
      >
        <Icon name="right" />
      </button>
    </div>
  );
}

// ── The diff: every file in one list, or one at a time ──────────────────────

interface DiffListHandle {
  /** Brings a file to the top of the list. */
  reveal(path: string): void;
}
interface DiffListProps {
  client: Client;
  scope: DiffScope;
  summary: ReviewSummary;
  /** One file at a time: the file to show; null shows the whole list. */
  current: string | null;
  memory: ScopeMemory;
  /** Opened from a row of the turn card: this file first. */
  initialPath?: string;
  collapsed: ReadonlySet<string>;
  onToggle(path: string): void;
  wrap: boolean;
  split: boolean;
  onVisible(path: string): void;
  ref?: Ref<DiffListHandle>;
}
/** Where a list opens: an item and how far into it, or (one file at a time) a scroll position. */
interface ListStart {
  id: string;
  path: string;
  offset: number;
  position: boolean;
}
interface LoadedPatch {
  key: string;
  diffs: FileDiffMetadata[];
  truncated: boolean;
}

/** How far past the viewport patches are asked for, in viewport heights. */
const AHEAD_SCREENS = 2;
/** Patches asked for per scroll step at most: many tiny files must not flood the queue. */
const WINDOW_FILES = 32;
/** A file's highlighting may take this long before it is shown uncoloured anyway. */
const PRIME_WAIT_MS = 1500;

/** Files whose patch has rows: binary files, mode changes and pure renames have none. */
const hasRows = (file: ReviewFile) =>
  !file.binary && file.kind !== "mode" && !(file.kind === "rename" && !file.additions && !file.deletions);

const DiffList = memo(function DiffList({
  client,
  scope,
  summary,
  current,
  memory,
  initialPath,
  collapsed,
  onToggle,
  wrap,
  split,
  onVisible,
  ref,
}: DiffListProps) {
  const t = useT();
  const store = reviewStore(client);
  const single = current !== null;
  const files = summary.files;
  const byPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files]);

  // ── Patches, loaded as the reader nears them ──
  // Patches the store still holds are there from the first render: coming
  // back to the tab shows the same heights at once, with no skeleton.
  const [cached] = useState(() => {
    const map = new Map<string, LoadedPatch>();
    for (const file of files) {
      if (!hasRows(file)) continue;
      const patch = store.peekPatch(scope, summary.key, file);
      if (!patch) continue;
      const key = store.patchKey(scope, summary.key, file);
      map.set(file.path, { key, diffs: parseReviewPatch(patch.text, key, "u3").files, truncated: patch.truncated });
    }
    return map;
  });
  const loaded = useRef(cached);
  const failed = useRef(new Map<string, string>());
  const inflight = useRef(new Map<string, { path: string; controller: AbortController }>());
  const [revision, setRevision] = useState(0);
  const bumpTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Patches landing together become one new item list, not one each.
  const bump = useCallback(() => {
    if (bumpTimer.current !== undefined) return;
    bumpTimer.current = setTimeout(() => {
      bumpTimer.current = undefined;
      setRevision((n) => n + 1);
    }, 16);
  }, []);
  useEffect(
    () => () => {
      clearTimeout(bumpTimer.current);
      for (const { controller } of inflight.current.values()) controller.abort();
    },
    [],
  );
  const request = useCallback(
    (file: ReviewFile, priority: PatchPriority) => {
      if (!hasRows(file)) return;
      const key = store.patchKey(scope, summary.key, file);
      if (loaded.current.get(file.path)?.key === key || failed.current.has(key) || inflight.current.has(key)) return;
      const controller = new AbortController();
      inflight.current.set(key, { path: file.path, controller });
      store
        .patch(scope, summary.key, file, { priority, signal: controller.signal })
        .then(async (patch) => {
          const diffs = parseReviewPatch(patch.text, key, "u3").files;
          // Coloured before it replaces the skeleton: no frame of plain text.
          await Promise.race([Promise.all(diffs.map((diff) => primeDiff(diff))), delay(PRIME_WAIT_MS)]);
          if (controller.signal.aborted) return;
          loaded.current.set(file.path, { key, diffs, truncated: patch.truncated });
          bump();
        })
        .catch((error) => {
          if (isReviewCancel(error)) return;
          failed.current.set(key, cleanError(error));
          bump();
        })
        .finally(() => {
          if (inflight.current.get(key)?.controller === controller) inflight.current.delete(key);
        });
    },
    [store, scope, summary.key, bump],
  );

  // ── Which files are shown ──
  const isReady = (file: ReviewFile) => {
    if (!hasRows(file) || collapsed.has(file.path)) return true;
    const key = store.patchKey(scope, summary.key, file);
    return loaded.current.get(file.path)?.key === key || failed.current.has(key);
  };
  // One at a time, the previous file stays until the next one is ready, so
  // stepping through files never passes through a skeleton.
  const shownFile = useRef<string | null>(null);
  let shown: readonly ReviewFile[] = files;
  if (single) {
    const wanted = byPath.get(current) ?? files[0]!;
    const previous = shownFile.current ? byPath.get(shownFile.current) : undefined;
    shown = [isReady(wanted) || !previous ? wanted : previous];
  }
  useLayoutEffect(() => {
    if (single) shownFile.current = shown[0]?.path ?? null;
  });

  // The item the first frame shows, highlighted before the skeleton goes. A
  // file revealed before the viewer is up (a turn card's row right after a
  // change of level) replaces it, so the list opens there instead of dropping
  // the request.
  const [start, setStart] = useState<ListStart>(() => {
    if (single)
      return { id: shown[0]!.path, path: shown[0]!.path, offset: memory.fileTop.get(shown[0]!.path) ?? 0, position: true };
    const asked = initialPath && byPath.has(initialPath) ? initialPath : undefined;
    if (asked) return { id: asked, path: asked, offset: 0, position: false };
    const kept = memory.top && byPath.has(memory.top.path) ? memory.top : undefined;
    return kept ? { ...kept, position: false } : { id: files[0]!.path, path: files[0]!.path, offset: 0, position: false };
  });
  const startFile = byPath.get(start.path) ?? files[0]!;
  useEffect(() => {
    request(startFile, "visible");
    // The next few too: the first screen usually holds more than one file.
    const at = files.indexOf(startFile);
    for (const file of files.slice(at + 1, at + 4)) request(file, "near");
    // For the first frame (and a start moved before it); scrolling takes over afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startFile]);
  // One at a time: the file asked for, and its neighbours for ‹ ›.
  useEffect(() => {
    if (!single) return;
    const file = byPath.get(current);
    if (!file) return;
    request(file, "visible");
    const at = files.indexOf(file);
    if (files[at + 1]) request(files[at + 1]!, "near");
    if (files[at - 1]) request(files[at - 1]!, "background");
  }, [single, current, byPath, files, request]);

  // ── Items ──
  const idToFile = useRef(new Map<string, ReviewFile>());
  /** Each file's first item: what the tree's selection scrolls to. */
  const firstItem = useRef(new Map<string, string>());
  const placeholders = useRef(new Map<string, { rows: number; diff: FileDiffMetadata }>());
  const items = useMemo(() => {
    const out: CodeViewItem<undefined>[] = [];
    const ids = new Map<string, ReviewFile>();
    const firsts = new Map<string, string>();
    for (const file of shown) {
      const folded = collapsed.has(file.path);
      // A patch of an older version stays until the new one is here: a live
      // turn repaints a file once, when its new rows are ready.
      const entry = loaded.current.get(file.path);
      if (entry?.diffs.length) {
        // pierre.ts's ids (diffItemId): the path, then "path#type" for the
        // second entry of a type change, as on every other code surface.
        for (const diff of entry.diffs) {
          const item = toDiffItem<undefined>(diff, { collapsed: folded });
          ids.set(item.id, file);
          if (!firsts.has(file.path)) firsts.set(file.path, item.id);
          out.push(item);
        }
        continue;
      }
      // Not loaded yet (or nothing to show): blank rows as tall as the patch will be.
      const rows = entry || !hasRows(file) ? 0 : estimateRows(file);
      let holder = placeholders.current.get(file.path);
      if (!holder || holder.rows !== rows) {
        holder = { rows, diff: placeholderDiff(file.path, rows, file.previousPath) };
        placeholders.current.set(file.path, holder);
      }
      ids.set(file.path, file);
      firsts.set(file.path, file.path);
      out.push({
        id: file.path,
        type: "diff",
        fileDiff: holder.diff,
        collapsed: folded,
        version: hashNumber(`ph:${rows}:${folded ? 1 : 0}`),
      });
    }
    idToFile.current = ids;
    firstItem.current = firsts;
    return out;
    // `revision` stands for the loaded patches, kept in a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [single ? shown[0] : shown, collapsed, revision]);

  // ── Scroll: the file on screen, the patches ahead, the position to come back to ──
  const view = useRef<CodeViewHandle<undefined, undefined> | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const onVisibleRef = useRef(onVisible);
  onVisibleRef.current = onVisible;
  const lastVisible = useRef<string | null>(null);
  /** The file the reader picked in the tree: it stays selected while its header
   * is on screen, also when the list cannot bring it to the top (the last files). */
  const pinned = useRef<string | null>(null);
  const frame = useRef(0);
  const rehighlighting = useRef(new Set<FileDiffMetadata>());
  const rehighlight = useCallback((diff: FileDiffMetadata) => {
    if (rehighlighting.current.has(diff)) return;
    rehighlighting.current.add(diff);
    void primeDiff(diff).finally(() => rehighlighting.current.delete(diff));
  }, []);
  const update = useCallback(() => {
    frame.current = 0;
    const viewer = view.current?.getInstance();
    const list = itemsRef.current;
    if (!viewer || !list.length) return;
    const top = viewer.getScrollTop(),
      height = viewer.getHeight();
    if (single) {
      const shownPath = idToFile.current.get(list[0]!.id)?.path;
      if (shownPath) memory.fileTop.set(shownPath, top);
      return;
    }
    // The last item starting above the top edge (a few pixels of slack).
    let low = 0,
      high = list.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((viewer.getTopForItem(list[mid]!.id) ?? 0) <= top + 4) low = mid;
      else high = mid - 1;
    }
    const first = list[low]!;
    const file = idToFile.current.get(first.id);
    if (file) memory.top = { id: first.id, path: file.path, offset: top - (viewer.getTopForItem(first.id) ?? 0) };
    const pin = pinned.current;
    if (pin) {
      const pinTop = viewer.getTopForItem(firstItem.current.get(pin) ?? pin);
      if (pinTop === undefined || pinTop < top - 4 || pinTop >= top + height)
        pinned.current = null;
    }
    if (!pinned.current && file && file.path !== lastVisible.current) {
      lastVisible.current = file.path;
      onVisibleRef.current(file.path);
    }
    // Patches for what is on screen, then for what comes next.
    const wanted = new Set<string>();
    const pool = getCodePool();
    for (let index = Math.max(0, low - 1), count = 0; index < list.length && count < WINDOW_FILES; index++) {
      const item = list[index]!;
      const itemTop = viewer.getTopForItem(item.id) ?? 0;
      if (itemTop > top + height * (1 + AHEAD_SCREENS)) break;
      // Loaded patches near the viewport stay highlighted: the lookup marks
      // them recently used in the pool's cache, and one the cache has let go
      // (other surfaces share its 240 entries) is highlighted again before it
      // scrolls in, so it never comes back as plain white text.
      if (pool && item.type === "diff" && !isPlaceholderDiff(item.fileDiff) && !pool.getDiffResultCache(item.fileDiff))
        rehighlight(item.fileDiff);
      const target = idToFile.current.get(item.id);
      if (!target || wanted.has(target.path) || collapsed.has(target.path)) continue;
      wanted.add(target.path);
      count++;
      request(target, itemTop < top + height ? "visible" : "near");
    }
    // Asks for files scrolled far past leave the queue.
    for (const [key, { path, controller }] of inflight.current)
      if (!wanted.has(path)) {
        controller.abort();
        inflight.current.delete(key);
      }
  }, [single, memory, collapsed, request, rehighlight]);
  const schedule = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(update);
  }, [update]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  // New heights after patches land change what is on screen.
  useEffect(schedule, [items, schedule]);

  const scheduleRef = useRef(schedule);
  scheduleRef.current = schedule;
  const restored = useRef(false);
  /** The start's item: its own id while it exists, else its file's first item (a placeholder, a new version). */
  const startId = () =>
    itemsRef.current.some((item) => item.id === start.id) ? start.id : firstItem.current.get(start.path);
  const attach = useCallback(
    (handle: CodeViewHandle<undefined, undefined> | null) => {
      view.current = handle;
      // Once per mount: a later attach (the viewer's error boundary remounting
      // it) must not pull the reader back to where the tab opened.
      if (!handle || restored.current) return;
      restored.current = true;
      // The CodeView has its items by now (its layout effects ran first):
      // scrolling here happens before the first frame is painted.
      if (start.position) {
        if (start.offset) handle.scrollTo({ type: "position", position: start.offset });
      } else {
        const id = startId();
        if (id && (id !== itemsRef.current[0]?.id || start.offset))
          handle.scrollTo({ type: "item", id, align: "start", offset: -start.offset });
      }
      scheduleRef.current();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [start],
  );

  // One at a time: a newly shown file opens where the reader left it.
  const lastShown = useRef<string | null>(single ? shown[0]!.path : null);
  useLayoutEffect(() => {
    if (!single) return;
    const path = items[0] && idToFile.current.get(items[0].id)?.path;
    if (!path || path === lastShown.current) return;
    lastShown.current = path;
    view.current?.scrollTo({ type: "position", position: memory.fileTop.get(path) ?? 0 });
  }, [single, items, memory]);

  useImperativeHandle(
    ref,
    () => ({
      reveal(path: string) {
        const file = byPath.get(path);
        if (!file) return;
        request(file, "hover");
        lastVisible.current = path;
        pinned.current = path;
        // Not on screen yet (the first patch or its highlighting is still on
        // its way): the list will open on this file instead.
        if (!view.current) {
          setStart({ id: firstItem.current.get(path) ?? path, path, offset: 0, position: false });
          return;
        }
        view.current.scrollTo({
          type: "item",
          id: firstItem.current.get(path) ?? path,
          align: "start",
          behavior: "instant",
        });
      },
    }),
    [byPath, request],
  );

  const surface = useMemo<CodeSurfaceOptions>(
    () => ({ diffStyle: split ? "split" : "unified", wrap, separators: "line-info-basic" }),
    [split, wrap],
  );
  const renderHeader = useCallback(
    (item: CodeViewItem<undefined>) => {
      const file = idToFile.current.get(item.id);
      if (!file) return null;
      const error = failed.current.get(store.patchKey(scope, summary.key, file));
      const note = error
        ? t("code.review.patchUnavailable")
        : loaded.current.get(file.path)?.truncated
          ? t("code.review.patchTruncated")
          : fileNote(file);
      return (
        <FileHead
          file={file}
          note={note}
          noteTitle={error}
          folded={!!item.collapsed}
          onToggle={() => onToggle(file.path)}
        />
      );
    },
    // `revision` changes the notes of files that finished loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, scope, summary.key, onToggle, revision, t],
  );
  const loadDiffFiles = useMemo(() => store.loadDiffFiles(scope, summary.key), [store, scope, summary.key]);

  // Nothing is mounted until the first file's patch is here: the skeleton
  // that stands for it is the same one the viewer continues. Once mounted,
  // the viewer stays (a live turn's new version must not bring it back).
  const mounted = useRef(false);
  if (!mounted.current && !isReady(startFile))
    return (
      <CodeSkeletonView
        seed={startFile.path}
        header={<FileHead file={startFile} folded={false} onToggle={() => {}} />}
      />
    );
  mounted.current = true;
  return (
    <ReviewCodeView
      ref={attach}
      items={items}
      surface={surface}
      renderHeader={renderHeader}
      loadDiffFiles={loadDiffFiles}
      primeIds={[single ? items[0]!.id : (startId() ?? items[0]!.id)]}
      onScroll={schedule}
      className="rv-code"
    />
  );
});


/** Codex's file header (rev-10): icon, dimmed folder, bright name, +n −m. A click folds the file. */
function FileHead({
  file,
  note,
  noteTitle,
  folded,
  onToggle,
}: {
  file: ReviewFile;
  note?: string;
  noteTitle?: string;
  folded: boolean;
  onToggle(): void;
}) {
  const t = useT();
  const counted = file.additions !== null && file.deletions !== null && !file.binary;
  return (
    <div
      className={`rv-file-head${folded ? " is-folded" : ""}`}
      role="button"
      tabIndex={0}
      aria-expanded={!folded}
      aria-label={
        folded
          ? t("code.review.fileExpandAria", { path: file.path })
          : t("code.review.fileCollapseAria", { path: file.path })
      }
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onToggle();
        }
      }}
    >
      <CodeFileHeader
        path={file.path}
        previousPath={file.previousPath}
        additions={counted ? file.additions! : undefined}
        deletions={counted ? file.deletions! : undefined}
        end={
          note ? (
            <span className="rv-file-note" title={noteTitle}>
              {note}
            </span>
          ) : undefined
        }
      />
    </div>
  );
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
