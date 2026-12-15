import { connect as h2Connect, type ClientHttp2Session, type ClientHttp2Stream, type IncomingHttpHeaders } from "node:http2";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { HANDSHAKE_TIMEOUT, openChannel, PinMismatch } from "./channel";
import { forLog, heldBy, SCREEN_VIEWER, type CodeCheck } from "./code-identity";
import { readIdentity } from "./identity";
import { CANCEL, CLIENT_MARK, keepAlive, PING, PROTOCOL_VERSION, resetSocket, SETTINGS, type Ping } from "./mux";
import type { Meter, RoadName } from "./meter";
import { closeOf, closeStreamNow, hostRefusalOf, retrySeconds, SCREEN_AUTHORITY, SCREEN_CONNECTIONS, SCREEN_IDLE, SCREEN_REFUSAL, SCREEN_RETRY, SCREEN_STOPPED, splice, type ScreenEnd, type ScreenEvent } from "./screen";

/** One viewing owns an HTTP/2 session and a listener. Each verified local connection owns a stream. */
export interface ViewerOptions {
  carrier: () => Promise<Duplex>;
  hostFingerprint: string;
  identityDir: string;
  handshakeTimeout?: number;
  /** Time to the first verified handoff and inactivity after the last connection, supplied by tests. */
  acceptWithin?: number;
  reconnectWithin?: number;
  answerWithin?: number;
  ping?: Ping;
  log?: (line: string) => void;
  event?: (event: ScreenEvent) => void;
  /** Called once this viewing's channel is verified (the Computer's key): its road, for the counters. */
  verified?: () => RoadName;
  /** Where the road and the screen's bytes are counted (meter.ts). */
  meter?: Meter;
}

/** The tests and screen check may supply a stand-in for the verified Apple viewer. */
export interface ViewerInternals {
  admits?: (socket: Socket) => Promise<CodeCheck>;
}

export const ACCEPT_WITHIN_MS = 30_000;
export const SCREEN_VIEWER_IDLE_MS = 5000;
export const ANSWER_WITHIN_MS = 30_000;
/** HTTP/2 receive credit shared by this viewing's streams. */
export const SCREEN_SESSION_WINDOW = 1 << 20;

/** Apple's Screen Sharing app at the other end of this loopback connection. */
export const appleViewer = (socket: Socket) =>
  heldBy({ address: "127.0.0.1", port: socket.remotePort ?? 0 }, { address: "127.0.0.1", port: socket.localPort ?? 0 }, SCREEN_VIEWER, { service: socket.localPort ?? 0 });

export interface Viewer {
  readonly port: number | undefined;
  readonly ended: Promise<ScreenEnd>;
  close(): Promise<ScreenEnd>;
}

interface ScreenRequest {
  stream: ClientHttp2Stream;
  closed: Promise<void>;
}

interface Connection {
  socket: Socket;
  stream?: ClientHttp2Stream;
  done: Promise<void>;
  active: boolean;
}

export function startViewer(options: ViewerOptions, internals: ViewerInternals = {}): Viewer {
  const admits = internals.admits ?? appleViewer;
  const log = options.log ?? (() => {});
  const say = (event: ScreenEvent) => options.event?.(event);
  const attempt = new AbortController();
  let carrier: Duplex | undefined;
  let carrierClosed: Promise<void> | undefined;
  let session: ClientHttp2Session | undefined;
  let sessionClosed: Promise<void> | undefined;
  let server: Server | undefined;
  let serverClosed: Promise<void> | undefined;
  const connections = new Set<Connection>();
  let held: ScreenRequest | undefined;
  let acceptTimer: ReturnType<typeof setTimeout> | undefined;
  let total = 0;
  let port: number | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let opened = false;
  let active = false;
  let localRefusal: ScreenEnd | undefined;
  let why: ScreenEnd | undefined;
  let finished!: (why: ScreenEnd) => void;
  const ended = new Promise<ScreenEnd>((resolve) => (finished = resolve));

  /** One close, whether it was asked here, asked by the Computer, or the channel went away. */
  function end(reason: ScreenEnd, after?: number) {
    if (why) return ended;
    why = reason;
    options.meter?.down();
    attempt.abort();
    clearTimeout(acceptTimer);
    clearTimeout(idle);
    server?.close();
    if (held) closeStreamNow(held.stream);
    for (const connection of connections) {
      resetSocket(connection.socket);
      if (connection.stream) closeStreamNow(connection.stream);
    }
    if (session && !session.destroyed) session.destroy(undefined, CANCEL);
    if (carrier && !carrier.destroyed) carrier.destroy();
    void Promise.all([serverClosed, sessionClosed, carrierClosed, held?.closed, ...Array.from(connections, (connection) => connection.done)]).then(() => {
      log(`connect: the screen viewing ended (${reason}${after ? `, ${after} s` : ""})`);
      say({ kind: "closed", why: reason, ...(after ? { after } : {}) });
      finished(reason);
    });
    return ended;
  }

  const waiting = () => {
    if (why) return;
    if (active && !Array.from(connections).some((connection) => connection.active && !connection.socket.destroyed)) {
      active = false;
      say({ kind: "waiting" });
    }
    if (!opened || active || idle) return;
    idle = setTimeout(() => void end("not-reconnected"), options.reconnectWithin ?? SCREEN_VIEWER_IDLE_MS);
    idle.unref?.();
  };

  /** A wait that can be cancelled, disposing a channel or socket that arrives too late. */
  const wait = <T>(work: Promise<T>, signal: AbortSignal, dispose?: (value: T) => void) =>
    new Promise<T>((resolve, reject) => {
      const abort = () => reject(new Error("the viewing stopped waiting"));
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      work.then(
        (value) => {
          signal.removeEventListener("abort", abort);
          if (signal.aborted) dispose?.(value);
          else resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        },
      );
    });

  function requestScreen(channel: ClientHttp2Session): ScreenRequest {
    const stream = channel.request({ ":method": "CONNECT", ":authority": SCREEN_AUTHORITY, [CLIENT_MARK]: String(PROTOCOL_VERSION) });
    stream.on("error", () => {});
    return { stream, closed: closeOf(stream) };
  }

  async function answerOf(request: ScreenRequest, socketClosed?: Promise<void>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let respond!: (headers: IncomingHttpHeaders) => void;
    const answer = new Promise<IncomingHttpHeaders | undefined>((resolve) => {
      respond = resolve;
      request.stream.once("response", respond);
      timer = setTimeout(() => resolve(undefined), options.answerWithin ?? ANSWER_WITHIN_MS);
    });
    try {
      const closed = [request.closed];
      if (socketClosed) closed.push(socketClosed);
      return await Promise.race([answer, ...closed.map((done) => done.then(() => undefined))]);
    } finally {
      clearTimeout(timer);
      request.stream.off("response", respond);
    }
  }

  const refusal = (status: number, headers: IncomingHttpHeaders) =>
    hostRefusalOf(headers[SCREEN_REFUSAL]) ?? (status === 403 ? "unsupported" : "error");

  async function run() {
    try {
      const identity = await wait(readIdentity(options.identityDir), attempt.signal);
      const timeout = options.handshakeTimeout ?? HANDSHAKE_TIMEOUT;
      const dialing = performance.now();
      const deadline = AbortSignal.any([AbortSignal.timeout(timeout), attempt.signal]);
      carrier = await wait(options.carrier(), deadline, (c) => c.destroy());
      carrierClosed = closeOf(carrier);
      const socket = await wait(openChannel(carrier, identity, options.hostFingerprint, timeout), deadline, (s) => s.destroy());
      const channel = h2Connect("http://cadrega-screen", { createConnection: () => socket, settings: SETTINGS, maxSessionMemory: 8 });
      session = channel;
      sessionClosed = closeOf(channel);
      channel.on("error", () => {});
      await wait(new Promise<void>((resolve, reject) => {
        channel.once("connect", resolve);
        channel.once("close", () => reject(new Error("the channel closed")));
      }), deadline);
      channel.setLocalWindowSize(SCREEN_SESSION_WINDOW);
      keepAlive(channel, options.ping ?? PING);
      // Its road, said once its channel is verified; gone with it.
      const road = options.verified?.();
      if (road) options.meter?.ready(road, performance.now() - dialing);
      channel.once("close", () => {
        options.meter?.down();
        void end("lost");
      });
      channel.on("goaway", (_code, _last, data) => {
        if (data?.equals(SCREEN_STOPPED)) void end("stopped");
        else if (data?.equals(SCREEN_IDLE)) void end("not-reconnected");
      });

      // The first stream holds the verified service and its unread greeting. Only the
      // Computer's yes may open the local port and let the helper launch Screen Sharing.
      const first = held = requestScreen(channel);
      const headers = await answerOf(first);
      if (why) return;
      if (!headers) return void end(channel.destroyed ? "lost" : "error");
      const status = Number(headers[":status"]);
      if (status !== 200) {
        const reason = refusal(status, headers);
        return void end(reason, reason === "later" ? retrySeconds(headers[SCREEN_RETRY]) : undefined);
      }
      const endedBeforeHandoff = () => {
        if (held === first) void end(channel.destroyed ? "lost" : "ended");
      };
      if (first.stream.destroyed || first.stream.closed) return endedBeforeHandoff();
      first.stream.once("close", endedBeforeHandoff);
      first.stream.once("error", endedBeforeHandoff);
      // Rejected local sockets do not extend the lifetime of the held stream.
      acceptTimer = setTimeout(() => void end(localRefusal ?? "no-viewer"), options.acceptWithin ?? ACCEPT_WITHIN_MS);
      acceptTimer.unref?.();

      const listener = createServer({ pauseOnConnect: true }, accept);
      server = listener;
      serverClosed = closeOf(listener);
      listener.on("error", () => void end("error"));
      await wait(new Promise<void>((resolve) => listener.listen({ port: 0, host: "127.0.0.1", backlog: SCREEN_CONNECTIONS.live }, resolve)), attempt.signal);
      if (why) return;
      const bound = listener.address() as AddressInfo;
      if (bound.address !== "127.0.0.1") return void end("error");
      port = bound.port;
      say({ kind: "ready", port });
    } catch (error) {
      if (!why) void end(error instanceof PinMismatch ? "key" : session ? "lost" : "unreachable");
    }
  }

  function accept(socket: Socket) {
    socket.on("error", () => {});
    if (why) return resetSocket(socket);
    const number = ++total;
    const line = (detail: string) => log(`connect: screen connection ${number} (${connections.size} alive): ${detail}`);
    if (number > SCREEN_CONNECTIONS.total || connections.size >= SCREEN_CONNECTIONS.live) {
      line(`refused and reset: ${number > SCREEN_CONNECTIONS.total ? "viewing limit" : "live connection limit"}`);
      return resetSocket(socket);
    }
    const closed = closeOf(socket);
    const connection: Connection = { socket, done: Promise.resolve(), active: false };
    connections.add(connection);
    line("checking Screen Sharing");
    socket.once("close", waiting);
    connection.done = hand(connection, closed, line).catch((error: Error) => {
      if (!why) line(`failed: ${forLog(error.message, 120)}`);
    }).finally(async () => {
      resetSocket(socket);
      await closed;
      connections.delete(connection);
      line("closed");
      waiting();
    });
  }

  async function hand(connection: Connection, closed: Promise<void>, line: (detail: string) => void) {
    let verdict: CodeCheck | undefined;
    try {
      verdict = await Promise.race([wait(admits(connection.socket), attempt.signal), closed.then(() => undefined)]);
    } catch (error) {
      if (!why) {
        localRefusal = "viewer-unverified";
        line(`who took it could not be checked (${forLog((error as Error).message, 120)}): refused and reset`);
      }
      return;
    }
    if (!verdict || why || connection.socket.destroyed || !session || session.closed || session.destroyed) return;
    if (!verdict.ok) {
      localRefusal = verdict.verdict === "not-apple" ? "not-viewer" : "viewer-unverified";
      line(`not verified as Screen Sharing (${verdict.found}): refused and reset`);
      return;
    }
    line(`Screen Sharing connected and was verified (${verdict.found})`);
    const first = held;
    const request = first ?? requestScreen(session);
    const { stream } = request;
    connection.stream = stream;
    if (first) {
      held = undefined;
      clearTimeout(acceptTimer);
    }
    try {
      if (!first) {
        const headers = await answerOf(request, closed);
        if (!headers || why || connection.socket.destroyed || stream.destroyed) return;
        const status = Number(headers[":status"]);
        if (status !== 200) {
          const reason = refusal(status, headers);
          line(`Computer refused the stream (${reason})`);
          if (reason === "off" || reason === "closing") void end(reason);
          return;
        }
      }
      opened = true;
      connection.active = true;
      const joined = splice(connection.socket, stream, { onEnd: () => {
        connection.active = false;
        waiting();
      } });
      // Its bytes are the local socket's own counters, read when the state is taken (meter.ts).
      options.meter?.socket("screen", connection.socket);
      clearTimeout(idle);
      idle = undefined;
      if (!active) {
        active = true;
        say({ kind: "active" });
      }
      await joined.ended;
    } finally {
      closeStreamNow(stream);
      await request.closed;
    }
  }

  void run();
  return { get port() { return port; }, ended, close: () => end("closed") };
}
