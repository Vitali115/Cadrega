import { SCREEN_VIEWER_APP as VIEWER_APP, own } from "../../shared/src/processes";

/**
 * Who is at the other end of a loopback TCP connection, and whether it is a given piece of Apple's
 * code (docs/connect.md, «Lo schermo di un Computer», the two verified ends). Asked of macOS's own
 * tools, by absolute path, with an environment of their own, a time limit and a bounded output, each
 * started through the one module that starts processes (packages/shared/src/processes.ts, the reason
 * «code identity», bound there to these two executables, these questions and this environment):
 *
 * - `/usr/bin/nettop` names the process that holds each TCP socket, by its 4-tuple, for every user's
 *   processes (the Computer's screen daemon runs as root, which `lsof` does not show to a user);
 * - `/usr/bin/codesign` says, for a running process (`+pid`), whether its code is dynamically valid,
 *   and its executable's path, identifier and CDHash as the kernel holds them; and, for the file at
 *   that path, whether it satisfies `anchor apple and identifier "…"`, and the CDHash of each of its
 *   architectures. (On macOS 27 `codesign --verify -R … +pid` fails for Apple's own platform code,
 *   Finder included, so the requirement is checked on the file and tied to the process by its CDHash.)
 *
 * A process passes only if it is dynamically valid, its executable is EXACTLY the expected path (on
 * the sealed system volume), its identifier is the expected one, that file satisfies the requirement,
 * and the process's CDHash is one of that file's. Anything that cannot be read is a refusal: fail
 * closed. Nothing here is kept: each question is asked when it is needed.
 */
export interface AppleCode {
  /** The executable's path, exactly. */
  path: string;
  /** Its code-signing identifier. */
  identifier: string;
}

/** macOS's Screen Sharing daemon, on the Computer: what must hold the other end of 127.0.0.1:5900. */
export const SCREEN_DAEMON: AppleCode = {
  path: "/System/Library/CoreServices/RemoteManagement/screensharingd.bundle/Contents/MacOS/screensharingd",
  identifier: "com.apple.screensharing.daemon",
};
/** macOS's Screen Sharing app, on this Mac: the only process the viewing hands its port to. */
export const SCREEN_VIEWER_APP = VIEWER_APP;
export const SCREEN_VIEWER: AppleCode = {
  path: `${SCREEN_VIEWER_APP}/Contents/MacOS/Screen Sharing`,
  identifier: "com.apple.ScreenSharing",
};

const TOOL_TIMEOUT = 5000;
/** What one tool may say: more is a refusal, never a growing buffer. */
const TOOL_OUTPUT = 4 << 20;

/** What a tool said: its exit code (-1: it did not exit by itself, `why` says how), stdout, stderr. */
export interface ToolResult {
  code: number;
  out: string;
  err: string;
  why?: string;
}
/**
 * How a tool is run: macOS's own, by absolute path (`runTool`), always, except in the tests of what
 * the log says at each step, which give a fake of theirs through `heldBy`'s and `isAppleCode`'s last
 * argument (nothing a peer, the command line or an environment can set).
 */
export type ToolRunner = (file: string, args: string[]) => Promise<ToolResult>;

export const runTool: ToolRunner = (file, args) =>
  new Promise((resolve) => {
    if (process.platform !== "darwin") return resolve({ code: -1, out: "", err: "", why: "Apple code identity requires macOS" });
    const tools = own("code identity");
    // A question the reason does not bind is refused before anything starts: a refusal, fail closed.
    const refused = (error: unknown) => resolve({ code: -1, out: "", err: "", why: (error as Error).message });
    try {
      // Its environment is the reason's own (CODE_IDENTITY_ENV: PATH of the system's folders, LANG and
      // LC_ALL C), made fresh by processes.ts for each start; none is given here.
      tools.execFile(file, args, { timeout: TOOL_TIMEOUT, maxBuffer: TOOL_OUTPUT, encoding: "utf8", windowsHide: true }, (error, out, err) => {
        const failure = error as (NodeJS.ErrnoException & { code?: unknown; signal?: string | null; killed?: boolean }) | null;
        const code = failure ? (typeof failure.code === "number" ? failure.code : -1) : 0;
        const why = failure && code === -1 ? (failure.killed ? `stopped after ${TOOL_TIMEOUT / 1000} s or at ${TOOL_OUTPUT >> 20} MiB` : String(failure.code ?? failure.signal ?? failure.message)) : undefined;
        resolve({ code, out: String(out ?? ""), err: String(err ?? ""), ...(why ? { why } : {}) });
      });
    } catch (error) {
      refused(error);
    }
  });

/**
 * What a tool said, fit for a log line: control characters out, the account in a home folder's path
 * masked (`/Users/…/`: a log carries device names, never an account's), bounded. What the log keeps
 * of a process is its path and identifier, which is what would be added to an accepted list: a home
 * folder never is.
 */
export function forLog(text: string, max = 300): string {
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").replace(/\/Users\/[^/\s:,;()"']+/g, "/Users/…");
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}
/** A tool's exit, and the first line it said on stderr, for the log. */
const said = (result: ToolResult) => {
  const line = result.err.split("\n").find((l) => l.trim());
  return `exit ${result.code}${result.why ? ` (${forLog(result.why, 80)})` : ""}${line ? `: ${forLog(line.trim(), 200)}` : ""}`;
};

export interface Endpoint {
  address: string;
  port: number;
}

/** nettop's first column when no `-J` chooses the columns: the line's time, `HH:MM:SS.micro`. */
const TIME_COLUMN = /^\d{2}:\d{2}:\d{2}\.\d+,/;
const SOCKET_LINE = /^(tcp|udp)[46] /;

/** One socket line of nettop's list, with the process line it follows (its owner). */
export interface NettopSocket {
  /** The owner as nettop names it, `name.pid`; none when its line could not be read. */
  owner?: string;
  pid?: number;
  /** `tcp4 <local>:<port><-><remote>:<port>` (`tcp6` writes `<address>.<port>`). */
  tuple: string;
}

/**
 * nettop's list, read: a line per process (`name.pid,…`) followed by a line per socket of it
 * (`tcp4 <local>:<port><-><remote>:<port>,<state>,…`). Two forms, both read: with `-x -J state`
 * (what `socketHolders` asks for) a process line is exactly `name.pid,,` (a name may hold commas)
 * and a socket line `tcp4 …,Established,`; without `-J`, every line starts with its time
 * (`05:58:56.507760,node.7083,,,0,0,…`, `05:58:56.506085,tcp4 …,lo0,Established,…`), and the name is
 * the first column. A process line that cannot be read leaves its sockets to nobody (fail closed).
 */
export function readNettop(text: string): NettopSocket[] {
  const sockets: NettopSocket[] = [];
  let owner: { owner: string; pid: number } | undefined;
  for (const raw of text.split("\n")) {
    const timed = TIME_COLUMN.exec(raw);
    const line = timed ? raw.slice(timed[0].length) : raw;
    if (SOCKET_LINE.test(line)) {
      const comma = line.indexOf(",");
      sockets.push({ ...owner, tuple: comma < 0 ? line : line.slice(0, comma) });
      continue;
    }
    const match = timed ? /^([^,]*)\.(\d+),/.exec(line) : /^(.*)\.(\d+),,$/.exec(line);
    owner = match ? { owner: `${match[1]}.${match[2]}`, pid: Number(match[2]) } : undefined;
  }
  return sockets;
}

/** The distinct pids in a complete snapshot, or undefined if any matching row has no readable owner. */
function holderSnapshot(sockets: NettopSocket[], local: Endpoint, remote: Endpoint): number[] | undefined {
  const wanted = `tcp4 ${local.address}:${local.port}<->${remote.address}:${remote.port}`;
  const pids = new Set<number>();
  for (const { tuple, pid } of sockets) {
    if (tuple !== wanted) continue;
    if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
    pids.add(pid);
  }
  return [...pids];
}

/** The candidate pids for this tuple, empty if none were seen or the snapshot is incomplete. */
export const holdersOf = (sockets: NettopSocket[], local: Endpoint, remote: Endpoint) => holderSnapshot(sockets, local, remote) ?? [];

/** The pids nettop's list `text` shows holding the socket `local` ↔ `remote` (see `readNettop`). */
export const parseNettop = (text: string, local: Endpoint, remote: Endpoint) => holdersOf(readNettop(text), local, remote);

/** Whether `tuple` (`tcp4 a:p<->b:q`, `tcp6 a.p<->b.q`) has `port` at one of its ends. */
const names = (tuple: string, port: number) => tuple.slice(5).split("<->").some((end) => end.endsWith(`:${port}`) || end.endsWith(`.${port}`));

/**
 * Up to `max` sockets of the list naming one of `ports` at an end, the first port's first, each as
 * `owner tuple`: what the log says when nobody holds the wanted tuple, so that one look tells how the
 * system listed that connection.
 */
export function namingLines(sockets: NettopSocket[], ports: number[], max = 6): string[] {
  const chosen: NettopSocket[] = [];
  for (const port of ports) for (const s of sockets) if (chosen.length < max && !chosen.includes(s) && names(s.tuple, port)) chosen.push(s);
  return chosen.map((s) => `${forLog(s.owner ?? "?", 80)} ${forLog(s.tuple, 120)}`);
}

/** nettop's list of every TCP socket of this Mac, now, with what it said. */
async function nettopList(run: ToolRunner) {
  const result = await run("/usr/bin/nettop", ["-L", "1", "-m", "tcp", "-n", "-x", "-J", "state"]);
  return { result, lines: result.out.split("\n").filter((l) => l.trim()).length, sockets: result.code === 0 ? readNettop(result.out) : [] };
}

/** One `key=value` of codesign's display. */
const field = (text: string, key: string) => new RegExp(`^${key}=(.+)$`, "m").exec(text)?.[1]?.trim();

/**
 * A check's verdict, and what was seen, for the log (never the person's words): `apple`, it passed;
 * `not-apple`, a process was seen and is not that code; `unverified`, nothing could be seen to judge
 * (a tool failed, nobody holds the socket, the process went, the holders changed meanwhile).
 * `found` names what was seen (identifier, path and pid as codesign said them) and, for a refusal,
 * the step that failed.
 */
export interface CodeCheck {
  ok: boolean;
  verdict: "apple" | "not-apple" | "unverified";
  found: string;
}

/** Whether the process `pid` still exists (EPERM: it does, another user's). */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * Whether the running process `pid` is the code `expected` (see above), step by step, each refusal
 * saying which step failed: codesign could not show it; its dynamic validity is false; its path
 * differs; its identifier differs; the file fails `anchor apple and identifier …`; its CDHash is not
 * among the file's.
 */
export async function isAppleCode(pid: number, expected: AppleCode, run: ToolRunner = runTool): Promise<CodeCheck> {
  if (!Number.isInteger(pid) || pid <= 0) return { ok: false, verdict: "unverified", found: `pid ${forLog(String(pid), 20)}: no such process` };
  const [dynamic, shown] = await Promise.all([run("/usr/bin/codesign", ["--verify", `+${pid}`]), run("/usr/bin/codesign", ["-d", "-vvv", `+${pid}`])]);
  const path = field(shown.err, "Executable");
  const identifier = field(shown.err, "Identifier");
  const cdhash = field(shown.err, "CDHash");
  const seen = `${forLog(identifier ?? "?", 120)} at ${forLog(path ?? "?")} (pid ${pid})`;
  const no = (verdict: "not-apple" | "unverified", step: string): CodeCheck => ({ ok: false, verdict, found: `${seen}: ${step}` });
  if (!alive(pid)) return no("unverified", "the process is gone");
  if (dynamic.code !== 0) return no("not-apple", `dynamic validity false (codesign --verify +${pid}: ${said(dynamic)})`);
  if (shown.code !== 0 || !path || !identifier || !cdhash) return no("unverified", `codesign could not show it (codesign -d +${pid}: ${shown.code !== 0 ? said(shown) : "exit 0"}${shown.code === 0 ? `; without ${[!path && "Executable", !identifier && "Identifier", !cdhash && "CDHash"].filter(Boolean).join(", ")}` : ""})`);
  if (path !== expected.path) return no("not-apple", `path differs (expected ${expected.path})`);
  if (identifier !== expected.identifier) return no("not-apple", `identifier differs (expected ${expected.identifier})`);
  // A requirement given as text starts with «=» (codesign(1): otherwise it names a file).
  const requirement = `=anchor apple and identifier "${expected.identifier}"`;
  const [signed, file] = await Promise.all([run("/usr/bin/codesign", ["--verify", "--strict", "-R", requirement, expected.path]), run("/usr/bin/codesign", ["-d", "-vvv", expected.path])]);
  if (signed.code !== 0) return no("not-apple", `the file fails anchor apple and identifier "${expected.identifier}" (codesign --verify --strict -R: ${said(signed)})`);
  if (file.code !== 0) return no("unverified", `the file's signature could not be shown (codesign -d: ${said(file)})`);
  // The CDHash of each architecture of the file: the running code must be one of them.
  const architectures = /\(([^)]+)\)\s*$/m.exec(field(file.err, "Format") ?? "")?.[1]?.split(/\s+/).filter((a) => /^[a-z0-9_.]+$/.test(a)) ?? [];
  const hashes = new Set([field(file.err, "CDHash")]);
  for (const arch of architectures.slice(0, 4)) hashes.add(field((await run("/usr/bin/codesign", ["-d", "-vvv", "--arch", arch, expected.path])).err, "CDHash"));
  hashes.delete(undefined);
  if (!hashes.has(cdhash)) return no("not-apple", `the CDHash ${forLog(cdhash, 64)} is not among the file's (${[...hashes].map((h) => forLog(h!, 64)).join(", ") || "none shown"})`);
  return { ok: true, verdict: "apple", found: `${seen}: verified` };
}

/**
 * Whether the end `local` of the loopback connection `local` ↔ `remote` is held by the code
 * `expected` and by nothing else: at least one holder, every holder that code, and the same holders
 * found again after the check. An unattributed row for the tuple makes either snapshot incomplete.
 * `service` is the port of the service's side (the Computer's 5900, or the viewing's own port on
 * this Mac): when nobody holds the tuple, the log names the sockets of the other port, then of it.
 */
export async function heldBy(local: Endpoint, remote: Endpoint, expected: AppleCode, options: { service?: number; run?: ToolRunner } = {}): Promise<CodeCheck> {
  const run = options.run ?? runTool;
  const service = options.service ?? local.port;
  const tuple = `${local.address}:${local.port}<->${remote.address}:${remote.port}`;
  const list = await nettopList(run);
  if (list.result.code !== 0) return { ok: false, verdict: "unverified", found: `nettop failed asked who holds ${tuple} (${said(list.result)})` };
  const holders = holderSnapshot(list.sockets, local, remote);
  if (!holders) return { ok: false, verdict: "unverified", found: `nettop shows an unknown owner for ${tuple}` };
  if (!holders.length) {
    const ports = [local.port === service ? remote.port : local.port, service];
    const naming = namingLines(list.sockets, ports);
    return { ok: false, verdict: "unverified", found: `nobody holds ${tuple} in nettop's list (exit 0, ${list.lines} lines; naming :${ports[0]} or :${ports[1]}: ${naming.join(", ") || "none"})` };
  }
  const checks = await Promise.all(holders.map((pid) => isAppleCode(pid, expected, run)));
  const found = `${tuple} held by ${checks.map((c) => c.found).join("; ")}`;
  if (!checks.every((c) => c.ok)) return { ok: false, verdict: checks.some((c) => c.verdict === "not-apple") ? "not-apple" : "unverified", found };
  const again = await nettopList(run);
  if (again.result.code !== 0) return { ok: false, verdict: "unverified", found: `${found}; then nettop failed asked again (${said(again.result)})` };
  const after = holderSnapshot(again.sockets, local, remote);
  if (!after) return { ok: false, verdict: "unverified", found: `${found}; then nettop shows an unknown owner for ${tuple}` };
  if (after.length !== holders.length || !after.every((pid) => holders.includes(pid))) return { ok: false, verdict: "unverified", found: `${found}; then the holders changed during the check (now: ${after.join(", ") || "nobody"})` };
  return { ok: true, verdict: "apple", found };
}
