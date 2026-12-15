#!/usr/bin/env node
// The native list's verdict, for what it draws (docs/shell.md, "The timeline: the native list").
//
//   node scripts/shell/timeline-list/summary.mjs [web=.test-data/timeline-reference/web]
//     [native=.test-data/timeline-list/native] [--verbose]
//
// The judge (timeline-compare.mjs) holds every block of every render, the work log's too,
// which this stage draws as stand-ins. This reads the same geometry and says, per chat and
// overall: rows in their place (the list's own rhythm: their top and height within 1 px of
// the web's), and the blocks the native list draws itself (a person's message and its
// actions, an answer's Markdown, a turn's actions, the live row) found with the same text,
// within 1 px, with the same lines; and which rows hold a stand-in.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.includes("=")).map((a) => a.split(/=(.*)/s)));
const verbose = process.argv.includes("--verbose");
const webDir = args.web ?? ".test-data/timeline-reference/web";
const nativeDir = args.native ?? ".test-data/timeline-list/native";

/** The roles of what the native list draws itself. */
const ownRoles = (role) =>
  role.startsWith("md.") ||
  ["user-message", "user-text", "span", "small", "attachment-preview", "img", "attachment-file", "chat-mention-title", "jump-latest", "timeline-fade"].includes(role);
// `--all`: every block, the work log's too (everything but the rows themselves).
const all = process.argv.includes("--all");
const own = (role) => (all ? role !== "row" : ownRoles(role));
const norm = (t) => (t ?? "").replace(/\s+/g, " ").trim();

function renders(dir) {
  const out = new Map();
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json") || f === "manifest.json" || f === "verdict.json") continue;
    const g = JSON.parse(readFileSync(join(dir, f), "utf8"));
    if (g.schema === "cadrega.timeline-geometry/1") out.set(`${g.chat}.${g.view}.${g.theme}.${g.width}`, g);
  }
  return out;
}

const web = renders(webDir),
  native = existsSync(nativeDir) ? renders(nativeDir) : new Map();
const close = (a, b) => Math.abs(a - b) <= 1;
const byChat = new Map();
const total = { renders: 0, rows: 0, rowsPlaced: 0, rowsClean: 0, rowsCleanPlaced: 0, blocks: 0, found: 0, placed: 0, lines: 0, sameLines: 0, ownRow: 0, ownRowPlaced: 0, worst: [] };
for (const [name, w] of web) {
  const n = native.get(name);
  if (!n) continue;
  total.renders++;
  const chat = byChat.get(w.chat) ?? { renders: 0, rows: 0, rowsPlaced: 0, blocks: 0, found: 0, placed: 0, lines: 0, sameLines: 0, standIns: 0 };
  byChat.set(w.chat, chat);
  chat.renders++;
  const nrows = new Map(n.rows.map((r) => [r.key, r]));
  // A row is clean when nothing above it (and in it) is a stand-in: its place is the list's own.
  let clean = true;
  for (const wr of w.rows) {
    if (wr.index < 0) continue;
    const nr = nrows.get(wr.key);
    const standIn = nr?.blocks.some((b) => b.role === "native-placeholder" || b.role === "attachment");
    if (standIn) chat.standIns++;
    clean &&= !standIn && !!nr;
    total.rows++;
    chat.rows++;
    const placed = !!nr && close(nr.bounds.y, wr.bounds.y) && close(nr.bounds.h, wr.bounds.h);
    if (placed) total.rowsPlaced++, chat.rowsPlaced++;
    if (clean) {
      total.rowsClean++;
      if (placed) total.rowsCleanPlaced++;
    }
    if (!nr) continue;
    // Blocks drawn natively, paired in order by role and text.
    const used = new Set();
    for (const wb of wr.blocks.filter((b) => own(b.role))) {
      total.blocks++;
      chat.blocks++;
      const i = nr.blocks.findIndex((nb, k) => !used.has(k) && nb.role === wb.role && norm(nb.text) === norm(wb.text));
      if (i < 0) {
        if (verbose) console.log(`${name} ${wr.key} missing ${wb.role} «${norm(wb.text).slice(0, 60)}»`);
        continue;
      }
      used.add(i);
      total.found++;
      chat.found++;
      const nb = nr.blocks[i];
      // Where it is in its row: a row above that is not in place moves every block in it.
      const dy = nb.bounds.y - nr.bounds.y - (wb.bounds.y - wr.bounds.y);
      const d = Math.max(Math.abs(nb.bounds.x - wb.bounds.x), Math.abs(dy), Math.abs(nb.bounds.w - wb.bounds.w), Math.abs(nb.bounds.h - wb.bounds.h));
      if (d <= 1) total.placed++, chat.placed++;
      // In a row with no stand-in, everything in it is the list's own.
      if (!standIn) {
        total.ownRow++;
        if (d <= 1) total.ownRowPlaced++;
      }
      if (d > 1 && !standIn) {
        total.worst.push([d, `${name} ${wb.key} ${wb.role} «${norm(wb.text).slice(0, 40)}»`]);
        if (verbose) console.log(`${name} ${wb.key} ${wb.role} off by ${d.toFixed(2)}`);
      }
      if (wb.lines?.length) {
        total.lines++;
        chat.lines++;
        if (wb.lines.length === nb.lines?.length) total.sameLines++, chat.sameLines++;
      }
    }
  }
}
const pc = (a, b) => (b ? `${((100 * a) / b).toFixed(1)} %` : "–");
console.log(`| Chat | Renders | Rows in place | Own blocks found | Within 1 px | Same lines | Rows with a stand-in |`);
console.log(`| --- | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const [name, c] of [...byChat].sort()) console.log(`| ${name} | ${c.renders} | ${c.rowsPlaced} / ${c.rows} | ${c.found} / ${c.blocks} | ${pc(c.placed, c.found)} | ${pc(c.sameLines, c.lines)} | ${c.standIns} |`);
console.log(`\n${total.renders} renders. Rows in place: ${total.rowsPlaced} of ${total.rows} (${pc(total.rowsPlaced, total.rows)}); of the ${total.rowsClean} rows with no stand-in above them or in them, ${total.rowsCleanPlaced} (${pc(total.rowsCleanPlaced, total.rowsClean)}).`);
console.log(`Blocks drawn natively: ${total.found} of ${total.blocks} found by role and text (${pc(total.found, total.blocks)}), ${total.placed} of them within 1 px in their row (${pc(total.placed, total.found)}); in rows with no stand-in, ${total.ownRowPlaced} of ${total.ownRow} (${pc(total.ownRowPlaced, total.ownRow)}). ${total.sameLines} of ${total.lines} text blocks with the same lines (${pc(total.sameLines, total.lines)}).`);
total.worst.sort((a, b) => b[0] - a[0]);
if (total.worst.length) console.log(`Furthest, in rows with no stand-in: ${total.worst.slice(0, 5).map(([d, s]) => `${s} ${d.toFixed(2)} px`).join("; ")}`);
