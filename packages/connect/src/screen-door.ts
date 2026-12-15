import { constants, type ServerHttp2Session, type ServerHttp2Stream } from "node:http2";
import type { Socket } from "node:net";
import type { ScreenWatchState } from "../../contracts/src/computers";
import type { Say } from "./channel";
import { CANCEL, closeWithin, resetSocket } from "./mux";
import { closeOf, closeStreamNow, SCREEN_CONNECTIONS, SCREEN_IDLE, SCREEN_REFUSAL, SCREEN_RETRY, SCREEN_STOPPED, splice, type HostRefusal } from "./screen";
import type { ScreenService } from "./screen-service";
import { screenAllowed, type TrustedDevice } from "./trust";

/** One viewing at a time, tied to its authenticated HTTP/2 session, even between its streams. */
export type ScreenState = { peer: string; name: string; state: ScreenWatchState };

/** The per-Mac floor between viewing starts, doubled after a failed viewing. */
export interface ScreenFloor {
  minMs: number;
  capMs: number;
}
export const SCREEN_FLOOR: ScreenFloor = { minMs: 3_000, capMs: 60_000 };
export const SCREEN_HOST_IDLE_MS = 10_000;
const FLOOR_QUIET_MS = 5 * 60_000;

export interface ScreenDoorOptions {
  identityDir: string;
  service: ScreenService;
  say: Say;
  log: (line: string) => void;
  changed?: (state: ScreenState | undefined) => void;
  floor?: ScreenFloor;
  now?: () => number;
  idleMs?: number;
}

interface FloorAttempt {
  started: number;
  attempted: number;
  failures: number;
}

interface ScreenConnection {
  stream: ServerHttp2Stream;
  attempt: AbortController;
  done: Promise<void>;
  active: boolean;
}

interface Viewing {
  device: TrustedDevice;
  session: ServerHttp2Session;
  state: ScreenWatchState;
  streams: Set<ScreenConnection>;
  serviceSockets: Set<Socket>;
  serviceDrained?: () => void;
  total: number;
  floor?: FloorAttempt;
  idle?: ReturnType<typeof setTimeout>;
  ending?: Promise<void>;
}

export function screenDoor(options: ScreenDoorOptions) {
  let viewing: Viewing | undefined;
  let shut = false;
  const floor = options.floor ?? SCREEN_FLOOR;
  const now = options.now ?? Date.now;
  const attempts = new Map<string, FloorAttempt>();
  const retired = new WeakSet<ServerHttp2Session>();
  const interval = (failures: number) => Math.min(floor.capMs, floor.minMs * 2 ** Math.min(failures, 30));
  const state = () => viewing && { peer: viewing.device.fingerprint, name: viewing.device.name, state: viewing.state };
  const tell = () => options.changed?.(state());

  function refuse(stream: ServerHttp2Stream, status: number, reason: HostRefusal, retry?: number) {
    if (stream.destroyed || stream.closed || stream.headersSent) return;
    try {
      stream.respond({ ":status": status, [SCREEN_REFUSAL]: reason, ...(retry ? { [SCREEN_RETRY]: String(retry) } : {}), "cache-control": "no-store" }, { endStream: true });
    } catch {
      stream.close(CANCEL);
    }
  }

  /** The single end of a viewing. Explicit stops signal even a viewer with no stream open. */
  function end(view: Viewing, reason: "stopped" | "idle" | "closed"): Promise<void> {
    return (view.ending ??= (async () => {
      retired.add(view.session);
      clearTimeout(view.idle);
      if (view.floor) view.floor.failures = view.state !== "opening" ? 0 : view.floor.failures + 1;
      if (reason !== "closed" && !view.session.destroyed && !view.session.closed) {
        view.session.goaway(constants.NGHTTP2_NO_ERROR, view.session.state.lastProcStreamID, reason === "idle" ? SCREEN_IDLE : SCREEN_STOPPED);
      }
      for (const connection of view.streams) {
        connection.attempt.abort();
        if (!connection.stream.destroyed) connection.stream.destroy(new Error("This Computer closed its screen"));
      }
      for (const socket of view.serviceSockets) resetSocket(socket);
      // Wait for the opening attempts too: an attempt may still hand us a socket to close.
      await Promise.allSettled(Array.from(view.streams, (connection) => connection.done));
      if (view.serviceSockets.size) await new Promise<void>((resolve) => { view.serviceDrained = resolve; });
      view.session.off("close", endedBySession);
      closeWithin(view.session);
      if (viewing === view) {
        viewing = undefined;
        tell();
      }
    })());
  }

  function ownServiceSocket(view: Viewing, socket: Socket): Promise<void> {
    view.serviceSockets.add(socket);
    const closed = new Promise<void>((resolve) => socket.once("close", () => {
      view.serviceSockets.delete(socket);
      if (!view.serviceSockets.size) view.serviceDrained?.();
      resolve();
    }));
    if (view.ending) resetSocket(socket);
    return closed;
  }

  function startIdle(view: Viewing) {
    if (view.ending || view.state !== "open" || view.idle || [...view.streams].some((connection) => connection.active)) return;
    view.idle = setTimeout(() => void end(view, "idle"), options.idleMs ?? SCREEN_HOST_IDLE_MS);
    view.idle.unref?.();
    view.state = "waiting";
    tell();
  }

  function endedBySession() {
    const view = viewing;
    if (view?.session.destroyed) void end(view, "closed");
  }

  /** Register before the first await. Only later streams from this very session may join. */
  function serve(stream: ServerHttp2Stream, session: ServerHttp2Session | undefined, device: TrustedDevice | undefined) {
    if (!device || !session) return refuse(stream, 403, "off");
    if (shut || retired.has(session)) return refuse(stream, 503, "closing");
    const fingerprint = device.fingerprint;
    const at = now();
    let last = attempts.get(fingerprint);
    if (viewing?.session !== session && last) {
      if (at - last.attempted >= FLOOR_QUIET_MS) {
        attempts.delete(fingerprint);
        last = undefined;
      } else {
        last.attempted = at;
      }
    }
    if (viewing && viewing.session !== session) return refuse(stream, 409, "busy");
    if (!viewing) {
      const wait = last ? last.started + interval(last.failures) - at : 0;
      if (wait > 0) {
        const seconds = Math.ceil(wait / 1000);
        options.say("screen-later", `connect: the screen of this Mac was not opened for ${device.name}: later (${seconds} s too soon: ${interval(last!.failures) / 1000} s between openings after ${last!.failures} that did not open in a row)`);
        return refuse(stream, 429, "later", seconds);
      }
      viewing = { device, session, state: "opening", streams: new Set(), serviceSockets: new Set(), total: 0 };
      session.once("close", endedBySession);
      tell();
    }
    const view = viewing;
    if (view.ending) return refuse(stream, 503, "closing");
    const number = ++view.total;
    if (number > SCREEN_CONNECTIONS.total || view.streams.size >= SCREEN_CONNECTIONS.live) {
      refuse(stream, 429, "busy");
      closeStreamNow(stream);
      return;
    }
    const connection: ScreenConnection = { stream, attempt: new AbortController(), done: Promise.resolve(), active: false };
    const streamGone = closeOf(stream);
    stream.once("close", () => connection.attempt.abort());
    view.streams.add(connection);
    connection.done = connectService(view, connection, streamGone, number);
    return connection.done;
  }

  async function connectService(view: Viewing, connection: ScreenConnection, streamGone: Promise<void>, number: number) {
    const { stream, attempt } = connection;
    const fingerprint = view.device.fingerprint;
    const current = () => !view.ending && !stream.closed && !stream.destroyed && !shut;
    let socket: Socket | undefined;
    let socketGone: Promise<void> | undefined;
    try {
      if (!(await screenAllowed(options.identityDir, fingerprint))) {
        refuse(stream, 403, "off");
        if (view.state !== "opening") void end(view, "stopped");
        return;
      }
      if (!current()) return;
      if (!view.floor) {
        const started = now();
        view.floor = { started, attempted: started, failures: attempts.get(fingerprint)?.failures ?? 0 };
        attempts.set(fingerprint, view.floor);
      }
      const opened = await options.service.open(attempt.signal, (created) => {
        socket = created;
        socketGone = ownServiceSocket(view, created);
      });
      if (!current()) return;
      if (!opened.ok) {
        options.log(`connect: the screen of this Mac was not opened for ${view.device.name}: ${opened.reason}${opened.who ? ` (${opened.who})` : ""}`);
        refuse(stream, 503, opened.reason);
        return;
      }
      if (!(await screenAllowed(options.identityDir, fingerprint))) {
        refuse(stream, 403, "off");
        if (view.state !== "opening") void end(view, "stopped");
        return;
      }
      if (!current() || opened.socket.destroyed) return;
      stream.respond({ ":status": 200 });
      if (opened.first?.length) stream.write(opened.first);
      connection.active = true;
      const joined = splice(stream, opened.socket, { onEnd: () => {
        connection.active = false;
        startIdle(view);
      } });
      clearTimeout(view.idle);
      view.idle = undefined;
      if (view.state !== "open") {
        view.state = "open";
        tell();
      }
      options.log(`connect: screen connection opened for ${view.device.name} (stream ${number}, ${view.streams.size} alive)${opened.who ? ` (${opened.who})` : ""}`);
      await joined.ended;
    } finally {
      if (socket) resetSocket(socket);
      closeStreamNow(stream);
      await Promise.all([streamGone, socketGone]);
      view.streams.delete(connection);
      if (!view.ending && view.state === "opening" && !view.streams.size) void end(view, "closed");
    }
  }

  async function recheck() {
    const view = viewing;
    if (view && !(await screenAllowed(options.identityDir, view.device.fingerprint))) {
      options.say("screen-revoked", `connect: ${view.device.name} may no longer control this Mac's screen: closing the viewing`);
      await end(view, "stopped");
    }
  }

  async function stop(peer?: string) {
    const view = viewing;
    if (view && (!peer || view.device.fingerprint === peer)) await end(view, "stopped");
  }

  return {
    serve,
    recheck,
    stop,
    get state(): ScreenState | undefined { return state(); },
    get session(): ServerHttp2Session | undefined { return viewing?.session; },
    async close() {
      shut = true;
      await stop();
    },
  };
}
