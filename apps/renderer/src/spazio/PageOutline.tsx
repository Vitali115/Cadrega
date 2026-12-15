import { useEffect, useRef } from "react";
import { PageGutter } from "../canvas/pageGutter.js";
import { useT } from "../i18n";

export interface OutlineHeading {
  id: string;
  name: string;
  /** 1 to 3: Titolo 1 has the longest tick. */
  level: number;
}

/** Titolo 1, 2, 3 at rest: 10, 7.5 and 5.5 px; 16 under the pointer. */
const SIZE = [1, 0.75, 0.55];

/**
 * The page's outline on its left edge: the canvas's page gutter (canvas/pageGutter.js)
 * with a tick per heading, its card the heading alone, no miniature. Shown from two
 * headings up; a click scrolls to the heading.
 */
export function PageOutline({ headings, current, onSelect }: { headings: OutlineHeading[]; current: number; onSelect: (index: number) => void }) {
  const t = useT();
  const label = t("spazio.outline.label");
  const layer = useRef<HTMLDivElement>(null);
  const gutter = useRef<PageGutter | null>(null);
  const latest = useRef({ headings, current, onSelect, label });
  latest.current = { headings, current, onSelect, label };
  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    const g = new PageGutter(el, {
      pages: () => latest.current.headings,
      current: () => latest.current.current,
      onSelect: (i) => latest.current.onSelect(i),
      size: (i) => SIZE[(latest.current.headings[i]?.level ?? 1) - 1] ?? 0.58,
      plain: true,
      rest: 10,
      peak: 16,
      label: latest.current.label,
    });
    gutter.current = g;
    g.sync();
    const resize = new ResizeObserver(() => g.layout());
    resize.observe(el);
    return () => {
      resize.disconnect();
      g.destroy();
      gutter.current = null;
    };
  }, []);
  useEffect(() => {
    layer.current?.querySelector(".pg-rail")?.setAttribute("aria-label", label);
  }, [label]);
  const signature = headings.map((h) => `${h.id}:${h.level}:${h.name}`).join("|");
  useEffect(() => {
    gutter.current?.sync();
    gutter.current?.layout();
  }, [signature, current]);
  return <div ref={layer} className="spz-outline" />;
}
