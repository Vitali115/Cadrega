import { requireElectronEntry } from "../../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// The web timeline's accessibility tree (docs/shell.md, "The timeline: accessibility"): each
// chat of the corpus alone in its chat surface, as timeline-reference.mjs opens it (the
// corpus's clock, time zone and locale, the window it is a column of), made as tall as its
// timeline so the virtual list mounts every row, then Chromium's own tree read through the
// DevTools protocol (`Accessibility.getFullAXTree`) under "Conversation timeline": what a
// screen reader is given by the web build today.
//
//   pnpm build && node scripts/shell/timeline-corpus.mjs
//   env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/shell/timeline-a11y/web-tree.mjs \
//     [out=.test-data/timeline-a11y/web] [corpus=.test-data/timeline-corpus] [only=corpus-markdown,…]
//     [views=reasoning,…] [width=760] [window=1440x900] [theme=dark]
//
// Writes <out>/<chat>.<view>.json: { chat, view, tree } where tree is the timeline's node and
// its descendants as Chromium has them (ignored nodes left out, their children lifted;
// InlineTextBox left out): { role, name, props: { level, expanded, checked, url, … }, children }.
// compare.mjs reads it beside the native list's (`cadrega-shell --timeline-a11y`).
import { app, BrowserWindow } from "electron";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(new URL("../../..", import.meta.url).pathname);
const args = process.argv.slice(2).filter((a) => a !== "--");
const option = (name, fallback) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const list = (name, fallback) => option(name, fallback).split(",").filter(Boolean);
const out = resolve(option("out", join(root, ".test-data/timeline-a11y/web")));
const corpusDir = resolve(option("corpus", join(root, ".test-data/timeline-corpus")));
const only = list("only", "");
const views = list("views", "");
const width = Number(option("width", "760"));
const shellWindow = option("window", "1440x900").split("x").map(Number);
const theme = option("theme", "dark");
const MAX_PAGE = 16000;

const profile = mkdtempSync(join(tmpdir(), "cadrega-a11y-profile-"));
app.setPath("userData", profile);
app.commandLine.appendSwitch("force-device-scale-factor", "2");
// Chromium builds its tree for the protocol whatever the platform's readers.
app.commandLine.appendSwitch("force-renderer-accessibility");
const corpus = existsSync(join(corpusDir, "corpus.json")) ? JSON.parse(readFileSync(join(corpusDir, "corpus.json"), "utf8")) : null;
if (!corpus) {
  console.error(`${corpusDir}/corpus.json: none (node scripts/shell/timeline-corpus.mjs)`);
  process.exit(1);
}
process.env.TZ = corpus.timeZone ?? "Europe/Rome";
app.commandLine.appendSwitch("lang", corpus.locale ?? "it-IT");

const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

function startCore(data) {
  const core = spawn("node", ["dist/core/core.mjs"], {
    cwd: root,
    env: { ...process.env, CADREGA_DATA_DIR: data, CADREGA_WORKSPACE: data, CADREGA_DEMO: "1", CADREGA_FROZEN_RUNS: "1", CADREGA_USAGE: "0", CADREGA_PULL_REQUESTS: "0", ELECTRON_RUN_AS_NODE: undefined },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const address = new Promise((ok, fail) => {
    let text = "";
    core.stdout.on("data", (chunk) => {
      text += chunk;
      const found = /Cadrega 3: (\S+)/.exec(text);
      if (found) ok(found[1]);
    });
    core.on("exit", (code) => fail(new Error(`the core stopped (${code})`)));
  });
  return { core, address };
}

/** The page's clock at the corpus's moment, and a shell's context (the window it is a column of). */
const freeze = (now, size) => `(() => {
  const Real = Date, NOW = ${now};
  class Frozen extends Real {
    constructor(...a) { if (a.length) super(...a); else super(NOW); }
    static now() { return NOW; }
  }
  globalThis.Date = Frozen;
  try { localStorage.setItem("cadrega.activityPanel", "0"); } catch {}
  const context = { visible: true, window: ${JSON.stringify(size)} };
  window.cadregaDesktop = { shell: { request: async () => {}, onContext: (listener) => (listener(context), () => {}) } };
})()`;

async function settled(quiet = 600, limit = 15000) {
  const start = performance.now();
  while (!document.querySelector(".chat-scroll [data-index]") && performance.now() - start < limit) await new Promise((r) => setTimeout(r, 100));
  let last = performance.now();
  const observer = new MutationObserver(() => (last = performance.now()));
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  while (performance.now() - start < limit) {
    await new Promise((r) => setTimeout(r, 100));
    if (document.fonts.status === "loaded" && performance.now() - last > quiet) break;
  }
  observer.disconnect();
  return !!document.querySelector(".chat-scroll [data-index]");
}

function measure() {
  const s = document.querySelector(".chat-scroll");
  return { scrollHeight: s.scrollHeight, clientHeight: s.clientHeight, inner: innerHeight };
}

/** Chromium's nodes under the timeline's, ignored ones lifted, as plain objects. */
function tree(nodes) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const timeline = nodes.find((n) => !n.ignored && n.name?.value === "Conversation timeline");
  if (!timeline) return null;
  const props = (n) => {
    const p = {};
    for (const { name, value } of n.properties ?? []) {
      if (["level", "expanded", "checked", "url", "disabled", "haspopup", "live", "busy", "hiddenRoot", "focusable", "settable", "invalid", "roledescription", "selected", "pressed"].includes(name)) p[name] = value?.value;
    }
    return p;
  };
  const walk = (n) => {
    const kids = [];
    for (const id of n.childIds ?? []) {
      const c = byId.get(id);
      if (!c) continue;
      if (c.ignored) kids.push(...walk(c).children);
      else if (c.role?.value !== "InlineTextBox") kids.push(walk(c));
    }
    const node = { role: n.role?.value ?? "", name: n.name?.value ?? "", props: props(n), children: kids };
    if (n.description?.value) node.description = n.description.value;
    if (n.value?.value !== undefined && n.value.value !== "") node.value = String(n.value.value);
    return node;
  };
  return walk(timeline);
}

async function render(address, chat, view) {
  const [origin, token] = address.split("/#");
  const preload = join(profile, `freeze-${corpus.now}.cjs`);
  writeFileSync(preload, freeze(corpus.now, shellWindow));
  const window = new BrowserWindow({
    show: false,
    width,
    height: 900,
    useContentSize: true,
    enableLargerThanScreen: true,
    webPreferences: { backgroundThrottling: false, preload, contextIsolation: false, sandbox: false },
  });
  const page = window.webContents;
  const run = async (fn, ...a) => {
    const value = await page.executeJavaScript(`(async () => { try { return await (${fn})(${a.map((v) => JSON.stringify(v)).join(",")}); } catch (e) { return { __error: String(e && e.stack || e) }; } })()`);
    if (value?.__error) throw new Error(`${fn.name}: ${value.__error}`);
    return value;
  };
  try {
    await window.loadURL(`${origin}/?surface=chat&conversation=${encodeURIComponent(chat)}#${token}`);
    page.setZoomFactor(1);
    if (!(await run(settled))) throw new Error("no timeline rows after 15 s");
    // As tall as the timeline: the virtual list mounts every row.
    let m = await run(measure);
    for (let i = 0; i < 6 && m.scrollHeight > m.clientHeight; i++) {
      const height = Math.min(MAX_PAGE, Math.ceil(m.inner + m.scrollHeight - m.clientHeight));
      window.setContentSize(width, height);
      await run(settled, 400, 8000);
      m = await run(measure);
      if (height >= MAX_PAGE) break;
    }
    page.debugger.attach("1.3");
    await page.debugger.sendCommand("Accessibility.enable");
    const { nodes } = await page.debugger.sendCommand("Accessibility.getFullAXTree");
    page.debugger.detach();
    const t = tree(nodes);
    if (!t) throw new Error(`no "Conversation timeline" among ${nodes.length} nodes`);
    writeFileSync(join(out, `${chat}.${view}.json`), JSON.stringify({ schema: "cadrega.timeline-a11y/1", renderer: "web", chat, view, width, tree: t }, null, 1));
    const count = (n) => 1 + n.children.reduce((s, c) => s + count(c), 0);
    log(`${chat}.${view}: ${count(t)} nodes${m.scrollHeight > m.clientHeight + 1 ? " (taller than the page: rows past it left out)" : ""}`);
  } finally {
    window.destroy();
  }
}

async function main() {
  mkdirSync(out, { recursive: true });
  const data = mkdtempSync(join(tmpdir(), "cadrega-a11y-data-"));
  cpSync(join(corpusDir, "data"), data, { recursive: true });
  const look = JSON.parse(readFileSync(join(data, "appearance.json"), "utf8"));
  const { core, address } = startCore(data);
  let failed = 0;
  try {
    const where = await address;
    const [origin, token] = where.split("/#");
    const rpc = (body) => fetch(`${origin}/rpc`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }).then((r) => r.json());
    for (const chat of corpus.chats.filter((c) => !only.length || only.includes(c.id)))
      for (const view of chat.views.filter((v) => !views.length || views.includes(v))) {
        const saved = await rpc({ method: "appearance.save", appearance: { ...look, theme, transcriptView: view, transcriptViews: {} } });
        if (saved.error) throw new Error(`appearance.save: ${JSON.stringify(saved.error)}`);
        try {
          await render(where, chat.id, view);
        } catch (error) {
          failed++;
          log(`${chat.id}.${view}: ${error.message}`);
        }
      }
  } finally {
    await new Promise((done) => {
      core.once("exit", done);
      core.kill();
    });
    rmSync(data, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
  }
  return failed ? 1 : 0;
}

app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  let code = 0;
  try {
    code = await main();
  } catch (error) {
    console.error(error);
    code = 1;
  }
  app.exit(code);
});
