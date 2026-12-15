import { expect, it } from "vitest";
import { appendTranscript, encodeWav } from "./voice";

const header = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer),
    text = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  return {
    riff: text(0),
    riffSize: view.getUint32(4, true),
    wave: text(8),
    fmt: text(12),
    fmtSize: view.getUint32(16, true),
    format: view.getUint16(20, true),
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    byteRate: view.getUint32(28, true),
    blockAlign: view.getUint16(32, true),
    bits: view.getUint16(34, true),
    data: text(36),
    dataSize: view.getUint32(40, true),
  };
};

it("writes a complete RIFF/WAVE header for 24 kHz mono 16-bit PCM", () => {
  const wav = encodeWav([new Float32Array(2400)], 24_000);
  expect(header(wav)).toEqual({
    riff: "RIFF",
    riffSize: 36 + 4800,
    wave: "WAVE",
    fmt: "fmt ",
    fmtSize: 16,
    format: 1,
    channels: 1,
    sampleRate: 24_000,
    byteRate: 48_000,
    blockAlign: 2,
    bits: 16,
    data: "data",
    dataSize: 4800,
  });
  expect(wav.length).toBe(44 + 4800);
});

it("resamples 48 kHz to 24 kHz across chunk boundaries", () => {
  // One second at 48 kHz, split unevenly the way ScriptProcessor chunks arrive.
  const ramp = Float32Array.from({ length: 48_000 }, (_, i) => i / 48_000);
  const wav = encodeWav(
    [ramp.subarray(0, 4096), ramp.subarray(4096, 4097), ramp.subarray(4097)],
    48_000,
  );
  expect(header(wav).sampleRate).toBe(24_000);
  expect(header(wav).dataSize).toBe(48_000);
  expect(wav.length).toBe(44 + 24_000 * 2);
  const pcm = new DataView(wav.buffer);
  // Output sample n is input sample 2n, the second one lies in the third chunk.
  expect(pcm.getInt16(44 + 2 * 2049, true)).toBe(
    Math.round((4098 / 48_000) * 0x7fff),
  );
});

it("interpolates between neighbours when the rates do not divide", () => {
  const wav = encodeWav([Float32Array.of(0, 0.5, 1, 0.5)], 32_000);
  // 4 samples at 32 kHz → 3 at 24 kHz, read at 0, 4/3 and 8/3 of the input.
  expect(header(wav).dataSize).toBe(6);
  const pcm = new DataView(wav.buffer);
  expect(pcm.getInt16(44, true)).toBe(0);
  expect(pcm.getInt16(46, true)).toBe(Math.round((2 / 3) * 0x7fff));
  expect(pcm.getInt16(48, true)).toBe(Math.round((2 / 3) * 0x7fff));
});

it("clamps to the 16-bit range", () => {
  const pcm = new DataView(
    encodeWav([Float32Array.of(-2, -1, 1, 2)], 24_000).buffer,
  );
  expect([0, 1, 2, 3].map((i) => pcm.getInt16(44 + i * 2, true))).toEqual([
    -32768, -32768, 32767, 32767,
  ]);
});

it("returns nothing for an empty recording", () => {
  expect(encodeWav([], 48_000)).toHaveLength(0);
  expect(encodeWav([new Float32Array(0)], 48_000)).toHaveLength(0);
  expect(encodeWav([new Float32Array(10)], 0)).toHaveLength(0);
});

it("puts a transcript in an empty prompt, or on a new line after the text", () => {
  expect(appendTranscript("", "ciao")).toBe("ciao");
  expect(appendTranscript("  \n", " ciao ")).toBe("ciao");
  expect(appendTranscript("Fix the tests", "e anche il build")).toBe(
    "Fix the tests\ne anche il build",
  );
  expect(appendTranscript("Fix the tests  \n\n", "ciao")).toBe(
    "Fix the tests\nciao",
  );
  expect(appendTranscript("Keep me", "  ")).toBe("Keep me");
});
