import { Cell, type Client } from "@cadrega/client";
import type { SpazioBlockInput, SpazioOp, SpazioPage, SpazioPageSummary } from "@cadrega/contracts";
import { intlLocale, t } from "../i18n";

export type PagesLayout = "list" | "grid";
const LAYOUT_KEY = "cadrega.spazio.layout";

/**
 * The pages of Spazio as the renderer holds them (docs/spazio.md): the lists,
 * kept current by `spazio` pushes, and each page opened, fetched once and kept
 * current too. Pages show in Pagina tabs beside a chat.
 */
export class SpazioStore {
  readonly pages = new Cell<SpazioPageSummary[]>([]);
  readonly trashed = new Cell<SpazioPageSummary[]>([]);
  /** The pages' list: cards (Griglia) or rows (Elenco). */
  readonly layout = new Cell<PagesLayout>(localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid");
  /** «Mostra gli autori»: who wrote each block. */
  readonly showAuthors = new Cell<boolean>(false);
  /** Each page fetched, kept current: undefined while it loads, null once gone. */
  private docs = new Map<string, Cell<SpazioPage | null | undefined>>();
  /** The pages whose last read failed (`spazio.get` refused or unanswered): not loading any more. */
  readonly unreadable = new Cell<ReadonlySet<string>>(new Set());
  private listing?: ReturnType<typeof setTimeout>;
  constructor(private client: Client) {
    client.pushes.add((push) => {
      if (push.type === "reset") {
        void this.loadPages();
        for (const id of this.docs.keys()) void this.refetch(id);
        return;
      }
      // page_open is the workspace's: a Pagina tab of the agent's chat (WorkspacePanel).
      if (push.type !== "spazio" || push.kind === "open") return;
      clearTimeout(this.listing);
      this.listing = setTimeout(() => void this.loadPages(), 120);
      // A page on screen catches up with any newer revision: an agent's, or one
      // written in another window. Its own edits come back already applied.
      const shown = this.docs.get(push.pageId);
      if (shown && (shown.get()?.revision ?? 0) < push.revision) void this.refetch(push.pageId);
    });
  }
  async loadPages() {
    const lists = await Promise.all([
      this.client.request<SpazioPageSummary[]>({ method: "spazio.list", trash: false }),
      this.client.request<SpazioPageSummary[]>({ method: "spazio.list", trash: true }),
    ]).catch(() => null);
    if (!lists) return;
    this.pages.set(lists[0]);
    this.trashed.set(lists[1]);
  }
  /** One page, fetched once and kept current. */
  doc(id: string) {
    let cell = this.docs.get(id);
    if (!cell) {
      this.docs.set(id, (cell = new Cell<SpazioPage | null | undefined>(undefined)));
      void this.refetch(id);
    }
    return cell;
  }
  async refetch(id: string) {
    const page = await this.client.request<SpazioPage | null>({ method: "spazio.get", id }).catch(() => undefined);
    this.readable(id, page !== undefined);
    if (page !== undefined) this.accept(id, page);
  }
  private readable(id: string, ok: boolean) {
    const now = this.unreadable.get();
    if (now.has(id) !== ok) return;
    const next = new Set(now);
    if (ok) next.delete(id);
    else next.add(id);
    this.unreadable.set(next);
  }
  /** A page's copy only moves forward: a late answer never undoes a newer edit. */
  private accept(id: string, page: SpazioPage | null) {
    const cell = this.docs.get(id);
    if (!cell) return;
    const current = cell.get();
    if (!page || !current || page.revision >= current.revision) cell.set(page);
  }
  title(id: string) {
    return this.pages.get().find((p) => p.id === id)?.title || this.docs.get(id)?.get()?.title || "";
  }

  /** A new page; beside a chat it belongs to that chat and its project. */
  async create(input: { title?: string; blocks?: SpazioBlockInput[]; parentId?: string; conversationId?: string; project?: string } = {}) {
    const page = await this.client.request<SpazioPage>({
      method: "spazio.create",
      title: input.title ?? "",
      blocks: input.blocks ?? [],
      ...(input.parentId ? { parentId: input.parentId } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.project ? { project: input.project } : {}),
    });
    this.docs.get(page.id)?.set(page) ?? this.docs.set(page.id, new Cell<SpazioPage | null | undefined>(page));
    void this.loadPages();
    return page;
  }
  async edit(id: string, ops: SpazioOp[]) {
    const page = await this.client.request<SpazioPage>({ method: "spazio.edit", id, ops });
    this.accept(id, page);
    return page;
  }
  pin(id: string, pinned: boolean) {
    return this.client.request({ method: "spazio.pin", id, pinned });
  }
  trash(id: string) {
    return this.client.request({ method: "spazio.trash", id });
  }
  restore(id: string) {
    return this.client.request({ method: "spazio.restore", id });
  }
  remove(id: string) {
    return this.client.request({ method: "spazio.delete", id });
  }

  setLayout(layout: PagesLayout) {
    localStorage.setItem(LAYOUT_KEY, layout);
    this.layout.set(layout);
  }
}

/** «Ultima attività» as Space writes it: 5 min, 20 h, 2 g, then the date. */
export function activityLabel(at: number, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return t("spazio.activity.now");
  if (minutes < 60) return t("spazio.activity.minutes", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("spazio.activity.hours", { count: hours });
  const days = Math.round(hours / 24);
  if (days < 30) return t("spazio.activity.days", { count: days });
  return new Date(at).toLocaleDateString(intlLocale(), { day: "numeric", month: "short" });
}

const stores = new WeakMap<Client, SpazioStore>();
export function spazioStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new SpazioStore(client)));
  return store;
}
