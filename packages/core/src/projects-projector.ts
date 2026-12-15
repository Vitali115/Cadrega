import {
  PROJECT_CWD,
  PROJECTS_MAX_BYTES,
  PROJECTS_MAX_ITEMS,
  isWaiting,
  type CatalogActivity,
  type CatalogProject,
  type CatalogProjects,
  type Conversation,
  type SidebarState,
} from "@cadrega/contracts";

/**
 * Delivery 2: a Computer's PROJECTS as its own sidebar lists them, computed by its core so that no
 * other window derives them again (the shell's contract, «Identità e catalogo»). The one projector
 * behind its catalog's `projects` (another Computer's window) and its own shell's `bootstrap.projects`
 * and `projects` push.
 *
 * The order is the rule of the native sidebar's «Progetti» (crates/sidebar/src/view.rs `build`, the
 * renderer's `buildSidebarView` alike), before any window's filter: the pinned projects in their
 * order, then the projects never placed in the order their first chat comes in the owner's chat
 * order (or, with «mostra i progetti vuoti», in the order the records come), then `projectOrder`.
 * Its hidden projects and its known empty ones (in `projectOrder` or pinned, with no chat; hidden
 * with no chat) are included and said as such (`hidden`, `chats: 0`), each at the rank the rule gives
 * it, a hidden project with no rank last. A chat's folder is a project unless the chat is a Bot's or a
 * group's, a chat without a project, a fork's own worktree, archived, or a started chat gathered under
 * its starter.
 */

/** What the projector reads of a folder's Git identity (git-identity.ts), when known. */
export type FolderIdentity = { origin: string | null; upstream: string | null; branch: string | null };

const projectOf = (c: Conversation) => c.projectCwd ?? c.cwd;
const created = (c: Conversation) => c.createdAt ?? c.updatedAt;
const collator = new Intl.Collator("it", { sensitivity: "base", numeric: true });
/** A started chat gathered under its starter, not a row of its own (crates/core-client `is_hidden_started`). */
const gathered = (c: Conversation) => !!c.orchestra && !c.orchestra.shown;

/** The owner's chat order (view.rs `compare_chats`). */
function sortChats(chats: Conversation[], view: SidebarState["view"]) {
  const sign = view.direction === "asc" ? 1 : -1;
  return chats.toSorted((a, b) => {
    const order =
      view.sortBy === "title" ? collator.compare(a.title, b.title) : view.sortBy === "created" ? created(a) - created(b) : a.updatedAt - b.updatedAt;
    return sign * order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

/** Fork families' heads, each where its first chat in the list's order stands (view.rs `families`). */
function heads(chats: Conversation[]) {
  const members = new Map<string, Conversation[]>();
  for (const c of chats) {
    const root = c.forkRoot ?? c.id;
    const family = members.get(root);
    if (family) family.push(c);
    else members.set(root, [c]);
  }
  return [...members].map(
    ([root, family]) => family.find((c) => c.id === root) ?? family.toSorted((a, b) => created(a) - created(b) || (a.id < b.id ? -1 : 1))[0]!,
  );
}

const usable = (cwd: string) => cwd.startsWith("/") && cwd.length <= PROJECT_CWD;

/** The projects in the owner's effective order, every one of them (before the block's cut). */
export function orderedProjects(conversations: Iterable<Conversation>, state: SidebarState, identity: (cwd: string) => FolderIdentity | undefined): CatalogProject[] {
  const archived = new Set(state.archived);
  const pins = new Set(state.pinned);
  const all = [...conversations].filter((c) => !c.bot && !c.group && !c.botDeletedAt && !gathered(c) && !archived.has(c.id));
  const counts = new Map<string, number>();
  for (const c of all) {
    const cwd = projectOf(c);
    if (!c.projectless && cwd) counts.set(cwd, (counts.get(cwd) ?? 0) + 1);
  }
  // The folders in the order the sidebar names them (view.rs `Groups`), hidden ones among them.
  const named: string[] = [];
  const seen = new Set<string>();
  const name = (cwd: string | undefined) => {
    if (!cwd || seen.has(cwd)) return;
    seen.add(cwd);
    named.push(cwd);
  };
  // As the sidebar names its folders, from the chats it shows (a hidden project's are not among
  // them: a fork whose original sits there heads its own family, view.rs `families`).
  const hiddenSet = new Set(state.hiddenProjects);
  const shown = all.filter((c) => c.projectless || !hiddenSet.has(projectOf(c)));
  if (state.view.emptyGroups) {
    for (const cwd of state.projectOrder) name(cwd);
    for (const c of shown) if (!c.projectless && !c.forkRoot) name(projectOf(c));
  }
  for (const c of heads(sortChats(shown.filter((c) => !pins.has(c.id)), state.view))) if (!c.projectless) name(projectOf(c));
  // Then what it does not show: the hidden projects' folders, and the known projects with no chat
  // listed (in the order, pinned, or hidden).
  for (const c of all) if (!c.projectless && !c.forkRoot && hiddenSet.has(projectOf(c))) name(projectOf(c));
  for (const cwd of [...state.pinnedProjects, ...state.projectOrder, ...state.hiddenProjects]) name(cwd);
  const placed = new Set(state.projectOrder);
  const rank = new Map<string, number>();
  for (const cwd of [...state.pinnedProjects, ...named.filter((cwd) => !placed.has(cwd) && !state.hiddenProjects.includes(cwd)), ...state.projectOrder])
    if (!rank.has(cwd)) rank.set(cwd, rank.size);
  const pinnedProjects = new Set(state.pinnedProjects);
  const hidden = new Set(state.hiddenProjects);
  return named
    .filter(usable)
    .map((cwd, i) => ({ cwd, i, at: rank.get(cwd) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map(({ cwd }) => {
      const id = identity(cwd);
      return {
        cwd,
        pinned: pinnedProjects.has(cwd),
        hidden: hidden.has(cwd),
        chats: counts.get(cwd) ?? 0,
        origin: id?.origin ?? null,
        upstream: id?.upstream ?? null,
        branch: id?.branch ?? null,
      };
    });
}

/**
 * The block as published: at most `PROJECTS_MAX_ITEMS` whole records taking at most
 * `PROJECTS_MAX_BYTES`, the pinned visible ones first, then the other visible ones, then the hidden
 * ones, each in rank order until a bound is met; those kept stay in the owner's order; `total` says
 * how many there are.
 */
export function projectsBlock(items: CatalogProject[], defaultCwd: string | null, folders: boolean): CatalogProjects {
  const tiers = [items.filter((p) => p.pinned && !p.hidden), items.filter((p) => !p.pinned && !p.hidden), items.filter((p) => p.hidden)];
  const kept = new Set<CatalogProject>();
  let bytes = 2;
  done: for (const tier of tiers)
    for (const p of tier) {
      const size = Buffer.byteLength(JSON.stringify(p)) + 1;
      if (kept.size >= PROJECTS_MAX_ITEMS || bytes + size > PROJECTS_MAX_BYTES) break done;
      kept.add(p);
      bytes += size;
    }
  return {
    items: items.filter((p) => kept.has(p)),
    total: items.length,
    defaultCwd: defaultCwd && usable(defaultCwd) ? defaultCwd : null,
    ...(folders ? { folders: 1 as const } : {}),
  };
}

/**
 * How many of a Computer's chats work and how many wait for the person, before the catalog's cut:
 * archived chats and started chats gathered under their starter apart; a chat that waits (its own
 * approval or question, or an ask of its tree) is counted as waiting only; a chat works while its
 * turn is open or chats it started are at work (the sidebar's «In corso»), a Bot's or a group's
 * never counted as working (as the «Per computer» heading counts).
 */
export function activityOf(conversations: Iterable<Conversation>, state: SidebarState | undefined, approvals: ReadonlySet<string>): CatalogActivity {
  const archived = new Set(state?.archived ?? []);
  const list = [...conversations].filter((c) => !c.botDeletedAt && !archived.has(c.id));
  const startedAtWork = new Set<string>();
  for (const c of list) if (c.orchestra && (c.orchestra.live || c.orchestra.pending || c.orchestra.held)) startedAtWork.add(c.orchestra.parent);
  let working = 0,
    waiting = 0;
  for (const c of list) {
    if (gathered(c)) continue;
    if (isWaiting(c, approvals)) waiting++;
    else if (!c.bot && !c.group && (!!c.runId || c.state === "running" || c.state === "cancelling" || startedAtWork.has(c.id))) working++;
  }
  return { working, waiting };
}
