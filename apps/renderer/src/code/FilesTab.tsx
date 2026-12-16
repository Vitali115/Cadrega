/**
 * The File tab (design §7, docs/review-files.md):
 * Codex's «Apri file» page and its file view. A header with the path, the
 * Markdown view switch, the tree toggle and «Apri ⌄»; the document (a rendered
 * Markdown page or the editor) on the left and the folder's tree on the right.
 *
 * The document lives in a shared session (fileSession.ts) that saves by
 * itself; this component only shows it. The tab's `file` field says which
 * document; workspaceStore.openFile / pinTab change it.
 */
import { IllustratedEmpty } from "../EmptyState";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { Components } from "react-markdown";
import type { Client } from "@cadrega/client";
import type { Conversation, RepoRemote } from "@cadrega/contracts";
import type { Editor } from "@pierre/diffs/edit";
import { Icon, basename } from "../ui";
import { CxMenu, type CxItem } from "../CxMenu";
import { loadOpeners, type Opener } from "../ChatMenu";
import { localFileLink } from "../../../../packages/client/src/local-file-link";
import MarkdownContent from "../MarkdownContent";
import { workspaceStore, type WorkspaceTab } from "../workspaceState";
import { useT } from "../i18n";
import { FileSurface, clearEditState } from "./FileSurface";
import { primeFile } from "./CodePool";
import { PathTree, type PathTreeHandle } from "./PathTree";
import { codeFile, type PathStatus } from "./pierre";
import { toDiffScope, useReviewSummary } from "./reviewStore";
import {
  onFilesFilterFocus,
  onStaleEditState,
  useFileList,
  useFileSession,
  useEditorSealed,
  type FileSession,
  type FileSessionState,
} from "./fileSession";
import { isMarkdown } from "./fileKinds";
import "./files-tab.css";

export interface FilesTabProps {
  client: Client;
  conversation?: Conversation;
  /** The chat's folder as the core resolves it: «Apri file» lists it; a
   * tab with a file keeps the folder it was opened from (tab.file.cwd). */
  cwd: string;
  /** Its `file` field is the document (none: «Apri file»); workspaceStore.openFile
   * and pinTab change it. */
  tab: WorkspaceTab;
}

// ── Layout kept between mounts (the tab remounts when it comes back in front) ──

const TREE_WIDTH = 285;
const TREE_MIN = 200;
const TREE_MAX = 640;
const STORAGE = "cadrega.files.tree";
function readLayout(): { visible: boolean; width: number } {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE) ?? "null") as { visible?: unknown; width?: unknown } | null;
    return {
      visible: saved?.visible !== false,
      width:
        typeof saved?.width === "number" && Number.isFinite(saved.width)
          ? Math.min(TREE_MAX, Math.max(TREE_MIN, saved.width))
          : TREE_WIDTH,
    };
  } catch {
    return { visible: true, width: TREE_WIDTH };
  }
}
let layout = readLayout();
function saveLayout(next: typeof layout) {
  layout = next;
  try {
    localStorage.setItem(STORAGE, JSON.stringify(next));
  } catch {
    // Storage off (a private window): the layout lasts for this window only.
  }
}
/**
 * Markdown files open rendered, the view chosen with the switch is remembered
 * per file for the session. Past this size the preview (react-markdown on the
 * main thread: 1.9 s frozen for 3 MB, measured) is not the default: the
 * source opens, and the preview is one click away for whoever wants to wait.
 */
const MARKDOWN_PREVIEW_LIMIT = 256 * 1024;
const markdownView = new Map<string, "source" | "preview">();
/**
 * Whether a folder's remote is on GitHub (`review.remote`), shared by the
 * File tabs of the next half minute: a remote added or changed meanwhile
 * shows up on the next tab after that plus the worker's own 10 s cache, so up
 * to about 40 s (remote and upstream edits live in .git/config, which the
 * watcher does not report).
 */
const onGitHub = new Map<string, { at: number; asked: Promise<boolean> }>();
const REMOTE_ASK_MS = 30_000;
/** Codex's editor text: 15 px on 26.3 px rows (video-files.md §2.9). */
const EDITOR_METRICS = { fontSize: 15, lineHeight: 26.3 };

// A file's text replaced from disk, or its session gone: the document Pierre
// kept for a closed editor of it is stale (fileSession.ts onStaleEditState).
onStaleEditState(clearEditState);

// ── The tab ─────────────────────────────────────────────────────────────────

export function FilesTab({ client, cwd: chatCwd, tab }: FilesTabProps) {
  const t = useT();
  const store = workspaceStore(client);
  // The tab's own folder: switching to a chat in another project must not
  // swap in a file of the same name there.
  const cwd = tab.file?.cwd ?? chatCwd;
  const path = tab.file?.path ?? null;
  const preview = !!tab.file?.preview;
  const { session, state } = useFileSession(client, cwd, path);

  const [treeVisible, setTreeVisible] = useState(layout.visible);
  const [treeWidth, setTreeWidth] = useState(layout.width);
  const [resizing, setResizing] = useState(false);
  const tree = useRef<PathTreeHandle>(null);
  const body = useRef<HTMLDivElement>(null);

  const showTree = useCallback((visible: boolean) => {
    setTreeVisible(visible);
    saveLayout({ ...layout, visible });
  }, []);

  // «Apri file» puts the cursor in the filter at once; ⌘P does it on any File tab.
  useEffect(() => {
    if (path) return;
    if (!layout.visible) showTree(true);
    requestAnimationFrame(() => tree.current?.focusFilter());
    // Only on mount: opening a file must not pull the cursor back to the filter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const focusFilter = useCallback(() => {
    showTree(true);
    requestAnimationFrame(() => tree.current?.focusFilter());
  }, [showTree]);
  useEffect(() => onFilesFilterFocus(focusFilter), [focusFilter]);

  const viewKey = `${cwd}\0${path}`;
  const [chosenView, setChosenView] = useState(() => markdownView.get(viewKey));
  useEffect(() => setChosenView(markdownView.get(viewKey)), [viewKey]);
  const markdown = !!path && isMarkdown(path) && state?.text != null;
  const showPreview =
    markdown && (chosenView ? chosenView === "preview" : state.size <= MARKDOWN_PREVIEW_LIMIT);

  const pin = useCallback(() => store.keepTab(tab.id), [store, tab.id]);

  // ⌘S writes now; everything else saves by itself.
  const onKeyDownCapture = (event: React.KeyboardEvent) => {
    if (event.metaKey && !event.shiftKey && !event.altKey && !event.ctrlKey && event.code === "KeyS") {
      event.preventDefault();
      event.stopPropagation();
      void session?.save();
    }
  };

  // Where the last press came from: a file opened with the pointer takes the
  // focus (and the tree's ring) away from the tree, as in Codex; the keyboard
  // keeps walking the tree.
  const pointerOpen = useRef(false);
  const open = (next: string, keep: boolean) => {
    store.openFile(next, { preview: !keep, tabId: tab.id, cwd });
    if (pointerOpen.current) body.current?.focus({ preventScroll: true });
  };

  return (
    <div className="files-tab" onKeyDownCapture={onKeyDownCapture}>
      <header className="files-head">
        <Breadcrumb cwd={cwd} path={path} />
        <div className="files-head-tools">
          {markdown && (
            <button
              type="button"
              className="files-view-switch"
              onClick={() => {
                const next = showPreview ? "source" : "preview";
                markdownView.set(viewKey, next);
                setChosenView(next);
              }}
            >
              {/* It names the view it leads to. */}
              {showPreview ? t("code.files.viewSource") : t("code.files.viewPreview")}
            </button>
          )}
          <button
            type="button"
            className={`files-tree-toggle${treeVisible ? " is-on" : ""}`}
            aria-label={treeVisible ? t("code.files.hideTree") : t("code.files.showTree")}
            aria-pressed={treeVisible}
            onClick={() => showTree(!treeVisible)}
          >
            <Icon name="cxFiles" />
          </button>
          {path && <OpenButton client={client} cwd={cwd} path={path} session={session} />}
        </div>
      </header>
      <div className={`files-main${resizing ? " is-resizing" : ""}`}>
        <div className="files-body" ref={body} tabIndex={-1}>
          {!path ? (
            <EmptyState onFind={focusFilter} />
          ) : !state || state.loading ? null : state.base === null ? (
            <Notice client={client} cwd={cwd} path={path} session={session}>
              {state.binary ? t("code.surface.binaryNotice") : (state.error ?? t("code.files.openError"))}
            </Notice>
          ) : (
            <>
              {state.saveAsError && <div className="files-bar" role="alert">
                <span className="files-bar-text">{state.saveAsError}</span>
                <button type="button" className="files-bar-button" onClick={() => void session?.saveAs()}>{t("code.files.saveAs")}</button>
              </div>}
              <SessionBars client={client} state={state} session={session!} />
              {showPreview ? (
                <MarkdownPreview
                  key={path}
                  text={state.text ?? ""}
                  path={path}
                  onOpen={(target) => store.openFile(target, { tabId: tab.id, cwd })}
                />
              ) : (
                <EditorView
                  // One mount per session: a reload from disk reaches the
                  // mounted editor in place (scroll, caret and focus stay).
                  key={session!.id}
                  path={path}
                  state={state}
                  session={session!}
                  onPin={pin}
                  preview={preview}
                />
              )}
              {markdown && <CopyButton text={state.text ?? ""} />}
            </>
          )}
        </div>
        <TreeColumn
          visible={treeVisible}
          width={treeWidth}
          onResize={(width, done) => {
            setTreeWidth(width);
            setResizing(!done);
            if (done) saveLayout({ ...layout, width });
          }}
        >
          <FileTreePane
            client={client}
            cwd={cwd}
            selected={path}
            treeRef={tree}
            onPress={() => (pointerOpen.current = true)}
            onKey={() => (pointerOpen.current = false)}
            onSelect={(next) => open(next, false)}
            onOpen={(next) => open(next, true)}
          />
        </TreeColumn>
      </div>
    </div>
  );
}
export default FilesTab;

// ── Header ──────────────────────────────────────────────────────────────────

/** «progetto › cartella › file», or «/» on «Apri file». */
function Breadcrumb({ cwd, path }: { cwd: string; path: string | null }) {
  // The project comes first, with its full path on hover: a tab kept from
  // another chat's folder says which project it edits.
  if (!path)
    return (
      <div className="files-crumbs">
        <span className="files-crumb is-last">/</span>
      </div>
    );
  const parts = [basename(cwd), ...path.split("/")];
  return (
    <div className="files-crumbs" title={path}>
      {parts.map((part, index) => (
        <span
          key={index}
          className={`files-crumb${index === parts.length - 1 ? " is-last" : ""}`}
          title={index === 0 ? cwd : undefined}
        >
          {index > 0 && (
            <svg className="files-crumb-sep" viewBox="0 0 6 10" aria-hidden="true">
              <path d="m1 1 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
          <span className="files-crumb-text">{part}</span>
        </span>
      ))}
    </div>
  );
}

// ── «Apri ⌄» ────────────────────────────────────────────────────────────────

const EDITORS = ["vscode", "cursor", "windsurf", "zed"];
const TERMINALS = ["terminal", "iterm", "ghostty"];
/** Codex's order: editors, the default app, terminals, then the rest. */
function orderOpeners(apps: Opener[]) {
  const rank = (app: Opener) => {
    const editor = EDITORS.indexOf(app.id);
    if (editor >= 0) return editor;
    if (app.id === "finder") return 10;
    const terminal = TERMINALS.indexOf(app.id);
    return terminal >= 0 ? 20 + terminal : 30;
  };
  return [...apps].sort((a, b) => rank(a) - rank(b));
}

function useOpeners() {
  const [apps, setApps] = useState<Opener[] | null>(null);
  useEffect(() => {
    let live = true;
    void loadOpeners().then((list) => live && setApps(orderOpeners(list)));
    return () => {
      live = false;
    };
  }, []);
  return apps;
}
/** Whether the folder's remote is on GitHub: the workspace worker asks Git (review.remote). */
function useOnGitHub(client: Client, cwd: string) {
  const [yes, setYes] = useState(false);
  useEffect(() => {
    if (!window.cadregaDesktop?.files) return;
    let live = true;
    let entry = onGitHub.get(cwd);
    if (!entry || performance.now() - entry.at > REMOTE_ASK_MS) {
      entry = {
        at: performance.now(),
        asked: client.request<RepoRemote | null>({ method: "review.remote", cwd }).then(
          (remote) => remote?.provider === "github" && !!remote.branch,
          () => false,
        ),
      };
      onGitHub.set(cwd, entry);
    }
    void entry.asked.then((value) => live && setYes(value));
    return () => {
      live = false;
    };
  }, [client, cwd]);
  return yes;
}

function openerActions(client: Client, cwd: string, path: string, session: FileSession | null) {
  const files = window.cadregaDesktop?.files;
  const report = (error: unknown) => console.warn("Apri", error);
  return {
    openWith: (id: string) => void files?.openWith(id, cwd, path).catch(report),
    reveal: () => void files?.reveal(cwd, path).catch(report),
    github: () =>
      void client
        .request<string | null>({ method: "files.remoteUrl", cwd, path })
        .then((url) => (url ? files?.openGitHub(url) : undefined))
        .catch(report),
    saveAs: () => void session?.saveAs(),
  };
}
/** The «Apri» menu of a file, shared by the header's split button and «Apri con». */
function useOpenMenu(client: Client, cwd: string, path: string, session: FileSession | null) {
  const t = useT();
  const apps = useOpeners();
  const github = useOnGitHub(client, cwd);
  const act = openerActions(client, cwd, path, session);
  const items: CxItem[] = [
    ...(apps ?? []).map<CxItem>((app) => ({
      key: app.id,
      label: app.id === "finder" ? t("code.files.defaultApp") : app.name,
      image: app.icon,
      icon: app.icon ? undefined : "folder",
      onSelect: () => act.openWith(app.id),
    })),
    ...(apps?.length ? [{ kind: "separator" as const }] : []),
    { label: t("code.files.openInFolder"), onSelect: act.reveal },
    ...(github ? [{ label: t("code.files.openInGitHub"), onSelect: act.github }] : []),
    { label: t("code.files.saveAsMenu"), onSelect: act.saveAs },
  ];
  return { apps, items, act };
}

/**
 * Codex's split button (99 × 32): the default editor's icon and «Apri», then
 * the chevron for the menu. The icon has its slot from the first frame, so
 * nothing moves when it arrives (Codex's pill grows and pushes its neighbours).
 */
function OpenButton({
  client,
  cwd,
  path,
  session,
}: {
  client: Client;
  cwd: string;
  path: string;
  session: FileSession | null;
}) {
  const t = useT();
  const { apps, items, act } = useOpenMenu(client, cwd, path, session);
  const pill = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const preferred = apps?.find((app) => EDITORS.includes(app.id)) ?? apps?.find((app) => app.id === "finder");
  const available = !!window.cadregaDesktop?.files;
  const tip = preferred
    ? preferred.id === "finder"
      ? t("code.files.openInDefaultApp")
      : t("code.files.openInApp", { name: preferred.name })
    : t("common.open");
  return (
    <div ref={pill} className={`files-open${menu ? " is-open" : ""}`}>
      <button
        type="button"
        className="files-open-main"
        data-tip={tip}
        data-tip-place="above"
        disabled={!available}
        onClick={() => (preferred ? act.openWith(preferred.id) : setMenu(true))}
      >
        <span className="files-open-icon" aria-hidden="true">
          {preferred?.icon && <img src={preferred.icon} alt="" />}
        </span>
        {t("common.open")}
      </button>
      <button
        type="button"
        className="files-open-more"
        aria-label={t("code.files.openOptions")}
        aria-haspopup="menu"
        aria-expanded={menu}
        data-tip={t("code.files.openOptions")}
        data-tip-place="above"
        disabled={!available}
        onPointerDown={(event) => {
          // Codex opens on the press; a second press closes.
          if (event.button !== 0) return;
          event.preventDefault();
          setMenu((open) => !open);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
            event.preventDefault();
            setMenu(true);
          }
        }}
      >
        <Icon name="down" />
      </button>
      {menu && pill.current && (
        <CxMenu
          anchor={pill.current}
          align="end"
          width={193}
          label={t("common.open")}
          className="files-open-menu"
          items={items}
          onClose={() => setMenu(false)}
        />
      )}
    </div>
  );
}

// ── Body ────────────────────────────────────────────────────────────────────

function EmptyState({ onFind }: { onFind: () => void }) {
  const t = useT();
  return (
    <div className="files-empty">
      <IllustratedEmpty
        kind="files"
        title={t("code.files.emptyTitle")}
        text={t("code.files.emptyText")}
        action={{ label: t("code.review.searchFiles"), onClick: onFind }}
      />
    </div>
  );
}

/** A file that cannot be shown as text: the reason, and «Apri con». */
function Notice({
  client,
  cwd,
  path,
  session,
  children,
}: {
  client: Client;
  cwd: string;
  path: string;
  session: FileSession | null;
  children: ReactNode;
}) {
  return (
    <div className="files-notice-page">
      <p>{children}</p>
      <OpenWithButton client={client} cwd={cwd} path={path} session={session} />
    </div>
  );
}
function OpenWithButton({
  client,
  cwd,
  path,
  session,
}: {
  client: Client;
  cwd: string;
  path: string;
  session: FileSession | null;
}) {
  const t = useT();
  const { items } = useOpenMenu(client, cwd, path, session);
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  if (!window.cadregaDesktop?.files) return null;
  return (
    <>
      <button ref={button} type="button" className="files-bar-button" onClick={() => setMenu((open) => !open)}>
        {t("code.files.openWith")}
      </button>
      {menu && button.current && (
        <CxMenu
          anchor={button.current}
          width={193}
          label={t("code.files.openWith")}
          className="files-open-menu"
          items={items}
          onClose={() => setMenu(false)}
        />
      )}
    </>
  );
}

function readOnlyMessage(reason: string, t: ReturnType<typeof useT>): string | null {
  switch (reason) {
    case "large":
      return t("code.files.readOnly.large");
    case "symlink":
      return t("code.files.readOnly.symlink");
    case "encoding":
      return t("code.files.readOnly.encoding");
    case "mixed-eol":
      return t("code.files.readOnly.mixedEol");
    case "eol":
      return t("code.files.readOnly.eol");
    default:
      return null;
  }
}

/** Above the document: a save refused by the disk, a failed save, a read-only reason. */
function SessionBars({
  client,
  state,
  session,
}: {
  client: Client;
  state: FileSessionState;
  session: FileSession;
}) {
  const t = useT();
  if (state.conflict)
    return (
      <div className="files-bar is-conflict" role="alert">
        <span className="files-bar-text">
          {state.conflict.current === null ? t("code.files.conflictDeleted") : t("code.files.conflictChanged")}
          {state.recoveryWarning && ` · ${state.recoveryWarning}`}
        </span>
        <button type="button" className="files-bar-button" onClick={() => void session.reload()}>
          {t("code.files.reload")}
        </button>
        <button type="button" className="files-bar-button is-primary" onClick={() => void session.overwrite()}>
          {t("code.files.overwrite")}
        </button>
      </div>
    );
  if (state.saveError)
    return (
      <div className="files-bar" role="alert">
        <span className="files-bar-text">{t("code.files.saveFailed", { error: state.saveError })}</span>
        <button type="button" className="files-bar-button" onClick={() => void session.save()}>
          {t("common.retry")}
        </button>
      </div>
    );
  if (state.recoveryWarning)
    return <div className="files-bar" role="status"><span className="files-bar-text">{state.recoveryWarning}</span></div>;
  // The viewer shows its own notice for a cut file.
  const readOnlyText = state.readOnly && !state.truncated ? readOnlyMessage(state.readOnly, t) : null;
  if (readOnlyText)
    return (
      <div className="files-bar">
        <span className="files-bar-text">{readOnlyText}</span>
        <OpenWithButton client={client} cwd={state.cwd} path={state.path} session={session} />
      </div>
    );
  return null;
}

/**
 * The editor: the session's text in Pierre's editor, soft wrap, the number
 * cell sized from the document's line count (Codex widens it while scrolling,
 * which shifts the text: not copied). The first press or edit keeps a
 * preview tab.
 */
function EditorView({
  path,
  state,
  session,
  onPin,
  preview,
}: {
  path: string;
  state: FileSessionState;
  session: FileSession;
  onPin(): void;
  preview: boolean;
}) {
  const t = useT();
  // The document the surface shows: the buffer as it is when this surface
  // mounts (edits made in another tab included), then each text the session
  // takes from disk. Saves do not change it, so they never reset the editor;
  // a reload from disk is a new file for the same name, which Pierre applies
  // to the mounted editor in place, as one undoable step.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const file = useMemo(() => codeFile(path, state.text ?? state.base ?? ""), [path, state.generation]);
  const digits = useMemo(() => {
    let lines = 1;
    for (let i = file.contents.indexOf("\n"); i !== -1; i = file.contents.indexOf("\n", i + 1)) lines++;
    return Math.max(2, String(lines).length);
  }, [file]);
  const editor = useRef<Editor<"file", undefined, undefined> | null>(null);
  const [history, setHistory] = useState({ canUndo: false, canRedo: false });
  const sync = useCallback(() => {
    const e = editor.current;
    if (e) setHistory({ canUndo: e.canUndo, canRedo: e.canRedo });
  }, []);
  // Editing starts once the workers' highlighted rows are in the pool's
  // cache: the editor then keeps them. Started earlier (a large file whose
  // highlighting outlasts the viewer's skeleton), the editor tokenizes the
  // whole document on the main thread: 3.4 s frozen at 10k lines, 7.5 s at
  // 20k, measured. Until then the file reads as it will look, only not editable.
  const [warm, setWarm] = useState(false);
  useEffect(() => {
    if (state.readOnly) return;
    let live = true;
    // False means the pool could not work: the editor highlights by itself.
    void primeFile(file).finally(() => live && setWarm(true));
    return () => {
      live = false;
    };
  }, [file, state.readOnly]);
  const sealed = useEditorSealed();
  const editable = !sealed && !state.readOnly && warm;
  const style = useMemo(
    () => ({ "--code-number-digits": digits, "--code-number-lead": "15px" }) as CSSProperties,
    [digits],
  );
  const [ready, setReady] = useState<number | null>(null);
  return (
    <div
      className="files-editor"
      style={style}
      data-ready-ms={ready ?? undefined}
      onPointerDownCapture={() => {
        if (preview) onPin();
      }}
    >
      <FileSurface
        file={file}
        editable={editable}
        readOnly={sealed || !!state.readOnly}
        truncated={state.truncated}
        wrap
        metrics={EDITOR_METRICS}
        // One draft and undo history per session, kept across remounts of
        // the tab; never shared with a later session of the same file.
        editStateKey={session.editKey}
        onEditorAttach={(attached) => {
          editor.current = attached;
          sync();
        }}
        onEditChange={(event) => {
          // A reload from disk comes back through here too: it is not the
          // person's edit and must not keep a preview tab.
          if (session.edit(event.file.contents) && preview) onPin();
          sync();
        }}
        onReady={(timing) => setReady(Math.round(timing.readyMs))}
      />
      {!state.readOnly && (
        <div className="files-history" role="group" aria-label={t("code.files.editHistory")}>
          <button
            type="button"
            className="files-history-button"
            aria-label={t("code.files.undo")}
            data-tip={t("code.files.undo")}
            data-tip-place="above"
            aria-disabled={!history.canUndo}
            // The caret stays in the editor.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              if (!history.canUndo) return;
              editor.current?.undo();
              sync();
            }}
          >
            <Icon name="cxUndo" />
          </button>
          <button
            type="button"
            className="files-history-button"
            aria-label={t("code.files.redo")}
            data-tip={t("code.files.redo")}
            data-tip-place="above"
            aria-disabled={!history.canRedo}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              if (!history.canRedo) return;
              editor.current?.redo();
              sync();
            }}
          >
            <Icon name="cxRedo" />
          </button>
        </div>
      )}
    </div>
  );
}

/** Markdown as a page (video-files.md §2.8), from the buffer so unsaved edits show too. */
function MarkdownPreview({ text, path, onOpen }: { text: string; path: string; onOpen(path: string): void }) {
  const latest = useRef({ path, onOpen });
  latest.current = { path, onOpen };
  const components = useMemo<Components>(
    () => ({
      // Code blocks stay plain, as in Codex, with their language at the top right.
      pre: ({ node, children, ...props }) => {
        const code = node?.children?.[0];
        const classes = code && code.type === "element" ? code.properties?.className : undefined;
        const language = Array.isArray(classes)
          ? String(classes.find((c) => String(c).startsWith("language-")) ?? "").slice(9)
          : "";
        return (
          <pre {...props}>
            {language && <span className="files-md-lang">{language}</span>}
            {children}
          </pre>
        );
      },
      // A link to another file of the folder opens it here; the app itself never navigates.
      a: ({ href, children, node: _node, ...props }) => (
        <a
          {...props}
          href={href}
          onClick={(event) => {
            event.preventDefault();
            const local = href && localFileLink(href);
            if (local) {
              const anchor = event.currentTarget;
              if (window.cadregaDesktop?.files?.openLocal)
                void window.cadregaDesktop.files.openLocal(local.cwd, local.path).catch(error => { anchor.title = String(error); });
              else window.dispatchEvent(new CustomEvent("cadrega:open-local-file", { detail: local }));
              return;
            }
            const target = href && relativeTarget(latest.current.path, href);
            if (target) latest.current.onOpen(target);
          }}
        >
          {children}
        </a>
      ),
    }),
    [],
  );
  return (
    <div className="files-md-scroll">
      <div className="files-md">
        <MarkdownContent text={text} components={components} />
      </div>
    </div>
  );
}
/** "../b.md#x" seen from "docs/a.md" → "b.md"; null for web links, anchors and absolute paths. */
function relativeTarget(from: string, href: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#") || href.startsWith("/")) return null;
  let clean: string;
  try {
    clean = decodeURIComponent(href.replace(/[?#].*$/, ""));
  } catch {
    return null;
  }
  const parts = from.split("/").slice(0, -1);
  for (const part of clean.split("/")) {
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/") || null;
}

/** Pinned to the document's top right while it scrolls (Markdown only, as in Codex). */
function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <button
      type="button"
      className="files-copy"
      aria-label={done ? t("code.files.copied") : t("common.copy")}
      data-tip={done ? t("code.files.copied") : t("common.copy")}
      onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true))}
    >
      <Icon name={done ? "check" : "cxCopy"} />
    </button>
  );
}

// ── Tree ────────────────────────────────────────────────────────────────────

/**
 * The tree's column: resized from its left border, hidden by animating its
 * width to 0 (330 ms `ease`, faded in 180 ms) and shown again with a quick
 * start (280 ms `cubic-bezier(0, .55, .45, 1)`), as measured on Codex. The
 * content keeps its width and is clipped, so the tree is not laid out again
 * on every frame.
 */
function TreeColumn({
  visible,
  width,
  onResize,
  children,
}: {
  visible: boolean;
  width: number;
  onResize(width: number, done: boolean): void;
  children: ReactNode;
}) {
  const t = useT();
  const column = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={column}
      className={`files-tree-col${visible ? " is-shown" : ""}`}
      style={{ width: visible ? width : 0 }}
      inert={!visible}
    >
      <div
        className="files-tree-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label={t("code.files.resizeTree")}
        onPointerDown={(event) => {
          const handle = event.currentTarget,
            right = column.current!.getBoundingClientRect().right,
            pane = column.current!.parentElement!.getBoundingClientRect().width;
          handle.setPointerCapture(event.pointerId);
          event.preventDefault();
          let last = width;
          const clamp = (x: number) => Math.round(Math.min(TREE_MAX, pane - 240, Math.max(TREE_MIN, x)));
          const move = (e: PointerEvent) => onResize((last = clamp(right - e.clientX)), false);
          const end = () => {
            onResize(last, true);
            handle.removeEventListener("pointermove", move);
            handle.removeEventListener("pointerup", end);
            handle.removeEventListener("pointercancel", end);
          };
          handle.addEventListener("pointermove", move);
          handle.addEventListener("pointerup", end);
          handle.addEventListener("pointercancel", end);
        }}
      />
      <div className="files-tree-inner" style={{ width }}>
        {children}
      </div>
    </div>
  );
}

/** How a changed file shows in the tree (the uncommitted changes, from the review store). */
const STATUS: Record<string, PathStatus | undefined> = {
  create: "added",
  modify: "modified",
  mode: "modified",
  rename: "renamed",
};
const TOOLTIP_DELAY_MS = 500;

function FileTreePane({
  client,
  cwd,
  selected,
  treeRef,
  onSelect,
  onOpen,
  onPress,
  onKey,
}: {
  client: Client;
  cwd: string;
  selected: string | null;
  treeRef: React.RefObject<PathTreeHandle | null>;
  onSelect(path: string): void;
  onOpen(path: string): void;
  onPress(): void;
  onKey(): void;
}) {
  const t = useT();
  const { list, error } = useFileList(client, cwd);
  const summary = useReviewSummary(client, list?.git === false ? null : toDiffScope({ kind: "uncommitted", cwd }));
  const files = summary.summary?.files;
  const status = useMemo(() => {
    const map = new Map<string, PathStatus>();
    for (const file of files ?? []) {
      const value = STATUS[file.kind];
      if (value) map.set(file.path, value);
    }
    return map;
  }, [files]);
  // Files deleted since the list was read leave the tree without waiting for a refetch.
  // Keyed by content: the summary is a new object on every refresh, and a new
  // path list makes the tree reconcile (or, past 20k paths, rebuild).
  const deletedKey = useMemo(
    () => (files ?? []).filter((f) => f.kind === "delete").map((f) => f.path).join("\n"),
    [files],
  );
  const paths = useMemo(() => {
    const all = list?.files ?? [];
    if (!deletedKey) return all;
    const deleted = new Set(deletedKey.split("\n"));
    return all.filter((path) => !deleted.has(path));
  }, [list, deletedKey]);

  // The path under the pointer, after half a second, below its row (folders end in "/").
  const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null);
  const hovered = useRef<string | null>(null);
  // A press hides the tip until the pointer reaches another row, as the app's tooltips do.
  const pressed = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onHover = useCallback((hover: { path: string; rect: DOMRect } | null) => {
    if ((hover?.path ?? null) === hovered.current) return;
    hovered.current = hover?.path ?? null;
    clearTimeout(timer.current);
    setTip(null);
    if (hover?.path !== pressed.current) pressed.current = null;
    if (!hover || pressed.current) return;
    timer.current = setTimeout(
      () => setTip({ text: hover.path, left: hover.rect.left, top: hover.rect.bottom + 2 }),
      TOOLTIP_DELAY_MS,
    );
  }, []);
  const hide = () => {
    pressed.current = hovered.current;
    clearTimeout(timer.current);
    setTip(null);
  };

  const onExpandDirectory = useCallback(
    (dir: string) =>
      client
        .request<{ paths: string[] }>({ method: "files.listDir", cwd, dir })
        .then((listing) => listing.paths),
    [client, cwd],
  );

  return (
    <div
      className="files-tree"
      onPointerDownCapture={() => {
        onPress();
        hide();
      }}
      onKeyDownCapture={onKey}
      onWheelCapture={hide}
    >
      {error && !list ? (
        <div className="code-tree-empty">{error}</div>
      ) : (
        <PathTree
          ref={treeRef}
          paths={paths}
          presorted
          status={status}
          selected={selected}
          onSelect={onSelect}
          onOpen={onOpen}
          onHover={onHover}
          hoverFolders
          rowHeight={32}
          clipNames
          onExpandDirectory={list?.ignored?.length ? onExpandDirectory : undefined}
          emptyText={list ? t("code.tree.empty") : ""}
          noMatchText={t("code.files.noMatch")}
          label={t("code.files.workspaceFiles")}
        />
      )}
      {tip &&
        createPortal(
          <div className="tip files-tree-tip" role="tooltip" style={{ left: tip.left, top: tip.top }}>
            <span>{tip.text}</span>
          </div>,
          document.body,
        )}
    </div>
  );
}
