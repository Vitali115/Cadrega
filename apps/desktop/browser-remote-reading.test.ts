import { mkdtempSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PageHold } from "../../packages/browser/src/hold";
import { remoteInput } from "../../packages/browser/src/remote-input";
import { BROWSER_KEY_COMMANDS, browserInputSchema, browserKeyCommand } from "../../packages/contracts/src/browser-remote";
import { StreamDecoder, encodeJson } from "../../packages/browser/src/stream-codec";
import { COPY_BINDING, installCopyWatch } from "./browser-copy-watch";
import { RemoteBrowser, RemoteRefused, type RemoteHost, type RemotePage } from "./browser-remote";
import { BrowserStreams, type StreamPage } from "./browser-stream";

/**
 * Delivery 3, what a window elsewhere can do to this Computer's browser: the aimed reading of 24 Nov
 * (t3-lettura-browser.md), its reproducers turned into what must hold.
 * The helper's remote side wired as browser-remote-host.ts wires it (RemoteBrowser for the commands
 * and the check, BrowserStreams for the pictures and the input, the same `check` adapter), fake pages
 * in place of Electron's: each records the DevTools calls that reach it.
 */
const W = { computer: "A".repeat(43), window: "win-1" };
const W2 = { computer: "B".repeat(43), window: "win-9" };
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

interface FakePage {
  id: string;
  conversationId: string;
  life: number;
  document: number;
  hold: PageHold;
  calls: [string, any][];
  expects: unknown[];
  edits: string[];
  listeners: Set<(method: string, params: any) => void>;
}

const worlds: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
});

function helperWorld(ids: Array<{ id: string; conversationId: string }>) {
  const pages = new Map<string, FakePage>();
  for (const { id, conversationId } of ids)
    pages.set(id, { id, conversationId, life: 1, document: 1, hold: new PageHold({ quietMs: 60_000, sustainMs: 120_000 }), calls: [], expects: [], edits: [], listeners: new Set() });
  const asRemote = (p: FakePage): RemotePage => ({
    id: p.id,
    conversationId: p.conversationId,
    life: p.life,
    document: p.document,
    hold: p.hold,
    url: `http://localhost:5173/${p.id}`,
    title: p.id,
    loading: false,
    canBack: false,
    canForward: false,
    viewport: () => ({ width: 1280, height: 800, scale: 1 }),
  });
  const host: RemoteHost = {
    pages: (c) => [...pages.values()].filter((p) => !c || p.conversationId === c).map(asRemote),
    page: (id) => (pages.get(id) ? asRemote(pages.get(id)!) : undefined),
    open: async () => {
      throw new Error("not here");
    },
    navigate: async () => {},
    back: () => {},
    forward: () => {},
    reload: () => {},
    close: () => {},
    paste: async () => {},
    interrupt: () => {},
    download: () => undefined,
  };
  const on = true;
  let clipboard = "before";
  const copied: Array<{ pageId: string; text: string; who: unknown }> = [];
  const remote = new RemoteBrowser(host, { enabled: () => on, push: () => {}, endStreams: (who) => streams.end(who), holdersChanged: () => streams.holdersChanged() });
  const streamPage = (id: string): StreamPage | undefined => {
    const p = pages.get(id);
    if (!p) return undefined;
    return {
      id,
      life: p.life,
      get document() {
        return p.document;
      },
      geometry: () => remote.geometry(asRemote(p)),
      cursor: () => null,
      // The input and the page's own copy watch are recorded (not the screencast's own calls).
      cdp: {
        send: async (method, params) => void (!method.startsWith("Page.") && p.calls.push([method, params])),
        on: (listener) => {
          p.listeners.add(listener);
          return () => p.listeners.delete(listener);
        },
      },
      visible: { hold: () => {}, release: () => {} },
      expect: (e) => void p.expects.push(e),
      edit: (c) => void p.edits.push(c),
    };
  };
  const streams = new BrowserStreams({
    page: streamPage,
    enabled: () => on,
    check: (who, target) => {
      try {
        remote.check(who, target);
        return null;
      } catch (error) {
        return error instanceof RemoteRefused ? error.refused : "gone";
      }
    },
    clipboard: () => clipboard,
    copied: (pageId, text, who) => void copied.push({ pageId, text, who }),
    shrink: (j) => j,
    holder: (pageId) => {
      const h = pages.get(pageId)?.hold.holder;
      return h?.kind === "remote" ? { computer: h.computer, window: h.window } : null;
    },
  });
  const sockets: Socket[] = [];
  let where: { socket: string; token: string } | undefined;
  const stream = async (who: { computer: string; window: string }, pageId: string) => {
    if (!where) where = await streams.listen(join(mkdtempSync(join(tmpdir(), "reading-")), "h"));
    const socket = createConnection(where.socket);
    sockets.push(socket);
    await new Promise((r) => socket.once("connect", r));
    const decoder = new StreamDecoder();
    const got: any[] = [];
    socket.on("data", (chunk) => got.push(...decoder.push(chunk)));
    socket.write(JSON.stringify({ token: where.token, ...who, stream: "s-" + Math.random().toString(36).slice(2), pageId, pageLife: pages.get(pageId)?.life ?? 1, width: 1280, height: 800 }) + "\n");
    await wait();
    return { socket, got, send: (m: object) => socket.write(encodeJson(m)), dropped: () => got.filter((m) => m.kind === "json" && m.message.t === "dropped").map((m) => m.message) };
  };
  const targetOf = (id: string) => {
    const p = pages.get(id)!;
    return { pageId: id, pageLife: p.life, document: p.document, geometry: remote.geometry(asRemote(p)), controlGeneration: p.hold.controlGeneration };
  };
  /** The page says something on its DevTools protocol (a binding called from its copy watch). */
  const emit = (id: string, method: string, params: unknown) => {
    for (const l of pages.get(id)!.listeners) l(method, params);
  };
  const close = async () => {
    for (const s of sockets) s.destroy();
    await streams.close();
  };
  const world = { pages, remote, streams, stream, targetOf, copied, emit, close, setClipboard: (t: string) => void (clipboard = t), page: (id: string) => pages.get(id)! };
  worlds.push(world);
  return world;
}

const mouse = (type: "mouseDown" | "mouseUp", x = 10, y = 10) => ({ kind: "mouse", type, x, y, button: "left", clickCount: 1, modifiers: [] });
const inputs = (p: FakePage) => p.calls.filter(([m]) => m.startsWith("Input."));

describe("LB-1: an input acts only on the page its stream shows, and only as that page's holder", () => {
  it("a window holding X, watching Y (the person's here), names X on Y's stream: dropped «gone», nothing reaches Y, Y's hold unchanged", async () => {
    const w = helperWorld([{ id: "X", conversationId: "c1" }, { id: "Y", conversationId: "c1" }]);
    await w.remote.handle({ op: "take", ...W, pageId: "X", pageLife: 1, controlGeneration: 0 });
    w.page("Y").hold.input("text");
    const generation = w.page("Y").hold.controlGeneration;
    const y = await w.stream(W, "Y");
    y.send({ t: "input", seq: 1, target: w.targetOf("X"), input: mouse("mouseDown", 200, 300) });
    y.send({ t: "input", seq: 2, target: w.targetOf("X"), input: mouse("mouseUp", 200, 300) });
    y.send({ t: "input", seq: 3, target: w.targetOf("X"), input: { kind: "text", text: "typed by the other Computer" } });
    await wait(80);
    expect(inputs(w.page("Y"))).toEqual([]);
    expect(inputs(w.page("X"))).toEqual([]);
    expect(w.page("Y").expects).toEqual([]);
    expect(y.dropped()).toEqual([1, 2, 3].map((seq) => ({ t: "dropped", seq, refused: "gone" })));
    expect(w.page("Y").hold.holder).toEqual({ kind: "local" });
    expect(w.page("Y").hold.controlGeneration).toBe(generation);
  });

  it("the same into another Computer's held page and into an agent's page mid-run: dropped, no call, no take, no new generation", async () => {
    const w = helperWorld([{ id: "X", conversationId: "c1" }, { id: "Z", conversationId: "c2" }, { id: "V", conversationId: "c2" }]);
    await w.remote.handle({ op: "take", ...W, pageId: "X", pageLife: 1, controlGeneration: 0 });
    await w.remote.handle({ op: "take", ...W2, pageId: "V", pageLife: 1, controlGeneration: 0 });
    const v = await w.stream(W, "V");
    v.send({ t: "input", seq: 1, target: w.targetOf("X"), input: { kind: "key", type: "keyDown", key: "Enter", code: "Enter", keyCode: 13, modifiers: [], commands: [] } });
    const before = { holder: w.page("Z").hold.holder, generation: w.page("Z").hold.controlGeneration };
    const z = await w.stream(W, "Z");
    z.send({ t: "input", seq: 1, target: w.targetOf("X"), input: mouse("mouseDown") });
    // Z's own target, but W does not hold Z: the check refuses it as before.
    z.send({ t: "input", seq: 2, target: w.targetOf("Z"), input: mouse("mouseDown") });
    await wait(80);
    expect(inputs(w.page("V"))).toEqual([]);
    expect(inputs(w.page("Z"))).toEqual([]);
    expect(v.dropped()).toEqual([{ t: "dropped", seq: 1, refused: "gone" }]);
    expect(z.dropped()).toEqual([{ t: "dropped", seq: 1, refused: "gone" }, { t: "dropped", seq: 2, refused: "notHolder" }]);
    expect(w.page("V").hold.holder).toMatchObject({ kind: "remote", computer: W2.computer });
    expect({ holder: w.page("Z").hold.holder, generation: w.page("Z").hold.controlGeneration }).toEqual(before);
  });

  it("the stream's own page at another life is dropped «life»; the holder's input on its own page's stream is applied", async () => {
    const w = helperWorld([{ id: "X", conversationId: "c1" }]);
    await w.remote.handle({ op: "take", ...W, pageId: "X", pageLife: 1, controlGeneration: 0 });
    const x = await w.stream(W, "X");
    x.send({ t: "input", seq: 1, target: { ...w.targetOf("X"), pageLife: 2 }, input: mouse("mouseDown") });
    x.send({ t: "input", seq: 2, target: w.targetOf("X"), input: mouse("mouseDown", 40, 50) });
    await wait(80);
    expect(x.dropped()).toEqual([{ t: "dropped", seq: 1, refused: "life" }]);
    expect(inputs(w.page("X")).map(([, p]) => [p.type, p.x, p.y])).toEqual([["mousePressed", 40, 50]]);
  });
});

describe("LB-2: a key carries only the allowed editing commands, never a paste, a copy or a cut in any spelling", () => {
  const key = (commands: string[]) => ({ kind: "key" as const, type: "keyDown" as const, key: "v", code: "KeyV", keyCode: 86, modifiers: [] as never[], commands });

  it("remoteInput takes every clipboard command off the key, in any spelling, and keeps the allowed ones in their own spelling", () => {
    for (const commands of [["paste"], ["Paste"], ["PASTE"], ["pasteAndMatchStyle"], ["copy"], ["Cut"], ["yank"], ["pasteAsPlainText"]])
      expect(remoteInput(key(commands)).calls[0]!.params).not.toHaveProperty("commands");
    expect(remoteInput(key(["MOVELEFT", "paste", "deletewordbackward", "selectAll", "moveLeft"])).calls[0]!.params.commands).toEqual(["moveLeft", "deleteWordBackward", "selectAll"]);
    // The native shell's own 32 (keys::chord, less copy, cut, paste, pasteAndMatchStyle): all kept but yank.
    const chord = ["selectAll", "undo", "redo", "moveToLeftEndOfLine", "moveToRightEndOfLine", "moveToBeginningOfDocument", "moveToEndOfDocument",
      "moveToBeginningOfParagraph", "moveToEndOfParagraph", "moveBackward", "moveForward", "moveUp", "moveDown",
      "deleteToBeginningOfLine", "deleteToEndOfLine", "deleteForward", "deleteBackward", "deleteToEndOfParagraph", "insertNewlineIgnoringFieldEditor", "transpose", "yank", "pageDown"];
    const moves = ["moveToLeftEndOfLine", "moveToRightEndOfLine", "moveToBeginningOfDocument", "moveToEndOfDocument", "moveToBeginningOfParagraph", "moveToEndOfParagraph", "moveBackward", "moveForward", "moveUp", "moveDown"];
    for (const name of [...chord, ...moves.map((m) => `${m}AndModifySelection`)]) expect([name, browserKeyCommand(name)]).toEqual([name, name === "yank" ? null : name]);
    expect(remoteInput({ kind: "edit", command: "paste" })).toEqual({ calls: [] });
  });

  it("the stream's schema keeps only the allowed commands, and nothing of a paste reaches the page through the holder's own stream", async () => {
    expect(browserInputSchema.parse(key(["Paste", "insertNewline", "copy"]))).toMatchObject({ commands: ["insertNewline"] });
    expect(BROWSER_KEY_COMMANDS.some((c) => /paste|copy|cut|yank/i.test(c))).toBe(false);
    const w = helperWorld([{ id: "X", conversationId: "c1" }]);
    await w.remote.handle({ op: "take", ...W, pageId: "X", pageLife: 1, controlGeneration: 0 });
    const x = await w.stream(W, "X");
    let seq = 0;
    for (const commands of [["paste"], ["Paste"], ["pasteAndMatchStyle"], ["selectAll"]]) x.send({ t: "input", seq: ++seq, target: w.targetOf("X"), input: key(commands) });
    await wait(80);
    expect(inputs(w.page("X")).map(([, p]) => p.commands ?? null)).toEqual([null, null, null, ["selectAll"]]);
  });
});

describe("LB-3: only what the page itself copied is offered to the holder, never another change of this Computer's pasteboard", () => {
  const copied = (text: string) => ({ name: COPY_BINDING, payload: JSON.stringify({ text }) });

  it("the person here copies while the holder's button is down, or within 50 ms of a remote copy: nothing is offered", async () => {
    const w = helperWorld([{ id: "X", conversationId: "c1" }]);
    await w.remote.handle({ op: "take", ...W, pageId: "X", pageLife: 1, controlGeneration: 0 });
    const x = await w.stream(W, "X");
    w.setClipboard("whatever was there");
    x.send({ t: "input", seq: 1, target: w.targetOf("X"), input: mouse("mouseDown") });
    await wait(50);
    w.setClipboard("correct-horse-battery-staple (copied from the password manager here)");
    x.send({ t: "input", seq: 2, target: w.targetOf("X"), input: mouse("mouseUp") });
    await wait(400);
    x.send({ t: "input", seq: 3, target: w.targetOf("X"), input: { kind: "edit", command: "copy" } });
    await wait(10);
    w.setClipboard("four, from outside the page");
    await wait(200);
    expect(w.page("X").edits).toEqual(["copy"]);
    expect(w.copied).toEqual([]);
  });

  it("a copy the page says is offered only if the pasteboard holds exactly it, to the window holding the page now, and never with nobody holding it from elsewhere", async () => {
    const w = helperWorld([{ id: "X", conversationId: "c1" }]);
    await w.remote.handle({ op: "take", ...W, pageId: "X", pageLife: 1, controlGeneration: 0 });
    await w.stream(W, "X");
    // The pasteboard never comes to hold it (another app wrote it meanwhile): nothing.
    w.setClipboard("someone else's");
    w.emit("X", "Runtime.bindingCalled", copied("the page's text"));
    await wait(250);
    expect(w.copied).toEqual([]);
    // It does: offered, to the holder.
    w.setClipboard("the page's text");
    w.emit("X", "Runtime.bindingCalled", copied("the page's text"));
    await wait(30);
    expect(w.copied).toEqual([{ pageId: "X", text: "the page's text", who: W }]);
    // Another binding's call, or a payload that is not the watch's: nothing.
    w.emit("X", "Runtime.bindingCalled", { name: "somethingElse", payload: JSON.stringify({ text: "the page's text" }) });
    w.emit("X", "Runtime.bindingCalled", { name: COPY_BINDING, payload: "not json" });
    // Given back to the person here: the page's copies are theirs, nothing goes elsewhere.
    w.page("X").hold.input("text");
    w.emit("X", "Runtime.bindingCalled", copied("the page's text"));
    await wait(250);
    expect(w.copied).toHaveLength(1);
  });

  it("the page's watch says only a TRUSTED copy or cut: a synthetic event says nothing; the page's own data when it set it, else the selection, never a password field's", async () => {
    const said: string[] = [];
    const listeners = new Map<string, (event: unknown) => void>();
    class Input {
      constructor(public type: string, public value: string, public selectionStart: number, public selectionEnd: number) {}
    }
    class TextArea {}
    let active: unknown = null;
    const fakes: Record<string, unknown> = {
      document: { get activeElement() { return active; } },
      HTMLInputElement: Input,
      HTMLTextAreaElement: TextArea,
      getSelection: () => ({ toString: () => "selected words" }),
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      [COPY_BINDING]: (payload: string) => void said.push(JSON.parse(payload).text),
    };
    const saved = Object.fromEntries(Object.keys(fakes).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    for (const [k, v] of Object.entries(fakes)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    try {
      expect(installCopyWatch(COPY_BINDING)).toBe(true);
      const copy = listeners.get("copy")!;
      copy({ isTrusted: false, defaultPrevented: false });
      copy({ isTrusted: false, defaultPrevented: true, clipboardData: { getData: () => "forged" } });
      copy({ isTrusted: true, defaultPrevented: false });
      copy({ isTrusted: true, defaultPrevented: true, clipboardData: { getData: () => "the page's own data" } });
      active = new Input("password", "hunter2", 0, 7);
      listeners.get("cut")!({ isTrusted: true, defaultPrevented: false });
      active = new Input("text", "abc def", 4, 7);
      listeners.get("cut")!({ isTrusted: true, defaultPrevented: false });
      await wait(10);
      expect(said).toEqual(["selected words", "the page's own data", "def"]);
    } finally {
      for (const [k, d] of Object.entries(saved)) {
        if (d) Object.defineProperty(globalThis, k, d);
        else delete (globalThis as Record<string, unknown>)[k];
      }
      delete (globalThis as Record<string, unknown>).__cadregaCopyWatch;
    }
  });
});
