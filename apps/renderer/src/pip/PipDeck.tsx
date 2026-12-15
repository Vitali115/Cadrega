import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useT } from "../i18n";
import { ChatMark } from "../orchestraChats";
import { heldNotice } from "../BrowserHeld";
import { PipCursor } from "./PipCursor";
import { CORNERS, FAN_Y, PIP_SIZE, SPRING, VISIBLE, cardSize, deckBox, dragEnd, isTop, landing, outOfPill, releaseVelocity, rest, restingTargets, springTo, type PipCard, type PipCorner, type PipRect } from "./deck";
export { PIP_SIZE, type PipCorner } from "./deck";

/**
 * Codex's picture-in-picture stack (sky.node PIPStackController, read from
 * ChatGPT desktop 26.928): the pages an agent works on as a deck of pictures. The
 * front card sits in a corner of the chat, 24 px in; up to four more stand
 * behind it, each 28 px sideways and 22 px up or down, towards the inside.
 * Dragged, the front follows the pointer on a spring and the others trail it;
 * released, the deck flies to the corner its speed points at. The values are
 * Codex's own, in points. A drag always ends: its window hears the pointer
 * wherever it goes (`dragEnd`), and a window that steps aside (`still`) lets
 * the drag go.
 */
const DRAG_START = 4;
/** The entrance spring (stiffness 185, damping 18) as a CSS curve. */
const ENTER_EASE = (() => {
  let x = 0,
    v = 0;
  const points: string[] = [];
  const dt = 1 / 240;
  for (let i = 0; i <= 192; i++) {
    if (i % 8 === 0) points.push(x.toFixed(4));
    const a = -185 * (x - 1) - 18 * v;
    v += a * dt;
    x += v * dt;
  }
  return `linear(${points.join(", ")})`;
})();
const ENTER = `pip-in-scale 800ms ${ENTER_EASE} both, pip-in-fade 200ms ease-out both, pip-in-blur 280ms ease-out both`,
  LEAVE = "pip-out-scale 240ms ease-in both, pip-out-fade 220ms ease-in both, pip-out-blur 240ms ease-in both";

type Body = { x: number; y: number; vx: number; vy: number };
type Drag = {
  pointer: number;
  grabbed: string;
  startX: number;
  startY: number;
  dx: number;
  dy: number;
  moved: boolean;
  lastX: number;
  lastY: number;
  lastT: number;
  vx: number;
  vy: number;
  /** The deck holds the pointer (`move`), no longer the card pressed. */
  held?: boolean;
};

export interface PipDeckProps {
  cards: PipCard[];
  /** Cards left out of the five (`deckCards`): said as a quiet "+N" on the card at the back. */
  more?: number;
  /** Whose a card is, when not the chat in front's own: a started chat's mark and title. */
  label?(card: PipCard): { title: string; provider?: string } | undefined;
  /** "floating": over the chat, in a corner of `area`; "pill": hanging under the pill's bar. */
  mode: "floating" | "pill";
  area?: PipRect | null;
  /** What floats over the chat (the activity panel): the deck stays clear of it. */
  obstacles?: PipRect[];
  corner?: PipCorner;
  onCorner?(corner: PipCorner): void;
  size: number;
  onSize(size: number): void;
  /** Every card leaves, then onGone. */
  leaving?: boolean;
  onGone?(): void;
  onOpen(card: PipCard): void;
  onPromote(id: string): void;
  /** Over the chat, hides the deck for it; under the pill, brings it back over the chat (also by dragging it out). */
  onHide(): void;
  hideLabel: string;
  onDock?(): void;
  /** Under the pill, with nothing below the deck in its window: the window grows below it while its card is pulled out. */
  pullRoom?: boolean;
  /** The pointer is over a card or a control (or dragging): the window must take clicks. */
  onActive?(on: boolean): void;
  /** × on a card of the person's own page: it leaves the picture-in-picture. */
  onUnpin?(id: string): void;
  /** «Video in PiP» on a card whose page plays a video. */
  onVideo?(id: string): void;
  /**
   * Over the chat, the window has stepped aside (the app's window moving, resizing or going
   * full screen, pip.ts): nothing of the deck is seen, so nothing moves on a spring; it rests
   * where it belongs, ready to be shown there, and a drag in course is let go.
   */
  still?: boolean;
}

export function PipDeck(props: PipDeckProps) {
  const t = useT();
  const { mode, size } = props;
  const shown = props.cards.slice(0, VISIBLE);
  // Cards that left keep their place for their exit. Found while rendering, not after: a
  // card missing from one render is unmounted, and would come back for its exit as a new
  // element with no place, at the window's top left (cards now leave the five often, as
  // the pages of a chat's tree take turns at being the most active).
  const exits = useRef(new Map<string, { card: PipCard; index: number; until: number }>());
  const previous = useRef<PipCard[]>([]);
  const [, expire] = useState(0);
  {
    const now = new Set(shown.map((c) => c.id));
    previous.current.forEach((card, index) => {
      if (!now.has(card.id) && !exits.current.has(card.id)) exits.current.set(card.id, { card, index, until: performance.now() + 260 });
    });
    for (const id of [...exits.current.keys()]) if (now.has(id)) exits.current.delete(id);
    previous.current = shown;
  }
  const gone = [...exits.current.values()];
  useEffect(() => {
    if (!gone.length) return;
    const timer = setTimeout(
      () => {
        const at = performance.now();
        for (const [id, exit] of exits.current) if (exit.until <= at) exits.current.delete(id);
        expire((n) => n + 1);
      },
      Math.max(0, Math.min(...gone.map((g) => g.until)) - performance.now()),
    );
    return () => clearTimeout(timer);
  });
  useEffect(() => {
    if (!props.leaving) return;
    const timer = setTimeout(() => props.onGone?.(), 260);
    return () => clearTimeout(timer);
  }, [props.leaving]);

  const sizes = new Map(shown.map((c) => [c.id, cardSize(c, size)]));
  const front = shown[0];
  const frontSize = front ? sizes.get(front.id)! : { w: 0, h: 0 };

  /* ------------------------------------------------------------ physics */
  const bodies = useRef(new Map<string, Body>());
  const els = useRef(new Map<string, HTMLDivElement | null>());
  const controls = useRef<HTMLDivElement | null>(null);
  const drag = useRef<Drag | null>(null);
  const spring = useRef<"drag" | "release">("release");
  const frame = useRef(0);
  const live = useRef(props);
  live.current = props;

  /** Where each card should be now: from the corner, or from the dragged front. */
  const targets = () => {
    const p = live.current;
    const list = p.cards.slice(0, VISIBLE);
    const out = new Map<string, { x: number; y: number }>();
    if (!list.length) return out;
    const size0 = cardSize(list[0], p.size);
    if (p.mode === "pill") {
      const width = Math.max(...list.map((c) => cardSize(c, p.size).w));
      const d = drag.current;
      list.forEach((c, i) => {
        const s = cardSize(c, p.size);
        // The front card follows a drag, to be pulled out of the pill; the others stay.
        const pulled = i === 0 && d?.moved ? { x: d.lastX - d.startX, y: d.lastY - d.startY } : { x: 0, y: 0 };
        out.set(c.id, { x: (width - s.w) / 2 + pulled.x, y: i * FAN_Y + pulled.y });
      });
      return out;
    }
    const area = p.area;
    if (!area) return out;
    const sizes = list.map((c) => cardSize(c, p.size));
    const d = drag.current;
    if (!d?.moved) {
      // At rest in its corner, clear of what floats over the chat.
      restingTargets(area, p.corner ?? "top-right", sizes, p.obstacles).forEach((target, i) => out.set(list[i].id, target));
      return out;
    }
    const b = bodies.current.get(list[0].id);
    const fx = d.lastX - d.dx,
      fy = d.lastY - d.dy;
    // The deck fans towards the inside of the half the front is in.
    const left = fx + size0.w / 2 < area.x + area.width / 2,
      top = fy + size0.h / 2 < area.y + area.height / 2;
    const align = `${top ? "top" : "bottom"}-${left ? "left" : "right"}` as PipCorner;
    out.set(list[0].id, { x: fx, y: fy });
    const fb = b ?? { x: fx, y: fy };
    const point = { x: left ? fb.x : fb.x + size0.w, y: top ? fb.y : fb.y + size0.h };
    list.forEach((c, i) => {
      if (i) out.set(c.id, rest(align, point, sizes[i].w, sizes[i].h, i));
    });
    return out;
  };

  const paint = () => {
    const list = live.current.cards.slice(0, VISIBLE);
    for (const c of list) {
      const b = bodies.current.get(c.id),
        el = els.current.get(c.id);
      if (b && el) el.style.transform = `translate3d(${b.x}px, ${b.y}px, 0)`;
    }
    const f = list[0] && bodies.current.get(list[0].id);
    // Over the chat the controls stand just above the card; under the pill's bar, inside its corner.
    if (f && controls.current)
      controls.current.style.transform =
        live.current.mode === "pill" ? `translate3d(${f.x + 6}px, ${f.y + 6}px, 0)` : `translate3d(${f.x - 4.5}px, ${f.y - 23}px, 0)`;
  };

  const kick = () => {
    if (frame.current) return;
    let last = performance.now();
    const tick = (now: number) => {
      const elapsed = (now - last) / 1000;
      last = now;
      const goal = targets();
      const list = live.current.cards.slice(0, VISIBLE);
      let moving = !!drag.current?.moved;
      list.forEach((c, i) => {
        const target = goal.get(c.id);
        if (!target) return;
        let b = bodies.current.get(c.id);
        if (!b) {
          b = { x: target.x, y: target.y, vx: 0, vy: 0 };
          bodies.current.set(c.id, b);
        }
        // Unseen, the deck rests where it belongs: shown again, it is there.
        if (live.current.still) {
          b.x = target.x;
          b.y = target.y;
          b.vx = b.vy = 0;
        }
        if (!springTo(b, target, SPRING[spring.current](i), elapsed)) moving = true;
      });
      paint();
      frame.current = moving ? requestAnimationFrame(tick) : 0;
    };
    frame.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);


  // New cards appear in place; a change of corner, area or size moves the deck there (at once
  // while the window is aside: no one sees it go).
  useLayoutEffect(() => {
    const goal = targets();
    for (const [id, target] of goal) if (!bodies.current.has(id) || props.still) bodies.current.set(id, { x: target.x, y: target.y, vx: 0, vy: 0 });
    for (const id of [...bodies.current.keys()]) if (!props.cards.some((c) => c.id === id) && !exits.current.has(id)) bodies.current.delete(id);
    paint();
    kick();
  });

  /* ------------------------------------------------------------ pointer */
  const [hovered, setHovered] = useState<string | null>(null);
  /** Under the pill, the front card being dragged: whether it is far enough to bring the deck back. */
  const [pull, setPull] = useState<null | { out: boolean }>(null);
  const [overControls, setOverControls] = useState(false);
  const [resizing, setResizing] = useState(false);
  // A press and the end of a drag draw the deck again: `active` reads the drag, so its window
  // takes clicks from the press to the release (one letting clicks through would lose it).
  const [, redraw] = useState(0);
  const active = !!hovered || overControls || resizing || !!drag.current || !!pull;
  useEffect(() => props.onActive?.(active), [active]);
  const root = useRef<HTMLDivElement | null>(null);

  const down = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0 || !front) return;
    const f = bodies.current.get(front.id) ?? { x: 0, y: 0 };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = {
      pointer: e.pointerId,
      grabbed: id,
      startX: e.clientX,
      startY: e.clientY,
      dx: e.clientX - f.x,
      dy: e.clientY - f.y,
      moved: false,
      lastX: e.clientX,
      lastY: e.clientY,
      lastT: performance.now(),
      vx: 0,
      vy: 0,
    };
    redraw((n) => n + 1);
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const now = performance.now(),
      dt = Math.max(1, now - d.lastT) / 1000;
    // Velocity smoothed as Codex's: 0.72 of the new sample, 0.28 of the old.
    d.vx = 0.72 * ((e.clientX - d.lastX) / dt) + 0.28 * d.vx;
    d.vy = 0.72 * ((e.clientY - d.lastY) / dt) + 0.28 * d.vy;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    d.lastT = now;
    // Over the chat any card drags the deck; under the pill only the front card, out of it.
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > DRAG_START && (mode === "floating" || (front && d.grabbed === front.id))) {
      d.moved = true;
      spring.current = "drag";
      // The deck holds the pointer from here, not the card pressed: a card the deck lays out
      // again (one leaving the five, one coming forward) would lose it, and the drag with it.
      try {
        if (root.current) {
          root.current.setPointerCapture(e.pointerId);
          d.held = true;
        }
      } catch {
        /* the card keeps it; the window's listeners hear the drag either way */
      }
    }
    if (d.moved && mode === "pill") {
      const out = outOfPill(e.clientX - d.startX, e.clientY - d.startY);
      if (out !== pull?.out) setPull({ out });
    }
    if (d.moved) kick();
  };
  const up = (e: { pointerId: number; type: string }) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    const p = live.current;
    // Only a real release acts: a cancelled press (pointercancel, a capture lost) springs back.
    const released = e.type === "pointerup";
    if (!d.moved) {
      if (!released) return;
      if (front && d.grabbed === front.id) p.onOpen(front);
      else p.onPromote(d.grabbed);
      return;
    }
    spring.current = "release";
    if (p.mode === "pill") {
      setPull(null);
      // Released far enough, the deck goes back over the chat; short of it, or cancelled, the card springs back.
      if (released && outOfPill(d.lastX - d.startX, d.lastY - d.startY)) p.onHide();
      kick();
      return;
    }
    const area = p.area;
    const b = front && bodies.current.get(front.id);
    if (area && b && front) {
      // Let go after resting a moment, the deck is dropped where it is, not thrown with the
      // drag's last speed: it goes to the nearest corner.
      const velocity = releaseVelocity({ x: d.vx, y: d.vy }, performance.now() - d.lastT);
      const speed = Math.hypot(velocity.x, velocity.y);
      const best = landing(
        area,
        { x: b.x, y: b.y, w: frontSize.w, h: frontSize.h },
        velocity,
        p.corner ?? "top-right",
        deckBox(p.cards.slice(0, VISIBLE).map((c) => cardSize(c, p.size))),
        p.obstacles,
      );
      const keep = speed >= 120 ? 0.25 : 0;
      b.vx = velocity.x * keep;
      b.vy = velocity.y * keep;
      p.onCorner?.(best);
    }
    kick();
  };

  /**
   * The drag's pointer, heard by the window rather than by a card: its moves and its end
   * anywhere, whatever lies under the pointer and whoever holds it (`dragEnd`). A release
   * taken from a move with no button held is taken where the drag last was.
   */
  const finish = (pointerId: number, end: "release" | "cancel", at?: { x: number; y: number }) => {
    const d = drag.current;
    up({ pointerId, type: end === "release" ? "pointerup" : "pointercancel" });
    if (d) {
      // Under the pointer now, the card it is over, if any: the card it left while the deck held
      // the pointer heard no leave.
      const p = at ?? { x: d.lastX, y: d.lastY };
      const over = document.elementFromPoint(p.x, p.y)?.closest<HTMLElement>(".pip-card[data-card]:not(.is-leaving)");
      setHovered(over?.dataset.card ?? null);
    }
    redraw((n) => n + 1);
  };
  const heard = useRef({ pointer: (_e: PointerEvent) => {}, cancel: () => {} });
  heard.current = {
    pointer: (e) => {
      const d = drag.current;
      // The capture went from the card to the deck (`move`): the card's loss is not an end.
      if (e.type === "lostpointercapture" && d?.held && e.target !== root.current) return;
      const end = dragEnd(d, e);
      if (end) finish(e.pointerId, end, e.type === "pointerup" || e.type === "pointermove" ? { x: e.clientX, y: e.clientY } : undefined);
      else if (e.type === "pointermove") move(e);
    },
    cancel: () => {
      const d = drag.current;
      if (d) finish(d.pointer, "cancel");
    },
  };
  useEffect(() => {
    const pointer = (e: PointerEvent) => heard.current.pointer(e);
    const types = ["pointermove", "pointerup", "pointercancel", "lostpointercapture"] as const;
    for (const type of types) window.addEventListener(type, pointer, true);
    // A window put out of sight hears no release.
    const hidden = () => document.visibilityState === "hidden" && heard.current.cancel();
    document.addEventListener("visibilitychange", hidden);
    return () => {
      for (const type of types) window.removeEventListener(type, pointer, true);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);
  // The window stepped aside: a drag in course is let go (over the chat, into a corner).
  useEffect(() => {
    if (props.still) heard.current.cancel();
  }, [props.still]);

  const resize = (e: ReactPointerEvent, top: boolean) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const target = e.currentTarget as Element;
    target.setPointerCapture(e.pointerId);
    const startY = e.clientY,
      start = size;
    setResizing(true);
    // It ends as a drag of the deck does: released, cancelled, its capture lost, a move with no
    // button held, or the window put out of sight; never left on.
    const ends = ["pointerup", "pointercancel", "lostpointercapture"];
    const pages = typeof document === "undefined" ? undefined : document;
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      target.removeEventListener("pointermove", onMove as EventListener);
      for (const type of ends) target.removeEventListener(type, end);
      pages?.removeEventListener("visibilitychange", hidden);
      setResizing(false);
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.buttons === 0) return end();
      // Only vertical movement counts, one point to one point.
      const dy = ev.clientY - startY;
      live.current.onSize(Math.max(PIP_SIZE.min, Math.min(PIP_SIZE.max, start + (top ? -dy : dy))));
    };
    const hidden = () => pages?.visibilityState === "hidden" && end();
    target.addEventListener("pointermove", onMove as EventListener);
    for (const type of ends) target.addEventListener(type, end);
    pages?.addEventListener("visibilitychange", hidden);
  };

  const showControls = (!!front && hovered === front.id) || overControls;
  const pillBox =
    mode === "pill" && shown.length
      ? {
          width: Math.max(...shown.map((c) => sizes.get(c.id)!.w)),
          height: Math.max(...shown.map((c, i) => sizes.get(c.id)!.h + i * FAN_Y)),
        }
      : undefined;

  return (
    <div
      className={`pip-deck is-${mode} ${props.leaving ? "is-leaving" : ""}`}
      // Pulled under the pill, the window grows below the deck so the card has room to come out.
      style={pillBox ? { width: pillBox.width, height: pillBox.height, marginBottom: pull && props.pullRoom ? 96 : 0 } : undefined}
      data-pull={pull ? (pull.out ? "out" : "in") : undefined}
      ref={root}
    >
      {[...shown.map((card, index) => ({ card, index, leaving: false })), ...gone.map((g) => ({ ...g, leaving: true }))]
        .sort((a, b) => b.index - a.index)
        .map(({ card, index, leaving }) => {
          const s = sizes.get(card.id) ?? cardSize(card, size);
          const isFront = !leaving && index === 0;
          const whose = leaving ? undefined : props.label?.(card);
          // On the card at the back, in the strip of it that shows: below the others when the
          // deck hangs from the top, above them from the bottom.
          const more = !leaving && !!props.more && index === shown.length - 1 && index > 0 ? props.more : 0;
          const low = mode === "pill" || isTop(props.corner ?? "top-right");
          return (
            <div
              key={card.id}
              ref={(el) => {
                els.current.set(card.id, el);
              }}
              className={`pip-card ${isFront ? "is-front" : ""} ${leaving ? "is-leaving" : ""}`}
              data-hit
              data-card={card.id}
              style={{ width: s.w, height: s.h, zIndex: 100 - index }}
              onPointerDown={(e) => !leaving && down(e, card.id)}
              onPointerEnter={() => setHovered(card.id)}
              // Dragged, the deck holds the pointer: the card keeps its hover until the drag ends.
              onPointerLeave={() => !drag.current?.moved && setHovered((h) => (h === card.id ? null : h))}
            >
              <div className="pip-face" style={{ animation: leaving || props.leaving ? LEAVE : ENTER }}>
                <img src={card.image} alt={t("pip.previewAlt")} draggable={false} />
                {/* The agent's pointer, live over the picture (PipCursor.tsx). */}
                {!leaving && <PipCursor card={card} w={s.w} h={s.h} />}
                {card.pinned && (
                  <div className="pip-mine" title={t("pip.pinnedTip")}>
                    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M6 2.5h4l-.6 3.6 2.3 2.2H4.3l2.3-2.2L6 2.5ZM8 8.3V13.5" />
                    </svg>
                    <span>{t("pip.yours")}</span>
                  </div>
                )}
                {whose && (
                  <div className="pip-whose" title={whose.title}>
                    <ChatMark provider={whose.provider} size={13} />
                    <span>{whose.title}</span>
                  </div>
                )}
                {card.notice ? (
                  <div className="pip-held" role="status">
                    <span>{card.notice}</span>
                  </div>
                ) : (
                  (card.held || card.takenOver) && <PipHeld held={card.held} />
                )}
                {more > 0 && (
                  <div className={`pip-more ${low ? "is-low" : "is-high"}`} aria-label={t("pip.morePagesAria", { count: more })}>
                    +{more}
                  </div>
                )}
                <div className="pip-hover" data-on={hovered === card.id ? "" : undefined} />
                {!leaving && (card.pinned || card.video) && (
                  <div className="pip-card-tools" data-on={hovered === card.id ? "" : undefined}>
                    {card.video && props.onVideo && (
                      <button
                        type="button"
                        className="pip-card-tool"
                        aria-label={t("pip.videoInPip")}
                        title={t("pip.videoInPipTip")}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onVideo?.(card.id);
                        }}
                      >
                        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
                          <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" />
                          <rect x="8" y="8" width="4.6" height="3.6" rx="0.8" fill="currentColor" />
                        </svg>
                      </button>
                    )}
                    {card.pinned && props.onUnpin && (
                      <button
                        type="button"
                        className="pip-card-tool"
                        aria-label={t("pip.unpin")}
                        title={t("pip.unpin")}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onUnpin?.(card.id);
                        }}
                      >
                        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                          <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                        </svg>
                      </button>
                    )}
                  </div>
                )}
                {isFront && pull && (
                  <div className="pip-pull" data-out={pull.out || undefined}>
                    {pull.out ? t("pip.pullRelease") : t("pip.pullOut")}
                  </div>
                )}
              </div>
              {isFront &&
                CORNERS.map((c) => (
                  <div key={c} className={`pip-handle is-${c}`} onPointerDown={(e) => resize(e, isTop(c))} />
                ))}
            </div>
          );
        })}
      {front && (
        <div
          ref={controls}
          className="pip-controls"
          data-hit
          data-on={showControls ? "" : undefined}
          onPointerEnter={() => setOverControls(true)}
          onPointerLeave={() => setOverControls(false)}
        >
          <button type="button" className="pip-control" aria-label={props.hideLabel} title={props.hideLabel} onClick={props.onHide}>
            {mode === "pill" ? (
              // Under the pill it brings the deck back over the chat: out of the pill, into the window.
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2.4" />
                <path d="M10.6 5.4 6.4 9.6M6.4 6.1v3.5h3.5" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            )}
          </button>
          {props.onDock && (
            <button
              type="button"
              className="pip-control"
              aria-label={t("pip.sendToPill")}
              title={t("pip.sendToPill")}
              onClick={props.onDock}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2.5 2.5l4.2 4.2M7.2 3.4v3.8H3.4" />
                <rect x="5.6" y="9.2" width="8.6" height="5" rx="2.5" />
              </svg>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The person holds the card's page, or took it: the deck says so as the browser's row does
 * (BrowserHeld.tsx), over the bottom of the picture.
 */
function PipHeld({ held }: { held?: PipCard["held"] }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!held || held.field) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [held?.field, !!held]);
  return (
    <div className="pip-held" role="status">
      <span>{held ? heldNotice(held, now) : t("pip.pageIsYours")}</span>
    </div>
  );
}
