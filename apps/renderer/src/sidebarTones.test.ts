import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The deck's tones are mixes of the sidebar's ink into the ground under its rows (sidebar.css).
// Their step from the ground is the guideline's: on #111111 under #fcfcfc they land on its greys
// exactly (.test-data/sidebar-rami/r9-sidebar/toni.css, activity.css), the same answer the
// native shell's arithmetic gives; on Flat dark as the window paints it, the sidebar's card
// (#161616, chrome.css), they keep that step from it.
const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const sheet = read("./sidebar.css");
const chrome = read("./chrome.css");

const GUIDELINE: Record<string, string> = {
  "--sb-deck-top": "#222222",
  "--sb-deck-top-hover": "#272727",
  "--sb-deck-top-sel": "#2b2b2b",
  "--sb-deck-top-light": "#2e2e2e",
  "--sb-deck-top-light-hover": "#333333",
  "--sb-deck-fork": "#1a1a1a",
  "--sb-deck-fork-hover": "#1e1e1e",
  "--sb-deck-fork-sel": "#212121",
  "--sb-deck-seam": "#111111",
  "--sb-deck-edge-1": "#191919",
  "--sb-deck-edge-2": "#161616",
  "--sb-deck-edge-3": "#141414",
  "--sb-deck-lip-1": "#2a2a2a",
  "--sb-deck-lip-2": "#232323",
  "--sb-deck-lip-3": "#1d1d1d",
  "--sb-deck-lip-1-hover": "#343434",
  "--sb-deck-lip-2-hover": "#2c2c2c",
  "--sb-deck-lip-3-hover": "#252525",
};
/** The same steps from the sidebar's card on Flat dark, #161616. */
const FLAT_DARK_CARD: Record<string, string> = {
  "--sb-deck-top": "#272727",
  "--sb-deck-top-hover": "#2c2c2c",
  "--sb-deck-top-sel": "#2f2f2f",
  "--sb-deck-top-light": "#323232",
  "--sb-deck-top-light-hover": "#373737",
  "--sb-deck-fork": "#1f1f1f",
  "--sb-deck-fork-hover": "#232323",
  "--sb-deck-fork-sel": "#262626",
  "--sb-deck-seam": "#161616",
  "--sb-deck-edge-1": "#1e1e1e",
  "--sb-deck-edge-2": "#1b1b1b",
  "--sb-deck-edge-3": "#191919",
  "--sb-deck-lip-1": "#2e2e2e",
  "--sb-deck-lip-2": "#282828",
  "--sb-deck-lip-3": "#222222",
  "--sb-deck-lip-1-hover": "#383838",
  "--sb-deck-lip-2-hover": "#303030",
  "--sb-deck-lip-3-hover": "#2a2a2a",
};
const INKS: Record<string, number> = {
  "--sb-deck-ink-top": 0.95,
  "--sb-deck-ink-fork": 0.72,
  "--sb-deck-ink-fork-hover": 0.86,
  "--sb-deck-ink-fork-sel": 0.97,
  "--sb-deck-ink-fork-end": 0.48,
  "--sb-deck-ink-fork-age": 0.42,
  "--sb-deck-ink-count": 0.42,
  "--sb-act-ink-project": 0.46,
  "--sb-act-ink-time": 0.58,
};

/** Every custom property a sheet declares on one exact selector, the last declaration winning. */
function declared(css: string, selector: string): Map<string, string> {
  const vars = new Map<string, string>();
  const escaped = selector.replace(/[.#]/g, "\\$&").replace(/ /g, "\\s+");
  // The selector alone, or first in a list of selectors.
  for (const block of css.matchAll(new RegExp(`(?<=^|\\})\\s*${escaped}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, "g")))
    for (const m of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars.set(m[1], m[2].trim());
  return vars;
}
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c: number[]) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const plainHex = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

/** A value as the browser resolves it: var() through `vars`, color-mix in srgb of two opaque colours. */
function resolve(value: string, vars: Map<string, string>): string {
  const plain = value.match(/^var\((--[\w-]+)(?:,\s*(.+))?\)$/);
  if (plain) return vars.has(plain[1]) ? resolve(vars.get(plain[1])!, vars) : resolve(plain[2] ?? "", vars);
  const mix = value.match(/^color-mix\(in srgb, var\(--sb-fg\) ([\d.]+)%, (var\(--[\w-]+\))\)$/);
  if (!mix) return value;
  const p = Number(mix[1]) / 100,
    ink = rgb(resolve("var(--sb-fg)", vars)),
    ground = rgb(resolve(mix[2], vars));
  return hex(ground.map((g, i) => g + (ink[i] - g) * p));
}
const tones = (vars: Map<string, string>, names: string[]) => Object.fromEntries(names.map((name) => [name, resolve(vars.get(name) ?? "", vars)]));

it("the deck's tones keep the guideline's step: its greys exactly on #111111 under #fcfcfc", () => {
  const vars = declared(sheet, "#sidebar");
  expect(vars.get("--sb-bg")).toBe("#111111");
  expect(vars.get("--sb-fg")).toBe("#fcfcfc");
  // The sidebar on its own: its ground is its own background.
  expect(resolve("var(--sb-ground)", vars)).toBe("#111111");
  expect(tones(vars, Object.keys(GUIDELINE))).toEqual(GUIDELINE);
});

it("in the window the ground is the sidebar's card, and on Flat dark the tones step from #161616", () => {
  const vars = declared(sheet, "#sidebar");
  for (const [k, v] of declared(sheet, ".cc-card #sidebar")) vars.set(k, v);
  for (const [k, v] of declared(chrome, "#shell")) vars.set(k, v);
  expect(resolve("var(--sb-ground)", vars)).toBe("#161616");
  expect(tones(vars, Object.keys(FLAT_DARK_CARD))).toEqual(FLAT_DARK_CARD);
  // Each step from the ground is the guideline's to the unit, whatever the ground.
  const stepOf = (t: Record<string, string>, ground: string) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, rgb(v)[0]! - rgb(ground)[0]!]));
  const there = stepOf(FLAT_DARK_CARD, "#161616"),
    guideline = stepOf(GUIDELINE, "#111111");
  for (const k of Object.keys(there)) expect(Math.abs(there[k]! - guideline[k]!), k).toBeLessThanOrEqual(1);
});

it("every deck tone is a mix of the ink into the ground, never a fixed colour", () => {
  const vars = declared(sheet, "#sidebar");
  for (const name of Object.keys(GUIDELINE)) {
    expect(vars.get(name), name).toMatch(/^(color-mix\(in srgb, var\(--sb-fg\) [\d.]+%, var\(--sb-ground\)\)|var\(--sb-ground\))$/);
    expect(plainHex(vars.get(name)!), name).toBe(false);
  }
});

it("over glass there is no one ground: each tone is a veil of the ink at its share", () => {
  const glass = declared(sheet, "body.glass-sidebar #sidebar");
  expect(glass.get("--sb-ground")).toBe("transparent");
  // color-mix into transparent keeps the ink's colour at the share as its alpha (the shell's veils).
  const vars = declared(sheet, "#sidebar");
  expect(vars.get("--sb-deck-top")).toBe("color-mix(in srgb, var(--sb-fg) 7.234%, var(--sb-ground))");
});

it("Settings › Stili's preview has the same tones, on the style's own sidebar ground", () => {
  const preview = declared(sheet, ".st-preview-side");
  expect(preview.get("--sb-ground")).toBe("var(--s-sidebar-solid, var(--s-frame-solid, var(--sidebar)))");
  // The one block of tones is declared for both.
  const head = /([^{}]*)\{[^}]*--sb-deck-fork:/.exec(sheet)![1]!.split(",").map((x) => x.trim());
  expect(head).toEqual(["#sidebar", ".st-preview-side"]);
});

it("the inks are the sidebar's ink at the guideline's alphas", () => {
  const vars = declared(sheet, "#sidebar");
  const got = Object.fromEntries(
    Object.keys(INKS).map((name) => {
      const m = vars.get(name)?.match(/^color-mix\(in srgb, var\(--sb-fg\) ([\d.]+)%, transparent\)$/);
      return [name, m ? Number(m[1]) / 100 : null];
    }),
  );
  expect(got).toEqual(INKS);
});
