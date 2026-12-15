import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocale, useT } from "../i18n";
import { CARD_RATIO, facesOf, surfaceOf, type CardSpec } from "./cardFace";
import { DeckGpu, type Placed } from "./deckGpu";
import "./card-deck.css";

const TURN = Math.PI / 180;
const FOV = 26 * TURN;
const spring = (value: number, toward: number, rate = 0.16) => (Math.abs(toward - value) < 0.0015 ? toward : value + (toward - value) * rate);
const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;
const eased = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2);
/** How long a card takes between its tile and the deck. */
const FLIGHT = 620;

/**
 * Where a card stands in the deck, `d` cards from the middle. At rest the neighbours face a little inward; on the
 * way they turn much further, as they do in the deck this is modelled on, and settle again.
 */
function place(spec: CardSpec, d: number, width: number, tilt: readonly [number, number], flip: number): Placed {
  const a = Math.abs(d);
  const side = Math.sign(d);
  const near = Math.min(a, 1);
  const spread = width * 1.02;
  const passing = Math.sin(near * Math.PI);
  const focus = Math.max(0, 1 - a * 2);
  return {
    spec,
    x: side * (near * spread + Math.max(a - 1, 0) * spread * 0.56),
    y: 0,
    z: -Math.min(a, 3.2) * width * 0.34,
    yaw: side * (near * 24 + passing * 36) * TURN - tilt[0] * 0.17 * focus + flip * Math.PI,
    pitch: tilt[1] * -0.11 * focus,
    width,
    opacity: Math.max(0, Math.min(1, 3.4 - a)),
    distance: a,
  };
}

/** Every card at once, each where its tile is. Choosing one flies it into the deck. */
export type DeckOverview = {
  open: boolean;
  groups: readonly { title?: string; items: readonly number[] }[];
  caption: (index: number) => ReactNode;
  onOpen: (index: number) => void;
};

export function CardDeck({
  cards,
  active,
  onActive,
  flipped,
  onPress,
  label,
  overview,
}: {
  cards: readonly CardSpec[];
  active: number;
  onActive: (index: number) => void;
  /** The card turned to show its back. */
  flipped?: string | null;
  /** The middle card, clicked. */
  onPress?: (index: number) => void;
  label?: string;
  overview?: DeckOverview;
}) {
  const locale = useLocale();
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const tiles = useRef(new Map<string, HTMLButtonElement>());
  const flats = useRef(new Map<string, HTMLDivElement>());
  const [plain, setPlain] = useState(false);
  const [measure, setMeasure] = useState({ width: 0, height: 0, deck: 0, card: 320, step: 320 });
  const opened = !!overview?.open;
  const live = useRef({ cards, flipped, active, onActive, plain, measure, opened });
  live.current = { cards, flipped, active, onActive, plain, measure, opened };
  const wake = useRef<() => void>(() => {});
  /** The card the deck last said is in the middle: a change of `active` to it needs no scrolling. */
  const told = useRef(active);
  const settled = useRef(0);
  const wasOpen = useRef(opened);
  const hasOverview = !!overview;

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const size = () => {
      const { width, height } = element.getBoundingClientRect();
      // With an overview the deck has the top of the stage and a sheet takes the rest; see store.css.
      const deck = hasOverview ? Math.min(height * 0.47, 440) : height;
      const card = Math.round(Math.max(220, Math.min(width * 0.5, (deck - 48) * CARD_RATIO, 600)));
      setMeasure({ width, height, deck, card, step: Math.round(card * 0.96) });
    };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasOverview]);

  useEffect(() => {
    let gone = false;
    let frame = 0;
    let deck: DeckGpu | null = null;
    const pointer = { x: 0, y: 0, toX: 0, toY: 0, atX: -1, atY: -1 };
    const flips = new Map<string, number>();
    const lifts = new Map<string, number>();
    let morph = live.current.opened ? 0 : 1;
    let hovered: string | null = null;
    let lastScroll = -1;
    let lastGrid = -1;
    let lastTick = 0;

    const tick = () => {
      frame = 0;
      if (gone) return;
      const { cards: list, measure: m, flipped: turned, plain: flat, opened: open } = live.current;
      const left = scroller.current?.scrollLeft ?? 0;
      const down = grid.current?.scrollTop ?? 0;
      const position = m.step ? left / m.step : 0;
      let busy = left !== lastScroll || down !== lastGrid;
      lastScroll = left;
      lastGrid = down;
      pointer.x = spring(pointer.x, pointer.toX);
      pointer.y = spring(pointer.y, pointer.toY);
      if (pointer.x !== pointer.toX || pointer.y !== pointer.toY) busy = true;
      const now = performance.now();
      const elapsed = Math.min(now - lastTick, 34);
      lastTick = now;
      const goal = open ? 0 : 1;
      if (morph !== goal) {
        morph = goal > morph ? Math.min(1, morph + elapsed / FLIGHT) : Math.max(0, morph - elapsed / FLIGHT);
        busy = true;
      }
      const chosen = live.current.active;

      const box = root.current!.getBoundingClientRect();
      const deckY = m.height / 2 - m.deck / 2;
      const placed: Placed[] = [];
      list.forEach((spec, index) => {
        const was = flips.get(spec.key) ?? 0;
        const now = spring(was, turned === spec.key ? 1 : 0, 0.13);
        flips.set(spec.key, now);
        if (now !== was) busy = true;
        // The chosen card goes first and lands last; the farther one is from it, the later it leaves.
        const late = Math.min(Math.abs(index - chosen) / 5, 1) * 0.3;
        const e = eased(Math.max(0, (morph - late) / (1 - late)));
        const lifted = lifts.get(spec.key) ?? 0;
        const lift = spring(lifted, hovered === spec.key && e < 0.5 ? 1 : 0, 0.18);
        lifts.set(spec.key, lift);
        if (lift !== lifted) busy = true;

        const d = index - position;
        const inDeck = place(spec, d, m.card, [pointer.x, pointer.y], now);
        inDeck.y = deckY;
        const tile = tiles.current.get(spec.key)?.getBoundingClientRect();
        if (!tile) {
          if (Math.abs(d) < 3.6) placed.push(inDeck);
          return;
        }
        const x = tile.left + tile.width / 2 - (box.left + m.width / 2);
        const y = box.top + m.height / 2 - (tile.top + tile.height / 2);
        if (e === 1 && Math.abs(d) >= 3.6) return;
        if (e === 0 && (tile.bottom < box.top - 40 || tile.top > box.bottom + 40)) return;
        // Over a tile the card leans toward the pointer, as the one in the deck does.
        const leanX = lift * Math.max(-1, Math.min(1, ((pointer.atX + box.left - tile.left) / tile.width - 0.5) * 2));
        const leanY = lift * Math.max(-1, Math.min(1, ((pointer.atY + box.top - tile.top) / tile.height - 0.5) * 2));
        placed.push({
          spec,
          x: mix(x, inDeck.x, e),
          y: mix(y, inDeck.y, e),
          // On the way it comes toward the viewer, so it passes over the others.
          z: mix(lift * 22, inDeck.z, e) + Math.sin(e * Math.PI) * m.card * (index === chosen ? 0.32 : 0.06),
          yaw: mix(-leanX * 0.2, inDeck.yaw, e),
          pitch: mix(-leanY * 0.16, inDeck.pitch, e),
          width: mix(tile.width, inDeck.width, e),
          opacity: mix(1, inDeck.opacity, e),
          distance: mix(index === chosen ? -1 : 0, inDeck.distance, e) - lift * 0.5,
        });
      });

      const e = eased(morph);
      const nearest = Math.max(0, Math.min(list.length - 1, Math.round(position)));
      if (morph === 1 && nearest !== told.current && settled.current) {
        told.current = nearest;
        live.current.onActive(nearest);
      }
      if (flat) {
        const shown = new Set(placed.map((card) => card.spec.key));
        for (const [key, element] of flats.current) if (!shown.has(key)) element.style.opacity = "0";
        for (const card of placed) {
          const element = flats.current.get(card.spec.key);
          if (!element) continue;
          element.style.transform = `translate3d(${card.x}px, ${-card.y}px, ${card.z}px) rotateY(${card.yaw}rad) rotateX(${card.pitch}rad) scale(${card.width / m.card})`;
          element.style.opacity = String(card.opacity);
          element.style.zIndex = String(40 - Math.round(card.distance * 8));
        }
      } else if (deck) {
        const middle = list[nearest];
        const beside = list[nearest - 1];
        const after = list[nearest + 1];
        const offset = position - nearest;
        const fy = m.height ? m.deck / 2 / m.height : 0.5;
        const spot = (card: CardSpec, x: number, radius: number, strength: number) => ({ x, y: fy, radius: radius * (m.deck / m.height), strength: strength * e * (card.finish === "glass" ? 0.3 : 1), tint: card.finish === "metal" ? "#8a8d93" : card.tint });
        const glow = [
          ...(middle ? [spot(middle, 0.5 - offset * 0.3, 0.5, 0.3)] : []),
          ...(beside ? [spot(beside, 0.04 - offset * 0.3, 0.34, 0.2)] : []),
          ...(after ? [spot(after, 0.96 - offset * 0.3, 0.34, 0.2)] : []),
        ];
        deck.render(placed, { width: m.width, height: m.height, pointer: [pointer.x, pointer.y], glow });
      }
      if (busy) frame = requestAnimationFrame(tick);
    };
    const schedule = () => {
      if (!frame && !gone) frame = requestAnimationFrame(tick);
    };
    wake.current = schedule;

    const element = root.current!;
    const move = (event: PointerEvent) => {
      const rect = element.getBoundingClientRect();
      pointer.atX = event.clientX - rect.left;
      pointer.atY = event.clientY - rect.top;
      pointer.toX = (pointer.atX / rect.width - 0.5) * 2;
      pointer.toY = (pointer.atY / rect.height - 0.5) * 2;
      const over = (event.target as HTMLElement).closest?.("[data-card]") as HTMLElement | null;
      hovered = over?.dataset.card ?? null;
      schedule();
    };
    const leave = () => {
      pointer.toX = pointer.toY = 0;
      hovered = null;
      schedule();
    };
    // Moved here, the tiles and the cards drawn on them change place in the same frame. Left to the
    // compositor, the captions would run ahead of their cards.
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      grid.current!.scrollTop += event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      schedule();
    };
    element.addEventListener("pointermove", move, { passive: true });
    element.addEventListener("pointerleave", leave);
    scroller.current?.addEventListener("scroll", schedule, { passive: true });
    grid.current?.addEventListener("scroll", schedule, { passive: true });
    grid.current?.addEventListener("wheel", wheel, { passive: false });

    void DeckGpu.create(canvas.current!, () => setPlain(true)).then((made) => {
      if (gone) {
        made?.dispose();
        return;
      }
      if (!made) setPlain(true);
      deck = made;
      schedule();
    });
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerleave", leave);
      deck?.dispose();
    };
  }, []);

  // The deck follows `active` when something else moves it. A scroll that got there already does nothing, and
  // a scrolling hand is never fought. The first time, at a new size, or coming from all the cards, it just stands in the right place.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !measure.step) return;
    const left = active * measure.step;
    const arrived = wasOpen.current && !opened;
    const returned = !wasOpen.current && opened;
    wasOpen.current = opened;
    if (settled.current !== measure.step || opened || arrived) {
      settled.current = measure.step;
      told.current = active;
      element.scrollLeft = left;
      wake.current();
    } else if (active !== told.current) {
      told.current = active;
      element.scrollTo({ left, behavior: "smooth" });
    }
    if (arrived) element.focus({ preventScroll: true });
    if (returned) {
      // The hand may have moved on in the deck: the card goes back to a tile that can be seen.
      const tile = tiles.current.get(cards[active]?.key ?? "");
      tile?.scrollIntoView({ block: "nearest" });
      // Once the card is back on it: until then a focus ring would circle an empty tile.
      window.setTimeout(() => tile?.focus({ preventScroll: true }), FLIGHT);
    }
  }, [active, measure.step, opened]);
  useEffect(() => {
    wake.current();
  }, [cards, flipped, measure, plain, opened, locale]);

  const pad = Math.max(0, (measure.width - measure.step) / 2);
  const distance = measure.height / 2 / Math.tan(FOV / 2);
  return (
    <div ref={root} className="cd" role="group" aria-label={label ?? t("wallet.deck.ariaLabel")}>
      <canvas ref={canvas} className="cd-canvas" hidden={plain} />
      {plain && (
        <div className="cd-flats" style={{ perspective: `${distance}px` }}>
          {cards.map((spec) => (
            <div key={spec.key} ref={(element) => void (element ? flats.current.set(spec.key, element) : flats.current.delete(spec.key))} className="cd-flat" style={{ width: measure.card, height: measure.card / CARD_RATIO, background: surfaceOf(spec) }}>
              <FaceImage spec={spec} />
            </div>
          ))}
        </div>
      )}
      <div
        ref={scroller}
        className={`cd-scroller${opened ? " is-away" : ""}`}
        style={{ height: measure.deck || "100%" }}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") onActive(Math.min(cards.length - 1, active + 1));
          else if (event.key === "ArrowLeft") onActive(Math.max(0, active - 1));
          else return;
          event.preventDefault();
        }}
      >
        <div className="cd-track" style={{ width: pad * 2 + measure.step * cards.length, paddingInline: pad }}>
          {cards.map((spec, index) => (
            <button
              key={spec.key}
              type="button"
              className="cd-hit"
              style={{ width: measure.step }}
              aria-label={spec.label}
              aria-current={index === active ? "true" : undefined}
              tabIndex={!opened && index === active ? 0 : -1}
              onClick={() => {
                if (index === active) onPress?.(index);
                else onActive(index);
              }}
            />
          ))}
        </div>
      </div>
      {overview && (
        <div ref={grid} className={`cd-grid${opened ? "" : " is-away"}`} aria-hidden={!opened}>
          {overview.groups.map((group, position) => (
            <section key={group.title ?? position} className="cd-group">
              {group.title && <h2>{group.title}</h2>}
              <div className="cd-tiles">
                {group.items.map((index) => {
                  const spec = cards[index];
                  if (!spec) return null;
                  return (
                    <div key={spec.key} className="cd-tile-cell">
                      <button
                        ref={(element) => void (element ? tiles.current.set(spec.key, element) : tiles.current.delete(spec.key))}
                        type="button"
                        className="cd-tile"
                        data-card={spec.key}
                        aria-label={spec.label}
                        tabIndex={opened ? 0 : -1}
                        onClick={() => overview.onOpen(index)}
                      />
                      <div className="cd-caption">{overview.caption(index)}</div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

const images = new Map<string, string>();
/** What a card prints, as an image: for the small cards of a catalog, and where there is no GPU. */
export function faceImage(spec: CardSpec) {
  const faces = facesOf(spec);
  const key = `${spec.key}\n${faces.signature}`;
  let url = images.get(key);
  if (!url) images.set(key, (url = faces.front.toDataURL("image/png")));
  return url;
}
function FaceImage({ spec }: { spec: CardSpec }) {
  useLocale();
  return <img className="cd-face" src={faceImage(spec)} alt="" draggable={false} />;
}

/** A card too small to bother the GPU with. */
export function MiniCard({ spec, onClick, caption }: { spec: CardSpec; onClick?: () => void; caption?: string }) {
  useLocale();
  return (
    <button type="button" className="cd-mini" onClick={onClick} aria-label={spec.label} title={caption}>
      <span className="cd-mini-card" style={{ background: surfaceOf(spec), opacity: spec.dim < 1 ? 0.75 : 1 }}>
        <FaceImage spec={spec} />
      </span>
    </button>
  );
}
