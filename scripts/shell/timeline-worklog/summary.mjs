// The judge's verdict (scripts/shell/timeline-compare.mjs) read per kind of row, for what the
// native work log draws (docs/shell.md, "The timeline: the work log, native"): each block of
// the web's renders is given the kind of row it belongs to, from its role and its ancestors,
// and every difference the judge found is counted under it. What the work log does not draw
// (a person's message's actions under the pointer, the list's fade and jump button) is
// counted apart.
//
//   node scripts/shell/timeline-worklog/summary.mjs [verdict=.test-data/timeline-worklog/judge/verdict.json] [web=.test-data/timeline-reference/web] [--verbose] [kind=<kind>]
import { readFileSync } from "node:fs";
import { join } from "node:path";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const verdict = JSON.parse(readFileSync(option("verdict", ".test-data/timeline-worklog/judge/verdict.json"), "utf8"));
const webDir = option("web", ".test-data/timeline-reference/web");
const only = option("kind", "");
const verbose = process.argv.includes("--verbose");

/** The kind of row a block of the web's geometry belongs to. */
function kindOf(block, byKey, row) {
  const chain = [];
  for (let b = block; b; b = byKey.get(b.parent)) chain.push(b.role);
  const has = (r) => chain.some((c) => c === r || c.startsWith(r));
  const role = block.role;
  if (row.type === "outside") return /timeline-fade|jump-latest/.test(chain.join(" ")) ? "(the list's fade and button)" : "group's records";
  if (role === "row") return "row";
  if (row.type === "user") {
    if (has("question-summary")) return "questionnaire";
    if (role === "user-message" || role === "user-text" || has("user-message")) return "person's message (prototype)";
    return "(a person's actions, not drawn)";
  }
  // Round two: the card of a turn's files, what is still at work, a Bot's message, pictures.
  if (has("diff-card")) return "diff card";
  const sameLine = (r) => row.blocks.some((b) => b.role === r && Math.abs(b.bounds.y - block.bounds.y) < 4);
  if (has("work-agents-status") || has("wait-box") || role.startsWith("wait-") || (["span", "flow-footer-sep"].includes(role) && sameLine("wait-label"))) return "agents at work (wait box)";
  const bot = row.blocks.find((b) => b.role === "bot-line-text" && b.bounds.y >= block.bounds.y && b.bounds.y - block.bounds.y < 30);
  if (role === "bot-line-text" || (bot && ["span", "icon"].includes(role))) return "a Bot's message";
  if (has("attachment-preview") || role === "img") return "pictures in cards";
  if (has("plan-card")) return "plan card";
  if (has("flow-checklist")) return "to-do list (live)";
  if (has("flow-card")) return "tool card";
  // A closed <details>: the probe measures its content where it would be, over what
  // follows it; nothing paints it.
  {
    let details = null;
    for (let b = block; b; b = byKey.get(b.parent)) if (b.role === "activity-details") details = b;
    if (details && details.parent === `${block.key.split("/")[0]}/row#0`) {
      const inside = (b) => {
        for (let x = b; x; x = byKey.get(x.parent)) if (x === details) return true;
        return false;
      };
      const overlaps = row.blocks.some((b) => b.role !== "row" && !inside(b) && b.bounds.y > details.bounds.y && b.bounds.y < details.bounds.y + details.bounds.h - 1);
      if (overlaps) return "approval receipt (closed <details>, measured)";
    }
  }
  if (has("activity-details") || role === "summary") return "approval receipt";
  if (has("runtime-notice")) return "notice";
  if (has("question-summary")) return "questionnaire";
  if (role.startsWith("cadrega-run-work-section")) return "run header";
  if (role.startsWith("cadrega-run-progress-glyph") || role.startsWith("flow-footer")) return "live row";
  if (role === "cadrega-timeline-activity-group__items") return "group's records";
  if (role === "flow-thought" || role === "work-reasoning-text") return "thought";
  if (role === "icon.agent-mark") return "agents' line";
  if (role === "turn-actions__time") return "turn actions";
  if (role.startsWith("md.")) return "answer (Markdown)";
  if (role === "work-item-title" && /: (avvio|fine) del lavoro|: lavoro (interrotto|non riuscito)/.test(block.text ?? "")) return "agents' line";
  if (role === "work-verb" || role === "work-detail-word") return block.parent && row.blocks.some((b) => b.role === "work-detail-word" && Math.abs(b.bounds.y - block.bounds.y) < 1) ? "group line" : "record line";
  if (["work-item-title", "work-detail", "span", "work-thinking-placeholder", "work-window-note"].includes(role)) return "record line";
  if (role === "icon") {
    // An icon is its line's: the actions' when the time follows on its line, else the line's.
    const same = row.blocks.filter((b) => b !== block && b.role !== "icon" && b.role !== "row" && Math.abs(b.bounds.y + b.bounds.h / 2 - (block.bounds.y + block.bounds.h / 2)) < 6);
    const near = same[0];
    if (!near) return "icon (alone)";
    return kindOf(near, byKey, row);
  }
  return `other (${role})`;
}

const kinds = new Map();
const add = (kind, field, n = 1) => {
  const k = kinds.get(kind) ?? { blocks: 0, lines: 0, missing: 0, extra: 0, "line-break": 0, bounds: 0, baseline: 0, style: 0, pixels: 0, pixelShares: [], notes: [] };
  k[field] = (k[field] ?? 0) + n;
  kinds.set(kind, k);
  return k;
};
let renders = 0;
for (const render of verdict.renders) {
  renders++;
  const web = JSON.parse(readFileSync(join(webDir, `${render.name}.json`), "utf8"));
  const byKey = new Map(),
    kindByKey = new Map();
  for (const row of web.rows) for (const b of row.blocks) byKey.set(b.key, b);
  for (const row of web.rows)
    for (const b of row.blocks) {
      const kind = kindOf(b, byKey, row);
      kindByKey.set(b.key, kind);
      add(kind, "blocks");
      add(kind, "lines", b.lines?.length ?? 0);
    }
  for (const issue of render.issues) {
    let kind = kindByKey.get(issue.key);
    if (!kind) kind = issue.kind === "missing" && issue.role === "row.outside" ? "(the list's fade and button)" : issue.kind === "extra" ? `extra ${issue.role}` : "?";
    const k = add(kind, issue.kind);
    if (issue.kind === "pixels") {
      const m = /\(([\d.]+) %\)/.exec(issue.detail);
      if (m) k.pixelShares.push(Number(m[1]));
    }
    if (issue.kind !== "pixels") k.notes.push(`${render.name} ${issue.key} ${issue.kind}: ${issue.detail} ${issue.web ?? ""} / ${issue.native ?? ""}`.slice(0, 220));
  }
}
const median = (a) => {
  if (!a.length) return "";
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)].toFixed(2);
};
const cols = ["missing", "extra", "line-break", "bounds", "baseline", "style", "pixels"];
console.log(`${renders} renders.\n`);
console.log(`| Kind of row | Blocks | Lines | ${cols.join(" | ")} | Median % of a differing block |`);
console.log(`| --- | ---: | ---: | ${cols.map(() => "---:").join(" | ")} | ---: |`);
for (const [kind, k] of [...kinds].sort((a, b) => b[1].blocks - a[1].blocks)) console.log(`| ${kind} | ${k.blocks} | ${k.lines} | ${cols.map((c) => k[c] || "").join(" | ")} | ${median(k.pixelShares)} |`);
if (verbose)
  for (const [kind, k] of kinds) {
    if (only && kind !== only) continue;
    if (!k.notes.length) continue;
    console.log(`\n${kind}:`);
    for (const n of k.notes.slice(0, only ? 400 : 40)) console.log(`  ${n}`);
  }
