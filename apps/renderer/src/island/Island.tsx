import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { useT } from "../i18n";
import { useDeliveryPermit } from "./useDeliveryPermit";
import type { DeliveryPort } from "../notch/delivery";
import { initialIslandState, islandReducer, islandView, nextWake, type IslandView } from "./machine";
import { SpringDriver, watchReducedMotion } from "./motion";
import { DISMISS, IslandSlotsContext, type OrbSlot } from "./parts";
import type { IslandQueue } from "./queue";
import { SPRINGS, criticallyDamped, type SpringConfig } from "./spring";
import { actionFace, type Activity, type ActivityAction, type ActivityContext, type IslandMode } from "./types";

/** The file's sizes: a 38 px pill and dot, a 367 px card with r 42. */
export const ISLAND_SIZES = {
  height: 38,
  minimal: 38,
  cardWidth: 367,
  cardRadius: 42,
  /** «Segno»: the capsule's corners, closed and with its card open (a 36 px line is then a pill). */
  segnoRadius: 18,
  /** «Segno»: the least a card is wide, so its buttons and its request read (never past the column). */
  segnoCard: 300,
  /** Between the capsule and the edges of the column it sits on. */
  margin: 12,
  /** The bare island with nothing on it, as the hardware's (iPhone 15 Pro: 126 × 37.33). */
  idleWidth: 126,
  idleHeight: 37.33,
} as const;

export interface IslandSprings {
  /** The person opens the card. */
  expand: SpringConfig;
  /** An alert pops the card open. */
  alert: SpringConfig;
  /** The card closes. */
  collapse: SpringConfig;
  /** From nothing to a pill or a dot. */
  appear: SpringConfig;
  /** The pill changes width (new content, another activity). */
  resize: SpringConfig;
}

/**
 * The outline's springs: all critically damped, so the capsule grows to its size and stops there.
 * (The Figma file's own «open» and «swap» overshoot, spring.ts `SPRINGS`: no longer used here.)
 */
const CALM = criticallyDamped(SPRINGS.open.stiffness);
export const DEFAULT_SPRINGS: IslandSprings = {
  expand: CALM,
  alert: CALM,
  collapse: SPRINGS.close,
  appear: CALM,
  resize: CALM,
};

/** The island's outline in the page, for a host that lets clicks through around it (the native shell). */
export interface IslandShape {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IslandController {
  expand(id?: string): void;
  collapse(): void;
  toggle(id?: string): void;
  focus(id: string): void;
  view(): IslandView;
}

export interface IslandProps {
  delivery?: DeliveryPort;
  queue: IslandQueue;
  /** The card's width; the file's is 367. */
  width?: number;
  /** With nothing queued: nothing at all, or the bare black pill of the hardware. */
  idle?: "none" | "pill";
  /**
   * Black with Cadrega's colours, the file's own iOS colours, Fumé (the dark
   * sheet of the style in use: the host puts the style's dark values on it,
   * `style`), or the theme: the material of the app's menus in the style and
   * mode in use, as the app mounts it. Fumé and the theme are sized for a window.
   */
  look?: "cadrega" | "figma" | "fume" | "theme";
  /** The card's corner radius; the file's is 42. */
  radius?: number;
  /** Forces reduced motion; otherwise the system's setting is followed. */
  reducedMotion?: boolean;
  /** Closes the card when the pointer goes down outside it. Default true. */
  closeOnOutside?: boolean;
  /**
   * Whether the island may take the keyboard. Default true. False (in the app):
   * no button is reached by Tab, a press acts and leaves the focus where it was
   * (the composer keeps typing), and Escape belongs to the page.
   */
  takesFocus?: boolean;
  /** The window is out of sight (the host knows better than the page): time stands still. */
  away?: boolean;
  /**
   * A menu or a modal confirmation is open under the island: it makes way. It stays a pill
   * (never opening its card by itself; an open card closes), dims, and lets every click through
   * to what is under it.
   */
  quiet?: boolean;
  /**
   * Where the island is, while it moves (once, wide enough for the whole
   * motion) and when it lands (exactly); null when nothing shows.
   */
  onShape?: (shape: IslandShape | null) => void;
  springs?: Partial<IslandSprings>;
  /** Cadrega's voice orb, for the call (see parts.tsx, OrbSlot). */
  orb?: OrbSlot;
  onAction?: (activity: Activity, action: ActivityAction) => void;
  onView?: (view: IslandView) => void;
  className?: string;
  style?: CSSProperties;
  ref?: Ref<IslandController>;
}

interface Layer {
  key: string;
  activity: Activity;
  mode: IslandMode;
  /** When it started leaving, or 0 while it is the current one. */
  leaving: number;
}

/** How long a leaving layer stays in the DOM (its fade is shorter). */
const LEAVE_MS = 320;

const isInteractive = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest("button, a, input, textarea, select, [data-isl-interactive]");

/** A notification drawn as «Segno» (segno/layer.tsx): the kinds that come with a presentation. */
const isSegno = (activity: Activity | null | undefined) => !!activity?.presentation;

/**
 * The island, at the top centre of its positioned parent. It draws the queue's first activity
 * and opens into a card on a click. Its outline is three springs (width, height, radius) toward
 * the size of the content it shows, measured as laid out.
 *
 * A notification is one capsule, «Segno»: one layer for the activity in all its sizes, the mark
 * of who speaks at its left edge and the words beside it. The outline opens from the mark to the
 * line and closes back onto it; at rest it is the mark alone; open, the card is under the line.
 * What else waits is the line's own «+N» (no second dot beside the capsule). A call keeps its
 * own layers, which crossfade between sizes.
 */
export function Island({
  queue, delivery,
  width = ISLAND_SIZES.cardWidth,
  idle = "none",
  look = "cadrega",
  radius = ISLAND_SIZES.cardRadius,
  reducedMotion: forceReduced,
  closeOnOutside = true,
  takesFocus = true,
  away = false,
  quiet = false,
  onShape,
  springs: springOverrides,
  orb,
  onAction,
  onView,
  className = "",
  style,
  ref,
}: IslandProps) {
  const t = useT();
  const snap = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  const [state, dispatch] = useReducer(islandReducer, undefined, initialIslandState);
  const [pageHidden, setPageHidden] = useState(() => typeof document !== "undefined" && document.visibilityState === "hidden");
  useEffect(() => {
    if (typeof document === "undefined") return;
    const update = () => setPageHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const outOfSight = away || pageHidden || quiet;
  const candidate = useMemo(() => islandView(state), [state]);
  const admitted = useDeliveryPermit(delivery, queue, candidate.main, !outOfSight);
  const view: IslandView = admitted ? candidate : { ...candidate, main: null, secondary: null, mode: "hidden" };
  const springs = useMemo(() => ({ ...DEFAULT_SPRINGS, ...springOverrides }), [springOverrides]);
  const [systemReduced, setSystemReduced] = useState(false);
  useEffect(() => watchReducedMotion(setSystemReduced), []);
  const reduced = forceReduced ?? systemReduced;

  // The queue changed: the machine hears it before the frame is painted.
  useLayoutEffect(() => {
    dispatch({ type: "sync", activities: snap.activities, now: queue.now() });
  }, [snap]);

  // What expires leaves on time; the machine wakes when an alert's time is up. One timer each, only when needed.
  useEffect(() => {
    const at = queue.nextExpiry();
    if (at === null) return;
    const timer = setTimeout(() => queue.prune(), Math.max(0, at - queue.now()) + 4);
    return () => clearTimeout(timer);
  }, [snap, queue]);
  useEffect(() => {
    const at = admitted ? nextWake(state) : null;
    if (at === null) return;
    const timer = setTimeout(() => dispatch({ type: "tick", now: queue.now() }), Math.max(0, at - queue.now()) + 4);
    return () => clearTimeout(timer);
  }, [state, admitted]);

  useEffect(() => {
    onView?.(view);
  }, [view, onView]);

  useLayoutEffect(() => {
    dispatch({ type: "quiet", on: quiet, now: queue.now() });
  }, [quiet]);

  /* ── Time stands still under the pointer and while the window is out of sight ── */
  const pointerOn = useRef(false);
  useLayoutEffect(() => {
    if (quiet && pointerOn.current) {
      pointerOn.current = false;
      queue.release("pointer");
    }
  }, [quiet, queue]);
  const presentedSeq = outOfSight ? null : view.main?.seq ?? null;
  useLayoutEffect(() => {
    queue.present(presentedSeq);
  }, [queue, presentedSeq]);
  useLayoutEffect(() => () => queue.present(null), [queue]);
  useLayoutEffect(() => {
    if (!outOfSight) return;
    queue.hold("hidden");
    dispatch({ type: "hold", now: queue.now() });
    return () => {
      queue.release("hidden");
      if (!pointerOn.current) dispatch({ type: "release", now: queue.now() });
    };
  }, [outOfSight, queue]);
  const pointerEnter = () => {
    pointerOn.current = true;
    queue.hold("pointer");
    dispatch({ type: "hold", now: queue.now() });
  };
  const pointerLeave = () => {
    pointerOn.current = false;
    queue.release("pointer");
    if (!outOfSight) dispatch({ type: "release", now: queue.now() });
  };
  useEffect(
    () => () => {
      if (pointerOn.current) queue.release("pointer");
    },
    [queue],
  );

  // Seen: its card is open, or the pointer is on the island while it is in front.
  useEffect(() => {
    const id = view.main?.id;
    if (id && !outOfSight && (view.mode === "expanded" || state.held)) queue.markSeen(id);
  }, [view.main?.id, view.mode, state.held, outOfSight, queue]);

  const viewRef = useRef(view);
  viewRef.current = view;
  const controller = useMemo<IslandController>(
    () => ({
      expand: (id) => dispatch({ type: "expand", id, now: queue.now() }),
      collapse: () => dispatch({ type: "collapse", now: queue.now() }),
      toggle: (id) => dispatch({ type: "toggle", id, now: queue.now() }),
      focus: (id) => dispatch({ type: "focus", id, now: queue.now() }),
      view: () => viewRef.current,
    }),
    [],
  );
  useImperativeHandle(ref, () => controller, [controller]);

  /* ── Content layers: the current one, and the ones fading out ─────────── */
  const main = view.main;
  const mode = quiet ? "hidden" : view.mode;
  // «Segno» keeps one layer through its sizes: the mark stays where it is while the line opens.
  const key = main ? (isSegno(main) ? `${main.id}:segno` : `${main.id}:${mode}`) : null;
  const current = useRef<Layer | null>(null);
  const leaving = useRef<Layer[]>([]);
  if (key !== (current.current?.key ?? null)) {
    if (current.current) leaving.current = [...leaving.current.filter((l) => l.key !== key), { ...current.current, leaving: queue.now() }];
    leaving.current = leaving.current.filter((l) => l.key !== key);
    current.current = key && main ? { key, activity: main, mode, leaving: 0 } : null;
  } else if (current.current && main) current.current = { ...current.current, activity: main, mode };
  const [, setSweep] = useState(0);
  useEffect(() => {
    if (!leaving.current.length) return;
    // Timed from the oldest leaving layer, so renders in between do not keep putting the sweep off.
    const oldest = Math.min(...leaving.current.map((l) => l.leaving));
    const timer = setTimeout(
      () => {
        const now = queue.now();
        leaving.current = leaving.current.filter((l) => now - l.leaving < LEAVE_MS);
        setSweep((n) => n + 1);
      },
      Math.max(0, oldest + LEAVE_MS - queue.now()) + 10,
    );
    return () => clearTimeout(timer);
  });

  const makeCtx = (activity: Activity, layerMode: IslandMode, restingCount = 0): ActivityContext => {
    /**
     * The one rule for every button (parts.tsx `IslandButton`): a press acts on what was drawn
     * when it was pressed. `activity` is the occurrence this layer drew, `drawn` the action as
     * its button showed it. Gone, another occurrence (`seq`), or an action that no longer shows
     * the same (`actionFace`: words, state, the amount or approval it stands for): nothing runs.
     * Then it runs the action AS DRAWN, never the queue's current one under the same id.
     */
    const press = (drawn: ActivityAction) => {
      const now = queue.get(activity.id);
      if (!now || now.seq !== activity.seq) return;
      if (drawn.id === DISMISS.id) {
        if (now.dismissible) queue.dismiss(activity.id);
        return;
      }
      const current = now.actions?.find((a) => a.id === drawn.id);
      if (!current || current.disabled || actionFace(current) !== actionFace(drawn)) return;
      drawn.run?.(ctx);
      onAction?.(now, drawn);
      // An action that dismisses is the person closing it: the queue keeps that it was closed.
      if (drawn.dismisses) queue.close(activity.id);
      else if (drawn.collapses ?? drawn.tone !== "toggle") dispatch({ type: "collapse", now: queue.now() });
    };
    const ctx: ActivityContext = {
      activity,
      data: activity.data,
      mode: layerMode,
      queueCount: Math.max(0, queue.snapshot().activities.length - 1),
      restingCount,
      clock: activity.presentation && (activity.expiresAt !== null || (activity.persistent && layerMode === "compact" && activity.alertedAt !== null)) ? {
        totalMs: activity.presentation.lifeMs,
        expiresAt: activity.expiresAt ?? state.alertUntil ?? activity.alertedAt! + activity.presentation.lifeMs,
        pausedAt: queue.pausedAt,
      } : undefined,
      press,
      act: (actionId) => {
        const drawn = actionId === DISMISS.id ? DISMISS : activity.actions?.find((a) => a.id === actionId);
        if (drawn) press(drawn);
      },
      dismiss: () => press(DISMISS),
      expand: () => dispatch({ type: "expand", id: activity.id, now: queue.now() }),
      collapse: () => dispatch({ type: "collapse", now: queue.now() }),
      reducedMotion: reduced,
    };
    return ctx;
  };

  /* ── The outline: three springs toward the measured content ─────────── */
  const host = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const currentEl = useRef<HTMLDivElement>(null);
  const driver = useRef<SpringDriver<"w" | "h" | "r"> | null>(null);
  const lastMode = useRef<IslandMode | null>(null);
  const [measured, setMeasured] = useState(0);

  useLayoutEffect(() => {
    const d = new SpringDriver(
      { w: ISLAND_SIZES.minimal, h: ISLAND_SIZES.height, r: ISLAND_SIZES.height / 2 },
      (v) => {
        const el = body.current;
        if (el) {
          el.style.width = `${v.w}px`;
          el.style.height = `${v.h}px`;
          el.style.borderRadius = `${Math.max(0, Math.min(v.r, v.h / 2, v.w / 2))}px`;
        }
      },
    );
    driver.current = d;
    return () => d.dispose();
  }, []);

  /* ── The shape, for a host that lets clicks through around it ─────────── */
  const shapeReport = useRef(onShape);
  shapeReport.current = onShape;
  // Nothing sent yet: the first report always goes, «nothing shown» included, so a host that
  // kept the shape of a page made before (a crash, the helper lost) hears this page's.
  const lastShape = useRef<string | null>(null);
  const sendShape = (shape: IslandShape | null) => {
    const key = shape ? `${shape.x},${shape.y},${shape.width},${shape.height}` : "none";
    if (key === lastShape.current) return;
    lastShape.current = key;
    shapeReport.current?.(shape);
  };
  /** The capsule as laid out now (2 px of slack round it). */
  const measureShape = (): IslandShape | null => {
    const el = body.current;
    if (!el || modeRef.current === "hidden") return null;
    const a = el.getBoundingClientRect();
    const x = Math.floor(a.left) - 2;
    const y = Math.floor(a.top) - 2;
    return { x, y, width: Math.ceil(a.right) + 2 - x, height: Math.ceil(a.bottom) + 2 - y };
  };
  const hideTimer = useRef(0);
  useEffect(() => () => clearTimeout(hideTimer.current), []);
  const modeRef = useRef<IslandMode>("hidden");
  modeRef.current = mode;
  useLayoutEffect(() => {
    const d = driver.current;
    if (!d) return;
    d.onRest = () => {
      if (shapeReport.current) sendShape(measureShape());
    };
    return () => {
      d.onRest = null;
    };
  }, []);

  // Watch the current content's size: a duration that grows a digit, a call that changes state.
  useLayoutEffect(() => {
    const el = currentEl.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => setMeasured((n) => n + 1));
    observer.observe(el);
    return () => observer.disconnect();
  }, [key]);

  // The column the capsule sits on: its line is never wider (the words give way with an ellipsis).
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => setRoom(Math.max(0, Math.floor(el.clientWidth) - ISLAND_SIZES.margin * 2));
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const segno = isSegno(main);
  useLayoutEffect(() => {
    const d = driver.current;
    if (!d) return;
    const el = currentEl.current;
    const first = lastMode.current === null;
    const previous = lastMode.current;
    lastMode.current = mode;
    let w: number = idle === "pill" ? ISLAND_SIZES.idleWidth : ISLAND_SIZES.minimal;
    let h: number = idle === "pill" ? ISLAND_SIZES.idleHeight : ISLAND_SIZES.height;
    let r = h / 2;
    if (mode !== "hidden" && el) {
      w = el.offsetWidth;
      h = el.offsetHeight;
      r = mode === "expanded" && main?.shape !== "pill" ? Math.min(radius, h / 2) : h / 2;
      if (segno) {
        // The layer is laid out inside the capsule's own hairline: the outline is that much larger.
        w += (body.current?.clientLeft ?? 0) * 2;
        h += (body.current?.clientTop ?? 0) * 2;
        r = Math.min(ISLAND_SIZES.segnoRadius, h / 2);
      }
    }
    let config = springs.resize;
    if (mode === "expanded" && previous !== "expanded") config = state.expandedBy === "alert" ? springs.alert : springs.expand;
    else if (previous === "expanded" && mode !== "expanded") config = springs.collapse;
    else if (previous === "hidden") config = springs.appear;
    // While it moves the host gets one shape large enough for the whole motion (the larger of
    // where it is and where it goes: the springs never pass their target), then the exact one.
    if (shapeReport.current && mode !== "hidden" && !(first || reduced)) {
      const now = d.values();
      const wide = Math.max(now.w, w) + 8;
      const tall = Math.max(now.h, h) + 4;
      const root = host.current?.getBoundingClientRect();
      const top = body.current?.getBoundingClientRect().top ?? root?.top ?? 0;
      if (root) {
        const x = Math.floor(root.left + (root.width - wide) / 2);
        sendShape({ x, y: Math.floor(top) - 2, width: Math.ceil(wide), height: Math.ceil(tall) + 4 });
      }
    }
    d.to({ w, h, r }, config, first || reduced);
    // Nothing shown: said once the island has faded away (its fade is CSS, 0.3 s), so a host
    // that stops drawing the page then does not cut it short.
    clearTimeout(hideTimer.current);
    // A page that starts with nothing says so at once.
    if (mode === "hidden" && (first || quiet)) sendShape(null);
    else if (mode === "hidden") hideTimer.current = window.setTimeout(() => sendShape(null), reduced ? 0 : 340);
  }, [key, mode, measured, width, room, segno, idle, reduced, radius]);

  /* ── Gestures ─────────────────────────────────────────────────────────── */
  const expanded = mode === "expanded";
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (takesFocus && e.key === "Escape") dispatch({ type: "collapse", now: queue.now() });
    };
    const onDown = (e: PointerEvent) => {
      if (closeOnOutside && host.current && !host.current.contains(e.target as Node)) dispatch({ type: "collapse", now: queue.now() });
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [expanded, closeOnOutside, takesFocus]);

  const page = (step: number) => {
    if (!main || state.activities.length < 2) return;
    const i = state.activities.indexOf(main);
    const next = state.activities[(i + step + state.activities.length) % state.activities.length]!;
    dispatch({ type: "focus", id: next.id, now: queue.now() });
  };

  const nextRef = useRef(() => {});
  nextRef.current = () => page(1);

  const renderLayer = (layer: Layer, isCurrent: boolean): ReactNode => {
    const ctx = makeCtx(layer.activity, layer.mode, view.restingCount);
    const r = layer.activity.render;
    if (isSegno(layer.activity)) {
      // One capsule: the mark, the line that opens out of it, and under it what the card adds.
      // Which of them shows, and so what the outline measures, is the mode's (segno.css `.sgi`).
      const open = layer.mode === "expanded";
      return (
        <div
          key={layer.key}
          ref={isCurrent ? currentEl : undefined}
          className="isl-layer sg sgi"
          data-state={isCurrent ? "in" : "out"}
          data-mode={layer.mode === "hidden" ? "compact" : layer.mode}
          data-severity={layer.activity.presentation?.severity}
          data-kind={layer.activity.kind}
          aria-hidden={isCurrent ? undefined : true}
          style={{ ...(room ? { "--sgi-max": `${room}px` } : {}), "--sgi-card": `${Math.min(ISLAND_SIZES.segnoCard, width, room || width)}px` } as CSSProperties}
        >
          <div className="sgi-row">
            {(r.minimal ?? r.leading)?.(ctx)}
            <span className="sg-fold" inert={!isCurrent || layer.mode === "minimal"}>
              <IslandSlotsContext.Provider value={{ ...slots, inSight: slots.inSight && isCurrent && layer.mode !== "minimal" }}>
                {r.leading?.(ctx)}
                {r.trailing?.(ctx)}
              </IslandSlotsContext.Provider>
            </span>
          </div>
          <div className="sgi-more" data-isl-interactive inert={!isCurrent || !open}>
            <IslandSlotsContext.Provider value={{ ...slots, inSight: slots.inSight && isCurrent && open }}>
              <div className="sg-more-pad">{r.expanded(ctx)}</div>
            </IslandSlotsContext.Provider>
          </div>
        </div>
      );
    }
    let content: ReactNode;
    if (layer.mode === "expanded") {
      content = (
        <div className="isl-card" data-shape={layer.activity.shape ?? "card"} style={{ width }}>
          {r.expanded(ctx)}
          {isCurrent && view.total > 1 ? (
            <div className="isl-pager" data-isl-interactive>
              {state.activities.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="isl-pager-dot"
                  tabIndex={takesFocus ? undefined : -1}
                  data-on={a.id === layer.activity.id || undefined}
                  data-tone={a.tone ?? "neutral"}
                  aria-label={a.label}
                  title={a.label}
                  onClick={(e) => {
                    e.stopPropagation();
                    dispatch({ type: "focus", id: a.id, now: queue.now() });
                  }}
                />
              ))}
            </div>
          ) : null}
        </div>
      );
    } else if (layer.mode === "minimal") {
      content = <div className="isl-minimal">{(r.minimal ?? r.leading)?.(ctx)}</div>;
    } else {
      content = (
        <div className="isl-compact">
          <span className="isl-lead">{r.leading?.(ctx)}</span>
          <span className="isl-cut" />
          <span className="isl-trail">{r.trailing?.(ctx)}</span>
        </div>
      );
    }
    return (
      <div
        key={layer.key}
        ref={isCurrent ? currentEl : undefined}
        className="isl-layer"
        data-state={isCurrent ? "in" : "out"}
        data-tone={layer.activity.tone ?? "neutral"}
        aria-hidden={isCurrent ? undefined : true}
      >
        {content}
      </div>
    );
  };

  const alertLabel = state.expandedBy === "alert" && main ? main.label : "";
  const slots = useMemo(
    () => ({ orb, focusable: takesFocus, inSight: !outOfSight, now: queue.now, next: () => nextRef.current(), room: room || undefined }),
    [orb, takesFocus, outOfSight, queue, room],
  );
  const tab = takesFocus ? 0 : -1;

  return (
    <IslandSlotsContext.Provider value={slots}>
      <div
        ref={host}
        className={`isl ${className}`}
        data-mode={mode}
        data-idle={idle}
        data-look={look}
        data-reduced={reduced || undefined}
        data-by={state.expandedBy ?? undefined}
        data-quiet={quiet || undefined}
        style={quiet ? { ...style, visibility: "hidden" } : style}
        role="region"
        aria-label={t("island.regionAria")}
        onPointerEnter={pointerEnter}
        onPointerLeave={pointerLeave}
        onMouseDown={takesFocus ? undefined : (e) => e.preventDefault()}
      >
        <div className="isl-row">
          <div
            ref={body}
            className="isl-body"
            data-tone={main?.tone ?? "neutral"}
            data-kind={main?.kind}
            data-segno={segno || undefined}
            tabIndex={main ? tab : -1}
            role={main ? "button" : undefined}
            aria-expanded={main ? expanded : undefined}
            aria-label={main?.label}
            title={!expanded ? main?.label : undefined}
            onClick={(e) => {
              if (!main || isInteractive(e.target)) return;
              dispatch({ type: "toggle", now: queue.now() });
            }}
            onKeyDown={(e) => {
              if (!main || (e.target !== e.currentTarget && isInteractive(e.target))) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                dispatch({ type: "toggle", now: queue.now() });
              } else if (expanded && e.key === "ArrowRight") page(1);
              else if (expanded && e.key === "ArrowLeft") page(-1);
              else if ((e.key === "Delete" || e.key === "Backspace") && main.dismissible) queue.dismiss(main.id);
            }}
          >
            {leaving.current.map((l) => renderLayer(l, false))}
            {current.current ? renderLayer(current.current, true) : null}
          </div>
        </div>
        <div className="isl-sr" aria-live={main?.assertive ? "assertive" : "polite"}>
          {alertLabel}
        </div>
      </div>
    </IslandSlotsContext.Provider>
  );
}
