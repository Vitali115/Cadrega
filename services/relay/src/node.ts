import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { BROKEN, closed, message, opened, tagsOf, upgrade, woken, type Peer, type Place } from "./hub";
import { attachment, exceeds, LIMITS, routeOf, sizeOf, STORED, type Attachment, type Match, type StoredField } from "./protocol";

/**
 * The relay as a plain Node server: the same hub as the Durable Objects (hub.ts), for a machine of
 * one's own and for the checks. What it stores (STORED, per room) is kept in one file,
 * `rooms.json` (0600, in a 0700 folder), or in memory without a folder. Every request is read by
 * `routeOf` and nothing else; a client's address is never read. Nothing is logged.
 *
 * It listens on loopback only: on a server of its own it would stand behind a TLS front.
 */
export interface NodeRelayOptions {
  /** `127.0.0.1:<port>` or `[::1]:<port>`; port 0 picks one. */
  listen: string;
  dataDir?: string;
}

export interface NodeRelay {
  url: string;
  close(): Promise<void>;
  /** What the relay keeps, as a check reads it. */
  kept(): Record<string, Record<string, string>>;
  /** What the relay holds about each open socket, as a check reads it. */
  held(): Attachment[];
}

const LOOPBACK = /^(127\.0\.0\.1|\[::1\]):(\d{1,5})$/;
const FIELDS = Object.keys(STORED) as StoredField[];

export async function startNodeRelay(options: NodeRelayOptions): Promise<NodeRelay> {
  const listen = LOOPBACK.exec(options.listen);
  if (!listen) throw new Error(`The relay listens on loopback only, not ${options.listen}`);
  const file = options.dataDir ? join(options.dataDir, "rooms.json") : undefined;
  if (options.dataDir) mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const storage: Record<string, Partial<Record<StoredField, string>>> = file ? readKept(file) : {};
  const save = () => {
    if (!file) return;
    writeFileSync(`${file}.tmp`, JSON.stringify(storage), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  const sockets = new Map<string, Map<WebSocket, Peer>>();
  // Each place's sockets by tag (hub.ts, tagsOf): a socket's other end is found, never searched for.
  const tagged = new Map<string, Map<string, Set<WebSocket>>>();
  const alarms = new Map<string, ReturnType<typeof setTimeout>>();
  const attachments = new WeakMap<WebSocket, Attachment>();
  // The one point that writes a socket's state: checked against ATTACHMENT (protocol.ts).
  const hold = (ws: WebSocket, state: Attachment) => void attachments.set(ws, attachment(state));
  /**
   * The one helper that puts a socket in its place's index and takes it out: by tag, and an entry
   * left empty is removed with it (a set of a tag, a place's maps), so the index holds open
   * sockets only.
   */
  const index = (name: string, ws: WebSocket, tags: string[], peer?: Peer) => {
    const live = sockets.get(name) ?? new Map<WebSocket, Peer>();
    const byTag = tagged.get(name) ?? new Map<string, Set<WebSocket>>();
    if (peer) {
      live.set(ws, peer);
      for (const tag of tags) byTag.set(tag, (byTag.get(tag) ?? new Set<WebSocket>()).add(ws));
    } else {
      live.delete(ws);
      for (const tag of tags) {
        const set = byTag.get(tag);
        set?.delete(ws);
        if (set && !set.size) byTag.delete(tag);
      }
    }
    if (live.size) (sockets.set(name, live), tagged.set(name, byTag));
    else (sockets.delete(name), tagged.delete(name));
  };

  // The place's one alarm, as a timer, or none (timers past 24.8 days overflow: then it is set again).
  const arm = (name: string, at: number | undefined) => {
    clearTimeout(alarms.get(name));
    alarms.delete(name);
    if (at === undefined) return;
    const timer = setTimeout(() => {
      alarms.delete(name);
      if (at > Date.now()) arm(name, at);
      else void woken(place(name));
    }, Math.min(Math.max(0, at - Date.now()), 2 ** 31 - 1));
    timer.unref();
    alarms.set(name, timer);
  };
  const place = (name: string): Place => ({
    peers: (tag) => {
      const live = sockets.get(name);
      if (!live) return [];
      if (tag === undefined) return [...live.values()];
      return [...(tagged.get(name)?.get(tag) ?? [])].map((ws) => live.get(ws)!).filter(Boolean);
    },
    get: async (field) => storage[name]?.[field],
    put: async (field, value) => {
      (storage[name] ??= {})[field] = value;
      save();
    },
    forget: async () => {
      if (!(name in storage)) return;
      delete storage[name];
      save();
    },
    alarm: async (at) => arm(name, at),
    now: () => Date.now(),
  });
  const peerOf = (ws: WebSocket): Peer => ({
    get attachment() {
      return attachments.get(ws)!;
    },
    setAttachment: (state) => hold(ws, state),
    send: (data) => sendBounded(ws, data),
    close: (code, reason) => ws.close(code, reason),
  });

  const alive = new WeakSet<WebSocket>();
  // Messages arrive whole (binaryType "nodebuffer": ws joins fragments, never past maxPayload) and uncompressed.
  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.frame.value, perMessageDeflate: false });
  const server: Server = createServer((req, res) => {
    const match = routeOf(req.method, req.url);
    if (!match) return void res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n");
    if (!match.socket) return void res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end("ok\n");
    res.writeHead(426, { "content-type": "text/plain; charset=utf-8" }).end("WebSocket only\n");
  });
  // A place's sockets are let in one at a time, as a Durable Object takes one request at a time:
  // the next is decided when the one before is in the place. At most LIMITS.waiting arrivals wait
  // their turn at one place; the next is refused (503).
  const turns = new Map<string, { last: Promise<unknown>; waiting: number }>();
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const match = routeOf(req.method, req.url);
    if (!match?.socket) return refuse(socket, 404, "Not found");
    const name = `${match.place!.kind}:${match.place!.id}`;
    const turn = turns.get(name) ?? { last: Promise.resolve(), waiting: 0 };
    if (exceeds("waiting", turn.waiting, 1)) return refuse(socket, 503, "Too many arriving here");
    turn.waiting++;
    turns.set(name, turn);
    turn.last = turn.last.then(() => letIn(name, match, req, socket, head)).catch(() => socket.destroy());
    void turn.last.finally(() => {
      if (!--turn.waiting && turns.get(name) === turn) turns.delete(name);
    });
  });
  const letIn = async (name: string, match: Match, req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const here = place(name);
    const answer = await upgrade(here, match);
    if ("status" in answer) return refuse(socket, answer.status, answer.reason);
    // Synchronous as configured (no verifyClient, no compression to agree): the turn ends with this
    // call, whether or not the connection was still there to be upgraded (then no callback comes).
    wss.handleUpgrade(req, socket, head, (ws) => {
      hold(ws, answer.attachment);
      const me = peerOf(ws);
      const mine = tagsOf(answer.attachment);
      index(name, ws, mine, me);
      // Alive until a ping goes unanswered (the heartbeat below).
      alive.add(ws);
      ws.on("pong", () => alive.add(ws));
      // Each socket's events one after another, as a Durable Object delivers them; and one frame
      // at a time: the socket is paused while frames are being handled, and resumed when none is.
      // A pause stops the network, not the frames ws already parsed from what it read: those are
      // counted here (each at least one byte) and past LIMITS.queue the socket is closed.
      let queue: Promise<unknown> = Promise.resolve();
      let handling = 0;
      const then = (work: () => unknown) => (queue = queue.then(work).catch(() => ws.terminate()));
      ws.on("message", (data: Buffer, binary: boolean) => {
        ws.pause();
        const cost = Math.max(1, data.length);
        if (exceeds("queue", handling, cost)) return void ws.close(BROKEN, "Too much at once");
        handling += cost;
        const frame = binary ? data : data.toString("utf8");
        then(async () => {
          try {
            await message(here, me, frame);
          } finally {
            handling -= cost;
            if (!handling) ws.resume();
          }
        });
      });
      ws.on("close", () =>
        then(async () => {
          await closed(here, me);
          index(name, ws, mine);
        }),
      );
      ws.on("error", () => ws.terminate());
      then(() => opened(here, me));
    });
  };
  // Dead sockets (a laptop gone to sleep) are found by ping and closed.
  const heartbeat = setInterval(() => {
    for (const map of sockets.values())
      for (const ws of map.keys()) {
        if (!alive.has(ws)) ws.terminate();
        else {
          alive.delete(ws);
          ws.ping();
        }
      }
  }, 30_000);
  heartbeat.unref();
  // What was kept before a restart: its alarm worked out again, as at any alarm.
  for (const name of Object.keys(storage)) void woken(place(name));

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(listen[2]), listen[1]!.replace(/^\[|\]$/g, ""), () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  return {
    url: `ws://${listen[1]}:${port}`,
    kept: () => JSON.parse(JSON.stringify(storage)),
    held: () => [...sockets.values()].flatMap((live) => [...live.keys()].map((ws) => ({ ...attachments.get(ws)! }))),
    async close() {
      clearInterval(heartbeat);
      for (const timer of alarms.values()) clearTimeout(timer);
      for (const map of sockets.values()) for (const ws of map.keys()) ws.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Sends, unless its reader has left too much untaken: then it is closed instead (LIMITS.queue). */
export function sendBounded(ws: Pick<WebSocket, "readyState" | "OPEN" | "bufferedAmount" | "send" | "close">, data: string | ArrayBuffer | Uint8Array) {
  if (ws.readyState !== ws.OPEN) return;
  if (exceeds("queue", ws.bufferedAmount, sizeOf(data))) return ws.close(BROKEN, "Too much waiting for this socket");
  ws.send(data);
}

function refuse(socket: Duplex, status: number, reason: string) {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** The kept file, keeping only the fields of STORED. */
function readKept(file: string): Record<string, Partial<Record<StoredField, string>>> {
  let data: Record<string, Record<string, unknown>>;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
  const kept: Record<string, Partial<Record<StoredField, string>>> = {};
  for (const [name, fields] of Object.entries(data ?? {}))
    for (const field of FIELDS) if (typeof fields?.[field] === "string") (kept[name] ??= {})[field] = fields[field] as string;
  return kept;
}
