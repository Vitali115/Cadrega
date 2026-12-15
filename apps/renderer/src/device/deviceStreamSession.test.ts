import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceStreamInfo, DeviceTicketResult } from "@cadrega/contracts";
import { INPUT_TAG } from "./deviceInputProtocol";
import {
  DeviceStreamSession,
  FIRST_FRAME_MS,
  RETRY_DELAYS_MS,
  TICKET_MARGIN_MS,
  type DeviceStreamEnvironment,
  type FrameSink,
  type InputSocket,
  type MjpegImage,
} from "./deviceStreamSession";

const ORIGIN = "http://127.0.0.1:4321";
const UDID = "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE";
const NOW = 1_000_000;

function streamInfo(ticket: string, expiresAt = NOW + 5 * 60_000): DeviceStreamInfo {
  const base = "/api/device/proxy/vendor/serve-sim";
  return {
    deviceId: UDID,
    avccPath: `${base}/helper/${UDID}/stream.avcc?ticket=${ticket}`,
    mjpegPath: `${base}/helper/${UDID}/stream.mjpeg?ticket=${ticket}`,
    inputWsPath: `${base}/helper/ws?device=${UDID}&ticket=${ticket}`,
    screenshotPath: `${base}/api/screenshot?device=${UDID}&ticket=${ticket}`,
    configPath: `${base}/helper/${UDID}/config?ticket=${ticket}`,
    ticket,
    expiresAt,
  };
}

const envelope = (tag: number, payload: number[]) => {
  const size = payload.length + 1;
  return new Uint8Array([(size >>> 24) & 0xff, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff, tag, ...payload]);
};
const AVCC = [1, 0x64, 0x00, 0x1f, 0xff];

/** A body the test feeds: `push` bytes, `end` it. Its cancel and the fetch's abort are seen. */
function controlledBody() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start: (c) => {
      controller = c;
    },
    cancel: () => {
      cancelled = true;
    },
  });
  return {
    body,
    // A body the session let go is closed: what comes after is lost, as on the wire.
    push: (bytes: Uint8Array) => {
      try {
        controller.enqueue(bytes);
      } catch {
        // closed
      }
    },
    end: () => {
      try {
        controller.close();
      } catch {
        // closed already
      }
    },
    get cancelled() {
      return cancelled;
    },
  };
}

class FakeSocket implements InputSocket {
  static all: FakeSocket[] = [];
  binaryType: BinaryType = "blob";
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  sent: Uint8Array[] = [];
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: Uint8Array<ArrayBuffer>) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }
  reply(bytes: number[] | Uint8Array) {
    const data = (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).slice().buffer;
    this.onmessage?.({ data } as MessageEvent);
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({ code: 1006 } as CloseEvent);
  }
}

interface FakeFrame {
  displayWidth: number;
  displayHeight: number;
  close: ReturnType<typeof vi.fn>;
}

/** WebCodecs as a test drives it: every decode comes out as a frame at once. */
function fakeCodecs(options: { supported?: boolean; failDecode?: boolean } = {}) {
  const decoders: FakeDecoder[] = [];
  const frames: FakeFrame[] = [];
  class FakeDecoder {
    state: "unconfigured" | "configured" | "closed" = "unconfigured";
    decodeQueueSize = 0;
    configured: VideoDecoderConfig[] = [];
    constructor(private readonly init: VideoDecoderInit) {
      decoders.push(this);
    }
    static isConfigSupported = vi.fn(async (config: VideoDecoderConfig) => ({ supported: options.supported ?? true, config }));
    configure(config: VideoDecoderConfig) {
      this.configured.push(config);
      this.state = "configured";
    }
    decode(chunk: { type: string }) {
      if (options.failDecode) {
        this.init.error(new DOMException("broken") as never);
        return;
      }
      const frame: FakeFrame = { displayWidth: 1179, displayHeight: 2556, close: vi.fn() };
      frames.push(frame);
      void chunk;
      this.init.output(frame as unknown as VideoFrame);
    }
    close() {
      this.state = "closed";
    }
  }
  class FakeChunk {
    constructor(readonly init: { type: string; timestamp: number; data: Uint8Array }) {}
  }
  return {
    decoders,
    frames,
    VideoDecoder: FakeDecoder as unknown as typeof VideoDecoder,
    EncodedVideoChunk: FakeChunk as unknown as typeof EncodedVideoChunk,
  };
}

function fakeImage(): MjpegImage & { listeners: Map<string, () => void>; removed: number; width: number } {
  const listeners = new Map<string, () => void>();
  const image = {
    src: "",
    width: 0,
    get naturalWidth() {
      return image.width;
    },
    get naturalHeight() {
      return image.width ? 2556 : 0;
    },
    listeners,
    removed: 0,
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
    removeAttribute: () => {
      image.src = "";
      image.removed++;
    },
  };
  return image;
}

interface Harness {
  session: DeviceStreamSession;
  fetches: { url: string; signal: AbortSignal }[];
  bodies: Map<string, ReturnType<typeof controlledBody>>;
  renew: ReturnType<typeof vi.fn>;
  presented: number[];
}

function harness(options: {
  stream?: DeviceStreamInfo | null;
  codecs?: ReturnType<typeof fakeCodecs> | null;
  avccStatus?: number;
  now?: () => number;
}): Harness {
  const fetches: Harness["fetches"] = [];
  const bodies = new Map<string, ReturnType<typeof controlledBody>>();
  let tickets = 0;
  const renew = vi.fn(async (): Promise<DeviceTicketResult> => {
    const info = streamInfo(`renewed-${++tickets}`);
    return { ticket: info.ticket, expiresAt: info.expiresAt, stream: info };
  });
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    fetches.push({ url, signal: init!.signal! });
    if (url.includes("/config?")) return new Response(JSON.stringify({ width: 1179, height: 2556, orientation: "portrait" }));
    const body = controlledBody();
    bodies.set(url, body);
    init!.signal!.addEventListener("abort", () => body.end());
    if (url.includes("stream.avcc") && options.avccStatus) return new Response(null, { status: options.avccStatus });
    return new Response(body.body);
  }) as unknown as typeof globalThis.fetch;
  const codecs = options.codecs === undefined ? fakeCodecs() : options.codecs;
  const env: Partial<DeviceStreamEnvironment> = {
    fetch,
    createSocket: (url) => new FakeSocket(url),
    VideoDecoder: codecs?.VideoDecoder,
    EncodedVideoChunk: codecs?.EncodedVideoChunk,
    createImageBitmap: undefined,
    now: options.now ?? (() => NOW),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    origin: ORIGIN,
  };
  const session = new DeviceStreamSession({
    deviceId: UDID,
    stream: options.stream === undefined ? streamInfo("first") : options.stream,
    renewTicket: renew,
    env,
  });
  const presented: number[] = [];
  const sink: FrameSink = { present: (_source, width) => (presented.push(width), true) };
  session.setSink(sink);
  return { session, fetches, bodies, renew, presented };
}

/** Lets the session's promises run (fetches, reads, isConfigSupported). */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(0);
};
const avccBody = (h: Harness) => [...h.bodies.entries()].reverse().find(([url]) => url.includes("stream.avcc"))?.[1];
/** serve-sim answers the MJPEG nudge with a first part: the input socket opens after it. */
const answerPrime = async (h: Harness) => {
  const prime = [...h.bodies.entries()].reverse().find(([url]) => url.includes("stream.mjpeg"));
  prime?.[1].push(new Uint8Array([0xff]));
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the H.264 stream with WebCodecs", () => {
  it("checks the codec, decodes from the key frame, paints each frame and closes it", async () => {
    const codecs = fakeCodecs();
    const h = harness({ codecs });
    h.session.start();
    await settle();
    const body = avccBody(h)!;
    expect(h.fetches.find((f) => f.url.includes("stream.avcc"))!.url).toBe(`${ORIGIN}${streamInfo("first").avccPath}`);
    body.push(envelope(1, AVCC));
    await settle();
    expect((codecs.VideoDecoder as unknown as { isConfigSupported: ReturnType<typeof vi.fn> }).isConfigSupported).toHaveBeenCalledWith(
      expect.objectContaining({ codec: "avc1.64001F", optimizeForLatency: true }),
    );
    // A delta before any key frame is not decoded.
    body.push(envelope(3, [1]));
    await settle();
    expect(codecs.frames).toHaveLength(0);
    body.push(envelope(2, [2, 2]));
    body.push(envelope(3, [3]));
    await settle();
    expect(codecs.frames).toHaveLength(2);
    expect(codecs.frames.every((f) => f.close.mock.calls.length === 1)).toBe(true);
    expect(h.presented).toEqual([1179, 1179]);
    expect(h.session.state.get()).toMatchObject({ status: "streaming", mode: "webcodecs", hasFrame: true, frame: { width: 1179, height: 2556 } });
    h.session.stop();
  });

  it("opens the input socket on the same origin with its ticket, sends touches only once admitted, turned back into the framebuffer", async () => {
    const h = harness({});
    h.session.start();
    await settle();
    // The MJPEG nudge that starts serve-sim's capture, read once and abandoned.
    const prime = h.fetches.find((f) => f.url.includes("stream.mjpeg"))!;
    h.bodies.get(prime.url)!.push(new Uint8Array([1]));
    await settle();
    expect(prime.signal.aborted).toBe(true);
    const socket = FakeSocket.all[0]!;
    expect(socket.url).toBe(`ws://127.0.0.1:4321${streamInfo("first").inputWsPath}`);
    expect(socket.binaryType).toBe("arraybuffer");
    socket.open();
    h.session.touch("begin", 0.5, 0.5);
    expect(socket.sent).toHaveLength(0);
    socket.reply([0x83]);
    expect(h.session.state.get().input).toBe("ready");
    h.session.touch("begin", 0.1, 0.2);
    expect(socket.sent[0]![0]).toBe(INPUT_TAG.touch);
    expect(JSON.parse(new TextDecoder().decode(socket.sent[0]!.subarray(1)))).toEqual({ type: "begin", x: 0.1, y: 0.2 });
    // Landscape iOS on portrait frames: the shown top-left is the framebuffer's bottom-left.
    socket.reply(new Uint8Array([0x82, ...new TextEncoder().encode(JSON.stringify({ width: 1179, height: 2556, orientation: "landscape_left" }))]));
    h.session.touch("move", 0, 0);
    expect(JSON.parse(new TextDecoder().decode(socket.sent[1]!.subarray(1)))).toEqual({ type: "move", x: 0, y: 1 });
    expect(h.session.key("KeyA", "down")).toBe(true);
    expect(socket.sent[2]![0]).toBe(INPUT_TAG.key);
    expect(h.session.key("F19", "down")).toBe(false);
    h.session.stop();
  });
});

describe("the same stream under another view (the body in 3D)", () => {
  it("a listener to the frames comes and goes: one request, one decoder, one socket, and every frame still painted where it was", async () => {
    const codecs = fakeCodecs();
    const h = harness({ codecs });
    h.session.start();
    await settle();
    const body = avccBody(h)!;
    body.push(envelope(1, AVCC));
    body.push(envelope(2, [2, 2]));
    await settle();
    expect(h.presented).toHaveLength(1);
    const requests = h.fetches.length,
      sockets = FakeSocket.all.length;
    // The 3D view arrives: it listens, and that is all it does to the session.
    const seen = vi.fn();
    const off = h.session.onFrame(seen);
    body.push(envelope(3, [3]));
    body.push(envelope(3, [4]));
    await settle();
    expect(seen).toHaveBeenCalledTimes(2);
    expect(h.presented).toHaveLength(3);
    // …and goes (2D again): the frames go on, to the same sink, from the same decoder.
    off();
    body.push(envelope(3, [5]));
    await settle();
    expect(seen).toHaveBeenCalledTimes(2);
    expect(h.presented).toHaveLength(4);
    expect(h.fetches).toHaveLength(requests);
    expect(FakeSocket.all).toHaveLength(sockets);
    expect(codecs.decoders).toHaveLength(1);
    expect(codecs.frames.every((f) => f.close.mock.calls.length === 1)).toBe(true);
    expect(h.session.state.get()).toMatchObject({ status: "streaming", mode: "webcodecs", hasFrame: true });
    h.session.stop();
  });

  it("a listener that throws away its own subscription twice, or after the stop, harms nothing", async () => {
    const h = harness({});
    const off = h.session.onFrame(() => {});
    off();
    off();
    h.session.start();
    await settle();
    h.session.stop();
    off();
    expect(h.session.pendingTimers).toBe(0);
  });

  it("the fold goes to the simulator only when its screen says it takes it", async () => {
    const h = harness({});
    h.session.start();
    await settle();
    await answerPrime(h);
    const socket = FakeSocket.all[0]!;
    socket.open();
    expect(h.session.acceptsInput).toBe(false);
    socket.reply([0x83]);
    expect(h.session.acceptsInput).toBe(true);
    // A telephone that does not fold (every simulator installed today): the fold stays in the view.
    expect(h.session.hinge(90)).toBe(false);
    expect(socket.sent).toHaveLength(0);
    const config = { width: 1600, height: 1125, orientation: "portrait", screenId: 3, hingeAngle: 180, supportsHingeAngle: true };
    socket.reply(new Uint8Array([0x82, ...new TextEncoder().encode(JSON.stringify(config))]));
    expect(h.session.state.get().screen).toMatchObject({ screenId: 3, hingeAngle: 180, supportsHingeAngle: true });
    expect(h.session.hinge(90)).toBe(true);
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]![0]).toBe(INPUT_TAG.control);
    expect(JSON.parse(new TextDecoder().decode(socket.sent[0]!.subarray(1)))).toEqual({ requestId: 1, command: { control: "angle", value: 90 } });
    h.session.stop();
    expect(h.session.acceptsInput).toBe(false);
  });
});

describe("falling back to MJPEG", () => {
  it("when this browser cannot decode the stream's codec", async () => {
    const h = harness({ codecs: fakeCodecs({ supported: false }) });
    h.session.start();
    await settle();
    avccBody(h)!.push(envelope(1, AVCC));
    await settle();
    expect(h.session.state.get().mode).toBe("mjpeg");
    expect(h.session.state.get().mjpegUrl).toBe(`${ORIGIN}${streamInfo("first").mjpegPath}`);
    // The AVCC body is let go.
    expect(h.fetches.find((f) => f.url.includes("stream.avcc"))!.signal.aborted).toBe(true);
    const image = fakeImage();
    h.session.setMjpegImage(image);
    expect(image.src).toBe(h.session.state.get().mjpegUrl);
    expect(h.session.state.get().status).not.toBe("streaming");
    image.width = 1179;
    await vi.advanceTimersByTimeAsync(300);
    expect(h.session.state.get()).toMatchObject({ status: "streaming", mode: "mjpeg", frame: { width: 1179, height: 2556 } });
    h.session.stop();
    expect(image.src).toBe("");
    expect(h.session.pendingTimers).toBe(0);
  });

  it("at once when the page has no WebCodecs: no AVCC request at all", async () => {
    const h = harness({ codecs: null });
    h.session.start();
    await settle();
    expect(h.session.state.get().mode).toBe("mjpeg");
    expect(h.fetches.some((f) => f.url.includes("stream.avcc"))).toBe(false);
    h.session.stop();
  });

  it("when the decoder fails, and when no frame comes in time", async () => {
    const broken = harness({ codecs: fakeCodecs({ failDecode: true }) });
    broken.session.start();
    await settle();
    const body = avccBody(broken)!;
    body.push(envelope(1, AVCC));
    body.push(envelope(2, [1]));
    await settle();
    expect(broken.session.state.get().mode).toBe("mjpeg");
    broken.session.stop();

    const silent = harness({});
    silent.session.start();
    await settle();
    await vi.advanceTimersByTimeAsync(FIRST_FRAME_MS);
    expect(silent.session.state.get().mode).toBe("mjpeg");
    silent.session.stop();
  });
});

describe("tickets", () => {
  it("renews one that ends within the margin before connecting, and uses the new one everywhere", async () => {
    const h = harness({ stream: streamInfo("old", NOW + TICKET_MARGIN_MS - 1) });
    h.session.start();
    await settle();
    await answerPrime(h);
    expect(h.renew).toHaveBeenCalledTimes(1);
    expect(h.renew).toHaveBeenCalledWith(UDID);
    expect(h.fetches.length).toBeGreaterThan(0);
    expect(h.fetches.every((f) => f.url.includes("ticket=renewed-1"))).toBe(true);
    expect(FakeSocket.all[0]?.url).toContain("ticket=renewed-1");
    h.session.stop();
  });

  it("asks one when it has none, and a fresh one for every reconnection after a refusal", async () => {
    const h = harness({ stream: null });
    h.session.start();
    await settle();
    await answerPrime(h);
    expect(h.renew).toHaveBeenCalledTimes(1);
    // The video body ends: the next attempt uses a fresh ticket.
    avccBody(h)!.end();
    await settle();
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
    await settle();
    expect(h.renew).toHaveBeenCalledTimes(2);
    expect([...h.bodies.keys()].filter((u) => u.includes("stream.avcc")).at(-1)).toContain("ticket=renewed-2");
    // The input socket closes: a fresh ticket again before it opens anew.
    FakeSocket.all[0]!.drop();
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
    await settle();
    expect(h.renew).toHaveBeenCalledTimes(3);
    await answerPrime(h);
    expect(FakeSocket.all).toHaveLength(2);
    expect(FakeSocket.all.at(-1)!.url).toContain("ticket=renewed-3");
    h.session.stop();
  });

  it("says the error once the retries are spent, and «Riconnetti» starts over", async () => {
    const h = harness({ avccStatus: 403 });
    h.session.start();
    await settle();
    for (const delay of RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      await settle();
    }
    expect(h.session.state.get().status).toBe("error");
    expect(h.session.state.get().detail).toMatch(/biglietto/);
    expect(h.session.pendingTimers).toBe(0);
    h.session.reconnect();
    await settle();
    expect(h.session.state.get().status).toBe("connecting");
    h.session.stop();
  });

  it("fails cleanly when the simulator was closed meanwhile (no ticket for it)", async () => {
    const h = harness({ stream: null });
    h.renew.mockRejectedValueOnce(new Error("No open simulator: open one first."));
    h.session.start();
    await settle();
    expect(h.session.state.get().status).toBe("error");
    expect(h.session.pendingTimers).toBe(0);
  });
});

describe("cleanup", () => {
  it("leaves nothing open when stopped: no body, no socket, no decoder, no timer", async () => {
    const codecs = fakeCodecs();
    const h = harness({ codecs });
    h.session.start();
    await settle();
    const body = avccBody(h)!;
    body.push(envelope(1, AVCC));
    body.push(envelope(2, [1]));
    await settle();
    await answerPrime(h);
    const socket = FakeSocket.all[0]!;
    socket.open();
    socket.reply([0x83]);
    h.session.wheel({ x: 0.5, y: 0.5 }, 0, 0.1);
    expect(h.session.pendingTimers).toBeGreaterThan(0);
    h.session.stop();
    // Every body still streaming is let go (the config's answer was whole already).
    expect(h.fetches.filter((f) => !f.url.includes("/config?")).every((f) => f.signal.aborted)).toBe(true);
    expect(socket.closed).toBe(true);
    expect(codecs.decoders.every((d) => d.state === "closed")).toBe(true);
    expect(h.session.pendingTimers).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    // The swipe's finger was lifted before the socket went.
    expect(JSON.parse(new TextDecoder().decode(socket.sent.at(-1)!.subarray(1))).type).toBe("end");
    expect(h.session.state.get().status).toBe("idle");
    // Work of the stopped run paints nothing.
    body.push(envelope(3, [1]));
    await settle();
    expect(h.presented).toHaveLength(1);
  });

  it("a stop while the codec is being checked makes no decoder when the check answers", async () => {
    const codecs = fakeCodecs();
    const check = (codecs.VideoDecoder as unknown as { isConfigSupported: ReturnType<typeof vi.fn> }).isConfigSupported;
    let answer!: (value: VideoDecoderSupport) => void;
    check.mockImplementationOnce(() => new Promise<VideoDecoderSupport>((resolve) => (answer = resolve)));
    const h = harness({ codecs });
    h.session.start();
    await settle();
    avccBody(h)!.push(envelope(1, AVCC));
    await settle();
    expect(check).toHaveBeenCalledTimes(1);

    h.session.stop();
    answer({ supported: true, config: { codec: "avc1.64001F" } });
    await settle();
    expect(codecs.decoders).toHaveLength(0);
    expect(h.session.state.get().status).toBe("idle");
    expect(h.session.pendingTimers).toBe(0);
  });

  it("a stale codec check does not touch the decoder of the stream that replaced it", async () => {
    const codecs = fakeCodecs();
    const check = (codecs.VideoDecoder as unknown as { isConfigSupported: ReturnType<typeof vi.fn> }).isConfigSupported;
    let answer!: (value: VideoDecoderSupport) => void;
    check.mockImplementationOnce(() => new Promise<VideoDecoderSupport>((resolve) => (answer = resolve)));
    const h = harness({ codecs });
    h.session.start();
    await settle();
    avccBody(h)!.push(envelope(1, AVCC));
    await settle();

    // Parked and shown again: a new run, its own body and its own decoder.
    h.session.stop();
    h.session.start();
    await settle();
    const replacement = avccBody(h)!;
    replacement.push(envelope(1, AVCC));
    await settle();
    expect(codecs.decoders).toHaveLength(1);
    const decoder = codecs.decoders[0]!;
    expect(decoder.configured).toHaveLength(1);

    // The first run's check answers late: nothing made, nothing configured again.
    answer({ supported: true, config: { codec: "avc1.64001F" } });
    await settle();
    expect(codecs.decoders).toHaveLength(1);
    expect(decoder.configured).toHaveLength(1);
    expect(decoder.state).toBe("configured");
    replacement.push(envelope(2, [2, 2]));
    await settle();
    expect(codecs.frames).toHaveLength(1);
    h.session.stop();
  });

  it("a stop while the ticket is on its way opens nothing when it arrives", async () => {
    const h = harness({ stream: null });
    let resolve!: (value: DeviceTicketResult) => void;
    h.renew.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    h.session.start();
    await settle();
    h.session.stop();
    const info = streamInfo("late");
    resolve({ ticket: info.ticket, expiresAt: info.expiresAt, stream: info });
    await settle();
    expect(h.fetches).toHaveLength(0);
    expect(FakeSocket.all).toHaveLength(0);
    expect(h.session.pendingTimers).toBe(0);
  });
});
