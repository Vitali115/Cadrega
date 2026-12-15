import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SpIcon } from "./SpazioUI";
import type { SpazioIconName } from "./icons";
import "../cx.css";

export type SpMenuItem =
  | {
      kind?: "item";
      label: string;
      icon?: SpazioIconName;
      /** Space writes a description beside the label, muted (the «/» menu). */
      desc?: string;
      /** On the right: a Markdown shortcut, a key or «Prossimamente». */
      hint?: string;
      disabled?: boolean;
      danger?: boolean;
      checked?: boolean;
      submenu?: SpMenuItem[];
      onSelect?: () => void;
    }
  | { kind: "sep" }
  | { kind: "heading"; label: string }
  | { kind: "footer"; content: ReactNode; className?: string };

/**
 * The page's menus (the «/» menu, a block's handle, the page's pill) in Cadrega's
 * menu (cx.css, as CxMenu draws it), opened where they are asked for and kept
 * inside the window. `active` and `onActive` let the editor drive the «/» menu
 * from the keyboard.
 */
export function SpMenu({
  items,
  at,
  width = 268,
  maxHeight,
  onClose,
  active,
  onActive,
  className = "",
}: {
  items: SpMenuItem[];
  /** Where it opens: under a point (x, y), or the left of an anchor's rect. */
  at: { x: number; y: number; flipY?: number };
  width?: number;
  maxHeight?: number;
  onClose: () => void;
  active?: number;
  onActive?: (index: number) => void;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: at.x, top: at.y });
  const [sub, setSub] = useState<{ index: number; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const h = el.offsetHeight;
    const left = Math.max(8, Math.min(at.x, innerWidth - width - 8));
    let top = at.y;
    if (top + h > innerHeight - 8) top = at.flipY !== undefined && at.flipY - h > 8 ? at.flipY - h : Math.max(8, innerHeight - 8 - h);
    setPlace({ left, top });
  }, [at.x, at.y, at.flipY, width, items.length]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.(".spz-pmenu")) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [onClose]);
  useEffect(() => {
    if (active === undefined) return;
    root.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  let index = -1;
  const menu = (
    <div
      ref={root}
      className={`cx-menu spz-pmenu ${className}`}
      role="menu"
      style={{ left: place.left, top: place.top, width, ...(maxHeight ? { maxHeight } : {}) }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {items.map((item, i) => {
        if (item.kind === "sep") return <div key={`s${i}`} className="cx-sep" role="separator" />;
        if (item.kind === "heading") return <div key={`h${i}`} className="cx-heading">{item.label}</div>;
        if (item.kind === "footer") return <div key={`f${i}`} className={item.className ?? "spz-pmenu-footer"}>{item.content}</div>;
        const n = ++index;
        return (
          <button
            key={`${item.label}${i}`}
            type="button"
            role="menuitem"
            data-index={n}
            className={`cx-item ${active === n ? "is-active" : ""} ${item.danger ? "is-danger" : ""}`}
            disabled={item.disabled}
            onMouseEnter={(e) => {
              onActive?.(n);
              if (item.submenu) {
                const r = e.currentTarget.getBoundingClientRect();
                setSub({ index: i, x: r.right + 4, y: r.top - 6 });
              } else setSub(null);
            }}
            onClick={(e) => {
              if (item.submenu) {
                const r = e.currentTarget.getBoundingClientRect();
                setSub({ index: i, x: r.right + 4, y: r.top - 6 });
                return;
              }
              item.onSelect?.();
              onClose();
            }}
          >
            {item.icon && <SpIcon name={item.icon} size={20} className="cx-item-icon" />}
            <span className="cx-item-label">
              {item.label}
              {item.desc && <span className="cx-note">{item.desc}</span>}
            </span>
            {item.checked !== undefined && <span className="cx-item-check">{item.checked && <SpIcon name="check" size={16} />}</span>}
            {item.hint && <span className="cx-item-shortcut">{item.hint}</span>}
            {item.submenu && <SpIcon name="chevronRight" size={16} className="cx-item-chevron" />}
          </button>
        );
      })}
      {sub && (() => {
        const item = items[sub.index];
        return item && item.kind !== "sep" && item.kind !== "heading" && item.kind !== "footer" && item.submenu ? (
          <SpMenu items={item.submenu} at={{ x: sub.x, y: sub.y }} width={220} onClose={onClose} />
        ) : null;
      })()}
    </div>
  );
  return createPortal(menu, document.body);
}
