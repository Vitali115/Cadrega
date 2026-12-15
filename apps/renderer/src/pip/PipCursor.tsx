import { useEffect, useLayoutEffect, useRef } from "react";
import { CURSOR_TIP, cursorGlyphScale, cursorMotion, cursorOnCard } from "../../../../packages/browser/src/cursor-motion";
import { pipBridge } from "./bridge";
import type { PipCard, PipCursorEvent } from "./deck";

/**
 * The agent's pointer, as the desktop says it (apps/desktop/browser-host.ts `CursorEvent`): the
 * last one of each page, and who listens to which. One feed for the window (the deck over the
 * chat, or the pill's), started by the first card that draws a pointer.
 */
const last = new Map<string, PipCursorEvent>();
const listeners = new Map<string, Set<(event: PipCursorEvent) => void>>();
let fed = false;
function deliver(event: PipCursorEvent) {
  if (event.kind === "hide") last.delete(event.tabId);
  else last.set(event.tabId, event);
  for (const listener of listeners.get(event.tabId) ?? []) listener(event);
}
function feed() {
  const bridge = pipBridge();
  if (fed || !bridge) return;
  fed = true;
  const heard = new Set<string>();
  bridge.on("cursor", (value) => {
    const event = value as PipCursorEvent;
    heard.add(event.tabId);
    deliver(event);
  });
  // What was shown before this window listened, unless it has heard newer since.
  void bridge.ready().then((state) => {
    for (const event of state?.cursors ?? []) if (!heard.has(event.tabId)) deliver({ ...event, kind: "move", animate: false, flight: false });
  });
}
function listen(tabId: string, listener: (event: PipCursorEvent) => void) {
  const set = listeners.get(tabId) ?? new Set();
  listeners.set(tabId, set);
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(tabId);
  };
}

/**
 * The agent's pointer on a card of the deck (docs/browser.md, «Picture-in-Picture delle pagine
 * dell'agente»): drawn live by the deck over the card's picture, from the pointer's points on the
 * page, with the motion of the pointer over the page (packages/browser/src/cursor-motion.ts), at
 * the display's rate, while the picture under it comes one to four times a second. The pictures
 * never hold it: they are of the page's own surface. Its tip maps through the part of the view the
 * picture holds (`frame`: the page's viewport × its zoom × a fixed viewport's shrink) onto the
 * card as drawn; the glyph stays legible on a small card (`cursorGlyphScale`).
 */
export function PipCursor({ card, w, h }: { card: PipCard; w: number; h: number }) {
  const element = useRef<HTMLDivElement | null>(null);
  const geometry = useRef({ card, w, h });
  geometry.current = { card, w, h };
  const draw = useRef<() => void>(() => {});
  useEffect(() => {
    feed();
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const motion = cursorMotion({ reduce });
    let view = { width: 1, height: 1 },
      frame = 0,
      before = performance.now();
    const render = () => {
      const node = element.current;
      if (!node) return;
      const pose = motion.pose();
      const g = geometry.current;
      const on = cursorOnCard(pose, g.card.frame ?? view, { w: g.w, h: g.h });
      const glyph = cursorGlyphScale(on.k);
      node.style.opacity = (on.inside ? pose.opacity : 0).toFixed(3);
      node.style.filter = pose.blur > 0 ? `blur(${(pose.blur * glyph).toFixed(2)}px)` : "none";
      node.style.transform = `translate3d(${(on.x - CURSOR_TIP).toFixed(2)}px, ${(on.y - CURSOR_TIP).toFixed(2)}px, 0) rotate(${pose.rotate.toFixed(2)}deg) scale(${(pose.scaleX * glyph).toFixed(3)}, ${(pose.scaleY * glyph).toFixed(3)})`;
    };
    draw.current = render;
    const tick = (now: number) => {
      const busy = motion.advance(Math.min(0.25, (now - before) / 1000));
      before = now;
      render();
      frame = busy ? requestAnimationFrame(tick) : 0;
    };
    const kick = () => {
      if (frame) return;
      before = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const hear = (event: PipCursorEvent) => {
      view = event.frame;
      motion.size(event.frame.width, event.frame.height);
      if (event.kind === "hide") motion.hide(event.animate);
      else if (event.kind === "appear") motion.appear(event.x, event.y);
      // Flown only where it is seen: a deck window out of sight gets no frames, and the pointer
      // would wait at its last point for them; there it goes straight to the new one.
      else motion.move(event.x, event.y, !!(event.flight || event.animate) && document.visibilityState === "visible");
      render();
      kick();
    };
    const now = last.get(card.id);
    if (now) hear({ ...now, kind: "move", animate: false, flight: false });
    const off = listen(card.id, hear);
    return () => {
      off();
      cancelAnimationFrame(frame);
      draw.current = () => {};
    };
  }, [card.id]);
  // The card resized, or a new picture with another frame: the pointer where it is, on the card as it is now.
  useLayoutEffect(() => draw.current(), [w, h, card.frame?.width, card.frame?.height]);
  return (
    <div className="pip-cursor" ref={element} aria-hidden="true">
      <svg width="28" height="28" viewBox="0 0 28 28">
        <path
          d="M5.1 3.3c-1-.4-2 .6-1.6 1.6l6.2 17.5c.4 1.1 1.9 1.1 2.3 0l2.4-6.3 6.3-2.4c1.1-.4 1.1-1.9 0-2.3L5.1 3.3Z"
          fill="#000"
          stroke="#fff"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}
