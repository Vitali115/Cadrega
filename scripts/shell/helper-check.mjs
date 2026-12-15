import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// Helper mode's self-check (docs/shell.md): this script plays the native shell. It starts
// the core as the shell does, listens on a Unix socket of its own, starts this worktree's
// Electron in helper mode on it (a temporary data folder, demo data), says where the core is,
// and checks what the shell relies on: `ready`, layers and first paint of the app's surfaces
// and of a browser tab's, where their windows sit, frames while nobody sees them, focus and
// input methods, keys, two fingers with their phases, what a surface asks of the window, its
// context, the tab's chrome and commands, and what a <select> does. Then text input beyond
// compositions (the field said back, replacements, cancelling, the composition's boxes, ⌘
// and ⌃ chords with their editing commands) and drag and drop (a file and a chat dropped
// on a composer, the drop effect, leaving, a page's own drag carried by the shell and
// ended, a dragged image's file). Then `quit`: the helper goes, the core stays until the
// shell's end of its stdin closes. Nothing here touches the clipboard.
//
//   pnpm build && node scripts/shell/helper-check.mjs
//
// Pages are read with a message only CADREGA_SHELL_CHECK=1 lets through (`check.eval`).
// The <select> probe opens a real native menu for a second, where the surface sits on the
// main display; the window list is read with JXA (no permission needed).
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync, openSync, readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { startCore } from "./core.mjs";

const root = resolve(new URL("../..", import.meta.url).pathname);
const electron = createRequire(import.meta.url)("electron");
// A short path: Unix socket paths are limited to 104 bytes on macOS.
const temp = mkdtempSync("/tmp/cadrega-helper-");
const socketPath = join(temp, "shell.sock");
const logPath = join(temp, "helper.log");
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const note = (text) => console.log(`     ${text}`);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// The test pages the browser tab loads.
const PAGE = `<!doctype html><title>Helper check</title><body style="margin:0;font:16px system-ui">
<input id=f style="position:absolute;left:20px;top:20px;width:240px;height:28px">
<select id=s style="position:absolute;left:20px;top:80px;width:160px;height:28px"><option>uno<option>due<option>tre</select>
<a id=l href="/second" style="position:absolute;left:20px;top:140px;font-size:20px">a link to drag</a>
<div id=dead style="position:absolute;left:300px;top:20px;width:200px;height:100px;background:#eee"></div>
<script>addEventListener("dragend", (e) => (window.ended = e.dataTransfer.dropEffect));</script>
<div style="height:4000px"></div>`;
const http = createHttpServer((request, response) => {
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(request.url === "/second" ? "<!doctype html><title>Second</title><p>second" : PAGE);
});
await new Promise((done) => http.listen(0, "127.0.0.1", done));
const site = `http://127.0.0.1:${http.address().port}`;

const log = openSync(logPath, "w");
const env = { ...process.env, CADREGA_DATA_DIR: join(temp, "data"), CADREGA_DEMO: "1" };
delete env.ELECTRON_RUN_AS_NODE;
// The core, as the shell starts it.
const core = startCore({ root, env, link: join(temp, "core.sock"), log });
core.ready.catch(() => {});

// The shell's end of the socket; the first thing a helper hears is where the core is.
const inbox = [];
const waiters = new Set();
let send = () => {};
let endLink = () => {};
const connected = new Promise((done) => {
  const server = createServer((socket) => {
    endLink = () => socket.end();
    send = (message) => socket.write(JSON.stringify(message) + "\n");
    void core.ready.then((where) => send({ type: "core.ready", ...where }), () => {});
    createInterface({ input: socket }).on("line", (line) => {
      const message = JSON.parse(line);
      inbox.push(message);
      for (const waiter of [...waiters]) waiter();
    });
    done(server);
  });
  server.listen(socketPath);
});
/** The first message from the helper that `match` accepts, from `since` on. */
function expect(match, timeout = 20000, since = 0) {
  return new Promise((done) => {
    const look = () => {
      const found = inbox.slice(since).find(match);
      if (!found) return false;
      waiters.delete(look);
      clearTimeout(timer);
      done(found);
      return true;
    };
    const timer = setTimeout(() => {
      waiters.delete(look);
      done(null);
    }, timeout);
    if (!look()) waiters.add(look);
  });
}
let refs = 0;
/** A script's value in a surface's page. */
async function evaluate(id, script, timeout = 5000) {
  const ref = ++refs;
  const since = inbox.length;
  send({ type: "check.eval", id, ref, script });
  const result = await expect((m) => m.type === "check.result" && m.ref === ref, timeout, since);
  if (!result) return { error: "no answer" };
  return result;
}
const value = async (id, script) => (await evaluate(id, script)).value;
/** The helper's windows on screen, and the frontmost app (JXA, no permission needed). */
const probe = join(temp, "windows.js");
writeFileSync(probe, `ObjC.import('CoreGraphics'); ObjC.import('AppKit');
function run(argv) {
  const pid = Number(argv[0]);
  const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0));
  const out = [];
  for (let i = 0; i < list.count; i++) {
    const w = list.objectAtIndex(i);
    if (w.objectForKey('kCGWindowOwnerPID').js !== pid) continue;
    const b = w.objectForKey('kCGWindowBounds');
    out.push({ layer: w.objectForKey('kCGWindowLayer').js, alpha: w.objectForKey('kCGWindowAlpha').js, x: b.objectForKey('X').js, y: b.objectForKey('Y').js, width: b.objectForKey('Width').js, height: b.objectForKey('Height').js });
  }
  return JSON.stringify({ windows: out, front: $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier });
}`);
const windows = () =>
  process.platform === "darwin" ? JSON.parse(execFileSync("osascript", ["-l", "JavaScript", probe, String(helper.pid)], { encoding: "utf8" })) : { windows: [], front: 0 };
/** Whether the helper has made itself the active app: the shell's window must stay key. */
const passive = (when) => check(`the helper stays in the background ${when}`, windows().front !== helper.pid);

const started = Date.now();
const helper = spawn(electron, ["."], { cwd: root, env: { ...env, CADREGA_SHELL_SOCKET: socketPath, CADREGA_SHELL_CHECK: "1" }, stdio: ["ignore", log, log] });
let exited = null;
const exit = new Promise((done) => helper.once("exit", (code, signal) => done((exited = { code, signal }))));
const timeout = setTimeout(() => {
  console.error("Check timed out");
  helper.kill("SIGKILL");
  core.child.kill("SIGKILL");
  process.exit(1);
}, 180000);

try {
  const server = await Promise.race([connected, wait(30000).then(() => null)]);
  check("the helper connects to the shell's socket", !!server);
  if (!server) throw new Error("no connection");
  // The shell's window, on the main display (scale 2 on this machine's built-in screen).
  const origin = { x: 120, y: 140 };
  send({ type: "shell.window", ...origin, width: 1200, height: 800, scale: 2 });
  passive("at launch");
  const ready = await expect((m) => m.type === "ready", 60000);
  const where = await core.ready;
  check("ready {url, token} once connected to the core's link", ready?.url === where.url && ready?.token === where.token, ready ? `${Date.now() - started} ms` : "");
  if (!ready) throw new Error("no ready");
  const health = await fetch(ready.url).then((r) => r.status, () => 0);
  check("the core answers at that url", health === 200, `HTTP ${health}`);
  // The core is the shell's, not the helper's.
  // pgrep finds nothing: it says so by failing.
  let forked = "";
  try {
    forked = execFileSync("pgrep", ["-P", String(helper.pid), "-f", "dist/core/core.mjs"], { encoding: "utf8" }).trim();
  } catch {}
  check("the helper forks no core of its own", !forked, forked);

  // The app's own pages.
  const settings = "settings#1";
  const chat = `chat:${randomUUID()}#1`;
  send({ type: "surface.open", id: settings, query: { surface: "settings" }, width: 900, height: 700 });
  send({ type: "surface.open", id: chat, query: { surface: "chat", conversation: randomUUID() }, width: 700, height: 800 });
  for (const id of [settings, chat]) {
    const layers = await expect((m) => m.type === "surface.layers" && m.id === id);
    check(`surface.layers for ${id.split(":")[0].split("#")[0]}`, layers?.contextId > 0, `contextId ${layers?.contextId}`);
    const shown = await expect((m) => m.type === "surface.ready" && m.id === id);
    check(`surface.ready for ${id.split(":")[0].split("#")[0]}`, !!shown);
  }
  check("no surface.gone so far", !inbox.some((m) => m.type === "surface.gone"));
  passive("with surfaces open");
  // The app rewrites its address once loaded: the query it was opened with is the navigation's.
  const query = await value(settings, "new URL(performance.getEntriesByType('navigation')[0].name).search");
  check("the page has its query", query === "?surface=settings", query);
  const place = await value(settings, "[screenX, screenY, innerWidth, innerHeight, devicePixelRatio]");
  check("its window sits at the shell's window, at its size", place?.[0] === origin.x && place?.[1] === origin.y && place?.[2] === 900 && place?.[3] === 700, JSON.stringify(place));
  send({ type: "surface.frame", id: settings, x: 300, y: 260, width: 900, height: 700 });
  await wait(150);
  const framed = await value(settings, "[screenX, screenY]");
  check("surface.frame moves it where the person sees it", framed?.[0] === 300 && framed?.[1] === 260, JSON.stringify(framed));
  send({ type: "shell.window", x: origin.x + 40, y: origin.y, width: 1200, height: 800, scale: 2 });
  await wait(150);
  const moved = await value(settings, "[screenX, screenY]");
  check("and keeps its place in the shell's window when that moves", moved?.[0] === 340 && moved?.[1] === 260, JSON.stringify(moved));
  // Frames while nobody sees it: opacity 0, under the person's other windows.
  const frames = await value(settings, "new Promise((done) => { let n = 0; const start = performance.now(); const tick = (t) => { n++; if (t - start < 1000) requestAnimationFrame(tick); else done(n); }; requestAnimationFrame(tick); })");
  check("it keeps drawing though nobody sees it", frames > 30, `${frames} frames in 1 s`);
  // The shell's window out of sight: two seconds later its pages freeze; back, they go on at once.
  await value(settings, "window.__frozen = 0; document.addEventListener('freeze', () => window.__frozen++); true");
  send({ type: "shell.sight", shown: false });
  await wait(600);
  const glance = await evaluate(settings, "1", 1500);
  check("out of sight for a glance, the page goes on", glance.value === 1, JSON.stringify(glance));
  await wait(1900);
  const asleep = await evaluate(settings, "1", 1500);
  check("out of sight for two seconds, it is frozen", asleep.error === "no answer", JSON.stringify(asleep));
  send({ type: "shell.sight", shown: true });
  const awake = await value(settings, "new Promise((done) => { let n = 0; const start = performance.now(); const tick = (t) => { n++; if (t - start < 500) requestAnimationFrame(tick); else done([n, window.__frozen]); }; requestAnimationFrame(tick); })");
  check("back in sight, it draws at once, and heard it was frozen", awake?.[0] > 15 && awake?.[1] === 1, JSON.stringify(awake));
  send({ type: "surface.size", id: settings, width: 820, height: 640 });
  await wait(150);
  const sized = await value(settings, "[innerWidth, innerHeight]");
  check("surface.size", sized?.[0] === 820 && sized?.[1] === 640, JSON.stringify(sized));

  // A field, clicked, focused, written in with keys and through an input method.
  await value(settings, `(() => { const f = document.createElement("input"); f.id = "helpercheck"; f.style.cssText = "position:fixed;left:20px;top:20px;width:240px;height:28px;z-index:2147483647"; document.body.append(f); return true; })()`);
  send({ type: "surface.input", id: settings, event: { type: "mouseDown", x: 60, y: 34, button: "left", clickCount: 1 } });
  send({ type: "surface.input", id: settings, event: { type: "mouseUp", x: 60, y: 34, button: "left", clickCount: 1 } });
  send({ type: "surface.focus", id: settings, focused: true });
  await wait(200);
  const focused = await value(settings, "[document.activeElement?.id, document.hasFocus()]");
  passive("when a surface takes the focus");
  check("a click focuses the field, the page believes it has the focus", focused?.[0] === "helpercheck" && focused?.[1] === true, JSON.stringify(focused));
  for (const type of ["keyDown", "char", "keyUp"]) send({ type: "surface.input", id: settings, event: { type, keyCode: "a" } });
  send({ type: "surface.compose", id: settings, text: "´", start: 1, end: 1 });
  send({ type: "surface.commit", id: settings, text: "é" });
  send({ type: "surface.compose", id: settings, text: "にほ", start: 2, end: 2 });
  send({ type: "surface.compose", id: settings, text: "日本", start: 2, end: 2 });
  send({ type: "surface.commit", id: settings, text: "日本" });
  await wait(250);
  const typed = await value(settings, "document.getElementById('helpercheck').value");
  check("keys, then ´ é and に ほ 日本 composed and committed", typed === "aé日本", JSON.stringify(typed));
  const since = inbox.length;
  send({ type: "surface.caret", id: settings });
  const caret = await expect((m) => m.type === "surface.caret" && m.id === settings, 5000, since);
  check("surface.caret is the field's", Array.isArray(caret?.rect) && caret.rect[1] >= 15 && caret.rect[1] <= 50, JSON.stringify(caret?.rect));

  // Text input beyond compositions: the field, said back to the shell as it changes.
  const said = await expect((m) => m.type === "surface.field" && m.id === settings && m.field?.text === "aé日本", 5000);
  check("surface.field says the field's text and selection", said?.field?.start === 4 && said.field.end === 4 && Array.isArray(said.field.caret), JSON.stringify(said?.field));
  // A reconversion's or dictation's range: replaced, then committed; numbered edits acknowledged.
  let edits = inbox.length;
  send({ type: "surface.compose", id: settings, text: "にほ", start: 2, end: 2, replace: [0, 1], seq: 101 });
  send({ type: "surface.commit", id: settings, text: "二", seq: 102 });
  const replaced = await expect((m) => m.type === "surface.field" && m.id === settings && m.seq === 102 && m.field?.text === "二é日本", 5000, edits);
  check("a composition over a range of the field, committed", replaced?.field?.start === 1, JSON.stringify(replaced?.field));
  edits = inbox.length;
  send({ type: "surface.compose", id: settings, text: "かな", start: 2, end: 2, seq: 103 });
  send({ type: "surface.caret", id: settings, composition: { length: 2, caret: 2 } });
  const boxes = await expect((m) => m.type === "surface.caret" && m.id === settings && m.chars, 5000, edits);
  check("the composition's code units, where each is drawn", boxes?.chars?.length === 2 && boxes.chars[1][0] > boxes.chars[0][0], JSON.stringify(boxes?.chars));
  send({ type: "surface.compose", id: settings, text: "", start: 0, end: 0, seq: 104 });
  await wait(150);
  check("an empty composition cancels it", (await value(settings, "document.getElementById('helpercheck').value")) === "二é日本");
  // ⌘ and ⌃ chords carry macOS's editing commands; the page has them first.
  const chord = (key, code, keyCode, modifiers, commands) => send({ type: "surface.key", id: settings, key, code, keyCode, modifiers, commands });
  const selection = () => value(settings, "(() => { const f = document.getElementById('helpercheck'); return [f.selectionStart, f.selectionEnd]; })()");
  chord("a", "KeyA", 65, 4, ["selectAll"]);
  await wait(150);
  const all = await selection();
  chord("a", "KeyA", 65, 2, ["moveToBeginningOfParagraph"]);
  await wait(150);
  const home = await selection();
  chord("ArrowRight", "ArrowRight", 39, 4, ["moveToRightEndOfLine"]);
  await wait(150);
  const end = await selection();
  check("⌘A, ⌃A and ⌘→ as macOS edits a field", all?.[0] === 0 && all[1] === 4 && home?.[1] === 0 && end?.[0] === 4, JSON.stringify([all, home, end]));
  await value(settings, "document.addEventListener('keydown', (e) => { if (e.metaKey && e.key === 'a') e.preventDefault(); }), document.getElementById('helpercheck').setSelectionRange(1, 1), true");
  chord("a", "KeyA", 65, 4, ["selectAll"]);
  await wait(150);
  const kept = await selection();
  check("a page that takes ⌘A keeps it from the command", kept?.[0] === 1 && kept[1] === 1, JSON.stringify(kept));
  send({ type: "surface.focus", id: settings, focused: false });

  // Drag and drop on a composer: the new chat's page, as the shell shows it.
  const composer = "chat:new#1";
  send({ type: "surface.open", id: composer, query: { surface: "chat", conversation: "new" }, width: 900, height: 700 });
  await expect((m) => m.type === "surface.ready" && m.id === composer);
  let form = null;
  for (let i = 0; i < 40 && !form; i++) {
    form = await value(composer, "(() => { const f = document.querySelector('.composer-form'); if (!f) return null; const r = f.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()");
    if (!form) await wait(250);
  }
  check("the new chat's page has its composer", Array.isArray(form), JSON.stringify(form));
  if (form) {
    const file = join(temp, "dropped from the Finder.txt");
    writeFileSync(file, "dropped\n");
    const files = { items: [], files: [file], dragOperationsMask: 1 | 2 | 16 };
    const drag = (phase, [x, y], data) => send({ type: "surface.drag", id: composer, phase, x, y, ...(data ? { data } : {}), modifiers: 0 });
    let since = inbox.length;
    drag("enter", [10, 10], files);
    const outside = await expect((m) => m.type === "surface.dropEffect" && m.id === composer, 1500, since);
    check("a file over what takes no drop: no effect said, or none", !outside || outside.effect === "none", JSON.stringify(outside));
    since = inbox.length;
    drag("over", form);
    const effect = await expect((m) => m.type === "surface.dropEffect" && m.id === composer, 5000, since);
    check("a file over the composer: it takes it, as a copy", effect?.effect === "copy", JSON.stringify(effect));
    await wait(150);
    const shown = await value(composer, "!!document.querySelector('.composer-drop-overlay')");
    drag("leave", [0, 0]);
    await wait(250);
    const gone = await value(composer, "!document.querySelector('.composer-drop-overlay')");
    check("the composer shows the drop while over it, and not once it left", shown === true && gone === true, JSON.stringify([shown, gone]));
    drag("enter", form, files);
    drag("drop", form);
    let cards = [];
    for (let i = 0; i < 20 && !cards.some((c) => c.includes("dropped from the Finder")); i++) {
      await wait(150);
      cards = (await value(composer, "[...document.querySelectorAll('.attachment-card')].map((c) => c.textContent)")) ?? [];
    }
    check("dropped, the composer attaches the file", cards.some((c) => c.includes("dropped from the Finder")), JSON.stringify(cards));
    const chat = { items: [{ mimeType: "application/x-cadrega-chat", data: JSON.stringify({ id: randomUUID(), title: "Una chat trascinata" }) }], dragOperationsMask: 1 };
    since = inbox.length;
    drag("enter", form, chat);
    const chatEffect = await expect((m) => m.type === "surface.dropEffect" && m.id === composer, 5000, since);
    drag("drop", form);
    await wait(400);
    const mentions = await value(composer, "document.querySelector('.composer-mentions')?.textContent ?? ''");
    check("a chat's row dropped on the composer attaches the chat", chatEffect?.effect === "copy" && mentions.includes("Una chat trascinata"), JSON.stringify([chatEffect?.effect, mentions]));
  }
  send({ type: "surface.close", id: composer });

  // The chat's footer apart (docs/shell.md, "The timeline: the composer apart"): one composer
  // surface for two chats, the height protocol, drafts and carets kept across a switch, and a
  // send and an upload acting on their own chat whatever comes in front meanwhile.
  await composerApart(ready);

  // What a surface asks of the window, and its context.
  const asked = inbox.length;
  const request = await evaluate(settings, `window.cadregaDesktop.shell.request({ action: "settings.open", section: "general" }).then(() => true)`);
  const forwarded = await expect((m) => m.type === "shell.request" && m.from === settings, 5000, asked);
  check("shell.request is forwarded with its surface", request.value === true && forwarded?.request?.action === "settings.open", JSON.stringify(forwarded?.request));
  const refused = await evaluate(settings, `window.cadregaDesktop.shell.request({ action: "rm -rf" }).then(() => "accepted", (e) => "refused")`);
  check("a request outside the contract is refused", refused.value === "refused");
  await value(settings, "window.__context = []; window.cadregaDesktop.shell.onContext((c) => window.__context.push(c)); true");
  send({ type: "surface.context", id: settings, context: { section: "general", visible: true } });
  await wait(200);
  const context = await value(settings, "window.__context");
  check("surface.context reaches the page", context?.at(-1)?.section === "general", JSON.stringify(context));
  const late = await value(settings, "new Promise((done) => window.cadregaDesktop.shell.onContext(done))");
  check("and a page that listens late gets the last one", late?.section === "general");

  // A browser tab as a surface of its own.
  const tabId = randomUUID();
  const tab = `tab:${tabId}#1`;
  send({ type: "surface.browser", id: tab, tabId, conversationId: randomUUID(), url: site + "/", width: 800, height: 600 });
  const tabLayers = await expect((m) => m.type === "surface.layers" && m.id === tab);
  check("surface.layers for a browser tab", tabLayers?.contextId > 0, `contextId ${tabLayers?.contextId}`);
  check("surface.ready for a browser tab", !!(await expect((m) => m.type === "surface.ready" && m.id === tab)));
  const page = await expect((m) => m.type === "surface.page" && m.id === tab && m.title === "Helper check" && !m.loading);
  check("surface.page tells its title, address and history", !!page && page.url === site + "/" && page.canGoBack === false, JSON.stringify(page && { title: page.title, url: page.url, loading: page.loading }));
  send({ type: "surface.frame", id: tab, x: 200, y: 220, width: 800, height: 600 });
  await value(tab, "document.getElementById('f').focus(), true");
  send({ type: "surface.focus", id: tab, focused: true });
  send({ type: "surface.commit", id: tab, text: "ciao è" });
  await wait(200);
  const tabTyped = await value(tab, "[document.getElementById('f').value, document.hasFocus()]");
  check("input methods in the tab, which believes it has the focus", tabTyped?.[0] === "ciao è" && tabTyped?.[1] === true, JSON.stringify(tabTyped));
  passive("when a tab takes the focus");

  // A page's own drag: heard by the helper, for the shell to carry natively.
  const link = await value(tab, "(() => { const r = document.getElementById('l').getBoundingClientRect(); return [r.x + 10, r.y + r.height / 2]; })()");
  let at = inbox.length;
  send({ type: "surface.input", id: tab, event: { type: "mouseDown", x: link[0], y: link[1], button: "left", clickCount: 1 } });
  for (let i = 1; i <= 10; i++) {
    send({ type: "surface.input", id: tab, event: { type: "mouseMove", x: link[0] + i * 6, y: link[1] + i, modifiers: ["leftButtonDown"] } });
    await wait(16);
  }
  const carried = await expect((m) => m.type === "surface.dragStart" && m.id === tab, 5000, at);
  const uri = carried?.data?.items?.find((i) => i.mimeType === "text/uri-list");
  check("a page's drag comes to the shell, with what it carries", !!uri && uri.data === site + "/second" && uri.title === "a link to drag", JSON.stringify(carried?.data?.items?.map((i) => i.mimeType)));
  check("and a picture of what is dragged, where it is", !!carried?.image && existsSync(carried.image.path) && carried.image.rect[2] > 20, JSON.stringify(carried?.image?.rect));
  // Carried back over the same page: its field takes the address, its plain box nothing.
  const fieldBox = await value(tab, "(() => { const r = document.getElementById('f').getBoundingClientRect(); return [r.x + 20, r.y + r.height / 2]; })()");
  const tabDrag = (phase, [x, y], data) => send({ type: "surface.drag", id: tab, phase, x, y, ...(data ? { data } : {}), modifiers: 0 });
  at = inbox.length;
  tabDrag("enter", fieldBox, carried?.data);
  const intoField = await expect((m) => m.type === "surface.dropEffect" && m.id === tab, 5000, at);
  at = inbox.length;
  tabDrag("over", [400, 70]);
  const intoNothing = await expect((m) => m.type === "surface.dropEffect" && m.id === tab, 5000, at);
  check("over the page: a field takes it, a plain box does not", intoField?.effect === "copy" && intoNothing?.effect === "none", JSON.stringify([intoField?.effect, intoNothing?.effect]));
  tabDrag("leave", [0, 0]);
  send({ type: "surface.dragEnd", id: tab, dropped: false });
  await wait(250);
  const dragEnded = await value(tab, "window.ended");
  send({ type: "surface.input", id: tab, event: { type: "mouseDown", x: fieldBox[0], y: fieldBox[1], button: "left", clickCount: 1 } });
  send({ type: "surface.input", id: tab, event: { type: "mouseUp", x: fieldBox[0], y: fieldBox[1], button: "left", clickCount: 1 } });
  await wait(150);
  const clicked = await value(tab, "document.activeElement?.id");
  check("ended by the shell, the page hears dragend and takes clicks again", dragEnded === "none" && clicked === "f", JSON.stringify([dragEnded, clicked]));
  // A dragged image's file, written where the Finder wants it.
  const savedPath = join(temp, "saved.png");
  at = inbox.length;
  send({ type: "surface.save", id: tab, url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", path: savedPath });
  const saved = await expect((m) => m.type === "surface.saved" && m.path === savedPath, 5000, at);
  check("surface.save writes a dragged image's file", saved?.ok === true && readFileSync(savedPath).subarray(1, 4).toString() === "PNG");
  send({ type: "surface.focus", id: tab, focused: false });
  // Two fingers: began, a gesture, ended, then momentum.
  send({ type: "surface.scroll", id: tab, phase: 1, momentum: 0, dx: 0, dy: -10, x: 300, y: 300 });
  for (let i = 0; i < 12; i++) {
    send({ type: "surface.scroll", id: tab, phase: 2, momentum: 0, dx: 0, dy: -24, x: 300, y: 300 });
    await wait(8);
  }
  send({ type: "surface.scroll", id: tab, phase: 4, momentum: 0, dx: 0, dy: 0, x: 300, y: 300 });
  send({ type: "surface.scroll", id: tab, phase: 0, momentum: 1, dx: 0, dy: -20, x: 300, y: 300 });
  for (let i = 0; i < 8; i++) {
    send({ type: "surface.scroll", id: tab, phase: 0, momentum: 2, dx: 0, dy: -12, x: 300, y: 300 });
    await wait(8);
  }
  send({ type: "surface.scroll", id: tab, phase: 0, momentum: 3, dx: 0, dy: 0, x: 300, y: 300 });
  await wait(400);
  const scrolled = await value(tab, "scrollY");
  check("two fingers with phases and momentum scroll the tab", scrolled > 200, `scrollY ${scrolled}`);
  await value(tab, "scrollTo(0, 0), true");
  // The native chrome's commands.
  send({ type: "browser.action", tabId, action: { action: "navigate", url: site + "/second" } });
  const second = await expect((m) => m.type === "surface.page" && m.id === tab && m.title === "Second" && !m.loading);
  check("browser.action navigate, and the chrome hears of it", !!second && second.canGoBack, JSON.stringify(second && { url: second.url, canGoBack: second.canGoBack }));
  send({ type: "browser.action", tabId, action: { action: "back" } });
  const back = await expect((m) => m.type === "surface.page" && m.id === tab && m.title === "Helper check" && m.canGoForward && !m.loading);
  check("browser.action back", !!back);
  send({ type: "surface.zoom", id: tab, factor: 1.25 });
  await wait(200);
  const zoom = await value(tab, "devicePixelRatio");
  check("surface.zoom of a tab is the page's zoom", Math.abs(zoom / place[4] - 1.25) < 0.01, `devicePixelRatio ${zoom}`);
  send({ type: "surface.zoom", id: tab, factor: 1 });

  // Closing: the tab goes back to the browser, the app's page goes; neither is "gone".
  send({ type: "surface.close", id: chat });
  await wait(300);
  check("surface.close of an app page says nothing back", !inbox.some((m) => m.type === "surface.gone" && m.id === chat));
  const closedEval = await evaluate(chat, "1");
  check("and a late message for it names nothing", closedEval.error === "no such surface");

  // A <select>: Chromium's own popup, opened relative to the surface's window.
  if (process.platform === "darwin") {
    const box = await value(tab, "(() => { const r = document.getElementById('s').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()");
    await wait(200);
    const before = windows();
    const x = box[0] + 20, y = box[1] + box[3] / 2;
    send({ type: "surface.input", id: tab, event: { type: "mouseDown", x, y, button: "left", clickCount: 1 } });
    send({ type: "surface.input", id: tab, event: { type: "mouseUp", x, y, button: "left", clickCount: 1 } });
    await wait(700);
    const during = windows();
    const fresh = during.windows.filter((w) => w.alpha > 0 && !before.windows.some((b) => JSON.stringify(b) === JSON.stringify(w)));
    const t0 = Date.now();
    const answer = await evaluate(settings, "1 + 1", 3000);
    note(`<select> at (${Math.round(200 + box[0])}, ${Math.round(220 + box[1])}) on screen; helper pid ${helper.pid}`);
    note(`windows of the helper that appeared: ${JSON.stringify(fresh)}`);
    const who = (pid) => (pid === helper.pid ? "the helper" : `pid ${pid}`);
    note(`frontmost app: before the click ${who(before.front)}, with the menu ${who(during.front)}`);
    note(`the helper ${answer.value === 2 ? `answers while it is open (${Date.now() - t0} ms)` : "does not answer while it is open"}`);
    const picked = await value(tab, "[document.getElementById('s').value, document.activeElement?.id]");
    note(`page: value ${JSON.stringify(picked?.[0])}, focus on ${JSON.stringify(picked?.[1])}`);
  }

  send({ type: "surface.close", id: tab });
  send({ type: "quit", attemptId: 1, mode: "flush-only", durationMs: 15000 });
  const allowed = await expect(m => m.type === "quit.state" && m.attemptId === 1 && m.state === "allow");
  check("the helper acknowledged the flush-only quit", !!allowed);
  endLink();
  const ended = await Promise.race([exit, wait(20000).then(() => null)]);
  check("quit: the helper goes", !!ended, ended ? `exit ${ended.code ?? ended.signal}` : "still running");
  const after = await fetch(ready.url).then((r) => r.status, () => 0);
  check("the core stays: it is the shell's", after === 200 && core.child.exitCode === null, `HTTP ${after}`);
  core.release();
  const gone = await Promise.race([core.exited, wait(15000).then(() => null)]);
  check("and goes when the shell's end of its stdin closes", !!gone, gone ? `exit ${gone.code ?? gone.signal}` : "still running");
} catch (error) {
  check("the check ran to its end", false, String(error));
} finally {
  clearTimeout(timeout);
  if (!exited) helper.kill("SIGKILL");
  if (core.child.exitCode === null) core.child.kill("SIGKILL");
  http.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed) console.log(`\nhelper log (${logPath}):\n` + readFileSync(logPath, "utf8").split("\n").slice(-60).join("\n"));
  else rmSync(temp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}

/**
 * The composer surface, as column.rs drives it: two chats of the core, the page told which
 * are on screen and which has the keyboard, by generation, and its footers' bands heard back.
 */
async function composerApart(ready) {
  const rpc = async (command) => {
    const response = await fetch(ready.url + "/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ready.token}` },
      body: JSON.stringify(command),
    });
    const data = await response.json();
    if (data.error) throw new Error(data.error);
    return data.result;
  };
  const a = (await rpc({ method: "conversation.create", cwd: temp, provider: "demo", title: "Chat A" })).id;
  const b = (await rpc({ method: "conversation.create", cwd: temp, provider: "demo", title: "Chat B" })).id;
  const id = "composer#1";
  const [W, H] = [900, 700];
  send({ type: "surface.open", id, query: { surface: "composer" }, width: W, height: H * 2 });
  check("the composer surface draws", !!(await expect((m) => m.type === "surface.ready" && m.id === id)));
  let generation = 0;
  const column = (conversation, height = H) => ({ conversation, width: W, height, slack: 0 });
  /** Tells the page what it lays out; the footer report for that generation, with how long it took. */
  const tell = async (front, chats) => {
    const g = ++generation,
      since = inbox.length,
      at = performance.now();
    send({ type: "surface.context", id, context: { visible: true, composer: { generation: g, front, chats, zoom: 1 } } });
    const report = await expect((m) => m.type === "shell.request" && m.from === id && m.request.action === "footer" && m.request.generation === g && m.request.chats.length === chats.length, 8000, since);
    return { report: report?.request, ms: performance.now() - at, g };
  };
  const band = (report, chat) => report?.chats.find((c) => c.conversation === chat);
  const inChat = (chat, script) => value(id, `(() => { const box = document.querySelector('[data-composer-chat="${chat}"]'); const text = box?.querySelector("textarea.composer-input"); return (${script}); })()`);
  // The page reads the chats as the core has them: until then a chat's box is empty.
  let first = await tell(a, [column(a)]);
  for (let i = 0; i < 40 && !band(first.report, a)?.footer; i++) {
    await wait(250);
    first = await tell(a, [column(a)]);
  }
  const ba = band(first.report, a);
  check("the height protocol: a chat's footer, for the generation laid out", !!ba && ba.box[2] === W && ba.box[3] === H && ba.footer > 40 && ba.footer < 300, JSON.stringify(ba));
  // Text typed in it grows its footer, said again for the same generation.
  const box = await inChat(a, "text && (() => { const r = text.getBoundingClientRect(); return [r.x + 20, r.y + r.height / 2]; })()");
  send({ type: "surface.focus", id, focused: true });
  send({ type: "surface.input", id, event: { type: "mouseDown", x: box[0], y: box[1], button: "left", clickCount: 1 } });
  send({ type: "surface.input", id, event: { type: "mouseUp", x: box[0], y: box[1], button: "left", clickCount: 1 } });
  await wait(200);
  let since = inbox.length;
  send({ type: "surface.commit", id, text: "una riga\nla seconda\nla terza\nla quarta" });
  const grown = await expect((m) => m.type === "shell.request" && m.from === id && m.request.action === "footer" && band(m.request, a)?.footer > ba.footer, 5000, since);
  check("text that grows the composer says its taller footer, for the same generation", grown?.request.generation === first.g, JSON.stringify(band(grown?.request, a)));
  // A shorter column: the box follows, and the text's room is taken from it.
  const short = await tell(a, [column(a, 420)]);
  check("a new height is laid out and said for its own generation", band(short.report, a)?.box[3] === 420, JSON.stringify(band(short.report, a)));
  await tell(a, [column(a)]);

  // A switch: B laid out while it waits (beside A, in the other slot), then in front.
  await inChat(a, "text.setSelectionRange(4, 9), true");
  const waiting = await tell(a, [column(a), column(b)]);
  const [sa, sb] = [band(waiting.report, a), band(waiting.report, b)];
  check("the chat a switch waits for is laid out in the other slot, the one in front stays", !!sa && !!sb && sa.box[1] !== sb.box[1] && sa.box[1] === ba.box[1], JSON.stringify([sa?.box, sb?.box]));
  const crossed = await tell(b, [column(b), column(a)]);
  check("neither footer moves when the other comes in front", band(crossed.report, b)?.box[1] === sb?.box[1] && band(crossed.report, a)?.box[1] === sa?.box[1]);
  const focusedB = await inChat(b, "document.activeElement === text");
  send({ type: "surface.commit", id, text: "scritto in B" });
  await wait(250);
  check("the keyboard follows the chat in front: what is typed next goes to B", focusedB === true && (await inChat(b, "text.value")) === "scritto in B");
  await tell(b, [column(b)]);
  // And back: A's draft, caret and selection as they were.
  await tell(b, [column(b), column(a)]);
  await tell(a, [column(a), column(b)]);
  const back = await inChat(a, "[text.value, text.selectionStart, text.selectionEnd, document.activeElement === text]");
  check("A comes back with its draft, its selection and the keyboard", back?.[0] === "una riga\nla seconda\nla terza\nla quarta" && back[1] === 4 && back[2] === 9 && back[3] === true, JSON.stringify(back));
  check("and B keeps its own", (await inChat(b, "text.value")) === "scritto in B");
  await tell(a, [column(a)]);

  // A composition the shell commits before the keyboard moves stays where it was written.
  await inChat(a, "text.setSelectionRange(text.value.length, text.value.length), true");
  send({ type: "surface.compose", id, text: "にほ", start: 2, end: 2 });
  send({ type: "surface.commit", id, text: "日本" });
  await tell(a, [column(a), column(b)]);
  await tell(b, [column(b), column(a)]);
  check("a composition committed at a switch stays in its chat", (await inChat(a, "text.value")).endsWith("日本") && (await inChat(b, "text.value")) === "scritto in B");

  // An upload started in B, and B left at once: the file is B's when it lands, never A's.
  const file = join(temp, "caricato durante lo scambio.txt");
  writeFileSync(file, "x".repeat(200000));
  const target = await inChat(b, "(() => { const r = box.querySelector('.composer-form').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()");
  const files = { items: [], files: [file], dragOperationsMask: 1 };
  send({ type: "surface.drag", id, phase: "enter", x: target[0], y: target[1], data: files, modifiers: 0 });
  send({ type: "surface.drag", id, phase: "drop", x: target[0], y: target[1], modifiers: 0 });
  await tell(a, [column(a), column(b)]);
  await tell(a, [column(a)]);
  let cards = [];
  for (let i = 0; i < 30 && !cards.length; i++) {
    await wait(150);
    cards = await inChat(b, "[...box.querySelectorAll('.attachment-card')].map((c) => c.textContent)");
  }
  const cardsA = await inChat(a, "[...box.querySelectorAll('.attachment-card')].map((c) => c.textContent)");
  check("an upload finishing after its chat left is attached to its own chat", cards.some((c) => c.includes("caricato")) && !cardsA.some((c) => c.includes("caricato")), JSON.stringify([cards, cardsA]));

  // A send, and the other chat in front before it is answered: the message is its chat's.
  await inChat(a, "text.setSelectionRange(0, text.value.length), true");
  send({ type: "surface.commit", id, text: "Messaggio per A" });
  await wait(150);
  send({ type: "surface.input", id, event: { type: "rawKeyDown", keyCode: "Enter" } });
  send({ type: "surface.input", id, event: { type: "char", keyCode: "\r" } });
  send({ type: "surface.input", id, event: { type: "keyUp", keyCode: "Enter" } });
  await tell(a, [column(a), column(b)]);
  await tell(b, [column(b), column(a)]);
  let users = { a: [], b: [] };
  for (let i = 0; i < 40 && !users.a.length; i++) {
    await wait(150);
    for (const [key, chat] of [["a", a], ["b", b]]) {
      const page = await rpc({ method: "timeline.page", conversationId: chat, limit: 20 });
      users[key] = page.items.filter((item) => item.kind === "user").map((item) => item.text);
    }
  }
  check("a send acts on its own chat, the one in front meanwhile is untouched", users.a.includes("Messaggio per A") && users.b.length === 0, JSON.stringify(users));
  const emptied = await inChat(a, "text.value");
  check("and the composer it left is emptied, the other keeps its draft", emptied === "" && (await inChat(b, "text.value")) === "scritto in B", JSON.stringify(emptied));

  // How long a switch waits for the page: the chat coming laid out, then in front.
  const laid = [],
    fronted = [];
  for (let i = 0; i < 12; i++) {
    const [from, to] = i % 2 ? [b, a] : [a, b];
    laid.push((await tell(from, [column(from), column(to)])).ms);
    fronted.push((await tell(to, [column(to), column(from)])).ms);
    await tell(to, [column(to)]);
  }
  const median = (list) => [...list].sort((x, y) => x - y)[Math.floor(list.length / 2)].toFixed(1);
  const worst = (list) => Math.max(...list).toFixed(1);
  note(`a switch: the chat coming laid out and said in ${median(laid)} ms (median, ${worst(laid)} at most); in front in ${median(fronted)} ms (${worst(fronted)})`);
  check("a switch waits less than the shell's hold (300 ms) for the page", Math.max(...laid) < 300, `${worst(laid)} ms`);
  send({ type: "surface.focus", id, focused: false });
  send({ type: "surface.close", id });
}
