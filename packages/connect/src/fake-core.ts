import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { answerConnectProof, CONNECT_PROOF_PATH, remoteCredentialOf } from "../../core/src/connect-proof";
import { CORE_FILE, type CoreFile } from "./core-file";

/**
 * A stand-in core for the tests: it echoes what reached it (method, path, Host, Origin, body),
 * streams an event every 50 ms on /events, holds /slow until the test lets it go, and echoes
 * WebSocket messages, its upgrade answered by hand.
 */
/**
 * Paths of the core's registry (shared/src/core-routes.ts) the forwarder sends: a GET of a
 * document stands for any request that crosses, the slow one is held until released.
 */
export const PROBE = "/documents/00000000-0000-0000-0000-000000000001";
export const SLOW = "/documents/00000000-0000-0000-0000-000000000002";

export interface Seen {
  method: string;
  path: string;
  host?: string;
  origin?: string;
  /** The credential the core was given (the host puts the remote one on every request). */
  authorization?: string;
  /** Every header name the core was sent, as it came. */
  names?: string[];
  /** The window the request was made for, as the core was told (x-cadrega-window). */
  window?: string;
  body: string;
}

export async function fakeCore(
  dataDir: string,
  options: {
    /** The token its proofs are made with, if not its own: a core that took another's port. */
    proofToken?: string;
    /** The pid core.json names, if not this process's. */
    pid?: number;
    /** The folder its proofs name, if not its own: the core of another folder (a copy's original). */
    proofFolder?: string;
    /** What its core.json says beside the defaults: its build, release, wire version. */
    record?: Partial<Pick<CoreFile, "build" | "release" | "wire" | "machine">>;
    /** Takes `/events` with any query (true: answered), as the real core does: the broker's tests. */
    events?: (url: URL, res: import("node:http").ServerResponse) => boolean;
    rpc?: (entry: Seen, res: import("node:http").ServerResponse) => void;
    /** Takes a request before anything is read of it (true: taken): the road's fenced routes (delivery 4). */
    handle?: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => boolean;
    /** Takes an upgrade before the WebSocket echo (true: taken): a page's stream (delivery 3). */
    upgrade?: (req: import("node:http").IncomingMessage, socket: Socket, head: Buffer) => boolean;
  } = {},
) {
  let proofs = 0;
  const seen: Seen[] = [];
  /** Paths whose request began, and those whose body never came whole. */
  const started: string[] = [];
  const aborted: string[] = [];
  const held = new Set<() => void>();
  const sockets = new Set<Socket>();
  const server = createServer(async (req, res) => {
    // The proof is answered as the core answers it, and kept apart from what was forwarded.
    const at = new URL(req.url!, "http://127.0.0.1");
    if (at.pathname !== CONNECT_PROOF_PATH && options.handle?.(req, res)) {
      seen.push({ method: req.method!, path: req.url!, host: req.headers.host, origin: req.headers.origin, authorization: req.headers.authorization, names: Object.keys(req.headers).sort(), body: "" });
      return;
    }
    if (at.pathname === CONNECT_PROOF_PATH) {
      proofs++;
      // As the core answers it, with the remote proof the host checks (keyed with the remote credential of the token it proves with).
      const proving = options.proofToken ?? file.token;
      const answer = answerConnectProof(req.method, at, proving, options.proofFolder ?? realpathSync(dataDir), file.pid, remoteCredentialOf(proving));
      res.writeHead(answer.status, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify(answer.body));
    }
    started.push(req.url!);
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of req) chunks.push(chunk as Buffer);
    } catch {
      aborted.push(req.url!);
      return;
    }
    const entry: Seen = { method: req.method!, path: req.url!, host: req.headers.host, origin: req.headers.origin, authorization: req.headers.authorization, names: Object.keys(req.headers).sort(), window: typeof req.headers["x-cadrega-window"] === "string" ? req.headers["x-cadrega-window"] : undefined, body: Buffer.concat(chunks).toString("utf8") };
    seen.push(entry);
    if (at.pathname === "/rpc" && options.rpc) return options.rpc(entry, res);
    if (at.pathname === "/events" && options.events?.(at, res)) return;
    if (req.url === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      let n = 0;
      const timer = setInterval(() => res.write(`data: ${n++}\n\n`), 50);
      res.once("close", () => clearInterval(timer));
      return;
    }
    if (req.url === SLOW) {
      await new Promise<void>((resolve) => held.add(resolve));
    }
    res.writeHead(200, { "Content-Type": "application/json", Connection: "keep-alive", "Keep-Alive": "timeout=5", "X-Fake": "yes" });
    res.end(JSON.stringify(entry));
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const upgrades = new Set<Socket>();
  server.on("upgrade", (req, socket: Socket, head: Buffer) => {
    seen.push({ method: "UPGRADE", path: req.url!, host: req.headers.host, origin: req.headers.origin, authorization: req.headers.authorization, names: Object.keys(req.headers).sort(), window: typeof req.headers["x-cadrega-window"] === "string" ? req.headers["x-cadrega-window"] : undefined, body: "" });
    if (options.upgrade?.(req, socket, head)) return;
    upgrades.add(socket);
    socket.once("close", () => upgrades.delete(socket));
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buffer = head;
    // A heartbeat, as the core's own: a peer that went is found on the next write.
    const beat = setInterval(() => socket.write(writeFrame(9, Buffer.alloc(0))), 50);
    socket.once("close", () => clearInterval(beat));
    socket.on("error", () => {});
    socket.on("data", (data: Buffer) => {
      buffer = Buffer.concat([buffer, data]);
      for (;;) {
        const frame = readFrame(buffer);
        if (!frame) break;
        buffer = buffer.subarray(frame.size);
        if (frame.opcode === 8) return void socket.end(writeFrame(8, frame.payload));
        if (frame.opcode === 1 || frame.opcode === 2) socket.write(writeFrame(frame.opcode, frame.payload));
        if (frame.opcode === 9) socket.write(writeFrame(10, frame.payload));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let file: CoreFile = { pid: options.pid ?? process.pid, url, token: randomBytes(16).toString("hex"), link: null, build: "test", startedAt: Date.now(), ...options.record };
  const write = () => writeFile(join(dataDir, CORE_FILE), JSON.stringify(file));
  await write();
  return {
    url,
    seen,
    started,
    aborted,
    get proofs() {
      return proofs;
    },
    /** WebSockets still open at the core. */
    get upgrades() {
      return upgrades.size;
    },
    get file() {
      return file;
    },
    /** core.json names another core: what a restart looks like from outside. */
    async restart() {
      file = { ...file, token: randomBytes(16).toString("hex"), startedAt: file.startedAt + 1 };
      await write();
    },
    release() {
      for (const go of held) go();
      held.clear();
    },
    async close() {
      for (const go of held) go();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function readFrame(buffer: Buffer) {
  if (buffer.length < 2) return undefined;
  const opcode = buffer[0]! & 0x0f;
  const masked = (buffer[1]! & 0x80) !== 0;
  let length = buffer[1]! & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return undefined;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return undefined;
    length = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const mask = masked ? buffer.subarray(offset, offset + 4) : undefined;
  if (masked) offset += 4;
  if (buffer.length < offset + length) return undefined;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  if (mask) for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
  return { opcode, payload, size: offset + length };
}

function writeFrame(opcode: number, payload: Buffer) {
  const head = payload.length < 126 ? Buffer.from([0x80 | opcode, payload.length]) : Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([head, payload]);
}

/**
 * The secrets of the clients the tests started (client.ts: a page presents its client's secret),
 * by the client's origin: `call` presents it unless the test gives an Authorization of its own.
 */
export const secrets = new Map<string, string>();
export function remember<T extends { origin: string; ready: { token: string } }>(client: T): T {
  secrets.set(client.origin, client.ready.token);
  return client;
}

/** A request with the headers given as they are, Host included; the client's secret as its bearer unless one is given. */
export function call(origin: string, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  const secret = secrets.get(origin);
  const headers = { ...(secret && !Object.keys(options.headers ?? {}).some((h) => h.toLowerCase() === "authorization") ? { authorization: `Bearer ${secret}` } : {}), ...options.headers };
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = request(origin + path, { method: options.method ?? "GET", headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

/** A TCP carrier to the host. */
export function dialTcp(port: number) {
  return new Promise<Socket>((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port, noDelay: true });
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}
