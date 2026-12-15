import type { WebContents } from "electron";

/**
 * Chromium's DevTools protocol on a page, shared. Electron gives each contents one
 * debugger and a second attach throws, yet two need it on a browser tab at once: an
 * agent driving the page (browser-page.ts), and the shell's focus and input methods on
 * the tab it shows (shell-host.ts). Each holds it; it detaches when the last lets go.
 */
const holders = new WeakMap<WebContents, Set<object>>();

export function holdDevTools(contents: WebContents, holder: object) {
  let held = holders.get(contents);
  if (!held) holders.set(contents, (held = new Set()));
  if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
  held.add(holder);
}

/** Lets go; true while someone else still holds the protocol on this page. */
export function releaseDevTools(contents: WebContents, holder: object) {
  const held = holders.get(contents);
  held?.delete(holder);
  if (held?.size) return true;
  if (!contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
  return false;
}
