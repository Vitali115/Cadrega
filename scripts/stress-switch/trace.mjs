// What every thread did during the worst frames of a trace written by run.mjs --trace:
// node scripts/stress-switch/trace.mjs <trace.jsonl.gz> [how many gaps]
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const events = gunzipSync(readFileSync(process.argv[2])).toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const howMany = Number(process.argv[3] ?? 6);
const threads = new Map(),
  processes = new Map();
for (const e of events) {
  if (e.ph !== "M") continue;
  if (e.name === "thread_name") threads.set(`${e.pid}:${e.tid}`, e.args.name);
  if (e.name === "process_name") processes.set(e.pid, e.args.name);
}
const complete = events.filter((e) => e.ph === "X" && e.dur);
const fired = complete.filter((e) => e.name === "FireAnimationFrame");
const byThread = new Map();
for (const e of fired) byThread.set(`${e.pid}:${e.tid}`, (byThread.get(`${e.pid}:${e.tid}`) ?? 0) + 1);
const main = [...byThread].sort((a, b) => b[1] - a[1])[0]?.[0];
const frames = fired.filter((e) => `${e.pid}:${e.tid}` === main).sort((a, b) => a.ts - b.ts);
// Only while the recorder ran: outside it nothing asks for frames.
const marks = events.filter((e) => e.name === "lab:start" || e.name === "lab:stop").sort((a, b) => a.ts - b.ts);
const windows = [];
for (let i = 0; i < marks.length; i++) if (marks[i].name === "lab:start") windows.push([marks[i].ts, marks.slice(i + 1).find((m) => m.name === "lab:stop")?.ts ?? Infinity]);
const recording = (ts) => !windows.length || windows.some(([a, b]) => ts >= a && ts <= b);
const gaps = [];
for (let i = 1; i < frames.length; i++) if (recording(frames[i - 1].ts) && recording(frames[i].ts)) gaps.push({ from: frames[i - 1].ts, to: frames[i].ts, ms: (frames[i].ts - frames[i - 1].ts) / 1000 });
const dts = gaps.map((g) => g.ms).sort((a, b) => a - b);
console.log(`main ${main} ${threads.get(main)}; ${windows.length} windows; rAF frames ${gaps.length}; p50 ${dts[dts.length >> 1]?.toFixed(1)} p95 ${dts[Math.floor(dts.length * 0.95)]?.toFixed(1)} p99 ${dts[Math.floor(dts.length * 0.99)]?.toFixed(1)} max ${dts.at(-1)?.toFixed(1)}`);
const label = (key) => {
  const pid = Number(key.split(":")[0]);
  return `${processes.get(pid) ?? pid}/${threads.get(key) ?? key}`;
};
// Self time inside a window, per thread, by name.
function within(from, to) {
  const perThread = new Map();
  for (const e of complete) {
    const end = e.ts + e.dur;
    if (end <= from || e.ts >= to) continue;
    const key = `${e.pid}:${e.tid}`;
    let list = perThread.get(key);
    if (!list) perThread.set(key, (list = []));
    list.push(e);
  }
  const out = [];
  for (const [key, list] of perThread) {
    list.sort((a, b) => a.ts - b.ts || b.dur - a.dur);
    const self = new Map(),
      stack = [];
    const pop = (until) => {
      while (stack.length && stack.at(-1).end <= until) {
        const top = stack.pop();
        self.set(top.name, (self.get(top.name) ?? 0) + top.self);
      }
    };
    for (const e of list) {
      pop(e.ts);
      const clipped = Math.min(e.ts + e.dur, to) - Math.max(e.ts, from);
      if (stack.length) stack.at(-1).self -= clipped;
      stack.push({ name: e.name, end: e.ts + e.dur, self: clipped });
    }
    pop(Infinity);
    const total = [...self.values()].reduce((s, v) => s + v, 0);
    out.push({ key, total, top: [...self].filter(([, v]) => v > 300).sort((a, b) => b[1] - a[1]).slice(0, 7) });
  }
  return out.sort((a, b) => b.total - a.total);
}
const worst = [...gaps].sort((a, b) => b.ms - a.ms).slice(0, howMany);
for (const g of worst) {
  console.log(`\n── gap ${g.ms.toFixed(1)} ms at ${((g.from - frames[0].ts) / 1000).toFixed(0)} ms`);
  for (const t of within(g.from, g.to).slice(0, 7)) {
    if (t.total < 3000) continue;
    console.log(`  ${(t.total / 1000).toFixed(1).padStart(6)} ms ${label(t.key)}: ${t.top.map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}`).join(", ")}`);
  }
}
// The whole trace, thread by thread.
const span = [frames[0].ts, frames.at(-1).ts];
console.log(`\n── whole trace, ${((span[1] - span[0]) / 1000).toFixed(0)} ms`);
for (const t of within(span[0], span[1]).slice(0, 12)) console.log(`  ${(t.total / 1000).toFixed(0).padStart(6)} ms ${label(t.key)}: ${t.top.map(([k, v]) => `${k} ${(v / 1000).toFixed(0)}`).join(", ")}`);
const states = {};
for (const e of events) {
  if (e.name !== "PipelineReporter") continue;
  const s = e.args?.chrome_frame_reporter?.state;
  if (s) states[s] = (states[s] ?? 0) + 1;
}
console.log("compositor frames:", JSON.stringify(states));
