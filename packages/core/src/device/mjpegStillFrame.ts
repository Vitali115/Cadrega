/**
 * Browsers paint a multipart/x-mixed-replace part only once the next part begins,
 * and expo-device-hub / serve-sim writes a part only when the screen changes.
 * Left alone, an `<img>` viewer never paints a still screen and hides the last
 * frame of a transition. Re-sending the last complete part once after a short
 * quiet period ensures the browser paints it immediately.
 */
import { Transform, type TransformCallback } from "node:stream";

export const DEFAULT_STILL_FRAME_DELAY_MS = 100;

const HEADER_END = Buffer.from("\r\n\r\n");
const MAX_HEADER_BYTES = 16 * 1024;
const MAX_PART_BYTES = 16 * 1024 * 1024;

export type MjpegPart = readonly Uint8Array[];

function parsePartLength(headers: string): number | undefined {
  if (!headers.startsWith("--")) return undefined;
  const match = /^content-length:\s*(\d+)\s*$/im.exec(headers);
  if (!match) return undefined;
  const length = Number(match[1]);
  return Number.isFinite(length) && length >= 0 && length <= MAX_PART_BYTES
    ? length
    : undefined;
}

function endsWithCrlf(part: MjpegPart): boolean {
  if (part.length === 0) return false;
  const last = part[part.length - 1]!;
  if (last.length === 0) return false;
  const lf = last[last.length - 1];
  const cr =
    last.length > 1
      ? last[last.length - 2]
      : part.length > 1
        ? part[part.length - 2]![part[part.length - 2]!.length - 1]
        : undefined;
  return cr === 0x0d && lf === 0x0a;
}

/**
 * Follows serve-sim's MJPEG part framing (`--frame\r\n...Content-Length: N\r\n\r\n<body>\r\n`)
 * and retains the latest complete part as slices into forwarded chunks without copying frame bytes.
 * Any unrecognized framing disables tracking and passes bytes through untouched.
 */
export function createMjpegPartTracker() {
  let pieces: Uint8Array[] = [];
  let size = 0;
  let partEnd: number | null = null;
  let tracking = true;

  return {
    /** The last complete part while the stream sits cleanly at a part boundary. */
    still: null as MjpegPart | null,
    get isTracking(): boolean {
      return tracking;
    },
    feed(chunk: Uint8Array): void {
      if (!tracking || chunk.byteLength === 0) return;
      let rest = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      let completedPart: MjpegPart | undefined;

      while (rest.length > 0) {
        if (partEnd === null) {
          const head =
            size === 0
              ? rest
              : Buffer.concat([
                  ...pieces,
                  rest.subarray(0, MAX_HEADER_BYTES + HEADER_END.length),
                ]);
          const headerEnd = head.indexOf(HEADER_END);
          if (headerEnd < 0 && head.length <= MAX_HEADER_BYTES) {
            pieces.push(rest);
            size += rest.length;
            break;
          }
          const length =
            headerEnd < 0 || headerEnd > MAX_HEADER_BYTES
              ? undefined
              : parsePartLength(head.subarray(0, headerEnd).toString("latin1"));
          if (length === undefined) {
            tracking = false;
            break;
          }
          partEnd = headerEnd + HEADER_END.length + length + 2;
        }

        const taken = rest.subarray(0, partEnd - size);
        pieces.push(taken);
        size += taken.length;
        rest = rest.subarray(taken.length);

        if (size < partEnd) break;

        const complete = pieces;
        if (complete.length === 0 || !endsWithCrlf(complete)) {
          tracking = false;
          break;
        }
        completedPart = complete;
        pieces = [];
        size = 0;
        partEnd = null;
      }

      if (!tracking) pieces = [];
      this.still = tracking && size === 0 ? (completedPart ?? this.still) : null;
    },
  };
}

/**
 * Transform stream that forwards MJPEG chunks immediately and re-sends the latest
 * complete part once after `delayMs` of silence so `<img>` viewers paint still frames.
 */
export function createMjpegStillFrameTransform(
  delayMs: number = DEFAULT_STILL_FRAME_DELAY_MS,
): Transform {
  const tracker = createMjpegPartTracker();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return new Transform({
    transform(chunk: Buffer | Uint8Array, _encoding: BufferEncoding, callback: TransformCallback) {
      clearTimer();
      const bytes = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
      this.push(bytes);
      tracker.feed(bytes);
      if (tracker.still !== null) {
        const partToResend = tracker.still;
        timer = setTimeout(() => {
          timer = null;
          if (this.destroyed || this.writableEnded) return;
          tracker.still = null;
          for (const piece of partToResend) {
            this.push(piece);
          }
        }, delayMs);
        timer.unref?.();
      }
      callback();
    },
    flush(callback: TransformCallback) {
      clearTimer();
      callback();
    },
    destroy(error: Error | null, callback: (error: Error | null) => void) {
      clearTimer();
      callback(error);
    },
  });
}
