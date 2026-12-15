// Sol's check of e6a818da (review-tests/accent-badge-third.review.test.ts), copied next to the code.
// ADAPTED: the two import paths; and the ink measured is the one the badge now has. Sol's proof
// measured the accent's own ink on the accent's tint (2.85:1 for a white accent); the correction it
// asked for gives an accent badge the text colour, so the test first holds that rule in the
// stylesheet, then measures the light look's text colour on the same tint: 4.5:1 for words.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { CADREGA_THEMES, chromeThemeSchema, contrastRatio } from "@cadrega/contracts";
import { themeColor, hexRgb } from "../chromeTheme";
const css = readFileSync("apps/renderer/src/island/island.css", "utf8");
const light = css.slice(css.indexOf('body.synara-light .isl[data-look="theme"]'));
const operands = light.match(/--isl-accent:\s*color-mix\(in srgb, var\(--accent, (#[\da-f]+)\) (\d+)%, (#[\da-f]+)\)/)!;
const text = light.match(/--isl-text:\s*var\(--text, (#[\da-f]+)\)/)![1]!;
const hex = (rgb: number[]) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

// 6 December 2026, «Segno»: the island draws no tinted badge any more (the update's share is plain
// words in the capsule's line, in the secondary ink the matrix test measures). The rule this test
// held in the stylesheet is gone with the badge; what it must hold now is that none comes back
// drawn in the accent's own ink. The measures below stay: the text colour on the accent's tint.
it("no badge is drawn in the accent's own ink: there is no tinted badge at all", () => {
  expect(css).not.toMatch(/\.isl-badge/);
  const segno = readFileSync("apps/renderer/src/island/segno/segno.css", "utf8");
  expect(segno).not.toMatch(/--isl-accent|--accent\b/);
});

for (const accent of ["#ffffff", "#ffffcc", "#101040"]) {
  it(`custom light accent ${accent}: the updating percentage badge reaches 4.5:1`, () => {
    const theme = chromeThemeSchema.parse({ ...CADREGA_THEMES.light, preset: "custom", accent });
    // No root --accent is set: the stylesheet's fallbacks are mapped by the real chrome theme code.
    const a = hexRgb(themeColor(operands[1]!, "light", theme));
    const b = hexRgb(themeColor(operands[3]!, "light", theme));
    const weight = Number(operands[2]) / 100;
    const tone = a.map((v, i) => v * weight + b[i]! * (1 - weight));
    const ground = hexRgb(themeColor("#f7f7f7", "light", theme));
    const bg = hex(tone.map((v, i) => v * 0.18 + ground[i]! * 0.82));
    const ink = themeColor(text, "light", theme);
    const ratio = contrastRatio(ink, bg);
    expect(ratio, JSON.stringify({ accent, ink, bg, ratio })).toBeGreaterThanOrEqual(4.5);
  });
}
