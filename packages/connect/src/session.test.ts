import { once } from "node:events";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { dialTcp } from "./fake-core";
import { readIdentity } from "./identity";
import { stage, until, within } from "./rig";
import { Session, type Live, type SessionOptions, type SessionState } from "./session";
import { HELLO_MACHINE_WAIT } from "./host";

/**
 * The session (session.ts; guscio-centrale.md §2): eager, it dials at once and after every loss,
 * checks every hello as the first one, never ends the process, and turns each failure into its state.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const { rig } = stage(cleanup);

/** A TCP stand-in between the session and the host that can stop carrying bytes, as a sleeping network does. */
async function relayTo(port: number) {
  let paused = false;
  const pairs = new Set<[Socket, Socket]>();
  const server = createServer((inbound) => {
    const outbound = dialTcp(port);
    outbound.then((out) => {
      const pair: [Socket, Socket] = [inbound, out];
      pairs.add(pair);
      const carry = (from: Socket, to: Socket) => from.on("data", (chunk) => void (paused || to.write(chunk)));
      carry(inbound, out);
      carry(out, inbound);
      const end = () => {
        pairs.delete(pair);
        inbound.destroy();
        out.destroy();
      };
      inbound.on("close", end).on("error", end);
      out.on("close", end).on("error", end);
    }, () => inbound.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => {
    for (const [a, b] of pairs) (a.destroy(), b.destroy());
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    port: (server.address() as AddressInfo).port,
    pause: () => void (paused = true),
    resume: () => void (paused = false),
  };
}

/** A peer that takes the connection and never says anything: a Computer that hangs. */
async function hung() {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => void sockets.add(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => {
    for (const s of sockets) s.destroy();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return (server.address() as AddressInfo).port;
}

async function session(r: Awaited<ReturnType<typeof rig>>, over: Partial<SessionOptions> = {}) {
  const s = new Session({
    carrier: () => dialTcp(r.host.address.port),
    hostFingerprint: r.host.fingerprint,
    identity: await readIdentity(r.clientDir),
    dialTimeout: 2000,
    backoff: () => 50,
    eager: true,
    wire: 2,
    release: "0.1.0 qui",
    quiet: 60_000,
    ...over,
  });
  cleanup.push(() => s.close());
  const states: SessionState[] = [];
  s.events.on("state", (state: SessionState) => states.push(state));
  return { s, states };
}
const up = (s: Session) => within(once(s.events, "up").then(([live]) => live as Live), 4000, "a session");

describe("this Mac's kind in the hello", () => {
  it("is asked of the core at the first authenticated hello, never while nobody says hello, never for one not trusted", async () => {
    let asked = 0;
    const r = await rig({ core: { record: { wire: 2 } }, host: { machine: async () => (asked++, "laptop") } });
    await new Promise((done) => setTimeout(done, 200));
    expect(asked).toBe(0);
    const { s } = await session(r);
    const first = await up(s);
    expect(first.machine).toBe("laptop");
    expect(asked).toBe(1);
    // A computer not in the trust list is refused before its hello: nothing asked for it.
    let refused = 0;
    const stranger = await rig({ trusted: false, core: { record: { wire: 2 } }, host: { machine: async () => (refused++, "laptop") }, client: { startTimeout: 1200 } });
    await expect(stranger.start()).rejects.toThrow(/trust list/);
    expect(refused).toBe(0);
  });

  it("a core that does not answer holds a hello only so long, and the hello says no kind", async () => {
    const r = await rig({ core: { record: { wire: 2 } }, host: { machine: () => new Promise(() => {}) } });
    const { s } = await session(r, { dialTimeout: 6000 });
    const started = Date.now();
    const first = await up(s);
    expect(first).not.toHaveProperty("machine");
    expect(Date.now() - started).toBeLessThan(HELLO_MACHINE_WAIT + 2500);
  });
});

describe("an eager session", () => {
  it("dials at once, and after a loss dials again: a new core is a new generation, never an end", async () => {
    const r = await rig({ core: { record: { wire: 2, machine: "desktop" } } });
    const { s } = await session(r);
    const first = await up(s);
    expect(first.generation).toBe(1);
    // The host says the kind of Mac its core found, and the session keeps it.
    expect(first.machine).toBe("desktop");
    expect((await s.get()).generation).toBe(1);
    // The core restarts: the host closes the session, and the session finds the new core.
    const next = up(s);
    await r.core.restart();
    first.session.destroy();
    const second = await next;
    expect(second.generation).toBe(2);
    expect(second.core.startedAt).toBe(first.core.startedAt + 1);
    expect(s.closed).toBe(false);
  });

  it("another wire is a state, naming the older side; it asks again only when told", async () => {
    const r = await rig({ core: { record: { wire: 1, release: "0.0.9 là" } } });
    let dialed = 0;
    const { s, states } = await session(r, { carrier: () => (dialed++, dialTcp(r.host.address.port)) });
    await until(() => states.some((st) => st.kind === "incompatible"));
    const refused = states.find((st) => st.kind === "incompatible") as Extract<SessionState, { kind: "incompatible" }>;
    expect(refused.why).toMatch(/protocollo 2.*protocollo 1.*aggiorna il Computer$/);
    expect(s.current).toBeUndefined();
    await expect(s.get()).rejects.toThrow(/aggiorna il Computer/);
    // Quiet: no other dial until a wake or a try.
    const dials = dialed;
    expect(dials).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(dialed).toBe(dials);
    s.now();
    await until(() => dialed > dials);
    expect(s.closed).toBe(false);
  });

  it("another key is a state, never a session, never an end", async () => {
    const r = await rig({ core: { record: { wire: 2 } } });
    const { s, states } = await session(r, { hostFingerprint: "A".repeat(43) });
    await until(() => states.some((st) => st.kind === "pin"));
    expect(s.current).toBeUndefined();
    expect(s.closed).toBe(false);
  });

  it("unreachable backs off and keeps asking; a dial that hangs ends at its deadline", async () => {
    const r = await rig({ core: { record: { wire: 2 } } });
    const port = await hung();
    let dials = 0;
    const { s, states } = await session(r, { carrier: () => (dials++, dialTcp(port)), dialTimeout: 200, backoff: () => 20 });
    await until(() => dials >= 3, 3000);
    const failed = states.filter((st) => st.kind === "unreachable") as Array<Extract<SessionState, { kind: "unreachable" }>>;
    expect(failed[0]!.why).toMatch(/did not answer in time/);
    expect(s.closed).toBe(false);
  });

  it("asks before every dial whether it may: a pairing gone closes it, and nothing is dialed", async () => {
    const r = await rig({ core: { record: { wire: 2 } } });
    let dialed = 0;
    const { s, states } = await session(r, { mayDial: () => false, carrier: () => (dialed++, dialTcp(r.host.address.port)) });
    await until(() => s.closed);
    expect(states.at(-1)).toEqual({ kind: "closed", why: "retired" });
    expect(dialed).toBe(0);
  });

  it("a wake leaves a healthy session alone and replaces one that does not answer its PING", async () => {
    const r = await rig({ core: { record: { wire: 2 } } });
    const relay = await relayTo(r.host.address.port);
    const { s } = await session(r, { carrier: () => dialTcp(relay.port), probe: 300 });
    const first = await up(s);
    s.wake();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(s.current?.generation).toBe(1);
    // The network sleeps: the PING goes unanswered, the session is replaced once it wakes.
    relay.pause();
    const lost = within(once(s.events, "down"), 2000, "the loss");
    s.wake();
    await lost;
    expect(first.session.destroyed).toBe(true);
    relay.resume();
    expect((await up(s)).generation).toBe(2);
  });

  it("a healthy session woken again and again keeps nothing of the wakes: no listener, no timer", async () => {
    const r = await rig({ core: { record: { wire: 2 } } });
    const { s } = await session(r, { probe: 2000 });
    const live = await up(s);
    const before = live.session.listenerCount("close");
    for (let n = 0; n < 30; n++) {
      s.wake();
      // Answered: the next wake is a probe of its own.
      await until(() => (s as unknown as { probing?: unknown }).probing === undefined, 2000);
    }
    expect(live.session.listenerCount("close")).toBe(before);
    expect(s.current).toBe(live);
    // A deadline left armed would end the session after the last answer: it is still the same one.
    await new Promise((resolve) => setTimeout(resolve, 2300));
    expect(s.current).toBe(live);
  });

  it("a place among the dials is taken before dialing and given back after", async () => {
    const r = await rig({ core: { record: { wire: 2 } } });
    const log: string[] = [];
    const { s } = await session(r, {
      slot: async () => {
        log.push("take");
        return () => log.push("give");
      },
    });
    await up(s);
    expect(log).toEqual(["take", "give"]);
  });
});
