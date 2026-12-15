import type { Readable, Writable } from "node:stream";
import { readPiece } from "./read";

/**
 * What a reader lease may ask of a Computer's core (`.test-data/connect/guscio-centrale.md`, §3 and
 * §19.2-§19.4): ONE table, read by the broker's door for every request a lease brings, and applied to
 * the request as parsed, never to its text. It is exactly what the shell's native timeline asks of a
 * chat it reads (crates/transcript/src/timeline.rs `Command`, apps/shell/src/timeline/native.rs),
 * minus what S1 leaves out: no `bootstrap` (chat names come from the catalog), no `models.list`
 * (it can load accounts and probe providers), no `events.scopes` (agent lanes are not opened for a
 * Computer's chat in S1), no route but `/rpc` and `/events` (no media in S1, `app-views` closed).
 * Anything not in the table, or in it with a parameter of another shape, is refused before a byte
 * reaches the Computer.
 */

/** A page of the native timeline: `TIMELINE_PAGE` (crates/transcript/src/window.rs). */
export const READER_PAGE = 100;

type Command = Record<string, unknown>;
type InCatalog = (chat: string) => boolean;

/** Whether `value` is a plain object whose keys are all of `required` and some of `optional`, no other. */
function shaped(value: unknown, required: readonly string[], optional: readonly string[] = []): value is Command {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return required.every((k) => keys.includes(k)) && keys.every((k) => required.includes(k) || optional.includes(k));
}
const position = (value: unknown) => value === undefined || (Number.isSafeInteger(value) && (value as number) > 0);
const chatOf = (command: Command, inCatalog: InCatalog) => typeof command.conversationId === "string" && command.conversationId !== "" && inCatalog(command.conversationId);

/**
 * The table: each method a reader may send, the exact shape of its parameters, and whether its chat
 * is one of the Computer's live catalog. `canvas.access` is answered by the door itself: a remote
 * reader reads at its client and is given no asset key (docs/connect.md, «Chi chiede»).
 */
const TABLE: Record<string, (command: Command, inCatalog: InCatalog) => boolean> = {
  // { method, conversationId, scope: "root", limit: 100, wholeRuns: true, before? | after? }
  "timeline.page": (c, chats) =>
    shaped(c, ["method", "conversationId", "scope", "limit", "wholeRuns"], ["before", "after"]) &&
    chatOf(c, chats) &&
    c.scope === "root" &&
    c.limit === READER_PAGE &&
    c.wholeRuns === true &&
    position(c.before) &&
    position(c.after) &&
    !(c.before !== undefined && c.after !== undefined),
  // { method, conversationId }
  "executions.list": (c, chats) => shaped(c, ["method", "conversationId"]) && chatOf(c, chats),
  // { method, conversationId }
  "chapters.list": (c, chats) => shaped(c, ["method", "conversationId"]) && chatOf(c, chats),
  // The diff card's numbers of a finished turn (native.rs, `summaries`): { method, scope: { kind: "turn", conversationId, runId } }
  "review.summary": (c, chats) =>
    shaped(c, ["method", "scope"]) &&
    shaped(c.scope, ["kind", "conversationId", "runId"]) &&
    (c.scope as Command).kind === "turn" &&
    chatOf(c.scope as Command, chats) &&
    typeof (c.scope as Command).runId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test((c.scope as Command).runId as string),
  // { method }
  "canvas.access": (c) => shaped(c, ["method"]),
};
/** What the door answers itself, never asking the Computer. */
const ANSWERED: Record<string, unknown> = { "canvas.access": { key: null, atClient: true } };

export const READER_METHODS = Object.freeze(Object.keys(TABLE));

export type ReaderCommand = { kind: "forward"; method: string } | { kind: "answer"; result: unknown } | { kind: "refused"; why: string };

/** What a reader's `/rpc` body is: one command the table allows, forwarded as it came, or answered here, or refused. */
export function readerCommand(body: Buffer, inCatalog: InCatalog): ReaderCommand {
  let command: unknown;
  try {
    command = JSON.parse(body.toString("utf8"));
  } catch {
    return { kind: "refused", why: "not one JSON command" };
  }
  if (!command || typeof command !== "object" || Array.isArray(command)) return { kind: "refused", why: "not one JSON command" };
  const method = (command as Command).method;
  if (typeof method !== "string" || !Object.hasOwn(TABLE, method)) return { kind: "refused", why: "a method a reader does not ask" };
  if (!TABLE[method]!(command as Command, inCatalog)) return { kind: "refused", why: `${method} with parameters a reader does not send` };
  return Object.hasOwn(ANSWERED, method) ? { kind: "answer", result: ANSWERED[method] } : { kind: "forward", method };
}

/**
 * A reader's `/events`: exactly the native query (`conversationId` a chat of the live catalog or "",
 * `client` the lease's own id; the credential may ride as `token`, which the door takes off), each
 * once; nothing else, `catalog` above all.
 */
export function readerEvents(url: URL, client: string, inCatalog: InCatalog): { ok: true; conversationId: string } | { ok: false; why: string } {
  const keys = [...url.searchParams.keys()];
  for (const key of keys) if (!["conversationId", "client", "token"].includes(key)) return { ok: false, why: `a reader's events take no ${key}` };
  for (const key of new Set(keys)) if (url.searchParams.getAll(key).length !== 1) return { ok: false, why: `${key} given twice` };
  const conversationId = url.searchParams.get("conversationId");
  if (conversationId === null || url.searchParams.get("client") !== client) return { ok: false, why: "not this lease's client" };
  if (conversationId !== "" && !inCatalog(conversationId)) return { ok: false, why: "not a chat of this Computer's catalog" };
  return { ok: true, conversationId };
}

/** The chat an event is of, as the core files it (`conversation`'s own record, an item's, or the event's). */
function eventChat(event: Command): unknown {
  if (event.type === "conversation") return (event.conversation as Command | undefined)?.id;
  if (event.type === "item.start") return (event.item as Command | undefined)?.conversationId;
  return event.conversationId;
}

/**
 * One push of the core as a reader of `watched` may receive it, or nothing: only the watched chat's
 * events (its own `conversation` record included), its `executions`, and `reset`. Everything else (the
 * shared state sent at attach, other chats' events and records, approvals, every other push) is
 * dropped here. Without a watched chat only `reset` passes.
 */
export function projectPush(push: unknown, watched: string): unknown | undefined {
  if (!push || typeof push !== "object" || Array.isArray(push)) return undefined;
  const p = push as Command;
  if (p.type === "reset") return { type: "reset" };
  if (!watched) return undefined;
  if (p.type === "executions") return p.conversationId === watched ? p : undefined;
  if (p.type === "events" && Array.isArray(p.events)) {
    const events = p.events.filter((e) => e && typeof e === "object" && eventChat(e as Command) === watched);
    return events.length ? { ...p, events } : undefined;
  }
  return undefined;
}

/**
 * One event of a stream as the core writes it (`data: <one JSON line>`, events apart by a blank line,
 * comments for the connection and its heartbeat): its data, or that it is a comment, or null when it
 * is neither (a line of another kind).
 */
export function eventOf(block: string): { comment: string } | { data: string } | null {
  const lines = block.split("\n");
  if (lines.every((line) => line.startsWith(":"))) return { comment: block };
  if (lines.some((line) => !line.startsWith("data:") && !line.startsWith(":"))) return null;
  return { data: lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(line.startsWith("data: ") ? 6 : 5)).join("\n") };
}

/**
 * How long a reader may take to take what it was given (its socket drained) before its stream is
 * cut: 30 s, twice the core's heartbeat. The shell's reader reads as it comes, so only a reader
 * stuck for that long meets it; it opens its stream again.
 */
export const READER_DRAIN = 30_000;

/**
 * A reader's event stream as it reaches the reader: each event of the Computer's stream read when
 * asked (read.ts, never past `BROKER_LIMITS.event`), projected (`projectPush`) and written to `to`
 * whole; comments (the connection's, the heartbeat) passed as they are. An event that does not read,
 * or one past its bound, cuts the stream: the reader reads again.
 *
 * Pull, never push (read.ts): the next event is read from the Computer only once the reader has
 * taken what it was given, so what the Computer sends meanwhile waits on its side, under HTTP/2's
 * window, and this side holds at most one event and the socket's own buffer. A reader that has not
 * taken it within `drain` ms (READER_DRAIN) is cut, never waited for for ever: a stream held still
 * also holds its share of the Computer's session window, which every reader and the directory share.
 */
export async function projectEvents(watched: string, from: Readable, to: Writable, options: { drain?: number } = {}) {
  const drain = options.drain ?? READER_DRAIN;
  for (;;) {
    let block: Buffer;
    try {
      block = await readPiece(from, "event", { delimiter: "\n\n" });
    } catch {
      // The Computer ended it, or cut it: either way the reader reads again.
      if (from.readableEnded) to.end();
      else to.destroy();
      return;
    }
    if (to.destroyed) return;
    const event = eventOf(block.toString("utf8"));
    if (!event) return void to.destroy();
    let text: string | undefined;
    if ("comment" in event) text = event.comment + "\n\n";
    else {
      let push: unknown;
      try {
        push = JSON.parse(event.data);
      } catch {
        return void to.destroy();
      }
      const projected = projectPush(push, watched);
      if (projected !== undefined) text = `data: ${JSON.stringify(projected)}\n\n`;
    }
    if (text !== undefined && !to.write(text) && !(await taken(to, drain))) return void to.destroy();
  }
}

/** Whether `to` drained within `ms`: false when it did not, or closed first. */
function taken(to: Writable, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (value: boolean) => {
      clearTimeout(timer);
      to.off("drain", drained);
      to.off("close", closed);
      resolve(value);
    };
    const drained = () => done(true);
    const closed = () => done(false);
    const timer = setTimeout(() => done(false), ms);
    timer.unref();
    to.once("drain", drained);
    to.once("close", closed);
    if (to.destroyed) done(false);
  });
}
