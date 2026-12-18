import { z } from "zod";
import { providerInstanceSchema } from "./accounts";
import { BOT_COLORS, BOT_SHAPES } from "./bots";
import { shapeForeign } from "./delegation";
import { CHAT_ID, COMPUTER_ID } from "./projects";

/**
 * Delivery 4, A BOT MADE AND EDITED ON THE COMPUTER CHOSEN (t4-disegno.md part A, t4-decisioni.md
 * §5; the shell's contract t4-guscio-disegno.md §2, §3). «Nuovo Bot» on this Mac's window may make
 * the Bot on a paired Computer: the dialog runs as a page of this Mac's helper for THAT Computer
 * (`bot-create@<pin>/<visit>`), so the creation is the window's road (the door, helper-table.ts),
 * never the core-to-core one. The Bot's folder, sessions and history are born there; nothing of it
 * is written on the asking Mac's disk. The panel of a Bot that lives elsewhere (the remote tab kind
 * `Bot`) edits a NARROW part of its profile through the same door.
 *
 * Two rows of the door, each EXACTLY in its fields (this file's strict schemas), and the same list
 * applied again by the owning core when the remote credential asks (engine.ts `bot.create`,
 * `bot.update`): the door is this Mac's own limit, the core's check is that Computer's decision.
 *
 * - `bot.create {createId, profile, selection}`: no permission field crosses (there is none in a
 *   profile, and the request has no other field): the owning Computer's own rule for Bots applies
 *   (today: full access for every provider, the rule of a Bot made on that Computer's own window).
 *   The owning core records `(asker, createId) → the Bot's chat` WITH the creation, durably: the
 *   same request asked again answers the same Bot; a different payload under the same id is
 *   refused (`create-conflict`); an answer lost after a creation that succeeded never makes a
 *   second Bot. The asker is the paired Computer's pin (the host's `x-cadrega-peer`), or this
 *   Computer itself; never a field of the body.
 * - `bot.update {conversationId, expectedRevision, patch, selection?}`: from afar the patch may hold
 *   only `BOT_REMOTE_PROFILE_FIELDS` (name, shape, colour, instructions) and the selection (model and
 *   effort, of a provider and account that Computer has), each checked against the owning
 *   Computer's own catalog. What stays at the Bot's Computer (`BOT_HOME_ONLY`) is refused from afar
 *   (`home-only`) with the reason the panel says. The core keeps every field left out.
 *   `expectedRevision` is the `Conversation.botRevision` the panel read with the profile (absent =
 *   0): another writer in between makes it `stale`, with the revision and profile now in `current`.
 *
 * Unchanged, and said: the browser's refusal for a Bot's chat (browser-door.ts); delete, restore,
 * group members and the Bots' settings stay at the Bot's Computer (the door refuses them as before);
 * `bots_send` reaches only Bots of the agent's own Computer.
 */

/** The providers a Bot may run on, its selection's own: the diagnostic one only where its adapter exists (the core checks). */
export const BOT_PROVIDERS = ["codex", "claude", "grok", "meta", "antigravity", "opencode", "mistral", "demo"] as const;

/**
 * The profile fields a window of another Computer may set, at its creation and after: name, shape,
 * colour, instructions; since the owner's directions of 29 November also the label and the response
 * view («salvando dal MacBook devo ritrovare lo stesso profilo sul mini»), with the same validation
 * as at home, in the same save, the same revision and conflict rule.
 */
export const BOT_REMOTE_PROFILE_FIELDS = ["name", "label", "shape", "color", "description", "display", "photo"] as const;
export type BotRemoteProfileField = (typeof BOT_REMOTE_PROFILE_FIELDS)[number];

/**
 * What stays with the Bot's Computer, each with the line its panel says (Italian, the product's
 * words): offered there, never from afar, never as a dead control here.
 */
export const BOT_HOME_ONLY = {
  voice: "Configura la voce e le chiamate in entrata sul Computer del Bot o da un iPhone autorizzato su quel Computer.",
  folder: "La cartella del Bot è sul Computer dove vive: da qui si vede soltanto.",
  permissions: "I permessi del Bot si cambiano sul Computer dove vive.",
  delete: "Un Bot si elimina sul Computer dove vive.",
  restore: "Un Bot eliminato si ripristina sul Computer dove viveva.",
} as const;
export type BotHomeOnly = keyof typeof BOT_HOME_ONLY;

/**
 * The fields an OLDER owner (a core before 29 November) still keeps at home and refuses as
 * `home-only`: the page says in place that THAT Computer must be updated, by its name (shaped),
 * never as if the field were not the person's to change.
 */
export const BOT_REMOTE_SINCE_29_NOV = ["label", "display", "photo", "readsChats"] as const;
export function botOlderOwnerWords(field: (typeof BOT_REMOTE_SINCE_29_NOV)[number], computer: string): string {
  const what = { label: "l'etichetta del Bot", display: "la vista della risposta del Bot", photo: "la foto del Bot", readsChats: "quali chat legge il Bot" }[field];
  return `${shapeForeign(computer, 64)} non ha ancora questa funzione: aggiornalo per cambiare da qui ${what}.`;
}

/**
 * D3, «Legge le chat» from afar (the owner, 29 Nov: «Per «Legge le chat», che concede accesso ad
 * altre conversazioni, voglio un gesto esplicito che dica a quali chat e su quale Mac sto dando
 * accesso»). `readsChats` true means: this Bot may read, through History, EVERY chat of the Computer
 * it lives on, those made later too. From a window, `bot.update` turning it ON is taken only with
 * `consent`, which the page builds from an explicit confirmation (`botReadsChatsConsentWords`): the
 * OWNING Computer's own pin and the scope it was shown. The owning core checks the pin is its own
 * (as its host stamps it, browser-door.ts `SELF_HEADER`) and the scope one it knows; otherwise `home-only`, with
 * `current: "readsChats-consent"` and `BOT_READS_CHATS_REFUSED`. Turning it OFF needs no consent.
 * «Apri» shows that Computer's own Bot panel in a window of the other: the same door decides there.
 */
export const BOT_READS_CHATS_SCOPES = ["all-chats"] as const;
export const botReadsChatsConsentSchema = z.strictObject({
  /** The Computer the person was shown, the one the Bot lives on: its pin. */
  computerPin: z.string().regex(COMPUTER_ID),
  /** What was shown. A scope this side does not know is still a well-formed request: the owner refuses it. */
  scope: z.string().min(1).max(40),
});
export type BotReadsChatsConsent = z.infer<typeof botReadsChatsConsentSchema>;
export const BOT_READS_CHATS_REFUSED =
  "«Legge le chat» non si è acceso: la conferma non nomina questo Computer, o questo Computer non può ancora verificarla. Si può accendere dal Computer dove vive il Bot.";
/**
 * The confirmation's fixed words, the same on every surface (the remote Bot panel, «Apri»): the Bot,
 * «tutte le chat di <Computer>», that Computer, and that the Bot works there without asking
 * permissions; both names shaped.
 */
export function botReadsChatsConsentWords(bot: string, computer: string) {
  const b = shapeForeign(bot, 160) || "Bot";
  const c = shapeForeign(computer, 64) || "quel Computer";
  return {
    title: `Dare a «${b}» accesso a tutte le chat di ${c}?`,
    body: `«${b}» potrà leggere con la Cronologia di Cadrega tutte le chat di ${c}, anche quelle create dopo. Su ${c} questo Bot lavora senza chiedere permessi. Puoi togliere l'accesso quando vuoi.`,
    confirm: `Dai accesso a tutte le chat di ${c}`,
    cancel: "Annulla",
  };
}
/**
 * What the page says for a `home-only` refusal (its `current`: the field): this contract's line for
 * a field that stays at home, the older owner's line for a field this side may change, else the
 * owner's own words, shaped.
 */
export function botHomeOnlyLine(field: unknown, computer: string, ownerWords: string): string {
  if (typeof field === "string" && Object.hasOwn(BOT_HOME_ONLY, field)) return BOT_HOME_ONLY[field as BotHomeOnly];
  if (field === "readsChats-consent") return BOT_READS_CHATS_REFUSED;
  if (field === "label" || field === "display" || field === "photo" || field === "readsChats") return botOlderOwnerWords(field, computer);
  return shapeForeign(ownerWords, 300);
}

/** A Bot's model as the dialog and the panel choose it on its Computer: that Computer's provider, account, model and effort. */
export const botSelectionSchema = z.strictObject({
  provider: z.enum(BOT_PROVIDERS),
  providerInstanceId: providerInstanceSchema.optional(),
  model: z.string().max(160),
  effort: z.string().max(32),
  fast: z.boolean().optional(),
});
export type BotSelection = z.infer<typeof botSelectionSchema>;

const name = z.string().trim().min(1).max(160);
const description = z.string().trim().max(12_000);
const label = z.string().trim().max(160);
const display = z.enum(["final", "messages", "full"]);
/**
 * A Bot's photo from afar (the owner's directions, 29 Nov, D2): an attachment id of the OWNING
 * Computer's store, as a window's page leaves it there by the road a remote composer already
 * attaches files by (the helper's `attachments.upload`), or "" for the character. The upload checks no
 * type; the owning core checks the bytes where the photo is bound: a PNG by its header, exactly
 * `BOT_PHOTO_EDGE` square, at most `BOT_PHOTO_MAX_BYTES`, in its own store; else `photo`.
 */
export const BOT_PHOTO_EDGE = 256;
export const BOT_PHOTO_MAX_BYTES = 1024 * 1024;
export const BOT_PHOTO_WORDS = "La foto del Bot deve essere un'immagine PNG di 256 × 256 pixel, al massimo 1 MB, caricata su questo Computer.";
const photo = z.string().trim().max(64);
/** A profile as a window of another Computer makes it: a name, a face, its instructions, its label and view; the rest is that Computer's default. */
export const botRemoteProfileSchema = z.strictObject({
  name,
  shape: z.enum(BOT_SHAPES),
  color: z.enum(BOT_COLORS),
  description: description.optional(),
  label: label.optional(),
  display: display.optional(),
  photo: photo.optional(),
});
/** A change from afar: only the fields it names, of `BOT_REMOTE_PROFILE_FIELDS`. */
export const botRemotePatchSchema = z.strictObject({
  name: name.optional(),
  label: label.optional(),
  shape: z.enum(BOT_SHAPES).optional(),
  color: z.enum(BOT_COLORS).optional(),
  description: description.optional(),
  display: display.optional(),
  photo: photo.optional(),
  /** D3: off freely; on only with the command's `consent`, checked by the owning core. */
  readsChats: z.boolean().optional(),
});

/** A profile's revision, as `Conversation.botRevision` counts it. */
export const botRevisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** The door's row for a Bot made on that Computer: exactly these fields. */
export const botCreateRequestSchema = z.strictObject({
  method: z.literal("bot.create"),
  createId: z.string().uuid(),
  profile: botRemoteProfileSchema,
  selection: botSelectionSchema,
});
/** The door's row for a Bot of that Computer changed from here: exactly these fields, and something to change. */
export const botUpdateRequestSchema = z
  .strictObject({
    method: z.literal("bot.update"),
    conversationId: z.string().regex(CHAT_ID),
    expectedRevision: botRevisionSchema,
    patch: botRemotePatchSchema,
    selection: botSelectionSchema.optional(),
    /** D3: the confirmation the page showed, with `patch.readsChats: true` only. */
    consent: botReadsChatsConsentSchema.optional(),
  })
  .refine((c) => Object.keys(c.patch).length > 0 || c.selection !== undefined, "A change names at least one field or a model")
  // D3, bound in the door: «Legge le chat» on only with the confirmation's consent.
  .refine((c) => c.patch.readsChats !== true || c.consent !== undefined, "«Legge le chat» on needs its consent");
export const BOT_DOOR_SCHEMAS = { "bot.create": botCreateRequestSchema, "bot.update": botUpdateRequestSchema } as const;

/**
 * Why the owning core refuses a Bot's creation or change, said in its own words beside the code:
 * - `stale`: the profile changed since the panel read it (`current`: `{botRevision, profile,
 *   selection}` now); read again, then save;
 * - `home-only`: a field that stays at the Bot's Computer (`current`: the field's name, a key of
 *   `BOT_HOME_ONLY`);
 * - `model`: a provider, account, model or effort that Computer does not offer (`current`: what it
 *   offers for that provider, `{provider, models: [{id, efforts}]}` cut to its bound);
 * - `create-conflict`: this `createId` already made a Bot from another request;
 * - `not-bot`: no live Bot of that Computer by that id (a chat, a group, a deleted Bot);
 * - `photo`: the photo named is no 256 × 256 PNG of at most 1 MiB in that Computer's store
 *   (`BOT_PHOTO_WORDS`);
 * - `unavailable`: that Computer cannot make Bots now (no Bots' folder, its archive cannot bind a
 *   creation): said why.
 * The answer's shape is the subject refusals' (`{error, conflict: {code, current?}}`, HTTP 409), so
 * the pages' client keeps `code` and `current` on the error it throws, as it does already.
 */
export const BOT_REFUSALS = ["stale", "home-only", "model", "create-conflict", "not-bot", "unavailable", "photo"] as const;
export type BotRefusalCode = (typeof BOT_REFUSALS)[number];
export const BOT_REFUSAL_STATUS = 409;
export const botRefusalSchema = z.object({
  error: z.string(),
  conflict: z.object({ code: z.enum(BOT_REFUSALS), current: z.unknown().optional() }),
});
export type BotRefusalBody = z.infer<typeof botRefusalSchema>;

/** A refusal thrown by the core for a Bot: the server answers it as `botRefusalSchema` says. */
export class BotRefusal extends Error {
  constructor(
    readonly code: BotRefusalCode,
    message: string,
    readonly current?: unknown,
  ) {
    super(message);
    this.name = "BotRefusal";
  }
  body(): BotRefusalBody {
    return { error: this.message, conflict: { code: this.code, ...(this.current !== undefined ? { current: this.current } : {}) } };
  }
}

/**
 * What the owning core keeps of a creation, on the Bot's own record and in the same write
 * (`Conversation.botCreate`): who asked (a pin, or `here`), its id, and the request it answered as
 * canonical text, so a replay is compared with what was STORED. Never changed after.
 */
export interface BotCreateRecord {
  by: string;
  id: string;
  subject: string;
}
/** The creation's subject: the fields that decide whether a replay is the same request. */
export function botCreateSubject(profile: { name: string; shape: string; color: string; description?: string }, selection: BotSelection): string {
  return JSON.stringify([
    profile.name.trim(),
    profile.shape,
    profile.color,
    (profile.description ?? "").trim(),
    selection.provider,
    selection.providerInstanceId ?? null,
    selection.model,
    selection.effort,
    selection.fast ?? false,
  ]);
}
