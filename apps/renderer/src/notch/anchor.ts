import { useLayoutEffect, useRef, useState } from "react";

/** NotificationAnchor in the shell. Coordinates are in the same viewport as the portal. */
export function columnAnchor(
  viewport: number,
  column?: { left: number; width: number; top: number },
) {
  const width = Math.min(viewport, column?.width ?? viewport);
  return {
    left: column?.left ?? 0,
    width,
    top: Math.max(56, column?.top ?? 0),
    card: Math.min(340, Math.max(1, width - 24)),
  };
}

export function useColumnAnchor(web: boolean, fallback: boolean) {
  const last = useRef<Element | null>(null);
  const [side, setSide] = useState(false);
  const [anchor, setAnchor] = useState(() => columnAnchor(window.innerWidth));
  useLayoutEffect(() => {
    const selector =
      ".agent-area:not(.is-covered) .only-pane, .agent-area.is-chat-tab .only-pane, .side-chat";
    let observed: Element | null = null;
    const measure = () => {
      const visible = (el: Element | null) =>
        el?.isConnected &&
        el.matches(selector) &&
        el.getBoundingClientRect().width > 0;
      const column =
        web && !fallback
          ? visible(last.current)
            ? last.current
            : [...document.querySelectorAll(selector)].find((el) => visible(el))
          : null;
      if (column !== observed) {
        if (observed) resize.unobserve(observed);
        if (column) resize.observe(column);
        observed = column ?? null;
      }
      setSide(!!column?.matches(".side-chat"));
      const rect = column?.getBoundingClientRect();
      const header = column?.querySelector(".pane-header,.side-chat-head");
      const next = columnAnchor(
        window.innerWidth,
        rect
          ? {
              left: rect.left,
              width: rect.width,
              top: (header?.getBoundingClientRect().bottom ?? rect.top) + 6,
            }
          : undefined,
      );
      setAnchor((old) =>
        old.left === next.left &&
        old.top === next.top &&
        old.width === next.width
          ? old
          : next,
      );
    };
    const focus = (event: Event) => {
      const el = (event.target as Element)?.closest?.(selector);
      if (el) {
        last.current = el;
        measure();
      }
    };
    const resize = new ResizeObserver(measure);
    const changes = new MutationObserver(measure);
    const root = document.querySelector("#workspace");
    if (web && root)
      changes.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    document.addEventListener("pointerdown", focus, true);
    document.addEventListener("focusin", focus, true);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      resize.disconnect();
      changes.disconnect();
      document.removeEventListener("pointerdown", focus, true);
      document.removeEventListener("focusin", focus, true);
      window.removeEventListener("resize", measure);
    };
  }, [web, fallback]);
  return { ...anchor, side };
}
