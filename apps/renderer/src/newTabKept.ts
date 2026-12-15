/**
 * A browser new tab's own view (the site «Più viste» has open, how far its column was scrolled),
 * kept by its WORKSPACE tab's id (a new tab has no browser tab yet; BrowserView.tsx `keepKey`,
 * given by WorkspacePanel.tsx): the native shell may close a tab's page long out of sight and open a fresh
 * one (docs/shell.md, «Pages at rest»; surface-policy.json `closableTabKinds`), which must show it
 * as it was left. In localStorage, which every page of the app shares (a fresh window's
 * sessionStorage is empty); the most recent few tabs only.
 */
export interface KeptNewTab {
  host: string | null;
  top: number;
}

const PREFIX = "cadrega.newtab.";
const INDEX = "cadrega.newtab.kept";
/** The tabs whose view is kept: the most recently written. */
export const KEPT_NEW_TABS = 50;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const storage = (): Store | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

export function readKept(tabId: string | undefined, store: Store | undefined = storage()): KeptNewTab | null {
  if (!tabId || !store) return null;
  try {
    const raw = JSON.parse(store.getItem(PREFIX + tabId) ?? "null") as Partial<KeptNewTab> | null;
    if (!raw || typeof raw !== "object") return null;
    return { host: typeof raw.host === "string" ? raw.host : null, top: typeof raw.top === "number" && raw.top > 0 ? raw.top : 0 };
  } catch {
    return null;
  }
}

export function writeKept(tabId: string | undefined, kept: KeptNewTab, store: Store | undefined = storage()) {
  if (!tabId || !store) return;
  try {
    store.setItem(PREFIX + tabId, JSON.stringify({ host: kept.host, top: Math.max(0, Math.round(kept.top)) }));
    let index: string[] = [];
    try {
      const raw = JSON.parse(store.getItem(INDEX) ?? "[]");
      if (Array.isArray(raw)) index = raw.filter((x): x is string => typeof x === "string");
    } catch {}
    index = [...index.filter((id) => id !== tabId), tabId];
    while (index.length > KEPT_NEW_TABS) store.removeItem(PREFIX + index.shift()!);
    store.setItem(INDEX, JSON.stringify(index));
  } catch {
    // A full or refused storage keeps nothing: the tab comes back at its top.
  }
}
