// Sol's check of 05050898 (review-tests/accent-second.review.test.ts), copied next to the code.
// ADAPTED: the two import paths only. A person's own accent, however light, leaves the island's
// mark readable (3:1) on the lightest ground.
import {expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {CADREGA_THEMES,chromeThemeSchema,contrastRatio} from "@cadrega/contracts";
import {themeColor,hexRgb} from "../chromeTheme";
const css=readFileSync("apps/renderer/src/island/island.css","utf8");
const light=css.slice(css.indexOf('body.synara-light .isl[data-look="theme"]'));
const operands=light.match(/--isl-accent:\s*color-mix\(in srgb, var\(--accent, (#[\da-f]+)\) (\d+)%, (#[\da-f]+)\)/)!;
for(const accent of ["#ffffff","#ffffcc","#101040"]){
 it(`custom light accent ${accent}: the permission mark reaches 3:1`,()=>{
  const theme=chromeThemeSchema.parse({...CADREGA_THEMES.light,preset:"custom",accent});
  // No root --accent is set: the stylesheet's fallback is mapped by the real chrome theme code.
  // The black operand and the island's Flat fallback are mapped by that same code.
  const a=hexRgb(themeColor(operands[1]!,"light",theme)),b=hexRgb(themeColor(operands[3]!,"light",theme));
  const weight=Number(operands[2])/100;
  const ink="#"+a.map((v,i)=>Math.round(v*weight+b[i]!*(1-weight)).toString(16).padStart(2,"0")).join("");
  const ground=themeColor("#f7f7f7","light",theme);
  const ratio=contrastRatio(ink,ground);
  expect(ratio,JSON.stringify({accent,ink,ground,ratio})).toBeGreaterThanOrEqual(3);
 });
}
