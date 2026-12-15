/**
 * The gallery's toolbar (docs/galleria.md, «La barra»): one row 52 px high floating over the top
 * of the pane, the grid scrolling beneath it blurred and faded. Two arrangements of it, cross-faded
 * in SWAP_MS: the grid's (title and dates, then zoom, segments, view, item and search capsules at
 * the right) and the detail's (back and zoom slider at the left, the heading in the centre, the item
 * capsule at the right). Positions measured on Photos (`03-toolbar-griglia-e-dettaglio.jpg`).
 */
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { CxMenu, type CxItem } from "../CxMenu";
import { useT } from "../i18n";
import { Popover } from "../Popover";
import { Icon } from "../ui";
import { Capsule, IconButton, ProportionsGlyph, SearchField, Segmented, ZoomSlider, ZoomSteps } from "./controls";
import { FOLD } from "./layout";
import { actionRows, type GalleryAction, type GalleryProps, type Proportions } from "./types";

export interface GalleryToolbarProps {
  mode: "grid" | "detail";
  title: string;
  /** The dates of what is in view. */
  dates: string;
  /** The pane's width: which pieces have moved into «…» (the row itself gives way by container queries). */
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

/** The row not in use is `inert` (out of reach and of assistive technology alike): `aria-hidden` on it would hide a button that still has focus while the rows swap. */
export function GalleryToolbar(props: GalleryToolbarProps) {
  const t = useT();
  const { mode, width, segments } = props;
  const [menu, setMenu] = useState<{ kind: MenuKind; anchor: HTMLElement } | null>(null);
  const gridInfo = useRef<HTMLButtonElement>(null);
  const detailInfo = useRef<HTMLButtonElement>(null);
  const primary = props.actions.filter((a) => a.primary).slice(0, PRIMARY_MAX);
  const foldActions = width > 0 && width < FOLD.actions;
  const foldShape = width > 0 && width < FOLD.shape;
  const foldZoom = segments?.menuBelow !== undefined && width > 0 && width < 520;
  const foldSegments = segments?.menuBelow !== undefined && width < segments.menuBelow;
  const current = foldSegments ? segments?.options.find((o) => o.value === segments.value) : undefined;
  const pickerLabel = current ? `${segments?.label} · ${current.label}` : segments?.label;
  const segmentItems = (): CxItem[] => segments?.options.map((option) => ({
    key: option.value,
    label: option.label,
    checked: option.value === segments.value,
    radio: true,
    shortcut: option.count?.toString(),
    onSelect: () => segments.onChange(option.value),
  })) ?? [];

  const toggleMenu = (kind: MenuKind, anchor: HTMLElement) => setMenu((m) => (m?.kind === kind ? null : { kind, anchor }));
  const proportionsLabel = props.proportions === "fit" ? t("gallery.toolbar.fillFrames") : t("gallery.toolbar.showWholeImages");
  const moreItems: CxItem[] = [
    { label: t("gallery.toolbar.showMetadata"), checked: props.captions, onSelect: props.onCaptions },
    ...(foldShape ? [{ label: proportionsLabel, onSelect: props.onProportions } satisfies CxItem] : []),
    ...(foldZoom ? [
      { kind: "separator", key: "zoom" } as const,
      { label: t("gallery.zoom.smallerTiles"), icon: "minus", disabled: !props.canSmaller, onSelect: () => props.onStep(-1) },
      { label: t("gallery.zoom.largerTiles"), icon: "plus", disabled: !props.canLarger, onSelect: () => props.onStep(1) },
    ] : []),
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
      <Capsule label={t("gallery.toolbar.itemGroup")} className="gl-item-capsule">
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

  const infoAnchor = mode === "grid" ? gridInfo.current : detailInfo.current;

  return (
    <div className={`gl-bar is-${mode}`}>
      <div className="gl-bar-ground" aria-hidden="true" />
      <div className={`gl-bar-row gl-bar-grid ${mode === "grid" ? "is-active" : ""}`} inert={mode !== "grid"}>
        {props.onUp && (
          <Capsule className="gl-back gl-up">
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
              className="gl-capsule gl-primary-action"
              aria-label={props.primaryAction.label}
              data-tip={props.primaryAction.label}
              disabled={props.primaryAction.disabled}
              onClick={props.primaryAction.onSelect}
            >
              {props.primaryAction.icon && <Icon name={props.primaryAction.icon} />}
              <span className="gl-primary-label">{props.primaryAction.label}</span>
            </button>
          )}
          {!foldZoom && <ZoomSteps canSmaller={props.canSmaller} canLarger={props.canLarger} onStep={props.onStep} />}
          {segments && (foldSegments ? (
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
          ) : <Segmented {...segments} />)}
          <Capsule label={t("gallery.toolbar.viewGroup")} className="gl-view-capsule">
            <IconButton
              className="gl-shape-button"
              glyph={<ProportionsGlyph proportions={props.proportions} />}
              label={proportionsLabel}
              onClick={props.onProportions}
            />
            {props.filter && (
              <IconButton
                icon="filter"
                label={props.filter.label}
                marked={props.filter.active}
                expanded={menu?.kind === "filter"}
                onClick={(e) => toggleMenu("filter", e.currentTarget)}
              />
            )}
            <IconButton icon="more" label={t("gallery.toolbar.more")} expanded={menu?.kind === "more"} onClick={(e) => toggleMenu("more", e.currentTarget)} />
          </Capsule>
          {itemCapsule(gridInfo, true)}
          {props.search && <SearchField {...props.search} />}
        </div>
      </div>
      <div className={`gl-bar-row gl-bar-detail ${mode === "detail" ? "is-active" : ""}`} inert={mode !== "detail"}>
        <div className="gl-detail-left">
          <Capsule className="gl-back">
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
