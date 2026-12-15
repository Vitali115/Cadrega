/**
 * The deck's rules without its drawing (PipDeck.tsx): Codex's picture-in-picture
 * stack (sky.node PIPStackController, ChatGPT desktop 26.928), values in points.
 */
/** A picture of a page an agent works on (apps/desktop/browser-host.ts PipCard). */
export interface PipCard {
  id: string;
  conversationId: string;
  title: string;
  url: string;
  image: string;
  width: number;
  height: number;
  at: number;
  /** When an agent last worked on the page (ms); absent from older helpers, `at` then. */
  active?: number;
  /** The person holds the page for a moment: it goes back to the agent at `until` (ms) unless `field`. */
  held?: { until: number; field?: boolean };
  /** The person took the page. */
  takenOver?: boolean;
  /** The part of the page's view the picture holds, in the view's points (the page's CSS viewport ×
   * its zoom × a fixed viewport's shrink): the agent's pointer is mapped through it onto the card. */
  frame?: { width: number; height: number };
  /** The person put the page in the picture-in-picture themselves («Mostra nel Picture-in-Picture»):
   * it stays over every chat until they take it off. */
  pinned?: boolean;
  /** A video plays in the page: «Video in PiP» can float it in Chromium's own window. */
  video?: boolean;
  /** A word for the person about their command on the page, for a few seconds («Il video non c'è più»). */
  notice?: string;
}
/**
 * The agent's pointer on a page, as the desktop says it (apps/desktop/browser-host.ts
 * `CursorEvent`): in the page view's points, with the view's size (`frame`).
 */
export interface PipCursorEvent {
  tabId: string;
  kind: "move" | "appear" | "hide";
  x: number;
  y: number;
  animate: boolean;
  /** The agent is about to act there: the deck flies the pointer even when the app is not in front. */
  flight?: boolean;
  frame: { width: number; height: number };
  /** When the desktop said it (ms since the epoch). */
  at?: number;
}
export interface PipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type PipCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export const CORNERS: PipCorner[] = ["top-left", "top-right", "bottom-left", "bottom-right"];
/** 24 pt from the chat's edges; each card behind 28 pt sideways and 22 pt up or down; five at most. */
export const MARGIN = 24,
  FAN_X = 28,
  FAN_Y = 22,
  VISIBLE = 5;
export const PIP_SIZE = { min: 100, max: 400, initial: 400 };
/**
 * A drag of the front card of the deck under the pill: released this far from where it rests,
 * the deck goes back over the chat (docs/browser.md, «Pill»); short of it, the card springs back.
 */
export const PILL_OUT = 64;
export const outOfPill = (dx: number, dy: number) => Math.hypot(dx, dy) >= PILL_OUT;

/**
 * The cards a deck shows and their order: new pages join at the back, the
 * front stays until the person brings another one forward.
 */
export class PipCards {
  private cards = new Map<string, PipCard>();
  private order: string[] = [];
  set(card: PipCard) {
    if (!this.cards.has(card.id)) this.order.push(card.id);
    this.cards.set(card.id, card);
  }
  drop(id: string) {
    this.cards.delete(id);
    this.order = this.order.filter((x) => x !== id);
  }
  promote(id: string) {
    if (!this.cards.has(id)) return;
    this.order = [id, ...this.order.filter((x) => x !== id)];
  }
  list(conversationId?: string) {
    return this.order.map((id) => this.cards.get(id)!).filter((c) => !conversationId || c.conversationId === conversationId);
  }
  /** The cards of any of these chats (a chat and those started under it), in deck order. */
  listOf(conversations: ReadonlySet<string>) {
    return this.order.map((id) => this.cards.get(id)!).filter((c) => conversations.has(c.conversationId));
  }
}

/** A chat as the web build's window holds it, what `startedUnder` reads of it. */
interface TreeChat {
  id: string;
  title: string;
  provider: string;
  bot?: unknown;
  createdAt?: number;
  updatedAt: number;
  orchestra?: { parent: string } | null;
}
/**
 * The chats started under `front` at any depth, depth first, each chat's own in the order
 * they were made: the web build's window says them to the deck, as the native shell does
 * (apps/shell/src/deck.rs `deck_chats`). A detached chat has no link and is not of it.
 */
export function startedUnder(all: readonly TreeChat[], front: string) {
  const out: { id: string; title: string; provider: string; depth: number }[] = [];
  if (!front) return out;
  const children = new Map<string, TreeChat[]>();
  for (const c of all) {
    const parent = c.orchestra?.parent;
    if (!parent || c.bot) continue;
    children.set(parent, [...(children.get(parent) ?? []), c]);
  }
  if (!children.size) return out;
  const made = (c: TreeChat) => c.createdAt ?? c.updatedAt;
  for (const list of children.values()) list.sort((a, b) => made(a) - made(b) || a.id.localeCompare(b.id));
  const seen = new Set([front]);
  const stack: [TreeChat, number][] = [...(children.get(front) ?? [])].reverse().map((c) => [c, 0]);
  while (stack.length) {
    const [c, depth] = stack.pop()!;
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    out.push({ id: c.id, title: c.title.slice(0, 200), provider: c.provider, depth });
    stack.push(...[...(children.get(c.id) ?? [])].reverse().map((u): [TreeChat, number] => [u, depth + 1]));
  }
  return out;
}

const activeOf = (c: PipCard) => c.active ?? c.at;
/**
 * The cards a deck shows of more than it can fan (a chat's and its started chats' pages):
 * the front stays (the person brought it forward, or it came first), with the four most
 * recently active behind it, the chat in front's own pages first when two are as recent;
 * in deck order, so a card keeps its place while it stays. `presented`: the page the panel
 * shows, whose card leaves. `more`: the cards left out, said as "+N".
 */
export function deckCards(cards: PipCard[], front: string, presented?: string | null) {
  const all = presented ? cards.filter((c) => c.id !== presented) : cards;
  if (all.length <= VISIBLE) return { shown: all, more: 0 };
  const [first, ...rest] = all;
  const order = new Map(all.map((c, i) => [c.id, i]));
  const own = (c: PipCard) => (c.conversationId === front ? 0 : 1);
  const chosen = new Set(
    [...rest]
      .sort((a, b) => activeOf(b) - activeOf(a) || own(a) - own(b) || order.get(a.id)! - order.get(b.id)!)
      .slice(0, VISIBLE - 1)
      .map((c) => c.id),
  );
  const shown = [first!, ...rest.filter((c) => chosen.has(c.id))];
  return { shown, more: all.length - shown.length };
}

/** A card's size: the deck's size on its longest side, the picture's proportions. */
export function cardSize(card: Pick<PipCard, "width" | "height">, size: number) {
  const r = size / Math.max(card.width, card.height, 1);
  return { w: Math.max(1, Math.round(card.width * r)), h: Math.max(1, Math.round(card.height * r)) };
}
export const isLeft = (c: PipCorner) => c.endsWith("left"),
  isTop = (c: PipCorner) => c.startsWith("top");
/** The point the deck hangs from in a corner of the chat. */
export function cornerPoint(area: PipRect, corner: PipCorner) {
  return {
    x: isLeft(corner) ? area.x + MARGIN : area.x + area.width - MARGIN,
    y: isTop(corner) ? area.y + MARGIN : area.y + area.height - MARGIN,
  };
}
/** Where card `i` rests when the deck hangs from `point` in `corner`: always towards the inside. */
export function rest(corner: PipCorner, point: { x: number; y: number }, w: number, h: number, i: number) {
  return {
    x: isLeft(corner) ? point.x + i * FAN_X : point.x - w - i * FAN_X,
    y: isTop(corner) ? point.y + i * FAN_Y : point.y - h - i * FAN_Y,
  };
}
/**
 * Room kept between the deck and an obstacle (the activity panel): Codex grows
 * obstacles by 12 pt in code; in the 15.04.05 recording the cards stand 18.5 pt
 * below the summary's painted edge, its box reaching past what it paints.
 */
export const OBSTACLE_GAP = 18;
const overlaps = (a: PipRect, b: PipRect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
/**
 * The point a deck hangs from in a corner, moved off what floats over the chat:
 * a deck at the top goes below an obstacle, one at the bottom above it, at most
 * six times (Codex's passes). `deck` is the whole deck: its front and the fan.
 */
export function anchor(area: PipRect, corner: PipCorner, deck: { w: number; h: number }, obstacles: PipRect[] = []) {
  const point = cornerPoint(area, corner);
  const grown = obstacles
    .filter((o) => o.width > 0 && o.height > 0)
    .map((o) => ({ x: o.x - OBSTACLE_GAP, y: o.y - OBSTACLE_GAP, width: o.width + 2 * OBSTACLE_GAP, height: o.height + 2 * OBSTACLE_GAP }));
  for (let pass = 0; pass < 6; pass++) {
    const box = {
      x: isLeft(corner) ? point.x : point.x - deck.w,
      y: isTop(corner) ? point.y : point.y - deck.h,
      width: deck.w,
      height: deck.h,
    };
    const hit = grown.find((o) => overlaps(box, o));
    if (!hit) break;
    point.y = isTop(corner) ? hit.y + hit.height : hit.y;
  }
  return point;
}
/**
 * How a drag of the deck ends, from a pointer event its window hears anywhere (PipDeck's
 * listeners are the window's, not a card's): a release; a cancel (`pointercancel`, the
 * capture lost); or a move with no button held, which is a release that never reached the
 * window (Electron forwards only moves to a window letting clicks through, and a window
 * hidden or stepped aside hears nothing), taken where the drag last was. Null: not an end,
 * or not this drag's pointer.
 */
export function dragEnd(drag: { pointer: number } | null, e: { type: string; pointerId: number; buttons?: number }): "release" | "cancel" | null {
  if (!drag || e.pointerId !== drag.pointer) return null;
  if (e.type === "pointerup") return "release";
  if (e.type === "pointercancel" || e.type === "lostpointercapture") return "cancel";
  if (e.type === "pointermove" && e.buttons === 0) return "release";
  return null;
}
/**
 * A pointer that has not moved for this long before its release was at rest: the deck is let
 * go, not thrown (NSPanGestureRecognizer's velocity, which Codex reads, falls to nothing too).
 */
export const STILL_MS = 100;
/** The velocity a release throws the deck with: the drag's last, or none from a pointer at rest. */
export function releaseVelocity(velocity: { x: number; y: number }, sinceLastMove: number) {
  return sinceLastMove > STILL_MS ? { x: 0, y: 0 } : velocity;
}

/**
 * Codex's springs (mass 1): the front while dragged and after release; the cards behind
 * softer the further back they stand (d = their place in the deck).
 */
export const SPRING = {
  drag: (d: number) => (d ? { k: 260 / (1 + 0.18 * d), c: 32 / (1 + 0.08 * d) } : { k: 900, c: 55 }),
  release: (d: number) => (d ? { k: 150 / (1 + 0.18 * d), c: 30 / (1 + 0.08 * d) } : { k: 320, c: 42 }),
};
/**
 * A card's body moved `elapsed` seconds towards `target` on a spring, in real time and in steps
 * of at most 1/120 s (stable springs, the same motion when the window gets few frames; a quarter
 * of a second at most, as after a stall). The target is read each frame, so a deck whose
 * corner, area or obstacles change on the way goes where they are now. True once at rest there.
 */
export function springTo(body: { x: number; y: number; vx: number; vy: number }, target: { x: number; y: number }, spring: { k: number; c: number }, elapsed: number) {
  const time = Math.min(0.25, Math.max(0, elapsed));
  const steps = Math.max(1, Math.ceil(time * 120)),
    dt = time / steps;
  for (let n = 0; n < steps; n++) {
    body.vx += (-spring.k * (body.x - target.x) - spring.c * body.vx) * dt;
    body.vy += (-spring.k * (body.y - target.y) - spring.c * body.vy) * dt;
    body.x += body.vx * dt;
    body.y += body.vy * dt;
  }
  if (Math.abs(body.x - target.x) <= 0.5 && Math.abs(body.y - target.y) <= 0.5 && Math.hypot(body.vx, body.vy) <= 2) {
    body.x = target.x;
    body.y = target.y;
    body.vx = body.vy = 0;
    return true;
  }
  return false;
}
/** Where each card of a deck at rest stands: hung from its corner, clear of the obstacles, fanned inwards. */
export function restingTargets(area: PipRect, corner: PipCorner, sizes: { w: number; h: number }[], obstacles: PipRect[] = []) {
  const point = anchor(area, corner, deckBox(sizes), obstacles);
  return sizes.map((s, i) => rest(corner, point, s.w, s.h, i));
}

/** The size of a whole deck: its front and the cards fanned behind it. */
export function deckBox(sizes: { w: number; h: number }[]) {
  return {
    w: Math.max(0, ...sizes.map((s, i) => s.w + i * FAN_X)),
    h: Math.max(0, ...sizes.map((s, i) => s.h + i * FAN_Y)),
  };
}
/**
 * The corner a released deck goes to: where the throw would land (velocity ×
 * 0.55 × 0.18–0.45 s), less a bonus for corners the throw points at.
 */
export function landing(
  area: PipRect,
  front: { x: number; y: number; w: number; h: number },
  velocity: { x: number; y: number },
  fallback: PipCorner,
  deck: { w: number; h: number } = front,
  obstacles: PipRect[] = [],
) {
  const speed = Math.hypot(velocity.x, velocity.y);
  const t = 0.55 * Math.min(0.45, 0.18 + speed / 5000);
  const px = front.x + velocity.x * t,
    py = front.y + velocity.y * t;
  let best = fallback,
    score = Infinity;
  for (const c of CORNERS) {
    const r = rest(c, anchor(area, c, deck, obstacles), front.w, front.h, 0);
    const toward = speed
      ? ((r.x - front.x) * velocity.x + (r.y - front.y) * velocity.y) / (Math.hypot(r.x - front.x, r.y - front.y) || 1) / speed
      : 0;
    const s = Math.hypot(r.x - px, r.y - py) - speed * toward * 0.12;
    if (s < score) {
      score = s;
      best = c;
    }
  }
  return best;
}

/** A chat started under the one in front, as the deck hears of it (bridge.ts `PipChat`). */
export interface DeckChat {
  id: string;
  title: string;
  provider: string;
  depth: number;
}
/** The chat in front and the chats started under it, and those by id for their cards' labels. */
export function deckTree(front: string, chats: DeckChat[] = []) {
  return {
    tree: new Set([front, ...chats.map((c) => c.id)].filter(Boolean)),
    chats: new Map(chats.map((c) => [c.id, c])),
  };
}

/**
 * The cards over the chat in front: its pages and its tree's, five at most (`deckCards`).
 * While the panel shows one of them (`presented`), the deck steps aside as it always did
 * when only the chat's own pages are there; with pages of other chats, only the card of
 * the page the panel shows leaves.
 */
export function treeCards(
  store: PipCards,
  front: string,
  tree: ReadonlySet<string>,
  context: { presented: boolean; presentedPage?: string | null; hidden?: boolean },
) {
  const away = (c: PipCard) => context.presented && !!context.presentedPage && c.id === context.presentedPage;
  // The person's own pages (`pinned`) stay over every chat until they take them off: neither
  // «Nascondi per questa chat» nor another page in the panel sends them away, only their own
  // page in the panel (it is there already).
  const mine = new Set(store.list().filter((c) => c.pinned && !away(c)).map((c) => c.id));
  const agents = !front || context.hidden ? [] : store.listOf(tree).filter((c) => !c.pinned);
  const others = agents.some((c) => c.conversationId !== front);
  const theirs = new Set(context.presented && !others ? [] : agents.filter((c) => !away(c)).map((c) => c.id));
  const all = store.list().filter((c) => mine.has(c.id) || theirs.has(c.id));
  const { shown, more } = deckCards(all, front);
  return { cards: shown, more };
}

/** Whose a card is, said on it only when it is not the chat in front's own page, nor the person's. */
export function cardLabel(card: Pick<PipCard, "conversationId" | "pinned">, front: string, chats: ReadonlyMap<string, DeckChat>) {
  return card.conversationId !== front && !card.pinned ? chats.get(card.conversationId) : undefined;
}
