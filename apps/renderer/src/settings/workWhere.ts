import type { ComputersView, PairedComputer } from "../../../../packages/contracts/src/computers";
import { canOpen, openTitle } from "./computersWords";
import { computersSceneWants } from "./computersScene";
import { computersInWindow, showComputerHere } from "../unifiedWindow";
import { t } from "../i18n";

/**
 * «Lavora in» (the context bar's machine chip, ContextBar.tsx): where a chat of THIS window runs,
 * and the doors to the other Computers (the owner's ask after the pilot, 19 Nov; the designer's
 * pick 4). Drawn from the same view Settings › Computer reads (`computers.view()`, one store per
 * helper: computersStore.ts) and from the same words (computersWords.ts `canOpen`, `openTitle`):
 * no second reading of a Computer's state. A window is one Computer for its whole life: choosing
 * another opens that Computer's window («Apri»'s door), it never moves this window's chat.
 */

/**
 * What a Computer's window may be asked to open at, from a project of this Mac (N1(d), a later
 * round): the contract's intent (packages/contracts/src/projects.ts). Not built yet: the door takes
 * it and passes nothing.
 */
import type { WorkIntent } from "../../../../packages/contracts/src/projects";
export type { WorkIntent };

/**
 * The one door to another Computer from «Lavora in»: «Apri»'s (`open`, the helper's
 * `computers.open`). It takes an intent for later and, for now, passes nothing of it. In the
 * standalone ONE window of Windows and Linux (unifiedWindow.ts) a Computer it lists is shown in
 * this same window (`unified.select`), never in a second one; everywhere else, as before.
 */
export function openComputer(open: (id: string) => Promise<void>, computerId: string, _intent?: WorkIntent): Promise<void> {
  return showComputerHere(computerId) ?? open(computerId);
}

/** The Computer this window's core runs on, when it is not this Mac (apps/desktop/preload.ts), else null. */
export function remoteComputer(): string | null {
  const scene = computersSceneWants().remote;
  if (scene !== undefined) return scene;
  if (typeof window === "undefined") return null;
  const name = (window as { cadregaDesktop?: { computer?: string | null } }).cadregaDesktop?.computer;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

/** The chip's word: «Locale» on this Mac (the bar's design), the Computer's name in a window on one. */
export function machineLabel(remote: string | null) {
  return remote ?? t("settings.computer.where.local");
}

export interface WhereRow {
  key: string;
  kind: "here" | "computer";
  label: string;
  /** Its state, in a word or two, on the right of the row. */
  detail: string;
  /** The row of this window. */
  checked: boolean;
  /** A Computer that cannot be opened now: listed with its reason (`detail`, `tip`), never hidden. */
  disabled: boolean;
  tip: string;
  /** A Computer's id, to open it. */
  id?: string;
}

/**
 * A Computer's state in the menu's words: what «Apri» would find, and why it cannot when it cannot.
 * `inWindow`: the one window shows it here, in place of this machine's pages.
 */
export function computerRow(c: PairedComputer, inWindow = false): WhereRow {
  const s = c.status,
    openable = canOpen(c);
  let detail: string;
  if (!openable)
    detail =
      s.access.state === "removed"
        ? t("settings.computer.access.removed")
        : s.access.state === "unreadable"
          ? t("settings.computer.where.unreadable")
          : s.version.state === "other"
            ? t("settings.computer.version.otherShort")
            : t("settings.computer.where.unreachable");
  else if (c.open) detail = t("settings.computer.where.windowOpen");
  else if (s.reach.state === "reachable")
    detail = t(s.reach.road === "direct" ? "settings.computer.where.sameNetwork" : s.reach.road === "bridge" ? "settings.computer.where.viaBridge" : "settings.computer.reach.plain");
  else if (s.reach.state === "connecting") detail = t("settings.computer.reach.connecting");
  else detail = t("settings.computer.reach.unchecked");
  // What choosing it does, and only that: its own window; this window's chat stays where it is.
  const tip = !openable
    ? openTitle(c)
    : inWindow
      ? t("settings.computer.where.showHere", { name: c.name })
      : c.open
        ? t("settings.computer.where.bringFront", { name: c.name })
        : t("settings.computer.where.openOwn", { name: c.name });
  return { key: `computer:${c.id}`, kind: "computer", label: c.name, detail, checked: false, disabled: !openable, tip, id: c.id };
}

/**
 * The menu's rows, in order: this window's Computer first (checked), then, in a window of this
 * Mac, each paired Computer as Settings › Computer lists them. In a window on another Computer
 * there is nothing else: that window cannot open others (its helper has no `computers`), the Mac
 * that opened it can.
 */
export function whereRows(view: ComputersView | null, remote: string | null, inWindow = computersInWindow()): WhereRow[] {
  if (remote)
    return [{ key: "here", kind: "here", label: remote, detail: t("settings.computer.where.thisWindow"), checked: true, disabled: false, tip: t("settings.computer.where.remoteTip", { remote }) }];
  const here: WhereRow = {
    key: "here",
    kind: "here",
    label: view?.thisMac.name ? view.thisMac.name : t("settings.computer.mac.title"),
    detail: t("settings.computer.plan.thisMac"),
    checked: true,
    disabled: false,
    tip: t("settings.computer.where.hereTip"),
  };
  return [here, ...(view?.computers ?? []).map((c) => computerRow(c, inWindow))];
}

/** Whether the bar draws the machine chip: with a project, as before; and, with none, whenever there is somewhere else to work. */
export function showMachineChip(project: boolean, view: ComputersView | null, remote: string | null) {
  return project || !!remote || (view?.computers.length ?? 0) > 0;
}

/** The note of a window on another Computer, where a new chat starts: where the person is, and what can be done there. */
export function remoteNote(remote: string, projects: number) {
  return projects
    ? t("settings.computer.where.remoteNote", { remote })
    : t("settings.computer.where.remoteNoteEmpty", { remote });
}
