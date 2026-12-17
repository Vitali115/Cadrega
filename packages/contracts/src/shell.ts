import { z } from "zod";
import { CHAT_ID, COMPUTER_ID } from "./projects";
import { BOT_COLORS, BOT_SHAPES } from "./bots";
import { delegationRowSchema } from "./delegation";
import { chatComputerSchema, chatReferenceSchema } from "./chat-references";
import { browserTargetSchema } from "./browser-remote";
import { BROWSER_REFUSALS, browserSeenHolderSchema } from "./browser-door";
import { workspaceTabSchema } from "./workspace-state";
import { styleDocSchema } from "./styles";
import { windowAppearanceSchema } from "./look";
import surfacePolicyJson from "./surface-policy.json";

/**
 * Where a page stands for the shell (docs/shell.md, «Pages at rest»): its ONE level, owned by the
 * shell's `Surfaces`, which computes it once a frame after placing (`surface.sight`).
 * - `shown`: placed in the window this frame (or crossing in: a switch, the Panoramica's glide).
 * - `near`: not placed, but wanted at a moment's notice (read ahead, the chat being left, a page
 *   that answers at once: the composer, the overlay, the notch; the Bots' faces, which draw unseen),
 *   or out of sight for less than `restAfter`. Its window stays shown, hostable at once; the page is
 *   told (`sight: "near"` in its context) and stops what only serves the eye.
 * - `away`: neither, for `restAfter`: hidden and throttled, Chromium draws nothing and gives back
 *   its GPU memory; its scripts go on (timers at 1 Hz).
 */
export const SURFACE_SIGHTS = ["shown", "near", "away"] as const;
export type SurfaceSight = (typeof SURFACE_SIGHTS)[number];

const surfaceDelaySchema = z.object({ ms: z.number().int().positive(), why: z.string().min(1) });
/**
 * The life of the pages nobody sees, in ONE place (surface-policy.json, read by the shell with
 * `include_str!` too): each delay with its reason, how many browser pages are kept live, and the tool
 * kinds whose tab page may be closed (each proved to come back exactly as it was left).
 */
export const surfacePolicySchema = z.object({
  delays: z.object({
    restAfter: surfaceDelaySchema,
    pinAway: surfaceDelaySchema,
    diffAway: surfaceDelaySchema,
    settingsAway: surfaceDelaySchema,
    tabAway: surfaceDelaySchema,
    browserAway: surfaceDelaySchema,
    agentTouch: surfaceDelaySchema,
  }),
  /** The longest the helper lets a close go unanswered (shell-host.ts `closeBound`); never capped by a check. */
  closeAnswer: surfaceDelaySchema,
  /** The browser's discard on or off, read by the helper (browser-discard.ts `discardTimes`). */
  browserDiscard: z.object({ on: z.boolean(), why: z.string().min(1) }),
  browserKept: z.object({ count: z.number().int().nonnegative(), why: z.string().min(1) }),
  closableTabKinds: z.object({ kinds: z.array(workspaceTabSchema.shape.type), why: z.string().min(1) }),
});
export type SurfacePolicy = z.infer<typeof surfacePolicySchema>;
export const SURFACE_POLICY: SurfacePolicy = surfacePolicySchema.parse(surfacePolicyJson);
/** The tool kinds whose tab page the shell may close once its chat is long left (`tabAway`). */
export const CLOSABLE_TAB_KINDS: readonly SurfacePolicy["closableTabKinds"]["kinds"][number][] = SURFACE_POLICY.closableTabKinds.kinds;
/**
 * A delay of the policy in milliseconds; at most `cap` when one is given: a shielded check's
 * `CADREGA_CHECK_SURFACE_DELAYS`, which only the check launcher sets (each side reads it itself, and
 * only in a shielded check).
 */
export function surfaceDelay(name: keyof SurfacePolicy["delays"], cap?: number): number {
  const ms = SURFACE_POLICY.delays[name].ms;
  return cap !== undefined && Number.isFinite(cap) && cap > 0 ? Math.min(ms, Math.round(cap)) : ms;
}

/**
 * Delivery 3 (the shell's contract T3, t3-guscio-disegno.md §3): where an input or a command for
 * the viewer of another Computer's tab was aimed, captured at its origin by the shell: this window's
 * `exposure` of the panel, and that Computer's page, its life, document, geometry and control
 * generation (browser-remote.ts `browserTargetSchema`). The helper adds the window's authenticated
 * session and a sequence; the other Computer checks page, generation, switch and holder at use.
 */
export const browserTargetEnvelopeSchema = browserTargetSchema.extend({ exposure: z.number().int().positive() });
export type BrowserTargetEnvelope = z.infer<typeof browserTargetEnvelopeSchema>;

/**
 * The native shell (docs/shell.md) and Electron in helper mode speak JSON lines over a
 * Unix socket whose path the shell passes in `CADREGA_SHELL_SOCKET`. The shell owns the
 * window and starts the core; the helper reaches the core's bridges over the core's
 * desktop link, and holds the web content the shell shows (surfaces), each in a window
 * nobody sees, by its CAContext id.
 *
 * Surface ids are the shell's: `chat:<conversationId>`, `tab:<tabId>`, `bot:<conversationId>`,
 * `settings`, `overlay`, each with its generation (`chat:<conversationId>#<n>`): every opening is a
 * new id, so a message late for a closed surface names nothing. The helper treats them
 * as opaque. Sizes and points of the app's pages are in their own CSS pixels; a browser
 * tab's in its view's points (its zoom is the page's own). Frames are in screen points.
 */

/** Electron's `sendInputEvent`, as the shell builds it. */
const inputEventSchema = z.object({ type: z.string() }).passthrough();

/** What a renderer surface mounts, as the query of its page: `/?surface=chat&conversation=…`. */
export const surfaceQuerySchema = z.discriminatedUnion("surface", [
  z.object({ surface: z.literal("chat"), conversation: z.string() }),
  z.object({ surface: z.literal("tab"), tab: z.string(), conversation: z.string() }),
  /** A Bot's panel (BotPanel), beside its chat in place of the tabs. */
  z.object({ surface: z.literal("bot"), conversation: z.string() }),
  z.object({ surface: z.literal("settings"), section: z.string().optional() }),
  z.object({ surface: z.literal("overlay") }),
  /**
   * The chat's interactive footer (the composer and what sits with it), apart from its
   * timeline: one page for the window, serving the chat in front, and keeping each chat's
   * editing for when it comes back (docs/shell.md, "The timeline: the composer apart").
   */
  z.object({ surface: z.literal("composer") }),
  /**
   * The card under a hovered tab (TabPreview): one page for the window, drawing the card the
   * shell says (`preview` in the context); where it is, when, how it moves and the glass
   * under it are the shell's.
   */
  z.object({ surface: z.literal("preview") }),
  /**
   * The activity summary in a popover (WorkspacePanel's ActivityButton), while a tab other than
   * the chat is in front of a full view: one page for the window, drawing the card of the chat
   * the shell says (`summary` in the context); where it shows, and when it closes, are the shell's.
   */
  z.object({
    surface: z.literal("activity"),
    /**
     * Contract T1: the popover of a chat of another Computer, on that Computer's helper
     * (`activity@<pin>/<owner>`): its chat, which the helper checks before opening. This Mac's own
     * popover (one page for the window) names none.
     */
    conversation: z.string().min(1).optional(),
  }),
  /**
   * The notch (docs/notch.md): the window's island of notices at the top centre, one page for
   * the window. It reads what needs the person's eye from the core itself; the shell says the
   * chat in front and whether the window is out of sight (`notch` in the context), places the
   * page, gives it the pointer over its shape alone, and never the keyboard.
   */
  z.object({ surface: z.literal("notch") }),
  /**
   * Floating draggable Voice Call pill surface (`/?surface=call`, Voce & Chiamate 3.5): top-level
   * transparent window-spanning layer, click-through everywhere except `call.takes` rects, kept
   * alive across chat switches while a call is active or ringing.
   */
  z.object({ surface: z.literal("call") }),
  /**
   * A web island of the native timeline (docs/shell.md, "The timeline: web islands"): one
   * row's part the list does not draw, placed in its flow by the shell (`island` in the
   * context). `visual`: a page an agent showed (show_widget, canvas_show), the record's.
   * `diff`: the diff card's hover preview, one page for the window, as large as the chat's
   * column, drawing the preview over the card the shell says (`diffPreview`), shown where it is.
   * `edit`: a person's message edited in place, the Composer where the bubble was.
   */
  z.object({ surface: z.literal("island"), kind: z.enum(["visual", "diff", "edit"]), conversation: z.string(), item: z.string() }),
  /**
   * The Bots' faces the shell draws natively, while they move: one page for the window, running
   * the avatar renderer's engine for the faces the shell says are on screen (`faces` in the context) and
   * sending each frame as it changes (`face.frame`). A face at rest is the shell's still.
   */
  z.object({ surface: z.literal("faces") }),
  /**
   * The Widget panel viewer's live page (timeline/islands.rs `VIEWER_SURFACE`): one of the
   * window's live widget pages, as an island is, opened and closed by the same messages, but a
   * frame in the overlay's page (`overlay`, its id as the wire names it) rather than a window of
   * its own. The helper gives that page its place (`viewer` in its context) once the limit
   * leaves room, and holds it until the page says its frame is removed (`surface.closed`).
   * `overlay` identifies the physical host. `layer` is its overlay layer, or zero when
   * lent to the gallery detail in a local chat or tab.
   */
  z.object({ surface: z.literal("viewer"), overlay: z.string(), layer: z.number().int().nonnegative() }),
  // Delivery 4 (Bot pages, T4 §3): «Nuovo Bot» form on a paired Computer's helper.
  /**
   * Delivery 4 (T4 §3, «Vive su»): the «Nuovo Bot» modal form in a paired Computer's helper
   * (`bot-create@<pin>/<visit>#<vita>`). `visit` is the positive safe-integer visit number as its
   * canonical decimal string, matching URL query strings (`apps/desktop/shell-host.ts`,
   * `apps/renderer/src/surfaces/protocol.ts`) and `botHomes.visit`.
   */
  z.object({
    surface: z.literal("bot-create"),
    visit: z
      .string()
      .regex(/^[1-9][0-9]{0,15}$/)
      .refine((v) => Number.isSafeInteger(Number(v)), { message: "visit must be a safe positive integer" }),
  }),
]);
export type SurfaceQuery = z.infer<typeof surfaceQuerySchema>;

/**
 * The card the preview surface draws (`surface.context`'s `preview`): the tab it is for, or the
 * full view's chat; a browser tab's page; the tab's still, as the shell pictured it, a data URL.
 * The card is drawn `margin` in from the page's corner, so its shadow shows round it.
 */
export const previewContextSchema = z.object({
  key: z.string(),
  owner: z.string(),
  tab: z.string().optional(),
  chat: z.object({ conversation: z.string(), title: z.string(), subtitle: z.string() }).optional(),
  page: z.object({ id: z.string(), title: z.string(), url: z.string() }).optional(),
  still: z.string().nullable().optional(),
  margin: z.number().nonnegative(),
});
export type PreviewContext = z.infer<typeof previewContextSchema>;

/**
 * The faces on screen, as the shell draws them (`surface.context`'s `faces`): where each shows
 * (`key`: the rail, a sidebar row, a tile, a card), whose, at what size in CSS pixels, whether
 * the pointer over its row or tile turns it (`follows`); and the pointer now, relative to the
 * face's box, over the one it turns.
 */
export const facesContextSchema = z.object({
  faces: z.array(z.object({ key: z.string(), conversation: z.string(), size: z.number().positive(), follows: z.boolean() })).max(64),
  pointer: z.object({ key: z.string(), x: z.number(), y: z.number() }).nullable(),
});
export type FacesContext = z.infer<typeof facesContextSchema>;

/**
 * What the composer surface lays out, as the shell says it (`surface.context`'s `composer`).
 * The page is as wide as the workspace and twice as tall: two slots of the workspace's
 * height, one above the other, so the chat leaving and the chat coming each have a column of
 * their own while a switch crosses between them. A chat keeps its slot while it is on screen.
 */
export const composerContextSchema = z.object({
  /** Numbers every change of what follows: what the page reports names the one it was laid out for. */
  generation: z.number().int().nonnegative(),
  /** The chat whose footer has the keyboard: the chat in front ("new" for the new chat's page). */
  front: z.string(),
  /**
   * The chats on screen, each with its column's size in CSS pixels, all of it the chat's: the
   * chat in front, and while a switch waits or crosses, the other one. Their footers are kept laid out; any other chat's is kept, out of sight.
   * `floating`: the chat floats over a tab of the full view, with no activity panel (as a
   * chat's page floating has none); `card`: its column is the floating chat's card itself, on
   * its ground, the composer the card's (FloatingChat's). In the Panoramica a chat that floats
   * is a window, floating but not on its card.
   */
  chats: z
    .array(
      z.object({
        conversation: z.string(),
        width: z.number().positive(),
        height: z.number().positive(),
        floating: z.boolean().optional(),
        card: z.boolean().optional(),
        /**
         * Contract T1 (another Computer's composer page): whether this chat's Riepilogo is pinned
         * in THIS window, from this Mac's record per (Computer, chat), never that Computer's layout.
         * Absent: not pinned.
         */
        summaryPinned: z.boolean().optional(),
        /** Contract T1: the chat shown beside its mother (a second band of the same page). */
        side: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(2),
  /**
   * Contract T1: the band the keyboard goes to (its chat's id), or null for none; absent (an
   * older shell) means the existing rule: the chat in front.
   */
  keyboard: z.string().nullable().optional(),
  /**
   * Contract T1: numbers the bands as a whole: a new one when the band with the keyboard, the
   * pair shown, their disappearing or reappearing, or the document's new life changes. A typed
   * message names it; one for an older generation is dropped.
   */
  bandGeneration: z.number().int().positive().optional(),
  /** The window's zoom (the chrome's and the app's pages'). */
  zoom: z.number().positive(),
  /** The chat in front's composer is not meant to show (a floating card the person minimised): the page takes no text and lets no Return through for it. */
  hidden: z.boolean().optional(),
});
export type ComposerContext = z.infer<typeof composerContextSchema>;

/**
 * Where a chat's footer is in the composer surface, for one generation: the column's box in
 * the page (x, y, width, height, CSS pixels), the footer's height at the box's bottom (the
 * whole box for the new chat's page), how far above that its painting reaches (shadows), the
 * band at the box's top it draws (the error banner), what else of it lies over the timeline
 * and takes the pointer there (the activity panel's card, in the page's pixels), how far the
 * column's content is moved sideways beside that panel (`--activity-shift`: the timeline moves
 * with it), whether something is drawn over the column (a tooltip, a menu: the whole box shows)
 * and whether a menu or a dialog is open (the whole box takes the pointer, so a press beside it
 * closes it, as in the web build).
 */
export const composerBandSchema = z.object({
  conversation: z.string(),
  box: z.tuple([z.number(), z.number(), z.number().nonnegative(), z.number().nonnegative()]),
  footer: z.number().nonnegative(),
  bleed: z.number().nonnegative(),
  top: z.number().nonnegative(),
  over: z.array(z.tuple([z.number(), z.number(), z.number().nonnegative(), z.number().nonnegative()])).max(8),
  shift: z.number(),
  /** How much narrower the column is, to fit beside the docked activity panel. */
  narrow: z.number().nonnegative().optional(),
  afloat: z.boolean(),
  open: z.boolean(),
  /** On the floating card, how much of the footer from its bottom is the card: what is above
   * it (a new chat's project bar) stands over the card's edge. */
  card: z.number().nonnegative().optional(),
});
export type ComposerBand = z.infer<typeof composerBandSchema>;

const size = { width: z.number().positive(), height: z.number().positive() };
const rect = z.tuple([z.number(), z.number(), z.number(), z.number()]);
/** A range of a field's text in UTF-16 code units, as macOS's text input counts: [start, end). */
const textRange = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]);

/**
 * What a drag carries, as the DevTools protocol's `Input.DragData`: items by MIME type
 * (`text/plain`, `text/uri-list` with its `title`, `text/html` with its `baseURL`, and any
 * other type a page set, such as `application/x-cadrega-chat`), the paths of files, and
 * the operations its source allows (copy 1, link 2, move 16, as AppKit's and Chromium's).
 */
export const dragDataSchema = z.object({
  items: z.array(
    z.object({ mimeType: z.string(), data: z.string(), title: z.string().optional(), baseURL: z.string().optional() }),
  ),
  files: z.array(z.string()).optional(),
  dragOperationsMask: z.number().int(),
});
export type DragData = z.infer<typeof dragDataSchema>;

/**
 * The field being written in, in a surface's page (docs/shell.md, "Text input"): its text
 * around the selection, from `offset`, and the selection, in UTF-16 code units from the
 * field's start; `element` changes when another field takes the focus. For an input or a
 * textarea the offsets are its value's; for an editable element, its text as the helper
 * reads it (a line break for a <br> and between blocks).
 */
export const surfaceFieldSchema = z.object({
  element: z.number().int(),
  text: z.string(),
  offset: z.number().int().nonnegative(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  backward: z.boolean(),
  /** The caret (the selection's focus), in the surface's units, as `surface.caret`. */
  caret: rect.nullable(),
  /** Delivery 3: a password field of another Computer's page: named, its text never crosses (`text` ""). */
  secret: z.literal(true).optional(),
});
export type SurfaceField = z.infer<typeof surfaceFieldSchema>;
/** A rectangle in the shell's window, in points from its top left. */
const shellRectSchema = z.object({ x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() });
/** A chat started under the one in front, as the deck labels its pages' cards. */
export const pipChatSchema = z.object({
  id: z.string().max(64),
  title: z.string().max(200),
  provider: z.string().max(40),
  depth: z.number().int().nonnegative().max(64),
});
export type PipChat = z.infer<typeof pipChatSchema>;
/** Where the deck of the agents' pages lives: over the app's window, or under the pill. */
export const pipDockSchema = z.enum(["app", "pill"]);
/** The deck's size, its cards' longest side in points (Codex: 100 to 400). */
export const pipSizeSchema = z.number().min(100).max(400);
const pipFrameSchema = z.object({ width: z.number().nonnegative(), height: z.number().nonnegative() });
/**
 * A card of the deck as the native shell hears it (apps/desktop/browser-host.ts `PipCard`), less
 * its picture: `rev` names the picture, new each time a capture makes one (`picture`), the same
 * when only the marks change (`recard`, `nudge`). The picture travels apart (`pip.card`'s `image`).
 */
export const pipCardMetaSchema = z.object({
  id: z.string().max(64),
  conversationId: z.string().max(64),
  title: z.string().max(2048),
  url: z.string().max(8192),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
  at: z.number(),
  active: z.number(),
  rev: z.number().int().nonnegative(),
  held: z.object({ until: z.number(), field: z.boolean().optional() }).optional(),
  takenOver: z.boolean().optional(),
  frame: pipFrameSchema.optional(),
  pinned: z.boolean().optional(),
  video: z.boolean().optional(),
  notice: z.string().max(400).optional(),
});
export type PipCardMeta = z.infer<typeof pipCardMetaSchema>;
/** The agent's pointer on a page (apps/desktop/browser-host.ts `CursorEvent`), as it is. */
export const pipCursorSchema = z.object({
  tabId: z.string().max(64),
  kind: z.enum(["move", "appear", "hide"]),
  x: z.number(),
  y: z.number(),
  animate: z.boolean(),
  flight: z.boolean().optional(),
  frame: pipFrameSchema,
  at: z.number().optional(),
});
/** A card's JPEG, base64 without its data URL's prefix: 800 points on its longest side, tens of KB. */
const PIP_IMAGE_MAX = 8 * 1024 * 1024;

/**
 * The core the shell starts (docs/shell.md, "Resilience") says it is up with one line on
 * its stdout: this prefix, then `coreReadySchema` as JSON. `link` is the Unix socket its
 * desktop bridges listen on, and the token a helper connects with.
 */
export const CORE_READY_PREFIX = "cadrega-core-ready ";
const coreLinkSchema = z.object({ path: z.string().min(1), token: z.string().min(1) });
export const coreReadySchema = z.object({ url: z.string(), token: z.string().min(1), link: coreLinkSchema });
export type CoreReady = z.infer<typeof coreReadySchema>;

/** A style's material as the style says it (styles.ts `styleMaterialSchema`, loosely: only colours and numbers are read). */
const themeMaterialSchema = z.object({
  fill: z.object({ top: z.string().max(16), middle: z.string().max(16).optional(), bottom: z.string().max(16).optional() }),
  edge: z.object({ top: z.string().max(16), bottom: z.string().max(16).optional() }).optional(),
  light: z.number(),
  shade: z.number(),
  drop: z.number(),
});
/** The app's light or dark and the style's page, well and raised in that mode (net-error.ts `AppTheme`). */
export const appThemeSchema = z.object({ dark: z.boolean(), page: themeMaterialSchema, well: themeMaterialSchema, raised: themeMaterialSchema });

/**
 * Every message for a surface also carries `epoch`, the state the shell last gave that surface
 * (rising with each of its contexts; apps/shell/src/helper.rs `wire`), read by the helper before
 * this schema and required there: a surface's message without it is refused; input and focus
 * made for another state are not delivered, an older context is not applied after a newer one
 * (docs/shell.md, «Surfaces that must show»).
 */
const saveFileSchema = z.object({cwd:z.string(), path:z.string()});
export type SaveFile = z.infer<typeof saveFileSchema>;
const scopedDigestSchema = z.object({file:saveFileSchema,value:z.string()});

export const shellToHelperSchema = z.discriminatedUnion("type", [
  /**
   * Where the core is: the shell started it, and says so first to every helper it starts.
   * The helper connects to the core's desktop link with `link.token`; the core greets it
   * with its url and token, and then the helper says `ready`.
   */
  z.object({ type: z.literal("core.ready"), url: z.string(), token: z.string().min(1), link: coreLinkSchema }),
  /**
   * The shell's window: its frame in screen points (top left origin, as Electron's
   * screen) and its backing scale, at start and whenever it moves, resizes or changes
   * screen. Every surface's window stays inside it, so pages draw at that display's
   * scale and on its refresh. `active`: it is the key window of the app in front, which
   * the helper's own windows over it (the deck) wait for: away from it, they hide.
   * `moving`: a live resize or a full-screen change is in course (AppKit's will/did
   * notifications), through which the deck stays aside even while the frame holds still.
   */
  z.object({
    type: z.literal("shell.window"),
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
    scale: z.number().positive(),
    active: z.boolean().default(true),
    moving: z.boolean().default(false),
  }),
  /**
   * Whether the person can see the shell's window: not covered, on this Space, not
   * minimised, the app not hidden. Out of sight, the pages stop as the web build's do.
   */
  z.object({ type: z.literal("shell.sight"), shown: z.boolean() }),
  /**
   * A Cadrega Collaudo started in the background (docs/collaudo.md): the person has taken it over,
   * and the helper leaves the background mode it was started in (apps/desktop/background.ts). Once.
   */
  z.object({ type: z.literal("app.foreground") }),
  /** A renderer surface: the app's page with `query`, at this size. */
  z.object({ type: z.literal("surface.open"), id: z.string(), query: surfaceQuerySchema, ...size }),
  /** A browser tab's page, from the browser host, shown as a surface of its own. */
  z.object({ type: z.literal("surface.browser"), id: z.string(), tabId: z.string(), conversationId: z.string(), url: z.string().optional(), ...size }),
  /** `revision` rises with each size or repaint asked: the page's `surface.drawn` names it back. */
  z.object({ type: z.literal("surface.size"), id: z.string(), ...size, revision: z.number().int().nonnegative().optional() }),
  /**
   * A page that should show has shown no frame of the size the shell placed it at for a while
   * (apps/shell/src/surface_watch.rs): its size again, its window shown (and thawed) if it
   * should be, its layers said again, a frame asked for. Handled at once, not behind the page's
   * other messages.
   */
  z.object({ type: z.literal("surface.repaint"), id: z.string(), ...size, revision: z.number().int().nonnegative().optional() }),
  /**
   * Where the person sees the surface, in screen points, once it has come to rest (not
   * on every frame of a move). Its window goes there: Chromium's own popups (a select's
   * menu, autofill, the colour and date pickers) open relative to it.
   */
  z.object({ type: z.literal("surface.frame"), id: z.string(), x: z.number(), y: z.number(), ...size }),
  // `replaceHome`: the page is a Browser or Launcher home the shell replaces by a site under the same
  // tab (its `ensure_tab`); the helper closes it at once only if the page says it is such a home and
  // holds nothing, else the close is an ordinary one (shell-host.ts `replaceHome`).
  z.object({ type: z.literal("surface.close"), id: z.string(), replaceHome: z.boolean().optional() }),
  /** Pointer and keys that are not text. */
  z.object({ type: z.literal("surface.input"), id: z.string(), event: inputEventSchema, browserTarget: browserTargetEnvelopeSchema.optional() }),
  /** Two fingers, with AppKit's phases (began 1, changed 2, ended 4) and momentum (begin 1, continue 2, end 3). */
  z.object({
    type: z.literal("surface.scroll"),
    id: z.string(),
    phase: z.number().int(),
    momentum: z.number().int(),
    dx: z.number(),
    dy: z.number(),
    x: z.number(),
    y: z.number(),
    /** Delivery 3: the modifiers held during the gesture (absent: none), for the viewer of another Computer's tab. */
    modifiers: z.array(z.enum(["shift", "control", "alt", "meta"])).max(4).optional(),
    /** Delivery 3: for the viewer of another Computer's tab, where it was aimed (`browserTargetEnvelopeSchema`). */
    browserTarget: browserTargetEnvelopeSchema.optional(),
  }),
  /**
   * A pinch on the trackpad over an app page (apps/shell/src/pinch.rs), with AppKit's phases as a
   * scroll's (began 1, changed 2, ended 4, cancelled 8) and its magnification: made again as AppKit's
   * magnify and given to the page's view, which Chromium turns into the page's `wheel` with `ctrlKey`.
   * Never a browser tab's. The point in the page's CSS pixels.
   */
  z.object({
    type: z.literal("surface.pinch"),
    id: z.string(),
    phase: z.number().int(),
    magnification: z.number(),
    x: z.number(),
    y: z.number(),
  }),
  /**
   * A key chord with ⌘, through the DevTools protocol: the page has it first, and when it
   * does not prevent it Chromium runs `commands` (`copy`, `paste`, `undo`…), as Chrome
   * runs the Edit menu's. `modifiers` as the protocol's: Alt 1, Ctrl 2, Meta 4, Shift 8.
   */
  z.object({
    type: z.literal("surface.key"),
    id: z.string(),
    key: z.string(),
    code: z.string(),
    keyCode: z.number().int(),
    modifiers: z.number().int(),
    commands: z.array(z.string()),
    browserTarget: browserTargetEnvelopeSchema.optional(),
  }),
  /**
   * The surface believes its window is the key one, or stops believing it. While it does,
   * the helper says `surface.field` whenever the field being written in changes.
   */
  z.object({ type: z.literal("surface.focus"), id: z.string(), focused: z.boolean() }),
  /**
   * Text an input method holds before committing it, with its selection. Empty text ends
   * the composition and leaves nothing. `replace`, a range of the field's text, is taken
   * by the composition (reconversion, dictation's corrections); without it the
   * composition takes the selection, or the composition before it. `seq` numbers the
   * shell's edits, which `surface.field` acknowledges.
   */
  z.object({
    type: z.literal("surface.compose"),
    id: z.string(),
    text: z.string(),
    start: z.number().int(),
    end: z.number().int(),
    replace: textRange.optional(),
    /** With `replace`: the field it is in (the page's name for it) and the text it held, as the shell knew them. */
    field: z.number().int().optional(),
    was: z.string().optional(),
    seq: z.number().int().optional(),
    browserTarget: browserTargetEnvelopeSchema.optional(),
  }),
  /**
   * Committed text, in place of the composition, `replace`, or the selection. A range to replace
   * is replaced in one step in the page, only if its field and its text still are `field` and `was`.
   */
  z.object({
    type: z.literal("surface.commit"),
    id: z.string(),
    text: z.string(),
    replace: textRange.optional(),
    field: z.number().int().optional(),
    was: z.string().optional(),
    seq: z.number().int().optional(),
    browserTarget: browserTargetEnvelopeSchema.optional(),
  }),
  /**
   * Asks where the caret is, for the input method's candidates; answered by `surface.caret`.
   * With `composition` (its length, and where the caret is in it), also where each of its
   * code units is drawn.
   */
  z.object({
    type: z.literal("surface.caret"),
    id: z.string(),
    composition: z.object({ length: z.number().int().nonnegative(), caret: z.number().int().nonnegative() }).optional(),
  }),
  /**
   * A drag over the surface, in its own points as for input (docs/shell.md, "Drag and
   * drop"): `enter` with what it carries, `over` as it moves, `leave` when it goes on to
   * something else, `drop` when it is let go over the surface. `modifiers` as
   * `surface.key`'s. Answered by `surface.dropEffect`.
   */
  z.object({
    type: z.literal("surface.drag"),
    id: z.string(),
    phase: z.enum(["enter", "over", "leave", "drop"]),
    x: z.number(),
    y: z.number(),
    data: dragDataSchema.optional(),
    modifiers: z.number().int().optional(),
  }),
  /**
   * The drag the surface's page started (`surface.dragStart`) is over. `dropped`: on that
   * same page, whose drop ended it already; else the page hears it ended with nothing done.
   */
  z.object({ type: z.literal("surface.dragEnd"), id: z.string(), dropped: z.boolean() }),
  /**
   * The file a dragged image stands for, written to `path` once the person dropped it in
   * the Finder or another app that asked for the file; answered by `surface.saved`.
   */
  z.object({ type: z.literal("surface.save"), id: z.string(), url: z.string(), path: z.string() }),
  /**
   * The page's own picture, as Chromium draws it, written to `path` (PNG); answered by
   * `surface.captured`. A window's picture leaves out the remote layers it shows, so the
   * shell's checks put these in their place.
   */
  // `folder`: the identity (`<device>:<inode>`) of the held folder the picture goes in, checked again at publication.
  z.object({ type: z.literal("surface.capture"), id: z.string(), path: z.string(), folder: z.string() }),
  /** The agent's pointer hosted over a tab's page (`surface.overlay`): its own pixels, for a check's picture. */
  z.object({ type: z.literal("surface.capturePointer"), id: z.string(), path: z.string(), folder: z.string() }),
  /** The page's own edit commands and zoom. */
  z.object({ type: z.literal("surface.edit"), id: z.string(), action: z.enum(["copy", "cut", "paste", "selectAll", "undo", "redo"]), browserTarget: browserTargetEnvelopeSchema.optional() }),
  /**
   * Delivery 3 (T3 §1): this window watches the browser tabs of a chat of the Computer this helper
   * serves, even with its panel folded: `owner` the chat (null: no observation, unmounted), `watch`
   * a number this window gives each observation (a new one also on a return A→B→A). The helper
   * answers `browser.tabs` and `browser.state`, `owner` and `watch` always in them.
   */
  z.object({ type: z.literal("browser.observe"), owner: z.string().min(1).nullable(), watch: z.number().int().positive() }),
  /**
   * Delivery 3 (T3 §4, the native bar's commands; the name is this file's, the contract names only
   * the operations): «Prendi il controllo» (`take`), «Rilascia» (`release`), and with the hold the
   * address, back, forward, reload, and «Chiudi scheda sul mini» (`close`), for the row `id` of the
   * observed chat, aimed at `target` as the bar drew it. The helper sends them on to that Computer,
   * which grants `take` only for the generation seen and to one window, and refuses anything stale.
   */
  z.object({
    type: z.literal("browser.control"),
    owner: z.string().min(1),
    watch: z.number().int().positive(),
    id: z.string().min(1).max(200),
    op: z.enum(["take", "release", "navigate", "back", "forward", "reload", "close"]),
    target: browserTargetEnvelopeSchema,
    url: z.string().min(1).max(8192).optional(),
  }),
  z.object({ type: z.literal("surface.zoom"), id: z.string(), factor: z.number().positive() }),
  /** What a renderer surface is for, now: delivered to it as `shell.context`. */
  z.object({ type: z.literal("surface.context"), id: z.string(), context: z.record(z.string(), z.unknown()) }),
  /**
   * A page's level of sight (`SURFACE_SIGHTS`), the shell's one word on where it stands: sent when it
   * changes and again right after every `surface.ready` (an opening, a waking, a thaw, a new
   * document), so a page reopened, crashed or thawed never keeps an old level. The helper applies the
   * last one it got for that generation, idempotently, and never changes it by itself; the window's
   * own freeze (`shell.sight`) lies over every level and lifts back to it. From its opening until
   * told, a page's window is shown (as `near`); the page itself hears its level only from the first
   * `surface.sight` (a page with no word behaves as `shown`), so a shell that never sends one leaves
   * every page as it was.
   */
  z.object({ type: z.literal("surface.sight"), id: z.string(), sight: z.enum(SURFACE_SIGHTS) }),
  /**
   * The shell before `surface.sight`: a page out of sight for a while rests (hidden: no frames,
   * timers slowed) and wakes before it is shown again. The helper takes `rest: true` as `away`,
   * `rest: false` as `shown`.
   */
  z.object({ type: z.literal("surface.rest"), id: z.string(), rest: z.boolean() }),
  /** A browser tab's commands, as `cadregaDesktop.browser.action` takes them. */
  z.object({ type: z.literal("browser.action"), tabId: z.string(), action: z.record(z.string(), z.unknown()) }),
  /** The address field's text as the person types it (docs/browser.md, «Suggerimenti nel campo
   *  indirizzo»): the helper answers `surface.suggestions` with the same `seq`. `held`: ⌫ took the
   *  completion away, none until more is typed. */
  z.object({
    type: z.literal("browser.suggest"),
    id: z.string(),
    /** None on a new tab's home, which has no page yet: the history alone. */
    tabId: z.string().optional(),
    text: z.string().max(2048),
    held: z.boolean(),
    seq: z.number().int().min(0),
  }),
  /** × on a row, or ⇧⌦: a page, or a past search, forgotten from the history. */
  z.object({ type: z.literal("browser.forget"), tabId: z.string().optional(), url: z.string().max(8192).optional(), query: z.string().max(2048).optional() }),
  /** «Cancella cronologia di navigazione» from the row's ⋮. */
  z.object({ type: z.literal("browser.clearHistory"), tabId: z.string().optional() }),
  /** The window's light or dark and its style's materials in that mode: Cadrega's own page for a
   *  failed load is drawn in them. */
  z.object({ type: z.literal("browser.theme"), theme: appThemeSchema }),
  /**
   * The chat in front of the shell's window ("new" for the new chat's page): the helper
   * gives it as the scope of the browser's pages it syncs into the workspace, so only that
   * chat's panel opens for a page that comes.
   */
  z.object({ type: z.literal("shell.front"), conversationId: z.string() }),
  /**
   * The deck of the agents' pages over the chat in front (pip.ts), as the web build's
   * window tells it: the chat, its column in the window's points (null while it is not
   * shown at rest: covered, moving, in the Panoramica, under a window-wide layer), what
   * floats over it (the activity panel), and whether its pages already show in the panel.
   */
  z.object({
    type: z.literal("pip.context"),
    conversationId: z.string(),
    area: shellRectSchema.nullable(),
    obstacles: z.array(shellRectSchema).max(16),
    presented: z.boolean(),
    /** The browser page the panel shows in front, when `presented`: its card leaves the deck. */
    presentedPage: z.string().nullable().optional(),
    /**
     * The chats started under it at any depth (docs/orchestra.md), whose pages the deck shows
     * too: depth 0 for one it started itself. Detached chats are not among them.
     */
    chats: z.array(pipChatSchema).max(500).optional(),
  }),
  /**
   * The native deck (apps/shell/src/pip, `CADREGA_NATIVE_PIP`): on, the helper says the deck's
   * cards, pictures, pointer, dock and size on this socket too (`pip.state`, then `pip.card`…);
   * off, nothing of them. Said again at every `ready` (a new helper hears it), as `pip.context`.
   */
  z.object({ type: z.literal("pip.native"), on: z.boolean() }),
  /** What the native deck shows now (apps/desktop/pip-budget.ts): the shell is one more deck. */
  z.object({ type: z.literal("pip.showing"), front: z.string().max(64).nullable(), ids: z.array(z.string().max(64)).max(64) }),
  /** The native deck sent to the pill («Invia alla pillola»), or brought back over `show`'s chat. */
  z.object({ type: z.literal("pip.dock"), dock: pipDockSchema, show: z.union([z.string().uuid(), z.literal("")]).optional() }),
  /** The deck resized on the native deck: one size, kept by the helper, the pill's too. */
  z.object({ type: z.literal("pip.size"), size: pipSizeSchema }),
  /**
   * The shell's window as an accessibility element: AppKit's remote token for it (base64),
   * and the shell's pid. Every surface's page answers that window as its parent, its window
   * and its top level, and names the shell as the process that presents it, so a screen
   * reader walking up from a page, or told its focus moved, is in the shell's window. Sent
   * once the window exists, before any `surface.accessibility` is shown.
   */
  z.object({ type: z.literal("shell.accessibility"), pid: z.number().int().positive(), window: z.string().min(1) }),
  /** The applications the chat's "Apri con" offers (the desktop's `workspace.openers`). */
  z.object({ type: z.literal("openers") }),
  /** A chat's folder opened with one of them (`workspace.openWith`). */
  z.object({ type: z.literal("open.with"), id: z.string(), path: z.string() }),
  /**
   * The paired Computers the window's sidebar hides, by pin (apps/shell/src/computers_view.rs, its
   * own presentation, kept by the shell alone): said when that list changes, to each helper that
   * says `ready`, and after each `computer.show`. The helper keeps the last, and Settings › Computer
   * says each of ITS pairings that is in it with «Mostra» (apps/desktop/computers.ts).
   */
  z.object({ type: z.literal("computers.hidden"), hidden: z.array(z.string().regex(COMPUTER_ID)).max(256) }),
  /**
   * Whether this window lists paired Computers' chats (apps/shell/src/computers_view.rs
   * `WindowComputersTold`): the single-window switch on and a Computer paired. Said when it
   * changes and to each helper that says `ready`, never with the switch off (the helper then
   * holds false, as the main line). Settings › Moveset names its walk by it, and asks nothing
   * else for it (Astra's fourth reading).
   */
  z.object({ type: z.literal("window.computers"), paired: z.boolean() }),
  /**
   * Idle retirement (helper.rs `retire_if_idle`, CADREGA_HELPER_IDLE_MS): the helper said it is
   * quiescent and the shell holds nothing of it for the grace period. Answered with
   * `helper.quiescence` carrying the same `seq`, decided AFTER every line the shell sent before this
   * one: `quiescent: true` means the helper let go of the core's desktop link and is going (the
   * shell then closes its socket); `false` means it stays. Lines the shell has meanwhile wait in the
   * shell, for this helper if it stays or for the next one if it goes.
   */
  z.object({ type: z.literal("helper.retire.cancel"), seq: z.number().int().positive() }),
  z.object({ type: z.literal("helper.retire"), seq: z.number().int().positive() }),
  z.object({ type: z.literal("quit.commit"), attemptId: z.number().int().positive() }),
  z.object({ type:z.literal("quit.question"), attemptId:z.number().int().positive() }),
  z.object({ type: z.literal("quit"), attemptId: z.number().int().positive(), mode: z.enum(["ordinary", "flush-only", "force-seal"]), durationMs: z.number().int().min(0).max(15000), checkKey:z.string().optional(), checkPaths:z.array(saveFileSchema).optional(), decisionMs: z.number().int().min(0).max(15000).optional(), release: z.literal(true).optional() }),
  // ── Delivery 4 (pagine-lavoro): observation of an asking chat's delegations ─────────────────
  /**
   * Delivery 4 (T4 §4): this window watches the delegations of an asking chat on the Computer
   * this helper serves (or on this Mac's own helper when the asking chat is local): `owner` is
   * the asking chat (null: stop observing), `watch` numbers this observation (a new one on every
   * visit, A→B→A included). The helper subscribes to `delegation.changed` before its first
   * `delegation.list`, reads again on a revision jump, and reports `delegation.rows` with the
   * same `owner` and `watch`.
   */
  z.object({
    type: z.literal("delegation.observe"),
    owner: z.string().min(1).max(200).nullable(),
    watch: z.number().int().positive(),
  }),
]);
export type ShellToHelper = z.infer<typeof shellToHelperSchema>;

/**
 * Delivery 2, the place of another Computer's new chat (the shell's contract «Contratto con il
 * composer»): a folder of that Computer by its whole path (absolute, at most 4,096 UTF-16 units, as
 * that Computer returned it), or no project.
 */
export const launcherFolderSchema = z.union([
  z.object({ cwd: z.string().min(1).max(4096) }).strict(),
  z.object({ projectless: z.literal(true) }).strict(),
]);
export type LauncherFolder = z.infer<typeof launcherFolderSchema>;

/**
 * A Computer's readiness, as «Lavora in» says it before the person starts: reachable, connecting,
 * not reachable (`seen`: the last contact, ms since the epoch, when known), another version
 * (incompatible either way), access withdrawn, or not known yet.
 */
export const launcherStateSchema = z.enum(["reachable", "connecting", "unreachable", "version", "withdrawn", "unknown"]);
export type LauncherState = z.infer<typeof launcherStateSchema>;

/**
 * The launcher's «Lavora in» (the switch on): this Mac's name, the paired Computers by the names the
 * sidebar shows, and the one this page's new chat is on (`on`: none for this Mac's page). Each row
 * asks the shell `chat.new`. Null with the switch off: this Mac's page opens «Apri».
 *
 * Delivery 2, on the launcher in front only (every field optional: a shell before it tells none, and
 * the page keeps its launcher as before). The SHELL owns the new chat's place; the page shows it and
 * asks to change it (`chat.new`, `launcher.folder`, each with this `draft` and `visit`):
 * - `hereState`, and each Computer's `state`, `seen` and `selectable` (a row not selectable is
 *   shown, said, and asks nothing);
 * - `draft`: the draft this place is for ("new"); `visit`: the shell's number of this visit of the
 *   launcher, new at each arrival (A → B → A too), each change of folder and each replaced proposal;
 * - `folder`: the place the shell confirmed for `on`'s new chat (a folder, no project, or null: none
 *   yet, and Return stays held while it is); `reason`: why the shell refused the last request, in its
 *   words, with the choice it keeps;
 * - `projects`: the chosen Computer's visible projects in THAT Computer's order, pinned first;
 *   `folders`: whether that Computer serves the folder browser (`folders.roots`/`list`/`create`);
 * - `related`: per Computer, the checkouts of the chosen project's repository there (the shell's
 *   index, never the page's), `complete` false when that Computer's catalog could not say all.
 */
export const launcherContextSchema = z.object({
  here: z.string().max(200),
  computers: z
    .array(
      z.object({
        id: z.string().regex(COMPUTER_ID),
        name: z.string().max(200),
        state: launcherStateSchema.optional(),
        seen: z.number().nonnegative().nullable().optional(),
        selectable: z.boolean().optional(),
      }),
    )
    .max(64),
  on: z.string().regex(COMPUTER_ID).nullable(),
  hereState: launcherStateSchema.optional(),
  draft: z.string().min(1).max(200).optional(),
  visit: z.number().int().nonnegative().optional(),
  folder: launcherFolderSchema.nullable().optional(),
  reason: z.string().max(400).nullable().optional(),
  projects: z
    .array(z.object({ cwd: z.string().min(1).max(4096), pinned: z.boolean(), branch: z.string().max(400).nullable() }))
    .max(2000)
    .optional(),
  folders: z.boolean().optional(),
  related: z
    .array(
      z.object({
        /** The Computer by its key; null: this Mac. */
        computer: z.string().regex(COMPUTER_ID).nullable(),
        complete: z.boolean(),
        // As many as that Computer's projects (the catalog's bound): a bound under it would drop the context.
        checkouts: z.array(z.object({ cwd: z.string().min(1).max(4096), branch: z.string().max(400).nullable() })).max(2000),
      }),
    )
    .max(65)
    .optional(),
});
export type LauncherContext = z.infer<typeof launcherContextSchema>;

// Delivery 4 (Bot pages, T4 §3): «Vive su» modal visit and creation schemas.
/** Positive safe integer (1..=2^53-1), matching the shell's u64 visit/generation counters. */
const botVisitSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/**
 * Delivery 4 (T4 §3): what the person typed in «Nuovo Bot» that belongs to the Bot itself
 * (name, instructions, appearance — never a Computer's provider, model or effort), carried in
 * memory by the shell across a switch of «Vive su» between separate helper processes.
 */
export const botCreateDraftSchema = z.object({
  name: z.string().max(160),
  description: z.string().max(12_000).optional(),
  shape: z.enum(BOT_SHAPES),
  color: z.enum(BOT_COLORS),
});
export type BotCreateDraft = z.infer<typeof botCreateDraftSchema>;

/**
 * Delivery 4 (T4 §3): one choice of «Vive su» in «Nuovo Bot».
 * `computer`: null for this Mac («Questo Mac»), or the paired Computer's key (`COMPUTER_ID`).
 * `available`: whether that Computer can be chosen / created on right now (live link, confirmed
 * access, compatible protocol); when false, `reason` says why in Italian.
 */
export const botHomeChoiceSchema = z.object({
  computer: z.string().regex(COMPUTER_ID).nullable(),
  name: z.string().min(1).max(200),
  available: z.boolean(),
  reason: z.string().max(400).nullable().optional(),
});
export type BotHomeChoice = z.infer<typeof botHomeChoiceSchema>;

/**
 * Delivery 4 (T4 §3): the shell's modal visit for «Nuovo Bot», given in `surface.context` to
 * whichever form is exposed now (this Mac's `overlay` or a paired Computer's `bot-create@<pin>/<visit>`).
 * Null when the visit is closed or not active on this surface.
 */
export const botHomesContextSchema = z.object({
  visit: botVisitSchema,
  choices: z.array(botHomeChoiceSchema).min(1).max(65),
  /** Optional: the Computer currently shown (`null` for this Mac, pin for a paired Computer). */
  on: z.string().regex(COMPUTER_ID).nullable().optional(),
  /** Optional: in-memory carry-over of typed Bot fields across a switch of «Vive su». */
  draft: botCreateDraftSchema.nullable().optional(),
});
export type BotHomesContext = z.infer<typeof botHomesContextSchema>;

// ── Delivery 4 (pagine-lavoro): chat reference statuses (surface.context.chatReferenceResult) ─
/**
 * Delivery 4 (T4 §6): outcome of an `OpenChatReference` gesture, returned only to the page, life
 * and visit that emitted it (`surface.context.chatReferenceResult`), and reset to `null` at a
 * change of visit.
 */
export const CHAT_REFERENCE_STATUSES = [
  "opened",
  "unreachable",
  "withdrawn",
  "unpaired",
  "unconfirmed",
  "pending",
] as const;
export type ChatReferenceStatus = (typeof CHAT_REFERENCE_STATUSES)[number];
export const chatReferenceResultSchema = z.object({
  requestId: z.number().int().positive(),
  source: z.string().min(1).max(200),
  ref: chatReferenceSchema,
  status: z.enum(CHAT_REFERENCE_STATUSES),
});
export type ChatReferenceResult = z.infer<typeof chatReferenceResultSchema>;

/** What a surface asks of the window. The new chat's page is the conversation `"new"`. */
export const shellRequestSchema = z.discriminatedUnion("action", [
  /** A chat in front; `item` (the Widget panel's «Vai alla chat») is a message to read it from:
   * the native timeline scrolls to its block, reaching its turn (`run`) page by page. */
  z.object({
    action: z.literal("conversation.select"),
    conversationId: z.string(),
    item: z.object({ id: z.string().min(1).max(200), run: z.string().max(200).optional() }).optional(),
  }),
  /**
   * A chat started from a new chat's page, to be brought in front once it exists if that page
   * is still in front: `draft` is the page ("new", or "new:<n>" of the Panoramica's "+"), which
   * the shell's spaces let go of.
   */
  z.object({
    action: z.literal("conversation.created"),
    conversationId: z.string(),
    draft: z.string().optional(),
    /** Delivery 2: the launcher's visit the send was made in (its context's `launcher.visit`). */
    visit: z.number().int().nonnegative().optional(),
  }),
  /**
   * The launcher's «Lavora in» (a page's chip, the switch on): a new chat on this Mac (no
   * `computer`), or on a paired Computer by its key, its composer page in its new chat's mode in
   * this window. Only what the shell listed to the page in its context (`launcher`).
   */
  z.object({
    action: z.literal("chat.new"),
    computer: z.string().regex(COMPUTER_ID).optional(),
    /**
     * Delivery 2, from another Computer's launcher (the shell's contract «Contratto con il composer»):
     * the draft and the visit the page showed when the person chose (its context's `launcher.draft`,
     * `launcher.visit`). The shell acts only if they are still the ones it published; a request
     * without them is this Mac's launcher's, as before.
     */
    draft: z.string().min(1).max(200).optional(),
    visit: z.number().int().nonnegative().optional(),
  }),
  /**
   * Delivery 2: another Computer's launcher asks the shell for a folder (the Computer is the page's
   * own, from its channel): a path that Computer returned (a project of its list, a related
   * checkout, a folder its browser listed or created, even a subfolder with no chat yet), or no
   * project. For the draft and the visit the page showed; the shell answers in the context
   * (`launcher.folder`, or `reason` with the choice it keeps).
   */
  z.object({
    action: z.literal("launcher.folder"),
    draft: z.string().min(1).max(200),
    visit: z.number().int().nonnegative(),
    folder: launcherFolderSchema,
  }),
  z.object({ action: z.literal("settings.open"), section: z.string().optional() }),
  /** Settings' «Back to app», Escape or ⌘, again. */
  z.object({ action: z.literal("settings.close") }),
  /** A window-wide layer: a dialog, the image viewer, the search palette. */
  z.object({ action: z.literal("overlay.open"), kind: z.string(), args: z.record(z.string(), z.unknown()).optional() }),
  /** A local gallery asks for the shared viewer slot. Only the shell chooses the host. */
  z.object({ action: z.literal("artifact.preview"), active: z.boolean() }),
  /** Prepare the viewer shell on intent. No widget or layer is opened by this request. */
  z.object({ action: z.literal("artifact.prepareViewer") }),
  /** The overlay's layer done: `layer` is the identity the shell gave it (its context's). */
  z.object({ action: z.literal("overlay.close"), layer: z.number().int().nonnegative() }),
  /**
   * The overlay's page: the Widget panel viewer's frame given as `surface` (its context's
   * `viewer`, taken back since) is removed from the page: its place among the window's live
   * widget pages is free. The helper's to hear, as it hears an island's window destroyed.
   */
  z.object({ action: z.literal("surface.closed"), surface: z.string().max(200) }),
  /** An address for the browser tab in front: its page goes there, or a new tab opens its first. */
  z.object({ action: z.literal("browser.go"), url: z.string() }),
  /** A shortcut the page did not take, for the shell's own bindings. */
  z.object({ action: z.literal("shortcut"), key: z.string(), meta: z.boolean(), shift: z.boolean(), alt: z.boolean(), ctrl: z.boolean() }),
  /** A click on nothing in the page (surfaces/emptyClick.ts): the shell opens the Panoramica. */
  z.object({ action: z.literal("empty.click") }),
  /** The page has a layer open (a menu, a dialog) that the shell must not draw over. */
  z.object({ action: z.literal("occluded"), occluded: z.boolean() }),
  /**
   * What scrolls sideways in the page and can (code, tables, strips), as [x, y, width,
   * height] in its CSS pixels, clipped to what shows: there a sideways two-finger move
   * is the page's, elsewhere the moveset's. Sent again when it changes.
   */
  z.object({ action: z.literal("scrollers"), rects: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])) }),
  /**
   * What floats over the chat and the deck of the agents' pages keeps clear of (the
   * activity panel, `[data-pip-obstacle]`), in the page's CSS pixels. Sent again when it changes.
   */
  z.object({ action: z.literal("obstacles"), rects: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])).max(16) }),
  /**
   * Where the chat's composer begins, as its distance from the page's bottom in CSS pixels,
   * while the shell floats the chat (context `floating`): at rest the card shows that much.
   */
  z.object({ action: z.literal("composer"), height: z.number().nonnegative() }),
  /**
   * The Riepilogo's page: its card's height as laid out, or closed (Escape). `opened`: the
   * opening it is for (the context's `summary.opened`), sent by every page (this Mac's too), so a
   * report of an earlier opening (another chat, another pose) does nothing.
   */
  z.object({ action: z.literal("activity"), height: z.number().nonnegative().nullable(), opened: z.number().int().nonnegative().optional() }),
  /**
   * Contract T1: a page of another Computer asks about its panel, with the ids captured on the
   * control that was drawn: `child` opens a chat its mother started beside the mother; `agents`
   * shows a lane of the Subagenti tab (`executionId`, or null for the list). `owner` is the mother
   * in front, `exposure` the one the page was told; from the composer page `source` is the band
   * that hosts the control. The shell checks them all again (the document's life, the exposure,
   * the chat served; for a child, that it descends from the mother) and acts on nothing stale.
   */
  z
    .object({
      action: z.literal("remote.panel"),
      owner: z.string().min(1),
      exposure: z.number().int().positive(),
      op: z.enum(["child", "agents", "browser", "job"]),
      child: z.string().min(1).optional(),
      executionId: z.string().min(1).nullable().optional(),
      /** Delivery 3 (T3 §6): `browser` selects the tab of that row id, opened for «Apri» request `requestId`. */
      id: z.string().min(1).max(200).optional(),
      requestId: z.string().min(1).max(200).optional(),
      /** Delivery 4 (T4 §4–§5): `job` opens the delegated job `delegationId` beside its asking chat (resolved by the shell after both Computers attest the relation). Also admitted from an exposed LOCAL asking chat's composer or Riepilogo (for `op: "job"` only, from the page's own life and drawn band). */
      delegationId: z.string().min(1).max(128).optional(),
      source: z.string().min(1).optional(),
    })
    .refine(
      (r) =>
        r.op === "child"
          ? r.child !== undefined && r.executionId === undefined && r.id === undefined && r.requestId === undefined && r.delegationId === undefined
          : r.op === "agents"
            ? r.child === undefined && r.executionId !== undefined && r.id === undefined && r.requestId === undefined && r.delegationId === undefined
            : r.op === "browser"
              ? r.child === undefined && r.executionId === undefined && r.id !== undefined && r.requestId !== undefined && r.delegationId === undefined
              : r.child === undefined && r.executionId === undefined && r.id === undefined && r.requestId === undefined && r.delegationId !== undefined,
      { message: "remote.panel: `child` names a child, `agents` a lane (or null), `browser` a tab and its request, `job` a delegation, one of them" },
    ),
  /**
   * Delivery 3 (T3 §3): what the viewer of another Computer's tab can be aimed at changed: it drew
   * the first frame of a new reference (page, life, document, geometry), AFTER drawing it; or
   * `presented: null`, nothing aimable now (only the picture fell, a card in its place), so the shell
   * stops aiming in the frame it had. Not one per frame. Its surface (and life) is the request's `from`;
   * `exposure`, on the frame AND on the interruption: the visit it is said for (the context's
   * `remoteBrowser.exposure`, else `remotePanel.exposure`), so an old presented never puts a new
   * visit of the same surface back in aim. With no visit known the page says nothing.
   */
  z.object({
    action: z.literal("browser.presented"),
    exposure: z.number().int().positive(),
    presented: z
      .object({
        pageId: z.string().min(1).max(200),
        pageLife: z.number().int().nonnegative(),
        document: z.number().int().nonnegative(),
        geometry: z.number().int().nonnegative(),
      })
      .nullable(),
  }),
  /**
   * The notch's outline in its page's CSS pixels, wide enough for the whole motion while it
   * moves and exact when it lands; null when nothing shows. The shell gives it the pointer there.
   */
  z.object({ action: z.literal("notch"), revision: z.number().int().positive().optional(), shape: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable() }),
  /**
   * An island's height as laid out for a generation of its context (its width): the list
   * gives its row that much. A report for a generation the shell has moved past is not taken.
   */
  z.object({ action: z.literal("island.size"), generation: z.number().int().nonnegative(), height: z.number().nonnegative() }),
  /**
   * An island shows its part (its still drawn, or its live page faded in), painted: until
   * then the list draws what stands in for it, so a page opening is never a hole.
   */
  z.object({ action: z.literal("island.shown") }),
  /**
   * The diff island's preview, where it shows in the page (CSS pixels), or none: the shell
   * shows the page there and gives it the pointer there.
   */
  z.object({ action: z.literal("island.box"), rect: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable() }),
  /**
   * An island's boxes that scroll up and down, in its CSS pixels, each with whether it can go
   * further up and further down now: two fingers over one are its page's when it can move their
   * way as they begin (docs/shell.md, "The timeline: web islands").
   */
  z.object({
    action: z.literal("island.scrollers"),
    list: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.boolean(), z.boolean()])).max(32),
  }),
  /** The edit island's editor closed: sent, or let go (Escape); the list shows the bubble again. */
  z.object({ action: z.literal("island.closed"), sent: z.boolean() }),
  /** One answer from this rendering. Earlier pages report only successful focus and omit focused. */
  z.object({ action: z.literal("composer.chosen"), seq: z.number().int().positive(), chat: z.string().min(1), focused: z.boolean().optional() }),
  /**
   * The composer surface's footers as laid out for a generation of its context: the shell
   * places each chat's band at its column's bottom and gives the timeline the rest. A report
   * for a generation the shell has moved past is not taken.
   */
  z.object({ action: z.literal("footer"), generation: z.number().int().nonnegative(), chats: z.array(composerBandSchema).max(2) }),
  /**
   * A Bot's panel open or closed, at a width: `saved` is what the page found kept where the
   * web build keeps it (when it opened), which the shell takes only while it knows no
   * better; otherwise the person changed it in the page (Chiudi, Escape).
   */
  z.object({ action: z.literal("bot.panel"), open: z.boolean(), width: z.number().positive(), saved: z.boolean() }),
  /**
   * bot-remoto (REVISION 3): the Bot chat page of a paired Computer (`tab@<pin>/<chat>/bot-chat`)
   * has read its chat's timeline (`timeline.page` answered) and drawn it, up to `outcome` (the
   * conversation's own count, continuity.ts `readStateOf`): said once drawn and again when a newer
   * outcome is drawn. The shell marks that chat read only after it, for the page's current
   * generation, with `min(catalog outcome, outcome)`, while the page is placed, shown and the window
   * active; a word for another chat or an older generation is dropped. The id is the one of THAT
   * Computer (the shell qualifies it).
   */
  z.object({ action: z.literal("chat.presented"), conversationId: z.string().regex(CHAT_ID), outcome: z.number().int().nonnegative() }),
  /**
   * A card of the deck: its chat in front, and its page in the chat's panel. With `place` (the
   * chat in front, for a page a chat started under it drives) the page's tab moves to that
   * chat's panel and that chat stays in front.
   */
  z.object({ action: z.literal("page.show"), conversationId: z.string(), pageId: z.string(), place: z.string().optional() }),
  /** A file of a chat's folder (a link in a chat, the pill, a Bot's library), in a File tab of the chat in front. */
  z.object({ action: z.literal("file.open"), cwd: z.string(), path: z.string() }),
  /** The person asked for the app from outside its window (a card of the pill or the deck): it comes in front. */
  z.object({ action: z.literal("window.show") }),
  /**
   * A face's frame as the avatar renderer drew it (`svg`: the engine's canvas, `canvas` CSS pixels across,
   * centred on the face's box), or null when it is at rest again and the shell's still will do.
   */
  z.object({ action: z.literal("face.frame"), key: z.string(), svg: z.string().max(200_000).nullable(), canvas: z.number().positive() }),
  // Delivery 4 (Bot pages, T4 §3): «Vive su» modal visit and creation requests.
  /**
   * Delivery 4 (T4 §3): the person switched «Vive su» in the exposed «Nuovo Bot» modal `visit`.
   * `computer`: null for this Mac, or the paired Computer's key (`COMPUTER_ID`). Optional `draft`
   * carries name, instructions and appearance in memory across the switch between helper processes.
   */
  z.object({
    action: z.literal("bot.home.select"),
    visit: botVisitSchema,
    computer: z.string().regex(COMPUTER_ID).nullable(),
    draft: botCreateDraftSchema.optional(),
  }),
  /**
   * Delivery 4 (T4 §3): the exposed «Nuovo Bot» modal `visit` dismissed itself (Annulla, ×, Escape,
   * backdrop). Scoped by `visit` so a late close from a replaced visit never closes the new one,
   * and lets a remote `bot-create@<pin>/<visit>` page dismiss without sending `overlay.close`.
   */
  z.object({
    action: z.literal("bot.home.close"),
    visit: botVisitSchema,
  }),
  /**
   * Delivery 4 (T4 §3): the exposed «Nuovo Bot» form created a Bot on its Computer. The shell
   * checks source, lifetime, window destination, visit and catalog confirmation before bringing
   * the Bot to the front.
   */
  z.object({
    action: z.literal("bot.created"),
    visit: botVisitSchema,
    createId: z.string().uuid(),
    chatId: z.string().regex(CHAT_ID),
  }),
  // ── Delivery 4 (pagine-lavoro): opening an attached chat reference chip ─────────────────────
  /**
   * Delivery 4 (T4 §6): open a chat referenced by a chip (`ChatMention` in composer, queue or
   * message). Carries `ref` (`ChatReference` from `chat-references.ts`), `source` (the id of the
   * chat or draft that contains the chip), `exposure` (from `surface.context.chatReferences`), and
   * `requestId` (one positive integer per gesture). The shell routes by the Computer of the page
   * and band, never by a name, and answers to the same page, life and visit in
   * `surface.context.chatReferenceResult`.
   */
  z.object({
    action: z.literal("OpenChatReference"),
    ref: chatReferenceSchema,
    source: z.string().min(1).max(200),
    exposure: z.number().int().positive(),
    requestId: z.number().int().positive(),
  }),
  // ── Voce & Chiamate 3.5: floating Call surface (`/?surface=call`) ──────────────────────────
  /** Interactive hit-test rectangles of the floating Call pill & its open popovers; empty = full click-through. */
  z.object({ action: z.literal("call.takes"), rects: z.array(rect).max(64) }),
  /** Live call state and errors reported by the Call surface to the native shell. */
  z.object({
    action: z.literal("call.state"),
    active: z.boolean(),
    phase: z.string().max(40).optional(),
    conversationId: z.string().max(200).nullable().optional(),
    callId: z.string().max(200).nullable().optional(),
    docked: z.boolean().optional(),
    error: z.string().max(1000).nullable().optional(),
  }),
  /** Open or focus the dedicated right-panel Voice / Transcript tab (`TabKind::Voice`). */
  z.object({
    action: z.literal("call.openPanel"),
    conversationId: z.string().max(200),
    callId: z.string().max(200).nullable().optional(),
    mode: z.enum(["live", "transcript"]).optional(),
  }),
  /** Bring the call's conversation to the front in the window. */
  z.object({ action: z.literal("call.openChat"), conversationId: z.string().max(200) }),
  /** Wake the dormant window-wide Call surface (`/?surface=call`) so a guest surface (e.g. Bot Panel) can hand it a call. */
  z.object({ action: z.literal("call.wake") }),
]);
export type ShellRequest = z.infer<typeof shellRequestSchema>;

/** An image of the viewer: an attachment, with its size and where it came from when known. */
const viewerImageSchema = z.object({ id: z.string(), name: z.string(), size: z.number(), type: z.string() }).passthrough();

/** What the overlay surface draws, from `overlay.open`'s kind and args. */
export const surfaceOverlaySchema = z.discriminatedUnion("kind", [
  /** The search palette (⌘K); its tools open in this chat's panel. */
  z.object({ kind: z.literal("search"), args: z.object({ conversationId: z.string().optional() }).optional() }),
  /** «Rinomina» of a chat's menu. */
  z.object({ kind: z.literal("rename"), args: z.object({ conversationId: z.string() }) }),
  /** «Ricordamelo › Scegli…» of a chat's menu: the day and the time of its reminder (docs/sidebar.md «Per dopo»). */
  z.object({ kind: z.literal("later.when"), args: z.object({ conversationId: z.string() }) }),
  /** «Nota…» of a saved chat's menu: its one line. */
  z.object({ kind: z.literal("later.note"), args: z.object({ conversationId: z.string() }) }),
  z.object({ kind: z.literal("bot.rename"), args: z.object({ conversationId: z.string() }) }),
  z.object({ kind: z.literal("bot.delete"), args: z.object({ conversationId: z.string() }) }),
  /** «Crea nuovo Bot». */
  z.object({ kind: z.literal("bot.create") }),
  /** The image viewer, on a chat's images (none for a draft's). */
  z.object({
    kind: z.literal("image"),
    args: z.object({ conversationId: z.string().optional(), images: z.array(viewerImageSchema).min(1), index: z.number().int().nonnegative() }),
  }),
  /**
   * The fork's destinations (ForkDialog), for the native timeline: from the end of a turn
   * (`turn`, ForkTurnAction), or from a person's message (`item`, «Biforca da qui»: the turn
   * before it, or a new chat when there is none, the message waiting in the fork's composer).
   */
  z.object({
    kind: z.literal("fork"),
    args: z.object({ conversationId: z.string(), turn: z.record(z.string(), z.unknown()).optional(), item: z.record(z.string(), z.unknown()).optional() }),
  }),
  /**
   * The browser's popovers under the native shell's row (BrowserView.tsx's): «Download»,
   * «Cronologia» and the clearing of its data, for the chat whose pages they are (`owner`).
   * `row` is the row in the window, its left, bottom and width: they hang from its right, as
   * under the web build's.
   */
  /**
   * The widget viewer (widgets/WidgetViewer.tsx), over the whole window: the widget shown by
   * `itemId` in `conversationId`, or the page `visual` (the timeline's «Apri», a VisualRef, read
   * with visualRef), live, and ← → through the widgets of the same list (the gallery's search
   * and filter, or that chat's when opened from its timeline).
   */
  z.object({
    kind: z.literal("widget"),
    args: z.object({
      conversationId: z.string().max(64),
      itemId: z.string().max(200).optional(),
      visual: z.record(z.string(), z.unknown()).optional(),
      list: z.object({ search: z.string().max(200).optional(), conversationId: z.string().max(64).optional(), cwd: z.string().max(4096).optional() }).optional(),
      /** The chat whose panel «Apri nel canvas» opens the canvas in: the one in front where it was opened. */
      owner: z.string().max(64).optional(),
    }),
  }),
  /** The usage's menu (UsageMenu.tsx), under the button at `at` (its left, top, width, height). */
  z.object({ kind: z.literal("usage"), args: z.object({ at: z.tuple([z.number(), z.number(), z.number(), z.number()]) }) }),
  z.object({
    kind: z.literal("browser"),
    args: z.object({ panel: z.enum(["downloads", "history", "clear"]), owner: z.string(), row: z.tuple([z.number(), z.number(), z.number()]) }),
  }),
  /** First-run welcome and provider/CLI setup sheet, or reopened on demand from Settings. */
  z.object({
    kind: z.literal("onboarding"),
    args: z.object({ provider: z.string().max(40).optional(), manual: z.boolean().optional() }).optional(),
  }),
]);
export type SurfaceOverlay = z.infer<typeof surfaceOverlaySchema>;

/**
 * What a renderer surface reads of `shell.context` (sent as `surface.context`). Every field
 * may be left out: the surface keeps what it was told last, and a page with no shell
 * behaves as one on screen.
 */
export const surfaceContextSchema = z
  .object({
    /** The full-view side chat whose composer takes the caret on entry. */
    focusComposer: z.string().nullable().optional(),
    /** One explicit choice of the main field. A later choice of the same chat has a new sequence. */
    fieldChoice: z.object({ seq: z.number().int().positive(), chat: z.string().min(1) }).nullable().optional(),
    /** On screen, or kept out of sight: parked, a chat follows nothing and a tab polls nothing. */
    visible: z.boolean(),
    /**
     * The page's level of sight as the helper applies it (`surface.sight`, `SURFACE_SIGHTS`): set by
     * the helper, never by the shell's context. A page not `shown` stops what only serves the eye
     * (its animation loops, the live frames of the pages an agent showed); with no word, `shown`.
     */
    sight: z.enum(SURFACE_SIGHTS),
    /** The theme the window shows: a change reads the appearance and the style again. */
    theme: z.enum(["light", "dark"]),
    /**
     * Contract T1: the style THIS window shows (Settings › Stili, the shell's `model.style`), for a
     * page of another Computer drawn in it, which puts it on itself as this Mac's pages put their
     * core's (renderer surfaces/windowLook.ts): that Computer's style is never read. Null: none in
     * use, Flat. A style this renderer cannot read is taken as Flat, never as a refusal of the
     * whole context (its visibility and theme still apply). Absent: a shell older than this word,
     * and the page shows Flat as before.
     */
    style: styleDocSchema.nullable().catch(null),
    /**
     * Contract T1, the appearance part (look.ts `windowAppearanceSchema`): THIS window's palette,
     * font and glass (Settings › Appearance, the shell's `model.appearance`), for a page of another
     * Computer drawn in it, which paints itself with them as this Mac's pages do (renderer
     * surfaces/windowLook.ts): that Computer's appearance is never read. Null: none saved, Cadrega's
     * own. One this renderer cannot read is taken as none, never as a refusal of the whole context.
     * Absent: a shell older than this word, and the page shows Cadrega's own as before.
     */
    appearance: windowAppearanceSchema.nullable().catch(null),
    /**
     * The shell's window, in CSS pixels: a surface's media queries are answered for it, not
     * for the surface's own size, as they are in the app's one page (surfaces/media.ts).
     */
    window: z.tuple([z.number().positive(), z.number().positive()]),
    /** Chat: floating over a tool of the full view; it says where its composer begins (`composer`). */
    floating: z.boolean(),
    /** Bot: its panel as the shell has it, which the page keeps where the web build keeps it. */
    botPanel: z.object({ open: z.boolean(), width: z.number().positive() }),
    /**
     * bot-remoto (REVISION 1 of rule 4): the room a page leaves at its edges for what the shell lays
     * over it, in CSS pixels: the Bot chat page of a paired Computer (`tab@<pin>/<chat>/bot-chat`),
     * under the composer band of that Computer's composer page, ends its transcript `bottom` above
     * the page's bottom so the last bubble scrolls clear of the composer. Said again when the band's
     * height changes; absent, a page keeps its own fallback.
     */
    inset: z.object({ bottom: z.number().nonnegative().finite() }),
    /** New chat: the project it starts in, and the Immagini page in its place. */
    directory: z.string(),
    imagine: z.boolean(),
    /** Artefatti v3: the Artefatti page in the new chat's place (never together with `imagine`). */
    artifacts: z.boolean(),
    /**
     * Composer: the new chats the Panoramica's "+" made ("new:<n>"), each with the project it
     * started in; one left out is gone (closed, or a chat started in it).
     */
    drafts: z.record(z.string(), z.string()),
    /** The launcher's «Lavora in» (`launcherContextSchema`); null with the switch off. */
    launcher: launcherContextSchema.nullable(),
    /** Settings: the section in front. */
    section: z.string(),
    /** Overlay: the layer to draw, or none. */
    overlay: surfaceOverlaySchema.nullable(),
    /** Overlay: that layer's identity, which its `overlay.close` names (a close of a layer
     * replaced since leaves the new one). */
    layer: z.number().int().nonnegative().nullable(),
    /**
     * Overlay: the Widget panel viewer's place among the window's live widget pages, as the
     * helper gave it (the shell's `Pages` asked it, the limit checked there too): its page's id
     * with the wire's generation, and the overlay layer it is for. Its frame may be mounted only
     * for that layer; until then, and once taken back (null), the viewer shows the still.
     */
    viewer: z.object({ id: z.string(), layer: z.number().int().nonnegative() }).nullable(),
    /**
     * Overlay: the viewer's places taken back whose frames this page has not said removed yet,
     * as the helper keeps them (shell-host.ts `tellViewer`): the page says each (`surface.closed`)
     * once it has drawn with no frame of it, a page that starts too.
     */
    revoked: z.array(z.string().max(200)).max(64),
    /** Composer: the chats it lays out, their columns, the one with the keyboard. */
    composer: composerContextSchema,
    /** Preview: the card to draw, or none. */
    preview: previewContextSchema.nullable(),
    /**
     * Activity: the chat whose Riepilogo to draw, `margin` in from the page's corner (its shadow
     * shows round it), which opening this is (a new one for each owner and pose: the page's
     * height names it back), and the card's `width` (Cadrega's 361, narrower in a narrow split
     * column); or none. Where it stands and how it comes and goes is the shell's.
     */
    summary: z.object({ conversation: z.string(), opened: z.number().int().nonnegative(), margin: z.number().nonnegative(), width: z.number().positive().optional() }).nullable(),
    /**
     * Contract T1: a page of another Computer shown in this window (a tab of a chat's panel, the
     * Riepilogo's popover, the composer page while exposed): the mother whose panel it is, the
     * exposure this window numbered it with (a new one when the mother, the tab or the exposure
     * changes, A→B→A included), and for the Subagenti tab the lane shown (null: the list). Null
     * when it stops being shown (with `visible: false`). Its requests (`remote.panel`) name both.
     */
    /**
     * Delivery 3: the viewer of a tab of another Computer, what this window's shell says of it (the
     * page keeps no list and no copy of the holder): the row's `id`, the page it shows (null: none
     * live), its life, document, geometry and control generation as last read, whether THIS window
     * holds it (`controlling`, the same trusted fact as `browser.state`'s), whether an agent waits for
     * it, and the card in place of the picture: `off` (that Computer's switch), `old` (an older
     * Computer), `saved` (a row with only a saved address), `closed` (its page closed); null: the
     * picture. `paused`: the Panoramica draws it over a page already seen: the stream stops and the
     * last frame drawn stays, in memory only; it is dropped at once on a card (the switch off, the
     * pairing gone, offline), and with none seen yet the shell shows the title.
     */
    remoteBrowser: z
      .object({
        id: z.string().min(1).max(200),
        pageId: z.string().min(1).max(200).nullable(),
        pageLife: z.number().int().nonnegative(),
        document: z.number().int().nonnegative(),
        geometry: z.number().int().nonnegative(),
        controlGeneration: z.number().int().nonnegative(),
        controlling: z.boolean(),
        agentWaiting: z.boolean(),
        card: z.enum(["off", "old", "saved", "closed"]).nullable(),
        paused: z.boolean(),
        /** The visit's exposure (a new one at each visit, A→B→A with the same surface included): echoed by `browser.presented`, compared with each envelope's `browserTarget.exposure`. */
        exposure: z.number().int().positive().optional(),
      })
      .nullable(),
    /**
     * Also published to exposed LOCAL composer and Riepilogo surfaces (`executionId: null`) so a
     * local asking chat's Riepilogo can send `remote.panel { op: "job", ... }` with its drawn
     * `owner`, `source` and `exposure` (a local asking chat admits `op: "job"` only).
     */
    remotePanel: z
      .object({ owner: z.string().min(1), exposure: z.number().int().positive(), executionId: z.string().min(1).nullable() })
      .nullable(),
    /**
     * Delivery 4 (T4 §6): pairing directory and exposure for this window's Cadrega pages that draw
     * chat reference chips (even without the launcher). `computers` holds only pins and current
     * names of THIS Mac's pairings; a chip falls back to `ref.computer.name` kept with the
     * message. Nothing of this goes to the core. Null when the page is not exposed.
     */
    chatReferences: z
      .object({
        computers: z.array(chatComputerSchema).max(256),
        exposure: z.number().int().positive(),
      })
      .nullable(),
    /**
     * Delivery 4 (T4 §6): outcome of an `OpenChatReference` gesture, sent only to the page, life
     * and visit that emitted it, and cleared to `null` at a change of visit. Shown beside the
     * title on the chip of the gesture while the front stays where it is.
     */
    chatReferenceResult: chatReferenceResultSchema.nullable(),
    /** Notch: the chat in front ("" for none) and whether the window is out of sight. */
    notch: z.object({
      outlineRevision: z.number().int().nonnegative().optional(),
      front: z.string(),
      away: z.boolean(),
      /** For pictures and checks only (CADREGA_NOTCH_SCENE, notch/scenes.ts). */
      scene: z.string().max(40).optional(),
      /** A menu or a modal confirmation is open under it (a layer, a page's report): it makes way. */
      quiet: z.boolean().optional(),
      /**
       * P1b: the paired Computers' chats waiting for the person (an approval, a question), by their
       * qualified keys (`<pin>/chat/<id>`), titles and Computers' names. Their notice opens them
       * (`conversation.select` with that key); it answers nothing there.
       */
      elsewhere: z.array(z.object({ key: z.string().max(300), title: z.string().max(400), computer: z.string().max(200) })).max(16).optional(),
    }),
    /** Island: the width the list lays it out at, and that layout's generation. */
    island: z.object({
      width: z.number().positive(),
      generation: z.number().int().nonnegative(),
      /** Edit: the column the row sits in (the page's `.leaf`, for its container queries). */
      leaf: z.number().positive().optional(),
    }),
    /**
     * Diff island: the diff card the pointer is over in the native list, in the page's CSS
     * pixels (the page is the chat's column, from the timeline's top), and the file row it
     * moved onto, as the card's own pointer events say them (a row the content scrolled
     * under a still pointer is not one; `moves` counts the moves the card's hover hears: onto
     * another row, or the first on it since the preview closed); `dismiss` and `escape` count the closings the list
     * sees (its scroll moved the row, the window lost the focus; Escape).
     */
    diffPreview: z.object({
      conversationId: z.string(),
      card: z.object({ runId: z.string(), rect: z.tuple([z.number(), z.number(), z.number(), z.number()]) }).nullable(),
      row: z.object({ path: z.string(), rect: z.tuple([z.number(), z.number(), z.number(), z.number()]), moves: z.number().int().nonnegative() }).nullable(),
      dismiss: z.number().int().nonnegative(),
      escape: z.number().int().nonnegative(),
    }),
    /** Faces: the faces on screen and the pointer over them. */
    faces: facesContextSchema,
    // Delivery 4 (Bot pages, T4 §3): «Vive su» modal visit context.
    /** «Nuovo Bot» modal visit: the Computers the shell offers, their availability and optional carry-over draft; null when inactive. */
    botHomes: botHomesContextSchema.nullable(),
    /** Native Riepilogo terminal pick forwarded to the chat's Terminale tab page. */
    terminalSelection: z.object({ conversationId: z.string(), id: z.string() }),
    /** Voice Call surface (`/?surface=call`): start request, dock toggle, active chat, theme and window size. */
    call: z.object({
      start: z
        .object({
          n: z.number().int().positive(),
          at: z.number().nonnegative(),
          conversationId: z.string().max(200).nullable().optional(),
          cwd: z.string().max(4096).nullable().optional(),
          selection: z.record(z.string(), z.unknown()).nullable().optional(),
          mode: z.enum(["inline", "linked", "bot"]).optional(),
          video: z.boolean().optional(),
          newLinked: z.boolean().optional(),
          engine: z.string().max(40).optional(),
          voice: z.string().max(80).optional(),
        })
        .nullable()
        .optional(),
      dock: z.object({ n: z.number().int().positive(), docked: z.boolean() }).nullable().optional(),
      front: z.string().max(200).optional(),
      theme: z.enum(["light", "dark"]).optional(),
      windowSize: z.tuple([z.number().positive(), z.number().positive()]).optional(),
    }),
  })
  .partial();
export type SurfaceContext = z.infer<typeof surfaceContextSchema>;


export const quitEntrySchema = z.object({
  owner: z.string(),
  generation: z.string(),
  revision: z.number().int().nonnegative(),
  path: z.string(),
  status: z.enum(["dirty", "closed", "unconfirmed"]),
  closed: z.literal(true).optional(),
  digest: z.union([scopedDigestSchema,z.string()]).optional(),
  pageLabel: z.string().optional(),
  tabId: z.string().min(1).max(64).optional(),
});
export type QuitEntry = z.infer<typeof quitEntrySchema>;

export const diskEvidenceSchema =
  z.object({ kind: z.literal("saved"), source:z.enum(["read","write"]), path: z.string(), owner:z.string(), revision:z.number().int().nonnegative(), digest: z.string().regex(/^sha256:[a-f0-9]{64}$/) });
export type DiskEvidence = z.infer<typeof diskEvidenceSchema>;
// Only the helper, which observes page lifetimes, can report a retirement.
// Closed revisions travel in the same inventory as the notice.
const inventoryEvidenceSchema = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("saved"),entry:quitEntrySchema}),
  z.object({kind:z.literal("checked"),attemptId:z.number().int().positive(),path:z.string(),digest:scopedDigestSchema,entries:z.array(quitEntrySchema)}),
  z.object({ kind:z.literal("clean"), generation:z.string(), revision:z.number().int().nonnegative(), entries:z.array(quitEntrySchema) }),
  z.object({ kind:z.literal("discarded"), entries:z.array(quitEntrySchema) }),
  z.object({ kind:z.literal("retired"), generation:z.string(), revision:z.number().int().nonnegative(), clean:z.boolean() }),
]);
export type InventoryEvidence = z.infer<typeof inventoryEvidenceSchema>;

/** Only passed to the local helper, which hashes the intended disk bytes in memory. */
export interface DirtySnapshot {
  names: string[];
  documents: DirtyDocument[];
}

export interface DirtyDocument {
  owner: string;
  revision: number;
  bytes?: string;
  file?: SaveFile;
}

// A composer captures these at the start of its read or gesture and checks them again
// before replying. A Job band requires both. A field or caret with no recipient stays local.
const composerReplyBand = {
  chat: z.string().regex(CHAT_ID).optional(),
  bandGeneration: z.number().int().positive().optional(),
};

export const helperToShellSchema = z.discriminatedUnion("type", [
  /**
   * Delivery 3 (T3 §1): the browser tabs of the observed chat on the Computer this helper serves, in
   * the order of its panel (`workspacePanel(doc, owner)`), numbered by `revision`, this helper's own
   * counter inside one observation (`owner`, `watch`): growing, never the document's revision, so a
   * reset of that Computer's document never looks like an older list:
   * each row's id, the chat whose panel holds it (`tabOwner`) and the chat of its page (`pageChat`;
   * a pinned or moved row may differ), its live page (`pageId`, null: only a saved address), its
   * title and address. `access`: that Computer's switch «Browser da altri Computer» on, off, or an
   * older Computer with no remote browser (titles and addresses are listed either way).
   */
  z.object({
    type: z.literal("browser.tabs"),
    owner: z.string().min(1),
    watch: z.number().int().positive(),
    revision: z.number().int().positive(),
    access: z.enum(["on", "off", "old"]),
    rows: z
      .array(
        z.object({
          id: z.string().min(1).max(200),
          tabOwner: z.string().min(1).max(200),
          pageChat: z.string().min(1).max(200),
          pageId: z.string().min(1).max(200).nullable(),
          pinned: z.boolean(),
          title: z.string().max(200),
          url: z.string().max(8192).nullable(),
        }),
      )
      .max(256),
  }),
  /**
   * Delivery 3 (T3 §4): the state of one tab of the observed chat, from that Computer's BrowserHost
   * (browser-remote.ts `BrowserPageState`, with the row's `id` and the observation's `owner`,
   * `watch`): its page and life, document, geometry, control generation, WHO HOLDS IT, the local
   * hold's words, whether an agent really waits for it, back, forward, loading; `closed` for the last
   * state of a life. `revision`: the same counter as `browser.tabs`. `controlling`: THIS window holds the
   * page, a TRUSTED fact: from what that Computer says the asker is (its `you` in the state's
   * answer) against the holder, never from a value this Mac computes for itself.
   */
  z.object({
    type: z.literal("browser.state"),
    owner: z.string().min(1),
    watch: z.number().int().positive(),
    revision: z.number().int().positive(),
    id: z.string().min(1).max(200),
    pageId: z.string().min(1).max(200),
    pageLife: z.number().int().nonnegative(),
    document: z.number().int().nonnegative(),
    geometry: z.number().int().nonnegative(),
    controlGeneration: z.number().int().nonnegative(),
    /** Who holds it, as THIS window may see it (browser-door.ts `browserSeenHolderSchema`): a remote holder other than this window comes bare, `{kind: "remote"}`. */
    holder: browserSeenHolderSchema,
    controlling: z.boolean(),
    held: z.object({ until: z.number().optional(), field: z.boolean().optional() }).nullable(),
    takenOver: z.boolean(),
    agentWaiting: z.boolean(),
    back: z.boolean(),
    forward: z.boolean(),
    loading: z.boolean(),
    closed: z.boolean().optional(),
  }),
  /**
   * Delivery 3 (proposed by this file): a `browser.control` that Computer did not do, and why
   * (browser-door.ts `BROWSER_REFUSALS`), for the bar to say it where the person is.
   */
  z.object({
    type: z.literal("browser.refused"),
    owner: z.string().min(1),
    watch: z.number().int().positive(),
    id: z.string().min(1).max(200),
    op: z.enum(["take", "release", "navigate", "back", "forward", "reload", "close"]),
    reason: z.enum(BROWSER_REFUSALS),
  }),
  z.object({ type: z.literal("quit.committed"), attemptId: z.number().int().positive(), accepted: z.boolean(), entries: z.array(quitEntrySchema) }),
  z.object({ type: z.literal("quit.request") }),
  z.object({ type: z.literal("quit.sealed"), attemptId:z.number().int().positive(), page:quitEntrySchema, entries:z.array(quitEntrySchema) }),
  z.object({ type: z.literal("quit.inventory"), pages: z.array(quitEntrySchema), entries: z.array(quitEntrySchema), evidence: inventoryEvidenceSchema.optional() }),
  z.object({ type: z.literal("quit.state"), pages:z.array(quitEntrySchema).optional(), stalled:z.literal(true).optional(), entries: z.array(quitEntrySchema), attemptId: z.number().int().positive(), state: z.enum(["pending","allow","cancel"]), files: z.array(z.string()), gone: z.array(z.string()).optional(), confirmed: z.literal(true).optional() }),
  /** Connected to the core's desktop link, with every bridge in place: surfaces may open. */
  z.object({
    type: z.literal("ready"), url: z.string(), token: z.string(),
    // Only a peer with exclusively shell-owned surfaces and no independent services can
    // grant retirement after its last page. The full desktop owns bridges, tabs and the pill.
    surfaceOnly: z.literal(true).optional(),
  }),
  /**
   * Whether the helper holds nothing that its end would lose (helper-quiescence.ts): no surface,
   * no browser page alive, no download, render, write, dialog, wallet or core request in flight,
   * no window in sight. Fail-closed: anything unknown or not yet started counts as work.
   * Without `seq`: a change, said when it happens (`false` at once, before the work starts; `true`
   * once it has held for a moment), only a hint for the shell's grace timer. With `seq`: the answer
   * to `helper.retire` of that number (`true`: accepted, the core link drained). `reason`:
   * what keeps it busy, for the shell's log (CADREGA_SHELL_DEBUG=1).
   */
  z.object({
    type: z.literal("helper.quiescence"),
    quiescent: z.boolean(),
    seq: z.number().int().positive().optional(),
    reason: z.string().max(200).optional(),
  }),
  /** The applications for "Apri con", each with its icon as a data URL. */
  z.object({ type: z.literal("openers"), openers: z.array(z.object({ id: z.string(), name: z.string(), icon: z.string().optional() })) }),
  /**
   * A pairing may have been saved or removed here (Settings › Computer): the shell reads the
   * pairings again from the files, and starts or ends this installation's broker (apps/shell/src/broker).
   */
  z.object({ type: z.literal("computers.changed") }),
  /** Settings › Computer's «Dimentica» about to begin: the shell closes that Computer's helper and client in its window and lets go of the window it holds, first. */
  z.object({ type: z.literal("computer.release"), computer: z.string().regex(COMPUTER_ID) }),
  /** That «Dimentica» has ended, done or not (Settings' `finally`): the shell lets that Computer start again if it is still paired. */
  z.object({ type: z.literal("computer.release.end"), computer: z.string().regex(COMPUTER_ID) }),
  /** Settings › Computer's «Mostra» on a Computer hidden from the sidebar: the shell lists it again, and says the list (`computers.hidden`). */
  z.object({ type: z.literal("computer.show"), computer: z.string().regex(COMPUTER_ID) }),
  /**
   * Settings › Computer asks the app to quit (`restart`: and to start again, so that a change of
   * «Raggiungibile» takes effect): the shell quits as with ⌘Q (docs/connect.md, «Il Computer dall'app»).
   */
  /** The layers to show for a surface (again if Chromium makes new ones). */
  z.object({ type: z.literal("surface.layers"), id: z.string(), contextId: z.number().int().nonnegative() }),
  /**
   * Layers to show over a browser surface's page, inside its clip (0: none): the agent's pointer,
   * drawn by the helper in a window nobody sees the size of the tab's (apps/desktop/shell-cursor.ts).
   */
  z.object({ type: z.literal("surface.overlay"), id: z.string(), contextId: z.number().int().nonnegative() }),
  /** The browser pages the agent is on now (their tab bar's mark), by page id, whatever their surfaces. */
  z.object({ type: z.literal("browser.agent"), pages: z.array(z.string()).max(400) }),
  /** The surface has drawn its first frame of real content. */
  z.object({ type: z.literal("surface.ready"), id: z.string() }),
  /**
   * The page drew at a size (in its units, as `surface.size` said it), two frames after the size
   * reached it, with its own ground (RGBA from 0 to 1; none for a clear page). `loading`: a page
   * still loading, which could not be checked.
   */
  z.object({
    type: z.literal("surface.drawn"),
    id: z.string(),
    width: z.number().nonnegative(),
    height: z.number().nonnegative(),
    ground: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    loading: z.boolean().optional(),
    /** The state it drew: the epoch of its last context and the revision of the request it answers. */
    epoch: z.number().int().nonnegative().optional(),
    revision: z.number().int().nonnegative().optional(),
  }),
  /**
   * A press or a command key (Return, Escape, a shortcut, an Edit menu command) not delivered: made
   * for a state the page is no longer in; or a replacement refused for certain (`replace`). The
   * shell says so to the person. Typed text never is. `unanswered`: a replacement whose answer
   * never came, which may or may not have been applied: the person is asked to look at the text.
   */
  z.object({ type: z.literal("surface.dropped"), id: z.string(), gesture: z.enum(["click", "key", "edit", "replace", "unanswered"]), ...composerReplyBand }),
  /** A message for a surface waited long behind another on the helper's queue for that surface. */
  z.object({ type: z.literal("surface.held"), id: z.string(), ms: z.number().nonnegative() }),
  /** A state of a surface's that should never last (the tags of three Returns reserved, none ended): the shell writes its traces to the log. */
  z.object({ type: z.literal("surface.anomaly"), id: z.string(), what: z.string().max(2000) }),
  z.object({ type: z.literal("surface.gone"), id: z.string(), reason: z.string() }),
  /**
   * A page an agent showed that the shell closed is gone, its window destroyed: its place is
   * free (timeline/islands.rs `Pages`). `surface` is its id as the shell sent it, with its
   * generation, so a close is matched to its opening even once the id is opened again.
   */
  z.object({ type: z.literal("surface.closed"), surface: z.string() }),
  /**
   * A surface the shell closed is still open: its page has edits it could not write (a
   * conflict) and the person chose to keep them. The shell shows it again.
   */
  z.object({ type: z.literal("surface.kept"), id: z.string() }),
  z.object({ type: z.literal("surface.cursor"), id: z.string(), cursor: z.string() }),
  /** The caret, and the composition's code units one by one when asked for them. */
  z.object({
    type: z.literal("surface.caret"),
    id: z.string(),
    rect: rect.nullable(),
    ...composerReplyBand,
    chars: z.array(rect).optional(),
    /** Delivery 3: from the viewer of another Computer's tab, ALWAYS: the aimable frame and the hold it is said for (the visit's exposure included). */
    browserTarget: browserTargetEnvelopeSchema.optional(),
  }),
  /**
   * The field being written in changed (its text, its selection, another field), or none
   * is: what the shell answers macOS's text input from. `seq` is the last of the shell's
   * edits (`surface.compose`, `surface.commit`) the page had when it was read.
   */
  z.object({
    type: z.literal("surface.field"),
    id: z.string(),
    seq: z.number().int(),
    field: surfaceFieldSchema.nullable(),
    ...composerReplyBand,
    /**
     * Delivery 3: from the viewer of another Computer's tab, ALWAYS: the field of the page held from
     * this window, its rects in the viewer's units (scaled into the picture's box), said for that
     * aimable frame under that hold (the visit's exposure included); `seq` the shell's last compose
     * or commit that Computer processed.
     */
    browserTarget: browserTargetEnvelopeSchema.optional(),
  }),
  /** What the page under a drag would do with it, as its handlers decided: AppKit shows it. */
  z.object({ type: z.literal("surface.dropEffect"), id: z.string(), effect: z.enum(["none", "copy", "link", "move"]) }),
  /**
   * The page started a drag (an image, a link, text, its own items): the shell carries it
   * as a native drag, to its pages or to other apps, and says `surface.dragEnd`. `at` is the
   * pointer in the surface's units; `image`, a picture of what is dragged (a PNG at `path`)
   * and where it is in the surface.
   */
  z.object({
    type: z.literal("surface.dragStart"),
    id: z.string(),
    data: dragDataSchema,
    at: z.tuple([z.number(), z.number()]),
    image: z.object({ path: z.string(), rect }).optional(),
  }),
  z.object({ type: z.literal("surface.saved"), id: z.string(), path: z.string(), ok: z.boolean() }),
  z.object({ type: z.literal("surface.captured"), id: z.string(), path: z.string(), ok: z.boolean(), pointer: z.boolean().optional(), identity: z.string().optional() }),
  /**
   * The surface's page as an accessibility element: AppKit's remote token for Chromium's view
   * of the page (base64), whose child is the page's tree, and the pid that owns it (the
   * helper's). The shell lists it among its window's accessibility children where the
   * surface is seen. Sent once the page has drawn, and again with a new token when Chromium
   * makes a new view for it (a browser tab going to another site).
   */
  z.object({ type: z.literal("surface.accessibility"), id: z.string(), token: z.string().min(1), pid: z.number().int().positive() }),
  /** A browser tab's title, address, history and loading, for the native chrome. */
  z.object({
    type: z.literal("surface.page"),
    id: z.string(),
    title: z.string(),
    url: z.string(),
    canGoBack: z.boolean(),
    canGoForward: z.boolean(),
    loading: z.boolean(),
    /** Its favicon as the browser host keeps it, a data URL. */
    favicon: z.string().optional(),
    /** An agent's turn holds the chat's pages (the menu's «Restituisci all'agente»). */
    controlled: z.boolean().optional(),
    /** The person holds it for a moment, or took it (docs/browser.md, «Cursore dell'agente e takeover»). */
    held: z.object({ until: z.number(), field: z.boolean().optional() }).optional(),
    takenOver: z.boolean().optional(),
    /** In the picture-in-picture by the person's choice. */
    pinned: z.boolean().optional(),
    /** A video plays in it: «Video in PiP». */
    video: z.boolean().optional(),
    /** A word for the person about their command on the page, for a few seconds («Il video non c'è più»). */
    notice: z.string().optional(),
    /** The page did not load: the row says its title where the hold is said (`words` "row": its line too),
     *  and the field keeps what the person typed. */
    failure: z
      .object({ title: z.string(), line: z.string(), words: z.enum(["page", "row"]), typed: z.string().optional(), url: z.string(), retry: z.boolean(), search: z.boolean() })
      .optional(),
  }),
  /** The suggestions for the field's text of the `browser.suggest` with this `seq`. */
  z.object({
    type: z.literal("surface.suggestions"),
    id: z.string(),
    seq: z.number().int().min(0),
    completion: z.string(),
    rows: z.array(
      z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("page"),
          url: z.string(),
          title: z.string(),
          display: z.string(),
          favicon: z.string().optional(),
          titleMarks: z.array(z.tuple([z.number(), z.number()])),
          displayMarks: z.array(z.tuple([z.number(), z.number()])),
          inline: z.boolean().optional(),
          tabId: z.string().optional(),
        }),
        z.object({ kind: z.literal("search"), query: z.string(), marks: z.array(z.tuple([z.number(), z.number()])), past: z.boolean().optional() }),
      ]),
    ),
  }),
  z.object({ type: z.literal("shell.request"), from: z.string(), request: shellRequestSchema }),
  /**
   * The native deck's (`pip.native` on): where it lives, its size, its cards in the helper's order
   * (no pictures: each follows as a `pip.card`), and where the agent's pointer shows now.
   */
  z.object({
    type: z.literal("pip.state"),
    dock: pipDockSchema,
    size: pipSizeSchema,
    cards: z.array(pipCardMetaSchema).max(400),
    cursors: z.array(pipCursorSchema).max(400),
  }),
  /** A card came or changed; `image` (base64 JPEG) only with a `rev` the shell has not had. */
  z.object({ type: z.literal("pip.card"), card: pipCardMetaSchema, image: z.string().max(PIP_IMAGE_MAX).optional() }),
  /** A card left: its picture goes too. */
  z.object({ type: z.literal("pip.drop"), id: z.string().max(64) }),
  /** The agent's pointer moved, showed or went on a page. */
  pipCursorSchema.extend({ type: z.literal("pip.cursor") }),
  /** The deck went to the pill or came back (the pill, pip.json at start). */
  z.object({ type: z.literal("pip.dock"), dock: pipDockSchema }),
  /** The deck's size changed (the pill, pip.json at start). */
  z.object({ type: z.literal("pip.size"), size: pipSizeSchema }),
  // ── Delivery 4 (pagine-lavoro): delegations observed for an asking chat ─────────────────────
  /**
   * Delivery 4 (T4 §4): the delegations of the observed asking chat, as its core's
   * `delegation.list` and `delegation.changed` publish them, numbered by `revision` and tagged
   * with the observation's `owner` and `watch` so a late report for an earlier visit is dropped.
   */
  z.object({
    type: z.literal("delegation.rows"),
    owner: z.string().min(1).max(200),
    watch: z.number().int().positive(),
    revision: z.number().int().nonnegative(),
    rows: z.array(delegationRowSchema).max(256),
  }),
]);
export type HelperToShell = z.infer<typeof helperToShellSchema>;

// Delivery 4 (Bot pages, T4 §2 & §3): surface names and queries for a paired Computer's Bot panel
// (`tab@<pin>/<botChat>/bot`) and «Nuovo Bot» modal form (`bot-create@<pin>/<visit>`).

/** The remote tab kind key for a Bot's panel on another Computer (T4 §2: `Kind::Bot`). */
export const REMOTE_BOT_TAB = "bot";

const REMOTE_BOT_SURFACE = /^tab@([^/#]+)\/([^/#]+)\/bot(?:#([1-9][0-9]{0,15}))?$/;
const BOT_CREATE_SURFACE = /^bot-create@([^/#]+)\/([1-9][0-9]{0,15})(?:#([1-9][0-9]{0,15}))?$/;

export interface RemoteBotTabSurface {
  pin: string;
  chat: string;
  generation?: number;
}

export function remoteBotTabSurface(parts: { pin: string; chat: string }): string | null {
  const name = `tab@${parts.pin}/${parts.chat}/${REMOTE_BOT_TAB}`;
  return parseRemoteBotTabSurface(name) ? name : null;
}

export function parseRemoteBotTabSurface(name: string): RemoteBotTabSurface | null {
  const m = REMOTE_BOT_SURFACE.exec(name);
  if (!m || !COMPUTER_ID.test(m[1]!) || !CHAT_ID.test(m[2]!)) return null;
  const generation = m[3] ? Number(m[3]) : undefined;
  if (generation !== undefined && !Number.isSafeInteger(generation)) return null;
  return { pin: m[1]!, chat: m[2]!, ...(generation !== undefined ? { generation } : {}) };
}

export const remoteBotTabQuery = (chat: string) => ({ surface: "tab" as const, tab: REMOTE_BOT_TAB, conversation: chat });

/**
 * A Bot's chat of a paired Computer drawn as this Mac draws its own Bots' chats (bot-remoto, rule 4):
 * the page of that Computer's helper that draws the Bot's timeline (`tab@<pin>/<chat>/bot-chat`,
 * query `{surface: "tab", tab: "bot-chat", conversation: <chat>}`), placed by the shell at the chat's
 * home for a Bot whose response view is not `full`. A kind of page, never a RemotePanel tab: never
 * in a strip, a menu, a Panoramica tab or a saved panel. Its names follow `bot`'s rules: pin
 * `COMPUTER_ID`, chat `CHAT_ID`, the shell's `#<generation>` a positive safe integer.
 */
export const REMOTE_BOT_CHAT_TAB = "bot-chat";

const REMOTE_BOT_CHAT_SURFACE = /^tab@([^/#]+)\/([^/#]+)\/bot-chat(?:#([1-9][0-9]{0,15}))?$/;

export function remoteBotChatTabSurface(parts: { pin: string; chat: string }): string | null {
  const name = `tab@${parts.pin}/${parts.chat}/${REMOTE_BOT_CHAT_TAB}`;
  return parseRemoteBotChatTabSurface(name) ? name : null;
}

export function parseRemoteBotChatTabSurface(name: string): RemoteBotTabSurface | null {
  const m = REMOTE_BOT_CHAT_SURFACE.exec(name);
  if (!m || !COMPUTER_ID.test(m[1]!) || !CHAT_ID.test(m[2]!)) return null;
  const generation = m[3] ? Number(m[3]) : undefined;
  if (generation !== undefined && !Number.isSafeInteger(generation)) return null;
  return { pin: m[1]!, chat: m[2]!, ...(generation !== undefined ? { generation } : {}) };
}

export const remoteBotChatTabQuery = (chat: string) => ({ surface: "tab" as const, tab: REMOTE_BOT_CHAT_TAB, conversation: chat });

export interface BotCreateSurface {
  pin: string;
  visit: number;
  generation?: number;
}

export function botCreateSurface(parts: { pin: string; visit: number }): string | null {
  if (!Number.isSafeInteger(parts.visit) || parts.visit < 1) return null;
  const name = `bot-create@${parts.pin}/${parts.visit}`;
  return parseBotCreateSurface(name) ? name : null;
}

export function parseBotCreateSurface(name: string): BotCreateSurface | null {
  const m = BOT_CREATE_SURFACE.exec(name);
  if (!m || !COMPUTER_ID.test(m[1]!)) return null;
  const visit = Number(m[2]!);
  if (!Number.isSafeInteger(visit) || visit < 1) return null;
  const generation = m[3] ? Number(m[3]) : undefined;
  if (generation !== undefined && !Number.isSafeInteger(generation)) return null;
  return { pin: m[1]!, visit, ...(generation !== undefined ? { generation } : {}) };
}

export const botCreateQuery = (visit: number) => ({ surface: "bot-create" as const, visit: String(visit) });
