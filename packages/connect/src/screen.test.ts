import { connect as h2Connect, createServer as h2Server, type ClientHttp2Session } from "node:http2";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer, type Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acceptChannel, openChannel } from "./channel";
import { CLIENT_MARK, PROTOCOL_VERSION } from "./mux";
import { dialTcp } from "./fake-core";
import { SCREEN_SHUTDOWN_NOTICE_MS, startHost, type Host } from "./host";
import { loadIdentity } from "./identity";
import { readHostCommand, readHostEvent } from "./host-events";
import { HOST_REFUSALS, SCREEN_AUTHORITY, closeOf, readScreenEvent, screenEventLine, splice, type ScreenEnd, type ScreenEvent } from "./screen";
import type { ScreenOpened, ScreenService } from "./screen-service";
import { SCREEN_FLOOR, SCREEN_HOST_IDLE_MS, type ScreenFloor } from "./screen-door";
import { allowScreen, forgetDevice, readScreen, screenAllowed, trustDevice } from "./trust";
import { screenEndSay, watchingSay } from "../../contracts/src/computers";
import { ACCEPT_WITHIN_MS, SCREEN_VIEWER_IDLE_MS, startViewer, type Viewer, type ViewerInternals } from "./viewer";
import { until, within } from "./rig";

/**
 * The screen of a Computer (docs/connect.md, «Lo schermo di un Computer»): the consent, the host's
 * door to its one place, the viewing with its verified handoff, and ONE close for every end. The
 * screen service is a fake of the test's own on a loopback port it owns, given to the
 * host through its internal argument; the viewer is a test client admitted through the viewing's
 * internal argument. Nothing here opens Screen Sharing or touches this Mac's screen.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "connect-screen-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A screen service of the test's own: speaks first like RFB, then counts and echoes; every socket kept until it closes. */
async function fakeService(options: { echo?: boolean } = {}) {
  const sockets = new Set<Socket>();
  const ended: Socket[] = [];
  let received = 0;
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => (sockets.delete(socket), ended.push(socket)));
    socket.write("RFB 003.889\n");
    socket.on("data", (data: Buffer) => {
      received += data.length;
      if (options.echo !== false) socket.write(data);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  cleanup.push(() => new Promise<void>((resolve) => (sockets.forEach((s) => s.destroy()), server.close(() => resolve()))));
  return {
    port,
    sockets,
    ended,
    get received() {
      return received;
    },
  };
}

/** The connector a test gives the host: its own service's port, and a gate it may hold the attempt at. */
function connectorTo(port: number, gate?: { wait?: Promise<void>; opened?: Array<Promise<ScreenOpened>> }): ScreenService {
  return {
    open(signal, created) {
      const attempt = (async (): Promise<ScreenOpened> => {
        if (gate?.wait) await gate.wait;
        const socket = new Socket();
        created?.(socket);
        socket.on("error", () => {});
        socket.connect(port, "127.0.0.1");
        await once(socket, "connect");
        if (signal.aborted) {
          socket.destroy();
          return { ok: false, reason: "unverified" };
        }
        return { ok: true, socket };
      })();
      gate?.opened?.push(attempt);
      return attempt;
    },
  };
}

/** No floor between openings unless a test asks for one (the floor's own tests): most open many viewings in a row. */
const NO_FLOOR: ScreenFloor = { minMs: 0, capMs: 0 };

async function stage(options: { consent?: boolean; service?: ScreenService; port?: number; floor?: ScreenFloor; now?: () => number; hostIdleMs?: number } = {}) {
  const dir = await scratch();
  const hostDir = join(dir, "host"),
    viewerDir = join(dir, "viewer"),
    otherDir = join(dir, "other");
  await loadIdentity(hostDir, "Mini");
  const me = await loadIdentity(viewerDir, "Laptop");
  await trustDevice(hostDir, me.fingerprint, "MacBook Pro");
  if (options.consent !== false) await allowScreen(hostDir, me.fingerprint, true);
  // Another paired Mac, with the consent too: for what is per Mac.
  const other = await loadIdentity(otherDir, "Desk");
  await trustDevice(hostDir, other.fingerprint, "iMac");
  await allowScreen(hostDir, other.fingerprint, true);
  const service = options.service ?? connectorTo(options.port!);
  const hostLog: string[] = [];
  const host: Host = await startHost({ dataDir: dir, listen: "127.0.0.1:0", identityDir: hostDir, log: (line) => hostLog.push(line) }, { screen: service, screenFloor: options.floor ?? NO_FLOOR, screenNow: options.now, screenIdleMs: options.hostIdleMs });
  cleanup.push(() => host.close());
  const states: Array<string> = [];
  host.screen.onChange((state) => states.push(state ? `${state.name}:${state.state}` : "none"));
  const carriers: Socket[] = [];
  const view = (internals: ViewerInternals = {}, more: { acceptWithin?: number; reconnectWithin?: number; from?: "other" } = {}) => {
    const events: ScreenEvent[] = [];
    const log: string[] = [];
    const { from, ...rest } = more;
    const viewer = startViewer(
      {
        carrier: () => dialTcp(host.address.port).then((s) => (carriers.push(s), s)),
        hostFingerprint: host.fingerprint,
        identityDir: from === "other" ? otherDir : viewerDir,
        event: (event) => events.push(event),
        log: (line) => log.push(line),
        acceptWithin: 2000,
        reconnectWithin: 200,
        ...rest,
      },
      { admits: internals.admits ?? (async () => ({ ok: true, verdict: "apple", found: "the test's viewer" })) },
    );
    cleanup.push(() => viewer.close());
    const ready = () => until(() => events.some((e) => e.kind === "ready" || e.kind === "closed"), 8000).then(() => events.find((e) => e.kind === "ready") as { port: number } | undefined);
    return { viewer, events, ready, log };
  };
  const raw = async () => {
    const secure = await openChannel(await dialTcp(host.address.port), me, host.fingerprint);
    const session = h2Connect("http://cadrega-screen", { createConnection: () => secure });
    session.on("error", () => {});
    cleanup.push(() => session.destroy());
    return session;
  };
  return { dir, hostDir, me, other, host, states, view, raw, carriers, hostLog };
}

/** The test's viewer: connects to the viewing's port and reads. */
async function client(port: number) {
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => {});
  await once(socket, "connect");
  const got: Buffer[] = [];
  socket.on("data", (d: Buffer) => got.push(d));
  return { socket, text: () => Buffer.concat(got).toString("latin1") };
}

const refusedAt = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => (socket.destroy(), resolve(false)));
    socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code === "ECONNREFUSED"));
  });

/** A reset may win the race against the outgoing socket's "connect" event. */
async function rejectedBytes(port: number) {
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => {});
  const closed = closeOf(socket);
  let bytes = 0;
  socket.on("data", (data: Buffer) => (bytes += data.length));
  socket.once("connect", () => socket.write("do not forward"));
  await within(closed, 3000, "the refused socket closed");
  return bytes;
}

const endOf = (viewer: Viewer) => within(viewer.ended, 8000, "the viewing's end");
async function refusedBeforePort(v: { viewer: Viewer; events: ScreenEvent[] }, why: ScreenEnd) {
  expect(await endOf(v.viewer)).toBe(why);
  expect(v.viewer.port).toBeUndefined();
  expect(v.events).toEqual([expect.objectContaining({ kind: "closed", why })]);
}

const dial = async (v: { ready(): Promise<{ port: number } | undefined> }) => client((await v.ready())!.port);
const screenRequest = (session: ClientHttp2Session, authority = SCREEN_AUTHORITY) => {
  const stream = session.request({ ":method": "CONNECT", ":authority": authority, [CLIENT_MARK]: String(PROTOCOL_VERSION) });
  stream.on("error", () => {});
  stream.resume();
  return { stream, headers: once(stream, "response").then(([headers]) => headers), closed: closeOf(stream) };
};
const apple = { ok: true, verdict: "apple", found: "fixture Apple viewer" } as const;
const greeting = (c: { text(): string }) => until(() => c.text().startsWith("RFB 003.889\n"));


describe("the consent, on the Computer, per paired Mac", () => {
  it("is off by default, on only for a computer of the list, gone with «Rimuovi» and with a pairing made again", async () => {
    const dir = await scratch();
    const a = (await loadIdentity(join(dir, "a"), "A")).fingerprint;
    const b = (await loadIdentity(join(dir, "b"), "B")).fingerprint;
    const host = join(dir, "host");
    await loadIdentity(host, "Host");
    expect(await readScreen(host)).toEqual(new Set());
    await trustDevice(host, a, "A");
    expect(await screenAllowed(host, a)).toBe(false);
    // Not in the list: nothing is given.
    expect(await allowScreen(host, b, true)).toBe(false);
    expect(await screenAllowed(host, b)).toBe(false);
    expect(await allowScreen(host, a, true)).toBe(true);
    expect(await screenAllowed(host, a)).toBe(true);
    await allowScreen(host, a, false);
    expect(await screenAllowed(host, a)).toBe(false);
    await allowScreen(host, a, true);
    await forgetDevice(host, a);
    expect(await screenAllowed(host, a)).toBe(false);
    // Paired again: off again.
    await trustDevice(host, a, "A");
    expect(await screenAllowed(host, a)).toBe(false);
    await allowScreen(host, a, true);
    await trustDevice(host, a, "A again");
    expect(await screenAllowed(host, a)).toBe(false);
  });
});

describe("the host's door and the viewing", () => {
  it("consent off refuses the first stream with no local port or ready event", async () => {
    const service = await fakeService();
    const { view } = await stage({ consent: false, port: service.port });
    await refusedBeforePort(view(), "off");
    expect(service.ended.length + service.sockets.size).toBe(0);
  });

  it.each(["no-service", "not-apple", "unverified"] as const)(
    "a first service refusal (%s) opens no local port and sends no ready event", async (reason) => {
      const { view } = await stage({ service: { open: async () => ({ ok: false, reason }) } });
      await refusedBeforePort(view(), reason);
    },
  );

  it("waits for the Computer's yes before listening and gives the held stream to the first verified local connection", async () => {
    const service = await fakeService();
    const opener = connectorTo(service.port);
    let checks = 0;
    let localChecks = 0;
    let release!: () => void;
    const verified = new Promise<void>((resolve) => { release = resolve; });
    const { view, host } = await stage({ service: { open: async (signal, created) => {
      checks++;
      await verified;
      return opener.open(signal, created);
    } } });
    const v = view({ admits: async () => ++localChecks === 1
      ? { ok: false, verdict: "not-apple", found: "fixture intruder" }
      : apple });
    try {
      await until(() => checks === 1);
      expect(host.screen.state?.state).toBe("opening");
      expect(v.viewer.port).toBeUndefined();
      expect(v.events).toEqual([]);
    } finally {
      release();
    }
    const port = (await v.ready())!.port;
    const state = host.screen.state!;
    expect(watchingSay(state.name, state.state)).toBe("Collegamento schermo aperto per MacBook Pro");
    expect(v.events.map(({ kind }) => kind)).toEqual(["ready"]);
    expect(service.sockets.size).toBe(1);
    expect(await rejectedBytes(port)).toBe(0);
    expect(service.received).toBe(0);
    expect(service.sockets.size).toBe(1);
    const c = await client(port);
    await greeting(c);
    expect(checks).toBe(1);
    expect(localChecks).toBe(2);
    expect(v.events.map(({ kind }) => kind)).toEqual(["ready", "active"]);
    await v.viewer.close();
  });

  it("on: the greeting, bytes both ways, who looks said on the Computer; «Chiudi» closes every hop", async () => {
    const service = await fakeService();
    const { view, host, states } = await stage({ port: service.port });
    const { viewer, ready } = view();
    const port = (await ready())!.port;
    const c = await client(port);
    await until(() => c.text().startsWith("RFB 003.889\n"));
    c.socket.write("hello screen");
    await until(() => c.text().includes("hello screen"));
    expect(host.screen.state).toMatchObject({ name: "MacBook Pro", state: "open" });
    expect(states).toEqual(["MacBook Pro:opening", "MacBook Pro:open"]);
    expect(await within(viewer.close(), 5000)).toBe("closed");
    await until(() => service.sockets.size === 0 && host.screen.state === undefined);
    expect(states.at(-1)).toBe("none");
    expect(await refusedAt(port)).toBe(true);
  });

  it("one viewing at a time on a Computer: a second is refused while the first opens or is open", async () => {
    const service = await fakeService();
    let release!: () => void;
    const gate = { wait: new Promise<void>((r) => (release = r)), opened: [] as Array<Promise<ScreenOpened>> };
    const { view } = await stage({ service: connectorTo(service.port, gate) });
    const first = view();
    try {
      // The first is registered as opening before its first wait: the second meets it.
      await until(() => gate.opened.length === 1, 8000);
      await refusedBeforePort(view(), "busy");
    } finally {
      release();
    }
    expect(await first.ready()).toBeTruthy();
    await refusedBeforePort(view(), "busy");
  });

  it.each(["consent", "remove", "stop", "close", "viewer", "lost"] as const)(
    "%s closes the whole viewing with two connections or between connections",
    async (how) => {
      for (const gap of [false, true]) {
        const service = await fakeService();
        const { view, host, hostDir, me, carriers } = await stage({ port: service.port });
        const v = view({}, { reconnectWithin: 4000 });
        const clients = [await dial(v), await dial(v)];
        await Promise.all(clients.map(greeting));
        if (gap) {
          clients.forEach((c) => c.socket.end());
          await until(() => service.sockets.size === 0 && v.events.some((e) => e.kind === "waiting"));
          expect(host.screen.state?.state).toBe("waiting");
        }
        if (how === "consent") await allowScreen(hostDir, me.fingerprint, false);
        else if (how === "remove") await forgetDevice(hostDir, me.fingerprint);
        else if (how === "stop") {
          await host.screen.stop(me.fingerprint);
        } else if (how === "close") await host.close();
        else if (how === "lost") carriers.at(-1)!.destroy();
        else await v.viewer.close();
        const why = await endOf(v.viewer);
        if (how === "viewer") expect(why).toBe("closed");
        else if (how === "lost") expect(why).toBe("lost");
        else if (how === "stop") expect(why).toBe("stopped");
        else expect(["stopped", "lost"]).toContain(why);
        await until(() => service.sockets.size === 0 && host.screen.state === undefined && clients.every((c) => c.socket.destroyed));
        expect(await refusedAt(v.viewer.port!)).toBe(true);
      }
    },
  );

  it("revocation, stop, the host's close and «Chiudi» during the wait for the service: nothing is left open there", async () => {
    for (const how of ["consent", "stop", "close", "viewer"] as const) {
      const service = await fakeService();
      let release!: () => void;
      const gate = { wait: new Promise<void>((r) => (release = r)), opened: [] as Array<Promise<ScreenOpened>> };
      const { view, host, hostDir, me } = await stage({ service: connectorTo(service.port, gate) });
      const opening = view();
      const { viewer } = opening;
      await until(() => gate.opened.length === 1);
      if (how === "consent") {
        await allowScreen(hostDir, me.fingerprint, false);
        // The host reads the list again on its change (fs.watch), or at its next PING interval.
      } else if (how === "stop") {
        const stopped = host.screen.stop();
        release();
        await stopped;
      } else if (how === "close") {
        const closing = host.close();
        release();
        await closing;
      } else void viewer.close();
      release();
      const why = await endOf(viewer);
      expect(why).not.toBe("error");
      await until(() => host.screen.state === undefined);
      await until(() => service.sockets.size === 0, 5000);
    }
  });

  it.each([
    ["not-apple", "not-viewer"],
    ["unverified", "viewer-unverified"],
  ] as const)("the handoff refuses %s, with zero bytes passed in either direction", async (verdict, why) => {
    const service = await fakeService();
    const { view, host } = await stage({ port: service.port });
    let release!: () => void;
    const checked = new Promise<void>((done) => (release = done));
    const refused = view({ admits: async () => {
      await checked;
      return { ok: false, verdict, found: verdict === "not-apple" ? "some app" : "nobody seen" };
    } }, { acceptWithin: 150 });
    const intruder = await dial(refused);
    intruder.socket.write("must not reach the Computer");
    release();
    expect(await endOf(refused.viewer)).toBe(why);
    expect(refused.events).toContainEqual({ kind: "closed", why });
    expect(readScreenEvent(screenEventLine({ kind: "closed", why }).trimEnd())).toEqual({ kind: "closed", why });
    await until(() => intruder.socket.destroyed || intruder.socket.readableEnded);
    expect(intruder.text()).toBe("");
    await until(() => service.sockets.size === 0 && host.screen.state === undefined);
    expect(service.received).toBe(0);
  });

  it("a confirmed stop during the next local identity check cancels that handoff", async () => {
    const service = await fakeService();
    const { view, host } = await stage({ port: service.port });
    let checks = 0;
    let entered!: () => void;
    const checking = new Promise<void>((resolve) => (entered = resolve));
    const v = view({ admits: () => {
      if (++checks === 1) return Promise.resolve(apple);
      entered();
      return new Promise(() => {});
    } }, { reconnectWithin: 3000 });
    const first = await dial(v);
    await greeting(first);
    first.socket.end();
    await until(() => v.events.some((e) => e.kind === "waiting"));
    const second = await dial(v);
    await within(checking, 800, "the next local identity check started");
    await host.screen.stop();
    expect(await within(v.viewer.ended, 800, "the local handoff closed on the Computer's stop")).toBe("stopped");
    expect(second.text()).toBe("");
    expect(v.events.filter((e) => e.kind === "active")).toHaveLength(1);
  });

  it.each(["opening", "verifying", "first held", "two active"] as const)(
    "stop waits for the host's observed service closes with %s", async (phase) => {
      const service = await fakeService();
      const sockets: Array<{ socket: Socket; nativeClose: Promise<void>; observedClose: Promise<void>; release: () => void }> = [];
      const { host, view } = await stage({ service: { open: (signal, created) => new Promise<ScreenOpened>((resolve) => {
        const later = sockets.length === 1;
        const socket = new Socket();
        let release!: () => void;
        let nativeClosed!: () => void;
        const gate = new Promise<void>((done) => { release = done; });
        const nativeClose = new Promise<void>((done) => { nativeClosed = done; });
        const observedClose = closeOf(socket);
        const emit = socket.emit.bind(socket);
        // Delay only observation of the native close. The connector can finish before that event.
        socket.emit = (event: string | symbol, ...args: unknown[]) => {
          if (event !== "close") return emit(event, ...args);
          nativeClosed();
          void gate.then(() => emit(event, ...args));
          return true;
        };
        sockets.push({ socket, nativeClose, observedClose, release });
        socket.on("error", () => {});
        created?.(socket);
        const abort = () => {
          socket.destroy();
          resolve({ ok: false, reason: "unverified" });
        };
        signal.addEventListener("abort", abort, { once: true });
        if (later && phase === "opening") return;
        if (!later || phase !== "verifying") socket.once("connect", () => {
          signal.removeEventListener("abort", abort);
          resolve({ ok: true, socket });
        });
        socket.connect(service.port, "127.0.0.1");
      }) } });
      const v = view({}, { reconnectWithin: 3000 });
      let stopped: Promise<void> | undefined;
      let confirmed = false;
      try {
        await v.ready();
        if (phase !== "first held") {
          await greeting(await dial(v));
          const next = await dial(v);
          await until(() => sockets.length === 2);
          if (phase === "verifying") await until(() => sockets[1]!.socket.readyState === "open");
          if (phase === "two active") await greeting(next);
        }

        stopped = host.screen.stop().then(() => { confirmed = true; });
        await within(Promise.all(sockets.map((entry) => entry.nativeClose)), 1000, "the host requested every service socket to close");
        expect(confirmed).toBe(false);
        if (sockets.length === 2) {
          sockets[0]!.release();
          await sockets[0]!.observedClose;
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(confirmed).toBe(false);
        }
        sockets.at(-1)!.release();
        await within(stopped, 1000, "all host service closes observed");
        expect(await endOf(v.viewer)).toBe("stopped");
        expect(host.screen.state).toBeUndefined();
      } finally {
        for (const entry of sockets) entry.release();
        await stopped;
      }
    },
  );

  it.each(["stop", "consent off", "Rimuovi", "host closing"] as const)(
    "%s closes the held first stream and its port before any local connection", async (how) => {
      const service = await fakeService();
      const { view, host, hostDir, me } = await stage({ port: service.port });
      const v = view({}, { acceptWithin: 30_000 });
      const port = (await v.ready())!.port;
      expect(service.sockets.size).toBe(1);
      if (how === "stop") {
        await host.screen.stop(me.fingerprint);
      } else if (how === "consent off") await allowScreen(hostDir, me.fingerprint, false);
      else if (how === "Rimuovi") await forgetDevice(hostDir, me.fingerprint);
      else await host.close();
      expect(await within(v.viewer.ended, 3000)).toBe("stopped");
      expect(v.events).toEqual([{ kind: "ready", port }, { kind: "closed", why: "stopped" }]);
      await until(() => service.sockets.size === 0 && host.screen.state === undefined);
      expect(await refusedAt(port)).toBe(true);
    },
  );

  it("the first handoff deadline closes the held stream, service socket and port when nobody connects", async () => {
    expect(ACCEPT_WITHIN_MS).toBe(30_000);
    const service = await fakeService();
    const { view, host } = await stage({ port: service.port });
    const late = view({}, { acceptWithin: 300 });
    const port = (await late.ready())!.port;
    expect(service.sockets.size).toBe(1);
    expect(host.screen.state?.state).toBe("open");
    expect(await within(late.viewer.ended, 2000)).toBe("no-viewer");
    expect(late.events).toEqual([{ kind: "ready", port }, { kind: "closed", why: "no-viewer" }]);
    expect(await refusedAt(port)).toBe(true);
    await until(() => service.sockets.size === 0);
    expect(service.ended).toHaveLength(1);
    await until(() => host.screen.state === undefined);
  });

  it("host shutdown cuts unrelated sessions immediately and bounds the screen carrier while cleanup is still pending", async () => {
    let entered!: () => void;
    let release!: () => void;
    const opening = new Promise<void>((resolve) => { entered = resolve; });
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const { host, raw } = await stage({ service: { open: async () => {
      entered();
      await pending;
      return { ok: false, reason: "unverified" };
    } } });
    const unrelated = await raw();
    const otherClosed = closeOf(unrelated);
    const screen = await raw();
    const screenClosed = closeOf(screen);
    const stream = screenRequest(screen);
    void stream.headers.catch(() => {});
    await opening;
    let confirmed = false;
    const closing = host.close().then(() => { confirmed = true; });
    try {
      await within(otherClosed, 500, "unrelated session closes before screen cleanup");
      await within(screenClosed, SCREEN_SHUTDOWN_NOTICE_MS + 750, "the screen carrier's bounded shutdown");
      expect(confirmed).toBe(false);
    } finally {
      release();
      await closing;
    }
  });

  it("an unfinished local check does not extend the first handoff deadline", async () => {
    const service = await fakeService();
    const { view, host } = await stage({ port: service.port });
    let entered!: () => void;
    const checking = new Promise<void>((resolve) => { entered = resolve; });
    const v = view({ admits: () => {
      entered();
      return new Promise(() => {});
    } }, { acceptWithin: 300 });
    const local = await dial(v);
    await checking;
    expect(service.sockets.size).toBe(1);
    expect(await within(v.viewer.ended, 2000)).toBe("no-viewer");
    await until(() => local.socket.destroyed && service.sockets.size === 0 && host.screen.state === undefined);
    expect(local.text()).toBe("");
    expect(await refusedAt(v.viewer.port!)).toBe(true);
  });

  it("the viewing grace expires while the next local identity check is unfinished", async () => {
    const service = await fakeService();
    const { view, host } = await stage({ port: service.port });
    let checks = 0;
    let release!: () => void;
    const checking = new Promise<void>((resolve) => { release = resolve; });
    const v = view({ admits: async () => {
      if (++checks === 2) await checking;
      return apple;
    } }, { reconnectWithin: 200 });
    const first = await dial(v);
    await greeting(first);
    first.socket.end();
    await until(() => v.events.some((event) => event.kind === "waiting"));
    const next = await dial(v);
    try {
      await until(() => checks === 2);
      expect(await within(v.viewer.ended, 850)).toBe("not-reconnected");
      expect(next.text()).toBe("");
      expect(await refusedAt(v.viewer.port!)).toBe(true);
      await until(() => host.screen.state === undefined && service.sockets.size === 0);
      expect(service.ended).toHaveLength(1);
    } finally {
      release();
      next.socket.destroy();
    }
  });

  it("the Computer's grace expires and cancels the next service verification while it is pending", async () => {
    const service = await fakeService();
    const connector = connectorTo(service.port);
    let pending: AbortSignal | undefined;
    let release!: () => void;
    const checking = new Promise<void>((resolve) => { release = resolve; });
    const { host, view } = await stage({ hostIdleMs: 220, service: { open: async (signal, created) => {
      if (!service.ended.length) return connector.open(signal, created);
      pending = signal;
      await checking;
      return { ok: false, reason: "unverified" };
    } } });
    const v = view({}, { reconnectWithin: 3000 });
    const first = await dial(v);
    await greeting(first);
    first.socket.end();
    await until(() => service.ended.length === 1 && v.events.some((event) => event.kind === "waiting"));
    const next = await dial(v);
    try {
      await until(() => !!pending);
      expect(await within(v.viewer.ended, 850)).toBe("not-reconnected");
      expect(pending?.aborted).toBe(true);
      expect(next.text()).toBe("");
      expect(service.sockets.size).toBe(0);
    } finally {
      release();
      next.socket.destroy();
      await until(() => host.screen.state === undefined);
    }
  });

  it("carries an Apple-style reconnection on the same session and verifies the service again", async () => {
    const service = await fakeService();
    const opener = connectorTo(service.port);
    let serviceChecks = 0;
    const { view, host, carriers, states, hostLog } = await stage({
      service: { open: (signal, created) => {
        ++serviceChecks;
        return opener.open(signal, created);
      } },
      floor: SCREEN_FLOOR,
    });
    let localChecks = 0;
    const v = view({ admits: async () => (++localChecks, apple) }, { reconnectWithin: 3000 });
    const first = await dial(v);
    await greeting(first);
    first.socket.write("authentication");
    await until(() => first.text().includes("authentication"));
    const gone = closeOf(first.socket);
    first.socket.end();
    await gone;
    const disconnectedAt = Date.now();
    const reconnect = dial(v);
    expect(Date.now() - disconnectedAt).toBeLessThan(100);
    const second = await reconnect;
    await greeting(second);
    second.socket.write("desktop session");
    await until(() => second.text().includes("desktop session"));
    expect(localChecks).toBe(2);
    expect(serviceChecks).toBe(2);
    expect(carriers).toHaveLength(1);
    expect(states).toEqual(["MacBook Pro:opening", "MacBook Pro:open", "MacBook Pro:waiting", "MacBook Pro:open"]);
    expect(host.screen.state?.state).toBe("open");
    expect(hostLog.some((line) => line.includes("stream 2"))).toBe(true);
    expect(v.events.map((e) => e.kind)).toEqual(["ready", "active", "waiting", "active"]);
    const competitor = view();
    await refusedBeforePort(competitor, "busy");
    expect(serviceChecks).toBe(2);
    await v.viewer.close();
  });

  it("rejects a third party alongside a connection and between connections without passing bytes", async () => {
    const service = await fakeService();
    const { view, host } = await stage({ port: service.port });
    let checks = 0;
    const v = view({ admits: async () => {
      ++checks;
      return checks === 2 || checks === 3 ? { ok: false, verdict: "not-apple", found: "fixture intruder" } : apple;
    } }, { reconnectWithin: 3000 });
    const first = await dial(v);
    await greeting(first);
    expect(await rejectedBytes(v.viewer.port!)).toBe(0);
    expect(host.screen.state?.state).toBe("open");
    first.socket.end();
    await until(() => service.sockets.size === 0 && v.events.some((e) => e.kind === "waiting"));
    expect(await rejectedBytes(v.viewer.port!)).toBe(0);
    expect(host.screen.state?.state).toBe("waiting");
    const second = await dial(v);
    await greeting(second);
    second.socket.write("still here");
    await until(() => second.text().includes("still here"));
    expect(service.received).toBe("still here".length);
    expect(service.ended.length + service.sockets.size).toBe(2);
    expect(v.log.filter((line) => line.includes("refused and reset"))).toHaveLength(2);
  });

  it("the viewer refuses a third live connection and a 17th without verifying them", async () => {
    const service = await fakeService();
    const { view } = await stage({ port: service.port });
    let checks = 0;
    const v = view({ admits: async () => (++checks, apple) }, { reconnectWithin: 3000 });
    const one = await dial(v);
    const two = await dial(v);
    await Promise.all([greeting(one), greeting(two)]);
    expect(await rejectedBytes(v.viewer.port!)).toBe(0);
    expect(checks).toBe(2);
    two.socket.end();
    await until(() => service.sockets.size === 1 && v.log.some((line) => line === "connect: screen connection 2 (1 alive): closed"));
    for (let n = 4; n <= 16; n++) {
      const c = await dial(v);
      await greeting(c);
      c.socket.end();
      await until(() => v.log.some((line) => line === `connect: screen connection ${n} (1 alive): closed`));
    }
    expect(await rejectedBytes(v.viewer.port!)).toBe(0);
    expect(checks).toBe(15);
    expect(v.log).toContain("connect: screen connection 3 (2 alive): refused and reset: live connection limit");
    expect(v.log).toContain("connect: screen connection 17 (1 alive): refused and reset: viewing limit");
  });

  it("the host applies the same limits to an authenticated peer that bypasses the local viewer", async () => {
    const service = await fakeService();
    const opener = connectorTo(service.port);
    let checks = 0;
    const { raw, host } = await stage({ service: { open: (signal, created) => (++checks, opener.open(signal, created)) } });
    const session = await raw();
    const first = screenRequest(session);
    expect((await first.headers)[":status"]).toBe(200);
    const second = screenRequest(session);
    expect((await second.headers)[":status"]).toBe(200);
    const overflow = screenRequest(session);
    expect((await overflow.headers)[":status"]).toBe(429);
    await overflow.closed;
    second.stream.end();
    await second.closed;
    await until(() => service.sockets.size === 1);
    for (let n = 4; n <= 16; n++) {
      const next = screenRequest(session);
      expect((await next.headers)[":status"], `stream ${n}`).toBe(200);
      next.stream.end();
      await next.closed;
      await until(() => service.sockets.size === 1);
    }
    const last = screenRequest(session);
    expect((await last.headers)[":status"]).toBe(429);
    expect(checks).toBe(15);
    expect(host.screen.state?.state).toBe("open");
    const ordinary = screenRequest(session, "core");
    expect((await ordinary.headers)[":status"]).toBe(403);
    ordinary.stream.destroy();
    await host.screen.stop();
    await first.closed;
  });

  it.each(["viewer", "host"] as const)("the %s ends its idle viewing at its own timeout", async (side) => {
    expect(SCREEN_VIEWER_IDLE_MS).toBe(5000);
    expect(SCREEN_HOST_IDLE_MS).toBe(10000);
    const service = await fakeService();
    const { view, host } = await stage({ port: service.port, hostIdleMs: side === "host" ? 150 : 4000 });
    const v = view({}, { reconnectWithin: side === "viewer" ? 150 : 4000 });
    const c = await dial(v);
    await greeting(c);
    c.socket.end();
    await until(() => v.events.some((e) => e.kind === "waiting"));
    expect(host.screen.state?.state).toBe("waiting");
    expect(await within(v.viewer.ended, 1250)).toBe("not-reconnected");
    await until(() => host.screen.state === undefined && service.sockets.size === 0);
    expect(await refusedAt(v.viewer.port!)).toBe(true);
  });

  it("both ends log what was seen: who was verified on success, what was seen and the step that failed on a refusal (never in the person's words)", async () => {
    const service = await fakeService();
    // The Computer: its connector says who it verified, then a refusal with what it saw.
    const SEEN = "127.0.0.1:41110<->127.0.0.1:61234 held by com.apple.screensharing.daemon at /System/Library/CoreServices/RemoteManagement/screensharingd.bundle/Contents/MacOS/screensharingd (pid 512): verified";
    const NOBODY = "nobody holds 127.0.0.1:41110<->127.0.0.1:61234 in nettop's list (exit 0, 93 lines; naming :61234 or :41110: none)";
    let refuse = false;
    const opener = connectorTo(service.port);
    const connector: ScreenService = {
      open: async (signal, created) => {
        if (refuse) return { ok: false, reason: "unverified", who: NOBODY };
        const opened = await opener.open(signal, created);
        return opened.ok ? { ...opened, who: SEEN } : opened;
      },
    };
    const { view, hostLog } = await stage({ service: connector });
    const VIEWER_SEEN = "127.0.0.1:50001<->127.0.0.1:50000 held by com.apple.ScreenSharing at /System/Applications/Utilities/Screen Sharing.app/Contents/MacOS/Screen Sharing (pid 777): verified";
    const one = view({ admits: async () => ({ ok: true, verdict: "apple", found: VIEWER_SEEN }) });
    await client((await one.ready())!.port);
    await until(() => one.events.some((e) => e.kind === "active"));
    expect(hostLog).toContain(`connect: screen connection opened for MacBook Pro (stream 1, 1 alive) (${SEEN})`);
    expect(one.log).toContain(`connect: screen connection 1 (1 alive): Screen Sharing connected and was verified (${VIEWER_SEEN})`);
    await one.viewer.close();
    await until(() => service.sockets.size === 0);
    // A refusal on this Mac: what was seen, which step.
    const REFUSED = "127.0.0.1:50003<->127.0.0.1:50002 held by node at /Users/…/node (pid 9): path differs (expected /System/Applications/Utilities/Screen Sharing.app/Contents/MacOS/Screen Sharing)";
    const two = view({ admits: async () => ({ ok: false, verdict: "not-apple", found: REFUSED }) }, { acceptWithin: 150 });
    await client((await two.ready())!.port);
    expect(await endOf(two.viewer)).toBe("not-viewer");
    expect(two.log).toContain(`connect: screen connection 1 (1 alive): not verified as Screen Sharing (${REFUSED}): refused and reset`);
    // A check that throws refuses too, and says so.
    const three = view({ admits: async () => Promise.reject(new Error("nettop vanished")) }, { acceptWithin: 150 });
    await client((await three.ready())!.port);
    expect(await endOf(three.viewer)).toBe("viewer-unverified");
    expect(three.log).toContain("connect: screen connection 1 (1 alive): who took it could not be checked (nettop vanished): refused and reset");
    // A refusal on the Computer, twice in a row: each said, none held back by the log's rate.
    refuse = true;
    for (let i = 0; i < 2; i++) {
      const rejected = view();
      await refusedBeforePort(rejected, "unverified");
    }
    expect(hostLog.filter((l) => l === `connect: the screen of this Mac was not opened for MacBook Pro: unverified (${NOBODY})`)).toHaveLength(2);
  });

  it("an end on either side ends both: the viewer disconnecting, the service ending", async () => {
    for (const side of ["viewer", "viewer-gone", "service"] as const) {
      const service = await fakeService();
      const { view, host } = await stage({ port: service.port });
      const { viewer, ready } = view();
      const c = await client((await ready())!.port);
      await until(() => service.sockets.size === 1 && c.text().length > 0);
      if (side === "viewer") c.socket.end();
      // Gone at once, with bytes still on their way (its listener had closed long before: the
      // viewing's end must not wait for a «close» that already came).
      else if (side === "viewer-gone") (c.socket.write(Buffer.alloc(32 * 1024, 1)), c.socket.resetAndDestroy());
      else for (const s of service.sockets) s.end("bye");
      expect(await endOf(viewer)).toBe("not-reconnected");
      if (side === "service") expect(c.text()).toContain("bye");
      await until(() => service.sockets.size === 0 && host.screen.state === undefined);
    }
  });

  it("closed is closed: many viewings in a row leave the host as it was (handles, sockets, viewings)", async () => {
    const service = await fakeService();
    const { view, host, carriers } = await stage({ port: service.port });
    const handles = () => (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles().length;
    // One first, so that what lives for the whole host (its listener, its watcher) is counted before.
    {
      const { viewer, ready } = view();
      await client((await ready())!.port);
      await viewer.close();
    }
    await until(() => service.sockets.size === 0 && host.screen.state === undefined && carriers.every((c) => c.destroyed));
    const before = handles();
    for (let i = 0; i < 20; i++) {
      const { viewer, ready, events } = view();
      const c = await client((await ready())!.port);
      await until(() => events.some((e) => e.kind === "active"));
      c.socket.write(Buffer.alloc(64 * 1024, i));
      if (i % 2) await viewer.close();
      else c.socket.destroy();
      await endOf(viewer);
      await until(() => host.screen.state === undefined);
    }
    await until(() => service.sockets.size === 0 && host.screen.state === undefined && carriers.every((c) => c.destroyed), 8000);
    await new Promise((r) => setTimeout(r, 200));
    expect(handles()).toBeLessThanOrEqual(before);
  });
});

/**
 * The floor between attempts, per paired Mac, on the Computer (screen-door.ts SCREEN_FLOOR): each
 * attempt starts about six of Apple's tool processes, so a trusted Mac must not keep the Computer
 * busy with them. The connector counts its calls: a refused attempt makes none (no socket to the
 * service, no tool process).
 */
describe("the floor between attempts", () => {
  /** A connector that counts its calls and opens, or says nothing listens, as the test says. */
  async function counted(port: number) {
    const opener = connectorTo(port);
    const counter = { calls: 0, fail: false };
    const service: ScreenService = {
      open: (signal, created) => {
        counter.calls++;
        return counter.fail ? Promise.resolve({ ok: false, reason: "no-service", who: "nothing listens on 127.0.0.1:41110" }) : opener.open(signal, created);
      },
    };
    return { counter, service };
  }
  const opened = async (v: { viewer: Viewer; ready(): Promise<{ port: number } | undefined>; events: ScreenEvent[] }) => {
    await client((await v.ready())!.port);
    await until(() => v.events.some((e) => e.kind === "active"));
  };
  const closedEvent = (v: { events: ScreenEvent[] }) => v.events.find((e) => e.kind === "closed");

  it("its production numbers: 3 s after a viewing that opened, 6 s after one that did not; said in whole seconds, rounded up; another Mac is not slowed; a refused attempt touches nothing of the service", async () => {
    expect(SCREEN_FLOOR).toEqual({ minMs: 3_000, capMs: 60_000 });
    const service = await fakeService();
    const { counter, service: connector } = await counted(service.port);
    const { view, host, hostLog } = await stage({ service: connector, floor: SCREEN_FLOOR });
    const one = view();
    await opened(one);
    await one.viewer.close();
    await until(() => service.sockets.size === 0 && host.screen.state === undefined);
    expect(counter.calls).toBe(1);
    const sockets = service.ended.length;
    // Again at once, from the same Mac: refused before anything, with the seconds left.
    const again = view();
    await refusedBeforePort(again, "later");
    expect(closedEvent(again)).toEqual({ kind: "closed", why: "later", after: 3 });
    expect(again.events.some((e) => e.kind === "active")).toBe(false);
    expect(counter.calls).toBe(1);
    expect(service.ended.length + service.sockets.size).toBe(sockets);
    expect(hostLog.some((l) => /^connect: the screen of this Mac was not opened for MacBook Pro: later \(3 s too soon: 3 s between openings after 0 that did not open in a row\)/.test(l))).toBe(true);
    // Another Mac at the same moment: not slowed.
    const theirs = view({}, { from: "other" });
    await opened(theirs);
    expect(counter.calls).toBe(2);
    await theirs.viewer.close();
    // An opening that does not open: the next from that Mac is 6 s away.
    counter.fail = true;
    await new Promise((r) => setTimeout(r, 3_100));
    const mine = view();
    await refusedBeforePort(mine, "no-service");
    expect(counter.calls).toBe(3);
    const after = view();
    await refusedBeforePort(after, "later");
    expect(closedEvent(after)).toEqual({ kind: "closed", why: "later", after: 6 });
    expect(counter.calls).toBe(3);
  }, 20_000);

  it("failures lengthen it, doubling up to its cap; a viewing that opened brings it back to the minimum", async () => {
    const service = await fakeService();
    const { counter, service: connector } = await counted(service.port);
    const floor = { minMs: 300, capMs: 1_200 };
    const { view } = await stage({ service: connector, floor });
    const attempt = async () => {
      const v = view();
      const why = await endOf(v.viewer);
      expect(v.viewer.port).toBeUndefined();
      return { why, v };
    };
    const at = async (ms: number) => new Promise((r) => setTimeout(r, ms));
    counter.fail = true;
    expect((await attempt()).why).toBe("no-service"); // failures 1: the next 600 ms after this start
    await at(350);
    expect((await attempt()).why).toBe("later");
    await at(350);
    expect((await attempt()).why).toBe("no-service"); // failures 2: 1 200 ms
    await at(700);
    expect((await attempt()).why).toBe("later");
    await at(600);
    expect((await attempt()).why).toBe("no-service"); // failures 3: capped at 1 200 ms
    await at(700);
    expect((await attempt()).why).toBe("later");
    await at(600);
    expect(counter.calls).toBe(3);
    // It opens: back to the minimum once it ends.
    counter.fail = false;
    const good = view();
    await opened(good);
    await good.viewer.close();
    expect((await attempt()).why).toBe("later");
    await at(350);
    const next = view();
    await opened(next);
    await next.viewer.close();
    expect(counter.calls).toBe(5);
  }, 20_000);

  it("forgets each Mac's failures after five minutes without an attempt, including a refusal", async () => {
    const service = await fakeService();
    const { counter, service: connector } = await counted(service.port);
    let now = 0;
    const { view, host } = await stage({ service: connector, floor: SCREEN_FLOOR, now: () => now });
    const attempt = async (from?: "other") => {
      const v = view({}, { from });
      await endOf(v.viewer);
      expect(v.viewer.port).toBeUndefined();
      await until(() => host.screen.state === undefined);
      return closedEvent(v);
    };
    const failed = { kind: "closed", why: "no-service" };
    const later = (after: number) => ({ kind: "closed", why: "later", after });
    counter.fail = true;
    for (const from of [undefined, "other"] as const) {
      expect(await attempt(from)).toEqual(failed);
      expect(await attempt(from)).toEqual(later(6));
    }
    now = 6_000;
    for (const from of [undefined, "other"] as const) {
      expect(await attempt(from)).toEqual(failed);
      expect(await attempt(from)).toEqual(later(12));
    }
    now = 7_000;
    expect(await attempt()).toEqual(later(11)); // Extends this Mac's quiet deadline by a second.
    now += 299_000;
    expect(await attempt()).toEqual(failed); // 4:59 since its last attempt: third failure.
    expect(await attempt()).toEqual(later(24));
    expect(await attempt("other")).toEqual(failed); // Exactly 5:00 for the other Mac: first failure.
    expect(await attempt("other")).toEqual(later(6));
    expect(await attempt()).toEqual(later(24)); // The other Mac's reset did not affect it.
    expect(counter.calls).toBe(6);
  });

  it("joining another stream does not restart the floor's quiet period for the same viewing", async () => {
    let now = 0;
    let calls = 0;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const { raw, host, view } = await stage({ now: () => now, floor: SCREEN_FLOOR, service: { open: async () => {
      if (++calls <= 2) await pending;
      return { ok: false, reason: "no-service" };
    } } });
    const session = await raw();
    const first = screenRequest(session);
    let second: ReturnType<typeof screenRequest>;
    try {
      await until(() => calls === 1);
      now = 10_000;
      second = screenRequest(session);
      await until(() => calls === 2);
    } finally {
      release();
    }
    expect((await first.headers)[":status"]).toBe(503);
    expect((await second.headers)[":status"]).toBe(503);
    await until(() => host.screen.state === undefined);

    now = 5 * 60_000;
    await refusedBeforePort(view(), "no-service");
    await until(() => host.screen.state === undefined);
    const next = view();
    await refusedBeforePort(next, "later");
    expect(closedEvent(next)).toEqual({ kind: "closed", why: "later", after: 6 });
    expect(calls).toBe(3);
  });

  it("ending a viewing does not reset it: the Computer's stop («Interrompi»), «Chiudi» here, the end of Screen Sharing's session", async () => {
    for (const how of ["stop", "close", "viewer-gone"] as const) {
      const service = await fakeService();
      const { counter, service: connector } = await counted(service.port);
      const { view, host, me } = await stage({ service: connector, floor: SCREEN_FLOOR });
      const v = view();
      const c = await client((await v.ready())!.port);
      await until(() => v.events.some((e) => e.kind === "active"));
      if (how === "stop") await host.screen.stop(me.fingerprint);
      else if (how === "close") await v.viewer.close();
      else c.socket.destroy();
      await endOf(v.viewer);
      await until(() => host.screen.state === undefined);
      const again = view();
      await refusedBeforePort(again, "later");
      expect(counter.calls, how).toBe(1);
    }
  });

  it("a viewer of before, which does not know `later`, says its generic words; this one says when", () => {
    const before = HOST_REFUSALS.filter((r) => r !== "later") as readonly string[];
    const readBefore = (status: number, reason: string) => (before.includes(reason) ? reason : status === 403 ? "unsupported" : "error");
    expect(readBefore(429, "later")).toBe("error");
    expect(screenEndSay("error", "Mac mini")).toBe("Lo schermo non si è aperto. Accesso schermo tramite Cadrega chiuso.");
    expect(screenEndSay("later", "Mac mini", 5)).toBe("Lo schermo di Mac mini si potrà riaprire tra 5 secondi.");
    expect(screenEndSay("later", "Mac mini", 1)).toBe("Lo schermo di Mac mini si potrà riaprire tra un secondo.");
    expect(screenEndSay("later", "Mac mini")).toBe("Lo schermo di Mac mini si potrà riaprire tra poco.");
    expect(readScreenEvent('screen-event {"kind":"closed","why":"later","after":6}')).toEqual({ kind: "closed", why: "later", after: 6 });
    expect(readScreenEvent('screen-event {"kind":"closed","why":"later"}')).toEqual({ kind: "closed", why: "later" });
    for (const bad of ['{"kind":"closed","why":"later","after":0}', '{"kind":"closed","why":"later","after":3601}', '{"kind":"closed","why":"later","after":2.5}', '{"kind":"closed","why":"later","after":"6"}', '{"kind":"closed","why":"busy","after":6}'])
      expect(readScreenEvent(`screen-event ${bad}`), bad).toBeUndefined();
  });
});

describe("what the processes say", () => {
  it("the viewing's events and the host's screen events and command are read in exactly their forms", () => {
    for (const event of [{ kind: "ready", port: 50123 }, { kind: "active" }, { kind: "closed", why: "stopped" }] as ScreenEvent[]) expect(readScreenEvent(screenEventLine(event).trim())).toEqual(event);
    expect(readScreenEvent('screen-event {"kind":"ready","port":0}')).toBeUndefined();
    expect(readScreenEvent('screen-event {"kind":"closed","why":"whatever"}')).toBeUndefined();
    expect(readScreenEvent('screen-event {"kind":"active","port":1}')).toBeUndefined();
    const peer = "A".repeat(43);
    expect(readHostEvent(`connect-event {"kind":"screen","state":"open","peer":"${peer}"}`)).toEqual({ kind: "screen", state: "open", peer });
    expect(readHostEvent(`connect-event {"kind":"screen","state":"waiting","peer":"${peer}"}`)).toEqual({ kind: "screen", state: "waiting", peer });
    expect(readHostEvent(`connect-event {"kind":"screen","state":"none"}`)).toEqual({ kind: "screen", state: "none" });
    expect(readHostEvent(`connect-event {"kind":"screen","state":"open","peer":"x"}`)).toBeUndefined();
    expect(readHostEvent(`connect-event {"kind":"screen-stopped","id":"abc"}`)).toEqual({ kind: "screen-stopped", id: "abc" });
    expect(readHostCommand(JSON.stringify({ t: "screen.stop", id: "abc", peer }))).toEqual({ t: "screen.stop", id: "abc", peer });
    expect(readHostCommand(JSON.stringify({ t: "screen.stop", id: "abc", peer, host: "10.0.0.1" }))).toBeUndefined();
    expect(readHostCommand(JSON.stringify({ t: "screen.open", id: "abc", peer }))).toBeUndefined();
  });

  it("an older host's bare 403 says unsupported without opening a local port", async () => {
    const dir = await scratch();
    const identityDir = join(dir, "old-host");
    const viewerDir = join(dir, "viewer");
    const identity = await loadIdentity(identityDir, "Old Computer");
    const peer = await loadIdentity(viewerDir, "MacBook");
    await trustDevice(identityDir, peer.fingerprint, "MacBook");
    const h2 = h2Server();
    h2.on("sessionError", () => {});
    h2.on("stream", (stream) => {
      stream.on("error", () => {});
      stream.respond({ ":status": 403 }, { endStream: true });
    });
    const tcp = createServer((carrier) => {
      void acceptChannel(carrier, identity, identityDir, () => {}).then((channel) => {
        if (channel) h2.emit("connection", channel.socket);
      });
    });
    await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise<void>((resolve) => tcp.close(() => resolve())));
    const port = (tcp.address() as { port: number }).port;
    const events: ScreenEvent[] = [];
    const viewer = startViewer({ carrier: () => dialTcp(port), hostFingerprint: identity.fingerprint, identityDir: viewerDir, event: (event) => events.push(event) });
    cleanup.push(() => viewer.close());
    await refusedBeforePort({ viewer, events }, "unsupported");
  });
});

describe("splice", () => {
  it("joins with back-pressure: a slow reader holds the writer, nothing piles up in between", async () => {
    const pairs: Socket[] = [];
    const server = createServer((s) => pairs.push(s));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(() => new Promise<void>((r) => server.close(() => r())));
    const port = (server.address() as { port: number }).port;
    const a = connect(port, "127.0.0.1"),
      b = connect(port, "127.0.0.1");
    await until(() => pairs.length === 2);
    const [aFar, bFar] = pairs as [Socket, Socket];
    const joined = splice(aFar, bFar);
    // b reads nothing: what a's writer manages to push stays bounded by the buffers along the way.
    b.pause();
    let written = 0;
    const chunk = Buffer.alloc(64 * 1024);
    for (let i = 0; i < 400 && a.write(chunk); i++) written += chunk.length;
    await new Promise((r) => setTimeout(r, 300));
    expect(aFar.readableLength + bFar.writableLength).toBeLessThan(8 << 20);
    a.destroy();
    b.destroy();
    await within(joined.ended, 3000);
  });
});

void ({} as ScreenEnd);
