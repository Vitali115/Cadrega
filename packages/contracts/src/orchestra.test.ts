// The sizes of a tree (Settings › Orchestra) as the contracts hold them, and the fifth,
// «Senza limiti»: each of the four numbers written 0 for "no limit", the way `budget` and
// `stallMinutes` write "none". What was saved before it reads exactly as it did.
import { describe, expect, expectTypeOf, it } from "vitest";
import type { RemoteRef } from "./plan-job";
import {
  ORCHESTRA_DEFAULTS,
  ORCHESTRA_SIZES,
  ORCHESTRA_UNLIMITED,
  applyOrchestraPatch,
  finiteOrchestraLimits,
  isUnlimitedLimit,
  isUnlimitedOrchestra,
  mergeOrchestraPatches,
  orchestraCeiling,
  orchestraSettingsPatchSchema,
  orchestraSettingsSchema,
  orchestraSizeOf,
  type OrchestraSettings,
  type OrchestraLink,
  type ScoreTask,
} from "./orchestra";

it("accepts v1 links and tasks without defaults and keeps v2 additions optional", () => {
  const link: OrchestraLink = { parent: "a", root: "a", key: "t", depth: 1, context: "prompt" };
  const task: ScoreTask = { id: "t", title: "Test", prompt: "Check", needs: [], state: "blocked" };
  expectTypeOf(link.turnLimit).toEqualTypeOf<{ origin: number; deadlineAt: number; revision: number } | undefined>();
  expectTypeOf(link.nextMinutes).toEqualTypeOf<number | undefined>();
  expectTypeOf(task.nextMinutes).toEqualTypeOf<number | undefined>();
  expectTypeOf(link.handoff).toEqualTypeOf<"off" | "prefer" | "required" | undefined>();
  expectTypeOf(task.handoff).toEqualTypeOf<OrchestraLink["handoff"]>();
  expectTypeOf(link.handoffSummary).toEqualTypeOf<string | undefined>();
  expectTypeOf(task.remote).toEqualTypeOf<RemoteRef | undefined>();
  expectTypeOf(task.computer).toEqualTypeOf<string | undefined>();
  expectTypeOf(task.project).toEqualTypeOf<string | undefined>();
});

const settings = (change: Partial<OrchestraSettings> = {}) => orchestraSettingsSchema.parse({ enabled: true, ...change });
const numbers = (s: OrchestraSettings) => ({ parallel: s.parallel, depth: s.depth, total: s.total, wakes: s.wakes });

describe("the five sizes", () => {
  it("are four with numbers and one with none, in this order", () => {
    expect(Object.keys(ORCHESTRA_SIZES)).toEqual(["light", "recommended", "large", "max", "unlimited"]);
    expect(ORCHESTRA_SIZES.light).toEqual({ parallel: 2, depth: 1, total: 8, wakes: 12 });
    expect(ORCHESTRA_SIZES.recommended).toEqual({ parallel: 4, depth: 2, total: 24, wakes: 24 });
    expect(ORCHESTRA_SIZES.large).toEqual({ parallel: 8, depth: 3, total: 64, wakes: 48 });
    expect(ORCHESTRA_SIZES.max).toEqual({ parallel: 16, depth: 4, total: 200, wakes: 100 });
    expect(ORCHESTRA_UNLIMITED).toBe(0);
    expect(ORCHESTRA_SIZES.unlimited).toEqual({ parallel: 0, depth: 0, total: 0, wakes: 0 });
  });

  it("name the numbers they are, and anything else is custom", () => {
    for (const id of Object.keys(ORCHESTRA_SIZES) as (keyof typeof ORCHESTRA_SIZES)[]) expect(orchestraSizeOf(ORCHESTRA_SIZES[id])).toBe(id);
    expect(orchestraSizeOf({ parallel: 6, depth: 3, total: 40, wakes: 30 })).toBe("custom");
    // One number unlocked beside three that hold is nobody's size.
    expect(orchestraSizeOf({ ...ORCHESTRA_SIZES.max, total: 0 })).toBe("custom");
    expect(orchestraSizeOf({ ...ORCHESTRA_SIZES.unlimited, wakes: 1 })).toBe("custom");
  });
});

describe("what was saved before «Senza limiti»", () => {
  it("reads as it did, field for field: each size, a hand-set one, an empty file", () => {
    for (const id of ["light", "recommended", "large", "max"] as const) {
      const saved = { enabled: true, size: id, ...ORCHESTRA_SIZES[id], budget: 12, stallMinutes: 0 };
      const read = orchestraSettingsSchema.parse(saved);
      expect(read).toMatchObject(saved);
      expect(orchestraSizeOf(read)).toBe(id);
      // Parsed again it is itself: nothing is migrated, nothing rewritten.
      expect(orchestraSettingsSchema.parse(read)).toEqual(read);
    }
    const custom = orchestraSettingsSchema.parse({ size: "custom", parallel: 32, depth: 6, total: 500, wakes: 200 });
    expect(numbers(custom)).toEqual({ parallel: 32, depth: 6, total: 500, wakes: 200 });
    expect(custom.size).toBe("custom");
    const empty = orchestraSettingsSchema.parse({});
    expect(empty.size).toBe("recommended");
    expect(numbers(empty)).toEqual({ parallel: ORCHESTRA_DEFAULTS.parallel, depth: ORCHESTRA_DEFAULTS.depth, total: ORCHESTRA_DEFAULTS.total, wakes: ORCHESTRA_DEFAULTS.wakes });
    // A file from before sizes had names: the numbers alone.
    expect(orchestraSettingsSchema.parse({ parallel: 4, depth: 2, total: 24, wakes: 24 }).size).toBe("recommended");
  });

  it("keeps the upper bounds, and refuses what was never a number of chats", () => {
    for (const bad of [{ parallel: 33 }, { depth: 7 }, { total: 501 }, { wakes: 201 }, { parallel: -1 }, { depth: -1 }, { total: -1 }, { wakes: -1 }, { parallel: 1.5 }, { size: "infinite" }])
      expect(() => orchestraSettingsSchema.parse(bad), JSON.stringify(bad)).toThrow();
  });
});

describe("«Senza limiti»", () => {
  it("is saved and read as four zeros under its own name", () => {
    const read = orchestraSettingsSchema.parse({ enabled: true, size: "unlimited", ...ORCHESTRA_SIZES.unlimited });
    expect(read.size).toBe("unlimited");
    expect(numbers(read)).toEqual({ parallel: 0, depth: 0, total: 0, wakes: 0 });
    expect(orchestraSettingsSchema.parse(JSON.parse(JSON.stringify(read)))).toEqual(read);
    expect(orchestraSettingsPatchSchema.parse({ size: "unlimited", ...ORCHESTRA_SIZES.unlimited })).toEqual({ size: "unlimited", parallel: 0, depth: 0, total: 0, wakes: 0 });
  });

  it("says which numbers are unlocked, and when all four are", () => {
    expect(isUnlimitedLimit(0)).toBe(true);
    for (const n of [1, 4, 32, 500]) expect(isUnlimitedLimit(n)).toBe(false);
    expect(isUnlimitedOrchestra(ORCHESTRA_SIZES.unlimited)).toBe(true);
    expect(isUnlimitedOrchestra(settings({ size: "unlimited", ...ORCHESTRA_SIZES.unlimited }))).toBe(true);
    for (const id of ["light", "recommended", "large", "max"] as const) expect(isUnlimitedOrchestra(ORCHESTRA_SIZES[id])).toBe(false);
    expect(isUnlimitedOrchestra({ ...ORCHESTRA_SIZES.unlimited, depth: 2 })).toBe(false);
  });

  it("compares as a ceiling nothing reaches: a count is never at it, and always under it", () => {
    expect(orchestraCeiling(0)).toBe(Infinity);
    expect(orchestraCeiling(16)).toBe(16);
    for (const count of [0, 1, 1e9]) {
      expect(count >= orchestraCeiling(0)).toBe(false);
      expect(count < orchestraCeiling(0)).toBe(true);
    }
    // A ceiling that holds compares as it always did.
    expect(4 >= orchestraCeiling(4)).toBe(true);
    expect(3 < orchestraCeiling(4)).toBe(true);
  });

  it("gives the hand-set sliders Max's numbers to start from, and leaves numbers that hold alone", () => {
    expect(finiteOrchestraLimits(ORCHESTRA_SIZES.unlimited)).toEqual(ORCHESTRA_SIZES.max);
    expect(finiteOrchestraLimits({ parallel: 0, depth: 2, total: 0, wakes: 7 })).toEqual({ parallel: 16, depth: 2, total: 200, wakes: 7 });
    expect(finiteOrchestraLimits(ORCHESTRA_SIZES.light)).toEqual(ORCHESTRA_SIZES.light);
    // Only the four numbers, whatever else it is handed.
    expect(finiteOrchestraLimits(settings({ size: "unlimited", ...ORCHESTRA_SIZES.unlimited }))).toEqual(ORCHESTRA_SIZES.max);
    for (const n of Object.values(finiteOrchestraLimits(ORCHESTRA_SIZES.unlimited))) expect(n).toBeGreaterThanOrEqual(1);
  });
});

describe("a patch across the fifth size", () => {
  const max = settings({ size: "max", ...ORCHESTRA_SIZES.max, budget: 40, stallMinutes: 25 });
  const unlimited = applyOrchestraPatch(max, { size: "unlimited", ...ORCHESTRA_SIZES.unlimited });

  it("chooses it from a size, and a size from it, keeping every other setting", () => {
    expect(unlimited).toEqual({ ...max, size: "unlimited", parallel: 0, depth: 0, total: 0, wakes: 0 });
    for (const id of ["light", "recommended", "large", "max"] as const)
      expect(applyOrchestraPatch(unlimited, { size: id, ...ORCHESTRA_SIZES[id] })).toEqual({ ...max, size: id, ...ORCHESTRA_SIZES[id] });
  });

  it("names the numbers, whatever name the patch gives them", () => {
    // The zeros decide, as Max's numbers saved under another name still choose Max.
    expect(applyOrchestraPatch(max, { size: "custom", ...ORCHESTRA_SIZES.unlimited }).size).toBe("unlimited");
    // The name alone unlocks nothing: the four numbers are what holds.
    const named = applyOrchestraPatch(max, { size: "unlimited" });
    expect(numbers(named)).toEqual(ORCHESTRA_SIZES.max);
    expect(named.size).toBe("max");
  });

  it("goes from it to a hand-set size with positive numbers, as the page's slider asks", () => {
    // What a slider sends from «Senza limiti»: its own number over Max's for the other three.
    const moved = applyOrchestraPatch(unlimited, { ...finiteOrchestraLimits(unlimited), parallel: 31 });
    expect(numbers(moved)).toEqual({ parallel: 31, depth: 4, total: 200, wakes: 100 });
    expect(moved.size).toBe("custom");
    // Two sliders moved before the first is saved: one patch, both numbers, the rest Max's.
    const both = mergeOrchestraPatches({ ...finiteOrchestraLimits(unlimited), parallel: 31 }, { depth: 3 });
    expect(numbers(applyOrchestraPatch(unlimited, both))).toEqual({ parallel: 31, depth: 3, total: 200, wakes: 100 });
    // Moved back onto Max's own numbers, it is Max again.
    expect(applyOrchestraPatch(unlimited, { ...finiteOrchestraLimits(unlimited) }).size).toBe("max");
    // A patch of one number alone leaves the other three unlocked: a hand-set mix, valid as it is.
    const mixed = applyOrchestraPatch(unlimited, { parallel: 5 });
    expect(numbers(mixed)).toEqual({ parallel: 5, depth: 0, total: 0, wakes: 0 });
    expect(mixed.size).toBe("custom");
    expect(isUnlimitedOrchestra(mixed)).toBe(false);
  });

  it("does not touch the size for a patch of anything else", () => {
    expect(applyOrchestraPatch(unlimited, { budget: 5 })).toEqual({ ...unlimited, budget: 5 });
    expect(applyOrchestraPatch(unlimited, { enabled: false }).size).toBe("unlimited");
  });
});
