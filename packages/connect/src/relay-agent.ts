import type { Duplex } from "node:stream";
import type WebSocket from "ws";
import { parseControl, PING, PONG } from "../../../services/relay/src/protocol";
import { openRelaySocket, relayWebSocket, textOf } from "./relay-socket";
import { isPushCommand, type PushCommand, type PushEnv } from "../../../services/relay/src/push-protocol";
import { PUSH_IN_FLIGHT, pushCapabilitiesSchema, pushResponseSchema, type HostEvent, type HostPushOutcome } from "./host-events";
import { check, DEFAULT_RELAY_URL, roomAt, signAuth, type Room, type RoomHeld } from "./room";
import { z } from "zod";

const relayReply = z.discriminatedUnion("t", [
  pushCapabilitiesSchema.extend({ t: z.literal("push.cap"), v: z.literal(1) }),
  pushResponseSchema.extend({ t: z.literal("push.result"), v: z.literal(1) }),
]);

function readPush(text: string) {
  if (text.length > 1024 || Buffer.byteLength(text) > 1024) return;
  try {
    const reply = relayReply.safeParse(JSON.parse(text));
    if (reply.success && text.split(":").length === Object.keys(reply.data).length + 1) return reply.data;
  } catch {}
}

/**
 * The Computer's side of the relay (docs/connect.md, «Il relay»): one socket kept open to its
 * room, dialled OUT, on which the relay says when a window comes; for each window this Computer
 * still admits, a socket opened back to the relay and handed to the Connect host (`accept`), which
 * checks it as it checks any carrier. Nothing listens here for anyone.
 *
 * A window comes with a seat (room.ts, `seatOf`): one this Computer no longer admits is refused
 * before any socket is opened for it. The relay may lie about a seat; the host's own check of the
 * window's key is what decides.
 *
 * The room is touched only with its lock held (room.ts, `withRoom`): the agent is given the token,
 * not a room. It reads the room file at every registration (a room replaced on disk is the one
 * registered next, never one this process remembers), and stops registering once the token is no
 * longer held. `close` resolves when every socket it opened has closed: only then may the
 * `withRoom` that runs it let the lock go.
 */
export interface RelayAgent {
  /** Resolves when the relay first knows this Computer's room. */
  ready: Promise<void>;
  pushCapabilities(): PushEnv[];
  requestPush(room: Room, command: PushCommand): Promise<HostPushOutcome>;
  /** Stops, and resolves once every socket the agent opened (its control socket, the windows' carriers) has closed. */
  close(): Promise<void>;
}

export interface RelayAgentOptions {
  /** The Connect host's door for carriers (host.ts, `accept`). */
  accept: (carrier: Duplex) => void;
  /** Whether a window with this seat in this room may come in: its key is in the trust list. */
  admits: (seat: string, room: Room) => Promise<boolean>;
  /** How often the control socket is checked (the relay answers without waking). */
  keepAlive?: number;
  onPushCapabilities?: (envs: PushEnv[]) => void;
  /** Loopback stand-in only. Never read from settings, CLI, environment or the pipe. */
  allowTestRelayOrigin?: string;
  log?: (line: string) => void;
  /** The room's state at the relay, as structured events (host-events.ts): what the core reads, never the log. */
  event?: (event: HostEvent) => void;
}

/** Windows being joined at once; past it the relay is told no (the host's own limits stand behind it). */
const MAX_JOINING = 16;

/** The room's registration socket, proved with the room key: the agent's control socket and `forgetRoom`'s. */
function register(room: Room, on: { ready: (ws: WebSocket, proved: boolean) => void; said?: (ws: WebSocket, text: string) => void }) {
  const ws = relayWebSocket(`${room.relay}/v1/rooms/${room.room}/host`);
  let proved = false;
  ws.on("error", () => {});
  ws.on("message", (data, binary) => {
    const text = textOf(data, binary);
    if (text === undefined) return void ws.close(1003, "Text only");
    if (text === PONG) return on.said?.(ws, text);
    const said = parseControl(text);
    if (said?.t === "challenge") {
      ws.send(JSON.stringify({ t: "auth", key: room.publicKey, sig: signAuth(room, said.nonce) }));
      proved = true;
    } else if (said?.t === "ready") on.ready(ws, proved);
    else on.said?.(ws, text);
  });
  return ws;
}

export function startRelayAgent(token: RoomHeld, options: RelayAgentOptions): RelayAgent {
  check(token);
  const log = options.log ?? (() => {});
  const every = options.keepAlive ?? 30_000;
  let closed = false;
  // A Stop cancels what is under way: a seat being checked, a socket being opened.
  const stopping = new AbortController();
  // Every socket the agent opened and that is not closed yet: `close` waits for all of them.
  // Each with the promise of its own «close», listened for from the moment it is opened: only that
  // event says the socket is closed. An «error» frees nothing (it is handled apart, below).
  const open = new Map<WebSocket | Duplex, Promise<void>>();
  const opened = <T extends WebSocket | Duplex>(socket: T) => {
    socket.on("error", () => {});
    open.set(socket, new Promise<void>((done) => socket.once("close", () => (open.delete(socket), done()))));
    return socket;
  };
  let control: WebSocket | undefined;
  let authenticated: Room | undefined;
  let environments: PushEnv[] = [];
  const requests = new Map<string, { revision: number; finish: (result?: HostPushOutcome) => void }>();
  const advertise = (envs: PushEnv[]) => {
    if (envs.join() === environments.join()) return;
    environments = envs;
    try { options.onPushCapabilities?.([...envs]); } catch {}
  };
  const disconnect = () => {
    authenticated = undefined;
    for (const request of requests.values()) request.finish();
    advertise([]);
  };
  const unavailable = (revision: number): HostPushOutcome => ({ code: "unavailable", revision });
  const requestPush = async (room: Room, command: PushCommand): Promise<HostPushOutcome> => {
    const ws = control;
    const { id, revision } = command;
    if (closed || !ws || ws.readyState !== ws.OPEN || !authenticated ||
        room.room !== authenticated.room || room.publicKey !== authenticated.publicKey || room.relay !== authenticated.relay ||
        !environments.length || (command.t !== "push.drop" && !environments.includes(command.env)) ||
        !isPushCommand(command) || requests.has(id)) return unavailable(revision);
    if (requests.size >= PUSH_IN_FLIGHT || ws.bufferedAmount > 64 * 1024) return { code: "throttled", revision };
    return new Promise(resolve => {
      const timer = setTimeout(() => finish(), 8_000);
      timer.unref();
      const finish = (result?: HostPushOutcome) => {
        if (requests.get(id)?.finish !== finish) return;
        requests.delete(id);
        clearTimeout(timer);
        resolve(result ?? unavailable(revision));
      };
      requests.set(id, { revision, finish });
      try {
        ws.send(JSON.stringify(command), error => { if (error) finish(); });
      } catch {
        finish();
      }
    });
  };
  let pause = 250;
  let readied: () => void = () => {};
  const ready = new Promise<void>((resolve) => (readied = resolve));
  const at = (room: Room) => `${room.relay}/v1/rooms/${room.room}`;

  // The relay says when a window comes; it is not believed for how many: at most this many at once.
  let joining = 0;
  const joins = new Set<Promise<void>>();
  const join = async (room: Room, conn: string, seat: string) => {
    const refuse = (why: string) => {
      if (control?.readyState === control?.OPEN) control?.send(JSON.stringify({ t: "refuse", conn }));
      log(why);
    };
    if (closed) return;
    if (joining >= MAX_JOINING) return refuse("connect: too many windows arriving at once: one refused at the relay");
    joining++;
    try {
      const admitted = await options.admits(seat, room).catch(() => false);
      // Checked again after every wait: a Stop meanwhile ends it here.
      if (closed) return;
      if (!admitted) return refuse("connect: a window this Computer no longer admits was refused at the relay");
      const carrier = opened(await openRelaySocket(`${at(room)}/accept/${conn}`, { waitOpen: false, signal: stopping.signal }));
      if (closed) return void carrier.destroy();
      options.accept(carrier);
    } catch {
    } finally {
      joining--;
    }
  };

  const again = () => {
    const wait = pause * (0.5 + Math.random());
    pause = Math.min(pause * 2, 15_000);
    setTimeout(() => void dial(), wait).unref();
  };
  const dial = async () => {
    if (closed) return;
    // Read now, at every registration, and only while the lock is held: the room on disk is the room.
    let room: Room;
    try {
      check(token);
      room = await roomAt(token);
    } catch (error) {
      if (closed) return;
      log(`connect: this Computer's room cannot be read (${(error as Error).message.split("\n")[0]}): tried again`);
      options.event?.({ kind: "unreadable" });
      return again();
    }
    if (closed) return;
    disconnect();
    let answered = true;
    const ws = opened(
      register(room, {
        ready: (socket, proved) => {
          if (closed || socket !== control) return;
          disconnect();
          if (proved && (room.relay === DEFAULT_RELAY_URL || (room.relay.startsWith("ws://127.0.0.1:") && room.relay === options.allowTestRelayOrigin)))
            authenticated = room;
          pause = 250;
          log("connect: the relay knows this Computer's room");
          options.event?.({ kind: "registered" });
          readied();
        },
        said: (socket, text) => {
          if (closed || socket !== control) return;
          if (text === PONG) return void (answered = true);
          const said = parseControl(text);
          if (said?.t !== "dial") {
            if (authenticated !== room) return;
            const reply = readPush(text);
            if (reply?.t === "push.cap") advertise(reply.envs);
            if (reply?.t === "push.result") {
              const { id, t: _t, v: _v, ...result } = reply;
              const request = requests.get(id);
              if (request?.revision === result.revision) request.finish(result);
            }
            return;
          }
          const work = join(room, said.conn, said.seat);
          joins.add(work);
          void work.finally(() => joins.delete(work));
        },
      }),
    );
    control = ws;
    const beat = setInterval(() => {
      if (!answered) return ws.close(4000, "No answer");
      answered = false;
      if (ws.readyState === ws.OPEN) ws.send(PING);
    }, every);
    beat.unref();
    ws.once("close", (code: number) => {
      clearInterval(beat);
      if (control !== ws) return;
      control = undefined;
      disconnect();
      if (closed) return;
      // Another connection of this Computer took the room, or the relay refused its key: said, not fought.
      if (code === 4001 || code === 4003) {
        log(`connect: the relay closed this Computer's room (${code})`);
        return options.event?.({ kind: "closed", code });
      }
      log("connect: the connection to the relay was lost: trying again");
      options.event?.({ kind: "lost" });
      again();
    });
  };
  void dial();
  let closing: Promise<void> | undefined;
  return {
    ready,
    requestPush,
    pushCapabilities: () => [...environments],
    close() {
      closing ??= (async () => {
        closed = true;
        disconnect();
        stopping.abort();
        // A window being joined ends first (a carrier it made meanwhile is in `open`, or destroyed).
        await Promise.all([...joins]);
        for (const socket of open.keys()) {
          if ("terminate" in socket) socket.close(1000, "");
          else socket.destroy();
        }
        // Really closed: each socket's own close, not the asking.
        await Promise.all(open.values());
      })();
      return closing;
    },
  };
}

/**
 * This Computer leaves the relay, under the room's lock: its room is deleted there (its key and its
 * alarm), and every window's ticket to it stops working. Resolves once the relay has closed the room.
 */
export async function forgetRoom(token: RoomHeld, timeout = 15_000): Promise<void> {
  check(token);
  const room = await roomAt(token);
  return new Promise((resolve, reject) => {
    let asked = false;
    const ws = register(room, {
      ready: (socket) => {
        asked = true;
        socket.send(JSON.stringify({ t: "forget" }));
      },
    });
    const timer = setTimeout(() => (ws.terminate(), reject(new Error("The relay did not answer in time"))), timeout);
    ws.once("close", (code: number, reason: Buffer) => {
      clearTimeout(timer);
      if (asked && code === 4003) resolve();
      else reject(new Error(`The relay did not forget the room (${code} ${reason.toString("utf8")})`));
    });
  });
}

/**
 * A new room for this Computer, at the same relay, under the room's lock: the old one is forgotten
 * there (when the relay can be reached) and a new id and key replace it here. Every ticket given
 * for the old room stops working, so every window must pair again; a relay that lost its store
 * would otherwise let the old tickets in again once the Computer comes back with the same room.
 * Says whether the relay forgot the old room.
 */
export async function rotateRoom(token: RoomHeld): Promise<{ room: Room; forgotten: boolean }> {
  check(token);
  const forgotten = await forgetRoom(token).then(
    () => true,
    () => false,
  );
  return { room: await roomAt(token, undefined, { fresh: true }), forgotten };
}
