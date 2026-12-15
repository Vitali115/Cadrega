// The life of every surface (docs/shell.md, «Pages at rest», «Quanto costa»): how many renderers
// the helper keeps after an ordinary multi-chat session, what each costs, which still draw at rest,
// and whether the long-lived pages grow. Real core, the diagnostic provider only (CADREGA_DEMO=1),
// throwaway data in a temporary folder made by the launcher, the window a check's (shielded, quiet
// at 2 % over the others, never the focus or the person's pointer). Every process measured or
// read is under this script's own shell: never the person's running app.
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/vita-superfici.mjs scene=sessione|soak|schede [label=prima] [out=<folder>]
//        [rest=240] [cycles=24] [keep=1] [bin=target/release/cadrega-shell] [delays=<ms>]
//
// sessione: twelve chats, the first eight with tool tabs (canvas, terminal, files, review, agents,
//   media, a browser tab on a fixture page), turns that leave visual islands (canvas_show and
//   widgets) and diff cards, then the walk: every chat visited with the panel open, its timeline
//   scrolled up and back, Settings opened and closed, the Panoramica opened and closed. Right after,
//   and again after `rest` seconds of nothing: every renderer by its `--cadrega-surface`, each
//   one's footprint, the helper's GPU process; and over 30 s at rest, per page, what it painted
//   (LayerTree events), its styles and layouts, its running animations and frames asked, and each
//   renderer's CPU time.
// soak: the ordinary cycle `cycles` times (a chat and back, the Usage panel open and closed, the
//   image viewer, a turn streaming in front), with the long-lived pages (composer, overlay, notch,
//   faces, activity, preview, settings) read after a forced GC every few cycles: JS heap, DOM
//   nodes, documents, listeners.
// densa: a long-lived workspace's catalogue (640 chats in 82 folders, Orchestra children, Bots: the
//   synthetic rows of the `guscio` chat's riposo-check.mjs, prestazioni/guscio ae9c3ac0), the app at
//   rest: per page the task and script time it spends (Performance.getMetrics) and, for the busiest,
//   a CPU profile that names what runs; again after a turn ended and with Settings closed.
// silenzio: three chats in the pill, each a turn that answers and then says nothing (the diagnostic
//   provider's «silenzio 240 10», packages/core/src/silence.ts): per page the task time over 20 s
//   while the turns are open and not yet silent, then over 30 s once the core says all three silent
//   (their records' `silent`), with the pill's census; the window's own rest is the shell's half.
import { createCheckData, launchShell } from "../check-shell.mjs";
import { CheckProcesses } from "../check-processes.mjs";
import { execFileSync, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connectTo as connectRaw, portOwner } from "./pill-cdp.mjs";
import { DatabaseSync } from "node:sqlite";
import { startBrowserFixtures } from "../browser-fixtures/server.mjs";

/**
 * A page through DevTools, every call bounded: a page whose renderer is gone (a browser tab given
 * back, browser-discard.ts) never answers, and one unanswered call held a whole run (2026-11-26).
 */
const BOUND_MS = 6000;
const bounded = (work, what) => Promise.race([work, delay(BOUND_MS).then(() => Promise.reject(new Error(`${what}: no answer in ${BOUND_MS} ms`)))]);
function connectTo(url) {
  const c = connectRaw(url);
  return { ...c, send: (method, params) => bounded(c.send(method, params), method), evaluate: (expression) => bounded(c.evaluate(expression), "evaluate"), close: () => c.close() };
}
const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const root = resolve(".");
const sceneName = option("scene", "sessione");
const label = option("label", "prima");
const out = resolve(option("out", ".test-data/vita-superfici"), `${sceneName}-${label}`);
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const restSecs = Number(option("rest", "240"));
const cycles = Number(option("cycles", "24"));
// Every delay of the surface policy capped to this many ms (CADREGA_CHECK_SURFACE_DELAYS), as the
// shell and the helper honour it in a shielded check: the real delays are surface-policy.json's.
const delays = option("delays", sceneName === "schede" ? "4000" : "");
mkdirSync(out, { recursive: true });

async function rpc(core, command) {
  const r = await fetch(core.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.error) throw new Error(`${command.method}: ${JSON.stringify(body.error ?? r.status)}`);
  return body.result;
}
async function until(read, what, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read().catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await delay(200);
  }
}
const log = [];
let sayLive;
const say = (text) => {
  const line = `${new Date().toISOString().slice(11, 19)} ${text}`;
  sayLive?.write(line + "\n");
  log.push(line);
  console.log(line);
};

// ── The shell's own tree ──────────────────────────────────────────────────────────────────

const seconds = (time) => {
  const [days, rest] = time.includes("-") ? time.split("-") : ["0", time];
  return Number(days) * 86400 + rest.split(":").reduce((s, part) => s * 60 + Number(part), 0);
};
/**
 * The shell and every process under it, with each renderer's surface. The whole table is read for
 * its parentage and names only (`comm`: the person's running app and its arguments are in it); the
 * full command lines, memory and CPU times only of this shell's own processes, by their PIDs.
 */
function tree(pid) {
  const table = execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,comm="], { encoding: "utf8", maxBuffer: 1 << 26 })
    .trim()
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s/.exec(line))
    .filter(Boolean)
    .map(([, p, pp]) => ({ pid: +p, ppid: +pp }));
  const ids = new Set([pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of table) if (!ids.has(r.pid) && ids.has(r.ppid)) (ids.add(r.pid), (grew = true));
  }
  let own = "";
  try {
    own = execFileSync("/bin/ps", ["-o", "pid=,ppid=,rss=,time=,etime=,command=", "-p", [...ids].join(",")], { encoding: "utf8", maxBuffer: 1 << 24 });
  } catch (error) {
    own = String(error.stdout ?? ""); // a process of the tree gone between the two readings
  }
  return own
    .trim()
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map(([, p, pp, rss, time, etime, command]) => ({ pid: +p, ppid: +pp, rssMb: Math.round(+rss / 1024), cpu: seconds(time), age: seconds(etime), kind: kindOf(command) }))
    .filter((r) => ids.has(r.pid));
}
function kindOf(command) {
  const type = /--type=([\w-]+)/.exec(command)?.[1];
  const surface = /--cadrega-surface=(\S+)/.exec(command)?.[1];
  if (type === "renderer") {
    if (!surface) return "renderer (no surface argument)";
    const q = new URLSearchParams(surface);
    const s = q.get("surface") ?? "?";
    if (s === "island") return `island ${q.get("kind")} ${(q.get("conversation") ?? "").slice(0, 8)} ${(q.get("item") ?? "").slice(0, 8)}`;
    if (s === "tab") return `tab ${(q.get("tab") ?? "").slice(0, 8)} of ${(q.get("conversation") ?? "").slice(0, 8)}`;
    if (s === "chat") return `chat ${(q.get("conversation") ?? "").slice(0, 8)}`;
    return [s, q.get("kind"), q.get("overlay")].filter(Boolean).join(" ");
  }
  if (type === "gpu-process") return "gpu";
  if (type) return `${type}${/--utility-sub-type=([\w.]+)/.exec(command)?.[1] ? ` ${/--utility-sub-type=([\w.]+)/.exec(command)[1].split(".").pop()}` : ""}`;
  if (/cadrega-shell/.test(command)) return "shell";
  if (/core\.mjs|dist\/core/.test(command)) return "core";
  if (/Electron|desktop\/main/.test(command)) return "helper";
  return command.split(/\s/)[0].split("/").pop();
}
/** Each process's footprint, in MB (macOS `footprint`, these processes are ours). */
function footprints(pids, file) {
  if (!pids.length) return {};
  try {
    execFileSync("footprint", ["-j", file, ...pids.map(String)], { stdio: "ignore", timeout: 120_000 });
    const json = JSON.parse(readFileSync(file, "utf8"));
    const result = {};
    for (const p of json.processes ?? []) result[p.pid] = Math.round((p.footprint ?? 0) / 1048576);
    return result;
  } catch (error) {
    say(`footprint failed: ${error.message}`);
    return {};
  }
}

// ── The helper's pages, through its DevTools (its listener checked to be this shell's) ───────

let port, shell;
async function targets() {
  const owner = portOwner(port, shell.pid);
  if (!owner.ours) throw new Error(`port ${port} is not this shell's helper (${owner.pid})`);
  return (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())).filter((t) => t.type === "page" || t.type === "iframe");
}
// A surface's page tidies its address of its query: the helper's word on what it is made for (preload.ts `query`).
const NAME = `(() => { const q = new URLSearchParams((window.cadregaDesktop && window.cadregaDesktop.shell && window.cadregaDesktop.shell.query) || location.search); const s = q.get('surface'); if (document.querySelector('.pl-root')) return 'pill'; if (document.querySelector('.pip-root')) return 'deck'; if (s) return [s, q.get('kind'), q.get('overlay'), (q.get('conversation') || '').slice(0, 8), (q.get('tab') || '').slice(0, 8)].filter(Boolean).join(' '); const b = document.body; return (b && b.className ? 'body.' + String(b.className).split(' ')[0] : '') || location.href.slice(0, 60); })()`;
async function pageName(c, t) {
  return (await c.evaluate(NAME).catch(() => null)) || t.title || t.url.slice(0, 60);
}
/** Per page: what it holds now, after a forced GC if asked. */
async function pagesNow({ gc = false } = {}) {
  const rows = [];
  for (const t of await targets()) {
    if (t.type !== "page") continue;
    const c = connectTo(t.webSocketDebuggerUrl);
    try {
      const name = await pageName(c, t);
      if (gc) await c.send("HeapProfiler.collectGarbage").catch(() => {});
      await c.send("Performance.enable").catch(() => {});
      const m = Object.fromEntries((await c.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
      const dom = await c.send("Memory.getDOMCounters").catch(() => ({}));
      const extra = await c
        .evaluate(`({ canvases: document.querySelectorAll('canvas').length, iframes: document.querySelectorAll('iframe').length, hidden: document.hidden, visibility: document.visibilityState, animations: document.getAnimations().filter((a) => a.playState === 'running').length, tool: [[".media-view","media"],[".wg-view","widgets"],[".files-tab","files"],[".sa-view","agents"],[".canvas-host","canvas"],[".newtab","browser (new tab)"],[".terminal-panel","terminal"]].find(([sel]) => document.querySelector(sel))?.[1] ?? null })`)
        .catch(() => ({}));
      rows.push({ name, url: t.url.replace(/#.*$/, "").slice(0, 160), heapMb: +(m.JSHeapUsedSize / 1048576).toFixed(1), nodes: dom.nodes ?? m.Nodes, documents: dom.documents ?? m.Documents, listeners: dom.jsEventListeners ?? m.JSEventListeners, frames: m.Frames, layoutObjects: m.LayoutObjects, ...extra });
    } catch (error) {
      rows.push({ name: t.title || t.url.slice(0, 60), error: String(error.message ?? error).slice(0, 120) });
    } finally {
      c.close();
    }
  }
  return rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}
/** Over `secs` at rest, per page: paints and layer changes (LayerTree), styles, layouts, frames asked, animations; per process: CPU. */
async function atRest(secs) {
  // Paints and CPU mean something only with the window in sight: waited for, up to 90 s, and said.
  const sightBefore = await awaitSight(90_000);
  const outLines = lines.length;
  const watched = [];
  for (const t of await targets()) {
    if (t.type !== "page") continue;
    const c = connectTo(t.webSocketDebuggerUrl);
    const w = { t, c, painted: 0, changed: 0 };
    try {
      w.name = await pageName(c, t);
      await c.send("Performance.enable");
      w.m = Object.fromEntries((await c.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
      await c
        .evaluate(`(() => { if (window.__vita) { window.__vita.raf = 0; return true; } const v = (window.__vita = { raf: 0 }), ask = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => { v.raf++; return ask(f); }; return true; })()`)
        .catch(() => {});
      watched.push(w);
    } catch {
      c.close();
    }
  }
  // LayerTree's events, counted on each page's own socket.
  for (const w of watched) {
    const ws = w.c;
    await ws.send("LayerTree.enable").catch(() => {});
  }
  // pill-cdp's connection keeps its socket private: listen through a second socket per page.
  const listeners = watched.map((w) => {
    const sock = new WebSocket(w.t.webSocketDebuggerUrl);
    sock.onopen = () => sock.send(JSON.stringify({ id: 1, method: "LayerTree.enable" }));
    sock.onmessage = (event) => {
      const m = JSON.parse(event.data);
      if (m.method === "LayerTree.layerPainted") w.painted++;
      if (m.method === "LayerTree.layerTreeDidChange") w.changed++;
    };
    return sock;
  });
  const before = new Map(tree(shell.pid).map((r) => [r.pid, r]));
  const t0 = Date.now();
  await delay(secs * 1000);
  const wall = (Date.now() - t0) / 1000;
  const after = tree(shell.pid);
  const processes = after
    .map((r) => ({ pid: r.pid, kind: r.kind, cpuPct: +(((r.cpu - (before.get(r.pid)?.cpu ?? r.cpu)) / wall) * 100).toFixed(2) }))
    .sort((a, b) => b.cpuPct - a.cpuPct);
  const pages = [];
  for (const w of watched) {
    try {
      const n = Object.fromEntries((await w.c.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
      const animations = await w.c
        .evaluate("document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a.animationName || a.constructor.name) + '@' + String(a.effect?.target?.className?.baseVal ?? a.effect?.target?.className ?? a.effect?.target?.tagName ?? '').split(' ')[0]).slice(0, 8).join(',')")
        .catch(() => null);
      const raf = await w.c.evaluate("window.__vita ? window.__vita.raf : 0").catch(() => 0);
      pages.push({
        name: w.name,
        paintsPerSec: +(w.painted / wall).toFixed(2),
        layerChangesPerSec: +(w.changed / wall).toFixed(2),
        rafPerSec: +(raf / wall).toFixed(2),
        stylesPerSec: +((n.RecalcStyleCount - w.m.RecalcStyleCount) / wall).toFixed(2),
        layoutsPerSec: +((n.LayoutCount - w.m.LayoutCount) / wall).toFixed(2),
        taskMsPerSec: +(((n.TaskDuration - w.m.TaskDuration) * 1000) / wall).toFixed(2),
        scriptMsPerSec: +(((n.ScriptDuration - w.m.ScriptDuration) * 1000) / wall).toFixed(2),
        animations,
      });
    } catch {}
    w.c.send("LayerTree.disable").catch(() => {});
    w.c.close();
  }
  for (const s of listeners) s.close();
  const wentOut = lines.slice(outLines).some((l) => /the window is out of sight/.test(l));
  const sight = sightBefore === "out of sight" || wentOut ? "OUT OF SIGHT: pages frozen, this reading means nothing" : sightBefore;
  say(`at rest ${secs} s: ${sight}`);
  return { seconds: +wall.toFixed(1), sight, processes, pages: pages.sort((a, b) => b.paintsPerSec + b.taskMsPerSec - (a.paintsPerSec + a.taskMsPerSec)) };
}
/** A page's CPU profile over `secs`: the functions that ran there, by their own time (what keeps it busy). */
async function profileOf(name, secs, file) {
  for (const t of await targets()) {
    if (t.type !== "page") continue;
    const c = connectTo(t.webSocketDebuggerUrl);
    try {
      if ((await pageName(c, t)) !== name) continue;
      await c.send("Profiler.enable");
      await c.send("Profiler.setSamplingInterval", { interval: 500 });
      await c.send("Profiler.start");
      await delay(secs * 1000);
      const { profile } = await c.send("Profiler.stop");
      writeFileSync(file, JSON.stringify(profile));
      const step = (profile.endTime - profile.startTime) / 1000 / Math.max(1, profile.samples.length);
      const self = new Map();
      for (const n of profile.nodes) {
        const f = n.callFrame;
        if (["(idle)", "(program)", "(garbage collector)", "(root)"].includes(f.functionName)) continue;
        const key = `${f.functionName || "(anonymous)"} ${f.url.split("/").pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`;
        self.set(key, (self.get(key) ?? 0) + (n.hitCount ?? 0) * step);
      }
      const busy = [...self].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([what, ms]) => ({ what, ms: +ms.toFixed(1) }));
      const total = +busy.reduce((sum, b) => sum + b.ms, 0).toFixed(1);
      return { name, seconds: secs, busyMs: total, top: busy };
    } finally {
      c.close();
    }
  }
  return { name, missing: true };
}
/** At rest: per page its task time, then a profile of the busiest. */
async function restAndProfile(label, secs = 45) {
  const value = await atRest(secs);
  const busiest = value.pages.filter((p) => p.taskMsPerSec >= 1).sort((a, b) => b.taskMsPerSec - a.taskMsPerSec).slice(0, 4);
  value.profiles = [];
  for (const p of busiest) value.profiles.push(await profileOf(p.name, 12, join(out, `${label}-${p.name.replace(/[^a-z0-9]+/gi, "_")}.cpuprofile`)));
  say(`${label}: ${value.pages.slice(0, 8).map((p) => `${p.name} ${p.taskMsPerSec} ms/s task (${p.scriptMsPerSec} script)`).join("; ")}`);
  say(`${label}: processes ${value.processes.slice(0, 8).map((p) => `${p.kind} ${p.cpuPct}%`).join("; ")}`);
  for (const pr of value.profiles) say(`${label}: profile ${pr.name}: ${pr.busyMs} ms busy in ${pr.seconds} s; ${(pr.top ?? []).slice(0, 6).map((t) => `${t.what} ${t.ms}`).join(" | ")}`);
  return value;
}

/** The pill's page as soon as DevTools lists it: its CPU profile over its first 15 s, and its task time then. */
async function coldPill() {
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    for (const t of await targets().catch(() => [])) {
      if (t.type !== "page") continue;
      const c = connectTo(t.webSocketDebuggerUrl);
      const pill = await c.evaluate("!!document.querySelector('.pl-root') || /overlay=pill/.test(location.search)").catch(() => false);
      if (!pill) {
        c.close();
        continue;
      }
      try {
        await c.send("Performance.enable");
        const m0 = Object.fromEntries((await c.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
        await c.send("Profiler.enable");
        await c.send("Profiler.setSamplingInterval", { interval: 500 });
        await c.send("Profiler.start");
        const t0 = Date.now();
        await delay(15_000);
        const { profile } = await c.send("Profiler.stop");
        const m1 = Object.fromEntries((await c.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
        writeFileSync(join(out, "cold-pill.cpuprofile"), JSON.stringify(profile));
        const wall = (Date.now() - t0) / 1000;
        const value = { seconds: +wall.toFixed(1), taskMsPerSec: +(((m1.TaskDuration - m0.TaskDuration) * 1000) / wall).toFixed(1), scriptMsPerSec: +(((m1.ScriptDuration - m0.ScriptDuration) * 1000) / wall).toFixed(1), stylesPerSec: +((m1.RecalcStyleCount - m0.RecalcStyleCount) / wall).toFixed(1), layoutsPerSec: +((m1.LayoutCount - m0.LayoutCount) / wall).toFixed(1), nodes: m1.Nodes };
        say(`cold pill: ${JSON.stringify(value)}`);
        return value;
      } finally {
        c.close();
      }
    }
    await delay(150);
  }
  return { missing: true };
}
/** What a page's DOM is made of: element counts by class (the first one), and its biggest subtrees. */
async function census(name) {
  for (const t of await targets()) {
    if (t.type !== "page") continue;
    const c = connectTo(t.webSocketDebuggerUrl);
    try {
      if ((await pageName(c, t)) !== name) continue;
      return await c.evaluate(`(() => {
        const by = {};
        for (const el of document.querySelectorAll("*")) { const k = el.tagName.toLowerCase() + (el.classList[0] ? "." + el.classList[0] : ""); by[k] = (by[k] || 0) + 1; }
        const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 25);
        const sub = [...document.querySelectorAll("body *")].map((el) => [el.tagName.toLowerCase() + (el.classList[0] ? "." + el.classList[0] : "") + (el.getAttribute("data-testid") ? "#" + el.getAttribute("data-testid") : ""), el.querySelectorAll("*").length, getComputedStyle(el).display === "none" || el.getClientRects().length === 0]).filter((x) => x[1] > 200).sort((a, b) => b[1] - a[1]).slice(0, 12);
        const cards = [...document.querySelectorAll(".pl-card")];
        return { nodes: document.querySelectorAll("*").length, cards: cards.length, titles: cards.slice(0, 4).map((c) => (c.querySelector(".pl-title, b") || {}).textContent || ""), top, sub };
      })()`);
    } finally {
      c.close();
    }
  }
  return { missing: true };
}

/**
 * Whether the scene's window was in sight, as the helper last said (`the window is in|out of sight`,
 * CADREGA_SHELL_DEBUG): out of sight, the helper freezes every page, and a reading of paints or CPU
 * then means nothing (the session's rules, section 4).
 */
function sightNow() {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /the window is (in|out of) sight/.exec(lines[i]);
    if (m) return m[1] === "in" ? "in sight" : "out of sight";
  }
  return "in sight (nothing said yet)";
}
async function awaitSight(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end && sightNow() === "out of sight") await delay(500);
  return sightNow();
}

/**
 * The shell's level of sight for each page (its `beliefs` line, `sight shown|near|away`) against the
 * helper's (its last `Shell: check: <id>#<gen> sight <level>`), at a look; and whether a renderer
 * whose page is not shown still paints or costs CPU in the 30 s at rest that followed.
 */
function levels(label, rest) {
  const at = lines.findIndex((l) => l.startsWith(`beliefs do-${label}:`));
  if (at < 0) return { missing: true };
  const shell = {};
  for (const entry of lines[at].slice(lines[at].indexOf(": ") + 2).split("; ")) {
    const id = entry.slice(0, entry.indexOf(": "));
    const sight = / sight (shown|near|away)/.exec(entry)?.[1];
    if (id && sight) shell[id] = sight;
  }
  // Every occurrence, wherever in a line: the shell's lines and the helper's share one stream, and
  // one written in the middle of the other is glued to it (seen 2026-11-26).
  const helper = {};
  for (const l of lines.slice(0, at))
    for (const m of l.matchAll(/Shell: check: (\S+?)#\d+ sight (shown|near|away)/g)) helper[m[1]] = m[2];
  const disagree = Object.entries(shell).filter(([id, sight]) => (helper[id] ?? "shown") !== sight).map(([id, sight]) => `${id}: shell ${sight}, helper ${helper[id] ?? "never told"}`);
  // A renderer's kind names its page (kindOf): matched to the shell's ids by their first characters.
  const idOf = (kind) => {
    const island = /^island \S+ \S+ (\w{8})/.exec(kind)?.[1];
    if (island) return Object.keys(shell).find((id) => id.startsWith(`island:${island}`));
    const tab = /^tab (\w{8})/.exec(kind)?.[1];
    if (tab) return Object.keys(shell).find((id) => id.startsWith(`tab:${tab}`));
    return Object.keys(shell).find((id) => id === kind.split(" ")[0]);
  };
  const busy = (rest?.processes ?? [])
    .map((p) => ({ ...p, id: idOf(p.kind) }))
    .filter((p) => p.id && shell[p.id] !== "shown" && p.cpuPct > 0.2)
    .map((p) => `${p.kind} (${shell[p.id]}) ${p.cpuPct}%`);
  const value = { pages: Object.keys(shell).length, levels: Object.fromEntries(["shown", "near", "away"].map((s) => [s, Object.values(shell).filter((x) => x === s).length])), disagree, busyWhileNotShown: busy };
  say(`levels at ${label}: ${JSON.stringify(value).slice(0, 1200)}`);
  return value;
}
/** What Settings' page shows now: its section, and its renderer. */
async function settingsSection() {
  for (const t of await targets()) {
    if (t.type !== "page") continue;
    const c = connectTo(t.webSocketDebuggerUrl);
    try {
      if ((await pageName(c, t)) !== "settings") continue;
      return await c.evaluate(`({ section: document.querySelector('[data-section][aria-current="page"]')?.dataset.section ?? null, kept: localStorage.getItem("cadrega.settings.section") })`);
    } finally {
      c.close();
    }
  }
  return { missing: true };
}
/** How long each kind of page took to show again, from the helper's word (opened or woke → ready). */
function comingBack() {
  const by = {};
  for (const l of lines) {
    const m = /^Shell: check: (\S+?)(?:#\d+)? ready (\d+) ms after it (opened|woke)$/.exec(l);
    if (!m) continue;
    const kind = `${m[1].split(/[:@#]/)[0]} ${m[3]}`;
    (by[kind] ??= []).push(+m[2]);
  }
  return Object.fromEntries(Object.entries(by).map(([k, v]) => {
    v.sort((a, b) => a - b);
    return [k, { n: v.length, median: v[v.length >> 1], min: v[0], max: v.at(-1) }];
  }));
}
/** An app page with the browser's bridge (the composer's), to open and command tabs as the app does. */
async function appPage() {
  for (const t of await targets()) {
    if (t.type !== "page") continue;
    const p = connectTo(t.webSocketDebuggerUrl);
    if (/^(composer|overlay)/.test(await pageName(p, t)) && (await p.evaluate("!!window.cadregaDesktop?.browser?.action").catch(() => false))) return p;
    p.close();
  }
  throw new Error("no app page with the browser's bridge");
}
/** What a crash would leave, read only inside the check's own data (never the person's home): its profile's Crashpad folder. */
function crashEvidence() {
  const list = (dir, deep = 3) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() && deep > 0 ? list(join(dir, e.name), deep - 1).map((x) => `${e.name}/${x}`) : [e.name]));
    } catch {
      return [];
    }
  };
  // Wherever the helper's profile keeps them (Electron: <userData>/Crashpad): anything crash-like in the check's data.
  return { crashpad: list(data, 4).filter((n) => /crash|\.dmp$|minidump/i.test(n)) };
}

/** The renderers by kind with their footprints, and the pages as DevTools has them. */
async function snapshot(name) {
  const rows = tree(shell.pid);
  const prints = footprints(rows.map((r) => r.pid), join(out, `${name}-footprint.json`));
  const procs = rows.map((r) => ({ pid: r.pid, kind: r.kind, rssMb: r.rssMb, footprintMb: prints[r.pid] ?? null, cpuSecs: r.cpu, ageSecs: r.age })).sort((a, b) => String(a.kind).localeCompare(String(b.kind)));
  const renderers = procs.filter((p) => !["shell", "core", "helper", "gpu"].includes(p.kind) && !/^utility|^node$|^zsh|^bash|^esbuild/.test(p.kind));
  const pages = await pagesNow().catch((error) => [{ error: String(error) }]);
  const value = {
    at: new Date().toISOString(),
    renderers: renderers.filter((p) => !/^utility/.test(p.kind)).length,
    renderersFootprintMb: renderers.reduce((s, p) => s + (p.footprintMb ?? 0), 0),
    renderersRssMb: renderers.reduce((s, p) => s + p.rssMb, 0),
    gpuFootprintMb: procs.find((p) => p.kind === "gpu")?.footprintMb ?? null,
    helperFootprintMb: procs.find((p) => p.kind === "helper")?.footprintMb ?? null,
    shellFootprintMb: procs.find((p) => p.kind === "shell")?.footprintMb ?? null,
    processes: procs,
    pages,
  };
  // The tool tabs whose page is open, by kind (a tab page names its kind from its DOM).
  value.tabPages = {};
  for (const p of pages) if (String(p.name).startsWith("tab ") && p.tool !== undefined) value.tabPages[p.tool ?? "other"] = (value.tabPages[p.tool ?? "other"] ?? 0) + 1;
  say(`${name}: tab pages by kind ${JSON.stringify(value.tabPages)}`);
  say(`${name}: ${value.renderers} renderers, ${value.renderersFootprintMb} MB footprint (${value.renderersRssMb} MB RSS); GPU ${value.gpuFootprintMb} MB; helper ${value.helperFootprintMb} MB; shell ${value.shellFootprintMb} MB`);
  for (const p of renderers) say(`   ${String(p.footprintMb ?? "?").padStart(5)} MB  ${String(p.rssMb).padStart(5)} RSS  ${String(Math.round(p.cpuSecs)).padStart(4)} s CPU  ${p.kind}`);
  return value;
}

// ── The world ─────────────────────────────────────────────────────────────────────────────

const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && !["CODEX_HOME", "CLAUDE_CONFIG_DIR", "GROK_HOME", "ANTIGRAVITY_HOME", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"].includes(key)));
const dirOf = mkdtempSync(join(tmpdir(), "cadrega-vita-"));
const data = createCheckData(dirOf),
  cwd = join(dirOf, "workspace"),
  home = join(dirOf, "home");
for (const d of [cwd, home]) mkdirSync(d, { recursive: true });
const places = {
  HOME: home,
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dirOf, "bots"),
  CADREGA_CHATS_DIR: join(dirOf, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dirOf, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dirOf, "claude-accounts"),
  CADREGA_ANTIGRAVITY_ACCOUNTS_DIR: join(dirOf, "antigravity-accounts"),
  CADREGA_IMPORT: "0",
  CADREGA_PROVIDER_VERSIONS: "0",
  CADREGA_DEMO: "1",
  CADREGA_USAGE: "demo",
  CADREGA_USAGE_RATES: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_LOGIN_SHELL: "0",
};
writeFileSync(join(data, "pill.json"), JSON.stringify({ right: 640, top: 150 }));

/**
 * The `guscio` chat's synthetic catalogue (scripts/shell/riposo-check.mjs `seed` on prestazioni/guscio,
 * ae9c3ac0), written before any core opens the data folder: 640 chats in 82 folders, failed ones,
 * Orchestra children and Bots with previews, every one ended. Copied rather than imported: that file
 * runs its own check when loaded, and its branch carries the shell's changes.
 */
function seedCatalogue(folder, count = 640) {
  const ids = Array.from({ length: count }, () => randomUUID());
  const db = new DatabaseSync(join(folder, "cadrega.sqlite"));
  try {
    db.exec("CREATE TABLE conversations(id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL); BEGIN");
    const put = db.prepare("INSERT INTO conversations VALUES (?, ?, ?)");
    const now = Date.now() - 86400000;
    for (const [i, id] of ids.entries()) {
      const where = join(cwd, "project-" + (i % 82));
      mkdirSync(where, { recursive: true });
      const at = now - i * 1000, title = "Diagnostic chat " + i;
      const c = { id, cwd: where, title, provider: "demo", model: "", state: i % 31 === 30 ? "failed" : "completed", runId: null, updatedAt: at, createdAt: at, seen: 1, outcome: 1, permissions: { demo: "ask" } };
      if (i >= 440) {
        const parent = ids[i % 40];
        c.orchestra = { parent, root: parent, depth: 1, key: "work-" + i, context: "new", shown: false, report: { at, startedAt: at - 2000, runId: "run-" + id, turnId: "turn-" + id, status: c.state } };
      } else if (i >= 405) {
        c.bot = { name: title, label: title, description: "Diagnostic bot", shape: "bean", color: "blue" };
        c.preview = { text: "**Result** with a [local title](about:blank) and some `code`.", at };
        if (i >= 411) c.botDeletedAt = at;
      }
      put.run(id, JSON.stringify(c), at);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return ids;
}
const catalogue = sceneName === "densa" ? seedCatalogue(data, Number(option("catalog", "640"))) : [];

// A core of its own first, for the chats and their tabs, then the shell's on the same data.
const first = fork(join(root, "dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...clean, ...places, CADREGA_PORT: "0", CADREGA_DESKTOP_BROWSER: "0" } });
const ready = await new Promise((done, reject) => {
  first.once("message", done);
  first.once("exit", (code) => reject(new Error(`core stopped ${code}`)));
});
const pre = { url: ready.url, token: ready.token };
// Chat by chat (Activity), as superfici-check walks: grouped by project, the twelve chats of one folder are one step.
await rpc(pre, { method: "sidebar.apply", ops: [{ type: "view.set", view: { groupBy: "status", metadata: false } }] }).catch((e) => say(`sidebar: ${e.message}`));
// A page an agent showed that never stops moving: a CSS animation and a WebGL loop, as a widget may be
// (the demo's `widget replay`, CADREGA_WIDGET_REPLAY). Nothing from the network.
const replay = join(dirOf, "widget-animato.json");
writeFileSync(replay, JSON.stringify({ args: { title: "Animated", html: `<!doctype html><html><head><style>body{margin:0;font:14px system-ui;color:#ddd}.w{padding:16px}.spin{width:60px;height:60px;border-radius:12px;background:#5b9bff;animation:s 1.2s linear infinite}@keyframes s{to{transform:rotate(360deg)}}canvas{display:block;margin-top:12px}</style></head><body><div class="w"><h1>Always moving</h1><div class="spin"></div><canvas id="g" width="440" height="420"></canvas></div><script>const c=document.getElementById('g'),gl=c.getContext('webgl');if(gl){const r=(t)=>{gl.clearColor(0.2+0.2*Math.sin(t/400),0.3,0.5,1);gl.clear(gl.COLOR_BUFFER_BIT);requestAnimationFrame(r)};requestAnimationFrame(r)}</script></body></html>` } }));
const chats = [];
const COUNT = sceneName === "sessione" ? 12 : sceneName === "soak" || sceneName === "schede" || sceneName === "media" ? 4 : sceneName === "scarto" ? 9 : sceneName === "silenzio" ? 3 : 2;
for (let i = COUNT; i >= 1; i--) chats.unshift((await rpc(pre, { method: "conversation.create", title: `Chat ${String(i).padStart(2, "0")}`, cwd, provider: "demo", permissions: { demo: "ask" } })).id);
const apply = (ops) => rpc(pre, { method: "workspace.apply", ops, clientId: "vita-superfici", seq: Date.now() * 1000 + Math.floor(Math.random() * 1000) });
// The tool tabs: two per chat in the first eight, each kind the panel has; a browser tab (a new tab) in four.
// No Terminal (a PTY) nor Review (git): the check's core starts no process (packages/core/src/check-core.cjs).
const TOOLS = [["canvas", "files"], ["agents", "media"], ["canvas", "agents"], ["files", "media"], ["canvas", "media"], ["agents", "files"], ["media", "canvas"], ["files", "agents"]];
const galleryTabs = { media: randomUUID(), widgets: randomUUID() };
if (sceneName === "schede" || sceneName === "media") {
  // A Media tab and a Widget tab in the first chat, for a real close and reopen of each.
  for (const [tool, id] of Object.entries(galleryTabs)) await apply([{ type: "tool.open", owner: chats[0], tool, id }]).catch((e) => say(`tool.open ${tool}: ${e.message}`));
}
if (sceneName === "sessione") {
  for (let i = 0; i < 8; i++) {
    for (const tool of TOOLS[i]) await apply([{ type: "tool.open", owner: chats[i], tool, id: randomUUID() }]).catch((e) => say(`tool.open ${tool}: ${e.message}`));
    if (i % 2 === 0) await apply([{ type: "tab.new", owner: chats[i], id: randomUUID() }]).catch((e) => say(`tab.new: ${e.message}`));
  }
}
first.kill("SIGTERM");
await new Promise((done) => first.once("exit", done));

// ── The window's script ───────────────────────────────────────────────────────────────────

const go = (name) => writeFileSync(join(dirOf, `go-${name}`), "");
const sync = (name) => [`beliefs do-${name}`, `await ${join(dirOf, `go-${name}`)}`];
const X = 520, Y = 480; // over the timeline, the panel open beside it
const visit = ["key ctrl-cmd-right", "wait 2200", `wheel ${X} ${Y} 0 900`, "wait 900", `wheel ${X} ${Y} 0 900`, "wait 900", `wheel ${X} ${Y} 0 -1800`, "wait 1600"];
let input;
if (sceneName === "sessione") {
  input = [
    "wait 9000",
    ...sync("ready"),
    // The panel beside the chat, then every chat visited (its tabs, its islands scrolled through).
    "key shift-cmd-b", "wait 2500",
    // A press on the page an agent showed at the chat's end (the animated one): it is the person's now (pinned).
    `click ${X} ${Y}`, "wait 1200", "key escape", "wait 600",
    ...Array.from({ length: COUNT }, () => visit).flat(),
    // Settings opened on Voice (its orb) and closed; Settings opened again on Orchestra and closed; the Panoramica.
    ...sync("settings-voice"), "wait 3000", "key escape", "wait 1500",
    ...sync("settings-orchestra"), "wait 3000", "key escape", "wait 1500",
    "key ctrl-cmd-up", "wait 3500", "key escape", "wait 2500",
    // Half the chats again, the other way.
    ...Array.from({ length: 6 }, () => ["key ctrl-cmd-left", "wait 1500"]).flat(),
    "wait 4000",
    ...sync("after"),
    `wait ${restSecs * 1000}`,
    ...sync("rest"),
    // Settings opened anew with no section named: the page shows the one it was left on.
    "key cmd-,", "wait 3000", ...sync("settings-anew"), "key escape", "wait 1500",
    "wait 1000",
  ];
} else if (sceneName === "media") {
  // The Media tab in front, then its chat left until its page is away (hidden: Chromium freezes only
  // a hidden page), frozen there while pictures arrive, resumed, then its chat back in front.
  // Two chats away: the chat beside the one in front is read ahead (`near`, its window shown).
  input = ["wait 9000", ...sync("ready"), "wait 3000", ...sync("watch"), "key ctrl-cmd-right", "wait 2500", "key ctrl-cmd-right", "wait 15000", ...sync("away"), "key ctrl-cmd-left", "wait 2500", "key ctrl-cmd-left", "wait 3000", ...sync("front"), "wait 1000"];
} else if (sceneName === "schede") {
  input = [
    "wait 9000",
    ...sync("ready"),
    // The panel is open already (the chat has tabs): its tab in front shows.
    "wait 3000", ...sync("set"),
    // Away two chats for longer than the delays (capped by `delays=`): the tab pages closed.
    "key ctrl-cmd-right", "wait 2500", "key ctrl-cmd-right", "wait 15000", ...sync("away"),
    "key ctrl-cmd-left", "wait 2500", "key ctrl-cmd-left", "wait 5000", ...sync("back"),
    `picture ${join(out, "schede-end.png")}`, "key cmd-q",
  ];
} else if (sceneName === "scarto") {
  input = [
    "wait 9000",
    ...sync("ready"),
    // Every chat's browser tab shown in turn, then a chat with no tab, where the window stays.
    "key shift-cmd-b", "wait 2500",
    ...Array.from({ length: COUNT - 1 }, () => ["key ctrl-cmd-right", "wait 2500"]).flat(),
    "key ctrl-cmd-right", "wait 2000",
    ...sync("walked"),
    // The pages left behind given back (the delays capped by `delays=`); each phase of the scene's
    // answers under the 120 s the shell's script waits for one.
    "wait 30000", ...sync("discarded"),
    "wait 20000", ...sync("still"),
    // Back through every chat: the discarded pages are shown again.
    ...Array.from({ length: COUNT - 1 }, () => ["key ctrl-cmd-left", "wait 3000"]).flat(),
    ...sync("back"),
    "wait 1000",
  ];
} else if (sceneName === "silenzio") {
  input = ["wait 9000", ...sync("ready"), ...sync("open"), ...sync("silent"), "wait 1000"];
} else if (sceneName === "densa") {
  input = [
    "wait 9000",
    ...sync("ready"),
    "wait 20000", ...sync("fresh"),
    ...sync("working"),
    ...sync("ended"),
    ...sync("settings"), "wait 2500", "key escape", "wait 15000", ...sync("settings-closed"),
    "wait 1000",
  ];
} else {
  input = [
    "wait 9000",
    ...sync("ready"),
    ...Array.from({ length: cycles }, (_, i) => [
      "key ctrl-cmd-right", "wait 1500", "key ctrl-cmd-left", "wait 1500",
      // The pages an agent showed scrolled away and back: islands closed and opened again.
      `wheel ${X} ${Y} 0 900`, "wait 700", `wheel ${X} ${Y} 0 -900`, "wait 900",
      "press sb-usage|tb-usage", "wait 1200", "press sb-usage|tb-usage", "wait 900",
      "viewer", "wait 1200", "key escape", "wait 900",
      "key cmd-,", "wait 1500", "key cmd-,", "wait 600", "key escape", "wait 900",
      ...(i % 4 === 3 ? sync(`cycle-${i + 1}`) : []),
    ]).flat(),
    // At rest, then at rest with the composer's field holding the keyboard (its caret blinks).
    "wait 3000", ...sync("quiet"),
    "click 640 902", "wait 1500", ...sync("focused"),
    "wait 1000",
  ];
}
const totalSecs = Math.ceil(sceneName === "sessione" ? 9 + 2.5 + 2 + COUNT * 7 + 18 + 9 + 4 + restSecs + 300 : sceneName === "densa" || sceneName === "scarto" || sceneName === "schede" || sceneName === "media" || sceneName === "silenzio" ? 900 : 9 + cycles * 15 + 300);

port = 9400 + Math.floor(Math.random() * 400);
const coreFile = join(dirOf, "core.txt");
const owned = new CheckProcesses();
shell = launchShell(bin, ["--chat", chats[0], "--shot", join(out, `${sceneName}-end.png`), String(totalSecs), "--input", input.join("; "), "--", "--use-mock-keychain", `--remote-debugging-port=${port}`], {
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    ...clean,
    ...places,
    CADREGA_ROOT: root,
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_SHELL_CORE_FILE: coreFile,
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_SHELL_QUIET: "0.02",
    CADREGA_SHELL_PICTURE: "0.9999",
    CADREGA_SHELL_CHECK: "1",
    CADREGA_SHELL_SIZE: "1450x950",
    CADREGA_ISLAND_LOG: "1",
    CADREGA_SHELL_DEBUG: "1",
    CADREGA_WIDGET_REPLAY: replay,
    ...(delays ? { CADREGA_CHECK_SURFACE_DELAYS: delays } : {}),
  },
});
owned.record(shell);
say(`shell PID ${shell.pid}, ${COUNT} chats, script of ${input.length} steps, at most ${totalSecs} s`);
const lines = [];
// The shell's and the helper's lines as they come, for a run that does not end (read while it runs).
const live = createWriteStream(join(out, "shell.live.log"));
sayLive = createWriteStream(join(out, "scene.live.log"));
let partial = "";
const hooks = new Map();
// The steps the shell reached, so a wait asked after its line came is answered at once.
const fired = new Set();
// The commit is the runner's word (`commit=`): this scene starts no git.
const result = { scene: sceneName, label, commit: option("commit", ""), chats, snapshots: {}, rest: {}, soak: [] };
shell.stderr.on("data", (chunk) => {
  const text = partial + chunk;
  const split = text.split("\n");
  partial = split.pop() ?? "";
  for (const line of split) {
    lines.push(line);
    live.write(line + "\n");
    const h = /^beliefs do-([a-z0-9-]+): /.exec(line);
    if (h) {
      fired.add(h[1]);
      hooks.get(h[1])?.();
    }
  }
});
const gone = new Promise((done) => shell.once("exit", done));
// A step the script reaches, or the shell gone first (a refusal, a crash): never a wait for good.
const when = (name) => Promise.race([new Promise((done) => (fired.has(name) ? done() : hooks.set(name, done))), gone.then((code) => { throw new Error(`the shell ended (${code}) before ${name}`); })]);
let fixtures;
try {
  const core = await until(async () => {
    if (!existsSync(coreFile)) return undefined;
    const [url, token] = readFileSync(coreFile, "utf8").trim().split("\n");
    await rpc({ url, token }, { method: "bootstrap" });
    return { url, token };
  }, "the shell's core", 60_000);
  await until(async () => portOwner(port, shell.pid).ours || undefined, `the helper's DevTools on ${port}`, 40_000);
  // densa: the pill from its first moments (a cold start's burst), profiled for 15 s.
  const cold = sceneName === "densa" ? coldPill() : undefined;
  await when("ready");
  const run = (chat, text) => rpc(core, { method: "run.start", conversationId: chat, text, selection: { provider: "demo", model: "" } });
  const busy = async () => (await rpc(core, { method: "bootstrap" })).conversations.some((c) => chats.includes(c.id) && ["running", "approval", "cancelling"].includes(c.state));
  if (sceneName === "sessione") {
    // Browser pages in four chats (the fixture server's), through an app page's own bridge.
    fixtures = await startBrowserFixtures();
    let c;
    for (const t of await targets()) {
      if (t.type !== "page") continue;
      const p = connectTo(t.webSocketDebuggerUrl);
      if (/^(composer|overlay)/.test(await pageName(p, t)) && (await p.evaluate("!!window.cadregaDesktop?.browser?.action").catch(() => false))) {
        c = p;
        break;
      }
      p.close();
    }
    if (c) {
      for (const chat of [chats[0], chats[2], chats[4], chats[6]])
        await c.evaluate(`window.cadregaDesktop?.browser?.action({ conversationId: ${JSON.stringify(chat)}, cwd: "" }, { action: "open", url: ${JSON.stringify(`${fixtures.url}?tab=${chat.slice(0, 4)}`)}, newTab: true }).then(() => true, (e) => String(e))`).then((r) => r !== true && say(`browser open: ${r}`)).catch((e) => say(`browser open: ${e.message}`));
      c.close();
    } else say("no app page found to open browser tabs from");
    // Turns that leave islands: canvas_show and widgets (visual), file changes (diff cards), pictures.
    // Islands from `widget` (show_widget, its page written as the agent writes it), diff cards from `stress 2`
    // (file changes), pictures from `images`. Not `visuals`: its last widget is compiled by esbuild, a
    // process the check's core refuses (as it refuses a PTY or git).
    const TURNS = [["widget", "widget replay"], ["stress 2"], ["widget", "widget"], ["images", "widget"], ["stress 2", "widget"], ["widget"], ["images"], ["stress 2"], ["ciao"], ["widget", "widget"], ["ciao"], ["stress 2"]];
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < COUNT; i++) if (TURNS[i][round]) await run(chats[i], TURNS[i][round]).catch((e) => say(`run ${TURNS[i][round]} in ${i + 1}: ${e.message}`));
      await until(async () => !(await busy()), "the turns' end", 120_000).catch(() => say("turns still running after two minutes"));
    }
    say("turns done; the walk starts");
    // Settings on a section, as a control far from it asks (main.tsx `setSettingsOpener`).
    const settings = async (section) => {
      for (const t of await targets()) {
        if (t.type !== "page") continue;
        const p = connectTo(t.webSocketDebuggerUrl);
        const name = await pageName(p, t);
        if (name.startsWith("composer")) {
          await p.evaluate(`window.cadregaDesktop.shell.request({ action: "settings.open", section: ${JSON.stringify(section)} }).then(() => true, (e) => String(e))`).then((r) => r !== true && say(`settings ${section}: ${r}`)).catch((e) => say(`settings ${section}: ${e.message}`));
          p.close();
          return;
        }
        p.close();
      }
      say(`settings ${section}: no composer page`);
    };
    when("settings-voice").then(() => settings("voice")).then(() => go("settings-voice")).catch(() => {});
    when("settings-orchestra").then(() => settings("orchestra")).then(() => go("settings-orchestra")).catch(() => {});
    go("ready");
    await when("after");
    result.snapshots.after = await snapshot("after");
    result.rest.after = await atRest(30);
    result.levels = { after: levels("after", result.rest.after) };
    go("after");
    await when("rest");
    result.snapshots.rest = await snapshot("rest");
    result.rest.rest = await atRest(30);
    result.levels.rest = levels("rest", result.rest.rest);
    go("rest");
    await when("settings-anew");
    result.settingsAnew = await settingsSection();
    say(`settings opened anew: ${JSON.stringify(result.settingsAnew)}`);
    go("settings-anew");
    result.comingBack = comingBack();
    say(`coming back: ${JSON.stringify(result.comingBack)}`);
  } else if (sceneName === "media") {
    // A Media tab in front, its page frozen by this scene (as the helper freezes every page while the
    // window is out of sight) while pictures arrive, then resumed: does it show them, and does it ask
    // the list again (chatMedia.ts `useWoken`)?
    go("ready");
    await when("watch");
    let target;
    for (const t of await targets()) {
      if (t.type !== "page") continue;
      const c = connectTo(t.webSocketDebuggerUrl);
      const has = await c.evaluate("!!document.querySelector('.media-view')").catch(() => false);
      c.close();
      if (has) { target = t; break; }
    }
    if (!target) throw new Error("no Media page");
    const counts = async () => {
      const c = connectTo(target.webSocketDebuggerUrl);
      try {
        // `cards`: the pictures the tab lists, «Tutti»'s count (the gallery mounts only the rows near the view).
        return await c.evaluate(`({ cards: Number(document.querySelector('.media-view .gl-segment-count')?.textContent ?? 0), visibility: document.visibilityState, tab: new URLSearchParams(window.cadregaDesktop.shell.query).get('tab') })`);
      } finally {
        c.close();
      }
    };
    const tab = (await counts()).tab;
    await rpc(core, { method: "workspace.apply", ops: [{ type: "tab.select", owner: chats[0], tabId: tab }], clientId: "vita-superfici", seq: Date.now() * 1000 }).catch((e) => say(`tab.select: ${e.message}`));
    await delay(3000);
    const seen = { lists: 0, coreMedia: 0 };
    let id = 10;
    const sock = new WebSocket(target.webSocketDebuggerUrl);
    const ask = (method, params = {}) => sock.send(JSON.stringify({ id: ++id, method, params }));
    await new Promise((done) => (sock.onopen = done));
    sock.onmessage = (event) => {
      const m = JSON.parse(event.data);
      if (m.method === "Network.requestWillBeSent" && /media\.list/.test(m.params.request.postData ?? "")) seen.lists++;
    };
    ask("Network.enable");
    const core$ = new WebSocket(`${core.url.replace(/^http/, "ws")}/events?token=${encodeURIComponent(core.token)}&conversationId=&client=vita-probe&leases=1`);
    core$.onmessage = (event) => /"type":"media"/.test(String(event.data)) && seen.coreMedia++;
    result.mediaFront = { ...(await counts()), sight: sightNow() };
    go("watch");
    // Away now: hidden and throttled by the helper; frozen by this scene as the window's freeze does.
    await when("away");
    result.mediaAway = await counts();
    ask("Page.setWebLifecycleState", { state: "frozen" });
    await delay(500);
    const before = seen.lists;
    await run(chats[0], "images").catch((e) => say(`run images: ${e.message}`));
    await until(async () => !(await busy()), "the turn's end", 60_000).catch(() => say("turn still running"));
    await delay(1500);
    result.mediaFrozen = { listsWhileFrozen: seen.lists - before, coreMediaPushes: seen.coreMedia };
    ask("Page.setWebLifecycleState", { state: "active" });
    await delay(3000);
    // Still hidden: it read its list again on `resume` alone.
    result.mediaResumed = { ...(await counts()), listsAfterResume: seen.lists - before - result.mediaFrozen.listsWhileFrozen };
    go("away");
    await when("front");
    result.mediaShown = { ...(await counts()), lists: seen.lists, sight: sightNow() };
    say(`media in front ${JSON.stringify(result.mediaFront)}; away ${JSON.stringify(result.mediaAway)}; frozen while pictures came ${JSON.stringify(result.mediaFrozen)}; resumed, hidden ${JSON.stringify(result.mediaResumed)}; shown again ${JSON.stringify(result.mediaShown)}`);
    sock.close();
    core$.close();
    go("front");
  } else if (sceneName === "schede") {
    for (let i = 0; i < 3; i++) {
      await run(chats[0], "images");
      await until(async () => !(await busy()), "the image turn's end");
    }
    // Enough different widgets to scroll the grid and identify the detail after reopening it.
    for (let i = 1; i <= 8; i++) {
      const title = `Latency ${i}`;
      writeFileSync(replay, JSON.stringify({ deltas: [], args: { title, html: `<!doctype html><h1>${title}</h1>` } }));
      await run(chats[0], "widget replay");
      await until(async () => !(await busy()), "the widget turn's end");
    }
    go("ready");
    await when("set");
    const views = { media: ".media-view", widgets: ".wg-view" };
    // Both tabs are the gallery (docs/galleria.md), the same markup under their root. Its view, read
    // back: the segment chosen and the counts (media), the search typed and whether the filter is set
    // (widgets: the scope), the cell's side, the proportions, the captions, the item open, the place.
    const read = (root) => `(() => { const g = document.querySelector(${JSON.stringify(`${root} .gl-root`)}); if (!g || g.querySelector('.gl-sizer.is-moving')) return null; const el = g.querySelector('.gl-scroller'); const tile = g.querySelector('.gl-tiles > .gl-tile'); const seg = [...g.querySelectorAll('.gl-segment')]; const filter = [...g.querySelectorAll('.gl-view-capsule .gl-icon-button[aria-haspopup]')].find((b) => b.getAttribute('aria-label') !== 'Altro'); const detail = g.querySelector('.gl-detail'); return { counts: seg.map((b) => b.querySelector('.gl-segment-count')?.textContent ?? '').join('/'), cards: g.querySelectorAll('.gl-tiles > .gl-tile').length, shown: g.querySelector('.gl-end')?.textContent ?? null, filter: seg.findIndex((b) => b.getAttribute('aria-checked') === 'true'), filtered: filter ? filter.classList.contains('is-marked') : null, scope: filter?.getAttribute('aria-label') ?? null, typed: g.querySelector('.gl-search input')?.value ?? null, cell: tile ? Math.round(tile.getBoundingClientRect().width) : null, proportions: g.querySelector('.gl-sizer.is-square') ? 'square' : g.querySelector('.gl-sizer') ? 'fit' : null, captions: !!g.querySelector('.gl-caption'), open: detail && !detail.hidden ? detail.getAttribute('aria-label') : null, top: el ? Math.round(el.scrollTop) : null, max: el ? el.scrollHeight - el.clientHeight : null }; })()`;
    const READ = { media: read(views.media), widgets: read(views.widgets) };
    const inGallery = (root, body) => `(() => { const g = document.querySelector(${JSON.stringify(`${root} .gl-root`)}); if (!g) return false; ${body} return true; })()`;
    // The gallery's own view, the same in both tabs: one step larger (room to scroll),
    // square, captions on («…» › «Mostra metadati»), scrolled, then the item at the view's middle opened.
    const GALLERY = (root) => [
      inGallery(root, `g.querySelector('.gl-zoom button[aria-label="Riquadri più grandi"]')?.click();`),
      inGallery(root, `g.querySelector('.gl-shape-button')?.click();`),
      inGallery(root, `g.querySelector('.gl-view-capsule button[aria-label="Altro"]')?.click();`),
      inGallery(root, `[...document.querySelectorAll('[role="menuitemcheckbox"]')].find((b) => b.textContent.includes('Mostra metadati'))?.click();`),
      inGallery(root, `const el = g.querySelector('.gl-scroller'); if (el) el.scrollTop = Math.min(160, el.scrollHeight - el.clientHeight);`),
      inGallery(root, `const el = g.querySelector('.gl-scroller').getBoundingClientRect(); const mid = el.top + el.height / 2; const tile = [...g.querySelectorAll('.gl-tile')].sort((a, b) => Math.abs(a.getBoundingClientRect().top - mid) - Math.abs(b.getBoundingClientRect().top - mid))[0]; tile?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));`),
    ];
    const STEPS = {
      // «Agente» (no kind chosen: a kind of three would leave too few pictures to scroll), then the gallery's view.
      media: [inGallery(views.media, `const s = [...g.querySelectorAll('.gl-segment')]; s[s.length - 1]?.click();`), ...GALLERY(views.media)],
      widgets: [
        inGallery(views.widgets, `const i = g.querySelector('.gl-search input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'Latency'); i.dispatchEvent(new Event('input', { bubbles: true }));`),
        inGallery(views.widgets, `g.querySelector('.gl-view-capsule button[aria-label^="Mostra i widget di:"]')?.click();`),
        inGallery(views.widgets, `[...document.querySelectorAll('[role="menuitemcheckbox"]')].find((b) => b.textContent.trim() === 'Questa chat')?.click();`),
        ...GALLERY(views.widgets),
      ],
    };
    const select = (kind) => rpc(core, { method: "workspace.apply", ops: [{ type: "tab.select", owner: chats[0], tabId: galleryTabs[kind] }], clientId: "vita-superfici", seq: Date.now() * 1000 });
    /** The tab page that shows a kind's view, and its tab's short id. */
    const pageOf = async (kind) => {
      for (const t of await targets()) {
        if (t.type !== "page") continue;
        const c = connectTo(t.webSocketDebuggerUrl);
        const has = await c.evaluate(`!!document.querySelector(${JSON.stringify(views[kind])})`).catch(() => false);
        if (has) return { c, name: await pageName(c, t) };
        c.close();
      }
      return null;
    };
    const before = {}, after = {}, pages = {};
    const tabRenderers = () => tree(shell.pid).filter((r) => r.kind.startsWith("tab ")).map((r) => `${r.pid} ${r.kind}`);
    for (const kind of ["media", "widgets"]) {
      // A parked tab can answer DevTools while its layout animations wait for a frame. Drive and
      // measure the live gallery with its tab in front, as during an ordinary interaction.
      await select(kind);
      let p = await until(() => pageOf(kind), `the ${kind} tab's page`, 20_000);
      // Opened before the turns, the page may not list what they made yet (its content is not the
      // test): loaded once more, then its view set.
      await p.c.evaluate("location.reload(), true").catch(() => {});
      p.c.close();
      await delay(3000);
      p = await until(() => pageOf(kind), `the ${kind} tab's page reloaded`, 20_000);
      try {
        const initial = await until(async () => {
          const v = await p.c.evaluate(READ[kind]);
          return v?.cell && v;
        }, `the ${kind} gallery's initial layout`, 10_000);
        for (const step of STEPS[kind]) {
          if (!(await p.c.evaluate(step))) throw new Error(`${kind}: gallery root missing`);
          // Past the gallery's motion (a size step's spring, 620 ms; an item's flight, 250 ms).
          await delay(800);
        }
        const v = await until(() => p.c.evaluate(READ[kind]), `the ${kind} gallery's settled layout`, 10_000);
        before[kind] = v;
        const filterSet = kind === "media" ? v.filter === 2 : v.filtered && v.scope.endsWith("Questa chat") && v.typed === "Latency";
        if (!filterSet || v.cell <= initial.cell || v.proportions !== "square" || !v.captions || !v.open || v.top <= 0) {
          throw new Error(`${kind}: failed to set a scrollable gallery view and open its detail (${JSON.stringify(v)}, initial cell ${initial.cell})`);
        }
        pages[kind] = p.name;
      } finally {
        p.c.close();
      }
    }
    result.tabsBefore = { views: before, pages, renderers: tabRenderers() };
    say(`tab views set: ${JSON.stringify(result.tabsBefore)}`);
    go("set");
    await when("away");
    result.tabsAway = tabRenderers();
    say(`tab pages while away: ${JSON.stringify(result.tabsAway)}`);
    go("away");
    await when("back");
    for (const kind of ["media", "widgets"]) {
      await select(kind);
      const p = await until(() => pageOf(kind), `the ${kind} tab's page again`, 20_000);
      try {
        await delay(1500);
        after[kind] = await p.c.evaluate(READ[kind]);
      } finally {
        p.c.close();
      }
    }
    result.tabsAfter = { views: after, renderers: tabRenderers() };
    // The view only: what the person set and where they were, not what the page lists.
    const view = (v) => v && { filter: v.filter, filtered: v.filtered, scope: v.scope, typed: v.typed, cell: v.cell, proportions: v.proportions, captions: v.captions, open: v.open, top: v.top };
    result.tabsSame = Object.fromEntries(["media", "widgets"].map((k) => [k, !!before[k] && JSON.stringify(view(before[k])) === JSON.stringify(view(after[k]))]));
    say(`tab views back: ${JSON.stringify(result.tabsAfter)}; same: ${JSON.stringify(result.tabsSame)}`);
    if (result.tabsBefore.renderers.length !== 2 || result.tabsAway.length || result.tabsAfter.renderers.length !== 2 || result.tabsAfter.renderers.some((r) => result.tabsBefore.renderers.includes(r))) {
      throw new Error("Media and Widget tab renderers did not both close and reopen");
    }
    if (!Object.values(result.tabsSame).every(Boolean)) throw new Error("Media or Widget gallery view changed after reopening");
    go("back");
  } else if (sceneName === "scarto") {
    fixtures = await startBrowserFixtures();
    const app = await appPage();
    for (const chat of chats.slice(0, COUNT - 1))
      await app.evaluate(`window.cadregaDesktop.browser.action({ conversationId: ${JSON.stringify(chat)}, cwd: "" }, { action: "open", url: ${JSON.stringify(`${fixtures.url}?tab=`)} + ${JSON.stringify(chat.slice(0, 4))}, newTab: true }).then(() => true, (e) => String(e))`).then((r) => r !== true && say(`browser open: ${r}`));
    // Every page live, none given back yet: the memory before.
    await delay(2000);
    result.snapshots.opened = await snapshot("opened");
    // Two of the pages that will be left behind first hold what only the page itself knows: a field
    // filled by its own script (as autofill or a page would: nothing of Cadrega's marks it) and a
    // beforeunload listener. The discard asks each page first (browser-discard.ts `askPage`): these
    // two must stay, said by the helper's check line with the page's own answer. Set now, before
    // any surface shows them: a page a surface keeps resting freezes with the window out of sight.
    result.question = {};
    for (const [i, how] of [[0, "input"], [1, "beforeunload"]]) {
      const mark = chats[i].slice(0, 4);
      const t = (await targets()).find((x) => x.type === "page" && x.url.includes(`tab=${mark}`));
      const tab = (await app.evaluate(`window.cadregaDesktop.browser.action({ conversationId: ${JSON.stringify(chats[i])}, cwd: "" }, { action: "tabs" }).then((tabs) => tabs.map((t) => t.id))`).catch(() => []))[0];
      const entry = (result.question[how] = { tab: tab?.slice(0, 8) ?? null, set: null });
      if (!t) {
        entry.set = "no page found";
        continue;
      }
      const c = connectTo(t.webSocketDebuggerUrl);
      try {
        entry.set = await c.evaluate(
          how === "input"
            ? `(() => { const f = document.createElement('input'); document.body.appendChild(f); f.value = 'bozza'; return f.value === 'bozza'; })()`
            : `(() => { window.addEventListener('beforeunload', (e) => e.preventDefault()); return true; })()`,
        );
      } catch (error) {
        entry.set = String(error.message ?? error).slice(0, 120);
      } finally {
        c.close();
      }
    }
    say(`pages holding something of their own: ${JSON.stringify(result.question)}`);
    go("ready");
    await when("walked");
    const crashes0 = crashEvidence();
    result.snapshots.walked = await snapshot("walked");
    const pages0 = (await targets()).filter((t) => t.type === "page" && /^http:\/\/127\.0\.0\.1/.test(t.url) && !t.url.includes(core.url.split(":").pop())).length;
    go("walked");
    // The pages given back: the helper says each (browser-host.ts `discard`), and why the others stay.
    const given = () => lines.filter((l) => /^Browser: tab \S+ gives its page back/.test(l));
    await when("discarded");
    // Eight pages: the four most recently shown kept, one more still surfaced (the chat read ahead
    // beside the one in front keeps its tab's surface), so three old enough; less the two that
    // answer they hold something: one given back (three in every run before the question).
    await until(async () => given().length >= COUNT - 1 - 4 - 1 - 2 || undefined, "the discards", 40_000).catch(() => say(`discards so far: ${given().length}`));
    result.kept = lines.filter((l) => /^Browser: check: tab \S+ kept live/.test(l));
    for (const entry of Object.values(result.question)) {
      entry.kept = entry.tab ? (result.kept.find((l) => l.includes(`tab ${entry.tab} kept live`))?.replace(/^.*kept live: /, "") ?? null) : null;
      entry.discarded = entry.tab ? given().some((l) => l.includes(`tab ${entry.tab} gives`)) : null;
    }
    say(`the pages' own answers: ${JSON.stringify(result.question)}`);
    say(`kept live: ${result.kept.join(" | ").slice(0, 800)}`);
    result.discards = given();
    result.snapshots.discarded = await snapshot("discarded");
    const crashes1 = crashEvidence();
    result.crash = {
      crashpadBefore: crashes0.crashpad, crashpadAfter: crashes1.crashpad,
      gone: lines.filter((l) => /Gone \{ id: "tab:/.test(l)),
      faultLines: lines.filter((l) => /crash|Crash|segfault|SIGSEGV|SIGTRAP|minidump|killed|Page process ended/.test(l) && !/^Browser: tab \S+ gives its page back/.test(l)).slice(0, 20),
      tabErrors: await app.evaluate(`Promise.all(${JSON.stringify(chats.slice(0, COUNT - 1))}.map((c) => window.cadregaDesktop.browser.action({ conversationId: c, cwd: "" }, { action: "tabs" }).then((tabs) => tabs.map((t) => ({ id: t.id, error: t.error ?? null, url: t.url }))))).then((all) => all.flat())`),
      pagesBefore: pages0,
    };
    say(`discards: ${result.discards.length}; crash evidence: ${JSON.stringify(result.crash).slice(0, 1500)}`);
    go("discarded");
    // No reload behind the scenes: 20 s more (the script's wait), the renderers stay as few.
    await when("still");
    result.snapshots.stillDiscarded = await snapshot("still-discarded");
    // An agent-like command on a discarded tab (the bridge's own road): it loads, then acts.
    const tabsNow = result.crash.tabErrors;
    const goneId = result.discards[0] && tabsNow.find((t) => result.discards[0].includes(t.id.slice(0, 8)))?.id;
    if (goneId) {
      const owner = chats.find((c) => tabsNow.some((t) => t.id === goneId));
      const t0 = Date.now();
      const snap = await app.evaluate(`(async () => { const tabs = []; for (const c of ${JSON.stringify(chats.slice(0, COUNT - 1))}) tabs.push(...(await window.cadregaDesktop.browser.action({ conversationId: c, cwd: "" }, { action: "tabs" })).map((t) => ({ ...t, owner: c }))); const t = tabs.find((x) => x.id === ${JSON.stringify(goneId)}); const r = await window.cadregaDesktop.browser.action({ conversationId: t.owner, cwd: "" }, { action: "snapshot", tabId: t.id }); return { ok: !!r, text: JSON.stringify(r).slice(0, 120) }; })().catch((e) => ({ ok: false, error: String(e) }))`);
      result.commandOnDiscarded = { ms: Date.now() - t0, ...snap, owner: owner?.slice(0, 8) };
      say(`command on a discarded tab: ${JSON.stringify(result.commandOnDiscarded)}`);
    }
    app.close();
    go("still");
    await when("back");
    result.snapshots.back = await snapshot("back");
    result.comingBack = comingBack();
    // Every tab after coming back: none with an error, each at its own address (the fixture's).
    {
      const again = await appPage();
      result.afterBack = await again.evaluate(`Promise.all(${JSON.stringify(chats.slice(0, COUNT - 1))}.map((c) => window.cadregaDesktop.browser.action({ conversationId: c, cwd: "" }, { action: "tabs" }).then((tabs) => tabs.map((t) => ({ id: t.id.slice(0, 8), error: t.error ?? null, url: t.url }))))).then((all) => all.flat())`).catch((error) => String(error));
      again.close();
    }
    say(`tabs after coming back: ${JSON.stringify(result.afterBack).slice(0, 1200)}`);
    // A page given back, shown again: its surface's opening, the reload included, to ready.
    const discardAt = Object.fromEntries(lines.map((l, i) => [/^Browser: tab (\S+) gives its page back/.exec(l)?.[1], i]).filter(([id]) => id));
    result.discardedShown = lines
      .map((l, i) => ({ m: /^Shell: check: tab:(\w{8})\S*#\d+ ready (\d+) ms after it opened$/.exec(l), i }))
      .filter(({ m, i }) => m && discardAt[m[1]] !== undefined && i > discardAt[m[1]])
      .map(({ m }) => ({ tab: m[1], ms: +m[2] }));
    say(`coming back: ${JSON.stringify(result.comingBack)}; a discarded page shown again: ${JSON.stringify(result.discardedShown)}`);
    go("back");
  } else if (sceneName === "silenzio") {
    // Three turns that answer and then say nothing for four minutes: the pill shows each chat's card.
    for (const chat of chats) await run(chat, "silenzio 240 10").catch((e) => say(`run: ${e.message}`));
    const records = async () => (await rpc(core, { method: "bootstrap" })).conversations.filter((c) => chats.includes(c.id));
    go("ready");
    await when("open");
    await delay(2000);
    // Open, not yet silent (the core says it 30 s after each turn's last event).
    result.openRecords = (await records()).map((c) => ({ id: c.id.slice(0, 8), state: c.state, silent: c.silent ?? false }));
    result.rest.open = await atRest(20);
    result.openCensus = await census("pill");
    say(`open: ${JSON.stringify(result.openRecords)}; pill ${result.rest.open.pages.find((p) => p.name === "pill")?.taskMsPerSec} ms/s task; cards ${result.openCensus.cards}`);
    go("open");
    await when("silent");
    await until(async () => (await records()).every((c) => c.state === "running" && c.silent === true), "all three silent", 60_000).catch(() => say("not all silent"));
    result.silentRecords = (await records()).map((c) => ({ id: c.id.slice(0, 8), state: c.state, silent: c.silent ?? false }));
    result.rest.silent = await restAndProfile("silent", 30);
    result.silentCensus = await census("pill");
    say(`silent: ${JSON.stringify(result.silentRecords)}; pill ${result.rest.silent.pages.find((p) => p.name === "pill")?.taskMsPerSec} ms/s task; cards ${result.silentCensus.cards}`);
    go("silent");
  } else if (sceneName === "densa") {
    say(`catalogue: ${catalogue.length} chats seeded; bootstrap has ${(await rpc(core, { method: "bootstrap" })).conversations.length}`);
    result.cold = await cold;
    go("ready");
    await when("fresh");
    result.snapshots.fresh = await snapshot("fresh");
    result.pillCensus = await census("pill");
    say(`pill census: ${JSON.stringify(result.pillCensus).slice(0, 900)}`);
    result.rest.fresh = await restAndProfile("fresh");
    go("fresh");
    // A turn streaming in the chat in front (pushes to every page holding the catalogue), then ended.
    await when("working");
    await run(chats[0], "lavora 90 subagenti 3").catch((e) => say(`run: ${e.message}`));
    await delay(4000);
    result.rest.working = await restAndProfile("working", 30);
    await until(async () => !(await busy()), "the turn's end", 150_000).catch(() => say("turn still running"));
    await delay(12_000);
    go("working");
    await when("ended");
    result.rest.ended = await restAndProfile("ended");
    go("ended");
    await when("settings");
    // Settings opened on its first section, through the page's own request, then closed by the script.
    for (const t of await targets()) {
      if (t.type !== "page") continue;
      const p = connectTo(t.webSocketDebuggerUrl);
      if ((await pageName(p, t)).startsWith("composer")) await p.evaluate(`window.cadregaDesktop.shell.request({ action: "settings.open" }).then(() => true, (e) => String(e))`).catch(() => {});
      p.close();
    }
    go("settings");
    await when("settings-closed");
    result.rest.settingsClosed = await restAndProfile("settings-closed");
    result.snapshots.end = await snapshot("densa-end");
    go("settings-closed");
  } else {
    // Pages an agent showed in the chat in front, to scroll away and back in each cycle.
    for (const text of ["widget", "widget", "widget"]) {
      await run(chats[0], text).catch((e) => say(`run ${text}: ${e.message}`));
      await until(async () => !(await busy()), "the turn's end", 60_000).catch(() => say("turn still running"));
    }
    result.snapshots.start = await snapshot("soak-start");
    result.soak.push({ cycle: 0, pages: await pagesNow({ gc: true }) });
    go("ready");
    for (let i = 4; i <= cycles; i += 4) {
      if (i % 8 === 4) await run(chats[0], "lavora 8").catch(() => {});
      await when(`cycle-${i}`);
      result.soak.push({ cycle: i, pages: await pagesNow({ gc: true }) });
      say(`cycle ${i}: ${result.soak.at(-1).pages.map((p) => `${p.name} ${p.heapMb}MB/${p.nodes}n/${p.listeners}l/${p.documents}d`).join("; ")}`);
      go(`cycle-${i}`);
    }
    await when("quiet");
    result.rest.quiet = await atRest(20);
    go("quiet");
    await when("focused");
    result.rest.focused = await atRest(20);
    say(`focused: ${result.rest.focused.pages.slice(0, 3).map((p) => `${p.name} ${p.paintsPerSec} paints/s ${p.layerChangesPerSec} layer changes/s`).join("; ")}; gpu ${result.rest.focused.processes.find((p) => p.kind === "gpu")?.cpuPct} %`);
    go("focused");
    result.snapshots.end = await snapshot("soak-end");
  }
  const code = await Promise.race([gone, delay(60_000, "timeout", { ref: false })]);
  say(`shell ended: ${code === "timeout" ? "still running after the script, stopped" : `exit ${code}`}`);
  if (sceneName === "schede" && code !== 0) throw new Error(`shell failed to finish the scene (${code})`);
} catch (error) {
  say(`error: ${error?.stack ?? error}`);
  process.exitCode = 1;
} finally {
  writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
  writeFileSync(join(out, "shell.log"), lines.join("\n") + "\n");
  writeFileSync(join(out, "scene.log"), log.join("\n") + "\n");
  if (!(await owned.stop?.(6000))) owned.signalGroups?.("SIGKILL");
  await fixtures?.close().catch(() => {});
  if (option("keep", "")) say(`kept: ${dirOf}`);
  else rmSync(dirOf, { recursive: true, force: true });
  console.log(`result: ${join(out, "result.json")}`);
}
