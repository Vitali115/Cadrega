import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SurfaceGuard, clearClasses, describe as describeError, surfaceBroke } from "./guard";

const storage = () => {
  const kept = new Map<string, string>();
  return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
};

describe("clearClasses", () => {
  it("names the classes of the pages the shell draws under, and none for the others", () => {
    expect(clearClasses({ surface: "composer" })).toEqual(["surface-composer"]);
    expect(clearClasses({ surface: "overlay" })).toEqual(["surface-overlay"]);
    expect(clearClasses({ surface: "island", kind: "diff", conversation: "c", item: "i" })).toEqual(["surface-island", "surface-island-diff"]);
    expect(clearClasses({ surface: "island", kind: "visual", conversation: "c", item: "i" })).toEqual(["surface-island"]);
    expect(clearClasses({ surface: "notch" })).toEqual(["surface-notch"]);
    expect(clearClasses({ surface: "settings" })).toEqual([]);
    expect(clearClasses(null)).toEqual([]);
  });
});

describe("surfaceBroke", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("says why and loads the page again, three times in two minutes at most", () => {
    const kept = storage(),
      reload = vi.fn();
    const broke = (now: number) => surfaceBroke("composer", new Error("boom"), "\n    at Footer", { storage: kept, now, reload });
    expect([broke(1_000), broke(2_000), broke(3_000)]).toEqual([true, true, true]);
    expect(broke(4_000)).toBe(false);
    vi.runAllTimers();
    expect(reload).toHaveBeenCalledTimes(3);
    expect(String(vi.mocked(console.error).mock.calls[0][0])).toContain("Surface composer broke and was let go: Error: boom");
    expect(String(vi.mocked(console.error).mock.calls[0][0])).toContain("at Footer");
    // Two minutes on, it may again.
    expect(broke(1_000 + 120_001)).toBe(true);
  });

  it("loads again when what it kept cannot be read", () => {
    const reload = vi.fn();
    const broken = { getItem: () => "not json", setItem: () => {} };
    expect(surfaceBroke("overlay", "boom", undefined, { storage: broken, now: 1, reload })).toBe(true);
  });
});

describe("SurfaceGuard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const guard = () => {
    const g = new SurfaceGuard({ name: "composer c1", children: null });
    // As React does: the state a change asks for, at once.
    g.setState = ((change: unknown) => {
      const next = typeof change === "function" ? (change as (s: typeof g.state) => Partial<typeof g.state>)(g.state) : change;
      g.state = { ...g.state, ...(next as object) };
    }) as typeof g.setState;
    return g;
  };
  const breakIt = (g: SurfaceGuard) => {
    g.state = { ...g.state, ...SurfaceGuard.getDerivedStateFromError() };
    g.componentDidCatch(new Error("footer"), { componentStack: "\n    at ChatFooter" });
  };

  it("mounts the part again a moment after it broke, as a new tree", () => {
    const g = guard();
    breakIt(g);
    expect(g.state.failed).toBe(true);
    vi.advanceTimersByTime(400);
    expect(g.state).toEqual({ failed: false, round: 1 });
    expect(String(vi.mocked(console.error).mock.calls[0][0])).toContain("Surface part composer c1 broke, mounted again: Error: footer");
  });

  it("stops trying on its own after three times in a minute, and a press tries again", () => {
    const g = guard();
    for (let i = 0; i < 3; i++) {
      breakIt(g);
      vi.advanceTimersByTime(400);
    }
    breakIt(g);
    vi.advanceTimersByTime(10_000);
    expect(g.state.failed).toBe(true);
    expect(String(vi.mocked(console.error).mock.calls[3][0])).toContain("broke, waiting");
    g.retry();
    expect(g.state).toEqual({ failed: false, round: 4 });
  });

  it("says an error that is not an Error as it is", () => {
    expect(describeError("plain")).toBe("plain");
    expect(describeError({ code: 1 })).toBe('{"code":1}');
  });
});
