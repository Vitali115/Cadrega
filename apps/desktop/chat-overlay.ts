import {
  WebContentsView,
  ipcMain,
  screen,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron";
import { z } from "zod";
import { checkWebPreferences } from "./check-shield";
import { actor } from "./computer";
import { loadPage } from "./powers";
import { confineAppFrames, holdAppPages } from "./app-frames";
import type { AppHost } from "./app-host";
import { windowBounds } from "./browser-host";

const rectangle = z.object({
  x: z.number().int().min(0).max(10000),
  y: z.number().int().min(0).max(10000),
  width: z.number().int().min(1).max(10000),
  height: z.number().int().min(1).max(10000),
});
const geometrySchema = z.object({
  anchor: z.enum(["center", "right"]),
  width: z.number().min(1).max(10000),
  height: z.number().min(1).max(10000),
  minimized: z.boolean(),
});
const placementSchema = z.object({
  /** Where the chat may float, in the app page's pixels: the tool under the strip
   * (the room), and the whole panel, strip included, that its menus may take.
   * Null while the panel shows no page, or one of the app's menus covers the chat. */
  slot: z
    .object({
      room: rectangle,
      panel: rectangle,
    })
    .nullable(),
  context: z.object({
    conversationId: z.string().uuid().or(z.literal("")),
    directory: z.string().max(8192),
    projects: z.array(z.string().max(8192)).max(500),
    geometry: geometrySchema,
    chats: z
      .array(z.object({ id: z.string().uuid(), title: z.string().max(400) }))
      .max(60),
  }),
});
/** The chat as the other view draws it: its anchor and width, its size now (the
 * card reducing is narrower), how far it was dragged, and whether it needs the
 * room around it: the pointer on it, a menu open, a drag or a landing. */
const sizeSchema = z.object({
  anchor: z.enum(["center", "right"]),
  width: z.number().min(0).max(10000),
  shown: z.number().min(0).max(10000),
  height: z.number().int().min(0).max(10000),
  dx: z.number().min(-10000).max(10000),
  dy: z.number().min(-10000).max(10000),
  expanded: z.boolean(),
});
const draftSchema = z.object({
  key: z.string().min(1).max(200),
  draft: z.unknown().optional(),
});
const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("created"), id: z.string().uuid() }),
  z.object({ type: z.literal("directory"), cwd: z.string().max(8192) }),
  z.object({ type: z.literal("newProject") }),
  z.object({ type: z.literal("shortcut"), key: z.enum(["n", "b", "k", "i"]) }),
  z.object({ type: z.literal("geometry"), geometry: geometrySchema }),
  z.object({ type: z.literal("selectChat"), id: z.string().uuid() }),
  z.object({ type: z.literal("sideChat") }),
  z.object({
    type: z.literal("view"),
    action: z.enum(["full", "left", "right"]),
  }),
]);
type Placement = z.infer<typeof placementSchema>;
const MAX_DRAFTS = 200,
  MAX_DRAFT_BYTES = 2_000_000;

/**
 * The chat over a page. A native page paints above everything the app's own page
 * draws, so the floating chat cannot be one of its elements: it is a second,
 * transparent view of the same app, stacked over the page and no larger than the
 * chat itself. The chat is pinned to the view's bottom-right corner, and the view
 * follows the chat: dragged, widened or reduced, only the view's bounds change.
 * While the pointer is on the chat, a menu is open or the chat moves, the view
 * also takes the panel above and to the left of that corner. It lives in the app's
 * window: in helper mode, which has none, it is never made (the shell's own is to come).
 */
export class ChatOverlay {
  private view?: WebContentsView;
  private ready = false;
  private placement?: Placement;
  private size: z.infer<typeof sizeSchema> | null = null;
  /** Unsent text follows the chat between the two views. */
  private drafts = new Map<string, unknown>();
  /** The chat card as drawn now, in the window's pixels, or null when hidden:
   * the agent's pointer is not drawn over it. */
  card: Electron.Rectangle | null = null;
  /**
   * Another Computer's page shown inside the one window (Windows and Linux, unified-window.ts): it
   * runs the app's whole page, which asks for the floating chat too. Never this window's chat: it is
   * answered with nothing, quietly (a thrown refusal is a stack trace in the log at each call).
   */
  embedded?: (contents: WebContents) => boolean;
  /** The window shows another Computer (unified-window.ts `away`): this machine's chat has no page of its own to float over. */
  suppressed?: () => boolean;
  constructor(
    private host: AppHost,
    private url: string,
    private preload: string,
  ) {}
  get webContents() {
    return this.view?.webContents;
  }
  /** Back above the pages, after one of them joined the window. */
  raise() {
    const root = this.host.window();
    if (this.view && root) root.contentView.addChildView(this.view);
  }
  private create() {
    const root = this.host.window();
    if (this.view || !root) return;
    const view = (this.view = new WebContentsView({
      webPreferences: {
        preload: this.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        transparent: true,
        webviewTag: true,
        ...checkWebPreferences(),
      },
    }));
    view.setBackgroundColor("#00000000");
    view.setVisible(false);
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (event) => event.preventDefault());
    confineAppFrames(wc);
    holdAppPages(wc);
    // A chat that stopped is loaded again; what was being typed is kept here.
    wc.on("render-process-gone", () => {
      this.ready = false;
      this.layout();
      if (!wc.isDestroyed()) wc.reload();
    });
    root.contentView.addChildView(view);
    void loadPage(actor(), wc, this.url, "app", this.url).catch(() => {});
  }
  /** Placed again: the window went to another Computer or came back (main.ts, unified-window.ts `onAway`). */
  relayout() {
    this.layout();
  }
  private layout() {
    const view = this.view,
      root = this.host.window();
    if (!view || !root) return;
    const measured = this.placement?.slot,
      size = this.size;
    if (!measured || !this.ready || !size?.height || !size.shown || this.suppressed?.()) {
      this.card = null;
      return view.setVisible(false);
    }
    // Both pages measure in their own pixels; views are placed in the window's.
    // The chat is drawn at the app's zoom, whatever that is.
    const zoom = root.webContents.getZoomFactor();
    if (Math.abs(view.webContents.getZoomFactor() - zoom) > 0.001)
      view.webContents.setZoomFactor(zoom);
    // The chat's bottom-right corner, where the other view pins it: on its anchor
    // 18 px from the room's edges, plus how far it has been dragged.
    const room = measured.room,
      panel = windowBounds(root, measured.panel),
      right =
        size.anchor === "right"
          ? room.width - 18
          : (room.width + size.width) / 2,
      corner = {
        x: Math.round((room.x + right + size.dx) * zoom),
        y: Math.round((room.y + room.height - 18 + size.dy) * zoom),
      };
    const cardWidth = Math.ceil(size.shown * zoom),
      cardHeight = Math.ceil(size.height * zoom);
    this.card = {
      x: corner.x - cardWidth,
      y: corner.y - cardHeight,
      width: Math.max(1, cardWidth),
      height: Math.max(1, cardHeight),
    };
    let bounds: Electron.Rectangle;
    if (size.expanded) {
      // The room above and to the left of the chat, for its menus, a drag or the
      // chat opening: the corner does not move, so the chat does not either.
      bounds = {
        x: panel.x,
        y: panel.y,
        width: Math.max(1, corner.x - panel.x),
        height: Math.max(1, corner.y - panel.y),
      };
    } else {
      const width = Math.ceil(size.shown * zoom),
        height = Math.ceil(size.height * zoom);
      bounds = {
        x: corner.x - width,
        y: corner.y - height,
        width: Math.max(1, width),
        height: Math.max(1, height),
      };
    }
    const before = view.getBounds();
    if (JSON.stringify(before) !== JSON.stringify(bounds)) {
      view.setBounds(bounds);
      // The page keeps the pointer where it was in the view's own coordinates: a
      // view that grew to the left and up would think the pointer left the chat,
      // and shrink again. Tell it where the pointer really is.
      if (
        (before.x !== bounds.x || before.y !== bounds.y) &&
        root.isVisible()
      ) {
        const cursor = screen.getCursorScreenPoint(),
          content = root.getContentBounds(),
          x = cursor.x - content.x - bounds.x,
          y = cursor.y - content.y - bounds.y;
        if (x >= 0 && y >= 0 && x < bounds.width && y < bounds.height)
          view.webContents.sendInputEvent({ type: "mouseMove", x, y });
      }
    }
    view.setVisible(true);
  }
  private send(channel: string, value: unknown) {
    const wc = this.view?.webContents;
    if (this.ready && wc && !wc.isDestroyed()) wc.send(channel, value);
  }
  /** The chat's context, and the panel whose layout the other view reproduces. */
  private context() {
    const placement = this.placement,
      root = this.host.window();
    return (
      placement && {
        ...placement.context,
        visible: !!placement.slot,
        room: {
          width: placement.slot?.room.width ?? 0,
          height: placement.slot?.room.height ?? 0,
        },
        windowHeight: !root
          ? 0
          : Math.round(
              root.getContentSize()[1]! /
                root.webContents.getZoomFactor(),
            ),
      }
    );
  }
  private sent = "";
  private sendContext(force = false) {
    const value = this.context(),
      key = JSON.stringify(value);
    if (!value || (!force && key === this.sent)) return;
    this.sent = key;
    this.send("chat.context", value);
  }
  /** An embedded Computer's page asking (`embedded`): neither the app's page nor the chat's own. */
  private quiet(event: IpcMainInvokeEvent) {
    return (
      !this.host.owns(event.sender) &&
      event.sender !== this.view?.webContents &&
      !!this.embedded?.(event.sender)
    );
  }
  private from(event: IpcMainInvokeEvent, who: "app" | "chat") {
    const trusted =
      who === "app"
        ? this.host.owns(event.sender)
        : !!this.view && event.sender === this.view.webContents;
    if (!trusted || event.senderFrame !== event.sender.mainFrame)
      throw new Error("Untrusted chat bridge sender");
  }
  installIpc() {
    ipcMain.handle("chat.place", (event, raw) => {
      if (this.quiet(event)) return;
      this.from(event, "app");
      const next = placementSchema.parse(raw),
        previous = this.placement;
      this.placement = next;
      this.create();
      // A chat coming back is measured again before it shows: never at the
      // height of the conversation that was there before.
      if (
        !previous?.slot ||
        previous.context.conversationId !== next.context.conversationId
      )
        this.size = null;
      this.sendContext();
      this.layout();
    });
    ipcMain.handle("chat.ready", (event) => {
      if (this.quiet(event)) return;
      this.from(event, "chat");
      this.ready = true;
      this.size = null;
      for (const [key, draft] of this.drafts)
        this.send("chat.draft", { key, draft });
      this.sendContext(true);
    });
    ipcMain.handle("chat.size", (event, raw) => {
      if (this.quiet(event)) return;
      this.from(event, "chat");
      const size = sizeSchema.parse(raw);
      // The app's page decides what covers the chat: it needs to know how tall.
      if (size.height !== this.size?.height)
        this.host.send("chat.height", size.height);
      this.size = size;
      this.layout();
    });
    ipcMain.handle("chat.emit", (event, raw) => {
      if (this.quiet(event)) return;
      this.from(event, "chat");
      this.host.send("chat.event", eventSchema.parse(raw));
    });
    ipcMain.handle("chat.draft", (event, raw) => {
      if (this.quiet(event)) return;
      const fromChat = event.sender === this.view?.webContents;
      this.from(event, fromChat ? "chat" : "app");
      const { key, draft } = draftSchema.parse(raw);
      this.drafts.delete(key);
      if (
        draft !== undefined &&
        JSON.stringify(draft).length <= MAX_DRAFT_BYTES
      ) {
        this.drafts.set(key, draft);
        if (this.drafts.size > MAX_DRAFTS)
          this.drafts.delete(this.drafts.keys().next().value!);
      }
      const value = { key, draft: this.drafts.get(key) };
      if (fromChat) this.host.send("chat.draft", value);
      else this.send("chat.draft", value);
    });
  }
  close() {
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
    this.view = undefined;
    this.ready = false;
  }
}
