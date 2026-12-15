import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { FolderRoot, FoldersCreateAnswer, FoldersListAnswer, FoldersRootsAnswer } from "@cadrega/contracts";
import { CxMenu } from "./CxMenu";
import { Icon } from "./ui";
import { armAnchor, armControl, onArmRefused } from "./surfaces/arming";
import { t, useT } from "./i18n";

/**
 * Delivery 2, «Scegli cartella…» on another Computer: a browser of THAT Computer's folders, a part
 * of its composer page (a menu on the project chip: `role="menu"` makes the footer report `open`, so
 * the shell gives this page the keys; arrows move, Return opens or acts, Esc closes it and the focus
 * goes back to the chip, CxMenu.tsx). Fed only by that Computer's core through the door:
 * `folders.roots`, `folders.list`, `folders.create` (packages/contracts/src/folders.ts), decided THERE
 * by its folder rule; the page shows what it answers and says its refusals in its words.
 * - The top level is the places that Computer allows (its projects, its «Cadrega projects», the
 *   folders its owner added), never a pretended whole disk; folders only; a path line to go up inside
 *   the root; at the foot, where on that Computer another folder is added (its words).
 * - «Nuova cartella» asks the name in place; the created folder, by the path the core answers, is the
 *   choice. «Scegli» sends the path the core answered for the listing shown (never a path made here).
 * - A listing that lands for a folder already left changes nothing.
 * - The arming rule (surfaces/arming.ts): «Scegli» and «Crea» are consequential, each anchored on
 *   what it acts on (the listing shown, the folder it creates in).
 */
export const BROWSER_ATTR = "data-folder-browser";

/** A listing shown: the core's answer, or a «Cadrega projects» not made yet (empty, nothing asked). */
type Listing = FoldersListAnswer & { unmade?: boolean };

function rootKindSay(kind: FolderRoot["kind"]): string {
  switch (kind) {
    case "project":
      return t("workspace.folder.rootKind.project");
    case "cadrega":
      return t("workspace.folder.rootKind.cadrega");
    case "added":
      return t("workspace.folder.rootKind.added");
  }
}
const nameOf = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;
const join = (path: string, name: string) => (path.endsWith("/") ? path + name : `${path}/${name}`);
const words = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error: /, "");

/** The path line inside the root: the root by its name, then each folder down to the one shown. */
export function crumbsOf(listing: Pick<FoldersListAnswer, "path" | "root">, rootName: string) {
  const crumbs = [{ label: rootName, path: listing.root }];
  if (listing.path === listing.root || !listing.path.startsWith(join(listing.root, ""))) return listing.path === listing.root ? crumbs : [...crumbs, { label: nameOf(listing.path), path: listing.path }];
  let at = listing.root;
  for (const part of listing.path.slice(join(listing.root, "").length).split("/").filter(Boolean)) {
    at = join(at, part);
    crumbs.push({ label: part, path: at });
  }
  return crumbs;
}

/** What the browser shows: the roots, the listing (null: the top level), a line, the name being asked. */
export interface BrowserState {
  roots: FoldersRootsAnswer | null;
  at: Listing | null;
  line: string | null;
  creating: { name: string; busy: boolean } | null;
}
/** The requests the browser makes: that Computer's core through the door (the page's client). */
export type FolderAsker = { request<T>(body: Record<string, unknown>): Promise<T> };

/**
 * The browser's behaviour, apart from its drawing (tested against a fake of the three commands): one
 * listing at a time, a listing that lands for a folder already left changes nothing, a refusal is
 * said in that Computer's words, a created folder is chosen by the path the core answered.
 */
export function folderBrowser(asker: FolderAsker, onChoose: (path: string) => void, changed: () => void = () => {}) {
  let state: BrowserState = { roots: null, at: null, line: null, creating: null };
  let seq = 0;
  let closed = false;
  const set = (patch: Partial<BrowserState>) => {
    if (closed) return;
    state = { ...state, ...patch };
    changed();
  };
  const model = {
    get: () => state,
    /** The allowed places, asked once as the browser opens. */
    start() {
      asker
        .request<FoldersRootsAnswer>({ method: "folders.roots" })
        .then((roots) => set({ roots }))
        .catch((error) => set({ line: words(error) }));
    },
    close() {
      closed = true;
      seq++;
    },
    /** The top level: the allowed places; a listing late for a folder left changes nothing. */
    top() {
      seq++;
      set({ at: null, creating: null, line: null });
    },
    /** Opens a folder: its listing, only if the person is still waiting for this one. */
    open(path: string) {
      const mine = ++seq;
      set({ creating: null, line: null });
      asker
        .request<FoldersListAnswer>({ method: "folders.list", path })
        .then((at) => mine === seq && set({ at }))
        .catch((error) => mine === seq && set({ line: words(error) }));
    },
    openRoot(root: FolderRoot) {
      // «Cadrega projects» is made by the first folder created into it, never by a read: shown empty.
      if (root.kind === "cadrega" && root.made === false) {
        seq++;
        set({ line: null, creating: null, at: { path: root.path, root: root.path, parent: null, folders: [], cut: false, unmade: true } });
        return;
      }
      model.open(root.path);
    },
    ask: () => set({ creating: { name: "", busy: false }, line: null }),
    name: (name: string) => state.creating && set({ creating: { name, busy: false } }),
    cancel: () => set({ creating: null }),
    /** «Crea e scegli»: one new folder in the one shown; the path the core answers is the choice. */
    create() {
      const { at, creating } = state;
      if (!at || !creating || creating.busy || !creating.name.trim()) return;
      set({ creating: { ...creating, busy: true } });
      asker
        .request<FoldersCreateAnswer>({ method: "folders.create", parent: at.path, name: creating.name.trim() })
        .then((answer) => !closed && onChoose(answer.path))
        .catch((error) => set({ creating: state.creating ? { ...state.creating, busy: false } : null, line: words(error) }));
    },
    /** «Scegli»: the folder shown, by the path the core answered for it (one not made yet: nothing). */
    choose() {
      const at = state.at;
      if (at && !at.unmade) onChoose(at.path);
    },
    said: (line: string) => set({ line }),
  };
  return model;
}

export function FolderBrowser({ client, computer, anchor, onClose, onChoose }: { client: Client; computer: string; anchor: HTMLElement; onClose: () => void; onChoose: (path: string) => void }) {
  const t = useT();
  const [, redraw] = useState(0);
  const chosen = useRef(onChoose);
  chosen.current = onChoose;
  const [model] = useState(() => folderBrowser(client, (path) => chosen.current(path), () => redraw((n) => n + 1)));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    model.start();
    return () => model.close();
  }, [model]);
  // A refused press of «Scegli» or «Crea» (the arming rule): said here.
  useEffect(() => onArmRefused(box.current, () => model.said(t("workspace.folder.armRefused"))), [model, t]);
  const { roots, at, line, creating } = model.get();
  const nameField = useRef<HTMLInputElement>(null);
  // Where the focus goes when the browser shows rows again: its first row, or «Nuova cartella»
  // after the name was let go (Esc, «Annulla»): back where the person was, never nowhere.
  const focusNext = useRef<"first" | "new">("first");
  // What is shown changed: the first row has the focus, for the arrows. The menu is kept hidden until
  // it is placed (CxMenu, its first drawing): then a frame later; once placed, at once.
  useLayoutEffect(() => {
    if (creating) return;
    const target = focusNext.current;
    focusNext.current = "first";
    const give = () => {
      const shown = box.current;
      const control = (target === "new" ? shown?.querySelector<HTMLElement>("[data-folder-new]") : null) ?? shown?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)');
      control?.focus({ preventScroll: true });
    };
    const menu = box.current?.closest<HTMLElement>("[data-cx-menu]");
    if (menu && menu.style.visibility !== "hidden") return give();
    const frame = requestAnimationFrame(give);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roots, at, !!creating]);
  // A creation refused: the name field keeps the focus, the refusal said under it.
  useLayoutEffect(() => {
    if (creating && !creating.busy && line) nameField.current?.focus({ preventScroll: true });
  }, [line, creating?.busy]);
  /** The name let go (Esc in its field, «Annulla»): back to the browser, on «Nuova cartella». */
  const leaveName = () => {
    focusNext.current = "new";
    model.cancel();
  };
  const root = at ? roots?.roots.find((r) => r.path === at.root) : undefined;
  const crumbs = at ? crumbsOf(at, root?.name ?? nameOf(at.root)) : [];
  return (
    <CxMenu anchor={anchor} onClose={onClose} label={t("workspace.folder.menuLabel", { computer })} width={340} className="fc-menu folder-browser">
      <div ref={box} {...{ [BROWSER_ATTR]: "" }} data-path={at?.path ?? ""} data-root={at?.root ?? ""} data-parent={at?.parent ?? ""} data-cut={at?.cut ? "1" : ""}>
        <div className="folder-path" aria-label={t("workspace.folder.pathLabel")}>
          <button type="button" className="folder-crumb" data-folder-up="" disabled={!at} onClick={() => model.top()}>
            {computer}
          </button>
          {crumbs.map((crumb, i) => (
            <span key={crumb.path} className="folder-crumb-wrap">
              <Icon name="chevronRight" className="folder-crumb-sep" />
              {i === crumbs.length - 1 ? (
                <span className="folder-crumb is-here" title={crumb.path}>
                  {crumb.label}
                </span>
              ) : (
                <button type="button" className="folder-crumb" data-folder-up={crumb.path} title={crumb.path} onClick={() => model.open(crumb.path)}>
                  {crumb.label}
                </button>
              )}
            </span>
          ))}
        </div>
        <div className="cx-sep" role="separator" />
        <div className="fc-menu-list folder-list">
          {!at &&
            roots?.roots.map((r) => (
              <button key={r.path} type="button" role="menuitem" className="cx-item" data-folder-root={r.path} data-kind={r.kind} title={r.path} onClick={() => model.openRoot(r)}>
                <Icon name={r.kind === "cadrega" ? "folderPlus" : "folder"} className="cx-item-icon" />
                <span className="cx-item-label">{r.name}</span>
                <span className="ctx-where">{r.kind === "cadrega" && r.made === false ? t("workspace.folder.unmadeRoot") : rootKindSay(r.kind)}</span>
              </button>
            ))}
          {!at && roots && !roots.roots.length && <div className="fc-menu-empty">{t("workspace.folder.noRoots", { computer })}</div>}
          {!at && !roots && !line && <div className="fc-menu-empty">{t("workspace.folder.reading")}</div>}
          {at && (
            <button type="button" role="menuitem" className="cx-item" data-folder-up={at.parent ?? ""} onClick={() => (at.parent ? model.open(at.parent) : model.top())}>
              <Icon name="back" className="cx-item-icon" />
              <span className="cx-item-label">{at.parent ? nameOf(at.parent) : t("workspace.folder.allFolders")}</span>
            </button>
          )}
          {at?.folders.map((name) => {
            const path = join(at.path, name);
            return (
              <button key={path} type="button" role="menuitem" className="cx-item" data-folder-row={path} title={path} onClick={() => model.open(path)}>
                <Icon name="folder" className="cx-item-icon" />
                <span className="cx-item-label">{name}</span>
                <Icon name="chevronRight" className="cx-item-chevron" />
              </button>
            );
          })}
          {at && !at.folders.length && <div className="fc-menu-empty folder-note">{at.unmade ? t("workspace.folder.unmade") : t("workspace.folder.noSubfolders")}</div>}
          {at?.cut && <div className="fc-menu-empty folder-note">{t("workspace.folder.cut")}</div>}
        </div>
        {line && (
          <div className="folder-line" role="alert">
            {line}
          </div>
        )}
        {at && (
          <>
            <div className="cx-sep" role="separator" />
            {creating ? (
              <div className="folder-create" {...armAnchor(`create:${at.path}`)}>
                {/* Read-only, never disabled, while the folder is made: a disabled field loses the focus. */}
                <input
                  ref={nameField}
                  autoFocus
                  aria-label={t("workspace.folder.newNamePlaceholder")}
                  placeholder={t("workspace.folder.newNamePlaceholder")}
                  value={creating.name}
                  readOnly={creating.busy}
                  data-cx-own-escape=""
                  onChange={(event) => model.name(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      leaveName();
                      return;
                    }
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    // Return in the field presses «Crea»: the same control, under the same rule.
                    box.current?.querySelector<HTMLButtonElement>("[data-folder-create]")?.click();
                  }}
                />
                {/* A press keeps the focus in the name field (the model ignores a second press while it makes the folder). */}
                <button
                  type="button"
                  role="menuitem"
                  className="cx-item"
                  data-folder-create={at.path}
                  disabled={!creating.name.trim()}
                  aria-busy={creating.busy || undefined}
                  {...armControl}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => model.create()}
                >
                  <Icon name="check" className="cx-item-icon" />
                  <span className="cx-item-label">{t("workspace.folder.createAndChoose")}</span>
                </button>
                <button type="button" role="menuitem" className="cx-item" onMouseDown={(event) => event.preventDefault()} onClick={leaveName}>
                  <Icon name="close" className="cx-item-icon" />
                  <span className="cx-item-label">{t("common.cancel")}</span>
                </button>
              </div>
            ) : (
              <div className="folder-actions" {...armAnchor(`folder:${at.path}`)}>
                <button type="button" role="menuitem" className="cx-item" data-folder-new={at.path} onClick={() => model.ask()}>
                  <Icon name="folderPlus" className="cx-item-icon" />
                  <span className="cx-item-label">{t("workspace.folder.newFolder")}</span>
                </button>
                <button type="button" role="menuitem" className="cx-item" data-folder-choose={at.path} disabled={!!at.unmade} {...armControl} onClick={() => model.choose()}>
                  <Icon name="check" className="cx-item-icon" />
                  <span className="cx-item-label">{t("workspace.folder.chooseFolder", { name: nameOf(at.path) })}</span>
                </button>
              </div>
            )}
          </>
        )}
        {roots?.addedOn && (
          <>
            <div className="cx-sep" role="separator" />
            <div className="folder-foot">{roots.addedOn}</div>
          </>
        )}
      </div>
    </CxMenu>
  );
}
