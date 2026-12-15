import { describe, expect, it } from "vitest";
import { PIP_GAP, pipDelay, pipNewlyShown, pipPlace } from "./pip-budget";

describe("the picture-in-picture's budget", () => {
  it("places a card by the best place any deck gives it", () => {
    const app = { front: "a", ids: ["a", "b", "c"] },
      pill = { front: "c", ids: ["c"] };
    expect(pipPlace("a", [app])).toBe("front");
    expect(pipPlace("b", [app])).toBe("shown");
    expect(pipPlace("c", [app, pill])).toBe("front");
    expect(pipPlace("z", [app, pill])).toBe("hidden");
    expect(pipPlace("a", [])).toBe("hidden");
  });

  it("captures the front four times a second, the others in view once, the hidden not at all", () => {
    const now = 10_000;
    expect(pipDelay("front", true, now - 100, now)).toBe(PIP_GAP.front - 100);
    expect(pipDelay("shown", true, now - 100, now)).toBe(PIP_GAP.shown - 100);
    expect(pipDelay("shown", true, now - 5000, now)).toBe(0);
    expect(pipDelay("hidden", true, 0, now)).toBeNull();
    // A page with no picture yet gets its first, wherever it would stand.
    expect(pipDelay("hidden", false, 0, now)).toBe(0);
    // Just come into view: caught up at the front's pace.
    expect(pipDelay("shown", true, now - 100, now, true)).toBe(PIP_GAP.front - 100);
  });

  it("names the cards that came into view", () => {
    expect(pipNewlyShown([{ front: "a", ids: ["a", "b"] }], [{ front: "a", ids: ["a", "c"] }, { front: "b", ids: ["b", "d"] }])).toEqual(["c", "d"]);
    expect(pipNewlyShown([], [])).toEqual([]);
  });
});
