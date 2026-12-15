// The native timeline's accessible tree against the web's (docs/shell.md, "The timeline:
// accessibility"): for each render both have, what a screen reader meets in order, compared.
//
//   node scripts/shell/timeline-a11y/compare.mjs [web=.test-data/timeline-a11y/web]
//     [native=.test-data/timeline-a11y/native] [out=.test-data/timeline-a11y/compare.json] [--verbose]
//
// Both trees are written in Chromium's words (web-tree.mjs from the page, `cadrega-shell
// --timeline-a11y` from the native document). Each is read as a reader goes through it: a
// sequence of what it announces, with the containers that only group things left out and the
// inline runs of a paragraph, an item, a cell joined into one text (strong, emphasis, code,
// superscripts are styles, not stops):
//
//   heading(level) name · text · link name · button name [expanded, disabled] · list(n) ·
//   listitem · table(rows×cols) · cell name · checkbox(checked) · quote · separator ·
//   image name · group name
//
// The two sequences are aligned (longest common subsequence on role and words) and what
// differs is said: the same role with other words, and what only one side has, by role.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(new URL("../../..", import.meta.url).pathname);
const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const verbose = args.includes("--verbose");
const webDir = resolve(option("web", join(root, ".test-data/timeline-a11y/web")));
const nativeDir = resolve(option("native", join(root, ".test-data/timeline-a11y/native")));
const outFile = resolve(option("out", join(root, ".test-data/timeline-a11y/compare.json")));

const tidy = (s) => (s ?? "").replace(/\s+/g, " ").trim();
/** Roles that are only a style of the text around them. */
const INLINE = new Set(["StaticText", "strong", "emphasis", "deletion", "insertion", "code", "superscript", "subscript", "mark", "time", "LineBreak", "abbr"]);
/** Roles that only hold others. */
const GROUPING = new Set(["generic", "none", "article", "section", "rowgroup", "row", "paragraph", "Pre", "figure", "contentinfo", "region", "Section", "status", "sectionheader"]);

/** What a reader meets, in order. */
function sequence(tree) {
  const out = [];
  let text = [];
  const flush = () => {
    const t = tidy(text.join(""));
    if (t) out.push({ role: "text", name: t });
    text = [];
  };
  const walk = (n, top) => {
    const role = n.role;
    const p = n.props ?? {};
    if (role === "ListMarker" || role === "InlineTextBox") return;
    if (INLINE.has(role)) {
      if (role === "LineBreak") text.push(" ");
      else if (role === "StaticText") text.push(n.name ?? "");
      n.children?.forEach((c) => walk(c, false));
      return;
    }
    if (role === "link") {
      // A link reads its words where it is, and is a stop of its own.
      out.push({ role: "link", name: tidy(n.name) });
      text.push(n.name ?? "");
      return;
    }
    flush();
    switch (role) {
      case "heading":
        out.push({ role: `heading${p.level ?? ""}`, name: tidy(n.name) });
        return;
      case "button":
        out.push({ role: "button", name: tidy(n.name), state: [p.expanded !== undefined ? `expanded=${p.expanded}` : "", p.disabled ? "disabled" : ""].filter(Boolean).join(" ") });
        return;
      case "image":
      case "img":
        out.push({ role: "image", name: tidy(n.name) });
        return;
      case "checkbox":
        out.push({ role: "checkbox", name: `checked=${p.checked}` });
        return;
      case "separator":
        out.push({ role: "separator", name: "" });
        return;
      case "cell":
      case "columnheader":
      case "rowheader":
        out.push({ role: role === "cell" ? "cell" : "header", name: tidy(n.name) });
        return;
      case "list":
        out.push({ role: "list", name: `${(n.children ?? []).filter((c) => c.role === "listitem").length} items` });
        break;
      case "listitem":
        out.push({ role: "listitem", name: "" });
        break;
      case "table": {
        const rows = [];
        const collect = (x) => (x.role === "row" ? rows.push(x) : x.children?.forEach(collect));
        n.children?.forEach(collect);
        out.push({ role: "table", name: `${rows.length}×${Math.max(0, ...rows.map((r) => r.children.length))}` });
        break;
      }
      case "blockquote":
        out.push({ role: "quote", name: "" });
        break;
      case "group":
        if (n.name) out.push({ role: "group", name: tidy(n.name) });
        break;
      default:
        if (!GROUPING.has(role) && !top) out.push({ role, name: tidy(n.name) });
        // A span named for readers (`aria-label`) reads its name.
        else if (role === "generic" && n.name && !top && !(n.children ?? []).length) out.push({ role: "text", name: tidy(n.name) });
    }
    n.children?.forEach((c) => walk(c, false));
    flush();
  };
  walk(tree, true);
  return out;
}

const key = (e) => `${e.role}\u0000${e.name}`;

/** The longest common subsequence of two sequences, by role and words: pairs of indices. */
function align(a, b, same) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = same(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (same(a[i], b[j])) pairs.push([i++, j++]);
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

function compare(web, native) {
  const pairs = align(web, native, (x, y) => key(x) === key(y));
  const matchedWeb = new Set(pairs.map((p) => p[0]));
  const matchedNative = new Set(pairs.map((p) => p[1]));
  // Among what is left between two matches, the same role with other words (or state).
  const renamed = [];
  const webOnly = [];
  const nativeOnly = [];
  const bounds = [[-1, -1], ...pairs, [web.length, native.length]];
  for (let k = 0; k + 1 < bounds.length; k++) {
    const [wa, na] = bounds[k];
    const [wb, nb] = bounds[k + 1];
    const ws = web.slice(wa + 1, wb).map((e, i) => ({ ...e, at: wa + 1 + i }));
    const ns = native.slice(na + 1, nb).map((e, i) => ({ ...e, at: na + 1 + i }));
    const inner = align(ws, ns, (x, y) => x.role === y.role);
    const usedW = new Set(), usedN = new Set();
    for (const [i, j] of inner) {
      usedW.add(i);
      usedN.add(j);
      renamed.push({ role: ws[i].role, web: ws[i].name + (ws[i].state ? ` [${ws[i].state}]` : ""), native: ns[j].name + (ns[j].state ? ` [${ns[j].state}]` : "") });
    }
    ws.forEach((e, i) => !usedW.has(i) && webOnly.push(e));
    ns.forEach((e, i) => !usedN.has(i) && nativeOnly.push(e));
  }
  // The same words with another state (expanded, disabled) count as matched by role and words.
  const stateDiffers = pairs.filter(([i, j]) => (web[i].state ?? "") !== (native[j].state ?? "")).map(([i, j]) => ({ role: web[i].role, name: web[i].name, web: web[i].state, native: native[j].state }));
  return { web: web.length, native: native.length, matched: pairs.length, stateDiffers, renamed, webOnly, nativeOnly, matchedWeb: matchedWeb.size, matchedNative: matchedNative.size };
}

const count = (list) => list.reduce((m, e) => ((m[e.role] = (m[e.role] ?? 0) + 1), m), {});
const names = existsSync(webDir) ? readdirSync(webDir).filter((f) => f.endsWith(".json")) : [];
const results = [];
const totals = { web: 0, native: 0, matched: 0, renamed: {}, webOnly: {}, nativeOnly: {}, stateDiffers: 0 };
for (const file of names.sort()) {
  const nativeFile = join(nativeDir, file);
  if (!existsSync(nativeFile)) continue;
  const web = sequence(JSON.parse(readFileSync(join(webDir, file), "utf8")).tree);
  const native = sequence(JSON.parse(readFileSync(nativeFile, "utf8")).tree);
  const r = compare(web, native);
  const name = file.replace(/\.json$/, "");
  results.push({ name, ...r });
  totals.web += r.web;
  totals.native += r.native;
  totals.matched += r.matched;
  totals.stateDiffers += r.stateDiffers.length;
  for (const [k, v] of Object.entries(count(r.renamed))) totals.renamed[k] = (totals.renamed[k] ?? 0) + v;
  for (const [k, v] of Object.entries(count(r.webOnly))) totals.webOnly[k] = (totals.webOnly[k] ?? 0) + v;
  for (const [k, v] of Object.entries(count(r.nativeOnly))) totals.nativeOnly[k] = (totals.nativeOnly[k] ?? 0) + v;
  console.log(`${name}: ${r.matched} of ${r.web} web stops met natively in the same order (${r.native} native)${r.renamed.length ? `, ${r.renamed.length} with other words` : ""}${r.stateDiffers.length ? `, ${r.stateDiffers.length} in another state` : ""}${r.webOnly.length ? `, ${r.webOnly.length} web only` : ""}${r.nativeOnly.length ? `, ${r.nativeOnly.length} native only` : ""}`);
  if (verbose) {
    for (const e of r.renamed) console.log(`    ~ ${e.role}: web ${JSON.stringify(e.web.slice(0, 90))} · native ${JSON.stringify(e.native.slice(0, 90))}`);
    for (const e of r.stateDiffers) console.log(`    ± ${e.role} ${JSON.stringify(e.name.slice(0, 60))}: web [${e.web}] · native [${e.native}]`);
    for (const e of r.webOnly) console.log(`    - web only   ${e.role} ${JSON.stringify(e.name.slice(0, 90))}${e.state ? ` [${e.state}]` : ""}`);
    for (const e of r.nativeOnly) console.log(`    + native only ${e.role} ${JSON.stringify(e.name.slice(0, 90))}${e.state ? ` [${e.state}]` : ""}`);
  }
}
if (!results.length) {
  console.error(`no render in both ${webDir} and ${nativeDir}`);
  process.exit(1);
}
console.log(`\n${results.length} renders: ${totals.matched} of ${totals.web} web stops met natively in order (${((100 * totals.matched) / totals.web).toFixed(1)} %), ${totals.native} native stops; ${totals.stateDiffers} in another state`);
const line = (m) => Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
console.log(`  same role, other words: ${line(totals.renamed)}`);
console.log(`  web only: ${line(totals.webOnly)}`);
console.log(`  native only: ${line(totals.nativeOnly)}`);
writeFileSync(outFile, JSON.stringify({ schema: "cadrega.timeline-a11y-compare/1", totals, results }, null, 1));
