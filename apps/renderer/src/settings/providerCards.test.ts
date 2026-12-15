import { describe, expect, it } from "vitest";
import { dropIndex, limitLines, ordinal, orderAfterMove, reorder, slotOffsets } from "./providerCards";

// A grid of three columns, 100 × 60 cards with a 10 px gap: two full rows and one card.
const boxes = Array.from({ length: 7 }, (_, i) => ({ left: (i % 3) * 110, top: Math.floor(i / 3) * 70, width: 100, height: 60 }));

describe("the cards' order, by dragging", () => {
  it("moves one card and keeps the others in their order", () => {
    expect(reorder(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(reorder(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(reorder(["a", "b"], 5, 0)).toEqual(["a", "b"]);
  });
  it("drops on the slot whose centre is nearest, across rows", () => {
    expect(dropIndex(boxes, 50, 30)).toBe(0);
    expect(dropIndex(boxes, 270, 30)).toBe(2);
    // The second row, middle column; then the lone card of the third row.
    expect(dropIndex(boxes, 160, 100)).toBe(4);
    expect(dropIndex(boxes, 40, 200)).toBe(6);
  });
  it("slides the cards between the two slots by one, the dragged one to its new slot", () => {
    const offsets = slotOffsets(boxes, 0, 4);
    // The first card goes to slot 4 (second row, middle).
    expect(offsets[0]).toEqual({ x: 110, y: 70 });
    // Card 1 takes slot 0, card 3 takes slot 2 (it wraps up a row), card 4 takes slot 3.
    expect(offsets[1]).toEqual({ x: -110, y: 0 });
    expect(offsets[3]).toEqual({ x: 220, y: -70 });
    expect(offsets[4]).toEqual({ x: -110, y: 0 });
    // The cards after slot 4 stay.
    expect(offsets[5]).toEqual({ x: 0, y: 0 });
  });
  it("saves the cards' new order, then the accounts not shown as cards", () => {
    expect(orderAfterMove(["claude:default", "codex:default", "codex:lab"], ["claude:default", "grok:default", "codex:default", "codex:lab"], 2, 0)).toEqual([
      "codex:lab",
      "claude:default",
      "codex:default",
      "grok:default",
    ]);
  });
  it("says a place in words", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd"]);
  });
});

describe("an account's limits", () => {
  it("names each window and bounds its share", () => {
    expect(
      limitLines({
        checkedAt: 0,
        source: "live",
        windows: [
          { id: "five_hour", kind: "session", usedPercent: 38.4, windowMinutes: 300, resetsAt: 10 },
          { id: "seven_day", kind: "weekly", usedPercent: 19 },
          { id: "model:opus", kind: "weekly", usedPercent: 120, model: "Opus" },
          { id: "credits", kind: "other", usedPercent: 3 },
        ],
      }),
    ).toEqual([
      { label: "5 hours", used: 38, resetsAt: 10 },
      { label: "Week", used: 19, resetsAt: undefined },
      { label: "Week · Opus", used: 100, resetsAt: undefined },
      { label: "Credits", used: 3, resetsAt: undefined },
    ]);
  });
  it("shows none where Cadrega knows none", () => {
    expect(limitLines(null)).toEqual([]);
    expect(limitLines({ checkedAt: 0, source: "probe", windows: [], unavailable: { reason: "unsupported" } })).toEqual([]);
  });
});
