// Review of codex/isola-colore at a1df3204 (GPT-6 Sol, review-tests/contrast.review.test.ts), copied next to
// the code so that the contrast is held from now on. Adapted: imports from the contracts package; no
// JSON written; the dark tokens are read from the theme look's own block first (it overrides some
// tones), then from the island's base block; «warn» and «info» added to the inks checked.
import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { certifiedStyle, resolveStyle, contrastRatio } from "@cadrega/contracts";
const css = readFileSync("apps/renderer/src/island/island.css", "utf8");
const light = css.slice(css.indexOf('body.synara-light .isl[data-look="theme"]'));
const themeDark = css.slice(css.indexOf('.isl[data-look="theme"] {'), css.indexOf('body.synara-light .isl[data-look="theme"]'));
const base = css.slice(0, css.indexOf("body.synara-light"));
function token(name: string, mode: string) {
  const re = new RegExp(name + ":\\s*(#[0-9a-f]+)");
  return (mode === "light" ? light.match(re) : (themeDark.match(re) ?? base.match(re)))![1]!;
}
for (const style of ["flat", "fume"])
  for (const mode of ["light", "dark"] as const) {
    const v = resolveStyle(certifiedStyle(style)!, mode);
    const bg = v["--s-menu-bg"] ?? v["--s-panel-bg"] ?? (mode === "light" ? "#f7f7f7" : "#1d1d1d");
    const grounds = [...bg.split(" padding-box")[0]!.matchAll(/#[0-9a-f]{6}/gi)].map((x) => x[0]);
    it(`${style}/${mode}: resolved paints`, () => {
      expect(grounds.length).toBeGreaterThan(0);
    });
    for (const name of ["ok", "danger", "voice", "you", "warn", "info"]) {
      const ink = token("--isl-" + name, mode);
      const ratios = grounds.map((ground) => ({ ground, ratio: contrastRatio(ink, ground) }));
      it(`${style}/${mode}: ${name} small text reaches 4.5:1`, () => {
        expect(Math.min(...ratios.map((r) => r.ratio)), JSON.stringify(ratios)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
