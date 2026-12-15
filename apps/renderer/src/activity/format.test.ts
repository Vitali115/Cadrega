/**
 * The Riepilogo's figures as the native card says them (data.rs `diff_words`, card.rs `branch_sync`):
 * whole numbers, never shortened, the deleted ones after the true minus sign.
 */
import { describe, expect, it } from "vitest";
import { branchSync, diffWords, doneWords, forkWords, isClean, MINUS, PROCESSES_SHOWN } from "./format";

describe("diffWords", () => {
  it("says the uncommitted lines whole, never with a «k»", () => {
    expect(diffWords(1240, 580)).toEqual(["+1240", "−580"]);
    expect(diffWords(15420, 3)).toEqual(["+15420", "−3"]);
    expect(diffWords(514786, 99999)).toEqual(["+514786", "−99999"]);
    expect(diffWords(1_000_000, 1_000)).toEqual(["+1000000", "−1000"]);
    for (const n of [999, 1000, 1240, 15420, 514786, 12_345_678]) {
      const [added, deleted] = diffWords(n, n);
      expect(added).not.toMatch(/k|K|\.|,/);
      expect(deleted).not.toMatch(/k|K|\.|,/);
      expect(added).toBe(`+${n}`);
    }
  });
  it("uses the true minus sign (U+2212), never the hyphen", () => {
    expect(MINUS).toBe("−");
    expect(diffWords(0, 7)[1]).toBe("−7");
    expect(diffWords(0, 7)[1]).not.toContain("-");
  });
  it("keeps odd values whole and never negative", () => {
    expect(diffWords(12.9, -4)).toEqual(["+12", "−0"]);
    expect(diffWords(Number.NaN, Number.POSITIVE_INFINITY)).toEqual(["+0", "−0"]);
  });
});

describe("the branch row's other words", () => {
  it("is «pulito» only with nothing uncommitted and nothing uncounted", () => {
    expect(isClean({ files: 0, additions: 0, deletions: 0 })).toBe(true);
    expect(isClean({ files: 1, additions: 0, deletions: 0 })).toBe(false);
    expect(isClean({ files: 0, additions: 0, deletions: 0, partial: true })).toBe(false);
    expect(isClean({ files: 0, additions: 3, deletions: 0 })).toBe(false);
  });
  it("shows ↑N ↓M only when they are more than none", () => {
    expect(branchSync({})).toBeNull();
    expect(branchSync({ ahead: 0, behind: 0 })).toBeNull();
    expect(branchSync({ ahead: 2 })).toBe("↑2");
    expect(branchSync({ behind: 1 })).toBe("↓1");
    expect(branchSync({ ahead: 2, behind: 1 })).toBe("↑2 ↓1");
  });
  it("counts the ended subagents and the forks in the tooltip's words", () => {
    expect(doneWords(1)).toBe("1 completato");
    expect(doneWords(3)).toBe("3 completati");
    expect(forkWords(0)).toBeNull();
    expect(forkWords(1)).toBe("1 fork");
    expect(forkWords(4)).toBe("4 fork");
    expect(PROCESSES_SHOWN).toBe(6);
  });
});
