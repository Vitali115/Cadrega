import { Socket } from "node:net";
import { forLog, heldBy, SCREEN_DAEMON, type AppleCode } from "./code-identity";
import { resetSocket } from "./mux";
import { closeOf } from "./screen";

/**
 * The Computer's screen service, the ONE place a screen stream goes (docs/connect.md, «Lo schermo di
 * un Computer»): macOS's own Screen Sharing on this Mac's loopback, 127.0.0.1:5900. Fixed here, as
 * constants: the far side never names a host or a port, and nothing read from outside the code (an
 * argument, an environment variable, the core's record, a message of the core, a header of the
 * peer) reaches this module. Only STANDARD Screen Sharing is carried (a TCP byte stream); its High
 * Performance mode needs UDP and is not.
 *
 * Before a byte is piped, the service is verified: the connection is made, the service's first word
 * (RFB's ProtocolVersion, `RFB xxx.yyy\n`, which it sends once it has taken the connection) is read
 * within GREETING_MS, and then the process at the other end of that very connection must be Apple's
 * screen-sharing daemon (code-identity.ts `heldBy`: by its path and its code signature). Nothing
 * listening is a state (`no-service`), not an error; a greeting that is not RFB's, or a holder seen
 * that is not Apple's daemon, is `not-apple`; what cannot be checked (a tool that failed, nobody seen
 * holding the connection, no greeting in time) is `unverified`. The greeting is given to the caller
 * to send first.
 */
export const SCREEN_HOST = "127.0.0.1";
export const SCREEN_PORT = 5900;
const GREETING = /^RFB \d{3}\.\d{3}\n$/;
const GREETING_BYTES = 12;
/** RFB's ProtocolVersion, exactly: twelve bytes `RFB xxx.yyy\n` (Screen Sharing on macOS 26.1 says `RFB 003.889\n`). */
export const isGreeting = (bytes: Buffer) => bytes.length === GREETING_BYTES && GREETING.test(bytes.toString("latin1"));
export const GREETING_MS = 10_000;
const ABORTED = "given up: the viewing ended before the service was verified";

/**
 * The attempt's outcome. `who` is for the log, never the person's words: what was seen and, for a
 * refusal, which step failed (code-identity.ts `CodeCheck.found`, or the connection's own failure:
 * nothing listening, no greeting in time, a greeting that is not RFB's).
 */
export type ScreenOpened = { ok: true; socket: Socket; first?: Buffer; who?: string } | { ok: false; reason: "no-service" | "not-apple" | "unverified"; who?: string };

/** The door's connector reports its socket at creation, before starting the connection. */
export interface ScreenService {
  open(signal: AbortSignal, created?: (socket: Socket) => void): Promise<ScreenOpened>;
}

/**
 * The production connector, and the only one a host makes (host.ts `startHost`): no parameter at
 * all. Tests give a host a fake one through its internal argument instead (host.ts `HostInternals`),
 * never through anything a peer or an environment can set.
 */
export function fixedScreenService(): ScreenService {
  if (process.platform !== "darwin") return { open: async () => ({ ok: false, reason: "no-service", who: "Screen Sharing requires macOS" }) };
  return { open: (signal, created) => openVerified(SCREEN_HOST, SCREEN_PORT, SCREEN_DAEMON, signal, created) };
}

/**
 * The connection, the greeting and the check, for `fixedScreenService` (always 127.0.0.1:5900 and
 * the daemon) and for the tests of the check itself (a port of theirs, an Apple tool standing for the
 * daemon): one function, so what the tests prove of it is what runs.
 */
export function openVerified(host: string, port: number, expected: AppleCode, signal: AbortSignal, created?: (socket: Socket) => void): Promise<ScreenOpened> {
  if (signal.aborted) return Promise.resolve({ ok: false, reason: "unverified", who: ABORTED });
  return new Promise((resolve) => {
    let settled = false;
    let connected = false;
    const socket = new Socket();
    const closed = closeOf(socket);
    socket.setNoDelay(true);
    const finish = (opened: ScreenOpened) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
      socket.off("readable", read);
      if (opened.ok) {
        resolve(opened);
      } else {
        resetSocket(socket);
        // A refused socket has to close even for a caller outside the door, such as the probe.
        void closed.then(() => resolve(opened));
      }
    };
    const unverified = (who: string) => finish({ ok: false, reason: "unverified", who });
    const aborted = () => unverified(ABORTED);
    // Read on demand, exactly the greeting's twelve bytes; whatever follows stays in the socket.
    const read = () => {
      if (settled || socket.readableLength < GREETING_BYTES) return;
      const greeting = socket.read(GREETING_BYTES) as Buffer | null;
      if (!greeting) return;
      socket.off("readable", read);
      if (!isGreeting(greeting)) return finish({ ok: false, reason: "not-apple", who: `the greeting is not RFB's: ${forLog(JSON.stringify(greeting.toString("latin1")), 60)}` });
      const local = { address: host, port };
      const remote = { address: "127.0.0.1", port: socket.localPort ?? 0 };
      void heldBy(local, remote, expected, { service: port }).then(
        ({ ok, verdict, found }) => {
          if (signal.aborted) return unverified(`${found}; but the viewing ended meanwhile`);
          if (socket.destroyed) return unverified(`${found}; but the service closed the connection meanwhile`);
          finish(ok ? { ok: true, socket, first: greeting, who: found } : { ok: false, reason: verdict === "not-apple" ? "not-apple" : "unverified", who: found });
        },
        (error: Error) => unverified(`the check failed: ${forLog(error.message, 120)}`),
      );
    };
    const timer = setTimeout(() => unverified(connected ? `no greeting within ${GREETING_MS / 1000} s (${socket.readableLength} bytes came)` : `no connection to ${host}:${port} within ${GREETING_MS / 1000} s`), GREETING_MS);
    timer.unref?.();
    socket.once("connect", () => (connected = true));
    socket.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "ECONNREFUSED" ? finish({ ok: false, reason: "no-service", who: `nothing listens on ${host}:${port}` }) : unverified(`the connection to ${host}:${port} failed: ${forLog(String(error.code ?? error.message), 80)}`),
    );
    socket.once("close", () => unverified(`the service closed the connection before its greeting (${socket.readableLength} bytes came)`));
    socket.on("readable", read);
    signal.addEventListener("abort", aborted, { once: true });
    created?.(socket);
    if (signal.aborted) aborted();
    else if (!socket.destroyed) socket.connect({ host, port });
  });
}
