/**
 * The key that opens Artefatti (Artefatti v3), in one place: the window's keys (App.tsx), the
 * floating chat's view (ChatOverlayApp.tsx), the palette (searchItems.ts), the native shell's
 * overlay (surfaces/OverlaySurface.tsx, the shell binds `alt-cmd-a`) and the sidebar's hint read it
 * from here.
 *
 * ⌥⌘A. Matched by the key's place, as the window's ⌥⌘R and ⌥⌘P are: on macOS ⌥A writes «å», so
 * `event.key` is not "a". ⌘ or Ctrl, as ⌘I is taken (Ctrl+Alt+A on Windows and Linux); never with ⇧,
 * which is ⇧⌘A, «Archivia la chat».
 */
export const ARTIFACTS_KEY = { key: "a", code: "KeyA", shift: false, alt: true } as const;
/** The key as the sidebar and the palette show it. */
export const ARTIFACTS_KEYS = ["⌥", "⌘", "A"] as const;
export const ARTIFACTS_HINT = ARTIFACTS_KEYS.join("");

/** Whether a key press is the one that opens Artefatti. */
export function isArtifactsShortcut(event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "code">) {
  return event.metaKey !== event.ctrlKey && event.altKey === ARTIFACTS_KEY.alt && event.shiftKey === ARTIFACTS_KEY.shift && event.code === ARTIFACTS_KEY.code;
}
