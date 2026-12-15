import { join } from "node:path";

/** What the helper needs of AppKit to show its surfaces in the shell (native/remote.mm);
 * absent elsewhere, or unbuilt. */
export interface Remote {
  /** The CAContext of the page's layers in this window, or 0 before it has drawn. */
  contextId(handle: Buffer): number;
  /** Two fingers with AppKit's phases, given straight to the view under (x, y), in the window's points. */
  scroll(handle: Buffer, phase: number, momentum: number, dx: number, dy: number, x: number, y: number): void;
  /** A pinch's step (phase began 1, changed 2, ended 4, cancelled 8) as AppKit's magnify, given to the view under (x, y), in the window's points. */
  magnify?(handle: Buffer, phase: number, magnification: number, x: number, y: number): void;
  /** The shell's pid and its window's remote token: the pages grafted from now on hang from that window. */
  presenter(pid: number, window: Buffer): void;
  /** The page in this window (Chromium's view for it) as a remote token, hung from the shell's window; null before it has a view. */
  accessibilityToken(handle: Buffer): Buffer | null;
  /** Calls back at once, and whenever VoiceOver or Switch Control is turned on or off; returns the function to stop. */
  assistive(callback: (on: boolean) => void): () => void;
  /** For checks: the tree under a token as the AX API walks it, one line per element. */
  describe(token: Buffer, depth?: number): Promise<string[]>;
}
let remote: Remote | null | undefined;
export function loadRemote() {
  if (remote !== undefined) return remote;
  try {
    remote = process.platform === "darwin" ? (require(join(__dirname, "remote.node")) as Remote) : null;
  } catch {
    remote = null;
  }
  return remote;
}
