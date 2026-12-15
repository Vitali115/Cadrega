import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { connect as netConnect, type Socket } from "node:net";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { PEER_CALL_MS, peerAnswerSchema, peerPushSchema, peerReachSchema, type PeerAnswer, type PeerPush, type PeerReach } from "@cadrega/contracts";
import { own, withNodeRuntimeEnv } from "../../shared/src/processes";
import { errorCode } from "../../connect/src/said";
import { localSocket, socketIsFile } from "../../shared/src/local-socket";
import { noModeBits, ownedByMe } from "../../shared/src/platform-fs";
import { t } from "@cadrega/i18n";
import type { PeerAsking } from "./peer-road";

/**
 * Delivery 4, the CORE'S SIDE of the link (connect/src/link.ts): the asking side of the road between
 * two cores, behind the seam's `PeerAsking`. The link is a child of this core, sibling of the host,
 * started when first needed (a call, a Computer to keep) and only while this Mac has a pairing, on
 * this core's life line (its stdin), ended with the core. It holds the identity key and the sessions;
 * this core holds only its socket, the per-start token it printed, the answers, pushes and reach.
 *
 * - A call while the link cannot start: `unreachable`. A call written to the link and the link gone
 *   before its answer: `unknown` (the link may have sent it): never sent again by this side.
 * - The keep-list is the whole set each time; said again to a link started anew.
 * - A link that ends while needed is started again after 1 s doubling to 30 s.
 */
export const LINK_READY_PREFIX = "connect-link ";
/** macOS keeps 104 bytes for a socket's path, its last byte the end (apps/desktop/browser-stream.ts says the same). */
export const LINK_SOCKET_PATH_MAX = 103;

/** The socket's own name, inside its folder made for one start. */
export const LINK_SOCKET_NAME = "link.sock";
/** Its folder's name before mkdtemp's six random characters. */
export const LINK_SOCKET_FOLDER = "cadrega-link-";

/**
 * Where the link's socket goes (the security reading's F8): a folder made for THIS start with an
 * unpredictable name (`mkdtemp`: `cadrega-link-` and six random characters), in this user's own
 * temporary folder (`os.tmpdir()`: on macOS per user and private) when it is truly this user's own
 * (its real path a folder of this uid, no group or other write bit) and the whole socket path fits
 * macOS's 104 bytes, else in `/tmp`; `<folder>/link.sock`. Every check stays: a folder, not a
 * link, this uid's, 0700 (the link makes its socket 0600 and never binds over anything there). It
 * goes when the link ends (`removeLinkSocket`). Nothing of its place is computable by another user,
 * so nobody can keep the link from starting by making the folder first.
 *
 * `runDir` and `dataDir` are not used any more (the place no longer comes from them); `preferred`
 * is os.tmpdir() unless a test names another.
 */
export function linkSocketPlace(_runDir: string, _dataDir: string, uid = process.getuid?.() ?? 0, short = "/tmp", preferred = tmpdir()): string {
  for (const base of [preferred, short]) {
    // The temporary folder only when it is truly this user's own (its real path a folder of this uid,
    // no group or other write bit): else /tmp, as the check core admits (check-core.cjs `linkSocket`).
    if (base === preferred && !ownFolder(base, uid)) continue;
    // The path's length binds a Unix socket only (Windows' pipe is named from it: local-socket.ts).
    if (socketIsFile() && Buffer.byteLength(join(base, `${LINK_SOCKET_FOLDER}XXXXXX`, LINK_SOCKET_NAME)) > LINK_SOCKET_PATH_MAX) continue;
    const folder = mkdtempSync(join(base, LINK_SOCKET_FOLDER));
    const seen = lstatSync(folder);
    // Windows: no POSIX owner or bits (platform-fs.ts); the folder only names the pipe (local-socket.ts).
    if (!seen.isDirectory() || seen.isSymbolicLink() || !ownedByMe(seen, undefined, uid) || !noModeBits(seen, 0o077)) {
      rmdirSync(folder);
      throw new Error("the link's socket folder is not a folder of this user's alone: the link's socket does not go there");
    }
    return join(folder, LINK_SOCKET_NAME);
  }
  throw new Error(`no folder for the link's socket keeps its path within macOS's ${LINK_SOCKET_PATH_MAX} bytes`);
}

/** Whether `path`, followed to its real place, is a folder of `uid` that no group or other may write in. */
function ownFolder(path: string, uid: number) {
  try {
    const info = lstatSync(realpathSync(path));
    return info.isDirectory() && ownedByMe(info, undefined, uid) && noModeBits(info, 0o022);
  } catch {
    return false;
  }
}

/** The socket and the folder `linkSocketPlace` made for it, gone (only that shape: nothing else is ever removed). */
export function removeLinkSocket(socket: string) {
  if (basename(socket) !== LINK_SOCKET_NAME || !basename(dirname(socket)).startsWith(LINK_SOCKET_FOLDER)) return;
  try {
    unlinkSync(socket);
  } catch {
    // Already gone (the link removed it, or the system's cleaning did).
  }
  try {
    rmdirSync(dirname(socket));
  } catch {
    // Already gone, or not empty: left as it is.
  }
}

export interface PeerLinkOptions {
  dataDir: string;
  /** dist/connect/connect.mjs, beside the core's bundle. */
  connectBundle: string;
  /** This core's own private run folder (the link's socket goes there). */
  runDir: string;
  /** Whether this Mac has at least one pairing now (connect/computers): none, no link is started. */
  paired(): Promise<boolean>;
  /** Tests: the link started in-process; answers its socket and token, and how to end it. */
  start?: () => Promise<{ socket: string; token: string; stop(): void }>;
  node?: string;
  callMs?: number;
  log?(line: string): void;
}

type Pending = { resolve(answer: PeerAnswer): void; timer: NodeJS.Timeout };

export class PeerLink implements PeerAsking {
  private socket?: Socket;
  private child?: ChildProcess;
  private stopStarted?: () => void;
  private starting?: Promise<Socket | undefined>;
  private readonly pending = new Map<string, Pending>();
  private readonly pushListeners = new Set<(pin: string, push: PeerPush) => void>();
  private readonly reachListeners = new Set<(pin: string, reach: PeerReach) => void>();
  private readonly reaches = new Map<string, PeerReach>();
  private kept: string[] = [];
  private failures = 0;
  private retry?: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly options: PeerLinkOptions) {}

  async call(pin: string, verb: string, body: unknown): Promise<PeerAnswer> {
    const socket = await this.up();
    if (!socket) return { ok: false, refusal: { code: "unreachable", words: t("core.peer.linkDown"), since: this.reach(pin).since } };
    const id = randomUUID();
    return new Promise<PeerAnswer>((resolve) => {
      // The link's own deadline is the call's; a little more here for its answer to come back.
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, refusal: { code: "unknown", words: t("core.peer.replyLost") } });
      }, (this.options.callMs ?? PEER_CALL_MS) + 5000);
      this.pending.set(id, { resolve, timer });
      socket.write(`${JSON.stringify({ type: "call", id, pin, verb, body })}\n`);
    });
  }
  onPush(listener: (pin: string, push: PeerPush) => void) {
    this.pushListeners.add(listener);
    return () => void this.pushListeners.delete(listener);
  }
  reach(pin: string): PeerReach {
    return this.reaches.get(pin) ?? { state: "unknown", since: 0, heard: null };
  }
  onReach(listener: (pin: string, reach: PeerReach) => void) {
    this.reachListeners.add(listener);
    return () => void this.reachListeners.delete(listener);
  }
  keep(pins: Iterable<string>) {
    this.kept = [...new Set(pins)];
    if (this.socket) this.socket.write(`${JSON.stringify({ type: "keep", pins: this.kept })}\n`);
    else if (this.kept.length) void this.up();
  }

  /** The link's socket, started if needed and only with a pairing; undefined when it cannot be. */
  private up(): Promise<Socket | undefined> {
    if (this.closed) return Promise.resolve(undefined);
    if (this.socket) return Promise.resolve(this.socket);
    return (this.starting ??= this.start().finally(() => (this.starting = undefined)));
  }

  private async start(): Promise<Socket | undefined> {
    if (!(await this.options.paired().catch(() => false)) || this.closed) return undefined;
    let started: { socket: string; token: string; stop(): void } | undefined;
    try {
      started = await (this.options.start ?? (() => this.spawn()))();
    } catch (error) {
      this.options.log?.(`peer link: it did not start (${errorCode(error)})`);
      this.again();
      return undefined;
    }
    this.stopStarted = started.stop;
    const socket = netConnect(localSocket(started.socket));
    socket.on("error", () => socket.destroy());
    const ok = await new Promise<boolean>((resolve) => {
      socket.once("connect", () => resolve(true));
      socket.once("close", () => resolve(false));
    });
    if (!ok || this.closed) {
      socket.destroy();
      this.again();
      return undefined;
    }
    socket.write(`${JSON.stringify({ type: "hello", token: started.token })}\n`);
    const lines = createInterface({ input: socket });
    lines.on("line", (line) => this.heard(line));
    socket.once("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      // What was written to the link and not answered may have been sent: `unknown`, never again.
      for (const [id, waiting] of this.pending) {
        clearTimeout(waiting.timer);
        waiting.resolve({ ok: false, refusal: { code: "unknown", words: t("core.peer.linkDropped") } });
        this.pending.delete(id);
      }
      for (const [pin, reach] of this.reaches) if (reach.state !== "unknown") this.setReach(pin, { state: "unknown", since: Date.now(), heard: reach.heard });
      // That link is let go (its life line closed, its socket's folder removed): a new start makes its own.
      this.stopStarted?.();
      this.stopStarted = undefined;
      if (this.kept.length && !this.closed) this.again();
    });
    this.socket = socket;
    this.failures = 0;
    if (this.kept.length) socket.write(`${JSON.stringify({ type: "keep", pins: this.kept })}\n`);
    return socket;
  }

  /** Started again later while needed: 1 s doubling to 30 s. */
  private again() {
    if (this.closed || this.retry) return;
    const wait = Math.min(30_000, 1000 * 2 ** this.failures++);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      if (this.kept.length) void this.up();
    }, wait);
    this.retry.unref?.();
  }

  private heard(line: string) {
    let message: { type?: unknown; [key: string]: unknown };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.type === "answer" && typeof message.id === "string") {
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      clearTimeout(waiting.timer);
      const answer = peerAnswerSchema.safeParse(message.answer);
      waiting.resolve(answer.success ? answer.data : { ok: false, refusal: { code: "unknown", words: "La risposta non si legge: chiedi lo stato." } });
    } else if (message.type === "push" && typeof message.pin === "string") {
      const push = peerPushSchema.safeParse(message.push);
      if (push.success) for (const listener of this.pushListeners) listener(message.pin, push.data);
    } else if (message.type === "reach" && typeof message.pin === "string") {
      const reach = peerReachSchema.safeParse(message.reach);
      if (reach.success) this.setReach(message.pin, reach.data);
    }
  }

  private setReach(pin: string, reach: PeerReach) {
    const before = this.reaches.get(pin);
    this.reaches.set(pin, reach);
    if (before?.state === reach.state && before.since === reach.since) return;
    for (const listener of this.reachListeners) listener(pin, reach);
  }

  /** The child: Cadrega's own Node, on this core's life line; its ready line on stdout. */
  private spawn(): Promise<{ socket: string; token: string; stop(): void }> {
    const socket = linkSocketPlace(this.options.runDir, this.options.dataDir);
    const env: Record<string, string | undefined> = withNodeRuntimeEnv({ ...process.env });
    delete env.CADREGA_DESKTOP_LINK;
    delete env.CADREGA_CORE_RESIDENT;
    const child = own("connect link").spawn(this.options.node ?? process.execPath, [this.options.connectBundle, "link", "--data", this.options.dataDir, "--socket", socket, "--until-stdin-ends"], {
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });
    this.child = child;
    // The link's own lines reach this core's log, bounded: each cut at 300 characters, at most 60 a
    // minute (the rest counted and said once). Only the lines the link made with said.ts (its `link: `
    // lines and its shield violation): anything else it wrote (a library's words, a stack) is counted,
    // never shown, as it may name a host, an address, a port or a URL.
    if (child.stderr) {
      let window = 0;
      let said = 0;
      let left = 0;
      let unshaped = 0;
      createInterface({ input: child.stderr }).on("line", (line) => {
        const now = Date.now();
        if (now - window >= 60_000) {
          if (left) this.options.log?.(`peer link: ${left} more lines left out`);
          if (unshaped) this.options.log?.(`peer link: ${unshaped} lines of its own not shown (not made by said.ts)`);
          window = now;
          said = left = unshaped = 0;
        }
        if (!line.startsWith("link: ") && !line.startsWith("shield violation link pid ")) return void unshaped++;
        if (said++ < 60) this.options.log?.(`peer link: ${line.slice(0, 300)}`);
        else left++;
      });
      // What is left of the last window, said when the link ends.
      child.once("exit", () => {
        if (left) this.options.log?.(`peer link: ${left} more lines left out`);
        if (unshaped) this.options.log?.(`peer link: ${unshaped} lines of its own not shown (not made by said.ts)`);
      });
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (child.kill(), reject(new Error("no ready line in time"))), 15_000);
      child.once("error", (error) => (clearTimeout(timer), reject(error)));
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("it ended before it was ready"));
        if (this.child === child) this.child = undefined;
        // Its socket and the folder made for it go with it.
        removeLinkSocket(socket);
      });
      const lines = createInterface({ input: child.stdout! });
      lines.on("line", (line) => {
        if (!line.startsWith(LINK_READY_PREFIX)) return;
        clearTimeout(timer);
        try {
          const token = JSON.parse(line.slice(LINK_READY_PREFIX.length)).token;
          if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) throw new Error("no token");
          resolve({ socket, token, stop: () => child.stdin?.end() });
        } catch (error) {
          child.kill();
          reject(error as Error);
        }
      });
    });
  }

  /** With the core: the link's life line closed, its socket ended, nothing of it kept. */
  close() {
    this.closed = true;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.socket?.destroy();
    this.socket = undefined;
    this.stopStarted?.();
    this.child?.stdin?.end();
    for (const waiting of this.pending.values()) clearTimeout(waiting.timer);
    this.pending.clear();
  }
}
