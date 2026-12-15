// The address field's suggestions and a failed load's row in the native shell (docs/browser.md,
// «Suggerimenti nel campo indirizzo» and «Pagina di errore»), on throwaway data: the shell with
// its own helper and core, a seeded synthetic history (no one's real one), the local fixture
// server only, and a failed load to a closed port on this Mac (nothing reaches the network). The
// window is shielded and its pictures are its own (`picture` in its `--input`, popovers included).
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/omnibox-check.mjs [theme=dark|light] [words=page|row] [out=.test-data/omnibox] [keep=1]
import { createCheckData, launchShell } from "../check-shell.mjs";
import { execFileSync, fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { portOwner } from "./pill-cdp.mjs";
import { startBrowserFixtures } from "../browser-fixtures/server.mjs";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const root = resolve(".");
const out = resolve(option("out", ".test-data/omnibox"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const theme = option("theme", "dark");
const words = option("words", "page");
const tag = `${theme}${words === "row" ? "-row" : ""}`;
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
const closedPort = () =>
  new Promise((done) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

// ── A synthetic history: what the person went to, typed and searched ─────────────────────
const NOW = Date.now(),
  DAY = 86_400_000;
const icon = (letter, colour) =>
  "data:image/svg+xml;base64," +
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="${colour}"/><text x="8" y="12" font-family="Helvetica" font-size="11" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text></svg>`).toString("base64");
const visits = [
  { url: "https://www.facebook.com/", title: "Facebook", visitedAt: NOW - 1 * DAY, visits: 30, typed: 6 },
  { url: "https://www.facebook.com/messages/", title: "Messenger", visitedAt: NOW - 2 * DAY, visits: 4 },
  { url: "https://www.fastweb.it/", title: "Fastweb", visitedAt: NOW - 3 * DAY, visits: 2 },
  { url: "https://shop.example/face-cream", title: "The face shop: crema viso", visitedAt: NOW - 10 * DAY, visits: 1 },
  { url: "https://www.google.com/search?q=face+recognition", title: "face recognition - Cerca con Google", visitedAt: NOW - 1 * DAY, visits: 3, typed: 3 },
  { url: "https://www.google.com/search?q=fattura+elettronica", title: "fattura elettronica - Cerca con Google", visitedAt: NOW - 30 * DAY, visits: 1, typed: 1 },
  { url: "https://agent.example/facts", title: "Facts an agent read", visitedAt: NOW, visits: 0 },
  { url: "https://news.example/", title: "Notizie", visitedAt: NOW - 5 * DAY, visits: 9, typed: 2 },
];
const icons = { "https://www.facebook.com": icon("f", "#1877f2"), "https://www.fastweb.it": icon("F", "#e4b400"), "https://news.example": icon("N", "#c0392b") };

// ── The run ───────────────────────────────────────────────────────────────────────────────
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR" && key !== "ELECTRON_RUN_AS_NODE"));
const dirOf = mkdtempSync(join(tmpdir(), "cadrega-omnibox-"));
const data = createCheckData(dirOf),
  cwd = join(dirOf, "workspace");
for (const d of [data, cwd, join(data, "browser", "history")]) mkdirSync(d, { recursive: true });
writeFileSync(join(data, "browser", "history", "shared.json"), JSON.stringify({ version: 2, visits, icons }));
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
const ctx = { chat: (await rpc(pre, { method: "conversation.create", title: "Suggerimenti", cwd, provider: "demo", permissions: { demo: "ask" } })).id };
// A fresh core has no appearance saved: the theme alone, the rest its defaults.
const appearance = await rpc(pre, { method: "appearance.get" }).catch(() => null);
await rpc(pre, { method: "appearance.save", appearance: { ...(appearance ?? {}), theme } });
first.kill("SIGTERM");
await new Promise((done) => first.once("exit", done));

const port = 9400 + Math.floor(Math.random() * 400);
const coreFile = join(dirOf, "core.txt");
const go = (n) => join(dirOf, `go-${n}`),
  shot = (n) => join(dirOf, `shot-${n}.png`);
// The row's address in a 1450-wide window with the panel beside the chat: its right part, left of
// the downloads' pill (the ⋯ at 1415, as scripts/shell/cursor-check.mjs `pin` presses it).
const input = [
  `wait 7000; picture ${join(dirOf, "backdrop.png")}`,
  `await ${go(1)}; click 1290 78; wait 1500; picture ${shot(1)}`,
  `text fa; wait 1800; picture ${shot(2)}`,
  `key down; wait 200; key down; wait 900; picture ${shot(3)}`,
  `key escape; wait 500; picture ${shot(4)}`,
  `click 1290 78; wait 700; picture ${shot("reopen")}`,
  `pano; wait 800; picture ${shot("grid")}; pano-close; wait 800`,
  `await ${go(5)}; wait 300; picture ${shot(5)}`,
].join("; ");
const shell = launchShell(bin, ["--chat", ctx.chat, "--input", input, "--", "--use-mock-keychain", `--remote-debugging-port=${port}`], {
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    ...clean,
    ...places,
    CADREGA_ROOT: root,
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_SHELL_CORE_FILE: coreFile,
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_SHELL_DEBUG: "1",
    CADREGA_SHELL_SIZE: "1450x950",
    CADREGA_BROWSER_ERROR_WORDS: words,
  },
});
let log = "";
shell.stderr.on("data", (chunk) => (log = (log + chunk).slice(-120000)));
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
const fixtures = await startBrowserFixtures();
// Count the actual popover windows at capture time, including any the shell lost track of.
const popoversAt = (n) => {
  const end = log.indexOf(`picture ${shot(n)}: taken`);
  if (end < 0) return undefined;
  return Number([...log.slice(0, end).matchAll(/^popovers in sight: (\d+)/gm)].at(-1)?.[1]);
};
const picture = async (n, name) => {
  writeFileSync(go(n), "");
  await until(async () => (existsSync(shot(n)) && readFileSync(shot(n)).length > 1000 ? 1 : 0), `picture ${n}`, 30_000);
  await delay(300);
  writeFileSync(join(out, `${name}.png`), readFileSync(shot(n)));
  console.log(`     picture ${join(out, `${name}.png`)}`);
};
try {
  await until(async () => (readFileSync(coreFile, "utf8").trim().split("\n").length >= 2 ? 1 : 0), "the shell's core", 60_000);
  const owner = await until(async () => {
    const o = portOwner(port, shell.pid);
    return o.pid ? o : undefined;
  }, `a listener on ${port}`, 40_000);
  if (!owner.ours) throw new Error(`port ${port} belongs to pid ${owner.pid}, not to this shell's helper`);
  await until(async () => (existsSync(join(dirOf, "backdrop.png")) ? 1 : 0), "the window's first picture", 40_000);
  // The person's page, opened as the row would, in front in the panel.
  const app = await pageWhere(port, `!!window.cadregaDesktop?.browser?.state && !document.querySelector(".pip-root, .pl-root")`);
  const owned = JSON.stringify({ conversationId: ctx.chat, cwd: "" });
  await app.evaluate(`window.cadregaDesktop.browser.action(${owned}, { action: "open", url: ${JSON.stringify(fixtures.url + "?home")}, newTab: true }).then(() => true)`);
  const tabOf = async () => (await app.evaluate(`window.cadregaDesktop.browser.state()`)).tabs.find((t) => t.conversationId === ctx.chat);
  const opened = await until(tabOf, "the person's page", 20_000);
  const doc = async () => (await rpc({ url: readFileSync(coreFile, "utf8").trim().split("\n")[0], token: readFileSync(coreFile, "utf8").trim().split("\n")[1] }, { method: "workspace.get" }))?.workspace ?? {};
  const core = { url: readFileSync(coreFile, "utf8").trim().split("\n")[0], token: readFileSync(coreFile, "utf8").trim().split("\n")[1] };
  await until(async () => ((await doc()).tabs ?? []).some((t) => t.id === opened.id), "its tab in the strip", 20_000);
  await rpc(core, { method: "workspace.apply", ops: [{ type: "page.show", owner: ctx.chat, pageId: opened.id }], clientId: "omnibox-check", seq: Date.now() * 1000 });
  await delay(3500);
  const at = [...log.matchAll(/^address ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)$/gm)].at(-1);
  console.log(`     the address at ${at ? at.slice(1).join(" ") : "?"}`);
  await picture(1, `native-${tag}-list-on-click`);
  check("a click on the address lists the pages most gone to", popoversAt(1) === 1);
  await picture(2, `native-${tag}-fa`);
  await picture(3, `native-${tag}-chosen-row`);
  await picture(4, `native-${tag}-escape`);
  check("Escape hides the suggestions", popoversAt(4) === 0);
  await picture("reopen", `native-${tag}-reopen`);
  check("another click in the focused field reopens the list", popoversAt("reopen") === 1);
  await picture("grid", `native-${tag}-grid`);
  check("the Panoramica leaves no suggestions on screen", popoversAt("grid") === 0);
  // A failed load the person typed: a closed port on this Mac.
  const closed = await closedPort();
  const failing = `http://127.0.0.1:${closed}/`;
  await app.evaluate(`window.cadregaDesktop.browser.action(${owned}, { action: "navigate", tabId: ${JSON.stringify(opened.id)}, url: ${JSON.stringify(failing)}, typed: ${JSON.stringify(`127.0.0.1:${closed}`)} }).then(() => true, () => true)`);
  const failed = await until(async () => (await tabOf())?.failure, "the failure", 20_000);
  check("the tab says the failure, the typed text kept", failed.title === "Il sito non risponde" && failed.typed === `127.0.0.1:${closed}`, failed);
  await delay(1500);
  await picture(5, `native-${tag}-failed-row`);
  const history = JSON.parse(readFileSync(join(data, "browser", "history", "shared.json"), "utf8"));
  check("the history is the seeded one, written back in its version", history.version === 2 && history.visits.some((v) => v.url === "https://www.facebook.com/"));
  check("the agent's page is still at no visits", history.visits.find((v) => v.url === "https://agent.example/facts")?.visits === 0);
} catch (error) {
  console.error(String(error?.stack ?? error));
  console.error(log.slice(-6000));
  process.exitCode = 1;
} finally {
  shell.kill("SIGTERM");
  await Promise.race([gone, delay(6000)]);
  await fixtures.close().catch(() => {});
  if (option("keep", "")) console.log(`kept: ${dirOf}`);
  else rmSync(dirOf, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed} of ${results.length} checks passed`);
  if (failed) process.exitCode = 1;
}
