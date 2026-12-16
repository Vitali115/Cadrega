/**
 * The gallery's toolbar (docs/galleria.md, «La barra»): one row 52 px high floating over the top
 * of the pane, the grid scrolling beneath it blurred and faded. Two arrangements of it, cross-faded
 * in SWAP_MS: the grid's (title and dates, then zoom, segments, view, item and search capsules at
 * the right) and the detail's (back and zoom slider at the left, the heading in the centre, the item
 * capsule at the right). Positions measured on Photos (`03-toolbar-griglia-e-dettaglio.jpg`).
 *
 * The grid's row never narrows a control to fit: it measures itself and folds whole pieces away by
 * priority (layout.ts FOLDS), the same for every panel. Both forms of a piece that changes shape
 * (the segments and their one-capsule menu, the search field and its round button) are in the row;
 * gallery.css shows one by what has folded, so the measure needs no second render.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { CxMenu, type CxItem } from "../CxMenu";
import { useT } from "../i18n";
import { Popover } from "../Popover";
import { Icon } from "../ui";
import { Capsule, IconButton, ProportionsGlyph, SearchField, Segmented, ZoomSlider, ZoomSteps } from "./controls";
import { FOLDS, foldsAt, type Fold } from "./layout";
import { actionRows, type GalleryAction, type GalleryProps, type Proportions } from "./types";

export interface GalleryToolbarProps {
  mode: "grid" | "detail";
  title: string;
  /** The dates of what is in view. */
  dates: string;
  /** The pane's width: a panel's own threshold for its segments (`menuBelow`); what folds is measured on the row. */
  width: number;
  canSmaller: boolean;
  canLarger: boolean;
  onStep: (direction: 1 | -1) => void;
  segments?: GalleryProps<never>["segments"];
  search?: GalleryProps<never>["search"];
  filter?: GalleryProps<never>["filter"];
  more?: CxItem[];
  proportions: Proportions;
  onProportions: () => void;
  captions: boolean;
  onCaptions: () => void;
  /** The item capsule: whether there is an info button, and the actions of the selected (or open) item. */
  hasInfo: boolean;
  actions: GalleryAction[];
  /** Whether an item is selected (grid) or open (detail): the capsule is dim without one. */
  hasItem: boolean;
  infoOpen: boolean;
  onInfo: (open: boolean) => void;
  /** What the info popover shows. */
  infoContent?: ReactNode;
  /** The detail's row. */
  heading?: { title: string; subtitle?: string };
  zoom?: { scale: number; max: number; onZoom: (scale: number) => void };
  onBack?: () => void;
  /** The grid's row: a level up (a canvas's album back to every artifact), before the title. */
  onUp?: GalleryProps<never>["onBack"];
  /** The grid's row: one action of the whole view, with its words. */
  primaryAction?: GalleryProps<never>["primaryAction"];
}

const PRIMARY_MAX = 3;
type MenuKind = "more" | "filter" | "segments";

/**
 * How many of FOLDS the grid's row needs folded to fit, measured on the row itself: each depth is
 * put on the row (`data-fold`, which gallery.css reads) until its controls end inside it. Every
 * piece keeps its own width, so the answer depends on the pane's width and the row's content alone.
 */
function fitDepth(row: HTMLElement, forced: readonly Fold[]): number | null {
  const controls = row.querySelector<HTMLElement>(".gl-controls");
  if (!controls || !row.clientWidth) return null;
  const edge = row.getBoundingClientRect().right - (parseFloat(getComputedStyle(row).paddingRight) || 0) + 0.5;
  for (let depth = 0; ; depth++) {
    row.dataset.fold = foldsAt(depth, forced).join(" ");
    if (depth === FOLDS.length || controls.getBoundingClientRect().right <= edge) return depth;
  }
}

/** The row not in use is `inert` (out of reach and of assistive technology alike): `aria-hidden` on it would hide a button that still has focus while the rows swap. */
export function GalleryToolbar(props: GalleryToolbarProps) {
  const t = useT();
  const { mode, width, segments } = props;
  const [menu, setMenu] = useState<{ kind: MenuKind; anchor: HTMLElement } | null>(null);
  const [depth, setDepth] = useState(0);
  const gridRow = useRef<HTMLDivElement>(null);
  const gridInfo = useRef<HTMLButtonElement>(null);
  const gridMore = useRef<HTMLButtonElement>(null);
  const detailInfo = useRef<HTMLButtonElement>(null);
  const primary = props.actions.filter((a) => a.primary).slice(0, PRIMARY_MAX);
  // A panel that knows its segments will not read (a canvas with many pages, or long names) asks for the menu whatever the room.
  const forceSegments = segments?.menuBelow !== undefined && width < segments.menuBelow;
  const folds = foldsAt(depth, forceSegments ? ["segments"] : []);
  const folded = (name: Fold) => folds.includes(name);
  const current = segments?.options.find((o) => o.value === segments.value);
  const pickerLabel = current ? `${segments?.label} · ${current.label}` : segments?.label;
  const segmentItems = (): CxItem[] => segments?.options.map((option) => ({
    key: option.value,
    label: option.label,
    checked: option.value === segments.value,
    radio: true,
    shortcut: option.count?.toString(),
    onSelect: () => segments.onChange(option.value),
  })) ?? [];

  // Whatever changes a piece's width or which pieces there are: the row is measured again.
  const shape = [
    props.title,
    props.dates,
    !!props.onUp,
    props.primaryAction?.label,
    !!props.primaryAction?.icon,
    segments?.label,
    segments?.value,
    segments?.options.map((o) => `${o.label}\u0002${o.count ?? ""}`).join("\u0001"),
    !!props.filter,
    props.hasInfo,
    primary.length,
    !!props.search,
    forceSegments,
  ].join("\u0000");
  useLayoutEffect(() => {
    const row = gridRow.current;
    if (!row) return;
    let live = true;
    const fit = () => {
      if (!live) return;
      const next = fitDepth(row, forceSegments ? ["segments"] : []);
      if (next !== null) setDepth(next);
    };
    fit();
    // The words' widths change when the font arrives.
    void document.fonts?.ready.then(fit);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(row);
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, [shape, forceSegments]);
  // A menu's button may have just folded away under it.
  useEffect(() => setMenu(null), [depth]);

  const toggleMenu = (kind: MenuKind, anchor: HTMLElement) => setMenu((m) => (m?.kind === kind ? null : { kind, anchor }));
  const proportionsLabel = props.proportions === "fit" ? t("gallery.toolbar.fillFrames") : t("gallery.toolbar.showWholeImages");
  const foldActions = folded("actions");
  const moreItems: CxItem[] = [
    { label: t("gallery.toolbar.showMetadata"), checked: props.captions, onSelect: props.onCaptions },
    ...(folded("view")
      ? [
          { label: proportionsLabel, onSelect: props.onProportions } satisfies CxItem,
          ...(props.filter ? [{ key: "filter", label: t("gallery.toolbar.filter"), icon: "filter", tip: props.filter.label, submenu: props.filter.items } satisfies CxItem] : []),
        ]
      : []),
    ...(folded("zoom") ? [
      { kind: "separator", key: "zoom" } as const,
      { label: t("gallery.zoom.smallerTiles"), icon: "minus", disabled: !props.canSmaller, onSelect: () => props.onStep(-1) },
      { label: t("gallery.zoom.largerTiles"), icon: "plus", disabled: !props.canLarger, onSelect: () => props.onStep(1) },
    ] : []),
    ...(folded("info") && props.hasInfo
      ? [
          { kind: "separator", key: "info-sep" } as const,
          { key: "info", label: t("gallery.info.label"), icon: "info", disabled: !props.hasItem, onSelect: () => props.onInfo(true) } satisfies CxItem,
        ]
      : []),
    // The selected item's actions, the same list as its tile's menu: those of the capsule only once
    // it has folded away. Without one, the folded capsule's, dim.
    ...(props.hasItem
      ? (() => {
          const shown = props.actions.filter((a) => !a.primary || (foldActions && primary.includes(a)));
          return shown.length ? [{ kind: "separator", key: "item-sep" } as CxItem, ...actionRows(shown, "item:")] : [];
        })()
      : foldActions && primary.length
        ? [
            { kind: "separator" } as CxItem,
            ...primary.map((a): CxItem => ({ key: a.id, label: a.label, icon: a.icon, disabled: true, onSelect: a.onSelect })),
          ]
        : []),
    ...(props.more?.length ? [{ kind: "separator" } as CxItem, ...props.more] : []),
  ];

  const itemCapsule = (infoRef: RefObject<HTMLButtonElement | null>, folding: boolean) =>
    props.hasInfo || primary.length ? (
      <Capsule label={t("gallery.toolbar.itemGroup")} className={`gl-item-capsule ${props.hasInfo ? "has-info" : ""}`}>
        {props.hasInfo && (
          <IconButton
            buttonRef={infoRef}
            icon="info"
            label={t("gallery.info.label")}
            disabled={!props.hasItem}
            expanded={props.infoOpen && mode === (infoRef === gridInfo ? "grid" : "detail")}
            onClick={() => props.onInfo(!props.infoOpen)}
          />
        )}
        {primary.map((a) => (
          <IconButton key={a.id} icon={a.icon} label={a.label} className={folding ? "gl-foldable" : ""} disabled={a.disabled || !props.hasItem} onIntent={a.onIntent} onClick={a.onSelect} />
        ))}
      </Capsule>
    ) : null;

  // Folded into «…», the info button has no box: what it says opens from «…» itself.
  const infoAnchor = mode === "grid" ? (folded("info") ? gridMore.current : gridInfo.current) : detailInfo.current;

  return (
    <div className={`gl-bar is-${mode}`}>
      <div className="gl-bar-ground" aria-hidden="true" />
      <div ref={gridRow} className={`gl-bar-row gl-bar-grid ${mode === "grid" ? "is-active" : ""}`} inert={mode !== "grid"} data-fold={folds.join(" ")}>
        {props.onUp && (
          <Capsule className="gl-up">
            <IconButton icon="left" label={props.onUp.label ?? t("common.back")} tip={props.onUp.label ?? t("common.back")} onClick={props.onUp.onSelect} />
          </Capsule>
        )}
        <div className="gl-title-block">
          <div className="gl-title">{props.title}</div>
          {props.dates && <div className="gl-dates">{props.dates}</div>}
        </div>
        <div className="gl-controls">
          {props.primaryAction && (
            <button
              type="button"
              className={`gl-capsule gl-primary-action ${props.primaryAction.icon ? "has-icon" : ""}`}
              aria-label={props.primaryAction.label}
              data-tip={props.primaryAction.label}
              disabled={props.primaryAction.disabled}
              onClick={props.primaryAction.onSelect}
            >
              {props.primaryAction.icon && <Icon name={props.primaryAction.icon} />}
              <span className="gl-primary-label">{props.primaryAction.label}</span>
            </button>
          )}
          <ZoomSteps canSmaller={props.canSmaller} canLarger={props.canLarger} onStep={props.onStep} />
          {segments && (
            <>
              {!forceSegments && <Segmented {...segments} />}
              <button
                type="button"
                className="gl-capsule gl-segment-picker"
                aria-haspopup="menu"
                aria-expanded={menu?.kind === "segments"}
                aria-label={pickerLabel}
                data-tip={pickerLabel}
                onClick={(event) => toggleMenu("segments", event.currentTarget)}
              >
                <span>{current?.label ?? segments.label}</span>
                <Icon name="down" />
              </button>
            </>
          )}
          <Capsule label={t("gallery.toolbar.viewGroup")} className="gl-view-capsule">
            <IconButton
              className="gl-shape-button"
              glyph={<ProportionsGlyph proportions={props.proportions} />}
              label={proportionsLabel}
              onClick={props.onProportions}
            />
            {props.filter && (
              <IconButton
                className="gl-filter-button"
                icon="filter"
                label={props.filter.label}
                marked={props.filter.active}
                expanded={menu?.kind === "filter"}
                onClick={(e) => toggleMenu("filter", e.currentTarget)}
              />
            )}
            <IconButton
              buttonRef={gridMore}
              icon="more"
              label={t("gallery.toolbar.more")}
              // The filter folded into «…» still says that something is filtered.
              marked={folded("view") && !!props.filter?.active}
              expanded={menu?.kind === "more"}
              onClick={(e) => toggleMenu("more", e.currentTarget)}
            />
          </Capsule>
          {itemCapsule(gridInfo, true)}
          {props.search && <SearchField {...props.search} />}
        </div>
      </div>
      <div className={`gl-bar-row gl-bar-detail ${mode === "detail" ? "is-active" : ""}`} inert={mode !== "detail"}>
        <div className="gl-detail-left">
          <Capsule>
            <IconButton icon="left" label={t("common.back")} tip={t("common.back")} onClick={props.onBack} />
          </Capsule>
          {props.zoom && <ZoomSlider {...props.zoom} />}
        </div>
        <div className="gl-heading">
          <div className="gl-heading-title">{props.heading?.title ?? ""}</div>
          {props.heading?.subtitle && <div className="gl-heading-subtitle">{props.heading.subtitle}</div>}
        </div>
        <div className="gl-detail-right">{itemCapsule(detailInfo, false)}</div>
      </div>
      {menu && (
        <CxMenu
          anchor={menu.anchor}
          label={menu.kind === "more" ? t("gallery.toolbar.more") : (menu.kind === "segments" ? segments?.label : props.filter?.label) ?? t("gallery.toolbar.filter")}
          align={menu.kind === "segments" ? "start" : "end"}
          items={menu.kind === "more" ? moreItems : menu.kind === "segments" ? segmentItems() : (props.filter?.items ?? [])}
          onClose={() => setMenu(null)}
        />
      )}
      {props.infoOpen && infoAnchor && props.infoContent && (
        <Popover anchor={infoAnchor} label={t("gallery.info.label")} width={280} placement="below" className="gl-info-popover" onClose={() => props.onInfo(false)}>
          {props.infoContent}
        </Popover>
      )}
    </div>
  );
}
