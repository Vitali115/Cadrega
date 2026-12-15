// What the renderer makes of styles and colour themes, written down for the shell's tests
// (apps/shell/src/kit/data, checked in):
//
//   node scripts/shell/theme-fixtures.mjs && (cd apps/shell && cargo test --release kit)
//
// - certified-styles.json: CERTIFIED_STYLES, which the shell ships as the app does;
// - theme-fixtures.json: resolveStyle and styleSheet for Flat, Fumé and two custom styles
//   in both modes, chromeTheme's themeValue for a few presets, and the light theme's
//   mirror (scripts/generate-light-theme.mjs) for every colour of the chrome's stylesheets.
//
// The Rust ports (kit/style.rs, kit/css.rs) must give the same text for each.
import { build } from "esbuild";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { generateLightTheme } from "../generate-light-theme.mjs";

const OUT = "apps/shell/src/kit/data";
const src = resolve("apps/renderer/src");

// chromeTheme.ts keeps the mapping a theme makes to itself; it is exported here, as
// export-icons.mjs reads sidebarIcons.tsx's glyphs.
const entry = `
  export * from "@cadrega/contracts";
  export { themeValue, PRESETS, __mapping } from "./chromeTheme";
`;
const bundle = await build({
  stdin: { contents: entry, resolveDir: src, loader: "ts" },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  logLevel: "error",
  alias: { "@cadrega/contracts": resolve("packages/contracts/src/index.ts"), "@cadrega/i18n": resolve("packages/i18n/src/index.ts") },
  plugins: [
    {
      name: "chrome-mapping",
      setup(b) {
        b.onLoad({ filter: /chromeTheme\.ts$/ }, async ({ path }) => ({
          contents: `${await readFile(path, "utf8")}\nexport { mapping as __mapping };\n`,
          loader: "ts",
        }));
      },
    },
  ],
});
const scratch = await mkdtemp(join(tmpdir(), "cadrega-theme-"));
await writeFile(join(scratch, "theme.cjs"), bundle.outputFiles[0].text);
const { CERTIFIED_STYLES, CADREGA_THEMES, resolveStyle, styleSheet, applyStylePatch, themeValue, PRESETS, __mapping } = createRequire(import.meta.url)(
  join(scratch, "theme.cjs"),
);

// ── Styles ───────────────────────────────────────────────────────────────────
const [flat, fume] = CERTIFIED_STYLES;
const custom = [
  // Fumé with every shape changed, a family's corners, an exception's own colours (the
  // light ones mirrored) and corners, and the Bots' light.
  applyStylePatch(fume, {
    shapes: { corners: "squircle", selection: "line", views: "pill", run: "separate" },
    families: { panel: { radius: 14 }, selected: { material: "raised", elevation: 1 } },
    exceptions: { menu: { fill: { top: "#202428" }, edge: { top: "#3a3f44" }, radius: 10 }, tabbar: { material: "sheet", elevation: 2 } },
    botLight: { light: 0.3, blur: 44 },
  }),
  // Flat with a lit, rimmed frame, a light mode of its own for the sheet, and a tinted line.
  applyStylePatch(flat, {
    materials: {
      frame: { fill: { top: "#1c1c1c", bottom: "#121212" }, edge: { top: "#383838", bottom: "#202020" }, light: 0.04 },
      line: { fill: { top: "#ffffff14" }, light: 0.02 },
    },
    light: { sheet: { fill: { top: "#fdfdfd" }, edge: { top: "#d0d0d0" }, light: 0.4, shade: 0, drop: 0.2 } },
  }),
];
const blocks = (css) => {
  const out = { dark: {}, light: {} };
  for (const line of css.split("\n").filter(Boolean)) {
    const mode = line.startsWith("body.synara-light") ? "light" : "dark";
    for (const decl of line.slice(line.indexOf("{") + 1, -1).split(";")) {
      const at = decl.indexOf(":");
      if (decl.slice(at + 1) !== "initial") out[mode][decl.slice(0, at)] = decl.slice(at + 1);
    }
  }
  return out;
};
const styles = [flat, fume, ...custom].map((doc, i) => ({
  name: i < 2 ? doc.id : `custom-${i - 1}`,
  doc,
  resolved: { dark: resolveStyle(doc, "dark"), light: resolveStyle(doc, "light") },
  sheet: blocks(styleSheet(doc)),
}));

// ── Colour themes ────────────────────────────────────────────────────────────
const VALUES = [
  ["#303030", "color"],
  ["#141414", "background"],
  ["#dedede", "color"],
  ["#ffffff08", "box-shadow"],
  ["rgba(255, 255, 255, 0.06)", "background"],
  ["rgba(252, 252, 252, 0.58)", "color"],
  ["rgba(0, 0, 0, 0.34)", "box-shadow"],
  ["rgba(0,0,0,.45)", "background"],
  ["0 0 0 1px #303030, 0 0 0 1px rgba(255, 255, 255, 0.008) inset, 0 10px 28px rgba(0, 0, 0, 0.34)", "box-shadow"],
  ["linear-gradient(180deg,#222222 0%,#1d1d1d 55%,#1a1a1a 100%) padding-box,linear-gradient(180deg,#3d3d3d 0%,#252525 100%) border-box", "background"],
  ["#339cff", "color"],
  ["rgba(51, 134, 214, 0.63)", "--sb-ring"],
  ["#3c94fc", "background"],
  ["#05c166", "background"],
  ["white", "color"],
  ["black", "border-color"],
  ["1px solid #323232", "border"],
  ["#0000004d", "background"],
  ["#f7f7f7", "background"],
  ["#5f5f5f", "color"],
  ["rgb(222 222 222 / 0.4)", "color"],
];
const preset = (id) => PRESETS.find((p) => p.id === id);
const THEMES = [
  ["dark", { ...preset("codex").dark, preset: "codex" }],
  ["dark", { ...preset("nord").dark, preset: "nord" }],
  ["dark", { ...preset("solarized").dark, preset: "solarized" }],
  ["dark", { preset: "custom", accent: "#e5484d", surface: "#101418", ink: "#e8e8e8", contrast: 80 }],
  ["light", { ...preset("codex").light, preset: "codex" }],
  ["light", { ...preset("rose-pine").light, preset: "rose-pine" }],
  ["light", { ...CADREGA_THEMES.light, contrast: 30, preset: "custom" }],
];
const themes = THEMES.map(([mode, theme]) => ({
  mode,
  theme,
  cases: VALUES.map(([value, property]) => {
    const m = __mapping(mode, theme);
    return { value, property, out: m ? themeValue(value, property, m) : value };
  }),
}));

// ── The light theme's mirror ─────────────────────────────────────────────────
// Every colour literal of the chrome's stylesheets, through the generator itself: it reads
// its sources from a folder, so it is given one holding a stylesheet of those colours.
const SHEETS = ["design.css", "sidebar.css", "chrome.css", "cx.css", "workspace-panel.css", "theme.css"];
const literals = new Set();
for (const name of SHEETS) {
  const css = (await readFile(join(src, name), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [m] of css.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g)) literals.add(m);
}
const cases = [...literals].sort().flatMap((value) => [
  [value, "color"],
  [value, "box-shadow"],
]);
const fake = join(scratch, "sheets");
const sources = (await readFile("scripts/generate-light-theme.mjs", "utf8")).match(/const SOURCES = \[([\s\S]*?)\]/)[1].match(/"[^"]+"/g).map((s) => JSON.parse(s));
for (const name of sources) {
  await mkdir(dirname(join(fake, name)), { recursive: true });
  await writeFile(join(fake, name), name === "design.css" ? cases.map(([v, p], i) => `.m${i}{${p}:${v}}`).join("\n") : "");
}
await generateLightTheme(fake);
const generated = await readFile(join(fake, "theme-light.generated.css"), "utf8");
const mirrored = new Map([...generated.matchAll(/body\.synara-light \.m(\d+)\{[\w-]+:([^}]*)\}/g)].map(([, i, v]) => [Number(i), v]));
const mirror = cases.map(([value, property], i) => ({ value, property, out: mirrored.get(i) ?? value }));

await rm(scratch, { recursive: true });
await mkdir(OUT, { recursive: true });
await writeFile(`${OUT}/certified-styles.json`, JSON.stringify(CERTIFIED_STYLES, null, 2) + "\n");
await writeFile(`${OUT}/theme-fixtures.json`, JSON.stringify({ styles, themes, mirror }, null, 1) + "\n");
console.log(`${OUT}: ${styles.length} styles, ${themes.length} themes × ${VALUES.length} values, ${mirror.length} mirrored`);
