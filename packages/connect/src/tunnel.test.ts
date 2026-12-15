import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { readHead, upgradeAnswer, upgradeRequest } from "./tunnel";

const lines = (...l: string[]) => l.join("\r\n");
const upgrade = (first = "GET /events?token=t HTTP/1.1", ...more: string[]) =>
  lines(first, "Host: 127.0.0.1:1", "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: a2V5", ...more);

describe("what a tunnel may carry", () => {
  it("is a WebSocket upgrade of /events, read as the lines that were checked (the host makes the core's request again from them: host.ts toCore)", () => {
    expect(upgradeRequest(upgrade())).toEqual({
      target: "/events?token=t",
      headers: [["Host", "127.0.0.1:1"], ["Connection", "Upgrade"], ["Upgrade", "websocket"], ["Sec-WebSocket-Version", "13"], ["Sec-WebSocket-Key", "a2V5"]],
    });
    expect(upgradeRequest(upgrade("GET /events HTTP/1.1"))?.target).toBe("/events");
    expect(upgradeRequest(lines("GET /events HTTP/1.1", "Upgrade:   WebSocket  "))).toEqual({ target: "/events", headers: [["Upgrade", "WebSocket"]] });
  });

  it("is nothing else", () => {
    for (const head of [
      upgrade("POST /events HTTP/1.1"),
      upgrade("GET /rpc HTTP/1.1"),
      upgrade("GET /eventsx HTTP/1.1"),
      upgrade("GET /events/../rpc HTTP/1.1"),
      upgrade("GET /events HTTP/1.0"),
      upgrade("GET /events HTTP/1.1 extra"),
      upgrade("GET http://127.0.0.1/events HTTP/1.1"),
      upgrade(undefined, "Content-Length: 5"),
      upgrade(undefined, "Transfer-Encoding: chunked"),
      upgrade(undefined, "Upgrade: h2c"),
      upgrade(undefined, " folded: line"),
      upgrade(undefined, "no colon here"),
      upgrade(undefined, "Bad Name: x"),
      upgrade(undefined, "X-Bare: a\nb"),
      lines("GET /events HTTP/1.1", "Host: x", "Upgrade: h2c"),
      lines("GET /events HTTP/1.1", "Host: x"),
    ])
      expect(upgradeRequest(head), head).toBeUndefined();
  });

  it("goes on only when the core switched as asked: the accept this key makes, no extension, no subprotocol (the host checks it too now)", () => {
    const key = "dGhlIHNhbXBsZSBub25jZQ==";
    const accept = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";
    const ok = lines("HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`);
    expect(upgradeAnswer(ok, key)).toBe(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    for (const head of [
      lines("HTTP/1.1 101", "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Accept: wrong"),
      `${ok}\r\nSec-WebSocket-Extensions: permessage-deflate`,
      `${ok}\r\nSec-WebSocket-Protocol: token.secret`,
      lines("HTTP/1.1 1010 Nope", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`),
      lines("HTTP/1.1 302 Found", "Location: /", "Set-Cookie: a=b"),
      lines("HTTP/1.0 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`),
    ])
      expect(upgradeAnswer(head, key), head).toBeUndefined();
  });
});

describe("reading a head", () => {
  it("gives the head, and leaves what came after it in the stream, unread (read on demand: read.ts)", async () => {
    const from = new PassThrough();
    const read = readHead(from);
    from.write("GET /events HTTP/1.1\r\nHost: x\r\n");
    from.write("\r\nfirst bytes after");
    const { head } = await read;
    expect(head).toBe("GET /events HTTP/1.1\r\nHost: x");
    expect(String(from.read())).toBe("first bytes after");
  });

  it("refuses a head past its limit, one that never ends, and a stream that ends first", async () => {
    const big = new PassThrough();
    // The bound is LIMITS.head (16 KiB), no longer one a caller chooses.
    const tooBig = readHead(big);
    big.write("GET /events HTTP/1.1\r\n" + "X: y\r\n".repeat(3000));
    await expect(tooBig).rejects.toThrow(/too large/);
    await expect(readHead(new PassThrough(), 30)).rejects.toThrow(/in time/);
    const short = new PassThrough();
    const cut = readHead(short);
    short.end("GET /events HTTP/1.1\r\n");
    await expect(cut).rejects.toThrow(/before its head/);
  });
});
