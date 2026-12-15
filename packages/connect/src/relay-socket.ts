import type { Duplex } from "node:stream";
import WebSocket, { createWebSocketStream, type RawData } from "ws";
import { LIMITS } from "../../../services/relay/src/protocol";
import { errorCode } from "./said";
import type { ClientRequest, IncomingMessage } from "node:http";

/**
 * A WebSocket to the relay as a byte stream (docs/connect.md, «Il relay»): what the Connect
 * channel runs on when there is no direct road. Binary frames are the channel's sealed bytes.
 *
 * Pull, never push: the stream is the `ws` package's own (`createWebSocketStream`), which pauses
 * the socket when its reader has its fill and resumes it when the reader asks, and completes a
 * write when its frames were handed to the network (a write larger than FRAME goes as several). Nothing from the relay waits here in a queue of
 * this code: what the reader has not asked for stays in TCP. A frame past LIMITS.frame, text or
 * binary, closes the socket (`maxPayload`: 1009).
 *
 * `first`: a text frame sent as soon as the socket opens (a window's ticket: never in a URL).
 * `waitOpen`: the relay says `{"t":"open"}` once the other side is there; nothing is sent before,
 * so the relay never holds bytes for anyone. That frame is read before the stream is made; any
 * other frame before it ends the attempt, and after it the relay has nothing to say: a text frame
 * then ends the carrier before the stream could take it. `onAccepted`: the relay took the socket
 * (before the other side is there).
 */
export class RelayRefused extends Error {
  constructor(
    readonly code: number,
    reason: string,
    /**
     * The HTTP status the relay refused the upgrade with (a pairing's code it does not know: 404; a
     * code in use: 409; services/relay/src/hub.ts), a FIELD for whoever decides on it
     * (apps/desktop/computers.ts): a decision is never read back from the words.
     */
    readonly status?: number,
  ) {
    super(reason ? `${reason} (${code})` : `The relay closed the connection (${code})`);
  }
}

const OPEN = '{"t":"open"}';
/**
 * What one frame carries at most, well under LIMITS.frame: a single write can be larger (TLS hands
 * over all it encrypted for one write of the channel at once, a whole HTTP/2 response's worth).
 */
const FRAME = 256 * 1024;

/** The one way this computer opens a socket to the relay: never compressed, a frame at most LIMITS.frame either way. */
export function relayWebSocket(url: string) {
  return new WebSocket(url, { maxPayload: LIMITS.frame.value, perMessageDeflate: false, followRedirects: false });
}

/** A text frame's text, or nothing for a binary one. */
export const textOf = (data: RawData, binary: boolean) => (binary ? undefined : Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data as ArrayBuffer).toString("utf8"));

export function openRelaySocket(
  url: string,
  options: { waitOpen: boolean; first?: string; timeout?: number; signal?: AbortSignal; onAccepted?: () => void },
): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new RelayRefused(0, "Given up"));
    const ws = relayWebSocket(url);
    // Errors are said through `fail` before the stream, and by the stream after it.
    ws.on("error", () => {});
    let stream: Duplex | undefined;
    const fail = (error: Error) => {
      if (stream) return;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", aborted);
      ws.terminate();
      reject(error);
    };
    const aborted = () => fail(new RelayRefused(0, "Given up"));
    const timer = setTimeout(() => fail(new RelayRefused(0, "The relay did not answer in time")), options.timeout ?? 15_000);
    options.signal?.addEventListener("abort", aborted, { once: true });

    /** Made in the same turn as the frame or the event that allows it: no frame can come between. */
    const ready = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", aborted);
      ws.off("message", before);
      // The guard comes first, so it sees every frame before the stream does: text ends the carrier.
      ws.on("message", (_data: RawData, binary: boolean) => {
        if (!binary) carrier.destroy(new Error("The relay said something after «open»: the carrier is closed"));
      });
      const carrier = createWebSocketStream(ws);
      // One write, several frames if it is larger than one may be; the write is done when the last
      // went to the network (ws's own send), so the stream's back-pressure still holds the writer.
      carrier._write = (chunk: Buffer, _encoding, done) => {
        let at = 0;
        for (; chunk.length - at > FRAME; at += FRAME) ws.send(chunk.subarray(at, at + FRAME));
        ws.send(chunk.subarray(at), done);
      };
      // Closed by the relay: once its reader has read what came before, the carrier is done both ways.
      ws.once("close", () => carrier.once("end", () => carrier.destroy()));
      stream = carrier;
      resolve(carrier);
    };
    const before = (data: RawData, binary: boolean) => {
      if (options.waitOpen && textOf(data, binary) === OPEN) return ready();
      fail(new RelayRefused(0, "The relay said something other than «open»"));
    };
    ws.on("message", before);
    ws.once("open", () => {
      options.onAccepted?.();
      if (options.first) ws.send(options.first);
      if (!options.waitOpen) ready();
    });
    // The relay answered the upgrade with another status: kept as the refusal's field, said by its code.
    ws.once("unexpected-response", (request: ClientRequest, response: IncomingMessage) => {
      const status = response.statusCode ?? 0;
      response.resume();
      request.destroy();
      fail(new RelayRefused(0, `The relay refused the connection (HTTP_${status})`, status));
    });
    // Its code alone (said.ts): the error's own words name the relay's host and port.
    ws.once("error", (error: Error) => fail(new RelayRefused(0, `The relay refused the connection (${errorCode(error)})`)));
    ws.once("close", (code: number, reason: Buffer) => fail(new RelayRefused(code, reason.toString("utf8"))));
  });
}
