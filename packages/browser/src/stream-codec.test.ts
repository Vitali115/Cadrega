import { describe, expect, it } from "vitest";
import { BROWSER_STREAM_MAX_MESSAGE } from "../../contracts/src/browser-remote";
import { StreamDecoder, encodeFrame, encodeJson, jpegSize } from "./stream-codec";
import { remoteInput } from "./remote-input";

/** Delivery 3, a page's stream in bytes, and the holder's input as the page applies it. */
const header = { stream: "s", frameId: 3, pageId: "p", pageLife: 1, document: 2, geometry: 1, css: { width: 1280, height: 800 }, image: { width: 640, height: 400 }, cursor: null };
// The start of a JPEG with a start-of-frame for 640 × 400.
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x90, 0x02, 0x80, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

describe("the stream's bytes", () => {
  it("JSON and frames, read back whole however the bytes arrive", () => {
    const bytes = Buffer.concat([encodeJson({ t: "ack", frameId: 1 }), encodeFrame(header, jpeg)!, encodeJson({ t: "end", reason: "off" })]);
    const decoder = new StreamDecoder();
    const out = [];
    for (let i = 0; i < bytes.length; i += 3) out.push(...decoder.push(bytes.subarray(i, i + 3)));
    expect(out).toEqual([
      { kind: "json", message: { t: "ack", frameId: 1 } },
      { kind: "frame", header, jpeg },
      { kind: "json", message: { t: "end", reason: "off" } },
    ]);
  });

  it("a frame that would not fit is not made (the source makes it smaller); a message announced too long ends the stream", () => {
    expect(encodeFrame(header, Buffer.alloc(BROWSER_STREAM_MAX_MESSAGE))).toBeNull();
    const long = Buffer.alloc(5);
    long.writeUInt32BE(BROWSER_STREAM_MAX_MESSAGE + 1, 0);
    expect(() => new StreamDecoder().push(long)).toThrow();
  });

  it("reads a JPEG's size from its start of frame", () => {
    expect(jpegSize(jpeg)).toEqual({ width: 640, height: 400 });
    expect(jpegSize(Buffer.from([1, 2, 3]))).toBeNull();
  });
});

describe("the holder's input as the page applies it", () => {
  it("pointer, wheel, keys with their commands, text, composition; what the hold must recognise", () => {
    expect(remoteInput({ kind: "mouse", type: "mouseDown", x: 10, y: 20, button: "left", clickCount: 1, modifiers: ["shift"] })).toEqual({
      calls: [{ method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 10, y: 20, button: "left", buttons: 1, clickCount: 1, modifiers: 8 } }],
      expect: { kind: "mouseDown", x: 10, y: 20 },
    });
    expect(remoteInput({ kind: "mouse", type: "mouseUp", x: 10, y: 20, button: "left", clickCount: 1, modifiers: [] }).expect).toBeUndefined();
    expect(remoteInput({ kind: "wheel", x: 1, y: 2, deltaX: 0, deltaY: -40, phase: "began", modifiers: [] })).toMatchObject({ calls: [{ params: { type: "mouseWheel", deltaY: -40 } }], expect: { kind: "mouseWheel" } });
    expect(remoteInput({ kind: "key", type: "keyDown", key: "Backspace", code: "Backspace", keyCode: 8, modifiers: ["meta"], commands: ["deleteToBeginningOfLine"] })).toEqual({
      calls: [{ method: "Input.dispatchKeyEvent", params: { type: "rawKeyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, modifiers: 4, commands: ["deleteToBeginningOfLine"] } }],
      expect: { kind: "keyDown", key: "Backspace" },
    });
    expect(remoteInput({ kind: "text", text: "ciao" }).calls).toEqual([{ method: "Input.insertText", params: { text: "ciao" } }]);
    expect(remoteInput({ kind: "compose", text: "は", start: 0, end: 1 }).calls).toEqual([{ method: "Input.imeSetComposition", params: { text: "は", selectionStart: 0, selectionEnd: 1 } }]);
    expect(remoteInput({ kind: "edit", command: "copy" })).toEqual({ calls: [], edit: "copy" });
    // Paste never takes this Computer's clipboard: it comes with the holder's text, by its own command.
    expect(remoteInput({ kind: "edit", command: "paste" })).toEqual({ calls: [] });
  });
});
