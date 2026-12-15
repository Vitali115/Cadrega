import { mkdtempSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageHold } from "../../packages/browser/src/hold";
import { StreamDecoder, encodeJson } from "../../packages/browser/src/stream-codec";
import { BROWSER_FIELD_TEXT_MAX } from "../../packages/contracts/src/browser-remote";
import { RemoteBrowser, RemoteRefused, type RemoteHost, type RemotePage } from "./browser-remote";
import { BrowserStreams, type StreamPage } from "./browser-stream";
import { inputPage } from "./input-page-fake";

/**
 * Delivery 3, THE IME ROAD on this Computer's side: the field of a page held from elsewhere said to
 * the holder's streams (and to nobody else), a password's text never, a long text cut to the bound;
 * the caret asked; a commit replacing a range applied in one step or dropped «field»; a composition
 * over a range refused with the rest of it. The real field script (shell-input.ts) runs on a fake DOM
 * (input-page-fake.ts); the streams, the check and the hold are the real ones.
 */
const W = { computer: "A".repeat(43), window: "win-1" };
const W2 = { computer: "B".repeat(43), window: "win-9" };
const wait = (ms = 40) => new Promise((r) => setTimeout(r, ms));

const worlds: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
  vi.unstubAllGlobals();
});

function world() {
  const dom = inputPage();
  const hold = new PageHold({ quietMs: 60_000, sustainMs: 120_000 });
  const calls: [string, any][] = [];
  const asRemote = (): RemotePage => ({
    id: "X", conversationId: "c1", life: 1, document: 1, hold, url: "http://localhost:5173/", title: "X",
    loading: false, canBack: false, canForward: false, viewport: () => ({ width: 1280, height: 800, scale: 1 }),
  });
  const host: RemoteHost = {
    pages: () => [asRemote()],
    page: (id) => (id === "X" ? asRemote() : undefined),
    open: async () => asRemote(),
    navigate: async () => {}, back: () => {}, forward: () => {}, reload: () => {}, close: () => {},
    paste: async () => {}, interrupt: () => {}, download: () => undefined,
  };
  const remote = new RemoteBrowser(host, { enabled: () => true, push: () => {}, endStreams: (who) => streams.end(who), holdersChanged: () => streams.holdersChanged() });
  const page: StreamPage = {
    id: "X", life: 1, document: 1,
    geometry: () => remote.geometry(asRemote()),
    cursor: () => null,
    cdp: {
      // Chromium's own insertion, as the fake DOM simulates it.
      send: async (method, params: any) => {
        if (!method.startsWith("Page.") && !method.startsWith("Runtime.")) calls.push([method, params]);
        if (method === "Input.insertText") dom.insert(params.text);
      },
      on: () => () => {},
    },
    visible: { hold: () => {}, release: () => {} },
    expect: () => {},
    edit: () => {},
    // The helper's runner (browser-remote-host.ts), on the fake page: the call evaluated in its world.
    field: {
      run: async <T,>(code: string) => {
        try {
          return (0, eval)(`window.__cadrega ? (${code}) : undefined`) as T | undefined;
        } catch {
          return undefined;
        }
      },
      zoom: () => 1,
    },
  };
  const streams = new BrowserStreams({
    page: (id) => (id === "X" ? page : undefined),
    enabled: () => true,
    check: (who, target) => {
      try {
        remote.check(who, target);
        return null;
      } catch (error) {
        return error instanceof RemoteRefused ? error.refused : "gone";
      }
    },
    clipboard: () => "",
    copied: () => {},
    shrink: (j) => j,
    holder: () => (hold.holder.kind === "remote" ? { computer: hold.holder.computer, window: hold.holder.window } : null),
  });
  const sockets: Socket[] = [];
  let where: { socket: string; token: string } | undefined;
  const stream = async (who: typeof W) => {
    if (!where) where = await streams.listen(join(mkdtempSync(join(tmpdir(), "field-")), "h"));
    const socket = createConnection(where.socket);
    sockets.push(socket);
    await new Promise((r) => socket.once("connect", r));
    const decoder = new StreamDecoder();
    const got: any[] = [];
    socket.on("data", (chunk) => got.push(...decoder.push(chunk)));
    socket.write(JSON.stringify({ token: where.token, ...who, stream: "s-" + Math.random().toString(36).slice(2), pageId: "X", pageLife: 1, width: 1280, height: 800 }) + "\n");
    await wait();
    const json = (t: string) => got.filter((m) => m.kind === "json" && m.message.t === t).map((m) => m.message);
    return { got, send: (m: object) => socket.write(encodeJson(m)), fields: () => json("field"), dropped: () => json("dropped"), carets: () => json("caret") };
  };
  const target = () => ({ pageId: "X", pageLife: 1, document: 1, geometry: remote.geometry(asRemote()), controlGeneration: hold.controlGeneration });
  const close = async () => {
    for (const s of sockets) s.destroy();
    await streams.close();
  };
  const w = { dom, hold, remote, streams, stream, target, calls, close };
  worlds.push(w);
  return w;
}

const take = (w: ReturnType<typeof world>) => w.remote.handle({ op: "take", ...W, pageId: "X", pageLife: 1, controlGeneration: w.hold.controlGeneration });

describe("the held page's field, for the holder's input method", () => {
  it("told to the holder's stream at once and after each input with the seq applied; a window that only watches gets nothing of it", async () => {
    const w = world();
    const input = w.dom.add("ciao");
    w.dom.focus(input);
    await take(w);
    const x = await w.stream(W);
    const watcher = await w.stream(W2);
    await wait();
    expect(x.fields().at(-1)).toMatchObject({ t: "field", document: 1, applied: -1, field: { text: "ciao", offset: 0, start: 4, end: 4, backward: false } });
    x.send({ t: "input", seq: 7, target: w.target(), input: { kind: "text", text: " mondo" } });
    await wait();
    expect(x.fields().at(-1)).toMatchObject({ applied: 7, field: { text: "ciao mondo", start: 10, end: 10 } });
    expect(watcher.fields()).toEqual([]);
    // The watcher's caret ask: nothing of a field.
    watcher.send({ t: "caret", ask: 1 });
    x.send({ t: "caret", ask: 2, composition: { length: 2, caret: 2 } });
    await wait();
    expect(watcher.carets()).toEqual([{ t: "caret", ask: 1, rect: null }]);
    expect(x.carets()).toMatchObject([{ t: "caret", ask: 2 }]);
  });

  it("a password field is named, its text never crosses; a long text crosses only the bound, around the caret", async () => {
    const w = world();
    const secret = w.dom.add("hunter2");
    secret.type = "password";
    w.dom.focus(secret);
    await take(w);
    const x = await w.stream(W);
    await wait();
    const said = x.fields().at(-1);
    expect(said.field).toMatchObject({ text: "", offset: 0, start: 7, end: 7, secret: true });
    expect(JSON.stringify(x.got.filter((m) => m.kind === "json"))).not.toContain("hunter2");
    // A long field, all of it selected: the bound, centred on the caret (the selection's end).
    const long = w.dom.add("a".repeat(30_000));
    long.setSelectionRange(0, 30_000);
    w.dom.focus(long);
    x.send({ t: "input", seq: 1, target: w.target(), input: { kind: "mouse", type: "mouseUp", x: 1, y: 1, button: "left", clickCount: 1, modifiers: [] } });
    await wait();
    const cut = x.fields().at(-1).field;
    expect(cut.text).toHaveLength(BROWSER_FIELD_TEXT_MAX);
    expect(cut).toMatchObject({ offset: 30_000 - BROWSER_FIELD_TEXT_MAX, start: 0, end: 30_000 });
    expect(cut.secret).toBeUndefined();
  });

  it("the hold ends: its stream is told `field: null` once, then nothing more of the field", async () => {
    const w = world();
    const input = w.dom.add("riservato");
    w.dom.focus(input);
    await take(w);
    const x = await w.stream(W);
    await wait();
    expect(x.fields()).toHaveLength(1);
    // The person here types in the page: it is theirs again (BrowserHost publishes, the streams follow).
    w.hold.input("text");
    w.streams.holdersChanged();
    await wait();
    expect(x.fields().at(-1)).toMatchObject({ field: null });
    w.dom.focus(w.dom.add("dopo"));
    w.streams.holdersChanged();
    await wait();
    expect(x.fields()).toHaveLength(2);
    expect(JSON.stringify(x.fields())).not.toContain("dopo");
  });
});

describe("replacements", () => {
  it("a commit replacing a range is applied in one step only while its field and its text hold; else dropped «field», nothing inserted", async () => {
    const w = world();
    const input = w.dom.add("perche no");
    w.dom.focus(input);
    await take(w);
    const x = await w.stream(W);
    await wait();
    const element = x.fields().at(-1).field.element;
    const commit = (seq: number, over: object) => x.send({ t: "input", seq, target: w.target(), input: { kind: "commit", text: "perché", replace: [0, 6], field: element, was: "perche", ...over } });
    commit(1, { was: "percio" });
    commit(2, { field: element + 1 });
    commit(3, { field: undefined });
    commit(4, {});
    await wait(80);
    expect(x.dropped()).toEqual([1, 2, 3].map((seq) => ({ t: "dropped", seq, refused: "field" })));
    expect(input.value).toBe("perché no");
    expect(x.fields().at(-1)).toMatchObject({ applied: 4, field: { text: "perché no" } });
    // Never an insertion at the caret in its stead.
    expect(w.calls.filter(([m]) => m === "Input.insertText")).toEqual([]);
  });

  it("a password field takes no replacement from a window elsewhere: a right guess of its text is refused like a wrong one, and nothing changes", async () => {
    // The reading of 24 November, NEW-1: the check «the range still holds `was`» told a right guess from a
    // wrong one, so a holder could read a password out one character at a time while every field
    // message carried its text blank.
    const w = world();
    const secret = w.dom.add("hunter2");
    secret.type = "password";
    w.dom.focus(secret);
    await take(w);
    const x = await w.stream(W);
    await wait();
    const said = x.fields().at(-1).field;
    expect(said).toMatchObject({ text: "", secret: true });
    const commit = (seq: number, was: string, replace: [number, number]) => x.send({ t: "input", seq, target: w.target(), input: { kind: "commit", text: was, replace, field: said.element, was } });
    commit(1, "h", [0, 1]); // right
    commit(2, "x", [0, 1]); // wrong
    commit(3, "hunter2", [0, 7]); // the whole of it, right
    await wait(80);
    // The same answer to all three: nothing of the text is confirmed.
    expect(x.dropped()).toEqual([1, 2, 3].map((seq) => ({ t: "dropped", seq, refused: "field" })));
    expect(secret.value).toBe("hunter2");
    expect(w.calls.filter(([m]) => m === "Input.insertText")).toEqual([]);
    // The page's own step refuses it too, were the stream ever to ask (the field script, called as from afar).
    const { fieldReplace } = await import("./browser-remote-field");
    expect(fieldReplace({ element: said.element, start: 0, end: 1, was: "h", text: "h", until: 1 })).toContain('"afar":true');
  });

  it("a composition over a range is refused, and so is the rest of it up to its commit; a composition at the caret goes on", async () => {
    const w = world();
    w.dom.focus(w.dom.add("kana"));
    await take(w);
    const x = await w.stream(W);
    await wait();
    const t = w.target();
    x.send({ t: "input", seq: 1, target: t, input: { kind: "compose", text: "漢", start: 1, end: 1, replace: [0, 4], field: 1, was: "kana" } });
    x.send({ t: "input", seq: 2, target: t, input: { kind: "compose", text: "漢字", start: 2, end: 2 } });
    x.send({ t: "input", seq: 3, target: t, input: { kind: "commit", text: "漢字" } });
    x.send({ t: "input", seq: 4, target: t, input: { kind: "compose", text: "は", start: 1, end: 1 } });
    await wait(80);
    expect(x.dropped()).toEqual([1, 2, 3].map((seq) => ({ t: "dropped", seq, refused: "field" })));
    expect(w.calls.map(([m, p]) => [m, p.text])).toEqual([["Input.imeSetComposition", "は"]]);
  });

  it("a replacement on a stream of a window that does not hold the page is refused by the check before anything", async () => {
    const w = world();
    const input = w.dom.add("testo");
    w.dom.focus(input);
    await take(w);
    const watcher = await w.stream(W2);
    watcher.send({ t: "input", seq: 1, target: w.target(), input: { kind: "commit", text: "x", replace: [0, 5], field: 1, was: "testo" } });
    await wait();
    expect(watcher.dropped()).toEqual([{ t: "dropped", seq: 1, refused: "held" }]);
    expect(input.value).toBe("testo");
  });
});
