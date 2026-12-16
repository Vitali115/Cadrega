/**
 * The toolbar's pieces (docs/galleria.md, «La barra»): capsules 36 px high, fully round, icon
 * buttons that are circles of 36 inside them (their target the circle of 28 at 4 from the edge), a
 * segmented control as wide as its words whose cursor takes the measure of the chosen one and
 * slides, a search field, the zoom steps and the detail's zoom slider. The app's materials (the
 * `button` and `field` families), Photos' places.
 */
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from "react";
import { useT } from "../i18n";
import { Icon } from "../ui";
import type { GallerySegment, Proportions } from "./types";

export function Capsule({ label, className = "", children }: { label?: string; className?: string; children: ReactNode }) {
  return (
    <div className={`gl-capsule ${className}`} role={label ? "group" : undefined} aria-label={label}>
      {children}
    </div>
  );
}

export const Hairline = ({ className = "" }: { className?: string }) => <span className={`gl-hairline ${className}`} aria-hidden="true" />;

export function IconButton({
  icon,
  glyph,
  label,
  onClick,
  onIntent,
  disabled,
  pressed,
  expanded,
  marked,
  className = "",
  buttonRef,
  tip = label,
}: {
  icon?: string;
  /** A drawing in the icon's place. */
  glyph?: ReactNode;
  label: string;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  onIntent?: () => void;
  disabled?: boolean;
  pressed?: boolean;
  /** It opens a menu or a popover: whether that is open. */
  expanded?: boolean;
  /** Something is set by it (a filter): a dot in the accent colour. */
  marked?: boolean;
  className?: string;
  buttonRef?: Ref<HTMLButtonElement>;
  tip?: string;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={`gl-icon-button ${marked ? "is-marked" : ""} ${className}`}
      aria-label={label}
      data-tip={tip}
      disabled={disabled}
      aria-pressed={pressed}
      aria-haspopup={expanded === undefined ? undefined : "menu"}
      aria-expanded={expanded}
      onPointerEnter={onIntent}
      onFocus={onIntent}
      onClick={onClick}
    >
      {glyph ?? (icon ? <Icon name={icon} /> : null)}
    </button>
  );
}

/** «−» | «+»: each dim and disabled at the last level that way. */
export function ZoomSteps({ canSmaller, canLarger, onStep }: { canSmaller: boolean; canLarger: boolean; onStep: (direction: 1 | -1) => void }) {
  const t = useT();
  return (
    <Capsule label={t("gallery.zoom.sizeGroup")} className="gl-zoom">
      <IconButton icon="minus" label={t("gallery.zoom.smallerTiles")} tip={t("gallery.zoom.zoomOutGrid")} disabled={!canSmaller} onClick={() => onStep(-1)} />
      <Hairline />
      <IconButton icon="plus" label={t("gallery.zoom.largerTiles")} tip={t("gallery.zoom.zoomIn")} disabled={!canLarger} onClick={() => onStep(1)} />
    </Capsule>
  );
}

/**
 * The panel's filter as a segmented control, the one implementation for every panel: each segment
 * as wide as its word (and its count), the cursor measured on the chosen one so it hugs it with the
 * same air on both sides, and slides. Counts say something only when something is there: with
 * nothing in any segment no zero is shown, and a segment with nothing in it steps back a little.
 * One stop in the tab order; the arrows move the choice.
 */
export function Segmented({ label, options, value, onChange }: { label: string; options: GallerySegment[]; value: string; onChange: (value: string) => void }) {
  const root = useRef<HTMLDivElement>(null);
  // Where the cursor is, and whether it got there by a choice (it slides) or by the layout (it is simply there).
  const [cursor, setCursor] = useState<{ x: number; w: number; slides: boolean } | null>(null);
  const chosen = Math.max(0, options.findIndex((o) => o.value === value));
  const last = useRef<number | null>(null);
  const counted = options.some((o) => (o.count ?? 0) > 0);
  // Whatever changes a segment's width or the chosen one: measured again.
  const shape = options.map((o) => `${o.label}\u0001${counted ? (o.count ?? "") : ""}`).join("\u0000");
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const place = (slides: boolean) => {
      const segment = el.querySelector<HTMLElement>('[aria-checked="true"]');
      // Folded away (no box): the cursor keeps its last place for when the segments come back.
      if (!segment?.offsetWidth) return;
      const x = segment.offsetLeft,
        w = segment.offsetWidth;
      setCursor((now) => (now && now.x === x && now.w === w ? now : { x, w, slides }));
    };
    place(last.current !== null && last.current !== chosen);
    last.current = chosen;
    if (typeof ResizeObserver === "undefined") return;
    // The track's own width (its words, its counts leaving) and the chosen segment's: the cursor
    // stays on its segment, with no slide of its own.
    const observer = new ResizeObserver(() => place(false));
    observer.observe(el);
    const segment = el.querySelector('[aria-checked="true"]');
    if (segment) observer.observe(segment);
    return () => observer.disconnect();
  }, [shape, chosen]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step || !options.length) return;
    event.preventDefault();
    event.stopPropagation();
    const next = (chosen + step + options.length) % options.length;
    onChange(options[next]!.value);
    root.current?.querySelectorAll<HTMLElement>(".gl-segment")[next]?.focus();
  };
  return (
    <div
      ref={root}
      className={`gl-segmented ${cursor ? "is-measured" : ""} ${cursor?.slides ? "" : "is-still"}`}
      role="radiogroup"
      aria-label={label}
      style={cursor ? ({ "--x": `${cursor.x}px`, "--w": `${cursor.w}px` } as CSSProperties) : undefined}
      onKeyDown={onKeyDown}
    >
      <span className="gl-segmented-pill" aria-hidden="true" />
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={i === chosen ? 0 : -1}
          className={`gl-segment ${o.count === 0 ? "is-empty" : ""}`}
          onClick={() => onChange(o.value)}
        >
          <span className="gl-segment-label">{o.label}</span>
          {counted && o.count !== undefined && <span className="gl-segment-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * The search field: a capsule with the magnifier. Folded (gallery.css), a round button stands in
 * for it and opens the field over the row.
 */
export function SearchField({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <label className={`gl-search ${open ? "is-open" : ""}`}>
        <Icon name="search" />
        <input
          ref={input}
          type="search"
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            if (value) onChange("");
            else {
              setOpen(false);
              input.current?.blur();
            }
          }}
        />
      </label>
      <Capsule className="gl-search-round">
        <IconButton
          icon="search"
          label={placeholder}
          marked={!!value}
          onClick={() => {
            setOpen(true);
            requestAnimationFrame(() => input.current?.focus());
          }}
        />
      </Capsule>
    </>
  );
}

/** The proportions switch's two drawings: a wide picture fitted in a square frame; a filled square. */
export function ProportionsGlyph({ proportions }: { proportions: Proportions }) {
  return (
    <svg className="icon gl-proportions-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
      {proportions === "fit" ? (
        <>
          <rect x="4" y="4" width="16" height="16" rx="3" strokeOpacity="0.55" strokeDasharray="2.2 2.2" />
          <rect x="4" y="8" width="16" height="8" rx="1.6" fill="currentColor" fillOpacity="0.25" />
        </>
      ) : (
        <rect x="4" y="4" width="16" height="16" rx="3" fill="currentColor" fillOpacity="0.25" />
      )}
    </svg>
  );
}

/**
 * The detail's zoom: small «−», a track with a white pill thumb, small «+». While it is dragged or
 * the content is zoomed the track fills in the accent colour up to the thumb and the percentage of
 * the fitted size sits above it. The thumb runs from fitted (1) to the most the content zooms,
 * evenly in the logarithm of the scale.
 */
export function ZoomSlider({ scale, max, onZoom }: { scale: number; max: number; onZoom: (scale: number) => void }) {
  const t = useT();
  const track = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const top = Math.max(1.0001, max);
  const share = Math.min(1, Math.max(0, Math.log(Math.max(1, scale)) / Math.log(top)));
  const toScale = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || !r.width) return scale;
    const s = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return Math.exp(s * Math.log(top));
  };
  const lit = dragging || scale > 1.005;
  return (
    <Capsule label={t("gallery.zoom.label")} className={`gl-slider ${lit ? "is-lit" : ""}`}>
      <button type="button" className="gl-slider-step" aria-label={t("gallery.zoom.zoomOut")} data-tip={t("gallery.zoom.zoomOut")} disabled={scale <= 1.0001} onClick={() => onZoom(Math.max(1, scale / 1.25))}>
        −
      </button>
      <div
        ref={track}
        className="gl-slider-track"
        role="slider"
        tabIndex={0}
        aria-label={t("gallery.zoom.label")}
        aria-valuemin={100}
        aria-valuemax={Math.round(top * 100)}
        aria-valuenow={Math.round(scale * 100)}
        aria-valuetext={`${Math.round(scale * 100)}%`}
        style={{ "--share": share } as CSSProperties}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          onZoom(toScale(e.clientX));
        }}
        onPointerMove={(e) => {
          if (dragging) onZoom(toScale(e.clientX));
        }}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowUp") onZoom(Math.min(top, scale * 1.25));
          else if (e.key === "ArrowLeft" || e.key === "ArrowDown") onZoom(Math.max(1, scale / 1.25));
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <span className="gl-slider-fill" aria-hidden="true" />
        <span className="gl-slider-thumb" aria-hidden="true" />
        {lit && <span className="gl-slider-value" aria-hidden="true">{Math.round(scale * 100)}%</span>}
      </div>
      <button type="button" className="gl-slider-step" aria-label={t("gallery.zoom.zoomIn")} data-tip={t("gallery.zoom.zoomIn")} disabled={scale >= top - 0.0001} onClick={() => onZoom(Math.min(top, scale * 1.25))}>
        +
      </button>
    </Capsule>
  );
}
