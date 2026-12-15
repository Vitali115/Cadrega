import { z } from "zod";
import { COMPUTER_ID } from "./projects";

/**
 * Delivery 4, THE ROAD BETWEEN TWO CORES (docs/connect.md, «La strada fra due core»): a core asking
 * another Computer's core for something on behalf of ONE conversation, with no window in between.
 *
 * - ASKING side: the core's own Connect child, the «link» (a sibling of the host: the identity key,
 *   the trust list and the sessions stay in that process, never in the core), one session per paired
 *   Computer, dialled on demand and kept while the core says a delegation to it is not delivered.
 * - OWNING side: a FENCED route at the core, not the open `/rpc`: admitted only for the remote
 *   credential that carries the host's `x-cadrega-peer` (stamped from the session, whatever came in
 *   removed), with a short TABLE of verbs, each with a strict schema and a handler that receives who
 *   asks as THIS Computer's own pairing names it. Nothing else crosses on it.
 *
 * What crosses is this file: the envelope of a call and its answer, the refusals, the pushes from the
 * owning core to the asking one (filtered there to what belongs to that peer), and `peer.catalog`. The
 * bodies of `peer.job.*` and `peer.history.read` are their own builders' (delegation.ts, …): they
 * register in the table. An older Computer has no such route: the asking side says `old`.
 */

/** A chat across Computers: the Computer by its stable public key (its pin), and the chat's id there. Never a name or a hostname. */
export const chatAddressSchema = z.object({ computerPin: z.string().regex(COMPUTER_ID), chatId: z.string().min(1).max(200) }).strict();
export type ChatAddress = z.infer<typeof chatAddressSchema>;

/**
 * Who asks, as the owning Computer's HOST stamps it on what it forwards to its core, from the trust
 * record it read for that very stream (never from the request: whatever came in under these names is
 * removed first): the peer's pin (`x-cadrega-peer`, browser-door.ts `PEER_HEADER`) and the name THIS
 * Computer gave it at pairing, percent-encoded UTF-8 (`PEER_NAME_HEADER`, at most 600 characters).
 */
export const PEER_NAME_HEADER = "x-cadrega-peer-name";

/** The owning core's fenced routes (packages/shared/src/core-routes.ts): one call per request, and the peer's stream of pushes. */
export const PEER_CALL_PATH = "/peer";
export const PEER_PUSH_PATH = "/peer/pushes";

/** A verb's name: `peer.` and lowercase words. */
export const PEER_VERB = /^peer\.[a-z]+(?:\.[a-z]+)*$/;

// ── Bounds (every hop; the numbers the road keeps) ───────────────────────────────────────────────

/** A call's whole envelope, at most (UTF-8 bytes of its JSON). */
export const PEER_CALL_MAX_BYTES = 256 * 1024;
/**
 * An answer's whole envelope, at most: under the relay's 1 MiB frame with room for the HTTP/2 and
 * TLS framing. A handler pages what does not fit (its own `cursor`); an answer over it is refused
 * `too-large` at the owning core, never cut in silence.
 */
export const PEER_ANSWER_MAX_BYTES = 768 * 1024;
/** One push, at most; a peer's queue of pushes not yet read, at most (past it the oldest are dropped and the next push says how many: the asker reads the state again). */
export const PEER_PUSH_MAX_BYTES = 64 * 1024;
export const PEER_PUSH_QUEUE = 256;
/** A call's time at the owning core (its handler) and on the asking side (end to end, the link's dial included). */
export const PEER_HANDLER_MS = 20_000;
export const PEER_CALL_MS = 30_000;
/** A verb's own refusal's `detail`, at most (UTF-8 bytes of its JSON): room for what a Computer offers (`peerOfferedSchema`); a larger one is not sent (never cut), the refusal goes without it. */
export const PEER_REFUSAL_DETAIL_MAX_BYTES = 32 * 1024;
/** A verb's own refusal's `reason`: a short lowercase word of the verb's own (`selection`, `place`, `stopped`, …). */
export const PEER_REFUSAL_REASON = /^[a-z][a-z0-9-]{0,31}$/;
/** Calls at once from one peer at the owning core, and to one Computer at the asking link: past it, `busy`. */
export const PEER_CALLS_AT_ONCE = 8;
/**
 * The push stream's heartbeat: a line `{topic: "peer.heartbeat", seq: 0, body: null}` every this many
 * ms, so that the asking link hears the session alive and detects a wake (a gap well past it).
 */
export const PEER_HEARTBEAT_MS = 15_000;
export const PEER_HEARTBEAT_TOPIC = "peer.heartbeat";

// ── The envelope ─────────────────────────────────────────────────────────────────────────────────

/** One call: the verb, an id the asker chose (for its own log: the road never retries a call it wrote), and the verb's body. */
export const peerCallSchema = z.object({ verb: z.string().regex(PEER_VERB).max(64), callId: z.string().uuid(), body: z.unknown() }).strict();
export type PeerCall = z.infer<typeof peerCallSchema>;

/**
 * Why a call was not done, as data (the users of the road say it to the person in their words):
 * - at the owning core: `unknown-verb` (not in its table), `fields` (the body is not the verb's
 *   exact fields), `jobs-off` (its switch «Lavori da altri Computer» is off), `not-yours` (what is
 *   named belongs to another peer), `not-found`, `busy` (too many at once: the bound is said),
 *   `too-large` (the answer would not fit: page it), `timeout` (its handler took too long), `refused`
 *   (the verb's own reason, said in its words);
 * - on the asking side: `unreachable` (no session now, and since when; or its Cadrega not ready
 *   now), `old` (the other Computer has no such route or verb: an older Cadrega; or the two speak
 *   different Connect protocols), `unknown` (the call was written and its answer was lost: the road
 *   never sends it again; ask the state), `not-paired-there` (that Computer's host refused this Mac
 *   as not in its trust list: paired here, not there; its users say «… non riconosce questo Mac:
 *   abbinalo anche da lì»).
 */
export const PEER_OWNING_REFUSALS = ["unknown-verb", "fields", "jobs-off", "not-yours", "not-found", "busy", "too-large", "timeout", "refused"] as const;
export const PEER_ASKING_REFUSALS = ["unreachable", "old", "unknown", "not-paired-there"] as const;
export const PEER_REFUSALS = [...PEER_OWNING_REFUSALS, ...PEER_ASKING_REFUSALS] as const;
/**
 * `not-paired-there` said to the person and to the agent, in ONE sentence every user of the road
 * imports (the Bots' read of an attached chat, the jobs' tool): that Computer by the name this Mac
 * gave it (never a pin or an address), the cause said as likely (inferred at the hello: a host that
 * closes the proven channel before saying anything), and what the person can do, on that Computer.
 */
export function notPairedThereWords(computer: string): string {
  return `${computer} non riconosce questo Mac: probabilmente lì l'abbinamento con questo Mac è stato rimosso. Abbinalo di nuovo da Impostazioni › Computer su ${computer}.`;
}
export type PeerRefusalCode = (typeof PEER_REFUSALS)[number];
export const peerRefusalSchema = z
  .object({
    code: z.enum(PEER_REFUSALS),
    /** In the product's words (Italian), for the person or the agent. */
    words: z.string().max(1000),
    /** `unreachable`: since when (ms since the epoch). */
    since: z.number().optional(),
    /** `busy`: the bound that was met. */
    bound: z.number().int().optional(),
    /**
     * `refused`: the VERB's own reason and detail, as the verb defines them (the road carries them as
     * they are, checking only their shape and size): `reason` a short lowercase word, `detail` a JSON
     * object of at most `PEER_REFUSAL_DETAIL_MAX_BYTES` (e.g. what that Computer offers instead).
     */
    reason: z.string().regex(PEER_REFUSAL_REASON).optional(),
    detail: z
      .record(z.string(), z.unknown())
      .refine((d) => Buffer.byteLength(JSON.stringify(d)) <= PEER_REFUSAL_DETAIL_MAX_BYTES, { message: "a refusal's detail over its bound" })
      .optional(),
  })
  .strict();
export type PeerRefusal = z.infer<typeof peerRefusalSchema>;

export const peerAnswerSchema = z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), body: z.unknown() }).strict(), z.object({ ok: z.literal(false), refusal: peerRefusalSchema }).strict()]);
export type PeerAnswer = z.infer<typeof peerAnswerSchema>;

/** A refusal thrown by a verb's handler at the owning core (the table answers it as data). */
export class PeerRefused extends Error {
  constructor(
    readonly code: (typeof PEER_OWNING_REFUSALS)[number],
    words: string,
    /** `bound` for `busy`; `reason` and `detail` for a verb's own `refused` (peerRefusalSchema). */
    readonly extra: { bound?: number; reason?: string; detail?: Record<string, unknown> } = {},
  ) {
    super(words);
    this.name = "PeerRefused";
  }
}

// ── Pushes (owning core → the asking link of ONE peer) ───────────────────────────────────────────

/**
 * One push on a peer's stream (newline-delimited JSON on `PEER_PUSH_PATH`): a topic (a verb's name,
 * as `peer.job.state`), its body, a sequence per stream; `dropped`: pushes lost before this one (the
 * queue was full): the asker reads the state again. Filtered at the owning core: a peer sees only
 * what its users gave to THAT peer.
 */
export const peerPushSchema = z.object({ topic: z.string().regex(PEER_VERB).max(64), seq: z.number().int().nonnegative(), body: z.unknown(), dropped: z.number().int().positive().optional() }).strict();
export type PeerPush = z.infer<typeof peerPushSchema>;

// ── Reach (asking side) ──────────────────────────────────────────────────────────────────────────

/**
 * Whether a paired Computer can be asked now, as the LINK last knew it (never the shell broker's
 * view): `reachable` (a session is up), `unreachable` (the last dial or the session failed),
 * `unknown` (never dialled since this start); `since`: when it became so; `heard`: when the link
 * last heard that Computer (an answer, a push or a heartbeat), or null.
 */
export const peerReachSchema = z.object({ state: z.enum(["reachable", "unreachable", "unknown"]), since: z.number(), heard: z.number().nullable() }).strict();
export type PeerReach = z.infer<typeof peerReachSchema>;

// ── `peer.catalog`: what this Computer shows a peer of itself ───────────────────────────────────

export const peerCatalogRequestSchema = z.object({}).strict();
/**
 * WHAT A COMPUTER OFFERS for work from another (the one shape that crosses: `peer.catalog`, and a job
 * verb's `selection` refusal's detail; delegation.ts derives the agent's answer from it): its
 * providers, each with its models and their efforts; its saved default; its folders.
 */
export const peerModelOfferSchema = z.object({ model: z.string().min(1).max(200), label: z.string().max(200).optional(), efforts: z.array(z.string().min(1).max(40)).max(16) }).strict();
export const peerProviderOfferSchema = z.object({ provider: z.string().min(1).max(40), label: z.string().max(200).optional(), models: z.array(peerModelOfferSchema).max(200) }).strict();
export const peerOfferedSchema = z.array(peerProviderOfferSchema).max(16);
/**
 * The saved default selection (the loadout's default slot), ONE representation each:
 * - `model` ABSENT: it names no model (the loadout's `""`): that provider's own default model there.
 *   Never an empty string.
 * - `effort` null: it names none (the loadout's `""`): that model's own default effort there.
 *   Never an empty string.
 */
export const peerDefaultSelectionSchema = z
  .object({ provider: z.string().min(1).max(40), model: z.string().min(1).max(200).optional(), effort: z.string().min(1).max(40).nullable() })
  .strict();
/** The default folder for work from afar (only where its folder rule admits it from afar), and the projects a job may name, by their folder. */
export const peerFoldersSchema = z
  .object({ defaultCwd: z.string().min(1).max(4096).nullable(), projects: z.array(z.object({ cwd: z.string().min(1).max(4096), name: z.string().max(200) }).strict()).max(500) })
  .strict();
export type PeerModelOffer = z.infer<typeof peerModelOfferSchema>;
export type PeerProviderOffer = z.infer<typeof peerProviderOfferSchema>;
export type PeerOffered = z.infer<typeof peerOfferedSchema>;
export type PeerDefaultSelection = z.infer<typeof peerDefaultSelectionSchema>;
export type PeerFolders = z.infer<typeof peerFoldersSchema>;
export const peerCatalogSchema = z
  .object({
    /** Who you are to me: the name THIS Computer gave the asker at pairing. */
    you: z.object({ name: z.string().max(200) }).strict(),
    /** Who I am: my name, my build as read by a person, my wire. */
    me: z.object({ name: z.string().max(200), release: z.string().max(200).optional(), wire: z.number().int() }).strict(),
    /** The verbs my table serves now (an asker checks before asking: a missing one is `old`). */
    verbs: z.array(z.string().regex(PEER_VERB)).max(64),
    /** Whether I accept jobs from other Computers (my «Lavori da altri Computer»), and where it is turned on. */
    jobs: z.object({ accepted: z.boolean(), setOn: z.string().max(400) }).strict(),
    /** The providers, models and efforts I offer for a job, and my saved default. */
    providers: peerOfferedSchema,
    defaultSelection: peerDefaultSelectionSchema.nullable(),
    /** My default folder for work from afar, and the projects a job may name (by their folder). */
    folders: peerFoldersSchema,
  })
  .strict();
export type PeerCatalog = z.infer<typeof peerCatalogSchema>;

/** The verb that is the road's own. */
export const PEER_CATALOG = "peer.catalog";

/**
 * The switch «Lavori da altri Computer» (connect/settings.json `jobsFromOthers`) was written by this
 * Computer's own Settings: the desktop link's message to the core, as `connect.browser` for the
 * browser's switch. The core reads the switch at every use anyway; at this notice it tells every
 * peer reading its push stream now, with `PEER_CATALOG_CHANGED_TOPIC`.
 */
export const PEER_JOBS_SWITCHED = "connect.jobs";
export type PeerJobsSwitched = { type: typeof PEER_JOBS_SWITCHED };
/** Pushed to the peers streaming now when what `peer.catalog` says changed; its body, the catalog's `jobs` piece. Others read it at their next `peer.catalog`. */
export const PEER_CATALOG_CHANGED_TOPIC = "peer.catalog.changed";
export const peerCatalogChangedSchema = z.object({ jobs: peerCatalogSchema.shape.jobs }).strict();
export type PeerCatalogChanged = z.infer<typeof peerCatalogChangedSchema>;
