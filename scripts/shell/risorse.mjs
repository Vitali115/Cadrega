import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher and a simulated hidden or minimised state");
// What the native shell costs, in its states (docs/shell.md, «Quanto costa»): on throwaway data,
// the shell with its own helper and core, the diagnostic provider only. Every process measured is
// one this script started (the shell's tree): never the person's running app.
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/risorse.mjs [scene=misura|soak] [label=prima] [out=.test-data/risorse] [minutes=4] [tabs=1] [keep=1]
//
// misura: a chat at work («agents 75»: three sub-agents and the wait line) visible, hidden and
//   minimised, then the same chat at rest, visible and hidden. For each state the CPU of the
//   shell, its helper's GPU process, the pages and the core (a share of one core, from each
//   process's CPU time over the state), and at the visible ones the shell's `footprint` and a
//   three-second `sample` of it: how much of its main thread draws, and under what.
// soak: some minutes of chats coming and going in front, the panel and its pages opened and
//   closed, the overview opened and closed, a chat driving browser pages (the deck), with the
//   shell's footprint sampled every twenty seconds: it must level off. `tabs=1`: in each opening
//   of the overview two tabs arrive from its bar and two are closed from it, the windows
//   gliding each time (the text at their scales, d33fdf22's second review).
//
// The window is shielded: never activated, never the pointer's, nearly transparent over the
// others (`CADREGA_SHELL_QUIET`), so it stays in sight and draws as a window the person sees.
import { launchShell } from "../check-shell.mjs";
import { execFileSync, fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { portOwner } from "./pill-cdp.mjs";
import { startBrowserFixtures } from "../browser-fixtures/server.mjs";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const root = resolve(".");
const scene = option("scene", "misura");
const label = option("label", "prima");
const out = resolve(option("out", ".test-data/risorse"), `${scene}-${label}`);
const bin = resolve(option("bin", "target/release/cadrega-shell"));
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

// ── Measures of the shell's own tree ──────────────────────────────────────────────────────

/** The shell and every process under it (its core, its helper, the helper's pages and GPU). */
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
  if (type) return type === "gpu-process" ? "gpu" : type === "renderer" ? "pagine" : sub ? `${type}:${sub}` : type;
  if (/cadrega-shell/.test(command)) return "shell";
  if (/core\.mjs|persistence-worker|workspace-worker|dist\/core/.test(command)) return "core";
  if (/Electron|desktop\/main/.test(command)) return "helper";
  return command.split(/\s/)[0].split("/").pop();
};
/** Each kind's share of one core over `secs` seconds, its processes and their resident memory. */
async function cpu(pid, secs) {
  const at = () => new Map(tree(pid).map((r) => [r.pid, { kind: kind(r.command), cpu: seconds(r.time), rss: r.rss }]));
  const a = at(),
    t0 = Date.now();
  await delay(secs * 1000);
  const b = at(),
    wall = (Date.now() - t0) / 1000;
  const kinds = {};
  for (const [id, r] of b) {
    const used = Math.max(0, r.cpu - (a.get(id)?.cpu ?? r.cpu));
    const k = (kinds[r.kind] ??= { n: 0, cpu: 0, rssMb: 0 });
    k.n++;
    k.cpu += (used / wall) * 100;
    k.rssMb += r.rss / 1024;
  }
  for (const k of Object.values(kinds)) {
    k.cpu = +k.cpu.toFixed(1);
    k.rssMb = Math.round(k.rssMb);
  }
  return { seconds: +wall.toFixed(1), kinds };
}
/** The shell's `footprint`: the total and its largest categories, in MB. */
function footprint(pid, file) {
  const text = execFileSync("footprint", ["-p", String(pid)], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (file) writeFileSync(file, text);
  const total = +(/phys_footprint:\s+([\d.]+)\s*MB/.exec(text)?.[1] ?? /Footprint:\s+([\d.]+)\s*MB/.exec(text)?.[1] ?? 0);
  const unit = (n, u) => (u === "GB" ? n * 1024 : u === "KB" ? n / 1024 : u === "B" ? n / 1048576 : n);
  const parts = [];
  for (const line of text.split("\n")) {
    const m = /^\s*([\d.]+)\s+(GB|MB|KB|B)\s+[\d.]+\s+\w+\s+[\d.]+\s+\w+\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) parts.push({ what: m[4], mb: Math.round(unit(+m[1], m[2])), regions: +m[3] });
  }
  return { mb: total, parts: parts.sort((x, y) => y.mb - x.mb).slice(0, 12) };
}
/** Three seconds of the shell's threads: how much of its main thread draws, and under what. */
function sampled(pid, file) {
  execFileSync("sample", [String(pid), "3", "-file", file], { stdio: "ignore" });
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((l) => /com\.apple\.main-thread/.test(l));
  let end = lines.findIndex((l, i) => i > start && /^\s{4}\d+ Thread_/.test(l));
  if (end < 0) end = lines.length;
  const main = lines.slice(start, end);
  const total = +(/^\s*(\d+)/.exec(main[0])?.[1] ?? 0);
  // Each pattern counted where it first shows in each branch (its least deep lines).
  const under = (re) => {
    const hits = main.map((l) => ({ l, m: /^([\s+!:|]*)(\d+) /.exec(l) })).filter(({ l, m }) => m && re.test(l));
    if (!hits.length) return 0;
    const depth = Math.min(...hits.map((h) => h.m[1].length));
    return hits.filter((h) => h.m[1].length === depth).reduce((s, h) => s + +h.m[2], 0);
  };
  const share = (re) => (total ? Math.round((under(re) / total) * 100) : 0);
  return {
    mainSamples: total,
    drawing: share(/6Window4draw/),
    timeline: share(/12native_frame/),
    layOut: share(/blocks\d*lay_out|8lay_out/),
    footer: share(/10run_footer/),
    shaping: share(/11layout_line|CTLineCreate/),
  };
}

// ── The scene's world ──────────────────────────────────────────────────────────────────────
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR" && key !== "ELECTRON_RUN_AS_NODE"));
const dirOf = mkdtempSync(join(tmpdir(), "cadrega-risorse-"));
const data = join(dirOf, "data"),
  cwd = join(dirOf, "workspace");
for (const d of [data, cwd]) mkdirSync(d, { recursive: true });
const places = {
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dirOf, "bots"),
  CADREGA_CHATS_DIR: join(dirOf, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dirOf, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dirOf, "claude-accounts"),
  CADREGA_DEMO: "1",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_LOGIN_SHELL: "0",
};
writeFileSync(join(data, "pill.json"), JSON.stringify({ right: 640, top: 150 }));
const first = fork(join(root, "dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...clean, ...places, CADREGA_PORT: "0", CADREGA_DESKTOP_BROWSER: "0" } });
const ready = await new Promise((done, reject) => {
  first.once("message", done);
  first.once("exit", (code) => reject(new Error(`core stopped ${code}`)));
});
const pre = { url: ready.url, token: ready.token, cwd };
const chats = [];
for (const title of scene === "soak" ? ["Uno", "Due", "Tre", "Quattro", "Cinque"] : ["Al lavoro"])
  chats.push((await rpc(pre, { method: "conversation.create", title, cwd, provider: "demo", permissions: { demo: "ask" } })).id);
first.kill("SIGTERM");
await new Promise((done) => first.once("exit", done));

const port = 9400 + Math.floor(Math.random() * 400);
const coreFile = join(dirOf, "core.txt");
const go = (name) => join(dirOf, `go-${name}`);
const minutes = Number(option("minutes", "4"));
const tabs = option("tabs", "0") === "1";
const overview = tabs ? "key ctrl-cmd-up; wait 1500; pano-tab; wait 1000; pano-tab; wait 1000; pano-untab; wait 1000; pano-untab; wait 1200" : "key ctrl-cmd-up; wait 2500";
const cycle = tabs ? 15.2 : 12;
// The window's own steps: AppKit's hide and minimise, each when the script says.
const input =
  scene === "soak"
    ? [`wait 6000`, `await ${go("soak")}`, ...Array.from({ length: Math.ceil((minutes * 60) / cycle) }, () => `key ctrl-cmd-right; wait 2500; key shift-cmd-b; wait 2500; ${overview}; key escape; wait 2000; key shift-cmd-b; wait 2500`)].join("; ")
    : [`wait 6000`, `await ${go("hide")}; hide`, `await ${go("show")}; show`, `await ${go("min")}; minimize`, `await ${go("restore")}; restore`, `await ${go("hide2")}; hide`, `await ${go("show2")}; show`].join("; ");
const shell = launchShell(bin, ["--chat", chats[0], "--input", input, "--", "--use-mock-keychain", `--remote-debugging-port=${port}`], {
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    ...clean,
    ...places,
    CADREGA_ROOT: root,
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_SHELL_CORE_FILE: coreFile,
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_SHELL_QUIET: "0.02",
    CADREGA_SHELL_SIZE: "1450x950",
  },
});
let log = "";
shell.stderr.on("data", (chunk) => (log = (log + chunk).slice(-60000)));
const gone = new Promise((done) => shell.once("exit", done));
const processes = () => tree(shell.pid).map((r) => r.pid);
const result = { scene, label, at: new Date().toISOString(), commit: execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(), states: {} };
const say = (state, value) => {
  result.states[state] = value;
  const k = value.cpu?.kinds ?? {};
  const pct = (name) => (k[name] ? `${k[name].cpu}%` : "–");
  console.log(
    `${state.padEnd(22)} shell ${pct("shell").padStart(6)}  gpu ${pct("gpu").padStart(6)}  pagine ${pct("pagine").padStart(6)} (${k.pagine?.n ?? 0})  helper ${pct("helper").padStart(5)}  core ${pct("core").padStart(5)}` +
      (value.footprint ? `  footprint ${value.footprint.mb} MB` : "") +
      (value.sample ? `  draws ${value.sample.drawing}% (timeline ${value.sample.timeline}%, lay_out ${value.sample.layOut}%, footer ${value.sample.footer}%, shaping ${value.sample.shaping}%)` : ""),
  );
};
/** Each page's own work over a state: its process time (Chromium's `ProcessTime`), styles and
 *  layouts recalculated, and the animations it runs. Only this shell's helper is asked. */
async function activity() {
  const { connectTo } = await import("./pill-cdp.mjs");
  const list = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => [])).filter((t) => t.type === "page");
  const watched = [];
  for (const t of list) {
    const c = connectTo(t.webSocketDebuggerUrl);
    try {
      await c.send("Performance.enable");
      // What asks the page for frames: its animation frame callbacks and its mutations, counted.
      await c.evaluate(`(() => { if (window.__risorse) { window.__risorse.raf = 0; window.__risorse.mut = 0; return true; }
        const r = (window.__risorse = { raf: 0, mut: 0 }), ask = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = (f) => { r.raf++; return ask(f); };
        new MutationObserver((list) => (r.mut += list.length)).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        return true; })()`).catch(() => {});
      const m = Object.fromEntries((await c.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
      watched.push({ t, c, m });
    } catch {
      c.close();
    }
  }
  return async (wall) => {
    const rows = [];
    for (const { t, c, m } of watched) {
      try {
        const n = Object.fromEntries((await c.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
        const animations = await c.evaluate("document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a.animationName || a.constructor.name) + '@' + (a.effect?.target?.className?.baseVal ?? a.effect?.target?.className ?? '').toString().split(' ')[0]).slice(0, 6).join(',')").catch(() => null);
        // What the page is: its kind as the shell opened it, else its first element's class.
        const name = await c.evaluate("new URLSearchParams(location.search).get('surface') || new URLSearchParams(location.search).get('kind') || (document.querySelector('.pip-root') ? 'deck' : document.querySelector('.pl-root') ? 'pill' : (document.body.firstElementChild?.firstElementChild?.className || document.body.firstElementChild?.className || '').toString().split(' ')[0])").catch(() => null);
        const asked = await c.evaluate("window.__risorse ? [window.__risorse.raf, window.__risorse.mut] : [0, 0]").catch(() => [0, 0]);
        rows.push({
          rafPerSecond: Math.round(asked[0] / wall),
          mutationsPerSecond: Math.round(asked[1] / wall),
          page: (name || t.title || t.url).slice(0, 40),
          url: t.url.slice(0, 100),
          cpu: +(((n.ProcessTime - m.ProcessTime) / wall) * 100).toFixed(1),
          styles: Math.round(n.RecalcStyleCount - m.RecalcStyleCount),
          layouts: Math.round(n.LayoutCount - m.LayoutCount),
          animations,
        });
      } catch {}
      c.close();
    }
    return rows.sort((a, b) => b.cpu - a.cpu);
  };
}
const state = async (name, secs, { sample = false, print = true } = {}) => {
  const pagesDone = await activity();
  const value = { cpu: await cpu(shell.pid, secs) };
  value.pages = await pagesDone(value.cpu.seconds);
  if (sample) {
    value.footprint = footprint(shell.pid, join(out, `${name}-footprint.txt`));
    value.sample = sampled(shell.pid, join(out, `${name}-sample.txt`));
  }
  if (print) {
    say(name, value);
    const busy = value.pages.filter((p) => p.cpu >= 0.5 || p.animations);
    if (busy.length) console.log(`${" ".repeat(23)}pages: ${busy.map((p) => `${p.page} ${p.cpu}% (${p.styles} styles, ${p.layouts} layouts, ${p.rafPerSecond} frames asked/s, ${p.mutationsPerSecond} mutations/s, ${p.animations ?? "?"} animations)`).join("; ")}`);
  }
  return value;
};
/** The helper's pages, as its DevTools lists them (only this shell's helper is asked). */
async function pages() {
  const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const what = (t) => {
    const u = t.url;
    if (t.type !== "page" && t.type !== "iframe") return t.type;
    if (/^https?:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\//.test(u)) return "scheda del browser (fixture)";
    if (/surface=composer|composer/.test(u)) return "composer";
    if (/pip|deck/.test(u)) return "mazzo (PiP)";
    if (/pill/.test(u)) return "pillola";
    if (/overlay/.test(u)) return "overlay";
    if (/surface=chat|kind=chat/.test(u)) return "pagina di chat";
    if (/^data:|^about:/.test(u)) return u.slice(0, 20);
    return (/surface=([\w-]+)/.exec(u)?.[1] ?? /kind=([\w-]+)/.exec(u)?.[1] ?? new URL(u).pathname.split("/").pop()) || u.slice(0, 40);
  };
  return list.map((t) => ({ type: t.type, what: what(t), title: t.title.slice(0, 60), url: t.url.slice(0, 120) }));
}

let fixtures;
try {
  const [url, token] = await until(async () => {
    const lines = readFileSync(coreFile, "utf8").trim().split("\n");
    return lines.length >= 2 ? lines : undefined;
  }, "the shell's core", 60_000);
  const core = { url, token, cwd };
  const owner = await until(async () => {
    const o = portOwner(port, shell.pid);
    return o.pid ? o : undefined;
  }, `a listener on ${port}`, 40_000);
  if (!owner.ours) throw new Error(`port ${port} belongs to pid ${owner.pid}, not to this shell's helper`);
  await delay(9000);
  const run = (chat, text) => rpc(core, { method: "run.start", conversationId: chat, text, selection: { provider: "demo", model: "" } });
  const busy = async () => (await rpc(core, { method: "bootstrap" })).conversations.some((c) => chats.includes(c.id) && ["running", "approval", "cancelling"].includes(c.state));

  if (scene === "misura") {
    await state("all'avvio, a riposo", 10);
    await run(chats[0], "agents 75");
    await delay(6000);
    await state("al lavoro", 15, { sample: true });
    writeFileSync(go("hide"), "");
    await delay(2500);
    await state("al lavoro, nascosta", 12);
    writeFileSync(go("show"), "");
    await delay(2500);
    writeFileSync(go("min"), "");
    await delay(2500);
    await state("al lavoro, ridotta", 12);
    writeFileSync(go("restore"), "");
    await until(async () => !(await busy()), "the turn's end", 120_000).catch(() => console.log("     (the turn still going after two minutes)"));
    await delay(8000);
    await state("a riposo", 15, { sample: true });
    writeFileSync(go("hide2"), "");
    await delay(2500);
    await state("a riposo, nascosta", 12);
    writeFileSync(go("show2"), "");
    await delay(2000);
    // The targets (docs/shell.md, «Quanto costa»): the shell near nothing at rest and hidden, under
    // a tenth of a core while a chat works; nothing drawn while the window is hidden or minimised.
    const shellCpu = (name) => result.states[name]?.cpu.kinds.shell?.cpu ?? 0;
    result.checks = [
      ["a riposo, la shell sotto il 2 %", shellCpu("a riposo") < 2],
      ["al lavoro, la shell sotto il 10 %", shellCpu("al lavoro") < 10],
      ["nascosta al lavoro, la shell sotto l'1 % (nessun frame)", shellCpu("al lavoro, nascosta") < 1],
      ["ridotta al lavoro, la shell sotto l'1 % (nessun frame)", shellCpu("al lavoro, ridotta") < 1],
      ["nascosta a riposo, la shell sotto l'1 %", shellCpu("a riposo, nascosta") < 1],
    ].map(([what, ok]) => ({ what, ok }));
    for (const c of result.checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.what}`);
    if (label !== "prima" && result.checks.some((c) => !c.ok)) process.exitCode = 1;
    result.pages = await pages();
    result.processes = Object.entries((await cpu(shell.pid, 1)).kinds).map(([k, v]) => `${k} ×${v.n} ${v.rssMb} MB`);
    console.log(`     pages: ${result.pages.length}; processes: ${result.processes.join(", ")}`);
  } else {
    // Pages for the panel: the fixture server's, opened in three of the chats.
    fixtures = await startBrowserFixtures();
    const app = await until(async () => {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
      return list.find((t) => t.type === "page" && /cadrega|127\.0\.0\.1/.test(t.url) && !/pip|pill/.test(t.url));
    }, "an app page", 30_000);
    const { connectTo } = await import("./pill-cdp.mjs");
    const page = connectTo(app.webSocketDebuggerUrl);
    for (const chat of chats.slice(0, 3))
      for (const n of [1, 2])
        await page
          .evaluate(`window.cadregaDesktop?.browser?.action({ conversationId: ${JSON.stringify(chat)}, cwd: "" }, { action: "open", url: ${JSON.stringify(`${fixtures.url}?tab=${n}`)}, newTab: true }).then(() => true, () => false)`)
          .catch(() => false);
    page.close();
    // Pictures in three chats (a screenshot, a viewed file, a generation: each decoded when shown),
    // a page an agent shows in another (its still at rest), then a chat driving browser pages the
    // whole time (the deck's pictures), the others writing now and then.
    for (const chat of [chats[0], chats[2], chats[3]]) await run(chat, "images").catch(() => {});
    await run(chats[4], "widget").catch(() => {});
    await delay(8000);
    await run(chats[1], `pagine ${minutes * 60 + 30} 2`);
    const samples = [];
    const at = () => {
      const f = footprint(shell.pid);
      const t = tree(shell.pid);
      const mb = (k) => Math.round(t.filter((r) => kind(r.command) === k).reduce((s, r) => s + r.rss, 0) / 1024);
      const part = (re) => f.parts.find((p) => re.test(p.what))?.mb ?? 0;
      const row = { s: Math.round((Date.now() - started) / 1000), shell: f.mb, gpuMemory: part(/^IOAccelerator \(graphics\)/), largeHeap: part(/^Malloc Large/), gpuRss: mb("gpu"), pagesRss: mb("pagine"), pages: t.filter((r) => kind(r.command) === "pagine").length, parts: f.parts.slice(0, 3).map((p) => `${p.what} ${p.mb}`) };
      samples.push(row);
      console.log(`${String(row.s).padStart(4)} s  shell ${row.shell} MB (GPU memory ${row.gpuMemory}, large heap ${row.largeHeap})  helper's GPU ${row.gpuRss} MB  pages ${row.pages} (${row.pagesRss} MB)`);
    };
    const started = Date.now();
    at();
    writeFileSync(go("soak"), "");
    let turn = 0;
    while (Date.now() - started < minutes * 60_000) {
      await delay(20_000);
      // Now and then a chat writes (`lavora`): a footer, a roll, an answer.
      const chat = chats[[0, 2, 3, 4][turn++ % 4]];
      await run(chat, "lavora 6").catch(() => {});
      at();
    }
    result.soak = samples;
    const last = samples.slice(-4).map((s) => s.shell);
    result.levelled = Math.max(...last) - Math.min(...last) < 80;
    console.log(`     the last minute: ${Math.min(...last)}–${Math.max(...last)} MB${result.levelled ? ", level" : ", still moving"}`);
    result.final = await state("dopo il soak, a riposo", 10, { sample: true });
  }
} catch (error) {
  console.error(String(error?.stack ?? error));
  console.error(log.slice(-4000));
  process.exitCode = 1;
} finally {
  writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
  shell.kill("SIGTERM");
  await Promise.race([gone, delay(6000)]);
  await fixtures?.close().catch(() => {});
  if (option("keep", "")) console.log(`kept: ${dirOf}`);
  else rmSync(dirOf, { recursive: true, force: true });
  console.log(`     ${join(out, "result.json")}`);
}
