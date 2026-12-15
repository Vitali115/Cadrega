import { subscribeLocale, t } from "./i18n";
/**
 * Delivery 2, the new chat's PLACE (Computer and folder) as the SHELL owns it (the shell's contract
 * «Contratto con il composer», packages/contracts/src/shell.ts `launcherContextSchema`): ONE mechanism,
 * the shell's launcher context in and two requests out (`chat.new` for the Computer, `launcher.folder`
 * for the folder, each with the draft and the visit the page showed). The page keeps no copy of the
 * chosen folder: where the shell tells the place for a draft, that draft's folder IS the context's.
 * Where it does not (the switch off, a shell before delivery 2, a "+" draft it does not name), the page
 * is exactly as before.
 *
 * Everything here is pure (no React, no DOM): the chip's list, the relation's words, a Computer's
 * readiness, and whether a Return is held while the shell has not answered a request.
 */
import type { LauncherContext, LauncherFolder, LauncherState } from "@cadrega/contracts";
import { lastSeen } from "../../../packages/contracts/src/computers";
import { NO_PROJECT, isNoProject } from "./projectless";

/** A place the shell tells: for this draft, at this visit, with its folder (null: none yet). */
export type ToldPlace = LauncherContext & { draft: string; visit: number; folder: LauncherFolder | null };

/** The place the shell tells for `draft`, or null where it tells none (the page then as before). */
export function toldPlace(launcher: LauncherContext | null | undefined, draft: string): ToldPlace | null {
  if (!launcher || launcher.draft !== draft || launcher.visit === undefined || launcher.folder === undefined) return null;
  return launcher as ToldPlace;
}

/** The composer's `directory` for a told folder: its path, «no project», or "" (none: Return held). */
export const directoryOfFolder = (folder: LauncherFolder | null): string => (folder === null ? "" : "cwd" in folder ? folder.cwd : NO_PROJECT);
/** What the chip's choice asks the shell for: a folder, or no project. */
/** The same folder, or both no project. */
export const sameFolder = (a: LauncherFolder | null, b: LauncherFolder | null) =>
  a === null || b === null ? a === b : "cwd" in a ? "cwd" in b && a.cwd === b.cwd : "projectless" in b;
export const folderOfDirectory = (directory: string): LauncherFolder => (isNoProject(directory) ? { projectless: true } : { cwd: directory });

const nameOf = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;
const partsOf = (path: string) => path.replace(/\/+$/, "").split("/").filter(Boolean);

/**
 * Each folder's name and, where two share it, enough of the path before it to tell them apart (the
 * fewest parent folders that make every one of them different): «cadrega» and «cadrega · lavoro»…
 */
export function folderLabels(paths: readonly string[]): Map<string, { name: string; where: string }> {
  const out = new Map<string, { name: string; where: string }>();
  const byName = new Map<string, string[]>();
  for (const path of new Set(paths)) {
    const name = nameOf(path);
    byName.set(name, [...(byName.get(name) ?? []), path]);
  }
  for (const [name, group] of byName) {
    if (group.length === 1) {
      out.set(group[0]!, { name, where: "" });
      continue;
    }
    const parents = group.map((path) => partsOf(path).slice(0, -1));
    const most = Math.max(...parents.map((p) => p.length));
    let depth = 1;
    const whereAt = (p: string[], k: number) => p.slice(Math.max(0, p.length - k)).join("/");
    while (depth < most && new Set(parents.map((p) => whereAt(p, depth))).size < group.length) depth++;
    group.forEach((path, i) => out.set(path, { name, where: whereAt(parents[i]!, depth) || "/" }));
  }
  return out;
}

/** A row of the chip's list on a told place: a related checkout first, then that Computer's projects. */
export interface ChipRow {
  cwd: string;
  name: string;
  /** The parent folders that tell it apart from another of the same name ("" when none does). */
  where: string;
  pinned: boolean;
  branch: string | null;
  /** A checkout of the chosen project's repository on this Computer (the shell's `related`). */
  related: boolean;
}

/** The shell's `related` entry for the Computer the place is on (null: this Mac). */
export function relatedHere(place: ToldPlace) {
  return place.related?.find((entry) => entry.computer === place.on) ?? null;
}

/**
 * The chip's list: the related checkouts first (the shell's, never computed here), then the projects
 * in THAT Computer's order with its pinned ones first (the order kept among each), each once.
 */
export function chipRows(place: ToldPlace): ChipRow[] {
  const related = relatedHere(place)?.checkouts ?? [];
  const projects = place.projects ?? [];
  const pinned = new Set(projects.filter((p) => p.pinned).map((p) => p.cwd));
  const ordered = [...projects.filter((p) => p.pinned), ...projects.filter((p) => !p.pinned)];
  const rows: Omit<ChipRow, "name" | "where">[] = [];
  const seen = new Set<string>();
  for (const c of related) if (!seen.has(c.cwd)) seen.add(c.cwd), rows.push({ cwd: c.cwd, pinned: pinned.has(c.cwd), branch: c.branch, related: true });
  for (const p of ordered) if (!seen.has(p.cwd)) seen.add(p.cwd), rows.push({ cwd: p.cwd, pinned: p.pinned, branch: p.branch, related: false });
  const labels = folderLabels(rows.map((r) => r.cwd));
  return rows.map((r) => ({ ...r, ...labels.get(r.cwd)! }));
}

/**
 * What the shell answered about the chosen project's repository on the Computer the place is on:
 * ONE checkout (the chip moved there), SEVERAL (nothing picked: the list opens with them first), NONE
 * (that Computer's default, or no folder), or not known (its catalog incomplete, nothing listed).
 * Null: the shell says nothing of a relation here.
 */
export type Relation =
  | { kind: "one"; cwd: string; branch: string | null }
  | { kind: "several"; checkouts: { cwd: string; branch: string | null }[] }
  | { kind: "none" }
  | { kind: "unknown" };
export function relationOf(place: ToldPlace): Relation | null {
  const entry = relatedHere(place);
  if (!entry) return null;
  const { checkouts, complete } = entry;
  // An incomplete catalog never makes one checkout unique (the shell's contract).
  if (checkouts.length === 1 && complete) return { kind: "one", cwd: checkouts[0]!.cwd, branch: checkouts[0]!.branch };
  if (checkouts.length > 0) return { kind: "several", checkouts };
  return complete ? { kind: "none" } : { kind: "unknown" };
}

/** The Computer the place is on, by the name «Lavora in» lists. */
export const placeComputer = (place: ToldPlace) => (place.on === null ? place.here : place.computers.find((c) => c.id === place.on)?.name ?? place.here);

/** The chip's words: «Mac mini · project», «Mac mini · senza progetto», or «Scegli cartella». */
export function chipLabel(place: ToldPlace, remote: boolean): string {
  const folder = place.folder;
  if (folder === null) return t("chat.launcherPlace.chooseFolder");
  const what = "cwd" in folder ? nameOf(folder.cwd) : t("chat.launcherPlace.noProject");
  return remote ? `${placeComputer(place)} · ${what}` : what;
}

/**
 * The line under the chip: the shell's refusal in its words first, then what the relation means, or
 * that a folder is still to be chosen. Null: nothing to say. A send that Computer refused in this
 * folder (its folder rule) is not said here: the held send's card says it, with «Scegli un'altra
 * cartella» (attempt.ts `rowLine`), and what a card shows is said there alone (AttemptRow.tsx).
 */
export function placeLine(place: ToldPlace): { tone: "refused" | "note"; text: string } | null {
  const where = placeComputer(place);
  if (place.reason) return { tone: "refused", text: place.reason };
  // The shell's explanation is `related` (its entry for the destination) and `folder`, in the
  // neutral tone; `reason` is for refusals only (above).
  const relation = relationOf(place);
  const folder = place.folder;
  // The folder is a checkout of the chosen project's repository there (the one, or one of several
  // the person picked): «stesso repository», its path and branch.
  const picked = folder && "cwd" in folder ? relatedHere(place)?.checkouts.find((c) => c.cwd === folder.cwd) : undefined;
  if ((relation?.kind === "one" || relation?.kind === "several") && picked)
    return { tone: "note", text: t("chat.launcherPlace.sameRepositoryOn", { where, cwd: picked.cwd, extra: picked.branch ?? t("chat.shared.unknownBranch") }) };
  if (relation?.kind === "several" && folder === null)
    return { tone: "note", text: t("chat.launcherPlace.hasCopiesOfTheSameRepositoryChoose", { where, length: relation.checkouts.length }) };
  if (relation?.kind === "none")
    return folder && "cwd" in folder
      ? { tone: "note", text: t("chat.launcherPlace.doesntHaveTheSameRepositoryTheChat", { where, cwd: folder.cwd }) }
      : folder === null
        ? { tone: "note", text: t("chat.launcherPlace.hasNeitherTheSameRepositoryNorA", { where }) }
        : null;
  if (relation?.kind === "unknown" && folder === null) return { tone: "note", text: t("chat.launcherPlace.theListOnIsIncompleteChooseA", { where }) };
  if (folder === null) return { tone: "note", text: t("chat.launcherPlace.chooseAFolderOnForTheNew", { where }) };
  return null;
}

/** A Computer's readiness in «Lavora in», said before the person starts; null when nothing is known. */
export function readinessSay(state: LauncherState | undefined, seen: number | null | undefined, now: number): string | null {
  switch (state) {
    case "reachable":
      return t("chat.shared.reachable");
    case "connecting":
      return t("chat.shared.connecting");
    case "unreachable":
      return t("chat.launcherPlace.unreachable", { lastSeen: lastSeen(seen ?? undefined, now) });
    case "version":
      return t("chat.launcherPlace.differentVersionUpdateRequired");
    case "withdrawn":
      return t("chat.launcherPlace.accessRevoked");
    default:
      return null;
  }
}

/** How long a request waits for the shell's answer before the page lets the Return go (and says so). */
export const ASK_MS = 3000;

/**
 * A request the page sent at a visit: held until the shell publishes another visit (EVERY answer,
 * accepted or refused, comes with a new one), at most `ASK_MS`.
 */
export interface Ask {
  /** The draft the place is for. */
  draft: string;
  visit: number;
  at: number;
  /** What was asked: a folder, or a Computer (null: this Mac). */
  folder?: LauncherFolder;
  computer?: string | null;
}
export type AskState = "none" | "waiting" | "late";
export function askState(ask: Ask | null, place: ToldPlace | null, now: number): AskState {
  if (!ask || !place || place.visit !== ask.visit) return "none";
  return now - ask.at < ASK_MS ? "waiting" : "late";
}
/**
 * Why a new chat's Return is held on a told place (the cut: refused on the spot and said, never kept
 * to act later): a request not answered yet, or no folder. Null: it goes.
 */
export function placeHeld(place: ToldPlace | null, ask: Ask | null, now: number): "placeWaiting" | "placeNone" | null {
  if (!place) return null;
  if (askState(ask, place, now) === "waiting") return "placeWaiting";
  return place.folder === null ? "placeNone" : null;
}

/** What the composer asks of a told place at a Return (Composer.tsx `place`). */
export interface ComposerPlace {
  held(): "placeWaiting" | "placeNone" | null;
  /** The shell's visit now, carried by `conversation.created`. */
  visit(): number | undefined;
}

/** A held Return, said on the spot (`computer`: another Computer's name; null on this Mac's page). */
export function placeHeldLine(reason: "placeWaiting" | "placeNone", computer: string | null): string {
  if (reason === "placeWaiting") return t("chat.launcherPlace.folderSelectionStillPendingTryAgainIn");
  return computer ? t("chat.launcherPlace.chooseTheFolderForTheNewChat", { computer }) : t("chat.launcherPlace.chooseTheNewChatsFolderFirstNothing");
}
/** A request the shell did not answer within `ASK_MS`: the chip shows what it confirmed. */
export let PLACE_LATE = t("chat.launcherPlace.folderSelectionUnconfirmedTheFolderShownRemains");
/** The shell answered with another place than the one asked, giving no reason (it changed meanwhile). */
export let PLACE_CHANGED = t("chat.launcherPlace.theSelectionChangedWhileYouWereChoosing");

/** What a draft's folder is read from (ComposerSurface.tsx). */
export interface DraftSources {
  /** The page's own choice per draft, kept only where the shell tells no place. */
  chosen: Record<string, string>;
  launcher: LauncherContext | null | undefined;
  /** The "+" drafts the shell lists, each with the folder it was made in. */
  drafts?: Record<string, string>;
  directory?: string;
  defaultCwd?: string;
}
/**
 * A new chat's folder: the shell's place where it tells one for this draft (launcherPlace.ts); else
 * exactly as before delivery 2 (the page's choice, then the "+" draft's folder, the shell's
 * directory, the core's default).
 */
export function draftDirectory(draft: string, from: DraftSources, newChat = "new"): string {
  const told = toldPlace(from.launcher, draft);
  if (told) return directoryOfFolder(told.folder);
  return from.chosen[draft] ?? (draft === newChat ? undefined : from.drafts?.[draft]) ?? from.directory ?? from.defaultCwd ?? "";
}
/** «Lavora in»'s request: with the draft and the visit shown where the shell tells the place, else as before. */
export function chatNewRequest(draft: string, launcher: LauncherContext | null | undefined, computer?: string) {
  const told = toldPlace(launcher, draft);
  return { action: "chat.new" as const, ...(computer ? { computer } : {}), ...(told ? { draft: told.draft, visit: told.visit } : {}) };
}

/**
 * THE WAY BACK (delivery 2): «Lavora in» from another Computer to THIS Mac with a project chosen there.
 * This Mac's page says the same explanation and offers the same choice of checkouts as another
 * Computer's ONLY when the shell's context names the relation for this Mac (`related` with the entry
 * `{computer: null}`, this Mac the destination). A direct ⌘N, the generic button or a local heading
 * carries no such entry: this Mac's launcher is then exactly as before.
 */
export function wayBack(place: ToldPlace | null | undefined): boolean {
  return !!place && place.on === null && !!relatedHere(place);
}
/**
 * The chip's list on this Mac's page on the way back: this Mac's checkouts of that repository first
 * (path and branch, «stesso repository»), then the list it shows today (`projects`), each once, the
 * names told apart by enough of the path.
 */
export function wayBackRows(place: ToldPlace, projects: readonly string[]): ChipRow[] {
  const related = relatedHere(place)?.checkouts ?? [];
  const rows: Omit<ChipRow, "name" | "where">[] = [];
  const seen = new Set<string>();
  for (const c of related) if (!seen.has(c.cwd)) seen.add(c.cwd), rows.push({ cwd: c.cwd, pinned: false, branch: c.branch, related: true });
  for (const cwd of projects) if (cwd && !seen.has(cwd)) seen.add(cwd), rows.push({ cwd, pinned: false, branch: null, related: false });
  const labels = folderLabels(rows.map((r) => r.cwd));
  return rows.map((r) => ({ ...r, ...labels.get(r.cwd)! }));
}

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  PLACE_LATE = t("chat.launcherPlace.folderSelectionUnconfirmedTheFolderShownRemains");
  PLACE_CHANGED = t("chat.launcherPlace.theSelectionChangedWhileYouWereChoosing");
});
