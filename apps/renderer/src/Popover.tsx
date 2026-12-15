import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { menuBounds } from "./menuBounds";
import { useFrontOnly } from "./composerSession";
export function Popover({
  anchor,
  onClose,
  children,
  width = 260,
  height,
  className = "",
  style = {},
  label,
  role = "dialog",
  data = {},
  fitTo,
  fitWidth,
  fitHeight,
  placement,
  align,
}: {
  anchor: HTMLElement;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  height?: number;
  className?: string;
  style?: CSSProperties;
  label: string;
  role?: "dialog" | "menu";
  data?: Record<string, string | number>;
  /** Context panel follows the composer, while focus belongs to its trigger. */
  fitTo?: HTMLElement;
  /** With fitTo: a panel at most this wide sits on its right edge instead of spanning it. */
  fitWidth?: number;
  /** With fitTo: the most height the panel takes, room permitting. */
  fitHeight?: number;
  /** An anchor at the top of the pane opens downwards, away from its own text. */
  placement?: "below";
  /** Start at the anchor's left edge instead of centring over it. */
  align?: "start";
}) {
  const root = useRef<HTMLDivElement>(null),
    close = useRef(onClose);
  close.current = onClose;
  // A composer footer's, while it is out of front: closed, nothing shown (composerSession.ts).
  const front = useFrontOnly(onClose);
  const [position, setPosition] = useState<CSSProperties>({
    visibility: "hidden",
  });
  useLayoutEffect(() => {
    const position = () => {
      if (!anchor.isConnected) return close.current();
      // The room it has: the window, or what of its page shows (menuBounds.ts).
      const b = menuBounds(fitTo ?? anchor);
      if (fitTo) {
        if (!fitTo.isConnected) return close.current();
        const r = fitTo.getBoundingClientRect(),
          vv = window.visualViewport,
          vw = Math.min(vv?.width ?? innerWidth, b.width),
          vh = Math.min(vv?.height ?? innerHeight, b.height),
          leftEdge = Math.max(vv?.offsetLeft ?? 0, b.left),
          topEdge = Math.max(vv?.offsetTop ?? 0, b.top),
          w = Math.max(220, Math.min(r.width, fitWidth ?? r.width, vw - 16));
        setPosition({
          position: "fixed",
          width: w,
          maxHeight: Math.max(
            120,
            Math.min(r.top - topEdge - 18, vh - 16, fitHeight ?? Infinity),
          ),
          left: Math.max(
            leftEdge + 8,
            Math.min(fitWidth ? r.right - w : r.left, leftEdge + vw - w - 8),
          ),
          bottom: innerHeight - r.top + 10,
        });
        return;
      }
      const r = anchor.getBoundingClientRect(),
        w = Math.min(width, b.width - 16),
        h = Math.min(
          // Its content's height, not the box its max height cut: that would flip it side to side.
          height ?? root.current?.scrollHeight ?? 200,
          b.height - 16,
        );
      const above =
        !(placement === "below" && b.bottom - r.bottom - 8 >= h) &&
        (r.top - b.top - 8 >= h || r.top - b.top > b.bottom - r.bottom);
      setPosition({
        position: "fixed",
        left: Math.max(
          b.left + 8,
          Math.min(
            align === "start" ? r.left : r.left + (r.width - w) / 2,
            b.right - w - 8,
          ),
        ),
        width: w,
        maxHeight: (above ? r.top - 6 - b.top : b.bottom - r.bottom - 6) - 8,
        ...(above
          ? { bottom: innerHeight - r.top + 6 }
          : { top: r.bottom + 6 }),
      });
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    if (fitTo) observer.observe(fitTo);
    if (root.current) observer.observe(root.current);
    const outside = (event: PointerEvent) => {
      // A list a popover opens beside itself is portalled, yet still part of it.
      if (
        !root.current?.contains(event.target as Node) &&
        !anchor.contains(event.target as Node) &&
        !(event.target as Element).closest?.("[data-popover-keep]")
      )
        close.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close.current();
        anchor.focus();
      }
      if (
        (event.key === "ArrowDown" || event.key === "ArrowUp") &&
        root.current &&
        root.current.contains(document.activeElement)
      ) {
        const rows = [
          ...root.current.querySelectorAll<HTMLElement>(
            '[role^="menuitem"]:not(:disabled)',
          ),
        ].filter((el) => el.getClientRects().length);
        if (rows.length) {
          event.preventDefault();
          const i = rows.indexOf(document.activeElement as HTMLElement);
          rows[
            (i + (event.key === "ArrowDown" ? 1 : rows.length - 1)) %
              rows.length
          ]?.focus();
        }
      }
      if (event.key === "Tab" && root.current) {
        const items = [
          ...root.current.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input:not(:disabled),[tabindex="0"]',
          ),
        ].filter((e) => e.getClientRects().length);
        if (!items.length) return;
        if (event.shiftKey && document.activeElement === items[0]) {
          event.preventDefault();
          items.at(-1)?.focus();
        } else if (!event.shiftKey && document.activeElement === items.at(-1)) {
          event.preventDefault();
          items[0]?.focus();
        }
      }
    };
    document.addEventListener("pointerdown", outside);
    const focusOutside = (event: FocusEvent) => {
      if (
        fitTo &&
        !root.current?.contains(event.target as Node) &&
        !anchor.contains(event.target as Node) &&
        !(event.target as Element).closest?.("[data-popover-keep]")
      )
        close.current();
    };
    if (fitTo) document.addEventListener("focusin", focusOutside);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", position);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    document.addEventListener("scroll", position, true);
    [
      ...(root.current?.querySelectorAll<HTMLElement>(
        "input:not(:disabled),button:not(:disabled)",
      ) ?? []),
    ]
      .find((el) => el.getClientRects().length)
      ?.focus({ preventScroll: true });
    const focusFrame = fitTo
      ? requestAnimationFrame(() =>
          root.current?.focus({ preventScroll: true }),
        )
      : undefined;
    return () => {
      if (focusFrame !== undefined) cancelAnimationFrame(focusFrame);
      document.removeEventListener("focusin", focusOutside);
      observer.disconnect();
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [anchor, width, height, fitTo, fitWidth, fitHeight, align]);
  if (!front) return null;
  return createPortal(
    <div
      {...data}
      ref={root}
      className={`menu ${className}`}
      role={role}
      tabIndex={fitTo ? -1 : undefined}
      aria-modal={fitTo ? false : undefined}
      aria-label={label}
      style={{ ...position, ...style, zIndex: 300 }}
    >
      {children}
    </div>,
    anchor.closest(".runtime-catalog") ?? document.body,
  );
}
