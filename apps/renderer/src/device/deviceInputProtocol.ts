/**
 * serve-sim's two wires, as the Dispositivo panel speaks them (the core proxies both,
 * packages/core/src/device/DeviceHubProxy.ts):
 *
 * - the video: one long HTTP body of AVCC envelopes, each a 4-byte big-endian length, then a tag
 *   byte and its payload (1 the avcC description, 2 a key frame, 3 a delta, 4 a JPEG seed shown
 *   before the first decoded frame, 7 the stream's end with `{ reason }`);
 * - the input socket: each message one tag byte and JSON (0x03 touch, 0x04 button, 0x06 key,
 *   0x07 orientation, 0x10 a device control: the fold of a telephone that folds); it answers 0x83
 *   once input is admitted and 0x82 with the screen's config.
 *
 * Plain functions over bytes: the session (deviceStreamSession.ts) and the tests use them alike.
 */

export const INPUT_TAG = { touch: 0x03, button: 0x04, key: 0x06, orientation: 0x07, control: 0x10 } as const;
export const INPUT_REPLY = { screenConfig: 0x82, inputAdmitted: 0x83 } as const;

export type AvccChunkType = "description" | "keyframe" | "delta" | "seed" | "end";
export interface AvccChunk {
  readonly type: AvccChunkType;
  readonly payload: Uint8Array;
}
const AVCC_TYPES: Readonly<Record<number, AvccChunkType>> = { 1: "description", 2: "keyframe", 3: "delta", 4: "seed", 7: "end" };
/** Past this an envelope is not believed: a broken or foreign body, not a frame. */
export const AVCC_MAX_ENVELOPE = 32 * 1024 * 1024;

/**
 * Cuts a byte stream into AVCC envelopes, whatever the reads' boundaries. Unknown tags are
 * skipped; an envelope over `AVCC_MAX_ENVELOPE` throws (the caller reconnects).
 */
export class AvccDemuxer {
  private buffer = new Uint8Array(64 * 1024);
  private length = 0;

  push(bytes: Uint8Array): AvccChunk[] {
    this.reserve(bytes.length);
    this.buffer.set(bytes, this.length);
    this.length += bytes.length;
    const chunks: AvccChunk[] = [];
    let offset = 0;
    while (this.length - offset >= 4) {
      const size =
        ((this.buffer[offset]! << 24) >>> 0) + (this.buffer[offset + 1]! << 16) + (this.buffer[offset + 2]! << 8) + this.buffer[offset + 3]!;
      if (size > AVCC_MAX_ENVELOPE) {
        this.length = 0;
        throw new Error(`AVCC envelope of ${size} bytes`);
      }
      if (this.length - offset - 4 < size) break;
      if (size >= 1) {
        const type = AVCC_TYPES[this.buffer[offset + 4]!];
        // A copy: the buffer is reused for the next reads, a decoder may hold the chunk longer.
        if (type) chunks.push({ type, payload: this.buffer.slice(offset + 5, offset + 4 + size) });
      }
      offset += 4 + size;
    }
    if (offset > 0) {
      this.buffer.copyWithin(0, offset, this.length);
      this.length -= offset;
    }
    return chunks;
  }

  /** Bytes held for an envelope not yet whole. */
  get pending() {
    return this.length;
  }

  reset() {
    this.length = 0;
  }

  private reserve(more: number) {
    if (this.length + more <= this.buffer.length) return;
    let capacity = this.buffer.length;
    while (capacity < this.length + more) capacity *= 2;
    const grown = new Uint8Array(capacity);
    grown.set(this.buffer.subarray(0, this.length));
    this.buffer = grown;
  }
}

/** The WebCodecs codec string of an avcC record: profile, constraints and level (bytes 1–3). */
export function avcCodecString(avcC: Uint8Array): string {
  if (avcC.length < 4 || avcC[0] !== 1) return "avc1.42E01E";
  const hex = (byte: number) => byte.toString(16).padStart(2, "0").toUpperCase();
  return `avc1.${hex(avcC[1]!)}${hex(avcC[2]!)}${hex(avcC[3]!)}`;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function taggedJson(tag: number, payload: unknown): Uint8Array<ArrayBuffer> {
  const json = encoder.encode(JSON.stringify(payload));
  const out = new Uint8Array(1 + json.length);
  out[0] = tag;
  out.set(json, 1);
  return out;
}

export type TouchPhase = "begin" | "move" | "end";
/** serve-sim's orientations, as its screen config and its orientation message name them. */
export type ScreenOrientation = "portrait" | "landscape_left" | "portrait_upside_down" | "landscape_right";
export const SCREEN_ORIENTATIONS: readonly ScreenOrientation[] = ["portrait", "landscape_left", "portrait_upside_down", "landscape_right"];
export type HardwareButton = "home" | "lock" | "app_switcher" | "siri";

const clamp01 = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

/** A touch at a point of the raw framebuffer, 0..1 on each axis. */
export const touchMessage = (phase: TouchPhase, x: number, y: number) =>
  taggedJson(INPUT_TAG.touch, { type: phase, x: clamp01(x), y: clamp01(y) });
export const buttonMessage = (button: HardwareButton) => taggedJson(INPUT_TAG.button, { button });
export const keyMessage = (phase: "down" | "up", usage: number) => taggedJson(INPUT_TAG.key, { type: phase, usage });
export const orientationMessage = (orientation: ScreenOrientation) => taggedJson(INPUT_TAG.orientation, { orientation });
/** The fold's angle of a telephone that folds: 0 shut, 180 flat. Only for a screen that says `supportsHingeAngle`. */
export const hingeMessage = (requestId: number, angle: number) =>
  taggedJson(INPUT_TAG.control, { requestId, command: { control: "angle", value: Math.min(180, Math.max(0, Number.isFinite(angle) ? angle : 180)) } });

/** The screen as serve-sim describes it (0x82). */
export interface ScreenConfig {
  readonly width: number;
  readonly height: number;
  readonly orientation: ScreenOrientation;
  readonly inputUnavailable?: boolean;
  /** A telephone that folds says which of its displays the frames are of (1 its cover, 3 the one inside)… */
  readonly screenId?: number;
  /** …how far it is open, in degrees (0 shut, 180 flat)… */
  readonly hingeAngle?: number;
  /** …and whether its fold can be set from here. */
  readonly supportsHingeAngle?: boolean;
}

export type InputReply = { readonly kind: "admitted" } | { readonly kind: "screen"; readonly config: ScreenConfig };

/** One message of the input socket, or null for what the panel does not read. */
export function parseInputReply(data: ArrayBuffer | Uint8Array): InputReply | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 1) return null;
  if (bytes[0] === INPUT_REPLY.inputAdmitted) return { kind: "admitted" };
  if (bytes[0] !== INPUT_REPLY.screenConfig) return null;
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(bytes.subarray(1)));
  } catch {
    return null;
  }
  const config = screenConfig(value);
  return config ? { kind: "screen", config } : null;
}

export function screenConfig(value: unknown): ScreenConfig | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const width = Number(v.width),
    height = Number(v.height);
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  const orientation = SCREEN_ORIENTATIONS.includes(v.orientation as ScreenOrientation) ? (v.orientation as ScreenOrientation) : "portrait";
  const hingeAngle = typeof v.hingeAngle === "number" && v.hingeAngle >= 0 && v.hingeAngle <= 180 ? v.hingeAngle : undefined;
  return {
    width,
    height,
    orientation,
    ...(v.inputUnavailable === true ? { inputUnavailable: true } : {}),
    ...(typeof v.screenId === "number" && Number.isFinite(v.screenId) ? { screenId: v.screenId } : {}),
    ...(hingeAngle !== undefined ? { hingeAngle } : {}),
    ...(v.supportsHingeAngle === true ? { supportsHingeAngle: true } : {}),
  };
}

export const isLandscape = (orientation: ScreenOrientation | undefined) =>
  orientation === "landscape_left" || orientation === "landscape_right";

/**
 * How far the shown picture is turned from the frames: serve-sim may send the raw portrait
 * framebuffer while iOS is in landscape, and then the view turns it (and the touches back).
 */
export function displayRotation(screen: ScreenConfig | null, frame: { width: number; height: number } | null): 0 | 90 | 180 | -90 {
  if (!screen) return 0;
  const portraitFrames = frame ? frame.height >= frame.width : screen.height >= screen.width;
  switch (screen.orientation) {
    case "landscape_left":
      return portraitFrames ? 90 : 0;
    case "landscape_right":
      return portraitFrames ? -90 : 0;
    case "portrait_upside_down":
      return portraitFrames ? 180 : 0;
    default:
      return 0;
  }
}

/**
 * A point of what the person sees (0..1 of the shown picture) in the raw framebuffer's space,
 * undoing `displayRotation`.
 */
export function toRawPoint(x: number, y: number, rotation: 0 | 90 | 180 | -90): { x: number; y: number } {
  switch (rotation) {
    case 90:
      return { x: y, y: 1 - x };
    case -90:
      return { x: 1 - y, y: x };
    case 180:
      return { x: 1 - x, y: 1 - y };
    default:
      return { x, y };
  }
}

/**
 * Where a picture of `content` fits inside `box` (object-fit: contain): its rectangle, centred,
 * with the bands on either side.
 */
export function fitContain(box: { width: number; height: number }, content: { width: number; height: number }) {
  if (!(box.width > 0) || !(box.height > 0) || !(content.width > 0) || !(content.height > 0)) {
    return { left: 0, top: 0, width: Math.max(0, box.width), height: Math.max(0, box.height) };
  }
  const scale = Math.min(box.width / content.width, box.height / content.height);
  const width = content.width * scale,
    height = content.height * scale;
  return { left: (box.width - width) / 2, top: (box.height - height) / 2, width, height };
}

/**
 * A pointer at (clientX, clientY) over an element at `rect` showing a picture of `content`,
 * letterboxed: its place on the picture (0..1), or null in the bands. `clampOutside` keeps a drag
 * that leaves the picture on its edge instead.
 */
export function pointOnPicture(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  content: { width: number; height: number },
  clampOutside = false,
): { x: number; y: number } | null {
  const fit = fitContain(rect, content);
  if (!(fit.width > 0) || !(fit.height > 0)) return null;
  const x = (clientX - rect.left - fit.left) / fit.width,
    y = (clientY - rect.top - fit.top) / fit.height;
  if (x >= 0 && x <= 1 && y >= 0 && y <= 1) return { x, y };
  return clampOutside ? { x: clamp01(x), y: clamp01(y) } : null;
}

const HID_BY_CODE: Readonly<Record<string, number>> = {
  Enter: 0x28,
  Escape: 0x29,
  Backspace: 0x2a,
  Tab: 0x2b,
  Space: 0x2c,
  Minus: 0x2d,
  Equal: 0x2e,
  BracketLeft: 0x2f,
  BracketRight: 0x30,
  Backslash: 0x31,
  Semicolon: 0x33,
  Quote: 0x34,
  Backquote: 0x35,
  Comma: 0x36,
  Period: 0x37,
  Slash: 0x38,
  CapsLock: 0x39,
  Delete: 0x4c,
  ArrowRight: 0x4f,
  ArrowLeft: 0x50,
  ArrowDown: 0x51,
  ArrowUp: 0x52,
  ControlLeft: 0xe0,
  ShiftLeft: 0xe1,
  AltLeft: 0xe2,
  MetaLeft: 0xe3,
  ControlRight: 0xe4,
  ShiftRight: 0xe5,
  AltRight: 0xe6,
  MetaRight: 0xe7,
};

/** The USB HID usage (page 7) of a `KeyboardEvent.code`, or null for a key the simulator has not. */
export function hidUsage(code: string): number | null {
  if (/^Key[A-Z]$/.test(code)) return 0x04 + code.charCodeAt(3) - 65;
  if (/^Digit[1-9]$/.test(code)) return 0x1e + code.charCodeAt(5) - 49;
  if (code === "Digit0") return 0x27;
  return HID_BY_CODE[code] ?? null;
}

/**
 * A trackpad's scroll as a finger's swipe: the first wheel event puts a finger down where the
 * pointer is, the next ones move it against the scroll, and a quiet `idleMs` lifts it. The
 * simulator scrolls its lists with their own inertia. Timers are injected for the tests.
 */
export class WheelSwipe {
  private finger: { x: number; y: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(
    private readonly send: (phase: TouchPhase, x: number, y: number) => void,
    private readonly idleMs = 140,
    private readonly timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout },
  ) {}

  /** `at` is the pointer on the picture (0..1); `dx`, `dy` the scroll in fractions of it. */
  wheel(at: { x: number; y: number }, dx: number, dy: number) {
    if (!this.finger) {
      this.finger = { x: clamp01(at.x), y: clamp01(at.y) };
      this.send("begin", this.finger.x, this.finger.y);
    }
    // Content follows the finger: scrolling down drags the finger up.
    this.finger = { x: clamp01(this.finger.x - dx), y: clamp01(this.finger.y - dy) };
    this.send("move", this.finger.x, this.finger.y);
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = this.timers.set(() => this.lift(), this.idleMs);
  }

  /** Lifts a finger still down (the idle timer, a pointer press, the session's end). */
  lift() {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    const finger = this.finger;
    this.finger = null;
    if (finger) this.send("end", finger.x, finger.y);
  }

  get active() {
    return this.finger !== null;
  }
}
