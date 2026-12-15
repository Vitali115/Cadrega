/**
 * Moving the Riepilogo's sections by the pointer (card.rs `press_at`, `drag_to`, `release`): a press
 * on a section's title or its grip that goes past the threshold is a drag; the slot it would drop at
 * follows the pointer (how many drawn sections' middles are above it); let go, the section drops
 * there and the layout is kept for every chat. A short press is still the press that folds the
 * section; the click that ends a drag folds nothing. Escape or a cancelled pointer leaves it where it
 * was. Only state changes when the slot does: no layout is read but the blocks' boxes, once a move.
 */
import { useRef, useState, type PointerEvent, type RefObject } from "react";
import { dropAt, DRAG_THRESHOLD, slotAt, type SectionKey, type SectionPrefs } from "./prefs";
import type { DragState } from "./Section";

/**
 * A listener on the window for the length of one drag, and its removal.
 */
function hold<K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void, capture = false): () => void {
  // Outside the front-only rule: a drag the person started on this card with its own press, held
  // only until that press ends (or Escape), never while the card is parked.
  window.addEventListener(type, fn, capture);
  return () => window.removeEventListener(type, fn, capture);
}

export function useSectionDrag(card: RefObject<HTMLElement | null>, shown: readonly SectionKey[], prefs: SectionPrefs, commit: (next: SectionPrefs) => void) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const latest = useRef({ shown, prefs, commit });
  latest.current = { shown, prefs, commit };
  const begin = (section: SectionKey, event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !card.current) return;
    const from = event.clientY;
    let active = false;
    let current: DragState | null = null;
    const boxes = () =>
      [...(card.current?.querySelectorAll<HTMLElement>("[data-section-block]") ?? [])].map((el) => {
        const r = el.getBoundingClientRect();
        return [r.top, r.bottom] as const;
      });
    const move = (e: globalThis.PointerEvent) => {
      if (!active && Math.abs(e.clientY - from) < DRAG_THRESHOLD) return;
      active = true;
      e.preventDefault();
      const slot = slotAt(e.clientY, boxes());
      if (current?.slot === slot) return;
      current = { section, slot };
      setDrag(current);
    };
    const end = (drop: boolean) => {
      for (const off of offs) off();
      if (active) {
        // The click that ends a drag is no press on the title: it folds nothing.
        const off = hold(
          "click",
          (e) => {
            e.stopPropagation();
            e.preventDefault();
            off();
          },
          true,
        );
        setTimeout(off, 0);
      }
      if (drop && active && current) {
        const { prefs, shown, commit } = latest.current;
        const next = dropAt(prefs, section, shown, current.slot);
        if (next !== prefs) commit(next);
      }
      current = null;
      setDrag(null);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !active) return;
      e.preventDefault();
      e.stopPropagation();
      end(false);
    };
    const offs = [hold("pointermove", move), hold("pointerup", up), hold("pointercancel", cancel), hold("keydown", key, true)];
  };
  return { drag, begin };
}
