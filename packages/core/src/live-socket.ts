import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

/** One broadcast payload. Only WebSocket readers need its unmasked, uncompressed frame. */
export interface LiveMessage {
  readonly text: string;
  frame?: Buffer;
}

/**
 * One page reading the live events, whichever way it came: an event stream or a
 * WebSocket. A browser keeps six connections to a host and no more; an event stream
 * holds one for good, so seven pages of the same core (the shell's surfaces) left the
 * seventh's requests waiting forever. A WebSocket is not counted among the six.
 */
export interface LiveClient {
  send(text: string, shared?: LiveMessage): void;
  /** Proof of life, which the page ignores. */
  beat(): void;
  end(): void;
  destroy(): void;
  /** What is written and not yet gone: a page that stops reading is dropped. */
  readonly backlog: number;
}

export function streamClient(res: ServerResponse): LiveClient {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
  });
  res.write(": connected\n\n");
  // Ended by the core's close, or gone with its page: a late broadcast (Engine.close clears the
  // approvals after the streams are ended) wrote after the end, and the response's uncaught
  // 'error' ended the core before its terminals and archive closed (26 Nov 2026). As the socket does.
  const write = (text: string) => {
    if (!res.writableEnded && !res.destroyed) res.write(text);
  };
  return {
    send: (text) => write(`data: ${text}\n\n`),
    beat: () => write(": heartbeat\n\n"),
    end: () => res.end(),
    destroy: () => res.destroy(),
    get backlog() {
      return res.writableLength;
    },
  };
}

const ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** The page speaks only to close or to answer a ping: anything longer is not ours. */
const MAX_INCOMING = 64 * 1024;

/**
 * The server's end of a WebSocket (RFC 6455) once the request is known to be ours:
 * text frames out, and in only what the protocol asks (close, ping). Undefined, the
 * socket refused, when the request is not a WebSocket's.
 */
export function socketClient(req: IncomingMessage, socket: Duplex, onClose: () => void): LiveClient | undefined {
  const key = req.headers["sec-websocket-key"];
  if (
    req.method !== "GET" ||
    req.headers.upgrade?.toLowerCase() !== "websocket" ||
    req.headers["sec-websocket-version"] !== "13" ||
    typeof key !== "string" ||
    Buffer.from(key, "base64").length !== 16
  ) {
    refuse(socket, 400, "Bad Request");
    return undefined;
  }
  const accept = createHash("sha1").update(key + ACCEPT_GUID).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  if ("setNoDelay" in socket && typeof socket.setNoDelay === "function") socket.setNoDelay(true);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    onClose();
  };
  const write = (opcode: number, payload: Buffer) => {
    if (!closed && socket.writable) socket.write(frame(opcode, payload));
  };
  let pending: Buffer = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    for (;;) {
      const read = readFrame(pending);
      if (read === "short") break;
      if (read === "bad") {
        socket.destroy();
        return;
      }
      pending = pending.subarray(read.size);
      if (read.opcode === 0x8) {
        // Its close answered with ours, then the connection ends.
        write(0x8, read.payload.subarray(0, 2));
        closed = true;
        socket.end();
        onClose();
        return;
      }
      if (read.opcode === 0x9) write(0xa, read.payload);
    }
    if (pending.length > MAX_INCOMING) socket.destroy();
  });
  socket.on("close", close);
  socket.on("error", () => socket.destroy());
  return {
    send(text, shared) {
      if (closed || !socket.writable) return;
      // This handshake negotiates no extensions. Every socket can write the same
      // immutable bytes, including when another socket still has them queued.
      socket.write(shared?.text === text ? (shared.frame ??= frame(0x1, text)) : frame(0x1, text));
    },
    beat: () => write(0x9, Buffer.alloc(0)),
    end: () => {
      // 1001: going away.
      write(0x8, Buffer.from([0x03, 0xe9]));
      socket.end();
    },
    destroy: () => socket.destroy(),
    get backlog() {
      return "writableLength" in socket ? (socket.writableLength as number) : 0;
    },
  };
}

/** A request the server will not take up: its status, and the connection ended. */
export function refuse(socket: Duplex, status: number, text: string) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** One unfragmented, unmasked frame, as a server sends them. */
export function frame(opcode: number, payload: Buffer | string) {
  const length = typeof payload === "string" ? Buffer.byteLength(payload) : payload.length,
    head = length < 126 ? 2 : length < 65536 ? 4 : 10,
    out = Buffer.allocUnsafe(head + length);
  out[0] = 0x80 | opcode;
  if (length < 126) out[1] = length;
  else if (length < 65536) {
    out[1] = 126;
    out.writeUInt16BE(length, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(length), 2);
  }
  if (typeof payload === "string") out.write(payload, head);
  else payload.copy(out, head);
  return out;
}

/** The first frame of what came in, unmasked; a client must mask what it sends. */
export function readFrame(data: Buffer): { opcode: number; payload: Buffer; size: number } | "short" | "bad" {
  if (data.length < 2) return "short";
  const opcode = data[0]! & 0x0f,
    masked = (data[1]! & 0x80) !== 0;
  if (!masked) return "bad";
  let length = data[1]! & 0x7f,
    at = 2;
  if (length === 126) {
    if (data.length < 4) return "short";
    length = data.readUInt16BE(2);
    at = 4;
  } else if (length === 127) {
    if (data.length < 10) return "short";
    const long = data.readBigUInt64BE(2);
    if (long > BigInt(MAX_INCOMING)) return "bad";
    length = Number(long);
    at = 10;
  }
  if (length > MAX_INCOMING) return "bad";
  if (data.length < at + 4 + length) return "short";
  const mask = data.subarray(at, at + 4),
    payload = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i++) payload[i] = data[at + 4 + i]! ^ mask[i & 3]!;
  return { opcode, payload, size: at + 4 + length };
}
