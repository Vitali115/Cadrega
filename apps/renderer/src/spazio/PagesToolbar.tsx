/**
 * The bar of the pages' home (docs/spazio.md): the gallery's own (docs/galleria.md, «La barra»), so
 * Pagina reads as Artefatti, Media and Widget do. One band 52 high with controls of 36: the filter
 * as the gallery's segmented control at the left («Questa chat · Progetto · Tutte · #tag ·
 * Cestino», the cursor measured on the chosen word), and at the right the view (a circle), the
 * search (a capsule, or the circle that opens it) and «Nuova pagina» (a circle in the pearl).
 *
 * It is drawn with the gallery's pieces (gallery/controls.tsx, gallery.css) on the gallery's scale,
 * which spazio.css gives to `.spz-bar`. As the gallery's row it never narrows a control to fit: it
 * measures itself and folds whole pieces away, in PAGE_FOLDS' order.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CxMenu, type CxItem } from "../CxMenu";
import { Capsule, IconButton, SearchField, Segmented } from "../gallery/controls";
import { useT } from "../i18n";
import { Icon } from "../ui";

/**
 * What the bar folds away as its pane narrows, each only while the row still does not fit
 * (spazio.css hides by these names): the search field becomes the round button that opens it over
 * the row, then the filters become one capsule with the chosen word and a menu.
 */
export const PAGE_FOLDS = ["search", "segments"] as const;
export type PageFold = (typeof PAGE_FOLDS)[number];

export interface PagesToolbarProps {
  filters: { id: string; label: string }[];
  /** The filter shown, one of `filters`. */
  filter: string;
  onFilter: (id: string) => void;
  layout: "grid" | "list";
  onLayout: (layout: "grid" | "list") => void;
  query: string;
  onQuery: (query: string) => void;
  onCreate: () => void;
}

/** How many of PAGE_FOLDS the row needs folded to fit, measured on the row itself (as GalleryToolbar's). */
function fitDepth(row: HTMLElement): number | null {
  const tools = row.querySelector<HTMLElement>(".spz-bar-tools");
  if (!tools || !row.clientWidth) return null;
  const edge = row.getBoundingClientRect().right - (parseFloat(getComputedStyle(row).paddingRight) || 0) + 0.5;
  for (let depth = 0; ; depth++) {
    row.dataset.fold = PAGE_FOLDS.slice(0, depth).join(" ");
    if (depth === PAGE_FOLDS.length || tools.getBoundingClientRect().right <= edge) return depth;
  }
}

export function PagesToolbar({ filters, filter, onFilter, layout, onLayout, query, onQuery, onCreate }: PagesToolbarProps) {
  const t = useT();
  const row = useRef<HTMLElement>(null);
  const [depth, setDepth] = useState(0);
  const [menu, setMenu] = useState<{ kind: "filter" | "view"; anchor: HTMLElement } | null>(null);
  const folds = PAGE_FOLDS.slice(0, depth);
  const current = filters.find((f) => f.id === filter);
  const filterLabel = t("spazio.action.filter");
  const pickerLabel = current ? `${filterLabel} · ${current.label}` : filterLabel;

  // Whatever changes a piece's width or which pieces there are: the row is measured again.
  const shape = filters.map((f) => f.label).join("\u0000");
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    let live = true;
    const fit = () => {
      if (!live) return;
      const next = fitDepth(el);
      if (next !== null) setDepth(next);
    };
    fit();
    // The words' widths change when the font arrives.
    void document.fonts?.ready.then(fit);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(el);
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, [shape, filter]);
  // A menu's button may have just folded away under it.
  useEffect(() => setMenu(null), [depth]);

  const toggle = (kind: "filter" | "view", anchor: HTMLElement) => setMenu((m) => (m?.kind === kind ? null : { kind, anchor }));
  const filterItems: CxItem[] = filters.map((f) => ({ key: f.id, label: f.label, checked: f.id === filter, radio: true, onSelect: () => onFilter(f.id) }));
  const viewItems: CxItem[] = [
    { key: "grid", label: t("spazio.view.grid"), icon: "cxGrid", checked: layout === "grid", radio: true, onSelect: () => onLayout("grid") },
    { key: "list", label: t("spazio.view.list"), icon: "list", checked: layout === "list", radio: true, onSelect: () => onLayout("list") },
  ];

  return (
    <header ref={row} className="spz-bar" data-fold={folds.join(" ")}>
      <Segmented label={filterLabel} options={filters.map((f) => ({ value: f.id, label: f.label }))} value={filter} onChange={onFilter} />
      <button
        type="button"
        className="gl-capsule gl-segment-picker"
        aria-haspopup="menu"
        aria-expanded={menu?.kind === "filter"}
        aria-label={pickerLabel}
        data-tip={pickerLabel}
        onClick={(event) => toggle("filter", event.currentTarget)}
      >
        <span>{current?.label ?? filterLabel}</span>
        <Icon name="down" />
      </button>
      <div className="spz-bar-tools">
        {/* The view: the icon of the one shown, its menu chooses Griglia or Elenco. */}
        <Capsule className="spz-view">
          <IconButton icon={layout === "grid" ? "cxGrid" : "list"} label={t("spazio.view.heading")} expanded={menu?.kind === "view"} onClick={(event) => toggle("view", event.currentTarget)} />
        </Capsule>
        <SearchField value={query} onChange={onQuery} placeholder={t("spazio.search.ariaLabel")} />
        <button type="button" className="spz-new" aria-label={t("spazio.action.newPage")} data-tip={t("spazio.action.newPage")} onClick={onCreate}>
          <Icon name="filePlus" />
        </button>
      </div>
      {menu && (
        <CxMenu
          anchor={menu.anchor}
          label={menu.kind === "filter" ? filterLabel : t("spazio.view.heading")}
          align={menu.kind === "filter" ? "start" : "end"}
          items={menu.kind === "filter" ? filterItems : viewItems}
          onClose={() => setMenu(null)}
        />
      )}
    </header>
  );
}
