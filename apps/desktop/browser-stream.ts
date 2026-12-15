import { t } from "@cadrega/i18n";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, lstat, mkdir, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import {
  BROWSER_FIELD_TEXT_MAX,
  BROWSER_FRAME_MAX_SIDE,
  BROWSER_FRAME_QUALITY,
  browserStreamInSchema,
  browserStreamOpenSchema,
  type BrowserFrameHeader,
  type BrowserRect,
  type BrowserRemoteRefusal,
  type BrowserStreamOut,
  type BrowserTarget,
} from "../../packages/contracts/src/browser-remote";
import { FramePacer, type PaceMeasures } from "../../packages/browser/src/frame-pacer";
import { remoteInput } from "../../packages/browser/src/remote-input";
import { StreamDecoder, encodeFrame, encodeJson, jpegSize } from "../../packages/browser/src/stream-codec";
import { COPY_BINDING, COPY_CONFIRM_MS, COPY_READ_MS, COPY_SCRIPT, COPY_WORLD } from "./browser-copy-watch";
import { fieldCaret, fieldChars, fieldRead, fieldReplace, fieldSignal, toField, toRect } from "./browser-remote-field";

/**
 * Delivery 3, THE PICTURE OF ONE TAB FOR ONE VIEWER, and that viewer's input, served by the helper
 * that owns the page (the shell's contract §5; the conductor's bounds):
 * - a Unix socket in the helper's own data folder, owner-only, never a TCP port; its token
 *   single-purpose and compared whole; one connection per viewer, opened by the core after its own
 *   checks and spliced by it to the channel's own session; a connection whose first line does not
 *   carry the live token (or a valid opening) is closed with no answer;
 * - the frames: Chromium's screencast of the page (JPEG, at the largest size its viewers show,
 *   capped), made only while someone watches and only when the page changes, paced by the viewers'
 *   acks (packages/browser/src/frame-pacer.ts: one in flight each, the newest waiting, the source at
 *   the fastest viewer's pace); the page kept rendering while watched though this Computer's window
 *   shows another chat (`visible`);
 * - the holder's input, checked HERE on every event (page, life, the hold at its generation,
 *   document, geometry: the core's checks come before, never instead), applied as the page applies
 *   the agent's input, recognised so that this Computer's own hold never takes it for the person
 *   here; anything stale dropped and said (`dropped`);
 * - the switch off, the window gone past the grace, the page closed: its streams end, said.
 */

/** A frame of the source. */
interface Frame {
  /**
   * This source's own count of its frames, never one twice: what a viewer acknowledges. Chromium's
   * screencast names every frame of a session with the SAME number (its `sessionId`), so a late or
   * repeated acknowledgement of an older frame would pass for the one in flight and let a second
   * frame travel (found by GPT-6.2 Astra in a window scene: the first to the thousandth frame all said 1).
   */
  id: number;
  /** Chromium's screencast session, for its own acknowledgement only; null for a still the stream took itself. */
  session: number | null;
  jpeg: Buffer;
  css: { width: number; height: number };
  document: number;
  geometry: number;
}

/** What the streams need of one live page (BrowserHost gives it; tests fake it). */
export interface StreamPage {
  id: string;
  life: number;
  document: number;
  geometry(): number;
  /** The agent's cursor on this document, in CSS pixels; null when hidden. */
  cursor(): { x: number; y: number } | null;
  /** The page's DevTools protocol, held while the stream runs. */
  cdp: {
    send(method: string, params?: Record<string, unknown>): Promise<unknown>;
    on(listener: (method: string, params: any) => void): () => void;
  };
  /** Keeps the page rendering while watched (Electron's capturer count), and lets go. */
  visible: { hold(): void; release(): void };
  /** What the page will report of an input of the holder's: not the person here's (hold.ts). */
  expect(input: { kind: "mouseDown" | "mouseWheel" | "keyDown"; x?: number; y?: number; key?: string }): void;
  /** An edit command run by the page's contents (copy, cut, select all, undo, redo, delete). */
  edit(command: string): void;
  /**
   * The page's field reader (browser-remote-field.ts), in an isolated world of its own: `run` gives a
   * call's answer, or undefined when the page could not answer; `zoom` the page's zoom (its CSS pixels
   * to the frame's). None: no field road (nothing of a field said, every replacement dropped).
   */
  field?: { run<T>(code: string): Promise<T | undefined>; zoom(): number };
}

type Who = { computer: string; window: string };

export interface StreamDeps {
  page(id: string): StreamPage | undefined;
  /** The switch «Browser da altri Computer». */
  enabled(): boolean;
  /** Whether `who` may act on the page aimed in `target` now (browser-remote.ts `check`): a refusal, or null. */
  check(who: Who, target: BrowserTarget): BrowserRemoteRefusal | null;
  /** This Computer's clipboard text now: read only to confirm what the page itself copied (browser-copy-watch.ts). */
  clipboard(): string | Promise<string>;
  /** Text the page copied while `who` held it: offered to that window. */
  copied(pageId: string, text: string, who: Who): void;
  /** A JPEG made smaller (half the pixels, a lower quality) when it does not fit a message. */
  shrink(jpeg: Buffer): Buffer;
  /** The window elsewhere that holds the page now, if one does. */
  holder(pageId: string): Who | null;
  /** The clock, in milliseconds (tests give a fake one): the pacer's round trips. */
  now?(): number;
  /**
   * Where the pace of each viewer is said every `PACE_SAY_MS` while frames are served (one JSON line
   * `t3.pace {…}` each, measures only): the bench's reader of this Computer's side. None: not said.
   */
  pace?(line: string): void;
}

/** How often the pace of each viewer is said (`StreamDeps.pace`). */
export const PACE_SAY_MS = 2000;
/**
 * THE STILL (ms). Chromium's screencast sends a frame only when the page's compositor draws something
 * new: a page that does not change (a document done loading, an error page, a blank tab) gives a viewer
 * that comes to it nothing at all, and a page its own Computer is not drawing (its window covered, the
 * page in the background) gives little or nothing while it does change. So while a page is watched and
 * its screencast is silent the stream takes the page's picture itself (`Page.captureScreenshot`, which
 * draws one whatever the page's state) and sends it as a frame when it differs from the last one taken,
 * or when some viewer has had no frame yet:
 * - `FIRST` after a viewer came;
 * - `AFTER_INPUT` after an input of a window elsewhere reached the page (what it did is seen);
 * - every `CHANGED` while the stills keep differing (the page changes and the screencast says nothing);
 * - then less and less often while nothing changes (`SILENT`, doubled up to `IDLE_MAX`).
 * A screencast frame makes the page «just seen»: no still is taken within `SILENT` of one. Nothing here
 * touches the screencast (no start, no stop, no acknowledgement) nor how the page is drawn. A picture
 * the page does not give within `TAKE` (a page with no renderer yet) is given up, and asked again at
 * the idle pace: one that never answers must not stop the next.
 */
export const STILL = { FIRST: 400, AFTER_INPUT: 120, CHANGED: 200, SILENT: 300, IDLE_MAX: 4000, TAKE: 3000 } as const;

interface Viewer {
  key: string;
  who: Who;
  stream: string;
  socket: Duplex;
  width: number;
  height: number;
  source: Source;
  /**
   * The viewer's messages waiting their turn, applied one after the other in the order they came (a
   * keystroke never overtakes a press): bounded (`INBOX_MAX`), a move waiting merged into the next.
   */
  inbox: unknown[];
  draining: boolean;
  /** The seq of this stream's last input applied (-1: none yet): said with the field. */
  applied: number;
  /** The last field message said to this viewer (to say only a change), or "null" after a `field: null`. */
  fieldSaid?: string;
  /** A composition over a range was refused: the rest of it is too, up to its commit or its cancel. */
  refusing: boolean;
  /** The last copy trail said to this viewer. */
  trailSaid?: string;
  /** The field last said to this viewer was a password's (`secret`): no replacement is tried on it. */
  secret: boolean;
}

interface Source {
  page: StreamPage;
  viewers: Map<string, Viewer>;
  pacer: FramePacer<Frame>;
  running: boolean;
  /** Frames this source has taken from its screencast so far (the last one's id): it only grows, across restarts too. */
  frames: number;
  /** The screencast's size now. */
  side: { width: number; height: number };
  quality: number;
  unlisten?: () => void;
  /** The page's file chooser taken from its dialog while a window elsewhere holds it (the first cut). */
  intercepting: boolean;
  /** The page's document the copy watch was last set in, and the setting under way. */
  copyWatchDocument?: number;
  copyInstalling?: Promise<void>;
  /** The trail of the page's copies since it began to be streamed (counts only: the `copyTrail` message). */
  trail: { installed: number; heard: number; read: number; matched: number; offered: number };
  /** The watch of the page's field while a window elsewhere holds it and streams it (its own mark). */
  fieldWatch?: object;
  /** The still (`STILL`): when the page was last seen (a screencast frame, or a still taken), when the screencast last spoke, the silence waited for now. */
  seenAt: number;
  castAt: number;
  stillWait: number;
  /** The still's timer and when it is due, the last still's digest (a new one is sent when it differs), one being taken. */
  stillTimer?: ReturnType<typeof setTimeout>;
  stillDue?: number;
  stillDigest?: string;
  stilling: boolean;
}

/** In a viewer's inbox: say the field again, after the messages before it. */
const FIELD_TASK = Symbol("field");
/** How long a replacement may take in the page before it counts as not applied (the page checks it too). */
const REPLACE_WITHIN_MS = 800;
const ANSWER_MS = 2000;
const within = <T>(promise: Promise<T>, ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([promise, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))]).finally(() => clearTimeout(timer));
};

/** macOS's bound on a Unix socket's path (`sun_path`, 104 bytes with its end). */
export const SOCKET_PATH_MAX = 103;
const SOCKET_NAME = "b.sock";

/**
 * Windows has no socket files: a named pipe (`\\.\pipe\cadrega-<hash of dir>-<random>`), one per
 * data folder and start, its name new each time so that no other process can have taken it first.
 * Nothing of it is a file: it is never made, made owner-only nor removed, and the token of its first
 * line is what lets a viewer in, as on a socket.
 */
export function pipePlace(dir: string, nonce = randomBytes(6).toString("hex")) {
  return `${PIPES}cadrega-${createHash("sha256").update(dir).digest("hex").slice(0, 16)}-${nonce}-b`;
}
/** Windows's folder of named pipes, `\\.\pipe\`. */
const PIPES = "\\\\.\\pipe\\";
const isPipe = (path: string) => path.startsWith(PIPES);

/**
 * Where the socket lives: in the helper's own data folder (`<dir>/s/b.sock`) when that path fits
 * macOS's bound; else in a short folder of this user's own (`/tmp/cadrega-<uid>-<hash of dir>`), one
 * per data folder. Either is owner-only; the short one is checked to be a real folder of this user's,
 * owner-only, not a link, before use. A path that cannot fit even so is refused in words. On Windows,
 * a named pipe (`pipePlace`).
 */
export async function socketPlace(dir: string, uid = process.getuid?.() ?? 0, short = "/tmp", platform: NodeJS.Platform = process.platform): Promise<string> {
  if (platform === "win32") return pipePlace(dir);
  const own = join(dir, "s");
  if (Buffer.byteLength(join(own, SOCKET_NAME)) <= SOCKET_PATH_MAX) {
    await mkdir(own, { recursive: true, mode: 0o700 });
    await chmod(own, 0o700);
    return join(own, SOCKET_NAME);
  }
  const folder = join(short, `cadrega-${uid}-${createHash("sha256").update(dir).digest("hex").slice(0, 12)}`);
  const path = join(folder, SOCKET_NAME);
  if (Buffer.byteLength(path) > SOCKET_PATH_MAX)
    throw new Error(t("desktop.browserStream.pathTooLong", { path, max: SOCKET_PATH_MAX }));
  await mkdir(folder, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const seen = await lstat(folder);
  if (!seen.isDirectory() || seen.isSymbolicLink() || (process.getuid && seen.uid !== uid) || (seen.mode & 0o077) !== 0)
    throw new Error(t("desktop.browserStream.folderNotPrivate", { folder }));
  return path;
}

const FIRST_LINE_MAX = 4096;
const FIRST_LINE_MS = 5000;
/** A viewer whose socket holds more than this unsent is too slow for even one frame in flight: it ends. */
const SOCKET_BACKLOG_MAX = 4 * 1024 * 1024;
/** A viewer's messages waiting their turn at most (moves merged): past it the stream ends, `overrun`. */
export const INBOX_MAX = 512;
/** A pointer move of the viewer (merged while waiting: only the newest position matters). */
const isMove = (m: unknown) => {
  const input = (m as { t?: unknown; input?: { kind?: unknown; type?: unknown } } | null)?.input;
  return (m as { t?: unknown } | null)?.t === "input" && input?.kind === "mouse" && input.type === "mouseMove";
};

export class BrowserStreams {
  private sources = new Map<string, Source>();
  private viewers = new Set<Viewer>();
  private server?: Server;
  private socketPath?: string;
  readonly token = randomBytes(32).toString("base64url");
  /** For the measures: frames sent, bytes sent. */
  readonly counters = { frames: 0, bytes: 0, dropped: 0, shrunk: 0, overrun: 0, stills: 0 };
  /** The timer that says the pace while frames are served. */
  private paceTimer?: ReturnType<typeof setInterval>;
  constructor(private deps: StreamDeps) {}

  /**
   * The pace of every viewer now (frame-pacer.ts `measures`), read without changing anything: its page,
   * its stream's id (never who it is), its base round trip and the last ones, its window, what went.
   */
  pace(): Array<{ page: string; stream: string } & PaceMeasures> {
    const out: Array<{ page: string; stream: string } & PaceMeasures> = [];
    for (const source of this.sources.values())
      for (const viewer of source.viewers.values()) {
        const m = source.pacer.measures(viewer.key);
        if (m) out.push({ page: source.page.id, stream: viewer.stream, ...m });
      }
    return out;
  }
  /** Said every `PACE_SAY_MS` while some page is streamed, if the helper wants it said. */
  private sayPace() {
    if (!this.deps.pace) return;
    const running = [...this.sources.values()].some((s) => s.running);
    if (!running) {
      if (this.paceTimer) clearInterval(this.paceTimer);
      this.paceTimer = undefined;
      return;
    }
    if (this.paceTimer) return;
    this.paceTimer = setInterval(() => {
      if (![...this.sources.values()].some((s) => s.running)) return this.sayPace();
      for (const m of this.pace()) this.deps.pace?.(`t3.pace ${JSON.stringify(m)}`);
    }, PACE_SAY_MS);
    (this.paceTimer as { unref?: () => void }).unref?.();
  }

  /** Serves the streams on an owner-only socket for `dir` (the helper's own data folder: `socketPlace`). */
  async listen(dir: string, short?: string): Promise<{ socket: string; token: string }> {
    const path = await socketPlace(dir, undefined, short);
    if (!isPipe(path)) await rm(path, { force: true });
    const server = createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => resolve());
    });
    if (!isPipe(path)) await chmod(path, 0o600);
    this.server = server;
    this.socketPath = path;
    return { socket: path, token: this.token };
  }

  /** A connection: its first line opens a stream, or it is closed with no answer. */
  accept(socket: Duplex) {
    let line = Buffer.alloc(0);
    const timer = setTimeout(() => socket.destroy(), FIRST_LINE_MS);
    const first = (chunk: Buffer) => {
      line = Buffer.concat([line, chunk]);
      const end = line.indexOf(0x0a);
      if (end < 0) {
        if (line.length > FIRST_LINE_MAX) close();
        return;
      }
      clearTimeout(timer);
      socket.off("data", first);
      const rest = line.subarray(end + 1);
      let opened: ReturnType<typeof browserStreamOpenSchema.safeParse>;
      try {
        opened = browserStreamOpenSchema.safeParse(JSON.parse(line.subarray(0, end).toString("utf8")));
      } catch {
        return close();
      }
      if (!opened.success || !this.tokenIs(opened.data.token)) return close();
      this.open(socket, opened.data, rest);
    };
    const close = () => {
      clearTimeout(timer);
      socket.destroy();
    };
    socket.on("data", first);
    socket.on("error", () => socket.destroy());
  }

  /** Every stream of that window ends (gone past the grace), or every stream (the switch off). */
  end(who?: Who, reason: Extract<BrowserStreamOut, { t: "end" }>["reason"] = who ? "gone" : "off") {
    for (const viewer of [...this.viewers])
      if (!who || (viewer.who.computer === who.computer && viewer.who.window === who.window)) this.drop(viewer, reason);
  }
  /** The page closed: its streams end. */
  pageClosed(id: string) {
    const source = this.sources.get(id);
    if (source) for (const viewer of [...source.viewers.values()]) this.drop(viewer, "closed");
  }
  async close() {
    this.end(undefined, "off");
    if (this.paceTimer) clearInterval(this.paceTimer);
    this.paceTimer = undefined;
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    if (this.socketPath && !isPipe(this.socketPath)) await rm(this.socketPath, { force: true });
  }

  private tokenIs(token: string) {
    const a = Buffer.from(token);
    const b = Buffer.from(this.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private open(socket: Duplex, opened: ReturnType<typeof browserStreamOpenSchema.parse>, rest: Buffer) {
    const who = { computer: opened.computer, window: opened.window };
    const say = (message: BrowserStreamOut) => this.write(socket, encodeJson(message));
    if (!this.deps.enabled()) {
      say({ t: "end", reason: "off" });
      return void socket.end();
    }
    const page = this.deps.page(opened.pageId);
    if (!page || page.life !== opened.pageLife) {
      say({ t: "end", reason: "closed" });
      return void socket.end();
    }
    const source = this.sourceOf(page);
    const key = `${who.computer}/${who.window}/${opened.stream}`;
    // One connection per viewer: the same stream again replaces the one before.
    const before = source.viewers.get(key);
    if (before) this.drop(before, "replaced");
    const viewer: Viewer = { key, who, stream: opened.stream, socket, width: opened.width, height: opened.height, source, inbox: [], draining: false, applied: -1, refusing: false, secret: false };
    source.viewers.set(key, viewer);
    this.viewers.add(viewer);
    const decoder = new StreamDecoder();
    const heard = (chunk: Buffer) => {
      let messages;
      try {
        messages = decoder.push(chunk);
      } catch {
        return this.drop(viewer, "gone");
      }
      for (const message of messages)
        if (message.kind === "json") this.enqueue(viewer, message.message);
    };
    socket.on("data", heard);
    socket.on("close", () => this.forget(viewer));
    source.pacer.add(key);
    this.restart(source);
    // A viewer that comes to a page that does not change: its one picture soon (`STILL`).
    this.stillIn(source, STILL.FIRST);
    // The holder's stream is told the field at once; its watch runs (already running for another of its streams).
    this.watchField(source);
    if (this.holds(viewer)) this.enqueue(viewer, FIELD_TASK);
    // The copy trail as it is, to a stream of the holder (counts only).
    this.sayTrail(source);
    if (rest.length) heard(rest);
  }

  /**
   * A message of the viewer, after those before it. A pointer move waiting its turn behind a stalled
   * page is replaced by the next move (only the newest position matters; a press, a release, a key,
   * text are never merged). More than `INBOX_MAX` waiting (a page that stopped answering, or a window
   * that floods): the stream ends, `overrun`, nothing of what waited applied.
   */
  private enqueue(viewer: Viewer, message: unknown) {
    const inbox = viewer.inbox;
    const last = inbox.length ? inbox[inbox.length - 1] : undefined;
    if ((isMove(message) && isMove(last)) || (message === FIELD_TASK && last === FIELD_TASK)) inbox[inbox.length - 1] = message;
    else inbox.push(message);
    if (inbox.length > INBOX_MAX) {
      this.counters.overrun++;
      inbox.length = 0;
      return this.drop(viewer, "overrun");
    }
    if (!viewer.draining) void this.drain(viewer);
  }
  private async drain(viewer: Viewer) {
    viewer.draining = true;
    while (viewer.inbox.length && this.viewers.has(viewer)) {
      try {
        const next = viewer.inbox.shift();
        await (next === FIELD_TASK ? this.sayField(viewer) : this.heard(viewer, next));
      } catch {
        // One message's failure never stops the ones after it.
      }
    }
    viewer.draining = false;
  }

  private async heard(viewer: Viewer, raw: unknown) {
    const parsed = browserStreamInSchema.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    const source = viewer.source;
    if (message.t === "ack") return source.pacer.ack(viewer.key, message.frameId);
    if (message.t === "size") {
      viewer.width = message.width;
      viewer.height = message.height;
      return this.restart(source);
    }
    if (message.t === "caret") return this.caret(viewer, message);
    // The holder's input, checked here on every event. First that it aims at the page THIS stream
    // shows: the check below looks the page up by the target's own id, and the input goes to the
    // stream's page, so a target naming another page (one the window holds) would let it act on a
    // page it only watches (the reading of 24 Nov, LB-1).
    const page = source.page;
    const refused = !this.deps.enabled()
      ? "off"
      : message.target.pageId !== page.id
        ? "gone"
        : message.target.pageLife !== page.life
          ? "life"
          : this.deps.check(viewer.who, message.target);
    if (refused) {
      this.counters.dropped++;
      return this.write(viewer.socket, encodeJson({ t: "dropped", seq: message.seq, refused } satisfies BrowserStreamOut));
    }
    const input = message.input;
    const drop = (refused: BrowserRemoteRefusal) => {
      this.counters.dropped++;
      this.write(viewer.socket, encodeJson({ t: "dropped", seq: message.seq, refused } satisfies BrowserStreamOut));
    };
    // A composition over a range cannot be bound to its field and its range in one step (the marked
    // text Chromium sets follows the selection of that moment, which the page may have moved): refused,
    // and so is the rest of that composition up to its commit or its cancel, as this Computer's own
    // shell does (shell-host.ts `surface.compose`). Never an insertion at the caret in its stead.
    if (input.kind === "compose" && (input.replace || viewer.refusing)) {
      viewer.refusing = !!input.text;
      return drop("field");
    }
    if (input.kind === "commit" && input.replace) {
      viewer.refusing = false;
      return this.replace(viewer, message.seq, input, drop);
    }
    if (input.kind === "commit" && viewer.refusing) {
      viewer.refusing = false;
      return drop("field");
    }
    // The page's copy watch in its document now, before a gesture that may copy (a press, a key, the
    // edit copy or cut): set again when the page's document changed.
    if ((input.kind === "mouse" && input.type === "mouseDown") || (input.kind === "key" && input.type === "keyDown") || (input.kind === "edit" && (input.command === "copy" || input.command === "cut")))
      await this.ensureCopyWatch(source);
    const plan = remoteInput(input);
    if (plan.expect) page.expect(plan.expect);
    try {
      for (const call of plan.calls) await page.cdp.send(call.method, call.params);
    } catch {
      // The page went meanwhile: its close ends the stream.
    }
    // A copy or a cut the holder asks: the page's own, heard by its copy watch like any copy of the page.
    if (plan.edit) page.edit(plan.edit);
    viewer.applied = message.seq;
    // What the input did is seen soon even if the page's own Computer is not drawing it (`STILL`); a
    // bare move of the pointer asks for nothing.
    if (!(input.kind === "mouse" && input.type === "mouseMove")) {
      source.seenAt = Date.now();
      source.stillWait = STILL.AFTER_INPUT;
      this.stillIn(source, STILL.AFTER_INPUT);
    }
    // What the input did to the field, said with its seq (a move or a wheel says nothing of a field).
    if (!(input.kind === "wheel" || (input.kind === "mouse" && input.type === "mouseMove") || (input.kind === "key" && input.type === "keyUp"))) await this.sayField(viewer);
  }

  /**
   * A commit that replaces a range: in one step in the page (its field the focused one, the range still
   * holding `was`, the range selected and replaced as typing does), or not at all: dropped `field`.
   */
  private async replace(viewer: Viewer, seq: number, input: { text: string; replace?: [number, number]; field?: number; was?: string }, drop: (r: BrowserRemoteRefusal) => void) {
    const page = viewer.source.page;
    if (!page.field || !input.replace || !input.field || input.was === undefined) return drop("field");
    // A password field: nothing is compared and nothing is told (the page refuses it too, in its own step).
    if (viewer.secret) return drop("field");
    const call = { element: input.field, start: input.replace[0], end: input.replace[1], was: input.was, text: input.text, until: Date.now() + REPLACE_WITHIN_MS };
    const done = await within(page.field.run<boolean>(fieldReplace(call)), ANSWER_MS);
    if (done !== true) return drop("field");
    viewer.applied = seq;
    await this.sayField(viewer);
  }

  /** Whether this viewer's window holds the page now. */
  private holds(viewer: Viewer) {
    const holder = this.deps.holder(viewer.source.page.id);
    return !!holder && holder.computer === viewer.who.computer && holder.window === viewer.who.window && this.deps.enabled();
  }

  /**
   * The held page's field, said to the holder's viewer when it differs from what it was last told (with
   * the seq of its last input applied). A viewer whose window does not hold the page gets nothing of a
   * field: once `field: null` if it was told one before (its hold ended), then nothing.
   */
  private async sayField(viewer: Viewer) {
    const page = viewer.source.page;
    if (!page.field || !this.viewers.has(viewer)) return;
    const say = (message: BrowserStreamOut, said: string) => {
      if (said === viewer.fieldSaid) return;
      viewer.fieldSaid = said;
      this.write(viewer.socket, encodeJson(message));
    };
    const nothing = () => {
      viewer.secret = false;
      if (viewer.fieldSaid !== undefined) say({ t: "field", document: page.document, geometry: page.geometry(), applied: viewer.applied, field: null }, "null");
    };
    if (!this.holds(viewer)) return nothing();
    const raw = await within(page.field.run<unknown>(fieldRead(BROWSER_FIELD_TEXT_MAX)), ANSWER_MS);
    if (raw === undefined || !this.viewers.has(viewer)) return;
    if (!this.holds(viewer)) return nothing();
    const message: BrowserStreamOut = { t: "field", document: page.document, geometry: page.geometry(), applied: viewer.applied, field: toField(raw, page.field.zoom(), BROWSER_FIELD_TEXT_MAX) };
    viewer.secret = message.field?.secret === true;
    say(message, JSON.stringify(message));
  }

  /** The viewer asks where the caret is (and a composition's characters): the holder's only. */
  private async caret(viewer: Viewer, message: { ask: number; composition?: { length: number; caret: number } }) {
    const page = viewer.source.page;
    const answer = (rect: BrowserStreamOut & { t: "caret" }) => this.viewers.has(viewer) && this.write(viewer.socket, encodeJson(rect));
    if (!page.field || !this.holds(viewer)) return answer({ t: "caret", ask: message.ask, rect: null });
    const zoom = page.field.zoom();
    const rect = toRect(await within(page.field.run<unknown>(fieldCaret), ANSWER_MS), zoom);
    let chars: BrowserRect[] | undefined;
    if (message.composition && message.composition.length) {
      const drawn = await within(page.field.run<unknown>(fieldChars(message.composition.length, message.composition.caret)), ANSWER_MS);
      if (Array.isArray(drawn)) chars = drawn.slice(0, message.composition.length).map((r) => toRect(r, zoom) ?? { x: 0, y: 0, width: 0, height: 0 });
    }
    if (!this.holds(viewer)) return answer({ t: "caret", ask: message.ask, rect: null });
    answer({ t: "caret", ask: message.ask, rect, ...(chars ? { chars } : {}) });
  }

  /**
   * While a window elsewhere holds the page and streams it, the page's field is watched: each change
   * (the person's typing there, the page's own scripts) is said to the holder's viewers in turn, after
   * their inputs before it. Stops when nobody elsewhere holds it, or the stream ends.
   */
  private watchField(source: Source) {
    const wanted = source.running && !!source.page.field && [...source.viewers.values()].some((v) => this.holds(v));
    if (!wanted) {
      source.fieldWatch = undefined;
      return;
    }
    if (source.fieldWatch) return;
    const mine = (source.fieldWatch = {});
    const field = source.page.field!;
    void (async () => {
      let version = -1;
      while (source.fieldWatch === mine && source.running) {
        // The page answers within seconds (its script's own timeout); one that navigated never will.
        const next = await within(field.run<number>(fieldSignal(version)), 8000);
        if (source.fieldWatch !== mine) return;
        if (typeof next !== "number") {
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }
        if (next === version) continue;
        version = next;
        for (const viewer of source.viewers.values()) if (this.holds(viewer)) this.enqueue(viewer, FIELD_TASK);
      }
    })();
  }

  /**
   * The page's copy watch said what a trusted copy or cut of the page put on the pasteboard
   * (browser-copy-watch.ts): offered to the window that holds the page now, only if this Computer's
   * pasteboard holds exactly that text (read at once, then twice more within 150 ms while Chromium
   * writes it). Never anything the page did not copy itself: what changed this Computer's pasteboard
   * otherwise (the person here, another app, an agent) is never compared, read for, or offered.
   */
  private async pageCopied(source: Source, payload: unknown) {
    let text: unknown;
    try {
      text = typeof payload === "string" && payload.length <= 1_100_000 ? JSON.parse(payload)?.text : undefined;
    } catch {
      return;
    }
    if (typeof text !== "string" || !text) return;
    this.trail(source, "heard");
    // Line ends and no-break spaces as Chromium writes a selection's plain text (CR LF and U+00A0 as LF and space).
    const plain = (s: string) => s.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
    let last = 0;
    for (const at of COPY_CONFIRM_MS) {
      await new Promise((resolve) => setTimeout(resolve, at - last));
      last = at;
      const holder = this.deps.holder(source.page.id);
      if (!holder || !this.deps.enabled() || this.sources.get(source.page.id) !== source || !source.running) return;
      // A read that does not answer (macOS asking about the pasteboard, say) is not waited for long.
      const now = await within(Promise.resolve(this.deps.clipboard()), COPY_READ_MS);
      if (typeof now !== "string") continue;
      this.trail(source, "read");
      if (plain(now) !== plain(text)) continue;
      this.trail(source, "matched");
      if (!this.stillHolds(source, holder)) return;
      this.deps.copied(source.page.id, now, holder);
      return this.trail(source, "offered");
    }
  }
  /** The window `holder` still holds the page now. */
  private stillHolds(source: Source, holder: { computer: string; window: string }) {
    const now = this.deps.holder(source.page.id);
    return !!now && now.computer === holder.computer && now.window === holder.window && this.deps.enabled();
  }

  /** One more of a stage of the page's copies, said to its holder's streams. */
  private trail(source: Source, stage: keyof Source["trail"]) {
    source.trail[stage]++;
    this.sayTrail(source);
  }
  /** The copy trail, to each stream of the window holding the page, when it changed for that stream. */
  private sayTrail(source: Source) {
    const message: BrowserStreamOut = { t: "copyTrail", ...source.trail };
    const said = JSON.stringify(message);
    for (const viewer of source.viewers.values()) {
      if (!this.holds(viewer) || viewer.trailSaid === said) continue;
      viewer.trailSaid = said;
      this.write(viewer.socket, encodeJson(message));
    }
  }

  /**
   * The copy watch in the page's document now (browser-copy-watch.ts), set explicitly: the watch's
   * world made in the main frame (Page.createIsolatedWorld), the binding added to THAT context by its id,
   * the watch evaluated there. A binding added by the world's name alone reaches a world made after it
   * only while the Runtime domain is enabled, which it never is here (a page can notice it): a page
   * loaded before its stream began then had a watch with nothing to call (the copy scene of 24 Nov).
   * Set once per document; a new document (a navigation) has it set again before the holder's next
   * gesture. Frames of other sites are not watched.
   */
  private ensureCopyWatch(source: Source): Promise<void> {
    const page = source.page;
    if (!source.running || source.copyWatchDocument === page.document) return Promise.resolve();
    if (source.copyInstalling) return source.copyInstalling;
    const document = page.document;
    // One setting at a time (the call above returns the one under way); `done` when it ended already,
    // the protocol throwing at once, so that none is left standing as «under way».
    let done = false;
    const setting = (async () => {
      try {
        const tree = (await page.cdp.send("Page.getFrameTree")) as { frameTree?: { frame?: { id?: unknown } } } | undefined;
        const frameId = tree?.frameTree?.frame?.id;
        if (typeof frameId !== "string") return;
        const world = (await page.cdp.send("Page.createIsolatedWorld", { frameId, worldName: COPY_WORLD })) as { executionContextId?: unknown } | undefined;
        const contextId = world?.executionContextId;
        if (typeof contextId !== "number") return;
        await page.cdp.send("Runtime.addBinding", { name: COPY_BINDING, executionContextId: contextId });
        const ran = (await page.cdp.send("Runtime.evaluate", { expression: COPY_SCRIPT, contextId, returnByValue: true })) as { result?: { value?: unknown } } | undefined;
        if (ran?.result?.value !== true || !source.running || page.document !== document) return;
        source.copyWatchDocument = document;
        this.trail(source, "installed");
      } catch {
        // The page went, or did not answer: set again before the holder's next gesture.
      } finally {
        done = true;
        source.copyInstalling = undefined;
      }
    })();
    if (!done) source.copyInstalling = setting;
    return setting;
  }

  private sourceOf(page: StreamPage): Source {
    const had = this.sources.get(page.id);
    if (had && had.page.life === page.life) return had;
    if (had) this.stop(had);
    const source: Source = {
      page,
      viewers: new Map(),
      running: false,
      frames: 0,
      side: { width: 0, height: 0 },
      quality: BROWSER_FRAME_QUALITY,
      intercepting: false,
      trail: { installed: 0, heard: 0, read: 0, matched: 0, offered: 0 },
      seenAt: 0,
      castAt: 0,
      stillWait: STILL.SILENT,
      stilling: false,
      pacer: new FramePacer<Frame>({
        idOf: (frame) => frame.id,
        // The bytes in flight (the pacer's bound) and the round trips' clock.
        bytesOf: (frame) => frame.jpeg.length,
        ...(this.deps.now ? { now: this.deps.now } : {}),
        send: (key, frame) => this.send(source, key, frame),
        // A still is the stream's own: nothing of it is acknowledged to the screencast.
        ackSource: (frame) => {
          if (frame.session !== null) void page.cdp.send("Page.screencastFrameAck", { sessionId: frame.session }).catch(() => {});
        },
        idle: () => this.stop(source),
      }),
    };
    this.sources.set(page.id, source);
    return source;
  }

  /** The screencast at the largest size its viewers show (capped), started or started again. */
  private restart(source: Source) {
    if (!source.viewers.size) return;
    let width = 0,
      height = 0;
    for (const v of source.viewers.values()) {
      width = Math.max(width, v.width);
      height = Math.max(height, v.height);
    }
    const scale = Math.min(1, BROWSER_FRAME_MAX_SIDE / Math.max(width, height, 1));
    const side = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    if (source.running && side.width === source.side.width && side.height === source.side.height) return;
    source.side = side;
    const page = source.page;
    if (!source.running) {
      source.running = true;
      source.seenAt = Date.now();
      source.castAt = 0;
      source.stillWait = STILL.SILENT;
      source.stillDigest = undefined;
      this.sayPace();
      page.visible.hold();
      source.unlisten = page.cdp.on((method, params) => {
        if (method === "Page.fileChooserOpened" && source.running) return this.chooser(source, params?.mode === "selectMultiple");
        if (method === "Runtime.bindingCalled" && params?.name === COPY_BINDING && source.running) return void this.pageCopied(source, params.payload);
        if (method !== "Page.screencastFrame" || !source.running) return;
        // The screencast speaks: the page is just seen, and no still is due within `STILL.SILENT`.
        source.castAt = source.seenAt = Date.now();
        source.stillWait = STILL.SILENT;
        const jpeg = Buffer.from(params.data, "base64");
        source.pacer.offer({
          id: ++source.frames,
          session: params.sessionId,
          jpeg,
          css: { width: params.metadata?.deviceWidth ?? 0, height: params.metadata?.deviceHeight ?? 0 },
          document: page.document,
          geometry: page.geometry(),
        });
      });
    }
    this.intercept(source);
    void this.ensureCopyWatch(source);
    this.watchField(source);
    void page.cdp
      .send("Page.startScreencast", { format: "jpeg", quality: source.quality, maxWidth: side.width, maxHeight: side.height, everyNthFrame: 1 })
      .catch(() => {});
    this.stillIn(source, STILL.FIRST);
  }

  /** The page's still looked at again in `wait` ms (a sooner look replaces a later one; one timer a page). */
  private stillIn(source: Source, wait: number) {
    if (!source.running) return;
    const due = Date.now() + Math.max(0, wait);
    if (source.stillTimer && source.stillDue !== undefined && source.stillDue <= due) return;
    clearTimeout(source.stillTimer);
    source.stillDue = due;
    source.stillTimer = setTimeout(() => {
      source.stillTimer = undefined;
      source.stillDue = undefined;
      void this.still(source);
    }, Math.max(0, wait));
    (source.stillTimer as { unref?: () => void }).unref?.();
  }
  /**
   * The still (`STILL`): taken when some viewer has had no frame yet, or when the page was last seen
   * `stillWait` ago; sent when it differs from the last one taken, or to a viewer with no frame yet;
   * looked at again sooner while the page changes, later and later while it does not.
   */
  private async still(source: Source) {
    if (!source.running || !source.viewers.size) return;
    const first = () => [...source.viewers.keys()].some((key) => source.pacer.measures(key)?.sent === 0);
    const started = Date.now();
    const due = source.seenAt + source.stillWait;
    if (!first() && started < due) return this.stillIn(source, due - started);
    if (source.stilling) return;
    source.stilling = true;
    const page = source.page;
    let wait: number = STILL.IDLE_MAX;
    try {
      const [shot, metrics] = ((await within(
        Promise.all([page.cdp.send("Page.captureScreenshot", { format: "jpeg", quality: source.quality }), page.cdp.send("Page.getLayoutMetrics")]),
        STILL.TAKE,
      )) ?? []) as [{ data?: string } | undefined, { cssVisualViewport?: { clientWidth?: number; clientHeight?: number } } | undefined];
      if (!shot?.data || !source.running) return;
      // The screencast spoke while the picture was being taken: its frame is the newer one.
      if (source.castAt >= started && !first()) return;
      const jpeg = Buffer.from(shot.data, "base64");
      const digest = createHash("sha1").update(jpeg).digest("base64");
      const changed = digest !== source.stillDigest;
      source.stillDigest = digest;
      if (changed || first()) {
        const css = { width: Math.round(metrics?.cssVisualViewport?.clientWidth ?? 0), height: Math.round(metrics?.cssVisualViewport?.clientHeight ?? 0) };
        this.counters.stills++;
        source.pacer.offer({ id: ++source.frames, session: null, jpeg, css, document: page.document, geometry: page.geometry() });
      }
      wait = changed ? STILL.CHANGED : Math.min(Math.max(source.stillWait, STILL.SILENT) * 2, STILL.IDLE_MAX);
    } catch {
      // The page went, or could not be pictured now: looked at again at the idle pace.
    } finally {
      source.stilling = false;
      if (source.running) {
        // A screencast frame meanwhile set its own wait: kept. Else the page is seen now, and waits as decided.
        if (source.castAt < started) {
          source.seenAt = Date.now();
          source.stillWait = wait;
        }
        this.stillIn(source, source.stillWait);
      }
    }
  }

  /**
   * The first cut of the file chooser: while a window elsewhere holds a watched page, the page's file
   * chooser opens no dialog on this Computer (nobody may be there); the holder is told to choose the
   * file here. Held by nobody elsewhere, the chooser is the person here's, as today.
   */
  private intercept(source: Source) {
    const want = !!this.deps.holder(source.page.id);
    if (!source.running || want === source.intercepting) return;
    source.intercepting = want;
    void source.page.cdp.send("Page.setInterceptFileChooserDialog", { enabled: want }).catch(() => {});
  }
  private chooser(source: Source, multiple: boolean) {
    for (const viewer of source.viewers.values())
      if (this.holds(viewer)) this.write(viewer.socket, encodeJson({ t: "chooser", ...(multiple ? { multiple } : {}) } satisfies BrowserStreamOut));
  }
  /**
   * The holders changed (a take, a release, the person here): each watched page's chooser follows, its
   * field watched or not, and each viewer told the field (the new holder's), or `null` once (no longer).
   */
  holdersChanged() {
    for (const source of this.sources.values()) {
      this.intercept(source);
      this.watchField(source);
      for (const viewer of source.viewers.values()) if (this.holds(viewer) || viewer.fieldSaid !== undefined) this.enqueue(viewer, FIELD_TASK);
      this.sayTrail(source);
    }
  }
  private stop(source: Source) {
    if (this.sources.get(source.page.id) === source) this.sources.delete(source.page.id);
    if (!source.running) return;
    source.fieldWatch = undefined;
    source.copyWatchDocument = undefined;
    clearTimeout(source.stillTimer);
    source.stillTimer = undefined;
    source.stillDue = undefined;
    queueMicrotask(() => this.sayPace());
    // The binding is no longer listened to (the document keeps a watch that says nothing anybody
    // hears); a stream begun again sets the watch again.
    void source.page.cdp.send("Runtime.removeBinding", { name: COPY_BINDING }).catch(() => {});
    if (source.intercepting) void source.page.cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
    source.intercepting = false;
    source.running = false;
    source.unlisten?.();
    void source.page.cdp.send("Page.stopScreencast").catch(() => {});
    source.page.visible.release();
  }

  private send(source: Source, key: string, frame: Frame) {
    const viewer = source.viewers.get(key);
    if (!viewer) return;
    let jpeg = frame.jpeg;
    let message: Buffer | null = null;
    for (let tries = 0; tries < 4; tries++) {
      const header: BrowserFrameHeader = {
        stream: viewer.stream,
        frameId: frame.id,
        pageId: source.page.id,
        pageLife: source.page.life,
        document: frame.document,
        geometry: frame.geometry,
        css: frame.css,
        image: jpegSize(jpeg) ?? { width: 0, height: 0 },
        cursor: source.page.cursor(),
      };
      message = encodeFrame(header, jpeg);
      if (message) break;
      // Too big for one message (the relay's frame is 1 MiB): made smaller, never dropped in silence.
      this.counters.shrunk++;
      jpeg = this.deps.shrink(jpeg);
    }
    if (!message) return this.drop(viewer, "gone");
    this.counters.frames++;
    this.counters.bytes += message.length;
    this.write(viewer.socket, message);
  }

  private write(socket: Duplex, bytes: Buffer) {
    if (socket.destroyed) return;
    socket.write(bytes);
    if ((socket as Socket).writableLength > SOCKET_BACKLOG_MAX) socket.destroy();
  }

  private drop(viewer: Viewer, reason: Extract<BrowserStreamOut, { t: "end" }>["reason"]) {
    if (!this.viewers.has(viewer)) return;
    this.write(viewer.socket, encodeJson({ t: "end", reason } satisfies BrowserStreamOut));
    viewer.socket.end();
    this.forget(viewer);
  }

  private forget(viewer: Viewer) {
    if (!this.viewers.delete(viewer)) return;
    const source = viewer.source;
    if (source.viewers.get(viewer.key) === viewer) source.viewers.delete(viewer.key);
    source.pacer.remove(viewer.key);
    if (source.viewers.size) this.restart(source);
  }
}
