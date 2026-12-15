import { afterEach, expect, it, vi } from "vitest";

/**
 * The native shell's deck (apps/shell/src/pip, `CADREGA_NATIVE_PIP`): with `pip.native` on, what the
 * deck's windows are told (pip.ts `publish`, `cursor`, `setDock`, `setSize`) is said on the shell's
 * socket too, and still to the pill; a card's picture travels only with a number the shell has not
 * had (`rev`); what the shell's deck shows pays for pictures as a deck's page does (pip-budget.ts),
 * and no Electron deck window is made over it (PR 3). Until the shell asks (`CADREGA_NATIVE_PIP=0`
 * never does), the socket hears none of it and the Electron window draws the deck as before.
 */
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
/** The deck's Electron windows made (pip.ts `create`), as logs of what was done to them. */
const windows = vi.hoisted(() => [] as Array<{ destroyed: boolean; visible: boolean; webContents: { id: number } }>);
vi.mock("./check-shield", async (original) => ({
  ...(await original<typeof import("./check-shield")>()),
  configureAuxiliaryWindow() {},
  createWindow() {
    const win = {
      destroyed: false,
      visible: false,
      excludedFromShownWindowsMenu: false,
      webContents: { id: 900 + windows.length, isDestroyed: () => win.destroyed, send() {}, setWindowOpenHandler() {}, on() {} },
      isDestroyed: () => win.destroyed,
      destroy: () => void (win.destroyed = true),
      isVisible: () => win.visible,
      showInactive: () => void (win.visible = true),
      hide: () => void (win.visible = false),
      setIgnoreMouseEvents() {},
      setOpacity() {},
      setBounds() {},
    };
    windows.push(win);
    return win;
  },
}));
vi.mock("./powers", async (original) => ({ ...(await original<typeof import("./powers")>()), loadPage: async () => {} }));
const { ShellHost, PIP_BACKLOG } = await import("./shell-host");
const { PipWindow } = await import("./pip");
type PipCard = import("./browser-host").PipCard;
type CursorEvent = import("./browser-host").CursorEvent;

afterEach(() => {
  vi.restoreAllMocks();
  windows.length = 0;
});

const PAGE = "6f1c2b0e-8a43-4a57-9d43-2f3c4b5a6d7e";
const OTHER = "0b7e9a1c-3d2f-4e5a-8b6c-7d8e9f0a1b2c";
const card = (id: string, rev: number, extra: Partial<PipCard> = {}): PipCard => ({
  id,
  conversationId: "chat-1",
  title: "Esempio",
  url: "https://example.com/",
  image: `data:image/jpeg;base64,PICTURE${rev}`,
  width: 800,
  height: 500,
  at: rev,
  active: rev,
  rev,
  ...extra,
});

function scene(cards: PipCard[] = []) {
  const pill: Array<[string, unknown]> = [];
  const shown: string[][] = [];
  const contents = { isDestroyed: () => false, send: (channel: string, value: unknown) => void pill.push([channel, value]) };
  const pip = new PipWindow(undefined, "http://pip", "preload.cjs", {
    cards: () => cards,
    refresh() {},
    open() {},
    shown: (ids) => void shown.push(ids),
    others: () => [contents as never],
    cursors: () => [],
  });
  const shell = new ShellHost("preload.cjs", async () => true);
  const lines: Array<Record<string, unknown>> = [];
  const inside = shell as unknown as {
    line: (m: unknown) => void;
    receive: (line: string) => void;
    socket?: unknown;
    browser?: unknown;
  };
  inside.line = (m) => void lines.push(m as Record<string, unknown>);
  inside.browser = { pipCards: () => cards };
  shell.setDeck(pip);
  return { pip, shell, inside, lines, pill, shown, hear: (message: unknown) => inside.receive(JSON.stringify(message)) };
}

const types = (lines: Array<Record<string, unknown>>) => lines.map((l) => l.type);

it("says nothing of the deck on the shell's socket while the shell has not asked for it", () => {
  const { pip, lines, pill } = scene();
  pip.publish({ type: "card", card: card(PAGE, 1) });
  pip.cursor({ tabId: PAGE, kind: "move", x: 1, y: 2, animate: true, frame: { width: 800, height: 500 } });
  pip.setDock("pill");
  pip.setSize(300);
  pip.publish({ type: "drop", id: PAGE });
  expect(lines).toEqual([]);
  // The pill hears all of it, as before.
  expect(pill.map(([channel]) => channel)).toEqual(["pip.card", "pip.cursor", "pip.dock", "pip.size", "pip.drop"]);
});

it("turned on, tells the shell everything at once, then each change, the pill hearing the same", () => {
  const waiting = card(PAGE, 3, { pinned: true });
  const { pip, lines, pill, hear } = scene([waiting]);
  hear({ type: "pip.native", on: true });
  expect(types(lines)).toEqual(["pip.state", "pip.card"]);
  const state = lines[0]!;
  expect(state).toMatchObject({ dock: "app", size: 400, cursors: [] });
  // The state's cards carry no picture; the card that follows does, without its data URL's prefix.
  expect((state.cards as PipCard[])[0]).not.toHaveProperty("image");
  expect((state.cards as PipCard[])[0]).toMatchObject({ id: PAGE, rev: 3, pinned: true });
  expect(lines[1]).toMatchObject({ card: { id: PAGE, rev: 3 }, image: "PICTURE3" });
  expect(lines[1]!.card).not.toHaveProperty("image");
  lines.length = 0;
  pill.length = 0;

  // A new card: its picture; the same picture again with new marks (recard, nudge): the marks alone.
  pip.publish({ type: "card", card: card(OTHER, 4) });
  pip.publish({ type: "card", card: card(OTHER, 4, { held: { until: 9 } }) });
  pip.publish({ type: "card", card: card(OTHER, 5) });
  expect(lines.map((l) => l.image)).toEqual(["PICTURE4", undefined, "PICTURE5"]);
  expect(lines[1]).toMatchObject({ type: "pip.card", card: { id: OTHER, rev: 4, held: { until: 9 } } });
  // The pill gets every card whole, as the Electron deck does.
  expect(pill.map(([channel, value]) => [channel, (value as PipCard).image])).toEqual([
    ["pip.card", "data:image/jpeg;base64,PICTURE4"],
    ["pip.card", "data:image/jpeg;base64,PICTURE4"],
    ["pip.card", "data:image/jpeg;base64,PICTURE5"],
  ]);
  lines.length = 0;
  pill.length = 0;

  const pointer: CursorEvent = { tabId: OTHER, kind: "move", x: 10, y: 20, animate: true, frame: { width: 800, height: 500 }, at: 7 };
  pip.cursor(pointer);
  pip.setDock("pill");
  pip.setSize(250);
  pip.publish({ type: "drop", id: OTHER });
  expect(lines).toEqual([
    { type: "pip.cursor", ...pointer },
    { type: "pip.dock", dock: "pill" },
    { type: "pip.size", size: 250 },
    { type: "pip.drop", id: OTHER },
  ]);
  expect(pill.map(([channel]) => channel)).toEqual(["pip.cursor", "pip.dock", "pip.size", "pip.drop"]);
  // Dropped and back with the same number (a helper's card made again): its picture goes again.
  lines.length = 0;
  pip.publish({ type: "card", card: card(OTHER, 5) });
  expect(lines[0]).toMatchObject({ image: "PICTURE5" });
});

it("takes the shell's deck as one more deck: what it shows pays for pictures, its size and dock are the deck's", () => {
  const { pip, lines, pill, shown, hear } = scene();
  hear({ type: "pip.native", on: true });
  hear({ type: "pip.showing", front: PAGE, ids: [PAGE, OTHER] });
  expect(shown).toEqual([[PAGE, OTHER]]);
  expect(pip.place(PAGE)).toBe("front");
  expect(pip.place(OTHER)).toBe("shown");
  hear({ type: "pip.size", size: 320 });
  expect(pip.size).toBe(320);
  expect(pill).toContainEqual(["pip.size", 320]);
  hear({ type: "pip.dock", dock: "pill" });
  expect(pip.dock).toBe("pill");
  expect(pill).toContainEqual(["pip.dock", "pill"]);
  // Off: nothing more on the socket, and what it showed pays for nothing.
  hear({ type: "pip.native", on: false });
  expect(pip.place(PAGE)).toBe("hidden");
  lines.length = 0;
  pip.publish({ type: "card", card: card(PAGE, 9) });
  pip.cursor({ tabId: PAGE, kind: "hide", x: 0, y: 0, animate: false, frame: { width: 1, height: 1 } });
  expect(lines).toEqual([]);
});

it("holds a picture back while the socket has a backlog, and catches it up when it drains", () => {
  const latest = [card(PAGE, 2)];
  const { pip, inside, lines, hear } = scene(latest);
  let drain: (() => void) | undefined;
  inside.socket = { destroyed: false, writableEnded: false, writableLength: PIP_BACKLOG + 1, once: (event: string, fn: () => void) => event === "drain" && (drain = fn) };
  hear({ type: "pip.native", on: true });
  expect(types(lines)).toEqual(["pip.state", "pip.card"]);
  expect(lines[1]).not.toHaveProperty("image");
  // Another capture while it waits: its marks go, its picture waits too.
  latest[0] = card(PAGE, 3);
  pip.publish({ type: "card", card: latest[0] });
  expect(lines[2]).not.toHaveProperty("image");
  lines.length = 0;
  (inside.socket as { writableLength: number }).writableLength = 0;
  drain?.();
  expect(lines).toEqual([expect.objectContaining({ type: "pip.card", image: "PICTURE3", card: expect.objectContaining({ rev: 3 }) })]);
});

it("forgets the shell's deck when the shell asks again (a new shell, a new start): every picture goes again", () => {
  const { lines, hear } = scene([card(PAGE, 1)]);
  hear({ type: "pip.native", on: true });
  hear({ type: "pip.native", on: true });
  expect(lines.filter((l) => l.type === "pip.card").map((l) => l.image)).toEqual(["PICTURE1", "PICTURE1"]);
});

/** The shell's window, in front: in helper mode the Electron deck is a panel over it (pip.ts `create`). */
const FRAME = { x: 100, y: 80, width: 1400, height: 900, active: true };

it("CADREGA_NATIVE_PIP=0 (or a standalone window): a card opens the Electron deck's window, once, as before", () => {
  const { pip, lines, pill } = scene([card(PAGE, 1)]);
  pip.follow(FRAME);
  pip.publish({ type: "card", card: card(PAGE, 1) });
  pip.publish({ type: "card", card: card(OTHER, 2) });
  expect(windows).toHaveLength(1);
  expect(windows[0]!.destroyed).toBe(false);
  // Its page pays for the pictures it shows (pip-budget.ts).
  pip.showingFrom(windows[0]!.webContents.id, { front: PAGE, ids: [PAGE] });
  expect(pip.place(PAGE)).toBe("front");
  expect(lines).toEqual([]);
  expect(pill.map(([channel]) => channel)).toEqual(["pip.card", "pip.card"]);
});

it("with the native deck on, no Electron deck window: the one open goes with its budget, none opens for a card, the pill hears everything", () => {
  const cards = [card(PAGE, 1)];
  const { pip, lines, pill, hear } = scene(cards);
  pip.follow(FRAME);
  // The Electron deck was up before the shell asked (a helper that started first).
  pip.publish({ type: "card", card: cards[0]! });
  expect(windows).toHaveLength(1);
  pip.showingFrom(windows[0]!.webContents.id, { front: PAGE, ids: [PAGE] });
  expect(pip.place(PAGE)).toBe("front");
  hear({ type: "pip.native", on: true });
  expect(windows[0]!.destroyed).toBe(true);
  expect(pip.place(PAGE)).toBe("hidden");
  // Cards, the pointer, the context, the dock and the size: no window opens, the pill hears each.
  pill.length = 0;
  lines.length = 0;
  pip.publish({ type: "card", card: card(OTHER, 2) });
  pip.cursor({ tabId: OTHER, kind: "move", x: 1, y: 2, animate: true, frame: { width: 800, height: 500 } });
  pip.setContext({ conversationId: "", area: { x: 0, y: 0, width: 800, height: 600 }, obstacles: [], presented: false, presentedPage: null, chats: [] });
  pip.setDock("pill");
  pip.setSize(300);
  // Brought back from the pill (`pip.dock("app", show)`): the shell's deck hears it and wakes.
  pip.setDock("app", "");
  pip.publish({ type: "drop", id: OTHER });
  pip.follow({ ...FRAME, x: 120 });
  expect(windows).toHaveLength(1);
  expect(pill.map(([channel]) => channel)).toEqual(["pip.card", "pip.cursor", "pip.context", "pip.dock", "pip.size", "pip.dock", "pip.drop"]);
  expect(types(lines)).toEqual(["pip.card", "pip.cursor", "pip.dock", "pip.size", "pip.dock", "pip.drop"]);
  expect(lines.filter((l) => l.type === "pip.dock").map((l) => l.dock)).toEqual(["pill", "app"]);
  // What the shell's deck shows pays for pictures under its own key.
  hear({ type: "pip.showing", front: PAGE, ids: [PAGE] });
  expect(pip.place(PAGE)).toBe("front");
  // The shell's socket gone (or the fallback): the Electron deck comes back for the cards there are.
  hear({ type: "pip.native", on: false });
  expect(pip.place(PAGE)).toBe("hidden");
  expect(windows).toHaveLength(2);
  expect(windows[1]!.destroyed).toBe(false);
});
