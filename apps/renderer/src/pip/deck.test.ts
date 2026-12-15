import { describe, expect, it } from "vitest";
import {
  OBSTACLE_GAP,
  PipCards,
  SPRING,
  STILL_MS,
  anchor,
  cardLabel,
  cardSize,
  cornerPoint,
  deckBox,
  deckCards,
  deckTree,
  dragEnd,
  landing,
  releaseVelocity,
  rest,
  restingTargets,
  springTo,
  startedUnder,
  treeCards,
  type PipCard,
  type PipRect,
} from "./deck";

const card = (id: string, conversationId = "a", width = 1280, height = 800): PipCard => ({
  id,
  conversationId,
  title: id,
  url: "https://example.test/" + id,
  image: "data:image/jpeg;base64,",
  width,
  height,
  at: 0,
});
const area = { x: 100, y: 50, width: 1000, height: 800 };

describe("picture-in-picture deck", () => {
  it("keeps the front: new pages join at the back, a card behind comes forward only when chosen", () => {
    const deck = new PipCards();
    deck.set(card("one"));
    deck.set(card("two"));
    deck.set(card("other", "b"));
    deck.set({ ...card("one"), at: 5 });
    expect(deck.list("a").map((c) => c.id)).toEqual(["one", "two"]);
    expect(deck.list("a")[0]!.at).toBe(5);
    deck.promote("two");
    expect(deck.list().map((c) => c.id)).toEqual(["two", "one", "other"]);
    deck.drop("two");
    expect(deck.list("a").map((c) => c.id)).toEqual(["one"]);
  });

  it("sizes a card by its longest side, in the picture's proportions", () => {
    expect(cardSize({ width: 1280, height: 800 }, 400)).toEqual({ w: 400, h: 250 });
    expect(cardSize({ width: 600, height: 900 }, 300)).toEqual({ w: 200, h: 300 });
  });

  it("hangs the deck 24 pt from a corner and fans the cards behind 28 and 22 pt towards the inside", () => {
    const tr = cornerPoint(area, "top-right");
    expect(tr).toEqual({ x: 1076, y: 74 });
    expect(rest("top-right", tr, 400, 250, 0)).toEqual({ x: 676, y: 74 });
    expect(rest("top-right", tr, 400, 250, 2)).toEqual({ x: 620, y: 118 });
    const bl = cornerPoint(area, "bottom-left");
    expect(rest("bottom-left", bl, 400, 250, 0)).toEqual({ x: 124, y: 576 });
    // Behind, at the bottom: bottom edges 22 pt higher each, to the right.
    expect(rest("bottom-left", bl, 400, 200, 1)).toEqual({ x: 152, y: 604 });
  });

  it("sends a released deck to the corner the throw points at, or the nearest when dropped", () => {
    const front = { x: 500, y: 300, w: 400, h: 250 };
    expect(landing(area, front, { x: -1400, y: 900 }, "top-right")).toBe("bottom-left");
    expect(landing(area, front, { x: 1400, y: -900 }, "bottom-left")).toBe("top-right");
    expect(landing(area, { ...front, x: 130, y: 60 }, { x: 0, y: 0 }, "bottom-right")).toBe("top-left");
  });

  it("keeps the deck clear of what floats over the chat: below it at the top, above it at the bottom", () => {
    const deck = deckBox([{ w: 400, h: 250 }, { w: 400, h: 250 }]);
    expect(deck).toEqual({ w: 428, h: 272 });
    expect(anchor(area, "top-right", deck)).toEqual(cornerPoint(area, "top-right"));
    // The activity panel in the top-right corner: the deck hangs 18 pt under its edge.
    const panel = { x: 700, y: 58, width: 392, height: 300 };
    expect(anchor(area, "top-right", deck, [panel])).toEqual({ x: 1076, y: 358 + OBSTACLE_GAP });
    // A panel on the other side leaves the deck where it was.
    expect(anchor(area, "top-left", deck, [panel])).toEqual(cornerPoint(area, "top-left"));
    const low = { x: 900, y: 700, width: 180, height: 80 };
    expect(anchor(area, "bottom-right", deck, [low])).toEqual({ x: 1076, y: 700 - OBSTACLE_GAP });
  });

  it("fans the front and the four most recently active, the rest as +N, the chat in front's own first on a tie", () => {
    const at = (id: string, conversationId: string, active: number) => ({ ...card(id, conversationId), active });
    const cards = [at("front", "a", 1), at("k1", "kid", 10), at("k2", "kid", 50), at("own", "a", 40), at("k3", "kid", 40), at("k4", "kid", 30), at("k5", "kid", 20)];
    const { shown, more } = deckCards(cards, "a");
    // The front stays though it is the least active; behind it the four most recent, in deck order.
    expect(shown.map((c) => c.id)).toEqual(["front", "k2", "own", "k3", "k4"]);
    expect(more).toBe(2);
    // As recent as a started chat's page: the chat in front's own wins the place.
    const tie = deckCards([at("front", "a", 1), at("k1", "kid", 9), at("k2", "kid", 9), at("k3", "kid", 9), at("k4", "kid", 9), at("own", "a", 9)], "a");
    expect(tie.shown.map((c) => c.id)).toEqual(["front", "k1", "k2", "k3", "own"]);
    expect(tie.more).toBe(1);
    // Five or fewer: all of them, nothing more.
    expect(deckCards(cards.slice(0, 3), "a")).toEqual({ shown: cards.slice(0, 3), more: 0 });
  });

  it("drops only the card of the page the panel shows", () => {
    const cards = ["p1", "p2", "p3", "p4", "p5", "p6"].map((id) => card(id, id === "p1" ? "a" : "kid"));
    const { shown, more } = deckCards(cards, "a", "p3");
    expect(shown.map((c) => c.id)).not.toContain("p3");
    expect(shown).toHaveLength(5);
    expect(more).toBe(0);
  });

  it("lists the cards of the chat in front and of its tree, labelling only the others'", () => {
    const store = new PipCards();
    store.set(card("own", "a"));
    store.set(card("kid-page", "kid"));
    store.set(card("grandkid-page", "grandkid"));
    store.set(card("elsewhere", "b"));
    const chats = [
      { id: "kid", title: "Test dell'API", provider: "claude", depth: 0 },
      { id: "grandkid", title: "Revisione", provider: "grok", depth: 1 },
    ];
    const { tree, chats: byId } = deckTree("a", chats);
    const { cards } = treeCards(store, "a", tree, { presented: false });
    expect(cards.map((c) => c.id)).toEqual(["own", "kid-page", "grandkid-page"]);
    expect(cards.map((c) => cardLabel(c, "a", byId)?.title)).toEqual([undefined, "Test dell'API", "Revisione"]);
    // The panel shows the chat's own page: with its tree's pages there, only that card leaves.
    expect(treeCards(store, "a", tree, { presented: true, presentedPage: "own" }).cards.map((c) => c.id)).toEqual(["kid-page", "grandkid-page"]);
    // With no tree, the whole deck steps aside, as it always has.
    expect(treeCards(store, "a", deckTree("a").tree, { presented: true, presentedPage: "own" }).cards).toEqual([]);
    // The new chat's page has no deck.
    expect(treeCards(store, "", tree, { presented: false }).cards).toEqual([]);
  });

  it("keeps the person's own pages over every chat until they take them off", () => {
    const store = new PipCards();
    store.set(card("agent-page", "a"));
    store.set({ ...card("video", "b"), pinned: true });
    const { tree } = deckTree("a");
    const ids = (context: Parameters<typeof treeCards>[3], front = "a") => treeCards(store, front, deckTree(front).tree, context).cards.map((c) => c.id);
    // Pinned in chat b, it shows over chat a beside a's agent's page, unlabelled (it is the person's).
    expect(ids({ presented: false })).toEqual(["agent-page", "video"]);
    expect(cardLabel(store.list()[1]!, "a", deckTree("a", [{ id: "b", title: "B", provider: "demo", depth: 0 }]).chats)).toBeUndefined();
    // Over another chat, and over the new chat's page, it is still there.
    expect(ids({ presented: false }, "c")).toEqual(["video"]);
    expect(ids({ presented: false }, "")).toEqual(["video"]);
    // «Nascondi per questa chat» sends the agent's pages away, not the person's.
    expect(ids({ presented: false, hidden: true })).toEqual(["video"]);
    // The panel showing the chat's own page sends the agent's cards away; the person's stays,
    // unless it is the page the panel shows.
    expect(ids({ presented: true, presentedPage: "agent-page" })).toEqual(["video"]);
    expect(treeCards(store, "b", deckTree("b").tree, { presented: true, presentedPage: "video" }).cards).toEqual([]);
    // Taken off (the same command again, or × on its card): the desktop drops it.
    store.drop("video");
    expect(ids({ presented: false })).toEqual(["agent-page"]);
    // A page the agent works on that the person pinned too is one card, the person's.
    store.set({ ...card("agent-page", "a"), pinned: true });
    expect(treeCards(store, "a", tree, { presented: false, hidden: true }).cards.map((c) => [c.id, c.pinned])).toEqual([["agent-page", true]]);
  });

  it("finds the chats started under a chat at any depth, as the shell does", () => {
    const chat = (id: string, parent?: string, createdAt = 1, extra: object = {}) => ({ id, title: id, provider: "demo", updatedAt: 1, createdAt, orchestra: parent ? { parent } : undefined, ...extra });
    const all = [chat("p"), chat("kid", "p", 2), chat("grandkid", "kid", 3), chat("sibling", "p", 4), chat("other", "q"), chat("bot", "p", 5, { bot: { name: "B" } })];
    expect(startedUnder(all, "p").map((c) => [c.id, c.depth])).toEqual([["kid", 0], ["grandkid", 1], ["sibling", 0]]);
    expect(startedUnder(all, "kid").map((c) => c.id)).toEqual(["grandkid"]);
    expect(startedUnder(all, "")).toEqual([]);
  });
});

describe("pulling the deck out of the pill (outOfPill)", () => {
  it("brings the deck back past PILL_OUT points in any direction, and not short of it", async () => {
    const { outOfPill, PILL_OUT } = await import("./deck");
    expect(outOfPill(0, PILL_OUT)).toBe(true);
    expect(outOfPill(-50, 45)).toBe(true);
    expect(outOfPill(0, PILL_OUT - 1)).toBe(false);
    expect(outOfPill(30, 20)).toBe(false);
  });
});

describe("a drag of the deck always ends (dragEnd)", () => {
  const drag = { pointer: 1 };
  it("ends on a release anywhere, and on a cancel", () => {
    expect(dragEnd(drag, { type: "pointerup", pointerId: 1, buttons: 0 })).toBe("release");
    expect(dragEnd(drag, { type: "pointercancel", pointerId: 1 })).toBe("cancel");
  });
  it("ends when its capture is lost, wherever that is said (the card, the document)", () => {
    expect(dragEnd(drag, { type: "lostpointercapture", pointerId: 1, buttons: 1 })).toBe("cancel");
  });
  it("takes a move with no button held as the release that never came", () => {
    // Electron forwards only moves to a window that lets clicks through: the release went elsewhere.
    expect(dragEnd(drag, { type: "pointermove", pointerId: 1, buttons: 0 })).toBe("release");
    // Held, a move is the drag going on.
    expect(dragEnd(drag, { type: "pointermove", pointerId: 1, buttons: 1 })).toBeNull();
  });
  it("hears only its own pointer, and nothing with no drag", () => {
    expect(dragEnd(drag, { type: "pointerup", pointerId: 2, buttons: 0 })).toBeNull();
    expect(dragEnd(null, { type: "pointerup", pointerId: 1, buttons: 0 })).toBeNull();
    expect(dragEnd(drag, { type: "pointerdown", pointerId: 1, buttons: 1 })).toBeNull();
  });
  it("lets a deck go after the pointer rested: no throw from the drag's old speed", () => {
    const fast = { x: -2400, y: 900 };
    expect(releaseVelocity(fast, 12)).toEqual(fast);
    expect(releaseVelocity(fast, STILL_MS + 1)).toEqual({ x: 0, y: 0 });
    // Brought near the top left with a fast last move down, then held: the nearest corner, not the throw's.
    const front = { x: 140, y: 120, w: 400, h: 250 };
    expect(landing(area, front, { x: 0, y: 3600 }, "top-right")).toBe("bottom-left");
    expect(landing(area, front, releaseVelocity({ x: 0, y: 3600 }, 400), "top-right")).toBe("top-left");
  });
});

describe("the deck under the activity panel, whatever the panel does", () => {
  const sizes = [
    { w: 400, h: 250 },
    { w: 400, h: 250 },
    { w: 400, h: 250 },
  ];
  // The activity panel in the chat's top-right corner, 8 pt from its top.
  const panel = (height: number, x = 700): PipRect => ({ x, y: area.y + 8, width: 392, height });
  const front = (obstacles: PipRect[]) => restingTargets(area, "top-right", sizes, obstacles)[0]!;
  const under = (o: PipRect) => o.y + o.height + OBSTACLE_GAP;

  it("passes under it at 18 pt when it opens, goes back to the corner when it closes", () => {
    expect(front([])).toEqual({ x: 676, y: 74 });
    expect(front([panel(42)]).y).toBe(under(panel(42)));
    expect(front([]).y).toBe(74);
  });
  it("follows it as it grows or shrinks", () => {
    for (const h of [42, 110, 300, 64]) expect(front([panel(h)]).y).toBe(under(panel(h)));
    // The cards behind stay fanned from the front, below the panel too.
    const all = restingTargets(area, "top-right", sizes, [panel(110)]);
    expect(all.map((t) => t.y)).toEqual([under(panel(110)), under(panel(110)) + 22, under(panel(110)) + 44]);
  });
  it("stays in the corner while the panel, sliding in from the wall, does not reach it yet", () => {
    // Opening, the panel comes from the right: until its grown box meets the deck's, the deck stays.
    const deckLeft = area.x + area.width - 24 - deckBox(sizes).w;
    expect(front([panel(42, area.x + area.width + 40)]).y).toBe(74);
    expect(front([panel(42, deckLeft + deckBox(sizes).w + OBSTACLE_GAP - 1)]).y).toBe(under(panel(42)));
  });
  it("ends 18 pt under it after changes made while it is on its spring", () => {
    // A deck let go far from its corner, while the panel opens (sliding in), grows, closes and opens
    // again: its target is read each frame, so it ends where the last panel puts it.
    const body = { x: 200, y: 600, vx: 900, vy: -1400 };
    const frames = 60 * 3;
    const panelAt = (i: number): PipRect[] => {
      if (i < 20) return [panel(42, area.x + area.width + 40 - i * 20)];
      if (i < 50) return [panel(42)];
      if (i < 70) return [panel(42 + (i - 50) * 4)];
      if (i < 80) return [];
      return [panel(120)];
    };
    let rested = false;
    for (let i = 0; i < frames; i++) rested = springTo(body, front(panelAt(i)), SPRING.release(0), 1 / 60);
    expect(rested).toBe(true);
    expect(body).toEqual({ ...front([panel(120)]), vx: 0, vy: 0 });
    expect(body.y).toBe(under(panel(120)));
  });
  it("keeps the deck above what floats at the bottom, at 18 pt", () => {
    const low = { x: 800, y: 700, width: 250, height: 80 };
    const t = restingTargets(area, "bottom-right", sizes, [low])[0]!;
    expect(t.y + sizes[0]!.h).toBe(low.y - OBSTACLE_GAP);
  });
});

describe("the deck's springs (springTo)", () => {
  it("bring a card to its target and say when it rests there", () => {
    const b = { x: 0, y: 0, vx: 0, vy: 0 };
    let frames = 0;
    while (!springTo(b, { x: 300, y: -120 }, SPRING.release(0), 1 / 120) && frames < 600) frames++;
    expect(b).toEqual({ x: 300, y: -120, vx: 0, vy: 0 });
    // Codex's release spring settles in well under a second.
    expect(frames).toBeLessThan(120);
  });
  it("move in steps of at most 1/120 s however long the frame was, a quarter second at most", () => {
    const a = { x: 0, y: 0, vx: 0, vy: 0 },
      b = { x: 0, y: 0, vx: 0, vy: 0 };
    springTo(a, { x: 100, y: 0 }, SPRING.drag(0), 1 / 30);
    for (let i = 0; i < 4; i++) springTo(b, { x: 100, y: 0 }, SPRING.drag(0), 1 / 120);
    expect(a.x).toBeCloseTo(b.x, 6);
    const c = { x: 0, y: 0, vx: 0, vy: 0 };
    springTo(c, { x: 100, y: 0 }, SPRING.drag(0), 5);
    const d = { x: 0, y: 0, vx: 0, vy: 0 };
    springTo(d, { x: 100, y: 0 }, SPRING.drag(0), 0.25);
    expect(c).toEqual(d);
  });
});
