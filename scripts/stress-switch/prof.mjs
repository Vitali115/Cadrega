// A CPU profile of a held stress window, by self and by inclusive time:
// node scripts/stress-switch/prof.mjs <ms> [setup expression]
import { readFile } from "node:fs/promises";
const { port } = JSON.parse(await readFile(".test-data/stress-switch/hold.json", "utf8"));
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
let ws, id = 0;
const waiting = new Map();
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
      waiting.get(m.id)(m.result);
      waiting.delete(m.id);
    }
  };
  if ((await cdp("Runtime.evaluate", { expression: "!!window.__moveset", returnByValue: true })).result?.value) break;
  ws.close();
}
const ms = Number(process.argv[2] ?? 3000);
await cdp("Profiler.enable");
await cdp("Profiler.setSamplingInterval", { interval: 500 });
await cdp("Profiler.start");
if (process.argv[3]) await cdp("Runtime.evaluate", { expression: process.argv[3], awaitPromise: true });
await new Promise((r) => setTimeout(r, ms));
const { profile } = await cdp("Profiler.stop");
const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
const parent = new Map();
for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const self = new Map(),
  incl = new Map();
const nameOf = (n) => `${n.callFrame.functionName || "(anon)"}`;
profile.samples.forEach((sid, i) => {
  const dt = (profile.timeDeltas[i] ?? 0) / 1000;
  const n = nodes.get(sid);
  self.set(nameOf(n), (self.get(nameOf(n)) ?? 0) + dt);
  const seen = new Set();
  for (let at = sid; at; at = parent.get(at)) {
    const k = nameOf(nodes.get(at));
    if (seen.has(k)) continue;
    seen.add(k);
    incl.set(k, (incl.get(k) ?? 0) + dt);
  }
});
const top = (m, n, filter = () => true) => [...m].filter(([k]) => filter(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${v.toFixed(0).padStart(6)}ms ${k}`).join("\n");
console.log("SELF\n" + top(self, 22));
console.log("\nINCLUSIVE: components and entry points\n" + top(incl, 45, (k) => /^[A-Z]/.test(k) || /sync|commit|notify|push|drain|set$|Timer|listener|receive/.test(k)));
process.exit(0);
