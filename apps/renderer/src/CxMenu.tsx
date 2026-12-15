import { menuBounds } from "./menuBounds";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./ui";
import { useFrontOnly } from "./composerSession";
import "./cx.css";

/**
 * Codex's menus, measured on the 2026-09-27 04.28.52 recording
 * (docs/workspace.md): a translucent, blurred sheet with a
 * hairline ring, 33 px rows of 15 px text, icons at 16, shortcuts in grey on the
 * right, chevrons for submenus, hairlines between groups. They open in one frame,
 * as Codex's do, below their trigger and inside the window.
 */
export type CxItem =
  | {
      kind?: "item";
      key?: string;
      label: string;
      icon?: string;
      /** A page's icon, in place of a glyph. */
      image?: string;
      /** Any drawing in the icon's place (a sidebar glyph, a Bot's face). */
      glyph?: ReactNode;
      shortcut?: string;
      disabled?: boolean;
      /** A native tooltip-like hint shown by TooltipLayer. */
      tip?: string;
      tipPlace?: "above" | "below" | "left" | "right";
      onSelect?: () => void;
      submenu?: CxItem[];
      /** Something on the right of the row, instead of a shortcut. */
      trailing?: ReactNode;
      /** The row of what is shown now, lit as if under the pointer ("Cambia chat"). */
      active?: boolean;
      checked?: boolean;
      radio?: boolean;
      /** Marks for the window scenes' readers on the row (`data-*`): ids, never words. */
      attrs?: Record<`data-${string}`, string>;
    }
  | { kind: "separator"; key?: string }
  | { kind: "heading"; key?: string; label: string }
  | { kind: "custom"; key: string; render: () => ReactNode };

export function CxMenu({
  anchor,
  items = [],
  children,
  onClose,
  align = "start",
  side = "below",
  width,
  label,
  className = "",
  offset = 2.5,
  focusFirst = false,
  onPointerEnter,
  onPointerLeave,
  parent,
  point,
  onChosen,
}: {
  anchor: HTMLElement;
  items?: CxItem[];
  /** Rows of its own (role="menuitem"), in place of items. */
  children?: ReactNode;
  onClose: () => void;
  /** Which edge of the trigger the menu lines up with. */
  align?: "start" | "end";
  /** Where it opens: under the trigger, beside a row for a submenu, to the
   *  right of the trigger with its top on the trigger's (the sidebar's "⋯"), or
   *  to its left, centred on it (a summary panel row's, as Codex's PR menu). */
  side?: "below" | "beside" | "right" | "left";
  /** A context menu: its corner at the pointer instead of by the trigger. */
  point?: { x: number; y: number };
  width?: number;
  label: string;
  className?: string;
  offset?: number;
  focusFirst?: boolean;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  /** A submenu's parent sheet: outside clicks on it do not close the chain. */
  parent?: HTMLElement | null;
  /** A submenu's: a choice made in it closes the whole chain, as menus do. */
  onChosen?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // A composer footer's, while it is out of front: closed, nothing shown (composerSession.ts).
  const front = useFrontOnly(onClose);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
    maxHeight?: number;
  } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [openFocus, setOpenFocus] = useState(false);
  const hover = useRef<ReturnType<typeof setTimeout>>(undefined);
  const rows = useRef<(HTMLElement | null)[]>([]);

  useLayoutEffect(() => {
    const place = () => {
      const menu = root.current;
      if (!menu || !anchor.isConnected) return close.current();
      const r = anchor.getBoundingClientRect(),
        w = menu.offsetWidth,
        h = menu.offsetHeight,
        margin = 6,
        // The room it has: the window, or what of its page shows (menuBounds.ts).
        b = menuBounds(anchor);
      let left: number, top: number;
      if (point) {
        left = point.x;
        top = point.y;
      } else if (side === "right") {
        left = r.right + 5;
        top = r.top;
      } else if (side === "left") {
        left = r.left - w - 8;
        top = r.top + r.height / 2 - h / 2;
      } else if (side === "beside") {
        // A submenu: beside its row, toward the side with room; its first row a
        // hair lower than the row that opens it, as in Codex.
        const parentRect = (parent ?? anchor).getBoundingClientRect();
        left =
          parentRect.right + w + margin <= b.right
            ? parentRect.right - 1
            : parentRect.left - w + 1;
        top = r.top - 4.5 + 1.5;
      } else {
        left = align === "end" ? r.right - w : r.left;
        top = r.bottom + offset;
        if (top + h > b.bottom - margin && r.top - offset - h >= b.top + margin)
          top = r.top - offset - h;
      }
      left = Math.max(b.left + margin, Math.min(left, b.right - w - margin));
      top = Math.max(b.top + margin, Math.min(top, b.bottom - h - margin));
      // Never taller than its room (the page's own `100vh` is the whole page there).
      setPosition({ left: Math.round(left), top: Math.round(top), maxHeight: Math.floor(b.height - 2 * margin) });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    if (root.current) observer.observe(root.current);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [anchor, align, side, offset, parent, point?.x, point?.y]);

  // Outside clicks close the whole chain; the trigger toggles on its own.
  useEffect(() => {
    if (side === "beside") return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (
        anchor.contains(target) ||
        target?.closest?.("[data-cx-menu]") ||
        target?.closest?.("[data-popover-keep]")
      )
        return;
      close.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A field of the menu that takes its own Escape one step back (the folder browser's name
      // field: back to the browser), never out of the menu.
      if ((event.target as Element | null)?.closest?.("[data-cx-own-escape]")) return;
      event.preventDefault();
      event.stopPropagation();
      close.current();
      anchor.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", onBlur);
    function onBlur() {
      close.current();
    }
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [anchor, side]);

  const enabled = () => [
    ...(root.current?.querySelectorAll<HTMLElement>(
      '[role^="menuitem"]:not(:disabled)',
    ) ?? []),
  ];
  useEffect(() => {
    if (!position || !focusFirst) return;
    enabled()[0]?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!position, focusFirst]);
  useEffect(() => () => clearTimeout(hover.current), []);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement) return;
    const list = enabled(),
      at = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next =
        at < 0
          ? event.key === "ArrowDown"
            ? 0
            : list.length - 1
          : (at + (event.key === "ArrowDown" ? 1 : list.length - 1)) %
            list.length;
      list[next]?.focus({ preventScroll: true });
      // A long list (the folder browser): the row the keys reach comes into view.
      list[next]?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      list[event.key === "Home" ? 0 : list.length - 1]?.focus();
    } else if (event.key === "ArrowLeft" && side === "beside") {
      event.preventDefault();
      event.stopPropagation();
      close.current();
    }
  };

  // A menu with any icon keeps the icon column on every row, so all labels start
  // at the same x: a row without one gets an empty box of the icon's size.
  const iconColumn = items.some(
    (item) =>
      (!item.kind || item.kind === "item") &&
      !!(item.glyph || item.image || item.icon),
  );
  let index = -1;
  const body = items.map((item, i) => {
    if (item.kind === "separator")
      return (
        <div key={item.key ?? `sep-${i}`} className="cx-sep" role="separator" />
      );
    if (item.kind === "heading")
      return (
        <div key={item.key ?? `head-${i}`} className="cx-heading">
          {item.label}
        </div>
      );
    if (item.kind === "custom")
      return <div key={item.key}>{item.render()}</div>;
    const n = ++index;
    const hasSub = !!item.submenu?.length;
    const openSub = (focus: boolean) => {
      clearTimeout(hover.current);
      setOpenFocus(focus);
      setOpen(i);
    };
    return (
      <button
        key={item.key ?? item.label}
        {...item.attrs}
        ref={(el) => {
          rows.current[n] = el;
        }}
        type="button"
        role={
          item.checked === undefined
            ? "menuitem"
            : item.radio
              ? "menuitemradio"
              : "menuitemcheckbox"
        }
        aria-checked={item.checked}
        className={`cx-item ${open === i ? "is-open" : ""} ${item.active ? "is-active" : ""}`}
        disabled={item.disabled}
        aria-haspopup={hasSub ? "menu" : undefined}
        aria-expanded={hasSub ? open === i : undefined}
        data-tip={item.tip}
        data-tip-place={item.tipPlace}
        onPointerEnter={() => {
          clearTimeout(hover.current);
          if (hasSub && !item.disabled)
            hover.current = setTimeout(() => openSub(false), 90);
          else if (open !== null)
            hover.current = setTimeout(() => setOpen(null), 90);
        }}
        onKeyDown={(event) => {
          if (
            hasSub &&
            (event.key === "ArrowRight" ||
              event.key === "Enter" ||
              event.key === " ")
          ) {
            event.preventDefault();
            openSub(true);
          }
        }}
        onClick={() => {
          if (hasSub) return openSub(false);
          item.onSelect?.();
          (onChosen ?? close.current)();
        }}
      >
        {item.glyph ? (
          item.glyph
        ) : item.image ? (
          <img className="cx-item-image" src={item.image} alt="" />
        ) : item.icon ? (
          <Icon name={item.icon} className="cx-item-icon" />
        ) : iconColumn ? (
          <span className="cx-item-icon cx-item-slot" aria-hidden="true" />
        ) : null}
        <span className="cx-item-label">{item.label}</span>
        {item.trailing}
        {item.checked !== undefined && (
          <span className="cx-item-check" aria-hidden="true">
            {item.checked && <Icon name="check" />}
          </span>
        )}
        {item.shortcut && (
          <span className="cx-item-shortcut">{item.shortcut}</span>
        )}
        {hasSub && <Icon name="chevronRight" className="cx-item-chevron" />}
      </button>
    );
  });
  const sub = open !== null ? items[open] : null;
  if (!front) return null;
  return createPortal(
    <>
      <div
        ref={root}
        data-cx-menu=""
        role="menu"
        aria-label={label}
        className={`cx-menu ${className}`}
        style={{
          ...(width ? { width } : {}),
          ...(position ?? { left: -9999, top: -9999, visibility: "hidden" }),
        }}
        onKeyDown={onKeyDown}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        {children ?? body}
      </div>
      {sub &&
        sub.kind !== "separator" &&
        sub.kind !== "heading" &&
        sub.kind !== "custom" &&
        sub.submenu && (
          <CxMenu
            anchor={
              rows.current[
                items
                  .slice(0, open! + 1)
                  .filter((x) => !x.kind || x.kind === "item").length - 1
              ] ?? anchor
            }
            parent={root.current}
            side="beside"
            items={sub.submenu}
            label={sub.label}
            focusFirst={openFocus}
            onChosen={onChosen ?? (() => close.current())}
            onClose={() => {
              setOpen(null);
              rows.current[
                items
                  .slice(0, open! + 1)
                  .filter((x) => !x.kind || x.kind === "item").length - 1
              ]?.focus({ preventScroll: true });
            }}
            onPointerEnter={() => clearTimeout(hover.current)}
          />
        )}
    </>,
    document.body,
  );
}

/** A trigger that opens a CxMenu on click, with the pressed look while it is open. */
export function useCxMenu() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return {
    anchor,
    open: (el: HTMLElement) => setAnchor(el),
    toggle: (el: HTMLElement) => setAnchor((a) => (a ? null : el)),
    close: () => setAnchor(null),
  };
}
