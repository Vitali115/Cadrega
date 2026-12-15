import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// Long chats, checked in the real app: writes the fixture of fixture.ts into a
// fresh data folder, starts a built Cadrega on it in a window nobody sees, and
// reads every timeline as a person would, with the wheel:
//   chat, chat with the 800-record turn open, floating chat over a full view,
//   Bot chat, one subagent's lane, and a long turn streaming while the reader
//   is higher up. Any jump, overlap, stranded window, button, cut turn or
//   misaligned row fails the run.
// Usage: pnpm build && ELECTRON=<electron binary> node scripts/long-timeline/run.mjs [--dist dist] [--keep]
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const dist = resolve(flag("--dist", "dist"));
const keep = args.includes("--keep");
const root = resolve(".test-data/long-timeline-fixture");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const dataDir = join(root, `data-${stamp}`),
  workspace = join(root, "ws"),
  reportDir = join(root, `report-${stamp}`);
await mkdir(dataDir, { recursive: true });
await mkdir(workspace, { recursive: true });
await mkdir(reportDir, { recursive: true });

// 1. The fixture, through the core's own Database.
const bundle = join(root, "fixture.mjs");
await build({
  entryPoints: [resolve("scripts/long-timeline/fixture.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  outfile: bundle,
  logLevel: "warning",
  alias: { "@cadrega/contracts": resolve("packages/contracts/src/index.ts"), "@cadrega/i18n": resolve("packages/i18n/src/index.ts") },
});
const { writeFixture } = await import(`${bundle}?${stamp}`);
const fixture = writeFixture(dataDir, workspace);

// 2. The app, in a transparent window that never takes the pointer or the focus.
const wrapper = join(dataDir, "quiet-main.cjs");
await writeFile(
  wrapper,
  `const Module = require("module");
const electron = require("electron");
class QuietWindow extends electron.BrowserWindow {
  constructor(options = {}) {
    super({ ...options, show: false, width: 1728, height: 1000, webPreferences: { ...(options.webPreferences ?? {}), backgroundThrottling: false } });
    this.setOpacity(0);
    this.setIgnoreMouseEvents(true);
  }
  show() { this.setOpacity(0); this.showInactive(); }
  focus() {}
  isVisible() { return true; }
}
const shim = {};
for (const key of Object.keys(electron))
  Object.defineProperty(shim, key, { enumerable: true, get: () => (key === "BrowserWindow" ? QuietWindow : electron[key]) });
const load = Module._load;
Module._load = function (request, ...rest) { return request === "electron" ? shim : load.call(this, request, ...rest); };
electron.app.setActivationPolicy?.("accessory");
require(${JSON.stringify(join(dist, "desktop/main.cjs"))});
`,
);
const binary =
  process.env.ELECTRON ?? createRequire(import.meta.url)("electron");
const port = 9500 + Math.floor(Math.random() * 300);
const env = { ...process.env, CADREGA_DATA_DIR: dataDir, CADREGA_WORKSPACE: workspace, CADREGA_DEMO: "1" };
delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(binary, [wrapper, `--remote-debugging-port=${port}`], {
  env,
  detached: true,
  stdio: ["ignore", "ignore", "pipe"],
});
let log = "";
app.stderr.on("data", (c) => (log = (log + c).slice(-4000)));
app.on("exit", (code, signal) => console.error(`the app went away: ${signal ?? code}\n${log.slice(-1500)}`));
const stop = () => {
  try {
    process.kill(-app.pid, "SIGTERM");
  } catch {}
};

// 3. CDP.
async function connect() {
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      for (const t of list.filter((t) => t.type === "page" && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url))) {
        const s = await session(t.webSocketDebuggerUrl);
        if (await s.evaluate("!!document.querySelector('#shell') && !!sessionStorage.getItem('cadrega-local-session')")) return s;
        s.close();
      }
    } catch {}
  }
  throw new Error("the app did not start: " + log);
}
async function session(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    m.error ? w.reject(new Error(m.error.message)) : w.ok(m.result);
  };
  const cdp = (method, params = {}) =>
    new Promise((ok, reject) => {
      waiting.set(++id, { ok, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const s = {
    cdp,
    evaluate,
    close: () => ws.close(),
    rpc: (command) =>
      evaluate(`(async () => { const r = await fetch('/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem('cadrega-local-session') }, body: ${JSON.stringify(JSON.stringify(command))} }); const d = await r.json(); if (d.error) throw new Error(JSON.stringify(d.error)); return d.result; })()`),
    shot: async (name) => {
      const r = await cdp("Page.captureScreenshot", { format: "png" });
      await writeFile(join(reportDir, name), Buffer.from(r.data, "base64"));
    },
    mouse: (type, x, y, extra = {}) => cdp("Input.dispatchMouseEvent", { type, x, y, ...extra }),
    wheel: (dy, x, y) => cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: dy }),
    /** The first visible element matching `sel` (and holding `text`), brought into view. */
    find: (sel, text = "") =>
      evaluate(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.offsetParent && (e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`),
  };
  s.click = async (sel, text) => {
    const r = await s.find(sel, text);
    if (!r) throw new Error(`nothing to click: ${sel} ${text ?? ""}`);
    await s.mouse("mouseMoved", r.cx, r.cy);
    await s.mouse("mousePressed", r.cx, r.cy, { button: "left", clickCount: 1 });
    await s.mouse("mouseReleased", r.cx, r.cy, { button: "left", clickCount: 1 });
    return r;
  };
  return s;
}

// What a scroller shows: its rows, their overlaps, and what is in view.
const metrics = (s, sel) =>
  s.evaluate(`(() => {
    const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.offsetParent);
    if (!e) return null;
    const box = e.getBoundingClientRect();
    const rows = [...e.querySelectorAll('[data-anchor-id]')].map(r => {
      const b = r.getBoundingClientRect();
      return { top: b.top - box.top, bottom: b.bottom - box.top, text: (r.innerText || '').replace(/\\s+/g, ' ').slice(0, 60) };
    }).sort((a, b) => a.top - b.top);
    const overlaps = [];
    for (let k = 1; k < rows.length; k++) if (rows[k].top < rows[k - 1].bottom - 1) overlaps.push(rows[k - 1].text + ' / ' + rows[k].text);
    return {
      top: e.scrollTop, height: e.scrollHeight, client: e.clientHeight, overlaps,
      visible: rows.filter(r => r.bottom > 0 && r.top < box.height).map(r => r.text),
      atEnd: e.querySelector('.timeline-foot')?.dataset.atEnd ?? null,
      notes: e.querySelectorAll('.work-window-note').length,
      button: !!e.querySelector('.load-history'),
      text: e.innerText,
    };
  })()`);
// A record near the view's middle; after a wheel of dy it must have moved by dy.
const anchor = (s, sel) =>
  s.evaluate(`(() => {
    const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.offsetParent);
    const box = e.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + 60, box.top + box.height / 2);
    const node = hit?.closest('[data-item-id],[data-anchor-id]');
    return { top: e.scrollTop, height: e.scrollHeight, client: e.clientHeight, id: node ? (node.dataset.itemId ?? node.dataset.anchorId) : null, y: node ? node.getBoundingClientRect().top - box.top : null };
  })()`);
/** Wheel to the very top, then back to the end; every step is checked. */
async function read(s, sel, step = 400, name) {
  const r = await s.find(sel);
  const problems = [],
    seen = new Set();
  const walk = async (dy, done) => {
    let still = 0;
    for (let k = 0; k < 1200; k++) {
      const a = await anchor(s, sel);
      await s.wheel(dy, r.cx, r.cy);
      await sleep(90);
      const b = await anchor(s, sel);
      const m = await metrics(s, sel);
      for (const row of m.visible) seen.add(row);
      const moved = a.id && a.id === b.id ? b.y - a.y + dy : 0;
      // At an end the wheel is clamped; elsewhere the text under it moves by exactly dy.
      const free = dy < 0 ? b.top > 0 : b.top + b.client < b.height - 2;
      if (free && Math.abs(moved) > 40) problems.push({ step: k, jump: Math.round(moved), visible: m.visible.slice(0, 2) });
      if (m.overlaps.length) problems.push({ step: k, overlaps: m.overlaps.slice(0, 2) });
      if (done(b)) {
        if (++still > 10) return;
        await sleep(250);
      } else still = 0;
    }
    problems.push({ stuck: dy < 0 ? "never reached the top" : "never reached the end" });
  };
  await walk(-step, (b) => b.top <= 0);
  const top = await metrics(s, sel);
  if (name) await s.shot(`${name}-top.png`);
  await walk(step, (b) => b.top + b.client >= b.height - 2);
  const end = await metrics(s, sel);
  return { problems, top, end, seen: [...seen] };
}

const report = { fixture, checks: [] };
const check = (name, ok, details = {}) => {
  report.checks.push({ name, ok: !!ok, ...details });
  console.log(`${ok ? "✓" : "✗"} ${name}`, ok ? "" : JSON.stringify(details).slice(0, 600));
};
let s;
try {
  s = await connect();
  // A sidebar row: the deepest element whose text starts with the title.
  const rowOf = async (title) => {
    const r = await s.evaluate(`(() => { const e = [...document.querySelectorAll('#sidebar *')].filter(e => e.offsetParent && e.children.length < 8 && (e.textContent || '').trim().startsWith(${JSON.stringify(title)})).at(-1); if (!e) return null; const r = e.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
    if (!r) throw new Error("no sidebar row " + title);
    await s.mouse("mouseMoved", r.cx, r.cy);
    await s.mouse("mousePressed", r.cx, r.cy, { button: "left", clickCount: 1 });
    await s.mouse("mouseReleased", r.cx, r.cy, { button: "left", clickCount: 1 });
  };
  const chat = ".chat-scroll";

  // Chat: opens at its end, reads to the first message and back, whole turns only.
  await rowOf("Fixture · chat lunga");
  await sleep(2500);
  let m = await metrics(s, chat);
  check("chat opens at its end", m.atEnd === "true", { top: m.top, height: m.height });
  const walk = await read(s, chat, 400, "chat");
  check("chat reads to the top and back without jumps or overlaps", !walk.problems.length, { problems: walk.problems.slice(0, 5) });
  check("chat reaches its first message", /Carica la chat lunga/.test(walk.top.text), { visible: walk.top.visible });
  check("every turn is read whole: no loaded-activity note", walk.top.notes === 0 && walk.end.notes === 0);
  check(
    "the failed and interrupted turns keep their headers",
    walk.seen.some((row) => row.startsWith("Failed after")) &&
      walk.seen.some((row) => row.startsWith("Interrupted after")),
  );
  check("chat ends at its last reply", walk.end.atEnd === "true" && /Fatto\./.test(walk.end.text.slice(-3000)));
  await s.shot("chat-end.png");

  // The 800-record turn, open: read through all of it.
  await s.evaluate(`(() => { const e = document.querySelector('${chat}'); e.scrollTop = 0; })()`);
  await sleep(1500);
  // The turn of "Ricerca con un subagente": its header follows that message.
  const opened = await s.evaluate(`(async () => {
    const e = document.querySelector('${chat}');
    for (let i = 0; i < 80; i++) {
      const rows = [...e.querySelectorAll('[data-anchor-id]')];
      const at = rows.findIndex(r => r.innerText.includes('Ricerca con un subagente'));
      const h = at >= 0 && rows[at + 1]?.querySelector('.cadrega-run-work-section__header');
      if (h) { h.scrollIntoView({ block: 'center' }); await new Promise(r => setTimeout(r, 300)); h.click(); return h.getAttribute('aria-expanded'); }
      e.scrollTop += 600; await new Promise(r => setTimeout(r, 120));
    }
    return null;
  })()`);
  await sleep(1200);
  const failedOpen = await s.evaluate(`document.querySelectorAll('${chat} [data-item-status="failed"] > .work-item-toggle[aria-expanded="true"]').length`);
  check("failed tools stay closed until asked", failedOpen === 0, { failedOpen });
  const inside = await read(s, chat, 300);
  check("the open 800-record turn reads without jumps or overlaps", opened !== null && !inside.problems.length, { opened, problems: inside.problems.slice(0, 5) });

  // Floating chat over a full-view tab: the same reading.
  await s.click('button[aria-label="Nuova scheda"]');
  await sleep(1200);
  await s.click('button[aria-label="Passa alla visualizzazione completa"]');
  await sleep(1500);
  await s.click(".fc-foot textarea");
  await sleep(1500);
  const floating = ".fc-body .chat-scroll";
  m = await metrics(s, floating);
  check("floating chat opens at its end", m?.atEnd === "true", { m: m && { top: m.top, height: m.height } });
  const float = await read(s, floating, 400, "floating");
  check("floating chat reads to the top and back without jumps or overlaps", !float.problems.length, { problems: float.problems.slice(0, 5) });
  check("floating chat reaches the first message", /Carica la chat lunga/.test(float.top.text));
  await s.shot("floating-end.png");

  // One subagent's lane: journal order, one inset for every row.
  await s.evaluate(`document.querySelector('.fc-foot textarea')?.blur()`);
  await s.click('button[aria-label="Esci dalla visualizzazione completa"]');
  await sleep(1000);
  await s.click(".tool-grid button, button", "Subagenti");
  await sleep(1500);
  await s.click(".sa-row", "Ricerca fixture lunga");
  await sleep(2000);
  if ((await s.evaluate(`document.querySelector('.sa-lane .cadrega-run-work-section__header')?.getAttribute('aria-expanded')`)) === "false") {
    await s.click(".sa-lane .cadrega-run-work-section__header");
    await sleep(800);
  }
  const lane = await s.evaluate(`(() => {
    const lane = document.querySelector('.sa-lane');
    const body = lane.querySelector('.cadrega-run-work-section__body');
    const left = (el) => el && Math.round(el.getBoundingClientRect().left);
    const rows = [...body.children].map(el => ({
      kind: el.classList.contains('work-kind-assistant') ? 'text' : el.classList.contains('sa-event') ? 'event' : 'tool',
      x: left(el.querySelector('.work-prose > *') ?? el.querySelector('.work-item-toggle, .cadrega-timeline-activity-group__title') ?? el),
    }));
    return { header: left(lane.querySelector('.cadrega-run-work-section__title')), rows, reply: left(lane.querySelector('.work-final-answer .work-prose > *')) };
  })()`);
  const kinds = lane.rows.map((r) => r.kind);
  const texts = kinds.filter((k) => k === "text").length;
  const interleaved = kinds[0] === "text" && kinds.slice(0, 12).includes("tool") && kinds.slice(1, 12).includes("text");
  check("the lane keeps text and tools in journal order", interleaved && texts > 10, { first: kinds.slice(0, 10).join(" ") });
  const xs = new Set([lane.header, lane.reply, ...lane.rows.map((r) => r.x)]);
  check("every lane row and the reply share one inset", xs.size === 1, { xs: [...xs] });
  await s.shot("lane.png");

  // The Bot chat: no button, earlier messages arrive by themselves.
  await s.click('[aria-label="Fixture"]');
  await sleep(2500);
  const bot = ".bot-scroll";
  m = await metrics(s, bot);
  const botEnd = m && m.height - m.top - m.client < 4;
  check("Bot chat opens at its end with no button", botEnd && !m.button, { m: m && { top: m.top, height: m.height, button: m.button } });
  const botWalk = await read(s, bot, 400, "bot");
  check("Bot chat reads to its first message without jumps", !botWalk.problems.length && /Messaggio 1:/.test(botWalk.top.text) && !botWalk.top.button, { problems: botWalk.problems.slice(0, 5), visible: botWalk.top.visible });
  await s.shot("bot-end.png");

  // A long turn streams while the reader is higher up.
  const conversation = await s.rpc({ method: "conversation.create", cwd: workspace, provider: "demo", title: "Fixture · live" });
  await sleep(800);
  await rowOf("Fixture · live");
  await sleep(800);
  await s.rpc({ method: "run.start", conversationId: conversation.id, text: "stress 18" });
  let missed = 0;
  for (let k = 0; k < 24; k++) {
    await sleep(250);
    const a = await anchor(s, chat);
    if (a.height > a.client + 60 && a.height - a.top - a.client > 80) missed++;
  }
  check("a streaming turn is followed while the view is at its end", missed <= 3, { missed });
  const box = await s.find(chat);
  for (let k = 0; k < 6; k++) {
    await s.wheel(-500, box.cx, box.cy);
    await sleep(60);
  }
  await sleep(400);
  let before = await anchor(s, chat),
    drift = 0,
    running = true;
  for (let k = 0; running && k < 400; k++) {
    await sleep(250);
    const now = await anchor(s, chat);
    if (now.id && now.id === before.id) drift = Math.max(drift, Math.abs(now.y - before.y));
    before = now;
    if (k % 8 === 0)
      running = !!(await s.rpc({ method: "bootstrap" })).conversations.find((c) => c.id === conversation.id)?.runId;
  }
  check("what is read holds still while the turn grows below", drift <= 2, { drift });
  await sleep(1500);
  await s.click(".jump-latest");
  await sleep(1500);
  m = await metrics(s, chat);
  check("after the turn, the way back lands on its reply", m.atEnd === "true" && /Stress run complete/.test(m.text) && !m.overlaps.length);
  await s.shot("live-end.png");
} catch (error) {
  check("run", false, { error: String(error?.stack ?? error) });
} finally {
  await writeFile(join(reportDir, "report.json"), JSON.stringify(report, null, 1));
  s?.close();
  if (!keep) stop();
}
const failed = report.checks.filter((c) => !c.ok);
console.log(`\n${report.checks.length - failed.length}/${report.checks.length} checks passed · ${reportDir}`);
process.exit(failed.length ? 1 : 0);
