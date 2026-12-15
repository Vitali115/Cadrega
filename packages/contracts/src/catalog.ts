/**
 * A Computer's catalog: its chats as another Mac's sidebar draws them, and nothing more
 * (`.test-data/connect/guscio-centrale.md`, §5, §19.6, §20). The core of a Computer sends it on its
 * directory stream (`GET /events?conversationId=&catalog=1`); the broker of the Mac that reads it
 * validates every row again with the same schema and gives the rows to its shell.
 *
 * A row is a chat's record cut to an ALLOW-LIST: exactly the fields the native sidebar reads
 * (`crates/sidebar/src`), each bounded, and nested objects cut to the fields the sidebar uses. What
 * the sidebar does not read never leaves the Computer: no model, no permissions, no inbox, no
 * contacts, no prompt a started chat waits with, no question an Orchestra ask carries. Every row
 * decodes as the Rust `Conversation` (`crates/core-client/src/types.rs`), whose required fields are
 * `id`, `title`, `cwd`, `provider`, `state` and `updatedAt`.
 *
 * Five facts are not the chat's own record and are added by the core, which holds them:
 * - `waiting`: the chat waits for the person (an approval of its own, the approval state, or, on a
 *   tree's first chat, an Orchestra ask), as `crates/sidebar/src/status.rs` groups it;
 * - `silent`: the chat's open turn has said nothing for a while (`Conversation.silent`): what draws
 *   it at work rests, its times go on counting;
 * - `archived`, `pinned` and `hidden`: the chat is archived or pinned, or its project hidden, in its
 *   Computer's own sidebar arrangement (which never crosses whole). A chat's state is kept by the
 *   Computer that owns it (guscio-centrale.md §23.1): the reading Mac shows it as it is there, and
 *   applies its own filter.
 *
 * `catalogRow` is the one function that makes a row; the schema is the one rule a row is read by,
 * on both sides. A reader never trusts that the writer cut: it parses with `catalogRowSchema`, which
 * strips every field it does not list and refuses a row whose field is out of its bound.
 */
import { z } from "zod";
import type { Approval, Conversation } from "./index";
import type { BotPulse } from "./bot-messages";
import { CHAT_ID } from "./projects";
import { BOT_COLORS, BOT_DISPLAYS, BOT_SHAPES, botColor, botShape } from "./bots";
import { readStateOf } from "./continuity";
import { catalogJobOriginSchema } from "./delegation";

/** The most rows a catalog holds, the most recent first; `total` says how many chats there are. */
export const CATALOG_MAX_ROWS = 2000;
/**
 * The most bytes the rows a client holds take, as JSON, the live state not counted
 * (`catalogRowBound`): the flag `silent`, at most `CATALOG_SILENT_BYTES` more a row on the wire,
 * never saved; a chat's own open approvals (`asked`), at most `catalogAskedBytes` more.
 */
export const CATALOG_MAX_BYTES = 512 * 1024;
export const CATALOG_EMPTY_BYTES = 2; // The array's brackets.
const utf8 = new TextEncoder();

/** A JSON row and its separator. Counting one for every row also reserves the final comma. */
export const catalogRowBytes = (json: string) => utf8.encode(json).byteLength + 1;

/**
 * What the live flag adds to a row's JSON (`,"silent":true`: never the row's first key). Whether
 * a chat says something must never change which chats a reader holds (Sol's reading, 27 Nov: at
 * the byte limit the flag of a more recent chat evicted the last row, and the broker closed that
 * chat's stream), so the bounds never count it.
 */
export const CATALOG_SILENT_BYTES = utf8.encode(',"silent":true').byteLength;

/**
 * What a row's own open approvals add to its JSON (`,"asked":{…}`: never the row's first key). Live
 * state like the flag: an approval opened on a recent chat must not evict the last row a reader
 * holds, so the bounds never count it either.
 */
export const catalogAskedBytes = (asked: CatalogRow["asked"]) => (asked ? utf8.encode(`,"asked":${JSON.stringify(asked)}`).byteLength : 0);

/** A row's bytes as the bounds count them: its JSON (`json`) and separator, without its live state (the flag, `asked`). */
export const catalogRowBound = (row: { silent?: true; asked?: CatalogRow["asked"] }, json: string) =>
  catalogRowBytes(json) - (row.silent ? CATALOG_SILENT_BYTES : 0) - catalogAskedBytes(row.asked);

export function catalogRowsBytes(rows: Iterable<CatalogRow>) {
  let bytes = CATALOG_EMPTY_BYTES;
  for (const row of rows) bytes += catalogRowBound(row, JSON.stringify(row));
  return bytes;
}

/** A row without its live state (`silent`): what is saved, and what a saved copy is compared with. */
export function withoutLive(row: CatalogRow): CatalogRow {
  if (row.silent === undefined) return row;
  const { silent: _live, ...kept } = row;
  return kept;
}

const TITLE = 200;
const CWD = 1024;
const NAME = 64;
const PREVIEW = 200;
/** The most asks a tree's first chat lists, members a group lists. */
const ASKS = 32;
const MEMBERS = 32;

const chatId = z.string().regex(CHAT_ID);
const time = z.number().finite().nonnegative();
/** In Unicode mode a paired surrogate is a scalar, so only lone units match. */
const wellFormed = (value: string) => value.replace(/\p{Surrogate}/gu, "\uFFFD");
const text = (max: number) => z.string().max(max).transform(wellFormed);
const word = text(32);

/** A chat as the sidebar reads it; every field listed, every other stripped. */
export const catalogRowSchema = z.object({
  id: chatId,
  title: text(TITLE),
  /** Opaque: the folder the chat works in on its Computer, a name to group by, never a path here. */
  cwd: text(CWD),
  provider: word,
  state: word,
  updatedAt: time,
  createdAt: time.optional(),
  readAt: time.optional(),
  turnEndedAt: time.optional(),
  /**
   * When the chat's last turn began (`Conversation.turnStartedAt`, derived by its core, never
   * stored): what In corso counts from. Absent on a row of a Computer before it.
   */
  turnStartedAt: time.optional(),
  /** Wire 4, «letta» (continuity.ts `ReadState`): unread is `outcome > seen`, as the core committed them. */
  outcome: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  seen: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  /** The turn whose residual work a Stop may name, while it is provably that turn's alone. */
  backgroundTurnId: z.string().min(1).max(128).transform(wellFormed).optional(),
  /** The run a turn of the chat's own is in: the pattern of its row's moving dots. */
  runId: z.string().min(1).max(128).transform(wellFormed).optional(),
  /**
   * The performance session (26 Nov): the open turn has said nothing for a while
   * (`Conversation.silent`), present only while it holds: its dots, glyph and shimmer rest, its
   * elapsed time goes on. Absent on a row of a Computer before it: drawn at work, as before.
   */
  silent: z.literal(true).optional(),
  runningProvider: word.optional(),
  projectless: z.literal(true).optional(),
  /** The family a fork belongs to: its first chat, the one that is no fork. */
  forkRoot: chatId.optional(),
  /**
   * A Bot: its name (a group's author line) and its label (its row's second line); delivery 4, its
   * face as a window elsewhere draws it, its shape and colour (bots.ts, the names normalised; a custom
   * photo is not shown from afar). A value this reader does not know costs that field, never the row:
   * the face falls back to the default one, as when absent (a Computer before delivery 4).
   * bot-remoto (rule 5): its response view, which decides how a window elsewhere draws its chat as
   * this Mac draws its own (`full`: the native timeline; any other, or absent, as from a Computer of
   * before: the Bot's chat page).
   */
  bot: z
    .object({
      name: text(NAME),
      label: text(NAME),
      shape: z.enum(BOT_SHAPES).optional().catch(undefined),
      color: z.enum(BOT_COLORS).optional().catch(undefined),
      display: z.enum(BOT_DISPLAYS).optional().catch(undefined),
    })
    .optional(),
  /** A group chat between Bots: the Rust record needs all three, the sidebar reads that it is one. */
  group: z.object({ members: z.array(chatId).max(MEMBERS), createdBy: text(128), budget: z.number().finite() }).optional(),
  /** A Bot's last words, cut to its row's second line, and when: newer than `readAt` is unread. */
  preview: z.object({ text: text(PREVIEW), at: time, author: text(128).optional() }).optional(),
  /**
   * A chat another chat's agent started: where it hangs in its tree and where it stands. Whether it
   * waits for a place, is in a turn or waits for its own chats is said by presence alone (`true`):
   * what those carry (the words it starts with, its run) stays on its Computer.
   */
  orchestra: z
    .object({
      parent: chatId,
      /** Empty on a link written before trees had a first chat. */
      root: z.union([chatId, z.literal("")]),
      depth: z.number().int().min(0).max(1000),
      shown: z.literal(true).optional(),
      pending: z.literal(true).optional(),
      live: z.literal(true).optional(),
      held: z.literal(true).optional(),
      report: z
        .object({
          status: z.enum(["completed", "failed", "interrupted"]),
          reason: word.optional(),
          at: time.optional(),
          unstarted: z.literal(true).optional(),
          read: z.literal(true).optional(),
          failure: z.object({ class: word }).optional(),
        })
        .optional(),
    })
    .optional(),
  /**
   * Delivery 4: the chat is a JOB another Computer entrusted to this one (delegation.ts): who asked,
   * with the names as they were. The shell opens it beside its asker only when the asking chat's
   * delegation says the same relation. Absent on a row of a Computer before it.
   */
  jobOrigin: catalogJobOriginSchema.optional(),
  /** Display only. The asking window lists this job inside Orchestra. */
  jobInOrchestra: z.literal(true).optional(),
  /** On a tree's first chat: which of its chats ask the person, of what kind, since when; never what. */
  orchestraAsks: z.array(z.object({ chat: chatId, at: time, kind: z.enum(["question", "permission"]) })).max(ASKS).optional(),
  /** On a tree's first chat: the tree is full, or its budget used (presence alone). */
  orchestraFull: z.literal(true).optional(),
  orchestraOver: z.literal(true).optional(),
  waiting: z.boolean(),
  /**
   * Its own open approvals, said by the oldest (`askedChats`): since when it waits for the person
   * and whether for leave rather than an answer; never what. Absent without one, and on a row of a
   * Computer before it.
   */
  asked: z.object({ since: time.optional(), permission: z.literal(true).optional() }).optional(),
  archived: z.literal(true).optional(),
  pinned: z.literal(true).optional(),
  /** Its project is hidden in its Computer's sidebar. */
  hidden: z.literal(true).optional(),
  /**
   * The source project of a managed worktree, or the whole folder when `cwd` was cut, absolute,
   * to match the row with its project (`CatalogProject.cwd`), or null when there is none to give.
   * A cut `cwd` is never a target, whatever it equals.
   */
  projectCwd: z.string().min(1).max(4096).nullable().optional(),
});
export type CatalogRow = z.infer<typeof catalogRowSchema>;

/**
 * Delivery 2, a Computer's PROJECTS beside its rows (the shell's contract, «Identità e catalogo»):
 * its folders in the OWNER's effective order, as its own sidebar lists them (pinned first in their
 * order, never-placed ones by their first chat, then `projectOrder`: crates/sidebar/src/view.rs),
 * computed by that Computer's core, hidden and known-empty projects included and said as such.
 * `cwd` is whole and absolute, the only target a new chat from afar may start in. `origin` and
 * `upstream` are normalised GitHub repository keys (projects.ts `githubRepository`), never a URL;
 * `branch` the checkout's current branch. Every field read again by the reader.
 */
export const PROJECT_CWD = 4096;
/** The most projects the block lists, pinned and visible first; `total` says how many there are. */
export const PROJECTS_MAX_ITEMS = 2000;
/** The most bytes the block's items take, as JSON. */
export const PROJECTS_MAX_BYTES = 256 * 1024;
const projectCwd = z.string().min(1).max(PROJECT_CWD).refine((p) => p.startsWith("/"), "An absolute folder");
const repositoryKey = z.string().max(256).regex(/^github\.com\/[^/\s]+\/[^/\s]+$/).nullable();
export const catalogProjectSchema = z.object({
  cwd: projectCwd,
  pinned: z.boolean(),
  hidden: z.boolean(),
  /** Its chats on that Computer, before the catalog's cut; 0 for a known empty project. */
  chats: z.number().int().nonnegative(),
  origin: repositoryKey,
  upstream: repositoryKey,
  branch: z.string().max(256).nullable(),
});
export type CatalogProject = z.infer<typeof catalogProjectSchema>;
/** An invalid item costs that item, as a row does; the block's other fields are read whole. */
export const catalogProjectsSchema = z.object({
  items: z.array(z.unknown()).max(PROJECTS_MAX_ITEMS),
  total: z.number().int().nonnegative(),
  /** Where a new chat from afar starts when no folder is named, only if the folder rule admits it from afar. */
  defaultCwd: projectCwd.nullable(),
  /** This core serves `folders.roots`, `folders.list`, `folders.create` (folders.ts). */
  folders: z.literal(1).optional(),
});
export interface CatalogProjects {
  items: CatalogProject[];
  total: number;
  defaultCwd: string | null;
  folders?: 1;
}
/**
 * How many of its chats work and how many wait for the person, counted before the catalog's cut:
 * not archived, a chat Orchestra started gathered under its starter and not counted again, a chat
 * that waits counted as waiting only.
 */
export const catalogActivitySchema = z.object({
  working: z.number().int().nonnegative(),
  waiting: z.number().int().nonnegative(),
});
export type CatalogActivity = z.infer<typeof catalogActivitySchema>;
/**
 * Delivery 4, a Computer's Bots at rest are rows like the others: how many live Bots and groups it
 * has (rows with `bot`, deleted ones not counted). The core keeps them in the catalog's cut first
 * (all of them within the catalog's own bounds, then the other chats by recency), so a reader holds
 * every Bot when it holds `total` Bot rows; with fewer, its list is cut and a Bot missing from it is
 * NOT withdrawn (only a removal while the reader holds them all is). On a baseline, absent is a
 * Computer before delivery 4 (whether its Bots are all there is unknown); on a delta, present
 * replaces it and absent keeps it.
 */
export const catalogBotsSchema = z.object({ total: z.number().int().nonnegative() });
export type CatalogBots = z.infer<typeof catalogBotsSchema>;
/** The block as a reader keeps it: its valid items only, the rest as sent. */
export function readCatalogProjects(value: unknown): CatalogProjects | undefined {
  const block = catalogProjectsSchema.safeParse(value);
  if (!block.success) return undefined;
  const items: CatalogProject[] = [];
  for (const item of block.data.items) {
    const read = catalogProjectSchema.safeParse(item);
    if (read.success) items.push(read.data);
  }
  return { ...block.data, items };
}

/** What a working Bot is doing, for its avatar: the pulse cut to its fields. */
export const catalogPulseSchema = z.object({
  doing: z.enum(["idle", "reasoning", "writing", "tool", "agents", "approval"]),
  tool: word.optional(),
  event: z
    .object({
      type: z.enum(["started", "received", "sent", "ended"]),
      at: time,
      status: z.enum(["completed", "failed", "interrupted"]).optional(),
    })
    .optional(),
  at: time,
});
export type CatalogPulse = z.infer<typeof catalogPulseSchema>;

/** The facts the core adds to a chat's record: where it waits, and its place in its arrangement. */
export interface CatalogFacts {
  waiting: boolean;
  /** The open turn is silent (`Conversation.silent`, the engine's alone): only with a run on the record. */
  silent?: boolean;
  /** When its last turn began (`Conversation.turnStartedAt`, the engine's alone). */
  turnStartedAt?: number;
  /** Its own open approvals, said by the oldest (`askedChats`). */
  asked?: Asked;
  archived: boolean;
  pinned: boolean;
  hidden: boolean;
}

/**
 * What a chat's own open approvals tell its sidebar row (crates/sidebar `Asked`): since when the
 * oldest waits for the person (its `createdAt`; absent from a core before it) and whether it asks
 * leave (a permission) rather than an answer (a question).
 */
export interface Asked {
  since?: number;
  permission: boolean;
}

/**
 * Each chat's open approvals, said by the oldest: the first listed, as a core lists them in the
 * order it opened them (a question recovered at its start first).
 */
export function askedChats(approvals: Iterable<Approval>): Map<string, Asked> {
  const out = new Map<string, Asked>();
  for (const a of approvals)
    if (!out.has(a.conversationId))
      out.set(a.conversationId, {
        ...(typeof a.createdAt === "number" && Number.isFinite(a.createdAt) ? { since: a.createdAt } : {}),
        permission: !a.questions?.length,
      });
  return out;
}

/** The chats with an approval of their own open (`Approval.conversationId`). */
export function approvalChats(approvals: Iterable<Approval>): Set<string> {
  const out = new Set<string>();
  for (const a of approvals) out.add(a.conversationId);
  return out;
}

/** The chat waits for the person, as the sidebar's Richiede input groups it (`status.rs`). */
export function isWaiting(c: Conversation, approvals: { has(id: string): boolean }): boolean {
  return c.state === "approval" || approvals.has(c.id) || (c.orchestraAsks?.length ?? 0) > 0;
}

/** A text cut to `max` UTF-16 units, never inside a surrogate pair. */
function cut(text: string, max: number) {
  if (text.length <= max) return text;
  const splitsPair = /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(max - 1, max + 1));
  const end = splitsPair ? max - 1 : max;
  return text.slice(0, end);
}

const present = (value: unknown) => value !== undefined && value !== null;
const REPORTS = new Set(["completed", "failed", "interrupted"]);
const ASK_KINDS = new Set(["question", "permission"]);

/**
 * A chat's row, or null when it is no row of anyone's sidebar: a Bot deleted softly (shown nowhere),
 * or a record the schema cannot read (an id of another form, a time that is no number).
 */
export function catalogRow(c: Conversation, facts: CatalogFacts): CatalogRow | null {
  if (c.botDeletedAt) return null;
  const link = c.orchestra;
  const report = link?.report;
  // An ask of a kind this rule does not know costs that ask, never the chat's row.
  const asks = (c.orchestraAsks ?? [])
    .filter((a) => ASK_KINDS.has(a.kind) && typeof a.chat === "string" && CHAT_ID.test(a.chat))
    .slice(0, ASKS)
    .map((a) => ({ chat: a.chat, at: a.at, kind: a.kind }));
  // An origin that does not read costs that origin, never the chat's row (and no window opens it as a job).
  const origin = c.jobOrigin
    ? catalogJobOriginSchema.safeParse({
        askingPin: c.jobOrigin.askingPin,
        askingChatId: c.jobOrigin.askingChatId,
        delegationId: c.jobOrigin.delegationId,
        askingName: cut(c.jobOrigin.askingName ?? "", 64),
        askingTitle: cut(c.jobOrigin.askingTitle ?? "", TITLE),
      }).data
    : undefined;
  const project = c.projectCwd ?? c.cwd ?? "";
  const candidate = {
    id: c.id,
    title: cut(c.title ?? "", TITLE),
    cwd: cut(c.cwd ?? "", CWD),
    // Match the source project even if the checkout path fits in the row.
    ...(c.projectCwd || project.length > CWD ? { projectCwd: project.length <= PROJECT_CWD && project.startsWith("/") ? project : null } : {}),
    provider: c.provider,
    state: c.state,
    updatedAt: c.updatedAt,
    ...(c.createdAt !== undefined ? { createdAt: c.createdAt } : {}),
    ...(c.readAt !== undefined ? { readAt: c.readAt } : {}),
    ...(c.turnEndedAt !== undefined ? { turnEndedAt: c.turnEndedAt } : {}),
    ...(facts.turnStartedAt !== undefined ? { turnStartedAt: facts.turnStartedAt } : {}),
    ...readStateOf(c),
    ...(c.backgroundTurnId ? { backgroundTurnId: c.backgroundTurnId } : {}),
    ...(c.runId ? { runId: c.runId } : {}),
    // Silent says something of a run: a record without one is never said silent.
    ...(facts.silent && c.runId ? { silent: true as const } : {}),
    ...(c.runningProvider ? { runningProvider: c.runningProvider } : {}),
    ...(c.projectless ? { projectless: true as const } : {}),
    ...(c.forkRoot ? { forkRoot: c.forkRoot } : {}),
    ...(c.bot
      ? {
          bot: {
            name: cut(c.bot.name ?? "", NAME),
            label: cut(c.bot.label ?? "", NAME),
            shape: botShape(c.bot.shape),
            color: botColor(c.bot.color),
            ...((BOT_DISPLAYS as readonly unknown[]).includes(c.bot.display) ? { display: c.bot.display } : {}),
          },
        }
      : {}),
    ...(c.group ? { group: { members: c.group.members.slice(0, MEMBERS), createdBy: c.group.createdBy, budget: c.group.budget } } : {}),
    ...(c.preview
      ? { preview: { text: cut(c.preview.text ?? "", PREVIEW), at: c.preview.at, ...(c.preview.author ? { author: c.preview.author } : {}) } }
      : {}),
    ...(link
      ? {
          orchestra: {
            parent: link.parent,
            root: link.root,
            depth: link.depth,
            ...(link.shown ? { shown: true as const } : {}),
            ...(present(link.pending) ? { pending: true as const } : {}),
            ...(present(link.live) ? { live: true as const } : {}),
            ...(present(link.held) ? { held: true as const } : {}),
            ...(report && REPORTS.has(report.status)
              ? {
                  report: {
                    status: report.status,
                    ...(report.reason ? { reason: report.reason } : {}),
                    ...(report.at !== undefined ? { at: report.at } : {}),
                    ...(report.unstarted ? { unstarted: true as const } : {}),
                    ...(report.read ? { read: true as const } : {}),
                    ...(report.failure ? { failure: { class: report.failure.class } } : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(origin ? { jobOrigin: origin } : {}),
    ...(origin && (c.job?.plan || c.job?.queued?.[0]?.planSeed) ? { jobInOrchestra: true as const } : {}),
    ...(asks.length ? { orchestraAsks: asks } : {}),
    ...(present(c.orchestraFull) ? { orchestraFull: true as const } : {}),
    ...(present(c.orchestraOver) ? { orchestraOver: true as const } : {}),
    waiting: facts.waiting,
    ...(facts.asked
      ? { asked: { ...(facts.asked.since !== undefined ? { since: facts.asked.since } : {}), ...(facts.asked.permission ? { permission: true as const } : {}) } }
      : {}),
    ...(facts.archived ? { archived: true as const } : {}),
    ...(facts.pinned ? { pinned: true as const } : {}),
    ...(facts.hidden ? { hidden: true as const } : {}),
  };
  const parsed = catalogRowSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/** A pulse cut to its fields, or null when it does not read. */
export function catalogPulse(pulse: BotPulse | null): CatalogPulse | null {
  if (!pulse) return null;
  const parsed = catalogPulseSchema.safeParse(pulse);
  return parsed.success ? parsed.data : null;
}

/** Most recent `updatedAt` first, ties by id: the order a catalog is cut in. */
export function catalogOrder(a: { id: string; updatedAt: number }, b: { id: string; updatedAt: number }) {
  return b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Row fields are checked separately. Even an unreadable row can make a frame ambiguous by id. */
function distinctCatalogIds(rows: readonly unknown[], remove: readonly string[] = []): boolean {
  const seen = new Set(remove);
  if (seen.size !== remove.length) return false;
  for (const row of rows) {
    const id = (row as { id?: unknown } | null)?.id;
    if (typeof id !== "string") continue;
    if (seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export const catalogBaselineIds = ({ rows }: { rows: readonly unknown[] }) => distinctCatalogIds(rows);
export const catalogDeltaIds = ({ upsert, remove }: { upsert: readonly unknown[]; remove?: readonly string[] }) =>
  distinctCatalogIds(upsert, remove);

/**
 * What a client attached with `catalog=1` receives, and nothing else, ever: the baseline at attach,
 * then the rows that changed (built from the records as they are when sent), a Bot's pulse, and a
 * reset. An invalid row costs that row. Repeated or overlapping ids invalidate the whole frame.
 */
export const catalogFrameSchema = z.discriminatedUnion("type", [
  // Delivery 2: `projects` and `activity` beside the rows. On a baseline, present is the block and
  // absent is none (it clears); on a delta, present replaces it (a reorder alone makes a delta) and
  // absent keeps it. A Computer before delivery 2 sends neither: read as today.
  z.object({
    type: z.literal("catalog"),
    rows: z.array(z.unknown()).max(CATALOG_MAX_ROWS),
    pulses: z.record(z.string(), z.unknown()),
    total: z.number().int().nonnegative(),
    projects: z.unknown().optional(),
    activity: catalogActivitySchema.optional(),
    bots: catalogBotsSchema.optional(),
  }).refine(catalogBaselineIds, "Duplicate catalog id"),
  z.object({
    type: z.literal("catalog.rows"),
    upsert: z.array(z.unknown()).max(CATALOG_MAX_ROWS),
    remove: z.array(chatId).max(CATALOG_MAX_ROWS),
    total: z.number().int().nonnegative(),
    projects: z.unknown().optional(),
    activity: catalogActivitySchema.optional(),
    bots: catalogBotsSchema.optional(),
  }).refine(catalogDeltaIds, "Duplicate or overlapping catalog delta id"),
  z.object({ type: z.literal("catalog.pulse"), conversationId: chatId, pulse: z.unknown() }),
  z.object({ type: z.literal("reset") }),
]);
export type CatalogFrame =
  | { type: "catalog"; rows: CatalogRow[]; pulses: Record<string, CatalogPulse>; total: number; projects?: CatalogProjects; activity?: CatalogActivity; bots?: CatalogBots }
  | { type: "catalog.rows"; upsert: CatalogRow[]; remove: string[]; total: number; projects?: CatalogProjects; activity?: CatalogActivity; bots?: CatalogBots }
  | { type: "catalog.pulse"; conversationId: string; pulse: CatalogPulse | null }
  | { type: "reset" };
