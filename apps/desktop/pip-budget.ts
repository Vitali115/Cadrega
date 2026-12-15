/**
 * What the picture-in-picture may spend on pictures (pip.ts, browser-host.ts `picture`). A
 * deck over a chat that started others shows the pages of the whole tree, and ten chats
 * driving pages at four pictures a second each would be forty captures a second in the
 * helper. The decks say which cards they show (`pip.showing`); a page's pictures follow
 * where its card stands: the front card up to four a second, the others in view once a
 * second, cards no deck shows none at all, but one when they come into view. A page with no
 * picture yet always gets its first: without it there is no card to rank.
 */

/** Where a page's card stands in the decks that draw it now. */
export type PipPlace = "front" | "shown" | "hidden";
/** What one deck shows (the app's, the pill's): its front card and every card in view. */
export interface PipShowing {
  front: string | null;
  ids: readonly string[];
}
/** The least time between two pictures of a page, by where its card stands (ms). */
export const PIP_GAP = { front: 250, shown: 1000 } as const;
/** A card no deck shows still says when its page last worked, at most once a second: the
 * deck picks the five most recently active (pip/deck.ts `deckCards`). */
export const PIP_ACTIVE_GAP = 1000;

/** The best place a page's card has in any deck. */
export function pipPlace(id: string, decks: Iterable<PipShowing>): PipPlace {
  let place: PipPlace = "hidden";
  for (const deck of decks) {
    if (deck.front === id) return "front";
    if (deck.ids.includes(id)) place = "shown";
  }
  return place;
}

/**
 * How long until a page may be captured (ms), or null for not now: a card out of view gets
 * no picture until it comes into view. `soon`: it just came into view, and its picture,
 * taken while it was hidden, is stale: it is caught up at the front's pace.
 */
export function pipDelay(place: PipPlace, pictured: boolean, last: number, now: number, soon = false): number | null {
  if (place === "hidden") return pictured ? null : 0;
  const gap = soon ? PIP_GAP.front : PIP_GAP[place];
  return Math.max(0, last + gap - now);
}

/** The cards in view in `after` and in none of `before`'s decks. */
export function pipNewlyShown(before: Iterable<PipShowing>, after: Iterable<PipShowing>): string[] {
  const was = new Set<string>();
  for (const deck of before) for (const id of deck.ids) was.add(id);
  const out = new Set<string>();
  for (const deck of after) for (const id of deck.ids) if (!was.has(id)) out.add(id);
  return [...out];
}
