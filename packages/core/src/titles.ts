import type { Conversation, TitleWriterChoice } from "@cadrega/contracts";

/**
 * A chat's title written by a model (docs/sidebar.md, «Il titolo»): what the engine needs and
 * nothing else. Its limits, the digest it sends, who gets a title at the start, and the shape of a
 * writer. This module imports no generator, provider launch or SDK: the engine is in the core's
 * start program (scripts/archive-start-child.ts), which must stay small (archive-start-inputs.test.ts).
 * The writers, their choice and their checks are in title-writers.ts, which only the server uses.
 */

/** The default title of a chat's first message: what the sidebar shows until a written one comes. */
export const TITLE_MAX = 72;
/** At the start the turn never waits, and there is one attempt per chat: past this nothing happens. */
export const AUTO_TITLE_TIMEOUT_MS = 20_000;
/** «Rigenera titolo»: the person asked and waits a little longer. */
export const RETITLE_TIMEOUT_MS = 30_000;
/** How much of a chat goes to the model, at most (`chatDigest`). */
export const DIGEST_MAX = 4_000;

/** A message on one line, its spaces folded. */
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** Cut to `max` characters, never inside a surrogate pair. */
export function clipText(text: string, max: number) {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
/** Its beginning and its end, when it is longer than `max`: an answer's conclusion is in its end. */
function ends(text: string, max: number) {
  if (text.length <= max) return text;
  const head = Math.floor(max / 3);
  const tail = max - head - 3;
  return `${clipText(text, head)} … ${text.slice(text.length - tail)}`;
}

/** Each part's room in the digest: their sum, with the labels, stays under `DIGEST_MAX`. */
const ROOM = { first: 1_400, request: 380, answer: 1_300 } as const;

/**
 * What the model is given to name a chat: its first request, its most recent requests and its
 * latest answer, each in its own room (the answer's beginning and end, where its conclusion is),
 * so that the title says what the chat became and nothing is cut by the whole's limit.
 */
export function chatDigest({ first, requests = [], answer }: { first: string; requests?: string[]; answer?: string }): string {
  const parts = [`[First request]\n${ends(flat(first), ROOM.first)}`];
  const recent = requests.map(flat).filter(Boolean).slice(-3);
  if (recent.length) parts.push(`[Most recent requests]\n${recent.map((r) => `- ${ends(r, ROOM.request)}`).join("\n")}`);
  if (answer?.trim()) parts.push(`[Latest answer]\n${ends(flat(answer), ROOM.answer)}`);
  return clipText(parts.join("\n\n"), DIGEST_MAX);
}

/** A first message short enough to be its own title: a few words on one line. */
export function isShortMessage(text: string) {
  const one = flat(text);
  return !/\n/.test(text.trim()) && one.length <= 48 && one.split(" ").length <= 6;
}

/**
 * Whether a chat's first message asks for a written title (docs/sidebar.md, «Il titolo»): only a
 * person's own new chat with the default title, its message long enough not to be its own title.
 * Never a Bot or a group, a chat Orchestra started (its starter titled it), a job from another
 * Computer or a message its asker wrote (`fromAnother`), a fork (it keeps its title), a voice chat,
 * an imported chat, or a title someone already owns. The caller adds «its first turn».
 */
export function wantsAutoTitle(c: Conversation, text: string, fromAnother: boolean) {
  if (c.title !== "New chat" || !text.trim() || fromAnother || c.titleSource) return false;
  if (c.bot || c.group || c.orchestra || c.orchestraWas || c.jobOrigin || c.forkOf || c.base || c.forkOperationId || c.voice || c.imported) return false;
  return !isShortMessage(text);
}

export type TitleOutcome =
  | { ok: true; title: string; provider: string; model: string; ms: number }
  | { ok: false; reason: string; kind: "unavailable" | "timeout" | "failed" | "refused" | "cancelled" };

export interface TitleRequest {
  chat: Pick<Conversation, "provider" | "providerInstanceId">;
  digest: string;
  timeoutMs: number;
  /** The person's choice in Settings; absent or without a provider: «Automatico». */
  choice?: TitleWriterChoice;
  /** Ends the call at once (the core closing): its process goes, nothing comes back. */
  signal?: AbortSignal;
}

/** What writes a title from a digest: the real one (`writeTitle`), or a test's fake. */
export type TitleWriter = (request: TitleRequest) => Promise<TitleOutcome>;
