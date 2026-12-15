// The shell's fonts: Inter as the web build draws it (apps/renderer/src/fonts), one file per
// weight and tracking the chrome uses, written to apps/shell/assets/fonts and checked in.
//
//   node scripts/shell/fonts.mjs
//
// GPUI draws a variable font at its default instance only, and has no letter-spacing, so
// what CSS asks of the variable font at draw time is done here once: each weight becomes
// its own font, and the stylesheets' tracking is built into the advances. The optical-size
// axis stays variable, and CoreText sets it from the size as Chromium's
// `font-optical-sizing: auto` does. docs/shell.md, "The kit", says which family is which.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { Reader, Writer, readWoff2, writeWoff2 } from "./sfnt.mjs";
import { instance } from "./instancer.mjs";

const SOURCE = "apps/renderer/src/fonts/inter-latin-opsz-normal.woff2";
const ITALIC = "apps/renderer/src/fonts/inter-latin-opsz-italic.woff2";
const EXT = "apps/renderer/src/fonts/inter-latin-ext-opsz-normal.woff2";
const OUT = "apps/shell/assets/fonts";
const STYLES = { 400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold" };

/** Family, tracking in em, the weights, and an optical size to pin (else it follows the size). */
const FAMILIES = [
  // The sidebar: `letter-spacing: normal` (sidebar.css #sidebar).
  { family: "Inter", track: 0, weights: [400, 500, 600] },
  // Everything else: the body's -0.011em (design.css body).
  { family: "Inter Tracked", track: -0.011, weights: [400, 500, 600] },
  // The name in the titlebar: 600, opsz 32, -0.02em (chrome.css .cc-brand).
  { family: "Inter Display", track: -0.02, weights: [600], opsz: 32 },
  // The timeline's text (apps/shell/src/timeline): headings at 700, italics, and the
  // latin-ext file as a family of its own, which the timeline picks by the web's
  // unicode-range. Untracked: the timeline adds the body's tracking itself, an absolute
  // -0.176px inherited at every size, to every font it draws with.
  { family: "Inter", track: 0, weights: [700] },
  { family: "Inter", track: 0, weights: [400, 600, 700], italic: true, source: ITALIC },
  // A file's preview tab, its title in italic (workspace-panel.css `.tool-tab.is-preview`).
  { family: "Inter Tracked", track: -0.011, weights: [400], italic: true, source: ITALIC },
  { family: "Inter Ext", track: 0, weights: [400, 600, 700], source: EXT, m: true },
];

/** Every character a cmap maps, from its Unicode subtables (formats 4 and 12). */
function readCmap(bytes) {
  const r = new Reader(bytes);
  r.u16();
  const count = r.u16();
  const map = new Map();
  for (let i = 0; i < count; i++) {
    const platform = r.u16(), encoding = r.u16(), offset = r.u32();
    if (!(platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10)))) continue;
    const t = new Reader(bytes, offset);
    const format = t.u16();
    if (format === 4) {
      t.u16(); t.u16();
      const segs = t.u16() / 2;
      t.at += 6;
      const ends = Array.from({ length: segs }, () => t.u16());
      t.u16();
      const starts = Array.from({ length: segs }, () => t.u16());
      const deltas = Array.from({ length: segs }, () => t.i16());
      const rangeAt = t.at;
      const ranges = Array.from({ length: segs }, () => t.u16());
      for (let s = 0; s < segs; s++)
        for (let c = starts[s]; c <= ends[s] && c !== 0xffff; c++) {
          let g;
          if (ranges[s] === 0) g = (c + deltas[s]) & 0xffff;
          else {
            const at = rangeAt + 2 * s + ranges[s] + 2 * (c - starts[s]);
            g = new Reader(bytes, at).u16();
            if (g) g = (g + deltas[s]) & 0xffff;
          }
          if (g) map.set(c, g);
        }
    } else if (format === 12) {
      t.u16(); t.u32(); t.u32();
      const groups = t.u32();
      for (let k = 0; k < groups; k++) {
        const start = t.u32(), end = t.u32(), glyph = t.u32();
        for (let c = start; c <= end; c++) map.set(c, glyph + c - start);
      }
    }
  }
  return map;
}

/** A cmap of one format 4 subtable (Windows, BMP) for these characters. */
function writeCmap(map) {
  const codes = [...map.keys()].filter((c) => c < 0xffff).sort((a, b) => a - b);
  const segs = [];
  for (const c of codes) {
    const last = segs[segs.length - 1];
    if (last && c === last.end + 1 && map.get(c) - c === last.delta) last.end = c;
    else segs.push({ start: c, end: c, delta: map.get(c) - c });
  }
  segs.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const n = segs.length;
  const search = 2 ** Math.floor(Math.log2(n)) * 2;
  const sub = new Writer().u16(4).u16(16 + 8 * n).u16(0).u16(2 * n).u16(search).u16(Math.log2(search / 2)).u16(2 * n - search);
  segs.forEach((s) => sub.u16(s.end));
  sub.u16(0);
  segs.forEach((s) => sub.u16(s.start));
  segs.forEach((s) => sub.i16(((s.delta + 0x8000) & 0xffff) - 0x8000));
  segs.forEach(() => sub.u16(0));
  const body = sub.bytes();
  return new Writer().u16(0).u16(1).u16(3).u16(1).u32(12).push(body).bytes();
}

/** GPUI loads no font without an `m` (its text system measures with one): the latin-ext
 * file has none, so `m` is mapped to one of its glyphs. The timeline never draws an `m`
 * with it: it picks this face only for what the web's latin-ext `unicode-range` names. */
function withM(tables) {
  const map = readCmap(tables.get("cmap"));
  if (!map.has(0x6d)) map.set(0x6d, map.get(0x1e3f) ?? [...map.values()][0]);
  tables.set("cmap", writeCmap(map));
  return tables;
}

const sources = new Map();
const read = async (path) => sources.get(path) ?? sources.set(path, readWoff2(new Uint8Array(await readFile(path)))).get(path);
await mkdir(OUT, { recursive: true });
for (const { family, track, weights, opsz, italic = false, source: from = SOURCE, m = false } of FAMILIES) {
  const source = await read(from);
  for (const weight of weights) {
    const style = italic ? (weight === 400 ? "Italic" : `${STYLES[weight]} Italic`) : STYLES[weight];
    let tables = instance(source, { pin: opsz ? { wght: weight, opsz } : { wght: weight }, track, family, style, weight, italic });
    if (m) tables = withM(tables);
    const file = `${OUT}/${family.replace(/\s+/g, "")}-${style.replace(/\s+/g, "")}.woff2`;
    const bytes = writeWoff2(tables);
    await writeFile(file, bytes);
    console.log(`${file}  ${(bytes.length / 1024).toFixed(1)} KB`);
  }
}
await copyFile("apps/renderer/src/fonts/Inter-LICENSE.txt", `${OUT}/Inter-LICENSE.txt`);
