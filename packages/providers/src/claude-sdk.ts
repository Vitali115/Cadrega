/**
 * The one place Cadrega loads `@anthropic-ai/claude-agent-sdk`.
 *
 * The SDK is an optional dependency under its own (proprietary) license: an install from
 * sources gets it, the Core tarball never carries it (scripts/package-core.mjs). No module
 * imports it statically: this one loads it once, with a dynamic import guarded here, so a Core
 * without it starts, serves every other provider and reports Claude as unavailable.
 *
 * It is loaded at its first use, never at boot: a top-level await here held the whole Core graph
 * until the SDK was read (24–48 ms of cold start), also in demo mode or with Claude never used.
 * `claudeSdk()` and `claudeSdkAvailable()` wait for that one load; `loadedClaudeSdk()` is for the
 * code that cannot wait (ClaudeSession's constructor) once something awaited it. Tests that
 * `vi.mock("@anthropic-ai/claude-agent-sdk")` reach this import as before.
 */
import { createRequire } from "node:module";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, posix, relative, resolve, isAbsolute, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { compareVersions } from "@cadrega/contracts";
import { personEnvironment } from "../../shared/src/person-environment";
import { pathFolders } from "./program-path";
import type * as ClaudeAgentSdkModule from "@anthropic-ai/claude-agent-sdk";

export type ClaudeAgentSdk = typeof ClaudeAgentSdkModule;

export const CLAUDE_SDK_PACKAGE = "@anthropic-ai/claude-agent-sdk";

/** Claude is unavailable because its optional SDK is not installed beside this Core. */
export class ClaudeSdkUnavailableError extends Error {
  readonly code = "CLAUDE_SDK_UNAVAILABLE";
  constructor(cause?: unknown) {
    super(
      `Claude non è disponibile: il pacchetto opzionale ${CLAUDE_SDK_PACKAGE} non è installato.`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "ClaudeSdkUnavailableError";
  }
}

/**
 * A module that could not be resolved, by Node's ESM loader or by `require`, also when a
 * loader (a bundler, a test runner) wraps that error as the `cause` of its own.
 */
export function isModuleNotFound(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code;
    if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export type ClaudeSdkState =
  | { available: true; sdk: ClaudeAgentSdk }
  | { available: false; error: Error };

/**
 * Loads the SDK and never throws: a missing package becomes `ClaudeSdkUnavailableError`;
 * any other failure is kept as it is, to be thrown where Claude is used rather than at boot.
 */
export async function importClaudeSdk(
  load: () => Promise<unknown> = () => import("@anthropic-ai/claude-agent-sdk"),
): Promise<ClaudeSdkState> {
  try {
    return { available: true, sdk: (await load()) as ClaudeAgentSdk };
  } catch (error) {
    return {
      available: false,
      error: isModuleNotFound(error)
        ? new ClaudeSdkUnavailableError(error)
        : error instanceof Error
          ? error
          : new Error(String(error)),
    };
  }
}

let loading: Promise<ClaudeSdkState> | undefined;
let loaded: ClaudeSdkState | undefined;

let installDir: string | null = null;
let generation = 0;

export function resetClaudeSdkLoader() {
  generation++;
  loading = undefined;
  loaded = undefined;
}

export function setClaudeSdkInstallDir(dir: string | null) {
  installDir = dir === null ? null : resolve(dir);
  resetClaudeSdkLoader();
}

export function getClaudeSdkInstallDir() {
  return installDir;
}

function sdkAt(dir: string) {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (pkg.name !== CLAUDE_SDK_PACKAGE || typeof pkg.version !== "string") return null;
    const root = pkg.exports?.["."] ?? pkg.exports;
    const target = typeof root === "string" ? root : root?.import ?? root?.default ?? pkg.main;
    const entry = resolve(dir, target);
    const path = relative(dir, entry);
    if (!path || path.startsWith("..") || isAbsolute(path) || !statSync(entry).isFile()) return null;
    return { dir, entry, version: pkg.version as string };
  } catch {
    return null;
  }
}

export function detectBundledClaudeSdk() {
  try {
    const entry = createRequire(import.meta.url).resolve(CLAUDE_SDK_PACKAGE);
    return sdkAt(dirname(entry));
  } catch {
    return null;
  }
}

/**
 * Candidate global npm `node_modules` directories derived strictly from `env` (no subprocess,
 * no shell, and no ambient host folders outside what `env` names).
 */
export function globalNpmNodeModules(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const dirs: string[] = [];
  const pathImpl = platform === "win32" ? win32 : posix;
  const envVal = (name: string) =>
    platform === "win32"
      ? Object.entries(env).findLast(([k]) => k.toUpperCase() === name.toUpperCase())?.[1]?.trim()
      : env[name]?.trim();
  const add = (dir: string | undefined) => {
    if (dir && pathImpl.isAbsolute(dir)) dirs.push(pathImpl.normalize(dir));
  };
  const prefix = envVal("NPM_CONFIG_PREFIX");
  if (prefix && pathImpl.isAbsolute(prefix)) {
    add(platform === "win32" ? win32.join(prefix, "node_modules") : posix.join(prefix, "lib", "node_modules"));
  }
  if (platform === "win32") {
    const appData = envVal("APPDATA");
    if (appData && win32.isAbsolute(appData)) add(win32.join(appData, "npm", "node_modules"));
    const profile = envVal("USERPROFILE");
    if (profile && win32.isAbsolute(profile)) add(win32.join(profile, "AppData", "Roaming", "npm", "node_modules"));
    for (const folder of pathFolders(env, "win32")) {
      if (folder && win32.isAbsolute(folder)) add(win32.join(folder, "node_modules"));
    }
  } else {
    const home = envVal("HOME");
    if (home && posix.isAbsolute(home)) add(posix.join(home, ".npm-global", "lib", "node_modules"));
    for (const folder of pathFolders(env, platform)) {
      if (!folder || !posix.isAbsolute(folder)) continue;
      if (posix.basename(folder) === "bin") add(posix.join(posix.dirname(folder), "lib", "node_modules"));
    }
  }
  const seen = new Set<string>();
  return dirs.filter((d) => {
    const key = platform === "win32" ? d.toLowerCase() : d;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function detectGlobalClaudeSdk(env: NodeJS.ProcessEnv = personEnvironment()) {
  let best: ReturnType<typeof sdkAt> = null;
  for (const root of globalNpmNodeModules(env)) {
    const found = sdkAt(join(root, CLAUDE_SDK_PACKAGE));
    if (found && (!best || compareVersions(found.version, best.version) > 0)) best = found;
  }
  return best;
}

export function detectUserClaudeSdk(env: NodeJS.ProcessEnv = personEnvironment()) {
  const managed = installDir ? sdkAt(join(installDir, "node_modules", CLAUDE_SDK_PACKAGE)) : null;
  const global = detectGlobalClaudeSdk(env);
  if (!managed) return global;
  if (!global) return managed;
  // Prefer whichever copy is strictly newer; break ties in favor of Cadrega's managed prefix.
  return compareVersions(global.version, managed.version) > 0 ? global : managed;
}

export function isClaudeSdkAvailable(env?: NodeJS.ProcessEnv) {
  return !!(detectBundledClaudeSdk() ?? detectUserClaudeSdk(env));
}

async function resolveSdk(env?: NodeJS.ProcessEnv): Promise<ClaudeSdkState> {
  const bundled = await importClaudeSdk();
  if (bundled.available) return bundled;
  const local = detectUserClaudeSdk(env);
  if (!local) return bundled;
  const url = pathToFileURL(local.entry);
  // Node also caches ESM by URL. An in-place npm upgrade needs a fresh entry.
  url.searchParams.set("cadrega", String(generation));
  return importClaudeSdk(() => import(/* @vite-ignore */ url.href));
}

/** Share concurrent loads. Keep failures for synchronous diagnostics only and retry on next use. */
export function loadClaudeSdk(env?: NodeJS.ProcessEnv): Promise<ClaudeSdkState> {
  if (loading) return loading;
  const pending = resolveSdk(env).then(state => {
    if (pending === loading) {
      loaded = state;
      if (!state.available) loading = undefined;
    }
    return state;
  });
  return loading = pending;
}

/** Whether Claude's SDK loads in this process (loading it, the first time). */
export async function claudeSdkAvailable(env?: NodeJS.ProcessEnv): Promise<boolean> {
  return (await loadClaudeSdk(env)).available;
}

/** The SDK, loaded at the first call; rejects with `ClaudeSdkUnavailableError` (or the load's own error). */
export async function claudeSdk(): Promise<ClaudeAgentSdk> {
  return sdkOf(await loadClaudeSdk());
}

/**
 * The SDK a `loadClaudeSdk()` / `claudeSdk()` already awaited, for code that cannot wait; throws
 * `ClaudeSdkUnavailableError` (or the load's own error) when it did not load, and a plain error
 * when nothing loaded it yet (a caller that skipped the await: a bug, never a missing SDK).
 */
export function loadedClaudeSdk(): ClaudeAgentSdk {
  if (!loaded) throw new Error("Claude's SDK is not loaded yet: await claudeSdk() before using it synchronously.");
  return sdkOf(loaded);
}

function sdkOf(state: ClaudeSdkState): ClaudeAgentSdk {
  if (state.available) return state.sdk;
  throw state.error;
}
