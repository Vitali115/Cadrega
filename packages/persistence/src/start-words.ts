// Decision 2 (docs/archive-compatibility.md, "What the start writes in words"): every log line,
// notice, error message and `cause` the start, replay and recovery path produces is a reason from
// this closed list and, where known, a physical address; nothing else. The decision at each place
// stays the installed build's (drop, repair, relocate, throw at the same point); only the words are
// fixed, and no stored value reaches them. A test over the start-path modules fails on any other
// `console` call or thrown message.
import { InvalidStorageRow, physicalLabel, reportedLabel } from "./decode";

export const REASONS = [
  // The projection's own checks (the installed words, which carried no stored value).
  "Event identity reused with different content",
  "Ingress identity reused with different content",
  "Event does not belong to an active run",
  "Event session generation mismatch",
  "Event turn identity mismatch",
  "Item does not belong to this turn",
  "Workspace diff conversation mismatch",
  "Outbox revision or conversation mismatch",
  "Invalid question checkpoint",
  "Context observation native session/turn mismatch",
  "Item exceeded the storage limit",
  "Unknown item or item exceeded the 8 MB storage limit",
  "Invalid turn start",
  "Turn already started",
  "Session conversation mismatch",
  "Native session identity cannot change within a binding",
  "Session end cursor may only advance when its turn settles",
  "Invalid session generation",
  "Session does not belong to the active turn",
  "Phase update after turn completion",
  "Native update after turn completion",
  "Turn already completed",
  "Checkpoint kind does not match the turn's provider",
  "Unsupported event type",
  "Activity metadata exceeded its budget",
  "Unknown turn",
  "Unknown part owner",
  "Part update after item completion",
  "Part revision mismatch",
  "Part identity changed",
  "Too many item parts",
  "Unknown activity",
  "Launch identity already made another chat",
  "Launch identity needs the archive's launch index",
  // Reads on demand and maintenance in the same modules.
  "Fork operation has not been persisted",
  "Fork source changed",
  "History access does not belong to the active session",
  "Part reads require an item ID",
  "History part not found",
  "History item not found",
  "History item not found in this chat. A record found in another chat is read with --chat and the \"chat\" of its row.",
  "Fork requires a finished turn with a native checkpoint",
  "This turn has no restorable file checkpoint. Older turns cannot be forked with historical files.",
  "This database was created by a newer Cadrega version",
  "The archive snapshot before the migration already exists",
  "The archive snapshot before the migration needs APFS",
  // Replay and recovery: the installed decision, fixed words.
  "Dropping an admitted event: its turn has ended",
  "Replaying an admitted item event without turn context: its row belongs to another turn",
  // A chat whose account cannot be used keeps its waiting messages (departure E).
  "Waiting messages stay with their chat: its account is unavailable",
  "Its account is unavailable (turned off, removed or signing in): choose another account for it",
  // The worker and its client.
  "Errore interno dell’archivio",
  "Impossibile descrivere il record",
  "Unknown database operation",
  "Journal fold failed",
  "Persistence worker did not answer within its request deadline",
  "Persistence worker termination failed",
  "Il worker dell’archivio si è fermato",
  "L'archivio non risponde. Le ultime scritture potrebbero non essere state salvate. Riavvia Cadrega per riaprirlo.",
  "Conflitto con lo stato salvato",
  // The core's start.
  "Storage unavailable during startup",
  "Cadrega non può aprire l'archivio",
  "Could not load recent turns during startup",
  "Could not load session binding during startup",
  "Could not load fork phase during startup",
  "Could not load execution summary during startup",
  "Could not load starter last turn during startup",
  "Recover running turns before moving Bot workspaces",
  "A Bot's workspace exists in both places",
  "A Bot's workspace could not be moved",
  "A Bot's workspace could not be moved ({code})",
  "Avvio non riuscito: errore interno",
  // Work the Engine's start can set off (the Engine and Orchestra log only these words).
  "A conversation could not continue",
  "Could not persist continuation failure",
  "Could not reconcile folder watch; retrying",
  "Could not return a steer to the queue",
  "Browser cleanup failed",
  "Session cleanup failed",
  "Orchestra could not stop a chat at its time limit",
  "Orchestra could not pass a question on",
  "Orchestra could not tell a chat its answers",
  "Orchestra: a detached chat could not start",
  "Orchestra could not copy a chat into a fork",
  "Orchestra could not finish a fork's chats",
  "Orchestra could not move a score on",
  "Orchestra could not read what its chats used",
  // Why a started chat's turn did not open, or a fork or score task did not go on (stored and
  // shown to the starter); parameters only from closed sets.
  "{provider} is not available",
  "It is working",
  "All {count} execution slots are busy",
  "Its permissions are changing",
  "Its fork is still being prepared",
  "It could not start ({code})",
  "The copy could not be made ({code})",
  "The fork could not be prepared ({code})",
  "the chat it is a copy of is gone",
  "The score task could not start ({code})",
  "A task it needs did not complete",
  // On-demand and worker words with their parameters.
  "Missing native checkpoint for {provider}",
  "Persistence worker exited ({count})",
  "Errore interno dell’archivio ({operation}, {code})",
  "No snapshot of the archive before the migration ({code})",
  // Wire 4: the launch index at open, when it cannot be made (the open goes on).
  "The launch index could not be made: this archive takes no new launch ({code})",

] as const;
export type Reason = (typeof REASONS)[number];
const known = new Set<string>(REASONS);

/** A physical address: a key the formatter names, or a row diagnosis already formatted by it. */
/** Where: a physical row by its key; the same, as a label a reply carries (formatted already, by
 * this formatter); or a row diagnosis (an InvalidStorageRow, whose problem is code text). */
export type Address = { table: string; key: unknown } | { table: string; label: string } | { row: { message: string } };
/** Parameters a reason may carry: each from a closed set, checked here; anything else is a fixed word. */
export type Params = { provider?: unknown; count?: unknown; code?: unknown; operation?: unknown };
const PROVIDERS = new Set(["codex", "claude", "grok", "meta", "antigravity", "opencode", "mistral", "demo"]);
function parameter(name: string, value: unknown): string {
  switch (name) {
    case "provider": return typeof value === "string" && PROVIDERS.has(value) ? value : "an unknown provider";
    case "count": return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "?";
    // A SQLite result code, an OS error code or an error class: a bounded code, never a message.
    case "code": return typeof value === "string" && /^[A-Z][A-Za-z0-9_]{1,40}$/.test(value) ? value : "UNKNOWN";
    // A storage operation's name (a worker method).
    case "operation": return typeof value === "string" && /^[a-z][A-Za-z]{1,40}$/.test(value) ? value : "unknown";
  }
  return "?";
}
/** The same parameters, checked: what a reply or an error carries. */
export function checked(params?: Params): Params | undefined {
  if (!params) return undefined;
  const out: Record<string, string | number> = {};
  for (const name of ["provider", "count", "code", "operation"] as const)
    if (params[name] !== undefined) out[name] = name === "count" ? Number(parameter(name, params[name])) || 0 : parameter(name, params[name]);
  return out;
}
/** The one place the start path turns a reason and an address into words. */
export function words(reason: Reason, address?: Address, params?: Params): string {
  const text = (known.has(reason) ? reason : "Errore interno dell’archivio").replace(/\{(provider|count|code|operation)\}/g, (_, name: string) => parameter(name, params?.[name as keyof Params]));
  if (!address) return text;
  if ("row" in address) return `${text}: ${address.row.message}`;
  return `${text} (tabella ${address.table}, riga "${labelOf(address)!}")`;
}
const TABLE = /^[a-z_]{1,40}$/;
/** An address's label: a key formatted, or a reply's label checked as this formatter's own. */
function labelOf(address: Address): string | undefined {
  if ("row" in address || !TABLE.test(address.table)) return undefined;
  return "label" in address ? reportedLabel(address.table, address.label) : physicalLabel(address.table, address.key);
}
/** The window's notice when a required read stops the start: the row diagnosis, and where the
 * archive and the log are (the app's own files, never stored content). */
export function openingNotice(row: { message: string }, archive: string, log?: string) {
  return `${words("Cadrega non può aprire l'archivio")}: ${row.message}. Archivio: ${archive}.${log ? ` Consulta il log: ${log}` : ""}`;
}
export const isReason = (text: unknown): text is Reason => typeof text === "string" && known.has(text);
/** The start path's only log call. */
export function startLog(reason: Reason, address?: Address, params?: Params) {
  console.warn(words(reason, address, params));
}
const fixed = new WeakSet<object>();
/** A stable code for machine consumers: the reason's words as a slug. */
export const reasonCode = (reason: Reason) => "cadrega." + reason.toLowerCase().replace(/\{[a-z]+\}/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
/** The start path's errors: a reason, an address, parameters from closed sets. */
export function startError(reason: Reason, address?: Address, params?: Params) {
  return closedError((message) => new Error(message), reason, address, params);
}
/** Closed words by construction: an error whose message `words` made from this reason, address and
 * parameters, marked as such, carrying them so they can be sent again without the text (a worker's
 * reply) and rebuilt there. `reasonCode` for machine consumers; `code` stays the OS or SQLite code
 * it carries, if any. Nothing is ever recognised back from a text. */
export function closedError<T extends Error>(build: (message: string) => T, reason: Reason, address?: Address, params?: Params): T & Made {
  // The words are made here and are the error's message, whatever the builder gave it.
  const text = words(reason, address, params);
  const error = build(text);
  Object.defineProperty(error, "message", { value: text, writable: false, enumerable: false, configurable: true });
  const kept = checked(params);
  const label = address ? labelOf(address) : undefined;
  const where = address && "table" in address && label !== undefined ? { table: address.table, label } : undefined;
  Object.assign(error, { reason, params: kept, ...(where ? { where } : {}), reasonCode: reasonCode(reason), ...(typeof kept?.code === "string" ? { code: kept.code } : {}) });
  fixed.add(error);
  return error as T & Made;
}
export type Made = { reason: Reason; params?: Params; where?: { table: string; label: string }; reasonCode: string };
/** A bounded code for a caught error: its OS or SQLite code, else its class; never its message. */
export function causeCode(error: unknown): string {
  try {
    const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
    if (typeof code === "string" && /^[A-Z][A-Za-z0-9_]{1,40}$/.test(code)) return code;
    const name = error instanceof Error ? error.name : undefined;
    return typeof name === "string" && /^[A-Z][A-Za-z0-9_]{1,40}$/.test(name) ? name : "UNKNOWN";
  } catch {
    return "UNKNOWN";
  }
}
/**
 * What a caught error becomes where the start stores or shows it: its own words only when the list
 * made them (`made`), or a row diagnosis (code text and a physical label by construction), or the
 * error it carries as its `cause` is one (a ForkFailure); else the given reason with the error's
 * bounded code. A message is never kept for what it looks like.
 */
export function caught(error: unknown, reason: Reason): string {
  if (isFixed(error) || error instanceof InvalidStorageRow) return (error as Error).message;
  const cause = typeof error === "object" && error !== null ? (error as { cause?: unknown }).cause : undefined;
  if (isFixed(cause) || cause instanceof InvalidStorageRow) return (cause as Error).message;
  return words(reason, undefined, { code: causeCode(error) });
}
/** The reason of an error the list made, to send it again without its text. */
export function reasonOf(error: unknown): { reason: Reason; params?: Params; where?: { table: string; label: string } } | undefined {
  if (!isFixed(error)) return undefined;
  const m = error as unknown as Made;
  return { reason: m.reason, ...(m.params ? { params: m.params } : {}), ...(m.where ? { where: m.where } : {}) };
}
/** An error made by startError: its words are already the closed list's. */
export const isFixed = (error: unknown) => typeof error === "object" && error !== null && fixed.has(error);
