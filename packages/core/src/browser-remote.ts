import { t } from "@cadrega/i18n";
import { closeSync, constants as fsConstants, createReadStream, fstatSync, lstatSync, openSync, realpathSync } from "node:fs";
import { connect as netConnect, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { randomUUID } from "node:crypto";
import {
  BROWSER_DOOR_COMMANDS,
  BROWSER_DOOR_SCHEMAS,
  BROWSER_DOWNLOAD_MAX,
  BROWSER_DOWNLOAD_NAME_HEADER,
  BROWSER_DOWNLOADS_MAX,
  BROWSER_REFUSALS,
  BROWSER_REMOTE_GRACE_MS,
  BROWSER_STREAM_HEADER,
  BROWSER_STREAM_REFUSAL,
  BROWSER_STREAMS_MAX,
  BROWSER_STREAMS_PER_COMPUTER,
  BrowserRefusal,
  COMPUTER_ID,
  PEER_HEADER,
  SELF_HEADER,
  WINDOW_HEADER,
  browserPageStateSchema,
  decodePageOpen,
  type BrowserAccess,
  type BrowserHolder,
  type BrowserPageState,
  type BrowserPush,
  type BrowserRefusalCode,
  type BrowserRemoteOp,
  type BrowserSeenState,
  type EnvironmentSnapshot,
} from "@cadrega/contracts";
import { readConnectSettings, thisMacName } from "../../connect/src/app-files";
import { localSocket } from "../../shared/src/local-socket";

/**
 * Delivery 3, THE CORE'S SIDE of another Computer's browser (docs/connect.md, «Il browser di un
 * altro Computer»): the door's commands (browser-door.ts) and the page's own stream, for windows on
 * paired Computers, decided HERE at each use, then handed to this Computer's own helper, which owns
 * the pages and decides the hold where they live (browser-remote.ts: `browser.remote` on the desktop
 * link; the picture on its own local socket).
 *
 * The checks, in order, at every use: who asks (the paired Computer's key, added by this Computer's
 * host from the channel's identity, and the asking window's session, added by its door; never a
 * command's field); the switch «Browser da altri Computer» (connect/settings.json, off by default:
 * read at each use); the page belonging to a chat of THIS Computer that the windows' own list offers
 * and that is no Bot's (`chatOffered`; then asked of the helper, which alone knows its live pages);
 * for «Apri» a server's port held NOW by a resource of that chat (the terminal
 * service's own list); then the helper's own checks (life, document, geometry, generation, holder).
 *
 * Bounds: at most `BROWSER_STREAMS_MAX` pictures (`BROWSER_STREAMS_PER_COMPUTER` of them for one paired
 * Computer's windows) and `BROWSER_DOWNLOADS_MAX` downloads at once; a
 * picture is spliced byte for byte between the channel's stream and the helper's socket (back-pressure
 * both ways: one frame in flight is the helper's, paced by the viewer's acks; a viewer that stops
 * acknowledging stops only its own stream); a download is a regular file under `BROWSER_DOWNLOAD_MAX`,
 * read with back-pressure. A copy's text stays here for its holder alone (`browser.clipboard`) while
 * it holds that page, bounded; the push, to that window alone, says only that there is one. The
 * switch turned off ends every stream at once and forgets every copy.
 */

/** The core's own upgrade path a page's stream comes by, from this Computer's host only (the remote credential). */
export const BROWSER_CORE_PATH = "/browser-page";

/** Who asks, as this core names it to its helper (browser-remote.ts's asker). */
export interface BrowserAsker {
  computer: string;
  window: string;
}
/** The asker of a request forwarded by this Computer's host, from its headers, or null. */
export function askerOf(headers: IncomingMessage["headers"]): BrowserAsker | null {
  const computer = headers[PEER_HEADER];
  const window = headers[WINDOW_HEADER];
  if (typeof computer !== "string" || !COMPUTER_ID.test(computer)) return null;
  if (typeof window !== "string" || !/^[A-Za-z0-9_.:-]{1,200}$/.test(window)) return null;
  return { computer, window };
}

/** Delivery 4: the paired Computer that asks, by the pin this Computer's host stamped, or undefined. */
export function peerOf(headers: IncomingMessage["headers"]): string | undefined {
  const computer = headers[PEER_HEADER];
  return typeof computer === "string" && COMPUTER_ID.test(computer) ? computer : undefined;
}

/** Delivery 4 (D3): THIS Computer's own pin as its host stamps it (bot-door.ts `SELF_HEADER`), or undefined. */
export function selfOf(headers: IncomingMessage["headers"]): string | undefined {
  const pin = headers[SELF_HEADER];
  return typeof pin === "string" && COMPUTER_ID.test(pin) ? pin : undefined;
}

/** Whether that holder is that window elsewhere (a window that did not say who it is holds nothing). */
export function isHolder(holder: BrowserHolder | undefined, asker: BrowserAsker | null): boolean {
  return holder?.kind === "remote" && !!asker && holder.computer === asker.computer && holder.window === asker.window;
}

/**
 * A page's state as THAT window elsewhere may see it (browser-door.ts `browserSeenHolderSchema`): a
 * window elsewhere holding the page is named in full to itself alone; to any other window, of its
 * Computer or another, or to one that did not say who it is, it is `{kind: "remote"}`: «held from
 * elsewhere», without the Computer's key or the window.
 */
export function seenBy(state: BrowserPageState, asker: BrowserAsker | null): BrowserSeenState {
  if (state.holder.kind !== "remote" || isHolder(state.holder, asker)) return state;
  return { ...state, holder: { kind: "remote" } };
}

interface LinkLike {
  readonly up?: boolean;
  send(message: object): Promise<void>;
  onMessage(listener: (message: any) => void): void;
  onDown?(listener: () => void): void;
}

export interface BrowserRemoteOptions {
  dataDir: string;
  /** The desktop link to this Computer's own helper (none: no browser here, every command `unavailable`). */
  link?: LinkLike;
  /**
   * To the windows elsewhere: called once per remote client of the events stream with ITS asker
   * (null: a client that did not say who it is), which gets what `pushFor` gives it, or nothing (null).
   */
  broadcast(pushFor: (asker: BrowserAsker | null) => BrowserPush | null): void;
  /** This chat's resources as its terminal service lists them now. */
  environment(conversationId: string): Promise<EnvironmentSnapshot>;
  /**
   * A chat whose pages a window elsewhere may reach (engine.ts `chatForBrowser`): one the windows'
   * own list of this Computer's chats offers, and no Bot's. Every command, the page's stream and every
   * push of a page ask it.
   */
  chatOffered(conversationId: string): boolean;
  /** How long the helper has to answer (tests give less). */
  answerWithin?: number;
  /** How long a window's command session may be gone before its streams end (the helper's hold grace). */
  graceMs?: number;
  /**
   * The folder this Computer's helper downloads into (powers.ts `startDownload`: Electron's
   * `downloads` path, the person's Downloads; a download it could not move there stays in a staging
   * folder inside it). A download's file anywhere else is refused. Tests give their own.
   */
  downloadsDir?: string;
  log?(line: string): void;
}

function words(code: BrowserRefusalCode, name: string): string {
  switch (code) {
    case "off": return t("core.browserRemote.off", { name });
    case "gone": return t("core.browserRemote.gone");
    case "life": return t("core.browserRemote.life");
    case "document": return t("core.browserRemote.document");
    case "geometry": return t("core.browserRemote.geometry");
    case "control": return t("core.browserRemote.control");
    case "held": return t("core.browserRemote.held");
    case "notHolder": return t("core.browserRemote.notHolder");
    case "url": return t("core.browserRemote.url");
    case "download": return t("core.browserRemote.download");
    case "field": return t("core.browserRemote.field");
    case "port": return t("core.browserRemote.port");
    case "busy": return t("core.browserRemote.busy");
    case "unavailable": return t("core.browserRemote.unavailable", { name });
  }
}

type Stream = { asker: BrowserAsker; kind: "picture" | "download"; end(): void };

/** Copied texts kept at once, all windows together, and their characters together: past them, the oldest go. */
export const BROWSER_COPIES_MAX = 32;
export const BROWSER_COPIES_MAX_CHARS = 4_000_000;
const whoOf = (asker: BrowserAsker) => `${asker.computer}/${asker.window}`;

/**
 * A download's file, opened for reading as it is NOW, or undefined: inside `folder`, the name itself
 * never a link (opened with no-follow, and without waiting on a pipe), then the OPEN file checked (a
 * regular file within `BROWSER_DOWNLOAD_MAX`) and found again at that name inside the folder (the same
 * device and inode: a folder on the way swapped for a link around the open is caught). What is sent is
 * read from that descriptor, whatever the name points to afterwards.
 */
export function openDownload(path: string, folder: string): { fd: number; size: number } | undefined {
  if (!isAbsolute(path)) return undefined;
  let root: string;
  try {
    root = realpathSync(folder);
  } catch {
    return undefined;
  }
  const inside = () => {
    try {
      const at = realpathSync(dirname(path));
      return at === root || at.startsWith(root.endsWith(sep) ? root : root + sep);
    } catch {
      return false;
    }
  };
  if (!inside()) return undefined;
  let fd: number;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const open = fstatSync(fd);
    const named = lstatSync(path);
    if (open.isFile() && open.size <= BROWSER_DOWNLOAD_MAX && named.isFile() && named.dev === open.dev && named.ino === open.ino && inside()) return { fd, size: open.size };
  } catch {
    // Gone or changed under the check: refused below.
  }
  closeSync(fd);
  return undefined;
}

export class BrowserRemoteService {
  private readonly pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  private sockets: { socket: string; token: string } | undefined;
  private readonly streams = new Set<Stream>();
  /**
   * The last copied text per holder and page, for that holder alone, while it holds that page: gone
   * when the hold ends (a state naming another holder, the page closed, its «Rilascia»), at the end of
   * that window's grace and when the switch is off; at most `BROWSER_COPIES_MAX` texts and
   * `BROWSER_COPIES_MAX_CHARS` characters together (the oldest go first).
   */
  private readonly copied = new Map<string, { who: string; pageId: string; text: string }>();
  private copiedChars = 0;
  /** Which chat each live page is of, as the helper last said. */
  private readonly chats = new Map<string, string>();
  /** The windows whose command session is here now, and the timers of those gone. */
  private readonly present = new Map<string, number>();
  private readonly away = new Map<string, NodeJS.Timeout>();
  private allowedRead?: { at: number; value: Promise<boolean> };
  private lastAllowed?: boolean;

  constructor(private readonly options: BrowserRemoteOptions) {
    options.link?.onMessage((message) => this.heard(message));
    options.link?.onDown?.(() => {
      this.sockets = undefined;
      for (const [id, waiting] of this.pending) {
        clearTimeout(waiting.timer);
        waiting.reject(new BrowserRefusal("unavailable", "unavailable"));
        this.pending.delete(id);
      }
    });
  }

  /** The switch, read at each use (coalesced for a quarter of a second). */
  allowed(): Promise<boolean> {
    const now = Date.now();
    if (!this.allowedRead || now - this.allowedRead.at > 250)
      this.allowedRead = { at: now, value: readConnectSettings(this.options.dataDir).then((s) => s.browserFromOthers === true, () => false) };
    return this.allowedRead.value;
  }
  private async refusal(code: BrowserRefusalCode) {
    return new BrowserRefusal(code, words(code, await thisMacName(this.options.dataDir).catch(() => "quel Computer")));
  }
  async access(): Promise<BrowserAccess> {
    const name = await thisMacName(this.options.dataDir).catch(() => "quel Computer");
    return { allowed: await this.allowed(), setOn: `Su ${name}: Impostazioni › Computer › Browser da altri Computer` };
  }

  /**
   * The switch may have changed (its page said so, or a use found it so): said to the windows; off,
   * every stream ends now (the helper drops the holds from elsewhere itself: it wrote the switch).
   */
  async switchChanged() {
    this.allowedRead = undefined;
    const allowed = await this.allowed();
    if (!allowed) {
      for (const stream of [...this.streams]) stream.end();
      this.dropCopies(() => true);
    }
    if (allowed !== this.lastAllowed) {
      this.lastAllowed = allowed;
      const access = await this.access();
      this.options.broadcast(() => ({ type: "browserAccess", access }));
    }
  }

  private keepCopy(holder: BrowserAsker, pageId: string, text: string) {
    const who = whoOf(holder);
    this.dropCopies((copy) => copy.who === who && copy.pageId === pageId);
    this.copied.set(`${who}\n${pageId}`, { who, pageId, text });
    this.copiedChars += text.length;
    for (const [key, copy] of this.copied) {
      if (this.copied.size <= BROWSER_COPIES_MAX && this.copiedChars <= BROWSER_COPIES_MAX_CHARS) break;
      this.copied.delete(key);
      this.copiedChars -= copy.text.length;
    }
  }
  private dropCopies(which: (copy: { who: string; pageId: string }) => boolean) {
    for (const [key, copy] of this.copied)
      if (which(copy)) {
        this.copied.delete(key);
        this.copiedChars -= copy.text.length;
      }
  }

  private heard(message: { type?: unknown } & Record<string, unknown>) {
    switch (message?.type) {
      case "browser.remoteReply": {
        const waiting = typeof message.id === "string" ? this.pending.get(message.id) : undefined;
        if (!waiting) return;
        clearTimeout(waiting.timer);
        this.pending.delete(message.id as string);
        if (typeof message.refused === "string") {
          const code = (BROWSER_REFUSALS as readonly string[]).includes(message.refused) ? (message.refused as BrowserRefusalCode) : "unavailable";
          return waiting.reject(new BrowserRefusal(code, typeof message.error === "string" ? message.error.slice(0, 400) : code));
        }
        return waiting.resolve(message.result);
      }
      case "browser.pageState": {
        const parsed = browserPageStateSchema.safeParse(message.state);
        if (!parsed.success) return;
        if (parsed.data.closed) this.chats.delete(parsed.data.pageId);
        else this.chats.set(parsed.data.pageId, parsed.data.conversationId);
        // A hold ended (another holder, or the page closed): its copy goes with it.
        const holding = parsed.data.holder.kind === "remote" && !parsed.data.closed ? whoOf(parsed.data.holder) : undefined;
        this.dropCopies((copy) => copy.pageId === parsed.data.pageId && copy.who !== holding);
        // A page of a chat the windows are not offered (a Bot's) is said to none of them.
        if (!this.options.chatOffered(parsed.data.conversationId)) return;
        // To every window, the holder as each may see it (`seenBy`).
        void this.allowed().then((allowed) => allowed && this.options.broadcast((asker) => ({ type: "browserState", state: seenBy(parsed.data, asker) })));
        return;
      }
      case "browser.copied": {
        const holder = message.holder as BrowserHolder | undefined;
        if (holder?.kind !== "remote" || typeof message.pageId !== "string" || typeof message.text !== "string") return;
        const conversationId = this.chats.get(message.pageId);
        if (!conversationId || !this.options.chatOffered(conversationId)) return;
        const pageId = message.pageId,
          text = message.text.slice(0, 1_000_000);
        const push: BrowserPush = { type: "browserCopied", conversationId, pageId, holder };
        // Kept now, in the order the helper speaks (a state that ends the hold, heard next, takes it);
        // forgotten if the switch is off; said to the holding window alone.
        this.keepCopy(holder, pageId, text);
        void this.allowed().then((allowed) => {
          if (!allowed) return this.dropCopies(() => true);
          this.options.broadcast((asker) => (isHolder(holder, asker) ? push : null));
        });
        return;
      }
      case "browser.download": {
        const holder = message.holder as BrowserHolder | undefined;
        const conversationId = typeof message.pageId === "string" ? this.chats.get(message.pageId) : undefined;
        // Only a download of a page held from elsewhere is said, and only to the holding window.
        if (holder?.kind !== "remote" || !conversationId || !this.options.chatOffered(conversationId) || typeof message.downloadId !== "string" || typeof message.name !== "string") return;
        const size = typeof message.size === "number" ? message.size : null;
        const push: BrowserPush = { type: "browserDownload", conversationId, downloadId: message.downloadId, pageId: message.pageId as string, name: message.name.slice(0, 1024), size, done: message.done === true, holder };
        void this.allowed().then((allowed) => allowed && this.options.broadcast((asker) => (isHolder(holder, asker) ? push : null)));
        return;
      }
      case "browser.streams":
        if (typeof message.socket === "string" && typeof message.token === "string") this.sockets = { socket: message.socket, token: message.token };
        return;
    }
  }

  /** One request to the helper, answered or refused within its time. */
  private ask(request: BrowserRemoteOp): Promise<any> {
    const link = this.options.link;
    if (!link) return this.refusal("unavailable").then((e) => Promise.reject(e));
    // A disconnected helper has no page holds. Presence changes during ordinary remote
    // chat must not start a helper merely to announce that a window came or went.
    if (link.up === false && (request.op === "gone" || request.op === "back.window")) return Promise.resolve();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        void this.refusal("unavailable").then(reject);
      }, this.options.answerWithin ?? 10_000);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      link.send({ type: "browser.remote", id, request }).catch(() => {
        clearTimeout(timer);
        this.pending.delete(id);
        void this.refusal("unavailable").then(reject);
      });
    });
  }

  /** The page, if it is a live page of that chat of this Computer (the helper's word); else `gone`. */
  private async pageOf(conversationId: string, pageId: string): Promise<BrowserPageState> {
    if (!this.options.chatOffered(conversationId)) throw await this.refusal("gone");
    const answer = (await this.ask({ op: "state", conversationId, pageId })) as { states?: unknown };
    const states = Array.isArray(answer?.states) ? answer.states.map((s) => browserPageStateSchema.safeParse(s)).flatMap((r) => (r.success ? [r.data] : [])) : [];
    const page = states.find((s) => s.pageId === pageId && s.conversationId === conversationId && !s.closed);
    if (!page) throw await this.refusal("gone");
    return page;
  }

  /**
   * A command of the door (browser-door.ts), for a window elsewhere: checked here, then the helper's.
   * Refusals are `BrowserRefusal`s (403 with their code and words).
   */
  async command(raw: { method: string }, asker: BrowserAsker | null): Promise<unknown> {
    if (!(BROWSER_DOOR_COMMANDS as readonly string[]).includes(raw.method)) throw new Error("Not a browser command");
    const parsed = BROWSER_DOOR_SCHEMAS[raw.method as keyof typeof BROWSER_DOOR_SCHEMAS].safeParse(raw);
    if (!parsed.success) throw new Error(`${raw.method}: its fields are not these`);
    const cmd = parsed.data as any;
    if (cmd.method === "browser.access") return this.access();
    if (!(await this.allowed())) throw await this.refusal("off");
    if (!asker) throw await this.refusal("unavailable");
    const who = { computer: asker.computer, window: asker.window };
    // Every answer names the holder as this window may see it (`seenBy`), and who asked (`you`).
    const state = (answer: any) => {
      const parsedState = browserPageStateSchema.safeParse(answer?.state);
      if (!parsedState.success) throw new BrowserRefusal("unavailable", "unavailable");
      return { state: seenBy(parsedState.data, who), you: who };
    };
    switch (cmd.method) {
      case "browser.state": {
        if (!this.options.chatOffered(cmd.conversationId)) throw await this.refusal("gone");
        const answer = (await this.ask({ op: "state", conversationId: cmd.conversationId, ...(cmd.pageId ? { pageId: cmd.pageId } : {}) })) as { states?: unknown };
        const states = (Array.isArray(answer?.states) ? answer.states : [])
          .map((s) => browserPageStateSchema.safeParse(s))
          .flatMap((r) => (r.success && r.data.conversationId === cmd.conversationId ? [r.data] : []));
        for (const s of states) this.chats.set(s.pageId, s.conversationId);
        return { states: states.map((s) => seenBy(s, who)), you: who };
      }
      case "browser.take":
      case "browser.release": {
        await this.pageOf(cmd.conversationId, cmd.pageId);
        const answer = state(await this.ask({ op: cmd.method === "browser.take" ? "take" : "release", ...who, pageId: cmd.pageId, pageLife: cmd.pageLife, controlGeneration: cmd.controlGeneration }));
        // Released: that window's copy of the page goes now (the state that follows says it too).
        if (cmd.method === "browser.release") this.dropCopies((copy) => copy.who === whoOf(who) && copy.pageId === cmd.pageId);
        else this.unattended(who);
        return answer;
      }
      case "browser.navigate":
        await this.pageOf(cmd.conversationId, cmd.target.pageId);
        return state(await this.ask({ op: "navigate", ...who, target: cmd.target, url: cmd.url }));
      case "browser.back":
      case "browser.forward":
      case "browser.reload":
        await this.pageOf(cmd.conversationId, cmd.target.pageId);
        return state(await this.ask({ op: cmd.method.slice("browser.".length), ...who, target: cmd.target } as BrowserRemoteOp));
      case "browser.close":
      case "browser.paste":
        await this.pageOf(cmd.conversationId, cmd.target.pageId);
        await this.ask(cmd.method === "browser.close" ? { op: "close", ...who, target: cmd.target } : { op: "paste", ...who, target: cmd.target, text: cmd.text });
        return { done: true };
      case "browser.openServer": {
        if (!this.options.chatOffered(cmd.conversationId)) throw await this.refusal("gone");
        // The resource is that chat's and holds that port NOW, as its terminal service lists it.
        const snapshot = await this.options.environment(cmd.conversationId).catch(() => undefined);
        // Its last discovery failed (lsof or ps): the list is an older scan's, no proof of a port held NOW.
        if (!snapshot || snapshot.discoveryError) throw await this.refusal("port");
        const resource = snapshot.resources.find((r) => r.id === cmd.resourceId && r.conversationId === cmd.conversationId && r.status === "running");
        if (!resource || !resource.ports.includes(cmd.port)) throw await this.refusal("port");
        const answer = state(await this.ask({ op: "open", ...who, conversationId: cmd.conversationId, port: cmd.port, requestId: cmd.requestId }));
        // The tab made is held by the asker.
        this.unattended(who);
        return answer;
      }
      case "browser.clipboard": {
        await this.pageOf(cmd.conversationId, cmd.pageId);
        return { text: this.copied.get(`${whoOf(asker)}\n${cmd.pageId}`)?.text ?? null };
      }
    }
    throw new Error("Not a browser command");
  }

  /**
   * A window's command session arrived or went (the events stream of a remote client with its
   * asker): told to the helper (its hold grace); gone past the grace, that window's streams end.
   */
  presence(asker: BrowserAsker | null, here: boolean) {
    if (!asker) return;
    const key = whoOf(asker);
    const count = (this.present.get(key) ?? 0) + (here ? 1 : -1);
    if (count > 0) this.present.set(key, count);
    else this.present.delete(key);
    if (here && count === 1) {
      const timer = this.away.get(key);
      if (timer) {
        clearTimeout(timer);
        this.away.delete(key);
        void this.ask({ op: "back.window", ...asker }).catch(() => {});
      }
    } else if (!here && count <= 0) this.awayFrom(asker);
  }

  /**
   * That window has no command session here: its grace starts now, once (the helper's, for its holds;
   * here, for its streams and its copies), and ends when its session comes (`presence`).
   */
  private awayFrom(asker: BrowserAsker) {
    const key = whoOf(asker);
    if (this.away.has(key)) return;
    void this.ask({ op: "gone", ...asker }).catch(() => {});
    const timer = setTimeout(() => {
      this.away.delete(key);
      for (const stream of [...this.streams]) if (whoOf(stream.asker) === key) stream.end();
      // Its holds end there (the helper's grace): its copies go with them.
      this.dropCopies((copy) => copy.who === key);
    }, this.options.graceMs ?? BROWSER_REMOTE_GRACE_MS);
    timer.unref?.();
    this.away.set(key, timer);
  }

  /**
   * A window took a hold or opened a stream: if it has no command session here (it never opened the
   * events stream, where presence is counted), the grace's clock starts from this use, as if its
   * session had just gone; its session arriving within the grace stops it.
   */
  private unattended(asker: BrowserAsker) {
    if ((this.present.get(whoOf(asker)) ?? 0) > 0) return;
    this.awayFrom(asker);
  }

  /**
   * The page's own stream, as this Computer's host hands it over (an HTTP upgrade of `/browser-page`
   * with the remote credential, already checked by the server, the asker's headers and the opening):
   * a picture spliced to the helper's own socket, or a download's bytes; refused with its code, the
   * connection then closed.
   */
  async acceptStream(req: IncomingMessage, socket: Duplex) {
    socket.on("error", () => socket.destroy());
    const refuse = async (code: BrowserRefusalCode | "bad") => {
      if (socket.destroyed) return;
      const body = code === "bad" ? JSON.stringify({ error: "Bad request" }) : JSON.stringify((await this.refusal(code)).body());
      const status = code === "bad" ? "400 Bad Request" : "403 Forbidden";
      socket.end(`HTTP/1.1 ${status}\r\ncontent-type: application/json\r\n${code === "bad" ? "" : `${BROWSER_STREAM_REFUSAL}: ${code}\r\n`}content-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
    };
    const asker = askerOf(req.headers);
    const open = decodePageOpen(req.headers[BROWSER_STREAM_HEADER]);
    if (!asker || !open) return refuse("bad");
    if (!(await this.allowed())) return refuse("off");
    let page: BrowserPageState;
    try {
      page = await this.pageOf(open.conversationId, open.pageId);
    } catch (error) {
      return refuse(error instanceof BrowserRefusal ? error.code : "unavailable");
    }
    const count = (kind: Stream["kind"], computer?: string) => [...this.streams].filter((s) => s.kind === kind && (!computer || s.asker.computer === computer)).length;
    if (open.mode === "picture") {
      // All windows together, and each paired Computer's own share of them.
      if (count("picture") >= BROWSER_STREAMS_MAX || count("picture", asker.computer) >= BROWSER_STREAMS_PER_COMPUTER) return refuse("busy");
      if (page.pageLife !== open.pageLife) return refuse("life");
      const sockets = this.sockets;
      if (!sockets) return refuse("unavailable");
      // Windows: the helper's named pipe made from that path (local-socket.ts); a pipe's name is kept.
      const helper: Socket = netConnect(localSocket(sockets.socket));
      helper.on("error", () => helper.destroy());
      const stream: Stream = { asker, kind: "picture", end: () => (socket.destroy(), helper.destroy()) };
      this.streams.add(stream);
      this.unattended(asker);
      const done = () => {
        this.streams.delete(stream);
        stream.end();
      };
      socket.once("close", done);
      helper.once("close", done);
      helper.once("connect", () => {
        helper.write(`${JSON.stringify({ token: sockets.token, computer: asker.computer, window: asker.window, stream: open.stream, pageId: open.pageId, pageLife: open.pageLife, width: open.width, height: open.height })}\n`);
        socket.write("HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: cadrega-page\r\n\r\n");
        // Byte for byte, back-pressure both ways: a side that cannot take more pauses the other.
        socket.pipe(helper);
        helper.pipe(socket);
      });
      return;
    }
    if (count("download") >= BROWSER_DOWNLOADS_MAX) return refuse("busy");
    // The slot is taken NOW, before the helper is asked (downloads opened together cannot all pass the
    // count while they wait), and freed on every refusal below and when the connection closes.
    const stream: Stream = { asker, kind: "download", end: () => socket.destroy() };
    this.streams.add(stream);
    this.unattended(asker);
    const free = () => void this.streams.delete(stream);
    socket.once("close", free);
    const refuseFreed = (code: BrowserRefusalCode | "bad") => (free(), refuse(code));
    let found: { name: string; size: number; path: string } | undefined;
    try {
      const answer = (await this.ask({ op: "download", computer: asker.computer, window: asker.window, downloadId: open.downloadId })) as { download?: { name?: unknown; size?: unknown; path?: unknown } };
      const d = answer?.download;
      if (d && typeof d.name === "string" && typeof d.path === "string" && typeof d.size === "number") found = { name: d.name, size: d.size, path: d.path };
    } catch (error) {
      return refuseFreed(error instanceof BrowserRefusal ? error.code : "unavailable");
    }
    // Only a regular file in the helper's downloads folder, never through a link, within the bound,
    // as it is on disk now, and sent from the file OPENED here (`openDownload`).
    const opened = found ? openDownload(found.path, this.options.downloadsDir ?? join(homedir(), "Downloads")) : undefined;
    if (!found || !opened) return refuseFreed("download");
    if (socket.destroyed) {
      free();
      return void closeSync(opened.fd);
    }
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: cadrega-page\r\n${BROWSER_DOWNLOAD_NAME_HEADER}: ${encodeURIComponent(found.name.slice(0, 1024))}\r\ncontent-length: ${opened.size}\r\n\r\n`);
    if (opened.size === 0) {
      closeSync(opened.fd);
      socket.end();
      return;
    }
    const file = createReadStream(found.path, { fd: opened.fd, autoClose: true, start: 0, end: opened.size - 1 });
    file.on("error", () => socket.destroy());
    socket.once("close", () => file.destroy());
    file.pipe(socket);
  }

  close() {
    for (const stream of [...this.streams]) stream.end();
    for (const timer of this.away.values()) clearTimeout(timer);
    for (const waiting of this.pending.values()) clearTimeout(waiting.timer);
    this.pending.clear();
  }
}
