/** One shell window's combined shell/helper log. Input records can arrive out of order. */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// The fd is shared. A complete object can begin or end inside an unrelated log line.
function firstObject(fragment) {
  let depth = 0, quoted = false, escaped = false;
  for (let i = 0; i < fragment.length; i++) {
    const c = fragment[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return fragment.slice(0, i + 1);
  }
}

function readable(row) {
  if (row?.v !== 1) return false;
  const timed = Number.isFinite(row.at_ms);
  switch (row.event) {
    case "motion": return timed && Number.isSafeInteger(row.seq) && ["open","cross","close"].includes(row.motion);
    case "motion-end": return Number.isSafeInteger(row.seq) && Array.isArray(row.paints) &&
      row.paints.every(p => Array.isArray(p) && Number.isFinite(p[0]) && (p[1] === null || Number.isFinite(p[1])));
    case "choice": return timed && Number.isSafeInteger(row.seq) && typeof row.from === "string" && typeof row.to === "string" &&
      typeof (row.preview_ready ?? row.ready)?.page === "boolean";
    case "input": return timed && Number.isFinite(row.wall_ms) && typeof row.field === "string" &&
      typeof row.front === "string" && typeof row.shown === "boolean";
    case "wheel": return timed && ["aim","synthetic","shell","gesture","step"].includes(row.stage) && !!row.data;
    case "attempt": case "drop": return timed;
    default: return false;
  }
}

export function readP3(log) {
  const rows = [], broken = [];
  // Existing callers iterate the valid rows. Diagnostics carry only positions and known event names.
  Object.defineProperty(rows, "broken", { value: broken });
  const lines = log.split("\n");
  for (const [line, text] of lines.entries()) {
    const pieces = text.split("p3.measure {");
    for (let i = 1; i < pieces.length; i++) {
      const fragment = "{" + pieces[i];
      const object = firstObject(fragment);
      if (object) {
        try {
          const row = JSON.parse(object);
          if (readable(row)) { rows.push(row); continue; }
        } catch { /* count only this record */ }
      }
      const event = /"event"\s*:\s*"(choice|motion-end|motion|attempt|input|drop|wheel)"/.exec(fragment)?.[1] ?? "unknown";
      const seq = /"seq"\s*:\s*(\d+)\s*[,}]/.exec(fragment)?.[1];
      const motion = /"motion"\s*:\s*"(open|cross|close)"/.exec(fragment)?.[1];
      broken.push({ index: rows.length, line: line + 1, event, ...(seq && {seq:Number(seq)}), ...(motion && {motion}) });
    }
  }
  return rows;
}

function distribution(values) {
  if (!values.length) return null;
  const samples = [...values].sort((a, b) => a - b);
  const rank = fraction => samples[Math.ceil(fraction * samples.length) - 1];
  return { p50: rank(0.50), p95: rank(0.95), max: samples.at(-1) };
}

function flight(start, end) {
  const paints = end?.paints ?? [];
  const gaps = [], periods = [], ratios = [];
  for (let i = 1; i < paints.length; i++) {
    const [time, period] = paints[i];
    const gap = time - paints[i - 1][0];
    gaps.push(gap);
    if (period > 0) {
      periods.push(period);
      ratios.push(gap / period);
    }
  }
  return { ...start, status: end?.status ?? "unfinished", frames: paints.length,
    first_move_us: end?.first_move_us ?? null, gap_us: distribution(gaps), period_us: distribution(periods),
    gap_over_period: distribution(ratios), missing_period: gaps.length - periods.length };
}

function route(row) {
  const here = id => !id.includes("/");
  if (here(row.to)) return here(row.from) ? "local-local" : "computer-local";
  if (!here(row.from)) return "computer-computer";
  return (row.preview_ready ?? row.ready).page ? "local-computer-warm" : "local-computer-cold";
}

/** cutoffMs is an optional explicit end of the observation, on the choosing window's clock. */
export function summarizeP3(rows, cutoffMs = Infinity) {
  const ends = new Map(rows.filter(r => r.event === "motion-end").map(r => [r.seq, r]));
  const motions = rows.filter(r => r.event === "motion").map(r => flight(r, ends.get(r.seq)));
  const broken = rows.broken ?? [];
  for (const failure of broken) {
    if (failure.event === "motion-end") {
      const incomplete = motions.find(m => m.seq === failure.seq && m.status === "unfinished");
      if (incomplete) incomplete.status = "unobserved";
    }
  }
  // A lost choice or browse still ends the preceding observation. Within each uninterrupted
  // stretch use event timestamps, as the local renderer's IPC can arrive after shell events.
  const choices = [];
  let start = 0;
  for (const failure of broken) {
    if (!(failure.event === "choice" || (failure.event === "motion" && failure.motion !== "close") || failure.event === "unknown")) continue;
    choices.push(...firstInputs(rows.slice(start, failure.index), cutoffMs, true));
    start = failure.index;
  }
  choices.push(...firstInputs(rows.slice(start), cutoffMs, false));
  return { motions, choices, spezzate:broken.length, non_viste:broken.map(({index, ...loss}) => loss) };
}

function firstInputs(rows, cutoffMs, interrupted) {
  const timed = rows.filter(r => Number.isFinite(r.at_ms) && r.at_ms <= cutoffMs)
    .sort((a, b) => a.at_ms - b.at_ms);
  const choices = [];
  for (let i = 0; i < timed.length; i++) {
    const choice = timed[i];
    if (choice.event !== "choice") continue;
    const next = timed.slice(i + 1).find(r => r.event === "choice" || (r.event === "motion" && r.motion !== "close"));
    const events = timed.slice(i + 1, next ? timed.indexOf(next) : undefined);
    const inputs = events.filter(r => r.event === "input");
    const wrong = inputs.filter(r => r.field !== choice.to || r.front !== choice.to || !r.shown);
    const entered = inputs.find(r => r.field === choice.to && r.front === choice.to && r.shown);
    const clockError = inputs.some(r => Math.abs(r.wall_ms - r.at_ms) > 2);
    const status = wrong.length ? "wrong-field" : clockError ? "clock" : entered ? "entered" : (next || interrupted) ? "superseded" : "no-input";
    choices.push({ ...choice, route:route(choice), status,
      first_input_ms: entered && !clockError ? entered.at_ms - choice.at_ms : null,
      attempts:events.filter(r => r.event === "attempt").length, drops:events.filter(r => r.event === "drop").length,
      inputs:inputs.length, wrong });
  }
  return choices;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error("Usage: p3-measures.mjs <combined window log>");
  console.log(JSON.stringify(summarizeP3(readP3(readFileSync(process.argv[2], "utf8"))), null, 2));
}
