import type { Duplex } from "node:stream";
import { connect, createServer, type TLSSocket } from "node:tls";
import { fingerprintOf, sameFingerprint, type Identity } from "./identity";
import { findTrusted, type TrustedDevice } from "./trust";

/**
 * The secure channel inside a carrier (any byte stream): TLS 1.3 with both sides'
 * self-signed Ed25519 certificates. TLS proves each side holds its key (CertificateVerify);
 * the pinned fingerprint stands in for chain validation, so `rejectUnauthorized` is off and
 * the checks below are what decide.
 *
 * `sigalgs`: Electron's Node runs on BoringSSL, which offers no Ed25519 unless asked
 * (NO_COMMON_SIGNATURE_ALGORITHMS otherwise); OpenSSL accepts the same list.
 */
const TLS = { minVersion: "TLSv1.3", maxVersion: "TLSv1.3", sigalgs: "ed25519" } as const;
const ALPN = ["h2"];
export const HANDSHAKE_TIMEOUT = 10_000;

/** The host answered with another key than the one paired: a man in the middle, or the wrong computer. */
export class PinMismatch extends Error {}

/** The client's end: resolves once the host has proved it holds the pinned key. */
export function openChannel(carrier: Duplex, identity: Identity, pin: string, timeout = HANDSHAKE_TIMEOUT, signal?: AbortSignal): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    carrier.on("error", () => {});
    const socket = connect({
      socket: carrier,
      key: identity.keyPem,
      cert: identity.certPem,
      ...TLS,
      ALPNProtocols: ALPN,
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
    });
    const abort = () => fail(signal?.reason);
    const clear = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const fail = (error: unknown) => {
      clear();
      socket.destroy();
      carrier.destroy();
      reject(error);
    };
    const closed = () => fail(new Error("The connection closed during the secure handshake"));
    const timer = setTimeout(() => fail(new Error("The secure handshake took too long")), timeout);
    socket.once("error", fail);
    socket.once("close", closed);
    socket.once("secureConnect", () => {
      const peer = socket.getPeerX509Certificate();
      if (!peer || !sameFingerprint(fingerprintOf(peer.publicKey), pin))
        return fail(new PinMismatch("the Computer's key is not the one paired: a man in the middle, or the Computer made a new key"));
      if (socket.alpnProtocol !== "h2") return fail(new Error("The other computer does not speak Cadrega Connect"));
      clear();
      socket.off("error", fail);
      socket.off("close", closed);
      // Its errors end the session that runs on it, which says so.
      socket.on("error", () => {});
      socket.once("close", () => carrier.destroy());
      resolve(socket);
    });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

/** Says each kind of line at most once in `every` ms, and how many it kept quiet: a flood of refusals is not a flood of lines. */
export type Say = (kind: string, line: string) => void;

export function rateLimited(log: (line: string) => void, every = 10_000): Say {
  const said = new Map<string, { at: number; quiet: number }>();
  return (kind, line) => {
    const now = Date.now();
    const last = said.get(kind);
    if (last && now - last.at < every) return void last.quiet++;
    log(last?.quiet ? `${line} (and ${last.quiet} more like it before)` : line);
    said.set(kind, { at: now, quiet: 0 });
  };
}

/**
 * The host's end of one carrier: resolves with the socket and its computer once that computer's
 * key is in the trust list (read again for every connection), or with nothing, once, however
 * it failed. Until then nothing of the application is attached to the socket.
 *
 * A `tls.Server` of its own rather than a bare server-side TLSSocket: only a server marks the
 * socket connected, and HTTP/2 on a socket still "connecting" waits forever (or throws on bytes
 * already buffered). One per carrier, so that what it settles is that carrier's.
 */
export function acceptChannel(
  carrier: Duplex,
  identity: Identity,
  trustDir: string,
  say: Say = () => {},
  timeout = HANDSHAKE_TIMEOUT,
): Promise<{ socket: TLSSocket; device: TrustedDevice } | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (admitted?: { socket: TLSSocket; device: TrustedDevice }) => {
      if (settled) return void admitted?.socket.destroy();
      settled = true;
      resolve(admitted);
    };
    carrier.on("error", () => {});
    carrier.once("close", () => settle());
    const server = createServer({
      key: identity.keyPem,
      cert: identity.certPem,
      ...TLS,
      ALPNProtocols: ALPN,
      requestCert: true,
      rejectUnauthorized: false,
      handshakeTimeout: timeout,
    });
    server.on("tlsClientError", (error, socket) => {
      socket.destroy();
      say("handshake", `connect: a handshake failed: ${error.message.split("\n")[0]}`);
      settle();
    });
    server.on("secureConnection", (socket: TLSSocket) =>
      void admit(socket).then(settle, () => {
        socket.destroy();
        settle();
      }),
    );
    async function admit(socket: TLSSocket) {
      socket.on("error", () => {});
      const peer = socket.getPeerX509Certificate();
      // A resumed session shows no certificate of its own: clients here never resume.
      const fingerprint = peer && !socket.isSessionReused() ? fingerprintOf(peer.publicKey) : undefined;
      let device: TrustedDevice | undefined;
      try {
        device = fingerprint ? await findTrusted(trustDir, fingerprint) : undefined;
      } catch (error) {
        say("trust", `connect: the trust list cannot be used, no one is let in: ${(error as Error).message}`);
        return void socket.destroy();
      }
      // The connection may have gone while the list was read.
      if (!device || socket.destroyed || socket.alpnProtocol !== "h2") {
        if (!device) say("untrusted", `connect: refused a computer not in the trust list (${fingerprint ?? "no certificate"})`);
        return void socket.destroy();
      }
      return { socket, device };
    }
    server.emit("connection", carrier);
  });
}

/**
 * Keying material both ends derive alike (RFC 8446 §7.5): what a pairing step can turn into
 * words to compare. In TLS 1.3 no context and an empty one are the same.
 */
export function keyingMaterial(socket: TLSSocket, label: string, length = 32, context = Buffer.alloc(0)) {
  return socket.exportKeyingMaterial(length, label, context);
}
