import { join } from "node:path";

/** Two fingers as macOS tells them (native/trackpad.mm); absent elsewhere, or unbuilt. */
export interface Trackpad {
  watch(handle: Buffer, listener: (phase: number, momentum: number, dx: number, dy: number, t: number) => void): () => void;
  /** Now, on the clock of `t`. */
  now(): number;
  /** For scripts/stress-switch: a real scroll event, the whole way through. */
  inject(handle: Buffer, phase: number, momentum: number, dx: number, dy: number, x: number, y: number, command: boolean): void;
}
let trackpad: Trackpad | null | undefined;
export function loadTrackpad() {
  if (trackpad !== undefined) return trackpad;
  try {
    trackpad = process.platform === "darwin" ? (require(join(__dirname, "trackpad.node")) as Trackpad) : null;
  } catch {
    trackpad = null;
  }
  return trackpad;
}
