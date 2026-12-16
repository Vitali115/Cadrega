import { t, useT } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { NO_PROJECT, isNoProject } from "./projectless";
import { Cell, Client } from "@cadrega/client";
import type { Conversation, GitBranches } from "@cadrega/contracts";
import { CxMenu, type CxItem } from "./CxMenu";
import { BranchDialog, branchProblem } from "./BranchDialog";
import { WORKTREE_OFF, clearWorktreeDraft, setWorktreeDraft, worktreeDraftOf, worktreeDrafts, type WorktreeDraft } from "./ContextBarWorktree";
import { Icon, basename, sameEntries, useCell, useCellSelector } from "./ui";
import { ContextGlyph, type ContextGlyphName } from "./contextGlyphs";
import type { ComputersView } from "../../../packages/contracts/src/computers";
import { computersBridge, computersSceneWants } from "./settings/computersScene";
import { computersStore, type ComputersStore } from "./settings/computersStore";
import { settingsOpener } from "./settings/settingsOpener";
import { machineLabel, openComputer, remoteComputer, showMachineChip, whereRows, type WorkIntent } from "./settings/workWhere";
import { inOtherWindow } from "./inWindow";
import type { LauncherContext, LauncherFolder } from "@cadrega/contracts";
import { chipLabel, chipRows, readinessSay, wayBack, wayBackRows, type ToldPlace } from "./launcherPlace";
import { FolderBrowser } from "./FolderBrowser";
import { armAnchor, armControl, onArmRefused } from "./surfaces/arming";
// The tray and its chips (`.fc-tray`, `.cb-chip`, `.ctx-glyph`) are styled in floating-chat.css, with the
// floating chat that first had them; the bar is drawn on pages that never load FloatingChat.tsx.
import "./floating-chat.css";

/**
 * The launcher's «Lavora in» as the shell lists it (its context's `launcher`, the switch on); since
 * delivery 2 with each Computer's readiness, and the new chat's place (launcherPlace.ts).
 */
export type Launcher = LauncherContext;

/**
 * «Lavora in» in this window with the switch on: this Mac and the paired Computers, as the shell
 * lists them; each row asks the shell for a new chat there (`chat.new`), its composer page in its
 * new chat's mode in this window, never «Apri». The one this page's new chat is on is checked.
 */
export function launcherMenuItems({ launcher, onLauncher, close, now = Date.now() }: { launcher: Launcher; onLauncher: (computer?: string) => void; close: () => void; now?: number }): CxItem[] {
  // Delivery 2: each Computer's readiness said before the person starts; one the shell says is not
  // selectable (another version, access withdrawn) is shown, said, and asks nothing.
  const row = (key: string, label: string, computer: string | undefined, say: string | null, selectable: boolean): CxItem => ({
    key,
    label,
    // The readers find a row by its Computer (its key, "here" for this Mac), never by its words.
    attrs: { "data-where-computer": computer ?? "here" },
    glyph: <ContextGlyph name="local" place="menu" />,
    ...((launcher.on ?? undefined) === computer ? { checked: true } : {}),
    ...(say ? { trailing: <span className={selectable ? "ctx-where" : "ctx-where is-off"}>{say}</span>, tip: `${label}: ${say}`, tipPlace: "right" as const } : {}),
    ...(selectable ? {} : { disabled: true }),
    onSelect: () => {
      close();
      if (selectable) onLauncher(computer);
    },
  });
  return [
    { kind: "heading", label: t("composer.contextBar.workIn") },
    row("here", launcher.here, undefined, readinessSay(launcher.hereState, null, now), true),
    ...launcher.computers.map((computer) => row(computer.id, computer.name, computer.id, readinessSay(computer.state, computer.seen, now), computer.selectable !== false)),
  ];
}

const NO_VIEW = new Cell<{ view: ComputersView | null }>({ view: null });

/**
 * «Lavora in»: this window's Computer, the other Computers and the doors to them (workWhere.ts),
 * from the store Settings › Computer reads (one store per helper). Choosing a Computer goes through
 * «Apri»'s door (`computers.open`): its own window, or that window brought forward; this window's
 * chat stays here. The three entries still to come stay as they were, below the Computers.
 */
export function machineMenuItems({
  view,
  remote,
  onOpen,
  onSettings,
  close,
}: {
  view: ComputersView | null;
  remote: string | null;
  /** The door to a Computer (workWhere.ts `openComputer`): its id, and later an intent; none passed yet. */
  onOpen: (id: string, intent?: WorkIntent) => void;
  onSettings?: () => void;
  close: () => void;
}): CxItem[] {
  const rows = whereRows(view, remote);
  return [
    { kind: "heading", label: t("composer.contextBar.workIn") },
    ...rows.map(
      (row): CxItem => ({
        key: row.key,
        label: row.label,
        attrs: { "data-where-computer": row.kind === "computer" && row.id ? row.id : "here" },
        glyph: <ContextGlyph name="local" place="menu" />,
        tip: row.tip,
        tipPlace: "right",
        disabled: row.disabled,
        trailing: <span className={row.disabled ? "ctx-where is-off" : "ctx-where"}>{row.detail}</span>,
        ...(row.checked ? { checked: true } : {}),
        onSelect: row.kind === "computer" && row.id ? () => onOpen(row.id!) : close,
      }),
    ),
    { kind: "separator" },
    {
      label: t("composer.contextBar.newLocalWorktree"),
      glyph: <ContextGlyph name="worktree" place="menu" />,
      disabled: true,
    },
    {
      label: "Cloud",
      glyph: <ContextGlyph name="cloud" place="menu" />,
      disabled: true,
    },
    { kind: "separator" },
    {
      label: t("composer.contextBar.remainingUsage"),
      icon: "cxClock",
      disabled: true,
      trailing: <Icon name="chevronRight" className="cx-item-chevron" />,
    },
    // Settings › Computer is this Mac's: a window on another Computer has none (computer.admin).
    ...(!remote && onSettings
      ? ([
          { kind: "separator" },
          { label: t("composer.contextBar.pairedComputers"), icon: "laptop", onSelect: onSettings },
        ] satisfies CxItem[])
      : []),
  ];
}

/** A button of the bar and the menu it opens. */
function BarButton({
  glyph,
  label,
  className,
  menu,
  opened,
  attrs,
  tip,
  ariaLabel,
  after,
}: {
  /** Drawn open while the menu is: the project's folder opens, as in the sidebar. */
  glyph: (open: boolean) => React.ReactNode;
  label: string;
  className: string;
  menu: (close: () => void, anchor: HTMLElement) => React.ReactNode;
  /**
   * Drawn with its menu open (a picture's scene); a number opens it each time it changes to another
   * (delivery 2: the place's list, once per visit of the shell).
   */
  opened?: boolean | number;
  /** Marks for the window scenes' readers (check-p3-page.ts). */
  attrs?: Record<string, string>;
  /** The app's tooltip (TooltipLayer) and the name a reader says, for a button without words («•••»). */
  tip?: string;
  ariaLabel?: string;
  /**
   * Something beside the button, inside the chip's own box (the project's hover «×»): the two are
   * drawn as one chip, and never nested (a button in a button is no button).
   */
  after?: React.ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const self = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (opened !== undefined && opened !== false && self.current) setAnchor(self.current);
  }, [opened]);
  const button = (
    <button
      ref={self}
      {...attrs}
      type="button"
      className={className}
      aria-haspopup="menu"
      aria-expanded={!!anchor}
      {...(ariaLabel ? { "aria-label": ariaLabel } : {})}
      {...(tip ? { "data-tip": tip, "data-tip-place": "above" } : {})}
      onClick={(event) => {
        const target = event.currentTarget;
        setAnchor((a) => (a ? null : target));
      }}
    >
      {glyph(!!anchor)}
      {label && <span className="cb-label">{label}</span>}
    </button>
  );
  return (
    <>
      {after ? (
        <span className="cb-chip-host">
          {button}
          {after}
        </span>
      ) : (
        button
      )}
      {anchor && menu(() => setAnchor(null), anchor)}
    </>
  );
}

/** When each project was last used, by its chats: what the menu says on the right. */
function projectTimes(conversations: readonly Conversation[]): ReadonlyMap<string, number> {
  const used = new Map<string, number>();
  for (const c of conversations)
    if (!c.bot && !c.projectless && c.updatedAt > (used.get(c.cwd) ?? 0))
      used.set(c.cwd, c.updatedAt);
  return used;
}
/**
 * When a project was last used, on the right of its row in the project menu: the
 * newest chat in it, as "ora", "23 min", "2 h", "ieri", "3 g", "2 sett", "1 mese".
 */
function lastUsed(at: number, now: number) {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return t("chat.shared.now");
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 2) return t("composer.contextBar.yesterday");
  if (days < 7) return t("composer.contextBar.d", { days });
  if (days < 30) return t("composer.contextBar.wk", { floor: Math.floor(days / 7) });
  if (days < 365) {
    const months = Math.floor(days / 30);
    return months === 1 ? t("composer.contextBar.1Month") : t("composer.contextBar.months", { months });
  }
  const years = Math.floor(days / 365);
  return years === 1 ? t("composer.contextBar.1Year") : t("composer.contextBar.years", { years });
}

/** A search field at the top of a menu, as in Codex's project and branch menus. */
function MenuSearch({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <label className="fc-menu-search">
      <Icon name="search" />
      <input
        autoFocus
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/** The menu of the machine chip: the store followed while it is open, a check of what is not known yet. */
function MachineMenu({ anchor, close, store, remote, launcher, onLauncher }: { anchor: HTMLElement; close: () => void; store: ComputersStore | null; remote: string | null; launcher?: Launcher | null; onLauncher?: (computer?: string) => void }) {
  const t = useT();
  const view = useCell<{ view: ComputersView | null }>(store?.state ?? NO_VIEW).view;
  useEffect(() => {
    if (!store) return;
    const stop = store.start();
    // What the menu says comes from a look at each Computer, as Settings' «Controlla»: once, for
    // those this window has not looked at yet.
    if (store.state.get().view?.computers.some((c) => c.status.reach.state === "unknown")) void store.check();
    return stop;
  }, [store]);
  const onSettings = settingsOpener();
  // The switch on: the shell's list, each row a new chat in this window (`chat.new`).
  if (launcher && onLauncher)
    return <CxMenu anchor={anchor} onClose={close} label={t("composer.contextBar.workIn")} width={300} className="fc-menu ctx-where-menu" items={launcherMenuItems({ launcher, onLauncher, close })} />;
  return (
    <CxMenu
      anchor={anchor}
      onClose={close}
      label={t("composer.contextBar.workIn")}
      width={300}
      className="fc-menu ctx-where-menu"
      items={machineMenuItems({
        view,
        remote,
        // «Apri»'s door, the same call Settings › Computer makes: one function, `(computerId, intent?)`.
        onOpen: (id, intent) => void (store ? openComputer((computer) => store.open(computer), id, intent).catch(() => {}) : undefined),
        ...(onSettings ? { onSettings: () => onSettings("computer") } : {}),
        close,
      })}
    />
  );
}

/** Delivery 2, the new chat's place the shell tells for this page's draft (launcherPlace.ts). */
export interface PlaceBar {
  place: ToldPlace;
  /** A request of this page the shell has not answered yet. */
  asking: boolean;
  /** Asks the shell for a folder (`launcher.folder`). */
  onFolder: (folder: LauncherFolder) => void;
  /** The list opens by itself (several related checkouts, none picked): a new number each visit. */
  open?: number;
}

/** The chip's marks for the readers: the place's Computer and folder as ids, the visit, a request waiting. */
export function placeAttrs(bar: PlaceBar): Record<string, string> {
  const folder = bar.place.folder;
  return {
    "data-place-chip": bar.place.draft,
    "data-place-computer": bar.place.on ?? "",
    "data-place-folder": folder === null ? "" : "cwd" in folder ? folder.cwd : "projectless",
    "data-place-visit": String(bar.place.visit),
    ...(bar.asking ? { "data-place-asking": "" } : {}),
  };
}
export const PLACE_UPDATE = (computer: string) => t("composer.contextBar.updateCadregaOn", { computer });

/**
 * The project chip's list on ANOTHER Computer's page with a told place: the related checkouts first
 * (path and branch, «stesso repository»), then that Computer's projects in ITS order, pinned first,
 * each by its name and, where two share it, enough of its path; «Scegli cartella…» opens the browser
 * of that Computer's folders (FolderBrowser.tsx), or says it must be updated; «Lavora senza progetto».
 * Each choice asks the shell (`launcher.folder`); under the arming rule, as a row that can move when
 * that Computer's order changes.
 */
function PlaceMenu({ client, bar, computer, anchor, close, used, now }: { client: Client; bar: PlaceBar; computer: string; anchor: HTMLElement; close: () => void; used: ReadonlyMap<string, number>; now: number }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const [moved, setMoved] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => onArmRefused(list.current, () => setMoved(true)), [browsing]);
  /**
   * ONE exit for «a folder was chosen», whoever made it (a row of the list, «Lavora senza progetto»,
   * the browser's «Scegli», a folder created there): the menu closes, the shell is asked, and the
   * keys go back to that launcher's own field (the focus never left on nothing: the text typed next
   * is that field's).
   */
  const chosen = (folder: LauncherFolder) => {
    setQuery("");
    close();
    bar.onFolder(folder);
    const field = anchor.closest("[data-composer-chat]")?.querySelector<HTMLTextAreaElement>("textarea.composer-input");
    if (field && !field.disabled && field.dataset.fieldChat === bar.place.draft) field.focus({ preventScroll: true });
  };
  if (browsing) return <FolderBrowser client={client} computer={computer} anchor={anchor} onClose={close} onChoose={(path) => chosen({ cwd: path })} />;
  const folder = bar.place.folder;
  const current = folder && "cwd" in folder ? folder.cwd : null;
  const q = query.trim().toLowerCase();
  const rows = chipRows(bar.place).filter((row) => `${row.name} ${row.where}`.toLowerCase().includes(q));
  return (
    <CxMenu anchor={anchor} onClose={close} label={t("composer.contextBar.projectsOn", { computer })} width={320} className="fc-menu">
      <MenuSearch value={query} onChange={setQuery} placeholder={t("composer.contextBar.searchProjectsOn", { computer })} />
      <div className="cx-sep" role="separator" />
      <div ref={list} className="fc-menu-list" data-place-list={bar.place.draft}>
        {rows.map((row) => {
          const at = used.get(row.cwd);
          return (
            <button
              key={row.cwd}
              type="button"
              role="menuitem"
              className="cx-item"
              title={row.branch ? `${row.cwd} · ${row.branch}` : row.cwd}
              data-place-row={row.cwd}
              {...(row.related ? { "data-related": "" } : {})}
              {...(row.pinned ? { "data-pinned": "" } : {})}
              {...armAnchor(`place:${row.cwd}`)}
              {...armControl}
              onClick={() => chosen({ cwd: row.cwd })}
            >
              <ContextGlyph name={row.cwd === current ? "projectOpen" : "project"} place="menu" />
              <span className="cx-item-label">
                {row.name}
                {row.where && <span className="ctx-where"> · {row.where}</span>}
              </span>
              {row.related ? (
                <span className="ctx-where">{t("composer.contextBar.sameRepository", { value: row.branch ?? t("chat.shared.unknownBranch") })}</span>
              ) : row.pinned ? (
                <Icon name="cxPinFilled" className="cx-item-check" />
              ) : at !== undefined ? (
                <span className="ctx-last-used">{lastUsed(at, now)}</span>
              ) : null}
            </button>
          );
        })}
        {!rows.length && <div className="fc-menu-empty">{t("composer.contextBar.noProjects")}</div>}
        {moved && (
          <div className="fc-menu-empty" role="status">
            {t("chat.shared.theListChangedAsYouClickedTry")}
          </div>
        )}
      </div>
      <div className="cx-sep" role="separator" />
      {bar.place.folders ? (
        <button type="button" role="menuitem" className="cx-item" data-place-browse="" onClick={() => setBrowsing(true)}>
          <Icon name="folderOpen" className="cx-item-icon" />
          <span className="cx-item-label">{t("composer.contextBar.chooseFolder")}</span>
        </button>
      ) : (
        // An older Computer serves no folder browser: said, nothing else.
        <button type="button" role="menuitem" className="cx-item" disabled data-place-browse="older" data-tip={t("composer.contextBar.toChooseFoldersOn", { computer, PLACE_UPDATE: PLACE_UPDATE(computer) })} data-tip-place="right">
          <Icon name="folderOpen" className="cx-item-icon" />
          <span className="cx-item-label">{t("composer.contextBar.chooseFolder")}</span>
          <span className="ctx-where">{PLACE_UPDATE(computer)}</span>
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        className="cx-item"
        data-tip={t("composer.contextBar.theChatGoesIntoRecentsWithIts")}
        data-tip-place="right"
        data-place-row="projectless"
        {...armAnchor("place:projectless")}
        {...armControl}
        onClick={() => chosen({ projectless: true })}
      >
        <Icon name="close" className="cx-item-icon" />
        <span className="cx-item-label">{t("composer.contextBar.workWithoutAProject")}</span>
        {folder && "projectless" in folder && <Icon name="check" className="cx-item-check" />}
      </button>
    </CxMenu>
  );
}

/** The «•••» chip's words: none while the worktree is off, «Worktree» (and its base) once armed. */
export function moreChipLabel(worktree: WorktreeDraft): string {
  if (!worktree.enabled) return "";
  return worktree.baseBranch ? `Worktree · ${worktree.baseBranch}` : "Worktree";
}

/** Its tooltip: what it opens, and the branch the chat will start on. */
export function moreChipTip(worktree: WorktreeDraft, git: GitBranches | null | undefined): string {
  if (worktree.enabled) return t("composer.contextBar.newWorktreeFrom", { value: worktree.baseBranch ?? git?.current ?? "HEAD" });
  return git ? t("composer.contextBar.additionalSettings", { current: git.current }) : t("composer.contextBar.additionalSettingsLabel");
}

/** The branch shown in the «Branch» row: the worktree's base once armed, else the checkout's. */
export function shownBranch(worktree: WorktreeDraft, git: GitBranches): string {
  return worktree.enabled ? worktree.baseBranch ?? git.current : git.current;
}

/** The second line of a branch row: the checkout's uncommitted files, only for its current branch. */
export function branchNote(name: string, git: GitBranches, worktree: WorktreeDraft): string | null {
  if (worktree.enabled || name !== git.current) return null;
  const dirty = git.dirtyFiles ?? 0;
  return dirty > 0 ? t("composer.contextBar.uncommittedFiles", { dirty }) : null;
}

/** The branch the footer makes at once: the search, when it is a valid name not taken yet. */
export function branchToCreate(query: string, git: GitBranches): string | null {
  const name = query.trim();
  if (!name || branchProblem(name) || git.branches.includes(name)) return null;
  return name;
}

/**
 * «•••» «Impostazioni aggiuntive» (the native tray's, reference frames 08–11 s): «Nuovo worktree»,
 * a switch that only arms the draft (nothing is made before the first message is sent), and
 * «Branch», whose list opens beside it with its search. With the worktree off a branch is checked
 * out in the project as before; armed, it is only the base of the worktree to come, and the
 * project's checkout is never touched.
 */
function MoreMenu({
  anchor,
  close,
  git,
  project,
  worktree,
  onWorktree,
  onCheckout,
  onCreate,
  onNewBranch,
}: {
  anchor: HTMLElement;
  close: () => void;
  /** Undefined while it is read; null: not a Git repository. */
  git: GitBranches | null | undefined;
  project: string;
  worktree: WorktreeDraft;
  onWorktree: (next: WorktreeDraft) => void;
  onCheckout: (branch: string) => void;
  onCreate: (branch: string) => void;
  onNewBranch: () => void;
}) {
  const t = useT();
  const [sub, setSub] = useState<{ row: HTMLElement; focus: boolean } | null>(null);
  const [query, setQuery] = useState("");
  const hover = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(hover.current), []);
  const openSub = (row: HTMLElement, focus: boolean) => {
    clearTimeout(hover.current);
    setSub({ row, focus });
  };
  const closeSub = () => {
    clearTimeout(hover.current);
    setSub(null);
    setQuery("");
  };
  const q = query.trim().toLowerCase();
  const branches = git ? git.branches.filter((name) => name.toLowerCase().includes(q)) : [];
  const create = git && !worktree.enabled ? branchToCreate(query, git) : null;
  const picked = git ? shownBranch(worktree, git) : "";
  return (
    <>
      <CxMenu anchor={anchor} onClose={close} label={t("composer.contextBar.additionalSettingsLabel")} width={300} className="fc-menu fc-more-menu">
        <div className="cx-heading">{t("composer.contextBar.additionalSettingsLabel")}</div>
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={worktree.enabled}
          className="cx-item"
          data-more-row="worktree"
          disabled={!git}
          onPointerEnter={() => {
            clearTimeout(hover.current);
            if (sub) hover.current = setTimeout(closeSub, 90);
          }}
          onClick={() => onWorktree(worktree.enabled ? WORKTREE_OFF : { enabled: true, ...(worktree.baseBranch ? { baseBranch: worktree.baseBranch } : {}) })}
        >
          <ContextGlyph name="worktree" place="menu" />
          <span className="cx-item-label">{t("composer.contextBar.newWorktree")}</span>
          <span className={worktree.enabled ? "cx-switch is-on" : "cx-switch"} aria-hidden="true" />
        </button>
        {git === null ? (
          <div className="fc-menu-empty fc-more-note" role="note">
            {t("composer.contextBar.thisFolderIsNotAGitRepository")}
          </div>
        ) : (
          <button
            type="button"
            role="menuitem"
            className={sub ? "cx-item is-open" : "cx-item"}
            aria-haspopup="menu"
            aria-expanded={!!sub}
            data-more-row="branch"
            disabled={!git}
            onPointerEnter={(event) => {
              const row = event.currentTarget;
              clearTimeout(hover.current);
              if (!sub) hover.current = setTimeout(() => openSub(row, false), 90);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                openSub(event.currentTarget, true);
              }
            }}
            onClick={(event) => (sub ? closeSub() : openSub(event.currentTarget, false))}
          >
            <ContextGlyph name="branch" place="menu" />
            <span className="cx-item-label fc-more-label">Branch</span>
            <span className="fc-more-value" title={picked}>
              {git ? picked : "…"}
            </span>
            <Icon name="chevronRight" className="cx-item-chevron" />
          </button>
        )}
      </CxMenu>
      {sub && git && (
        <CxMenu
          anchor={sub.row}
          parent={sub.row.closest<HTMLElement>("[data-cx-menu]")}
          side="beside"
          onClose={() => {
            const row = sub.row;
            closeSub();
            row.focus({ preventScroll: true });
          }}
          onPointerEnter={() => clearTimeout(hover.current)}
          label={t("composer.contextBar.branchesOn", { project })}
          width={362}
          className="fc-menu fc-branch-menu"
        >
          <MenuSearch value={query} onChange={setQuery} placeholder={t("composer.contextBar.searchBranchesOn", { project })} />
          <div className="cx-heading">{t("composer.contextBar.branches")}</div>
          <div className="fc-menu-list fc-branch-list">
            {branches.map((name) => {
              const note = branchNote(name, git, worktree);
              return (
                <button
                  key={name}
                  type="button"
                  role="menuitemradio"
                  aria-checked={name === picked}
                  className={note ? "cx-item fc-branch-row has-note" : "cx-item fc-branch-row"}
                  title={name}
                  data-branch-row={name}
                  onClick={() => {
                    close();
                    if (worktree.enabled) onWorktree({ enabled: true, baseBranch: name });
                    else if (name !== git.current) onCheckout(name);
                  }}
                >
                  <ContextGlyph name="branch" place="menu" />
                  <span className="cx-item-label fc-branch-text">
                    <span className="fc-branch-name">{name}</span>
                    {note && <span className="fc-branch-note">{note}</span>}
                  </span>
                  {name === picked && <Icon name="check" className="cx-item-check" />}
                </button>
              );
            })}
            {!branches.length && <div className="fc-menu-empty">{t("composer.contextBar.noBranches")}</div>}
          </div>
          <div className="cx-sep" role="separator" />
          {worktree.enabled ? (
            <div className="fc-menu-empty fc-branch-hint" role="note">
              {t("composer.contextBar.startingBranchForTheNewWorktree")}
            </div>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="cx-item"
              data-branch-create={create ?? ""}
              {...(create ? { title: t("composer.contextBar.createAndCheckOut", { create }) } : {})}
              onClick={() => {
                close();
                if (create) onCreate(create);
                else onNewBranch();
              }}
            >
              <Icon name="plus" className="cx-item-icon" />
              <span className="cx-item-label">{create ? t("composer.contextBar.createAndCheckOutWithValue", { create }) : t("composer.contextBar.createAndCheckOutANewBranch")}</span>
            </button>
          )}
        </CxMenu>
      )}
    </>
  );
}

/**
 * Where a new chat will work: the project, the machine and the branch, each with
 * Codex's menu (12.31.24 recording, 0–45 s), on a tray tucked behind the composer
 * as in Codex: floating over a tool and, the same, on the new-chat page (canvas
 * Cadrega-3, "Barra progetto · Locale · ramo", E). Chips need nothing between them.
 */
export function ContextBar({
  client,
  variant,
  directory,
  projects,
  onDirectory,
  onNewProject,
  launcher,
  onLauncher,
  place,
  onDrag,
  worktree: worktreeProp,
  onWorktree: onWorktreeProp,
}: {
  client: Client;
  /** On the new-chat page the stash pill sits at the tray's right end. */
  variant: "floating" | "page";
  directory: string;
  projects: string[];
  onDirectory: (cwd: string) => void;
  onNewProject: () => void;
  /** The launcher's «Lavora in» as the shell lists it, and how a row asks for a new chat there. */
  launcher?: Launcher | null;
  onLauncher?: (computer?: string) => void;
  /** Delivery 2: the new chat's place, where the shell tells it for this draft (launcherPlace.ts). */
  place?: PlaceBar | null;
  /** The tray's empty part moves the floating chat. */
  onDrag?: (event: React.PointerEvent<HTMLElement>) => void;
  /**
   * The deferred «Nuovo worktree» of this draft, when its owner keeps it; absent, the page's own
   * (ContextBarWorktree.ts, by folder), which the composer beside this tray reads at its Return.
   */
  worktree?: WorktreeDraft;
  onWorktree?: (next: WorktreeDraft) => void;
}) {
  const t = useT();
  // The projects' last times only: the bar draws again when one moves, not at every chat's change.
  const used = useCellSelector(client.conversations, projectTimes, sameEntries);
  // Where this window's chats run, and the other Computers, from Settings' own store (workWhere.ts).
  const remote = remoteComputer();
  const [machines] = useState<ComputersStore | null>(() => {
    if (remote) return null;
    const helper = computersBridge();
    return helper ? computersStore(helper) : null;
  });
  const computers = useCell<{ view: ComputersView | null }>(machines?.state ?? NO_VIEW).view;
  // Read once as the bar comes, to know whether there is somewhere else to work; followed while the menu is open.
  useEffect(() => {
    void machines?.load();
  }, [machines]);
  const [query, setQuery] = useState(""),
    // Undefined while it is read; null: no project, or not a Git repository.
    [git, setGit] = useState<GitBranches | null | undefined>(undefined),
    [creating, setCreating] = useState(false),
    [loaded, setLoaded] = useState(0);
  // The deferred worktree: the owner's when it keeps one, else the page's by folder.
  const drafts = useCell(worktreeDrafts);
  const worktree = worktreeProp ?? worktreeDraftOf(directory, drafts ?? undefined);
  const onWorktree = onWorktreeProp ?? ((next: WorktreeDraft) => setWorktreeDraft(directory, next));
  // Another folder, or none: the worktree armed for the one before goes off (never carried over).
  const lastDirectory = useRef(directory);
  useEffect(() => {
    if (lastDirectory.current === directory) return;
    if (!worktreeProp) clearWorktreeDraft(lastDirectory.current);
    lastDirectory.current = directory;
  }, [directory, worktreeProp]);
  useEffect(() => {
    let stale = false;
    setGit(isNoProject(directory) || !directory ? null : undefined);
    if (!directory || isNoProject(directory)) return;
    void client
      .request<GitBranches | null>({ method: "git.branches", cwd: directory })
      .then((result) => !stale && setGit(result))
      .catch(() => !stale && setGit(null));
    return () => {
      stale = true;
    };
  }, [client, directory, loaded]);
  const switchTo = async (branch: string, create = false) => {
    try {
      await client.request({
        method: "git.checkout",
        cwd: directory,
        branch,
        create,
      });
      setLoaded((n) => n + 1);
    } catch (error) {
      // The dialog shows its own failure; a switch from the menu tells the app.
      if (!create) client.error.set(String(error).replace(/^Error: /, ""));
      throw error;
    }
  };
  const button = "cb-chip",
    glyph = (name: ContextGlyphName) => () => (
      <ContextGlyph name={name} place="chip" />
    );
  const project = isNoProject(directory) ? "" : basename(directory);
  // The open folder marks the chosen project; the time on the right says when each
  // was last used (canvas Cadrega-3, "Barra progetto · Locale · ramo", menu idea).
  const now = Date.now();
  const listed = projects.filter((cwd) =>
    basename(cwd).toLowerCase().includes(query.trim().toLowerCase()),
  );
  // Not a Git repository: nothing to arm. A base branch gone from the list: from HEAD again.
  useEffect(() => {
    if (worktreeProp || !worktree.enabled || git === undefined) return;
    if (git === null) clearWorktreeDraft(directory);
    else if (worktree.baseBranch && !git.branches.includes(worktree.baseBranch)) setWorktreeDraft(directory, { enabled: true });
  }, [git, directory, worktree.enabled, worktree.baseBranch, worktreeProp]);
  // A real project of this window: «•••» and its settings (another Computer's page refuses `git.checkout`).
  const local = !!directory && !isNoProject(directory) && !inOtherWindow();
  // «×» on the project: straight to no project, the armed worktree with it, its menu left closed.
  const clearProject = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (worktreeProp) onWorktree(WORKTREE_OFF);
    else clearWorktreeDraft(directory);
    onDirectory(NO_PROJECT);
  };
  const machineChip = (!!launcher && !!onLauncher) || showMachineChip(!!directory && !isNoProject(directory), computers, remote) || computersSceneWants().chipAlways;
  // Another Computer's page with the place the shell tells: «Mac mini · project», its list, its folders.
  const remotePlace = place && remote ? place : null;
  // This Mac's page on the way back from another Computer (the shell names the relation for this
  // Mac): this Mac's checkouts of that repository first, then today's list; else today's list alone.
  const back =
    place && !remote && wayBack(place.place)
      ? wayBackRows(place.place, projects).filter((row) => `${row.name} ${row.where}`.toLowerCase().includes(query.trim().toLowerCase()))
      : null;
  const bar = (
    <>
      {/* Where first (this Mac or a paired Computer), then the project, then «•••». */}
      {machineChip && (
        <BarButton
          className={button}
          glyph={glyph("local")}
          label={machineLabel(remote)}
          menu={(close, anchor) => <MachineMenu anchor={anchor} close={close} store={machines} remote={remote} launcher={launcher} onLauncher={onLauncher} />}
          opened={computersSceneWants().menu}
        />
      )}
      {remotePlace ? (
        <BarButton
          className={button}
          glyph={(open) => <ContextGlyph name={open ? "projectOpen" : "project"} place="chip" />}
          label={chipLabel(remotePlace.place, true)}
          attrs={placeAttrs(remotePlace)}
          opened={remotePlace.open}
          menu={(close, anchor) => <PlaceMenu client={client} bar={remotePlace} computer={remote!} anchor={anchor} close={close} used={used} now={now} />}
        />
      ) : (
      <BarButton
        glyph={(open) => (
          <ContextGlyph name={open ? "projectOpen" : "project"} place="chip" />
        )}
        className={project ? button : `${button} is-muted`}
        label={project || (isNoProject(directory) ? t("activity.activityPanel.noProject") : t("composer.contextBar.chooseProject"))}
        attrs={place ? placeAttrs(place) : undefined}
        opened={back ? place!.open : undefined}
        tip={project ? directory : t("composer.contextBar.selectAProjectToRunTheChat")}
        after={
          project ? (
            <button
              type="button"
              className="cb-chip-clear"
              aria-label={t("composer.contextBar.workWithoutAProject")}
              title={t("composer.contextBar.workWithoutAProject")}
              data-project-clear=""
              onPointerDown={(event) => event.stopPropagation()}
              onClick={clearProject}
            >
              <Icon name="close" />
            </button>
          ) : undefined
        }
        menu={(close, anchor) => (
          <CxMenu
            anchor={anchor}
            onClose={() => {
              setQuery("");
              close();
            }}
            label={t("composer.contextBar.projects")}
            width={298}
            className="fc-menu"
          >
            <MenuSearch
              value={query}
              onChange={setQuery}
              placeholder={t("composer.contextBar.searchProjects")}
            />
            <div className="cx-sep" role="separator" />
            <div className="fc-menu-list" {...(place ? { "data-place-list": place.place.draft } : {})}>
              {back?.map((row) => {
                const at = used.get(row.cwd);
                return (
                  <button
                    key={row.cwd}
                    type="button"
                    role="menuitem"
                    className="cx-item"
                    title={row.branch ? `${row.cwd} · ${row.branch}` : row.cwd}
                    data-place-row={row.cwd}
                    {...(row.related ? { "data-related": "" } : {})}
                    onClick={() => {
                      onDirectory(row.cwd);
                      setQuery("");
                      close();
                    }}
                  >
                    <ContextGlyph name={row.cwd === directory ? "projectOpen" : "project"} place="menu" />
                    <span className="cx-item-label">
                      {row.name}
                      {row.where && <span className="ctx-where"> · {row.where}</span>}
                    </span>
                    {row.related ? (
                      <span className="ctx-where">{t("composer.contextBar.sameRepository", { value: row.branch ?? t("chat.shared.unknownBranch") })}</span>
                    ) : at !== undefined ? (
                      <span className="ctx-last-used">{lastUsed(at, now)}</span>
                    ) : null}
                  </button>
                );
              })}
              {!back && listed.map((cwd) => {
                const at = used.get(cwd);
                return (
                  <button
                    key={cwd}
                    type="button"
                    role="menuitem"
                    className="cx-item"
                    title={cwd}
                    {...(place ? { "data-place-row": cwd } : {})}
                    onClick={() => {
                      onDirectory(cwd);
                      setQuery("");
                      close();
                    }}
                  >
                    <ContextGlyph
                      name={cwd === directory ? "projectOpen" : "project"}
                      place="menu"
                    />
                    <span className="cx-item-label">{basename(cwd)}</span>
                    {at !== undefined && (
                      <span className="ctx-last-used">{lastUsed(at, now)}</span>
                    )}
                  </button>
                );
              })}
              {!(back ?? listed).length && (
                <div className="fc-menu-empty">{t("composer.contextBar.noProjects")}</div>
              )}
            </div>
            <div className="cx-sep" role="separator" />
            {remote ? (
              // A folder chosen here means nothing to a core on another Computer: said, not offered.
              <button type="button" role="menuitem" className="cx-item" disabled data-tip={t("chat.shared.addProjectsOnInItsCadregaWindow", { remote })} data-tip-place="right">
                <Icon name="plus" className="cx-item-icon" />
                <span className="cx-item-label">{t("composer.contextBar.newProject")}</span>
                <span className="ctx-where">{t("composer.contextBar.on")} {remote}</span>
              </button>
            ) : (
              <button
                type="button"
                role="menuitem"
                className="cx-item"
                onClick={() => {
                  close();
                  onNewProject();
                }}
              >
                <Icon name="plus" className="cx-item-icon" />
                <span className="cx-item-label">{t("composer.contextBar.newProject")}</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="cx-item"
              data-tip={t("composer.contextBar.theChatGoesIntoRecentsWithIts")}
              data-tip-place="right"
              {...(place ? { "data-place-row": "projectless" } : {})}
              onClick={() => {
                onDirectory(NO_PROJECT);
                setQuery("");
                close();
              }}
            >
              <Icon name="close" className="cx-item-icon" />
              <span className="cx-item-label">{t("composer.contextBar.workWithoutAProject")}</span>
              {isNoProject(directory) && (
                <Icon name="check" className="cx-item-check" />
              )}
            </button>
          </CxMenu>
        )}
      />
      )}
      {/* «•••»: a real project of this window only (another Computer's page refuses `git.checkout`). */}
      {local && (
        <BarButton
          className={worktree.enabled ? `${button} cb-more is-armed` : `${button} cb-more`}
          glyph={() => (worktree.enabled ? <ContextGlyph name="worktree" place="chip" /> : <Icon name="more" />)}
          label={moreChipLabel(worktree)}
          tip={moreChipTip(worktree, git)}
          ariaLabel={worktree.enabled ? t("composer.contextBar.additionalSettingsWithValue", { moreChipTip: moreChipTip(worktree, git) }) : t("composer.contextBar.additionalSettingsLabel")}
          attrs={{ "data-more-chip": worktree.enabled ? "worktree" : "" }}
          menu={(close, anchor) => (
            <MoreMenu
              anchor={anchor}
              close={close}
              git={git}
              project={project}
              worktree={worktree}
              onWorktree={onWorktree}
              onCheckout={(name) => void switchTo(name).catch(() => {})}
              onCreate={(name) =>
                void switchTo(name, true).catch((error) => client.error.set(String(error).replace(/^Error: /, "")))
              }
              onNewBranch={() => setCreating(true)}
            />
          )}
        />
      )}
    </>
  );
  return (
    <div
      className={
        variant === "page" ? "cb-bar fc-tray is-page" : "cb-bar fc-tray"
      }
      onPointerDown={(event) => {
        if (onDrag && !(event.target as Element).closest("button"))
          onDrag(event);
      }}
    >
      {bar}
      {/* The composer puts the stashed prompts here: chips that load later stay before it. */}
      <span className="fc-tray-end" />
      {creating && (
        <BranchDialog
          current={git?.current ?? ""}
          onClose={() => setCreating(false)}
          onCreate={async (name) => {
            await switchTo(name, true);
            setCreating(false);
          }}
        />
      )}
    </div>
  );
}
