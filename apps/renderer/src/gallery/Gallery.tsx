/**
 * The gallery (docs/galleria.md): one way to show many things as pictures, modelled on Photos for
 * macOS. This is its container: it holds the view's state (cell size, proportions, captions, the
 * selection, the item open), keeps it by tab, and wires the grid, the toolbar and the detail.
 *
 * Opening (`09-apertura-33ms.jpg`): the detail mounts over the grid with its stage hidden, the
 * tile's picture flies to the stage's fitted box while the grid fades out and the toolbar swaps;
 * landed, the stage shows and its content renders settled. Closing (`10-chiusura-33ms.jpg`) is the
 * reverse, into the tile scrolled into view behind, the ring showing on landing.
 */
import { IllustratedEmpty } from "../EmptyState";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import type { CxItem } from "../CxMenu";
import { useT } from "../i18n";
import { readView, writeView } from "../tabView";
import { Icon } from "../ui";
import { fly, type FlightRun } from "./flight";
import { GalleryGrid, type GalleryGridHandle } from "./GalleryGrid";
import { GalleryInfoPanel } from "./GalleryInfoPanel";
import { GalleryStage, type GalleryStageHandle, type StageView } from "./GalleryStage";
import { GalleryToolbar } from "./GalleryToolbar";
import { arrange, columnsFor, datesLabel, DEFAULT_CELL, momentLabel, stepColumns } from "./layout";
import { HERO_EASING, HERO_MS, reducedMotion, SWAP_MS } from "./motion";
import { actionRows, type GalleryAction, type GalleryItem, type GalleryProps, type Proportions } from "./types";
import "./gallery.css";

/** The detail's keys: how far an arrow pans a zoomed content, how much «+» and «−» zoom. */
export const PAN_STEP = 40;
export const ZOOM_FACTOR = 1.25;

type Phase = "grid" | "opening" | "open" | "closing";

const keptNumber = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

function emptyIllustration(icon: string) {
  switch (icon) {
    case "artifacts":
    case "codexCanvas":
      return "artifacts";
    case "image":
      return "media";
    case "codexWidget":
      return "widgets";
  }
}

export function Gallery<T extends GalleryItem>(props: GalleryProps<T>) {
  const t = useT();
  const { keep, detail, empty } = props;
  const emptyKind = emptyIllustration(empty.icon);
  const emptyTitle = props.narrowed && empty.filtered ? empty.filtered : empty.title;
  const list = props.items ?? [];
  const [kept] = useState(() => readView(keep));
  const [cell, setCell] = useState(() => keptNumber(kept?.cell) ?? DEFAULT_CELL);
  const [proportions, setProportions] = useState<Proportions>(() => (kept?.proportions === "square" ? "square" : "fit"));
  const [captions, setCaptions] = useState(() => kept?.captions === true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(() => (detail && typeof kept?.open === "string" ? kept.open : null));
  const [detailPhase, setPhase] = useState<Phase>(openId === null ? "grid" : "open");
  const restoringOpen = useRef(openId !== null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [inView, setInView] = useState({ start: 0, end: 0 });
  const [view, setView] = useState<StageView>({ scale: 1, min: 1, max: 1 });
  const [infoOpen, setInfoOpen] = useState(false);
  const naturals = useRef(new Map<string, { width: number; height: number }>());
  const [, setNaturalsSeen] = useState(0);
  const naturalsFrame = useRef(0);

  const root = useRef<HTMLDivElement>(null);
  const grid = useRef<GalleryGridHandle>(null);
  const stage = useRef<GalleryStageHandle>(null);
  const heroLayer = useRef<HTMLDivElement>(null);
  const detailLayer = useRef<HTMLDivElement>(null);
  const flight = useRef<FlightRun | null>(null);
  const pendingOpen = useRef<{ from: DOMRect; node: HTMLElement; radius: number } | null>(null);

  const indexOf = useMemo(() => new Map(list.map((item, i) => [item.id, i])), [list]);
  const selected = selectedId !== null ? (indexOf.get(selectedId) ?? -1) : -1;
  const openIndex = openId !== null ? (indexOf.get(openId) ?? -1) : -1;
  const openItem = openIndex >= 0 ? list[openIndex] : undefined;
  const phase = openItem ? detailPhase : "grid";
  const { onVisible } = props;
  useEffect(() => {
    if (!onVisible || phase !== "grid" || inView.end <= inView.start) return;
    const timer = setTimeout(() => onVisible(list.slice(inView.start, inView.end)), 150);
    return () => clearTimeout(timer);
  }, [onVisible, phase, list, inView]);

  const columns = size.width > 0 ? columnsFor(size.width, cell) : 0;
  const arrangement = useMemo(
    () => (size.width > 0 ? arrange(size.width, columns, proportions, captions, list.length) : null),
    [size.width, columns, proportions, captions, list.length],
  );

  const aspect = useCallback((item: T) => {
    if (item.width && item.height) return item.width / item.height;
    const seen = naturals.current.get(item.id);
    return seen ? seen.width / seen.height : undefined;
  }, []);
  const onNatural = useCallback((id: string, width: number, height: number) => {
    const seen = naturals.current.get(id);
    if (seen && seen.width === width && seen.height === height) return;
    naturals.current.set(id, { width, height });
    if (!naturalsFrame.current)
      naturalsFrame.current = requestAnimationFrame(() => {
        naturalsFrame.current = 0;
        setNaturalsSeen((n) => n + 1);
      });
  }, []);
  useEffect(() => () => cancelAnimationFrame(naturalsFrame.current), []);

  // ————— Size, proportions, captions —————
  const step = useCallback(
    (direction: 1 | -1, pointer?: { x: number; y: number }) => {
      if (phase !== "grid" || !size.width) return;
      const next = stepColumns(size.width, columns, direction);
      if (!next) return;
      grid.current?.capture({ pointer });
      const preferred = Math.round(next.cell * 10) / 10;
      setCell(preferred);
      writeView(keep, { cell: preferred });
    },
    [phase, size.width, columns, keep],
  );
  const toggleProportions = () => {
    grid.current?.capture({ ease: true });
    const next = proportions === "fit" ? "square" : "fit";
    setProportions(next);
    writeView(keep, { proportions: next });
  };
  const toggleCaptions = () => {
    grid.current?.capture({ ease: true });
    setCaptions(!captions);
    writeView(keep, { captions: !captions });
  };

  // ————— Items that go away —————
  const moreToRestore = props.paging?.done === false ? props.paging.more : undefined;
  useEffect(() => {
    if (props.items === null) return;
    if (selectedId !== null && !indexOf.has(selectedId)) setSelectedId(null);
    if (openItem) restoringOpen.current = false;
    if (openId === null || openItem) return;
    // On reopen, a widget missing from the first page may still be in the next one.
    if (restoringOpen.current && moreToRestore) {
      moreToRestore();
      return;
    }
    restoringOpen.current = false;
    flight.current?.cancel();
    flight.current = null;
    setOpenId(null);
    setPhase("grid");
    writeView(keep, { open: null });
  }, [props.items, indexOf, selectedId, openId, openItem, moreToRestore, keep]);

  // ————— Opening and closing —————
  const open = (index: number) => {
    const item = list[index];
    if (!item || phase !== "grid") return;
    // The panel's own way in (a canvas's album): no detail.
    if (props.onOpenItem?.(item) === true) return;
    if (!detail) return;
    restoringOpen.current = false;
    setSelectedId(item.id);
    setInfoOpen(false);
    setOpenId(item.id);
    setView({ scale: 1, min: 1, max: 1 });
    writeView(keep, { open: item.id });
    const picture = reducedMotion() ? null : grid.current?.picture(index);
    if (!picture || !arrangement) {
      setPhase("open");
      return;
    }
    pendingOpen.current = { from: picture.getBoundingClientRect(), node: flyingCopy(picture), radius: arrangement.radius };
    setPhase("opening");
  };

  useLayoutEffect(() => {
    if (phase !== "opening") return;
    const pending = pendingOpen.current;
    pendingOpen.current = null;
    const to = stage.current?.fittedRect();
    const layer = heroLayer.current;
    if (!pending || !to || !layer) {
      setPhase("open");
      return;
    }
    const run = fly({ layer, picture: pending.node, from: pending.from, to, radius: { from: pending.radius, to: 0 } });
    flight.current = run;
    // Landed: the stage shows in the same frame the copy goes (a render later would leave a frame with neither).
    void run.finished.then(() => {
      if (flight.current !== run) return;
      flight.current = null;
      flushSync(() => setPhase("open"));
    });
  }, [phase]);

  // Landed: the keys go to the detail.
  useEffect(() => {
    if (phase === "open" && !root.current?.querySelector(".gl-bar")?.contains(document.activeElement)) detailLayer.current?.focus({ preventScroll: true });
  }, [phase, openId]);

  const close = () => {
    if ((phase !== "open" && phase !== "opening") || openId === null) return;
    flight.current?.cancel();
    flight.current = null;
    const id = openId,
      index = openIndex;
    setSelectedId(id);
    setInfoOpen(false);
    writeView(keep, { open: null });
    const from = reducedMotion() ? null : stage.current?.contentRect();
    const layer = heroLayer.current;
    let picture: HTMLElement | null = null;
    if (from && layer && index >= 0) {
      grid.current?.reveal(index);
      picture = grid.current?.picture(index) ?? null;
    }
    if (!from || !layer || !picture || !arrangement) {
      setPhase("grid");
      setOpenId(null);
      requestAnimationFrame(() => grid.current?.focus(index));
      return;
    }
    const run = fly({ layer, picture: flyingCopy(picture), from, to: picture.getBoundingClientRect(), radius: { from: 0, to: arrangement.radius } });
    flight.current = run;
    setPhase("closing");
    void run.finished.then(() => {
      if (flight.current !== run) return;
      flight.current = null;
      flushSync(() => {
        setPhase("grid");
        setOpenId(null);
      });
      grid.current?.focus(index);
    });
  };

  useEffect(() => () => flight.current?.cancel(), []);

  /** The next (1) or previous (-1) item in the detail: instant, a short fade. */
  const go = (direction: 1 | -1) => {
    if (phase !== "open" || openIndex < 0) return;
    const next = list[openIndex + direction];
    if (!next) return;
    setOpenId(next.id);
    setSelectedId(next.id);
    setView({ scale: 1, min: 1, max: 1 });
    writeView(keep, { open: next.id });
  };

  const zoomed = view.scale > 1.001;
  const zoomTo = (scale: number) => stage.current?.zoomTo(Math.min(view.max, Math.max(Math.min(1, view.min), scale)));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // A level up (a canvas's album): Escape with nothing selected, outside a field. The grid takes
    // Escape first when a tile is selected.
    if (phase === "grid") {
      if (event.key !== "Escape" || !props.onBack || selectedId !== null || event.defaultPrevented) return;
      if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
      if ((event.target as Element).closest?.("input, textarea, [contenteditable]")) return;
      event.preventDefault();
      event.stopPropagation();
      props.onBack.onSelect();
      return;
    }
    if (phase !== "open" && phase !== "opening") return;
    if (event.metaKey || event.altKey || event.ctrlKey) return;
    if ((event.target as Element).closest?.("input, textarea, [contenteditable], [role=slider]")) return;
    const canZoom = !!detail?.zoom;
    switch (event.key) {
      case "Escape":
        close();
        break;
      case "ArrowLeft":
        if (zoomed) stage.current?.panBy(PAN_STEP, 0);
        else go(-1);
        break;
      case "ArrowRight":
        if (zoomed) stage.current?.panBy(-PAN_STEP, 0);
        else go(1);
        break;
      case "ArrowUp":
        if (!zoomed) return;
        stage.current?.panBy(0, PAN_STEP);
        break;
      case "ArrowDown":
        if (!zoomed) return;
        stage.current?.panBy(0, -PAN_STEP);
        break;
      case "0":
        if (!canZoom) return;
        zoomTo(1);
        break;
      case "+":
      case "=":
        if (!canZoom) return;
        zoomTo(view.scale * ZOOM_FACTOR);
        break;
      case "-":
        if (!canZoom) return;
        zoomTo(Math.max(1, view.scale / ZOOM_FACTOR));
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  // ————— The toolbar's matter —————
  const inDetail = (phase === "opening" || phase === "open") && !!openItem;
  const current = inDetail ? openItem : selected >= 0 ? list[selected] : undefined;
  const actions: GalleryAction[] = useMemo(() => {
    if (inDetail && current) return [...(props.actions?.(current) ?? []), ...(detail?.actions?.(current) ?? [])];
    if (!props.actions) return [];
    if (current) return props.actions(current);
    // Nothing selected: the same buttons, dim, so the row does not change shape.
    return list[0] ? props.actions(list[0]).map((a) => ({ ...a, disabled: true })) : [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.actions, detail?.actions, inDetail, current, list[0]]);
  useEffect(() => {
    if (!current && infoOpen) setInfoOpen(false);
  }, [current, infoOpen]);
  const dates = useMemo(() => datesLabel(list.slice(inView.start, inView.end).map((i) => i.createdAt)), [list, inView, t]);
  const heading = (() => {
    if (!openItem) return undefined;
    const own = detail?.heading?.(openItem);
    return {
      title: own?.title ?? (openItem.createdAt !== undefined ? momentLabel(openItem.createdAt) : openItem.title),
      subtitle: own?.subtitle ?? t("gallery.detail.position", { current: openIndex + 1, total: list.length }),
    };
  })();

  const menu = (index: number): CxItem[] => {
    const item = list[index];
    if (!item) return [];
    const own = props.actions?.(item) ?? [];
    const rows: CxItem[] = [];
    if (detail || props.onOpenItem) rows.push({ key: "open", label: t("common.open"), icon: "expand", onSelect: () => open(index) });
    if (own.length) {
      if (rows.length) rows.push({ kind: "separator", key: "s1" });
      rows.push(...actionRows(own));
    }
    if (props.info) {
      if (rows.length) rows.push({ kind: "separator", key: "s2" });
      rows.push({
        key: "info",
        label: t("gallery.info.label"),
        icon: "info",
        onSelect: () => {
          setSelectedId(item.id);
          setInfoOpen(true);
        },
      });
    }
    return rows;
  };

  const natural = openItem
    ? openItem.width && openItem.height
      ? { width: openItem.width, height: openItem.height }
      : (naturals.current.get(openItem.id) ?? { width: 1000, height: 1000 })
    : null;

  return (
    <div
      ref={root}
      className={`gl-root ${inDetail ? "is-detail" : ""} is-${phase}`}
      aria-label={props.label}
      role="region"
      style={{ "--gl-hero-ms": `${HERO_MS}ms`, "--gl-hero-ease": HERO_EASING, "--gl-swap-ms": `${SWAP_MS}ms` } as CSSProperties}
      onKeyDown={onKeyDown}
    >
      <div className="gl-grid-layer" inert={inDetail || undefined}>
        <GalleryGrid
          ref={grid}
          label={props.label}
          items={list}
          arrangement={props.items === null ? null : arrangement}
          viewport={size.height}
          keep={keep}
          thumb={props.thumb}
          caption={props.caption}
          aspect={aspect}
          onNatural={onNatural}
          selected={selected}
          onSelect={(i) => setSelectedId(i >= 0 ? (list[i]?.id ?? null) : null)}
          onOpen={detail || props.onOpenItem ? open : undefined}
          drag={props.drag}
          pinned={props.pinned}
          menu={menu}
          onStep={step}
          onSize={(width, height) => setSize((s) => (s.width === width && s.height === height ? s : { width, height }))}
          onInView={(start, end) => setInView({ start, end })}
          ring={phase === "grid"}
          away={phase === "opening" || phase === "closing" ? (phase === "opening" ? openIndex : selected) : undefined}
          count={props.count}
          paging={props.paging}
          empty={
            <div className="gl-empty">
              {emptyKind ? (
                <IllustratedEmpty kind={emptyKind} title={emptyTitle} text={empty.text} filtered={props.narrowed} />
              ) : (
                <>
                  <Icon name={empty.icon} />
                  <strong>{emptyTitle}</strong>
                  <span>{empty.text}</span>
                </>
              )}
            </div>
          }
        />
      </div>
      {detail && openItem && natural && phase !== "grid" && (
        <div ref={detailLayer} className="gl-detail" tabIndex={-1} aria-label={openItem.title} hidden={phase === "closing" || undefined}>
          <div className="gl-detail-item" key={openItem.id}>
            <GalleryStage
              ref={stage}
              width={natural.width}
              height={natural.height}
              zoomable={!!detail.zoom}
              hidden={phase !== "open"}
              onView={setView}
              onDismiss={close}
              onStep={go}
            >
              {detail.render(openItem, { settled: phase === "open" })}
            </GalleryStage>
          </div>
        </div>
      )}
      <div className="gl-hero-layer" ref={heroLayer} aria-hidden="true" />
      <GalleryToolbar
        mode={inDetail ? "detail" : "grid"}
        title={props.title}
        dates={props.subtitle ?? dates}
        width={size.width}
        canSmaller={!!size.width && !!stepColumns(size.width, columns, -1)}
        canLarger={!!size.width && !!stepColumns(size.width, columns, 1)}
        onStep={(d) => step(d)}
        segments={props.segments}
        search={props.search}
        filter={props.filter}
        more={props.more}
        proportions={proportions}
        onProportions={toggleProportions}
        captions={captions}
        onCaptions={toggleCaptions}
        hasInfo={!!props.info}
        actions={actions}
        hasItem={!!current}
        infoOpen={infoOpen}
        onInfo={setInfoOpen}
        infoContent={current && props.info ? <GalleryInfoPanel info={props.info(current)} /> : null}
        heading={heading}
        zoom={detail?.zoom && view.max > 1 ? { scale: view.scale, max: view.max, onZoom: zoomTo } : undefined}
        onBack={close}
        onUp={props.onBack}
        primaryAction={props.primaryAction}
      />
    </div>
  );
}

/** A copy of a tile's picture that a flight can resize freely: its thumb fills it, cropped. */
function flyingCopy(picture: HTMLElement): HTMLElement {
  const node = picture.cloneNode(true) as HTMLElement;
  node.removeAttribute("style");
  node.className = "gl-pic-copy";
  const thumb = node.querySelector<HTMLElement>(".gl-thumb");
  if (thumb) thumb.style.cssText = "position:absolute;inset:0;width:100%;height:100%;transform:none";
  return node;
}
