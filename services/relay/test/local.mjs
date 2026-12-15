// The relay's Worker under Cloudflare's own local runtime (workerd, through `wrangler dev`), for
// the tests and the checks on this Mac (docs/connect.md, «Il relay»). Nothing is deployed and
// nothing reaches Cloudflare: local mode, no account, metrics off, wrangler's home and logs in a
// temporary folder, every port on 127.0.0.1. Never `--tunnel`.
//
// What runs is a built module (deploy/worker.js, or one built now from the sources), from a
// folder of its own: wrangler dev reloads a Worker whose files change, so nothing edited in the
// repository can reset it in the middle of a check, and what is proved is what is uploaded.
//
// One thing differs from Cloudflare, here only: workerd has no jurisdictions («Jurisdiction
// restrictions are not implemented in workerd»), and the Worker makes no object without one. So
// the bench's entry (BENCH) runs the module unchanged with a namespace whose jurisdiction() is the
// namespace itself. Deployed, it is "eu" (wrangler.json, deploy/metadata.json), and /v1/health
// says so from an object made there (DEPLOY.md).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildModule, QUIET } from "../build.mjs";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");

// Relay is its own pnpm project. A partial install must fail the checks just like a broken build.
export const relayDependenciesInstalled = existsSync(join(here, "node_modules"));

/** The bench's entry: worker.js as it is, given a namespace that cannot restrict (workerd's). */
const BENCH = `// Test bench only (services/relay/test/local.mjs): workerd has no jurisdictions.
import worker, { Place, PushGateway } from "./worker.js";
export { Place, PushGateway };
export default {
  fetch(request, env, ctx) {
    const places = env.PLACES;
    return worker.fetch(request, { ...env, PLACES: { jurisdiction: () => places } }, ctx);
  },
};
`;

export async function freePort() {
  const server = createServer();
  const port = await new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));
  await new Promise((done) => server.close(done));
  return port;
}

/**
 * Starts the Worker on 127.0.0.1:`port` with its Durable Objects kept in `persistTo` (a restart
 * with the same folder finds them). `home` is wrangler's own folder (its config and logs).
 */
export async function startLocalWorker({ persistTo, home, port, log, module, supervise }) {
  port ??= await freePort();
  const inspector = await freePort();
  mkdirSync(home, { recursive: true });
  // Its own folder: the module, and wrangler.json as it is but for the module and the jurisdiction.
  const folder = join(home, "worker");
  mkdirSync(folder, { recursive: true });
  const code = module ?? (existsSync(join(folder, "worker.js")) ? readFileSync(join(folder, "worker.js"), "utf8") : buildModule());
  writeFileSync(join(folder, "worker.js"), code);
  writeFileSync(join(folder, "bench.js"), BENCH);
  const config = JSON.parse(readFileSync(join(here, "wrangler.json"), "utf8"));
  writeFileSync(
    join(folder, "wrangler.json"),
    JSON.stringify({ ...config, main: "bench.js", no_bundle: true, find_additional_modules: true, rules: [{ type: "ESModule", globs: ["worker.js"] }] }, null, 2),
  );
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: home, ...QUIET, WRANGLER_LOG_PATH: join(home, "logs"), CI: "1", NO_COLOR: "1" };
  for (const key of Object.keys(env)) if (/^(CLOUDFLARE_|CF_)/.test(key)) delete env[key];
  const out = log ? openSync(log, "a") : "ignore";
  const args = ["dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-ip", "127.0.0.1", "--inspector-port", String(inspector), "--persist-to", persistTo, "--show-interactive-dev-session=false", "--live-reload=false"];
  const options = { cwd: folder, env, stdio: ["ignore", out, out] };
  const managed = supervise?.(args, options);
  const child = managed?.child ?? spawn(join(here, "node_modules/.bin/wrangler"), args, { ...options, detached: true });
  const exited = new Promise((done) => child.once("exit", (code, signal) => done({ code, signal })));
  const stop = (signal) => {
    if (managed) return managed.signal(signal);
    try {
      process.kill(-child.pid, signal);
    } catch {}
  };
  for (const until = Date.now() + 60_000; ; ) {
    const up = await fetch(`http://127.0.0.1:${port}/v1/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false);
    if (up) break;
    if (child.exitCode !== null || Date.now() > until) {
      stop("SIGKILL");
      throw new Error(`The local Worker did not start (see ${log ?? "its output"})`);
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  return {
    url: `ws://127.0.0.1:${port}`,
    port,
    pid: child.pid,
    /** Stops it as a crash would: every process of it at once. */
    kill: async () => {
      stop("SIGKILL");
      await exited;
    },
    close: async () => {
      stop("SIGTERM");
      await Promise.race([exited, new Promise((done) => setTimeout(done, 5000))]);
      stop("SIGKILL");
    },
  };
}

/**
 * What the Worker's Durable Objects keep, read from the local runtime's own files (one SQLite
 * database per object): every table, the stored fields with their values, and the alarm.
 */
export function keptBy(persistTo) {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
  const root = join(persistTo, "v3", "do");
  const files = existsSync(root) ? readdirSync(root, { recursive: true }).filter((f) => String(f).endsWith(".sqlite")) : [];
  // The runtime writes these files while they are read (a place forgotten, an alarm set): a read
  // that meets a write in progress («disk I/O error», busy) is tried again, and a file removed
  // meanwhile is an object that keeps nothing.
  const read = (file) => {
    for (let attempt = 0; ; attempt++)
      try {
        return readOne(file);
      } catch (error) {
        if (!existsSync(join(root, String(file)))) return undefined;
        if (attempt >= 40 || !/disk I\/O|locked|busy|unable to open|malformed/i.test(String(error?.message))) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
  };
  return files.map(read).filter(Boolean);
  function readOne(file) {
    const db = new DatabaseSync(join(root, String(file)), { readOnly: true });
    try {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((t) => t.name);
      const kv = {};
      if (tables.includes("_cf_KV"))
        for (const row of db.prepare("SELECT key, value FROM _cf_KV").all()) kv[row.key] = Buffer.from(row.value).toString("latin1").replace(/[^\x20-\x7e]/g, "");
      let alarm = null;
      if (tables.includes("_cf_METADATA")) {
        // The alarm, in nanoseconds since 1970.
        const statement = db.prepare("SELECT value FROM _cf_METADATA WHERE key = 1");
        statement.setReadBigInts(true);
        const row = statement.get();
        alarm = row?.value ? Number(BigInt(row.value) / 1_000_000n) : null;
      }
      return { file: String(file), kv, alarm, tables };
    } finally {
      db.close();
    }
  }
}
