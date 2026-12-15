/**
 * The broker's control protocol (`.test-data/connect/guscio-centrale.md`, §4): what the shell and the
 * broker of this installation say to each other, one JSON object per line on the broker's Unix
 * socket. The ONE source: the broker parses with these schemas, the shell's Rust mirror
 * (apps/shell) is checked against the same messages (`fixtures/control-messages.json`, read by both
 * test suites).
 *
 * - One client: the shell. Its first line is `hello` with the token the broker printed on its stdout
 *   (a pipe only the shell reads); anything else closes the connection. A second `hello` with the
 *   token replaces the first attachment and ends its leases.
 * - Every frame about a Computer names its pairing's incarnation and the generation it belongs to;
 *   whoever receives one of an older pair drops it (§5, «Generations»).
 * - What a Computer sends reaches the shell only as rows (`CatalogRow`, a chat's record cut to the
 *   fields the sidebar reads, bounded): no approval, no message, no path beyond a chat's `cwd`.
 *
 * Local to this Mac: nothing here crosses to another Computer (outside the wire's fingerprint).
 */
import { z } from "zod";
import type { ComputerStatus } from "../../contracts/src/computers";
import { catalogActivitySchema, catalogBotsSchema, catalogBaselineIds, catalogDeltaIds, catalogProjectSchema, catalogPulseSchema, catalogRowSchema, PROJECT_CWD, PROJECTS_MAX_ITEMS } from "../../contracts/src/catalog";
import { MACHINE_KINDS } from "../../contracts/src/index";
import { SUBJECT_REFUSALS } from "../../contracts/src/continuity";

/** A pinned key: 43 base64url characters. */
const pin = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** 32 random bytes as hex: the control token, a lease's token. */
const secret = z.string().regex(/^[0-9a-f]{64}$/);
/** A pairing file's identity when it was read (device, inode, birth), as text. */
const incarnation = z.string().regex(/^[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}$/);
/** A Computer's generation in this broker's life; with the broker's start, the fence of §5. */
const generation = z.object({ start: z.string().regex(/^[0-9a-f]{16}$/), n: z.number().int().nonnegative() });
const requestId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** A chat's id on its Computer. */
const chat = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/**
 * A chat as the sidebar draws it: its record cut to an allow-list of fields, bounded, with `waiting`
 * and its arrangement added by its core (`catalogRow`, packages/contracts/src/catalog.ts, the one
 * function that makes rows; its schema the one rule they are read by, here and at the broker).
 */
export { catalogRowSchema, type CatalogRow } from "../../contracts/src/catalog";

export const fromShellSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), token: secret }),
  z.object({ type: z.literal("directory.watch") }),
  z.object({ type: z.literal("wake"), why: z.enum(["wake", "network", "activation"]) }),
  z.object({ type: z.literal("try"), computer: pin }),
  /**
   * The shell's native reader of a Computer: a lease over that Computer's chats (§3), for the
   * incarnation and generation the shell has seen; a grant for another one is never made, and a reply
   * that names another is dropped by the shell (Astra's second reading, 10).
   */
  z.object({ type: z.literal("lease.open"), id: requestId, computer: pin, incarnation, generation, scope: z.literal("reader") }),
  z.object({ type: z.literal("lease.close"), lease: requestId }),
  /**
   * Wire 4, the shell's two writes to another Computer (the broker sends them, the shell never
   * reaches the Computer for them): the read mark of the chat really in front, `through` the
   * outcome it showed or `unread: true`, exactly one; and the row menu's pin or archive, an
   * absolute value. Each names the catalog's incarnation and generation it was made on: the broker
   * sends nothing for another one. Exactly these fields (strict): another is refused whole.
   */
  z
    .object({
      type: z.literal("read"),
      id: requestId,
      computer: pin,
      incarnation,
      generation,
      conversationId: chat,
      through: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
      unread: z.literal(true).optional(),
    })
    .strict()
    .refine((m) => (m.through === undefined) !== (m.unread === undefined), "read takes through or unread, one of them"),
  z
    .object({ type: z.literal("flag"), id: requestId, computer: pin, incarnation, generation, conversationId: chat, flag: z.enum(["pin", "archive"]), value: z.boolean() })
    .strict(),
]);
export type FromShell = z.infer<typeof fromShellSchema>;

/**
 * Why a write was not done (`written`'s reason): the core's own refusal code (contracts
 * `SUBJECT_REFUSALS`), or the broker's: another incarnation or generation than the Computer's
 * current one (`stale`), no such pairing (`not-paired`), a chat not in its live catalog
 * (`not-in-catalog`), no session now (`unreachable`), a request the core refused otherwise
 * (`rejected`), too many writes on their way (`limit`). In none of these did anything happen.
 */
export const WRITE_REASONS = [...SUBJECT_REFUSALS, "stale", "not-paired", "not-in-catalog", "unreachable", "rejected", "limit"] as const;

const reach = z.enum(["unknown", "connecting", "reachable", "unreachable"]);
/** A Computer's projects as the broker gives them to its shell: every item already read again. */
const projectsBlock = z.object({
  items: z.array(catalogProjectSchema).max(PROJECTS_MAX_ITEMS),
  total: z.number().int().nonnegative(),
  defaultCwd: z.string().min(1).max(PROJECT_CWD).nullable(),
  folders: z.literal(1).optional(),
});
const status = z.object({
  reach: z.object({ state: reach, road: z.enum(["direct", "bridge"]).optional(), lastContact: z.number().optional(), checkedAt: z.number().optional(), why: z.string().max(200).optional(), since: z.number().optional() }),
  access: z.object({ state: z.enum(["ok", "unconfirmed", "removed", "unreadable", "unknown"]), since: z.number().optional() }),
  version: z.object({ state: z.enum(["same", "other", "unknown"]), here: z.string().max(120), there: z.string().max(120).optional(), older: z.enum(["here", "there"]).optional() }),
}) satisfies z.ZodType<ComputerStatus>;

/**
 * The most Computers one `computers` frame names, and so the most the broker serves: a list longer
 * than this would be refused whole by the shell. The broker keeps the earliest paired
 * (`servedPairings`, broker.ts); the others are said in its log, never half a list.
 */
export const MAX_COMPUTERS = 64;

export const fromBrokerSchema = z.discriminatedUnion("type", [
  /**
   * Delivery 4: `selfPin`, THIS Computer's public fingerprint, made by the same function that makes
   * the pin a paired Computer sees for it (identity.ts `fingerprintOf`, the identity of
   * `connect/identity`) and that the other side's host stamps as `x-cadrega-peer`: the shell compares
   * an asking chat's pin with it when that chat is local. Absent on an older broker.
   */
  z.object({ type: z.literal("welcome"), selfPin: pin.optional() }),
  z.object({
    type: z.literal("computers"),
    /** `machine`: the kind of Mac each is, as its last hello said (the drawing beside its name). */
    list: z.array(z.object({ computer: pin, name: z.string().max(64), incarnation, status, seenAt: z.number().optional(), machine: z.enum(MACHINE_KINDS).optional() })).max(MAX_COMPUTERS),
  }),
  z.object({
    type: z.literal("catalog"),
    computer: pin,
    incarnation,
    generation,
    /** False: what was saved, shown still until the live baseline comes (§5). */
    live: z.boolean(),
    /** The last moment a healthy directory stream vouched for these rows. */
    seenAt: z.number().optional(),
    /** How many chats the Computer has; `rows` may hold fewer (the most recent 2,000). */
    total: z.number().int().nonnegative(),
    rows: z.array(catalogRowSchema).max(2000),
    /** What each working Bot of these rows is doing (its avatar), when the catalog is live. */
    pulses: z.record(chat, catalogPulseSchema).optional(),
    /** Delivery 2: the Computer's projects in its owner's order (catalog.ts `CatalogProjects`), when it publishes them; saved too. */
    projects: projectsBlock.optional(),
    /** Delivery 2: how many of its chats work and wait, when the catalog is live. */
    activity: catalogActivitySchema.optional(),
    /**
     * Delivery 4: how many live Bots it has (catalog.ts `catalogBotsSchema`), when the catalog is
     * live and the Computer says it: fewer Bot rows than this, its list is cut and a missing Bot is not
     * withdrawn. Absent: unknown (offline, or a Computer before delivery 4).
     */
    bots: catalogBotsSchema.optional(),
  }).refine(catalogBaselineIds, "Duplicate catalog id"),
  /** K's changes after its catalog; `total` as it is now. */
  // Delivery 2: `projects` and `activity` present replace what the shell holds (a reorder alone is a frame), absent keep it.
  // Delivery 4: `bots` the same (present replaces, absent keeps).
  z.object({ type: z.literal("rows"), computer: pin, incarnation, generation, upsert: z.array(catalogRowSchema).max(2000), remove: z.array(chat).max(2000).optional(), total: z.number().int().nonnegative(), projects: projectsBlock.optional(), activity: catalogActivitySchema.optional(), bots: catalogBotsSchema.optional() }).refine(catalogDeltaIds, "Duplicate or overlapping catalog delta id"),
  /** What a working Bot of K's rows is doing now; null when it rests. */
  z.object({ type: z.literal("pulse"), computer: pin, incarnation, generation, chat, pulse: catalogPulseSchema.nullable() }),
  z.object({
    type: z.literal("lease"),
    id: requestId,
    lease: requestId,
    computer: pin,
    incarnation,
    /** The Computer's door: `http://127.0.0.1:<port>`. */
    url: z.string().regex(/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/),
    token: secret,
    /** The client id every `/events` and `events.scopes` of this lease must carry. */
    client: z.string().regex(/^lease-[0-9a-f]{32}$/),
    generation,
  }),
  z.object({ type: z.literal("lease.refused"), id: requestId, why: z.enum(["not-paired", "incompatible", "unreachable", "pin", "limit", "stale"]) }),
  z.object({ type: z.literal("lease.ended"), lease: requestId, why: z.enum(["closed", "retired", "incompatible", "generation", "broker"]) }),
  /**
   * Wire 4: one line per `read` or `flag`, with its id and the incarnation and generation it named.
   * `done`: the Computer applied it (`state`, for a read, the chat's pair as written); `refused`:
   * nothing was applied (`reason`); `unknown`: it was sent once and its answer was lost, cut, late
   * for another generation or not readable; never sent again; the next catalog base says the truth.
   */
  z.object({
    type: z.literal("written"),
    id: requestId,
    computer: pin,
    incarnation,
    generation,
    outcome: z.enum(["done", "refused", "unknown"]),
    reason: z.enum(WRITE_REASONS).optional(),
    state: z.object({ outcome: z.number().int().nonnegative(), seen: z.number().int().nonnegative() }).optional(),
  }),
]);
export type FromBroker = z.infer<typeof fromBrokerSchema>;

/** The ready line the broker prints once on its stdout. */
export const BROKER_READY_PREFIX = "cadrega-broker-ready ";
export const brokerReadySchema = z.object({ control: z.object({ token: secret }) });

/** One line read, or null: never a partial or an unknown message. */
export function parseLine<T>(schema: z.ZodType<T>, line: string): T | null {
  if (line.length > 8 * 1024 * 1024) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
