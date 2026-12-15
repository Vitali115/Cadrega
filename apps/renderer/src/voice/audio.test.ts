import { afterEach, expect, it, vi } from "vitest";
import { openMicrophone } from "./audio";

afterEach(() => vi.unstubAllGlobals());

it("closes the microphone again when the audio graph cannot be built after it opened", async () => {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
  const ctx = {
    sampleRate: 24_000,
    destination: {},
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createAnalyser: () => ({ fftSize: 0 }),
    createScriptProcessor: () => {
      throw new Error("ScriptProcessorNode is not supported");
    },
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
  } as unknown as AudioContext;
  await expect(openMicrophone(ctx, 24_000, () => {})).rejects.toThrow(/not supported/);
  expect(track.stop).toHaveBeenCalled();
});
