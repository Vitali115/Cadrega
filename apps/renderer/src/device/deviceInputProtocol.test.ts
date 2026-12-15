import { describe, expect, it, vi } from "vitest";
import {
  AVCC_MAX_ENVELOPE,
  AvccDemuxer,
  INPUT_TAG,
  WheelSwipe,
  avcCodecString,
  buttonMessage,
  displayRotation,
  fitContain,
  hidUsage,
  hingeMessage,
  keyMessage,
  orientationMessage,
  parseInputReply,
  pointOnPicture,
  taggedJson,
  toRawPoint,
  touchMessage,
} from "./deviceInputProtocol";

/** One AVCC envelope: 4-byte big-endian length, the tag, the payload. */
const envelope = (tag: number, payload: number[]) => {
  const size = payload.length + 1;
  return new Uint8Array([(size >>> 24) & 0xff, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff, tag, ...payload]);
};
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const json = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes.subarray(1)));

describe("AVCC framing", () => {
  it("cuts envelopes whatever the reads' boundaries, and keeps a partial one for the next read", () => {
    const body = join(envelope(1, [1, 0x64, 0x00, 0x1f, 9]), envelope(2, [5, 5, 5]), envelope(3, [6]), envelope(4, [0xff, 0xd8]), envelope(7, [...new TextEncoder().encode('{"reason":"lease"}')]));
    // Every split point gives the same chunks.
    for (let split = 1; split < body.length; split++) {
      const demuxer = new AvccDemuxer();
      const chunks = [...demuxer.push(body.subarray(0, split)), ...demuxer.push(body.subarray(split))];
      expect(chunks.map((c) => c.type)).toEqual(["description", "keyframe", "delta", "seed", "end"]);
      expect([...chunks[1]!.payload]).toEqual([5, 5, 5]);
      expect(demuxer.pending).toBe(0);
    }
    // Byte by byte, too.
    const demuxer = new AvccDemuxer();
    const chunks = [...body].flatMap((byte) => demuxer.push(new Uint8Array([byte])));
    expect(chunks).toHaveLength(5);
  });

  it("copies each payload (the buffer is reused) and grows past its first size", () => {
    const demuxer = new AvccDemuxer();
    const big = Array.from({ length: 200_000 }, (_, i) => i & 0xff);
    const [first] = demuxer.push(envelope(2, big));
    const [second] = demuxer.push(envelope(3, [1, 2, 3]));
    expect(first!.payload.length).toBe(200_000);
    expect(first!.payload[199_999]).toBe(199_999 & 0xff);
    expect([...second!.payload]).toEqual([1, 2, 3]);
  });

  it("skips unknown tags and empty envelopes; refuses an envelope no stream sends", () => {
    const demuxer = new AvccDemuxer();
    expect(demuxer.push(join(envelope(9, [1]), new Uint8Array([0, 0, 0, 0]), envelope(3, [7]))).map((c) => c.type)).toEqual(["delta"]);
    const huge = AVCC_MAX_ENVELOPE + 1;
    expect(() => demuxer.push(new Uint8Array([(huge >>> 24) & 0xff, (huge >>> 16) & 0xff, (huge >>> 8) & 0xff, huge & 0xff]))).toThrow(/envelope/);
    expect(demuxer.pending).toBe(0);
  });

  it("names the codec from the avcC record (profile, constraints, level), with a baseline default", () => {
    expect(avcCodecString(new Uint8Array([1, 0x64, 0x00, 0x1f, 0xff]))).toBe("avc1.64001F");
    expect(avcCodecString(new Uint8Array([1, 0x42]))).toBe("avc1.42E01E");
  });
});

describe("serve-sim's input socket", () => {
  it("encodes each message as one tag byte and JSON", () => {
    const touch = touchMessage("begin", 0.25, 1.4);
    expect(touch[0]).toBe(INPUT_TAG.touch);
    // Clamped to the screen.
    expect(json(touch)).toEqual({ type: "begin", x: 0.25, y: 1 });
    expect(buttonMessage("home")[0]).toBe(0x04);
    expect(json(buttonMessage("home"))).toEqual({ button: "home" });
    expect(json(keyMessage("down", 0x04))).toEqual({ type: "down", usage: 4 });
    expect(keyMessage("down", 4)[0]).toBe(0x06);
    expect(orientationMessage("landscape_left")[0]).toBe(0x07);
    expect(json(orientationMessage("landscape_left"))).toEqual({ orientation: "landscape_left" });
    expect(json(touchMessage("move", Number.NaN, -1))).toEqual({ type: "move", x: 0, y: 0 });
  });

  it("reads the admission and the screen's config, and nothing else", () => {
    expect(parseInputReply(new Uint8Array([0x83]))).toEqual({ kind: "admitted" });
    const config = taggedJson(0x82, { width: 1179, height: 2556, orientation: "landscape_right", inputUnavailable: true });
    expect(parseInputReply(config.buffer)).toEqual({ kind: "screen", config: { width: 1179, height: 2556, orientation: "landscape_right", inputUnavailable: true } });
    expect(parseInputReply(taggedJson(0x82, { width: 0, height: 10 }))).toBeNull();
    expect(parseInputReply(taggedJson(0x82, { width: 10, height: 10, orientation: "sideways" }))).toEqual({ kind: "screen", config: { width: 10, height: 10, orientation: "portrait" } });
    expect(parseInputReply(new Uint8Array([0x82, 0x7b]))).toBeNull();
    expect(parseInputReply(new Uint8Array([0x90, 0x7b, 0x7d]))).toBeNull();
    expect(parseInputReply(new Uint8Array([]))).toBeNull();
  });

  it("the fold: a control message with its request and an angle held between shut and flat", () => {
    const fold = hingeMessage(7, 90);
    expect(fold[0]).toBe(0x10);
    expect(fold[0]).toBe(INPUT_TAG.control);
    expect(json(fold)).toEqual({ requestId: 7, command: { control: "angle", value: 90 } });
    expect(json(hingeMessage(8, 400)).command.value).toBe(180);
    expect(json(hingeMessage(9, -3)).command.value).toBe(0);
    expect(json(hingeMessage(10, Number.NaN)).command.value).toBe(180);
  });

  it("reads what a folding telephone adds to its screen's config, and leaves out what is not well formed", () => {
    const folding = taggedJson(0x82, { width: 1600, height: 1125, orientation: "portrait", screenId: 3, hingeAngle: 90, supportsHingeAngle: true });
    expect(parseInputReply(folding)).toEqual({ kind: "screen", config: { width: 1600, height: 1125, orientation: "portrait", screenId: 3, hingeAngle: 90, supportsHingeAngle: true } });
    const odd = taggedJson(0x82, { width: 10, height: 10, orientation: "portrait", screenId: "3", hingeAngle: 270, supportsHingeAngle: "yes" });
    expect(parseInputReply(odd)).toEqual({ kind: "screen", config: { width: 10, height: 10, orientation: "portrait" } });
  });

  it("maps Mac keys to HID usages and leaves out what the simulator has not", () => {
    expect(hidUsage("KeyA")).toBe(0x04);
    expect(hidUsage("KeyZ")).toBe(0x1d);
    expect(hidUsage("Digit1")).toBe(0x1e);
    expect(hidUsage("Digit0")).toBe(0x27);
    expect(hidUsage("Enter")).toBe(0x28);
    expect(hidUsage("ArrowUp")).toBe(0x52);
    expect(hidUsage("F13")).toBeNull();
  });
});

describe("where a touch lands", () => {
  it("turns the portrait framebuffer of a landscape iOS, and turns the touches back", () => {
    const portraitFrames = { width: 1179, height: 2556 };
    expect(displayRotation({ width: 1179, height: 2556, orientation: "landscape_left" }, portraitFrames)).toBe(90);
    expect(displayRotation({ width: 1179, height: 2556, orientation: "landscape_right" }, portraitFrames)).toBe(-90);
    expect(displayRotation({ width: 1179, height: 2556, orientation: "portrait_upside_down" }, portraitFrames)).toBe(180);
    // Frames already landscape: shown as they come.
    expect(displayRotation({ width: 2556, height: 1179, orientation: "landscape_left" }, { width: 2556, height: 1179 })).toBe(0);
    expect(displayRotation(null, portraitFrames)).toBe(0);
    // The shown top-left corner is the framebuffer's bottom-left when turned 90° clockwise.
    expect(toRawPoint(0, 0, 90)).toEqual({ x: 0, y: 1 });
    expect(toRawPoint(0, 0, -90)).toEqual({ x: 1, y: 0 });
    expect(toRawPoint(0.2, 0.3, 180)).toEqual({ x: 0.8, y: 0.7 });
    expect(toRawPoint(0.2, 0.3, 0)).toEqual({ x: 0.2, y: 0.3 });
  });

  it("finds the picture in its letterbox: inside it a point, in the bands nothing (or its edge while dragging)", () => {
    // A 9:19.5 phone in a 400 × 400 box: 184.6 wide, centred.
    const rect = { left: 100, top: 50, width: 400, height: 400 };
    const content = { width: 900, height: 1950 };
    const fit = fitContain(rect, content);
    expect(fit.height).toBe(400);
    expect(fit.width).toBeCloseTo(184.6, 1);
    const centre = pointOnPicture(300, 250, rect, content);
    expect(centre!.x).toBeCloseTo(0.5);
    expect(centre!.y).toBeCloseTo(0.5);
    expect(pointOnPicture(110, 250, rect, content)).toBeNull();
    expect(pointOnPicture(110, 250, rect, content, true)).toEqual({ x: 0, y: 0.5 });
    expect(pointOnPicture(0, 0, { left: 0, top: 0, width: 0, height: 0 }, content)).toBeNull();
  });
});

describe("a scroll as a swipe", () => {
  it("puts a finger down, moves it against the scroll, and lifts it when the wheel is quiet", () => {
    vi.useFakeTimers();
    try {
      const sent: [string, number, number][] = [];
      const swipe = new WheelSwipe((phase, x, y) => sent.push([phase, x, y]), 140);
      swipe.wheel({ x: 0.5, y: 0.5 }, 0, 0.1);
      swipe.wheel({ x: 0.9, y: 0.9 }, 0, 0.1);
      expect(sent.map(([phase]) => phase)).toEqual(["begin", "move", "move"]);
      expect(sent[0]).toEqual(["begin", 0.5, 0.5]);
      expect(sent[2]![2]).toBeCloseTo(0.3);
      expect(swipe.active).toBe(true);
      vi.advanceTimersByTime(139);
      expect(sent).toHaveLength(3);
      vi.advanceTimersByTime(1);
      expect(sent.at(-1)![0]).toBe("end");
      expect(swipe.active).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      // Lifting twice says nothing more.
      swipe.lift();
      expect(sent).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
