import { useEffect, useState } from "react";

/**
 * Stills of the tabs for their previews (TabPreview.tsx): a browser page as
 * its native view last drew it, a tool drawn in this page (a canvas, a file,
 * a side chat) as it looked the last time it was in front. In memory only,
 * and few: a preview shows the tab, it is not a history of it.
 */
export interface Still {
  image: string;
  at: number;
}
const stills = new Map<string, Still>();
const listeners = new Set<(key: string) => void>();
const LIMIT = 40,
  /** A tab photographed this recently is not photographed again. */
  FRESH = 1000;

export const pageStill = (pageId: string) => `page:${pageId}`;
export const tabStill = (tabId: string) => `tab:${tabId}`;

export function rememberStill(key: string, image: string) {
  stills.delete(key);
  stills.set(key, { image, at: Date.now() });
  if (stills.size > LIMIT) stills.delete(stills.keys().next().value!);
  for (const listener of listeners) listener(key);
}
/** The still kept for `key`, if any (the moveset draws windows and tiles from them). */
export const getStill = (key: string) => stills.get(key) ?? null;
export function forgetStill(key: string) {
  stills.delete(key);
}

/** A still, updated when a newer one arrives; `refresh`, when given, asks for
 * one as the caller starts showing it (a browser page is captured live). */
export function useStill(
  key: string | null,
  refresh?: () => Promise<string | null>,
): Still | null {
  const [still, setStill] = useState(() => (key ? (stills.get(key) ?? null) : null));
  useEffect(() => {
    setStill(key ? (stills.get(key) ?? null) : null);
    if (!key) return;
    const listener = (changed: string) => {
      if (changed === key) setStill(stills.get(key) ?? null);
    };
    listeners.add(listener);
    let stale = false;
    void refresh?.()
      .then((image) => {
        if (!stale && image) rememberStill(key, image);
      })
      .catch(() => {});
    return () => {
      stale = true;
      listeners.delete(listener);
    };
    // A new `refresh` each render is the same request: the key decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return still;
}

const pending = new Set<string>();
/**
 * Photographs what `element` shows now, through the desktop app (the web build
 * has no way to, and its previews keep their summaries). The element must be
 * on screen with nothing over it: the caller picks the moment.
 */
export function captureStill(key: string, element: Element | null) {
  const capture = window.cadregaDesktop?.capture;
  if (!capture || !element || pending.has(key)) return;
  const last = stills.get(key);
  if (last && Date.now() - last.at < FRESH) return;
  const r = element.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return;
  pending.add(key);
  void capture({ x: r.left, y: r.top, width: r.width, height: r.height })
    .then((image) => {
      if (image) rememberStill(key, image);
    })
    .catch(() => {})
    .finally(() => pending.delete(key));
}
