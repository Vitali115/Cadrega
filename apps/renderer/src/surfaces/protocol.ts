/**
 * A surface and the native shell (docs/shell.md): what the page's address says it
 * mounts, how it asks the window for things and hears what it is for, and which keys
 * it hands on. Pure, so it reads the same in a test as in the page.
 */
import {
  shellRequestSchema,
  surfaceContextSchema,
  surfaceQuerySchema,
  type ShellRequest,
  type SurfaceContext,
  type SurfaceQuery,
} from "@cadrega/contracts";

/** What the page mounts, from its query: null for the app's whole window. */
export function parseSurface(search: string): SurfaceQuery | null {
  const params = new URLSearchParams(search);
  if (!params.has("surface")) return null;
  const parsed = surfaceQuerySchema.safeParse(Object.fromEntries(params));
  return parsed.success ? parsed.data : null;
}

/** `cadregaDesktop.shell`, as Electron's helper mode puts it in the preload. */
export interface DesktopShell {
  onContext(listener: (context: unknown) => void): () => void;
  request(request: ShellRequest): Promise<unknown>;
  composer?(word: ComposerWord): void;
  /** What the page holds of the person's that its close would lose (settings/holding.ts): the helper keeps it while any. */
  holds?(reasons: string[]): void;
  /** A tab page showing a Browser or Launcher home (the new tab), or not: the shell may replace it by a site at once. */
  home?(isHome: boolean): void;
  /** What the helper made this window for (its surface query), whatever its address says now. */
  query?: string | null;
  /** Delivery 3, the viewer of another Computer's tab: its picture's road (apps/desktop/browser-viewer.ts). */
  picture?: { send(message: unknown): void; on(listener: (message: unknown) => void): () => void };
}
/**
 * The composer's page to the helper (shell-host.ts `composerWord`): its composer mounted again
 * (the page's, or one chat's), or a chat's field lost the focus. What the page said of the chat
 * it has in front holds no more until it is asked again.
 */
export type ComposerWord = { kind: "mounted"; chat?: string } | { kind: "blur" | "focused"; chat: string };
export interface ShellBridge {
  /** Whether a shell is there to hear: a page opened in a plain browser has none. */
  readonly present: boolean;
  request(request: ShellRequest): Promise<void>;
  onContext(listener: (context: SurfaceContext) => void): () => void;
  composer(word: ComposerWord): void;
  /** What the page holds that its close would lose (settings/holding.ts); none: an empty list. */
  holds(reasons: string[]): void;
  /** Whether this tab page shows a Browser or Launcher home (shell-host.ts `replaceHome`). */
  home(isHome: boolean): void;
}

/**
 * The shell, or with none (a surface opened in a plain browser, for development) a
 * stand-in that says what it was asked and never answers. Requests are checked either
 * way, so a wrong one shows where it is made rather than in the helper's log.
 */
export function shellBridge(
  desktop: DesktopShell | undefined,
  log: (...values: unknown[]) => void = console.info,
): ShellBridge {
  return {
    present: !!desktop,
    async request(request) {
      const valid = shellRequestSchema.parse(request);
      if (!desktop) return log("[shell]", valid);
      await desktop.request(valid);
    },
    composer(word) {
      desktop?.composer?.(word);
    },
    holds(reasons) {
      desktop?.holds?.(reasons);
    },
    home(isHome) {
      desktop?.home?.(isHome);
    },
    onContext(listener) {
      if (!desktop) return () => {};
      return desktop.onContext((value) => {
        const parsed = surfaceContextSchema.safeParse(value);
        if (parsed.success) listener(parsed.data);
        else log("[shell] context not understood", value);
      });
    },
  };
}

/** A context adds to what the surface was told before: what it leaves out stays. */
export const mergeContext = (was: SurfaceContext, next: SurfaceContext): SurfaceContext => ({ ...was, ...next });

export interface KeyPress {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  defaultPrevented: boolean;
}
const PUNCTUATION: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Space: " ",
};
/**
 * The key as a binding names it: the letter the layout writes, lowercase, whatever ⇧
 * does to it; with ⌥ (which writes another character) or ⇧ on a digit or a sign, the
 * key's place; keys that write nothing by their DOM name (ArrowLeft, Enter, F5).
 */
export function shortcutKey({ key, code, altKey, shiftKey }: Pick<KeyPress, "key" | "code" | "altKey" | "shiftKey">) {
  if (/^[a-z]$/i.test(key) && !altKey) return key.toLowerCase();
  if (key.length === 1 && !altKey && !shiftKey) return key;
  const letter = /^Key([A-Z])$/.exec(code)?.[1],
    digit = /^Digit([0-9])$/.exec(code)?.[1];
  return letter ? letter.toLowerCase() : (digit ?? PUNCTUATION[code] ?? key);
}
const MODIFIERS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock", "Fn", "OS"]);
/** The page's own editing: the shell sends them with Chromium's editing commands, which run
 * when the page leaves them (apps/shell/src/keys.rs). */
const EDITING = new Set(["a", "c", "v", "x", "z"]);
/** What moves the caret or deletes in a field. */
const CARET = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Backspace", "Delete", "Home", "End"]);

/**
 * A key the page did not take, for the shell's own bindings (⌘N, ⌘K, ⇧⌘B, ⌃`…), or null
 * when it is the page's. The page took it if a handler prevented its default; text and
 * its composition, the edit commands, and in a field the caret's keys and macOS's ⌃
 * bindings (⌃A, ⌃E, ⌃K…) are the page's too.
 */
export function shortcutRequest(event: KeyPress, editing: boolean): Extract<ShellRequest, { action: "shortcut" }> | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (!event.metaKey && !event.ctrlKey) return null;
  if (MODIFIERS.has(event.key)) return null;
  const key = shortcutKey(event);
  if (event.metaKey && !event.ctrlKey && !event.altKey && EDITING.has(key) && (!event.shiftKey || key === "z")) return null;
  if (editing && CARET.has(key)) return null;
  if (editing && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && /^[a-z]$/.test(key)) return null;
  return { action: "shortcut", key, meta: event.metaKey, shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey };
}

/**
 * ⌥← and ⌥→ alone move the Bots to the rail and to the sidebar (chromeMotion.ts), unless a
 * field with text has them (there they move by words), or a menu or the catalog is open.
 */
export function botsPlaceRequest(event: KeyPress, writing: boolean, open: boolean): Extract<ShellRequest, { action: "shortcut" }> | null {
  if (event.defaultPrevented || event.isComposing || writing || open) return null;
  if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return null;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return null;
  return { action: "shortcut", key: event.key, meta: false, shift: false, alt: true, ctrl: false };
}

export type Box = { left: number; top: number; right: number; bottom: number };
export type ScrollerRect = [x: number, y: number, width: number, height: number];
/**
 * What shows of a sideways scroller, in whole CSS pixels: its box cut by every box that
 * clips it (the timeline it scrolls in, the page). Null when none of it shows.
 */
export function visibleRect(box: Box, clips: Box[]): ScrollerRect | null {
  let { left, top, right, bottom } = box;
  for (const clip of clips) {
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  const x = Math.floor(left),
    y = Math.floor(top),
    width = Math.ceil(right) - x,
    height = Math.ceil(bottom) - y;
  return width > 0 && height > 0 ? [x, y, width, height] : null;
}
/** Whether a box can scroll sideways: wider inside than out, and its overflow lets it move. */
export const scrollsSideways = (scrollWidth: number, clientWidth: number, overflowX: string) =>
  scrollWidth > clientWidth + 1 && (overflowX === "auto" || overflowX === "scroll" || overflowX === "overlay");
