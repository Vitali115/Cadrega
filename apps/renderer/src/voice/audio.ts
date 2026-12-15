import type { FrontSpeaker } from "./realtime";

/**
 * Audio for a voice in front of the agent: the microphone as 16-bit PCM at the
 * service's rate, and a speaker that plays the voice's PCM sentence by sentence.
 * One AudioContext for both, so the orb reads both levels from the same clock.
 */

/** The context runs at the service's rate when the system allows it; otherwise we resample. */
export function audioContext(rate: number) {
  try {
    return new AudioContext({ sampleRate: rate, latencyHint: "interactive" });
  } catch {
    return new AudioContext({ latencyHint: "interactive" });
  }
}

function toPcm16(input: Float32Array, from: number, to: number): Int16Array {
  const step = from / to,
    count = Math.max(0, Math.floor(input.length / step)),
    out = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    const at = i * step,
      left = Math.floor(at),
      right = Math.min(left + 1, input.length - 1),
      sample = Math.max(-1, Math.min(1, input[left]! + (input[right]! - input[left]!) * (at - left)));
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return out;
}

/**
 * The person's microphone with echo cancellation, as Codex's own calls open it, delivered
 * as PCM chunks of about 85 ms. A ScriptProcessor rather than an AudioWorklet: the page's
 * policy loads scripts only from itself, and a worklet module would need a file of its own.
 */
export async function openMicrophone(ctx: AudioContext, rate: number, onPcm: (pcm: Int16Array, capturedAt: number) => void) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  let source: MediaStreamAudioSourceNode, analyser: AnalyserNode, processor: ScriptProcessorNode, silent: GainNode;
  try {
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    processor = ctx.createScriptProcessor(2048, 1, 1);
    // A processor only runs when it reaches the speakers: through a silent gain.
    silent = ctx.createGain();
    silent.gain.value = 0;
    // The buffer's first sample was captured its own length ago (FrontCall adds a margin).
    processor.onaudioprocess = (event) =>
      onPcm(toPcm16(event.inputBuffer.getChannelData(0), ctx.sampleRate, rate), performance.timeOrigin + performance.now() - event.inputBuffer.duration * 1000);
    source.connect(processor);
    processor.connect(silent);
    silent.connect(ctx.destination);
  } catch (error) {
    // The microphone is open (the dot in the menu bar): closed again before saying why.
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
  return {
    stream,
    analyser,
    close() {
      processor.onaudioprocess = null;
      for (const track of stream.getTracks()) track.stop();
      source.disconnect();
      processor.disconnect();
      silent.disconnect();
    },
  };
}

interface Playing {
  id: string;
  /** Context time its first chunk starts and its last chunk ends. */
  start: number;
  end: number;
  last?: AudioBufferSourceNode;
  /** The service sent all of its audio. */
  complete: boolean;
  /** Its last chunk already ended. */
  drained: boolean;
  started: boolean;
  startTimer?: ReturnType<typeof setTimeout>;
  /** Heard at audible gain from its first sample to its last: muted at any moment, it was not. */
  audible: boolean;
}

/** Plays the voice's PCM gapless, item after item, and tells when each one began and ended. */
export class PcmSpeaker implements FrontSpeaker {
  readonly analyser: AnalyserNode;
  private gain: GainNode;
  private silenced = false;
  private cursor = 0;
  private items = new Map<string, Playing>();
  private sources = new Set<AudioBufferSourceNode>();
  onStart?: (itemId: string, at: number) => void;
  onEnd?: (itemId: string, at: number, audible?: boolean) => void;
  constructor(
    private ctx: AudioContext,
    private rate: number,
  ) {
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.gain = ctx.createGain();
    this.analyser.connect(this.gain);
    this.gain.connect(ctx.destination);
  }

  /**
   * Muted, the voice goes on at volume zero: its sentences still end when they would, but
   * a sentence muted at any moment was not heard whole, and says so when it ends.
   */
  set muted(muted: boolean) {
    this.silenced = muted;
    this.gain.gain.value = muted ? 0 : 1;
    if (muted) for (const item of this.items.values()) item.audible = false;
  }

  /** Wall-clock milliseconds of a context time. */
  private wall(time: number) {
    return Date.now() + (time - this.ctx.currentTime) * 1000;
  }

  play(itemId: string, pcm: Int16Array) {
    if (!pcm.length) return;
    const buffer = this.ctx.createBuffer(1, pcm.length, this.rate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i]! / 0x8000;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    // A small lead keeps the first chunk from starting late and clicking.
    const at = Math.max(this.ctx.currentTime + 0.04, this.cursor);
    source.start(at);
    this.cursor = at + buffer.duration;
    this.sources.add(source);
    let item = this.items.get(itemId);
    if (!item) {
      item = { id: itemId, start: at, end: this.cursor, complete: false, drained: false, started: false, audible: !this.silenced };
      this.items.set(itemId, item);
      const playing = item;
      playing.startTimer = setTimeout(() => {
        playing.started = true;
        this.onStart?.(itemId, Date.now());
      }, Math.max(0, (at - this.ctx.currentTime) * 1000));
    }
    item.end = this.cursor;
    item.last = source;
    item.drained = false;
    const owner = item;
    source.onended = () => {
      this.sources.delete(source);
      if (owner.last !== source || !this.items.has(owner.id)) return;
      owner.drained = true;
      if (owner.complete) this.ended(owner);
    };
  }

  finish(itemId: string) {
    const item = this.items.get(itemId);
    if (!item) return;
    item.complete = true;
    if (item.drained) this.ended(item);
  }

  private ended(item: Playing) {
    this.items.delete(item.id);
    clearTimeout(item.startTimer);
    if (!item.started) this.onStart?.(item.id, this.wall(item.start));
    this.onEnd?.(item.id, Date.now(), item.audible && !this.silenced);
  }

  cut() {
    const now = this.ctx.currentTime;
    let cut: { itemId: string; playedMs: number } | undefined;
    for (const item of this.items.values()) {
      clearTimeout(item.startTimer);
      if (item.start <= now && now < item.end) cut = { itemId: item.id, playedMs: (now - item.start) * 1000 };
    }
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {}
    }
    this.sources.clear();
    this.items.clear();
    this.cursor = 0;
    return cut;
  }

  playing() {
    return this.ctx.currentTime < this.cursor;
  }

  close() {
    this.cut();
    this.analyser.disconnect();
    this.gain.disconnect();
  }
}
