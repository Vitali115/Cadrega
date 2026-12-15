import { Cell, deviceHttpUrl, deviceWsUrl } from "@cadrega/client";
import type { DeviceStreamInfo, DeviceTicketResult } from "@cadrega/contracts";
import { t } from "../i18n";
import {
  AvccDemuxer,
  WheelSwipe,
  avcCodecString,
  buttonMessage,
  displayRotation,
  hidUsage,
  hingeMessage,
  keyMessage,
  orientationMessage,
  parseInputReply,
  screenConfig,
  toRawPoint,
  touchMessage,
  type HardwareButton,
  type ScreenConfig,
  type ScreenOrientation,
  type TouchPhase,
} from "./deviceInputProtocol";

/**
 * One simulator's screen and input, live while the Dispositivo panel shows it: H.264 decoded with
 * WebCodecs onto a canvas, or the MJPEG stream in an `<img>` where WebCodecs cannot (missing,
 * the codec refused, the decoder failing, no frame in time); serve-sim's input socket beside it.
 * Every URL carries a ticket (5 minutes): one is renewed with `device.ticket` before any
 * connection it would not cover, and after any refusal. `stop()` leaves nothing open: no fetch,
 * no socket, no decoder, no timer, no image loading.
 */

export type DeviceStreamStatus = "idle" | "connecting" | "streaming" | "reconnecting" | "error";
export type DeviceStreamMode = "webcodecs" | "mjpeg";
export type DeviceInputState = "off" | "connecting" | "ready" | "unavailable";

export interface DeviceStreamState {
  readonly status: DeviceStreamStatus;
  readonly mode: DeviceStreamMode | null;
  /** Why it reconnects or failed, in Italian, for the overlay. */
  readonly detail?: string;
  readonly screen: ScreenConfig | null;
  /** The frames' own size (the canvas', or the image's). */
  readonly frame: { readonly width: number; readonly height: number } | null;
  readonly input: DeviceInputState;
  /** The MJPEG stream's address while in that mode. */
  readonly mjpegUrl: string | null;
  /** A frame was shown in this session: a reconnect keeps it under its veil. */
  readonly hasFrame: boolean;
}

export const IDLE_STREAM_STATE: DeviceStreamState = {
  status: "idle",
  mode: null,
  screen: null,
  frame: null,
  input: "off",
  mjpegUrl: null,
  hasFrame: false,
};

/** Draws a frame, borrowed: the source is released once this returns. */
export interface FrameSink {
  present(source: CanvasImageSource, width: number, height: number): boolean;
}

/** A canvas as large as the frames: the browser scales it to its box, nothing is lost on Retina. */
export function canvasSink(canvas: HTMLCanvasElement): FrameSink {
  let context: CanvasRenderingContext2D | null = null;
  return {
    present(source, width, height) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        context = null;
      }
      context ??= canvas.getContext("2d", { alpha: false, desynchronized: true });
      if (!context) return false;
      context.drawImage(source, 0, 0, width, height);
      return true;
    },
  };
}

/** What the session needs of an `<img>`: the MJPEG stream's element. */
export interface MjpegImage {
  src: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  addEventListener(type: "load" | "error", listener: () => void): void;
  removeEventListener(type: "load" | "error", listener: () => void): void;
  removeAttribute(name: "src"): void;
}

/** What the session needs of a WebSocket. */
export interface InputSocket {
  binaryType: BinaryType;
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: Uint8Array<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
}

export interface DeviceStreamEnvironment {
  readonly fetch: typeof fetch;
  readonly createSocket: (url: string) => InputSocket;
  /** WebCodecs, when the page has it. */
  readonly VideoDecoder?: typeof VideoDecoder;
  readonly EncodedVideoChunk?: typeof EncodedVideoChunk;
  readonly createImageBitmap?: (image: Blob) => Promise<ImageBitmap>;
  readonly now: () => number;
  readonly setTimeout: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
  /** The core's origin, where every stream path is. */
  readonly origin: string;
}

/**
 * The page's own fetch, WebSocket, WebCodecs, timers and origin; each one given in `overrides`
 * wins (a test gives them all, and `VideoDecoder: undefined` for a page without WebCodecs).
 */
export function browserEnvironment(overrides: Partial<DeviceStreamEnvironment> = {}): DeviceStreamEnvironment {
  const g = globalThis as typeof globalThis & { VideoDecoder?: typeof VideoDecoder; EncodedVideoChunk?: typeof EncodedVideoChunk };
  const has = (key: keyof DeviceStreamEnvironment) => Object.prototype.hasOwnProperty.call(overrides, key);
  const codecs = typeof g.VideoDecoder === "function" && typeof g.EncodedVideoChunk === "function";
  return {
    fetch: overrides.fetch ?? ((...args) => g.fetch(...args)),
    createSocket: overrides.createSocket ?? ((url) => new WebSocket(url) as InputSocket),
    VideoDecoder: has("VideoDecoder") ? overrides.VideoDecoder : codecs ? g.VideoDecoder : undefined,
    EncodedVideoChunk: has("EncodedVideoChunk") ? overrides.EncodedVideoChunk : codecs ? g.EncodedVideoChunk : undefined,
    createImageBitmap: has("createImageBitmap")
      ? overrides.createImageBitmap
      : typeof g.createImageBitmap === "function"
        ? (blob: Blob) => g.createImageBitmap(blob)
        : undefined,
    now: overrides.now ?? (() => Date.now()),
    setTimeout: overrides.setTimeout ?? ((fn, ms) => g.setTimeout(fn, ms)),
    clearTimeout: overrides.clearTimeout ?? ((handle) => g.clearTimeout(handle as number)),
    origin: overrides.origin ?? g.location.origin,
  };
}

export interface DeviceStreamSessionOptions {
  readonly deviceId: string;
  /** The stream as `device.status` or `device.open` gave it; null: one is asked first. */
  readonly stream: DeviceStreamInfo | null;
  readonly renewTicket: (deviceId: string) => Promise<DeviceTicketResult>;
  /** MJPEG from the start (a page that cannot decode, a test). */
  readonly preferMjpeg?: boolean;
  readonly env?: Partial<DeviceStreamEnvironment>;
}

/** A ticket this close to its end is renewed before a connection is opened with it. */
export const TICKET_MARGIN_MS = 20_000;
/** No byte of video for this long: the body is abandoned and opened again. */
export const STALL_MS = 15_000;
/** No frame decoded this long after connecting: MJPEG instead. */
export const FIRST_FRAME_MS = 12_000;
/** No MJPEG frame this long: the stream failed. */
export const MJPEG_FIRST_FRAME_MS = 15_000;
export const MJPEG_CHECK_MS = 250;
/** The waits between attempts, then the error and its «Riconnetti». */
export const RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000] as const;
/** Frames waiting in the decoder past this: it fell behind; a new body starts on a key frame. */
export const MAX_DECODE_QUEUE = 8;
const PRIME_MS = 2_000;
const FRAME_DURATION_US = 16_667;
const SOCKET_OPEN = 1;

export class DeviceStreamSession {
  readonly state = new Cell<DeviceStreamState>(IDLE_STREAM_STATE);
  readonly deviceId: string;
  private readonly env: DeviceStreamEnvironment;
  private readonly renewTicket: (deviceId: string) => Promise<DeviceTicketResult>;
  private stream: DeviceStreamInfo | null;
  private renewal: Promise<DeviceStreamInfo> | null = null;
  private running = false;
  /** Raised by every start and stop: work of an earlier one sees it changed and ends. */
  private generation = 0;
  private readonly timers = new Set<unknown>();
  private videoAbort: AbortController | null = null;
  private primeAbort: AbortController | null = null;
  private configAbort: AbortController | null = null;
  private decoder: VideoDecoder | null = null;
  private awaitingKey = true;
  private timestamp = 0;
  private decodedFrame = false;
  private webcodecsBroken: boolean;
  private socket: InputSocket | null = null;
  private inputAdmitted = false;
  private videoAttempts = 0;
  private inputAttempts = 0;
  private firstFrameTimer: unknown = null;
  private sink: FrameSink | null = null;
  private image: MjpegImage | null = null;
  private releaseImage: (() => void) | null = null;
  private readonly swipe: WheelSwipe;
  private controlId = 0;
  private readonly frameListeners = new Set<() => void>();

  constructor(options: DeviceStreamSessionOptions) {
    this.deviceId = options.deviceId;
    this.stream = options.stream && options.stream.deviceId === options.deviceId ? options.stream : null;
    this.renewTicket = options.renewTicket;
    this.env = browserEnvironment(options.env);
    this.webcodecsBroken = !!options.preferMjpeg || !this.env.VideoDecoder || !this.env.EncodedVideoChunk;
    this.swipe = new WheelSwipe(
      (phase, x, y) => this.sendRaw(phase, x, y),
      140,
      { set: ((fn: () => void, ms: number) => this.later(fn, ms)) as unknown as typeof setTimeout, clear: ((h: unknown) => this.cancel(h)) as typeof clearTimeout },
    );
  }

  /** Timers still set: none once stopped. */
  get pendingTimers() {
    return this.timers.size;
  }

  get isRunning() {
    return this.running;
  }

  setSink(sink: FrameSink | null) {
    this.sink = sink;
  }

  /**
   * Told each time a frame has been drawn on the sink (the 3D view's screen reads the same canvas
   * the frames are drawn on: one decoder, one picture). Returns how to stop being told.
   */
  onFrame(listener: () => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  /** Whether touches, scrolls and keys reach the simulator now. */
  get acceptsInput() {
    return this.running && this.inputReady();
  }

  setCanvas(canvas: HTMLCanvasElement | null) {
    this.sink = canvas ? canvasSink(canvas) : null;
  }

  /** The `<img>` of the MJPEG mode (the view mounts it only then); null detaches it. */
  setMjpegImage(image: MjpegImage | null) {
    if (this.image === image) return;
    this.detachImage();
    this.image = image;
    this.attachImage();
  }

  start() {
    if (this.running) return;
    this.running = true;
    const generation = ++this.generation;
    this.videoAttempts = 0;
    this.inputAttempts = 0;
    this.patch({ status: "connecting", detail: undefined, hasFrame: false, mjpegUrl: null, input: "connecting", mode: null });
    void this.begin(generation);
  }

  stop() {
    if (!this.running && this.state.get().status === "idle") return;
    // A finger still down (a scroll) is lifted while the socket can still say it.
    this.swipe.lift();
    this.running = false;
    this.generation++;
    this.teardown();
    this.state.set({ ...IDLE_STREAM_STATE, screen: this.state.get().screen });
  }

  /** «Riconnetti»: everything again, with a fresh ticket; WebCodecs tried again too. */
  reconnect() {
    this.stop();
    this.stream = null;
    this.webcodecsBroken = !this.env.VideoDecoder || !this.env.EncodedVideoChunk;
    this.start();
  }

  /** A touch at a point of the shown picture (0..1), turned back into the framebuffer's space. */
  touch(phase: TouchPhase, x: number, y: number) {
    if (phase === "begin") this.swipe.lift();
    this.sendRaw(phase, x, y);
  }

  /** A scroll over the picture as a swipe (`at` and the deltas in fractions of the picture). */
  wheel(at: { x: number; y: number }, dx: number, dy: number) {
    if (!this.inputReady()) return;
    this.swipe.wheel(at, dx, dy);
  }

  /** A key of the Mac's keyboard (`KeyboardEvent.code`), when the simulator has it. */
  key(code: string, phase: "down" | "up"): boolean {
    const usage = hidUsage(code);
    if (usage === null) return false;
    return this.send(keyMessage(phase, usage));
  }

  button(button: HardwareButton) {
    return this.send(buttonMessage(button));
  }

  orientation(orientation: ScreenOrientation) {
    return this.send(orientationMessage(orientation));
  }

  /** The fold of a telephone that folds, set from the 3D body: only where the simulator says it can be. */
  hinge(angle: number): boolean {
    if (!this.state.get().screen?.supportsHingeAngle) return false;
    return this.send(hingeMessage(++this.controlId, angle));
  }

  // ── the run ────────────────────────────────────────────────────────────────

  private async begin(generation: number) {
    let stream: DeviceStreamInfo;
    try {
      stream = await this.freshStream(false);
    } catch (error) {
      if (generation === this.generation) this.fail(t("device.stream.openFailed", { error: message(error) }));
      return;
    }
    if (generation !== this.generation) return;
    void this.readConfig(generation, stream);
    void this.connectInput(generation);
    if (this.webcodecsBroken) this.useMjpeg(generation, undefined);
    else void this.readVideo(generation);
  }

  /** The stream with a ticket good for a new connection: renewed near its end, or when told. */
  private freshStream(force: boolean): Promise<DeviceStreamInfo> {
    const current = this.stream;
    if (!force && current && current.expiresAt - this.env.now() > TICKET_MARGIN_MS) return Promise.resolve(current);
    this.renewal ??= this.renewTicket(this.deviceId)
      .then((result) => {
        const next = result.stream;
        if (!next || next.deviceId !== this.deviceId) throw new Error(t("device.stream.notOpen"));
        this.stream = next;
        return next;
      })
      .finally(() => {
        this.renewal = null;
      });
    return this.renewal;
  }

  private url(path: string) {
    return deviceHttpUrl(path, this.env.origin);
  }

  /** The screen's size and orientation, before the input socket says it (the bezel's shape). */
  private async readConfig(generation: number, stream: DeviceStreamInfo) {
    const abort = new AbortController();
    this.configAbort = abort;
    try {
      const response = await this.env.fetch(this.url(stream.configPath), { signal: abort.signal, cache: "no-store", credentials: "same-origin" });
      if (!response.ok) return;
      const config = screenConfig(await response.json());
      if (config && generation === this.generation && !this.state.get().screen) this.patch({ screen: config });
    } catch {
      // The socket's 0x82 says it too.
    } finally {
      if (this.configAbort === abort) this.configAbort = null;
    }
  }

  // ── video, WebCodecs ───────────────────────────────────────────────────────

  private async readVideo(generation: number) {
    const abort = new AbortController();
    this.videoAbort = abort;
    const current = () => generation === this.generation && this.videoAbort === abort && !this.webcodecsBroken;
    const demuxer = new AvccDemuxer();
    let failure: string | undefined;
    let refused = false;
    this.armFirstFrame(generation, "webcodecs");
    this.patch({ mode: "webcodecs", mjpegUrl: null });
    try {
      const stream = await this.freshStream(this.videoAttempts > 0);
      if (!current()) return;
      const response = await this.env.fetch(this.url(stream.avccPath), { signal: abort.signal, cache: "no-store", credentials: "same-origin" });
      if (!current()) {
        void response.body?.cancel().catch(() => {});
        return;
      }
      if (response.status === 401 || response.status === 403) {
        refused = true;
        throw new Error(t("device.stream.ticketRefused"));
      }
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const reader = response.body.getReader();
      try {
        for (;;) {
          const stall = this.later(() => {
            failure = t("device.stream.videoStalled");
            abort.abort();
          }, STALL_MS);
          let read: ReadableStreamReadResult<Uint8Array>;
          try {
            read = await reader.read();
          } finally {
            this.cancel(stall);
          }
          if (!current()) return;
          if (read.done) break;
          for (const chunk of demuxer.push(read.value)) {
            if (!current()) return;
            if (chunk.type === "description") {
              const configured = await this.configure(chunk.payload, current);
              if (!current()) return;
              if (!configured) {
                this.fallBack(generation, t("device.stream.codecUnsupported"));
                return;
              }
            } else if (chunk.type === "keyframe" || chunk.type === "delta") {
              if (!this.decode(chunk.type === "keyframe", chunk.payload)) {
                // Behind: a new body starts on a key frame.
                failure = t("device.stream.videoBehind");
                abort.abort();
                break;
              }
            } else if (chunk.type === "seed") {
              this.paintSeed(generation, chunk.payload);
            } else if (chunk.type === "end") {
              this.fail(t("device.stream.ended", { reason: endReason(chunk.payload) }));
              return;
            }
          }
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
    } catch (error) {
      if (!current()) return;
      failure ??= abort.signal.aborted ? undefined : message(error);
    }
    if (!current()) return;
    this.closeDecoder();
    if (this.videoAbort === abort) this.videoAbort = null;
    this.retryVideo(generation, failure ?? t("device.stream.videoInterrupted"), refused);
  }

  /**
   * The decoder for this description, when the page can decode it. `current` is asked again after
   * the codec check: a tab parked or closed meanwhile (stop, a new body) makes no decoder at all.
   */
  private async configure(avcC: Uint8Array, current: () => boolean): Promise<boolean> {
    const VideoDecoderClass = this.env.VideoDecoder;
    if (!VideoDecoderClass) return false;
    const config: VideoDecoderConfig = { codec: avcCodecString(avcC), description: avcC, optimizeForLatency: true };
    const support = await VideoDecoderClass.isConfigSupported(config).catch(() => ({ supported: false }));
    if (!current()) return false;
    if (!support.supported) return false;
    try {
      if (!this.decoder || this.decoder.state === "closed") this.decoder = this.makeDecoder(VideoDecoderClass);
      this.decoder.configure(config);
      this.awaitingKey = true;
      return true;
    } catch {
      return false;
    }
  }

  private makeDecoder(VideoDecoderClass: typeof VideoDecoder): VideoDecoder {
    const generation = this.generation;
    const decoder: VideoDecoder = new VideoDecoderClass({
      output: (frame) => {
        try {
          if (generation === this.generation && this.decoder === decoder) {
            this.decodedFrame = true;
            this.present(frame, frame.displayWidth, frame.displayHeight);
          }
        } finally {
          // Every frame closed, painted or not: GPU memory is never held by a frame we dropped.
          frame.close();
        }
      },
      error: () => {
        if (generation !== this.generation || this.decoder !== decoder) return;
        this.fallBack(generation, t("device.stream.decoderStopped"));
      },
    });
    return decoder;
  }

  /** False when the decoder has fallen behind. */
  private decode(isKey: boolean, data: Uint8Array): boolean {
    const decoder = this.decoder;
    const Chunk = this.env.EncodedVideoChunk;
    if (!decoder || decoder.state !== "configured" || !Chunk) return true;
    if (this.awaitingKey) {
      if (!isKey) return true;
      this.awaitingKey = false;
    }
    if (decoder.decodeQueueSize > MAX_DECODE_QUEUE) return false;
    try {
      decoder.decode(new Chunk({ type: isKey ? "key" : "delta", timestamp: this.timestamp, data }));
      this.timestamp += FRAME_DURATION_US;
    } catch {
      this.fallBack(this.generation, t("device.stream.decoderStopped"));
      return false;
    }
    return true;
  }

  private paintSeed(generation: number, jpeg: Uint8Array) {
    if (this.decodedFrame || !this.env.createImageBitmap) return;
    void this.env
      .createImageBitmap(new Blob([jpeg as BlobPart], { type: "image/jpeg" }))
      .then((bitmap) => {
        try {
          if (generation === this.generation && !this.decodedFrame) this.present(bitmap, bitmap.width, bitmap.height);
        } finally {
          bitmap.close();
        }
      })
      .catch(() => {});
  }

  private present(source: CanvasImageSource, width: number, height: number) {
    if (!this.running) return;
    const shown = this.sink?.present(source, width, height) ?? false;
    if (!shown) return;
    this.frameShown(width, height);
    for (const listener of this.frameListeners) listener();
  }

  private frameShown(width: number, height: number) {
    this.videoAttempts = 0;
    this.cancel(this.firstFrameTimer);
    this.firstFrameTimer = null;
    const state = this.state.get();
    if (state.status !== "streaming" || state.frame?.width !== width || state.frame.height !== height || !state.hasFrame) {
      this.patch({ status: "streaming", detail: undefined, frame: { width, height }, hasFrame: true });
    }
  }

  private closeDecoder() {
    const decoder = this.decoder;
    this.decoder = null;
    this.awaitingKey = true;
    try {
      if (decoder && decoder.state !== "closed") decoder.close();
    } catch {
      // already closed
    }
  }

  private armFirstFrame(generation: number, mode: DeviceStreamMode) {
    if (this.firstFrameTimer !== null) return;
    this.firstFrameTimer = this.later(() => {
      this.firstFrameTimer = null;
      if (generation !== this.generation || this.state.get().status === "streaming") return;
      // Connected and silent: MJPEG. Still failing to connect (a refusal, the hub away): the
      // retries decide, MJPEG would meet the same.
      if (mode === "webcodecs" && this.state.get().mode === "webcodecs") {
        if (this.videoAttempts === 0) this.fallBack(generation, t("device.stream.noH264Frame"));
      }
      else if (this.state.get().mode === "mjpeg") this.retryMjpeg(generation, t("device.stream.noImage"));
    }, mode === "webcodecs" ? FIRST_FRAME_MS : MJPEG_FIRST_FRAME_MS);
  }

  /** WebCodecs gives up for this session: MJPEG from here on. */
  private fallBack(generation: number, detail: string) {
    if (generation !== this.generation || this.webcodecsBroken) return;
    this.webcodecsBroken = true;
    this.videoAbort?.abort();
    this.videoAbort = null;
    this.closeDecoder();
    this.useMjpeg(generation, detail);
  }

  private retryVideo(generation: number, detail: string, refused: boolean) {
    const delay = RETRY_DELAYS_MS[this.videoAttempts];
    if (delay === undefined) {
      this.fail(refused ? t("device.stream.ticketRejected") : t("device.stream.notResponding"));
      return;
    }
    this.videoAttempts++;
    this.patch({ status: this.state.get().hasFrame ? "reconnecting" : "connecting", detail });
    this.later(() => {
      if (generation === this.generation && !this.webcodecsBroken) void this.readVideo(generation);
    }, delay);
  }

  // ── video, MJPEG ───────────────────────────────────────────────────────────

  private useMjpeg(generation: number, detail: string | undefined) {
    this.cancel(this.firstFrameTimer);
    this.firstFrameTimer = null;
    this.patch({ mode: "mjpeg", status: this.state.get().hasFrame ? "reconnecting" : "connecting", detail });
    void this.freshStream(this.videoAttempts > 0).then(
      (stream) => {
        if (generation !== this.generation) return;
        this.armFirstFrame(generation, "mjpeg");
        this.detachImage();
        this.patch({ mjpegUrl: this.url(stream.mjpegPath) });
        this.attachImage();
      },
      (error) => {
        if (generation === this.generation) this.fail(t("device.stream.openFailed", { error: message(error) }));
      },
    );
  }

  private attachImage() {
    const image = this.image,
      url = this.state.get().mjpegUrl;
    if (!image || !url || !this.running || this.state.get().mode !== "mjpeg") return;
    const generation = this.generation;
    let check: unknown = null;
    let released = false;
    const look = () => {
      if (released) return;
      this.cancel(check);
      check = null;
      if (image.naturalWidth > 0 && image.naturalHeight > 0) this.frameShown(image.naturalWidth, image.naturalHeight);
      // A multipart image may say nothing until its response ends: it is looked at until it shows.
      else check = this.later(look, MJPEG_CHECK_MS);
    };
    const failed = () => {
      if (released) return;
      this.retryMjpeg(generation, t("device.stream.mjpegInterrupted"));
    };
    image.addEventListener("load", look);
    image.addEventListener("error", failed);
    this.releaseImage = () => {
      released = true;
      this.cancel(check);
      image.removeEventListener("load", look);
      image.removeEventListener("error", failed);
      // Its source removed, the browser closes the multipart response.
      image.removeAttribute("src");
    };
    image.src = url;
    look();
  }

  private detachImage() {
    this.releaseImage?.();
    this.releaseImage = null;
  }

  private retryMjpeg(generation: number, detail: string) {
    if (generation !== this.generation) return;
    this.detachImage();
    const delay = RETRY_DELAYS_MS[this.videoAttempts];
    if (delay === undefined) {
      this.fail(t("device.stream.noFrames"));
      return;
    }
    this.videoAttempts++;
    this.patch({ status: this.state.get().hasFrame ? "reconnecting" : "connecting", detail, mjpegUrl: null });
    this.later(() => {
      if (generation === this.generation) this.useMjpeg(generation, detail);
    }, delay);
  }

  // ── input ──────────────────────────────────────────────────────────────────

  /**
   * serve-sim admits input and says its screen once its capture runs, which the AVCC body does
   * not reliably start and one MJPEG request does: one, read once and abandoned.
   */
  private async prime(generation: number, stream: DeviceStreamInfo) {
    if (this.webcodecsBroken) return;
    const abort = new AbortController();
    this.primeAbort = abort;
    const timer = this.later(() => abort.abort(), PRIME_MS);
    try {
      const response = await this.env.fetch(this.url(stream.mjpegPath), { signal: abort.signal, cache: "no-store", credentials: "same-origin" });
      if (generation === this.generation) await response.body?.getReader().read();
    } catch {
      // Only a nudge.
    } finally {
      this.cancel(timer);
      abort.abort();
      if (this.primeAbort === abort) this.primeAbort = null;
    }
  }

  private async connectInput(generation: number) {
    let stream: DeviceStreamInfo;
    try {
      stream = await this.freshStream(this.inputAttempts > 0);
    } catch {
      if (generation === this.generation) this.patch({ input: "off" });
      return;
    }
    if (generation !== this.generation) return;
    await this.prime(generation, stream);
    if (generation !== this.generation) return;
    let socket: InputSocket;
    try {
      socket = this.env.createSocket(deviceWsUrl(stream.inputWsPath, this.env.origin));
    } catch {
      this.retryInput(generation);
      return;
    }
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.inputAdmitted = false;
    this.patch({ input: "connecting" });
    socket.onmessage = (event) => {
      if (generation !== this.generation || this.socket !== socket) return;
      if (!(event.data instanceof ArrayBuffer)) return;
      const reply = parseInputReply(event.data);
      if (!reply) return;
      if (reply.kind === "admitted") {
        this.inputAdmitted = true;
        this.inputAttempts = 0;
        this.patch({ input: this.state.get().screen?.inputUnavailable ? "unavailable" : "ready" });
      } else {
        const unavailable = reply.config.inputUnavailable === true;
        this.patch({ screen: reply.config, input: unavailable ? "unavailable" : this.inputAdmitted ? "ready" : "connecting" });
      }
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.inputAdmitted = false;
      this.swipe.lift();
      if (generation !== this.generation) return;
      this.retryInput(generation);
    };
    socket.onerror = () => {
      try {
        socket.close();
      } catch {
        // closing
      }
    };
  }

  private retryInput(generation: number) {
    const delay = RETRY_DELAYS_MS[this.inputAttempts];
    if (delay === undefined) {
      this.patch({ input: "off" });
      return;
    }
    this.inputAttempts++;
    this.patch({ input: "connecting" });
    this.later(() => {
      if (generation === this.generation) void this.connectInput(generation);
    }, delay);
  }

  private inputReady() {
    return !!this.socket && this.socket.readyState === SOCKET_OPEN && this.inputAdmitted && this.state.get().input === "ready";
  }

  private send(bytes: Uint8Array<ArrayBuffer>): boolean {
    if (!this.running || !this.inputReady()) return false;
    try {
      this.socket!.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  private sendRaw(phase: TouchPhase, x: number, y: number) {
    const state = this.state.get();
    const raw = toRawPoint(x, y, displayRotation(state.screen, state.frame));
    this.send(touchMessage(phase, raw.x, raw.y));
  }

  // ── bookkeeping ────────────────────────────────────────────────────────────

  private fail(detail: string) {
    const screen = this.state.get().screen,
      hasFrame = this.state.get().hasFrame;
    this.swipe.lift();
    this.generation++;
    this.running = false;
    this.teardown();
    this.state.set({ ...IDLE_STREAM_STATE, status: "error", detail, screen, hasFrame });
  }

  private teardown() {
    this.swipe.lift();
    for (const handle of this.timers) this.env.clearTimeout(handle);
    this.timers.clear();
    this.firstFrameTimer = null;
    this.videoAbort?.abort();
    this.videoAbort = null;
    this.primeAbort?.abort();
    this.primeAbort = null;
    this.configAbort?.abort();
    this.configAbort = null;
    this.closeDecoder();
    this.decodedFrame = false;
    this.timestamp = 0;
    this.detachImage();
    const socket = this.socket;
    this.socket = null;
    this.inputAdmitted = false;
    if (socket) {
      socket.onmessage = socket.onclose = socket.onerror = socket.onopen = null;
      try {
        socket.close(1000, "closed");
      } catch {
        // already closed
      }
    }
  }

  private later(fn: () => void, ms: number): unknown {
    const handle: unknown = this.env.setTimeout(() => {
      this.timers.delete(handle);
      fn();
    }, ms);
    this.timers.add(handle);
    return handle;
  }

  private cancel(handle: unknown) {
    if (handle === null || handle === undefined || !this.timers.has(handle)) return;
    this.timers.delete(handle);
    this.env.clearTimeout(handle);
  }

  private patch(next: Partial<DeviceStreamState>) {
    this.state.set({ ...this.state.get(), ...next });
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function endReason(payload: Uint8Array): string {
  try {
    const value = JSON.parse(new TextDecoder().decode(payload)) as { reason?: unknown };
    return typeof value.reason === "string" && value.reason ? value.reason.slice(0, 120) : t("device.stream.closedReason");
  } catch {
    return t("device.stream.closedReason");
  }
}
