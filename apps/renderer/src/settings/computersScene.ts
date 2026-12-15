/**
 * Where Settings › Computer finds the window's helper: `window.cadregaDesktop.computers`, unless a
 * picture's scene installed a fake (computersFake.ts, `?computer-scene=<name>`) or said there is
 * none (the scene `unavailable`).
 */
import type { ComputersBridge } from "../../../../packages/contracts/src/computers";

let override: { bridge: ComputersBridge | null; advanced: boolean; remote?: string; menu: boolean; projectless: boolean; chipAlways: boolean } | undefined;

/** `remote`: the window drawn as a window on that Computer; `menu`: the context bar's «Lavora in» open (pictures). */
export function setComputersOverride(bridge: ComputersBridge | null, wants: { advanced?: boolean; remote?: string; menu?: boolean; projectless?: boolean; chipAlways?: boolean } = {}) {
  override = { bridge, advanced: !!wants.advanced, ...(wants.remote !== undefined ? { remote: wants.remote } : {}), menu: !!wants.menu, projectless: !!wants.projectless, chipAlways: !!wants.chipAlways };
}
export function clearComputersOverride() {
  override = undefined;
}
/** The helper, or null: the web build, or a window attached to another Computer. */
export function computersBridge(): ComputersBridge | null {
  if (override) return override.bridge;
  // App.tsx types `window.cadregaDesktop`; read through its shape here so this file stands alone.
  const desktop = typeof window === "undefined" ? undefined : (window as { cadregaDesktop?: { computers?: ComputersBridge } }).cadregaDesktop;
  return desktop?.computers ?? null;
}
/** What a scene asks of the page itself (a fold open, the window on a Computer, the bar's menu open). */
export function computersSceneWants(): { advanced: boolean; remote?: string; menu: boolean; projectless: boolean; chipAlways: boolean } {
  return {
    advanced: override?.advanced ?? false,
    ...(override?.remote !== undefined ? { remote: override.remote } : {}),
    menu: override?.menu ?? false,
    // A new chat with no project (the start of a chat); the machine chip drawn whatever there is (design option A, pictures).
    projectless: override?.projectless ?? false,
    chipAlways: override?.chipAlways ?? false,
  };
}
