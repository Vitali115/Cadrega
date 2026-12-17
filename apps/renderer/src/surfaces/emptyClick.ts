/**
 * A click on nothing in a page of the shell: the shell opens the Panoramica, as a click on the
 * desktop shows what is under the windows (the owner's recording 2026-11-08 15.00.33,
 * docs/moveset.md). Nothing means plainly nobody's: a background, not a control, not text, not
 * a picture, not a scrollbar; pressed alone and let go where it was, soon, with nothing
 * selected and no menu or dialog of the page open (the press closing one is not a click on
 * nothing). Held, dragged, doubled or with a key down, it is something else.
 */

/** Let go within this many pixels of the press, and sooner than this. */
export const SLOP = 4;
export const HOLD_MS = 350;

/** What a press on it is the page's own: controls, fields, media, menus, and whatever says so. */
const OWN = [
  "a[href]",
  "button",
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  "video",
  "audio",
  "canvas",
  "iframe",
  "img",
  "svg",
  "[contenteditable]:not([contenteditable=false])",
  "[draggable=true]",
  "[role=button]",
  "[role=menuitem]",
  "[role=tab]",
  "[role=option]",
  "[role=slider]",
  "[role=dialog]",
  "[role=menu]",
  "[tabindex]:not([tabindex='-1'])",
  "[data-tip]",
  "[data-cx-menu]",
  "[data-not-empty]",
].join(",");

/** A layer of the page that a press beside closes. */
const LAYERS = "[data-cx-menu], [role=dialog], [role=menu], .popover, .stash-panel";

/** Whether text is drawn under the point: its glyphs, not the box round it. */
function textAt(x: number, y: number, doc: Document): boolean {
  const range = doc.caretRangeFromPoint?.(x, y);
  const node = range?.startContainer;
  if (!node || node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) return false;
  const around = doc.createRange();
  around.selectNodeContents(node);
  return Array.from(around.getClientRects()).some((r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2);
}

/** Whether `el` (or any ancestor across shadow DOM boundaries) matches `OWN`. */
function insideOwn(el: Element | null): boolean {
  let cur: Element | null = el;
  while (cur) {
    if (typeof cur.closest === "function" && cur.closest(OWN)) return true;
    const root = typeof cur.getRootNode === "function" ? cur.getRootNode() : null;
    cur = root && "host" in root ? ((root as ShadowRoot).host as Element | null) : null;
  }
  return false;
}

/** Whether a press at a point of `target` falls on nothing. */
export function blank(target: Element | null, x: number, y: number, doc: Document = document): boolean {
  if (!target || insideOwn(target)) return false;
  // On a scrollbar: past the box's content, inside its border.
  if (target instanceof HTMLElement) {
    const r = target.getBoundingClientRect();
    if (target.scrollHeight > target.clientHeight && x > r.left + target.clientLeft + target.clientWidth) return false;
    if (target.scrollWidth > target.clientWidth && y > r.top + target.clientTop + target.clientHeight) return false;
  }
  return !textAt(x, y, doc);
}

/** Listens on `doc` and calls `click` for each click on nothing. Returns what stops it. */
export function watchEmptyClicks(click: () => void, doc: Document = document, isBlank: typeof blank = blank): () => void {
  let press: { x: number; y: number; at: number } | null = null;
  const down = (e: PointerEvent) => {
    press = null;
    if (e.button !== 0 || !e.isPrimary || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (doc.querySelector(LAYERS)) return;
    const selection = doc.getSelection();
    if (selection && !selection.isCollapsed) return;
    const rawTarget = e.target as Element | null;
    const deepTarget = (typeof e.composedPath === "function" ? e.composedPath()[0] : rawTarget) as Element | null;
    if (deepTarget && deepTarget !== rawTarget && !isBlank(deepTarget, e.clientX, e.clientY, doc)) return;
    if (!isBlank(rawTarget, e.clientX, e.clientY, doc)) return;
    press = { x: e.clientX, y: e.clientY, at: e.timeStamp };
  };
  const move = (e: PointerEvent) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) press = null;
  };
  const up = (e: PointerEvent) => {
    const p = press;
    press = null;
    if (!p || e.button !== 0 || e.detail > 1) return;
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP || e.timeStamp - p.at >= HOLD_MS) return;
    const selection = doc.getSelection();
    if (selection && !selection.isCollapsed) return;
    click();
  };
  const cancel = () => (press = null);
  doc.addEventListener("pointerdown", down, true);
  doc.addEventListener("pointermove", move, true);
  doc.addEventListener("pointerup", up, true);
  doc.addEventListener("pointercancel", cancel, true);
  return () => {
    doc.removeEventListener("pointerdown", down, true);
    doc.removeEventListener("pointermove", move, true);
    doc.removeEventListener("pointerup", up, true);
    doc.removeEventListener("pointercancel", cancel, true);
  };
}
