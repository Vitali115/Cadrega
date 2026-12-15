import { connect as h2Connect } from "node:http2";
import type { ComputerStatus } from "../../contracts/src/computers";
import { HANDSHAKE_TIMEOUT, openChannel, PinMismatch } from "./channel";
import { askHello, type Dialed, type Verify } from "./session";
import { dialFor, type Computer } from "./computer-file";
import { directRoad, failedRoad, type DirectOptions } from "./direct-road";
import { readIdentity, type Identity } from "./identity";
import type { RoadName } from "./meter";
import { SESSION_MEMORY, SETTINGS } from "./mux";
import { unreached } from "./reach-words";

/**
 * One look at a paired Computer, as the app's page asks (docs/connect.md, «Il Computer dall'app»):
 * a channel opened as a window opens it (computer-file.ts `dialFor`: the address set by hand, or
 * this house's network and the bridge, the first verified winning), its key proven, its hello read;
 * what it says of its direct road kept (direct-road.ts); then closed. Four facts come back apart: whether it was reached and by which
 * road, whether it let this Mac in, its version, and when.
 *
 * Nothing here says «removed by the other side»: a ticket refused by the bridge, or a channel
 * closed after the handshake, proves nothing (the bridge may lie; a refusal is not signed), so
 * access is «not confirmed» then, never «removed».
 */
export interface Probe {
  reach: ComputerStatus["reach"];
  /** Only when this look could tell: otherwise what was known before stands. */
  access?: ComputerStatus["access"];
  /** Its version as its hello said it, readable with its build. */
  version?: string;
  /** Its build, whole (the bundle's hash): said, never compared. */
  build?: string;
  /** The version of the wire its core speaks (packages/contracts/src/wire.ts): what is compared. */
  wire?: number;
}

/** A version as a person reads it: the release, the wire's version when known, the build's first eight. */
export function readableVersion(core: { release?: string; build: string; wire?: number }) {
  const said = [core.release, core.wire !== undefined ? `protocollo ${core.wire}` : undefined].filter(Boolean).join(" · ");
  return said ? `${said} (${core.build.slice(0, 8)})` : core.build.slice(0, 8);
}

/** A channel that opened, its key proven, and then its hello did not come: what the probe tells apart. */
class AfterChannel extends Error {}

export async function probeComputer(computer: Computer, options: { timeout?: number } & DirectOptions = {}): Promise<Probe> {
  const timeout = options.timeout ?? HANDSHAKE_TIMEOUT;
  const checkedAt = Date.now();
  let identity: Identity;
  try {
    identity = await readIdentity(computer.identity);
  } catch {
    return { reach: { state: "unreachable", checkedAt, why: unreached({ at: "identity" }).why } };
  }
  /** Which road each carrier came by, as the dial says it when it hands one to `verify`. */
  const verify: Verify = async (carrier, signal) => {
    const socket = await openChannel(carrier, identity, computer.pin, timeout, signal);
    // Its key is proven from here on: the contact is authenticated.
    const session = h2Connect("http://cadrega-core", { createConnection: () => socket, settings: SETTINGS, maxSessionMemory: SESSION_MEMORY });
    session.on("error", () => {});
    const timer = setTimeout(() => session.destroy(), timeout);
    try {
      const hello = await askHello(session);
      return { session, ...hello };
    } catch {
      session.destroy();
      socket.destroy();
      throw new AfterChannel("closed after the secure handshake");
    } finally {
      clearTimeout(timer);
    }
  };
  // The probe asks the catalogue itself, before it closes its session (the dial would ask it after).
  const roads = dialFor(computer, { ...options, learnAfter: false });
  const learning = computer.remote ? undefined : directRoad(computer.pin, undefined, options);
  let dialed: Dialed;
  try {
    dialed = await roads(verify, AbortSignal.timeout(timeout));
  } catch (error) {
    const road = shownRoad(failedRoad(error));
    // Closed after the secure handshake: most often not (or no longer) in its trust list, but a
    // refusal is not signed; said as not confirmed, with the time its key was proven.
    if (error instanceof AfterChannel) return { reach: { state: "reachable", road, checkedAt, lastContact: Date.now() }, access: { state: "unconfirmed", since: Date.now() } };
    // Another key, or a channel that did not open, by the road its carrier came by; no carrier: the
    // bridge's refusal, which says access not confirmed (reach-words.ts).
    const said = error instanceof PinMismatch ? unreached({ at: "pin" }) : road ? unreached({ at: "channel" }) : unreached({ at: "carrier", error, bridge: !!computer.relay });
    if (!road) return { reach: { state: "unreachable", checkedAt, why: said.why }, ...(said.access ? { access: said.access } : {}) };
    return { reach: { state: "unreachable", road, checkedAt, why: said.why }, ...(said.access ? { access: said.access } : {}) };
  }
  try {
    // What the Computer says of its direct road now, kept for the window's next composition.
    if (learning) await Promise.race([learning.learn(dialed), new Promise((resolve) => setTimeout(resolve, timeout).unref())]).catch(() => {});
    const { core } = dialed;
    return {
      reach: { state: "reachable", road: shownRoad(dialed.road), checkedAt, lastContact: Date.now() },
      access: { state: "ok" },
      version: readableVersion(core),
      build: core.build,
      ...(core.wire !== undefined ? { wire: core.wire } : {}),
    };
  } finally {
    dialed.session.destroy();
  }
}

/** A dial's road as the page names it. */
const shownRoad = (road: RoadName | undefined): ComputerStatus["reach"]["road"] => (road === "relay" ? "bridge" : road);
