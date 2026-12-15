// The microphone's tap for dictation (voice/dictation.ts). It runs on the audio
// thread and hands over whole blocks through its port, whose messages queue: a
// busy or hidden window gets them late, never loses them, as the main thread's
// ScriptProcessor did (a 3:42 test lost 36 s in the middle, 2026-10-30).
registerProcessor(
  "dictation-tap",
  class extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.size = options.processorOptions.size;
      this.block = new Float32Array(this.size);
      this.at = 0;
      // A flush hands over the partial block, then says it is done: every
      // block before it has arrived when the answer does.
      this.port.onmessage = () => {
        if (this.at) this.port.postMessage(this.block.slice(0, this.at));
        this.at = 0;
        this.port.postMessage("flushed");
      };
    }
    process(inputs) {
      const channel = inputs[0] && inputs[0][0];
      if (!channel) return true;
      for (let i = 0; i < channel.length; ) {
        const n = Math.min(channel.length - i, this.size - this.at);
        this.block.set(channel.subarray(i, i + n), this.at);
        this.at += n;
        i += n;
        if (this.at === this.size) {
          this.port.postMessage(this.block, [this.block.buffer]);
          this.block = new Float32Array(this.size);
          this.at = 0;
        }
      }
      return true;
    }
  },
);
