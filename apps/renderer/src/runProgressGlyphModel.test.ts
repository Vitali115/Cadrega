import { describe, expect, it } from "vitest";

import {
  RUN_PROGRESS_CLASSIC_CHANCE,
  RUN_PROGRESS_CLASSIC_FRAME_MS,
  RUN_PROGRESS_GLYPHS,
  RUN_PROGRESS_MAX_SEGMENT_MS,
  RUN_PROGRESS_MIN_SEGMENT_MS,
  RUN_PROGRESS_MIXED_VARIANTS,
  runProgressFrame,
  runProgressMixedSegmentAt,
  runProgressMode,
} from "./runProgressGlyphModel";

describe("run progress glyph model", () => {
  it("assigns a stable approximately five-percent classic bucket per run", () => {
    const runKeys = Array.from({ length: 2_000 }, (_, index) => `run-${index}`);
    const classicKeys = runKeys.filter(
      (runKey) => runProgressMode(runKey) === "classic",
    );

    expect(RUN_PROGRESS_CLASSIC_CHANCE).toBe(0.05);
    expect(classicKeys.length).toBeGreaterThanOrEqual(60);
    expect(classicKeys.length).toBeLessThanOrEqual(140);
    for (const runKey of runKeys) {
      expect(runProgressMode(runKey)).toBe(runProgressMode(runKey));
    }
  });

  it("builds deterministic mixed segments without immediate repeats", () => {
    const runKey = "run-mixed-schedule";
    const seenVariants = new Set<string>();
    let elapsedMs = 0;
    let previousVariant: string | null = null;

    for (let index = 0; index < 80; index += 1) {
      const segment = runProgressMixedSegmentAt(runKey, elapsedMs);
      expect(segment.index).toBe(index);
      expect(segment.startMs).toBe(elapsedMs);
      expect(segment.durationMs).toBeGreaterThanOrEqual(
        RUN_PROGRESS_MIN_SEGMENT_MS,
      );
      expect(segment.durationMs).toBeLessThanOrEqual(
        RUN_PROGRESS_MAX_SEGMENT_MS,
      );
      expect(segment.durationMs % segment.cycleMs).toBe(0);
      expect(segment.variantId).not.toBe(previousVariant);
      expect(runProgressMixedSegmentAt(runKey, elapsedMs)).toEqual(segment);

      seenVariants.add(segment.variantId);
      previousVariant = segment.variantId;
      elapsedMs = segment.endMs;
    }

    expect(seenVariants).toEqual(
      new Set(RUN_PROGRESS_MIXED_VARIANTS.map((variant) => variant.id)),
    );
  });

  it("keeps the classic glyph order and 120ms cadence without scaling or opacity changes", () => {
    expect(runProgressFrame("classic", 0)).toEqual({
      glyph: RUN_PROGRESS_GLYPHS[0],
      glyphIndex: 0,
      scale: 1,
      opacity: 1,
    });
    expect(
      runProgressFrame("classic", RUN_PROGRESS_CLASSIC_FRAME_MS - 1).glyph,
    ).toBe(RUN_PROGRESS_GLYPHS[0]);
    expect(
      runProgressFrame("classic", RUN_PROGRESS_CLASSIC_FRAME_MS).glyph,
    ).toBe(RUN_PROGRESS_GLYPHS[1]);
    expect(
      runProgressFrame(
        "classic",
        RUN_PROGRESS_CLASSIC_FRAME_MS * RUN_PROGRESS_GLYPHS.length,
      ).glyph,
    ).toBe(RUN_PROGRESS_GLYPHS[0]);
  });

  it("reproduces progressive, inverted, optical-weight, cubic, and yoyo scaling", () => {
    expect(runProgressFrame("progressive", 0).scale).toBeCloseTo(0.62);
    expect(runProgressFrame("progressive", 1_300).scale).toBeCloseTo(0.96);
    expect(runProgressFrame("progressive", 2_599).scale).toBeGreaterThan(1.29);

    expect(runProgressFrame("inverted", 0).scale).toBeCloseTo(1.3);
    expect(runProgressFrame("inverted", 2_599).scale).toBeLessThan(0.63);

    expect(runProgressFrame("optical-weight", 0).scale).toBeCloseTo(0.9625);
    expect(runProgressFrame("optical-weight", 2_599).scale).toBeCloseTo(1.3);

    expect(runProgressFrame("cubic", 650).scale).toBeCloseTo(0.6625);

    const yoyoForward = runProgressFrame("progressive-yoyo", 1_050);
    const yoyoPeak = runProgressFrame("progressive-yoyo", 2_100);
    const yoyoBackward = runProgressFrame("progressive-yoyo", 3_150);
    expect(yoyoForward.scale).toBeCloseTo(1);
    expect(yoyoPeak.scale).toBeCloseTo(1.25);
    expect(yoyoBackward.scale).toBeCloseTo(yoyoForward.scale);
    expect(yoyoBackward.glyph).toBe(yoyoForward.glyph);
  });

  it("never emits an opacity animation in any variant", () => {
    const samples = [0, 650, 1_300, 2_100, 2_599, 4_199];
    for (const variant of RUN_PROGRESS_MIXED_VARIANTS) {
      for (const elapsedMs of samples) {
        expect(runProgressFrame(variant.id, elapsedMs).opacity).toBe(1);
      }
    }
  });
});
