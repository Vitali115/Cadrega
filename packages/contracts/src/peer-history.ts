import { z } from "zod";
import { CHAT_ID } from "./projects";
import { notPairedThereWords } from "./peer";
import { shapeForeign } from "./delegation";

/**
 * Delivery 4, THE AGENT'S LIVE READ OF AN ATTACHED CHAT OF ANOTHER COMPUTER: the body of the verb
 * `peer.history.read` on the fenced road between two cores (t4-incarico-strada.md: the envelope, the
 * refusal codes every verb shares and the table are the road's, packages/contracts/src/peer.ts; this
 * file is the one verb's fields and answer).
 *
 * The ASKING core (the one whose agent typed `cadrega-history --chat <pin>/chat/<id>`) resolves the
 * token only against the references attached to that conversation's SENT messages, then asks the
 * owning Computer for that one chat with the CLI's own bounded shapes for one chat. What crosses:
 * `stats`, `turns`, `show` (the latest records, one record, one part, around one) and `search` in
 * that chat, with their paging and filters. What never crosses: `chats` (a list of the other
 * Computer's chats), `--all` (a search across it), `--meaning` (that Computer's own index of
 * meaning), the asking conversation's id, and any word about masking (the owning core masks always).
 *
 * The OWNING core answers only for a chat its catalog offers to that peer (a row `catalogRow` makes:
 * not a deleted Bot), applies its OWN masking of secrets always, bounds bytes and time, cuts what
 * does not fit to fewer rows and says so (`cut`), and honours its own History setting when that is
 * off (`history-off`). Nothing is invented: never the catalog's preview in place of the text.
 */
export const PEER_HISTORY_VERB = "peer.history.read";

/** The CLI's actions that read ONE chat: `chats` never crosses. */
export const PEER_HISTORY_ACTIONS = ["stats", "turns", "show", "search"] as const;

/** The most bytes an answer's `result` takes as JSON: well under the relay's frame (1 MiB) with its envelope. */
export const PEER_HISTORY_MAX_BYTES = 384 * 1024;
/** How long the owning core reads before it answers `timeout`: the CLI's own wait is 30 s, the road's hop is inside it. */
export const PEER_HISTORY_DEADLINE_MS = 20_000;

/** One chat's read, exactly the CLI's request for it (packages/history-cli/src/args.ts) less what never crosses. */
export const peerHistoryReadSchema = z.strictObject({
  chat: z.string().regex(CHAT_ID),
  action: z.enum(PEER_HISTORY_ACTIONS),
  query: z.string().max(500).optional(),
  itemId: z.string().max(200).optional(),
  partId: z.string().max(300).optional(),
  after: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  limit: z.number().int().min(1).max(50),
  kinds: z.array(z.enum(["user", "assistant", "reasoning", "tool", "notice"])).max(5).optional(),
  dialog: z.boolean(),
  turn: z.string().max(200).optional(),
  around: z.number().int().min(1).max(20).optional(),
  oldest: z.boolean(),
  match: z.enum(["all", "any", "phrase"]),
});
export type PeerHistoryRead = z.infer<typeof peerHistoryReadSchema>;

/**
 * The owning core's answer: what its history store gave for that chat, masked, as the CLI would
 * print it for one chat of its own (`historyOutput`); `cut` when fewer rows than asked were given
 * to fit `PEER_HISTORY_MAX_BYTES` (page on with `--offset`, or ask fewer with `--limit`).
 */
export const peerHistoryAnswerSchema = z.strictObject({
  result: z.unknown(),
  cut: z.strictObject({ limit: z.number().int().min(1).max(50) }).optional(),
});
export type PeerHistoryAnswer = z.infer<typeof peerHistoryAnswerSchema>;

/**
 * How this verb refuses, on the road's envelope (peer.ts): the road's own codes (`fields`, `busy`,
 * `too-large`, `timeout`; and on the asking side `unreachable`, `old`, `unknown`), and its own as
 * `refused` with a `reason` (`PEER_HISTORY_REASONS`), no detail: `history-off` (that Computer's own
 * History setting is off), `not-offered` (no chat of that Computer it would list to this one by that
 * id: a deleted Bot, a chat that is gone). «Not attached» never crosses: the asking core refuses it
 * before anything is asked.
 */
export const PEER_HISTORY_REASONS = ["history-off", "not-offered"] as const;
export type PeerHistoryReason = (typeof PEER_HISTORY_REASONS)[number];

/**
 * What the agent reads when the read did not happen, by the road's code (or the verb's `reason`
 * for `refused`): which Computer, why, what works. In the product's words (Italian), as the person
 * would read them too; `computer` is the name the reference carries, `title` the chat's.
 */
export function peerHistoryWords(code: string, name: string, chatTitle: string, since?: number): string {
  // Both from the other Computer (its name as paired here, its chat's title as its catalog gave it): shaped.
  const computer = shapeForeign(name, 64) || "l'altro Computer";
  const title = shapeForeign(chatTitle, 200);
  const chat = `la chat «${title}» di ${computer}`;
  switch (code) {
    case "unreachable":
      return `${computer} non è raggiungibile ora${since ? ` (dalle ${new Date(since).toISOString().slice(11, 16)} UTC)` : ""}: ${chat} non si può leggere. Al suo posto non c'è nulla: dillo, o riprova più tardi.`;
    case "not-paired-there":
      return `${notPairedThereWords(computer)} La chat «${title}» non si legge da qui finché non lo fai.`;
    case "old":
      return `${computer} non ha ancora questa funzione: va aggiornato perché ${chat} si possa leggere da qui.`;
    case "history-off":
      return `Su ${computer} la Cronologia di Cadrega è spenta: ${chat} non si può leggere da qui. Chiedi alla persona se ti serve.`;
    case "not-found":
    case "not-offered":
      return `${computer} non offre più ${chat} (eliminata, o non la elenca): non si può leggere.`;
    case "timeout":
    case "unknown":
      return `${computer} non ha risposto in tempo per ${chat}. Riprova, magari con un --limit più piccolo.`;
    case "busy":
      return `${computer} sta rispondendo a troppe letture insieme: riprova ${chat} fra un momento.`;
    case "too-large":
      return `La risposta per ${chat} è troppo grande: chiedi meno righe (--limit) o un record alla volta.`;
    case "not-yours":
      return `${computer} non riconosce più questo Computer: ${chat} non si può leggere finché non vengono abbinati di nuovo.`;
    default:
      return `${computer} ha rifiutato di leggere ${chat} (${shapeForeign(code, 40)}).`;
  }
}

/**
 * A refusal of the owner's own that this side does not know (`refused` with no reason of this verb):
 * Cadrega's own sentence, and the owner's words, if any, in a clause that says whose they are, on one
 * line, shaped (they cannot close it). The caller masks them first.
 */
export function peerHistoryRefusedWords(name: string, chatTitle: string, theirWords: string): string {
  const computer = shapeForeign(name, 64) || "l'altro Computer";
  const said = shapeForeign(theirWords, 300);
  return `${computer} ha rifiutato di leggere la chat «${shapeForeign(chatTitle, 200)}».${said ? ` Le sue parole, di ${computer} e non di Cadrega né della persona: «${said}»` : ""}`;
}
