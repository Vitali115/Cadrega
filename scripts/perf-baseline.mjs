import { requireElectronEntry } from "./electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// Renderer frame-time baseline: replays a journaled turn through the diagnostic
// provider in an isolated Electron instance and samples the timeline over CDP.
// Usage: node scripts/perf-baseline.mjs <name> <replay.json> <speed> <out.json> [--scroll]
// Needs a built dist/ and a visible, unoccluded window on a 120 Hz display.
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpus, totalmem } from "node:os";

const [name, replay, speedArg, out, ...flags] = process.argv.slice(2);
if (!name || !replay || !speedArg || !out) throw new Error("usage: perf-baseline.mjs <name> <replay.json> <speed> <out.json> [--scroll]");
const speed = Number(speedArg);
const scroll = flags.includes("--scroll");
const port = 9200 + Math.floor(Math.random() * 500);
const root = process.env.PERF_ROOT ?? join(tmpdir(), "cadrega-perf");
const dataDir = join(root, `data-${name}-${Date.now()}`);
const workspace = join(root, "workspace");
await mkdir(dataDir, { recursive: true });
await mkdir(workspace, { recursive: true });
const electron = spawn(resolve("node_modules/.bin/electron"), [".", `--remote-debugging-port=${port}`], {
  env: { ...process.env, CADREGA_DATA_DIR: dataDir, CADREGA_WORKSPACE: workspace, CADREGA_DEMO: "1", CADREGA_REPLAY: resolve(replay) },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
electron.stdout.on("data", (c) => (log = (log + c).slice(-8000)));
electron.stderr.on("data", (c) => (log = (log + c).slice(-8000)));
const stop = async () => {
  electron.kill("SIGTERM");
  await Promise.race([new Promise((r) => electron.once("exit", r)), delay(4000)]);
  if (electron.exitCode === null) electron.kill("SIGKILL");
};
try {
  // The renderer page, not the chat overlay.
  let target;
  for (let i = 0; i < 120 && !target; i++) {
    await delay(500);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      target = list.find((t) => t.type === "page" && /^http:\/\/127\.0\.0\.1:\d+\/(#.*)?$/.test(t.url));
    } catch {}
  }
  if (!target) throw new Error(`renderer page not found: ${log.slice(-1000)}`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const waiting = new Map();
  const sse = { messages: 0, bytes: 0 };
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.id && waiting.has(m.id)) {
      const { resolve: ok, reject } = waiting.get(m.id);
      waiting.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : ok(m.result);
    } else if (m.method === "Network.eventSourceMessageReceived") {
      sse.messages++;
      sse.bytes += Buffer.byteLength(m.params.data ?? "");
    }
  };
  const cdp = (method, params = {}) => new Promise((ok, reject) => {
    const n = ++id;
    waiting.set(n, { resolve: ok, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async (expression, awaitPromise = true) => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
    return r.result.value;
  };
  await cdp("Runtime.enable");
  await cdp("Performance.enable");
  await cdp("Network.enable");
  for (let i = 0; i < 60; i++) {
    if (await evaluate(`!!document.querySelector('.sb-row') && !!sessionStorage.getItem('cadrega-local-session')`)) break;
    await delay(500);
  }
  const rpcExpression = (command) => `(async () => { const r = await fetch('/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem('cadrega-local-session') }, body: ${JSON.stringify(JSON.stringify(command))} }); const d = await r.json(); if (d.error) throw new Error(d.error); return d.result; })()`;
  const conversation = await evaluate(rpcExpression({ method: "conversation.create", cwd: workspace, provider: "demo" }));
  await delay(600);
  await evaluate(`(() => { const b = document.querySelector('.sb-thread'); if (!b) throw new Error('no sidebar row'); b.click(); return true; })()`, false);
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`!!document.querySelector('.chat-scroll')`)) break;
    await delay(250);
  }
  await delay(1500);
  await evaluate(`(() => {
    const p = window.__perf = { frames: [], long: [], mutations: 0, wheelToFrame: [], t0: performance.now() };
    let last = performance.now();
    const tick = (t) => { p.frames.push(t - last); last = t; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    new PerformanceObserver((l) => { for (const e of l.getEntries()) p.long.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true });
    new MutationObserver((m) => { p.mutations += m.length; }).observe(document.querySelector('.chat-scroll'), { subtree: true, childList: true, characterData: true, attributes: true });
    window.addEventListener('wheel', () => { const t = performance.now(); requestAnimationFrame(() => p.wheelToFrame.push(performance.now() - t)); }, { capture: true, passive: true });
    return true;
  })()`, false);
  const before = Object.fromEntries((await cdp("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  const started = Date.now();
  await evaluate(rpcExpression({ method: "run.start", conversationId: conversation.id, text: `replay ${speed}` }));
  const box = await evaluate(`(() => { const r = document.querySelector('.chat-scroll').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`, false);
  let scrolled = null;
  const running = async () => {
    const b = await evaluate(rpcExpression({ method: "bootstrap" }));
    return !!b.conversations.find((c) => c.id === conversation.id)?.runId;
  };
  let scrollAt = null;
  for (let i = 0; i < 1200; i++) {
    await delay(1000);
    if (!(await running())) break;
    if (scroll && scrollAt === null && Date.now() - started > 20_000) {
      scrollAt = Date.now() - started;
      // Read earlier work while the turn streams, then come back to the tail.
      for (let k = 0; k < 12; k++) {
        await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: -700 });
        await delay(120);
      }
      await delay(3000);
      for (let k = 0; k < 20; k++) {
        await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: 900 });
        await delay(100);
      }
      await evaluate(`(() => { document.querySelector('.jump-latest')?.click(); return true; })()`, false);
      scrolled = { at: scrollAt, up: 12, down: 20 };
    }
  }
  const elapsed = Date.now() - started;
  await delay(1500);
  const perf = await evaluate(`window.__perf`, false);
  const after = Object.fromEntries((await cdp("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  const heap = await evaluate(`performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize } : null`, false);
  const domNodes = await evaluate(`document.querySelectorAll('*').length`, false);
  const items = await evaluate(rpcExpression({ method: "timeline.page", conversationId: conversation.id, limit: 100 }));
  const frames = perf.frames.slice(1);
  const sorted = [...frames].sort((a, b) => a - b);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? null;
  const nominal = q(0.5);
  const wheel = [...perf.wheelToFrame].sort((a, b) => a - b);
  const wq = (p) => wheel[Math.min(wheel.length - 1, Math.floor(p * wheel.length))] ?? null;
  const delta = (key) => (after[key] ?? 0) - (before[key] ?? 0);
  const result = {
    name, replay: resolve(replay), speed, scroll: scrolled, date: new Date().toISOString(),
    hardware: { cpu: cpus()[0]?.model, cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30) },
    elapsedMs: elapsed,
    frames: {
      count: frames.length, medianMs: nominal, p95Ms: q(0.95), p99Ms: q(0.99), maxMs: sorted.at(-1),
      estimatedHz: nominal ? Math.round(1000 / nominal) : null,
      over12ms: frames.filter((f) => f > 12).length, over17ms: frames.filter((f) => f > 16.7).length, over34ms: frames.filter((f) => f > 33.4).length,
      droppedVsNominal: frames.filter((f) => f > nominal * 1.5).length,
    },
    longTasks: { count: perf.long.length, totalMs: perf.long.reduce((n, [, d]) => n + d, 0), maxMs: Math.max(0, ...perf.long.map(([, d]) => d)) },
    wheelToFrameMs: { samples: wheel.length, p50: wq(0.5), p95: wq(0.95), max: wheel.at(-1) ?? null },
    mutations: perf.mutations,
    sse,
    chromium: { layouts: delta("LayoutCount"), recalcStyles: delta("RecalcStyleCount"), scriptMs: Math.round(delta("ScriptDuration") * 1000), layoutMs: Math.round(delta("LayoutDuration") * 1000), styleMs: Math.round(delta("RecalcStyleDuration") * 1000), taskMs: Math.round(delta("TaskDuration") * 1000), jsHeapUsedMB: Math.round((after.JSHeapUsedSize ?? 0) / 2 ** 20), domNodes },
    heap,
    timeline: { itemsLoaded: items.items.length, before: items.before },
  };
  await writeFile(out, JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
  ws.close();
} finally {
  await stop();
}
