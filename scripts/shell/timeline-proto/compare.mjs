// The native timeline's geometry against the web build's, for the same transcript at the
// same width: line breaks per block (do the same words end each line?), line boxes' bounds,
// and the styles. Blocks are matched in document order, text-holding blocks only.
//
//   node scripts/shell/timeline-proto/compare.mjs <web.json> <native.json> [--verbose]
//   node scripts/shell/timeline-proto/compare.mjs --dir <dir>   (every *.web.json with its *.native.json)
//
// Prints one line per pair and, with --verbose, every line that breaks differently.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const words = (text) => text.replace(/ /g, " ").split(/\s+/).filter(Boolean);

export function compare(web, native) {
  const out = { blocks: 0, blocksAgree: 0, lines: 0, linesAgree: 0, dx: [], dr: [], dy: [], styles: new Map(), diffs: [] };
  web.rows.forEach((wrow, r) => {
    const nrow = native.rows[r];
    if (!nrow) return;
    const wb = wrow.blocks.filter((b) => b.lines.some((l) => l.text.trim()));
    const nb = nrow.blocks.filter((b) => b.lines.some((l) => l.text.trim()));
    // A table's empty cells hold no text on the web: match by text, in order.
    let j = 0;
    for (const w of wb) {
      const wtext = words(w.lines.map((l) => l.text).join(" ")).join(" ");
      let n = nb[j];
      // Skip native blocks the page has no text box for (rare: an empty item).
      while (n && words(n.lines.map((l) => l.text).join(" ")).join(" ") !== wtext && j + 1 < nb.length && words(nb[j + 1].lines.map((l) => l.text).join(" ")).join(" ") === wtext) n = nb[++j];
      j++;
      if (!n) break;
      out.blocks++;
      const wl = w.lines.filter((l) => l.text.trim());
      const nl = n.lines.filter((l) => l.text.trim());
      let agree = wl.length === nl.length;
      wl.forEach((l, k) => {
        out.lines++;
        const m = nl[k];
        const same = m && words(m.text).join(" ") === words(l.text).join(" ");
        if (same) out.linesAgree++;
        else agree = false;
        if (m && same) {
          out.dx.push(Math.abs(m.rect[0] - l.rect[0]));
          out.dr.push(Math.abs(m.rect[0] + m.rect[2] - (l.rect[0] + l.rect[2])));
          out.dy.push(Math.abs(m.rect[1] - l.rect[1]));
        }
      });
      if (agree) out.blocksAgree++;
      else
        out.diffs.push({
          row: r,
          tag: w.tag,
          web: wl.map((l) => `${l.text.trim()}  [${(l.rect[0] + l.rect[2]).toFixed(1)}]`),
          native: nl.map((l) => `${l.text.trim()}  [${(l.rect[0] + l.rect[2]).toFixed(1)}]`),
        });
      for (const key of ["fontSize", "fontWeight", "lineHeight", "letterSpacing", "color"]) {
        const a = w.style?.[key], b = n.style?.[key];
        if (a === undefined || b === undefined) continue;
        const near = key === "fontSize" || key === "lineHeight" ? Math.abs(parseFloat(a) - parseFloat(b)) < 0.02 : a === b;
        if (!near) {
          const k = `${w.tag}.${key}: web ${a}, native ${b}`;
          out.styles.set(k, (out.styles.get(k) ?? 0) + 1);
        }
      }
    }
  });
  return out;
}

const q = (list, p) => {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))];
};

function report(name, c) {
  const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) : "–");
  console.log(
    `${name.padEnd(28)} blocks ${c.blocksAgree}/${c.blocks} (${pct(c.blocksAgree, c.blocks)}%)  lines ${c.linesAgree}/${c.lines} (${pct(c.linesAgree, c.lines)}%)  ` +
      `|dx| p95 ${q(c.dx, 0.95).toFixed(2)} max ${q(c.dx, 1).toFixed(2)}  |d right| p95 ${q(c.dr, 0.95).toFixed(2)} max ${q(c.dr, 1).toFixed(2)}  |dy| max ${q(c.dy, 1).toFixed(2)}`,
  );
  if (verbose) {
    for (const d of c.diffs) {
      console.log(`  row ${d.row} <${d.tag}>`);
      const n = Math.max(d.web.length, d.native.length);
      for (let i = 0; i < n; i++) if (d.web[i] !== d.native[i]) console.log(`    web    ${d.web[i] ?? "–"}\n    native ${d.native[i] ?? "–"}`);
    }
    for (const [k, n] of c.styles) console.log(`  style ${k} (${n})`);
  }
}

if (args[0] === "--dir") {
  const dir = args[1];
  const total = { blocks: 0, blocksAgree: 0, lines: 0, linesAgree: 0, dx: [], dr: [], dy: [], styles: new Map(), diffs: [] };
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".web.json")).sort()) {
    const nat = join(dir, file.replace(".web.json", ".native.json"));
    if (!existsSync(nat)) continue;
    const c = compare(JSON.parse(readFileSync(join(dir, file), "utf8")), JSON.parse(readFileSync(nat, "utf8")));
    report(file.replace(".web.json", ""), c);
    for (const k of ["blocks", "blocksAgree", "lines", "linesAgree"]) total[k] += c[k];
    for (const k of ["dx", "dr", "dy"]) total[k].push(...c[k]);
    for (const [k, n] of c.styles) total.styles.set(k, (total.styles.get(k) ?? 0) + n);
  }
  console.log("");
  report("all", { ...total, diffs: [] });
  if (!verbose) for (const [k, n] of total.styles) console.log(`  style ${k} (${n})`);
} else {
  report(args[1], compare(JSON.parse(readFileSync(args[0], "utf8")), JSON.parse(readFileSync(args[1], "utf8"))));
}
