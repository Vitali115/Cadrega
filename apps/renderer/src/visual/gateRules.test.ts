import { describe, expect, it } from "vitest";
import { BUSY_MS, chooseLive, face, holds, HUNG_MS, LIVE_LIMIT, LOST_MS, MAX_LIVE, pinned, PIN_LIMIT, SILENT_MS, unresponsive } from "./gateRules";

const seen = (host: string, pixels: number, still = true) => ({ host, pixels, still });
const base = { live: [] as string[], pinned: [] as string[], stuck: new Set<string>(), used: new Map<string, number>(), following: false };

describe("the visual gate's rules", () => {
  it("makes live, at rest, the pages with a still that show most, and those without a still", () => {
    const { mount, unmount } = chooseLive({ ...base, seen: [seen("a", 100), seen("b", 400), seen("c", 300), seen("d", 200), seen("e", 50, false)] });
    expect(mount).toEqual(["e", "b", "c", "d"]);
    expect(unmount).toEqual([]);
    expect(LIVE_LIMIT).toBe(3);
  });

  it("keeps a pressed page live: a press pins it, and a pinned page stays live out of view", () => {
    const list = pinned([], "a").list;
    const { mount, unmount } = chooseLive({ ...base, seen: [seen("b", 300)], live: ["a"], pinned: list });
    expect(mount).toEqual(["b"]);
    expect(unmount).toEqual([]);
  });

  it("a press on a still beyond the three makes it live, though four others show more", () => {
    const list = pinned([], "z").list;
    const all = [seen("a", 500), seen("b", 400), seen("c", 300), seen("z", 10)];
    // The person's page first (the second review, R6): the others after it.
    expect(chooseLive({ ...base, seen: all, pinned: list }).mount).toEqual(["z", "a", "b", "c"]);
  });

  it("puts what the person woke before every other page, eight without a still included", () => {
    const bare = Array.from({ length: 8 }, (_, i) => seen(`bare${i}`, 200, false));
    const live = bare.map((s) => s.host);
    // Woken: in, the smallest of the others out (the gate unmounts before it mounts).
    const woken = chooseLive({ ...base, seen: [...bare, seen("z", 200)], live, pinned: ["z"], first: ["z"] });
    expect(woken).toEqual({ mount: ["z"], unmount: ["bare7"] });
    // Settled again later, pinned and in view: it stays.
    const later = chooseLive({ ...base, seen: [...bare, seen("z", 200)], live: [...live.slice(0, 7), "z"], pinned: ["z"] });
    expect(later).toEqual({ mount: [], unmount: [] });
    // Woken out of view: live all the same.
    expect(chooseLive({ ...base, seen: [], pinned: ["y"], first: ["y"] }).mount).toEqual(["y"]);
  });

  it("puts a page pinned from a focus alone last, behind every page in view, in view too", () => {
    const bare = Array.from({ length: 7 }, (_, i) => seen(`bare${i}`, 200, false));
    // In view, it competes with the others by what shows of it: the smallest of three, not first.
    const inView = chooseLive({ ...base, seen: [seen("a", 500), seen("b", 400), seen("f", 10)], pinned: ["f"], weak: new Set(["f"]) });
    expect(inView.mount).toEqual(["a", "b", "f"]);
    // Seven without a still and one with: no place left for it, wherever it is.
    const full = chooseLive({ ...base, seen: [...bare, seen("c", 300)], live: ["f"], pinned: ["f"], weak: new Set(["f"]) });
    expect(full.unmount).toEqual(["f"]);
    // Pressed (no longer weak), the same page comes first.
    const pressed = chooseLive({ ...base, seen: [...bare, seen("c", 300), seen("f", 10)], live: ["f"], pinned: ["f"] });
    expect(pressed.unmount).toEqual([]);
  });

  it("lets the oldest pinned page go past six", () => {
    let list: string[] = [];
    let dropped: string | undefined;
    for (const h of ["a", "b", "c", "d", "e", "f", "g"]) ({ list, dropped } = pinned(list, h));
    expect(list).toEqual(["b", "c", "d", "e", "f", "g"]);
    expect(dropped).toBe("a");
    expect(PIN_LIMIT).toBe(6);
    // Pressed again, a pinned page goes to the end and nothing leaves.
    expect(pinned(list, "c")).toEqual({ list: ["b", "d", "e", "f", "g", "c"] });
  });

  it("keeps at most eight frames: past them, the least recently used out of view goes first", () => {
    const pins = ["p1", "p2", "p3", "p4", "p5", "p6"];
    const used = new Map(pins.map((p, i) => [p, i] as const));
    const { mount, unmount } = chooseLive({ ...base, seen: [seen("a", 300), seen("b", 200), seen("c", 100)], live: pins, pinned: pins, used });
    expect(MAX_LIVE).toBe(8);
    expect(mount).toEqual(["a", "b", "c"]);
    // Three new in view, eight in all: the least recently used pinned page out of view goes.
    expect(unmount).toEqual(["p1"]);
  });

  it("while the view follows a stream mounts only pages without a still, and lets go of those that left the view", () => {
    const { mount, unmount } = chooseLive({ ...base, following: true, seen: [seen("a", 300), seen("s", 100, false)], live: ["a", "gone"] });
    expect(mount).toEqual(["s"]);
    expect(unmount).toEqual(["gone"]);
  });

  it("holds a busy page only while the view moves: at rest in view it is shown", () => {
    const now = 10_000;
    expect(holds(true, [now - 100], now)).toBe(true);
    expect(holds(false, [now - 100], now)).toBe(false);
    expect(holds(true, [now - BUSY_MS - 1], now)).toBe(false);
    // A page never busy is never held, whatever the others said (asked one page at a time).
    expect(holds(true, [], now)).toBe(false);
  });

  it("gives up the page that held its thread five seconds, not the pages silent beside it", () => {
    const now = 100_000;
    // The page that blocked says so when it lets go: given up.
    expect(unresponsive({ inView: true, heard: now, longest: SILENT_MS + 1000 }, now)).toBe(true);
    // A page sharing its process fell silent as long, and speaks again: not given up.
    expect(unresponsive({ inView: true, heard: now - SILENT_MS - 1000 }, now)).toBe(false);
    expect(unresponsive({ inView: true, heard: now, longest: 300 }, now)).toBe(false);
  });

  it("gives up every page silent fifteen seconds in view, or one that lost a WebGL context for good", () => {
    const now = 100_000;
    expect(unresponsive({ inView: true, heard: now - HUNG_MS }, now)).toBe(true);
    expect(unresponsive({ inView: true, heard: now - HUNG_MS + 1000 }, now)).toBe(false);
    // Out of view a cross-origin frame's timers may be slowed: not judged there.
    expect(unresponsive({ inView: false, heard: now - 60_000 }, now)).toBe(false);
    // Silent from the moment it went live, before any word (blocked by an inline script): judged
    // as any other (the review's W5; before, a page that never spoke was never judged).
    expect(unresponsive({ inView: true, heard: now - HUNG_MS }, now)).toBe(true);
    expect(unresponsive({ inView: true, heard: now, lost: now - LOST_MS }, now)).toBe(true);
    expect(unresponsive({ inView: true, heard: now, lost: now - LOST_MS + 500 }, now)).toBe(false);
  });

  it("never mounts a page given up until the person presses it", () => {
    const { mount } = chooseLive({ ...base, seen: [seen("a", 300), seen("b", 200)], stuck: new Set(["a"]), pinned: ["a"] });
    expect(mount).toEqual(["b"]);
  });

  it("is never a hole: not live, a page shows its still, else a placeholder; given up, a line too", () => {
    expect(face({ live: false, still: true, stuck: false })).toEqual({ page: false, still: true, placeholder: false, line: undefined });
    expect(face({ live: false, still: false, stuck: false })).toEqual({ page: false, still: false, placeholder: true, line: undefined });
    expect(face({ live: false, still: true, stuck: true }).line).toBe("Questo widget non risponde · Ricarica");
    expect(face({ live: true, still: true, stuck: false })).toEqual({ page: true, still: false, placeholder: false, line: undefined });
  });
});
