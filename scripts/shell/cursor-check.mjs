// The agent's pointer, the person's pages in the picture-in-picture and the tab's agent mark
// (docs/browser.md, «Cursore dell'agente e takeover» and «Picture-in-Picture delle pagine
// dell'agente») in the native shell, on throwaway data: the shell with its own helper and core,
// the diagnostic provider only (CADREGA_DEMO=1), whose word "cursore <seconds> <pages>" moves the
// agent's pointer over pages through the real cadrega_browser MCP server. The helper's pages (the
// deck, the app's pages) are driven and pictured through the DevTools protocol (pill-cdp.mjs), only
// once the port's listener is a process under this shell; the window's pictures are the shell's
// own (`picture` in its `--input`, its own window only), never the screen's. The window is
// shielded: the person's pointer is not the script's, and nothing takes their focus.
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/cursor-check.mjs scene=today|agente|pannello|pin [out=.test-data/cursore] [keep=1]
//
// `today` measures, and asserts nothing: whether a pointer is drawn anywhere, how often the deck's
// pictures come and how old they are when they arrive (run at d2296a28, before the pointer was
// drawn in the native shell and on the deck: none anywhere, a picture a second per command).
import { launchShell } from "../check-shell.mjs";
import { execFileSync, fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { page, portOwner } from "./pill-cdp.mjs";
import { startBrowserFixtures } from "../browser-fixtures/server.mjs";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const root = resolve(".");
const out = resolve(option("out", ".test-data/cursore"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const sceneName = option("scene", "today");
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
    await delay(150);
  }
}
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`);
};
const say = (what, value) => console.log(`     ${what}${value === undefined ? "" : ` ${typeof value === "string" ? value : JSON.stringify(value)}`}`);
const demo = (core, conversationId, text) => rpc(core, { method: "run.start", conversationId, text, selection: { provider: "demo", model: "" } });
const chats = async (core) => (await rpc(core, { method: "bootstrap" })).conversations;
const workspace = (core, ops) => rpc(core, { method: "workspace.apply", ops, clientId: "cursor-check", seq: Date.now() * 1000 + Math.floor(Math.random() * 1000) });

/** The browser tabs of a chat in the core's workspace, in strip order. */
async function pages(core, chat) {
  const doc = (await rpc(core, { method: "workspace.get" }))?.workspace ?? {};
  return (doc.tabs ?? []).filter((t) => t.type === "browser" && (t.owner === chat || t.browser?.conversationId === chat));
}

// ── The deck page: what it hears and what it draws ─────────────────────────────────────

/** Starts logging what the deck hears: cards (with the page's own `t=` stamp) and the pointer. */
const listen = (pip) =>
  pip.evaluate(`(() => { if (window.__heard) return true; window.__heard = { cards: [], cursors: [] };
    const bridge = window.cadregaDesktop.pip;
    bridge.on("card", (c) => window.__heard.cards.push({ t: Date.now(), id: c.id, title: c.title, at: c.at, pinned: !!c.pinned, frame: c.frame ?? null, w: c.width, h: c.height }));
    try { bridge.on("cursor", (c) => window.__heard.cursors.push({ t: Date.now(), ...c })); } catch {}
    return true })()`);
const heard = (pip) => pip.evaluate(`window.__heard`);
/** Pure black pixels in a picture (an image element's source): the pointer's arrow is #000; the demo's pages have none. */
const blackIn = (pip, selector) =>
  pip.evaluate(`(async () => { const img = document.querySelector(${JSON.stringify(selector)}); if (!img) return null;
    await img.decode().catch(() => {}); const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext("2d"); g.drawImage(img, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 12 && d[i + 1] < 12 && d[i + 2] < 12 && d[i + 3] > 200) n++;
    return { black: n, size: [c.width, c.height] } })()`);
/** The helper's pages that are an agent's pointer (its data page has `window.cursor`). */
async function pointerPages(port) {
  const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
  return list.filter((t) => t.type === "page" && t.url.startsWith("data:text/html") && /cursor/.test(decodeURIComponent(t.url).slice(0, 4000))).length;
}
/** Black pixels in a rectangle of a PNG the shell wrote (its window's own picture), read in the deck's page. */
const blackInFile = (pip, file, rect) =>
  pip.evaluate(`(async () => { const i = new Image(); i.src = "data:image/png;base64,${readFileSync(file).toString("base64")}"; await i.decode();
    const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const g = c.getContext("2d"); g.drawImage(i, 0, 0);
    const k = i.width / ${rect.W}; const d = g.getImageData(${rect.x} * k, ${rect.y} * k, ${rect.w} * k, ${rect.h} * k).data; let n = 0;
    for (let p = 0; p < d.length; p += 4) if (d[p] < 12 && d[p + 1] < 12 && d[p + 2] < 12) n++; return { black: n, scale: k } })()`);

/** The deck page's own picture over the window's picture where it floats, cropped around its cards. */
async function deckPicture(pip, name) {
  const png = await pip.picture();
  const backdrop = join(dirOf, "backdrop.png");
  const box = await pip.evaluate(`(() => { const r = [...document.querySelectorAll(".pip-card:not(.is-leaving)")].map((e) => e.getBoundingClientRect()); if (!r.length) return null;
    const x = Math.min(...r.map((b) => b.x)), y = Math.min(...r.map((b) => b.y)), x2 = Math.max(...r.map((b) => b.right)), y2 = Math.max(...r.map((b) => b.bottom));
    return { x, y, w: x2 - x, h: y2 - y, W: innerWidth } })()`);
  if (!box || !existsSync(backdrop)) {
    writeFileSync(join(out, `${name}.png`), png);
    return say("picture (the deck's page alone)", join(out, `${name}.png`));
  }
  const composed = await pip.evaluate(`(async () => {
    const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
    const bg = await load("data:image/png;base64,${readFileSync(backdrop).toString("base64")}");
    const fg = await load("data:image/png;base64,${png.toString("base64")}");
    const k = bg.width / ${box.W}, f = fg.width / ${box.W};
    const pad = 60, x = Math.max(0, ${box.x} - pad), y = Math.max(0, ${box.y} - pad), w = Math.min(${box.W} - x, ${box.w} + pad * 2), h = ${box.h} + pad * 2;
    const c = document.createElement("canvas"); c.width = w * k; c.height = h * k;
    const g = c.getContext("2d");
    g.drawImage(bg, x * k, y * k, w * k, h * k, 0, 0, w * k, h * k);
    g.drawImage(fg, x * f, y * f, w * f, h * f, 0, 0, w * k, h * k);
    return c.toDataURL("image/png").slice(22);
  })()`);
  const file = join(out, `${name}.png`);
  writeFileSync(file, Buffer.from(composed, "base64"));
  say("picture (the deck's page over the window's own picture)", file);
}
/** The shell's own window picture, taken by its script when `go` is written; copied to `name`. */
async function windowPicture(step, name) {
  const file = join(dirOf, `shot-${step}.png`);
  writeFileSync(join(dirOf, `go-${step}`), "");
  await until(async () => (existsSync(file) && readFileSync(file).length > 1000 ? 1 : 0), `the window's picture ${step}`, 20_000);
  await delay(300);
  if (name) {
    writeFileSync(join(out, `${name}.png`), readFileSync(file));
    say("picture (the window's own)", join(out, `${name}.png`));
  }
  return file;
}
/** The script's steps: a picture each time a `go` file appears, `count` of them. */
const pictures = (count) => Array.from({ length: count }, (_, i) => `await ${join(dirOf, `go-${i + 1}`)}; picture ${join(dirOf, `shot-${i + 1}.png`)}`).join("; ");


/** The helper's page for which `expression` is true (a browser tab by its title, the pointer's page). */
async function pageWhere(port, expression, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
    for (const target of list.filter((t) => t.type === "page")) {
      const p = (await import("./pill-cdp.mjs")).connectTo(target.webSocketDebuggerUrl);
      const found = await p.evaluate(expression).catch(() => false);
      if (found) return p;
      p.close();
    }
    if (Date.now() > end) throw new Error(`no page where ${expression}`);
    await delay(300);
  }
}
/** The deck's cards and the pointer drawn on each: its opacity, and its tip in the card's points. */
const deckPointers = (pip) =>
  pip.evaluate(`[...document.querySelectorAll(".pip-card:not(.is-leaving)")].map((card) => { const c = card.querySelector(".pip-cursor"); const r = card.getBoundingClientRect();
    const m = c && /translate3d\\(([-\\d.]+)px, ([-\\d.]+)px/.exec(c.style.transform);
    return { id: card.dataset.card, front: card.classList.contains("is-front"), w: r.width, h: r.height, mine: !!card.querySelector(".pip-mine"),
      pointer: c ? { opacity: Number(getComputedStyle(c).opacity), tip: m ? { x: Number(m[1]) + 3.7, y: Number(m[2]) + 3.7 } : null } : null } })`);
/** For `ms`, every frame of the deck's window: how many frames came, and in how many the pointer had moved. */
const pointerFrames = (pip, ms) =>
  pip.evaluate(`new Promise((done) => { let frames = 0, moved = 0, last = ""; const start = performance.now();
    const tick = (now) => { frames++; const t = [...document.querySelectorAll(".pip-cursor")].map((c) => c.style.transform).join("|"); if (t !== last) { moved++; last = t; }
      if (now - start < ${ms}) requestAnimationFrame(tick); else done({ frames, moved, seconds: (now - start) / 1000 }); }; requestAnimationFrame(tick); })`);
/** The hovered button's centre in a tab's page, in its CSS pixels. */
const hovered = (tab) =>
  tab.evaluate(`(() => { const n = /· (\\d+) t=/.exec(document.title)?.[1]; const b = n && document.getElementById("b" + n); if (!b) return null; const r = b.getBoundingClientRect();
    return { n: Number(n), x: r.x + r.width / 2, y: r.y + r.height / 2, zoom: window.devicePixelRatio, vw: innerWidth, vh: innerHeight } })()`);
const lastAgentPages = (told) => {
  const line = [...told].reverse().find((l) => l.line.startsWith("agent pages "));
  return line ? JSON.parse(line.line.slice("agent pages ".length)) : null;
};
// ── Scenes ─────────────────────────────────────────────────────────────────────────────

const scenes = {
  /**
   * Before this work: a chat moves its pointer over two pages, the panel closed, then showing
   * them. Is a pointer drawn in the panel or on the deck? How often do the deck's pictures come,
   * and how old is what they show when they arrive (the page writes the moment the pointer
   * reached a button into its title, and a picture carries the title it was taken with)?
   */
  today: {
    title: "Cursore, oggi",
    input: () => pictures(4),
    async run({ core, ctx, port }) {
      const started = Date.now();
      await demo(core, ctx.chat, "cursore 24 2");
      const pip = await page(port, ".pip-root", 40_000);
      await listen(pip);
      await until(async () => ((await pip.evaluate(`document.querySelectorAll(".pip-card:not(.is-leaving)").length`)) >= 2 ? 1 : 0), "two cards on the deck", 30_000);
      // Eight seconds of the agent hovering a button a second on the last page.
      const from = Date.now();
      await delay(8000);
      const log = await heard(pip);
      const span = (Date.now() - from) / 1000;
      const cards = log.cards.filter((c) => c.t >= from);
      const byCard = {};
      for (const c of cards) byCard[c.id] = (byCard[c.id] ?? 0) + 1;
      // A hover's moment, and when the deck first had a picture taken after it.
      const firsts = new Map();
      for (const c of cards) {
        const m = /t=(\d+)/.exec(c.title);
        if (m && !firsts.has(m[1])) firsts.set(m[1], c.t - Number(m[1]));
      }
      const ages = [...firsts.values()];
      const stamps = new Set(firsts.keys());
      say("deck pictures per page per second", Object.fromEntries(Object.entries(byCard).map(([id, n]) => [id.slice(0, 8), +(n / span).toFixed(2)])));
      say("distinct moments shown (one per hover)", stamps.size);
      say("age of a picture when the deck has it (ms)", ages.length ? { min: Math.min(...ages), median: ages.sort((a, b) => a - b)[Math.floor(ages.length / 2)], max: Math.max(...ages), n: ages.length } : null);
      say("pointer messages the deck heard", log.cursors.length);
      const drawn = await pip.evaluate(`document.querySelectorAll(".pip-cursor, [data-cursor]").length`);
      say("pointers drawn on the deck, and pointer messages it heard", { drawn, messages: log.cursors.length });
      const black = await blackIn(pip, ".pip-card.is-front img");
      say("pure black pixels in the front card's picture (the pointer's arrow is #000)", black);
      await deckPicture(pip, "oggi-mazzo");
      // The last page in the panel: the agent is hovering on it now.
      const tabs = await pages(core, ctx.chat);
      say("pages in the strip", tabs.map((t) => t.id.slice(0, 8)));
      const last = tabs.at(-1), first = tabs[0];
      await workspace(core, [{ type: "page.show", owner: ctx.chat, pageId: last.id }]);
      await delay(2500);
      const p1 = await windowPicture(1, "oggi-pannello");
      say("the helper's pages that are a pointer", await pointerPages(port));
      say("seconds since the turn began", Math.round((Date.now() - started) / 1000));
      // The agent goes on to the first page at half time (12 s): the panel shows it too.
      await until(async () => (Date.now() - started > 14_500 ? 1 : 0), "the agent on the first page", 20_000);
      await workspace(core, [{ type: "page.show", owner: ctx.chat, pageId: first.id }]);
      await delay(2000);
      await windowPicture(2, "oggi-schede-mentre-lavora");
      // Its other tool (three seconds before its answer), then the turn's end.
      await until(async () => (Date.now() - started > 27_000 ? 1 : 0), "the agent's other tool", 30_000);
      await windowPicture(3, "oggi-schede-altro-strumento");
      await until(async () => ((await chats(core)).find((c) => c.id === ctx.chat)?.runId ? 0 : 1), "the turn's end", 30_000);
      await delay(1500);
      await windowPicture(4, "oggi-schede-fine-turno");
      void p1;
    },
  },

  /**
   * The agent's pointer everywhere its page shows, and the tab's mark only where it is. A chat
   * moves its pointer over two pages (the last for twenty seconds, then the first), then runs
   * another tool. The panel closed: the deck's card draws the pointer live (how often, how late),
   * its pictures without it. The page in the panel: the shell hosts the pointer over it. A press of
   * the person's on the page: pointer and mark go, and come back four seconds later. The mark
   * follows the agent to the other page, and goes with its other tool.
   */
  agente: {
    title: "Cursore e indicatore",
    input: (dir) =>
      [1, 2, 3].map((i) => `await ${join(dir, `go-${i}`)}; picture ${join(dir, `shot-${i}.png`)}`).join("; ") +
      "; " +
      [4, 5, 6, 7, 8].map((i) => `await ${join(dir, `go-${i}`)}; picture ${join(dir, `shot-${i}.png`)}`).join("; "),
    async run({ core, ctx, port, told }) {
      const started = Date.now();
      await demo(core, ctx.chat, "cursore 40 2");
      const pip = await page(port, ".pip-root", 40_000);
      await listen(pip);
      await until(async () => ((await pip.evaluate(`document.querySelectorAll(".pip-card:not(.is-leaving)").length`)) >= 2 ? 1 : 0), "two cards on the deck", 30_000);
      const tabs = await pages(core, ctx.chat);
      const first = tabs[0], last = tabs.at(-1);
      // ── The deck: the pointer on the card of the page the agent is on, live.
      await delay(2500);
      const frames = await pointerFrames(pip, 2000);
      say("deck frames in 2 s, and in how many the pointer moved", frames);
      const log = await heard(pip);
      const moves = log.cursors.filter((c) => c.kind === "move" && c.flight);
      const lags = moves.map((c) => c.t - c.at).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
      say("pointer flights the deck heard, and how late (ms)", { flights: moves.length, min: lags[0], median: lags[Math.floor(lags.length / 2)], max: lags.at(-1) });
      check("the deck draws the agent's pointer, moving at the display's rate", frames.moved >= 20 && moves.length >= 2, frames);
      // The page the agent is on came behind (new pages join at the back): a click on its strip brings it forward, as a person's would.
      const strip = await pip.evaluate(`(() => { const c = document.querySelector('.pip-card[data-card="${last.id}"]'); if (!c || c.classList.contains("is-front")) return null; const r = c.getBoundingClientRect(); return { x: r.x + 8, y: r.y + r.height - 8 } })()`);
      if (strip) {
        await pip.click(strip.x, strip.y);
        await delay(1200);
      }
      const tab = await pageWhere(port, `document.title.startsWith("Pagina 2")`);
      await until(async () => ((await hovered(tab)) ? 1 : 0), "a hovered button", 10_000);
      await delay(1100);
      const target = await hovered(tab);
      const cards = await deckPointers(pip);
      const onIt = cards.find((c) => c.id === last.id);
      const other = cards.find((c) => c.id === first.id);
      const frame = log.cards.filter((c) => c.id === last.id).at(-1)?.frame ?? { width: target.vw, height: target.vh };
      const want = { x: (target.x * onIt.w) / frame.width, y: (target.y * onIt.h) / frame.height };
      const error = onIt.pointer?.tip ? Math.hypot(onIt.pointer.tip.x - want.x, onIt.pointer.tip.y - want.y) : null;
      say("the hovered button, the card's frame, the pointer's tip on the card and where it belongs", { button: target, frame, tip: onIt.pointer?.tip, want, deck: await pip.evaluate("document.visibilityState") });
      check("the pointer on the card is where the agent is, on its page's card only", onIt.pointer?.opacity > 0.9 && error !== null && error < 6 && !(other?.pointer?.opacity > 0.05), { error, other: other?.pointer?.opacity });
      const black = await blackIn(pip, `.pip-card[data-card="${last.id}"] img`);
      check("the card's picture does not hold the pointer (the deck draws it over)", black && black.black === 0, black);
      await deckPicture(pip, "cursore-mazzo");
      // The panel closed (the deck's moment): nothing of the strip shows; taken for the sequence.
      await windowPicture(1, null);
      check("the tab's mark is on the page the agent is on only", JSON.stringify(lastAgentPages(told)) === JSON.stringify([last.id]), { told: lastAgentPages(told), last: last.id, first: first.id });
      // ── The panel: the page shown, the pointer hosted over it.
      await workspace(core, [{ type: "page.show", owner: ctx.chat, pageId: last.id }]);
      await until(async () => (told.some((l) => /^cursor overlay tab:\S+ [1-9]/.test(l.line)) ? 1 : 0), "the pointer's layers over the tab", 10_000).catch(() => undefined);
      await delay(2200);
      const pointer = await pageWhere(port, `!!document.querySelector("#layer #cursor") && !!window.cursor`);
      const state = await pointer.evaluate("cursor.state()");
      const now = await hovered(tab);
      const zoom = 1;
      const tip = state && now ? Math.hypot(state.x - now.x * zoom, state.y - now.y * zoom) : null;
      say("the pointer's page over the tab", { state, button: now, overlay: told.filter((l) => l.line.startsWith("cursor overlay")).map((l) => l.line) });
      check("in the native panel the pointer is shown at the agent's point", state?.visible > 0.9 && tip !== null && tip < 2, { tip });
      await tab.evaluate(`window.__downs = 0; addEventListener("pointerdown", () => window.__downs++, true); true`);
      const shot = await windowPicture(2, "cursore-pannello");
      say("what the window shows of each page", told.filter((l) => l.line.startsWith("surfaces ")).at(-1)?.line.replace(/^surfaces \S+ /, "").split("; ").filter((x) => /^(tab:|pointer~)/.test(x)));
      const blackPanel = await blackInFile(pip, shot, { x: 974, y: 107, w: 470, h: 835, W: 1450 });
      check("the window's own picture shows the pointer over the page", blackPanel.black > 20, blackPanel);
      // ── The person presses on the page: pointer and mark go, and come back by themselves. The
      // press goes to the page through the DevTools protocol, as real Chromium input: the shell's
      // scripted click reaches a page only in a window that is key, and this one never takes the
      // person's focus. The page's input reaches the hold the same way (browser-host `humanInput`).
      await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 236, y: 120, button: "left", buttons: 1, clickCount: 1 });
      await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 236, y: 120, button: "left", buttons: 0, clickCount: 1 });
      await until(async () => ((lastAgentPages(told) ?? [1]).length === 0 ? 1 : 0), "the mark gone while the person holds the page", 5000).catch(() => undefined);
      await delay(400);
      const heldState = await pointer.evaluate("cursor.state()");
      say("the person's presses the page heard", await tab.evaluate("window.__downs"));
      check("held by the person: the mark and the pointer go", (lastAgentPages(told) ?? [1]).length === 0 && heldState.visible < 0.2, { pages: lastAgentPages(told), visible: heldState.visible });
      await windowPicture(3, "indicatore-tenuta");
      await until(async () => (JSON.stringify(lastAgentPages(told)) === JSON.stringify([last.id]) ? 1 : 0), "the mark back", 9000).catch(() => undefined);
      await delay(800);
      const back = await pointer.evaluate("cursor.state()");
      check("given back after 4 s: the mark and the pointer come back", JSON.stringify(lastAgentPages(told)) === JSON.stringify([last.id]) && back.visible > 0.9, { pages: lastAgentPages(told), visible: back.visible });
      await windowPicture(4, "cursore-pannello-di-nuovo");
      // ── The agent goes on to the first page: the mark follows, the pointer leaves the page in the panel.
      await until(async () => (JSON.stringify(lastAgentPages(told)) === JSON.stringify([first.id]) ? 1 : 0), "the mark on the first page", 30_000).catch(() => undefined);
      await delay(800);
      const away = await pointer.evaluate("cursor.state()");
      check("the agent on another page: the mark moves there, the pointer leaves the page in the panel", JSON.stringify(lastAgentPages(told)) === JSON.stringify([first.id]) && away.visible < 0.2, { pages: lastAgentPages(told), visible: away.visible });
      await windowPicture(5, "indicatore-altra-scheda");
      // The first page in the panel too: the pointer is hosted there now.
      await workspace(core, [{ type: "page.show", owner: ctx.chat, pageId: first.id }]);
      await delay(2500);
      const there = await pointer.evaluate("cursor.state()");
      check("shown in the panel, the other page has the pointer", there.visible > 0.9, there);
      await windowPicture(6, "cursore-pannello-altra-scheda");
      // ── Its other tool: the mark and the pointer go while the turn goes on.
      await until(async () => (((lastAgentPages(told) ?? [1]).length === 0 && Date.now() - started > 38_000) ? 1 : 0), "the mark gone with the other tool", 30_000).catch(() => undefined);
      // It fades out (0.4 s), as it does over the page.
      await delay(1200);
      const running = !!(await chats(core)).find((c) => c.id === ctx.chat)?.runId;
      const gone = await pointer.evaluate("cursor.state()");
      check("another tool of the agent's: the mark and the pointer go, the turn still running", (lastAgentPages(told) ?? [1]).length === 0 && running && gone.visible < 0.2, { running, visible: gone.visible });
      await windowPicture(7, "indicatore-altro-strumento");
      await until(async () => ((await chats(core)).find((c) => c.id === ctx.chat)?.runId ? 0 : 1), "the turn's end", 30_000);
      await delay(1000);
      await windowPicture(8, "indicatore-fine-turno");
      check("the turn over: no mark", (lastAgentPages(told) ?? []).length === 0, lastAgentPages(told));
      pip.close();
      tab.close();
      pointer.close();
    },
  },

  /**
   * The pointer in the native panel, pictured: a chat moves its pointer over one page, shown in the
   * panel. The shell's `picture` lays each page's own capture, and the pointer's
   * (`surface.capturePointer`), where it places them over the window's own picture.
   */
  pannello: {
    title: "Cursore nel pannello",
    input: (dir) => [1, 2].map((i) => `await ${join(dir, `go-${i}`)}; picture ${join(dir, `shot-${i}.png`)}`).join("; "),
    async run({ core, ctx, port, told }) {
      await demo(core, ctx.chat, "cursore 20 1");
      await until(async () => ((await pages(core, ctx.chat)).length >= 1 ? 1 : 0), "the agent's page", 30_000);
      const [only] = await pages(core, ctx.chat);
      await workspace(core, [{ type: "page.show", owner: ctx.chat, pageId: only.id }]);
      await until(async () => (told.some((l) => /^cursor overlay tab:\S+ [1-9]/.test(l.line)) ? 1 : 0), "the pointer's layers over the tab", 15_000).catch(() => undefined);
      await delay(3000);
      const tab = await pageWhere(port, `document.title.startsWith("Pagina 1")`);
      const pointer = await pageWhere(port, `!!document.querySelector("#layer #cursor") && !!window.cursor`);
      const state = await pointer.evaluate("cursor.state()");
      const button = await hovered(tab);
      say("the pointer's page, and the hovered button", { state, button });
      say("the pointer's page is drawn", await pointer.evaluate(`new Promise((done) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 500) requestAnimationFrame(f); else done({ visibility: document.visibilityState, frames: n }); }; requestAnimationFrame(f); setTimeout(() => done({ visibility: document.visibilityState, frames: n, late: true }), 1500); })`));
      say("the tab's page is drawn", await tab.evaluate(`new Promise((done) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 500) requestAnimationFrame(f); else done({ visibility: document.visibilityState, frames: n }); }; requestAnimationFrame(f); setTimeout(() => done({ visibility: document.visibilityState, frames: n, late: true }), 1500); })`));
      await delay(300);
      const shot = await windowPicture(1, "cursore-pannello");
      say("what the window shows of each page", told.filter((l) => l.line.startsWith("surfaces ")).at(-1)?.line.replace(/^surfaces \S+ /, "").split("; ").filter((x) => /^(tab:|pointer~)/.test(x)));
      await delay(1500);
      say("the pointer's window", told.filter((l) => l.line.startsWith("cursor ")).map((l) => l.line));
      const pip = await page(port, ".pl-root", 10_000);
      const black = await blackInFile(pip, shot, { x: 974, y: 107, w: 470, h: 835, W: 1450 });
      check("the window's own picture shows the pointer over the page", black.black > 20, black);
      await delay(1500);
      await windowPicture(2, "cursore-pannello-volo");
      pip.close();
      tab.close();
      pointer.close();
    },
  },

  /**
   * The person's own page in the picture-in-picture: a silent synthetic video they open
   * themselves, put in the deck from the native row's ⋯ (pressed by the shell's script, as AppKit
   * events), taken off and put back by the same command, then over the chat beside the page an
   * agent works on, marked as theirs; «Video in PiP» on its card (the page's Picture-in-Picture
   * stood in for by the fixture, `stub=1`: no window opens, it records the user activation it had);
   * × on the card takes it off.
   */
  pin: {
    title: "Il mio video",
    // The row's ⋯ at the window's right (1450 wide, the panel beside the chat), its third row
    // «Mostra nel Picture-in-Picture» (rows of 33 under the button): pressed three times.
    input: (dir) =>
      [1, 2, 3]
        .map((i) => `await ${join(dir, `menu-${i}`)}; click 1415 78; wait 800; move 1297 186; wait 200; down 1297 186; up 1297 186; wait 300`)
        .join("; ") + `; await ${join(dir, "go-1")}; picture ${join(dir, "shot-1.png")}`,
    async run({ core, ctx, port, told }) {
      const fixtures = await startBrowserFixtures();
      try {
        // An app page of the shell's (one with the app's bridge, neither the deck nor the pill).
        const app = await pageWhere(port, `!!window.cadregaDesktop?.browser?.state && !document.querySelector(".pip-root, .pl-root")`);
        const url = fixtures.url + "video?stub=1";
        await app.evaluate(`window.cadregaDesktop.browser.action({ conversationId: ${JSON.stringify(ctx.chat)}, cwd: "" }, { action: "open", url: ${JSON.stringify(url)}, newTab: true }).then(() => true)`);
        const tabOf = async () => (await app.evaluate(`window.cadregaDesktop.browser.state()`)).tabs.find((t) => t.url.includes("/video"));
        const opened = await until(tabOf, "the person's page", 15_000);
        await until(async () => ((await pages(core, ctx.chat)).some((t) => t.id === opened.id) ? 1 : 0), "its tab in the strip", 15_000);
        await workspace(core, [{ type: "page.show", owner: ctx.chat, pageId: opened.id }]);
        const video = await pageWhere(port, `document.title === "Video di prova (muto)"`);
        await until(async () => ((await video.evaluate(`!document.getElementById("v").paused`)) ? 1 : 0), "the video playing", 15_000);
        await until(async () => ((await tabOf())?.video ? 1 : 0), "the browser knowing a video plays", 10_000).catch(() => undefined);
        check("a playing video is known to the browser (media-started-playing): «Video in PiP» is offered", (await tabOf())?.video === true, await tabOf());
        // ⋯ → «Mostra nel Picture-in-Picture», three times: in, out, in again.
        const pinned = [];
        for (let i = 1; i <= 3; i++) {
          const before = !!(await tabOf())?.pinned;
          await delay(1200);
          writeFileSync(join(dirOf, `menu-${i}`), "");
          const after = await until(async () => {
            const t = await tabOf();
            return !!t?.pinned !== before ? { pinned: !!t?.pinned } : undefined;
          }, `the command's effect (${i})`, 8000).catch(() => ({ pinned: before, unchanged: true }));
          pinned.push(after.pinned);
        }
        check("the row's ⋯ puts the page in the picture-in-picture, the same command takes it off, and again", JSON.stringify(pinned) === "[true,false,true]", pinned);
        // The panel closed: the deck over the chat shows the person's page, marked as theirs.
        await workspace(core, [{ type: "tabs.hide", owner: ctx.chat }]);
        const pip = await page(port, ".pip-root", 20_000);
        await until(async () => ((await deckPointers(pip)).some((c) => c.mine) ? 1 : 0), "the person's card on the deck", 15_000);
        // An agent at work in the same chat: its page joins the deck, with its pointer.
        await demo(core, ctx.chat, "cursore 30 1");
        await until(async () => ((await deckPointers(pip)).length >= 2 ? 1 : 0), "the agent's card beside it", 30_000);
        await delay(4000);
        const cards = await deckPointers(pip);
        const mine = cards.find((c) => c.id === opened.id);
        const theirs = cards.find((c) => c.id !== opened.id);
        check("the deck holds the person's page, marked as theirs, beside the agent's with its pointer", mine?.mine && !theirs?.mine && theirs?.pointer?.opacity > 0.9 && !(mine?.pointer?.opacity > 0.05), cards);
        // The person's card in front for the picture: a click on its strip, as a person's.
        if (!mine.front) {
          const strip = await pip.evaluate(`(() => { const r = document.querySelector('.pip-card[data-card="${opened.id}"]').getBoundingClientRect(); return { x: r.x + 8, y: r.y + r.height - 8 } })()`);
          await pip.click(strip.x, strip.y);
          await delay(1200);
        }
        await pip.evaluate(`document.dispatchEvent(new Event("pointerleave")); true`);
        await deckPicture(pip, "persona-nel-pip");
        // «Video in PiP» on its card (pointer over the card shows its tools).
        const centre = await pip.centre(`.pip-card[data-card="${opened.id}"]`);
        await pip.hover(centre.x, centre.y);
        await deckPicture(pip, "persona-nel-pip-strumenti");
        await pip.press(`.pip-card[data-card="${opened.id}"] .pip-card-tool[aria-label="Video in PiP"]`);
        const asked = await until(async () => {
          const list = await video.evaluate(`window.__pip`);
          return list?.length ? list : undefined;
        }, "the page asked for Picture-in-Picture", 8000).catch(() => []);
        check("«Video in PiP» asks Chromium's Picture-in-Picture for the playing video, with a user activation", asked.length === 1 && asked[0].active === true && asked[0].id === "v" && asked[0].paused === false, asked);
        // × on the card: it leaves; the agent's stays.
        await pip.hover(centre.x, centre.y);
        await pip.press(`.pip-card[data-card="${opened.id}"] .pip-card-tool[aria-label="Togli dal Picture-in-Picture"]`);
        await until(async () => (!(await deckPointers(pip)).some((c) => c.id === opened.id) ? 1 : 0), "the person's card gone", 8000).catch(() => undefined);
        const left = await deckPointers(pip);
        check("× takes the person's page off the deck, the agent's stays", !left.some((c) => c.id === opened.id) && left.length >= 1 && (await tabOf())?.pinned !== true, left.map((c) => c.id.slice(0, 8)));
        await windowPicture(1, null);
        app.close();
        video.close();
        pip.close();
        void told;
      } finally {
        await fixtures.close();
      }
    },
  },
};

// ── The run ────────────────────────────────────────────────────────────────────────────

const scene = scenes[sceneName];
if (!scene) throw new Error(`no scene ${sceneName}: ${Object.keys(scenes).join(", ")}`);
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR" && key !== "ELECTRON_RUN_AS_NODE"));
const dirOf = mkdtempSync(join(tmpdir(), "cadrega-cursor-"));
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
// The pill far from the live app's corner, so the two are never confused.
writeFileSync(join(data, "pill.json"), JSON.stringify({ right: 640, top: 150 }));

// A core of its own first, for the scene's chat, then the shell's on the same data.
const first = fork(join(root, "dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...clean, ...places, CADREGA_PORT: "0", CADREGA_DESKTOP_BROWSER: "0" } });
const ready = await new Promise((done, reject) => {
  first.once("message", done);
  first.once("exit", (code) => reject(new Error(`core stopped ${code}`)));
});
const pre = { url: ready.url, token: ready.token, cwd };
await rpc(pre, { method: "sidebar.apply", ops: [{ type: "view.set", view: { groupBy: "status", metadata: false } }] }).catch(() => {});
const ctx = { chat: (await rpc(pre, { method: "conversation.create", title: scene.title, cwd, provider: "demo", permissions: { demo: "ask" } })).id };
first.kill("SIGTERM");
await new Promise((done) => first.once("exit", done));

const port = 9400 + Math.floor(Math.random() * 400);
const coreFile = join(dirOf, "core.txt");
const input = [`wait 7000; picture ${join(dirOf, "backdrop.png")}`, scene.input?.(dirOf)].filter(Boolean).join("; ");
const shell = launchShell(bin, ["--chat", ctx.chat, "--input", input, "--", "--use-mock-keychain", `--remote-debugging-port=${port}`], {
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    ...clean,
    ...places,
    CADREGA_ROOT: root,
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_SHELL_CORE_FILE: coreFile,
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_DECK_LOG: "1",
    CADREGA_SHELL_SIZE: "1450x950",
    // The pages scaled by a hair (surfaces.rs `place`), for checks that want it.
    ...(option("picture", "") ? { CADREGA_SHELL_PICTURE: option("picture", "") } : {}),
  },
});
let log = "",
  pending = "";
const told = [];
shell.stderr.on("data", (chunk) => {
  log = (log + chunk).slice(-80000);
  const lines = (pending + chunk).split("\n");
  pending = lines.pop() ?? "";
  for (const line of lines) if (/^(agent pages|cursor |surfaces )/.test(line)) told.push({ t: Date.now(), line });
});
const gone = new Promise((done) => shell.once("exit", done));
const processes = () => {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const under = new Set([shell.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of rows) if (under.has(ppid) && !under.has(pid)) grew = !!under.add(pid);
  }
  return [...under];
};
try {
  const [url, token] = await until(async () => {
    const lines = readFileSync(coreFile, "utf8").trim().split("\n");
    return lines.length >= 2 ? lines : undefined;
  }, "the shell's core", 60_000);
  const core = { url, token, cwd };
  // Only a debugger this shell's helper opened is ever spoken to.
  const owner = await until(async () => {
    const o = portOwner(port, shell.pid);
    return o.pid ? o : undefined;
  }, `a listener on ${port}`, 40_000);
  if (!owner.ours) throw new Error(`port ${port} belongs to pid ${owner.pid}, not to this shell's helper`);
  await until(async () => (existsSync(join(dirOf, "backdrop.png")) ? 1 : 0), "the window's first picture", 30_000);
  await scene.run({ core, ctx, port, told });
} catch (error) {
  console.error(String(error?.stack ?? error));
  console.error(log.slice(-4000));
  process.exitCode = 1;
} finally {
  shell.kill("SIGTERM");
  await Promise.race([gone, delay(6000)]);
  if (option("keep", "")) console.log(`kept: ${dirOf}`);
  else rmSync(dirOf, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed} of ${results.length} checks passed`);
  if (failed) process.exitCode = 1;
}
