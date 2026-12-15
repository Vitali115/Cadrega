import { Cell, type Client } from "@cadrega/client";
import { APP_OF_TAB, type AppEntry, type AppPush, type AppViewCard } from "@cadrega/contracts";
import { workspaceStore } from "../workspaceState";

/**
 * The apps that are off, for the places that hide themselves: the tool cards, the Activity
 * panel, Immagini. A plain set read at every render, so a place need not know the store.
 */
export const appsOff = new Cell<ReadonlySet<string>>(new Set());
/** What a connected service can open as a tab or a page, for Nuova scheda. */
export const appViewCards = new Cell<AppViewCard[]>([]);
/** The panel tools of the apps that are off and take their tab with them. */
export function offTools(off: ReadonlySet<string>) {
  return new Set(Object.entries(APP_OF_TAB).filter(([, app]) => off.has(app)).map(([tool]) => tool));
}

/** Where an install or an update stands, as the core says it in `apps` pushes. */
export type AppProgress = { phase?: AppPush["phase"]; progress?: number; at?: number };
/** A mark no push renewed in this long is taken as settled at the next refresh. */
const STALE_PROGRESS_MS = 60_000;

/** The apps as a window holds them, kept current by `apps` pushes. */
class AppsStore {
  readonly apps = new Cell<AppEntry[] | null>(null);
  /** Installs and updates under way, by app id: the Store's rings read them. */
  readonly progress = new Cell<ReadonlyMap<string, AppProgress>>(new Map());
  private serial = 0;
  constructor(private client: Client) {
    client.pushes.add((push) => {
      // «ready» and «error» end it; a push for the app with no phase says its change landed (a version arrived, it was removed).
      if (push.type === "apps" && push.id && !push.open) this.mark(push.id, push.phase && push.phase !== "ready" && push.phase !== "error" ? { phase: push.phase, ...(push.progress !== undefined ? { progress: push.progress } : {}) } : undefined);
      if (push.type === "apps" || push.type === "wallet" || push.type === "reset") void this.refresh().catch(() => {});
      if (push.type === "apps" && push.open) workspaceStore(client).showApp(push.open.target, push.open.title, { conversationId: push.open.conversationId });
    });
  }
  async refresh() {
    const serial = ++this.serial;
    const apps = await this.client.request<AppEntry[]>({ method: "apps.list" });
    if (serial !== this.serial) return apps;
    this.apps.set(apps);
    // What a refresh finds settled is no longer under way: a mark nothing has renewed for a while is dropped.
    const under = this.progress.get();
    if (under.size) {
      const now = Date.now();
      const next = new Map([...under].filter(([, state]) => now - (state.at ?? now) < STALE_PROGRESS_MS));
      if (next.size !== under.size) this.progress.set(next);
    }
    appsOff.set(new Set(apps.filter((app) => !app.enabled).map((app) => app.id)));
    void this.client.request<AppViewCard[]>({ method: "apps.views" }).then((cards) => appViewCards.set(cards), () => {});
    return apps;
  }
  /** One app's progress, or none (`undefined` clears it). */
  mark(id: string, state: AppProgress | undefined) {
    const next = new Map(this.progress.get());
    if (state) next.set(id, { ...state, at: Date.now() });
    else if (!next.delete(id)) return;
    this.progress.set(next);
  }
  async setEnabled(id: string, enabled: boolean) {
    await this.client.request({ method: "apps.setEnabled", id, enabled });
    await this.refresh();
  }
}
const stores = new WeakMap<Client, AppsStore>();
export function appsStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new AppsStore(client)));
  return store;
}
