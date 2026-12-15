import type { Readable } from "node:stream";
import { PEER_ANSWER_MAX_BYTES, PEER_CALL_MAX_BYTES, PEER_PUSH_MAX_BYTES } from "../../contracts/src/peer";
import { exceeds as relayExceeds, LIMITS as RELAY_LIMITS, type Limit as RelayLimit } from "../../../services/relay/src/protocol";

/**
 * What this Mac's broker reads (broker.ts), bounded as everything read here is: beside the relay's
 * table (services/relay/src/protocol.ts `LIMITS`, the relay's and the channel's bounds) and never in
 * it, since nothing of the relay reads these.
 */
export const BROKER_LIMITS = {
  event: { value: 16 << 20, what: "bytes of one event of a Computer's event stream read by this Mac's broker: its directory, a reader's stream" },
  control: { value: 1 << 20, what: "bytes of one line the shell writes on the broker's control socket, its newline included" },
  readerBody: { value: 1 << 20, what: "bytes of one command a reader sends through a broker's door" },
  helperBody: { value: 1 << 20, what: "bytes of one command the single window's helper sends through its door (helper-table.ts)" },
  writeAnswer: { value: 64 << 10, what: "bytes of a Computer's answer to a write the broker sends for the shell (a read mark, a pin, an archive)" },
  pageRefusal: { value: 16 << 10, what: "bytes of a refusal of a page's stream (its code and words), read by a Computer's host from its core and by a window's door from the channel" },
  peerAnswer: { value: PEER_ANSWER_MAX_BYTES, what: "bytes of another core's answer to one call of the road between two cores, read by this Mac's link (link.ts)" },
  peerPush: { value: PEER_PUSH_MAX_BYTES + (4 << 10), what: "bytes of one line of another core's push stream (a push's body and its envelope, its newline included), read by this Mac's link" },
  linkControl: { value: PEER_CALL_MAX_BYTES + (64 << 10), what: "bytes of one line this Mac's core writes on its link's control socket (a call's envelope and its framing, its newline included)" },
} as const;
/**
 * A timeline asks for 100 items. A visible item's text is normally at most 32,768 characters,
 * and a multipart item can carry the text twice. Leave room for UTF-8, metadata and extra items
 * from wholeRuns. A very long turn can still exceed this budget.
 */
export const READER_TIMELINE_BYTES = 32 << 20;
/**
 * Executions list 60 summaries by default, chapters have two 400-character excerpts per turn,
 * and a review summary has file names and stats without patch contents.
 */
export const READER_SUMMARY_BYTES = 8 << 20;
/** One forwarded answer, including a journal flush or a Git summary before its first byte. */
export const READER_ANSWER_DEADLINE = 30_000;

const LIMITS = { ...RELAY_LIMITS, ...BROKER_LIMITS };
export type Limit = RelayLimit | keyof typeof BROKER_LIMITS;
/** The one comparison with a bound: the relay's for its own, the same comparison for the broker's. */
const exceeds = (limit: Limit, held: number, size: number) => (limit in BROKER_LIMITS ? held + size > LIMITS[limit].value : relayExceeds(limit as RelayLimit, held, size));

/**
 * The one reader of what another side says in pieces (docs/connect.md, «Il relay», the bounds):
 * a pairing's lines, a Computer's hello, an upgrade's head, a local core's proof. Pull, never
 * push: it takes from `from` only while it is called, and only what it needs, up to `delimiter`
 * (what came after it in the same piece is put back into the stream, unread) or to the end. What it
 * holds meanwhile is one partial piece, counted in raw bytes before any decoding, never past
 * `limit` (LIMITS); with a delimiter, the delimiter counts too, so an empty piece costs its bytes.
 * Between calls nothing is read: what the other side sends waits in the stream, under its own
 * back-pressure, and in TCP.
 */
export class TooMuch extends Error {}

/** For a partial delimiter match, the longest prefix that is also its suffix. */
function delimiterPrefixes(delimiter: Buffer): Uint32Array {
  const prefixes = new Uint32Array(delimiter.length);
  let matched = 0;
  for (let i = 1; i < delimiter.length; i++) {
    while (matched > 0 && delimiter[i] !== delimiter[matched]) matched = prefixes[matched - 1]!;
    if (delimiter[i] === delimiter[matched]) matched++;
    prefixes[i] = matched;
  }
  return prefixes;
}

export function readPiece(from: Readable, limit: Limit, options: { delimiter?: string; timeout?: number } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const delimiter = options.delimiter === undefined ? undefined : Buffer.from(options.delimiter, "latin1");
    const prefixes = delimiter && delimiterPrefixes(delimiter);
    let matched = 0;
    const parts: Buffer[] = [];
    let bytes = 0;
    const assemble = (length: number) => parts.length > 1 ? Buffer.concat(parts, length) : parts[0]?.subarray(0, length) ?? Buffer.alloc(0);
    const delimiterEnd = (piece: Buffer): number | undefined => {
      if (!delimiter || !prefixes) return undefined;
      if (!delimiter.length) return 0;
      // There is no useful match beyond the frame's byte budget.
      const scan = Math.min(piece.length, LIMITS[limit].value - bytes);
      for (let i = 0; i < scan; i++) {
        while (matched > 0 && piece[i] !== delimiter[matched]) matched = prefixes[matched - 1]!;
        if (piece[i] === delimiter[matched]) matched++;
        if (matched === delimiter.length) return i + 1;
      }
      return undefined;
    };
    let finished = false;
    const finish = (error?: Error, value?: Buffer) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      from.off("readable", take);
      from.off("end", ended);
      from.off("close", ended);
      from.off("error", failed);
      if (error) reject(error);
      else resolve(value!);
    };
    const take = () => {
      while (!finished) {
        const chunk: Buffer | string | null = from.read();
        if (chunk === null) return;
        const piece = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        const end = delimiterEnd(piece);
        const count = end ?? piece.length;
        if (exceeds(limit, bytes, count)) return finish(new TooMuch(`More came than ${LIMITS[limit].value} bytes (${limit})`));
        if (count) parts.push(piece.subarray(0, count));
        bytes += count;
        if (end === undefined) continue;
        // What follows goes back where it was: the stream, not this reader.
        if (end < piece.length) from.unshift(piece.subarray(end));
        return finish(undefined, assemble(bytes - delimiter!.length));
      }
    };
    const ended = () => {
      if (!delimiter && from.readableEnded) return finish(undefined, assemble(bytes));
      finish(new Error("Closed before it was all said"));
    };
    const failed = (error: Error) => finish(error);
    const timer = options.timeout === undefined ? undefined : setTimeout(() => finish(new Error("Not said in time")), options.timeout);
    if (from.readableEnded) return ended();
    if (from.destroyed) return finish(new Error("Closed before it was all said"));
    from.on("readable", take);
    from.once("end", ended);
    from.once("close", ended);
    from.once("error", failed);
    take();
  });
}
