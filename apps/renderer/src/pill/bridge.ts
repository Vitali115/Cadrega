/** A pane of native glass under an element, in the window's points. */
export interface GlassSurface {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  opacity: number;
}
/** What the desktop gives the pill's page and the app's window (apps/desktop/pill.ts). */
export interface PillBridge {
  /**
   * The window's size; `above`, how much of it stands above the bar (the deck docked over it), so
   * the window grows upward and the bar stays put. Answers the room above the bar on its screen.
   */
  size(value: { width: number; height: number; above?: number }): Promise<{ room: number } | undefined>;
  interactive(on: boolean): Promise<void>;
  /** "liquid" (macOS 26 glass), "vibrancy", or null when there is no native glass. */
  glassKind?(): Promise<string | null>;
  glass?(surfaces: GlassSurface[]): Promise<void>;
  drag(value: { phase: "start" | "move" | "end"; x: number; y: number }): Promise<void>;
  focus(on: boolean): Promise<void>;
  open(conversationId: string): Promise<void>;
  shortcuts(value: { pill: string; voice: string }): Promise<void>;
  setVisible(visible: boolean): Promise<void>;
  /** "room": the room above the bar changed (the pill was moved). */
  on(channel: "voice" | "open" | "room", listener: (value: unknown) => void): () => void;
}
/** Read before the client starts: it takes the token and tidies the address. */
export const IS_PILL = new URLSearchParams(location.search).get("overlay") === "pill";
