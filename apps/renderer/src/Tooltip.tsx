import { Icon } from "./ui";
import { menuBounds, type Bounds } from "./menuBounds";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Codex's tooltips (04.28.52 recording, docs/workspace.md): a dark box 34 px tall with the shortcut in a lighter chip, 2.5 px
 * under its control, or over it with `data-tip-place="above"`, or 5 px to its left
 * with `"left"`. The first one waits 300 ms; while one is showing, or just after,
 * the next control's comes at once. Long texts wrap at 363 px, centred. A click on
 * the control hides it until the pointer leaves.
 */
type Place = "below" | "above" | "left" | "right";
interface Tip {
  text: string;
  keys?: string;
  rect: { left: number; top: number; right: number; bottom: number };
  place: Place;
  /** Pixels between the control and the tip beside it (5 unless the control says). */
  gap?: number;
  /** The sidebar board's variant: 12 px sides, 36 tall (data-tip-style="cc"). */
  variant?: string;
  reply?: { destination: string; heading: string; detail: string };
  /** The room it has: the window, or what of its page shows (menuBounds.ts). */
  bounds: Bounds;
}
const DELAY = 300,
  SKIP = 500;

export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined,
      current: HTMLElement | null = null,
      suppressed: HTMLElement | null = null,
      shownUntil = 0,
      showing = false;
    const hide = () => {
      clearTimeout(timer);
      timer = undefined;
      if (showing) shownUntil = performance.now() + SKIP;
      showing = false;
      current = null;
      setTip(null);
    };
    const show = (element: HTMLElement) => {
      const text = element.dataset.tip;
      if (!text || !element.isConnected) return hide();
      const r = element.getBoundingClientRect();
      if (!r.width && !r.height) return hide();
      showing = true;
      setTip({
        text,
        keys: element.dataset.tipKeys,
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        place: (element.dataset.tipPlace as Place | undefined) ?? "below",
        gap: element.dataset.tipGap ? Number(element.dataset.tipGap) : undefined,
        variant: element.dataset.tipStyle,
        reply: element.dataset.tipStyle === "reply" && element.dataset.tipHeading ? {
          destination: element.dataset.destination ?? "",
          heading: element.dataset.tipHeading,
          detail: element.dataset.tipDetail || element.textContent?.trim() || text,
        } : undefined,
        bounds: menuBounds(element),
      });
    };
    const arm = (element: HTMLElement) => {
      clearTimeout(timer);
      current = element;
      if (showing || performance.now() < shownUntil) {
        timer = undefined;
        show(element);
      } else {
        setTip(null);
        timer = setTimeout(() => show(element), DELAY);
      }
    };
    const over = (event: PointerEvent) => {
      const element = (event.target as Element | null)?.closest<HTMLElement>(
        "[data-tip]",
      );
      if (element === current) return;
      if (suppressed && element !== suppressed) suppressed = null;
      if (!element || element === suppressed) {
        if (current) hide();
        return;
      }
      arm(element);
    };
    const out = (event: PointerEvent) => {
      const to = event.relatedTarget as Element | null;
      if (suppressed && !(to && suppressed.contains(to))) suppressed = null;
      if (!current) return;
      if (to && current.contains(to)) return;
      // Onto another control with a tip: `over` takes it from here.
      if (to?.closest("[data-tip]")) return;
      hide();
    };
    const down = (event: PointerEvent) => {
      suppressed =
        (event.target as Element | null)?.closest<HTMLElement>("[data-tip]") ??
        null;
      // A click hides it without starting the "instant" window of a hover.
      clearTimeout(timer);
      timer = undefined;
      showing = false;
      shownUntil = 0;
      current = null;
      setTip(null);
    };
    const focus = (event: FocusEvent) => {
      const element = (event.target as Element | null)?.closest<HTMLElement>(
        "[data-tip]",
      );
      if (!element || !element.matches(":focus-visible")) return;
      arm(element);
    };
    const blur = (event: FocusEvent) => {
      if (current && current.contains(event.target as Node)) hide();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && current) hide();
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", blur);
    document.addEventListener("keydown", key, true);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", blur);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, []);
  return tip ? <TipBox tip={tip} /> : null;
}

/** Placed by its control, then kept 8 px inside the window, as Codex keeps its own. */
function TipBox({ tip }: { tip: Tip }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const w = el.offsetWidth,
      h = el.offsetHeight,
      r = tip.rect,
      cx = (r.left + r.right) / 2,
      cy = (r.top + r.bottom) / 2,
      margin = 8,
      b = tip.bounds;
    let place = tip.place,
      left: number,
      top: number;
    if (place === "below" && r.bottom + 2.5 + h > b.bottom - margin)
      place = "above";
    else if (place === "above" && r.top - 2.5 - h < b.top + margin) place = "below";
    if (place === "left" || place === "right") {
      const gap = tip.gap ?? 5;
      left = place === "left" ? r.left - gap - w : r.right + gap;
      top = cy - h / 2;
    } else {
      left = cx - w / 2;
      top = place === "above" ? r.top - 2.5 - h : r.bottom + 2.5;
    }
    left = Math.max(b.left + margin, Math.min(left, b.right - margin - w));
    top = Math.max(b.top + margin, Math.min(top, b.bottom - margin - h));
    setAt({ left: Math.round(left * 2) / 2, top: Math.round(top * 2) / 2 });
  }, [tip]);
  const reply = tip.reply;
  return createPortal(
    <div
      ref={box}
      className={reply ? "tip reply-tip" : tip.variant === "cc" && !tip.keys ? "tip cc-tip" : "tip"}
      role="tooltip"
      style={at ?? { left: -9999, top: -9999, visibility: "hidden" }}
    >
      {reply ? <>
        <span className="reply-tip-meta">
          <Icon name={reply.destination === "web" ? "globe" : reply.destination === "page" ? "codexPage" : "file"} />
          <span dir="auto">{reply.heading}</span>
          {reply.destination === "web" && <Icon name="cxArrowUpRight" />}
        </span>
        <span dir="auto">{reply.detail}</span>
      </> : <span>{tip.text}</span>}
      {tip.keys && <kbd>{tip.keys}</kbd>}
    </div>,
    document.body,
  );
}
