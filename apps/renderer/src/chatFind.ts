import { createContext } from "react";

/** A virtual timeline exposes the loaded rows while its pane has a query. */
export const SearchingChat = createContext(false);

// An editable user bubble also has role=button. Its text belongs to the conversation.
const SKIP = 'button,[role="button"]:not(.user-message),input,textarea,select,script,style,svg,.icon,[hidden],[inert],[aria-hidden="true"],[contenteditable="true"],[role="toolbar"],.chat-find-pill';
const BLOCK = "div,p,li,pre,br,section,article,blockquote,h1,h2,h3,h4,h5,h6,td,th,tr";
type Hit = Range[];

/** Flatten inline formatting, keeping a word boundary between paragraphs and turns.
 * Offsets stay in the original UTF-16 string, even when case folding changes length.
 * A hit can span several text nodes. Separate ranges never paint an intervening control. */
export function findText(list: Element, query: string): Hit[] {
  if (!query) return [];
  const parts: { node: Text; start: number; end: number }[] = [];
  let text = "", boundary = false;
  function collect(node: Node) {
    if (node instanceof Text) {
      if (!node.length) return;
      if (boundary && text && !/\s$/.test(parts.at(-1)!.node.data) && !/^\s/.test(node.data)) text += " ";
      boundary = false;
      const start = text.length;
      text += node.data;
      parts.push({ node, start, end: text.length });
    } else if (node instanceof Element && !node.matches(SKIP)) {
      const block = node.matches(BLOCK);
      if (block) boundary = true;
      for (let child = node.firstChild; child; child = child.nextSibling) collect(child);
      if (block) boundary = true;
    }
  }
  collect(list);
  const hits: Hit[] = [];
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let i = 0;
  for (const match of text.matchAll(new RegExp(literal, "giu"))) {
    const start = match.index, end = start + match[0].length;
    while (i < parts.length && parts[i].end <= start) i++;
    const hit: Hit = [];
    for (let j = i; j < parts.length && parts[j].start < end; j++) {
      const part = parts[j];
      const range = list.ownerDocument.createRange();
      range.setStart(part.node, Math.max(start - part.start, 0));
      range.setEnd(part.node, Math.min(end, part.end) - part.start);
      hit.push(range);
    }
    if (hit.length) hits.push(hit);
  }
  return hits;
}

export function nextMatch(index: number, count: number, direction: 1 | -1) {
  return count ? (index + direction + count) % count : 0;
}

// CSS has one registry per document. Add and retire only this pane's own ranges.
function paint(name: string, before: Hit[], after: Hit[]) {
  if (!globalThis.CSS?.highlights || typeof Highlight === "undefined") return;
  const layer = CSS.highlights.get(name) ?? new Highlight();
  for (const hit of before) for (const range of hit) layer.delete(range);
  for (const hit of after) for (const range of hit) layer.add(range);
  if (!layer.size) CSS.highlights.delete(name);
  else if (!CSS.highlights.has(name)) {
    if (name === "cadrega-find-active") layer.priority = 1;
    CSS.highlights.set(name, layer);
  }
}

function reveal(scroller: HTMLElement, range: Range) {
  if (!range.getBoundingClientRect || !scroller.scrollTo) return;
  const offset = (range.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / (scroller.currentCSSZoom || 1);
  scroller.scrollTo({
    top: Math.max(0, scroller.scrollTop + offset - Math.max(56, scroller.clientHeight / 3)),
    behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
}

/** One live query. A stream may replace text nodes or prepend an older page.
 * Keep the selected occurrence when possible and don't pull the reader back on each token. */
export function searchTimeline(scroller: HTMLElement, query: string, report: (index: number, count: number) => void, initialIndex = 0) {
  let hits: Hit[] = [], index = initialIndex, frame = 0, timer = 0;
  // A live Range collapses to zero when React replaces a text node's data.
  let anchor: { node: Node; offset: number } | undefined;
  const current = () => hits.length ? [hits[index]] : [];
  function select(previous: Hit[], scroll: boolean) {
    paint("cadrega-find-active", previous, current());
    const selected = hits[index]?.[0];
    anchor = selected && { node: selected.startContainer, offset: selected.startOffset };
    report(index, hits.length);
    if (scroll && selected) reveal(scroller, selected);
  }
  const scan = () => {
    frame = 0;
    const list = scroller.querySelector(".message-list, .bot-messages");
    const previous = current(), saved = anchor;
    const found = list ? findText(list, query) : [];
    paint("cadrega-find-match", hits, found);
    hits = found;
    const kept = saved ? hits.findIndex(([range]) =>
      range.startContainer === saved.node && range.startOffset === saved.offset) : -1;
    if (hits.length) index = kept >= 0 ? kept : Math.min(index, hits.length - 1);
    else if (saved) index = 0;
    select(previous, !saved);
  };
  // Allow the virtualizer to measure the newly exposed rows before the first scroll.
  frame = requestAnimationFrame(scan);
  const observer = new MutationObserver(() => {
    if (!frame && !timer) timer = window.setTimeout(() => {
      timer = 0;
      frame = requestAnimationFrame(scan);
    }, 80);
  });
  observer.observe(scroller, { subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ["hidden", "aria-hidden", "inert"] });
  return {
    move(direction: 1 | -1) {
      if (!hits.length) return;
      const previous = current();
      index = nextMatch(index, hits.length, direction);
      select(previous, true);
    },
    stop() {
      observer.disconnect();
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      paint("cadrega-find-match", hits, []);
      paint("cadrega-find-active", current(), []);
    },
  };
}
