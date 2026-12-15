import { Cell, Client, Replica, sameJson } from "@cadrega/client";
import {
  applySidebarOp,
  mergeSidebarOps,
  SIDEBAR_REFUSAL_WORDS,
  sidebarOpRefusal,
  sidebarStateOf,
  sidebarViewSchema,
  type SidebarOp,
  type SidebarRefusal,
  type SidebarState,
  type SidebarView,
} from "@cadrega/contracts";
import { LaterHeld, SidebarHeld } from "./sidebarView";
import { remoteComputer } from "./settings/workWhere";


/**
 * Pins, project order, collapsed folders, the sidebar's width and whether it is
 * put away: arrangement only. The core holds it for every page (docs/sidebar.md);
 * this is the page's copy, changed with ops of the reducer the core runs too.
 */
export class SidebarStore {
  readonly state = new Cell<SidebarState>(sidebarStateOf({}));
  /** Set once the saved arrangement has arrived (or there is none to wait for). */
  readonly ready = new Cell(false);
  private loaded = false;
  private replica: Replica<SidebarState, SidebarOp>;
  constructor(private client: Client) {
    const clientId = client.transport.clientId;
    this.replica = new Replica<SidebarState, SidebarOp>(this.state.get(), {
      apply: applySidebarOp,
      merge: mergeSidebarOps,
      reuse: (previous, next) => (sameJson(previous, next) ? previous : next),
      clientId,
      send: ({ ops, seq }) =>
        client.request({ method: "sidebar.apply", ops, seq, ...(clientId ? { clientId } : {}) }),
      fetch: async () => {
        const current = await client.request<{ sidebar: SidebarState; revision: number } | null>({
          method: "sidebar.get",
        });
        // Whatever the core's build: an older Computer's document has no saves (`sidebarStateOf`).
        return current && { doc: sidebarStateOf(current.sidebar), revision: current.revision };
      },
      onChange: (doc) => this.state.set(doc),
      // A refused op is said in the core's own words (a pin past 500, a save the core refuses).
      onError: (error) => client.error.set(String(error).replace(/^Error: /, "")),
    });
    client.pushes.add((push) => {
      if (push.type === "sidebar") {
        this.replica.receive(sidebarStateOf(push.sidebar), push.revision, push.clientId);
        this.ready.set(true);
      }
      // A connection made again, perhaps to a core started again: read afresh.
      else if (push.type === "reset") void this.replica.load().catch(() => {});
    });
  }
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      await this.replica.load();
      this.ready.set(true);
    } catch (error) {
      this.loaded = false;
      this.client.error.set(String(error));
    }
  }
  /** Applies a change here at once and sends it. A change that changes nothing is not one. */
  /**
   * Applies a change here at once and sends it. One the arrangement refuses (a pin or a save of an
   * archived chat, past the limits) is said in the core's own words and not sent: the reducer, here
   * as in the core, would make it no change, and nothing else would say why. `say: false` for a form
   * that says it beside its fields. Answers the refusal.
   */
  private dispatch(op: SidebarOp, say = true): SidebarRefusal | undefined {
    const refused = sidebarOpRefusal(this.state.get(), op);
    if (refused) {
      if (say) this.client.error.set(SIDEBAR_REFUSAL_WORDS[refused]);
      return refused;
    }
    if (this.replica.apply(op)) this.state.set(this.replica.doc);
    return undefined;
  }
  togglePin(id: string) {
    this.dispatch({ type: "chat.pin", id, pinned: !this.state.get().pinned.includes(id) });
  }
  /** «Per dopo» / «Togli da Per dopo»: saved now, or out with its reminder and its note. */
  setLater(id: string, later: boolean) {
    return this.dispatch({ type: "chat.later", id, later, at: Date.now() });
  }
  /** «Ricordamelo»: the reminder at `until` (saving the chat if it is not); null takes the time away. */
  remind(id: string, until: number | null, say = true) {
    return this.dispatch({ type: "chat.remind", id, until, at: Date.now() }, say);
  }
  /** «Nota…»: a saved chat's one line; empty takes it away. */
  setLaterNote(id: string, note: string) {
    this.dispatch({ type: "chat.later.note", id, note });
  }
  /** A reminder that has come, taken («Apri», «Fatto»): the chat leaves «Per dopo». */
  takeLater(id: string) {
    this.dispatch({ type: "chat.later.take", id, at: Date.now() });
  }
  /** "Archivia": out of the sidebar and of the pins; the search still finds it. */
  toggleArchived(id: string) {
    this.dispatch({ type: "chat.archive", id, archived: !this.state.get().archived.includes(id) });
  }
  /** "Archivia" on what a row stands for: each chat archived, one op each (the shell's own). */
  archive(ids: readonly string[]) {
    for (const id of ids) this.dispatch({ type: "chat.archive", id, archived: true });
  }
  /** A fork family's forks under its original, or folded into it (`root`: its first chat). */
  toggleFamily(root: string) {
    this.dispatch({ type: "family.open", id: root, open: !this.state.get().openFamilies.includes(root) });
  }
  toggleCollapsed(cwd: string) {
    this.dispatch({ type: "folder.collapse", cwd, collapsed: !this.state.get().collapsed.includes(cwd) });
  }
  setCollapsed(collapsed: string[]) {
    this.dispatch({ type: "collapsed.set", collapsed });
  }
  setProjectOrder(projectOrder: string[]) {
    this.dispatch({ type: "projects.order", order: projectOrder });
  }
  setView(patch: Partial<SidebarView>) {
    // A window on another Computer never changes that Computer's «Per dopo» (version 1 is this
    // Computer's chats): a grouping chosen there keeps the third view's flag as it is.
    const keep = remoteComputer() && patch.groupBy !== undefined && patch.later === undefined ? { later: !!this.state.get().view.later } : {};
    this.dispatch({ type: "view.set", view: { ...patch, ...keep } });
  }
  resetView() {
    // A window on another Computer never changes that Computer's «Per dopo»: the defaults as a
    // `view.set` that keeps its flag, and every group open, as `view.reset` does but for the flag.
    if (remoteComputer()) {
      const { later: _later, ...starts } = sidebarViewSchema.parse({});
      this.dispatch({ type: "view.set", view: { ...starts, byComputer: false, later: !!this.state.get().view.later } });
      this.dispatch({ type: "collapsed.set", collapsedGroups: [] });
      return;
    }
    this.dispatch({ type: "view.reset" });
  }
  toggleGroup(id: string) {
    this.dispatch({ type: "group.collapse", id, collapsed: !this.state.get().collapsedGroups.includes(id) });
  }
  setCollapsedGroups(collapsedGroups: string[]) {
    this.dispatch({ type: "collapsed.set", collapsedGroups });
  }
  collapseGroups(collapsed: string[], collapsedGroups: string[]) {
    this.dispatch({ type: "collapsed.set", collapsed, collapsedGroups });
  }
  expandGroups() {
    this.dispatch({ type: "groups.expand" });
  }
  /** Where the Bots live: the left rail or the sidebar's own section. */
  setBots(bots: SidebarState["bots"]) {
    this.dispatch({ type: "bots.set", bots });
  }
  /** "Fissa progetto": the folder heads the list until it is unpinned. */
  togglePinProject(cwd: string) {
    this.dispatch({ type: "project.pin", cwd, pinned: !this.state.get().pinnedProjects.includes(cwd) });
  }
  /** "Rimuovi progetto": the folder leaves the sidebar with its chats, which the
   *  search still finds. Adding the folder again, or a new chat in it, brings it back. */
  hideProject(cwd: string) {
    this.dispatch({ type: "project.hide", cwd, hidden: true });
  }
  showProject(cwd: string) {
    this.dispatch({ type: "project.hide", cwd, hidden: false });
  }
  /** The width the sidebar was dragged to, kept once the pointer lets go. */
  setWidth(width: number) {
    this.dispatch({ type: "width.set", width });
  }
  /** The sidebar put away (⌘B) or shown again. */
  setHidden(hidden: boolean) {
    this.dispatch({ type: "hidden.set", hidden });
  }
}
const helds = new WeakMap<Client, SidebarHeld>();
/**
 * The chats held among Completate for a client's window (`SidebarHeld`): one machine, stepped by
 * the sidebar and read by the moveset's order, so both see the same chats held.
 */
export function sidebarHeld(client: Client) {
  let held = helds.get(client);
  if (!held) helds.set(client, (held = new SidebarHeld()));
  return held;
}
/**
 * The view a window shows: one on another Computer shows the grouping kept under «Per dopo», never
 * the third view (version 1 is this Computer's chats). The sidebar and its «Organizza chat» read it.
 */
export const shownView = (view: SidebarView): SidebarView => (remoteComputer() && view.later ? { ...view, later: false } : view);
const laterHelds = new WeakMap<Client, LaterHeld>();
/**
 * The chats «Per dopo» keeps while the person is on them, for a client's window (`LaterHeld`):
 * one machine, stepped by the sidebar, so a chat taken up in front keeps its row until it is left.
 */
export function laterHeld(client: Client) {
  let held = laterHelds.get(client);
  if (!held) laterHelds.set(client, (held = new LaterHeld()));
  return held;
}
const stores = new WeakMap<Client, SidebarStore>();
export function sidebarStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new SidebarStore(client)));
  return store;
}
