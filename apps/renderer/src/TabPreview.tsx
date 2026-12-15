import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import {
  PreviewContent,
  hasPreview,
  previewKey,
  type PreviewAnchor,
} from "./tabPreviews";
export type { PreviewAnchor } from "./tabPreviews";

/**
 * The card under a hovered tab, as in Codex (docs/workspace.md): it comes 300 ms after the pointer settles on a tab, whole at
 * once, and when the pointer moves to another tab it slides along the strip
 * with a critically damped spring (ω 60 rad/s) instead of closing and reopening,
 * the old content fading into the new one. Over a tab without a preview it
 * slides there and fades; leaving the strip fades it where it is. What each
 * kind of tab shows is tabPreviews.tsx.
 */
const DELAY = 300,
  OMEGA = 60 / 1000,
  WIDTH = 367,
  FADE = 120;

export function TabPreview({
  client,
  hovered,
  frame,
  freeze,
}: {
  client: Client;
  /** The tab under the pointer, null once the pointer left the strip. */
  hovered: PreviewAnchor | null;
  frame: HTMLElement | null;
  freeze?: (pageId: string) => Promise<string | null>;
}) {
  const [shown, setShown] = useState<PreviewAnchor | null>(null);
  const [fading, setFading] = useState(false);
  // The content the card had before sliding to this tab, fading out under the new.
  const [outgoing, setOutgoing] = useState<PreviewAnchor | null>(null);
  const swap = (next: PreviewAnchor) => {
    if (shown && previewKey(shown) !== previewKey(next)) setOutgoing(shown);
    setShown(next);
  };
  const card = useRef<HTMLDivElement>(null);
  // The anchor moves with the pointer even while the card is not there, so a card
  // that appears after a tab without a preview starts from that tab and slides.
  const x = useRef({ from: 0, to: 0, t0: 0, v0: 0, at: 0 }),
    raf = useRef(0),
    timer = useRef<ReturnType<typeof setTimeout>>(undefined),
    visible = shown && !fading;

  const target = (anchor: PreviewAnchor) => {
    const room = frame?.getBoundingClientRect(),
      r = anchor.element.getBoundingClientRect();
    if (!room) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(r.left - room.left + 1, room.width - WIDTH - 8)),
      y: r.bottom - room.top + 2,
    };
  };
  const paint = () => {
    const el = card.current;
    if (!el) return;
    const s = x.current,
      t = performance.now(),
      dt = Math.max(0, t - s.t0),
      A = s.from - s.to,
      value = s.to + (A + (s.v0 + OMEGA * A) * dt) * Math.exp(-OMEGA * dt);
    s.at = value;
    el.style.translate = `${value.toFixed(2)}px ${el.dataset.y}px`;
    if (Math.abs(value - s.to) > 0.3 || dt < 40)
      raf.current = requestAnimationFrame(paint);
    else {
      raf.current = 0;
      el.style.translate = `${s.to}px ${el.dataset.y}px`;
    }
  };
  const moveTo = (anchor: PreviewAnchor, animate: boolean) => {
    const { x: nx, y } = target(anchor),
      s = x.current,
      t = performance.now();
    if (card.current) card.current.dataset.y = String(y);
    if (!animate) {
      x.current = { from: nx, to: nx, t0: t, v0: 0, at: nx };
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      if (card.current) card.current.style.translate = `${nx}px ${y}px`;
      return;
    }
    const dt = Math.max(0, t - s.t0),
      A = s.from - s.to,
      v =
        dt > 0
          ? -OMEGA * (s.v0 + OMEGA * A) * dt * Math.exp(-OMEGA * dt) +
            (s.v0 + OMEGA * A) * Math.exp(-OMEGA * dt)
          : s.v0;
    x.current = { from: s.at, to: nx, t0: t, v0: v, at: s.at };
    if (!raf.current) raf.current = requestAnimationFrame(paint);
  };

  useLayoutEffect(() => {
    clearTimeout(timer.current);
    if (!hovered) {
      // Leaving the strip: the card fades where it stands.
      if (shown) setFading(true);
      return;
    }
    if (shown && !fading) {
      moveTo(hovered, true);
      if (hasPreview(hovered)) swap(hovered);
      else setFading(true);
      return;
    }
    if (shown && fading && hasPreview(hovered)) {
      // Back on a tab with a preview before the fade ended: it comes back, sliding.
      moveTo(hovered, true);
      setFading(false);
      swap(hovered);
      return;
    }
    // Not there yet: the anchor follows the pointer silently, the card waits 300 ms.
    moveTo(hovered, false);
    if (hasPreview(hovered))
      timer.current = setTimeout(() => {
        setFading(false);
        setShown(hovered);
      }, DELAY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hovered]);
  useLayoutEffect(() => {
    if (shown && card.current) {
      const s = x.current;
      card.current.style.translate = `${s.at}px ${card.current.dataset.y ?? target(shown).y}px`;
      if (Math.abs(s.at - s.to) > 0.3 && !raf.current)
        raf.current = requestAnimationFrame(paint);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  useEffect(() => {
    if (!fading) return;
    const t = setTimeout(() => {
      setShown(null);
      setOutgoing(null);
      setFading(false);
    }, FADE);
    return () => clearTimeout(t);
  }, [fading]);
  useEffect(() => {
    if (!outgoing) return;
    const t = setTimeout(() => setOutgoing(null), FADE);
    return () => clearTimeout(t);
  }, [outgoing]);
  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      clearTimeout(timer.current);
    },
    [],
  );

  if (!shown || !frame) return null;
  const layer = (anchor: PreviewAnchor, state: "" | "is-entering" | "is-leaving") => (
    <div key={previewKey(anchor)} className={`tab-preview-layer ${state}`}>
      <PreviewContent client={client} anchor={anchor} freeze={freeze} />
    </div>
  );
  return (
    <div
      ref={card}
      className={`tab-preview ${shown.chat ? "is-chat" : ""} ${visible ? "is-visible" : ""}`}
      role="tooltip"
      data-occludes=""
      aria-hidden="true"
    >
      {outgoing && previewKey(outgoing) !== previewKey(shown) && layer(outgoing, "is-leaving")}
      {layer(shown, outgoing ? "is-entering" : "")}
    </div>
  );
}
