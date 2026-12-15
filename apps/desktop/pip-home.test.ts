import { describe, expect, it } from "vitest";
import { pipHome } from "./pip-home";

describe("where a deck brought back from the pill goes (pip-home.ts)", () => {
  const cards = [{ conversationId: "kid" }, { conversationId: "other" }];
  it("stays over the chat in front when some of the pages are its tree's", () => {
    expect(pipHome("front", new Set(["front", "kid"]), cards, "other")).toBe("front");
  });
  it("brings in front the chat whose page led the pill's deck otherwise", () => {
    expect(pipHome("front", new Set(["front"]), cards, "other")).toBe("other");
    expect(pipHome("front", new Set(["front"]), cards)).toBe("kid");
  });
  it("keeps the chat in front with no pages at all, and from the new chat's page", () => {
    expect(pipHome("front", new Set(["front"]), [], undefined)).toBe("front");
    expect(pipHome("", new Set(), cards, "kid")).toBe("kid");
  });
});
