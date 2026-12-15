// The tinted inks of «Segno» on the capsule's ground, as island/contrast.review.test.ts holds the
// island's: the same grounds (the certified styles' menu material, light and dark), the same 4.5:1
// for small text. The capsule reads the island's tokens; its own fallbacks must be the same values.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { certifiedStyle, contrastRatio, resolveStyle } from "@cadrega/contracts";

const css = readFileSync("apps/renderer/src/island/segno/segno.css", "utf8");
const island = readFileSync("apps/renderer/src/island/island.css", "utf8");
const lightAt = css.indexOf("body.synara-light .sg,");
const blocks = { dark: css.slice(0, lightAt), light: css.slice(lightAt, css.indexOf(".sg *,")) };
const fallback = (name: string, mode: "light" | "dark") => blocks[mode].match(new RegExp(`--sg-fb-${name}:\\s*(#[0-9a-f]{6})`))![1]!;

// The island's own values for the theme look, read as contrast.review.test.ts reads them.
const islandLight = island.slice(island.indexOf('body.synara-light .isl[data-look="theme"]'));
const islandDark = island.slice(island.indexOf('.isl[data-look="theme"] {'), island.indexOf('body.synara-light .isl[data-look="theme"]'));
const islandBase = island.slice(0, island.indexOf("body.synara-light"));
function islandToken(name: string, mode: "light" | "dark") {
  const re = new RegExp(`--isl-${name}:\\s*(#[0-9a-f]+)`);
  return (mode === "light" ? islandLight.match(re) : (islandDark.match(re) ?? islandBase.match(re)))![1]!;
}

for (const mode of ["light", "dark"] as const) {
  it(`${mode}: the capsule's fallbacks are the island's own tones`, () => {
    for (const name of ["warn", "danger", "info"]) expect(fallback(name, mode), name).toBe(islandToken(name, mode));
  });
  for (const style of ["flat", "fume"]) {
    const v = resolveStyle(certifiedStyle(style)!, mode);
    const bg = v["--s-menu-bg"] ?? v["--s-panel-bg"] ?? fallback("ground", mode);
    const grounds = [...bg.split(" padding-box")[0]!.matchAll(/#[0-9a-f]{6}/gi)].map((x) => x[0]);
    it(`${style}/${mode}: resolved paints`, () => {
      expect(grounds.length).toBeGreaterThan(0);
    });
    // The status word and the reached share (danger), the warning sentence and share (warn), the text actions (info).
    for (const name of ["warn", "danger", "info"]) {
      const ink = fallback(name, mode);
      const ratios = grounds.map((ground) => ({ ground, ratio: contrastRatio(ink, ground) }));
      it(`${style}/${mode}: ${name} text reaches 4.5:1 on the capsule`, () => {
        expect(Math.min(...ratios.map((r) => r.ratio)), JSON.stringify(ratios)).toBeGreaterThanOrEqual(4.5);
      });
    }
    // The badge's cross and question mark are drawn in the ground's colour on the tone: a graphic, 3:1.
    for (const name of ["warn", "danger"]) {
      const ratios = grounds.map((ground) => ({ ground, ratio: contrastRatio(ground, fallback(name, mode)) }));
      it(`${style}/${mode}: the badge's sign reads on its ${name} ground (3:1)`, () => {
        expect(Math.min(...ratios.map((r) => r.ratio)), JSON.stringify(ratios)).toBeGreaterThanOrEqual(3);
      });
    }
  }
  it(`${mode}: the fallback ground itself holds the same contrasts`, () => {
    for (const name of ["warn", "danger", "info"]) expect(contrastRatio(fallback(name, mode), fallback("ground", mode)), name).toBeGreaterThanOrEqual(4.5);
  });
}
