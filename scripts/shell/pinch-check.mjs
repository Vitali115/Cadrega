// A pinch on the trackpad reaching the app's page under the pointer (docs/shell.md, «Input», "A
// pinch"; apps/shell/src/pinch.rs), the whole way: AppKit's magnify made by the shell's script
// (`pinch`) and sent through the application, as the trackpad's comes; the shell's monitor; the
// page under the pointer; `surface.pinch` to the helper; AppKit's magnify again to Chromium's view
// of the page (remote.mm `magnify`); the page's own `wheel` listener. On throwaway data, the
// diagnostic provider only, the window shielded and nearly transparent (CADREGA_SHELL_QUIET):
// nothing takes the person's focus or pointer. The pages are read through the DevTools protocol,
// only once the port's listener is a process under this shell (pill-cdp.mjs).
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/pinch-check.mjs [bin=target/release/cadrega-shell] [at=860,420] [zoom=<level>] [keep=1]
//
// Four rounds at one point of the chat's column, then one over the sidebar:
//   handled    every page prevents a wheel with Control, as a page that zooms does: exactly one
//              page hears the pinch, as Chrome gives it (ctrlKey, deltaX 0, deltaY −100·ln(1 + m)
//              per step, at the point the shell said, trusted), and exp(−ΣdeltaY / 100) is the
//              gesture's scale;
//   unhandled  that page lays a scroller over itself, scrolled, and prevents nothing: the pinch
//              (out, then in) reaches it and changes nothing (its scroll, the page's scale, its
//              zoom, its size);
//   scroll     two fingers there do scroll it: the scroller was live under the pointer;
//   sidebar    a pinch over the sidebar (native): no page hears anything;
//   moved      a pinch begun over the page whose pointer goes over the sidebar meanwhile: all of
//              it is the page's, at the points under the pointer.
// `zoom=<level>` runs it at another app zoom (Chromium's level: 0.5227 is 110 %, the owner's).
import { createCheckData, launchShell } from "../check-shell.mjs";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connectTo, portOwner } from "./pill-cdp.mjs";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const root = resolve(".");
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const [X, Y] = option("at", "860,420").split(",").map(Number);
const SIDEBAR = [120, 420];
const STEPS = 10;

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})`}`);
};
const say = (what, value) => console.log(`     ${what}${value === undefined ? "" : ` ${typeof value === "string" ? value : JSON.stringify(value)}`}`);
async function until(read, what, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read().catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await delay(150);
  }
}

// What each page hears: every wheel, as its own listener sees it; in `handle` mode it prevents a
// wheel with Control, as a page that zooms on it does.
const LISTEN = `(() => {
  if (!window.__pinch) {
    window.__pinch = { mode: "handle", events: [] };
    addEventListener("wheel", (e) => {
      const p = window.__pinch;
      const prevented = e.defaultPrevented;
      if (p.mode === "handle" && e.ctrlKey) e.preventDefault();
      p.events.push({ ctrl: e.ctrlKey, meta: e.metaKey, dx: e.deltaX, dy: e.deltaY, unit: e.deltaMode, x: e.clientX, y: e.clientY,
        trusted: e.isTrusted, cancelable: e.cancelable, prevented, mode: p.mode });
    }, { passive: false });
  }
  return location.search || document.title;
})()`;
const SCROLLER = `(() => {
  window.__pinch.mode = "observe";
  window.__pinch.events = [];
  const s = document.createElement("div");
  s.id = "pinch-scroller";
  s.style.cssText = "position:fixed;inset:0;overflow:auto;z-index:2147483647;background:transparent";
  const tall = document.createElement("div");
  tall.style.height = "6000px";
  s.append(tall);
  document.body.append(s);
  s.scrollTop = 400;
  return s.scrollTop;
})()`;
const STATE = `(() => { const s = document.getElementById("pinch-scroller"); return { top: s ? s.scrollTop : null,
  doc: document.scrollingElement ? document.scrollingElement.scrollTop : 0, scale: visualViewport.scale, dpr: devicePixelRatio,
  w: innerWidth, h: innerHeight } })()`;

const dir = createCheckData();
const data = join(dir, "data"),
  cwd = join(dir, "workspace");
for (const d of [data, cwd]) mkdirSync(d, { recursive: true });
const go = (name) => join(dir, `go-${name}`);
const input = [
  `await ${go("handled")}`, `pinch ${X} ${Y} 0.02 ${STEPS}`, "wait 1200", "say done-handled",
  `await ${go("unhandled")}`, `pinch ${X} ${Y} 0.03 ${STEPS}`, "wait 600", `pinch ${X} ${Y} -0.03 ${STEPS}`, "wait 1200", "say done-unhandled",
  `await ${go("scroll")}`, `fling ${X} ${Y} -400 300`, "wait 2500", "say done-scroll",
  `await ${go("sidebar")}`, `pinch ${SIDEBAR[0]} ${SIDEBAR[1]} 0.05 ${STEPS}`, "wait 1200", "say done-sidebar",
  `await ${go("moved")}`, `pinch ${X} ${Y} -0.02 ${STEPS} ${SIDEBAR[0]} ${SIDEBAR[1]}`, "wait 1200", "say done-moved",
].join("; ");
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR" && key !== "ELECTRON_RUN_AS_NODE"));
const port = 9400 + Math.floor(Math.random() * 400);
const shell = launchShell(bin, ["--chat", crypto.randomUUID(), "--input", input, "--", "--use-mock-keychain", `--remote-debugging-port=${port}`], {
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    ...clean,
    CADREGA_DATA_DIR: dir,
    CADREGA_WORKSPACE: cwd,
    CADREGA_BOTS_DIR: join(dir, "bots"),
    CADREGA_CHATS_DIR: join(dir, "chats"),
    CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
    CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
    CADREGA_ROOT: root,
    CADREGA_DEMO: "1",
    CADREGA_USAGE: "0",
    CADREGA_PULL_REQUESTS: "0",
    CADREGA_LOGIN_SHELL: "0",
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_SHELL_QUIET: "0.02",
    CADREGA_SHELL_SIZE: "1450x950",
    // The shell says each step it sends (pinch.rs `deliver`): its page and its point there.
    CADREGA_SHELL_DEBUG: "1",
    ...(option("zoom", "") ? { CADREGA_ZOOM: option("zoom", "") } : {}),
  },
});
let log = "";
shell.stderr.on("data", (chunk) => (log = (log + chunk).slice(-400_000)));
const gone = new Promise((done) => shell.once("exit", done));
const said = (label, ms = 30_000) => until(async () => log.includes(`say ${label}`), label, ms);
/** The shell's lines for the pinch steps it sent since `from` in its log. */
const sent = (from) => log.slice(from).split("\n").filter((l) => l.startsWith("pinch: "));

try {
  const owner = await until(async () => {
    const o = portOwner(port, shell.pid);
    return o.pid ? o : undefined;
  }, `a listener on ${port}`, 60_000);
  if (!owner.ours) throw new Error(`port ${port} belongs to pid ${owner.pid}, not to this shell's helper`);
  // The app's pages up and drawn: the chat's column first.
  // Every page of the helper (a page tidies its address once it has its token: not chosen by it).
  const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())).filter((t) => t.type === "page");
  await until(async () => ((await list()).some((t) => /surface=chat/.test(t.url)) ? 1 : 0), "the chat's page", 60_000);
  await delay(4000);
  const pages = new Map();
  for (const target of await list()) {
    const page = connectTo(target.webSocketDebuggerUrl);
    try {
      const search = await page.evaluate(LISTEN);
      pages.set(`${target.id.slice(0, 6)} ${search || target.url.slice(0, 60)}`, page);
    } catch (error) {
      say("not listening", `${target.url.slice(0, 60)}: ${String(error).slice(0, 120)}`);
      page.close();
    }
  }
  say("pages listening", [...pages.keys()]);
  const heard = async () => {
    const out = [];
    for (const [name, page] of pages) {
      const events = await page.evaluate("window.__pinch.events").catch(() => []);
      if (events.length) out.push({ name, page, events });
    }
    return out;
  };
  const reset = async () => {
    for (const page of pages.values()) await page.evaluate("window.__pinch.events = []").catch(() => {});
  };

  // ── handled ──
  let from = log.length;
  writeFileSync(go("handled"), "");
  await said("done-handled");
  const handled = await heard();
  check("one page hears the pinch", handled.length === 1, handled.map((h) => `${h.name}: ${h.events.length}`));
  const target = handled[0];
  if (!target) throw new Error("no page heard the pinch");
  const shellSteps = sent(from);
  say("the shell sent", shellSteps.length ? [shellSteps[0], shellSteps.at(-1), `${shellSteps.length} lines`] : "nothing");
  const zooms = target.events.filter((e) => e.ctrl);
  const moving = zooms.filter((e) => e.dy !== 0);
  const expected = -100 * Math.log(1.02);
  say("wheels heard", zooms.map((e) => `${e.dy.toFixed(3)}@${e.x},${e.y}${e.cancelable ? "" : " (not cancelable)"}`));
  check("each is a wheel with ctrlKey and nothing else", target.events.length > 0 && target.events.every((e) => e.ctrl && !e.meta && e.dx === 0 && e.unit === 0 && e.trusted), target.events.length);
  check(`each step's deltaY is −100·ln(1 + m) = ${expected.toFixed(4)} (−100·m = −2)`, moving.length === STEPS && moving.every((e) => Math.abs(e.dy - expected) < 0.01), moving.map((e) => e.dy));
  const product = zooms.reduce((k, e) => k * Math.exp(-e.dy * 0.01), 1);
  check(`exp(−deltaY × 0.01) over the gesture is its scale, 1.02^${STEPS} = ${(1.02 ** STEPS).toFixed(5)}`, Math.abs(product - 1.02 ** STEPS) < 1e-3, product.toFixed(5));
  const point = shellSteps.map((l) => l.match(/ at (-?[\d.]+),(-?[\d.]+)$/)).find(Boolean);
  check("at the point the shell said, in the page's CSS pixels", point && zooms.every((e) => Math.abs(e.x - Number(point[1])) <= 1 && Math.abs(e.y - Number(point[2])) <= 1), point ? `${point[1]},${point[2]}` : "no point said");
  check("all to the page the gesture began over", shellSteps.length >= STEPS + 2 && new Set(shellSteps.map((l) => l.split(" to ")[1]?.split(" at ")[0])).size === 1, shellSteps.length);

  // ── unhandled ──
  await reset();
  const top = await target.page.evaluate(SCROLLER);
  const before = await target.page.evaluate(STATE);
  say("before", before);
  writeFileSync(go("unhandled"), "");
  await said("done-unhandled");
  const after = await target.page.evaluate(STATE);
  const unhandled = (await heard()).find((h) => h.name === target.name)?.events ?? [];
  say("after", after);
  check("the pinch reached it, out then in, and nothing prevented it", unhandled.length > 0 && unhandled.every((e) => e.ctrl && !e.prevented) && unhandled.some((e) => e.dy < 0) && unhandled.some((e) => e.dy > 0), unhandled.length);
  check("unprevented, it scrolled nothing", top > 0 && after.top === before.top && after.doc === before.doc, { before: before.top, after: after.top });
  check("and zoomed nothing (scale, pixel ratio, size)", after.scale === before.scale && after.dpr === before.dpr && after.w === before.w && after.h === before.h, after);

  // ── scroll ──
  writeFileSync(go("scroll"), "");
  await said("done-scroll");
  const scrolled = await target.page.evaluate(STATE);
  check("two fingers there scroll the same scroller", scrolled.top !== before.top, { before: before.top, after: scrolled.top });

  // ── sidebar ──
  await reset();
  from = log.length;
  writeFileSync(go("sidebar"), "");
  await said("done-sidebar");
  const sidebar = await heard();
  check("over the sidebar no page hears a pinch", sidebar.every((h) => !h.events.some((e) => e.ctrl)), sidebar.map((h) => `${h.name}: ${h.events.length}`));
  check("and the shell sends nothing", sent(from).length === 0, sent(from));

  // ── moved: begun over the page, the pointer going over the sidebar meanwhile ──
  await reset();
  from = log.length;
  writeFileSync(go("moved"), "");
  await said("done-moved");
  const moved = await heard();
  const followed = moved.find((h) => h.name === target.name)?.events.filter((e) => e.ctrl) ?? [];
  say("wheels heard", followed.map((e) => `${e.dy.toFixed(3)}@${e.x},${e.y}`));
  check("a pinch begun over the page stays with it over the sidebar", moved.length === 1 && followed.length === STEPS && followed.every((e) => e.dy > 0), moved.map((h) => `${h.name}: ${h.events.length}`));
  check("at the points under the pointer as it went, held on the page's edge past it", followed.length > 1 && followed.at(-1).x < followed[0].x && followed.every((e) => e.x >= 0), followed.map((e) => e.x));
  for (const page of pages.values()) page.close();
} catch (error) {
  console.error(String(error?.stack ?? error));
  console.error(log.split("\n").filter((l) => /^(pinch|script|say|helper|Shell)/.test(l)).slice(-60).join("\n"));
  process.exitCode = 1;
} finally {
  shell.kill("SIGTERM");
  await Promise.race([gone, delay(6000)]);
  if (option("keep", "")) {
    writeFileSync(join(dir, "shell.log"), log);
    console.log(`kept: ${dir}`);
  } else rmSync(dir, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed} of ${results.length} checks passed`);
  if (failed || !results.length) process.exitCode = 1;
}
