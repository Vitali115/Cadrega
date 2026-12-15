/**
 * The version of the WIRE between a window and another Mac's core (docs/connect.md, «Una finestra
 * su un altro Computer», «Versione del filo»): what crosses between this Mac's pages and a Computer's
 * core through Connect, the routes, the commands and their results, the events and the pushes. One
 * integer, raised BY HAND by whoever changes something that crosses in a way the other side would
 * not understand; two Macs open a window on each other when their integers are EQUAL, whatever their
 * builds (a build is said, never compared). The core says it in its hello, beside its readable
 * release (server.ts, the record its host gets; host.ts, the hello); the window's client compares it
 * (packages/connect/src/client.ts) and refuses with exit code 5, naming the older side.
 *
 * A tripwire watches it (wire.test.ts): a fingerprint of the sources that define what crosses, which
 * fails until a change to them either raises this integer or is declared compatible in
 * wire-compat.json. The fingerprint is for review, not the gate: a handler can change what an event
 * carries without touching those files, and a refactor of them must not refuse compatible builds.
 *
 * Not the Connect channel's own version (packages/connect/src/mux.ts `PROTOCOL_VERSION`): that one is
 * the client↔host framing and hello, checked by the host and the client of Connect themselves; this
 * one is what the pages and the core say to each other through it.
 */
export const WIRE_VERSION = 4;
