// The switch under load, in the real app: six active chats with their tabs (real
// native pages on a local server, canvases, terminals, diffs), driven with real
// input over CDP in a window that never takes the pointer or the focus. It measures
// the whole of the moveset, not one gesture:
//
//   warmup       a working day: every tab of every chat seen once
//   rest         nothing moves: what the mounted tabs cost at idle
//   swipe        ⌃⌘← ⌃⌘→ along the chats, one at a time, waiting for each to land
//   burst        the same, without waiting: a person flicking through them
//   fingers      real two-finger swipes, one turned back, one over the last's arrival
//   swipes       one swipe right behind another at every distance: none may be lost
//   overcode     the same, fingers with no ⌘ landing over what scrolls sideways itself
//   panoUpDown   two fingers up and down in the Panoramica, from chat to chat
//   tabs         the strip, tab after tab
//   pano         the Panoramica opened and closed on every chat, at rest
//   panoCold     the same, right after the chat came in
//   panoSwitch   the Panoramica moving between chats from the band's pictures
//   home         a window clicked, flying home: its shape on every frame
//   landing      a chat chosen in the band and the Panoramica closed as it comes in:
//                it lands in the layout of the chat that came, whatever the last one's
//   crossed      moves crossing each other: nothing stays behind, the keyboard lands
//   paced        two-finger swipes at a person's pace, over what reads ahead
//   monkey       everything at once, at random: all must end at rest and at home
//
// Usage: pnpm build && node scripts/stress-switch/run.mjs [--dist dist] [--live]
//   [--only swipe,pano] [--profile swipe] [--trace pano] [--slow-shots]
//   [--visible, on screen but never taking the focus or the pointer] [--size 1] [--label name] [--compare report.json] [--keep]
//   [--throttle 4, the page's main thread that many times slower] [--seed 42 --rounds 10, for monkey]
//   [--swipes 6 --gaps 0,20, rounds of the pairs of swipes, and how far apart] [--plain, fingers with no ⌘]
//   [--land-from full:chat --land-rounds 5, the landings to repeat]
// --live keeps a diagnostic turn streaming in every chat meanwhile.
import { build } from "esbuild";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const has = (name) => args.includes(name);
const dist = resolve(flag("--dist", "dist"));
const live = has("--live"),
  visible = has("--visible"),
  keep = has("--keep"),
  slowShots = has("--slow-shots");
const only = flag("--only", "")?.split(",").filter(Boolean) ?? [];
const profileOf = flag("--profile", "");
const traceOf = flag("--trace", "");
const size = Number(flag("--size", "1"));
const label = flag("--label", live ? "live" : "quiet");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const root = resolve(".test-data/stress-switch");
const run = join(root, `${label}-${stamp}`);
const dataDir = join(run, "data"),
  workspace = join(run, "ws"),
  report = { label, dist, live, size, stamp, scenarios: {}, errors: [], memory: {} };
await mkdir(dataDir, { recursive: true });
await mkdir(workspace, { recursive: true });
await mkdir(join(run, "shots"), { recursive: true });

// ── A page as heavy as a working site: thousands of nodes, images, timers. ──
const site = createServer((req, res) => {
  const n = Number(/\/p\/(\d+)/.exec(req.url ?? "")?.[1] ?? 0);
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Pagina ${n}</title><style>body{margin:0;font:13px -apple-system;display:grid;grid-template-columns:220px 1fr 300px;height:100vh;background:hsl(${n * 47},20%,12%);color:#ddd}aside,main,section{overflow:auto;padding:12px}.r{padding:6px 8px;border-radius:6px;margin-bottom:4px;background:rgba(255,255,255,.05)}.i{width:100%;height:120px;border-radius:8px;background:linear-gradient(120deg,hsl(${n * 47},60%,60%),hsl(${n * 47 + 60},60%,40%))}</style><aside>${Array.from({ length: 80 }, (_, i) => `<div class=r>Canale ${i}</div>`).join("")}</aside><main>${Array.from({ length: 160 }, (_, i) => `<div class=r><b>Persona ${i % 9}</b> <span>messaggio ${i} della pagina ${n}: testo abbastanza lungo da andare a capo una volta o due nella colonna</span>${i % 8 ? "" : "<div class=i></div>"}</div>`).join("")}</main><section>${Array.from({ length: 120 }, (_, i) => `<div class=r>Dettaglio ${i}</div>`).join("")}</section><script>let k=0;setInterval(()=>{document.title="Pagina ${n} · "+(++k%100)},1000);setInterval(()=>{const r=document.querySelectorAll('.r')[k%200];if(r)r.style.outline=k%2?'1px solid #555':''},120);const a=document.querySelector('.i');let f=0;(function draw(){f++;if(a)a.style.transform='translateX('+Math.sin(f/30)*10+'px)';requestAnimationFrame(draw)})()</script>`);
});
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const sitePort = site.address().port;

// ── The fixture. ──
const bundle = join(run, "fixture.mjs");
await build({
  entryPoints: [resolve("scripts/stress-switch/fixture.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  outfile: bundle,
  logLevel: "warning",
  alias: { "@cadrega/contracts": resolve("packages/contracts/src/index.ts"), "@cadrega/i18n": resolve("packages/i18n/src/index.ts") },
  external: ["better-sqlite3"],
});
const { writeFixture } = await import(`${bundle}?${stamp}`);
const t0 = Date.now();
const fixture = writeFixture(dataDir, workspace, (n) => `http://127.0.0.1:${sitePort}/p/${n}`, size);
console.log(`fixture: ${fixture.chats.length} chats in ${Date.now() - t0} ms`);
const tabsTotal = fixture.chats.reduce((sum, c) => sum + c.tabs.length, 0);

// ── The app, in a window nobody sees unless asked. ──
const port = 9700 + Math.floor(Math.random() * 280);
const fingersPort = port + 300;
const wrapper = join(dataDir, "quiet-main.cjs");
await writeFile(
  wrapper,
  `const Module = require("module");
const electron = require("electron");
const OPACITY = ${visible ? 1 : 0};
const windows = [];
class QuietWindow extends electron.BrowserWindow {
  constructor(options = {}) {
    super({ ...options, show: false, width: 1728, height: 1080, webPreferences: { ...(options.webPreferences ?? {}), backgroundThrottling: false } });
    this.setOpacity(OPACITY);
    this.setIgnoreMouseEvents(true);
    windows.push(this);
  }
  show() { this.setOpacity(OPACITY); this.showInactive(); }
  focus() {}
  isVisible() { return true; }
}
// Real scroll events, through AppKit and Chromium, with their phases: the harness asks
// here, as CDP can only hand the page wheel events with none. POST
// { x, y, command, zoom, events: [[phase, momentum, dx, dy, ms to wait after it]...] }; it
// answers when played.
electron.app.whenReady().then(() => {
  let trackpad;
  try { trackpad = require(${JSON.stringify(join(resolve("dist/desktop"), "trackpad.node"))}); } catch { return; }
  // The app's is the largest: the pill and the others are small.
  const main = () => windows.filter((w) => !w.isDestroyed()).sort((a, b) => b.getSize()[0] - a.getSize()[0])[0];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let shown = false;
  require("node:http").createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      try {
        const { x, y, command, events, zoom } = JSON.parse(body);
        const window = main(),
          handle = window.getNativeWindowHandle();
        if (zoom) window.webContents.setZoomFactor(zoom);
        // AppKit hands nothing to a window it does not show: shown, at the opacity it has.
        if (!shown) window.showInactive();
        shown = true;
        for (const [phase, momentum, dx, dy, after] of events) {
          trackpad.inject(handle, phase, momentum, dx, dy, x, y, !!command);
          if (after) await wait(after);
        }
        res.end("ok");
      } catch (error) {
        res.end(String(error?.stack ?? error));
      }
    });
  }).listen(${fingersPort}, "127.0.0.1");
});
const shim = {};
for (const key of Object.keys(electron))
  Object.defineProperty(shim, key, { enumerable: true, get: () => (key === "BrowserWindow" ? QuietWindow : electron[key]) });
const load = Module._load;
Module._load = function (request, ...rest) { return request === "electron" ? shim : load.call(this, request, ...rest); };
${visible ? "" : `electron.app.setActivationPolicy?.("accessory");`}
require(${JSON.stringify(join(dist, "desktop/main.cjs"))});
`,
);
const binary = createRequire(resolve("package.json"))("electron");
const env = {
  HOME: process.env.HOME,
  USER: process.env.USER,
  PATH: process.env.PATH,
  LANG: "it_IT.UTF-8",
  SHELL: "/bin/zsh",
  ZDOTDIR: workspace,
  CADREGA_DATA_DIR: dataDir,
  CADREGA_WORKSPACE: workspace,
  CADREGA_DEMO: "1",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_PROBE_FRAMES: "1",
  ...(process.env.DEVELOPER_DIR ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR } : {}),
};
// Chromium flags to compare: --flag=--disable-gpu-rasterization, as many as wanted.
const flags = args.filter((a) => a.startsWith("--flag=")).map((a) => a.slice("--flag=".length));
const app = spawn(binary, [wrapper, `--remote-debugging-port=${port}`, ...flags], { env, detached: true, stdio: ["ignore", "ignore", "pipe"] });
let appLog = "";
app.stderr.on("data", (c) => (appLog = (appLog + c).slice(-6000)));
const stop = () => {
  try {
    process.kill(-app.pid, "SIGTERM");
  } catch {}
};
process.on("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

// ── CDP. ──
async function session(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const waiting = new Map(),
    listeners = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      m.error ? w.j(new Error(`${w.method}: ${m.error.message}`)) : w.r(m.result);
    } else if (m.method) listeners.get(m.method)?.(m.params);
  };
  const cdp = (method, params = {}) =>
    new Promise((r, j) => {
      const n = ++id;
      waiting.set(n, { r, j, method });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const js = async (expression) => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { cdp, js, on: (method, fn) => listeners.set(method, fn), close: () => ws.close() };
}
async function connect() {
  for (let i = 0; i < 160; i++) {
    await sleep(500);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      for (const t of list.filter((t) => t.type === "page" && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url))) {
        const s = await session(t.webSocketDebuggerUrl);
        if (await s.js("!!document.querySelector('#shell') && !!window.__moveset")) return s;
        s.close();
      }
    } catch {}
  }
  throw new Error("the app did not start: " + appLog);
}
let { cdp, js, on, close } = await connect();
// Which components render, counted as React Developer Tools would: the hook must be
// there before React loads, so the window reloads once. Names need a readable build
// (CADREGA_BUILD_READABLE=1).
await cdp("Page.enable");
await cdp("Page.addScriptToEvaluateOnNewDocument", {
  source: `(()=>{
    const names = new Map();
    const nameOf = (f) => { const t = f.type; if(!t) return null; if(typeof t === 'function') return t.displayName||t.name||'(fn)'; if(typeof t === 'object'){ const inner = t.type||t.render; if(inner) return t.displayName||inner.displayName||inner.name||'(memo)'; } return null };
    const walk = (next, inside) => {
      for (let f = next; f; f = f.sibling) {
        const prev = f.alternate;
        if (!prev) { const n = nameOf(f); if(n) window.__census.mounts[n]=(window.__census.mounts[n]||0)+1; walk(f.child, true); continue; }
        const rendered = (f.flags & 1) === 1 && nameOf(f);
        if (rendered) { window.__census.renders[rendered]=(window.__census.renders[rendered]||0)+1; if(!inside) window.__census.roots[rendered]=(window.__census.roots[rendered]||0)+1; }
        if (prev.child !== f.child) walk(f.child, inside || !!rendered);
      }
    };
    window.__census = { on:false, commits:0, renders:{}, mounts:{}, roots:{} };
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber:true, isDisabled:false, renderers:new Map(), inject(){ return 1 }, checkDCE(){}, onCommitFiberUnmount(){}, onPostCommitFiberRoot(){}, onScheduleFiberRoot(){},
      onCommitFiberRoot(id, root){ const c = window.__census; if(!c.on) return; c.commits++; const cur = root.current; const prev = cur.alternate; if(prev && prev.child !== cur.child) walk(cur.child, false); } };
  })()`,
});
await cdp("Page.reload");
await sleep(600);
close();
({ cdp, js, on, close } = await connect());
on("Runtime.exceptionThrown", (p) => report.errors.push(String(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text).slice(0, 400)));
on("Runtime.consoleAPICalled", (p) => {
  if (p.type === "error") report.errors.push(p.args.map((a) => a.value ?? a.description).join(" ").slice(0, 400));
});
await cdp("Runtime.enable");
await cdp("Page.enable");
await cdp("Performance.enable");
await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
// A page on a machine that has other things to do: its main thread N times slower.
if (flag("--throttle", "")) await cdp("Emulation.setCPUThrottlingRate", { rate: Number(flag("--throttle", "1")) });

const S = JSON.stringify;
const META = 4,
  CTRL = 2;
const key = async (k, code, vk, modifiers) => {
  await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
// As the keyboard does, each key says when it was pressed: a page that is busy reads it
// late, not as a key held longer. Without this, a busy page reads no double, and a tap
// meant to shut the Panoramica may be lost, leaving the next one to shut what it opens.
const meta = async (at = Date.now()) => {
  await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91, modifiers: META, timestamp: at / 1000 });
  await sleep(40);
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91, modifiers: 0, timestamp: (at + 40) / 1000 });
};
/** It is open, or on its way there: the band stays until it has shut. */
const panoramicaOpen = () => js("(()=>{const m=window.__moveset;return !!document.querySelector('.mv-band')&&(m.mounting||m.p.target===1)})()");
const openPanoramica = async () => {
  const at = Date.now();
  await meta(at);
  await sleep(90);
  await meta(at + 130);
  for (let i = 0; i < 40; i++) {
    if (await panoramicaOpen()) return;
    await sleep(25);
  }
  report.errors.push("two taps did not open the Panoramica");
  await js("window.__moveset.setOverview(true,{w:18,z:1})");
};
const shutPanoramica = async () => {
  await meta();
  for (let i = 0; i < 40; i++) {
    if (!(await panoramicaOpen())) return;
    await sleep(25);
  }
  report.errors.push("a tap did not shut the Panoramica");
  await js("window.__moveset.setOverview(false,{w:18,z:1})");
};
const click = async (at) => {
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", buttons: 0, clickCount: 1 });
};
const shot = async (name) => {
  const r = await cdp("Page.captureScreenshot", { format: "jpeg", quality: 70 });
  await writeFile(join(run, "shots", `${name}.jpg`), Buffer.from(r.data, "base64"));
};

// The recorder: one rAF loop, as little as can be while still telling what moved.
await js(`(()=>{
  const lab = window.__lab = { on:false, fr:[], added:0, removed:0, loaf:[], rects:[], track:null };
  const moving = () => { const m = window.__moveset; if(!m) return 0; return (m.x.live||m.p.live||m.lay.live||m.out.live||m.bar.live||m.pop.live||m.leaving||m.entering||m.arriving||(m.p.x>0.001&&m.p.x<0.999))?1:0 };
  let last = 0;
  const tick = (t) => {
    if(!lab.on) return;
    const ws = document.getElementById('workspace');
    const m = window.__moveset;
    // What of a chat can be seen: the real workspace, or the two pictures as they cross.
    const crossing = m&&m.crossing&&m.crossing.playing, picture = (p) => +getComputedStyle(document.documentElement, p).opacity || 0;
    const seen = crossing ? Math.min(1, picture('::view-transition-old(mv-workspace)') + picture('::view-transition-new(mv-workspace)')) : (ws ? +getComputedStyle(ws).opacity : 1);
    // A chat in sight with nothing in its timeline: empty too, whatever its opacity says.
    const agents = document.getElementById('agents'), pictured = m&&m.crossing&&!m.crossing.playing,
      empty = !pictured && agents && !agents.querySelector('[data-index]') && agents.getBoundingClientRect().width > 0 && seen > 0.15 ? 1 : 0;
    const row = [+(t-last).toFixed(2), moving(), +(ws&&ws.style.opacity||1), t-lab.t0|0, (moving()||m?.axis)?1:0, (m&&m.arriving&&!m.entering)?1:0, +seen.toFixed(3), empty];
    lab.fr.push(row);
    if(lab.track){ const el = document.querySelector(lab.track); if(el){ const r = el.getBoundingClientRect(); lab.rects.push([t-lab.t0|0,+r.x.toFixed(1),+r.y.toFixed(1),+r.width.toFixed(1),+r.height.toFixed(1)]) } }
    last = t; requestAnimationFrame(tick);
  };
  new PerformanceObserver((list)=>{ if(!lab.on) return; for(const e of list.getEntries()) lab.loaf.push({ at:e.startTime-lab.t0|0, dur:e.duration|0, block:e.blockingDuration|0, style:e.styleAndLayoutStart?(e.startTime+e.duration-e.styleAndLayoutStart)|0:0, scripts:(e.scripts||[]).slice(0,6).map(s=>({ dur:s.duration|0, fsl:s.forcedStyleAndLayoutDuration|0, fn:s.sourceFunctionName, url:(s.sourceURL||'').split('/').pop(), at:s.sourceCharPosition, inv:(s.invoker||'').slice(0,60), type:s.invokerType })) }) }).observe({ type:'long-animation-frame' });
  const watchBodies = () => { const body = document.querySelector('.tools-body'); if(!body||body===lab.body) return; lab.body=body; lab.mo?.disconnect(); lab.mo=new MutationObserver((list)=>{ for(const r of list){ for(const n of r.addedNodes) if(n.classList?.contains('tool-tab-body')) lab.added++; for(const n of r.removedNodes) if(n.classList?.contains('tool-tab-body')) lab.removed++; } }); lab.mo.observe(body,{childList:true}) };
  lab.start = (track) => { watchBodies(); Object.assign(window.__census, { on:true, commits:0, renders:{}, mounts:{}, roots:{} }); lab.fr=[]; lab.loaf=[]; lab.rects=[]; lab.added=0; lab.removed=0; lab.track=track||null; lab.on=true; lab.t0=last=performance.now(); performance.mark('lab:start'); requestAnimationFrame(tick) };
  lab.stop = () => { lab.on=false; window.__census.on=false; performance.mark('lab:stop'); return { fr:lab.fr, loaf:lab.loaf, rects:lab.rects, added:lab.added, removed:lab.removed, census:{ commits:window.__census.commits, renders:window.__census.renders, mounts:window.__census.mounts, roots:window.__census.roots } } };
})()`);

// How long each crossing lasts: to the picture being there, to the two chats crossing, to its end.
await js(`(()=>{const m=window.__moveset;if(!m?.cross)return;const list=(window.__crossings=[]);let c=null;const wrap=(name,fn)=>{const own=m[name].bind(m);m[name]=(...a)=>{fn();return own(...a)}};wrap('cross',()=>{c={at:performance.now()};list.push(c)});wrap('pictured',()=>{if(c)c.pictured??=performance.now()-c.at});wrap('crossed',()=>{if(c)c.crossed??=performance.now()-c.at});wrap('endCrossing',()=>{if(c&&m.crossing)c.end??=performance.now()-c.at})})()`);
const perf = async () => Object.fromEntries((await cdp("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0);
let vsync = 8.33;
function frameStats(rows) {
  const dts = rows.map((r) => r[0]).sort((a, b) => a - b);
  const budget = vsync * 1.5;
  return {
    frames: dts.length,
    p50: +percentile(dts, 0.5).toFixed(1),
    p95: +percentile(dts, 0.95).toFixed(1),
    p99: +percentile(dts, 0.99).toFixed(1),
    max: +(dts.at(-1) ?? 0).toFixed(1),
    late: dts.filter((d) => d > budget).length,
    // Frames the display could have shown and did not.
    missed: dts.reduce((sum, d) => sum + Math.max(0, Math.round(d / vsync) - 1), 0),
  };
}
const scenarios = report.scenarios;
function collect(name, rec, before, after, extra = {}) {
  const entry = (scenarios[name] ??= { hops: 0, rows: [], script: 0, style: 0, layout: 0, task: 0, layouts: 0, recalcs: 0, added: 0, removed: 0, loaf: [], blank: 0, extra: [], commits: 0, renders: {}, mounts: {}, roots: {} });
  entry.hops++;
  entry.commits += rec.census?.commits ?? 0;
  for (const [k, v] of Object.entries(rec.census?.renders ?? {})) entry.renders[k] = (entry.renders[k] ?? 0) + v;
  for (const [k, v] of Object.entries(rec.census?.mounts ?? {})) entry.mounts[k] = (entry.mounts[k] ?? 0) + v;
  for (const [k, v] of Object.entries(rec.census?.roots ?? {})) entry.roots[k] = (entry.roots[k] ?? 0) + v;
  // The first two frames carry the recorder's own start.
  entry.rows.push(...rec.fr.slice(2));
  entry.script += after.ScriptDuration - before.ScriptDuration;
  entry.style += after.RecalcStyleDuration - before.RecalcStyleDuration;
  entry.layout += after.LayoutDuration - before.LayoutDuration;
  entry.task += after.TaskDuration - before.TaskDuration;
  entry.layouts += after.LayoutCount - before.LayoutCount;
  entry.recalcs += after.RecalcStyleCount - before.RecalcStyleCount;
  entry.added += rec.added;
  entry.removed += rec.removed;
  entry.loaf.push(...rec.loaf);
  entry.blank += rec.fr.filter((r) => r[2] < 0.15).length;
  if (Object.keys(extra).length) entry.extra.push(extra);
}
/** Each measured window, in the order of its mark in the trace. */
let measured = [];
/** One measured action, then its settling: `ms` of frames in all. */
async function measure(name, action, { ms = 1500, track, extra } = {}) {
  const before = await perf();
  await js(`window.__lab.start(${S(track ?? null)})`);
  await action();
  await sleep(ms);
  const rec = await js("window.__lab.stop()");
  const after = await perf();
  collect(name, rec, before, after, extra ? await extra(rec) : {});
  // From the input to what it asked for: the new chat starting to come in, everything at rest.
  const entry = scenarios[name],
    moved = rec.fr.filter((r) => r[1]);
  if (moved.length) (entry.settled ??= []).push(moved.at(-1)[3]);
  // How long nothing of a chat could be seen.
  (entry.blanks ??= []).push(Math.round(rec.fr.filter((r) => r[6] < 0.15).reduce((sum, r) => sum + r[0], 0)));
  (entry.empties ??= []).push(Math.round(rec.fr.filter((r) => r[7]).reduce((sum, r) => sum + r[0], 0)));
  const coming = rec.fr.find((r) => r[5]);
  if (coming) (entry.coming ??= []).push(coming[3]);
  // The stretches where the motion was playing, in ms from the window's start.
  const ranges = [];
  for (const r of rec.fr) {
    if (!r[4]) continue;
    const last = ranges.at(-1);
    if (last && r[3] - last[1] < 60) last[1] = r[3];
    else ranges.push([r[3] - r[0], r[3]]);
  }
  // Where each crossing fell in this window: the long frames are told by it.
  const crossings = await js(`(window.__crossings||[]).filter((c)=>c.at>=window.__lab.t0).map((c)=>({...c,at:c.at-window.__lab.t0}))`);
  measured.push({ name, ranges, crossings });
  return rec;
}
/** The gaps between the frames the display compositor drew while a motion played. */
function drawnGaps(events) {
  const appPid = events.find((e) => e.name === "lab:start")?.pid;
  // What the window's own compositor produced: this surface, not the pages'. The
  // display's draws say the same frames got past the GPU's thread, whoever's they are.
  const own = events.filter((e) => e.name === "ProxyImpl::ScheduledActionDraw" && e.ph === "X" && e.pid === appPid).map((e) => e.ts).sort((a, b) => a - b),
    draws = events.filter((e) => e.name === "DirectRenderer::DrawFrame" && e.ph === "X").map((e) => e.ts).sort((a, b) => a - b),
    marks = events.filter((e) => e.name === "lab:start").map((e) => e.ts).sort((a, b) => a - b);
  measured.forEach((window, i) => {
    const mark = marks[i];
    if (mark === undefined) return;
    const entry = scenarios[window.name];
    entry.drawn ??= [];
    entry.own ??= [];
    for (const [a, b] of window.ranges) {
      const from = mark + a * 1000,
        to = mark + b * 1000;
      for (const [list, into] of [[draws, entry.drawn], [own, entry.own]]) {
        const inside = list.filter((t) => t >= from && t <= to);
        for (let k = 1; k < inside.length; k++) into.push((inside[k] - inside[k - 1]) / 1000);
      }
      // The display's long frames, by what was going on as each began.
      const inside = draws.filter((t) => t >= from && t <= to);
      for (let k = 1; k < inside.length; k++) {
        const gap = (inside[k] - inside[k - 1]) / 1000;
        if (gap <= vsync * 1.5) continue;
        const at = (inside[k - 1] - mark) / 1000,
          c = window.crossings?.findLast((x) => x.at - 2 <= at && at <= x.at + (x.end ?? 2000) + 80);
        let stage = "no crossing";
        if (c) stage = at < c.at + (c.pictured ?? 0) ? "until the picture" : at < c.at + (c.crossed ?? 0) ? "picture alone" : at < c.at + (c.end ?? 2000) ? "crossing" : "after it";
        const by = ((entry.longBy ??= {})[stage] ??= { frames: 0, ms: 0, worst: 0 });
        by.frames++;
        by.ms = +(by.ms + gap).toFixed(1);
        by.worst = Math.max(by.worst, +gap.toFixed(1));
      }
    }
  });
  measured = [];
}

// ── Profile and trace, on request, around one scenario. ──
async function withProfile(name, fn) {
  if (profileOf !== name) return fn();
  await cdp("Profiler.enable");
  await cdp("Profiler.setSamplingInterval", { interval: 500 });
  await cdp("Profiler.start");
  await fn();
  const { profile } = await cdp("Profiler.stop");
  const self = new Map();
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const deltas = profile.timeDeltas;
  profile.samples.forEach((id, i) => {
    const n = byId.get(id),
      f = n.callFrame,
      k = `${f.functionName || "(anon)"} ${f.url.split("/").pop()}:${f.lineNumber + 1}`;
    self.set(k, (self.get(k) ?? 0) + (deltas[i] ?? 0) / 1000);
  });
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([k, v]) => [k, +v.toFixed(1)]);
  await writeFile(join(run, `profile-${name}.json`), JSON.stringify(top, null, 1));
  await writeFile(join(run, `profile-${name}.cpuprofile`), JSON.stringify(profile));
  console.log(`profile ${name}:`, top.slice(0, 40).map(([k, v]) => `${v}ms ${k}`).join("\n  "));
}
async function withTrace(name, fn) {
  if (only.length && !only.includes(name)) return;
  const deep = traceOf === name,
    events = [];
  let done;
  const finished = new Promise((r) => (done = r));
  on("Tracing.dataCollected", (p) => events.push(...p.value.filter((e) => e.ph === "M" || e.name === "DirectRenderer::DrawFrame" || e.name === "ProxyImpl::ScheduledActionDraw" || e.name === "lab:start" || e.name === "lab:stop" || (deep && e.ph === "X" && (e.dur >= 100 || e.name === "FireAnimationFrame")))));
  on("Tracing.tracingComplete", () => done());
  await cdp("Tracing.start", {
    transferMode: "ReportEvents",
    traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: deep ? ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "v8.execute", "blink.user_timing", "cc", "viz", "gpu", "toplevel", "disabled-by-default-v8.gc", "v8"] : ["viz", "cc", "blink.user_timing"] },
  });
  // A scenario that breaks is reported: the others, and what they measured, stay.
  await fn().catch((e) => {
    report.errors.push(`${name}: ${e.message}`);
    console.log(report.errors.at(-1));
  });
  await cdp("Tracing.end");
  await finished;
  drawnGaps(events);
  if (deep) {
    await writeFile(join(run, `trace-${name}.jsonl.gz`), gzipSync(events.map((e) => JSON.stringify(e)).join("\n")));
    report.trace = summarizeTrace(events);
    console.log(`trace ${name}:`, JSON.stringify(report.trace, null, 1));
  }
}
function summarizeTrace(events) {
  const names = new Map();
  for (const e of events) if (e.ph === "M" && e.name === "thread_name") names.set(`${e.pid}:${e.tid}`, e.args.name);
  const processes = new Map();
  for (const e of events) if (e.ph === "M" && e.name === "process_name") processes.set(e.pid, e.args.name);
  // The app's window: the renderer whose main thread ran the most script of ours.
  const perThread = new Map();
  for (const e of events) if (e.ph === "X" && e.dur) perThread.set(`${e.pid}:${e.tid}`, (perThread.get(`${e.pid}:${e.tid}`) ?? 0) + e.dur);
  const mains = [...perThread].filter(([k]) => names.get(k) === "CrRendererMain").sort((a, b) => b[1] - a[1]);
  const main = mains[0]?.[0];
  // Self time by name on that thread, through the nesting of complete events.
  const own = events.filter((e) => e.ph === "X" && `${e.pid}:${e.tid}` === main && e.dur).sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  const self = new Map(),
    stack = [];
  const close = (until) => {
    while (stack.length && stack.at(-1).end <= until) {
      const top = stack.pop();
      self.set(top.name, (self.get(top.name) ?? 0) + top.self);
    }
  };
  const tasks = [];
  for (const e of own) {
    close(e.ts);
    if (stack.length) stack.at(-1).self -= e.dur;
    stack.push({ name: e.name, end: e.ts + e.dur, self: e.dur });
    if (e.name === "ThreadControllerImpl::RunTask" || e.name === "RunTask") tasks.push(e);
  }
  close(Infinity);
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([k, v]) => [k, +(v / 1000).toFixed(1)]);
  const long = tasks.filter((t) => t.dur > 12000).sort((a, b) => b.dur - a.dur).slice(0, 14).map((t) => {
    const inside = own.filter((e) => e.ts >= t.ts && e.ts + e.dur <= t.ts + t.dur && e !== t);
    const by = new Map();
    const inner = [];
    for (const e of inside) {
      while (inner.length && inner.at(-1).end <= e.ts) {
        const x = inner.pop();
        by.set(x.name, (by.get(x.name) ?? 0) + x.self);
      }
      if (inner.length) inner.at(-1).self -= e.dur;
      inner.push({ name: e.name, end: e.ts + e.dur, self: e.dur });
    }
    while (inner.length) {
      const x = inner.pop();
      by.set(x.name, (by.get(x.name) ?? 0) + x.self);
    }
    return { ms: +(t.dur / 1000).toFixed(1), parts: [...by].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}`) };
  });
  // The compositor's own count of frames shown and dropped.
  const states = {};
  for (const e of events) {
    if (e.name !== "PipelineReporter" || e.ph === "e") continue;
    const s = e.args?.chrome_frame_reporter?.state;
    if (s) states[s] = (states[s] ?? 0) + 1;
  }
  return { process: processes.get(Number(main?.split(":")[0])), selfMs: top, longTasks: long, compositor: states };
}

// ── Scenarios. ──
const want = (name) => !only.length || only.includes(name);
const chats = fixture.chats;
const titleOf = (id) => chats.find((c) => c.id === id)?.title ?? id;
const select = (id) => js(`window.__moveset.b.live().onSelect(${S(id)})`);
const front = () => js("window.__moveset.b.live().selected");
const waitRest = async () => {
  for (let i = 0; i < 200; i++) {
    if (await js("(()=>{const m=window.__moveset;return !(m.x.live||m.p.live||m.lay.live||m.out.live||m.bar.live||m.pop.live||m.leaving||m.entering||m.arriving||m.axis)})()")) return;
    await sleep(25);
  }
};
const memory = async (when) => {
  const metrics = await perf();
  const rows = execFileSync("ps", ["-o", "rss=,command=", "-g", String(app.pid)], { encoding: "utf8" }).trim().split("\n");
  const types = {};
  for (const row of rows) {
    const rss = parseInt(row, 10) / 1024,
      sub = /--utility-sub-type=[\w.]*?([\w]+)\b/.exec(row)?.[1],
      type = /--type=([\w-]+)/.exec(row)?.[1] ?? (/core\.mjs|persistence-worker|workspace-worker/.test(row) ? "core" : /zsh/.test(row) ? "shell" : "main");
    const slot = (types[sub ? `${type}:${sub}` : type] ??= { n: 0, mb: 0 });
    slot.n++;
    slot.mb = +(slot.mb + rss).toFixed(0);
  }
  report.memory[when] = { types, totalMb: Object.values(types).reduce((s, t) => s + t.mb, 0), heapMb: +(metrics.JSHeapUsedSize / 1048576).toFixed(0), nodes: metrics.Nodes, layoutObjects: metrics.LayoutObjects, listeners: metrics.JSEventListeners, frames: metrics.Frames };
  console.log(`memory ${when}:`, S(report.memory[when]));
};

await sleep(1500);
await fetch(`http://127.0.0.1:${fingersPort}/`, { method: "POST", body: S({ x: 0, y: 0, events: [] }) }).then((r) => r.text()).catch(() => {});
await memory("start");
const startedRuns = [];
// Every tab of every chat seen once, as after a day of work; each chat left as it was.
const tw = Date.now();
for (const chat of chats) {
  await select(chat.id);
  await sleep(700);
  for (const tab of chat.tabs) {
    await js(`(()=>{const s=window.__moveset.b.store,p=s.state.get();p.open?s.select(${S(tab.id)}):s.show(${S(tab.id)},"side")})()`);
    await sleep(tab.type === "browser" ? 900 : 450);
  }
  // Back to the layout it was saved in.
  const layout = chat.layout;
  await js(`(()=>{const s=window.__moveset.b.store;${layout === "hidden" ? "s.hideTabs();" : layout === "full:chat" ? `s.select("chat");` : `s.select(${S(chat.tabs[0].id)});`}})()`);
  await sleep(2600); // at rest: its tabs read ahead, its still taken
}
report.warmupMs = Date.now() - tw;
report.pages = await js("[...window.__moveset.b.store.pages.get().values()].length");
await shot("00-after-warmup");
await memory("afterWarmup");
await select(chats[0].id);
await sleep(2800);
// Which rate the display runs at, from the recorder at rest.
{
  await js("window.__lab.start()");
  await sleep(600);
  const rec = await js("window.__lab.stop()");
  const dts = rec.fr.slice(2).map((r) => r[0]).sort((a, b) => a - b);
  vsync = percentile(dts, 0.5) < 11 ? 8.33 : 16.67;
  report.vsync = vsync;
  console.log(`vsync ${vsync} ms (median ${percentile(dts, 0.5)})`);
}
if (live) {
  for (const chat of chats) {
    await js(`window.__moveset.b.client.request({method:"run.start",conversationId:${S(chat.id)},text:"stress 800"})`);
    startedRuns.push(chat.id);
    if (chat.tabs.some((t) => t.type === "terminal"))
      await js(`(async()=>{const c=window.__moveset.b.client,id=${S(chat.id)};const t=await c.request({method:"terminal.open",conversationId:id});window.__moveset.b.store.selectTerminal(id,t.id);await c.request({method:"terminal.write",conversationId:id,id:t.id,data:"while :; do date; sleep 0.1; done\\n"})})()`).catch((e) => report.errors.push(String(e)));
  }
  await sleep(2500);
}

const forward = async (dir, wait) => {
  await key(dir > 0 ? "ArrowRight" : "ArrowLeft", dir > 0 ? "ArrowRight" : "ArrowLeft", dir > 0 ? 39 : 37, CTRL | META);
  if (wait) await waitRest();
};
const orderOf = () => js("window.__moveset.overviewOrder()");

await withProfile("rest", () => withTrace("rest", async () => {
  if (!want("rest")) return;
  const before = await perf();
  await js("window.__lab.start()");
  await sleep(5000);
  const rec = await js("window.__lab.stop()");
  const after = await perf();
  report.restCensus = { commits: rec.census.commits, renders: Object.fromEntries(Object.entries(rec.census.renders).sort((a, b) => b[1] - a[1]).slice(0, 20)) };
  console.log("rest census:", S(report.restCensus));
  report.rest = { taskMsPerSec: +(((after.TaskDuration - before.TaskDuration) * 1000) / 5).toFixed(1), scriptMsPerSec: +(((after.ScriptDuration - before.ScriptDuration) * 1000) / 5).toFixed(1), layouts: after.LayoutCount - before.LayoutCount, recalcs: after.RecalcStyleCount - before.RecalcStyleCount };
  console.log("rest:", S(report.rest));
}));
await withProfile("swipe", () => withTrace("swipe", async () => {
  if (!want("swipe")) return;
  for (let round = 0; round < 2; round++)
    for (const dir of [1, -1])
      for (let i = 0; i < chats.length - 1; i++) {
        await measure("swipe", () => forward(dir, false), { ms: 1100 });
        await waitRest();
        await sleep(150);
      }
}));
if (want("burst")) {
  await withProfile("burst", () => withTrace("burst", async () => {
    await sleep(800);
    await measure("burst", async () => {
      for (const dir of [1, -1, 1, -1]) for (let i = 0; i < chats.length - 1; i++) {
        await forward(dir, false);
        await sleep(240);
      }
    }, { ms: 1400 });
  }));
  await waitRest();
  await sleep(1200);
}
// A gesture as a trackpad makes it, on a 120 Hz stream: the fingers speed up and slow
// down over `ms`, travelling `far` px, and lift (with momentum when still moving).
const CG = { began: 1, changed: 2, ended: 4, cancelled: 8, mayBegin: 128 };
const FRAME = 1000 / 120;
const gesture = ({ dir = 1, far = 260, ms = 130, axis = "x", momentum = true, stopAt = Infinity }) => {
  const n = Math.max(2, Math.round(ms / FRAME)),
    events = [],
    sum = Array.from({ length: n }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / n)).reduce((a, b) => a + b, 0),
    delta = (d) => (axis === "x" ? [dir * d, 0] : [0, dir * d]);
  events.push([CG.mayBegin, 0, 0, 0, 4]);
  let last = 0;
  for (let i = 0; i < n; i++) {
    last = (far * Math.sin((Math.PI * (i + 0.5)) / n)) / sum;
    events.push([i ? CG.changed : CG.began, 0, ...delta(last), FRAME]);
  }
  events.push([CG.ended, 0, 0, 0, FRAME]);
  if (momentum) {
    let v = Math.max(last, 18) * 1.4;
    events.push([0, 1, ...delta(v), FRAME]);
    let played = FRAME;
    while (v > 0.6 && played < stopAt) {
      v *= 0.93;
      events.push([0, 2, ...delta(v), FRAME]);
      played += FRAME;
    }
    if (played < stopAt) events.push([0, 3, 0, 0, 0]);
  }
  return events;
};
// Where fingers can swipe in any layout: over the chat, or over the strip when a tool has
// the whole workspace (a canvas keeps the wheel it is under, and the titlebar is for dragging).
const fingersAt = () => js(`(()=>{const c=(e)=>{const r=e?.getBoundingClientRect();return r&&r.width>0&&{x:r.left+r.width/2,y:r.top+r.height/2}};return c(document.getElementById('agents'))||c(document.querySelector('#tools-panel .tool-tab.active'))||c(document.getElementById('workspace'))})()`);
/** Plays a gesture in the app's main process: real events, every phase of them. */
const play = async (events, at) => {
  const res = await fetch(`http://127.0.0.1:${fingersPort}/`, { method: "POST", body: S({ ...(at ?? (await fingersAt())), command: !has("--plain"), events }) }).catch((e) => {
    throw new Error(`the app's trackpad: ${e.cause?.message ?? e.message}`);
  });
  const answer = await res.text();
  if (answer !== "ok") throw new Error(`the app's trackpad: ${answer}`);
};
await withProfile("fingers", () => withTrace("fingers", async () => {
  if (!want("fingers")) return;
  await select(chats[0].id);
  await waitRest();
  await sleep(1500);
  for (const dir of [1, 1, -1, -1]) {
    // A whole swipe, then rest.
    await measure("fingers", () => play(gesture({ dir })), { ms: 1200 });
    await waitRest();
    await sleep(250);
  }
  // With the app zoomed, what macOS says is in the page's pixels, as a wheel event is.
  if (await js("!!window.__moveset.wheel.fingers")) {
    const zoom = 1.25,
      trackpad = (body) => fetch(`http://127.0.0.1:${fingersPort}/`, { method: "POST", body: S(body) }).then((r) => r.text());
    await select(chats[0].id);
    await waitRest();
    await trackpad({ x: 0, y: 0, events: [], zoom });
    await sleep(300);
    const at = await fingersAt();
    await js(`(()=>{const g=window.__moveset.wheel,seen=(window.__zoomed={wheel:0,fingers:0}),own=g.fingers.bind(g);window.__zoomedWheel=(e)=>seen.wheel+=e.deltaY;addEventListener('wheel',window.__zoomedWheel,{capture:true,passive:true});g.fingers=(...a)=>{seen.fingers+=a[3];return own(...a)}})()`);
    await trackpad({ x: at.x * zoom, y: at.y * zoom, events: gesture({ axis: "y", far: 120, ms: 100, momentum: false }) });
    await sleep(500);
    const seen = await js(`(()=>{removeEventListener('wheel',window.__zoomedWheel,{capture:true});delete window.__moveset.wheel.fingers;return window.__zoomed})()`);
    await trackpad({ x: 0, y: 0, events: [], zoom: 1 });
    await sleep(300);
    if (!seen.wheel || Math.abs(seen.wheel - seen.fingers) > 2) report.errors.push(`zoomed, the fingers went ${seen.fingers} and the wheel ${seen.wheel}`);
  }
  // A swipe that follows, stops and goes back: nothing changes.
  const from = await front();
  await measure("fingersBack", async () => {
    const at = await fingersAt(),
      out = gesture({ dir: 1, far: 80, ms: 120, momentum: false }).slice(0, -1),
      back = gesture({ dir: -1, far: 70, ms: 140, momentum: false }).slice(2);
    await play([...out, ...back], at);
  }, { ms: 900 });
  await waitRest();
  if ((await front()) !== from) report.errors.push("half a swipe turned back changed the chat");
  await sleep(300);
  // A second swipe landing on the first's arrival.
  await measure("fingersOver", async () => {
    await play(gesture({ dir: 1, stopAt: 260 }));
    await play(gesture({ dir: -1 }));
  }, { ms: 1300 });
  await waitRest();
  await sleep(300);
}));
// One swipe right behind the other, at every distance, on the real path of a trackpad's
// events: every swipe is a move, whatever is mounting when it comes. The lift, read at
// once: from the fingers leaving to the chat leaving.
await withProfile("swipes", () => withTrace("swipes", async () => {
  if (!want("swipes")) return;
  const rounds = Number(flag("--swipes", "6")),
    gaps = flag("--gaps", "0,20,40,60,90,120,160,220,300,450").split(",").map(Number),
    results = {};
  const orderNow = () => js(`window.__moveset.overviewOrder().filter(Boolean)`);
  const lost = [];
  // What the page read, in the order it read it: a lost swipe says why.
  await js(`(()=>{const g=window.__moveset.wheel,log=(g.log=[]);for(const name of ['feed','fingers']){if(!g[name])continue;const own=g[name].bind(g);g[name]=(...a)=>{const now=performance.now(),r=own(...a),f=(x)=>+x.toFixed(1);if(name==='fingers'&&a[0]===8&&!a[1])window.__lift=a[4]-g.clock;log.push([name,f(now),...(name==='feed'?[f(a[0].timeStamp+g.clock),f(a[0].deltaX),r]:[a[0],a[1],f(a[2]),f(a[4])]),g.hand&&[g.hand.axis,f(g.hand.start),g.hand.up!==null],g.over?.length]);return r}}})()`);
  // Where each wheel event of a pair went: under the pointer (i), the root (H), elsewhere (o).
  await js(`(()=>{window.__targets=[];addEventListener('wheel',(e)=>{const h=document.querySelector('.cc-main');window.__targets.push(e.target===document.documentElement?'H':h&&h.contains(e.target)?'i':'o')},{capture:true,passive:true})})()`);
  const targets = { pairs: 0, wheels: 0, toRoot: 0, pairsWithRoot: [] };
  for (let round = 0; round < rounds; round++)
    for (const gap of gaps) {
      // From the first in the row, whichever that is with turns running in the chats.
      await select((await orderNow())[0]);
      await waitRest();
      await sleep(round % 2 ? 900 : 200);
      const order = await orderNow(),
        i = order.indexOf(await front()),
        want2 = order[i + 2];
      if (!want2) continue;
      const at = await fingersAt();
      await js("window.__moveset.wheel.log.length=0;window.__targets.length=0");
      // The first swipe's momentum is cut by the second's fingers, as a real one is.
      await measure("pairs", () => play([...gesture({ dir: 1, stopAt: gap }), ...gesture({ dir: 1 })], at), { ms: 1100 });
      await waitRest();
      const went = await js("window.__targets.join('')");
      targets.pairs++;
      targets.wheels += went.length;
      targets.toRoot += went.split("H").length - 1;
      if (went.includes("H")) targets.pairsWithRoot.push({ gap, went });
      const landed = await front();
      const slot = (results[gap] ??= { tries: 0, lost: 0 });
      slot.tries++;
      if (landed !== want2) {
        slot.lost++;
        lost.push({ gap, round, landed: landed === order[i + 1] ? "one chat" : landed === order[i] ? "none" : "other", state: await js(`(()=>{const m=window.__moveset,g=m.wheel;return {hand:g.hand&&{axis:g.hand.axis,up:g.hand.up!==null,sum:g.hand.sumX},last:g.lastHand&&{ours:g.owned(g.lastHand),until:g.lastHand.until},unclaimed:g.over?.length,queued:m.queued,raw:m.raw,switched:m.switched,read:g.log}})()`) });
      }
      await sleep(100);
    }
  report.swipes = { results, lost, targets, plain: has("--plain") };
  console.log(`wheel events: ${targets.wheels} in ${targets.pairs} pairs, ${targets.toRoot} on the root, in ${targets.pairsWithRoot.length} pairs`, S(targets.pairsWithRoot.slice(0, 12)));
  const tries = Object.values(results).reduce((a, r) => a + r.tries, 0),
    missed = Object.values(results).reduce((a, r) => a + r.lost, 0);
  console.log(`swipes: ${tries} pairs, ${missed} lost`, S(results));
  if (missed) report.errors.push(`${missed} of ${tries} second swipes lost: ${S(results)}`);
  // Past the end of the row there is nothing to do, and nothing is left for later.
  if (!has("--live")) {
    // The row swipes walk: active chats only, where the band has them all.
    let end = (await orderNow())[0];
    await select(end);
    for (let next; (next = await js("window.__moveset.neighbour(1)")); end = next) {
      await select(next);
      await waitRest();
    }
    const before = await js("window.__moveset.neighbour(-1)");
    await select(before);
    await waitRest();
    await sleep(400);
    await play([...gesture({ dir: 1, stopAt: 0 }), ...gesture({ dir: 1, stopAt: 0 }), ...gesture({ dir: 1 })], await fingersAt());
    await sleep(1100);
    await waitRest();
    if ((await front()) !== end) report.errors.push("three swipes to the end of the row did not stop at its last chat");
    if ((await js("window.__moveset.queued.length")) > 0) report.errors.push("swipes past the end of the row stayed queued");
    await play(gesture({ dir: -1 }));
    await sleep(1100);
    await waitRest();
    if ((await front()) !== before) report.errors.push("a swipe back after the end of the row did not land on the chat before");
  }
  // A flick: short, still moving at the lift. From the lift to the chat going.
  await select((await orderNow())[0]);
  await waitRest();
  await sleep(800);
  const waits = [];
  await js(`(()=>{const m=window.__moveset;if(m.__go)return;const own=(m.__go=m.go.bind(m));m.go=(...a)=>{window.__gone=window.__gone||performance.now();return own(...a)}})()`);
  let unmoved = 0;
  for (let k = 0; k < 8; k++) {
    await js("window.__gone=0;window.__lift=0;1");
    await play(gesture({ dir: k % 2 ? -1 : 1, far: 90, ms: 70, momentum: false }));
    const lifted = await js("performance.now()");
    await sleep(900);
    const gone = await js("window.__gone"),
      lift = await js("window.__lift");
    if (!gone) unmoved++;
    waits.push(gone ? +(gone - (lift || lifted)).toFixed(1) : null);
    await waitRest();
    await sleep(300);
  }
  if (unmoved) report.errors.push(`${unmoved} of 8 flicks did not change chat`);
  report.liftMs = waits;
  console.log("from the lift to the chat going, ms:", S(waits));
}));
// Fingers with no ⌘ landing over what takes them, in the chat that came (the fixture's chats
// have nothing that scrolls sideways under the pointer, so it is put there, over the
// workspace, away from where the first swipe is made): a swipe while the chat comes in is one
// more swipe; once it rests, what is under them has them.
await withProfile("overcode", () => withTrace("overcode", async () => {
  if (!want("overcode")) return;
  const start = (await js(`window.__moveset.overviewOrder().filter(Boolean)`))[0],
    rows = [];
  for (const kind of ["scrolls", "canvas"]) {
    await select(start);
    await waitRest();
    await sleep(500);
    const place = await js(`(()=>{const w=document.getElementById('workspace'),r=w.getBoundingClientRect(),a=document.getElementById('agents').getBoundingClientRect(),o=document.createElement('div');o.id='lab-over';Object.assign(o.style,{position:'absolute',left:(a.left-r.left)+'px',top:(a.top-r.top+a.height*0.55)+'px',width:a.width+'px',height:(a.height*0.3)+'px',zIndex:50,background:'#8884'});if(${S("scrolls")}===${S(kind)}){o.style.overflowX='auto';o.style.whiteSpace='nowrap';o.textContent='x'.repeat(4000)}else o.addEventListener('wheel',(e)=>e.preventDefault(),{passive:false});w.appendChild(o);return {first:{x:a.left+a.width/2,y:a.top+a.height*0.3},second:{x:a.left+a.width/2,y:a.top+a.height*0.7}}})()`);
    for (const gap of [0, 60, 120, 220, 300, 450, 2000])
      for (let round = 0; round < 3; round++) {
        await select(start);
        await waitRest();
        await sleep(300);
        const index = () => js(`(()=>{const m=window.__moveset,o=m.overviewOrder().filter(Boolean);return o.indexOf(m.b.live().selected)})()`),
          before = await index();
        const post = (at, events) => fetch(`http://127.0.0.1:${fingersPort}/`, { method: "POST", body: S({ ...at, command: false, events }) }).then((r) => r.text());
        await post(place.first, gesture({ dir: 1, stopAt: gap }));
        // Past its momentum: the next fingers come when they come.
        if (gap >= 1000) {
          await sleep(gap);
          await waitRest();
        }
        // A busy machine makes the first swipe last: whether the chat was still coming in decides.
        const coming = await js("(()=>{const m=window.__moveset;return !!(m.leaving||m.entering||m.arriving)})()");
        await post(place.second, gesture({ dir: 1 }));
        await sleep(1100);
        await waitRest();
        rows.push({ kind, gap, coming, moved: (await index()) - before });
      }
    await js("document.getElementById('lab-over').remove()");
  }
  report.overcode = rows;
  const by = {};
  for (const r of rows) ((by[`${r.kind} ${r.gap}`] ??= { two: 0, one: 0, none: 0 })[r.moved >= 2 ? "two" : r.moved === 1 ? "one" : "none"]++);
  console.log("over what takes the fingers, moves by distance:", S(by));
  for (const r of rows) if (r.coming && r.moved !== 2) report.errors.push(`a swipe over ${r.kind} ${r.gap} ms behind another, the chat still coming in, moved ${r.moved} chats in all`);
  for (const r of rows) if (!r.coming && r.moved !== 1) report.errors.push(`a swipe over ${r.kind} on a chat at rest moved ${r.moved} chats in all`);
}));
await withProfile("tabs", () => withTrace("tabs", async () => {
  if (!want("tabs")) return;
  for (const chat of chats.slice(0, 4)) {
    await select(chat.id);
    await waitRest();
    await sleep(900);
    for (const tab of chat.tabs) {
      await measure("tabs", () => js(`document.querySelector('#tools-panel .tool-tab[data-tab-id="${tab.id}"]')?.click()`), { ms: 450 });
    }
    await js(`document.querySelector('#tools-panel .tool-tab[data-tab-id="${chat.tabs[0].id}"]')?.click()`);
    await sleep(300);
  }
}));
await withProfile("pano", () => withTrace("pano", async () => {
  if (!want("pano")) return;
  for (const chat of chats) {
    await select(chat.id);
    await waitRest();
    await sleep(2700); // at rest: read ahead
    await measure("pano", openPanoramica, { ms: 1100, extra: async () => ({ chat: chat.layout }) });
    await waitRest();
    await measure("panoClose", shutPanoramica, { ms: 1100, extra: async () => ({ chat: chat.layout }) });
    await waitRest();
    await sleep(200);
  }
}));
await withProfile("panoCold", () => withTrace("panoCold", async () => {
  if (!want("panoCold")) return;
  for (const chat of [...chats.slice(1), chats[0]]) {
    await select(chat.id);
    await waitRest();
    await sleep(150); // right after it came in: nothing read ahead yet
    await measure("panoCold", openPanoramica, { ms: 1200 });
    await waitRest();
    await shutPanoramica();
    await sleep(900);
  }
}));
await withProfile("panoSwitch", () => withTrace("panoSwitch", async () => {
  if (!want("panoSwitch")) return;
  await select(chats[0].id);
  await waitRest();
  await sleep(2700);
  await openPanoramica();
  await sleep(1000);
  const band = await js(`(()=>{const b=document.querySelector('.mv-band').getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+30}})()`);
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...band });
  await sleep(800);
  // The pointer stays on the band: whatever says it left as chats cross must not close it.
  await js(`(()=>{const m=window.__moveset,own=m.hoverBar.bind(m);window.__bandLeft=0;m.hoverBar=(on)=>{if(!on&&m.crossing)window.__bandLeft++;return own(on)}})()`);
  const hops = [...chats.slice(1).map((c) => c.id), ...chats.slice(0, -1).reverse().map((c) => c.id), chats[0].id];
  for (const id of hops) {
    const at = await js(`(()=>{const t=document.querySelector('.mv-thumb[data-chat="${id}"]');if(!t)return null;const b=t.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
    if (!at) {
      report.errors.push(`no picture for ${titleOf(id)}: ${S(await js(`(()=>{const m=window.__moveset;return {inBand:m.overviewOrder().includes(${S(id)}),order:m.overviewOrder().length,barOpen:m.barOpen,thumbs:document.querySelectorAll('.mv-thumb').length,chips:document.querySelectorAll('.mv-chip').length,overview:m.b.live().overview,selected:m.b.live().selected===${S(id)}}})()`))}`);
      continue;
    }
    await measure("panoSwitch", () => click(at), { ms: 1500 });
    await waitRest();
    await sleep(200);
  }
  console.log("the pointer said to leave the band as chats crossed:", await js("window.__bandLeft"));
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: band.x, y: band.y + 600 });
  await sleep(500);
  await shutPanoramica();
  await sleep(900);
}));
// A window flying home: the shape of the chat and of the tab, frame by frame.
const jumps = (rects) => {
  let worst = 0,
    at = 0;
  for (let i = 1; i < rects.length; i++) {
    const d = Math.max(Math.abs(rects[i][3] - rects[i - 1][3]), Math.abs(rects[i][4] - rects[i - 1][4]));
    if (d > worst) {
      worst = d;
      at = rects[i][0];
    }
  }
  const lastChange = rects.findLastIndex((r, i) => i && (r[1] !== rects[i - 1][1] || r[2] !== rects[i - 1][2] || r[3] !== rects[i - 1][3] || r[4] !== rects[i - 1][4])),
    restsAtMs = rects[lastChange]?.[0] ?? 0;
  // As it lands, the last 150 ms: what deforms there is seen. Going out of sight is not that.
  let landPx = 0;
  for (let i = 1; i < rects.length; i++) if (rects[i][0] >= restsAtMs - 150 && rects[i][3] > 0 && rects[i - 1][3] > 0) landPx = Math.max(landPx, Math.abs(rects[i][3] - rects[i - 1][3]), Math.abs(rects[i][4] - rects[i - 1][4]));
  return { worstPx: +worst.toFixed(1), atMs: at, restsAtMs, landPx: +landPx.toFixed(1), final: rects.at(-1)?.slice(1) };
};
await withProfile("home", () => withTrace("home", async () => {
  if (!want("home")) return;
  for (const chat of chats) {
    await select(chat.id);
    await waitRest();
    await sleep(2700);
    for (const target of ["chat", chat.tabs[chat.tabs.length > 3 ? 3 : 0].id]) {
      await openPanoramica();
      await sleep(1000);
      const at = await js(`(()=>{const w=document.querySelector('.mv-window[data-window=${S(target)}]');if(!w)return null;const b=w.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
      if (!at) {
        report.errors.push(`no window ${target} in ${chat.title}`);
        await shutPanoramica();
        await sleep(900);
        continue;
      }
      const track = target === "chat" ? "#agents" : `[data-tab-body="${target}"]`;
      await measure("home", () => click(at), { ms: 1200, track, extra: async (rec) => ({ chat: chat.layout, target: target === "chat" ? "chat" : "tab", ...jumps(rec.rects) }) });
      await waitRest();
      await sleep(300);
      // Back as it was saved: the next chat's windows start from its own layout.
      await js(`(()=>{const s=window.__moveset.b.store;${chat.layout === "hidden" ? "s.hideTabs();" : chat.layout === "full:chat" ? `s.select("chat");` : `s.select(${S(chat.tabs[0].id)});`}})()`);
      await sleep(500);
    }
  }
}));
/** At rest, outside the Panoramica: nothing of being a window stays on anything. */
const noWindowLeft = async (when) => {
  const left = await js(`[...document.querySelectorAll('#agents,.tool-tab-body')].filter((e)=>e.style.transform||e.style.width||e.style.height||e.style.opacity).map((e)=>e.dataset.tabBody||e.id)`);
  if (left.length) report.errors.push(`${when}: still windows: ${left.join()}`);
  // And the motion itself: at home, nothing waiting, whatever crossed it.
  const motion = await js(`(()=>{const m=window.__moveset;return {x:m.x.x,pop:m.pop.x,p:m.p.x,arriving:m.arriving,moveset:document.getElementById('workspace').hasAttribute('data-moveset')}})()`);
  if (motion.x !== 0 || motion.pop !== 1 || motion.p !== 0 || motion.arriving || motion.moveset) report.errors.push(`${when}: the motion did not end: ${S(motion)}`);
};
// In the Panoramica, two fingers up and down go from chat to chat, and each way lands.
await withProfile("panoUpDown", () => withTrace("panoUpDown", async () => {
  if (!want("panoUpDown")) return;
  await select((await js(`window.__moveset.overviewOrder().filter(Boolean)`))[0]);
  await waitRest();
  await sleep(1200);
  await openPanoramica();
  await sleep(900);
  const at = await js(`(()=>{const r=document.querySelector('.mv-window').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`),
    index = () => js(`(()=>{const m=window.__moveset;return m.overviewOrder().indexOf(m.b.live().selected)})()`),
    post = (events) => fetch(`http://127.0.0.1:${fingersPort}/`, { method: "POST", body: S({ ...at, command: false, events }) }).then((r) => r.text());
  for (const [dir, moved] of [[1, 1], [1, 1], [-1, -1], [-1, -1]]) {
    const before = await index();
    await measure("panoUpDown", () => post(gesture({ dir, axis: "y", far: 260, ms: 130 })), { ms: 1300 });
    await waitRest();
    await sleep(500);
    const now = await index();
    if (now - before !== moved) report.errors.push(`two fingers ${dir > 0 ? "up" : "down"} in the Panoramica moved ${now - before}, not ${moved}`);
    if (!(await js("window.__moveset.b.live().overview"))) report.errors.push("two fingers up or down closed the Panoramica");
  }
  await shutPanoramica();
  await sleep(900);
}));
// A chat chosen in the band, then closed while it comes in: it must land in the layout
// of the chat that came, whatever the one before was.
await withProfile("landing", () => withTrace("landing", async () => {
  if (!want("landing")) return;
  const layouts = ["side:browser", "full:canvas", "hidden", "full:chat"],
    onlyFrom = flag("--land-from", ""),
    every = layouts.filter((a) => !onlyFrom || a === onlyFrom).flatMap((a) => layouts.filter((b) => b !== a).map((b) => [chats.find((c) => c.layout === a), chats.find((c) => c.layout === b)])),
    pairs = Array.from({ length: Number(flag("--land-rounds", "1")) }, () => every).flat();
  for (const [from, to] of pairs) {
    await select(from.id);
    await waitRest();
    await sleep(1200);
    await openPanoramica();
    await sleep(900);
    const band = await js(`(()=>{const b=document.querySelector('.mv-band').getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+30}})()`);
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...band });
    await sleep(600);
    // The band opens under a pointer that moves: until it has, its pictures are not there to click.
    for (let k = 1; k <= 8 && (await js("window.__moveset.barOpen === false")); k++) {
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: band.x + k, y: band.y });
      await sleep(250);
    }
    const at = await js(`(()=>{const t=document.querySelector('.mv-thumb[data-chat="${to.id}"]');if(!t)return null;const b=t.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
    if (!at) {
      report.errors.push(`no picture for ${titleOf(to.id)}, in the band: ${await js(`window.__moveset.overviewOrder().includes(${S(to.id)})`)}, band open: ${await js("window.__moveset.barOpen")}`);
      await shutPanoramica();
      await sleep(900);
      continue;
    }
    const moved = `(()=>{const m=window.__moveset,l=m.b.live();return {selected:l.selected,overview:l.overview,leaving:!!m.leaving,entering:!!m.entering,crossing:!!m.crossing,queued:m.queued?.length??m.queued,barOpen:m.barOpen}})()`;
    const clicked = { under: await js(`(()=>{const e=document.elementFromPoint(${at.x},${at.y});return e&&(e.className?.toString?.()||e.nodeName).slice(0,60)})()`), before: await js(moved) };
    await measure("landing", async () => {
      await click(at);
      clicked.after = await js(moved);
      await sleep(120);
      clicked.later = await js(moved);
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: band.x, y: band.y + 600 });
      await shutPanoramica();
    }, { ms: 1500, track: "#agents", extra: async (rec) => ({ chat: `${from.layout} > ${to.layout}`, target: "chat", ...jumps(rec.rects) }) });
    await waitRest();
    await sleep(300);
    const landed = await js(`(()=>{const c=document.getElementById('agents').getBoundingClientRect(),w=document.getElementById('workspace'),t=w.querySelector('.tool-tab-body[data-front]')?.getBoundingClientRect();return {selected:window.__moveset.b.live().selected,chat:[c.x,c.y,c.width,c.height].map(Math.round),tab:t&&[t.x,t.y,t.width,t.height].map(Math.round),moving:w.hasAttribute('data-moveset')}})()`);
    (report.landed ??= []).push({ from: from.layout, to: to.layout, ...landed });
    if (landed.selected !== to.id) report.errors.push(`landing ${from.layout} > ${to.layout}: on ${titleOf(landed.selected)}: ${S(clicked)}`);
    await noWindowLeft(`landed ${from.layout} > ${to.layout}`);
    // And back the plain way, to the chat that was left from inside the Panoramica.
    await select(from.id);
    await waitRest();
    await sleep(200);
    await noWindowLeft(`back ${to.layout} > ${from.layout}`);
    const back = await js(`(()=>{const t=document.querySelector('.tool-tab-body[data-front]');if(!t)return true;const r=t.getBoundingClientRect(),h=document.querySelector('.tools-body').getBoundingClientRect();return Math.abs(r.width-h.width)<2&&Math.abs(r.height-h.height)<2&&Math.abs(r.x-h.x)<2&&Math.abs(r.y-h.y)<2})()`);
    if (!back) report.errors.push(`back ${to.layout} > ${from.layout}: its tab is not at home`);
  }
  if (report.landed) console.table(report.landed.map((r) => ({ from: r.from, to: r.to, chat: r.chat.join(), tab: r.tab?.join(), moving: r.moving })));
  if (report.scenarios.landing) console.table(report.scenarios.landing.extra);
}));
// What the moves leave behind when they cross: nothing.
await withProfile("crossed", () => withTrace("crossed", async () => {
  if (!want("crossed")) return;
  await select(chats[0].id);
  await waitRest();
  await sleep(1500);
  // ⌘ and two fingers up while the chat coming in waits to be drawn: it still lands.
  const at = await fingersAt();
  for (const delay of [60, 130, 220, 320]) {
    await forward(1, false);
    await sleep(delay);
    await play(gesture({ dir: 1, axis: "y", far: 300, ms: 200, momentum: false }), at);
    await sleep(900);
    await waitRest();
    const still = await js(`(()=>{const m=window.__moveset;return {x:m.x.x,arriving:m.arriving,p:m.p.x,overview:m.b.live().overview}})()`);
    if (still.x !== 0 || still.arriving) report.errors.push(`crossed at ${delay} ms: ${S(still)}`);
    if (still.overview) await shutPanoramica();
    await waitRest();
    await sleep(300);
    await noWindowLeft(`crossed at ${delay} ms`);
    await select(chats[0].id);
    await waitRest();
    await sleep(900);
  }
  // ⌃⌘↑ while the chat is still coming in, small: the windows take its size in the layout.
  for (const delay of [150, 260, 400]) {
    await forward(1, false);
    await sleep(delay);
    await key("ArrowUp", "ArrowUp", 38, CTRL | META);
    await sleep(1000);
    await waitRest();
    const sizes = await js(`(()=>{const a=document.getElementById('agents'),t=document.querySelector('.tool-tab-body[data-front]');return {chat:a&&[parseFloat(a.style.width),parseFloat(a.style.height)],tab:t&&[parseFloat(t.style.width),parseFloat(t.style.height)]}})()`);
    await key("Escape", "Escape", 27, 0);
    await sleep(900);
    await waitRest();
    await sleep(200);
    const real = await js(`(()=>{const size=(e)=>{if(!e)return null;const r=e.getBoundingClientRect();return r.width?[r.width,r.height]:null};return {chat:size(document.getElementById('agents')),tab:size(document.querySelector('.tool-tab-body[data-front]'))}})()`);
    for (const k of ["chat", "tab"])
      if (real[k] && sizes[k]?.[0] && (Math.abs(real[k][0] - sizes[k][0]) > 2 || Math.abs(real[k][1] - sizes[k][1]) > 2)) report.errors.push(`opened ${delay} ms into an arrival: the ${k} was a window of ${S(sizes[k])}, lives at ${S(real[k])}`);
    await noWindowLeft(`opened ${delay} ms into an arrival`);
    await select(chats[0].id);
    await waitRest();
    await sleep(900);
  }
  // With the panel on the other side: chat and tab land where they live, no jump.
  {
    const side = chats.find((c) => c.layout === "side:browser");
    await select(side.id);
    await waitRest();
    await js("window.__moveset.b.store.setSwapped(true)");
    await sleep(1500);
    const home = await js(`(()=>{const c=document.getElementById('agents').getBoundingClientRect(),t=document.querySelector('.tool-tab-body[data-front],.tools-body').getBoundingClientRect();return {chat:[c.x,c.y,c.width,c.height].map(Math.round),tab:[t.x,t.y,t.width,t.height].map(Math.round)}})()`);
    for (const target of ["chat", side.tabs[0].id]) {
      await openPanoramica();
      await sleep(1000);
      const at = await js(`(()=>{const w=document.querySelector('.mv-window[data-window=${S(target)}]');if(!w)return null;const b=w.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
      if (!at) {
        report.errors.push(`swapped: no window ${target}`);
        await shutPanoramica();
        await sleep(900);
        continue;
      }
      const track = target === "chat" ? "#agents" : `[data-tab-body="${target}"]`;
      const rec = await measure("swapped", () => click(at), { ms: 1200, track, extra: async (r) => ({ chat: "swapped", target: target === "chat" ? "chat" : "tab", ...jumps(r.rects) }) });
      const last = rec.rects.at(-1)?.slice(1).map(Math.round),
        want = target === "chat" ? home.chat : home.tab;
      if (S(last) !== S(want)) report.errors.push(`swapped ${target}: lands at ${S(last)}, lives at ${S(want)}`);
      console.log("swapped", target === "chat" ? "chat" : "tab", "lands at", S(last), "lives at", S(want), "worst", jumps(rec.rects).worstPx);
      await waitRest();
      await sleep(300);
      await noWindowLeft(`swapped ${target}`);
    }
    await js("window.__moveset.b.store.setSwapped(false)");
    await sleep(600);
  }
  // A terminal chosen from the Panoramica has the keyboard.
  const owner = chats.find((c) => c.layout.startsWith("side") && c.tabs.some((t) => t.type === "terminal"));
  if (owner) {
    const tab = owner.tabs.find((t) => t.type === "terminal");
    await select(owner.id);
    await waitRest();
    // A real one: without a session the panel only offers to open it.
    await js(`(async()=>{const c=window.__moveset.b.client,id=${S(owner.id)};const t=await c.request({method:"terminal.open",conversationId:id});window.__moveset.b.store.selectTerminal(id,t.id)})()`);
    await js(`window.__moveset.b.store.select(${S(tab.id)})`);
    await sleep(1500);
    await js(`window.__moveset.b.store.select(${S(owner.tabs.find((t) => t.type !== "terminal").id)})`);
    await sleep(1200);
    await openPanoramica();
    await sleep(1000);
    const win = await js(`(()=>{const w=document.querySelector('.mv-window[data-window=${S(tab.id)}]');if(!w)return null;const b=w.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
    if (win) {
      await click(win);
      await waitRest();
      await sleep(500);
      const focused = await js(`(()=>{const a=document.activeElement;return {inside:!!a?.closest('[data-tab-body=${S(tab.id)}]'),what:a?.className?.toString().slice(0,40),xterm:!!document.querySelector('[data-tab-body=${S(tab.id)}] .xterm')}})()`);
      if (!focused.inside) report.errors.push(`a terminal chosen in the Panoramica has no keyboard: ${S(focused)}`);
      console.log("terminal chosen in the Panoramica:", S(focused));
    } else report.errors.push("no window for the terminal");
  }
}));
// Swipe after swipe at a person's pace: the next one starts before the last has rested,
// while what reads ahead may be at work.
await withProfile("paced", () => withTrace("paced", async () => {
  if (!want("paced")) return;
  await select(chats[0].id);
  await waitRest();
  await sleep(2000);
  for (const every of [700, 1100, 1500])
    for (const dir of [1, -1])
      for (let i = 0; i < chats.length - 1; i++) {
        await measure("paced", () => play(gesture({ dir, stopAt: every - 140 })), { ms: 1 });
      }
  await waitRest();
  await sleep(600);
}));
// Everything at once, in any order, at any moment. At the end of every round all must be
// at rest and at home: what crossed what is in the error, and --seed plays it again.
await withProfile("monkey", () => withTrace("monkey", async () => {
  if (!want("monkey")) return;
  const seed = Number(flag("--seed", String(Date.now() % 1000000)));
  console.log("monkey seed", seed);
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];
  const centreOf = (selector) => js(`(()=>{const all=[...document.querySelectorAll(${S(selector)})];if(!all.length)return null;const w=all[${"Math.floor(window.__pick*all.length)"}],b=w.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
  const clickOne = async (selector) => {
    await js(`window.__pick=${random()}`);
    const at = await centreOf(selector);
    if (at) await click(at);
  };
  const actions = {
    key: () => forward(pick([1, -1]), false),
    swipe: () => play(gesture({ dir: pick([1, -1]), stopAt: pick([0, 80, 250, 600]) })),
    half: async () => {
      const dir = pick([1, -1]);
      await play([...gesture({ dir, far: 80, ms: 120, momentum: false }).slice(0, -1), ...gesture({ dir: -dir, far: 70, ms: 140, momentum: false }).slice(2)]);
    },
    up: () => play(gesture({ dir: 1, axis: "y", far: 300, ms: 200, stopAt: 100 })),
    down: () => play(gesture({ dir: -1, axis: "y", far: 300, ms: 200, stopAt: 100 })),
    twice: async () => {
      const at = Date.now();
      await meta(at);
      await sleep(90);
      await meta(at + 130);
    },
    once: () => meta(),
    esc: () => key("Escape", "Escape", 27, 0),
    window: () => clickOne(".mv-window"),
    picture: async () => {
      const band = await js(`(()=>{const b=document.querySelector('.mv-band')?.getBoundingClientRect();return b&&{x:b.left+b.width/2,y:b.top+30}})()`);
      if (!band) return;
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...band });
      await sleep(pick([0, 80, 300]));
      await clickOne(".mv-thumb, .mv-chip");
    },
    off: () => cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 1000 }),
    tab: () => js(`(()=>{const s=window.__moveset.b.store,t=s.state.get().tabs;if(t.length)s.select(t[Math.floor(${random()}*t.length)].id)})()`),
    chat: () => select(pick(chats).id),
    swap: () => js(`(()=>{const s=window.__moveset.b.store;s.setSwapped(!s.state.get().swapped)})()`),
  };
  const names = Object.keys(actions);
  // Between the rounds too: a state nothing will ever get out of, even if a later move
  // happens to clear it. Nothing playing and nothing to play, for longer than any wait.
  await js(`(()=>{window.__stuck=[];let since=0,what="";setInterval(()=>{const m=window.__moveset,w=document.getElementById('workspace');if(!m||!w)return;const idle=!m.playing&&!m.leaving&&!m.entering&&!m.mounting&&!m.axis&&!m.x.live&&!m.pop.live&&!m.p.live&&!m.out.live&&!m.lay.live&&!m.bar.live;const now=idle&&m.arriving?"arriving":idle&&m.x.x!==0?"away":idle&&m.pop.x!==1?"unseen":idle&&!m.b.live().overview&&w.hasAttribute('data-moveset')?"marked":"";if(now!==what){what=now;since=performance.now()}else if(now&&performance.now()-since>900){window.__stuck.push({what:now,x:m.x.x,pop:m.pop.x,p:m.p.x,overview:m.b.live().overview});since=performance.now()+1e9}},50)})()`);
  for (let round = 0; round < Number(flag("--rounds", "10")); round++) {
    const log = [];
    for (let i = 0; i < 12; i++) {
      const name = pick(names);
      log.push(name);
      await actions[name]().catch((e) => report.errors.push(`monkey ${name}: ${e.message}`));
      await sleep(pick([0, 30, 60, 120, 200, 350, 600]));
    }
    await actions.off();
    // Wheel events are sent, not waited for: on a busy page the last gesture may not have
    // begun yet, and may still open the Panoramica after this has found it shut.
    for (let i = 0; i < 3; i++) {
      await sleep(300);
      await waitRest();
      if (await js("window.__moveset.b.live().overview")) {
        await shutPanoramica();
        await sleep(200);
        await waitRest();
      }
    }
    await sleep(400);
    await noWindowLeft(`monkey seed ${seed} round ${round}: ${log.join(" ")}`);
    const home = await js(`(()=>{const t=document.querySelector('.tool-tab-body[data-front]');if(!t)return true;const r=t.getBoundingClientRect(),h=document.querySelector('.tools-body').getBoundingClientRect();return Math.abs(r.width-h.width)<2&&Math.abs(r.height-h.height)<2&&Math.abs(r.x-h.x)<2&&Math.abs(r.y-h.y)<2})()`);
    if (!home) report.errors.push(`monkey seed ${seed} round ${round}: the tab in front is not at home: ${log.join(" ")}`);
    report.monkeyRounds = round + 1;
    const stuck = await js("window.__stuck.splice(0)");
    if (stuck.length) report.errors.push(`monkey seed ${seed} round ${round}: stuck ${S(stuck)}: ${log.join(" ")}`);
  }
  await js("window.__moveset.b.store.setSwapped(false)");
}));
// What the eye sees at the landing, slowed down.
if (slowShots) {
  for (const chat of chats.filter((c) => c.layout.startsWith("side")).slice(0, 1)) {
    await select(chat.id);
    await waitRest();
    await sleep(2700);
    await js(`(()=>{const p=window.__moveset.p;const to=p.to.bind(p);p.to=(t,m,v)=>to(t,{w:3.2,z:1},v);window.__slow=()=>{p.to=to}})()`);
    await openPanoramica();
    await sleep(200);
    for (let i = 0; i < 8; i++) {
      await shot(`open-${i}`);
      await sleep(120);
    }
    await sleep(1800);
    const at = await js(`(()=>{const w=document.querySelector('.mv-window[data-window="chat"]');const b=w.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
    await click(at);
    for (let i = 0; i < 16; i++) {
      await shot(`home-${String(i).padStart(2, "0")}`);
      await sleep(90);
    }
    await sleep(1000);
    await shot("home-end");
    await js("window.__slow()");
  }
}
// Whatever was read ahead, every canvas tab still shows its own canvas.
{
  const now = new Map(await js("window.__moveset.b.store.tabs.get().filter((t)=>t.type==='canvas').map((t)=>[t.id,t.canvas?.artifactId])"));
  for (const chat of chats)
    for (const tab of chat.tabs)
      if (tab.type === "canvas" && now.has(tab.id) && now.get(tab.id) !== tab.canvas?.artifactId) report.errors.push(`${tab.title} now shows another canvas`);
}
await memory("end");
// Left open for a closer look: `scripts/stress-switch/cdp.mjs <port> <expression>`.
if (has("--hold")) {
  await writeFile(join(root, "hold.json"), S({ port, pid: app.pid, chats, dataDir }));
  console.log(`held on port ${port}, pid ${app.pid}`);
  await new Promise(() => {});
}
report.lastStill = await js("Math.round(document.querySelectorAll('img').length)");

// ── The report. ──
for (const [name, s] of Object.entries(scenarios)) {
  const moving = s.rows.filter((r) => r[1]);
  s.moving = frameStats(moving);
  s.all = frameStats(s.rows);
  const stats = (list) => {
    const gaps = (list ?? []).sort((a, b) => a - b);
    return { frames: gaps.length, p50: +percentile(gaps, 0.5).toFixed(1), p95: +percentile(gaps, 0.95).toFixed(1), p99: +percentile(gaps, 0.99).toFixed(1), max: +(gaps.at(-1) ?? 0).toFixed(1), missed: gaps.reduce((sum, d) => sum + Math.max(0, Math.round(d / vsync) - 1), 0) };
  };
  s.drawnStats = stats(s.drawn);
  s.ownStats = stats(s.own);
  delete s.drawn;
  delete s.own;
  const median = (list) => (list?.length ? [...list].sort((a, b) => a - b)[list.length >> 1] : undefined);
  s.comingMs = median(s.coming);
  s.comingMax = s.coming ? Math.max(...s.coming) : undefined;
  s.blankMs = median(s.blanks);
  s.blankMax = s.blanks ? Math.max(...s.blanks) : undefined;
  s.emptyMs = median(s.empties);
  s.emptyMax = s.empties ? Math.max(...s.empties) : undefined;
  s.settledMs = median(s.settled);
  delete s.coming;
  delete s.settled;
  for (const k of ["script", "style", "layout", "task"]) s[k] = +(s[k] * 1000).toFixed(0);
  s.loaf = s.loaf.sort((a, b) => b.dur - a.dur).slice(0, 12);
  const top = (m) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 30));
  s.renders = top(s.renders);
  s.mounts = top(s.mounts);
  s.roots = top(s.roots);
  delete s.rows;
}
const rowsOf = (r) =>
  Object.entries(r.scenarios).map(([name, s]) => ({
    name,
    hops: s.hops,
    "shown p95": s.drawnStats?.p95,
    "shown p99": s.drawnStats?.p99,
    "shown max": s.drawnStats?.max,
    "shown lost": s.drawnStats?.missed,
    "own p99": s.ownStats?.p99,
    "own max": s.ownStats?.max,
    "main p99": s.moving.p99,
    "main max": s.all.max,
    "in ms": s.comingMs,
    "in max": s.comingMax,
    "blank ms": s.blankMs,
    "blank max": s.blankMax,
    "empty ms": s.emptyMs,
    "empty max": s.emptyMax,
    "rest ms": s.settledMs,
    "task/hop": Math.round(s.task / s.hops),
    "script/hop": Math.round(s.script / s.hops),
    "style/hop": Math.round(s.style / s.hops),
    "layout/hop": Math.round(s.layout / s.hops),
    "mount/hop": +(s.added / s.hops).toFixed(1),
    "commit/hop": +(s.commits / s.hops).toFixed(1),
  }));
console.log(`\n${label}: ${chats.length} chats, ${tabsTotal} tabs, ${report.pages} pages, vsync ${vsync}`);
console.table(rowsOf(report));
if (report.scenarios.home) console.table(report.scenarios.home.extra);
if (flag("--compare", "")) {
  const before = JSON.parse(await readFile(flag("--compare", ""), "utf8"));
  console.log(`compared with ${before.label}:`);
  console.table(rowsOf(before));
}
const crossings = await js("window.__crossings ?? []").catch(() => []);
if (crossings.length) {
  const stat = (key) => {
    const all = crossings.map((c) => c[key]).filter((v) => typeof v === "number").sort((a, b) => a - b);
    return { n: all.length, p50: +percentile(all, 0.5).toFixed(1), p95: +percentile(all, 0.95).toFixed(1), max: +(all.at(-1) ?? 0).toFixed(1) };
  };
  report.crossings = { total: crossings.length, pictured: stat("pictured"), crossed: stat("crossed"), end: stat("end") };
  console.log("crossings, ms from their start:", S(report.crossings));
}
for (const [name, entry] of Object.entries(report.scenarios)) if (entry.longBy) console.log(`long frames, ${name}:`, S(entry.longBy));
await writeFile(join(run, "report.json"), JSON.stringify(report, null, 1));
console.log("report:", join(run, "report.json"));
console.log("errors:", report.errors.length, report.errors.slice(0, 6));
process.exitCode = report.errors.length ? 1 : 0;
for (const id of startedRuns) await js(`window.__moveset.b.client.request({method:"run.cancel",conversationId:${S(id)}})`).catch(() => {});
stop();
site.close();
await sleep(800);
if (!keep) await rm(join(run, "data"), { recursive: true, force: true }).catch(() => {});
process.exit(process.exitCode ?? 0);
