/**
 * The gallery's grid (docs/galleria.md, «La griglia»): square cells absolutely placed in a sizer
 * inside one scroller, mounted by rows (the rows in view and one viewport above and below), one
 * selection with a ring hugging the picture, the keyboard, the pinch, the tile's menu and the count
 * at the end.
 *
 * A change of arrangement (a size step, the proportions, the captions) is drawn as Photos draws it
 * (`07-zoom-scatto-33ms-per-riquadro.jpg`): old and new arrangement both on screen, scaled in step
 * around an anchor (layout.ts `planChange`). Every tile carries its own static deltas as custom
 * properties; ONE progress `--p` written on the sizer each frame drives all their transforms and
 * opacities through `calc()` (gallery.css): a frame costs one style write and no layout. The tiles
 * that leave are copies of the old tiles' DOM in a layer of the sizer, removed at the end.
 */
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { CxMenu, type CxItem } from "../CxMenu";
import { useT } from "../i18n";
import { Icon } from "../ui";
import { artifactsHere, startArtifactDrag, untilDragEnds } from "../artifactDrag";
import { useKeptScroll } from "../tabView";
import {
  anchoredScroll,
  at,
  BAR_HEIGHT,
  cellRect,
  chooseAnchor,
  easeInOut,
  FOOTER_HEIGHT,
  motionOf,
  motionVars,
  mountedRows,
  pictureRect,
  planChange,
  thumbRect,
  tilesBetween,
  tilesInView,
  type Arrangement,
  type Before,
  type ChangePlan,
  type Rect,
  type TileMotion,
} from "./layout";
import { PROPORTIONS_MS, reducedMotion, spring, SPRING_MS } from "./motion";
import type { GalleryItem, GalleryProps } from "./types";

/** A pinch (a `wheel` with `ctrlKey`): magnification is exp(sum of −deltaY × PINCH_GAIN). */
export const PINCH_GAIN = 0.01;
/** At this magnification (or its inverse) the pinch takes one step. */
export const PINCH_STEP = 1.18;
/** After a step, pinch input is ignored this long: one gesture cannot run through every level at once. */
export const PINCH_REST_MS = 140;
/** A pause this long in the pinch starts its sum again. */
export const PINCH_PAUSE_MS = 200;
/** The end of the grid within this many px asks the next page. */
export const PAGING_MARGIN = 600;
/** The selection ring's width, and how much rounder it is than the picture. */
export const RING_WIDTH = 3.5;
export const RING_RADIUS = 3;

export interface GalleryGridHandle {
  /**
   * Called just before the arrangement changes in a way that should move: what is on screen now
   * (mid-change too) is kept, and the next arrangement grows out of it. `pointer` (viewport
   * coordinates of the scroller) anchors the change at the tile under it; `ease` uses the
   * proportions' ease instead of the spring.
   */
  capture(hint?: { pointer?: { x: number; y: number }; ease?: boolean }): void;
  /** Scrolls instantly so that tile `index` is in view, and mounts it now. */
  reveal(index: number): void;
  /** The picture box of tile `index`, when it is mounted. */
  picture(index: number): HTMLElement | null;
  focus(index: number): void;
}

export interface GalleryGridProps<T extends GalleryItem> {
  ref?: Ref<GalleryGridHandle>;
  label: string;
  items: readonly T[];
  /** Null until the pane is measured. */
  arrangement: Arrangement | null;
  viewport: number;
  keep?: string;
  thumb: GalleryProps<T>["thumb"];
  caption?: GalleryProps<T>["caption"];
  /** A picture's proportions (width ÷ height) when known. */
  aspect: (item: T) => number | undefined;
  /** An image in a tile loaded: its natural size. */
  onNatural?: (id: string, width: number, height: number) => void;
  /** The selected tile's index, or -1. */
  selected: number;
  onSelect: (index: number) => void;
  /** Absent: tiles open nothing. */
  onOpen?: (index: number) => void;
  /** Tiles that drag out as a pointer to their item (GalleryProps `drag`). */
  drag?: GalleryProps<T>["drag"];
  /** Tiles drawn as pinned (GalleryProps `pinned`). */
  pinned?: GalleryProps<T>["pinned"];
  /** The tile's menu (after it is selected). */
  menu?: (index: number) => CxItem[];
  onStep: (direction: 1 | -1, pointer?: { x: number; y: number }) => void;
  onSize: (width: number, height: number) => void;
  /** The tiles in view below the toolbar changed. */
  onInView?: (start: number, end: number) => void;
  /** Whether the selection ring shows (not while an item flies). */
  ring?: boolean;
  /** The tile whose picture is away (flying): drawn empty. */
  away?: number;
  count?: GalleryProps<T>["count"];
  paging?: GalleryProps<T>["paging"];
  /** Shown in place of the tiles when there are none. */
  empty?: ReactNode;
}

interface Active {
  plan: ChangePlan;
  after: Arrangement;
  start: number;
  ease: boolean;
}

const reshaping = (active: Active | null) => !!active && active.plan.proportionsFrom !== active.after.proportions;

export function GalleryGrid<T extends GalleryItem>(props: GalleryGridProps<T>) {
  const t = useT();
  const { arrangement: a, items, viewport, selected } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const sizer = useRef<HTMLDivElement>(null);
  const leavingLayer = useRef<HTMLDivElement>(null);
  // The first render mounts the rows at the top; the layout effects then follow the real scroll.
  const [range, setRange] = useState(() => (a ? mountedRows(a, 0, viewport) : { first: 0, last: 0 }));
  const [active, setActive] = useState<Active | null>(null);
  // The tile's menu holds its ITEM (by id), never its place: a list that re-sorts while it is open
  // (a pin, an agent's edit, a push) leaves its rows and actions on the item that was clicked, and an
  // item that leaves the list closes it.
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const activeRef = useRef<Active | null>(null);
  activeRef.current = active;
  const progress = useRef(1);
  const frame = useRef(0);
  const shown = useRef<Arrangement | null>(null);
  const snapshot = useRef<{ before: Before; clones: Map<number, HTMLElement>; pointer?: { x: number; y: number }; ease: boolean; at: number } | "instant" | null>(null);
  const leavingMotion = useRef(new WeakMap<Element, { m: TileMotion; scrollTop: number }>());
  const focusWanted = useRef(-1);
  const [dragging, setDragging] = useState<string | null>(null);
  const inView = useRef({ start: -1, end: -1 });
  const askedAt = useRef(-1);

  const keptScroll = useKeptScroll(props.keep, scroller, !!a && items.length > 0, !props.paging || props.paging.done);

  // ————— Measure —————
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const tell = () => latest.current.onSize(el.clientWidth, el.clientHeight);
    tell();
    const observer = new ResizeObserver(tell);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // ————— What is mounted, what is in view, the next page —————
  const follow = useCallback(() => {
    const el = scroller.current;
    const arr = shown.current;
    if (!el || !arr) return;
    const top = el.scrollTop,
      vp = el.clientHeight;
    const next = mountedRows(arr, top, vp);
    setRange((r) => (r.first === next.first && r.last === next.last ? r : next));
    const view = tilesInView(arr, top, vp);
    if (view.start !== inView.current.start || view.end !== inView.current.end) {
      inView.current = view;
      latest.current.onInView?.(view.start, view.end);
    }
    const paging = latest.current.paging;
    const count = latest.current.items.length;
    if (paging && !paging.done && top + vp >= arr.height - PAGING_MARGIN && askedAt.current !== count) {
      askedAt.current = count;
      paging.more();
    }
  }, []);

  const onScroll = useCallback(() => {
    follow();
    keptScroll();
  }, [follow, keptScroll]);

  // ————— A change of arrangement —————
  const stop = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    progress.current = 1;
    leavingLayer.current?.replaceChildren();
    sizer.current?.style.removeProperty("--p");
  }, []);

  /** What is on screen now: at rest, the arrangement; mid-change, where each tile is at this instant. */
  const onScreen = (arr: Arrangement): Before | null => {
    const el = scroller.current;
    if (!el) return null;
    const top = el.scrollTop,
      vp = el.clientHeight;
    const run = activeRef.current;
    if (run && progress.current < 1 && run.after === arr) {
      const p = progress.current;
      const drift = top - run.plan.scrollTop;
      const rect = (i: number) => {
        const r = at(motionOf(run.plan, run.after, i), p).rect;
        return { ...r, y: r.y - drift };
      };
      const visible = [...(sizer.current?.querySelectorAll<HTMLElement>(".gl-tiles > .gl-tile[data-index]") ?? [])]
        .map((n) => Number(n.dataset.index))
        .filter((i) => {
          const r = rect(i);
          return r.y + r.h > 0 && r.y < vp;
        });
      return { visible, rect, opacity: (i) => at(motionOf(run.plan, run.after, i), p).opacity, columns: arr.columns, proportions: arr.proportions };
    }
    const { start, end } = tilesBetween(arr, top, top + vp);
    const visible: number[] = [];
    for (let i = start; i < end; i++) visible.push(i);
    return {
      visible,
      rect: (i) => {
        const r = cellRect(arr, i);
        return { ...r, y: r.y - top };
      },
      opacity: () => 1,
      columns: arr.columns,
      proportions: arr.proportions,
    };
  };

  const capture = useCallback((hint: { pointer?: { x: number; y: number }; ease?: boolean } = {}) => {
    // The clock starts at the press: copying the tiles and the render that follows are part of the motion's time.
    const pressed = performance.now();
    const arr = shown.current;
    const el = scroller.current;
    if (!arr || !el || reducedMotion()) {
      snapshot.current = "instant";
      return;
    }
    const before = onScreen(arr);
    if (!before) return;
    // Copies still leaving from an earlier change stay where they are now and go on fading out.
    const p = progress.current;
    if (p < 1)
      for (const node of [...(leavingLayer.current?.children ?? [])] as HTMLElement[]) {
        const kept = leavingMotion.current.get(node);
        if (!kept) continue;
        const now = at(kept.m, p);
        node.style.left = `${now.rect.x + kept.scrollTop}px`;
        node.style.top = `${now.rect.y + kept.scrollTop}px`;
        node.style.transform = `scale(${now.rect.w / Math.max(1e-6, kept.m.to.w)})`;
        node.style.opacity = `calc(${now.opacity} * (1 - var(--p)))`;
        leavingMotion.current.delete(node);
      }
    const clones = new Map<number, HTMLElement>();
    for (const i of before.visible) {
      const node = sizer.current?.querySelector<HTMLElement>(`.gl-tiles > .gl-tile[data-index="${i}"]`);
      if (node) clones.set(i, node.cloneNode(true) as HTMLElement);
    }
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    snapshot.current = { before, clones, pointer: hint.pointer, ease: !!hint.ease, at: pressed };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    const prev = shown.current;
    shown.current = a;
    const snap = snapshot.current;
    snapshot.current = null;
    if (!el || !a) return;
    const vp = el.clientHeight;
    const changed = !!prev && (prev.columns !== a.columns || prev.width !== a.width || prev.proportions !== a.proportions || prev.captions !== a.captions);
    if (!prev || !changed) {
      follow();
      return;
    }
    const aspectOf = (i: number) => {
      const item = latest.current.items[i];
      return item ? latest.current.aspect(item) : undefined;
    };
    if (!snap || snap === "instant") {
      // A resize, or reduced motion: no motion, the same place (the tile at the centre, or the selected one, stays).
      const before = onScreen(prev);
      stop();
      if (activeRef.current) setActive(null);
      if (before?.visible.length) {
        const anchor = chooseAnchor(before, vp, { selected: latest.current.selected });
        const r = before.rect(anchor);
        el.scrollTop = anchoredScroll(a, anchor, r.y + r.h / 2, vp);
      }
      follow();
      return;
    }
    if (!snap.before.visible.length) {
      stop();
      setActive(null);
      follow();
      return;
    }
    const anchor = chooseAnchor(snap.before, vp, { pointer: snap.pointer, selected: latest.current.selected });
    const plan = planChange(snap.before, a, anchor, vp, aspectOf);
    // The copies of the tiles that jump, placed where they go, in the sizer's coordinates after the change.
    const layer = leavingLayer.current;
    if (layer)
      for (const [i, m] of plan.leaving) {
        const node = snap.clones.get(i);
        if (!node) continue;
        node.classList.add("gl-leaving");
        node.classList.remove("is-away");
        for (const attr of ["role", "tabindex", "aria-selected", "aria-label", "data-index", "data-id", "id"]) node.removeAttribute(attr);
        node.setAttribute("aria-hidden", "true");
        node.inert = true;
        node.style.left = `${m.to.x}px`;
        node.style.top = `${m.to.y + plan.scrollTop}px`;
        node.style.removeProperty("transform");
        node.style.removeProperty("opacity");
        for (const [k, v] of Object.entries(motionVars(m))) node.style.setProperty(k, String(v));
        leavingMotion.current.set(node, { m, scrollTop: plan.scrollTop });
        layer.append(node);
      }
    el.scrollTop = plan.scrollTop;
    progress.current = 0;
    sizer.current?.style.setProperty("--p", "0");
    const run: Active = { plan, after: a, start: snap.at, ease: snap.ease };
    activeRef.current = run;
    setActive(run);
    follow();
    const length = run.ease ? PROPORTIONS_MS : SPRING_MS;
    const tick = (now: number) => {
      const ms = now - run.start;
      const done = ms >= length;
      const p = done ? 1 : run.ease ? easeInOut(ms / length) : spring(ms / 1000);
      progress.current = p;
      sizer.current?.style.setProperty("--p", p.toFixed(4));
      if (!done) {
        frame.current = requestAnimationFrame(tick);
        return;
      }
      frame.current = 0;
      stop();
      setActive((current) => (current === run ? null : current));
    };
    frame.current = requestAnimationFrame(tick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // The menu's item left the list (deleted, filtered out): its menu closes.
  const menuGone = !!menu && !items.some((item) => item.id === menu.id);
  useEffect(() => {
    if (menuGone) setMenu(null);
  }, [menuGone]);

  // A new page arrived, or the list changed: what is mounted and the paging follow.
  useEffect(() => {
    follow();
  }, [items.length, follow, viewport]);

  // ————— Natural sizes: any image that loads in a tile —————
  useEffect(() => {
    // On the scroller, which is there from the first render (the sizer comes once the pane is measured).
    const el = scroller.current;
    if (!el) return;
    const loaded = (event: Event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement) || !img.naturalWidth || !img.naturalHeight) return;
      const tile = img.closest<HTMLElement>(".gl-tiles > .gl-tile[data-id]");
      if (tile) latest.current.onNatural?.(tile.dataset.id!, img.naturalWidth, img.naturalHeight);
    };
    el.addEventListener("load", loaded, true);
    return () => el.removeEventListener("load", loaded, true);
  }, []);

  // ————— Pinch —————
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let sum = 0,
      last = 0,
      restUntil = 0;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const now = performance.now();
      if (now - last > PINCH_PAUSE_MS) sum = 0;
      last = now;
      if (now < restUntil) return;
      sum += -event.deltaY;
      const magnification = Math.exp(sum * PINCH_GAIN);
      const direction = magnification >= PINCH_STEP ? 1 : magnification <= 1 / PINCH_STEP ? -1 : 0;
      if (!direction) return;
      sum = 0;
      restUntil = now + PINCH_REST_MS;
      const box = el.getBoundingClientRect();
      latest.current.onStep(direction, { x: event.clientX - box.left, y: event.clientY - box.top });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  // ————— Selection, keyboard —————
  const scrollToTile = (index: number, centred = false) => {
    const el = scroller.current;
    if (!el || !a) return;
    const r = cellRect(a, index);
    const top = el.scrollTop,
      vp = el.clientHeight;
    const below = r.y + r.h + (a.captions ? 40 : 0) + a.gap;
    if (centred && (r.y < top + BAR_HEIGHT || below > top + vp)) el.scrollTop = r.y + r.h / 2 - (BAR_HEIGHT + vp) / 2;
    else if (r.y - a.gap < top + BAR_HEIGHT) el.scrollTop = r.y - a.gap - BAR_HEIGHT;
    else if (below > top + vp) el.scrollTop = below - vp;
  };

  useImperativeHandle(
    props.ref,
    () => ({
      capture,
      reveal(index) {
        if (!shown.current || index < 0) return;
        scrollToTile(index, true);
        const el = scroller.current!;
        const next = mountedRows(shown.current, el.scrollTop, el.clientHeight);
        flushSync(() => setRange(next));
      },
      picture: (index) => sizer.current?.querySelector<HTMLElement>(`.gl-tiles > .gl-tile[data-index="${index}"] > .gl-pic`) ?? null,
      focus(index) {
        sizer.current?.querySelector<HTMLElement>(`.gl-tiles > .gl-tile[data-index="${index}"]`)?.focus({ preventScroll: true });
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [capture, a],
  );

  useLayoutEffect(() => {
    if (focusWanted.current < 0) return;
    const node = sizer.current?.querySelector<HTMLElement>(`.gl-tiles > .gl-tile[data-index="${focusWanted.current}"]`);
    if (node) {
      node.focus({ preventScroll: true });
      focusWanted.current = -1;
    }
  });

  const choose = (index: number, focus = true) => {
    props.onSelect(index);
    if (index >= 0) {
      scrollToTile(index);
      if (focus) focusWanted.current = index;
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!a || !items.length || event.metaKey || event.altKey || (event.ctrlKey && event.key !== "-" && event.key !== "=" && event.key !== "+")) return;
    if ((event.target as Element).closest?.("input, textarea, [contenteditable]")) return;
    const last = items.length - 1;
    const from = selected >= 0 ? selected : -1;
    const firstInView = Math.max(0, inView.current.start);
    let next: number | null = null;
    switch (event.key) {
      case "ArrowLeft":
        next = from < 0 ? firstInView : Math.max(0, from - 1);
        break;
      case "ArrowRight":
        next = from < 0 ? firstInView : Math.min(last, from + 1);
        break;
      case "ArrowUp":
        next = from < 0 ? firstInView : from - a.columns >= 0 ? from - a.columns : from;
        break;
      case "ArrowDown":
        next = from < 0 ? firstInView : from + a.columns <= last ? from + a.columns : Math.floor(from / a.columns) < Math.floor(last / a.columns) ? last : from;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      case "Escape":
        if (from < 0) return;
        props.onSelect(-1);
        break;
      case "Enter":
      case " ":
        if (from < 0 || !props.onOpen) return;
        props.onOpen(from);
        break;
      case "+":
      case "=":
        props.onStep(1);
        break;
      case "-":
        props.onStep(-1);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (next !== null) choose(next);
  };

  const tileIndex = (target: EventTarget) => {
    const node = (target as Element).closest?.<HTMLElement>(".gl-tiles > .gl-tile[data-index]");
    return node ? Number(node.dataset.index) : -1;
  };

  // ————— Dragging a tile out (Artefatti v3) —————
  // One handler for every tile, stable: the tiles are memoised. The whole picture box travels.
  const onTileDragStart = useCallback((index: number, event: DragEvent<HTMLElement>) => {
    const item = latest.current.items[index];
    const ref = item ? latest.current.drag?.(item)?.ref : undefined;
    if (!item || !ref || !startArtifactDrag(event, ref, event.currentTarget.querySelector<HTMLElement>(".gl-pic"))) {
      event.preventDefault();
      return;
    }
    setDragging(item.id);
  }, []);
  const onTileDragEnd = useCallback(() => setDragging(null), []);
  // A tile that leaves the page mid-drag gets no dragend: the drag's end is watched on the window too.
  useEffect(() => (dragging === null ? undefined : untilDragEnds(window, () => setDragging(null))), [dragging]);

  // ————— Render —————
  const tiles: ReactNode[] = [];
  const motion = active && a && active.after === a ? active : null;
  // A page or a window serving another Computer drags nothing out (artifactDrag.ts `artifactsHere`).
  const drags = !!props.drag && artifactsHere();
  if (a && items.length) {
    const tabbable = selected >= range.first * a.columns && selected < range.last * a.columns ? selected : range.first * a.columns;
    for (let i = range.first * a.columns; i < Math.min(items.length, range.last * a.columns); i++) {
      const item = items[i]!;
      tiles.push(
        <Tile
          key={item.id}
          item={item}
          index={i}
          a={a}
          aspect={props.aspect(item)}
          selected={i === selected}
          ring={props.ring !== false}
          away={i === props.away}
          tabbable={i === tabbable}
          opens={!!props.onOpen}
          draggable={drags && !!props.drag!(item)}
          pinned={!!props.pinned?.(item)}
          dragging={dragging === item.id}
          onDragStart={onTileDragStart}
          onDragEnd={onTileDragEnd}
          motion={motion ? motionVars(motionOf(motion.plan, motion.after, i)) : undefined}
          thumb={props.thumb}
          caption={props.caption}
        />,
      );
    }
  }
  const menuIndex = menu ? items.findIndex((item) => item.id === menu.id) : -1;
  const menuItems = menu && menuIndex >= 0 && props.menu ? props.menu(menuIndex) : [];
  const menuAnchor = menu && menuIndex >= 0 ? sizer.current?.querySelector<HTMLElement>(`.gl-tiles > .gl-tile[data-index="${menuIndex}"]`) : null;
  const end = a && items.length ? (props.paging && !props.paging.done ? props.paging.loading : props.count?.(items.length)) : undefined;

  return (
    <div className="gl-scroller" ref={scroller} onScroll={onScroll} onKeyDown={onKeyDown}>
      {a && items.length > 0 && (
        <div
          ref={sizer}
          className={`gl-sizer is-${a.proportions} ${motion ? "is-moving" : ""} ${reshaping(motion) ? "is-reshaping" : ""}`}
          style={{ height: a.height }}
          onClick={(e) => {
            const i = tileIndex(e.target);
            if (i >= 0) choose(i);
            else if (e.target === e.currentTarget || (e.target as Element).classList?.contains("gl-tiles")) props.onSelect(-1);
          }}
          onDoubleClick={(e) => {
            const i = tileIndex(e.target);
            if (i >= 0 && props.onOpen) props.onOpen(i);
          }}
          onContextMenu={(e) => {
            const i = tileIndex(e.target);
            if (i < 0 || !props.menu) return;
            e.preventDefault();
            choose(i);
            setMenu({ id: items[i]!.id, x: e.clientX, y: e.clientY });
          }}
        >
          <div className="gl-tiles" role="listbox" aria-label={props.label}>
            {tiles}
          </div>
          <div className="gl-leaving-layer" ref={leavingLayer} aria-hidden="true" />
          {end && (
            <div className="gl-end" style={{ top: a.height - FOOTER_HEIGHT }}>
              {end}
            </div>
          )}
        </div>
      )}
      {a && !items.length && props.empty}
      {menu && menuAnchor && menuItems.length > 0 && <CxMenu anchor={menuAnchor} point={{ x: menu.x, y: menu.y }} label={t("gallery.grid.actions")} items={menuItems} onClose={() => setMenu(null)} />}
    </div>
  );
}

interface TileProps<T extends GalleryItem> {
  item: T;
  index: number;
  a: Arrangement;
  aspect: number | undefined;
  selected: boolean;
  ring: boolean;
  away: boolean;
  tabbable: boolean;
  opens: boolean;
  /** It drags out as a pointer to its item; `dragging` while it is in hand. */
  draggable?: boolean;
  /** Pinned: a quiet pin in the picture's corner. */
  pinned?: boolean;
  dragging?: boolean;
  onDragStart?: (index: number, event: DragEvent<HTMLElement>) => void;
  onDragEnd?: () => void;
  motion?: Record<string, number>;
  thumb: GalleryProps<T>["thumb"];
  caption?: GalleryProps<T>["caption"];
}

const px = (r: Rect, dx = 0, dy = 0) => ({ left: r.x - dx, top: r.y - dy, width: r.w, height: r.h });

function TileView<T extends GalleryItem>({ item, index, a, aspect, selected, ring, away, tabbable, opens, draggable, pinned, dragging, onDragStart, onDragEnd, motion, thumb, caption }: TileProps<T>) {
  const t = useT();
  const cell = cellRect(a, index);
  const pic = pictureRect(a.cell, a.proportions, aspect);
  const th = thumbRect(a.cell, a.proportions, aspect);
  const lines = a.captions ? (caption?.(item) ?? { primary: item.title }) : null;
  return (
    <div
      className={`gl-tile ${opens ? "opens" : ""} ${away ? "is-away" : ""}${draggable ? " is-draggable" : ""}${dragging ? " is-dragging" : ""}`}
      role="option"
      aria-selected={selected}
      aria-label={pinned ? t("gallery.tile.pinnedAria", { title: item.title }) : item.title}
      tabIndex={tabbable ? 0 : -1}
      data-index={index}
      data-id={item.id}
      style={{ ...px(cell), "--r1": a.radius, ...motion } as CSSProperties}
      {...(draggable
        ? {
            draggable: true,
            onDragStart: (event: DragEvent<HTMLElement>) => onDragStart?.(index, event),
            onDragEnd: () => onDragEnd?.(),
          }
        : {})}
    >
      <div className="gl-pic" style={{ ...px(pic), borderRadius: a.radius }}>
        <div className={`gl-thumb ${aspect ? "is-shaped" : ""}`} style={px(th, pic.x, pic.y)}>
          {thumb(item, { size: Math.round(a.cell) })}
        </div>
        {pinned && (
          <span className="gl-pin" role="img" aria-label={t("gallery.tile.pinned")}>
            <Icon name="pin" />
          </span>
        )}
      </div>
      {selected && ring && (
        <span
          className="gl-ring"
          aria-hidden="true"
          style={{ left: pic.x - RING_WIDTH, top: pic.y - RING_WIDTH, width: pic.w + 2 * RING_WIDTH, height: pic.h + 2 * RING_WIDTH, borderRadius: a.radius + RING_RADIUS }}
        />
      )}
      {lines && (
        <div className="gl-caption" style={{ top: a.cell }}>
          <div className="gl-caption-primary">{lines.primary}</div>
          {lines.secondary !== undefined && <div className="gl-caption-secondary">{lines.secondary}</div>}
        </div>
      )}
    </div>
  );
}

const sameMotion = (x?: Record<string, number>, y?: Record<string, number>) => {
  if (x === y) return true;
  if (!x || !y) return false;
  const kx = Object.keys(x);
  return kx.length === Object.keys(y).length && kx.every((k) => x[k] === y[k]);
};

const Tile = memo(TileView, (p, n) => {
  for (const key of Object.keys(n) as (keyof TileProps<GalleryItem>)[]) if (key !== "motion" && p[key] !== n[key]) return false;
  return sameMotion(p.motion, n.motion);
}) as typeof TileView;
