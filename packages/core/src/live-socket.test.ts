import { createServer, get, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { frame, readFrame, refuse, socketClient, streamClient, type LiveClient } from "./live-socket";

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** A server whose /events takes WebSockets, and what it learns of them. */
async function serve() {
  const live: LiveClient[] = [];
  let closed = 0;
  const server = createServer((_req, res) => res.end());
  server.on("upgrade", (req, socket) => {
    const client = socketClient(req, socket, () => closed++);
    if (client) live.push(client);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/events`;
  return { url, live, closed: () => closed };
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(ok()).toBe(true);
};

it.each([0, 1, 125, 126, 255, 65535, 65536, 70001])("frames %i UTF-8 bytes as unmasked, final server text", (length) => {
  const text = "é".repeat(Math.floor(length / 2)) + "x".repeat(length % 2);
  const data = frame(1, text);
  const head = length < 126 ? 2 : length < 65536 ? 4 : 10;
  expect(data[0]).toBe(0x81);
  expect(data[1]).toBe(head === 2 ? length : head === 4 ? 126 : 127);
  if (head === 4) expect(data.readUInt16BE(2)).toBe(length);
  if (head === 10) expect(data.readBigUInt64BE(2)).toBe(BigInt(length));
  expect(data.length).toBe(head + length);
  expect(data.toString("utf8", head)).toBe(text);
});

it("sends the events as text a browser's WebSocket reads, short and long", async () => {
  const { url, live } = await serve();
  const socket = new WebSocket(url),
    got: string[] = [];
  socket.onmessage = (event) => got.push(String(event.data));
  await new Promise((r) => (socket.onopen = r));
  await until(() => live.length === 1);
  const long = "x".repeat(70_000);
  for (const text of ['{"type":"reset"}', "é".repeat(200), long]) live[0]!.send(text);
  live[0]!.beat();
  await until(() => got.length === 3);
  expect(got).toEqual(['{"type":"reset"}', "é".repeat(200), long]);
  socket.close();
});

it("lets the page go when it closes, and closes the page when the core ends", async () => {
  const { url, live, closed } = await serve();
  const first = new WebSocket(url);
  await new Promise((r) => (first.onopen = r));
  first.close();
  await until(() => closed() === 1);
  const second = new WebSocket(url);
  let ended = false;
  second.onclose = () => (ended = true);
  await new Promise((r) => (second.onopen = r));
  await until(() => live.length === 2);
  live[1]!.end();
  await until(() => ended && closed() === 2);
});

it("refuses a request that is not a WebSocket's", async () => {
  const { url } = await serve();
  const answer = await new Promise<string>((done) => {
    const { port } = new URL(url.replace("ws:", "http:"));
    import("node:net").then(({ connect }) => {
      const socket = connect(Number(port), "127.0.0.1", () => socket.write("GET /events HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"));
      let text = "";
      socket.on("data", (c) => (text += c));
      socket.on("close", () => done(text));
    });
  });
  expect(answer).toMatch(/^HTTP\/1.1 400/);
});

it("reads masked frames whole or in pieces, and refuses unmasked or oversized ones", () => {
  const mask = Buffer.from([1, 2, 3, 4]),
    payload = Buffer.from("ping!"),
    masked = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]!));
  const whole = Buffer.concat([Buffer.from([0x89, 0x80 | payload.length]), mask, masked]);
  expect(readFrame(whole.subarray(0, 4))).toBe("short");
  const read = readFrame(whole);
  expect(read).toMatchObject({ opcode: 0x9, size: whole.length });
  expect(read !== "short" && read !== "bad" && read.payload.toString()).toBe("ping!");
  expect(readFrame(frame(0x1, payload))).toBe("bad");
  expect(readFrame(Buffer.from([0x81, 0xff, 0, 0, 0, 0, 0, 0x10, 0, 0]))).toBe("bad");
});

it("survives connections reset while they are refused or open", async () => {
  // As the core's upgrade handler: an error handler first, then a refusal or a socket.
  const server = createServer((_req, res) => res.end());
  let n = 0;
  server.on("upgrade", (req, socket) => {
    socket.on("error", () => socket.destroy());
    if (n++ % 2) refuse(socket, 401, "Unauthorized");
    else socketClient(req, socket, () => {});
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const { connect } = await import("node:net");
  for (let i = 0; i < 60; i++)
    await new Promise<void>((done) => {
      const socket = connect(port, "127.0.0.1", () => {
        socket.write(`GET /events HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, i).toString("base64")}\r\n\r\n`);
        socket.resetAndDestroy();
        done();
      });
      socket.on("error", () => done());
    });
  await new Promise((r) => setTimeout(r, 100));
  expect(server.listening).toBe(true);
});

/** A server whose every request becomes an event stream, and what its responses report. */
async function serveStream() {
  const live: { client: LiveClient; res: ServerResponse; errors: string[] }[] = [];
  const server = createServer((_req, res) => {
    const errors: string[] = [];
    // Counted here; with no listener at all, an 'error' of a response is thrown and ends the core.
    res.on("error", (error: NodeJS.ErrnoException) => errors.push(error.code ?? error.message));
    live.push({ client: streamClient(res), res, errors });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/events`;
  return { url, live };
}
it("an event stream the core has ended, or its page has left, takes no write and raises nothing", async () => {
  // 26 Nov 2026 (superfici): the core's close ends every stream, then Engine.close clears the
  // approvals and broadcasts to them: ERR_STREAM_WRITE_AFTER_END on a response with no
  // listener, an uncaught error that ended the core before its terminals and archive closed.
  const { url, live } = await serveStream();
  const pages = [get(url), get(url)];
  for (const page of pages) page.on("error", () => {});
  await until(() => live.length === 2);
  const [ended, left] = live as [(typeof live)[0], (typeof live)[0]];
  ended.client.end();
  ended.client.send('{"type":"approvals"}');
  ended.client.beat();
  // The helper died first: its connection is gone before the core's close.
  pages[1]!.destroy();
  await until(() => left.res.destroyed);
  left.client.send('{"type":"approvals"}');
  left.client.beat();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(ended.errors).toEqual([]);
  expect(left.errors).toEqual([]);
});
