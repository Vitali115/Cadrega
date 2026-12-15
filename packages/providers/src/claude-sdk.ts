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

/** Loads the SDK the first time it is called (once per process) and never rejects. */
export function loadClaudeSdk(): Promise<ClaudeSdkState> {
  return (loading ??= importClaudeSdk().then((state) => (loaded = state)));
}

/** Whether Claude's SDK loads in this process (loading it, the first time). */
export async function claudeSdkAvailable(): Promise<boolean> {
  return (await loadClaudeSdk()).available;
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
