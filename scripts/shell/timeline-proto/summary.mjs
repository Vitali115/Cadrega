// The judge's verdict (scripts/shell/timeline-compare.mjs) read for what the native text
// prototype draws: a person's message and the answers' Markdown. Blocks the prototype does
// not draw (the work log, the rows' actions and times, Bots' rows, the list's foot) are
// counted apart, not as differences.
//
//   node scripts/shell/timeline-proto/summary.mjs [verdict=.test-data/timeline-proto/judge/verdict.json] [web=.test-data/timeline-reference/web]
import { readFileSync } from "node:fs";
import { join } from "node:path";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const verdict = JSON.parse(readFileSync(option("verdict", ".test-data/timeline-proto/judge/verdict.json"), "utf8"));
const webDir = option("web", ".test-data/timeline-reference/web");
/** What the prototype draws. */
const drawn = (role) => /^(md\.|user-text$|user-message$)/.test(role ?? "");

const total = { renders: 0, text: 0, lines: 0, issues: {}, styles: new Map(), pixels: [], breaks: [], bounds: [], baselines: [], missing: [] };
const rows = [];
for (const render of verdict.renders) {
  const [chat] = render.name.split(".");
  if (chat === "corpus-bot") continue;
  total.renders++;
  const web = JSON.parse(readFileSync(join(webDir, `${render.name}.json`), "utf8"));
  const blocks = web.rows.flatMap((r) => r.blocks).filter((b) => drawn(b.role));
  const withText = blocks.filter((b) => b.lines?.length);
  total.text += withText.length;
  total.lines += withText.reduce((n, b) => n + b.lines.length, 0);
  const counts = {};
  for (const issue of render.issues) {
    if (!drawn(issue.role?.replace(/^row\./, "")) && !issue.role?.startsWith("md.")) continue;
    counts[issue.kind] = (counts[issue.kind] ?? 0) + 1;
    total.issues[issue.kind] = (total.issues[issue.kind] ?? 0) + 1;
    if (issue.kind === "style") {
      const k = `${issue.role} ${issue.detail.split(" of ")[0]}: web ${issue.web}, native ${issue.native}`;
      total.styles.set(k, (total.styles.get(k) ?? 0) + 1);
    }
    if (issue.kind === "pixels") total.pixels.push({ render: render.name, key: issue.key, detail: issue.detail });
    if (issue.kind === "line-break") total.breaks.push({ render: render.name, key: issue.key, detail: issue.detail, web: issue.web, native: issue.native });
    if (issue.kind === "bounds") total.bounds.push({ render: render.name, key: issue.key, detail: issue.detail });
    if (issue.kind === "baseline") total.baselines.push({ render: render.name, key: issue.key, detail: issue.detail });
    if (issue.kind === "missing" || issue.kind === "extra") total.missing.push({ render: render.name, kind: issue.kind, key: issue.key, role: issue.role, text: issue.web || issue.native });
  }
  rows.push({ name: render.name, blocks: withText.length, ...counts });
}
const kinds = ["missing", "extra", "line-break", "bounds", "baseline", "style", "pixels"];
console.log(`| Render | text blocks | ${kinds.join(" | ")} |`);
console.log(`| --- | ---: | ${kinds.map(() => "---:").join(" | ")} |`);
for (const r of rows) console.log(`| ${r.name} | ${r.blocks} | ${kinds.map((k) => r[k] ?? "").join(" | ")} |`);
console.log(`\n${total.renders} renders, ${total.text} text blocks, ${total.lines} lines on the web.`);
console.log("issues on what the prototype draws:", JSON.stringify(total.issues));
const verbose = process.argv.includes("--verbose");
if (verbose) {
  console.log("\nline breaks:");
  for (const b of total.breaks) console.log(`  ${b.render} ${b.key}: ${b.detail} ${b.web} / ${b.native}`);
  console.log("\nbounds:");
  for (const b of total.bounds.slice(0, 60)) console.log(`  ${b.render} ${b.key}: ${b.detail}`);
  console.log("\nbaselines:");
  for (const b of total.baselines.slice(0, 40)) console.log(`  ${b.render} ${b.key}: ${b.detail}`);
  console.log("\nmissing or extra:");
  for (const b of total.missing) console.log(`  ${b.render} ${b.kind} ${b.key} ${b.role} ${String(b.text).slice(0, 50)}`);
  console.log("\npixels:");
  for (const b of total.pixels.slice(0, 80)) console.log(`  ${b.render} ${b.key}: ${b.detail}`);
}
console.log("\nstyles:");
for (const [k, n] of [...total.styles].sort((a, b) => b[1] - a[1]).slice(0, verbose ? 200 : 25)) console.log(`  ${n} × ${k}`);
