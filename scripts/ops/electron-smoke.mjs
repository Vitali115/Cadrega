#!/usr/bin/env node
// Thin Electron boot smoke for Windows and Linux (docs/cross-platform.md): the Electron binary
// runs as Node (ELECTRON_RUN_AS_NODE, its version the lockfile's), then the app itself
// (`electron <checkout>`, package.json's dist/desktop/main.cjs) starts from a built checkout with
// its own demo core, and its window loads the core's page: seen through Chromium's DevTools list
// (`--remote-debugging-port`), a page at http://127.0.0.1:<core port>/ titled «Cadrega 3», whose
// script ran: asked through the same port, the renderer has mounted the app into #root. Then it
// is asked to quit, and nothing of it may stay behind.
//
// Isolated as core-smoke.mjs: one fresh folder is the app's data and profile (CADREGA_DATA_DIR,
// which main.ts makes its userData), home and temporary folder, removed at the end.
// Linux needs a display and Chromium's libraries: `xvfb-run -a node scripts/ops/electron-smoke.mjs`.
// Not for macOS: the Mac app is the native shell (apps/shell), and its Electron.app keeps cookies
// with the login Keychain.
//
// What the app writes to stderr is read too: a refused IPC call (Electron's «Error occurred in
// handler for …», a stack trace at each call), an unhandled rejection or an uncaught exception
// fails the smoke, even when the window loaded (STDERR_PROBLEMS). `--screenshot <file.png>` keeps a
// picture of the window once its renderer has mounted (DevTools' Page.captureScreenshot), and on a
// failure after the window loaded, so a run without a screen (CI, a VM) can be looked at afterwards.
//
//   node scripts/ops/electron-smoke.mjs [--root <checkout>] [--electron <binary>] [--packaged] [--no-sandbox] [--timeout-ms 120000] [--screenshot <file.png>]
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { check, isolatedEnvironment, killAll, killTree, leftovers, parseArgs, privateFolder, removeFolder, seconds, windows } from "./smoke-lib.mjs";

const options = parseArgs(process.argv.slice(2), fail);
const packaged = Boolean(options.packaged);
const root = resolve(options.root ?? process.cwd());
const timeoutMs = Number(options["timeout-ms"] ?? 120_000);
const linux = process.platform === "linux";
const started = Date.now();
/** Where `--screenshot` keeps the window's picture (a PNG), if asked. */
const screenshot = typeof options.screenshot === "string" ? resolve(options.screenshot) : undefined;
if (options.screenshot === true) fail("--screenshot needs a file: --screenshot <file.png>");
/** Lines of the app's stderr that fail the smoke whatever else went right. */
const STDERR_PROBLEMS = [/Error occurred in handler for/, /UnhandledPromiseRejection/, /Uncaught Exception/];

if (process.platform === "darwin" && !options["allow-macos"]) fail("not for macOS: the Mac app is the native shell (apps/shell)");
if (packaged && !options.electron) fail("--packaged requires --electron <path-to-packaged-binary>");
if (!packaged) {
  for (const [file, hint] of [[join(root, "dist/desktop/main.cjs"), "pnpm build"], [join(root, "dist/core/core.mjs"), "pnpm build"], [join(root, "dist/renderer/index.html"), "pnpm build"]]) {
    if (!existsSync(file)) fail(`${file} is missing: run \`${hint}\` first`);
  }
}
const electron = options.electron ? resolve(options.electron) : electronBinary();
const wanted = expectedElectronVersion();

// 1. The binary, as Node: no window, no display.
const asNode = spawnSync(electron, ["-e", "process.stdout.write(String(process.versions.electron))"], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  encoding: "utf8",
  timeout: 60_000,
  windowsHide: true,
});
if (asNode.status !== 0 || (wanted ? asNode.stdout !== wanted : !/^\d+\.\d+\.\d+/.test(asNode.stdout ?? ""))) {
  fail(`${electron} as Node answered ${asNode.status ?? asNode.signal ?? asNode.error?.code ?? "error"}: ${((asNode.stdout ?? "") + (asNode.stderr ?? "")).trim().slice(0, 600) || asNode.error?.message}` +
    (linux ? "\n(Linux: Chromium's libraries, e.g. apt-get install libnss3 libgtk-3-0t64 libasound2t64 libgbm1 xvfb)" : ""));
}
log(`Electron ${asNode.stdout} runs as Node (${electron})`);

// 2. The app.
if (linux && !process.env.DISPLAY) fail("no display: run it under `xvfb-run -a`");
const folders = privateFolder("cadrega-electron-smoke-");
const port = await freePort();
let child;
let output = "";
/** The app's stderr alone, read by the gate (STDERR_PROBLEMS). */
let errors = "";
/** The window's DevTools socket, once it loaded: what a failure's picture is taken through. */
let pageSocket;
try {
  child = startApp();
  const page = await waitPage();
  pageSocket = page.socket;
  log(`window loaded ${page.url} titled «${page.title}» (${seconds(started)})`);
  const mounted = await waitMounted(page.socket);
  log(`its renderer mounted the app: ${mounted} elements in #root (${seconds(started)})`);
  check(existsSync(join(folders.data, "cadrega.sqlite")), "the app's core opened no archive in its data folder");
  log("its demo core keeps its archive in the private data folder");
  await delay(3_000);
  check(child.exitCode === null && child.signalCode === null, `the app ended by itself (${child.exitCode ?? child.signalCode})`);
  log("still running 3 s later");
  if (screenshot) {
    const bytes = await capture(page.socket, screenshot);
    log(`its window's picture: ${screenshot} (${bytes} bytes)`);
  }

  const how = await quit();
  log(how);
  const left = await leftovers(windows ? undefined : child.pid, windows ? [folders.base, electron] : [folders.base]);
  if (left.length) killAll(left);
  check(left.length === 0, `processes left behind:\n${left.join("\n")}`);
  log("no process left behind");
  const problems = stderrProblems(errors);
  check(problems.length === 0, `the app's stderr says what must never be said (${problems.length} lines):\n${problems.slice(0, 20).join("\n")}`);
  log("its stderr: no refused IPC call, no unhandled rejection, no uncaught exception");
  log(`PASS electron smoke in ${seconds(started)}`);
} catch (error) {
  console.error(`FAIL electron smoke: ${error.message}`);
  if (screenshot && pageSocket && child && child.exitCode === null && child.signalCode === null)
    await capture(pageSocket, screenshot).then(
      (bytes) => console.error(`its window's picture at the failure: ${screenshot} (${bytes} bytes)`),
      (failure) => console.error(`no picture of its window at the failure (${failure.message})`),
    );
  if (output) console.error(`--- app output (last 6 KB) ---\n${output.slice(-6144)}`);
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    killTree(child.pid);
    await delay(1_000);
  }
  await removeFolder(folders.base);
}

/** Expected Electron version from the packaged manifest or node_modules/electron. */
function expectedElectronVersion() {
  if (typeof options["electron-version"] === "string") return options["electron-version"];
  const packagedManifest = join(dirname(electron), "resources/app/desktop-manifest.json");
  if (packaged && existsSync(packagedManifest)) {
    const ver = JSON.parse(readFileSync(packagedManifest, "utf8")).electron;
    if (typeof ver === "string" && ver) return ver;
  }
  const pkgPath = join(root, "node_modules/electron/package.json");
  if (existsSync(pkgPath)) return JSON.parse(readFileSync(pkgPath, "utf8")).version;
  return undefined;
}

/** node_modules/electron's binary, as `require("electron")` names it, without downloading it. */
function electronBinary() {
  const module = join(root, "node_modules/electron");
  const path = join(module, "path.txt");
  if (!existsSync(path)) fail(`Electron is not downloaded: run \`node ${join(module, "install.js")}\` (pnpm install --ignore-scripts skips it)`);
  const binary = join(module, "dist", readFileSync(path, "utf8").trim());
  if (!existsSync(binary)) fail(`${binary} is missing: run \`node ${join(module, "install.js")}\``);
  return binary;
}

function startApp() {
  const env = {
    ...isolatedEnvironment(folders),
    CADREGA_DATA_DIR: folders.data,
    CADREGA_DEMO: "1",
    CADREGA_LOGIN_SHELL: "0",
    CADREGA_IMPORT: "0",
    CADREGA_USAGE: "0",
    CADREGA_PULL_REQUESTS: "0",
    CADREGA_PROVIDER_VERSIONS: "0",
    ELECTRON_ENABLE_LOGGING: "1",
    ELECTRON_DISABLE_SECURITY_WARNINGS: "1",
  };
  // Linux: an unpacked checkout needs --no-sandbox; a packaged .deb should pass without it unless --no-sandbox is explicitly requested.
  const noSandbox = Boolean(options["no-sandbox"]) || (linux && !packaged);
  const args = [...(noSandbox ? ["--no-sandbox"] : []), `--remote-debugging-port=${port}`, ...(packaged ? [] : [root])];
  const started = spawn(electron, args, { cwd: folders.home, env, stdio: ["ignore", "pipe", "pipe"], detached: !windows, windowsHide: false });
  started.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  started.stderr.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
    errors += chunk;
  });
  return started;
}

/** Whether a DevTools target URL is the main app window (not a hidden overlay such as /?overlay=pill). */
function isMainPageUrl(rawUrl, devtoolsPort) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "http:" &&
    parsed.hostname === "127.0.0.1" &&
    Boolean(parsed.port) &&
    Number(parsed.port) !== devtoolsPort &&
    !parsed.searchParams.has("overlay")
  );
}

/** The app's window as Chromium lists it: the main page from the core (127.0.0.1, not DevTools' port or overlays). */
async function waitPage() {
  const until = Date.now() + timeoutMs;
  let seen = "";
  while (Date.now() < until) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`the app ended before its window loaded (${child.exitCode ?? child.signalCode})`);
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5_000) })).json();
      const pages = targets.filter((t) => t.type === "page" && isMainPageUrl(t.url, port));
      seen = targets.map((t) => `${t.type} ${t.url.split("#")[0]}`).join(", ");
      const page = pages.find((p) => p.title === "Cadrega 3") ?? (Date.now() > until - 10_000 ? pages[0] : undefined);
      if (page) return { url: page.url.split("#")[0], title: page.title, socket: page.webSocketDebuggerUrl };
    } catch {
      // DevTools not listening yet.
    }
    await delay(500);
  }
  throw new Error(`no window with the core's page after ${timeoutMs} ms (DevTools listed: ${seen || "nothing"})`);
}

/** The page's own script ran (the title alone is index.html's): React's tree is in #root. */
async function waitMounted(socket) {
  const until = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < until) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`the app ended before its renderer mounted (${child.exitCode ?? child.signalCode})`);
    try {
      const count = await evaluate(socket, `document.querySelector("#root")?.querySelectorAll("*").length ?? -1`);
      if (count > 0) return count;
      last = count < 0 ? "no #root" : "#root empty";
    } catch (error) {
      last = error.message;
    }
    await delay(500);
  }
  throw new Error(`the renderer mounted nothing into #root after ${timeoutMs} ms (${last || "DevTools never answered"})`);
}

/** One expression evaluated in the page, through its DevTools socket (Node's own WebSocket). */
async function evaluate(url, expression) {
  const result = await devtools(url, "Runtime.evaluate", { expression, returnByValue: true });
  if (result?.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 300));
  return result?.result?.value;
}

/** The window's picture as Chromium draws it (Page.captureScreenshot), written as a PNG; its size in bytes. */
async function capture(url, file) {
  const result = await devtools(url, "Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, 15_000);
  const bytes = typeof result?.data === "string" ? Buffer.from(result.data, "base64") : Buffer.alloc(0);
  // A PNG's signature, or it is not a picture.
  if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("DevTools gave no PNG for the window");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  return bytes.length;
}

/** One DevTools command on the page's socket, its result (Node's own WebSocket). */
function devtools(url, method, params, timeoutMs = 5_000) {
  return new Promise((resolve, reject) => {
    if (!url) return reject(new Error("DevTools gave the page no socket"));
    const socket = new WebSocket(url);
    const done = (fn, value) => {
      clearTimeout(timer);
      socket.close();
      fn(value);
    };
    const timer = setTimeout(() => done(reject, new Error(`DevTools did not answer ${method} within ${timeoutMs / 1000} s`)), timeoutMs);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== 1) return;
      if (message.error) done(reject, new Error(JSON.stringify(message.error).slice(0, 300)));
      else done(resolve, message.result);
    };
    socket.onerror = () => done(reject, new Error("the DevTools socket failed"));
  });
}

/** The lines of the app's stderr that fail the smoke (STDERR_PROBLEMS), each cut to 400 characters. */
function stderrProblems(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => STDERR_PROBLEMS.some((pattern) => pattern.test(line)))
    .map((line) => line.slice(0, 400));
}

/** POSIX: SIGTERM, as a session's end asks. Windows: taskkill's close request, then its force. */
async function quit() {
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  if (!windows) {
    process.kill(child.pid, "SIGTERM");
    const result = await Promise.race([exited, delay(30_000, null, { ref: false })]);
    if (!result) throw new Error("the app still running 30 s after SIGTERM");
    return `SIGTERM -> the app exited ${result.code ?? result.signal}`;
  }
  try {
    execFileSync("taskkill", ["/PID", String(child.pid), "/T"], { stdio: "ignore" });
  } catch {
    // Refused (no window to close yet): forced below.
  }
  const result = await Promise.race([exited, delay(20_000, null, { ref: false })]);
  if (result) return `taskkill (close) -> the app exited ${result.code ?? result.signal}`;
  killTree(child.pid);
  const forced = await Promise.race([exited, delay(10_000, null, { ref: false })]);
  if (!forced) throw new Error("the app still running after taskkill /F");
  return "taskkill (close) was not enough within 20 s: ended with taskkill /F";
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function log(message) {
  console.log(`[electron-smoke] ${message}`);
}

function fail(message) {
  console.error(`FAIL electron smoke: ${message}`);
  process.exit(1);
}
