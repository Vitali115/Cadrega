import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import {
  BROWSER_DOOR_PATH,
  BROWSER_REFUSALS,
  BROWSER_STREAM_HEADER,
  BROWSER_STREAM_REFUSAL,
  BROWSER_UPGRADE,
  encodePageOpen,
  type BrowserPageOpen,
  type BrowserRefusalCode,
} from "../../packages/contracts/src/browser-door";
import {
  type BrowserFrameHeader,
  type BrowserInput,
  type BrowserStreamIn,
  type BrowserStreamOut,
  type BrowserRect,
  type BrowserTarget,
  browserKeyCommands,
} from "../../packages/contracts/src/browser-remote";
import type { HelperToShell, ShellToHelper } from "../../packages/contracts/src/shell";
import type { CopyTrail, ViewedPage } from "./browser-observe";
import { StreamDecoder, encodeJson, type Decoded } from "../../packages/browser/src/stream-codec";

/**
 * Delivery 3, THE WINDOW SIDE OF A PAGE'S STREAM, in this Mac's helper for that Computer: the viewer
 * page of a browser tab of that Computer (`tab@<pin>/<owner>/browser/<row>#<n>`) asks for its picture;
 * this opens it on the picture's OWN road (the window's door, `BROWSER_DOOR_PATH`, an HTTP/1.1 upgrade
 * `cadrega-page`: never the commands' session), hands each frame to the page, and acknowledges it only
 * once the page says it drew it (one in flight: the source sends the next on the ack). The holder's
 * input, the shell's envelopes with their `browserTarget`, goes on the same stream BEFORE the page's
 * DOM would have it: aimed by inverting the picture's scale (its margins excluded), numbered,
 * consecutive moves with the same target, buttons and modifiers merged to at most 60 a second, the
 * last one sent before any other event.
 *
 * Nothing of the frames is decoded here: the JPEG goes to the page as bytes, decoded there off its
 * main thread (`createImageBitmap`); the input never passes through the page, so a frame being drawn
 * never holds a key.
 *
 * What befell the road is said to the page: the picture's road down (a socket closed without its
 * `end`) is «Immagine interrotta», the input suspended, the road tried again; the commands' session
 * down closes the picture and the input, taken up again only once that Computer's switch and the
 * page's generation have been read again (the observation's `onChange`).
 */

// ── The page's road (preload.ts `shell.picture`) ─────────────────────────────────────────────────

/** From the viewer page. */
export type PictureFromPage =
  /** The page wants the picture of that row, at this size in its device pixels. */
  | { op: "open"; row: string; width: number; height: number }
  | { op: "size"; width: number; height: number }
  /**
   * That frame is drawn, or `skipped`: replaced by a newer one while it waited for its turn to be
   * decoded, never drawn (acknowledged at once so that Computer may send on; not counted presented).
   */
  | { op: "ack"; frameId: number; skipped?: boolean }
  /** Where the picture is drawn in the page (CSS pixels), and what it shows: the aim's ground. null: none. */
  | { op: "box"; box: { x: number; y: number; width: number; height: number } | null; css: { width: number; height: number } | null }
  /** «Salva qui…» for a download offered. */
  | { op: "save"; downloadId: string }
  /** No picture wanted now (a card, the Panoramica, the page going). */
  | { op: "close" }
  /** No picture came (the waiting words, pictureWait.ts): the picture's road opened again. */
  | { op: "retry" }
  /** No picture came, and this window holds the page: reload it there. */
  | { op: "reload" };

export type RoadState = "opening" | "open" | "interrupted" | "closed" | "refused";

/** To the viewer page. */
export type PictureToPage =
  | { t: "frame"; header: BrowserFrameHeader; jpeg: Uint8Array }
  | { t: "road"; road: RoadState; reason?: string }
  /** An input that Computer did not apply, or one not sent: said in place. */
  | { t: "dropped"; refused: string }
  | { t: "download"; downloadId: string; name: string; size: number | null; done: boolean }
  | { t: "saved"; downloadId: string; outcome: "saved" | "cancelled" | "failed" | "large" | "stalled"; path?: string }
  /** The page asked for a file there: chosen on that Computer (no dialog opens there or here). */
  | { t: "chooser"; multiple: boolean };

/**
 * A name as it truly reads: without the characters that make it lie (the direction marks and
 * overrides U+200E–200F, U+202A–202E, U+2066–2069; the C0 controls, DEL and the C1 controls).
 */
export const trueName = (name: string) => name.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");

/** What a viewer needs of the observation (browser-observe.ts). */
export interface ViewerSource {
  page(row: string): ViewedPage | null;
  commandsUp(): boolean;
  onChange(listener: () => void): () => void;
  paste(conversationId: string, target: Record<string, unknown>): Promise<string | null>;
  /** Reload the row's page there, when this window holds it (the waiting words' «Ricarica»). */
  reload?(row: string): Promise<unknown>;
  /** Reads that Computer's switch and pages' states again (after a refusal that may be stale). */
  refresh?(): void;
  /** This window pressed, copied or cut on that page now (a copy it reports may then reach this Mac's clipboard). */
  gestured?(pageId: string): void;
  /** The copies this window accepted from that page (for the scenes' reader; never their text). */
  copies?(pageId: string): CopyMeasure | null;
  /** The stages of that page's copies on this side (the scenes' trail; never a text). */
  copyTrail?(pageId: string): CopyTrail | null;
  /** Whether this window writes and reads this Mac's clipboard for that Computer (`system`) or never (`check`, a shielded check window). */
  clipboardMode?(): "system" | "check";
}

/**
 * Why the window's door did not open the road: that Computer's refusal (403, `browser.code`), or
 * the door's own: `token` (401), `opening` (400), `old` (426, an older Computer), `unavailable`
 * (503, not reachable, its core down, or no answer).
 */
export type RoadRefusal = BrowserRefusalCode | "token" | "opening" | "old";
/** The picture's road opened, or why not. */
export type Opened = { ok: true; socket: Duplex; head: Buffer; headers: Record<string, string> } | { ok: false; code: RoadRefusal; status: number };
export type OpenRoad = (open: BrowserPageOpen) => Promise<Opened>;

const isRefusal = (code: unknown): code is BrowserRefusalCode => (BROWSER_REFUSALS as readonly unknown[]).includes(code);
/** The longest answer head read before the road's bytes. */
const HEAD_MAX = 16 * 1024;

/**
 * The window's door's road for one page's stream (the core's contract, browser-door.ts), on a plain
 * socket to the door's loopback address: `GET /.cadrega-connect/page HTTP/1.1`, `Connection:
 * Upgrade`, `Upgrade: cadrega-page`, the door's token, the opening in `x-cadrega-page`. 101 with
 * `Upgrade: cadrega-page`: the socket carries browser-remote.ts's messages both ways from its first
 * byte (no opening line on this side); a download's 101 also says its name and length. Anything else
 * is a refusal: that Computer's code in the `cadrega-page` header, or the door's by its status.
 */
export function doorRoad(url: string, token: string, timeout = 10_000): OpenRoad {
  const door = new URL(url);
  return (open) =>
    new Promise((resolve) => {
      let settled = false,
        head = Buffer.alloc(0);
      const socket = connect({ host: door.hostname, port: Number(door.port || 80) });
      const done = (value: Opened) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.off("data", take);
        if (!value.ok) socket.destroy();
        resolve(value);
      };
      const timer = setTimeout(() => done({ ok: false, status: 0, code: "unavailable" }), timeout);
      const take = (chunk: Buffer) => {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) return void (head.length > HEAD_MAX && done({ ok: false, status: 0, code: "unavailable" }));
        const [first = "", ...lines] = head.subarray(0, end).toString("latin1").split("\r\n");
        const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(first)?.[1] ?? 0);
        const headers: Record<string, string> = {};
        for (const line of lines) {
          const colon = line.indexOf(":");
          if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
        }
        if (status === 101 && headers.upgrade?.toLowerCase() === BROWSER_UPGRADE) {
          socket.setNoDelay(true);
          return done({ ok: true, socket, head: head.subarray(end + 4), headers });
        }
        const code = headers[BROWSER_STREAM_REFUSAL];
        done({
          ok: false,
          status,
          code: isRefusal(code) ? code : status === 401 ? "token" : status === 400 ? "opening" : status === 426 ? "old" : "unavailable",
        });
      };
      socket.on("data", take);
      socket.on("error", () => done({ ok: false, status: 0, code: "unavailable" }));
      socket.on("close", () => done({ ok: false, status: 0, code: "unavailable" }));
      socket.on("connect", () =>
        socket.write(
          `GET ${BROWSER_DOOR_PATH} HTTP/1.1\r\nHost: ${door.host}\r\nConnection: Upgrade\r\nUpgrade: ${BROWSER_UPGRADE}\r\n` +
            `Authorization: Bearer ${token}\r\n${BROWSER_STREAM_HEADER}: ${encodePageOpen(open)}\r\n\r\n`,
        ),
      );
    });
}

// ── The stream's bytes: packages/browser/src/stream-codec.ts, the one definition both sides use ──

export type StreamMessage = Decoded;
export { StreamDecoder as StreamReader };
/** One message from the viewer, framed. */
export const encodeIn = (message: BrowserStreamIn): Buffer => encodeJson(message);

// ── The envelopes as the stream's input ──────────────────────────────────────────────────────────

type Envelope = Extract<ShellToHelper, { type: "surface.input" | "surface.scroll" | "surface.key" | "surface.compose" | "surface.commit" | "surface.edit" }>;
type Modifier = "shift" | "control" | "alt" | "meta";
type Box = { x: number; y: number; width: number; height: number };

const MODIFIERS: readonly Modifier[] = ["shift", "control", "alt", "meta"];
/** surface.key's modifiers, the protocol's bits (Alt 1, Ctrl 2, Meta 4, Shift 8). */
const BITS: Array<[number, Modifier]> = [
  [1, "alt"],
  [2, "control"],
  [4, "meta"],
  [8, "shift"],
];

/** The shell's names for the keys it sends as `surface.input` (shell surfaces.rs `key_code`): DOM key, code and Windows key code. */
const KEYS: Record<string, [string, string, number]> = {
  Enter: ["Enter", "Enter", 13],
  Backspace: ["Backspace", "Backspace", 8],
  Delete: ["Delete", "Delete", 46],
  Tab: ["Tab", "Tab", 9],
  Escape: ["Escape", "Escape", 27],
  Space: [" ", "Space", 32],
  Left: ["ArrowLeft", "ArrowLeft", 37],
  Up: ["ArrowUp", "ArrowUp", 38],
  Right: ["ArrowRight", "ArrowRight", 39],
  Down: ["ArrowDown", "ArrowDown", 40],
  Home: ["Home", "Home", 36],
  End: ["End", "End", 35],
  PageUp: ["PageUp", "PageUp", 33],
  PageDown: ["PageDown", "PageDown", 34],
};

/** A key the shell names (`Enter`, `a`, `F5`…) as the stream's: null when it names none it knows. */
export function keyOf(name: string): [string, string, number] | null {
  const known = KEYS[name];
  if (known) return known;
  if (/^[a-z]$/i.test(name)) return [name, `Key${name.toUpperCase()}`, name.toUpperCase().charCodeAt(0)];
  if (/^[0-9]$/.test(name)) return [name, `Digit${name}`, name.charCodeAt(0)];
  const f = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(name);
  if (f) return [`F${f[1]}`, `F${f[1]}`, 111 + Number(f[1])];
  return null;
}

/**
 * Where a point of the page lands on that Computer's page: the inverse of the picture's scale, in
 * its CSS pixels. null in the margins (outside the picture), unless `clamp` (a drag going on, a
 * release): then the nearest edge.
 */
export function aim(x: number, y: number, box: Box | null, css: { width: number; height: number } | null, clamp = false): { x: number; y: number } | null {
  if (!box || !css || box.width <= 0 || box.height <= 0) return null;
  let u = (x - box.x) / box.width,
    v = (y - box.y) / box.height;
  if (u < 0 || u > 1 || v < 0 || v > 1) {
    if (!clamp) return null;
    u = Math.min(1, Math.max(0, u));
    v = Math.min(1, Math.max(0, v));
  }
  return { x: Math.round(u * css.width * 100) / 100, y: Math.round(v * css.height * 100) / 100 };
}

const BUTTONS = ["left", "middle", "right"] as const;
type Button = (typeof BUTTONS)[number] | "none";
/**
 * The button of a mouse event as the shell says it (`event.button`: left, middle, right; none on a
 * free move), so a drag with any button keeps its button on every move; with none said, Electron's
 * held-button flags; a press or a release with neither, the left.
 */
export function buttonOf(type: "mouseDown" | "mouseUp" | "mouseMove", said: unknown, flags: readonly string[]): Button {
  if ((BUTTONS as readonly unknown[]).includes(said)) return said as Button;
  if (said === "none" && type === "mouseMove") return "none";
  const held = BUTTONS.find((b) => flags.includes(`${b}ButtonDown`));
  if (held) return held;
  return type === "mouseMove" ? "none" : "left";
}

/** AppKit's phase and momentum (began 1, changed 2, ended 4, cancelled 16; momentum 1–3) as the stream's. */
export function phaseOf(phase: number, momentum: number): "began" | "changed" | "ended" | "momentum" | "none" {
  if (momentum) return "momentum";
  if (phase & 1) return "began";
  if (phase & 2) return "changed";
  if (phase & (4 | 16)) return "ended";
  return "none";
}

/** What an envelope is on the stream; `paste` goes by its own command (this Mac's clipboard text). */
export type Translated = { inputs: BrowserInput[]; paste?: true; drag?: boolean; refused?: "replace" };

/**
 * A composition or a commit that replaces text (AppKit's `replace`: a suggestion taking a word's
 * place, a press-and-hold accent, a dictation's rewrite), or names the text it replaces (`was`, `of`):
 * the stream has no checked replacement yet (the mini would need the field and that text at that
 * moment), so it is NEVER flattened into a plain insertion, which would add a second word: dropped,
 * and said in place.
 */
const replaces = (m: { replace?: unknown; was?: unknown; of?: unknown }) => m.replace !== undefined || m.was !== undefined || m.of !== undefined;

/** A replacement's own words on the stream (the agreed additive fields of compose and commit): the range, the field it is in, the text it held. */
const replacement = (m: { replace?: readonly [number, number]; field?: number; was?: string }) => ({
  ...(m.replace ? { replace: [Math.max(0, m.replace[0]), Math.max(0, m.replace[1])] as [number, number] } : {}),
  ...(m.field !== undefined ? { field: m.field } : {}),
  ...(m.was !== undefined ? { was: m.was.slice(0, 10_000) } : {}),
});

// ── The held page's field and caret (the agreed stream messages; browser-remote.ts carries them) ──

/** A rect of that Computer's page (its CSS pixels, browser-remote.ts `BrowserRect`) in the viewer's units: scaled into the picture's box; null outside any picture. */
export function scaleRect(rect: BrowserRect | null | undefined, box: Box | null, css: { width: number; height: number } | null): [number, number, number, number] | null {
  if (!rect || !box || !css || css.width <= 0 || css.height <= 0) return null;
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(Number.isFinite)) return null;
  const sx = box.width / css.width,
    sy = box.height / css.height;
  return [box.x + x * sx, box.y + y * sy, width * sx, height * sy];
}

/** What the viewers say to the shell (the helper's `say`), and the context the shell gave each viewer surface. */
export interface ViewerShell {
  say(message: HelperToShell): void;
  contextOf(surface: string): Record<string, unknown> | undefined;
}

/**
 * An envelope as the stream's inputs, aimed: `dragging` says a button went down on the picture and
 * is not up yet (its moves and its release follow it to the edges).
 */
export function translate(m: Envelope, box: Box | null, css: { width: number; height: number } | null, dragging: boolean, fieldKnown = false): Translated {
  switch (m.type) {
    case "surface.input": {
      const e = m.event as { type: string; x?: number; y?: number; button?: string; clickCount?: number; modifiers?: unknown; keyCode?: unknown };
      const given = Array.isArray(e.modifiers) ? e.modifiers.map(String) : [];
      const modifiers = MODIFIERS.filter((name) => given.includes(name));
      if (e.type === "mouseDown" || e.type === "mouseUp" || e.type === "mouseMove") {
        const at = aim(e.x ?? 0, e.y ?? 0, box, css, dragging && e.type !== "mouseDown");
        if (!at) return { inputs: [] };
        const button = buttonOf(e.type, e.button, given);
        const clickCount = Math.min(3, Math.max(0, Math.trunc(e.clickCount ?? (e.type === "mouseMove" ? 0 : 1))));
        return {
          inputs: [{ kind: "mouse", type: e.type, x: at.x, y: at.y, button, clickCount, modifiers }],
          drag: e.type === "mouseDown" ? true : e.type === "mouseUp" ? false : dragging,
        };
      }
      // A physical wheel (a mouse's, in steps): no phases. Its deltas are Chromium's (positive: towards
      // the top, as sendInputEvent takes them); the stream's are the DOM's (positive: down).
      if (e.type === "mouseWheel") {
        const wheel = m.event as { deltaX?: unknown; deltaY?: unknown };
        const at = aim(e.x ?? 0, e.y ?? 0, box, css);
        if (!at) return { inputs: [] };
        const delta = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? -value : 0);
        return { inputs: [{ kind: "wheel", x: at.x, y: at.y, deltaX: delta(wheel.deltaX), deltaY: delta(wheel.deltaY), phase: "none", modifiers }] };
      }
      if (e.type === "rawKeyDown" || e.type === "keyDown" || e.type === "keyUp") {
        const key = keyOf(String(e.keyCode ?? ""));
        if (!key) return { inputs: [] };
        return { inputs: [{ kind: "key", type: e.type === "keyUp" ? "keyUp" : "keyDown", key: key[0], code: key[1], keyCode: key[2], modifiers, commands: [] }] };
      }
      // A character comes as committed text (the input method's), never twice; enter and leave are the page's.
      return { inputs: [] };
    }
    case "surface.scroll": {
      const at = aim(m.x, m.y, box, css);
      if (!at) return { inputs: [] };
      // AppKit's deltas move the content (positive: towards the top); the stream's are the DOM's (positive: down).
      const modifiers = MODIFIERS.filter((name) => m.modifiers?.includes(name));
      return { inputs: [{ kind: "wheel", x: at.x, y: at.y, deltaX: -m.dx, deltaY: -m.dy, phase: phaseOf(m.phase, m.momentum), modifiers }] };
    }
    case "surface.key": {
      // Paste in any spelling is «Incolla» (this Mac's text, with its consent), never a key's command:
      // on that Computer a key's paste would paste ITS clipboard. Copy and cut go by their own road.
      if (m.commands.some((c) => /^paste/i.test(c))) return { inputs: [], paste: true };
      const edit = m.commands.find((c) => /^(copy|cut)$/i.test(c));
      if (edit) return { inputs: [{ kind: "edit", command: edit.toLowerCase() as "copy" | "cut" }] };
      const modifiers = BITS.filter(([bit]) => m.modifiers & bit).map(([, name]) => name);
      const base = { key: m.key.slice(0, 40), code: m.code.slice(0, 40), keyCode: Math.min(1023, Math.max(0, m.keyCode)), modifiers };
      return {
        inputs: [
          // Only the contract's commands (browser-remote.ts `BROWSER_KEY_COMMANDS`, compared without regard to case).
          { kind: "key", type: "keyDown", ...base, commands: browserKeyCommands(m.commands).slice(0, 8) },
          { kind: "key", type: "keyUp", ...base, commands: [] },
        ],
      };
    }
    case "surface.compose": {
      // A replacement goes on only once that Computer has said the held page's field (the mini checks
      // the field and the text `was` at that moment); before, it is dropped and said, never flattened.
      if (replaces(m) && !fieldKnown) return { inputs: [], refused: "replace" };
      const compose = { kind: "compose", text: m.text.slice(0, 1000), start: Math.max(0, m.start), end: Math.max(0, m.end), ...replacement(m) };
      return { inputs: [compose as Extract<BrowserInput, { kind: "compose" }>] };
    }
    case "surface.commit": {
      if (replaces(m) && !fieldKnown) return { inputs: [], refused: "replace" };
      const commit = { kind: "commit", text: m.text.slice(0, 10_000), ...replacement(m) };
      return m.text || replaces(m) ? { inputs: [commit as Extract<BrowserInput, { kind: "commit" }>] } : { inputs: [] };
    }
    case "surface.edit":
      return m.action === "paste" ? { inputs: [], paste: true } : { inputs: [{ kind: "edit", command: m.action }] };
  }
}

/** The visit's exposure the shell says for the viewer now: `remoteBrowser.exposure`, else the panel's (`remotePanel.exposure`); null when it says none. */
export function exposureOf(context: Record<string, unknown> | undefined): number | null {
  const of = (value: unknown) => {
    const exposure = (value as { exposure?: unknown } | null | undefined)?.exposure;
    return typeof exposure === "number" && Number.isSafeInteger(exposure) && exposure > 0 ? exposure : null;
  };
  return of(context?.remoteBrowser) ?? of(context?.remotePanel);
}

/** A page as a refusal saw it: what must change before it is asked again. */
const pageKey = (page: ViewedPage) => `${page.pageId}|${page.pageLife}|${page.controlGeneration}|${page.document}`;

// ── The viewers ──────────────────────────────────────────────────────────────────────────────────

/** Moves merged to at most 60 a second. */
export const MOVE_MS = 1000 / 60;
/** A road down is tried again after this, doubling to the last; back to the first once a stream has delivered a frame (the core's rule). */
const RETRY_FIRST = 1000,
  RETRY_LAST = 30_000,
  /** Too many pictures there: not before this. */
  RETRY_BUSY = 5000;
/** The refusals a retry may outlive; the others wait for that Computer's word to change (its switch and pages read again). */
const RETRIED = new Set<string>(["unavailable", "busy"]);
/** Refusals after which that Computer's switch and the page's state are read again before anything else. */
const REREAD = new Set<string>(["off", "gone", "held"]);
/** Measures kept: the last so many. */
const KEPT = 240;
/** The most frames remembered as given to the page and not yet acknowledged by it (that Computer sends at most 6 ahead). */
const AT_PAGE_MAX = 16;

interface Stream {
  id: string;
  socket: Duplex;
  reader: StreamDecoder;
  page: ViewedPage;
  seq: number;
  /**
   * The frames given to the page and not yet acknowledged by it, oldest first: that Computer keeps a
   * small window of frames in flight on a road with a round trip (frame-pacer.ts), so several can be
   * here at once. Each is acknowledged by the page once, drawn or skipped.
   */
  atPage: number[];
  /** The newest frame acknowledged on the stream (that Computer's acknowledgements are cumulative). */
  relayed: number;
  ended: boolean;
}

interface Viewer {
  surface: string;
  send: (message: PictureToPage) => void;
  row: string | null;
  want: { width: number; height: number } | null;
  stream: Stream | null;
  /** The attempt that is opening now (a later one replaces it). */
  attempt: number;
  road: RoadState | null;
  retry?: ReturnType<typeof setTimeout>;
  delay: number;
  /** The page as it was when a refusal that waits for that Computer's word came: not asked again until it changes. */
  refused: string | null;
  box: Box | null;
  css: { width: number; height: number } | null;
  dragging: boolean;
  pending?: { key: string; input: BrowserInput; target: Record<string, unknown>; at: number };
  moveTimer?: ReturnType<typeof setTimeout>;
  lastMove: number;
  /** Measures: when each drawn frame was acknowledged; how long an envelope took to be written. */
  acks: number[];
  sends: number[];
  presented: number;
  lastFrame: number | null;
  /** Frames received from the stream, frames the page skipped for a newer one, and when each frame came with its bytes (the last `KEPT`). */
  received: number;
  skipped: number;
  receipts: Array<{ at: number; bytes: number }>;
  /** The held page's field that Computer last said on this stream, null before or with none. */
  field: { document: number; element: number } | null;
  /** The last field message that Computer said (said again to the shell once a frame of the visit is presented, or at focus). */
  lastField: Extract<BrowserStreamOut, { t: "field" }> | null;
  /** The frame and hold the field was last said for (its clearing goes for the same). */
  saidFor: (BrowserTarget & { exposure: number }) | null;
  /** The mini's own trail of this page's copies, its numbers as its stream last said them. */
  miniCopy: Record<string, number> | null;
  /** A composition under way: `refused` once a part of it was refused (said once, up to its commit or cancel). */
  composing: "off" | "on" | "refused";
  /** The shell's compose and commit `seq` by the stream's seq they went with, oldest first. */
  edits: Array<[stream: number, shell: number]>;
  /** The shell's last compose or commit that Computer processed. */
  applied: number;
  /** The caret asks sent on the stream, numbered. */
  asks: number;
}

/** The copies this window accepted from a page: how many, the last one's length in UTF-16 units, how long after this window's gesture its push came. */
export type CopyMeasure = { count: number; units: number; afterMs: number };

/** The measures of one viewer, for the check reader. */
export interface ViewerMeasures {
  road: RoadState | null;
  presented: number;
  lastFrame: number | null;
  /** Frames DRAWN (acknowledged by the page as drawn, never skipped) in the last two seconds, per second. */
  fps: number;
  /** Frames received from that Computer on the stream, and frames the page skipped for a newer one (never drawn). */
  received: number;
  skipped: number;
  /** A received frame's bytes (median of the last 240), and the bytes received a second over the last two seconds. */
  frameBytesP50: number | null;
  bytesPerSecond: number;
  /** Envelope received → written on the stream, in ms (merged moves: from the last one merged). */
  sendP50: number | null;
  sendP95: number | null;
  /** The copies accepted from the page this viewer shows (written to this Mac's clipboard), or null. */
  copy: CopyMeasure | null;
  /** The stages of that page's copies on this side, or null. */
  copyTrail: CopyTrail | null;
  /** The mini's own trail of that page's copies, as its stream last said it (`{t:"copyTrail"}`): its numbers only, or null. */
  miniCopy: Record<string, number> | null;
  /** `check`: a shielded check window, this Mac's clipboard never written or read for that Computer; `system`: the product's. */
  clipboard: "system" | "check";
}

const quantile = (values: number[], q: number) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! * 1000) / 1000;
};

/** «Salva qui…»: that download, fetched by its id on its own road, to a place this Mac's person chooses. */
export type SaveDownload = (offer: { conversationId: string; pageId: string; downloadId: string; name: string; size: number | null }, said: (m: PictureToPage) => void) => void;

export class BrowserViewers {
  private viewers = new Map<string, Viewer>();
  private offers = new Map<string, { conversationId: string; pageId: string; downloadId: string; name: string; size: number | null; done: boolean }>();
  private stopSource: () => void;

  constructor(
    private readonly source: ViewerSource,
    private readonly road: OpenRoad,
    private readonly now: () => number = () => performance.now(),
    private readonly save?: SaveDownload,
    private readonly shell?: ViewerShell,
  ) {
    this.stopSource = source.onChange(() => this.sourceChanged());
  }

  /** The viewer page's word (`shell.picture`), from the surface it is the page of. */
  fromPage(surface: string, message: PictureFromPage, send: (message: PictureToPage) => void) {
    const viewer = this.viewers.get(surface) ?? this.add(surface, send);
    viewer.send = send;
    switch (message.op) {
      case "open":
        viewer.row = message.row;
        viewer.want = { width: message.width, height: message.height };
        viewer.delay = RETRY_FIRST;
        viewer.refused = null;
        return this.connect(viewer);
      case "size":
        if (!viewer.want) return;
        viewer.want = { width: message.width, height: message.height };
        if (viewer.stream && !viewer.stream.ended) this.write(viewer.stream, { t: "size", width: message.width, height: message.height });
        return;
      case "ack": {
        const stream = viewer.stream;
        const at = stream ? stream.atPage.indexOf(message.frameId) : -1;
        if (!stream || stream.ended || at < 0) return;
        stream.atPage.splice(at, 1);
        // Presented and counted only when drawn; a frame skipped for a newer one is not.
        if (message.skipped) viewer.skipped++;
        else {
          viewer.presented++;
          viewer.lastFrame = message.frameId;
          viewer.acks.push(this.now());
          if (viewer.acks.length > KEPT) viewer.acks.shift();
        }
        // Cumulative there: an acknowledgement older than one already said adds nothing.
        if (message.frameId <= stream.relayed) return;
        stream.relayed = message.frameId;
        return this.write(stream, { t: "ack", frameId: message.frameId });
      }
      case "box":
        viewer.box = message.box;
        viewer.css = message.css;
        return;
      case "save": {
        // Only a download of the page this viewer shows, held from here now.
        const page = viewer.row ? this.source.page(viewer.row) : null;
        const offer = this.offers.get(message.downloadId);
        if (!page?.controlling || !offer || offer.pageId !== page.pageId || !this.save) return send({ t: "saved", downloadId: message.downloadId, outcome: "failed" });
        return this.save(offer, send);
      }
      case "close":
        viewer.want = null;
        return this.end(viewer, null);
      case "retry":
        // The picture's road opened again from the first wait, a refusal forgotten.
        if (!viewer.want) return;
        this.end(viewer, null);
        viewer.delay = RETRY_FIRST;
        viewer.refused = null;
        return void this.connect(viewer);
      case "reload":
        if (viewer.row && this.source.page(viewer.row)?.controlling) void this.source.reload?.(viewer.row);
        return;
    }
  }

  /** The page went (its contents destroyed): its stream ends, nothing of it is kept. */
  gone(surface: string) {
    const viewer = this.viewers.get(surface);
    if (!viewer) return;
    viewer.want = null;
    this.end(viewer, null);
    this.viewers.delete(surface);
  }

  /** A download of a page this window holds: said to the viewer that shows that page (its true name), kept for its «Salva qui…». */
  offer(offer: { conversationId: string; pageId: string; downloadId: string; name: string; size: number | null; done: boolean }) {
    this.offers.set(offer.downloadId, offer);
    while (this.offers.size > 32) this.offers.delete(this.offers.keys().next().value!);
    const message: PictureToPage = { t: "download", downloadId: offer.downloadId, name: trueName(offer.name), size: offer.size, done: offer.done };
    for (const viewer of this.viewers.values()) if (viewer.row && this.source.page(viewer.row)?.pageId === offer.pageId) viewer.send(message);
  }

  /**
   * An envelope for a viewer surface, BEFORE its page: true when it is the holder's input and taken
   * here (sent, merged, or dropped and said); false to leave it to the page (a viewer only watching:
   * its click says «Prendi il controllo»).
   */
  input(surface: string, m: Envelope, context?: Record<string, unknown>): boolean {
    const viewer = this.viewers.get(surface);
    const target = m.browserTarget;
    if (!viewer || !target || !viewer.row) return false;
    const page = this.source.page(viewer.row);
    if (!page?.controlling) return false;
    const received = this.now();
    // Aimed in another visit of this surface (A→B→A, the same surface kept): never given to what shows now.
    const exposure = exposureOf(context);
    if (exposure !== null && target.exposure !== exposure) {
      viewer.send({ t: "dropped", refused: "stale" });
      return true;
    }
    const stream = viewer.stream;
    // The picture's road down: the input is suspended (the page says «Immagine interrotta»).
    if (!stream || stream.ended || viewer.road !== "open") return true;
    // Aimed at another page, or another life of it, than the one this stream shows now: dropped, said.
    if (target.pageId !== stream.page.pageId || target.pageLife !== stream.page.pageLife) {
      viewer.send({ t: "dropped", refused: "stale" });
      return true;
    }
    const { exposure: _exposure, ...wire } = target;
    const translated = translate(m, viewer.box, viewer.css, viewer.dragging, !!viewer.field && viewer.field.document === target.document);
    if (translated.drag !== undefined) viewer.dragging = translated.drag;
    if (translated.refused) {
      // A move waiting still goes first; the replacement goes nowhere, and is said: once for a whole
      // composition, up to its commit or cancel (as this Mac's own shell does).
      this.flush(viewer);
      if (m.type === "surface.compose" && m.text) {
        if (viewer.composing === "refused") return true;
        viewer.composing = "refused";
      } else viewer.composing = "off";
      viewer.send({ t: "dropped", refused: translated.refused });
      return true;
    }
    if (m.type === "surface.compose") viewer.composing = m.text ? (viewer.composing === "off" ? "on" : viewer.composing) : "off";
    else if (m.type === "surface.commit") viewer.composing = "off";
    if (translated.paste) {
      this.flush(viewer);
      void this.source.paste(page.conversationId, wire).then((refused) => refused && viewer.send({ t: "dropped", refused }));
      return true;
    }
    for (const input of translated.inputs) {
      if (input.kind === "mouse" && input.type === "mouseMove") this.move(viewer, input, wire, received);
      else {
        this.flush(viewer);
        this.sendInput(viewer, stream, input, wire, received);
        // This window's own press, copy or cut: a copy that page reports now may reach this Mac's clipboard.
        if ((input.kind === "mouse" && input.type !== "mouseMove") || (input.kind === "edit" && (input.command === "copy" || input.command === "cut")))
          this.source.gestured?.(stream.page.pageId);
        // The shell's edit, by the stream's number it went with: surface.field names it once processed there.
        if ((input.kind === "compose" || input.kind === "commit") && "seq" in m && typeof m.seq === "number") {
          viewer.edits.push([stream.seq, m.seq]);
          if (viewer.edits.length > 64) viewer.edits.shift();
        }
      }
    }
    return true;
  }

  /**
   * The shell asks where the caret is (`surface.caret {composition?}`) of a viewer surface: asked of
   * that Computer on the stream while this window holds the page; with no hold or no picture, answered
   * at once with no caret. Never the viewer page's own DOM (true: taken here).
   */
  caret(surface: string, m: { composition?: { length: number; caret: number } }): boolean {
    const viewer = this.viewers.get(surface);
    if (!viewer) return false;
    const stream = viewer.stream;
    const target = stream && viewer.field ? this.targetFor(viewer, stream, viewer.field.document, stream.page.geometry) : null;
    if (!stream || stream.ended || !target) {
      const none = stream ? this.targetFor(viewer, stream, stream.page.document, stream.page.geometry) : null;
      if (none) this.shell?.say({ type: "surface.caret", id: surface, rect: null, browserTarget: none });
      return true;
    }
    viewer.asks += 1;
    this.write(stream, { t: "caret", ask: viewer.asks, ...(m.composition ? { composition: m.composition } : {}) });
    return true;
  }

  /** The aimable frame under the present hold, for a field or a caret said to the shell; null when this window does not hold the page or no visit is known. */
  private targetFor(viewer: Viewer, stream: Stream, document: number, geometry: number) {
    const page = viewer.row ? this.source.page(viewer.row) : null;
    if (!page?.controlling || page.pageId !== stream.page.pageId || page.pageLife !== stream.page.pageLife) return null;
    const exposure = exposureOf(this.shell?.contextOf(viewer.surface));
    if (exposure === null) return null;
    return { exposure, pageId: page.pageId, pageLife: page.pageLife, document, geometry, controlGeneration: page.controlGeneration };
  }

  /**
   * `{t:"field"}`: the held page's field, to the shell as surface.field for this viewer, scaled into
   * the picture; nothing for a window that only watches. A password field comes named with no text
   * (`secret`): passed on as it is, its text never assumed. The hold's end (field null once, said by
   * that Computer) clears what was said, for the frame it was said for.
   */
  private fieldCame(viewer: Viewer, stream: Stream, m: Extract<BrowserStreamOut, { t: "field" }>) {
    if (typeof m.document !== "number" || typeof m.geometry !== "number") return;
    const target = this.targetFor(viewer, stream, m.document, m.geometry) ?? (m.field === null ? viewer.saidFor : null);
    if (!target) return;
    // `applied` -1: none of this stream's inputs yet.
    while (viewer.edits.length && viewer.edits[0]![0] <= m.applied) viewer.applied = viewer.edits.shift()![1];
    const field = m.field;
    if (!field) {
      viewer.field = null;
      viewer.lastField = null;
      viewer.saidFor = null;
      return this.shell?.say({ type: "surface.field", id: viewer.surface, seq: viewer.applied, field: null, browserTarget: target });
    }
    viewer.field = { document: m.document, element: field.element };
    viewer.lastField = m;
    viewer.saidFor = target;
    this.shell?.say({
      type: "surface.field",
      id: viewer.surface,
      seq: viewer.applied,
      field: {
        element: field.element,
        text: typeof field.text === "string" ? field.text : "",
        offset: Math.max(0, Math.trunc(field.offset) || 0),
        start: Math.max(0, Math.trunc(field.start) || 0),
        end: Math.max(0, Math.trunc(field.end) || 0),
        backward: field.backward === true,
        caret: scaleRect(field.caret, viewer.box, viewer.css),
        ...(field.secret ? { secret: true as const } : {}),
      },
      browserTarget: target,
    });
  }

  /**
   * The field said again to the shell, for the frame presented now: the first field can come before
   * the visit's first aimable frame (the shell then discards it), so it is said again right after the
   * page's browser.presented and when the viewer takes the focus.
   */
  sayField(surface: string) {
    const viewer = this.viewers.get(surface);
    const stream = viewer?.stream;
    if (!viewer || !stream || stream.ended || !viewer.lastField) return;
    this.fieldCame(viewer, stream, viewer.lastField);
  }

  /** `{t:"caret", ask}`: the answer to the last ask, to the shell as surface.caret, scaled into the picture. */
  private caretCame(viewer: Viewer, stream: Stream, m: Extract<BrowserStreamOut, { t: "caret" }>) {
    if (m.ask !== viewer.asks || !viewer.field) return;
    const target = this.targetFor(viewer, stream, viewer.field.document, stream.page.geometry);
    if (!target) return;
    const chars = m.chars?.map((r) => scaleRect(r, viewer.box, viewer.css)).filter((r): r is [number, number, number, number] => !!r);
    this.shell?.say({ type: "surface.caret", id: viewer.surface, rect: scaleRect(m.rect, viewer.box, viewer.css), ...(chars ? { chars } : {}), browserTarget: target });
  }

  measures(surface: string): ViewerMeasures | null {
    const viewer = this.viewers.get(surface);
    if (!viewer) return null;
    const since = this.now() - 2000;
    return {
      road: viewer.road,
      presented: viewer.presented,
      lastFrame: viewer.lastFrame,
      fps: viewer.acks.filter((at) => at >= since).length / 2,
      received: viewer.received,
      skipped: viewer.skipped,
      frameBytesP50: quantile(viewer.receipts.map((r) => r.bytes), 0.5),
      bytesPerSecond: Math.round(viewer.receipts.filter((r) => r.at >= since).reduce((n, r) => n + r.bytes, 0) / 2),
      sendP50: quantile(viewer.sends, 0.5),
      sendP95: quantile(viewer.sends, 0.95),
      copy: (() => {
        const page = viewer.row ? this.source.page(viewer.row) : null;
        return page ? (this.source.copies?.(page.pageId) ?? null) : null;
      })(),
      copyTrail: (() => {
        const page = viewer.row ? this.source.page(viewer.row) : null;
        return page ? (this.source.copyTrail?.(page.pageId) ?? null) : null;
      })(),
      miniCopy: viewer.miniCopy,
      clipboard: this.source.clipboardMode?.() ?? "system",
    };
  }

  stop() {
    this.stopSource();
    for (const surface of [...this.viewers.keys()]) this.gone(surface);
  }

  private add(surface: string, send: (message: PictureToPage) => void): Viewer {
    const viewer: Viewer = {
      surface,
      send,
      row: null,
      want: null,
      stream: null,
      attempt: 0,
      road: null,
      delay: RETRY_FIRST,
      refused: null,
      box: null,
      css: null,
      dragging: false,
      lastMove: -Infinity,
      acks: [],
      sends: [],
      presented: 0,
      received: 0,
      skipped: 0,
      receipts: [],
      lastFrame: null,
      field: null,
      lastField: null,
      saidFor: null,
      composing: "off",
      miniCopy: null,
      edits: [],
      applied: 0,
      asks: 0,
    };
    this.viewers.set(surface, viewer);
    return viewer;
  }

  private say(viewer: Viewer, road: RoadState, reason?: string) {
    if (viewer.road === road && road !== "refused") return;
    viewer.road = road;
    viewer.send({ t: "road", road, ...(reason ? { reason } : {}) });
  }

  /** What that Computer says of the observed pages changed: each viewer's picture follows its page's life. */
  private sourceChanged() {
    for (const viewer of this.viewers.values()) {
      if (!viewer.want || !viewer.row) continue;
      const page = this.source.commandsUp() ? this.source.page(viewer.row) : null;
      const stream = viewer.stream;
      if (!page) {
        // The commands' session down, the switch off, the page gone: picture and input closed.
        if (stream || viewer.road !== "closed") this.end(viewer, this.source.commandsUp() ? "gone" : "commands");
        continue;
      }
      if (stream) stream.page = { ...stream.page, controlling: page.controlling, controlGeneration: page.controlGeneration, document: page.document, geometry: page.geometry };
      // Another page or another life of it: its own stream.
      if (!stream || stream.page.pageId !== page.pageId || stream.page.pageLife !== page.pageLife) {
        if (stream) this.end(viewer, null);
        void this.connect(viewer);
      }
    }
  }

  private async connect(viewer: Viewer) {
    clearTimeout(viewer.retry);
    viewer.retry = undefined;
    if (!viewer.want || !viewer.row) return;
    if (!this.source.commandsUp()) return this.say(viewer, "closed", "commands");
    const page = this.source.page(viewer.row);
    if (!page) return this.say(viewer, "closed", "gone");
    // Refused for this very page as it is: asked again only once that Computer says something new of it.
    if (viewer.refused === pageKey(page)) return;
    viewer.refused = null;
    const was = viewer.stream;
    if (was && !was.ended && was.page.pageId === page.pageId && was.page.pageLife === page.pageLife) return;
    if (was) this.end(viewer, null);
    const attempt = ++viewer.attempt;
    const id = randomUUID();
    this.say(viewer, "opening");
    const opened = await this.road({
      mode: "picture",
      stream: id,
      conversationId: page.conversationId,
      pageId: page.pageId,
      pageLife: page.pageLife,
      width: Math.min(8192, Math.max(1, Math.round(viewer.want.width))),
      height: Math.min(8192, Math.max(1, Math.round(viewer.want.height))),
    });
    // Asked for something else since (closed, another page, another attempt): this one is let go.
    const now = viewer.row ? this.source.page(viewer.row) : null;
    if (attempt !== viewer.attempt || !viewer.want || !now || now.pageId !== page.pageId || now.pageLife !== page.pageLife || !this.viewers.has(viewer.surface)) {
      if (opened.ok) opened.socket.destroy();
      return;
    }
    if (!opened.ok) {
      this.say(viewer, "refused", opened.code);
      if (RETRIED.has(opened.code)) this.retry(viewer, opened.code === "busy" ? RETRY_BUSY : 0);
      else {
        viewer.refused = pageKey(now);
        if (REREAD.has(opened.code)) this.source.refresh?.();
      }
      return;
    }
    const stream: Stream = { id, socket: opened.socket, reader: new StreamDecoder(), page: now, seq: 0, atPage: [], relayed: 0, ended: false };
    // A new stream knows no field yet: a replacement waits for that Computer's word again.
    viewer.field = null;
    viewer.lastField = null;
    viewer.composing = "off";
    viewer.edits = [];
    viewer.stream = stream;
    viewer.dragging = false;
    this.say(viewer, "open");
    const take = (chunk: Buffer) => {
      if (viewer.stream !== stream || stream.ended) return;
      let messages: StreamMessage[];
      try {
        messages = stream.reader.push(chunk);
      } catch {
        return void opened.socket.destroy();
      }
      for (const message of messages) this.received(viewer, stream, message);
    };
    opened.socket.on("data", take);
    opened.socket.on("error", () => {});
    // Ended from that side: the road is down (as a socket that does not stay half open).
    opened.socket.on("end", () => opened.socket.destroy());
    opened.socket.on("close", () => {
      if (viewer.stream !== stream) return;
      viewer.stream = null;
      this.cancelMove(viewer);
      if (stream.ended) return;
      // The picture's road down, not ended by that Computer: said, the input suspended, tried again.
      stream.ended = true;
      this.say(viewer, "interrupted");
      this.retry(viewer);
    });
    if (opened.head.length) take(opened.head);
  }

  private received(viewer: Viewer, stream: Stream, message: StreamMessage) {
    if (message.kind === "frame") {
      if (message.header.stream !== stream.id || message.header.pageId !== stream.page.pageId) return;
      // Every frame goes to the page, in order; a few may be there at once (bounded: a window is at most 6).
      stream.atPage.push(message.header.frameId);
      viewer.received++;
      viewer.receipts.push({ at: this.now(), bytes: message.jpeg.length });
      if (viewer.receipts.length > KEPT) viewer.receipts.shift();
      if (stream.atPage.length > AT_PAGE_MAX) stream.atPage.shift();
      // A stream that delivers: a later drop is tried again from the first wait.
      viewer.delay = RETRY_FIRST;
      return viewer.send({ t: "frame", header: message.header, jpeg: new Uint8Array(message.jpeg) });
    }
    const m = message.message as BrowserStreamOut;
    if (m.t === "end") {
      stream.ended = true;
      viewer.stream = null;
      this.cancelMove(viewer);
      stream.socket.end();
      this.say(viewer, "closed", typeof m.reason === "string" ? m.reason : "closed");
      // Too much input was waiting there: opened again by the retry rule, never at once.
      if (m.reason === "overrun") this.retry(viewer, RETRY_FIRST);
    } else if (m.t === "dropped") {
      const refused = typeof m.refused === "string" ? m.refused : "stale";
      // A composition over a range refused there: refused with the rest of it up to its commit or cancel; said once.
      if (refused === "field") {
        if (viewer.composing === "refused") return;
        if (viewer.composing === "on") viewer.composing = "refused";
      }
      viewer.send({ t: "dropped", refused });
    } else if (m.t === "field") this.fieldCame(viewer, stream, m);
    else if (m.t === "caret") this.caretCame(viewer, stream, m);
    // The page asked for a file there: no dialog opens on that Computer; said in place (the holder's streams only get it).
    else if (m.t === "chooser") viewer.send({ t: "chooser", multiple: m.multiple === true });
    // The mini's own trail of this page's copies (its additive message): its numbers only, kept for the scenes' reader.
    else if (m.t === "copyTrail") {
      // installed, heard, read, matched, offered (browser-remote.ts): counts only, nothing else taken.
      const numbers: Record<string, number> = {};
      for (const key of ["installed", "heard", "read", "matched", "offered"] as const) {
        const value = (m as Record<string, unknown>)[key];
        if (typeof value === "number" && Number.isFinite(value)) numbers[key] = value;
      }
      viewer.miniCopy = numbers;
    }
  }

  private retry(viewer: Viewer, atLeast = 0) {
    if (!viewer.want || viewer.retry) return;
    viewer.retry = setTimeout(() => {
      viewer.retry = undefined;
      void this.connect(viewer);
    }, Math.max(viewer.delay, atLeast));
    viewer.delay = Math.min(viewer.delay * 2, RETRY_LAST);
  }

  /** The stream ended from here: `reason` said to the page, or nothing (the page asked it). */
  private end(viewer: Viewer, reason: string | null) {
    clearTimeout(viewer.retry);
    viewer.retry = undefined;
    viewer.attempt++;
    this.cancelMove(viewer);
    const stream = viewer.stream;
    viewer.stream = null;
    viewer.dragging = false;
    if (stream && !stream.ended) {
      stream.ended = true;
      stream.socket.end();
      setTimeout(() => stream.socket.destroy(), 1000).unref?.();
    }
    if (reason) this.say(viewer, "closed", reason);
    else viewer.road = null;
  }

  private write(stream: Stream, message: BrowserStreamIn) {
    if (!stream.ended) stream.socket.write(encodeIn(message));
  }

  private sendInput(viewer: Viewer, stream: Stream, input: BrowserInput, target: Record<string, unknown>, received: number) {
    stream.seq += 1;
    this.write(stream, { t: "input", seq: stream.seq, target: target as BrowserTarget, input });
    viewer.sends.push(this.now() - received);
    if (viewer.sends.length > KEPT) viewer.sends.shift();
  }

  /** A move: merged with the one waiting when its target, buttons and modifiers are the same; sent at most 60 a second. */
  private move(viewer: Viewer, input: BrowserInput & { kind: "mouse" }, target: Record<string, unknown>, received: number) {
    const key = JSON.stringify([target, input.button, input.modifiers]);
    if (viewer.pending && viewer.pending.key !== key) this.flush(viewer);
    viewer.pending = { key, input, target, at: received };
    const due = viewer.lastMove + MOVE_MS - this.now();
    if (due <= 0) return this.flush(viewer);
    viewer.moveTimer ??= setTimeout(() => {
      viewer.moveTimer = undefined;
      this.flush(viewer);
    }, due);
  }

  /** The move waiting, sent now (before any other event). */
  private flush(viewer: Viewer) {
    clearTimeout(viewer.moveTimer);
    viewer.moveTimer = undefined;
    const pending = viewer.pending;
    viewer.pending = undefined;
    const stream = viewer.stream;
    if (!pending || !stream || stream.ended) return;
    viewer.lastMove = this.now();
    this.sendInput(viewer, stream, pending.input, pending.target, pending.at);
  }

  private cancelMove(viewer: Viewer) {
    clearTimeout(viewer.moveTimer);
    viewer.moveTimer = undefined;
    viewer.pending = undefined;
  }
}
