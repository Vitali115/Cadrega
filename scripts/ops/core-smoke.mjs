#!/usr/bin/env node
// Headless Core smoke, the same on Linux, Windows and macOS (docs/cross-platform.md): an isolated
// demo core from a built checkout (`pnpm build`), its page at `/` (200, the rendered HTML), the
// live events at `/events` (401 without the token, the SSE handshake with it), a `bootstrap`
// over /rpc, then SIGTERM: a clean exit and no process of its own left behind.
//
// Nothing of the person's is read or written: the core's data, home and temporary folders are one
// fresh folder, removed at the end. On POSIX the core runs shielded (packages/core/src/check-core.cjs:
// no process starts but its own lock keeper), as the Collaudo runs it; Windows has no shield yet
// (check-core reads process.getuid), so there it runs plain, still isolated.
//
//   node scripts/ops/core-smoke.mjs [--root <checkout>] [--no-shield] [--timeout-ms 90000]
import { spawn } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { check, isolatedEnvironment, killAll, killTree, leftovers, parseArgs, privateFolder, removeFolder, seconds, windows } from "./smoke-lib.mjs";

const options = parseArgs(process.argv.slice(2), fail);
const root = resolve(options.root ?? process.cwd());
const shielded = !windows && !options["no-shield"];
const timeoutMs = Number(options["timeout-ms"] ?? 90_000);
const started = Date.now();

const core = join(root, "dist/core/core.mjs");
for (const [file, hint] of [[core, "pnpm build:core"], [join(root, "dist/renderer/index.html"), "pnpm build"]]) {
  if (!existsSync(file)) fail(`${file} is missing: run \`${hint}\` first`);
}

const folders = privateFolder("cadrega-core-smoke-");
let child;
let output = "";
try {
  child = startCore();
  const ready = await waitReady();
  log(`core ready at ${ready.url} (${shielded ? "shielded" : "unshielded"}, ${seconds(started)})`);

  const index = await fetch(`${ready.url}/`, { signal: AbortSignal.timeout(15_000) });
  const html = await index.text();
  check(index.status === 200, `GET / answered ${index.status}: ${html.slice(0, 200)}`);
  check(/text\/html/.test(index.headers.get("content-type") ?? ""), `GET / is ${index.headers.get("content-type")}`);
  check(/<html/i.test(html) && html.includes('id="root"'), "GET / is not the renderer's page");
  log(`GET / -> 200 text/html, ${html.length} bytes, #root present`);

  const refused = await fetch(`${ready.url}/events`, { signal: AbortSignal.timeout(15_000) });
  await refused.body?.cancel();
  check(refused.status === 401, `GET /events without the token answered ${refused.status}`);
  log("GET /events without the token -> 401");

  const handshake = await readEvents(`${ready.url}/events?token=${encodeURIComponent(ready.token)}`);
  log(`GET /events -> 200 text/event-stream, ${handshake}`);

  const rpc = await fetch(`${ready.url}/rpc`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ready.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "bootstrap" }),
    signal: AbortSignal.timeout(30_000),
  });
  const answer = await rpc.json().catch(() => ({}));
  check(rpc.status === 200 && answer.result && !answer.error, `POST /rpc bootstrap answered ${rpc.status}: ${JSON.stringify(answer).slice(0, 200)}`);
  const providers = (answer.result.providers ?? []).map((p) => p.id ?? p.provider ?? p.name).filter(Boolean);
  log(`POST /rpc bootstrap -> 200 (providers: ${providers.join(", ") || "none listed"})`);

  const exit = await stopCore();
  log(windows ? `core stopped (Windows has no SIGTERM: TerminateProcess), ${exit}` : `SIGTERM -> core exited ${exit}`);

  const left = await leftovers(windows ? undefined : child.pid, [folders.base]);
  if (left.length) killAll(left);
  check(left.length === 0, `processes left behind:\n${left.join("\n")}`);
  log("no process left behind");
  log(`PASS core smoke in ${seconds(started)}`);
} catch (error) {
  console.error(`FAIL core smoke: ${error.message}`);
  if (output) console.error(`--- core output (last 4 KB) ---\n${output.slice(-4096)}`);
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    killTree(child.pid);
    await delay(500);
  }
  await removeFolder(folders.base);
}

function startCore() {
  const { data, home } = folders;
  const env = {
    ...isolatedEnvironment(folders),
    CADREGA_DATA_DIR: data,
    CADREGA_WORKSPACE: home,
    CADREGA_PORT: "0",
    CADREGA_DEMO: "1",
    CADREGA_LOGIN_SHELL: "0",
    CADREGA_IMPORT: "0",
    CADREGA_USAGE: "0",
    CADREGA_PULL_REQUESTS: "0",
    CADREGA_PROVIDER_VERSIONS: "0",
    CADREGA_DESKTOP_BROWSER: "0",
    ...(shielded ? { CADREGA_CHECK_CORE: "1", CADREGA_CHECK_DATA: dataProof(data) } : {}),
  };
  const args = [...(shielded ? ["--require", join(root, "dist/core/check-core.cjs")] : []), core];
  // Its own process group on POSIX: what it leaves behind is found by the group, and ended with it.
  const started = spawn(process.execPath, args, { cwd: home, env, stdio: ["ignore", "pipe", "pipe"], detached: !windows, windowsHide: true });
  started.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  started.stderr.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  return started;
}

/** check-core.cjs's proof that this launcher made the data folder (scripts/check-target.mjs). */
function dataProof(path) {
  const info = lstatSync(path, { bigint: true });
  return JSON.stringify({ path, dev: String(info.dev), ino: String(info.ino) });
}

/** The line a core with no parent to tell prints once it listens: `Cadrega 3: <url>/#<token>`. */
async function waitReady() {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const line = /Cadrega 3: (http:\/\/127\.0\.0\.1:\d+)\/#(\S+)/.exec(output);
    if (line) return { url: line[1], token: line[2] };
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`core ended before it was ready (${child.exitCode ?? child.signalCode})`);
    await delay(100);
  }
  throw new Error(`core not ready after ${timeoutMs} ms`);
}

/** The SSE stream's first words: its `: connected` comment, then its first event if one comes. */
async function readEvents(url) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 20_000);
  try {
    const response = await fetch(url, { headers: { Accept: "text/event-stream" }, signal: abort.signal });
    check(response.status === 200, `GET /events answered ${response.status}`);
    check(/text\/event-stream/.test(response.headers.get("content-type") ?? ""), `GET /events is ${response.headers.get("content-type")}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const firstEventBy = Date.now() + 5_000;
    while (!text.includes(": connected") || (!/^data: /m.test(text) && Date.now() < firstEventBy)) {
      const next = await Promise.race([reader.read(), delay(Math.max(0, firstEventBy - Date.now()), null, { ref: false })]);
      if (next === null || next.done) break;
      text += decoder.decode(next.value, { stream: true });
    }
    check(text.includes(": connected"), `GET /events said ${JSON.stringify(text.slice(0, 120))}`);
    const event = /^data: (.{0,60})/m.exec(text);
    return event ? `handshake ": connected", first event ${event[1].replace(/\s+/g, " ")}…` : 'handshake ": connected" (no event within 5 s)';
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

async function stopCore() {
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  child.kill("SIGTERM");
  const result = await Promise.race([exited, delay(30_000, null, { ref: false })]);
  if (!result) throw new Error("core still running 30 s after SIGTERM");
  if (!windows) check(result.code === 0, `core exited ${result.code ?? result.signal} after SIGTERM, not 0`);
  return result.code !== null ? `code ${result.code}` : `signal ${result.signal}`;
}

function log(message) {
  console.log(`[core-smoke] ${message}`);
}

function fail(message) {
  console.error(`FAIL core smoke: ${message}`);
  process.exit(1);
}
