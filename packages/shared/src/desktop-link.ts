import { EventEmitter, once } from "node:events";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { createInterface } from "node:readline";
import { localSocket, socketIsFile } from "./local-socket";

/**
 * How the core reaches the desktop process, which holds what only Electron can do: the
 * browser, the canvas renderer and previewer, the OS secret store. The bridges send their
 * requests through a link and hear the replies on it (docs/shell.md, "Resilience"). Two
 * kinds:
 *
 * - **the fork's IPC**, when Electron forked the core, as the app does: there from the start,
 *   gone for good with its parent, and the core with it;
 * - **a Unix socket** the core listens on, when the native shell started the core itself
 *   (`CADREGA_DESKTOP_LINK`): the shell's helper connects with the link's token, and a helper
 *   the shell started again connects again. What is sent while no helper is there waits for
 *   one a short while, then fails; what was asked of a helper that went is never answered,
 *   so the bridges fail it when it goes, as they did when the fork's IPC closed.
 */
export interface DesktopLink {
  /** A desktop is there now. */
  readonly up: boolean;
  /** Another desktop may come after this one goes. */
  readonly reconnects: boolean;
  /** How many desktops have connected: what one was given, the next one does not know. */
  readonly generation: number;
  /** Sends a message; with no desktop there, waits for one a short while, then rejects. */
  send(message: object): Promise<void>;
  /** Sends a message if a desktop is there now, else drops it: cancels, hints. */
  post(message: object): void;
  onMessage(listener: (message: any) => void): void;
  /** The desktop went: what it was asked will not be answered. */
  onDown(listener: () => void): void;
  /** Resolves once a desktop is there; rejects after the link's wait, or on `signal`. */
  whenUp(signal?: AbortSignal): Promise<void>;
}

/** Separate message scope: a desktop cannot answer native wallet requests, or vice versa. */
export type WalletChannel = Pick<DesktopLink, "send" | "onDown" | "onMessage">;

/** The fork's IPC, if Electron forked this process. Its messages are those it always had. */
export function forkLink(): DesktopLink | undefined {
  if (!process.send) return undefined;
  return {
    get up() {
      return process.connected;
    },
    reconnects: false,
    generation: 1,
    send: (message) =>
      new Promise<void>((resolve, reject) =>
        process.send!(message, (error: Error | null) => (error ? reject(error) : resolve())),
      ),
    post(message) {
      if (process.connected) process.send!(message, () => {});
    },
    onMessage(listener) {
      process.on("message", listener);
    },
    onDown(listener) {
      process.on("disconnect", listener);
    },
    whenUp: () => (process.connected ? Promise.resolve() : Promise.reject(new Error("The desktop is gone"))),
  };
}

/** The first line a desktop writes on the socket. */
type Hello = { type: "link.hello" | "link.supervise" | "link.wallet"; token: string };

/**
 * The core's end of the socket. One desktop at a time: one that connects with the token
 * takes the place of the one before, whose requests fail. The socket's file is the owner's
 * alone, and the token is checked anyway.
 */
export class SocketLink implements DesktopLink {
  readonly reconnects = true;
  readonly token = randomBytes(32).toString("hex");
  generation = 0;
  private server?: Server;
  private socket?: Socket;
  // While drained, replies from this generation may still arrive. New requests
  // wait for resume or replacement, and must survive the old socket's ordered FIN.
  private draining = false;
  private departures = new Set<() => void>();
  // A resident core can see overlapping shell lifetimes. Prefer the latest
  // registered shell without evicting an older one into a reconnect loop.
  private supervisors = new Set<Socket>();
  private walletSocket?: Socket;
  private walletEvents = new EventEmitter();
  get walletUp() { return !!this.walletSocket; }
  readonly wallet: WalletChannel = {
    onDown: listener => { this.walletEvents.on("down", listener); },
    onMessage: listener => { this.walletEvents.on("reply", listener); },
    send: async message => {
      if (Buffer.byteLength(JSON.stringify(message)) + 1 > 2 * 1024 * 1024)
        throw new Error("Wallet request exceeds size limit");
      // A resident core may be between shell windows. Never wake the web helper here.
      if (!this.walletSocket && !this.closed) {
        try {
          await once(this.walletEvents, "ready", { signal: AbortSignal.timeout(this.wait) });
        } catch { throw new Error("The native Wallet is unavailable"); }
      }
      const socket = this.walletSocket;
      if (!socket || this.closed) throw new Error("The native Wallet is unavailable");
      await new Promise<void>((resolve, reject) => this.write(socket, message,
        error => error ? reject(error) : resolve()));
    },
  };
  private closed = false;
  private greeting?: object;
  private listeners = new Set<(message: any) => void>();
  private downs = new Set<() => void>();
  private waiters = new Set<() => void>();
  private constructor(
    readonly path: string,
    /** How long a message waits for a desktop that is not there. */
    readonly wait: number,
  ) {}

  static async listen(path: string, options: { wait?: number } = {}) {
    const link = new SocketLink(path, options.wait ?? 8000);
    // A bind never removes what is at its name (Sol's sixth reading): whoever names the link names
    // a new one (the shell's own folder, a random name), and one already there makes this fail.
    const server = createServer((socket) => link.accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      // Windows: the named pipe made from that path (local-socket.ts): nothing to chmod there.
      server.listen(localSocket(path), () => {
        server.off("error", reject);
        resolve();
      });
    });
    if (socketIsFile()) await chmod(path, 0o600);
    link.server = server;
    return link;
  }

  get up() {
    return !!this.socket && !this.draining;
  }

  /** What every desktop is told once it is let in (the core's url and token, when known). */
  greet(message: object) {
    this.greeting = message;
    if (this.socket) this.write(this.socket, message);
  }

  send(message: object): Promise<void> {
    const socket = this.socket;
    if (!socket || this.draining) return this.whenUp().then(() => this.send(message));
    return new Promise<void>((resolve, reject) => this.write(socket, message, (error) => (error ? reject(error) : resolve())));
  }

  post(message: object) {
    if (this.socket && !this.draining) this.write(this.socket, message);
  }

  onMessage(listener: (message: any) => void) {
    this.listeners.add(listener);
  }

  onDown(listener: () => void) {
    this.downs.add(listener);
  }

  whenUp(signal?: AbortSignal) {
    if (this.up) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error("The desktop link is closed"));
    return new Promise<void>((resolve, reject) => {
      const done = (error?: Error) => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        signal?.removeEventListener("abort", abort);
        if (error) reject(error);
        else resolve();
      };
      const wake = () => done();
      const abort = () => done(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"));
      const timer = setTimeout(() => done(new Error("The desktop did not come back in time")), this.wait);
      if (!this.waiters.size) this.requestDesktop();
      this.waiters.add(wake);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  }

  private requestDesktop() {
    const supervisor = [...this.supervisors].at(-1);
    if (supervisor) this.write(supervisor, {type: "link.demand"});
  }

  /** Resolves once no desktop is connected, or after `ms`: a helper writing its last edits through the core goes first. */
  whenDown(ms: number) {
    if (!this.socket) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.departures.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.departures.add(done);
    });
  }

  /**
   * Once; a second close does nothing. It removes no path itself: the server's own close takes its
   * name away (Node does), and that name is a new one in the shell's own private folder or a random
   * one (whoever names the link), which nobody else writes. A replacement put at that very name
   * while it listens would take a process of this user swapping names in a folder only Cadrega
   * writes: outside what Cadrega defends against (docs/shell.md, "What Cadrega removes").
   */
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.socket?.destroy();
    for (const supervisor of this.supervisors) supervisor.destroy();
    this.walletSocket?.destroy();
    this.walletEvents.emit("ready");
    for (const wake of [...this.waiters]) wake();
    const server = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  }

  private accept(socket: Socket) {
    if (this.closed) return void socket.destroy();
    socket.on("error", () => {});
    // The token comes first, and soon; anything else closes the connection.
    const timer = setTimeout(() => socket.destroy(), 5000);
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    let admitted = false;
    lines.on("line", (line) => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return void socket.destroy();
      }
      if (!admitted) {
        clearTimeout(timer);
        const role = this.hello(message);
        if (!role) return void socket.destroy();
        admitted = true;
        if (role === "link.supervise") {
          // A supervisor observes only demand. It never satisfies a bridge waiter or
          // receives the desktop greeting, tokens, requests or replies.
          this.supervisors.add(socket);
          if ((message as {ack?: boolean}).ack === true) this.write(socket, {type: "link.supervised"});
          if (this.waiters.size) this.requestDesktop();
          return;
        }
        if (role === "link.wallet") {
          if (this.walletSocket) {
            // The previous shell can still be winding down. Tell it the displacement
            // was deliberate so it does not reconnect and evict its successor.
            this.walletSocket.end(JSON.stringify({ type: "link.wallet.replaced" }) + "\n");
            this.walletEvents.emit("down");
          }
          this.walletSocket = socket;
          this.walletEvents.emit("ready");
          return;
        }
        this.admit(socket);
        return;
      }
      if (socket === this.walletSocket) {
        this.walletEvents.emit("reply", message);
        return;
      }
      if (socket !== this.socket) return;
      const frame = message as { type?: string; id?: number } | null;
      if (frame?.type === "link.drain" && Number.isSafeInteger(frame.id)) {
        this.draining = true;
        this.write(socket, { type: "link.drained", id: frame.id });
        return;
      }
      if (frame?.type === "link.resume" && this.draining) {
        this.draining = false;
        for (const wake of [...this.waiters]) wake();
        return;
      }
      for (const listener of this.listeners) listener(message);
    });
    socket.once("close", () => {
      clearTimeout(timer);
      if (socket === this.walletSocket) {
        this.walletSocket = undefined;
        this.walletEvents.emit("down");
      }
      if (this.supervisors.delete(socket) && this.waiters.size) this.requestDesktop();
      if (socket !== this.socket) return;
      this.socket = undefined;
      for (const done of [...this.departures]) done();
      if (!this.draining) for (const down of [...this.downs]) down();
      this.draining = false;
    });
  }

  private hello(message: unknown) {
    const hello = message as Partial<Hello> | null;
    if ((hello?.type !== "link.hello" && hello?.type !== "link.supervise" && hello?.type !== "link.wallet") || typeof hello.token !== "string") return false;
    const given = Buffer.from(hello.token), expected = Buffer.from(this.token);
    return given.length === expected.length && timingSafeEqual(given, expected) && hello.type;
  }

  private admit(socket: Socket) {
    const before = this.socket;
    const wasDraining = this.draining;
    this.draining = false;
    this.socket = socket;
    this.generation++;
    // The desktop before, if it is still there, is not asked anything again.
    if (before) {
      before.destroy();
      for (const done of [...this.departures]) done();
      if (!wasDraining) for (const down of [...this.downs]) down();
    }
    if (this.greeting) this.write(socket, this.greeting);
    for (const wake of [...this.waiters]) wake();
  }

  private write(socket: Socket, message: object, done?: (error?: Error | null) => void) {
    if (socket.destroyed) return done?.(new Error("The desktop is gone"));
    socket.write(JSON.stringify(message) + "\n", done);
  }
}

/**
 * What the desktop's bridges use of the core (apps/desktop's `connect*`): a forked core's
 * `ChildProcess`, or a `CoreLink` to the core the shell started.
 */
export interface CoreChannel {
  readonly connected: boolean;
  send(message: unknown, callback?: (error: Error | null) => void): boolean;
  on(event: "message", listener: (message: any) => void): unknown;
  once(event: "disconnect" | "exit", listener: (code?: number | null) => void): unknown;
}

/**
 * The desktop's end of the socket, shaped as a forked core is to its parent: `message`,
 * `send`, `connected`, and `disconnect` then `exit` when the link closes (the core went).
 * Closing it lets go of the core; the core is the shell's to stop.
 */
export class CoreLink extends EventEmitter implements CoreChannel {
  connected = true;
  exitCode: number | null = null;
  private constructor(private socket: Socket) {
    super();
    createInterface({ input: socket, crlfDelay: Infinity }).on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (message?.type === "link.drained") this.emit("drained", message.id);
        else this.emit("message", message);
      } catch {
        console.error("Core link: not JSON", line.slice(0, 200));
      }
    });
    socket.on("error", (error) => console.error("Core link failed", error));
    socket.once("close", () => {
      this.connected = false;
      this.exitCode = 0;
      this.emit("disconnect");
      this.emit("exit", 0, null);
    });
  }

  static connect(path: string, token: string) {
    return new Promise<CoreLink>((resolve, reject) => {
      const socket = createConnection(localSocket(path));
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.off("error", reject);
        socket.write(JSON.stringify({ type: "link.hello", token } satisfies Hello) + "\n");
        resolve(new CoreLink(socket));
      });
    });
  }

  /**
   * The one writer of this link. From `close()` (this side's end) or the core's end until the socket's
   * «close», `connected` is still true: a message then is dropped and said to its callback, never
   * written after the end (which Node reports as `write after end`).
   */
  send(message: unknown, callback?: (error: Error | null) => void) {
    if (!this.connected || this.socket.writableEnded || this.socket.destroyed) {
      callback?.(new Error("The core link is closed"));
      return false;
    }
    this.socket.write(JSON.stringify(message) + "\n", (error) => callback?.(error ?? null));
    return true;
  }

  private drainId = 0;
  async drain(timeout = 1500) {
    const id = ++this.drainId;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const ack = once(this, "drained", {signal: controller.signal});
      if (!this.send({ type: "link.drain", id })) controller.abort();
      return (await ack)[0] === id;
    } catch { return false; }
    finally { clearTimeout(timer); }
  }

  resume() { this.send({type: "link.resume"}); }

  close() {
    if (!this.socket.writableEnded && !this.socket.destroyed) this.socket.end();
  }
}
