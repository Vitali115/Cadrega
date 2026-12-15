/**
 * The person's picture in a video call (video.ts): the camera or a shared screen opened as
 * asked, a frame taken as a JPEG no wider than 640 px and within the core's limit, given to
 * the core while the person speaks (at once, every four seconds, and as they finish) and on
 * «Invia fotogramma».
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { VOICE_FRAME_MAX_BYTES } from "@cadrega/contracts";
import { FRAME_EVERY_MS, VideoCapture, base64Bytes, captureFrame, frameSize, type FrameCanvas, type VideoFrame } from "./video";

afterEach(() => vi.useRealTimers());

/** A canvas whose JPEG weighs what `bytes` says for the size and quality asked. */
function canvas(bytes: (width: number, height: number, quality: number) => number) {
  const drawn: Array<[number, number]> = [];
  const asked: Array<{ type: string; quality?: number; width: number; height: number }> = [];
  const c: FrameCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: (_s, _x, _y, w, h) => void drawn.push([w, h]) }),
    toDataURL(type, quality) {
      asked.push({ type, quality, width: c.width, height: c.height });
      const size = bytes(c.width, c.height, quality ?? 1);
      return `data:image/jpeg;base64,${"A".repeat(Math.ceil(size / 3) * 4)}`;
    },
  };
  return { c, drawn, asked };
}

describe("a frame", () => {
  it("is at most 640 px on its longer side, never larger than the picture", () => {
    expect(frameSize(1280, 720)).toEqual({ width: 640, height: 360 });
    expect(frameSize(720, 1280)).toEqual({ width: 360, height: 640 });
    expect(frameSize(320, 180)).toEqual({ width: 320, height: 180 });
    expect(frameSize(3840, 2160)).toEqual({ width: 640, height: 360 });
    expect(frameSize(0, 0)).toBeNull();
  });
  it("counts the bytes a base64 text holds", () => {
    expect(base64Bytes("QUJD")).toBe(3);
    expect(base64Bytes("QUI=")).toBe(2);
    expect(base64Bytes("QQ==")).toBe(1);
  });
  it("is a JPEG at quality 0.72, drawn at the frame's size", () => {
    const { c, drawn, asked } = canvas(() => 30_000);
    const frame = captureFrame({ videoWidth: 1280, videoHeight: 720 }, c);
    expect(frame).toMatchObject({ mime: "image/jpeg", width: 640, height: 360 });
    expect(frame!.bytes).toBeLessThanOrEqual(VOICE_FRAME_MAX_BYTES);
    expect(drawn).toEqual([[640, 360]]);
    expect(asked[0]).toMatchObject({ type: "image/jpeg", quality: 0.72 });
    expect(frame!.dataBase64.startsWith("data:")).toBe(false);
  });
  it("a picture that weighs too much is tried lighter, then smaller; one that never fits is not sent", () => {
    const heavy = canvas((w, _h, q) => (w >= 640 && q > 0.6 ? VOICE_FRAME_MAX_BYTES + 3000 : 90_000));
    expect(captureFrame({ videoWidth: 1920, videoHeight: 1080 }, heavy.c)).toMatchObject({ width: 640 });
    expect(heavy.asked.map((a) => a.quality)).toEqual([0.72, 0.5]);
    const huge = canvas((w) => (w > 400 ? VOICE_FRAME_MAX_BYTES + 3000 : 60_000));
    expect(captureFrame({ videoWidth: 1920, videoHeight: 1080 }, huge.c)).toMatchObject({ width: 320, height: 180 });
    const never = canvas(() => VOICE_FRAME_MAX_BYTES + 3000);
    expect(captureFrame({ videoWidth: 1920, videoHeight: 1080 }, never.c)).toBeNull();
    // No picture yet: nothing to take.
    expect(captureFrame({ videoWidth: 0, videoHeight: 0 }, never.c)).toBeNull();
  });
});

function capture(options: { fail?: unknown } = {}) {
  const sent: Array<{ frame: VideoFrame; source: string; note?: string }> = [];
  const tracks = [{ stop: vi.fn(), onended: null as (() => void) | null }];
  const stream = { getTracks: () => tracks, getVideoTracks: () => tracks } as unknown as MediaStream;
  const getUserMedia = vi.fn(async () => {
    if (options.fail) throw options.fail;
    return stream;
  });
  const getDisplayMedia = vi.fn(async () => stream);
  let now = 0;
  const video = new VideoCapture({
    send: async (frame, source, note) => void sent.push({ frame, source, note }),
    media: { getUserMedia, getDisplayMedia },
    element: () => ({ videoWidth: 1280, videoHeight: 720, remove: vi.fn() }),
    canvas: () => canvas(() => 20_000).c,
    now: () => now,
  });
  return { video, sent, tracks, getUserMedia, getDisplayMedia, tick: (ms: number) => (now += ms) };
}

describe("VideoCapture", () => {
  it("opens the camera at 640×360 without audio, the screen through the system's picker", async () => {
    const c = capture();
    await c.video.start("camera");
    expect(c.getUserMedia).toHaveBeenCalledWith({ video: { width: { ideal: 640 }, height: { ideal: 360 } }, audio: false });
    expect(c.video.state.get()).toMatchObject({ source: "camera", starting: false, error: null });
    await c.video.start("screen");
    expect(c.getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false });
    expect(c.tracks[0]!.stop).toHaveBeenCalled();
    expect(c.video.state.get().source).toBe("screen");
  });

  it("«Invia fotogramma» gives the core one compressed frame with where it came from", async () => {
    const c = capture();
    await c.video.start("screen");
    expect(await c.video.frame("La persona ha premuto «Invia fotogramma».", true)).toBe(true);
    expect(c.sent).toHaveLength(1);
    expect(c.sent[0]).toMatchObject({ source: "screen", note: "La persona ha premuto «Invia fotogramma».", frame: { mime: "image/jpeg", width: 640, height: 360 } });
    expect(c.video.state.get().sent).toBe(1);
  });

  it("while the person speaks: a frame at once, one every four seconds, one as they finish; none without a picture", async () => {
    vi.useFakeTimers();
    const c = capture();
    c.video.speaking(true);
    await vi.advanceTimersByTimeAsync(FRAME_EVERY_MS * 2);
    expect(c.sent).toHaveLength(0);
    await c.video.start("camera");
    c.tick(10_000);
    c.video.speaking(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(c.sent).toHaveLength(1);
    c.tick(FRAME_EVERY_MS);
    await vi.advanceTimersByTimeAsync(FRAME_EVERY_MS);
    c.tick(FRAME_EVERY_MS);
    await vi.advanceTimersByTimeAsync(FRAME_EVERY_MS);
    expect(c.sent).toHaveLength(3);
    c.tick(2000);
    c.video.speaking(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(c.sent).toHaveLength(4);
    // Silent again: the clock has stopped.
    c.tick(FRAME_EVERY_MS * 3);
    await vi.advanceTimersByTimeAsync(FRAME_EVERY_MS * 3);
    expect(c.sent).toHaveLength(4);
  });

  it("two frames are never closer than a second, unless the person asks", async () => {
    const c = capture();
    await c.video.start("camera");
    c.tick(5000);
    expect(await c.video.frame()).toBe(true);
    c.tick(300);
    expect(await c.video.frame()).toBe(false);
    expect(await c.video.frame(undefined, true)).toBe(true);
  });

  it("the system's «Stop sharing» ends the picture; a refused camera says what to do", async () => {
    const c = capture();
    await c.video.start("screen");
    c.tracks[0]!.onended?.();
    expect(c.video.state.get().source).toBeNull();

    const refused = capture({ fail: Object.assign(new Error("denied"), { name: "NotAllowedError" }) });
    await expect(refused.video.start("camera")).rejects.toThrow(/Privacy e sicurezza › Fotocamera/);
    expect(refused.video.state.get()).toMatchObject({ source: null, error: expect.stringContaining("fotocamera") });
  });
});
