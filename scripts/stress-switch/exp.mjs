// One action traced in a held stress window: what it cost on every thread.
// node scripts/stress-switch/exp.mjs '<js>' [ms after it]
import { readFile } from "node:fs/promises";
const { port } = JSON.parse(await readFile(".test-data/stress-switch/hold.json", "utf8"));
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
let ws, id = 0;
const waiting = new Map(),
  events = [];
let done;
const finished = new Promise((r) => (done = r));
const cdp = (method, params = {}) =>
  new Promise((r) => {
    const n = ++id;
    waiting.set(n, r);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
for (const t of list.filter((t) => t.type === "page" && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url))) {
  ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)(m);
      waiting.delete(m.id);
    } else if (m.method === "Tracing.dataCollected") events.push(...m.params.value);
    else if (m.method === "Tracing.tracingComplete") done();
  };
  if ((await cdp("Runtime.evaluate", { expression: "!!window.__moveset", returnByValue: true })).result?.result?.value) break;
  ws.close();
}
await cdp("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "cc", "viz", "gpu", "toplevel"] } });
await new Promise((r) => setTimeout(r, 100));
const value = await cdp("Runtime.evaluate", { expression: process.argv[2], awaitPromise: true, returnByValue: true });
if (value.result?.exceptionDetails) console.log("threw:", value.result.exceptionDetails.exception?.description);
else if (value.result?.result?.value !== undefined) console.log("value:", JSON.stringify(value.result.result.value));
await new Promise((r) => setTimeout(r, Number(process.argv[3] ?? 1000)));
await cdp("Tracing.end");
await finished;
const threads = new Map(),
  processes = new Map();
for (const e of events) {
  if (e.ph !== "M") continue;
  if (e.name === "thread_name") threads.set(`${e.pid}:${e.tid}`, e.args.name);
  if (e.name === "process_name") processes.set(e.pid, e.args.name);
}
const label = (key) => `${processes.get(Number(key.split(":")[0])) ?? "?"}/${threads.get(key) ?? key}`;
const by = new Map();
let rasterTasks = 0,
  layers = 0;
for (const e of events) {
  if (e.ph !== "X" || !e.dur) continue;
  if (e.name === "RasterTask") rasterTasks++;
  const key = `${e.pid}:${e.tid}`;
  let m = by.get(key);
  if (!m) by.set(key, (m = new Map()));
  if (/^(ThreadControllerImpl::RunTask|RunTask|ThreadPool_RunTask|Scheduler::RunTask|GPUTask)$/.test(e.name)) continue;
  m.set(e.name, (m.get(e.name) ?? 0) + e.dur / 1000);
}
console.log("raster tasks:", rasterTasks);
const rows = [...by].map(([key, m]) => [key, [...m.values()].reduce((a, b) => a + b, 0), m]).sort((a, b) => b[1] - a[1]).slice(0, 5);
for (const [key, total, m] of rows)
  console.log(`${total.toFixed(0).padStart(6)} ms ${label(key)}: ${[...m].sort((a, b) => b[1] - a[1]).slice(0, 7).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(", ")}`);
process.exit(0);
