/**
 * The one place in this repository that names a browser for a test, and its flags
 * (docs/shield-checks.md «Tests that need a headless browser»). A test that needs real Chromium (a
 * page under real React, real input) asks this module; nothing else may start a browser
 * (`headless-chromium.test.ts` finds any other start of one under apps/ and scripts/ and fails).
 *
 * What it guarantees, whatever the test:
 * - the binary is ONLY a headless shell: `CADREGA_TEST_CHROMIUM`, or Playwright's
 *   `chrome-headless-shell` from its cache, judged by its real path: never anything under
 *   /Applications or ~/Applications, never inside an `.app` bundle (the owner's Google Chrome, or a
 *   link to it, never passes), and only an executable named `chrome-headless-shell` beside the
 *   headless shell's own resources. With none, the test is skipped and says why (`headless.why`);
 * - always `--headless`; the mock Keychain (`--use-mock-keychain`: nothing of the login Keychain is
 *   read or made); no first-run or default-browser question; no background network, component
 *   update, sync, extensions, default apps or metrics upload; no Cast discovery (mDNS, which asks for
 *   «Rete locale») and no WebRTC UDP outside a proxy; every host name resolved to nothing
 *   (`--host-resolver-rules`): a page has nowhere to go;
 * - a fresh folder for each run (`--user-data-dir`), which is also its HOME, its CFFIXED_USER_HOME
 *   (NSHomeDirectory) and holds its TMPDIR: removed when the run ends. Its environment is those
 *   three and PATH, nothing of the caller's;
 * - only a `file://` page the test wrote, under the system's temporary folder; no network address
 *   in any argument;
 * - its own process group, killed at the run's hard time limit, in a `finally`, and when the worker
 *   exits (`process.on("exit")`). The driven form talks over `--remote-debugging-pipe` (descriptors 3
 *   and 4): no port listens anywhere, and the browser ends when the pipe closes, so a worker killed
 *   outright leaves no browser behind (its folder stays in the temporary folder). The dump form has
 *   no pipe: `--dump-dom` beside `--remote-debugging-pipe` prints nothing and ends with 1 (measured
 *   with Playwright's chrome-headless-shell 1243), so a worker killed outright during a dump leaves
 *   that browser until it has loaded its page and printed it, as it does by itself (no port, no window).
 *
 * Two forms only: `dumpDom` (the page's DOM once it has loaded, the browser ending by itself) and
 * `drivePage` (DevTools commands to the page, as the window's own input reaches its pages).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";

const SHELL = "chrome-headless-shell";
/** A resource only the headless shell carries beside its executable. */
const SHELL_RESOURCE = "headless_lib_data.pak";

/** What every run is given, in this order (`browserArguments`). */
export const ALWAYS: readonly string[] = Object.freeze([
  "--headless",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--use-mock-keychain",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--disable-extensions",
  "--disable-default-apps",
  "--metrics-recording-only",
  "--disable-features=MediaRouter,DialMediaRouteProvider,GlobalMediaControls",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--host-resolver-rules=MAP * ~NOTFOUND",
]);

export interface Headless {
  /** The headless shell's real path, when there is one this module accepts. */
  binary?: string;
  /** Why there is none: the test is skipped with these words. */
  why?: string;
}

const lower = (path: string) => path.toLowerCase();
const under = (path: string, folder: string) => lower(path) === lower(folder) || lower(path).startsWith(lower(folder) + sep);

// `judge`, `findHeadless` and `browserArguments` are constants bound to their functions, not function
// declarations: the shield's guard fingerprints the browser's start with the text of every name its first
// two arguments lead to (scripts/check-shell-guard.mjs `signature`), and it follows names bound to an
// expression, not declared functions. So the approved start covers the judgement and every switch: changing
// either changes the fingerprint (headless-chromium.test.ts).

/** A candidate judged by its real path: a headless shell, outside any app and any Applications folder. */
export const judge = (candidate: string, home = homedir()): Headless => {
  let real: string;
  try {
    real = realpathSync(candidate);
  } catch {
    return { why: `${candidate} does not exist` };
  }
  if (under(real, "/Applications") || under(real, "/System/Applications") || under(real, join(home, "Applications")))
    return { why: `${candidate} is under an Applications folder (${real}): only a headless shell, never an installed browser` };
  if (real.split(sep).some((part) => lower(part).endsWith(".app")))
    return { why: `${candidate} is inside an app bundle (${real}): only a headless shell, never an installed browser` };
  const info = statSync(real);
  if (!info.isFile() || !(info.mode & 0o111)) return { why: `${real} is not an executable file` };
  if (basename(real) !== SHELL || !existsSync(join(dirname(real), SHELL_RESOURCE)))
    return { why: `${real} is not a headless shell (${SHELL} beside its ${SHELL_RESOURCE})` };
  return { binary: real };
};

/** The headless shell a test may use, or why there is none (`CADREGA_TEST_CHROMIUM` refused is said, never passed over). */
export const findHeadless = (env: NodeJS.ProcessEnv = process.env, home = homedir()): Headless => {
  const named = env.CADREGA_TEST_CHROMIUM;
  if (named) {
    const judged = judge(named, home);
    return judged.binary ? judged : { why: `CADREGA_TEST_CHROMIUM refused: ${judged.why}` };
  }
  const cache = join(home, "Library", "Caches", "ms-playwright");
  const versions = existsSync(cache)
    ? readdirSync(cache).filter((d) => /^chromium_headless_shell-\d+$/.test(d)).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
    : [];
  for (const version of versions)
    for (const sub of readdirSync(join(cache, version))) {
      const candidate = join(cache, version, sub, SHELL);
      if (existsSync(candidate)) {
        const judged = judge(candidate, home);
        if (judged.binary) return judged;
      }
    }
  return { why: `no ${SHELL}: install Playwright's (npx playwright install chromium-headless-shell) or name one in CADREGA_TEST_CHROMIUM` };
};

/** The headless shell of this run of the tests, judged once; with none, the tests that need it are skipped and this says why. */
export const headless: Headless = findHeadless();
if (!headless.binary) console.warn(`headless-chromium: the tests that need a headless browser are skipped: ${headless.why}`);

/** A page the test wrote: an existing file under the system's temporary folder, as a file:// URL. */
export function pageUrl(page: string): string {
  let real: string;
  try {
    real = realpathSync(page);
  } catch {
    throw new Error(`headless-chromium: no page at ${page}`);
  }
  if (!statSync(real).isFile() || !under(real, realpathSync(tmpdir()))) throw new Error(`headless-chromium: ${page} is not a page the test wrote in the temporary folder`);
  return pathToFileURL(real).href;
}

export type Form = { dump: true; virtualTimeMs?: number } | { drive: true };

/** A run's arguments: what every run is given, its folder, its form, its page. */
export const browserArguments = (folder: string, url: string, form: Form): string[] => {
  if (!url.startsWith("file://")) throw new Error("headless-chromium: only a file:// page");
  const budget = "dump" in form && form.virtualTimeMs !== undefined ? [`--virtual-time-budget=${Math.max(0, Math.floor(form.virtualTimeMs))}`] : [];
  return [...ALWAYS, `--user-data-dir=${folder}`, ...("dump" in form ? [...budget, "--dump-dom"] : ["--remote-debugging-pipe"]), url];
};

/** The environment of a run: its folder as HOME and CFFIXED_USER_HOME, its TMPDIR inside it, the system's PATH; nothing else. */
export function browserEnvironment(folder: string): NodeJS.ProcessEnv {
  return { HOME: folder, CFFIXED_USER_HOME: folder, TMPDIR: join(folder, "tmp"), PATH: "/usr/bin:/bin" };
}

// The process groups of the runs still alive: killed when the worker exits, whatever ends it but a signal
// that kills it outright (then the driven form's pipe ends its browser).
const groups = new Set<number>();
const killGroup = (pid: number) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    /* already gone */
  }
};
process.on("exit", () => {
  for (const pid of groups) killGroup(pid);
});

/** One run: its own folder (short, for the sockets inside it) and its own process group. */
function run(url: string, form: Form) {
  if (!headless.binary) throw new Error(`headless-chromium: ${headless.why}`);
  const folder = mkdtempSync(join(realpathSync(tmpdir()), "hc-"));
  mkdirSync(join(folder, "tmp"));
  const drive = "drive" in form;
  const child = spawn(headless.binary, browserArguments(folder, url, form), {
    detached: true,
    env: browserEnvironment(folder),
    stdio: drive ? ["ignore", "ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
  });
  if (child.pid) groups.add(child.pid);
  const exited = new Promise<{ status: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve({ status: child.exitCode, signal: child.signalCode });
    else child.once("exit", (status, signal) => resolve({ status, signal }));
  });
  // The process gone and its output drained (a dump is read whole only after `close`).
  const closed = new Promise<{ status: number | null; signal: NodeJS.Signals | null }>((resolve) => child.once("close", (status, signal) => resolve({ status, signal })));
  child.once("error", () => {});
  const end = () => {
    if (child.pid) {
      killGroup(child.pid);
      groups.delete(child.pid);
    }
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  };
  return { child, folder, exited, closed, end };
}

export interface Dumped {
  /** The run's folder, removed by the time this answers. */
  folder: string;
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/**
 * The DOM of a page the test wrote, once it has loaded (`--dump-dom`, with a virtual-time budget if
 * given): the browser ends by itself; at `limitMs` its group is killed. Answers as `spawnSync` did.
 */
export async function dumpDom(page: string, { virtualTimeMs, limitMs = 60_000 }: { virtualTimeMs?: number; limitMs?: number } = {}): Promise<Dumped> {
  const { child, folder, closed, end } = run(pageUrl(page), { dump: true, virtualTimeMs });
  let stdout = "", stderr = "";
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-64 * 1024)));
  const limit = setTimeout(() => child.pid && killGroup(child.pid), limitMs);
  try {
    const { status, signal } = await closed;
    return { folder, status, signal, stdout, stderr };
  } finally {
    clearTimeout(limit);
    end();
  }
}

export interface DrivenPage {
  /** A DevTools command to the page (its session), its result. */
  send(method: string, params?: object): Promise<any>;
  /** The page's DevTools events (a screencast's frames…), heard until `close`. */
  on(listener: (method: string, params: any) => void): () => void;
  /** The browser's process (and its group's) id. */
  pid: number;
  /** The run's folder, removed at `close`. */
  folder: string;
  /** The browser's group killed, its folder removed. */
  close(): Promise<void>;
}

/**
 * A page the test wrote, driven over `--remote-debugging-pipe`: DevTools messages on descriptors 3
 * (to the browser) and 4 (from it), each ended by a NUL. The page's target is found and attached to
 * (flat sessions); `send` speaks to it. At `limitMs` the group is killed and every pending command fails.
 */
export async function drivePage(page: string, { limitMs = 120_000 }: { limitMs?: number } = {}): Promise<DrivenPage> {
  const { child, folder, exited, end } = run(pageUrl(page), { drive: true });
  const toBrowser = child.stdio[3] as NodeJS.WritableStream;
  const fromBrowser = child.stdio[4] as NodeJS.ReadableStream;
  let said = "";
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (said = (said + chunk).slice(-4000)));
  let id = 0;
  let ended: Error | undefined;
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  const fail = (error: Error) => {
    ended ??= error;
    for (const w of waiting.values()) w.reject(error);
    waiting.clear();
  };
  let buffer = "";
  const listeners = new Set<(method: string, params: any) => void>();
  fromBrowser.setEncoding("utf8");
  fromBrowser.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\0"); at >= 0; at = buffer.indexOf("\0")) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      if (message.id === undefined && typeof message.method === "string") {
        for (const listener of listeners) listener(message.method, message.params);
        continue;
      }
      const w = message.id !== undefined ? waiting.get(message.id) : undefined;
      if (!w) continue;
      waiting.delete(message.id);
      if (message.error) w.reject(new Error(String(message.error.message)));
      else w.resolve(message.result);
    }
  });
  void exited.then(() => fail(new Error(`the browser ended: ${said.slice(-400)}`)));
  const command = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<any>((resolve, reject) => {
      if (ended) return reject(ended);
      const n = ++id;
      waiting.set(n, { resolve, reject });
      toBrowser.write(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  const limit = setTimeout(() => {
    if (child.pid) killGroup(child.pid);
    fail(new Error(`headless-chromium: the run's ${limitMs} ms are over`));
  }, limitMs);
  const close = async () => {
    clearTimeout(limit);
    fail(new Error("headless-chromium: closed"));
    end();
    await exited;
  };
  try {
    let target: { targetId: string } | undefined;
    for (let i = 0; i < 200 && !target; i++) {
      const { targetInfos } = await command("Target.getTargets");
      target = (targetInfos as Array<{ targetId: string; type: string; url: string }>).find((t) => t.type === "page" && t.url.startsWith("file:"));
      if (!target) await new Promise((r) => setTimeout(r, 50));
    }
    if (!target) throw new Error("headless-chromium: no page");
    const { sessionId } = await command("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    return {
      send: (method, params = {}) => command(method, params, sessionId),
      on: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      pid: child.pid!,
      folder,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
