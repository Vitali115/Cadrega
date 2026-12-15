import { own } from "../../shared/src/processes";
import type { ProcessIdentity } from "./processes";

/**
 * What a provider session still held when the core ended it does not outlive it (26 Nov 2026: a
 * `tail -F | ugrep` of an agent lived 13 h under launchd after its CLI was gone). Rebuilt on one
 * principle after an independent reading: EVERY DOUBT ENDS NOTHING. A process is signalled only if
 * every reading that leads to it succeeded and agrees; a listing that fails, times out, writes a
 * diagnostic or holds a line that does not read ends nothing, and one log line says why.
 *
 * - The record: just before the first signal to a CLI that is still the core's own child (alive,
 *   its row's parent this core, its identity the one read at its spawn), one `ps` and the CLI's
 *   live descendants (`holdTree`). Read again after the `ps`: a CLI gone meanwhile has no record.
 * - The ending, once the CLI has gone and its own cleanup has had `AFTER_MS` (`endHeld`): before
 *   TERM and again before KILL, fresh listings; a recorded process is signalled only if it is still
 *   the same (pid, start, executable) and is not spared: a TCP listener, any ancestor of one (a
 *   wrapper that forwards TERM would take the server down), a managed terminal's process or its
 *   descendant (`keepFromEnding`), the core and its ancestors.
 * - Identity: pid, start time (`lstart`, to the second) and executable. The second is enough: pids
 *   come round only after the whole range has been used (macOS: 99,999, given in order), which no
 *   Mac does within one second.
 * - Never ended: anything that had left the CLI's tree before the close (an agent's `nohup … &` is
 *   launchd's by then: detached on purpose, it stays).
 * - Every wait is bounded, and the quit's (`drainHeld`) shrinks the courtesy to what it has left.
 */
export const AFTER_MS = 2000;
export const GRACE_MS = 1200;
/** How long an ending waits for its CLI's exit to be reported before going on. */
export const EXIT_WAIT_MS = 4000;
/** drainHeld's own bound when its caller gives none. */
export const DRAIN_MS = 6000;
const PS = process.platform === "darwin" ? "/bin/ps" : "ps";
const LSOF = process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof";

/** A listing, read strictly: an error, a timeout, a full buffer or a diagnostic on stderr fail it. */
function read(binary: string, args: string[], noneOnExitOne = false) {
  return new Promise<string>((resolve, reject) =>
    own("system ps").execFile(
      binary,
      args,
      { timeout: 4000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } },
      (error: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => {
        const said = String(stderr ?? "").trim();
        // lsof's exit 1 says "none found" only with nothing written anywhere.
        if (error && noneOnExitOne && error.code === 1 && !String(stdout ?? "") && !said) return resolve("");
        if (error) return reject(new Error(`${binary}: ${error.message}`));
        if (said) return reject(new Error(`${binary}: ${said.split("\n")[0]}`));
        resolve(String(stdout ?? ""));
      },
    ),
  );
}
const ROW = /^\s*(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d\d:\d\d:\d\d\s+\d{4})\s+(\S.*)$/;
/** Every process: undefined when a line does not read (a doubt). */
async function snapshot(): Promise<ProcessIdentity[] | undefined> {
  const rows: ProcessIdentity[] = [];
  for (const line of (await read(PS, ["-axo", "pid=,ppid=,lstart=,comm="])).split("\n")) {
    if (!line.trim()) continue;
    const match = ROW.exec(line);
    if (!match) return undefined;
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), started: match[3]!.replace(/\s+/g, " "), command: match[4]!.trimEnd() });
  }
  return rows.length ? rows : undefined;
}
/** The person's TCP listeners: undefined when the listing does not read. */
async function listening(): Promise<Set<number> | undefined> {
  const text = await read(LSOF, ["-nP", "-a", "-u", String(process.getuid?.() ?? 0), "-iTCP", "-sTCP:LISTEN", "-Fpn"], true);
  const found = new Set<number>();
  let pid = 0,
    named = true;
  for (const line of text.split("\n")) {
    if (!line) continue;
    if (line[0] === "p") {
      if (!named || !/^p\d+$/.test(line)) return undefined;
      pid = Number(line.slice(1));
      named = false;
    } else if (line[0] === "n") {
      if (!pid || !/:\d{1,5}$/.test(line)) return undefined;
      found.add(pid);
      named = true;
    } else if (line[0] !== "f") return undefined;
  }
  return named ? found : undefined;
}
export const same = (a: ProcessIdentity, b?: ProcessIdentity) =>
  !!b && a.pid === b.pid && a.started === b.started && a.command === b.command;
function descendantsOf(root: ProcessIdentity, all: ProcessIdentity[]) {
  const owned = new Map([[root.pid, root]]);
  for (let grown = true; grown; ) {
    grown = false;
    for (const p of all)
      if (!owned.has(p.pid) && owned.has(p.ppid)) {
        owned.set(p.pid, p);
        grown = true;
      }
  }
  owned.delete(root.pid);
  return [...owned.values()];
}
/** `pid` and its ancestors in `all`. */
function chain(pid: number, all: Map<number, ProcessIdentity>) {
  const out = new Set<number>();
  for (let p = all.get(pid); p && !out.has(p.pid) && p.pid > 1; p = all.get(p.ppid)) out.add(p.pid);
  out.add(pid);
  return out;
}

/** The processes never to end, with their descendants: the managed terminals' (the core names them). */
let kept: () => ProcessIdentity[] = () => [];
export function keepFromEnding(processes: () => ProcessIdentity[]) {
  kept = processes;
}

/** The executable's name, for the line that says what was ended (never its arguments). */
const named = (p: ProcessIdentity) => p.command.split("/").pop() || p.command;

/** Of `from`, what may be signalled now, from fresh listings; undefined is a doubt: nothing. */
async function signallable(from: ProcessIdentity[]) {
  const all = await snapshot();
  if (!all) return undefined;
  const listeners = await listening();
  if (!listeners) return undefined;
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const spared = chain(process.pid, byPid);
  // A listener and every ancestor of it: a wrapper forwards what it is sent to its server.
  for (const pid of listeners) for (const up of chain(pid, byPid)) spared.add(up);
  for (const root of kept()) {
    const now = byPid.get(root.pid);
    if (!same(root, now)) continue;
    spared.add(root.pid);
    for (const p of descendantsOf(now!, all)) spared.add(p.pid);
  }
  return from.filter((p) => p.pid > 1 && same(p, byPid.get(p.pid)) && !spared.has(p.pid));
}

/** Ends what of `held` may be ended (TERM, then KILL after the grace), saying each one. */
export async function endHeld(
  held: ProcessIdentity[],
  options: { chat?: string; graceMs?: number; say?: (line: string) => void } = {},
) {
  if (!held.length || process.platform === "win32") return [];
  const say = options.say ?? ((line: string) => console.warn(line));
  const who = options.chat ? `chat ${options.chat}` : "a chat";
  const signal = (targets: ProcessIdentity[], kind: NodeJS.Signals) => {
    for (const p of targets) {
      try {
        process.kill(p.pid, kind);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
  };
  const first = await signallable(held);
  if (!first) {
    say(`Cadrega: a process listing did not read; nothing the session of ${who} held was ended`);
    return [];
  }
  if (!first.length) return [];
  signal(first, "SIGTERM");
  for (const p of first) say(`Cadrega: ended a process the session of ${who} still held when it was closed: pid ${p.pid}, ${named(p)}`);
  await new Promise((resolve) => setTimeout(resolve, options.graceMs ?? GRACE_MS));
  const second = await signallable(first);
  if (!second) {
    say(`Cadrega: a process listing did not read; nothing was killed after TERM (${who})`);
    return first;
  }
  signal(second, "SIGKILL");
  for (const p of second) say(`Cadrega: it did not end at TERM, killed: pid ${p.pid}, ${named(p)} (${who})`);
  return first;
}

/** A CLI's identity as `ps` reads it now, if it is still this core's own child: else undefined. */
export async function identify(pid: number | undefined, alive: () => boolean = () => true) {
  // After the spawn has returned (never inside it).
  await null;
  if (!pid || process.platform === "win32" || !alive()) return undefined;
  const all = await snapshot().catch(() => undefined);
  if (!all || !alive()) return undefined;
  const root = all.find((p) => p.pid === pid);
  return root && root.ppid === process.pid ? root : undefined;
}

/** Endings begun and not finished: the quit waits for them, and hurries them (`drainHeld`). */
const pending = new Map<Promise<unknown>, () => void>();
/** When the quit has to be over: endings shrink their waits and grace to what it leaves. */
let deadline: number | undefined;
const left = (ms: number) => (deadline === undefined ? ms : Math.max(0, Math.min(ms, deadline - Date.now())));
function sleep(ms: number, hurried: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([new Promise<void>((resolve) => (timer = setTimeout(resolve, left(ms)))), hurried]).finally(() => clearTimeout(timer));
}
const NONE = (_exited?: Promise<unknown>) => Promise.resolve([] as ProcessIdentity[]);

/**
 * Before the first signal to a provider process: its tree, recorded now, if the process is still
 * this core's own child (`alive` true before and after the `ps`, its row's parent this core, and,
 * when known, the identity read at its spawn; `spawnedAt`: its start within a second of it). Call
 * the result once the process has gone or been given up on: what it held is ended `AFTER_MS` later.
 */
export async function holdTree(
  pid: number | undefined,
  chat?: string,
  timing: { afterMs?: number; graceMs?: number } = {},
  check: { alive?: () => boolean; identity?: ProcessIdentity; spawnedAt?: number } = {},
) {
  const alive = check.alive ?? (() => true);
  if (!pid || process.platform === "win32" || !alive()) return NONE;
  const all = await snapshot().catch(() => undefined);
  if (!all || !alive()) return NONE;
  const root = all.find((p) => p.pid === pid);
  if (!root || root.ppid !== process.pid) return NONE;
  if (check.identity && !same(check.identity, root)) return NONE;
  if (check.spawnedAt !== undefined) {
    const started = Date.parse(root.started);
    if (!Number.isFinite(started) || Math.abs(Math.floor(started / 1000) - Math.floor(check.spawnedAt / 1000)) > 1) return NONE;
  }
  const core = chain(process.pid, new Map(all.map((p) => [p.pid, p])));
  const held = descendantsOf(root, all).filter((p) => !core.has(p.pid));
  if (!held.length) return NONE;
  return (exited: Promise<unknown> = Promise.resolve()) => {
    let hurry!: () => void;
    const hurried = new Promise<void>((resolve) => (hurry = resolve));
    const done = (async () => {
      await Promise.race([exited.catch(() => {}), sleep(EXIT_WAIT_MS, hurried)]);
      await sleep(timing.afterMs ?? AFTER_MS, hurried);
      return endHeld(held, { chat, graceMs: deadline === undefined ? timing.graceMs : Math.min(timing.graceMs ?? GRACE_MS, left(GRACE_MS) / 2) });
    })().catch((error) => {
      console.warn("Cadrega: what a session held was not ended, a listing failed:", String(error));
      return [] as ProcessIdentity[];
    });
    pending.set(done, hurry);
    void done.finally(() => pending.delete(done));
    return done;
  };
}

/** The quit: endings begun are hurried and waited for, until `until` at the latest. */
export async function drainHeld(until = Date.now() + DRAIN_MS) {
  deadline = Math.min(deadline ?? until, until);
  for (const hurry of pending.values()) hurry();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled([...pending.keys()]),
      new Promise<void>((resolve) => (timer = setTimeout(resolve, Math.max(0, until - Date.now())))),
    ]);
  } finally {
    clearTimeout(timer);
    deadline = undefined;
  }
}

/** The chat a provider's environment names, from CADREGA_PROCESS_OWNER (`<namespace>:<chat>`). */
export function ownerChat(env: NodeJS.ProcessEnv | Record<string, string> | undefined) {
  const owner = env?.CADREGA_PROCESS_OWNER;
  return typeof owner === "string" ? owner.slice(owner.indexOf(":") + 1) || undefined : undefined;
}
