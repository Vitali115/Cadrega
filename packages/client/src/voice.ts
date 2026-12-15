import type { Push, VoiceCallPush, VoiceTranscriptEntry } from "@cadrega/contracts";

export function isVoiceCallPush(push: Push): push is VoiceCallPush {
  return push.type === "voice.call.state" || push.type === "voice.call.transcript" || push.type === "voice.call.ring";
}

/** Partials replace the current text for that utterance. A final wins over late deltas. */
export function mergeVoiceEntry(entries: VoiceTranscriptEntry[], entry: VoiceTranscriptEntry): VoiceTranscriptEntry[] {
  const prior = entries.find(e => e.id === entry.id);
  if (!prior) return [...entries, entry];
  return prior.partial ? entries.map(e => e === prior ? entry : e) : entries;
}

/** The clip ChatGPT transcription takes: 24 kHz, mono, 16-bit PCM WAV. */
export const VOICE_SAMPLE_RATE = 24_000;

/**
 * Encodes captured mono chunks as a WAV clip, resampled to 24 kHz by linear
 * interpolation. Nothing captured gives an empty array, not an empty clip.
 */
export function encodeWav(
  chunks: Float32Array[],
  sourceRate: number,
): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (!total || !(sourceRate > 0)) return new Uint8Array(0);
  const input = new Float32Array(total);
  chunks.reduce((offset, chunk) => {
    input.set(chunk, offset);
    return offset + chunk.length;
  }, 0);
  const step = sourceRate / VOICE_SAMPLE_RATE,
    count = Math.max(1, Math.round(total / step)),
    view = new DataView(new ArrayBuffer(44 + count * 2));
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++)
      view.setUint8(at + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + count * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, VOICE_SAMPLE_RATE, true);
  view.setUint32(28, VOICE_SAMPLE_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const at = i * step,
      left = Math.min(Math.floor(at), total - 1),
      right = Math.min(left + 1, total - 1);
    const sample = Math.max(
      -1,
      Math.min(1, input[left]! + (input[right]! - input[left]!) * (at - left)),
    );
    view.setInt16(
      44 + i * 2,
      Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff),
      true,
    );
  }
  return new Uint8Array(view.buffer);
}

/** A transcript replaces an empty prompt; otherwise it goes on a new line. */
export function appendTranscript(prompt: string, transcript: string) {
  const text = transcript.trim();
  if (!text) return prompt;
  return prompt.trim() ? `${prompt.replace(/\s+$/, "")}\n${text}` : text;
}
