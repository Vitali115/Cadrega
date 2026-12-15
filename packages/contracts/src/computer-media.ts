import { CHAT_ID, COMPUTER_ID } from "./projects";

/**
 * The Media of a chat of another Computer, as a VIEW this window opens (docs/media-studio.md): «dalla
 * Panoramica apri le Media di una chat del mini, le usi, ripieghi il pannello». Not a tab that lives
 * on that Computer: nothing is read from or written to its workspace document. A Media view shows
 * that chat's media and nothing else, so what makes it the chat's is only which chat it is.
 *
 * Between the shell and that Computer's helper (the single window's second helper), both on this
 * Mac: like shell.ts, never the wire. What crosses to that Computer is only what the helper's door
 * already admits as reads (`media.list`, `attachments.thumb`, `attachments.file`).
 */

/** The last part of the name: this view, the chat's Media. */
export const COMPUTER_MEDIA_VIEW = "media";

/**
 * The shell's surface for the Media of chat `chat` of Computer `pin` in this window:
 * `tab@<pin>/<chat>/media`, then the generation the shell's line adds to every opening (`#<n>`,
 * apps/shell/src/helper.rs `Line::wire`; a positive safe integer, refused past 2^53 - 1). Disjoint from this Mac's tabs (`tab:<id>`); every part
 * checked by the one rule of its kind: the pin by `COMPUTER_ID`, the chat by `CHAT_ID`, the same
 * rule the catalog admits a chat by (projects.ts; the shell's `ChatKey`, crates/core-client), so
 * every chat the catalog lists has its view. A name never names another Computer, a path or
 * another chat.
 */
const SURFACE = /^tab@([^/#]+)\/([^/#]+)\/media(?:#([1-9][0-9]{0,15}))?$/;
export interface ComputerMediaSurface {
  pin: string;
  chat: string;
  /** The opening's generation, when the name carries it. */
  generation?: number;
}
export function computerMediaSurface(parts: { pin: string; chat: string }): string | null {
  const name = `tab@${parts.pin}/${parts.chat}/${COMPUTER_MEDIA_VIEW}`;
  return COMPUTER_ID.test(parts.pin) && parseComputerMediaSurface(name) ? name : null;
}
export function parseComputerMediaSurface(name: string): ComputerMediaSurface | null {
  const m = SURFACE.exec(name);
  if (!m || !COMPUTER_ID.test(m[1]!) || !CHAT_ID.test(m[2]!)) return null;
  // A generation is a positive safe integer: past 2^53 - 1 two names would read as one number.
  const generation = m[3] ? Number(m[3]) : undefined;
  if (generation !== undefined && !Number.isSafeInteger(generation)) return null;
  return { pin: m[1]!, chat: m[2]!, ...(generation !== undefined ? { generation } : {}) };
}

/**
 * The query the shell opens it with (`surface.open`): this Mac's tab surface (shell.ts
 * `surfaceQuerySchema`, `tab`), whose tab is the view and whose conversation is the chat. The name
 * and the query must say the same chat.
 */
export const computerMediaQuery = (chat: string) => ({ surface: "tab" as const, tab: COMPUTER_MEDIA_VIEW, conversation: chat });

/**
 * Why that Computer's helper did not open a Media view: said as the `reason` of `surface.gone`
 * (shell.ts), before any window is made.
 * - `name`: not the name of a Media view, or its name and its query say different chats or views;
 * - `computer`: a view of another Computer than this helper's (its own pin, from its pairing);
 * - `chat`: that Computer said it has no such chat (`NO_SUCH_CHAT`: not there, or a Bot deleted);
 * - `read`: that Computer answered the check with another refusal (an unreadable record of its
 *   archive, its door's refusal): the chat may well be there, its Media could not be read now;
 * - `unreachable`: that Computer did not answer the check (its link down, its core stopped, slow).
 */
export const MEDIA_VIEW_REFUSALS = {
  name: "media-view:name",
  computer: "media-view:computer",
  chat: "media-view:chat",
  read: "media-view:read",
  unreachable: "media-view:unreachable",
} as const;
export type MediaViewRefusal = (typeof MEDIA_VIEW_REFUSALS)[keyof typeof MEDIA_VIEW_REFUSALS];

/**
 * The one answer of that Computer's core that means «no such chat»: its `require`
 * (packages/core/src/engine.ts) throws «Conversation not found» for a chat it does not have or a
 * Bot deleted, and its server answers that error with HTTP 400 (packages/core/src/server.ts, the
 * last case of its catch). The door passes it through as it is.
 */
export const NO_SUCH_CHAT = { status: 400, error: "Conversation not found" } as const;

/**
 * What a read of the view's chat (`media.list` through that Computer's door) says, by its HTTP
 * status and its answer's `error`, or none when nothing answered: the ONE rule of the helper's
 * opening check (apps/desktop/computer-media.ts `doorChatCheck`) and of the page's own reads
 * (apps/renderer/src/media/computerMediaSource.ts).
 * - `listed`: 200, the chat's list;
 * - `unlisted`: that Computer said there is no such chat (`NO_SUCH_CHAT`, and only that);
 * - `failed`: any other refusal (422 for an unreadable record of its archive, a 400 of its
 *   archive, its door's 403...): the chat may be there, this read did not succeed;
 * - `unreachable`: 502, 503, 504, or no answer at all.
 */
export type MediaReadOutcome = "listed" | "unlisted" | "failed" | "unreachable";
export function mediaReadOutcome(status: number | undefined, error?: unknown): MediaReadOutcome {
  if (status === undefined || status === 502 || status === 503 || status === 504) return "unreachable";
  if (status === 200) return "listed";
  return status === NO_SUCH_CHAT.status && error === NO_SUCH_CHAT.error ? "unlisted" : "failed";
}

/**
 * What is said to the person, with the Computer's name as it was paired: by the shell for a
 * refusal it shows, by the page for its state.
 */
export const mediaViewSaid = {
  /** The page, its last read not answered: what already loaded stays, nothing new is asked («Riprova» asks again). */
  offline: (name: string) => `${name} non è raggiungibile ora: restano le immagini già caricate.`,
  /** A refusal `chat`; and the page, its last read answered «no such chat». */
  chat: (name: string) => `Questa chat non c'è più su ${name}.`,
  /** The page, its last read refused otherwise: what it showed stays («Riprova» asks again). */
  failed: (name: string) => `Questa lettura non è riuscita su ${name}: restano le immagini già caricate.`,
  /** A refusal `read`. */
  read: (name: string) => `Le Media di questa chat non si sono potute leggere su ${name}.`,
  /** A refusal `unreachable`. */
  unreachable: (name: string) => `${name} non è raggiungibile ora: le Media si aprono quando torna il collegamento.`,
};
