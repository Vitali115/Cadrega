// The network in front of the relay, in the checks on this Mac (docs/connect.md, «La prova del
// relay su un Mac solo»): a TCP pipe that passes every byte untouched and keeps a copy, both ways,
// per connection. What the relay is given is then read from the copy as the relay would read it:
// each request's head (method, path, headers), then each WebSocket frame, unmasked, and inflated
// when it is compressed (under wrangler dev the runtime's own entry agrees to permessage-deflate
// whatever the Worker's no_web_socket_compression flag says; deployed, the flag holds: DEPLOY.md).
import { createConnection, createServer } from "node:net";
import { constants, createInflateRaw } from "node:zlib";

/** Parses one direction of one connection: an HTTP head, then WebSocket frames. */
function reader(masked) {
  let buffer = Buffer.alloc(0);
  let head;
  let fragments = [];
  let fragmentType = 0;
  let fragmentCompressed = false;
  const frames = [];
  let garbled = false;
  // permessage-deflate with context takeover: one inflater per direction, messages in order.
  let inflater;
  let inflating = Promise.resolve();
  const inflate = (entry, payload) => {
    inflater ??= createInflateRaw({ windowBits: 15 });
    inflating = inflating.then(
      () =>
        new Promise((done) => {
          const out = [];
          const take = (chunk) => out.push(chunk);
          inflater.on("data", take);
          inflater.write(Buffer.concat([payload, Buffer.from([0, 0, 0xff, 0xff])]));
          inflater.flush(constants.Z_SYNC_FLUSH, () => {
            inflater.off("data", take);
            entry.data = Buffer.concat(out);
            done();
          });
        }),
    );
  };
  const take = (chunk) => {
    if (garbled) return;
    buffer = Buffer.concat([buffer, chunk]);
    if (head === undefined) {
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      head = buffer.subarray(0, end).toString("latin1");
      buffer = buffer.subarray(end + 4);
    }
    for (;;) {
      if (buffer.length < 2) return;
      // RSV1 is permessage-deflate; RSV2 and RSV3 mean nothing here, and a frame with them is not read.
      if (buffer[0] & 0x30) return void (garbled = true);
      const compressed = (buffer[0] & 0x40) !== 0;
      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      const hasMask = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let at = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        at = 10;
      }
      if (hasMask !== masked) return void (garbled = true);
      const key = hasMask ? buffer.subarray(at, at + 4) : undefined;
      if (hasMask) at += 4;
      if (buffer.length < at + length) return;
      const payload = Buffer.from(buffer.subarray(at, at + length));
      if (key) for (let i = 0; i < payload.length; i++) payload[i] ^= key[i & 3];
      buffer = buffer.subarray(at + length);
      if (opcode >= 8) frames.push({ type: opcode, data: payload });
      else {
        if (opcode !== 0) (fragmentType = opcode), (fragmentCompressed = compressed);
        fragments.push(payload);
        if (fin) {
          const entry = { type: fragmentType, data: Buffer.concat(fragments), compressed: fragmentCompressed };
          frames.push(entry);
          if (fragmentCompressed) inflate(entry, entry.data);
          fragments = [];
        }
      }
    }
  };
  return { take, frames, head: () => head, garbled: () => garbled, settled: () => inflating };
}

export async function startRelayTap({ upstream }) {
  const target = new URL(upstream.replace(/^ws/, "http"));
  const started = Date.now();
  const connections = [];
  const sockets = new Set();
  const server = createServer((near) => {
    const far = createConnection({ host: target.hostname, port: Number(target.port) });
    const record = { at: Date.now() - started, up: reader(true), down: reader(false), closed: undefined, last: { up: 0, down: 0 } };
    connections.push(record);
    sockets.add(near).add(far);
    near.on("data", (chunk) => {
      record.up.take(chunk);
      record.last.up = Date.now() - started;
      far.write(chunk);
    });
    far.on("data", (chunk) => {
      record.down.take(chunk);
      record.last.down = Date.now() - started;
      near.write(chunk);
    });
    const end = (by) => () => {
      record.closed ??= { at: Date.now() - started, by };
      near.destroy();
      far.destroy();
      sockets.delete(near);
      sockets.delete(far);
    };
    near.on("close", end("client")).on("error", end("client"));
    far.on("close", end("relay")).on("error", end("relay"));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const view = () =>
    connections.map((c) => {
      const [requestLine = "", ...lines] = (c.up.head() ?? "").split("\r\n");
      const [method, url] = requestLine.split(" ");
      const headers = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 1).trim()]));
      const status = (c.down.head() ?? "").split(" ")[1];
      // Only a connection the relay switched to WebSocket carries frames; any other is its head alone.
      const socket = status === "101";
      return { method, url, headers, status, up: socket ? c.up.frames : [], down: socket ? c.down.frames : [], garbled: socket && (c.up.garbled() || c.down.garbled()), closed: c.closed, last: c.last };
    });
  return {
    url: `ws://127.0.0.1:${server.address().port}`,
    started,
    /** Each connection as the relay read it (after `settled`, every compressed frame inflated). */
    connections: view,
    settled: () => Promise.all(connections.flatMap((c) => [c.up.settled(), c.down.settled()])),
    /** Everything the relay was given, as bytes to search: request heads and frame payloads, both ways. */
    everything: () =>
      Buffer.concat(view().flatMap((c) => [Buffer.from(`${c.method} ${c.url}\n${JSON.stringify(c.headers)}\n`), ...c.up.map((f) => f.data), ...c.down.map((f) => f.data)])),
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((done) => server.close(done));
    },
  };
}
