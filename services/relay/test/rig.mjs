// What stands between the computers and the relay in the checks on this Mac (docs/connect.md,
// «Il relay»): a WebSocket proxy in front of the relay that keeps everything the relay is given
// (each request's method, path and headers, each frame's payload, unmasked, both ways), so a
// check can search it. With `tamper` (a key and certificate of its own), it is a relay in the
// middle that tampers: a pairing's window is met by its own TLS, and the Computer by another,
// with everything inside passed on, so each side ends up in a session with it.
import { createServer } from "node:http";
import { Duplex } from "node:stream";
import { connect as tlsConnect, createServer as createTlsServer } from "node:tls";
import { WebSocket, WebSocketServer } from "ws";

const closeCode = (code) => (code >= 4000 && code < 5000) || code === 1000 || code === 1001 ? code : 1000;

export async function startRelayWatch({ upstream, tamper }) {
  const seen = { requests: [], frames: [], tampered: 0, closes: [] };
  const started = Date.now();
  seen.flow = {};
  const keep = (data, binary, way, url) => {
    seen.frames.push({ way, binary, data: binary ? Buffer.from(data) : Buffer.from(data).toString("utf8") });
    const flow = (seen.flow[url] ??= { "to-relay": 0, "to-client": 0, bytes: 0 });
    flow[way] = Date.now() - started;
    flow.bytes += data.length;
  };
  const server = createServer(async (req, res) => {
    seen.requests.push({ method: req.method, url: req.url, headers: { ...req.headers } });
    const answer = await fetch(upstream.replace(/^ws/, "http") + req.url, { method: req.method }).catch(() => undefined);
    if (!answer) return void res.writeHead(502).end();
    res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "text/plain" }).end(Buffer.from(await answer.arrayBuffer()));
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 << 20 });
  const live = new Set();
  server.on("upgrade", (req, socket, head) => {
    seen.requests.push({ method: req.method, url: req.url, headers: { ...req.headers } });
    socket.on("error", () => socket.destroy());
    const up = new WebSocket(upstream + req.url, { perMessageDeflate: false });
    live.add(up);
    up.once("close", () => live.delete(up));
    const early = [];
    let down;
    up.on("message", (data, binary) => (down ? forward(data, binary) : early.push([data, binary])));
    const forward = (data, binary) => {
      keep(data, binary, "to-client", req.url);
      if (down.readyState === WebSocket.OPEN) down.send(data, { binary });
    };
    up.on("unexpected-response", (_request, response) => {
      socket.end(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      up.terminate();
    });
    up.on("error", () => socket.destroy());
    up.on("open", () =>
      wss.handleUpgrade(req, socket, head, (ws) => {
        live.add(ws);
        ws.once("close", () => live.delete(ws));
        if (tamper && /^\/v1\/pairings\/[^/]+\/client$/.test(req.url)) return inTheMiddle(ws, up, early);
        down = ws;
        for (const [data, binary] of early.splice(0)) forward(data, binary);
        ws.on("message", (data, binary) => {
          keep(data, binary, "to-relay", req.url);
          if (up.readyState === WebSocket.OPEN) up.send(data, { binary });
        });
        ws.on("close", (code, reason) => (seen.closes.push({ at: Date.now() - started, url: req.url, by: "client", code, reason: String(reason) }), up.close(closeCode(code), reason)));
        up.on("close", (code, reason) => (seen.closes.push({ at: Date.now() - started, url: req.url, by: "relay", code, reason: String(reason) }), ws.close(closeCode(code), reason)));
        ws.on("error", () => up.terminate());
      }),
    );
  });

  /** A pairing met by its own TLS on both sides: the window's and the Computer's sessions are with it. */
  function inTheMiddle(window, computer, early) {
    seen.tampered++;
    const asStream = (ws) => {
      const stream = new Duplex({ read() {}, write: (chunk, _e, done) => (ws.readyState === WebSocket.OPEN && ws.send(chunk, { binary: true }), done()), final: (done) => (ws.close(1000), done()) });
      ws.on("message", (data, binary) => binary && stream.push(Buffer.from(data)));
      ws.on("close", () => stream.push(null));
      return stream;
    };
    const tls = { minVersion: "TLSv1.3", maxVersion: "TLSv1.3", sigalgs: "ed25519", ALPNProtocols: ["cadrega-pair"], key: tamper.keyPem, cert: tamper.certPem, rejectUnauthorized: false };
    const opened = early.some(([data, binary]) => !binary && String(data) === '{"t":"open"}');
    const start = () => {
      const fromWindow = asStream(window);
      const toComputer = asStream(computer);
      window.send('{"t":"open"}');
      const server = createTlsServer({ ...tls, requestCert: true });
      server.once("secureConnection", (windowSide) => {
        const computerSide = tlsConnect({ ...tls, socket: toComputer, checkServerIdentity: () => undefined });
        computerSide.once("secureConnect", () => {
          windowSide.pipe(computerSide);
          computerSide.pipe(windowSide);
        });
        computerSide.on("error", () => windowSide.destroy());
        windowSide.on("error", () => computerSide.destroy());
      });
      server.emit("connection", fromWindow);
    };
    if (opened) start();
    else computer.once("message", (data, binary) => !binary && String(data) === '{"t":"open"}' && start());
    window.on("close", () => computer.close(1000));
    computer.on("close", () => window.close(1000));
  }

  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `ws://127.0.0.1:${server.address().port}`,
    seen,
    started,
    /** Everything the relay was given, as bytes to search. */
    everything: () =>
      Buffer.concat([
        Buffer.from(JSON.stringify(seen.requests)),
        ...seen.frames.map((f) => (Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data))),
      ]),
    close: async () => {
      for (const ws of live) ws.terminate();
      await new Promise((done) => server.close(done));
    },
  };
}
