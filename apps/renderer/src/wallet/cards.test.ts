import { describe, expect, it } from "vitest";
import { WALLET_CATALOG, WALLET_CATEGORIES } from "@cadrega/contracts";
import { ADD_CARD, CADREGA_CARD, cardOfEntry, inkOf, luminance } from "./cardFace";
import { WALLET_LOGOS } from "./logos";

describe("the Wallet's cards", () => {
  it("every service has a shelf, and a logo unless it is one of the two without an SVG", () => {
    const shelves = new Set<string>(WALLET_CATEGORIES.map((category) => category.id));
    expect(WALLET_CATALOG.filter((entry) => !shelves.has(entry.category))).toEqual([]);
    expect(WALLET_CATALOG.filter((entry) => !WALLET_LOGOS[entry.id]).map((entry) => entry.id).sort()).toEqual(["higgsfield", "monday"]);
    for (const logo of Object.values(WALLET_LOGOS)) {
      expect(logo.paths.length).toBeGreaterThan(0);
      expect(logo.viewBox.split(/\s+/)).toHaveLength(4);
    }
  });

  it("each service has one look, and what is printed on it can be read", () => {
    const finish = (id: string) => cardOfEntry(WALLET_CATALOG.find((entry) => entry.id === id)!).finish;
    expect(WALLET_CATALOG.filter((entry) => cardOfEntry(entry).finish !== "solid")).toEqual([]);
    expect(finish("vercel")).toBe("solid");
    expect(ADD_CARD.finish).toBe("glass");
    expect(CADREGA_CARD).toMatchObject({ finish: "metal", mark: "▙▚", own: true });
    for (const entry of WALLET_CATALOG) {
      const card = cardOfEntry(entry);
      const ink = inkOf(card);
      const contrast = (Math.max(luminance(ink), luminance(card.tint)) + 0.05) / (Math.min(luminance(ink), luminance(card.tint)) + 0.05);
      if (card.finish === "solid") expect(contrast, entry.label).toBeGreaterThan(2.3);
    }
  });
});
