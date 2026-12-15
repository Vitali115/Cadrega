import { t } from "@cadrega/i18n";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

/**
 * The thin desktop on Windows and Linux (Wave Win/Linux): Electron alone, its own window, the core
 * forked beside it, with no native shell to admit it. macOS keeps its shell's admission exactly as
 * it is (main.ts, check-shield.ts): there a repository desktop without an admitted shell still
 * refuses to start, and nothing here applies. Everything in this file is a decision or a reading,
 * never an act on the machine: powers.ts and main.ts act on what it decides.
 */

/** Whether this desktop runs standalone: not macOS, and no native shell named (CADREGA_SHELL_SOCKET). */
export function standaloneDesktop(platform: NodeJS.Platform, shellSocket: string | undefined): boolean {
  return platform !== "darwin" && !shellSocket;
}

/**
 * Why a native shell's socket is refused on this platform, or nothing: the shell and its admission
 * (check-shield.node, verifyShellPeer) are macOS's alone, so elsewhere a CADREGA_SHELL_SOCKET is a
 * mistake of whoever started this process, said and refused before anything native is loaded.
 */
export function shellRefusedHere(platform: NodeJS.Platform, shellSocket: string | undefined): string | undefined {
  if (platform === "darwin" || !shellSocket) return undefined;
  return `the native shell runs only on macOS: CADREGA_SHELL_SOCKET is not admitted on ${platform}`;
}

/** A paired Computer's key (its pin, packages/connect): 43 base64url characters. */
export const COMPUTER_KEY = /^[A-Za-z0-9_-]{43}$/;
/** The switch a standalone window on another Computer is started with (`--computer=<key>`, or `--computer <key>`). */
export const COMPUTER_SWITCH = "--computer";

/**
 * The Computer this standalone process is a window on, from its command line: `--computer=<key>`
 * (what openComputerWindow passes: one token, which Chromium never takes for a switch of its own
 * even when the key starts with «-») or `--computer <key>`. `null`: the switch is there but names no
 * key; `undefined`: no switch, this is the app's own window.
 */
export function computerKeyOf(argv: readonly string[]): string | null | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith(COMPUTER_SWITCH + "=")) {
      const key = arg.slice(COMPUTER_SWITCH.length + 1);
      return COMPUTER_KEY.test(key) ? key : null;
    }
    if (arg === COMPUTER_SWITCH) {
      const key = argv[i + 1] ?? "";
      return COMPUTER_KEY.test(key) ? key : null;
    }
  }
  return undefined;
}

/** A Computer's pairing file and window folder in the app's data folder (packages/connect/src/app-files.ts). */
export function computerPlaces(data: string, key: string) {
  return { pairing: join(data, "connect", "computers", `${key}.json`), folder: join(data, "computers", key) };
}

/**
 * How the app's own window opens a standalone window on a paired Computer: this same Electron again
 * (`execPath`; from a repository, given the app's folder first), with `--computer=<key>`, the window's
 * folder as its data folder and its pairing named, as macOS's shell names them to its helper
 * (CADREGA_DATA_DIR, CADREGA_COMPUTER). Electron's single-instance lock is per data folder: a
 * second «Apri» on the same Computer brings its window forward and ends.
 */
export function standaloneComputerLaunch(options: { execPath: string; appPath?: string; data: string; key: string }) {
  if (!COMPUTER_KEY.test(options.key)) throw new Error(t("core.computer.notPaired"));
  const { pairing, folder } = computerPlaces(options.data, options.key);
  return {
    command: options.execPath,
    args: [...(options.appPath ? [options.appPath] : []), `${COMPUTER_SWITCH}=${options.key}`],
    env: { CADREGA_DATA_DIR: folder, CADREGA_COMPUTER: pairing },
  };
}

/**
 * The window's folder and pairing a standalone window on a Computer was given, checked against its
 * key: the folder `<data>/computers/<key>` and the pairing `<data>/connect/computers/<key>.json` of
 * the same data folder. Anything else is refused before the folder is held or touched.
 */
export function standaloneComputerFolders(key: string, folder: string, pairing: string | undefined) {
  const data = join(folder, "..", "..");
  const expected = computerPlaces(data, key);
  if (join(folder) !== expected.folder || !pairing || join(pairing) !== expected.pairing)
    throw new Error(`this window on a Computer was not given its own folder and pairing (<data>/computers/${key}, <data>/connect/computers/${key}.json)`);
  return { data, ...expected };
}

/**
 * The Connect client's arguments for a standalone window (packages/connect/src/main.ts `client`): its
 * life is this window's stdin. `port`: the loopback port its door had before, asked first (another
 * when taken), so its page keeps its origin across a restart (the one window's views, unified-window.ts).
 */
export function connectClientArguments(pairing: string, port?: number) {
  const again = port !== undefined && Number.isInteger(port) && port > 1023 && port < 65536 ? ["--port", String(port)] : [];
  return ["client", COMPUTER_SWITCH, pairing, "--until-stdin-ends", ...again];
}

/** The port of a client's door (`http://127.0.0.1:<port>`), to give it again at its next start. */
export function clientPortOf(url: string): number | undefined {
  const port = Number(/^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(url)?.[1]);
  return Number.isInteger(port) && port > 1023 && port < 65536 ? port : undefined;
}

/**
 * The client ended before it said it was ready: its exit code (null for a signal) kept with the
 * words, so whoever started it applies the native shell's rule (2 not reached, 3 its core changed,
 * 4 its key, 5 its wire: apps/shell/src/computer_helpers.rs).
 */
export class ClientEnded extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly signal: NodeJS.Signals | null,
  ) {
    super(message);
  }
}

/** What the Connect client says once its door is up (packages/connect/src/client.ts `ready`). */
export interface ClientReady {
  url: string;
  token: string;
  link: { path: string; token: string };
}

/** The client's ready line (CORE_READY_PREFIX, packages/contracts/src/shell.ts), read in exactly its form, or nothing. */
export function clientReadyOf(line: string, prefix: string): ClientReady | undefined {
  if (!line.startsWith(prefix)) return undefined;
  try {
    const value = JSON.parse(line.slice(prefix.length)) as Partial<ClientReady> | null;
    const link = value?.link as Partial<ClientReady["link"]> | undefined;
    if (typeof value?.url !== "string" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(value.url)) return undefined;
    if (typeof value.token !== "string" || !value.token) return undefined;
    if (typeof link?.path !== "string" || !link.path || typeof link.token !== "string" || !link.token) return undefined;
    return { url: value.url, token: value.token, link: { path: link.path, token: link.token } };
  } catch {
    return undefined;
  }
}

/**
 * The client's ready, read from its stdout: the first ready line, or a refusal when it ends (or
 * fails to start) before saying one, or says nothing within `timeout` ms. What else it prints there
 * is not this window's (its words go to stderr).
 */
export function readClientReady(
  child: { stdout: Readable | null; once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown; once(event: "error", listener: (error: Error) => void): unknown },
  prefix: string,
  timeout = 60_000,
): Promise<ClientReady> {
  return new Promise<ClientReady>((resolve, reject) => {
    if (!child.stdout) return reject(new Error("the Connect client has no stdout"));
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let settled = false;
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      outcome();
    };
    const timer = setTimeout(() => settle(() => reject(new Error("the Connect client did not say it was ready"))), timeout);
    (timer as { unref?: () => void }).unref?.();
    lines.on("line", (line) => {
      const ready = clientReadyOf(line, prefix);
      if (ready) settle(() => resolve(ready));
    });
    child.once("exit", (code, signal) => settle(() => reject(new ClientEnded(`the Connect client ended before it was ready (${signal ?? code})`, code, signal))));
    child.once("error", (error) => settle(() => reject(new Error(`the Connect client did not start (${(error as NodeJS.ErrnoException).code ?? error.message})`))));
  });
}
