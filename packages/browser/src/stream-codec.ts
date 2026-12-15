import {
  BROWSER_STREAM_FRAME,
  BROWSER_STREAM_JSON,
  BROWSER_STREAM_MAX_MESSAGE,
  type BrowserFrameHeader,
} from "../../contracts/src/browser-remote";

/**
 * Delivery 3, the bytes of a page's stream (packages/contracts/src/browser-remote.ts): after the
 * opening line, each message is a 4-byte big-endian length, a 1-byte kind and its payload: kind 1 a
 * JSON message, kind 2 a frame (a 4-byte big-endian header length, the header's JSON, the JPEG).
 * Every message fits BROWSER_STREAM_MAX_MESSAGE; a decoder refuses a longer one (the stream ends).
 */
export function encodeJson(message: object): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  return frameOf(BROWSER_STREAM_JSON, body);
}

/** A frame's message, or null when it would not fit (the source then makes it smaller). */
export function encodeFrame(header: BrowserFrameHeader, jpeg: Buffer): Buffer | null {
  const head = Buffer.from(JSON.stringify(header), "utf8");
  const body = Buffer.allocUnsafe(4 + head.length + jpeg.length);
  body.writeUInt32BE(head.length, 0);
  head.copy(body, 4);
  jpeg.copy(body, 4 + head.length);
  if (1 + body.length > BROWSER_STREAM_MAX_MESSAGE) return null;
  return frameOf(BROWSER_STREAM_FRAME, body);
}

function frameOf(kind: number, body: Buffer) {
  const out = Buffer.allocUnsafe(5 + body.length);
  out.writeUInt32BE(1 + body.length, 0);
  out.writeUInt8(kind, 4);
  body.copy(out, 5);
  return out;
}

export type Decoded = { kind: "json"; message: unknown } | { kind: "frame"; header: BrowserFrameHeader; jpeg: Buffer };

/** Reads the messages out of a stream's bytes as they come; throws on a message too long or malformed. */
export class StreamDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  push(chunk: Buffer): Decoded[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    const out: Decoded[] = [];
    for (;;) {
      if (this.buffer.length < 4) break;
      const length = this.buffer.readUInt32BE(0);
      if (length < 1 || length > BROWSER_STREAM_MAX_MESSAGE) throw new Error(`a message of ${length} bytes`);
      if (this.buffer.length < 4 + length) break;
      const kind = this.buffer.readUInt8(4);
      const body = this.buffer.subarray(5, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      if (kind === BROWSER_STREAM_JSON) out.push({ kind: "json", message: JSON.parse(body.toString("utf8")) });
      else if (kind === BROWSER_STREAM_FRAME) {
        const headLength = body.readUInt32BE(0);
        if (4 + headLength > body.length) throw new Error("a frame's header longer than its message");
        out.push({ kind: "frame", header: JSON.parse(body.subarray(4, 4 + headLength).toString("utf8")), jpeg: Buffer.from(body.subarray(4 + headLength)) });
      } else throw new Error(`a message of kind ${kind}`);
    }
    if (!this.buffer.length) this.buffer = Buffer.alloc(0);
    return out;
  }
}

/** A JPEG's size in pixels, read from its start-of-frame marker; null when none is found. */
export function jpegSize(jpeg: Buffer): { width: number; height: number } | null {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < jpeg.length) {
    if (jpeg[at] !== 0xff) return null;
    const marker = jpeg[at + 1]!;
    const length = jpeg.readUInt16BE(at + 2);
    // SOF0..SOF15, but DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { height: jpeg.readUInt16BE(at + 5), width: jpeg.readUInt16BE(at + 7) };
    at += 2 + length;
  }
  return null;
}
