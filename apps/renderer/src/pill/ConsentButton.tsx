import { useRef, type MouseEvent } from "react";
import { CONSENT_ARM_MS, pageInSight, pageShownSince } from "./consent";

/**
 * Whether a control drawn for `key` (what it shows, exactly) has itself been IN SIGHT, unchanged,
 * for CONSENT_ARM_MS: the guard against something swapped under the pointer, or drawn where the
 * person could not see it. Only time in sight counts: the page visible (`pageInSight`, and since
 * it last came back, `pageShownSince`) and, where the caller knows better, `inSight` (the island:
 * the window not away). Content drawn out of sight arms from the moment it is seen; a new mount,
 * another key, or a return into sight starts its time again. Shared by «Consenti» in the pill and
 * every button of the island (island/parts.tsx `IslandButton`): one arming rule (review R3).
 */
export function useArming(key: string, inSight = true) {
  const shown = useRef<{ key: string; seenAt: number | null } | null>(null);
  const now = Date.now();
  const sight = inSight && pageInSight();
  if (!shown.current || shown.current.key !== key) shown.current = { key, seenAt: sight ? now : null };
  else if (!sight) shown.current.seenAt = null;
  else if (shown.current.seenAt === null) shown.current.seenAt = now;
  return () => {
    const s = shown.current;
    if (!s || s.key !== key || !inSight || !pageInSight()) return false;
    // In sight now, and never seen in sight before this press: it arms from here.
    if (s.seenAt === null) {
      s.seenAt = Date.now();
      return false;
    }
    return Date.now() - Math.max(s.seenAt, pageShownSince()) >= CONSENT_ARM_MS;
  };
}

/**
 * «Consenti» in the pill, for one permission as it is drawn (its approval id and its exact text):
 * it takes a click only once it has itself been on screen, unchanged, for CONSENT_ARM_MS, the
 * guard against a request swapped under the pointer. Its time is its own: a new mount, or another
 * id or text, starts it again, so a permission that went out of sight (behind one that can only be
 * opened, or another chat in its place) and comes back always arms anew. Its parents key it by id
 * and text, so the dim animation (pill.css `pl-arm`) restarts with it.
 */
export function ConsentButton({
  id,
  text,
  label,
  className,
  tabIndex,
  onConsent,
}: {
  id: string;
  text: string;
  label: string;
  className: string;
  /** -1 where the button must not take the keyboard (the island, over the composer). */
  tabIndex?: number;
  onConsent: () => void;
}) {
  const armed = useArming(`${id}\u0000${text}`);
  return (
    <button
      type="button"
      className={className}
      tabIndex={tabIndex}
      data-arming
      onClick={(e: MouseEvent) => {
        e.stopPropagation();
        if (!armed()) return;
        onConsent();
      }}
    >
      {label}
    </button>
  );
}
