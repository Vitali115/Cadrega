import { MAX_VOICE_BYTES, MAX_VOICE_SECONDS } from "@cadrega/contracts";

/** One dictation clip as the composer records it: RIFF/WAVE, 16-bit PCM. */
export interface Clip {
  /** The file as it came, for the engines that take a WAV. */
  wav: Buffer;
  rate: number;
  channels: number;
  bits: number;
  /** The `data` chunk: interleaved little-endian samples. */
  pcm: Buffer;
  seconds: number;
}

/** A refusal before anything leaves the machine: said to the person as it is. */
export class ClipError extends Error {}

/**
 * Reads and checks one clip. Everything that can be refused is refused here,
 * before any engine sees it: what is not a WAV, too big, empty or too long.
 */
export function readClip(audio: Buffer): Clip {
  if (audio.length < 12 || audio.toString("ascii", 0, 4) !== "RIFF" || audio.toString("ascii", 8, 12) !== "WAVE")
    throw new ClipError("La registrazione non è un file WAV.");
  if (audio.length > MAX_VOICE_BYTES) throw new ClipError("La dettatura è limitata a 10 MB di audio.");
  let rate = 0,
    channels = 1,
    bits = 16,
    format = 1,
    pcm: Buffer | undefined;
  for (let at = 12; at + 8 <= audio.length; ) {
    const id = audio.toString("ascii", at, at + 4),
      size = audio.readUInt32LE(at + 4);
    if (id === "fmt " && at + 24 <= audio.length) {
      format = audio.readUInt16LE(at + 8);
      channels = audio.readUInt16LE(at + 10) || 1;
      rate = audio.readUInt32LE(at + 12);
      bits = audio.readUInt16LE(at + 22);
    }
    if (id === "data") {
      pcm = audio.subarray(at + 8, Math.min(audio.length, at + 8 + size));
      break;
    }
    at += 8 + size + (size % 2);
  }
  const frame = channels * (bits / 8);
  const seconds = pcm && rate && frame ? pcm.length / frame / rate : 0;
  if (!seconds) throw new ClipError("La registrazione è vuota.");
  if (seconds > MAX_VOICE_SECONDS) throw new ClipError(`La dettatura è limitata a ${MAX_VOICE_SECONDS} secondi per volta.`);
  if (format !== 1 || bits !== 16) throw new ClipError("La registrazione non è PCM a 16 bit.");
  return { wav: audio, rate, channels, bits, pcm: pcm!, seconds };
}

/** Taps on each side of the low-pass: enough to keep 7 kHz clean. */
const HALF = 16;

/**
 * The clip as mono 16-bit PCM at `rate` (Claude Code's stream takes 16 kHz
 * only). The composer records at 24 kHz, a 3:2 step: a windowed-sinc low-pass
 * at the new Nyquist, so speech keeps its consonants and gains no aliasing. A
 * rational step has few distinct phases (two for 3:2), so each phase's kernel
 * is computed once: 30 s of speech take about 40 ms instead of 400 (measured
 * 15 November 2026, .test-data/dettatura/resample).
 */
export function pcmAt(clip: Clip, rate: number): Buffer {
  const frames = clip.pcm.length / (clip.channels * 2);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < clip.channels; c++) sum += clip.pcm.readInt16LE((i * clip.channels + c) * 2);
    mono[i] = sum / clip.channels;
  }
  if (clip.rate === rate) return int16(mono);
  const ratio = clip.rate / rate,
    // Below the lower Nyquist, with a little room for the window's slope.
    cutoff = Math.min(1, rate / clip.rate) * 0.94,
    span = HALF / cutoff,
    length = Math.floor(frames / ratio),
    out = new Float32Array(length),
    kernels = new Map<number, { first: number; weights: Float32Array }>();
  /** The normalised kernel for an output that falls `phase` past an input sample. */
  const kernel = (phase: number) => {
    const key = Math.round(phase * 1e6);
    let found = kernels.get(key);
    if (found) return found;
    const first = Math.ceil(phase - span),
      last = Math.floor(phase + span),
      weights = new Float32Array(last - first + 1);
    let total = 0;
    for (let k = first; k <= last; k++) {
      const x = (k - phase) * cutoff,
        sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x),
        // Blackman window over the kernel's span.
        t = (k - phase) / span,
        w = sinc * (0.42 + 0.5 * Math.cos(Math.PI * t) + 0.08 * Math.cos(2 * Math.PI * t));
      weights[k - first] = w;
      total += w;
    }
    for (let i = 0; i < weights.length; i++) weights[i]! /= total;
    found = { first, weights };
    // An irrational step would fill this without end: past a few hundred phases, stop keeping them.
    if (kernels.size < 512) kernels.set(key, found);
    return found;
  };
  for (let n = 0; n < length; n++) {
    const center = n * ratio,
      base = Math.floor(center),
      { first, weights } = kernel(center - base);
    let sum = 0,
      weight = 0;
    for (let j = 0; j < weights.length; j++) {
      const k = base + first + j;
      if (k < 0 || k >= frames) continue;
      sum += mono[k]! * weights[j]!;
      weight += weights[j]!;
    }
    // At the edges part of the kernel falls outside the clip: what is inside is renormalised.
    out[n] = weight ? sum / weight : 0;
  }
  return int16(out);
}

function int16(samples: Float32Array) {
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++)
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i]!))), i * 2);
  return out;
}

/** A canonical mono 16-bit WAV around PCM samples. */
export function wavOf(pcm: Buffer, rate: number) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8, "ascii");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "ascii");
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}
