#!/usr/bin/env node
// The agents' history command (crates/history-cli) as built for this platform, against a stand-in
// core: without its address it refuses in words; with one it posts the command line as typed
// (`{"argv":[…]}`, the token as a bearer) and prints the core's text answer (docs/cross-platform.md).
//
//   node scripts/ops/history-smoke.mjs [path/to/cadrega-history[.exe]]
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const binary = resolve(process.argv[2] ?? `target/release/cadrega-history${process.platform === "win32" ? ".exe" : ""}`);
if (!existsSync(binary)) fail(`${binary} is missing: cargo build --release --locked -p cadrega-history`);

// Its own environment without the address: a session's variables must not leak into the check.
const { CADREGA_HISTORY_URL: _url, CADREGA_HISTORY_TOKEN: _token, ...env } = process.env;

const refused = await run(binary, ["stats"], { env }).then(() => null, (error) => error);
if (!refused || refused.code !== 1 || !/provider session/.test(refused.stderr)) fail(`without an address it answered ${refused?.code ?? 0}: ${refused?.stderr ?? ""}`);
log(`no address -> exit 1, "${refused.stderr.trim()}"`);

let asked;
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    asked = { method: req.method, auth: req.headers.authorization, body };
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("3 chat · 12 turni\n");
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const url = `http://127.0.0.1:${server.address().port}`;
  const { stdout } = await run(binary, ["search", "menù «tagliato»"], { env: { ...env, CADREGA_HISTORY_URL: url, CADREGA_HISTORY_TOKEN: "smoke-token" }, timeout: 40_000 });
  if (asked?.method !== "POST" || asked.auth !== "Bearer smoke-token") fail(`the core was asked ${JSON.stringify(asked)}`);
  if (JSON.parse(asked.body).argv?.join("|") !== "search|menù «tagliato»") fail(`argv arrived as ${asked.body}`);
  if (stdout !== "3 chat · 12 turni\n") fail(`it printed ${JSON.stringify(stdout)}`);
  log(`round trip -> POST ${asked.body}, printed ${JSON.stringify(stdout)}`);
  log(`PASS history smoke (${binary})`);
} finally {
  server.close();
}

function log(message) {
  console.log(`[history-smoke] ${message}`);
}

function fail(message) {
  console.error(`FAIL history smoke: ${message}`);
  process.exit(1);
}
