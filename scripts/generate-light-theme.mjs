// Derives the light theme from the dark stylesheets, so every surface has a light
// counterpart without a second hand-kept palette. For each rule that paints with a
// colour it emits the same rule under `body.synara-light`, with lightness mirrored
// and hue kept. Shadows and scrims (translucent black) stay dark; masks are left
// alone because their black and transparent are geometry, not colour.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SOURCES = [
  "design.css",
  "runtime.css",
  "work-log.css",
  "transcript-view.css",
  "questions.css",
  "permissions.css",
  "steering-queue.css",
  "sidebar.css",
  "workspace-panel.css",
  "cx.css",
  "browser.css",
  "workspace-tools.css",
  "workspace-diff.css",
  "code/diff-preview.css",
  "code/files-tab.css",
  "code/review-tab.css",
  "search-palette.css",
  "floating-chat.css",
  "stash.css",
  "imagine/imagine.css",
  "theme.css",
];
const PAINT =
  /^(color|background|background-color|background-image|border|border-(top|right|bottom|left|color|block|inline)(-color)?|outline|outline-color|box-shadow|text-shadow|fill|stroke|caret-color|accent-color|scrollbar-color|text-decoration-color|column-rule|--[\w-]+)$/;

const clamp = (x) => Math.min(1, Math.max(0, x));
function toHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function toRgb(h, s, l) {
  if (!s) return [l, l, l].map((v) => Math.round(v * 255));
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const hue = (t) => {
    t = (t + 1) % 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  return [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)].map((v) => Math.round(v * 255));
}
/** Mirror lightness; lift the former dark surfaces so they land near white, not grey. */
function mirror([r, g, b]) {
  const [h, s, l] = toHsl(r, g, b);
  let next = 1 - l;
  next = clamp(next + 0.055 * clamp((next - 0.6) / 0.15));
  // Pastel accents read on dark because they are light; on white they need weight.
  if (s > 0.25 && next > 0.45 && next < 0.8) next -= 0.08;
  return toRgb(h, s, next);
}
const hex2 = (n) => n.toString(16).padStart(2, "0");
function convert(value, property) {
  const shadow = /shadow/.test(property);
  const keep = (rgb, alpha) => {
    const dark = Math.max(...rgb) < 12;
    return dark && (alpha < 1 || shadow);
  };
  return value
    .replace(/#([0-9a-fA-F]{3,8})\b/g, (all, hex) => {
      if (![3, 4, 6, 8].includes(hex.length)) return all;
      const full = hex.length < 6 ? [...hex].map((c) => c + c).join("") : hex;
      const rgb = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
      const alpha = full.length === 8 ? parseInt(full.slice(6), 16) / 255 : 1;
      if (keep(rgb, alpha)) return all;
      return "#" + mirror(rgb).map(hex2).join("") + (full.length === 8 ? full.slice(6) : "");
    })
    .replace(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*(?:[,/]\s*([\d.]+%?))?\s*\)/g, (all, r, g, b, a) => {
      const rgb = [r, g, b].map(Number);
      const alpha = a === undefined ? 1 : a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
      if (keep(rgb, alpha)) return all;
      const [nr, ng, nb] = mirror(rgb);
      return a === undefined ? `rgb(${nr} ${ng} ${nb})` : `rgb(${nr} ${ng} ${nb} / ${a})`;
    });
}
const hasColour = (value) => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(value);

/** Top-level split of a block body into nested blocks and declarations. */
function* parts(css) {
  let depth = 0, start = 0, quote = "";
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (quote) { if (c === quote && css[i - 1] !== "\\") quote = ""; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") {
      if (--depth === 0) { yield css.slice(start, i + 1).trim(); start = i + 1; }
    } else if (c === ";" && depth === 0) { yield css.slice(start, i + 1).trim(); start = i + 1; }
  }
  const rest = css.slice(start).trim();
  if (rest) yield rest;
}
function scope(selector) {
  return selector
    .split(/,(?![^()]*\))/)
    .map((s) => s.trim())
    .filter((s) => s && !s.includes("synara-light"))
    .map((s) =>
      /^(:root|html)\b/.test(s)
        ? s.replace(/^(:root|html)(\[[^\]]*\])?/, "body.synara-light")
        : /^body\b/.test(s)
          ? s.replace(/^body/, "body.synara-light")
          : `body.synara-light ${s}`,
    )
    .join(",");
}
function transform(css) {
  let out = "";
  for (const part of parts(css)) {
    const open = part.indexOf("{");
    if (open < 0 || !part.endsWith("}")) continue;
    const head = part.slice(0, open).trim(), body = part.slice(open + 1, -1);
    if (head.startsWith("@")) {
      if (/^@(media|supports|container|layer)/.test(head)) {
        const inner = transform(body);
        if (inner) out += `${head}{${inner}}\n`;
      }
      continue; // keyframes, property and font rules carry no themed surfaces
    }
    const declarations = [];
    for (const declaration of parts(body)) {
      if (declaration.includes("{")) continue;
      const colon = declaration.indexOf(":");
      if (colon < 0) continue;
      const property = declaration.slice(0, colon).trim().toLowerCase();
      const value = declaration.slice(colon + 1).replace(/;$/, "").trim();
      if (!PAINT.test(property) || !hasColour(value) || /mask/.test(property)) continue;
      const next = convert(value, property);
      if (next !== value) declarations.push(`${property}:${next}`);
    }
    const selector = scope(head);
    if (selector && declarations.length) out += `${selector}{${declarations.join(";")}}\n`;
  }
  return out;
}

export async function generateLightTheme(root = "apps/renderer/src") {
  let out =
    "/* GENERATED by scripts/generate-light-theme.mjs from the dark stylesheets. Do not edit:\n   hand adjustments belong in theme.css, after this file. */\n";
  for (const name of SOURCES) {
    const css = (await readFile(resolve(root, name), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    out += `/* ${name} */\n${transform(css)}`;
  }
  await writeFile(resolve(root, "theme-light.generated.css"), out);
  return out.length;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  console.log(`light theme: ${await generateLightTheme()} bytes`);
