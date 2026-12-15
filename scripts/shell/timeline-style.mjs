// The timeline's resolved styling, as the web build really draws it (docs/timeline-style.md):
// read from a reference run's geometry (scripts/shell/timeline-reference.mjs), so the late
// overrides of work-log.css, design.css, runtime.css and transcript-view.css, the style
// (Fumé), the colour theme and the light theme are all in, and nothing is read off the first
// CSS rule that matches.
//
//   node scripts/shell/timeline-style.mjs [.test-data/timeline-reference/web]
//
// Writes scripts/shell/timeline-corpus/style.json (every text role and painted box the corpus
// shows, with font, size, weight, line height, tracking, colours in dark and light, spacing,
// and where it was seen) and docs/timeline-style.md (the same as tables, the named text
// roles first).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(new URL("../..", import.meta.url).pathname);
const dir = resolve(process.argv[2] ?? join(root, ".test-data/timeline-reference/web"));
const files = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "manifest.json");
const renders = files.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8"))).filter((g) => g.schema === "cadrega.timeline-geometry/1");
if (!renders.length) throw new Error(`no geometry in ${dir}`);

const short = (family) => String(family).split(",")[0].trim().replace(/^["']|["']$/g, "");
const px = (v) => (/^-?[\d.]+px$/.test(v) ? `${+parseFloat(v).toFixed(2)}` : v);
const font = (s) => ({ family: s.fontFamily, size: s.fontSize, weight: s.fontWeight, style: s.fontStyle, lineHeight: s.lineHeight, letterSpacing: s.letterSpacing, opticalSizing: s.fontOpticalSizing, variation: s.fontVariationSettings, features: s.fontFeatureSettings, numeric: s.fontVariantNumeric, transform: s.textTransform, decoration: s.textDecorationLine });
const fontKey = (s) => [short(s.fontFamily), s.fontSize, s.fontWeight, s.fontStyle, s.lineHeight, s.letterSpacing, s.textTransform, s.fontVariationSettings].join("|");
const sides = (s, prop) => {
  const v = ["Top", "Right", "Bottom", "Left"].map((side) => px(s[prop.replace("*", side)]));
  return v.every((x) => x === v[0]) ? v[0] : v[0] === v[2] && v[1] === v[3] ? `${v[0]} ${v[1]}` : v.join(" ");
};
const spacing = (s) => ({ margin: sides(s, "margin*"), padding: sides(s, "padding*") });
const paint = (s) => {
  const border = ["Top", "Right", "Bottom", "Left"].filter((side) => parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== "none");
  const radius = [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].map(px);
  return {
    background: s.backgroundColor,
    ...(s.backgroundImage !== "none" ? { backgroundImage: s.backgroundImage } : {}),
    border: border.length ? `${border.length === 4 ? "" : border.join("+").toLowerCase() + " "}${px(s[`border${border[0]}Width`])} ${s[`border${border[0]}Style`]} ${s[`border${border[0]}Color`]}` : "none",
    radius: radius.every((r) => r === radius[0]) ? radius[0] : radius.join(" "),
    // Chromium resolves a round corner to superellipse(1): only another shape is worth saying.
    ...(s.cornerShape && !["round", "superellipse(1)"].includes(s.cornerShape) ? { cornerShape: s.cornerShape } : {}),
    ...(s.boxShadow !== "none" ? { shadow: s.boxShadow } : {}),
    ...(s.opacity !== "1" ? { opacity: s.opacity } : {}),
  };
};

// ── Text: every run, keyed by where it sits (parent block / block > run) and how it is set ──
const text = new Map(),
  boxes = new Map();
const parentRole = (render, block) => {
  if (!block.parent) return "";
  return block.parent.replace(/^[^/]+\//, "").replace(/#\d+$/, "");
};
for (const g of renders) {
  for (const row of g.rows)
    for (const block of row.blocks) {
      const s = g.styles[block.style];
      const where = `${parentRole(g, block)} / ${block.role}`;
      for (const run of block.runs ?? []) {
        if (!run.text.trim()) continue;
        const rs = g.styles[run.style];
        const key = `${where} > ${run.role}|${fontKey(rs)}`;
        const e = text.get(key) ?? { where: `${where} > ${run.role}`, role: run.role, block: block.role, parent: parentRole(g, block), font: font(rs), colour: {}, fill: {}, background: {}, spacings: new Map(), seen: new Set(), widths: new Set(), example: run.text.replace(/\s+/g, " ").trim().slice(0, 48), count: 0 };
        const sp = JSON.stringify(spacing(s));
        e.spacings.set(sp, (e.spacings.get(sp) ?? 0) + 1);
        e.colour[g.theme] ??= new Set();
        e.colour[g.theme].add(rs.color);
        if (rs.webkitTextFillColor && rs.webkitTextFillColor !== rs.color) (e.fill[g.theme] ??= new Set()).add(rs.webkitTextFillColor);
        if (rs.backgroundColor !== "rgba(0, 0, 0, 0)" || rs.backgroundImage !== "none") (e.background[g.theme] ??= new Set()).add(rs.backgroundImage !== "none" ? rs.backgroundImage : rs.backgroundColor);
        e.seen.add(`${g.chat.replace("corpus-", "")}.${g.view}`);
        e.widths.add(g.width);
        e.count++;
        text.set(key, e);
      }
      if (block.marker) {
        const ms = g.styles[block.marker.style];
        const key = `${where} > ::marker|${fontKey(ms)}`;
        const e = text.get(key) ?? { where: `${where} > ::marker`, role: "::marker", block: block.role, parent: parentRole(g, block), font: font(ms), colour: {}, fill: {}, background: {}, spacings: new Map([[JSON.stringify(spacing(s)), 1]]), seen: new Set(), widths: new Set(), example: block.marker.text, count: 0 };
        (e.colour[g.theme] ??= new Set()).add(ms.color);
        e.seen.add(`${g.chat.replace("corpus-", "")}.${g.view}`);
        e.widths.add(g.width);
        e.count++;
        text.set(key, e);
      }
      // Boxes that paint: the bubble, the cards, code, chips.
      const p = paint(s);
      const painted = p.background !== "rgba(0, 0, 0, 0)" || p.backgroundImage || p.border !== "none" || p.shadow;
      if (painted && !block.role.startsWith("icon")) {
        const key = `${where}|${sides(s, "padding*")}|${p.radius}`;
        const e = boxes.get(key) ?? { where, role: block.role, paint: {}, spacing: spacing(s), seen: new Set(), size: new Set(), shown: false };
        e.paint[g.theme] ??= p;
        e.shown ||= block.visible !== false;
        e.seen.add(`${g.chat.replace("corpus-", "")}.${g.view}`);
        if (block.bounds.h < 80) e.size.add(`${Math.round(block.bounds.h)}`);
        boxes.set(key, e);
      }
      for (const inline of block.inlines ?? []) {
        const is = g.styles[inline.style],
          p2 = paint(is);
        if (p2.background === "rgba(0, 0, 0, 0)" && p2.border === "none") continue;
        const key = `${where} > ${inline.role}|inline|${p2.radius}`;
        const e = boxes.get(key) ?? { where: `${where} > ${inline.role}`, role: inline.role, inline: true, paint: {}, spacing: spacing(is), seen: new Set(), size: new Set() };
        e.paint[g.theme] ??= p2;
        e.seen.add(`${g.chat.replace("corpus-", "")}.${g.view}`);
        boxes.set(key, e);
      }
    }
}
const list = (set) => [...(set ?? [])].join(" · ");
// The spacing a role has most often: a paragraph's, not the last one's (whose margin is 0).
const usual = (m) => JSON.parse([...m].sort((a, b) => b[1] - a[1])[0][0]);
const textRoles = [...text.values()].map(({ spacings, ...e }) => ({ ...e, spacing: usual(spacings), spacings: [...spacings.keys()].map((k) => JSON.parse(k)), colour: { dark: list(e.colour.dark), light: list(e.colour.light) }, fill: { dark: list(e.fill.dark), light: list(e.fill.light) }, background: { dark: list(e.background.dark), light: list(e.background.light) }, seen: [...e.seen].sort(), widths: [...e.widths].sort((a, b) => a - b) })).sort((a, b) => a.where.localeCompare(b.where) || b.count - a.count);
const boxRoles = [...boxes.values()].map((e) => ({ ...e, seen: [...e.seen].sort(), size: [...e.size] })).sort((a, b) => a.where.localeCompare(b.where));

// ── The named text roles: what a native renderer is built from ──
const NAMED = [
  ["Response prose", (e) => e.where.endsWith("/ md.paragraph > md.paragraph") && !/quote|bot|plan|activity/.test(e.parent) && e.seen.some((s) => s.startsWith("prosa"))],
  ["Bold in prose", (e) => e.where.endsWith("md.paragraph > md.strong") && e.seen.some((s) => s.startsWith("markdown"))],
  ["Italic in prose", (e) => e.where.endsWith("md.paragraph > md.em")],
  ["Link", (e) => e.where.endsWith("md.paragraph > md.link")],
  ["Inline code", (e) => e.where.endsWith("md.paragraph > md.code-inline")],
  ...[1, 2, 3, 4, 5, 6].map((n) => [`Heading ${n}`, (e) => e.where.endsWith(`md.heading${n} > md.heading${n}`)]),
  ["List item", (e) => e.where.endsWith("md.list-item > md.list-item") && e.seen.some((s) => s.startsWith("markdown"))],
  ["List marker", (e) => e.role === "::marker" && e.seen.some((s) => s.startsWith("markdown"))],
  ["Quote", (e) => e.parent === "md.quote" && e.role === "md.paragraph"],
  ["Code block", (e) => e.where.endsWith("md.code-block > md.code-block-text") && e.seen.some((s) => s.startsWith("markdown"))],
  ["Table header", (e) => e.where.endsWith("md.table-header-cell > md.table-header-cell")],
  ["Table cell", (e) => e.where.endsWith("md.table-cell > md.table-cell")],
  ["User message", (e) => e.where.endsWith("user-text > user-text")],
  ["Work-log row, verb", (e) => e.where.endsWith("work-item-title > work-verb")],
  ["Work-log row, detail", (e) => e.where.endsWith("work-item-title > work-detail")],
  ["Tool summary (a group's line), verb", (e) => e.where.endsWith("work-verb > work-verb")],
  ["Tool summary, detail", (e) => e.where.endsWith("work-detail-word > work-detail-word")],
  ["Agents' line", (e) => e.where.endsWith("> work-agents-names")],
  ["Thought (open views)", (e) => e.where.endsWith("flow-thought > flow-thought")],
  ["Tool card label", (e) => e.where.endsWith("flow-card-label > flow-card-label")],
  ["Tool card command", (e) => e.where.endsWith("flow-card-command > flow-card-command")],
  ["Tool card output", (e) => e.where.endsWith("flow-card-output > flow-card-output")],
  ["Run status, «Worked for»", (e) => e.where.endsWith("cadrega-run-work-section__title > cadrega-run-work-section__title")],
  ["Run status, its clock", (e) => e.where.endsWith("> work-clock")],
  ["Live row status (open views)", (e) => e.where.endsWith("flow-footer-status > flow-footer-status")],
  ["Live row numbers", (e) => e.where.endsWith("flow-footer-number > flow-footer-number")],
  ["Turn time", (e) => e.where.endsWith("turn-actions__time > turn-actions__time")],
  ["Message time (under the pointer)", (e) => /user-actions/.test(e.parent) || (e.where.endsWith("span > span") && /fa$/.test(e.example))],
  ["Failure notice, title", (e) => e.where.includes("runtime-notice") && e.role === "strong"],
  ["Plan card badge", (e) => e.where.endsWith("plan-card-badge > plan-card-badge")],
  ["Bot: your bubble", (e) => e.where.endsWith("bot-user-text > bot-user-text")],
  ["Bot: its answer", (e) => e.seen.some((s) => s.startsWith("bot")) && e.where.endsWith("md.paragraph > md.paragraph")],
  ["Bot: day", (e) => e.where.endsWith("bot-date > bot-date")],
];
const named = NAMED.map(([name, test]) => {
  const found = textRoles.filter(test).sort((a, b) => b.count - a.count);
  return { name, role: found[0] ?? null, variants: found.length };
});

const style = {
  schema: "cadrega.timeline-style/1",
  from: relative(root, dir),
  renders: renders.length,
  widths: [...new Set(renders.map((g) => g.width))].sort((a, b) => a - b),
  named: named.map((n) => ({ name: n.name, where: n.role?.where ?? null, variants: n.variants })),
  text: textRoles,
  boxes: boxRoles,
};
writeFileSync(join(root, "scripts/shell/timeline-corpus/style.json"), JSON.stringify(style, null, 1) + "\n");

// ── The Markdown ──
const cell = (v) => String(v ?? "").replace(/\|/g, "\\|");
const fam = (f) => short(f);
const size = (e) => `${px(e.font.size)}/${px(e.font.lineHeight)}`;
const track = (e) => (e.font.letterSpacing === "normal" ? "normal" : `${parseFloat(e.font.letterSpacing)}`);
const extra = (e) =>
  [e.font.style !== "normal" && e.font.style, e.font.decoration !== "none" && e.font.decoration, e.font.transform !== "none" && e.font.transform, e.font.variation !== "normal" && `variation ${e.font.variation}`, e.font.numeric !== "normal" && e.font.numeric, e.fill.dark && `fill ${e.fill.dark} / ${e.fill.light}`, e.background.dark && `ground ${e.background.dark.slice(0, 60)} / ${e.background.light.slice(0, 60)}`]
    .filter(Boolean)
    .join("; ");
const space = (s) => `margin ${s.margin}; padding ${s.padding}`;
let md = `# The timeline's styling, resolved

What the web timeline really draws, read from the browser's computed styles in a reference
run of the corpus (docs/shell.md, "The timeline: the corpus and the judge"), so every late
override (work-log.css, design.css, runtime.css, transcript-view.css), the style in use, the
colour theme and the derived light theme are in. The native timeline is built from this
table; the judge (scripts/shell/timeline-compare.mjs) holds it to the same values.

Made by \`node scripts/shell/timeline-style.mjs\` from \`${relative(root, dir)}\`: ${renders.length} renders at
${style.widths.join(", ")} px, dark and light, the live look (Fumé; dark surface #0d0d0d, ink #dedede,
accent #339cff, contrast 50; light the Vercel preset). The same, as data, with every value and where
each was seen: \`scripts/shell/timeline-corpus/style.json\`. Sizes and line heights in px; tracking is
letter-spacing: the body's \`-0.011em\` resolves once, at the body's 16 px, and every text inherits it as
-0.176 px whatever its size (a 36 px h1 and code included). *Where* is the enclosing block, the block and
the run, in the geometry's role names. Colours are dark / light.

## The text roles

| Text | Font | Size/line | Weight | Tracking | Dark | Light | Spacing of its block | Also | Where |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
`;
for (const n of named) {
  const e = n.role;
  if (!e) {
    md += `| ${n.name} | not in the corpus | | | | | | | | |\n`;
    continue;
  }
  md += `| ${n.name} | ${cell(fam(e.font.family))} | ${size(e)} | ${e.font.weight} | ${track(e)} | ${e.colour.dark} | ${e.colour.light} | ${space(e.spacing)} | ${cell(extra(e))}${n.variants > 1 ? `${extra(e) ? "; " : ""}${n.variants} variants below` : ""} | \`${cell(e.where)}\` |\n`;
}
md += `
Font families in full, as the stylesheets give them:

${[...new Set(textRoles.map((e) => e.font.family))].map((f) => `- \`${f}\``).join("\n")}

## Boxes

What paints behind text: the bubble, cards, code, chips. Spacing is the box's own.

| Where | Ground (dark / light) | Border (dark / light) | Radius | Padding | Margin | Shadow | Seen in |
| --- | --- | --- | --- | --- | --- | --- | --- |
`;
for (const b of boxRoles) {
  const d = b.paint.dark ?? {},
    l = b.paint.light ?? {};
  const ground = (p) => (p.backgroundImage ? `${p.background} + ${p.backgroundImage.slice(0, 70)}` : p.background);
  md += `| \`${cell(b.where)}\`${b.inline ? " (inline)" : ""}${b.shown === false ? " (not seen at rest)" : ""} | ${cell(ground(d))} / ${cell(ground(l))} | ${cell(d.border)} / ${cell(l.border)} | ${cell(d.radius)}${d.cornerShape ? ` ${d.cornerShape}` : ""} | ${b.spacing.padding} | ${b.spacing.margin} | ${cell((d.shadow ?? "").slice(0, 60))} | ${b.seen.slice(0, 4).join(", ")} |\n`;
}
md += `
## Every text role in the corpus

One line per place and setting: the same role set two ways (a list item in a Bot's answer and in a
chat's) is two lines. *Widths* are those where that setting was seen: a role missing a width is set
otherwise there (a container query).

| Where | Font | Size/line | Weight | Tracking | Dark | Light | Also | Widths | Seen in | Example |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
`;
for (const e of textRoles)
  md += `| \`${cell(e.where)}\` | ${cell(fam(e.font.family))} | ${size(e)} | ${e.font.weight} | ${track(e)} | ${e.colour.dark} | ${e.colour.light} | ${cell(extra(e))} | ${e.widths.join(", ")} | ${e.seen.slice(0, 3).join(", ")}${e.seen.length > 3 ? "…" : ""} | ${cell(e.example)} |\n`;
writeFileSync(join(root, "docs/timeline-style.md"), md);
console.log(`docs/timeline-style.md and scripts/shell/timeline-corpus/style.json: ${textRoles.length} text settings, ${boxRoles.length} boxes, ${named.filter((n) => n.role).length} of ${named.length} named roles found`);
