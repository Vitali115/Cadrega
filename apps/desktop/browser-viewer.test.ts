import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { PassThrough, Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BROWSER_DOOR_PATH, BROWSER_STREAM_HEADER, BROWSER_STREAM_REFUSAL, decodePageOpen, type BrowserPageOpen } from "../../packages/contracts/src/browser-door";
import { BROWSER_STREAM_FRAME, BROWSER_STREAM_MAX_MESSAGE, type BrowserFrameHeader } from "../../packages/contracts/src/browser-remote";
import type { ViewedPage } from "./browser-observe";
import {
  aim,
  BrowserViewers,
  doorRoad,
  encodeIn,
  keyOf,
  MOVE_MS,
  phaseOf,
  StreamReader,
  translate,
  type Opened,
  type PictureToPage,
  type ViewerSource,
} from "./browser-viewer";
import { pictureFromPage } from "./browser-viewer-wire";

/**
 * Delivery 3, the window side of a page's stream (browser-viewer.ts): the picture on its own road,
 * acknowledged only once drawn (one in flight), the holder's input on the same stream before the
 * page, aimed through the picture's scale, moves merged to 60 a second and sent before any other
 * event; the roads' failures said; «Salva qui…» whole or nothing.
 */

const ROW = "3f2c1e9a-0b4d-4c8e-9f7a-1d2e3c4b5a69";
const SURFACE = `tab@${"K".repeat(43)}/m1/browser/${ROW}#4`;
const TARGET = { exposure: 4, pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 };

/** A frame message as that Computer's helper writes it. */
function frameBytes(header: BrowserFrameHeader, jpeg = Buffer.from([0xff, 0xd8, 1, 2, 3])) {
  const head = Buffer.from(JSON.stringify(header));
  const body = Buffer.concat([Buffer.alloc(4), head, jpeg]);
  body.writeUInt32BE(head.length, 0);
  const out = Buffer.alloc(5);
  out.writeUInt32BE(1 + body.length, 0);
  out.writeUInt8(BROWSER_STREAM_FRAME, 4);
  return Buffer.concat([out, body]);
}
const header = (stream: string, frameId: number, over: Partial<BrowserFrameHeader> = {}): BrowserFrameHeader => ({
  stream,
  frameId,
  pageId: "p1",
  pageLife: 1,
  document: 2,
  geometry: 1,
  css: { width: 1000, height: 500 },
  image: { width: 1000, height: 500 },
  cursor: null,
  ...over,
});

/** The two ends of a picture's road: the viewer's socket and what that Computer's side reads and writes. */
function roadPair() {
  const toViewer = new PassThrough(),
    fromViewer = new PassThrough();
  const socket = new Duplex({
    allowHalfOpen: false,
    read() {},
    write(chunk, _encoding, done) {
      fromViewer.write(chunk);
      done();
    },
    final(done) {
      fromViewer.end();
      done();
    },
  });
  toViewer.on("data", (chunk) => socket.push(chunk));
  toViewer.on("end", () => socket.push(null));
  const read = new StreamReader();
  const got: unknown[] = [];
  fromViewer.on("data", (chunk: Buffer) => {
    for (const m of read.push(chunk)) if (m.kind === "json") got.push(m.message);
  });
  return { socket, toViewer, got };
}

function fixture(over: { controlling?: boolean; up?: boolean; refuse?: Opened } = {}) {
  let page: ViewedPage | null = { conversationId: "m1", pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 3, controlling: over.controlling ?? true };
  let up = over.up ?? true;
  const listeners = new Set<() => void>();
  const pasted: unknown[] = [];
  const gestures: string[] = [];
  const source: ViewerSource = {
    gestured: (pageId) => void gestures.push(pageId),
    page: (row) => (row === ROW ? page : null),
    commandsUp: () => up,
    onChange: (l) => (listeners.add(l), () => listeners.delete(l)),
    paste: async (conversationId, target) => (pasted.push({ conversationId, target }), null),
  };
  const opens: BrowserPageOpen[] = [];
  const roads: ReturnType<typeof roadPair>[] = [];
  let refuse = over.refuse;
  const road = async (open: BrowserPageOpen): Promise<Opened> => {
    opens.push(open);
    if (refuse) return refuse;
    const pair = roadPair();
    roads.push(pair);
    return { ok: true, socket: pair.socket, head: Buffer.alloc(0), headers: {} };
  };
  let clock = 1000;
  const toShell: Record<string, any>[] = [];
  let context: Record<string, unknown> | undefined = { remoteBrowser: { exposure: 4 } };
  const viewers = new BrowserViewers(source, road, () => clock, undefined, { say: (m) => void toShell.push(m), contextOf: () => context });
  const said: PictureToPage[] = [];
  const send = (m: PictureToPage) => said.push(m);
  return {
    viewers,
    said,
    send,
    opens,
    roads,
    pasted,
    gestures,
    toShell,
    setContext: (next: Record<string, unknown> | undefined) => (context = next),
    tick: (ms: number) => (clock += ms),
    setPage: (next: ViewedPage | null) => ((page = next), listeners.forEach((l) => l())),
    setUp: (next: boolean) => ((up = next), listeners.forEach((l) => l())),
    setRefuse: (next: Opened | undefined) => (refuse = next),
    open: async () => {
      viewers.fromPage(SURFACE, { op: "open", row: ROW, width: 2000, height: 1000 }, send);
      await new Promise((r) => setImmediate(r));
      viewers.fromPage(SURFACE, { op: "box", box: { x: 0, y: 50, width: 500, height: 250 }, css: { width: 1000, height: 500 } }, send);
    },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

afterEach(() => vi.useRealTimers());

describe("the stream's bytes", () => {
  it("reads messages across any cut of their bytes, and refuses one longer than the bound", () => {
    const bytes = Buffer.concat([encodeIn({ t: "ack", frameId: 3 }), frameBytes(header("s", 1)), encodeIn({ t: "size", width: 10, height: 20 })]);
    for (const cut of [1, 3, 5, 17, bytes.length - 1]) {
      const reader = new StreamReader();
      const got = [...reader.push(bytes.subarray(0, cut)), ...reader.push(bytes.subarray(cut))];
      expect(got.map((m) => (m.kind === "json" ? (m.message as { t: string }).t : `frame ${m.header.frameId} ${m.jpeg.length}`))).toEqual(["ack", "frame 1 5", "size"]);
    }
    const long = Buffer.alloc(5);
    long.writeUInt32BE(BROWSER_STREAM_MAX_MESSAGE + 1, 0);
    expect(() => new StreamReader().push(long)).toThrow();
  });
});

describe("the aim, through the picture's scale", () => {
  const box = { x: 100, y: 50, width: 500, height: 250 },
    css = { width: 1000, height: 500 };
  it("inverts the scale inside the picture; the margins aim nowhere, unless a drag goes on", () => {
    expect(aim(100, 50, box, css)).toEqual({ x: 0, y: 0 });
    expect(aim(350, 175, box, css)).toEqual({ x: 500, y: 250 });
    expect(aim(600, 300, box, css)).toEqual({ x: 1000, y: 500 });
    expect(aim(90, 175, box, css)).toBeNull();
    expect(aim(350, 320, box, css)).toBeNull();
    expect(aim(90, 400, box, css, true)).toEqual({ x: 0, y: 500 });
    expect(aim(10, 10, null, css)).toBeNull();
  });

  it("each envelope as the stream's input: buttons, drags, keys, chords, wheel, composition, edits; paste by its own road", () => {
    const move = (x: number, y: number, mods: string[] = []) => ({ type: "surface.input" as const, id: SURFACE, event: { type: "mouseMove", x, y, modifiers: mods } });
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "mouseDown", x: 350, y: 175, button: "left", clickCount: 1, modifiers: ["shift"] } }, box, css, false)).toEqual({
      inputs: [{ kind: "mouse", type: "mouseDown", x: 500, y: 250, button: "left", clickCount: 1, modifiers: ["shift"] }],
      drag: true,
    });
    // A drag leaving the picture follows it to the edge; a hover there is nothing.
    expect(translate(move(700, 175, ["leftButtonDown"]), box, css, true).inputs).toEqual([{ kind: "mouse", type: "mouseMove", x: 1000, y: 250, button: "left", clickCount: 0, modifiers: [] }]);
    expect(translate(move(700, 175), box, css, false).inputs).toEqual([]);
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "mouseUp", x: 700, y: 175, modifiers: [] } }, box, css, true)).toMatchObject({ drag: false, inputs: [{ type: "mouseUp", x: 1000, button: "left" }] });
    // The button the shell says: a drag with the right button keeps it on its moves; a free move has none.
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "mouseDown", x: 350, y: 175, button: "right", clickCount: 1 } }, box, css, false).inputs[0]).toMatchObject({ type: "mouseDown", button: "right" });
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "mouseMove", x: 360, y: 175, button: "right", modifiers: [] } }, box, css, true).inputs[0]).toMatchObject({ type: "mouseMove", button: "right" });
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "mouseMove", x: 360, y: 175, button: "middle", modifiers: ["leftButtonDown"] } }, box, css, true).inputs[0]).toMatchObject({ button: "middle" });
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "mouseMove", x: 360, y: 175, button: "none", modifiers: ["leftButtonDown"] } }, box, css, false).inputs[0]).toMatchObject({ button: "none" });
    // With no button said: Electron's held-button flags.
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "mouseMove", x: 360, y: 175, modifiers: ["middleButtonDown"] } }, box, css, true).inputs[0]).toMatchObject({ button: "middle" });
    // A physical wheel (in steps): forwarded, no phases, the DOM's sign, its modifiers.
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "mouseWheel", x: 350, y: 175, deltaX: 0, deltaY: 120, modifiers: ["shift"] } }, box, css, false).inputs).toEqual([
      { kind: "wheel", x: 500, y: 250, deltaX: -0, deltaY: -120, phase: "none", modifiers: ["shift"] },
    ]);
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "mouseWheel", x: 10, y: 10, deltaY: 120 } }, box, css, false).inputs).toEqual([]);
    // The shell's key names (surfaces.rs `key_code`); a character comes as committed text.
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "rawKeyDown", keyCode: "Enter", modifiers: ["shift"] } }, box, css, false).inputs).toEqual([
      { kind: "key", type: "keyDown", key: "Enter", code: "Enter", keyCode: 13, modifiers: ["shift"], commands: [] },
    ]);
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "keyUp", keyCode: "Left", modifiers: [] } }, box, css, false).inputs[0]).toMatchObject({ key: "ArrowLeft", keyCode: 37, type: "keyUp" });
    expect(translate({ type: "surface.input", id: SURFACE, event: { type: "char", keyCode: "\r", modifiers: [] } }, box, css, false).inputs).toEqual([]);
    expect(keyOf("a")).toEqual(["a", "KeyA", 65]);
    expect(keyOf("F5")).toEqual(["F5", "F5", 116]);
    expect(keyOf("§")).toBeNull();
    // A chord: its bits as names, its editing commands; ⌘V is «Incolla» with this Mac's text.
    expect(translate({ type: "surface.key", id: SURFACE, key: "a", code: "KeyA", keyCode: 65, modifiers: 4 | 8, commands: ["selectAll"] }, box, css, false).inputs).toEqual([
      { kind: "key", type: "keyDown", key: "a", code: "KeyA", keyCode: 65, modifiers: ["meta", "shift"], commands: ["selectAll"] },
      { kind: "key", type: "keyUp", key: "a", code: "KeyA", keyCode: 65, modifiers: ["meta", "shift"], commands: [] },
    ]);
    expect(translate({ type: "surface.key", id: SURFACE, key: "v", code: "KeyV", keyCode: 86, modifiers: 4, commands: ["paste"] }, box, css, false)).toEqual({ inputs: [], paste: true });
    // LB-2: a paste in any spelling is «Incolla», never a key's command (on that Computer it would paste ITS clipboard).
    const chord = (commands: string[]) => translate({ type: "surface.key", id: SURFACE, key: "v", code: "KeyV", keyCode: 86, modifiers: 4, commands }, box, css, false);
    for (const paste of [["Paste"], ["pasteAndMatchStyle"], ["PASTEASPLAINTEXT"], ["moveLeft", "paste"]]) expect(chord(paste), paste.join()).toEqual({ inputs: [], paste: true });
    // Copy and cut by their own road only.
    expect(chord(["Copy"])).toEqual({ inputs: [{ kind: "edit", command: "copy" }] });
    expect(chord(["cut"])).toEqual({ inputs: [{ kind: "edit", command: "cut" }] });
    // Any other command only from the allowlist, compared without regard to case.
    // The contract's list (browser-remote.ts BROWSER_KEY_COMMANDS), in its own spelling, each once.
    expect(chord(["moveLeft", "MOVEWORDRIGHTANDMODIFYSELECTION", "deleteBackward", "selectAll", "insertNewline", "insertBacktab", "undo", "redo"]).inputs[0]).toMatchObject({
      commands: ["moveLeft", "moveWordRightAndModifySelection", "deleteBackward", "selectAll", "insertNewline", "insertBacktab", "undo", "redo"],
    });
    expect(chord(["transpose", "insertNewlineIgnoringFieldEditor", "cancelOperation"]).inputs[0]).toMatchObject({ commands: ["transpose", "insertNewlineIgnoringFieldEditor", "cancelOperation"] });
    expect(chord(["insertText", "yank", "findNext", "openURL"]).inputs[0]).toMatchObject({ kind: "key", commands: [] });
    expect(translate({ type: "surface.edit", id: SURFACE, action: "paste" }, box, css, false)).toEqual({ inputs: [], paste: true });
    expect(translate({ type: "surface.edit", id: SURFACE, action: "copy" }, box, css, false).inputs).toEqual([{ kind: "edit", command: "copy" }]);
    // AppKit's deltas move the content; the stream's are the DOM's.
    expect(translate({ type: "surface.scroll", id: SURFACE, phase: 1, momentum: 0, dx: 2, dy: -30, x: 350, y: 175 }, box, css, false).inputs).toEqual([
      { kind: "wheel", x: 500, y: 250, deltaX: -2, deltaY: 30, phase: "began", modifiers: [] },
    ]);
    expect([phaseOf(2, 0), phaseOf(4, 0), phaseOf(0, 2), phaseOf(0, 0)]).toEqual(["changed", "ended", "momentum", "none"]);
    expect(translate({ type: "surface.compose", id: SURFACE, text: "あ", start: 1, end: 1 }, box, css, false).inputs).toEqual([{ kind: "compose", text: "あ", start: 1, end: 1 }]);
    expect(translate({ type: "surface.commit", id: SURFACE, text: "ciao" }, box, css, false).inputs).toEqual([{ kind: "commit", text: "ciao" }]);
    // A replacement (a suggestion, an accent, a dictation's rewrite) is never flattened into an insertion.
    expect(translate({ type: "surface.commit", id: SURFACE, text: "perché", replace: [0, 6], field: 1, was: "perche" }, box, css, false)).toEqual({ inputs: [], refused: "replace" });
    expect(translate({ type: "surface.compose", id: SURFACE, text: "è", start: 1, end: 1, replace: [4, 5] }, box, css, false)).toEqual({ inputs: [], refused: "replace" });
    expect(translate({ type: "surface.commit", id: SURFACE, text: "x", of: "y" } as never, box, css, false)).toEqual({ inputs: [], refused: "replace" });
  });
});

describe("a viewer's picture and its input", () => {
  it("opens the picture of the row's page at the size shown; each frame to the page, acknowledged only once drawn", async () => {
    const f = fixture();
    await f.open();
    expect(f.opens).toEqual([{ mode: "picture", stream: expect.any(String), conversationId: "m1", pageId: "p1", pageLife: 1, width: 2000, height: 1000 }]);
    expect(f.said).toContainEqual({ t: "road", road: "open" });
    const stream = f.opens[0]!.stream;
    f.roads[0]!.toViewer.write(frameBytes(header(stream, 1)));
    await flush();
    expect(f.said.filter((m) => m.t === "frame")).toHaveLength(1);
    // An ack for another frame, or twice: nothing.
    f.viewers.fromPage(SURFACE, { op: "ack", frameId: 9 }, f.send);
    f.viewers.fromPage(SURFACE, { op: "ack", frameId: 1 }, f.send);
    f.viewers.fromPage(SURFACE, { op: "ack", frameId: 1 }, f.send);
    f.viewers.fromPage(SURFACE, { op: "size", width: 800, height: 400 }, f.send);
    await flush();
    expect(f.roads[0]!.got).toEqual([
      { t: "ack", frameId: 1 },
      { t: "size", width: 800, height: 400 },
    ]);
    // A frame of another stream or page is not this viewer's.
    f.roads[0]!.toViewer.write(frameBytes(header("other", 2)));
    f.roads[0]!.toViewer.write(frameBytes(header(stream, 3, { pageId: "p9" })));
    await flush();
    expect(f.said.filter((m) => m.t === "frame")).toHaveLength(1);
    expect(f.viewers.measures(SURFACE)).toMatchObject({ road: "open", presented: 1, lastFrame: 1 });
  });

  it("several frames at the page at once (that Computer's window on a slow road): each acknowledged on, cumulatively; `presented` and `fps` count only the frames drawn", async () => {
    const f = fixture();
    await f.open();
    const stream = f.opens[0]!.stream;
    // Two frames before the first acknowledgement.
    f.roads[0]!.toViewer.write(frameBytes(header(stream, 1)));
    f.roads[0]!.toViewer.write(frameBytes(header(stream, 2)));
    f.roads[0]!.toViewer.write(frameBytes(header(stream, 3)));
    await flush();
    expect(f.said.filter((m) => m.t === "frame")).toHaveLength(3);
    // The page skipped 2 for 3 (acknowledged at once), then drew 1 and 3.
    f.viewers.fromPage(SURFACE, { op: "ack", frameId: 2, skipped: true }, f.send);
    f.viewers.fromPage(SURFACE, { op: "ack", frameId: 1 }, f.send);
    f.viewers.fromPage(SURFACE, { op: "ack", frameId: 3 }, f.send);
    // Twice, or a frame never given to the page: nothing.
    f.viewers.fromPage(SURFACE, { op: "ack", frameId: 3 }, f.send);
    f.viewers.fromPage(SURFACE, { op: "ack", frameId: 7 }, f.send);
    await flush();
    // 2 acknowledges 1 there too (cumulative): 1's own adds nothing on the stream.
    expect(f.roads[0]!.got).toEqual([
      { t: "ack", frameId: 2 },
      { t: "ack", frameId: 3 },
    ]);
    // Received 3 (5 bytes each), skipped 1, drawn 2: the reader on this Mac's side alone (no check variable on that Computer).
    expect(f.viewers.measures(SURFACE)).toMatchObject({ presented: 2, lastFrame: 3, fps: 1, received: 3, skipped: 1, frameBytesP50: 5, bytesPerSecond: 8 });
    expect(pictureFromPage({ op: "ack", frameId: 2, skipped: true })).toEqual({ op: "ack", frameId: 2, skipped: true });
  });

  it("watching: the input is the page's (its click says «Prendi il controllo»); holding: sent on, numbered, its target as aimed", async () => {
    const watching = fixture({ controlling: false });
    await watching.open();
    expect(watching.viewers.input(SURFACE, { type: "surface.input", id: SURFACE, event: { type: "mouseDown", x: 10, y: 60 }, browserTarget: TARGET })).toBe(false);
    const f = fixture();
    await f.open();
    // An envelope with no target is not the holder's input.
    expect(f.viewers.input(SURFACE, { type: "surface.input", id: SURFACE, event: { type: "mouseDown", x: 10, y: 60 } })).toBe(false);
    expect(f.viewers.input(SURFACE, { type: "surface.input", id: SURFACE, event: { type: "mouseDown", x: 250, y: 175, clickCount: 1 }, browserTarget: TARGET })).toBe(true);
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "ok", browserTarget: TARGET })).toBe(true);
    await flush();
    const { exposure: _e, ...wire } = TARGET;
    expect(f.roads[0]!.got).toEqual([
      { t: "input", seq: 1, target: wire, input: { kind: "mouse", type: "mouseDown", x: 500, y: 250, button: "left", clickCount: 1, modifiers: [] } },
      { t: "input", seq: 2, target: wire, input: { kind: "commit", text: "ok" } },
    ]);
    // Made in another visit of this surface (A→B→A, the surface kept): dropped and said, never sent;
    // the visit is the context's (`remoteBrowser.exposure`, else the panel's), never the surface's name.
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "x", browserTarget: TARGET }, { remoteBrowser: { exposure: 5 } })).toBe(true);
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "x", browserTarget: TARGET }, { remotePanel: { owner: "m1", exposure: 7, executionId: null } })).toBe(true);
    await flush();
    expect(f.roads[0]!.got).toHaveLength(2);
    expect(f.said.filter((m) => m.t === "dropped")).toEqual([
      { t: "dropped", refused: "stale" },
      { t: "dropped", refused: "stale" },
    ]);
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "y", browserTarget: TARGET }, { remoteBrowser: { exposure: 4 }, remotePanel: { exposure: 9 } })).toBe(true);
    await flush();
    expect(f.roads[0]!.got).toHaveLength(3);
    // A replacement reaching the stream: nothing sent, said in place.
    const before = f.roads[0]!.got.length;
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "perché", replace: [0, 6], browserTarget: TARGET }, { remoteBrowser: { exposure: 4 } })).toBe(true);
    await flush();
    expect(f.roads[0]!.got).toHaveLength(before);
    expect(f.said.at(-1)).toEqual({ t: "dropped", refused: "replace" });
    // Aimed at another page, or another life of it, than the stream shows now: dropped and said (the mini refuses it too).
    const sent = f.roads[0]!.got.length;
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "z", browserTarget: { ...TARGET, pageId: "p2" } }, { remoteBrowser: { exposure: 4 } })).toBe(true);
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "z", browserTarget: { ...TARGET, pageLife: 2 } }, { remoteBrowser: { exposure: 4 } })).toBe(true);
    await flush();
    expect(f.roads[0]!.got).toHaveLength(sent);
    expect(f.said.slice(-2)).toEqual([
      { t: "dropped", refused: "stale" },
      { t: "dropped", refused: "stale" },
    ]);
    // ⌘V: this Mac's clipboard text by «Incolla», with the target as aimed.
    f.viewers.input(SURFACE, { type: "surface.key", id: SURFACE, key: "v", code: "KeyV", keyCode: 86, modifiers: 4, commands: ["paste"], browserTarget: TARGET }, { remoteBrowser: { exposure: 4 } });
    await flush();
    expect(f.pasted).toEqual([{ conversationId: "m1", target: wire }]);
    expect(f.viewers.measures(SURFACE)!.sendP95).not.toBeNull();
    // This window's own press there counted as a gesture (a copy it then reports may reach this Mac's clipboard); text is not one.
    expect(f.gestures).toEqual(["p1"]);
    f.viewers.input(SURFACE, { type: "surface.edit", id: SURFACE, action: "copy", browserTarget: TARGET }, { remoteBrowser: { exposure: 4 } });
    f.viewers.input(SURFACE, { type: "surface.key", id: SURFACE, key: "x", code: "KeyX", keyCode: 88, modifiers: 4, commands: ["cut"], browserTarget: TARGET }, { remoteBrowser: { exposure: 4 } });
    expect(f.gestures).toEqual(["p1", "p1", "p1"]);
  });

  it("merges consecutive moves to 60 a second; the last one goes before any other event", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = fixture();
    await f.open();
    const move = (x: number, mods: string[] = []) =>
      f.viewers.input(SURFACE, { type: "surface.input", id: SURFACE, event: { type: "mouseMove", x, y: 100, modifiers: mods }, browserTarget: TARGET });
    move(10); // sent at once (none sent for longer than the interval)
    f.tick(2);
    move(20);
    f.tick(2);
    move(30); // merged with the one before
    await flush();
    expect(f.roads[0]!.got.map((m) => (m as { input: { x: number } }).input.x)).toEqual([20]);
    f.tick(MOVE_MS);
    vi.advanceTimersByTime(MOVE_MS);
    await flush();
    expect(f.roads[0]!.got.map((m) => (m as { input: { x: number } }).input.x)).toEqual([20, 60]);
    // A move waiting goes before a press.
    f.tick(1);
    move(40);
    f.viewers.input(SURFACE, { type: "surface.input", id: SURFACE, event: { type: "mouseDown", x: 50, y: 100 }, browserTarget: TARGET });
    await flush();
    expect(f.roads[0]!.got.slice(2).map((m) => (m as { input: { type: string; x: number } }).input).map((i) => `${i.type} ${i.x}`)).toEqual(["mouseMove 80", "mouseDown 100"]);
    // Other buttons or modifiers: not merged with what waits.
    f.tick(1);
    move(60);
    move(70, ["shift"]);
    await flush();
    expect(f.roads[0]!.got.slice(4).map((m) => (m as { input: { x: number; modifiers: string[] } }).input).map((i) => `${i.x} ${i.modifiers}`)).toEqual(["120 "]);
    const seqs = f.roads[0]!.got.map((m) => (m as { seq: number }).seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
  });

  it("the picture's road down: «Immagine interrotta», the input suspended, the road tried again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = fixture();
    await f.open();
    f.roads[0]!.toViewer.end();
    await flush();
    await flush();
    expect(f.said.at(-1)).toEqual({ t: "road", road: "interrupted" });
    // The holder's input, taken and not sent: the page shows why.
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "x", browserTarget: TARGET })).toBe(true);
    // After 1 s (the core's rule: 1 s doubling to 30 s, back to 1 s once a frame came).
    vi.advanceTimersByTime(900);
    await flush();
    expect(f.opens).toHaveLength(1);
    vi.advanceTimersByTime(200);
    await flush();
    expect(f.opens).toHaveLength(2);
    expect(f.said.at(-1)).toEqual({ t: "road", road: "open" });
    // Down again with no frame delivered: 2 s now.
    f.roads[1]!.toViewer.end();
    await flush();
    await flush();
    vi.advanceTimersByTime(1100);
    await flush();
    expect(f.opens).toHaveLength(2);
    vi.advanceTimersByTime(1000);
    await flush();
    expect(f.opens).toHaveLength(3);
  });

  it("an end said by that Computer closes it with its reason; no retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = fixture();
    await f.open();
    f.roads[0]!.toViewer.write(encodeEnd("off"));
    await flush();
    expect(f.said.at(-1)).toEqual({ t: "road", road: "closed", reason: "off" });
    vi.advanceTimersByTime(10_000);
    expect(f.opens).toHaveLength(1);
  });

  it("the commands' session down closes picture and input; a new life of the page, a stream of its own", async () => {
    const f = fixture();
    await f.open();
    f.setUp(false);
    await flush();
    expect(f.said.at(-1)).toEqual({ t: "road", road: "closed", reason: "commands" });
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "x", browserTarget: TARGET })).toBe(true);
    // Back, read again: the picture is asked again.
    f.setUp(true);
    await flush();
    expect(f.opens).toHaveLength(2);
    f.setPage({ conversationId: "m1", pageId: "p1", pageLife: 2, document: 0, geometry: 0, controlGeneration: 4, controlling: true });
    await flush();
    expect(f.opens.map((o) => (o as { pageLife: number }).pageLife)).toEqual([1, 1, 2]);
    // The page gone: closed, said.
    f.setPage(null);
    await flush();
    expect(f.said.at(-1)).toEqual({ t: "road", road: "closed", reason: "gone" });
  });

  it("refused: busy and unavailable tried again later, the switch off waits for that Computer's word", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const busy = fixture({ refuse: { ok: false, status: 403, code: "busy" } });
    await busy.open();
    expect(busy.said.at(-1)).toEqual({ t: "road", road: "refused", reason: "busy" });
    // Busy: not before 5 s.
    vi.advanceTimersByTime(4900);
    await flush();
    expect(busy.opens).toHaveLength(1);
    vi.advanceTimersByTime(200);
    await flush();
    expect(busy.opens).toHaveLength(2);
    const off = fixture({ refuse: { ok: false, status: 403, code: "off" } });
    await off.open();
    vi.advanceTimersByTime(60_000);
    await flush();
    expect(off.opens).toHaveLength(1);
    // That Computer says something new of the page: asked again.
    off.setRefuse(undefined);
    off.setPage({ conversationId: "m1", pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 4, controlling: true });
    await flush();
    expect(off.opens).toHaveLength(2);
  });

  it("closed by the page (a card, the pause), its stream ends; the page gone, nothing kept", async () => {
    const f = fixture();
    await f.open();
    let ended = false;
    f.roads[0]!.socket.on("finish", () => (ended = true));
    f.viewers.fromPage(SURFACE, { op: "close" }, f.send);
    await flush();
    expect(ended).toBe(true);
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "x", browserTarget: TARGET })).toBe(true);
    f.viewers.gone(SURFACE);
    expect(f.viewers.measures(SURFACE)).toBeNull();
    expect(f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "x", browserTarget: TARGET })).toBe(false);
  });
});

function encodeEnd(reason: string) {
  const body = Buffer.from(JSON.stringify({ t: "end", reason }));
  const out = Buffer.alloc(5);
  out.writeUInt32BE(1 + body.length, 0);
  out.writeUInt8(1, 4);
  return Buffer.concat([out, body]);
}

describe("the window's door road", () => {
  it("an HTTP/1.1 upgrade on the door's path, with its token and the opening; a refusal read from its header", async () => {
    const seen: IncomingMessage[] = [];
    const server = createServer((request, response) => {
      seen.push(request);
      response.writeHead(403, { [BROWSER_STREAM_REFUSAL]: "off" }).end();
    });
    server.on("upgrade", (request: IncomingMessage, socket: Socket) => {
      seen.push(request);
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: cadrega-page\r\n\r\n");
      socket.write(encodeIn({ t: "ack", frameId: 0 }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const open: BrowserPageOpen = { mode: "picture", stream: "0f2c1e9a-0b4d-4c8e-9f7a-1d2e3c4b5a69", conversationId: "m1", pageId: "p1", pageLife: 1, width: 10, height: 10 };
    const opened = await doorRoad(url, "secret")(open);
    expect(opened.ok).toBe(true);
    expect(seen[0]!.url).toBe(BROWSER_DOOR_PATH);
    expect(seen[0]!.headers.upgrade).toBe("cadrega-page");
    expect(seen[0]!.headers.authorization).toBe("Bearer secret");
    expect(decodePageOpen(seen[0]!.headers[BROWSER_STREAM_HEADER])).toEqual(open);
    if (opened.ok) {
      const first = opened.head.length ? opened.head : await new Promise<Buffer>((r) => opened.socket.once("data", r));
      expect(new StreamReader().push(first)).toEqual([{ kind: "json", message: { t: "ack", frameId: 0 } }]);
      opened.socket.destroy();
    }
    // A plain answer: refused, its code from the header.
    server.removeAllListeners("upgrade");
    server.on("upgrade", (_request: IncomingMessage, socket: Socket) => {
      socket.end(`HTTP/1.1 403 Forbidden\r\n${BROWSER_STREAM_REFUSAL}: off\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    });
    expect(await doorRoad(url, "secret")(open)).toMatchObject({ ok: false, code: "off", status: 403 });
    // The door's own refusals by their status: an older Computer, a wrong token.
    server.removeAllListeners("upgrade");
    server.on("upgrade", (_request: IncomingMessage, socket: Socket) => socket.end("HTTP/1.1 426 Upgrade Required\r\nContent-Length: 0\r\n\r\n"));
    expect(await doorRoad(url, "secret")(open)).toMatchObject({ ok: false, code: "old", status: 426 });
    server.removeAllListeners("upgrade");
    server.on("upgrade", (_request: IncomingMessage, socket: Socket) => socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n"));
    expect(await doorRoad(url, "wrong")(open)).toMatchObject({ ok: false, code: "token", status: 401 });
    server.close();
    expect(await doorRoad("http://127.0.0.1:1", "t", 500)(open)).toMatchObject({ ok: false, code: "unavailable" });
  });
});

describe("the page's road", () => {
  it("takes only the page's words it knows", () => {
    expect(pictureFromPage({ op: "open", row: ROW, width: 10, height: 10 })).toEqual({ op: "open", row: ROW, width: 10, height: 10 });
    expect(pictureFromPage({ op: "open", row: "../x", width: 10, height: 10 })).toBeNull();
    expect(pictureFromPage({ op: "ack", frameId: -1 })).toBeNull();
    expect(pictureFromPage({ op: "eval", code: "x" })).toBeNull();
  });
});

describe("the held page's field and caret, and replacements (the IME road)", () => {
  const field = (over: Record<string, unknown> = {}) => ({ element: 7, text: "perche ", offset: 0, start: 6, end: 6, backward: false, caret: { x: 100, y: 20, width: 2, height: 16 }, ...over });
  const say = (f: ReturnType<typeof fixture>, message: Record<string, unknown>) => f.roads.at(-1)!.toViewer.write(encodeIn(message as never));
  const wire = { pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 };

  it("that Computer's field reaches the shell as surface.field for the viewer: scaled into the picture, the aimable frame and hold named, the shell's last edit processed", async () => {
    const f = fixture();
    await f.open();
    // The shell's commit 11 goes as the stream's input 1; the field says input 1 was processed.
    f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "perche", seq: 11, browserTarget: TARGET }, { remoteBrowser: { exposure: 4 } });
    say(f, { t: "field", document: 2, geometry: 1, applied: 1, field: field() });
    await flush();
    expect(f.toShell).toEqual([
      { type: "surface.field", id: SURFACE, seq: 11, field: { ...field(), caret: [50, 60, 1, 8] }, browserTarget: { exposure: 4, ...wire } },
    ]);
    // No field there: said as none, for the same frame and hold.
    say(f, { t: "field", document: 2, geometry: 1, applied: 1, field: null });
    await flush();
    expect(f.toShell.at(-1)).toEqual({ type: "surface.field", id: SURFACE, seq: 11, field: null, browserTarget: { exposure: 4, ...wire } });
  });

  it("nothing of a field is shown, or a caret asked, for a window that only watches or with no visit known", async () => {
    const watching = fixture({ controlling: false });
    await watching.open();
    say(watching, { t: "field", document: 2, geometry: 1, applied: 0, field: field() });
    await flush();
    expect(watching.toShell).toEqual([]);
    expect(watching.viewers.caret(SURFACE, {})).toBe(true);
    await flush();
    expect(watching.toShell).toEqual([]);
    expect(watching.roads[0]!.got).toEqual([]);
    const unknown = fixture();
    unknown.setContext({});
    await unknown.open();
    say(unknown, { t: "field", document: 2, geometry: 1, applied: 0, field: field() });
    await flush();
    expect(unknown.toShell).toEqual([]);
  });

  it("the caret: asked of that Computer, answered as surface.caret scaled into the picture; before any field, no caret", async () => {
    const f = fixture();
    await f.open();
    expect(f.viewers.caret(SURFACE, { composition: { length: 2, caret: 1 } })).toBe(true);
    await flush();
    expect(f.toShell).toEqual([{ type: "surface.caret", id: SURFACE, rect: null, browserTarget: { exposure: 4, ...wire } }]);
    expect(f.roads[0]!.got).toEqual([]);
    say(f, { t: "field", document: 2, geometry: 1, applied: 0, field: field() });
    await flush();
    f.viewers.caret(SURFACE, { composition: { length: 2, caret: 1 } });
    await flush();
    expect(f.roads[0]!.got.at(-1)).toEqual({ t: "caret", ask: 1, composition: { length: 2, caret: 1 } });
    say(f, { t: "caret", ask: 1, rect: { x: 100, y: 20, width: 2, height: 16 }, chars: [{ x: 100, y: 20, width: 8, height: 16 }, { x: 108, y: 20, width: 8, height: 16 }] });
    // An answer to an older ask: not taken.
    say(f, { t: "caret", ask: 0, rect: { x: 0, y: 0, width: 1, height: 1 } });
    await flush();
    expect(f.toShell.at(-1)).toEqual({ type: "surface.caret", id: SURFACE, rect: [50, 60, 1, 8], chars: [[50, 60, 4, 8], [54, 60, 4, 8]], browserTarget: { exposure: 4, ...wire } });
    // A surface that is no viewer: the page's own way.
    expect(f.viewers.caret("composer", {})).toBe(false);
  });

  it("a replacement goes on with its range, field and text once that Computer said the field; before, dropped and said; its refusal said in place", async () => {
    const f = fixture();
    await f.open();
    const replace = { type: "surface.commit" as const, id: SURFACE, text: "perché", replace: [0, 6] as [number, number], field: 7, was: "perche", seq: 12, browserTarget: TARGET };
    f.viewers.input(SURFACE, replace, { remoteBrowser: { exposure: 4 } });
    await flush();
    expect(f.roads[0]!.got).toEqual([]);
    expect(f.said.at(-1)).toEqual({ t: "dropped", refused: "replace" });
    say(f, { t: "field", document: 2, geometry: 1, applied: 0, field: field() });
    await flush();
    f.viewers.input(SURFACE, replace, { remoteBrowser: { exposure: 4 } });
    f.viewers.input(SURFACE, { type: "surface.compose", id: SURFACE, text: "è", start: 1, end: 1, replace: [4, 5], field: 7, was: "e", browserTarget: TARGET }, { remoteBrowser: { exposure: 4 } });
    await flush();
    expect(f.roads[0]!.got.map((m) => (m as { input: unknown }).input)).toEqual([
      { kind: "commit", text: "perché", replace: [0, 6], field: 7, was: "perche" },
      { kind: "compose", text: "è", start: 1, end: 1, replace: [4, 5], field: 7, was: "e" },
    ]);
    // That Computer found the field or its text changed: said, nothing inserted.
    say(f, { t: "dropped", seq: 1, refused: "field" });
    await flush();
    expect(f.said.at(-1)).toEqual({ t: "dropped", refused: "field" });
    // A field said for another document does not stand for this one.
    say(f, { t: "field", document: 3, geometry: 1, applied: 2, field: field() });
    await flush();
    f.viewers.input(SURFACE, replace, { remoteBrowser: { exposure: 4 } });
    await flush();
    expect(f.said.at(-1)).toEqual({ t: "dropped", refused: "replace" });
  });
});

describe("the mini's side complete: secrets, the hold's end, the field again, one refusal per composition, the chooser, overrun", () => {
  const field = (over: Record<string, unknown> = {}) => ({ element: 7, text: "perche ", offset: 0, start: 6, end: 6, backward: false, caret: { x: 100, y: 20, width: 2, height: 16 }, ...over });
  const say = (f: ReturnType<typeof fixture>, message: Record<string, unknown>) => f.roads.at(-1)!.toViewer.write(encodeIn(message as never));
  const target = { exposure: 4, pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 };

  it("a password field is passed on as it comes, named and empty; the hold's end clears it once for the frame it was said for", async () => {
    const f = fixture();
    await f.open();
    say(f, { t: "field", document: 2, geometry: 1, applied: -1, field: field({ text: "", secret: true }) });
    await flush();
    expect(f.toShell.at(-1)).toMatchObject({ type: "surface.field", seq: 0, field: { element: 7, text: "", secret: true }, browserTarget: target });
    // The hold ends here: the mini says field null once; the shell is told for the frame it last heard.
    f.setPage({ conversationId: "m1", pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 4, controlling: false });
    say(f, { t: "field", document: 2, geometry: 1, applied: -1, field: null });
    await flush();
    expect(f.toShell.at(-1)).toEqual({ type: "surface.field", id: SURFACE, seq: 0, field: null, browserTarget: target });
  });

  it("the field is said again once a frame of the visit is presented, and at focus", async () => {
    const f = fixture();
    await f.open();
    say(f, { t: "field", document: 2, geometry: 1, applied: -1, field: field() });
    await flush();
    const first = f.toShell.length;
    f.viewers.sayField(SURFACE);
    expect(f.toShell.length).toBe(first + 1);
    expect(f.toShell.at(-1)).toEqual(f.toShell[first - 1]);
    // No field known: nothing to say again.
    const none = fixture();
    await none.open();
    none.viewers.sayField(SURFACE);
    expect(none.toShell).toEqual([]);
  });

  it("a composition over a range refused there is said once, up to its commit or cancel; the same for one refused here", async () => {
    const f = fixture();
    await f.open();
    say(f, { t: "field", document: 2, geometry: 1, applied: -1, field: field() });
    await flush();
    const compose = (text: string) => f.viewers.input(SURFACE, { type: "surface.compose", id: SURFACE, text, start: 1, end: 1, replace: [4, 5], field: 7, was: "e", browserTarget: TARGET }, { remoteBrowser: { exposure: 4 } });
    compose("è");
    compose("èe");
    for (const seq of [1, 2]) say(f, { t: "dropped", seq, refused: "field" });
    await flush();
    expect(f.said.filter((m) => m.t === "dropped" && m.refused === "field")).toHaveLength(1);
    // Its commit ends it: the next composition's refusal is said again.
    f.viewers.input(SURFACE, { type: "surface.commit", id: SURFACE, text: "è", browserTarget: TARGET }, { remoteBrowser: { exposure: 4 } });
    compose("a");
    say(f, { t: "dropped", seq: 4, refused: "field" });
    await flush();
    expect(f.said.filter((m) => m.t === "dropped" && m.refused === "field")).toHaveLength(2);
    // Refused here (no field said yet on a new stream): once per composition too.
    const here = fixture();
    await here.open();
    for (const text of ["a", "ab", "abc"])
      here.viewers.input(SURFACE, { type: "surface.compose", id: SURFACE, text, start: 1, end: 1, replace: [0, 1], browserTarget: TARGET }, { remoteBrowser: { exposure: 4 } });
    expect(here.said.filter((m) => m.t === "dropped")).toEqual([{ t: "dropped", refused: "replace" }]);
  });

  it("the page's file chooser there is said in place; overrun ends the stream, said, opened again by the retry rule", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = fixture();
    await f.open();
    say(f, { t: "chooser", multiple: true });
    await flush();
    expect(f.said.at(-1)).toEqual({ t: "chooser", multiple: true });
    say(f, { t: "end", reason: "overrun" });
    await flush();
    expect(f.said.at(-1)).toEqual({ t: "road", road: "closed", reason: "overrun" });
    expect(f.opens).toHaveLength(1);
    vi.advanceTimersByTime(1100);
    await flush();
    expect(f.opens).toHaveLength(2);
  });
});

describe("the mini's own copy trail", () => {
  it("is kept from its stream, its numbers only, for the scenes' reader", async () => {
    const f = fixture();
    await f.open();
    f.roads[0]!.toViewer.write(encodeIn({ t: "copyTrail", installed: 1, heard: 2, read: 2, matched: 1, offered: 1, text: "never", nested: { a: 1 } } as never));
    await flush();
    expect(f.viewers.measures(SURFACE)!.miniCopy).toEqual({ installed: 1, heard: 2, read: 2, matched: 1, offered: 1 });
    expect(f.viewers.measures(SURFACE)!.clipboard).toBe("system");
  });
});

describe("the waiting words' two controls, on the helper's side", () => {
  it("«Riprova» opens the picture's road again from the first wait; «Ricarica» reloads there only while holding", async () => {
    const f = fixture();
    await f.open();
    f.viewers.fromPage(SURFACE, { op: "retry" }, f.send);
    await flush();
    expect(f.opens).toHaveLength(2);
    expect(f.said.at(-1)).toEqual({ t: "road", road: "open" });
    const reloads: string[] = [];
    const watching = fixture({ controlling: false });
    await watching.open();
    (watching as unknown as { viewers: { source: { reload?: (row: string) => Promise<unknown> } } }).viewers.source.reload = async (row) => void reloads.push(`watching ${row}`);
    watching.viewers.fromPage(SURFACE, { op: "reload" }, watching.send);
    (f as unknown as { viewers: { source: { reload?: (row: string) => Promise<unknown> } } }).viewers.source.reload = async (row) => void reloads.push(`holding ${row}`);
    f.viewers.fromPage(SURFACE, { op: "reload" }, f.send);
    expect(reloads).toEqual([`holding ${ROW}`]);
  });
});
