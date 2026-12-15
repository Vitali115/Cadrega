// The native shell against today's Electron app, on the same data (docs/shell.md,
// "Measurements"). scripts/stress-switch's fixture (six dense chats, their 41 tabs, local
// pages that keep working) is written once and cloned for each run; the two apps run in
// turns, one at a time, each in a window nobody sees that takes neither the focus nor the
// pointer, at the same size:
//
//   warm      every chat in front once, resting long enough for its tabs to be read ahead
//   moves     scroll, keys, swipe, burst, pano, pano-move, divider, resize, cold
//   rest      a minute with nothing moving: CPU time, wake-ups and energy of the whole tree
//
// Frames while things move: the shell's are GPUI's (its `--bench` makes the moves and
// records them), the app's are its display compositor's (a trace, as stress-switch reads
// them). In both, every page's own frames, from a requestAnimationFrame probe put in each
// page over CDP: a page that stalls while it moves is a stall, whoever draws on time.
// Input goes in as AppKit events to each app's window, made the same way.
//
// Usage: pnpm build && cargo build --release -p cadrega-shell &&
//   node scripts/shell/bench.mjs [--apps shell,app] [--rounds 1] [--rest 60] [--only swipe,pano]
//   [--keep, the data folders]
//   [--read .test-data/shell-bench/<stamp>, the table again from a run's raw results]
// Raw results go to .test-data/shell-bench/<stamp>/, the table to stdout and table.md there.
import { launchBenchElectron, launchShell } from "../check-shell.mjs";
import { build } from "esbuild";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { servePages } from "./heavy-pages.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const has = (name) => args.includes(name);
const root = resolve(new URL("../..", import.meta.url).pathname);
const apps = flag("--apps", "shell,app").split(",");
const rounds = Number(flag("--rounds", "1"));
const restSeconds = Number(flag("--rest", "60"));
const only = flag("--only", "")?.split(",").filter(Boolean) ?? [];
// `--only rest`: no moves, the warm-up and the minute at rest.
const SCENARIOS = ["scroll", "keys", "swipe", "burst", "pano", "pano-move", "divider", "resize", "cold", "walk"].filter((s) => !only.length || only.includes(s));
if (has("--visible")) throw new Error("the benchmark uses shielded windows");
// `--no-probe`: the pages' probes left off, to see what they cost; `--sample pano-move`: the
// shell's process sampled (macOS's `sample`) two seconds into that phase.
const probing = !has("--no-probe");
const sampleOf = flag("--sample", "");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const reread = flag("--read", "");
const out = reread ? resolve(reread) : join(root, ".test-data/shell-bench", stamp);
await mkdir(out, { recursive: true });
const S = JSON.stringify;
const loadavg = () => execFileSync("sysctl", ["-n", "vm.loadavg"], { encoding: "utf8" }).trim().replace(/[{}]/g, "").trim();
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// ── The pages the fixture's browser tabs show: stress-switch's, as heavy as a working site. ──
const site = await servePages(0);
// Read again, the pages' addresses are those of the run's own fixture.
const sitePort = reread ? Number(/127\.0\.0\.1:(\d+)\/p\//.exec(await readFile(join(out, "template/data/workspace.json"), "utf8"))[1]) : site.address().port;

// ── The fixture, written once; each run gets a clone of it. The same, from its seed, when read again. ──
const template = join(out, reread ? "reread" : "template"),
  workspace = join(out, reread ? "reread-ws" : "ws");
await mkdir(join(template, "data"), { recursive: true });
await mkdir(workspace, { recursive: true });
const bundle = join(out, "fixture.mjs");
await build({
  entryPoints: [join(root, "scripts/stress-switch/fixture.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  outfile: bundle,
  logLevel: "warning",
  alias: { "@cadrega/contracts": join(root, "packages/contracts/src/index.ts"), "@cadrega/i18n": join(root, "packages/i18n/src/index.ts") },
  external: ["better-sqlite3"],
});
const { writeFixture } = await import(bundle);
const fixture = writeFixture(join(template, "data"), workspace, (n) => `http://127.0.0.1:${sitePort}/p/${n}`, 1);
// Two fingers sideways walk the fixture's chats, as the moves below expect (the app's default
// walk is the sidebar's, whose groups show only some of them).
if (!reread) await writeFile(join(template, "data", "appearance.json"), JSON.stringify({ movesetWalk: "active" }));
const tabsById = new Map(fixture.chats.flatMap((c) => c.tabs.map((t) => [t.id, { ...t, chat: c.id }])));
const urlOfTab = new Map();
{
  let n = 0;
  for (const chat of fixture.chats) for (const tab of chat.tabs) if (tab.type === "browser") urlOfTab.set(tab.id, `http://127.0.0.1:${sitePort}/p/${++n}`);
}
log(`fixture: ${fixture.chats.length} chats, ${tabsById.size} tabs`);

/** Whether a chat's own column is on screen: not under a tab over the whole workspace. */
const columnShows = (id) => {
  const layout = fixture.chats.find((c) => c.id === id)?.layout ?? "";
  return !layout.startsWith("full:") || layout === "full:chat";
};
const env = (dataDir) => ({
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
  ...(process.env.CADREGA_SHELL_DEBUG ? { CADREGA_SHELL_DEBUG: "1" } : {}),
  ...(process.env.CADREGA_SHELL_REST_MS ? { CADREGA_SHELL_REST_MS: process.env.CADREGA_SHELL_REST_MS } : {}),
  ...(process.env.CADREGA_BENCH_ALPHA ? { CADREGA_BENCH_ALPHA: process.env.CADREGA_BENCH_ALPHA } : {}),
  ...(process.env.CADREGA_NATIVE_TIMELINE ? { CADREGA_NATIVE_TIMELINE: process.env.CADREGA_NATIVE_TIMELINE } : {}),
  ...(process.env.DEVELOPER_DIR ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR } : {}),
});

// ── The probe, in every page of both apps, from its first script on. ──
// Each frame while it is on: when the frame began and when its callback ran (epoch ms), the
// page's size, where its timeline (or main column) is scrolled, whether the timeline has
// rows, the composer's length, whether the page is visible; in the app's page also the chat
// in front, whether the moveset moves, and the front tab's width. A chat's page also notes
// its first frame with rows, from its start: a cold chat's first real content.
const PROBE = `(() => {
  if (window.__probe) return;
  const origin = performance.timeOrigin, q = (s) => document.querySelector(s);
  // The address as the page was opened, which its navigation keeps: the client tidies a
  // surface's query away.
  const opened = (performance.getEntriesByType('navigation')[0]?.name || location.href).split('#')[0];
  const p = (window.__probe = { on: false, rects: false, fr: [], first: 0, origin, url: opened });
  // The app's page has its chat under #agents; a chat surface is the column alone.
  const scroller = () => q('#agents .chat-scroll') || q('.chat-scroll') || q('main') || document.scrollingElement;
  const moving = (m) => !!(m.x.live||m.p.live||m.lay.live||m.out.live||m.bar.live||m.pop.live||m.leaving||m.entering||m.arriving||(m.p.x>0.001&&m.p.x<0.999));
  const tick = (t) => {
    if (!p.on) return;
    const s = scroller(), f = q('#agents .composer-input') || q('.composer-input'), m = window.__moveset;
    const row = [+(origin + t).toFixed(2), +(origin + performance.now()).toFixed(2), innerWidth, innerHeight, s ? Math.round(s.scrollTop) : -1, q('#agents [data-index]') ? 1 : 0, f ? f.value.length : -1, document.visibilityState === 'visible' ? 1 : 0];
    if (m) {
      const b = p.rects && q('.tool-tab-body[data-front]');
      row.push(m.b.live().selected, moving(m) ? 1 : 0, b ? Math.round(b.getBoundingClientRect().width) : 0);
    }
    p.fr.push(row);
    requestAnimationFrame(tick);
  };
  p.start = () => { if (!p.on) { p.on = true; requestAnimationFrame(tick); } return true; };
  p.stop = () => { p.on = false; return true; };
  p.take = () => { const fr = p.fr; p.fr = []; return { url: p.url, origin, first: p.first, fr }; };
  if (/surface=chat&conversation=(?!new)/.test(opened)) {
    const until = performance.now() + 30000;
    const look = () => { if (q('#agents [data-index]')) p.first = +(origin + performance.now()).toFixed(2); else if (performance.now() < until) requestAnimationFrame(look); };
    requestAnimationFrame(look);
  }
})()`;

// ── CDP at the browser's level: every page attached as it opens, the probe in it first. ──
async function devtools(port) {
  let version;
  for (let i = 0; i < 240 && !version; i++) {
    await sleep(250);
    version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).catch(() => undefined);
  }
  if (!version) throw new Error(`no DevTools on ${port}`);
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let n = 0;
  const waiting = new Map(),
    listeners = new Map(),
    pages = new Map();
  let probing = false;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      m.error ? w.j(new Error(`${w.method}: ${m.error.message}`)) : w.r(m.result);
    } else if (m.method) for (const fn of listeners.get(m.method) ?? []) fn(m.params, m.sessionId);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((r, j) => {
      const id = ++n;
      waiting.set(id, { r, j, method });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const on = (method, fn) => listeners.set(method, [...(listeners.get(method) ?? []), fn]);
  const evaluate = async (session, expression, timeout = 30000) => {
    const r = await Promise.race([
      send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session),
      sleep(timeout).then(() => {
        throw new Error(`no answer in ${timeout} ms`);
      }),
    ]);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  on("Target.attachedToTarget", async ({ sessionId, targetInfo, waitingForDebugger }) => {
    if (targetInfo.type !== "page" || [...pages.values()].some((p) => p.target === targetInfo.targetId)) {
      if (waitingForDebugger) send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
      return;
    }
    const page = { session: sessionId, target: targetInfo.targetId, url: targetInfo.url, attached: Date.now(), data: [] };
    pages.set(sessionId, page);
    // A page is attached as it is made, before its document: the probe is in it from its
    // first script (the Page domain on, or the script is not kept), and no page waits for this.
    await send("Page.enable", {}, sessionId).catch(() => {});
    await send("Page.addScriptToEvaluateOnNewDocument", { source: PROBE }, sessionId).catch(() => {});
    if (waitingForDebugger) send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
    await evaluate(sessionId, PROBE, 3000).catch(() => {});
    if (probing) await evaluate(sessionId, "window.__probe?.start()", 3000).catch(() => {});
  });
  on("Target.targetInfoChanged", ({ targetInfo }) => {
    for (const page of pages.values()) if (page.target === targetInfo.targetId) page.url = targetInfo.url;
  });
  on("Target.detachedFromTarget", ({ sessionId }) => {
    const page = pages.get(sessionId);
    if (page) page.gone = Date.now();
  });
  await send("Target.setDiscoverTargets", { discover: true });
  await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  // Pages open already, those the app's own debugger holds (browser tabs) too.
  for (const t of (await send("Target.getTargets")).targetInfos) if (t.type === "page") await send("Target.attachToTarget", { targetId: t.targetId, flatten: true }).catch(() => {});
  const live = () => [...pages.values()].filter((p) => !p.gone);
  return {
    send,
    on,
    evaluate,
    pages,
    /** The probes on (and in every page that opens meanwhile) or off. */
    async probe(on) {
      probing = on;
      await Promise.all(live().map((p) => evaluate(p.session, `window.__probe?.${on ? "start" : "stop"}()`, 3000).catch(() => {})));
    },
    async rects(on) {
      await Promise.all(live().map((p) => evaluate(p.session, `window.__probe && (window.__probe.rects = ${on})`, 3000).catch(() => {})));
    },
    /** Every page's frames so far, kept on its page record. */
    async take() {
      await Promise.all(
        live().map(async (p) => {
          const taken = await evaluate(p.session, "window.__probe?.take()").catch(() => null);
          if (!taken) return;
          p.url = taken.url;
          p.origin = taken.origin;
          p.first = taken.first;
          p.data.push(...taken.fr);
        }),
      );
      return [...pages.values()].filter((p) => p.data.length || p.first).map(({ url, origin, first, data, gone }) => ({ url, origin, first, gone, frames: data }));
    },
    close: () => ws.close(),
  };
}

// ── The whole tree of a process: memory, CPU time, wake-ups. ──
function tree(pid) {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss=,time=,command="], { encoding: "utf8", maxBuffer: 1 << 26 })
    .trim()
    .split("\n")
    .map((line) => {
      const [, p, pp, rss, time, command] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
      return { pid: +p, ppid: +pp, rss: +rss, time, command };
    });
  const ids = new Set([pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of rows) if (!ids.has(r.pid) && ids.has(r.ppid)) (ids.add(r.pid), (grew = true));
  }
  return rows.filter((r) => ids.has(r.pid));
}
const seconds = (time) => time.split(":").reduce((s, part) => s * 60 + Number(part), 0);
const kind = (command) => {
  const type = /--type=([\w-]+)/.exec(command)?.[1],
    sub = /--utility-sub-type=[\w.]*?([\w]+)\b/.exec(command)?.[1];
  if (type) return sub ? `${type}:${sub}` : type;
  if (/cadrega-shell/.test(command)) return "shell";
  if (/core\.mjs|persistence-worker|workspace-worker|dist\/core/.test(command)) return "core";
  if (/Electron|quiet-main/.test(command)) return "electron main";
  return command.split(/\s/)[0].split("/").pop();
};
function memory(pid) {
  const types = {};
  // Not the app's: the trace's own process.
  for (const r of tree(pid).filter((r) => !/utility-sub-type=tracing/.test(r.command))) {
    const slot = (types[kind(r.command)] ??= { n: 0, mb: 0 });
    slot.n++;
    slot.mb = Math.round(slot.mb + r.rss / 1024);
  }
  return { totalMb: Object.values(types).reduce((s, t) => s + t.mb, 0), processes: Object.values(types).reduce((s, t) => s + t.n, 0), types };
}
const windowServerMb = () => {
  const row = execFileSync("ps", ["-A", "-o", "rss=,comm="], { encoding: "utf8" }).split("\n").find((l) => /WindowServer$/.test(l.trim()));
  return row ? Math.round(parseInt(row, 10) / 1024) : 0;
};
/** A minute with nothing moving: CPU seconds used by the tree, idle wake-ups and energy (top). */
async function rest(pid) {
  // What reading the probes stirred up settles first.
  await sleep(5000);
  const before = new Map(tree(pid).map((r) => [r.pid, seconds(r.time)]));
  const ids = [...before.keys()];
  const top = spawn("top", ["-l", "2", "-s", String(restSeconds), "-stats", "pid,cpu,idlew,power", ...ids.flatMap((id) => ["-pid", String(id)])], { stdio: ["ignore", "pipe", "ignore"] });
  let text = "";
  top.stdout.on("data", (c) => (text += c));
  await new Promise((r) => top.on("close", r));
  const after = tree(pid);
  const used = after.map((r) => ({ kind: kind(r.command), pid: r.pid, cpu: Math.max(0, seconds(r.time) - (before.get(r.pid) ?? seconds(r.time))) }));
  const cpu = used.reduce((s, r) => s + r.cpu, 0);
  const busiest = used.sort((a, b) => b.cpu - a.cpu).slice(0, 8).map((r) => `${r.kind} ${r.cpu.toFixed(1)}`);
  // IDLEW is a running count: the interval's is the second sample's less the first's. POWER
  // and %CPU are the interval's own.
  const samples = text.split(/^PID\s+%CPU.*$/m).slice(1).map((sample) => {
    const rows = new Map();
    for (const line of sample.split("\n")) {
      const m = /^\s*(\d+)\s+([\d.]+)\s+(\d+)\+?\s+([\d.]+)/.exec(line);
      if (m) rows.set(m[1], { wakeups: +m[3], power: +m[4] });
    }
    return rows;
  });
  let wakeups = 0,
    power = 0;
  const [first, second] = samples;
  for (const [id, row] of second ?? []) {
    wakeups += Math.max(0, row.wakeups - (first?.get(id)?.wakeups ?? row.wakeups));
    power += row.power;
  }
  return { seconds: restSeconds, cpuSeconds: +cpu.toFixed(2), busiest, wakeupsPerSecond: +(wakeups / restSeconds).toFixed(0), energy: +power.toFixed(1), processes: ids.length, load: loadavg(), top: text.slice(-6000) };
}

// ── The shell: its --bench makes the moves; this reads the pages beside it. ──
async function runShell(round) {
  const dir = join(out, `shell-${round}`),
    dataDir = join(dir, "data");
  await mkdir(dir, { recursive: true });
  execFileSync("cp", ["-cR", join(template, "data"), dataDir]);
  const port = 9300 + Math.floor(Math.random() * 300);
  const report = { app: "shell", round, load: { start: loadavg() }, windowServer: { before: windowServerMb() } };
  const binary = join(root, "target/release/cadrega-shell");
  // What follows `--` is the helper's: its pages are reached over CDP.
  const child = launchShell(binary, ["--bench", SCENARIOS.join(",") || "none", "--bench-wait", "--bench-out", join(dir, "gpui.json"), "--", "--use-mock-keychain", `--remote-debugging-port=${port}`], {
    cwd: join(root, "apps/shell"),
    env: { CADREGA_SHELL_SHIELD: "1", ...env(dataDir), CADREGA_ROOT: root },
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let errors = "";
  const stderr = (await import("node:fs")).createWriteStream(join(dir, "stderr.log"));
  child.stderr.on("data", (c) => {
    stderr.write(c);
    errors = (errors + c).slice(-8000);
  });
  const lines = [];
  const waiters = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    log(`shell: ${line}`);
    lines.push(line);
    // Keys go to the field that has the focus in the page: the composer, as a click there would.
    if (line === "bench phase keys" && cdpRef)
      for (const page of cdpRef.pages.values()) if (!page.gone) cdpRef.evaluate(page.session, "document.querySelector('#agents .composer-input')?.focus()", 3000).catch(() => {});
    if (sampleOf && line === `bench phase ${sampleOf}`)
      setTimeout(() => spawn("sample", [String(child.pid), "3", "-file", join(dir, `sample-${sampleOf}.txt`)], { stdio: "ignore" }), 2000);
    for (const w of [...waiters]) w();
  });
  const said = (prefix, timeout = 900000) =>
    new Promise((done, fail) => {
      const look = () => {
        const line = lines.find((l) => l.startsWith(prefix));
        if (!line) return false;
        waiters.splice(waiters.indexOf(look), 1);
        clearTimeout(timer);
        done(line);
        return true;
      };
      const timer = setTimeout(() => fail(new Error(`the shell did not say ${prefix}: ${errors.slice(-1500)}`)), timeout);
      waiters.push(look);
      look();
    });
  const kill = () => child.stop();
  let cdpRef;
  try {
    const cdp = (cdpRef = await devtools(port));
    await said("bench ready");
    report.memory = { warm: memory(child.pid) };
    report.windowServer.warm = windowServerMb();
    if (probing) await cdp.probe(true);
    child.stdin.write("go\n");
    log("shell: moving");
    const done = await said("bench done");
    report.load.moved = loadavg();
    await cdp.probe(false);
    report.pages = await cdp.take();
    report.gpui = JSON.parse(await readFile(done.slice("bench done ".length), "utf8"));
    report.memory.moved = memory(child.pid);
    log("shell: at rest");
    report.rest = await rest(child.pid);
    report.memory.rested = memory(child.pid);
    child.stdin.write("quit\n");
    await Promise.race([new Promise((r) => child.on("exit", r)), sleep(8000)]);
    cdp.close();
  } finally {
    kill();
  }
  await sleep(1500);
  report.windowServer.after = windowServerMb();
  await writeFile(join(dir, "report.json"), S(report));
  if (!has("--keep")) await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  return report;
}

// ── Today's app: the same moves, made from here as stress-switch makes them. ──
async function runApp(round) {
  const dir = join(out, `app-${round}`),
    dataDir = join(dir, "data");
  await mkdir(dir, { recursive: true });
  execFileSync("cp", ["-cR", join(template, "data"), dataDir]);
  const port = 9700 + Math.floor(Math.random() * 250);
  const drivePort = port + 300;
  const report = { app: "app", round, load: { start: loadavg() }, windowServer: { before: windowServerMb() }, phases: [], inputs: [], switches: [], drawn: [], marks: [] };
  const child = launchBenchElectron(port, { env: env(dataDir), stdio: ["ignore", "ignore", "pipe"] });
  let errors = "";
  const stderr = (await import("node:fs")).createWriteStream(join(dir, "stderr.log"));
  child.stderr.on("data", (c) => {
    stderr.write(c);
    errors = (errors + c).slice(-6000);
  });
  const kill = () => child.stop();
  const drive = (body) => fetch(`http://127.0.0.1:${drivePort}/`, { method: "POST", body: S(body) }).then((r) => r.json());
  try {
    const cdp = await devtools(port);
    // The app's own page: the one with the moveset.
    let app;
    for (let i = 0; i < 240 && !app; i++) {
      await sleep(500);
      for (const page of cdp.pages.values()) if (!page.gone && (await cdp.evaluate(page.session, "!!document.querySelector('#shell') && !!window.__moveset").catch(() => false))) app = page.session;
    }
    if (!app) throw new Error(`the app did not start: ${errors.slice(-1500)}`);
    const js = (expression) => cdp.evaluate(app, expression);
    const send = (method, params) => cdp.send(method, params, app);
    await send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await drive({ events: [], x: 0, y: 0 });
    const META = 4,
      CTRL = 2;
    const key = async (k, code, vk, modifiers) => {
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const meta = async (at = Date.now()) => {
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91, modifiers: META, timestamp: at / 1000 });
      await sleep(40);
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91, modifiers: 0, timestamp: (at + 40) / 1000 });
    };
    const panoramicaOpen = () => js("(()=>{const m=window.__moveset;return !!document.querySelector('.mv-band')&&(m.mounting||m.p.target===1)})()");
    const openPanoramica = async () => {
      const at = Date.now();
      await meta(at);
      await sleep(90);
      await meta(at + 130);
      for (let i = 0; i < 40 && !(await panoramicaOpen()); i++) await sleep(25);
      if (!(await panoramicaOpen())) await js("window.__moveset.setOverview(true,{w:18,z:1})");
    };
    const shutPanoramica = async () => {
      await meta();
      for (let i = 0; i < 40 && (await panoramicaOpen()); i++) await sleep(25);
      if (await panoramicaOpen()) await js("window.__moveset.setOverview(false,{w:18,z:1})");
    };
    const select = (id) => js(`window.__moveset.b.live().onSelect(${S(id)})`);
    const order = () => js("window.__moveset.overviewOrder().filter(Boolean)");
    const front = () => js("window.__moveset.b.live().selected");
    const epoch = () => js("performance.timeOrigin + performance.now()");
    const forward = async (dir) => {
      const at = await epoch();
      const to = await js(`window.__moveset.neighbour(${dir})`).catch(() => null);
      await key(dir > 0 ? "ArrowRight" : "ArrowLeft", dir > 0 ? "ArrowRight" : "ArrowLeft", dir > 0 ? 39 : 37, CTRL | META);
      if (to) report.switches.push({ chat: to, asked: at, phase: report.phases.at(-1)?.name });
    };
    const rect = (selector) => js(`(()=>{const e=document.querySelector(${S(selector)});if(!e)return null;const r=e.getBoundingClientRect();return r.width?{x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height,left:r.left,right:r.right}:null})()`);
    const gesture = ({ dir = 1, far = 300, ms = 150, axis = "y" }) => {
      const FRAME = 1000 / 120,
        n = Math.max(2, Math.round(ms / FRAME)),
        sum = Array.from({ length: n }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / n)).reduce((a, b) => a + b, 0),
        events = [[128, 0, 0, 0, 4]];
      for (let i = 0; i < n; i++) {
        const d = (dir * far * Math.sin((Math.PI * (i + 0.5)) / n)) / sum;
        events.push([i ? 2 : 1, 0, axis === "x" ? d : 0, axis === "y" ? d : 0, FRAME]);
      }
      events.push([4, 0, 0, 0, 0]);
      return events;
    };
    // The display compositor's frames, traced phase by phase; the probe's mark lines its
    // clock up with the pages'.
    const drawn = [];
    let marks = [];
    cdp.on("Tracing.dataCollected", ({ value }) => {
      for (const e of value) {
        if (e.name === "DirectRenderer::DrawFrame" && e.ph === "X") drawn.push(e.ts);
        else if (typeof e.name === "string" && e.name.startsWith("bench:")) marks.push({ name: e.name, ts: e.ts });
      }
    });
    let traced;
    cdp.on("Tracing.tracingComplete", () => traced?.());

    // Warm: each chat in front once, resting as the shell's bench does.
    const chats = await order();
    for (const id of [...chats, chats[0]]) {
      await select(id);
      await sleep(2600);
    }
    report.memory = { warm: memory(child.pid) };
    report.windowServer.warm = windowServerMb();
    report.chats = chats;
    if (probing) await cdp.probe(true);
    log("app: moving");
    for (const name of SCENARIOS) {
      await select(chats[0]);
      await sleep(1500);
      const phase = { name, load: loadavg(), start: await epoch() };
      report.phases.push(phase);
      if (name === "divider" || name === "resize") await cdp.rects(true);
      await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: ["viz", "blink.user_timing"] } });
      await sleep(100);
      phase.mark = await js(`(()=>{performance.mark('bench:${name}');return performance.timeOrigin+performance.getEntriesByName('bench:${name}').at(-1).startTime})()`);
      if (name === "scroll") {
        for (const target of ["#agents .chat-scroll", ".tool-tab-body[data-front]"]) {
          // The timeline opens at its end, a page at its top: first away from it.
          const away = target.startsWith("#agents") ? -1 : 1;
          for (let k = 0; k < 10; k++) {
            const at = await rect(target);
            if (!at) break;
            const { at: first } = await drive({ x: at.x, y: at.y, events: gesture({ dir: k % 2 ? -away : away }) });
            report.inputs.push({ kind: "scroll", surface: target.startsWith("#agents") ? "chat" : "page", at: first });
            await sleep(450);
          }
        }
      } else if (name === "keys") {
        await js("document.querySelector('#agents .composer-input')?.focus()");
        await sleep(300);
        for (let k = 0; k < 12; k++) {
          const { at } = await drive({ key: "a" });
          report.inputs.push({ kind: "key", surface: "chat", at });
          await sleep(300);
        }
        await js("document.activeElement?.blur()");
      } else if (name === "swipe") {
        for (let round = 0; round < 4; round++)
          for (let i = 0; i < chats.length - 1; i++) {
            await forward(round % 2 ? -1 : 1);
            await sleep(600);
          }
      } else if (name === "burst") {
        for (let round = 0; round < 4; round++) {
          for (let i = 0; i < 5; i++) {
            await forward(round % 2 ? -1 : 1);
            await sleep(240);
          }
          await sleep(600);
        }
      } else if (name === "pano") {
        for (const id of chats) {
          await select(id);
          await sleep(2000);
          await openPanoramica();
          await sleep(1100);
          await shutPanoramica();
          await sleep(1100);
        }
      } else if (name === "pano-move") {
        await openPanoramica();
        await sleep(1200);
        for (let k = 0; k < 12; k++) {
          const at = await rect(".mv-window");
          if (at) await drive({ x: at.x, y: at.y, events: gesture({ dir: k % 6 < 3 ? 1 : -1, axis: k < 6 ? "x" : "y", far: 260, ms: 130 }) });
          await sleep(600);
        }
        await shutPanoramica();
        await sleep(1100);
      } else if (name === "divider") {
        const sides = chats.filter((id) => fixture.chats.find((c) => c.id === id)?.layout.startsWith("side")).slice(0, 2);
        for (const id of sides) {
          await select(id);
          await sleep(2000);
          const handle = await rect(".workspace-resizer");
          if (!handle) continue;
          const start = await epoch();
          await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: handle.x, y: handle.y });
          await send("Input.dispatchMouseEvent", { type: "mousePressed", x: handle.x, y: handle.y, button: "left", buttons: 1, clickCount: 1 });
          const t0 = performance.now();
          for (let t = 0; t < 2000; t = performance.now() - t0) {
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: handle.x - 220 * Math.sin((t / 1000) * 2 * Math.PI), y: handle.y, button: "left", buttons: 1 });
            await sleep(Math.max(0, 8.33 - ((performance.now() - t0) % 8.33)));
          }
          await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: handle.x, y: handle.y, button: "left", buttons: 1 });
          await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: handle.x, y: handle.y, button: "left", buttons: 0, clickCount: 1 });
          (phase.drives ??= []).push([start, await epoch(), id]);
          await sleep(600);
        }
      } else if (name === "resize") {
        const side = chats.find((id) => fixture.chats.find((c) => c.id === id)?.layout.startsWith("side"));
        if (side) await select(side);
        await sleep(2000);
        const { at, end } = await drive({ resize: 2000 });
        (phase.drives ??= []).push([at, end, side]);
        await sleep(600);
      } else if (name === "cold") {
        // The app mounts the chat that comes in: every switch is one to a chat not mounted. The
        // chats whose column shows, from the first and back, twice.
        for (let k = 0; k < 2; k++)
          for (const id of chats.slice(1).filter(columnShows)) {
            const at = await epoch();
            await select(id);
            report.switches.push({ chat: id, asked: at, phase: "cold" });
            await sleep(2500);
            await select(chats[0]);
            await sleep(1500);
          }
      }
      phase.end = await epoch();
      await cdp.rects(false);
      const finished = new Promise((r) => (traced = r));
      await cdp.send("Tracing.end");
      await finished;
      phase.drawn = drawn.splice(0);
      phase.marks = marks.splice(0);
    }
    report.load.moved = loadavg();
    await cdp.probe(false);
    report.pages = await cdp.take();
    report.memory.moved = memory(child.pid);
    log("app: at rest");
    report.rest = await rest(child.pid);
    report.memory.rested = memory(child.pid);
    cdp.close();
  } finally {
    kill();
  }
  await sleep(1500);
  report.windowServer.after = windowServerMb();
  await writeFile(join(dir, "report.json"), S(report));
  if (!has("--keep")) await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  return report;
}

// ── Reading them. ──
const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : NaN);
function stats(list, vsync = 8.33) {
  const s = [...list].sort((a, b) => a - b);
  return { n: s.length, p50: +pct(s, 0.5).toFixed(1), p95: +pct(s, 0.95).toFixed(1), p99: +pct(s, 0.99).toFixed(1), max: +(s.at(-1) ?? NaN).toFixed(1), missed: s.reduce((sum, d) => sum + Math.max(0, Math.round(d / vsync) - 1), 0) };
}
/** Spans of time, merged when closer than `join` ms. */
function spans(points, join = 60) {
  const out = [];
  for (const [a, b] of points.sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a - last[1] < join) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
const inside = (t, ranges) => ranges.some(([a, b]) => t >= a && t <= b);
/** A page's frame gaps inside the ranges, by when its callbacks ran. */
function pageGaps(frames, ranges, visibleOnly) {
  const gaps = [];
  for (let i = 1; i < frames.length; i++) {
    const [a, b] = [frames[i - 1], frames[i]];
    if (visibleOnly && !(a[7] && b[7])) continue;
    if (inside(a[0], ranges) && inside(b[0], ranges)) gaps.push(b[0] - a[0]);
  }
  return gaps;
}
/** From each input to the first frame of its page that shows it: the scroll offset or the composer changed. */
function latencies(inputs, pageOf, column) {
  const out = [];
  for (const input of inputs) {
    const frames = pageOf(input)?.frames;
    if (!frames || !input.at) continue;
    const before = frames.findLast((f) => f[1] < input.at);
    const shown = frames.find((f) => f[1] >= input.at && f[1] < input.at + 1000 && before && f[column] !== before[column]);
    if (shown) out.push(shown[1] - input.at);
  }
  return out;
}
/** Of each frame the window showed with a surface at a size, those whose page had another. */
function stale(placed, frames) {
  let staleFrames = 0;
  const lags = [];
  for (const [at, width] of placed) {
    const page = frames.findLast((f) => f[1] <= at);
    if (!page) continue;
    if (Math.abs(page[2] - width) > 1) {
      staleFrames++;
      const caught = frames.find((f) => f[1] > at && Math.abs(f[2] - width) <= 1);
      if (caught) lags.push(caught[1] - at);
    }
  }
  return { frames: placed.length, stale: staleFrames, lag: stats(lags) };
}

function readShell(r) {
  const g = r.gpui,
    out = { frames: {}, pages: {}, inputs: {}, resize: {}, switches: {} };
  const surfacePage = (surface) => {
    const [kind, id] = surface.split(":");
    const url = kind === "chat" ? `surface=chat&conversation=${id}` : urlOfTab.get(id) ?? `surface=tab&tab=${id}`;
    return r.pages.filter((p) => p.url.includes(url)).sort((a, b) => b.frames.length - a.frames.length)[0];
  };
  const surfaceOf = (url) => {
    const query = new URL(url).searchParams;
    if (query.get("surface") === "chat") return `chat:${query.get("conversation")}`;
    if (query.get("surface") === "tab") return `tab:${query.get("tab")}`;
    if (query.get("surface")) return query.get("surface");
    const tab = [...urlOfTab].find(([, u]) => u === url)?.[0];
    return tab ? `tab:${tab}` : url;
  };
  for (const phase of g.phases) {
    const own = g.gaps.filter((x) => x[0] === phase.name);
    // sysctl spoke the locale's decimal comma to the shell.
    out.frames[phase.name] = { ...stats(own.map((x) => x[2])), load: phase.load.replace(/(\d),(\d)/g, "$1.$2") };
    // The pages on screen in the phase, while the window moved: GPUI's moving frames make the spans.
    const ranges = spans(own.map(([, at, gap]) => [at - gap, at]));
    const seen = new Set(g.seen.filter(([p]) => p === phase.name).map(([, id]) => id));
    const gaps = r.pages.filter((p) => seen.has(surfaceOf(p.url))).flatMap((p) => pageGaps(p.frames, ranges, true));
    out.pages[phase.name] = stats(gaps);
  }
  for (const kind of ["scroll:chat", "scroll:page", "key:chat"]) {
    const [k, where] = kind.split(":");
    const inputs = g.inputs.filter((i) => i.kind === k && (where === "chat" ? i.surface.startsWith("chat:") : !i.surface.startsWith("chat:")));
    out.inputs[kind] = { ...stats(latencies(inputs, (i) => surfacePage(i.surface), k === "key" ? 6 : 4)), sent: inputs.length };
  }
  for (const name of ["divider", "resize"]) {
    const phase = g.phases.find((p) => p.name === name);
    if (!phase) continue;
    const bySurface = {};
    for (const [p, at, id, w] of g.places) if (p === name) (bySurface[id] ??= []).push([at, w]);
    for (const [id, placed] of Object.entries(bySurface)) {
      const page = surfacePage(id),
        tab = tabsById.get(id.split(":")[1]);
      const what = id.startsWith("chat:") ? "chat" : tab?.type ?? "tab";
      if (!page) continue;
      const s = stale(placed, page.frames.filter((f) => f[1] >= phase.start - 500 && f[1] <= phase.end + 500));
      const slot = (out.resize[`${name}:${what}`] ??= { frames: 0, stale: 0, lags: [] });
      slot.frames += s.frames;
      slot.stale += s.stale;
    }
  }
  for (const s of g.switches) {
    const phase = g.phases.find((p) => s.asked >= p.start && s.asked <= p.end)?.name;
    // Warm: the swipes; cold: the chats asked for with their surface closed (not the way back).
    if (!(phase === "swipe" || (phase === "cold" && s.cold)) || !s.crossing) continue;
    const key = s.cold ? "cold" : "warm";
    const slot = (out.switches[key] ??= { crossing: [], content: [], ready: [] });
    slot.crossing.push(s.crossing - s.asked);
    if (s.ready) slot.ready.push(s.ready - s.asked);
    if (s.cold) {
      // The page this switch opened: one opened by a later switch to the same chat is not
      // it (this one may have closed before its frames were read).
      const page = r.pages.find((p) => p.url.includes(`conversation=${s.chat}`) && p.origin >= s.asked - 50 && p.origin < s.asked + 2000 && p.first);
      slot.content.push(page ? Math.max(page.first, s.crossing) - s.asked : NaN);
    } else slot.content.push(s.crossing - s.asked);
  }
  return out;
}

function readApp(r) {
  const out = { frames: {}, pages: {}, inputs: {}, resize: {}, switches: {} };
  // The app's window: its page with the moveset, not the pill's or the floating chat's.
  const app = r.pages.filter((p) => !new URL(p.url).search).sort((a, b) => b.frames.filter((f) => f.length > 8).length - a.frames.filter((f) => f.length > 8).length)[0];
  const browser = r.pages.filter((p) => p.url.includes(`127.0.0.1:${sitePort}/p/`));
  for (const phase of r.phases) {
    const own = app?.frames.filter((f) => f[1] >= phase.start && f[1] <= phase.end) ?? [];
    // Moving: the moveset says so, or the divider or the window was being driven.
    const moving = [];
    for (let i = 1; i < own.length; i++) if (own[i][9]) moving.push([own[i - 1][0], own[i][0]]);
    for (const [a, b] of phase.drives ?? []) moving.push([a, b]);
    const ranges = spans(moving);
    // The trace's clock, from the mark made at a known time.
    const mark = phase.marks.find((m) => m.name === `bench:${phase.name}`);
    const drawnGaps = [];
    if (mark) {
      const at = phase.drawn.map((ts) => phase.mark + (ts - mark.ts) / 1000).sort((a, b) => a - b);
      for (let i = 1; i < at.length; i++) if (inside(at[i - 1], ranges) && inside(at[i], ranges)) drawnGaps.push(at[i] - at[i - 1]);
    }
    out.frames[phase.name] = { ...stats(drawnGaps), load: phase.load };
    // Its window's page: a browser tab's goes behind its still while the moveset moves.
    out.pages[phase.name] = stats(app ? pageGaps(app.frames, ranges, true) : []);
  }
  const pageAt = (i) => (i.surface === "chat" ? app : browser.filter((p) => p.frames.some((f) => f[1] >= i.at && f[1] <= i.at + 500 && f[7])).sort((a, b) => b.frames.length - a.frames.length)[0]);
  for (const kind of ["scroll:chat", "scroll:page", "key:chat"]) {
    const [k, where] = kind.split(":");
    const inputs = r.inputs.filter((i) => i.kind === k && i.surface === where);
    out.inputs[kind] = { ...stats(latencies(inputs, pageAt, k === "key" ? 6 : 4)), sent: inputs.length };
  }
  // Only a browser tab's page is drawn apart from the app's own: the chat and the other
  // tabs are laid out in the same frame as the panel.
  for (const name of ["divider", "resize"]) {
    const phase = r.phases.find((p) => p.name === name);
    if (!phase) continue;
    for (const [start, end, chat] of phase.drives ?? []) {
      const tab = fixture.chats.find((c) => c.id === chat)?.tabs[0];
      const own = app.frames.filter((f) => f[1] >= start && f[1] <= end + 300 && f[10] > 0);
      const what = tab?.type === "browser" ? "browser" : tab?.type ?? "tab";
      const slot = (out.resize[`${name}:${what}`] ??= { frames: 0, stale: 0, lags: [] });
      if (tab?.type !== "browser") {
        slot.frames += own.length;
        continue;
      }
      const page = browser.find((p) => p.url === urlOfTab.get(tab.id));
      if (!page || !own.length) continue;
      // The page sits in the tab's body: their widths differ by what they differ at rest.
      const settle = page.frames.findLast((f) => f[1] < start);
      const body = app.frames.findLast((f) => f[1] < start && f[10] > 0);
      const offset = settle && body ? settle[2] - body[10] : 0;
      const s = stale(own.map((f) => [f[1], f[10] + offset]), page.frames);
      slot.frames += s.frames;
      slot.stale += s.stale;
    }
  }
  for (const s of r.switches) {
    if (!["swipe", "cold"].includes(s.phase)) continue;
    // The chat that came, whichever it is: the first frame with another chat in front and its rows.
    const before = app.frames.findLast((f) => f[1] < s.asked);
    const shown = before && app.frames.find((f) => f[1] >= s.asked && f[1] < s.asked + 2000 && (s.phase === "cold" ? f[8] === s.chat : f[8] !== before[8]) && f[5]);
    const slot = (out.switches[s.phase === "cold" ? "cold" : "warm"] ??= { crossing: [], content: [], ready: [] });
    slot.content.push(shown ? shown[1] - s.asked : NaN);
  }
  return out;
}

// ── Runs, in turns. ──
const results = [];
if (reread) {
  for (let round = 0; ; round++) {
    const found = [];
    for (const which of apps) {
      const report = await readFile(join(out, `${which}-${round}`, "report.json"), "utf8").then(JSON.parse, () => null);
      if (report?.app) found.push(report);
    }
    if (!found.length) break;
    for (const report of found) results.push({ report, read: report.app === "shell" ? readShell(report) : readApp(report) });
  }
  await rm(template, { recursive: true, force: true });
  await rm(workspace, { recursive: true, force: true });
}
for (let round = 0; round < (reread ? 0 : rounds); round++)
  for (const which of apps) {
    log(`${which} round ${round + 1}: load ${loadavg()}`);
    try {
      const report = which === "shell" ? await runShell(round) : await runApp(round);
      results.push({ report, read: which === "shell" ? readShell(report) : readApp(report) });
      await writeFile(join(out, `${which}-${round}.read.json`), S(results.at(-1).read, null, 1));
      log(`${which}: done, load ${loadavg()}`);
    } catch (error) {
      log(`${which}: failed`, error.message);
    }
    await sleep(3000);
  }
site.close();

const median = (list) => {
  const s = list.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? +s[s.length >> 1].toFixed(0) : "–";
};
// ── The table: side by side first, then each run in full. ──
const md = [];
{
  const shells = results.filter((r) => r.report.app === "shell"),
    appRuns = results.filter((r) => r.report.app === "app");
  const cell = (s) => (s && s.n ? `${s.p95} / ${s.p99} / ${s.max}` : "–");
  const both = (pick) => [...shells.map(pick), ...appRuns.map(pick)];
  const heads = [...shells.map((r) => `Shell ${r.report.round + 1}`), ...appRuns.map((r) => `App ${r.report.app === "app" ? r.report.round + 1 : ""}`)];
  md.push("## Side by side", "", "Frames while moving, p95 / p99 / max ms (the shell's GPUI frames, the app's compositor's):", "");
  md.push(`| Phase | ${heads.join(" | ")} |`, `| --- | ${heads.map(() => "---").join(" | ")} |`);
  for (const name of SCENARIOS.filter((n) => !["scroll", "keys"].includes(n))) md.push(`| ${name} | ${both((r) => cell(r.read.frames[name])).join(" | ")} |`);
  md.push("", "The pages' own frames over the same stretches, p95 / p99 / max ms:", "");
  md.push(`| Phase | ${heads.join(" | ")} |`, `| --- | ${heads.map(() => "---").join(" | ")} |`);
  for (const name of SCENARIOS.filter((n) => !["scroll", "keys"].includes(n))) md.push(`| ${name} | ${both((r) => cell(r.read.pages[name])).join(" | ")} |`);
  md.push("", "Load average at each phase (1, 5, 15 min):", "");
  md.push(`| Phase | ${heads.join(" | ")} |`, `| --- | ${heads.map(() => "---").join(" | ")} |`);
  for (const name of SCENARIOS) md.push(`| ${name} | ${both((r) => r.read.frames[name]?.load ?? "–").join(" | ")} |`);
  md.push("", "Input to the page's first frame showing it, p50 / p95 ms (shown of sent):", "");
  md.push(`| Input | ${heads.join(" | ")} |`, `| --- | ${heads.map(() => "---").join(" | ")} |`);
  for (const k of ["scroll:chat", "scroll:page", "key:chat"]) md.push(`| ${k} | ${both((r) => { const s = r.read.inputs[k]; return s?.n ? `${s.p50} / ${s.p95} (${s.n}/${s.sent})` : `– (0/${s?.sent ?? 0})`; }).join(" | ")} |`);
  md.push("", "Frames shown while dragged with a page at another size than its place:", "");
  md.push(`| Surface | ${heads.join(" | ")} |`, `| --- | ${heads.map(() => "---").join(" | ")} |`);
  const kinds = [...new Set(results.flatMap((r) => Object.keys(r.read.resize)))].sort();
  for (const k of kinds) md.push(`| ${k} | ${both((r) => { const s = r.read.resize[k]; return s ? `${s.stale} of ${s.frames}` : "–"; }).join(" | ")} |`);
  md.push("", "Switches, median ms (max): to the crossing, to real content:", "");
  md.push(`| Switch | ${heads.join(" | ")} |`, `| --- | ${heads.map(() => "---").join(" | ")} |`);
  for (const k of ["warm", "cold"])
    md.push(`| ${k} | ${both((r) => { const s = r.read.switches[k]; if (!s) return "–"; const c = s.content.filter(Number.isFinite); return `${s.crossing.length ? median(s.crossing) + " → " : ""}${median(c)} (${c.length ? Math.round(Math.max(...c)) : "–"}), ${c.length} of ${s.content.length}`; }).join(" | ")} |`);
  md.push("", "Memory and rest:", "");
  md.push(`| | ${heads.join(" | ")} |`, `| --- | ${heads.map(() => "---").join(" | ")} |`);
  md.push(`| RSS of the tree, warm / after the moves (MB) | ${both((r) => `${r.report.memory?.warm?.totalMb} / ${r.report.memory?.moved?.totalMb}`).join(" | ")} |`);
  md.push(`| processes after the moves | ${both((r) => r.report.memory?.moved?.processes).join(" | ")} |`);
  md.push(`| renderers after the moves (MB) | ${both((r) => { const t = r.report.memory?.moved?.types?.renderer; return t ? `${t.n}, ${t.mb}` : "–"; }).join(" | ")} |`);
  md.push(`| WindowServer RSS before / warm / after (MB) | ${both((r) => `${r.report.windowServer.before} / ${r.report.windowServer.warm} / ${r.report.windowServer.after}`).join(" | ")} |`);
  md.push(`| CPU seconds in the minute at rest | ${both((r) => r.report.rest?.cpuSeconds).join(" | ")} |`);
  md.push(`| idle wake-ups a second | ${both((r) => r.report.rest?.wakeupsPerSecond).join(" | ")} |`);
  md.push(`| energy (top's POWER, summed) | ${both((r) => r.report.rest?.energy).join(" | ")} |`);
  md.push(`| load at rest | ${both((r) => r.report.rest?.load).join(" | ")} |`);
}
const line = (cells) => md.push(`| ${cells.join(" | ")} |`);
const f = (s) => (s && s.n ? `${s.p50} / ${s.p95} / ${s.p99} / ${s.max}` : "–");
const g = (s) => (s && s.n ? `${s.p95} / ${s.p99} / ${s.max}` : "–");
for (const { report, read } of results) {
  md.push("", `### ${report.app === "shell" ? "Shell" : "Electron app"}, round ${report.round + 1}`, "", `Load: start ${report.load.start}, after the moves ${report.load.moved}, at rest ${report.rest?.load}.`, "");
  line(["Scenario", report.app === "shell" ? "GPUI frames p50 / p95 / p99 / max" : "Compositor frames p50 / p95 / p99 / max", "frames (missed)", "Pages' own p95 / p99 / max", "load"]);
  line(["---", "---", "---", "---", "---"]);
  for (const name of SCENARIOS) {
    const fr = read.frames[name];
    line([name, f(fr), fr ? `${fr.n ?? fr.frames} (${fr.missed})` : "–", g(read.pages[name]), fr?.load ?? "–"]);
  }
  md.push("");
  line(["Input to the page's first frame showing it", "p50 / p95 / p99 / max (ms)", "shown / sent"]);
  line(["---", "---", "---"]);
  for (const [k, s] of Object.entries(read.inputs)) line([k, f(s), `${s.n} / ${s.sent}`]);
  md.push("");
  line(["Size while dragged", "frames shown", "of which the page was another size"]);
  line(["---", "---", "---"]);
  for (const [k, s] of Object.entries(read.resize)) line([k, s.frames, `${s.stale} (${s.frames ? ((100 * s.stale) / s.frames).toFixed(0) : 0} %)`]);
  md.push("");
  line(["Switch", "to the crossing (median ms)", "to real content (median / max ms)", "n"]);
  line(["---", "---", "---", "---"]);
  for (const [k, s] of Object.entries(read.switches)) line([k, median(s.crossing), `${median(s.content)} / ${Math.round(Math.max(...s.content.filter(Number.isFinite)))}`, s.content.length]);
  md.push("");
  const m = report.memory ?? {};
  md.push(
    `Memory (RSS of the whole tree, MB): warm ${m.warm?.totalMb} in ${m.warm?.processes} processes, after the moves ${m.moved?.totalMb}, at rest ${m.rested?.totalMb}. ` +
      `By kind after the moves: ${Object.entries(m.moved?.types ?? {}).map(([k, v]) => `${k} ${v.mb} (${v.n})`).join(", ")}.`,
    `WindowServer RSS (MB): before ${report.windowServer.before}, warm ${report.windowServer.warm}, after quitting ${report.windowServer.after}.`,
    `At rest for ${report.rest?.seconds} s: ${report.rest?.cpuSeconds} CPU seconds, ${report.rest?.wakeupsPerSecond} idle wake-ups a second, energy ${report.rest?.energy} (top's POWER, summed), ${report.rest?.processes} processes; the busiest: ${report.rest?.busiest?.join(", ")}.`,
  );
}
const table = md.join("\n");
console.log(table);
await writeFile(join(out, "table.md"), table + "\n");
log("raw:", out);
process.exit(0);
