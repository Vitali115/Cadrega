import { chmodSync, mkdtempSync, statSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { StreamDecoder, encodeJson } from "../../packages/browser/src/stream-codec";
import type { BrowserRemoteRefusal } from "../../packages/contracts/src/browser-remote";
import { BrowserStreams, INBOX_MAX, SOCKET_PATH_MAX, STILL, socketPlace, type StreamPage } from "./browser-stream";

/**
 * Delivery 3, the picture of one tab for one viewer and its input, over the helper's own socket: the
 * socket owner-only; a first line without the live token closed with no answer; frames from the
 * page's screencast at the viewer's size, paced by acks; input checked here on every event (stale:
 * dropped and said); the switch off and a window gone end the streams; the page kept rendering only
 * while watched.
 */
const A = { computer: "A".repeat(43), window: "w1" };
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x90, 0x02, 0x80, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function fakePage() {
  const calls: [string, unknown][] = [];
  const expects: unknown[] = [];
  const edits: string[] = [];
  let listener: ((m: string, p: any) => void) | null = null;
  let visible = 0;
  // A page that stops answering its input (a long task of its own) until let go.
  let gate: Promise<void> | null = null;
  const page: StreamPage = {
    id: "p1",
    life: 1,
    document: 2 as number,
    geometry: () => 1,
    cursor: () => ({ x: 5, y: 6 }),
    cdp: {
      send: async (method, params) => {
        calls.push([method, params]);
        if (gate && method.startsWith("Input.")) await gate;
        // What Chromium answers to the copy watch's setting (the main frame, its world, the watch run).
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 70 + page.document };
        if (method === "Runtime.evaluate") return { result: { value: true } };
      },
      on: (l) => {
        listener = l;
        return () => (listener = null);
      },
    },
    visible: { hold: () => void visible++, release: () => void visible-- },
    expect: (e) => void expects.push(e),
    edit: (c) => void edits.push(c),
  };
  const frame = (sessionId: number) => listener?.("Page.screencastFrame", { data: jpeg.toString("base64"), metadata: { deviceWidth: 1280, deviceHeight: 800 }, sessionId });
  const stall = () => {
    let go!: () => void;
    gate = new Promise<void>((r) => (go = r));
    return () => {
      gate = null;
      go();
    };
  };
  return { page, calls, expects, edits, frame, stall, visible: () => visible, listening: () => !!listener, get listener() { return listener; } };
}

const opened: { streams: BrowserStreams; sockets: Socket[] }[] = [];
afterEach(async () => {
  for (const o of opened.splice(0)) {
    for (const s of o.sockets) s.destroy();
    await o.streams.close();
  }
});

async function fixture(options: { refuse?: BrowserRemoteRefusal | null; on?: boolean } = {}) {
  const fake = fakePage();
  let clipboard = "prima";
  const copied: string[] = [];
  let on = options.on ?? true;
  let holder: { computer: string; window: string } | null = null;
  const streams = new BrowserStreams({
    page: (id) => (id === "p1" ? fake.page : undefined),
    enabled: () => on,
    check: () => options.refuse ?? null,
    clipboard: () => clipboard,
    copied: (_page, text) => void copied.push(text),
    shrink: (j) => j,
    holder: () => holder,
  });
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "bs-"));
  const where = await streams.listen(join(dir, "streams"));
  const sockets: Socket[] = [];
  opened.push({ streams, sockets });
  const connect = async (first: string) => {
    const socket = createConnection(where.socket);
    sockets.push(socket);
    await new Promise((r) => socket.once("connect", r));
    const decoder = new StreamDecoder();
    const got: any[] = [];
    let closed = false;
    socket.on("data", (chunk) => got.push(...decoder.push(chunk)));
    socket.on("close", () => (closed = true));
    socket.write(first);
    return { socket, got, closed: () => closed, send: (m: object) => socket.write(encodeJson(m)) };
  };
  const line = (over: object = {}) => JSON.stringify({ token: where.token, ...A, stream: "s1", pageId: "p1", pageLife: 1, width: 1200, height: 800, ...over }) + "\n";
  return { streams, where, fake, connect, line, copied, setClipboard: (t: string) => (clipboard = t), setOn: (v: boolean) => (on = v), setHolder: (h: typeof holder) => (holder = h) };
}

describe("the helper's socket for pictures", () => {
  it("is owner-only, in a folder of its own", async () => {
    const t = await fixture();
    expect(statSync(t.where.socket).mode & 0o777).toBe(0o600);
    expect(statSync(join(t.where.socket, "..")).mode & 0o777).toBe(0o700);
  });

  it("always fits macOS's 104 bytes: in the data folder when it fits, else a short folder of this user's own, checked", async () => {
    const base = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "bp-"));
    const near = await socketPlace(join(base, "d"));
    expect(near).toBe(join(base, "d", "s", "b.sock"));
    const long = join(base, "Library", "Application Support", "Cadrega Collaudo", "computers", "A".repeat(43), "helper");
    const shortRoot = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "sh-"));
    const far = await socketPlace(long, undefined, shortRoot);
    expect(Buffer.byteLength(far)).toBeLessThanOrEqual(SOCKET_PATH_MAX);
    expect(far.startsWith(shortRoot)).toBe(true);
    expect(statSync(join(far, "..")).mode & 0o777).toBe(0o700);
    // The same data folder, the same place; a folder open to others is refused in words.
    expect(await socketPlace(long, undefined, shortRoot)).toBe(far);
    chmodSync(join(far, ".."), 0o755);
    await expect(socketPlace(long, undefined, shortRoot)).rejects.toThrow(/solo di questo utente/);
    // A root so long nothing can fit: said, never cut.
    await expect(socketPlace(long, undefined, join(shortRoot, "x".repeat(120)))).rejects.toThrow(/supera i 103 byte/);
  });

  it("a first line without the live token, or no valid opening, is closed with no answer", async () => {
    const t = await fixture();
    for (const first of [t.line({ token: "x".repeat(43) }), "not json\n", t.line({ pageLife: "uno" })]) {
      const c = await t.connect(first);
      await wait(50);
      expect(c.closed(), first).toBe(true);
      expect(c.got).toEqual([]);
    }
    expect(t.fake.listening()).toBe(false);
  });
});

describe("a stream", () => {
  it("frames of the page's screencast at the viewer's size, one in flight; the page rendering only while watched", async () => {
    const t = await fixture();
    const c = await t.connect(t.line());
    await wait();
    expect(t.fake.visible()).toBe(1);
    expect(t.fake.calls.find(([m]) => m === "Page.startScreencast")).toEqual(["Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1200, maxHeight: 800, everyNthFrame: 1 }]);
    t.fake.frame(1);
    t.fake.frame(2);
    t.fake.frame(3);
    await wait();
    const frames = c.got.filter((m) => m.kind === "frame");
    expect(frames).toHaveLength(1);
    expect(frames[0].header).toMatchObject({ stream: "s1", frameId: 1, pageId: "p1", pageLife: 1, document: 2, geometry: 1, css: { width: 1280, height: 800 }, image: { width: 640, height: 400 }, cursor: { x: 5, y: 6 } });
    c.send({ t: "ack", frameId: 1 });
    await wait();
    // The newest only: 2 was replaced by 3, never sent.
    expect(c.got.filter((m) => m.kind === "frame").map((m) => m.header.frameId)).toEqual([1, 3]);
    c.socket.destroy();
    await wait();
    expect(t.fake.visible()).toBe(0);
    expect(t.fake.calls.at(-1)).toEqual(["Page.stopScreencast", undefined]);
  });

  it("every frame has its own number, whatever Chromium calls its session: an old frame's acknowledgement, late or repeated, lets nothing more travel", async () => {
    const t = await fixture();
    const c = await t.connect(t.line());
    await wait();
    // Chromium names every frame of one screencast with the same session number.
    t.fake.frame(7);
    t.fake.frame(7);
    await wait();
    const ids = () => c.got.filter((m) => m.kind === "frame").map((m) => m.header.frameId);
    expect(ids()).toEqual([1]);
    c.send({ t: "ack", frameId: 1 });
    await wait();
    expect(ids()).toEqual([1, 2]);
    // Frame 2 is in flight; a third waits. The first one's acknowledgement again, and one of a number never sent: nothing moves.
    t.fake.frame(7);
    c.send({ t: "ack", frameId: 1 });
    c.send({ t: "ack", frameId: 7 });
    await wait();
    expect(ids()).toEqual([1, 2]);
    c.send({ t: "ack", frameId: 2 });
    await wait();
    expect(ids()).toEqual([1, 2, 3]);
    // Chromium is acknowledged with ITS number, never ours.
    const acks = t.fake.calls.filter(([m]) => m === "Page.screencastFrameAck").map(([, p]) => p);
    expect(acks.length).toBeGreaterThan(0);
    expect(acks.every((p) => (p as { sessionId: number }).sessionId === 7)).toBe(true);
  });

  it("the holder's input applied as the page applies the agent's, recognised for the hold; stale input dropped and said", async () => {
    const t = await fixture();
    const c = await t.connect(t.line());
    await wait();
    const target = { pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 };
    c.send({ t: "input", seq: 1, target, input: { kind: "mouse", type: "mouseDown", x: 10, y: 20, button: "left", clickCount: 1, modifiers: [] } });
    c.send({ t: "input", seq: 2, target, input: { kind: "text", text: "ciao" } });
    await wait();
    expect(t.fake.calls.filter(([m]) => m.startsWith("Input."))).toEqual([
      ["Input.dispatchMouseEvent", { type: "mousePressed", x: 10, y: 20, button: "left", buttons: 1, clickCount: 1, modifiers: 0 }],
      ["Input.insertText", { text: "ciao" }],
    ]);
    expect(t.fake.expects).toEqual([{ kind: "mouseDown", x: 10, y: 20 }]);
    const refused = await fixture({ refuse: "document" });
    const r = await refused.connect(refused.line());
    await wait();
    r.send({ t: "input", seq: 9, target, input: { kind: "text", text: "no" } });
    await wait();
    expect(r.got.filter((m) => m.kind === "json").map((m) => m.message)).toEqual([{ t: "dropped", seq: 9, refused: "document" }]);
    expect(refused.fake.calls.filter(([m]) => m.startsWith("Input."))).toEqual([]);
  });

  it("text the page itself copies while held from elsewhere is offered to that window, once the pasteboard holds it", async () => {
    const t = await fixture();
    t.setHolder(A);
    const c = await t.connect(t.line());
    await wait();
    // The copy watch set in the document ALREADY LOADED when the stream began: its world made in the main
    // frame, the binding added to that context by its id (no Runtime.enable), the watch run there.
    const setting = () => t.fake.calls.filter(([m]) => /^(Page\.getFrameTree|Page\.createIsolatedWorld|Runtime\.)/.test(m));
    expect(setting()).toEqual([
      ["Page.getFrameTree", undefined],
      ["Page.createIsolatedWorld", { frameId: "F1", worldName: "cadrega-copy" }],
      ["Runtime.addBinding", { name: "__cadregaCopied", executionContextId: 72 }],
      ["Runtime.evaluate", { expression: expect.stringContaining("__cadregaCopyWatch"), contextId: 72, returnByValue: true }],
    ]);
    expect(t.fake.calls.some(([m]) => m === "Runtime.enable")).toBe(false);
    const trail = () => c.got.filter((m) => m.kind === "json" && m.message.t === "copyTrail").map((m) => m.message).at(-1);
    expect(trail()).toEqual({ t: "copyTrail", installed: 1, heard: 0, read: 0, matched: 0, offered: 0 });
    const target = { pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 };
    c.send({ t: "input", seq: 1, target, input: { kind: "edit", command: "copy" } });
    await wait(5);
    expect(t.fake.edits).toEqual(["copy"]);
    // Same document: not set again.
    expect(setting()).toHaveLength(4);
    // The page's trusted copy said its text; the pasteboard comes to hold it a moment later.
    t.fake.listener?.("Runtime.bindingCalled", { name: "__cadregaCopied", payload: JSON.stringify({ text: "copiato" }) });
    await wait(20);
    t.setClipboard("copiato");
    await wait(120);
    expect(t.copied).toEqual(["copiato"]);
    expect(trail()).toEqual({ t: "copyTrail", installed: 1, heard: 1, read: 2, matched: 1, offered: 1 });
  });

  it("a new document has the watch set again before the holder's next gesture; the pasteboard's own text is offered, line ends and no-break spaces as Chromium writes them", async () => {
    const t = await fixture();
    t.setHolder(A);
    const c = await t.connect(t.line());
    await wait();
    // The page navigated: its document is another one.
    t.fake.page.document = 3;
    const target = { pageId: "p1", pageLife: 1, document: 3, geometry: 1, controlGeneration: 3 };
    c.send({ t: "input", seq: 1, target, input: { kind: "mouse", type: "mouseDown", x: 1, y: 1, button: "left", clickCount: 1, modifiers: [] } });
    await wait(10);
    const calls = t.fake.calls.map(([m, p]: [string, any]) => (m === "Runtime.addBinding" ? `${m}:${p.executionContextId}` : m));
    // Set again (context 73) BEFORE the press reaches the page.
    expect(calls.indexOf("Runtime.addBinding:73")).toBeGreaterThan(-1);
    expect(calls.indexOf("Runtime.addBinding:73")).toBeLessThan(calls.indexOf("Input.dispatchMouseEvent"));
    t.setClipboard("due righe\r\ncon spazio");
    t.fake.listener?.("Runtime.bindingCalled", { name: "__cadregaCopied", payload: JSON.stringify({ text: "due righe\ncon\u00a0spazio" }) });
    await wait(30);
    expect(t.copied).toEqual(["due righe\r\ncon spazio"]);
    expect(c.got.filter((m) => m.kind === "json" && m.message.t === "copyTrail").map((m) => m.message).at(-1)).toMatchObject({ installed: 2, heard: 1, matched: 1, offered: 1 });
  });

  it("the copy trail goes to the holder's streams only; a copy the pasteboard never holds is heard and read, never matched or offered", async () => {
    const t = await fixture();
    const c = await t.connect(t.line());
    await wait();
    // Nobody elsewhere holds the page: no trail, and a copy heard is never even read for.
    t.fake.listener?.("Runtime.bindingCalled", { name: "__cadregaCopied", payload: JSON.stringify({ text: "x" }) });
    await wait(200);
    expect(c.got.filter((m) => m.kind === "json" && m.message.t === "copyTrail")).toEqual([]);
    t.setHolder(A);
    t.streams.holdersChanged();
    await wait();
    t.setClipboard("someone else's");
    t.fake.listener?.("Runtime.bindingCalled", { name: "__cadregaCopied", payload: JSON.stringify({ text: "the page's" }) });
    await wait(250);
    expect(t.copied).toEqual([]);
    expect(c.got.filter((m) => m.kind === "json" && m.message.t === "copyTrail").map((m) => m.message).at(-1)).toEqual({ t: "copyTrail", installed: 1, heard: 2, read: 3, matched: 0, offered: 0 });
  });

  it("a page that stops answering: moves waiting are merged (the newest only), presses and keys kept in order; past the bound the stream ends «overrun»", async () => {
    const t = await fixture();
    const c = await t.connect(t.line());
    await wait();
    const target = { pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 };
    const move = (x: number) => ({ kind: "mouse", type: "mouseMove", x, y: 1, button: "none", clickCount: 0, modifiers: [] });
    const go = t.fake.stall();
    let seq = 0;
    c.send({ t: "input", seq: ++seq, target, input: move(0) });
    for (let x = 1; x <= 1000; x++) c.send({ t: "input", seq: ++seq, target, input: move(x) });
    c.send({ t: "input", seq: ++seq, target, input: { kind: "mouse", type: "mouseDown", x: 5, y: 5, button: "left", clickCount: 1, modifiers: [] } });
    c.send({ t: "input", seq: ++seq, target, input: move(2000) });
    await wait(50);
    go();
    await wait(50);
    const applied = () => t.fake.calls.filter(([m]) => m.startsWith("Input.")).map(([, p]: [string, any]) => `${p.type}:${p.x}`);
    // The first move was under way; the thousand behind it became the newest; then the press, then the last move.
    expect(applied()).toEqual(["mouseMoved:0", "mouseMoved:1000", "mousePressed:5", "mouseMoved:2000"]);
    expect(c.got.filter((m) => m.kind === "json" && m.message.t === "end")).toEqual([]);
    // Keys are never merged: more than the bound waiting ends the stream, nothing more applied.
    t.fake.stall();
    for (let i = 0; i <= INBOX_MAX + 1; i++) c.send({ t: "input", seq: ++seq, target, input: { kind: "text", text: "x" } });
    await wait(80);
    expect(c.got.filter((m) => m.kind === "json" && m.message.t === "end").map((m) => m.message)).toEqual([{ t: "end", reason: "overrun" }]);
    expect(t.streams.counters.overrun).toBe(1);
  });

  it("a viewer 200 ms away gets at least 12 frames a second from a page making 30, through this class (the guard the simulation lacked)", async () => {
    const t = await fixture();
    const c = await t.connect(t.line());
    await wait();
    // Chromium's screencast: the page changes every 33 ms; the next frame comes once the last was acknowledged.
    let made = 0;
    const page = setInterval(() => {
      if (t.fake.calls.filter(([m]) => m === "Page.screencastFrameAck").length >= made) t.fake.frame(++made);
    }, 33);
    // The viewer: each frame acknowledged 200 ms after it came (the relay's round trip).
    const came: number[] = [];
    let read = 0;
    const start = Date.now();
    const viewer = setInterval(() => {
      const frames = c.got.filter((m) => m.kind === "frame");
      for (; read < frames.length; read++) {
        const id = frames[read].header.frameId;
        came.push(Date.now() - start);
        setTimeout(() => c.send({ t: "ack", frameId: id }), 200);
      }
    }, 2);
    await wait(2800);
    clearInterval(page);
    clearInterval(viewer);
    const rate = came.filter((at) => at >= 1000 && at < 2800).length / 1.8;
    expect(rate).toBeGreaterThanOrEqual(12);
    const [pace] = t.streams.pace();
    expect(pace).toMatchObject({ page: "p1", stream: "s1" });
    // 200 ms and the timers' few: a window of 3 or 4 (ceil(15 × base)), never more in flight than it.
    expect(pace!.baseMs).toBeGreaterThanOrEqual(195);
    expect([3, 4]).toContain(pace!.window);
    expect(pace!.inFlight).toBeLessThanOrEqual(pace!.window);
  }, 10_000);

  it("the switch off ends every stream, said; turned off before, a stream opens to its end", async () => {
    const t = await fixture();
    const c = await t.connect(t.line());
    await wait();
    t.streams.end();
    await wait();
    expect(c.got.filter((m) => m.kind === "json").map((m) => m.message)).toEqual([{ t: "end", reason: "off" }]);
    expect(t.fake.visible()).toBe(0);
    const off = await fixture({ on: false });
    const d = await off.connect(off.line());
    await wait();
    expect(d.got.map((m) => m.message)).toEqual([{ t: "end", reason: "off" }]);
    expect(off.fake.listening()).toBe(false);
  });

  it("a window gone past the grace: its streams end, another window's stay", async () => {
    const t = await fixture();
    const a = await t.connect(t.line());
    const b = await t.connect(t.line({ computer: "B".repeat(43), stream: "s2" }));
    await wait();
    t.streams.end(A);
    await wait();
    expect(a.got.filter((m) => m.kind === "json").map((m) => m.message)).toEqual([{ t: "end", reason: "gone" }]);
    expect(b.got.filter((m) => m.kind === "json")).toEqual([]);
    expect(t.fake.visible()).toBe(1);
  });
});

describe("the page's file chooser (the first cut)", () => {
  it("while a window elsewhere holds a watched page: no dialog here, its holder told to choose the file on this Computer; given back, the chooser is the person here's again", async () => {
    const t = await fixture();
    const c = await t.connect(t.line());
    const other = await t.connect(t.line({ computer: "B".repeat(43), stream: "s2" }));
    await wait();
    expect(t.fake.calls.some(([m]) => m === "Page.setInterceptFileChooserDialog")).toBe(false);
    t.setHolder(A);
    t.streams.holdersChanged();
    expect(t.fake.calls.filter(([m]) => m === "Page.setInterceptFileChooserDialog").map(([, p]) => p)).toEqual([{ enabled: true }]);
    t.fake.listener?.("Page.fileChooserOpened", { mode: "selectSingle" });
    await wait();
    // (The holder's stream also has its copy trail; a stream that only watches has nothing at all.)
    expect(c.got.filter((m) => m.kind === "json" && m.message.t !== "copyTrail").map((m) => m.message)).toEqual([{ t: "chooser" }]);
    expect(other.got.filter((m) => m.kind === "json")).toEqual([]);
    t.setHolder(null);
    t.streams.holdersChanged();
    expect(t.fake.calls.filter(([m]) => m === "Page.setInterceptFileChooserDialog").map(([, p]) => p)).toEqual([{ enabled: true }, { enabled: false }]);
  });
});

/**
 * THE STILL (`STILL`): a page whose screencast is silent (it does not change, or its own Computer is
 * not drawing it) is still seen: the stream takes its picture itself. The fake page answers
 * Page.captureScreenshot with `picture()`, as a page that draws nothing new would look.
 */
describe("the still, while the screencast is silent", () => {
  /** A fixture whose page can be pictured: `shown` is what a screenshot of it would be now. */
  async function pictured() {
    const t = await fixture();
    const state = { shown: 0, shots: 0 };
    const send = t.fake.page.cdp.send;
    t.fake.page.cdp.send = async (method, params) => {
      if (method === "Page.captureScreenshot") {
        await send(method, params);
        state.shots++;
        return { data: Buffer.concat([jpeg, Buffer.from([state.shown & 0xff, state.shown >> 8])]).toString("base64") };
      }
      if (method === "Page.getLayoutMetrics") {
        await send(method, params);
        return { cssVisualViewport: { clientWidth: 1280, clientHeight: 800 } };
      }
      // An input of the holder changes what the page shows.
      if (method.startsWith("Input.dispatchMouseEvent") && (params as { type?: string })?.type === "mousePressed") state.shown += 1000;
      return send(method, params);
    };
    const c = await t.connect(t.line());
    // The viewer acknowledges every frame as it comes (a near road).
    let read = 0;
    const acks = setInterval(() => {
      const frames = c.got.filter((m) => m.kind === "frame");
      for (; read < frames.length; read++) c.send({ t: "ack", frameId: frames[read].header.frameId });
    }, 5);
    const frames = () => c.got.filter((m) => m.kind === "frame");
    return { t, c, state, frames, done: () => clearInterval(acks) };
  }

  it("a viewer that comes to a page that draws nothing gets its one picture soon, and no more while nothing changes; the screencast is not acknowledged for it", async () => {
    const f = await pictured();
    await wait(STILL.FIRST - 150);
    expect(f.frames()).toHaveLength(0);
    await wait(350);
    expect(f.frames()).toHaveLength(1);
    expect(f.frames()[0].header).toMatchObject({ pageId: "p1", pageLife: 1, document: 2, css: { width: 1280, height: 800 } });
    // Looked at again (later and later), never sent again: the picture is the same.
    await wait(1500);
    expect(f.state.shots).toBeGreaterThan(1);
    expect(f.state.shots).toBeLessThan(6);
    expect(f.frames()).toHaveLength(1);
    expect(f.t.streams.counters.stills).toBe(1);
    expect(f.t.fake.calls.filter(([m]) => m === "Page.screencastFrameAck")).toEqual([]);
    f.done();
  });

  it("a page that changes while its screencast says nothing is seen at the stills' pace", async () => {
    const f = await pictured();
    const changing = setInterval(() => f.state.shown++, 20);
    await wait(STILL.FIRST + 1400);
    clearInterval(changing);
    f.done();
    // One every STILL.CHANGED after the first: about seven in 1.4 s; at least four with slack for a loaded machine.
    expect(f.frames().length).toBeGreaterThanOrEqual(4);
    const ids = f.frames().map((m) => m.header.frameId);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });

  it("the screencast speaking keeps the stream from taking stills", async () => {
    const f = await pictured();
    await wait();
    let made = 0;
    const page = setInterval(() => f.t.fake.frame(++made), 60);
    await wait(1300);
    clearInterval(page);
    f.done();
    expect(f.frames().length).toBeGreaterThan(10);
    expect(f.state.shots).toBe(0);
    expect(f.t.streams.counters.stills).toBe(0);
  });

  it("what the holder's input did is seen soon, though the page's own Computer draws nothing", async () => {
    const f = await pictured();
    f.t.setHolder(A);
    // The still page is seen once, and its unchanged stills are spaced out.
    await wait(STILL.FIRST + 900);
    expect(f.frames()).toHaveLength(1);
    const target = { pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 };
    f.c.send({ t: "input", seq: 1, target, input: { kind: "mouse", type: "mouseDown", x: 10, y: 20, button: "left", clickCount: 1, modifiers: [] } });
    await wait(STILL.AFTER_INPUT + 250);
    f.done();
    expect(f.frames()).toHaveLength(2);
  });

  it("a second viewer that comes to a still page already seen gets the picture too, though it did not change", async () => {
    const f = await pictured();
    await wait(STILL.FIRST + 300);
    expect(f.frames()).toHaveLength(1);
    const d = await f.t.connect(f.t.line({ window: "w2", stream: "s2" }));
    await wait(STILL.FIRST + 300);
    f.done();
    expect(d.got.filter((m) => m.kind === "frame")).toHaveLength(1);
  });

  it("a page that never gives its picture does not stop the next: given up after STILL.TAKE, asked again", async () => {
    const t = await fixture();
    let asked = 0;
    let answer = false;
    const send = t.fake.page.cdp.send;
    t.fake.page.cdp.send = async (method, params) => {
      if (method === "Page.captureScreenshot") {
        asked++;
        // A page with no renderer yet: the protocol never answers. Later it does.
        if (!answer) return new Promise(() => {});
        return { data: jpeg.toString("base64") };
      }
      if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { clientWidth: 1280, clientHeight: 800 } };
      return send(method, params);
    };
    const c = await t.connect(t.line());
    await wait(STILL.FIRST + 200);
    expect(asked).toBe(1);
    expect(c.got.filter((m) => m.kind === "frame")).toHaveLength(0);
    answer = true;
    // Given up after STILL.TAKE, asked again at the idle pace: the viewer then has its picture.
    await wait(STILL.TAKE + STILL.IDLE_MAX + 400);
    expect(asked).toBeGreaterThanOrEqual(2);
    expect(c.got.filter((m) => m.kind === "frame")).toHaveLength(1);
  }, 15_000);

  it("no still is taken once nobody watches", async () => {
    const f = await pictured();
    await wait(STILL.FIRST + 200);
    f.c.socket.destroy();
    await wait(100);
    const shots = f.state.shots;
    await wait(900);
    f.done();
    expect(f.state.shots).toBe(shots);
  });
});

