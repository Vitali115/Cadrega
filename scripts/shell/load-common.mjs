// What the heavy scene's scripts share (docs/shell.md, "A heavy scene to try by hand"):
// where scenes live, the environment every core and shell of a scene starts with, and the
// core's RPC.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const ROOT = resolve(new URL("../..", import.meta.url).pathname);
/** Every scene, and nothing else, lives here: its data, its projects, its logs. */
export const SCENES = "/tmp/cadrega-carico";
/** The heavy pages' server (heavy-pages.mjs), on a port the scenes' tabs name. */
export const PAGES_PORT = 47831;

export const args = process.argv.slice(2);
export const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
export const has = (name) => args.includes(name);
export const log = (...a) => console.log(`[${new Date().toTimeString().slice(0, 8)}]`, ...a);

/** A scene's folder, refusing any name that would leave SCENES. */
export function sceneDir(name) {
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(name)) throw new Error(`not a scene name: ${name}`);
  return join(SCENES, name);
}

/** Inside SCENES: what a scene may write to, and the only chats a run may go to. */
export const inScenes = (path) => resolve(path).startsWith(SCENES + "/");

export const electron = () => createRequire(join(ROOT, "package.json"))("electron");

/**
 * The environment of a scene's core and shell: the person's own basics (the PATH their
 * tools are on), and every folder the core would write to inside the scene. Nothing of the
 * session that started it goes through: no Claude or Cadrega variables (a Claude Code
 * session's CLAUDE_CONFIG_DIR would choose another account, its process owner would make
 * the app it runs in count these processes as its own), no API key. Claude's default
 * account is then the person's own sign-in (~/.claude), as the app's default account is,
 * or the folder `extra.CLAUDE_CONFIG_DIR` names; Codex's is ~/.codex.
 */
export function sceneEnv(dir, extra = {}) {
  const keep = ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "CODEX_HOME", "DEVELOPER_DIR"];
  const env = {};
  for (const key of keep) if (process.env[key]) env[key] = process.env[key];
  // Not the folders of a package script that started this (`pnpm …` puts its own first).
  env.PATH = (process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin")
    .split(":")
    .filter((p) => p && !/node_modules\/\.bin|node-gyp-bin/.test(p))
    .join(":");
  env.LANG ??= "it_IT.UTF-8";
  return {
    ...env,
    CADREGA_DATA_DIR: join(dir, "data"),
    CADREGA_BOTS_DIR: join(dir, "bots"),
    CADREGA_CHATS_DIR: join(dir, "chats"),
    CADREGA_WORKSPACE: join(dir, "projects"),
    CADREGA_DOWNLOADS_DIR: join(dir, "downloads"),
    // The account registries the core keeps per data folder (under ~/.cadrega otherwise):
    // empty here, so the default accounts are the only ones.
    CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "accounts", "claude"),
    CADREGA_ACCOUNTS_DIR: join(dir, "accounts", "codex"),
    CADREGA_ANTIGRAVITY_DIR: join(dir, "accounts", "antigravity"),
    // Not part of what is tried: the usage scanner reads every transcript of ~/.claude, the
    // pull requests ask gh.
    CADREGA_USAGE: "0",
    CADREGA_PULL_REQUESTS: "0",
    ...extra,
  };
}

/**
 * The Claude sign-in a scene's core will run on, as `claude auth status` reports it with the
 * scene's environment: the command line tool the core itself uses (the SDK's own binary).
 * The core's default account follows CLAUDE_CONFIG_DIR as the CLI does: without it,
 * ~/.claude; with it, that folder, such as one of the app's own profiles.
 */
export function claudeSignIn(env) {
  const sdk = createRequire(createRequire(join(ROOT, "packages/providers/package.json")).resolve("@anthropic-ai/claude-agent-sdk"));
  const binary = join(sdk.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`), "..", "claude");
  try {
    return JSON.parse(execFileSync(binary, ["auth", "status", "--json"], { env, cwd: env.HOME, encoding: "utf8", timeout: 20_000 }));
  } catch (error) {
    // Signed out, it answers with a status of 1 and the same JSON.
    return JSON.parse(error.stdout || "{}");
  }
}

/** The core's RPC: a command in, its result out, its error thrown. */
export async function rpc(core, command, timeout = 60_000) {
  const res = await fetch(`${core.url}/rpc`, {
    method: "POST",
    headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(timeout),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(`${command.method}: ${body.error ?? res.status}`);
  return body.result;
}

/** The core a shell names in its CADREGA_SHELL_CORE_FILE, once it answers. */
export async function coreFromFile(path, timeout = 120_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (existsSync(path)) {
      const [url, token] = readFileSync(path, "utf8").trim().split("\n");
      const core = { url, token };
      if (await rpc(core, { method: "bootstrap" }, 5000).catch(() => null)) return core;
    }
    await sleep(500);
  }
  throw new Error(`no core answered from ${path} in ${timeout / 1000} s`);
}

/** Whether something listens on a local port. */
export async function listening(port) {
  return fetch(`http://127.0.0.1:${port}/p/0`, { signal: AbortSignal.timeout(1500) }).then(
    () => true,
    () => false,
  );
}
