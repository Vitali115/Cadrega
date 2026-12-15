/**
 * A tool tab's own view (its filter, its search, how far its list was scrolled), kept by tab: the
 * native shell may close a tab's page long out of sight and open a fresh one (docs/shell.md, «What a
 * page nobody sees keeps»; surface-policy.json `closableTabKinds`), which must show it exactly as it
 * was left. In localStorage, which every page of the app shares (a fresh window's sessionStorage is
 * empty); the most recently written views only.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

const PREFIX = "cadrega.view.";
const INDEX = "cadrega.view.kept";
/** The views kept: the most recently written. */
export const KEPT_VIEWS = 100;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const storage = (): Store | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

export function readView(key: string | undefined, store: Store | undefined = storage()): Record<string, unknown> | null {
  if (!key || !store) return null;
  try {
    const value = JSON.parse(store.getItem(PREFIX + key) ?? "null");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Merges `part` into the view kept under `key`. */
export function writeView(key: string | undefined, part: Record<string, unknown>, store: Store | undefined = storage()) {
  if (!key || !store) return;
  try {
    store.setItem(PREFIX + key, JSON.stringify({ ...readView(key, store), ...part }));
    let index: string[] = [];
    try {
      const raw = JSON.parse(store.getItem(INDEX) ?? "[]");
      if (Array.isArray(raw)) index = raw.filter((x): x is string => typeof x === "string");
    } catch {}
    index = [...index.filter((k) => k !== key), key];
    while (index.length > KEPT_VIEWS) store.removeItem(PREFIX + index.shift()!);
    store.setItem(INDEX, JSON.stringify(index));
  } catch {
    // A full or refused storage keeps nothing: the tab comes back as a new one would.
  }
}

/** Explicit navigation to a tab can replace a view even while its native page is parked.
 * Keep the visit with the destination so a newly mounted page also reads it on first render. */
export function visitView(key: string, part: Record<string, unknown>) {
  writeView(key, { ...part, visit: crypto.randomUUID() });
  // Other pages get a storage event. The web build may host both tabs on the same page.
  window.dispatchEvent(new Event(PREFIX + key));
}

export function useViewVisit(key: string) {
  const subscribe = useCallback((notify: () => void) => {
    const name = PREFIX + key;
    const changed = (event: StorageEvent) => {
      if (event.key === name) notify();
    };
    window.addEventListener("storage", changed);
    window.addEventListener(name, notify);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener(name, notify);
    };
  }, [key]);
  const visit = () => {
    const id = readView(key)?.visit;
    return typeof id === "string" ? id : undefined;
  };
  return useSyncExternalStore(subscribe, visit, () => undefined);
}

/**
 * A field of the tab's view: read back at mount (when `valid` takes it), written as it changes.
 * With no key it is plain state. Every such field (a search, a scope, a filter, kinds) decides what
 * the list holds: changed, the place kept in the list before goes with it (`top`), so a page opened
 * again never puts another search's place on this one.
 */
export function useKeptState<T>(key: string | undefined, field: string, initial: T, valid: (value: unknown) => value is T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const kept = readView(key)?.[field];
    return kept !== undefined && valid(kept) ? kept : initial;
  });
  const set = useCallback(
    (next: T) => {
      setValue(next);
      const before = readView(key)?.[field];
      writeView(key, JSON.stringify(before) === JSON.stringify(next) ? { [field]: next } : { [field]: next, top: 0 });
    },
    [key, field],
  );
  return [value, set];
}

/**
 * The scroller's place: written as it scrolls (a moment after), put back once what it lists is there
 * to scroll that far (`ready`, and tall enough, or `complete`: no more pages to come). Until then the
 * list is scrolled as far toward it as it goes, so that a list that loads its pages as its end comes
 * into sight (Widgets) loads them, page after page, up to the place. The place dropped meanwhile (a
 * new search, `useKeptState`) is not put back; the person scrolling meanwhile takes over. Returns its
 * scroll handler.
 */
export function useKeptScroll(key: string | undefined, scroller: RefObject<HTMLElement | null>, ready: boolean, complete = true) {
  const pending = useRef<number>((readView(key)?.top as number) > 0 ? (readView(key)!.top as number) : -1);
  /** Where this hook last put the list while going toward the place (-1: nowhere yet). */
  const applied = useRef(-1);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !ready || pending.current < 0) return;
    // The place kept is not this one any more (another search): nothing to put back.
    if (readView(key)?.top !== pending.current) {
      pending.current = -1;
      return;
    }
    const reach = el.scrollHeight - el.clientHeight;
    if (!complete && reach < pending.current) {
      // Toward it: the list's end in sight asks for its next page.
      el.scrollTop = reach;
      applied.current = el.scrollTop;
      return;
    }
    el.scrollTop = pending.current;
    pending.current = -1;
  });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return useCallback(() => {
    const el = scroller.current;
    if (pending.current >= 0) {
      // Our own move toward the place says nothing; the person's own scroll ends the going toward it.
      if (!el || applied.current < 0 || Math.abs(el.scrollTop - applied.current) <= 2) return;
      pending.current = -1;
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => writeView(key, { top: Math.round(scroller.current?.scrollTop ?? 0) }), 120);
  }, [key, scroller]);
}
