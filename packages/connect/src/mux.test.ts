import { EventEmitter, once } from "node:events";
import { connect, constants, createServer, type ClientHttp2Session, type Http2Server, type Http2Session, type ServerHttp2Stream } from "node:http2";
import { connect as tcpConnect, createServer as createTcpServer, type AddressInfo, type Server as TcpServer, type Socket } from "node:net";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeWithin, endToEnd, keepAlive, receiveBody, resetSocket, sendsEnd, SESSION_CLOSE_MS } from "./mux";

let server: Http2Server | undefined;
let session: ClientHttp2Session | undefined;
afterEach(async () => {
  vi.useRealTimers();
  session?.destroy();
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = session = undefined;
});

it("bounds keepAlive's first observation of a draining session without sending a PING", () => {
  vi.useFakeTimers();
  const session = Object.assign(new EventEmitter(), {
    closed: true,
    destroyed: false,
    ping: vi.fn(),
    destroy: vi.fn(() => {
      session.destroyed = true;
      session.emit("close");
    }),
  });
  expect(SESSION_CLOSE_MS).toBe(10_000);
  const beat = 20;
  keepAlive(session as unknown as Http2Session, { every: beat, within: 10 });

  vi.advanceTimersByTime(beat + SESSION_CLOSE_MS - 1);
  expect(session.ping).not.toHaveBeenCalled();
  expect(session.destroy).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(session.destroy).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("destroys a gracefully closed session with a pending stream at its original deadline", async () => {
  const server = createServer();
  const requested = once(server, "stream");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const session = connect(`http://127.0.0.1:${port}`);
  session.on("error", () => {});
  const closed = new Promise<void>((resolve) => session.once("close", resolve));
  const stream = session.request({ ":path": "/" });
  stream.on("error", () => {});
  try {
    // The server has received the request but never responds, so the stream remains pending.
    const [pending] = await requested;
    expect(pending.closed).toBe(false);
    vi.useFakeTimers();

    closeWithin(session);
    expect(session.closed).toBe(true);
    vi.advanceTimersByTime(SESSION_CLOSE_MS - 1);
    expect(session.destroyed).toBe(false);
    closeWithin(session);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(session.destroyed).toBe(true);
  } finally {
    vi.useRealTimers();
    session.destroy();
    await closed;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("clears the timer on an observed close before the deadline without destroying the session", () => {
  vi.useFakeTimers();
  const session = Object.assign(new EventEmitter(), {
    closed: false,
    destroyed: false,
    close: vi.fn(() => { session.closed = true; }),
    destroy: vi.fn(),
  });

  closeWithin(session as unknown as Http2Session);
  expect(session.close).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(SESSION_CLOSE_MS - 1);
  session.emit("close");
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(SESSION_CLOSE_MS);
  expect(session.destroy).not.toHaveBeenCalled();
});

/** A server that answers as `answer` says, and what a client piping the answer with receiveBody ends up with. */
async function received(answer: (stream: ServerHttp2Stream) => void, options: { destroyedAtEnd?: boolean } = {}) {
  server = createServer();
  server.on("stream", (stream) => answer(stream));
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  session = connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  session.on("error", () => {});
  const stream = session.request({ ":path": "/" }, { endStream: true });
  const answerBody = receiveBody(stream);
  stream.on("error", () => {});
  // As Node does on its own «end» when this side's writing finished first: destroyed before any
  // later listener of that «end» runs.
  if (options.destroyedAtEnd) stream.once("end", () => stream.destroy());
  let body = "";
  let ended = false;
  let cut = false;
  const to = new Writable({
    write(chunk, _encoding, done) {
      body += chunk;
      done();
    },
  });
  to.once("finish", () => (ended = true));
  stream.once("response", () => answerBody.pipe(to, () => (cut = true)));
  await once(stream, "close");
  await new Promise((resolve) => setImmediate(resolve));
  return { body, ended, cut };
}

describe("a body over HTTP/2", () => {
  it("is whole when it closes with the end trailer", async () => {
    const result = await received((stream) => {
      stream.respond({ ":status": 200 }, { waitForTrailers: true });
      sendsEnd(stream);
      stream.end("all of it");
    });
    expect(result).toEqual({ body: "all of it", ended: true, cut: false });
  });

  it("is whole when the stream is already destroyed as its end is read (seen through the relay's carrier)", async () => {
    const result = await received(
      (stream) => {
        stream.respond({ ":status": 200 }, { waitForTrailers: true });
        sendsEnd(stream);
        stream.end("all of it");
      },
      { destroyedAtEnd: true },
    );
    expect(result).toEqual({ body: "all of it", ended: true, cut: false });
  });

  it("is cut when the peer resets it with NO_ERROR, which Node reads as an end", async () => {
    const result = await received((stream) => {
      stream.respond({ ":status": 200 }, { waitForTrailers: true });
      sendsEnd(stream);
      stream.write("the first half", () => stream.close(constants.NGHTTP2_NO_ERROR));
    });
    expect(result).toEqual({ body: "the first half", ended: false, cut: true });
  });

  it("is cut when it ends without saying it was whole", async () => {
    const result = await received((stream) => {
      stream.respond({ ":status": 200 });
      stream.end("no trailer");
    });
    expect(result.ended).toBe(false);
    expect(result.cut).toBe(true);
  });
});

describe("headers end to end", () => {
  it("drops pseudo-headers, hop-by-hop ones, Host and those Connection names", () => {
    expect(
      endToEnd({
        ":path": "/x",
        host: "a",
        connection: "keep-alive, X-Secret",
        "keep-alive": "timeout=5",
        "x-secret": "1",
        "proxy-authorization": "p",
        te: "trailers",
        "transfer-encoding": "chunked",
        upgrade: "h2c",
        "content-type": "application/json",
        "set-cookie": ["a=1", "b=2"],
      }),
    ).toEqual({ "content-type": "application/json", "set-cookie": ["a=1", "b=2"] });
  });
});

/** The TCP sockets this process holds: each one keeps the event loop alive until its handle closes. */
const tcpHandles = () => process.getActiveResourcesInfo().filter((kind) => kind === "TCPSocketWrap").length;
/** What a socket did within `within` ms: «close», or nothing. */
const closedWithin = (socket: Socket, within = 1500) =>
  new Promise<"closed" | "no close">((resolve) => {
    socket.once("close", () => resolve("closed"));
    setTimeout(() => resolve("no close"), within).unref();
  });

describe("a socket cut with resetSocket", () => {
  let core: TcpServer | undefined;
  const coreSides: Socket[] = [];
  afterEach(async () => {
    await Promise.all(
      coreSides.splice(0).map((side) => (side.closed ? undefined : (side.destroy(), once(side, "close")))),
    );
    if (core) await new Promise<void>((resolve) => core!.close(() => resolve()));
    core = undefined;
  });

  /**
   * A socket to a «core» as the host makes its tunnels' sockets (net.connect, not half open: its
   * writing ends by itself once the other side has ended), what the core's side saw, and what this
   * side reported (an error is never expected: a cut is said by resetSocket's caller).
   */
  async function toCore(onCoreSide: (side: Socket) => void = () => {}) {
    const coreSaw = { end: false, reset: false, closed: false };
    core = createTcpServer((side) => {
      coreSides.push(side);
      side.on("error", (error: NodeJS.ErrnoException) => (coreSaw.reset ||= error.code === "ECONNRESET"));
      side.on("end", () => (coreSaw.end = true));
      side.once("close", () => (coreSaw.closed = true));
      side.resume();
      onCoreSide(side);
    });
    await new Promise<void>((resolve) => core!.listen(0, "127.0.0.1", resolve));
    // What earlier tests left closing has closed: the count is this test's own.
    for (let tries = 0; tries < 50 && tcpHandles() > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 10));
    const baseline = tcpHandles();
    const socket = tcpConnect((core.address() as AddressInfo).port, "127.0.0.1");
    const errors: string[] = [];
    socket.on("error", (error: NodeJS.ErrnoException) => errors.push(error.code ?? error.message));
    socket.resume();
    await once(socket, "connect");
    return { socket, errors, coreSaw, baseline };
  }

  /** Gone: this socket and the core's side closed, and the process holds no more TCP handles than before them. */
  async function gone(socket: Socket, closed: Promise<string>, coreSaw: { closed: boolean }, baseline: number) {
    expect(await closed).toBe("closed");
    for (let tries = 0; tries < 50 && (!coreSaw.closed || tcpHandles() > baseline); tries++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(socket.destroyed).toBe(true);
    expect(coreSaw.closed).toBe(true);
    expect(tcpHandles()).toBe(baseline);
  }

  it("closes a socket the core ended first, cut while its own end is shut down (the host's session cut: host.ts cut())", async () => {
    const { socket, errors, coreSaw, baseline } = await toCore((side) => side.end());
    const closed = closedWithin(socket);
    // The core's FIN is read: Node ends this socket's writing in a tick it queues after this
    // listener's, and the cut comes in the tick after that, while the FIN is still being shut down,
    // as when the session's cut falls in the same turn of the loop as the core's FIN.
    let endedAtCut: boolean | undefined;
    socket.once("end", () =>
      process.nextTick(() =>
        process.nextTick(() => {
          endedAtCut = socket.writableEnded;
          resetSocket(socket);
        }),
      ),
    );
    await gone(socket, closed, coreSaw, baseline);
    expect(endedAtCut).toBe(true);
    expect(errors).toEqual([]);
  });

  it("closes a socket whose own end() ran in the same turn", async () => {
    const { socket, errors, coreSaw, baseline } = await toCore();
    const closed = closedWithin(socket);
    socket.end();
    resetSocket(socket);
    await gone(socket, closed, coreSaw, baseline);
    expect(errors).toEqual([]);
    expect(coreSaw.end).toBe(true);
  });

  it("destroys a socket still connecting: not writable when the cut returns, its handle gone (GPT-6.2 Astra's tenth reading)", async () => {
    core = createTcpServer((side) => {
      coreSides.push(side);
      side.on("error", () => {});
      side.resume();
    });
    await new Promise<void>((resolve) => core!.listen(0, "127.0.0.1", resolve));
    for (let tries = 0; tries < 50 && tcpHandles() > 0; tries++) await new Promise((resolve) => setTimeout(resolve, 10));
    const baseline = tcpHandles();
    const socket = tcpConnect((core.address() as AddressInfo).port, "127.0.0.1");
    const errors: string[] = [];
    socket.on("error", (error: NodeJS.ErrnoException) => errors.push(error.code ?? error.message));
    const closed = closedWithin(socket);
    expect(socket.connecting).toBe(true);
    resetSocket(socket);
    // A reset asked of a connecting socket waits for its connection: until then it would take writes.
    expect(socket.writable).toBe(false);
    expect(await closed).toBe("closed");
    for (let tries = 0; tries < 50 && tcpHandles() > baseline; tries++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(tcpHandles()).toBe(baseline);
    expect(errors).toEqual([]);
  });

  it("still resets a socket that is writing: the core hears the cut at once, never an end", async () => {
    const { socket, errors, coreSaw, baseline } = await toCore();
    const closed = closedWithin(socket);
    socket.write("part of a frame");
    resetSocket(socket);
    await gone(socket, closed, coreSaw, baseline);
    expect(errors).toEqual([]);
    expect(coreSaw).toMatchObject({ end: false, reset: true });
  });
});
