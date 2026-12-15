// Helpers of the real-CLI session checks (smoke-sessions-real.mjs): a throwaway folder,
// a core of its own on it, the frames the providers' CLIs send, and the waits. A shell
// inside Cadrega carries the running app's own variables (CADREGA_*): a core started with
// them would take the app's socket and data for its own, so they are dropped here, and the
// account folders go in the throwaway folder too, never under ~/.cadrega.
import { execFileSync, fork } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";

export { delay };

/** A gate a sub-agent runs: it says it is ready, then waits for the harness to let it go. */
const GATE = `import sys, time
from pathlib import Path
name = sys.argv[1]
here = Path(__file__).parent
(here / f"{name}.ready").write_text("ready")
start = time.monotonic()
while not (here / f"{name}.release").exists():
    if time.monotonic() - start > 600:
        raise TimeoutError("test gate expired")
    time.sleep(0.2)
print(f"{name.upper()}_DONE")
`;

/** A throwaway folder with a git workspace, the gate, and the core's environment. */
export async function workspace(label) {
  const dir = await mkdtemp(join(tmpdir(), `cadrega-sessions-${label}-`));
  const data = join(dir, "data"),
    cwd = join(dir, "workspace");
  await mkdir(data, { recursive: true });
  await mkdir(cwd);
  await writeFile(join(cwd, "README.md"), "prova\n");
  await writeFile(join(cwd, "gate.py"), GATE);
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=smoke", "-c", "user.email=smoke@example.invalid", "commit", "-q", "-m", "start");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_"))),
    CADREGA_DATA_DIR: data,
    CADREGA_WORKSPACE: cwd,
    CADREGA_BOTS_DIR: join(dir, "bots"),
    CADREGA_CHATS_DIR: join(dir, "chats"),
    CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
    CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
    CADREGA_DEMO: "0",
    CADREGA_PORT: "0",
    CADREGA_USAGE: "0",
    CADREGA_PULL_REQUESTS: "0",
    CADREGA_DESKTOP_BROWSER: "0",
  };
  return {
    dir,
    cwd,
    env,
    ready: (name) => existsSync(join(cwd, `${name}.ready`)),
    release: (name) => writeFile(join(cwd, `${name}.release`), "go"),
    remove: () => rm(dir, { recursive: true, force: true }).catch(() => {}),
  };
}

/**
 * The core from the same sources as dist/core/core.mjs, with the frames each provider's
 * CLI sends (and, for Codex, what the core sends it) written to $SMOKE_TRACE_FILE. Only
 * this bundle has trace I/O, as in check-agents-live.mjs; it is removed by `dispose`.
 */
export async function tracedCore() {
  const outfile = resolve(`dist/core/smoke-sessions-${process.pid}.mjs`);
  await build({
    entryPoints: ["packages/core/src/server.ts"],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    packages: "external",
    logLevel: "error",
    plugins: [
      {
        name: "native-trace",
        setup(b) {
          b.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, (args) =>
            args.namespace === "trace" ? { path: args.path, external: true } : { path: args.path, namespace: "trace" },
          );
          b.onLoad({ filter: /.*/, namespace: "trace" }, () => ({
            loader: "js",
            contents: `
export * from "@anthropic-ai/claude-agent-sdk";
import { query as nativeQuery } from "@anthropic-ai/claude-agent-sdk";
import { appendFileSync } from "node:fs";
export function query(options) {
  const q = nativeQuery(options), iterator = q[Symbol.asyncIterator]();
  q[Symbol.asyncIterator] = () => ({ next: async () => {
    const result = await iterator.next();
    if (!result.done && process.env.SMOKE_TRACE_FILE) appendFileSync(process.env.SMOKE_TRACE_FILE, JSON.stringify({ at: Date.now(), provider: "claude", direction: "in", frame: result.value }) + "\\n");
    return result;
  }});
  return q;
}`,
          }));
          b.onLoad({ filter: /providers\/src\/json-rpc\.ts$/ }, async (args) => {
            const source = await readFile(args.path, "utf8");
            const inbound = "const m: RpcMessage = rpcMessageSchema.parse(JSON.parse(line));";
            const outbound = "try { accepted = this.child.stdin.write(frame); }";
            if (!source.includes(inbound) || !source.includes(outbound)) throw new Error("json-rpc.ts changed: the trace cannot be put in");
            return {
              loader: "ts",
              contents:
                `import { appendFileSync as __trace } from "node:fs";\n` +
                source
                  .replace(inbound, `${inbound} if (process.env.SMOKE_TRACE_FILE) __trace(process.env.SMOKE_TRACE_FILE, JSON.stringify({ at: Date.now(), provider: "codex", direction: "in", frame: m }) + "\\n");`)
                  .replace(outbound, `if (process.env.SMOKE_TRACE_FILE) __trace(process.env.SMOKE_TRACE_FILE, JSON.stringify({ at: Date.now(), provider: "codex", direction: "out", frame: JSON.parse(frame) }) + "\\n"); ${outbound}`),
            };
          });
        },
      },
    ],
  });
  return { path: outfile, dispose: () => rm(outfile, { force: true }).catch(() => {}) };
}

/** Every process under `pid`, deepest last: the CLIs a core started, and what they ran. */
export function descendants(pid) {
  let direct = [];
  try {
    direct = execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number);
  } catch {
    /* none */
  }
  return direct.flatMap((child) => [child, ...descendants(child)]);
}

/** A core on the throwaway data, and its RPC. */
export async function startCore(corePath, env) {
  const child = fork(corePath, [], { stdio: ["ignore", "ignore", "pipe", "ipc"], env });
  let diagnostic = "";
  child.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-8000)));
  const ready = await new Promise((done, reject) => {
    child.once("message", done);
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`Core stopped ${code}: ${diagnostic}`)));
  });
  const rpc = async (command) => {
    const response = await fetch(ready.url + "/rpc", {
      method: "POST",
      headers: { Authorization: `Bearer ${ready.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(command),
    });
    const body = await response.json();
    if (body.error) throw new Error(body.error);
    return body.result;
  };
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  return {
    child,
    rpc,
    diagnostic: () => diagnostic,
    /** Dies as in a crash: the CLIs it started go with it, as with the app's tree. */
    async kill() {
      const under = descendants(child.pid);
      child.kill("SIGKILL");
      for (const pid of under)
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* already gone */
        }
      if (!exited()) await new Promise((r) => child.once("exit", r));
      return under.length;
    },
    /** Stops as the app does, then makes sure nothing it started outlives it. */
    async stop() {
      if (exited()) return;
      const under = descendants(child.pid);
      const stopped = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await Promise.race([stopped, delay(8000)]);
      if (!exited()) child.kill("SIGKILL");
      for (const pid of [...under, ...descendants(child.pid)])
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* gone with the core */
        }
    },
  };
}

export const rows = async (rpc, id) => (await rpc({ method: "timeline.page", conversationId: id, limit: 100 })).items;
export const conversation = async (rpc, id) => (await rpc({ method: "bootstrap" })).conversations.find((c) => c.id === id);
export const conversations = async (rpc) => (await rpc({ method: "bootstrap" })).conversations;
export const turns = (rpc, id) => rpc({ method: "turns.list", conversationId: id });
export const executions = (rpc, id) => rpc({ method: "executions.list", conversationId: id });

/** Waits for `read` to give something, every second. */
export async function waitFor(read, what, seconds = 180) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await delay(1000);
  }
}
/** The chats named are at rest, with no turn open, for `quiet` seconds in a row. */
export async function rest(rpc, ids, what, seconds = 240, quiet = 5) {
  let still = 0;
  await waitFor(async () => {
    const all = await conversations(rpc);
    const busy = ids.some((id) => {
      const c = all.find((x) => x.id === id);
      return !!c?.runId || !!c?.orchestra?.live || !!c?.orchestra?.pending;
    });
    still = busy ? 0 : still + 1;
    return still >= quiet;
  }, what, seconds);
}
/** The text of the assistant rows of a turn. */
export const said = (items, turnId) =>
  items
    .filter((i) => i.turnId === turnId && i.kind === "assistant")
    .map((i) => i.text)
    .join(" ");
