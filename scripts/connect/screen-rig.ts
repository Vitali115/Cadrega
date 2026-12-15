// The processes of the screen check (scripts/connect/screen-check.mjs), bundled by it into its own
// temporary folder and run there, never part of the app. Each is one side of the check:
//
//   computer <dir> <relay> <service port>   the Computer: a fake core (its chats), the Connect host
//       with its relay agent, and the host's screen connector pointed at the check's own fake
//       screen service on a loopback port it owns (the host's internal argument: never 5900). Reads
//       the check's commands on stdin, one JSON per line; says JSON lines on stdout.
//   viewer <computer file>                  one viewing (viewer.ts) as `connect.mjs screen` runs it,
//       but with the check's own client standing for Screen Sharing (the viewing's internal
//       argument: never the real app). Its events on stdout; stdin's end ends it.
//   window <computer file>                  a window's Connect client on the same Computer, asking
//       its core every 200 ms: the chats' continuity while screens open and close.
import { subscribe } from "node:diagnostics_channel";
import type { Http2Stream, IncomingHttpHeaders } from "node:http2";
import { createInterface } from "node:readline";
import { Socket } from "node:net";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { call, fakeCore, remember } from "../../packages/connect/src/fake-core";
import { PROBE } from "../../packages/connect/src/fake-core";
import { startHost } from "../../packages/connect/src/host";
import { loadIdentity } from "../../packages/connect/src/identity";
import { startRelayAgent } from "../../packages/connect/src/relay-agent";
import { roomAt, seatOf, ticket, withRoom } from "../../packages/connect/src/room";
import { SCREEN_AUTHORITY, screenEventLine } from "../../packages/connect/src/screen";
import type { ScreenOpened, ScreenService } from "../../packages/connect/src/screen-service";
import { allowScreen, forgetDevice, readTrust, trustDevice } from "../../packages/connect/src/trust";
import { startViewer } from "../../packages/connect/src/viewer";
import { startClient } from "../../packages/connect/src/client";
import { carrierFor, readComputer } from "../../packages/connect/src/computer-file";

const [mode, ...rest] = process.argv.slice(2);
const say = (value: unknown) => void process.stdout.write(JSON.stringify(value) + "\n");
const lines = () => createInterface({ input: process.stdin, crlfDelay: Infinity });

/**
 * What this process holds now: handles and memory after a collection. The fake core's own record of
 * every request it served (the window's probes, five a second) is the rig's, not the host's: emptied
 * first, so that what is measured is the host and its relay agent.
 */
let forget: () => void = () => {};
function stats() {
  forget();
  (globalThis as { gc?: () => void }).gc?.();
  const memory = process.memoryUsage();
  const handles = (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles().length;
  // Every resource that keeps the process alive, timers included, by kind (TCPSocketWrap, Timeout…).
  const resources: Record<string, number> = {};
  for (const kind of process.getActiveResourcesInfo()) resources[kind] = (resources[kind] ?? 0) + 1;
  return { handles, resources, heapUsed: memory.heapUsed, rss: memory.rss, external: memory.external, arrayBuffers: memory.arrayBuffers };
}

/** Observe only the screen stream in this Node 24 rig, through Node's diagnostics channels. */
function screenStream(side: "server" | "client", opened?: (stream: Http2Stream) => void) {
  let screen: Http2Stream | undefined;
  subscribe(`http2.${side}.stream.created`, (message) => {
    const { stream, headers } = message as { stream: Http2Stream; headers: IncomingHttpHeaders };
    if (headers[":authority"] === SCREEN_AUTHORITY) {
      screen = stream;
      opened?.(stream);
    }
  });
  return () => screen;
}

/** Byte queues on one side of the screen, including a byte allowance for nghttp2's queued frames. */
function sample(stream: Http2Stream | undefined, socket: Socket | undefined) {
  const session = stream?.session;
  const frames = session?.state.outboundQueueSize;
  const frameSize = session?.remoteSettings.maxFrameSize;
  // Http2Stream.bufferSize already includes writableLength and Node's native pending writes.
  const writes = (stream as (Http2Stream & { bufferSize: number }) | undefined)?.bufferSize;
  if (!stream || stream.destroyed || !socket || socket.destroyed || !session || frames === undefined || frameSize === undefined || writes === undefined) {
    throw new Error("The screen's queues were unavailable during the bulk transfer");
  }
  const transport = session.socket as Socket;
  const queued =
    socket.readableLength + socket.writableLength +
    stream.readableLength + writes +
    transport.readableLength + transport.writableLength +
    frames * (frameSize + 9);
  const { rss, heapUsed, external } = stats();
  return { queued, rss, retained: heapUsed + external };
}

/** The connector the check gives the host: its own service's port on loopback, nothing verified (the identity check is proved apart). */
function checkService(port: number, connected: (socket: Socket) => void, created: (socket: Socket) => void): ScreenService {
  return {
    open: (signal, own) =>
      new Promise<ScreenOpened>((resolve) => {
        const socket = new Socket();
        own?.(socket);
        created(socket);
        socket.setNoDelay(true);
        const fail = () => (socket.destroy(), resolve({ ok: false, reason: "no-service" }));
        socket.once("error", fail);
        signal.addEventListener("abort", fail, { once: true });
        socket.once("connect", () => {
          socket.off("error", fail);
          socket.on("error", () => {});
          signal.removeEventListener("abort", fail);
          connected(socket);
          resolve({ ok: true, socket, who: "the check's fake service" });
        });
        if (signal.aborted) fail();
        else if (!socket.destroyed) socket.connect(port, "127.0.0.1");
      }),
  };
}

async function computer() {
  const [dir, relay, servicePort] = rest as [string, string, string];
  const identityDir = join(dir, "identity");
  const dataDir = join(dir, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const me = await loadIdentity(identityDir, "Mini");
  const core = await fakeCore(dataDir);
  forget = () => {
    core.seen.splice(0);
    core.started.splice(0);
    core.aborted.splice(0);
  };
  const input = lines();
  // The two that may come in: the viewing's Mac and a window's.
  const first = await new Promise<{ viewer: string; window: string }>((resolve) => input.once("line", (line) => resolve(JSON.parse(line))));
  await trustDevice(identityDir, first.viewer, "MacBook Pro");
  await trustDevice(identityDir, first.window, "Finestra");
  await allowScreen(identityDir, first.viewer, true);
  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  await withRoom(identityDir, async (token) => {
    const room = await roomAt(token, relay);
    // No floor between openings here (screen-door.ts SCREEN_FLOOR): the cycles open hundreds of
    // viewings in a row from one Mac. The floor's own tests are in screen.test.ts.
    const streams = new Set<Http2Stream>();
    const sockets = new Map<Socket, number>();
    let socketId = 0;
    let tracing = false;
    const emit = (value: Record<string, unknown>) => say(tracing ? { ...value, at: performance.timeOrigin + performance.now() } : value);
    const streamState = (stream: Http2Stream) => ({ id: stream.id, pending: stream.pending, headersSent: stream.headersSent, closed: stream.closed, destroyed: stream.destroyed, rstCode: stream.rstCode });
    const socketState = (socket: Socket, id: number, localPort = socket.localPort) => ({ id, localPort, readyState: socket.readyState, connecting: socket.connecting, destroyed: socket.destroyed, closed: socket.closed });
    const trace = (event: string, detail: unknown) => { if (tracing) emit({ trace: event, detail }); };
    const stream = screenStream("server", (opened) => {
      streams.add(opened);
      trace("stream created", streamState(opened));
      opened.once("finish", () => trace("stream writable finished", streamState(opened)));
      opened.once("close", () => {
        streams.delete(opened);
        trace("stream close observed", streamState(opened));
      });
    });
    const created = (socket: Socket) => {
      const id = ++socketId;
      sockets.set(socket, id);
      let localPort = socket.localPort;
      trace("host service socket created", socketState(socket, id, localPort));
      socket.once("connect", () => {
        localPort = socket.localPort;
        trace("host service socket connected", socketState(socket, id, localPort));
      });
      socket.once("close", () => {
        sockets.delete(socket);
        trace("host service socket close observed", socketState(socket, id, localPort));
      });
    };
    let screenSocket: Socket | undefined;
    const host = await startHost({ dataDir, listen: "127.0.0.1:0", identityDir, log: (line) => {
      console.error(`${new Date().toISOString()} host: ${line}`);
      trace("host log", line);
    } }, { screen: checkService(Number(servicePort), (socket) => (screenSocket = socket), created), screenFloor: { minMs: 0, capMs: 0 } });
    const screenState = () => ({
      door: host.screen.state ?? null,
      streams: [...streams].map(streamState),
      sockets: [...sockets].map(([socket, id]) => socketState(socket, id)),
    });
    const agent = startRelayAgent(token, {
      accept: host.accept,
      admits: async (seat, r) => (await readTrust(identityDir)).some((d) => seatOf(r, d.fingerprint) === seat),
    });
    host.screen.onChange((state) => emit({ screen: state ?? null, ...(tracing ? { resources: screenState() } : {}) }));
    await agent.ready;
    const until = Date.now() + 86_400_000;
    say({ ready: true, pid: process.pid, pin: me.fingerprint, room: room.room, tickets: { viewer: ticket(room, seatOf(room, first.viewer), until), window: ticket(room, seatOf(room, first.window), until) } });
    input.on("line", (line) => {
      const command = JSON.parse(line) as { t: string; peer?: string; id?: number };
      const answer = (value: Record<string, unknown>) => emit({ id: command.id, ...value });
      if (command.t === "trace") {
        tracing = true;
        return answer({ resources: screenState() });
      }
      trace("rig command", { id: command.id, command: command.t });
      if (command.t === "sample") return answer(sample(stream(), screenSocket));
      if (command.t === "stats") return answer({ stats: stats(), screen: host.screen.state ?? null });
      if (command.t === "allow") return void allowScreen(identityDir, command.peer!, true).then(() => answer({ done: true }));
      if (command.t === "deny") return void allowScreen(identityDir, command.peer!, false).then(() => answer({ done: true }));
      if (command.t === "remove") return void forgetDevice(identityDir, command.peer!).then(() => answer({ done: true }));
      if (command.t === "trust") return void trustDevice(identityDir, command.peer!, "MacBook Pro").then(() => allowScreen(identityDir, command.peer!, true)).then(() => answer({ done: true }));
      if (command.t === "stop") {
        const started = Date.now();
        trace("stop requested", screenState());
        return void host.screen.stop(command.peer).then(() => answer({ stopped: true, ms: Date.now() - started, resources: screenState() }));
      }
      if (command.t === "close") stop();
    });
    input.once("close", stop);
    await stopped;
    try {
      await host.close();
    } finally {
      await agent.close();
    }
  });
  await core.close();
  process.exit(0);
}

async function viewer() {
  const computerFile = await readComputer(rest[0]!);
  const stream = screenStream("client");
  let screenSocket: Socket | undefined;
  subscribe("net.server.socket", (message) => {
    const { socket } = message as { socket: Socket };
    if (socket.localPort === viewing.port) screenSocket = socket;
  });
  const viewing = startViewer(
    {
      carrier: carrierFor(computerFile),
      hostFingerprint: computerFile.pin,
      identityDir: computerFile.identity,
      acceptWithin: Number(rest[1] ?? 30_000),
      reconnectWithin: Number(rest[2] ?? 5000),
      log: (line) => console.error(`${new Date().toISOString()} viewer ${process.pid}: ${line}`),
      event: (event) => void process.stdout.write(screenEventLine(event)),
    },
    // The check's own client stands for Screen Sharing: admitted through the internal argument alone.
    { admits: async () => ({ ok: true, verdict: "apple", found: "the check's client" }) },
  );
  const input = lines();
  input.on("line", (line) => {
    const command = JSON.parse(line) as { t: string; id: number };
    if (command.t === "sample") say({ id: command.id, ...sample(stream(), screenSocket) });
  });
  input.once("close", () => void viewing.close());
  await viewing.ended;
  process.exit(0);
}

async function window() {
  const computerFile = await readComputer(rest[0]!);
  const client = remember(await startClient({ carrier: carrierFor(computerFile), hostFingerprint: computerFile.pin, identityDir: computerFile.identity, linkPath: join(rest[1]!, `link-${process.pid}.sock`) }));
  let ok = 0,
    failed = 0,
    downs = 0;
  client.events.on("down", () => downs++);
  const timer = setInterval(() => {
    void call(client.origin, PROBE).then(
      (answer) => (answer.status === 200 ? ok++ : failed++),
      () => failed++,
    );
  }, 200);
  say({ ready: true });
  const input = lines();
  input.on("line", (line) => {
    const command = JSON.parse(line) as { t: string; id?: number };
    if (command.t === "stats") say({ id: command.id, ok, failed, downs });
  });
  input.once("close", async () => {
    clearInterval(timer);
    await client.close();
    process.exit(0);
  });
}

/** A Connect identity made in `dir`; its fingerprint on stdout. */
async function identity() {
  say({ fingerprint: (await loadIdentity(rest[0]!, rest[1] ?? "Mac")).fingerprint });
}

await (mode === "computer" ? computer() : mode === "viewer" ? viewer() : mode === "window" ? window() : mode === "identity" ? identity() : Promise.reject(new Error(`no mode ${mode}`)));
