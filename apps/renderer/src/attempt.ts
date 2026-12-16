import { subscribeLocale, t } from "./i18n";
import { sameInstance, type Attachment, type ChatReference, type Conversation, type ModelSelection, type PermissionPreferences, type QueuedMessage } from "@cadrega/contracts";

/**
 * A Return in a page that serves another Computer (stage 3 of the continuity, the conductor's
 * reference «p5-continuita-disegno-2»): what the person sent, sealed in this Mac's draft store
 * BEFORE any request of it leaves (surfaces/memory.ts `keptDrafts.seal`), so that a second Return,
 * after a lost answer, a closed page or a restart, does the same steps with the same identifiers and
 * finds ONE chat and ONE message on that Computer. The draft that carries it is read-only until a
 * certain outcome lets it go, or the person chooses «Nuovo tentativo».
 */

/**
 * How the Return meant its message to go, kept with it: a recovery never turns one into another.
 * `queue`: into that chat's queue, the chat being at work (the person sends it from the queue);
 * `next_turn`: a new turn (the launcher's first message always); `steer`: into the turn at work.
 */
export type AttemptMode = "queue" | "next_turn" | "steer";

/** Bind a follow-up to the turn on screen. Interrupting a provider is always a separate choice. */
export function followUp(
  chat: Pick<Conversation, "runId" | "state" | "canSteer" | "provider" | "runningProvider" | "runningProviderInstanceId"> | undefined,
  selection: ModelSelection,
  skipQuestion: boolean,
  modes?: QueuedMessage["modes"],
): Pick<Attempt, "mode" | "expectedRunId"> {
  if (!chat?.runId) return { mode: "next_turn" };
  if (modes?.length) return { mode: "queue" };
  if (skipQuestion || (chat.canSteer && chat.state !== "cancelling" && sameInstance(selection, {
    provider: chat.runningProvider ?? chat.provider,
    providerInstanceId: chat.runningProviderInstanceId,
  }))) return { mode: "steer", expectedRunId: chat.runId };
  return { mode: "queue" };
}

export interface Attempt {
  modes?: QueuedMessage["modes"];
  /** The message's identifier in that Computer's queue (its Outbox), made by this page. */
  id: string;
  /** The launcher only: the creation's identifier (another UUID), so a second create finds the same chat. */
  launchId?: string;
  /** The chat it goes to; none in the launcher, whose chat the attempt makes. */
  conversationId?: string;
  /** The launcher only: the folder of that Computer the chat works in, or none (`projectless`). */
  cwd?: string;
  projectless?: boolean;
  text: string;
  /** The attachments' definitive references, as their uploads answered (never one still uploading). */
  attachments: Attachment[];
  chats?: ChatReference[];
  replyTo?: string;
  /** The model and its options, as picked at the Return. */
  selection: ModelSelection;
  /** The launcher of the «Apri» window only: the new chat's permission level (the page inside this window never sets one). */
  permissions?: PermissionPreferences;
  mode: AttemptMode;
  expectedRunId?: string;
  /** The Computer's name at the Return: the field says it. */
  computer: string;
}

/**
 * The calls an attempt makes, filled by the wire the page speaks (attemptWire.ts `wire4`, the
 * contract's calls). Each throws what its request threw (an error with the door's or the core's
 * `status`, a 409 with the refusal's `code`, or a network error): `runAttempt` tells them apart.
 */
export interface AttemptWire {
  /** The launcher's chat: made, or the same one found again by `launchId`. */
  create(attempt: Attempt): Promise<{ id: string }>;
  /** The message in that chat's queue: added, or the same row found again by its id (its state now). */
  add(attempt: Attempt, conversationId: string): Promise<QueuedMessage>;
  /** That row sent as the Return meant it (`next_turn` or `steer`). Never with `retryUncertain`. */
  send(attempt: Attempt, conversationId: string, row: QueuedMessage): Promise<QueuedMessage>;
}

/**
 * What one run of an attempt found, told apart in the page's own code (stage 3, point 4):
 * - `done`: certain, it is on that Computer as meant (sent, or in its queue for a «queue» Return, or
 *   in a chat's queue with the reason it waits): the draft lets go of THAT revision only;
 * - `open`: that Computer has it and has not finished it (the launcher's first message still in the
 *   queue, a delivery under way, a delivery to verify): kept, read-only, Return goes on with it;
 * - `refused`: that Computer said no (its row edited or taken out elsewhere, a refusal with its
 *   reason): kept, read-only, until the person chooses «Nuovo tentativo»;
 * - `unknown`: no answer that says (not received now, lost on the way): kept, Return verifies.
 */
export type AttemptOutcome =
  | { kind: "done"; conversationId: string; row: QueuedMessage }
  | { kind: "open"; conversationId: string; row: QueuedMessage }
  | { kind: "refused"; conversationId?: string; row?: QueuedMessage; reason: string; folder?: string }
  | { kind: "unknown"; conversationId?: string; received: "no" | "unknown" };

/**
 * An error of a request, as the page can read it: `notReceived` (503, the door says that Computer
 * did not receive THIS request; an earlier one of the same attempt may still have arrived),
 * `refused` (4xx: that Computer, or the door, answered no and did nothing), or `unknown` (502, 504,
 * a 5xx, a deadline, the connection gone, an answer cut short: it may have happened).
 */
export type Failure = { kind: "notReceived" } | { kind: "refused"; reason: string; folder?: string } | { kind: "unknown" };
export function readFailure(error: unknown): Failure {
  const status = (error as { status?: unknown } | undefined)?.status;
  if (status === 503) return { kind: "notReceived" };
  if (typeof status === "number" && status >= 400 && status < 500) {
    // Delivery 2: a refusal of that Computer's folder rule (HTTP 403 with its code): certain, nothing
    // was born, said with «Scegli un'altra cartella» (`rowLine`).
    const folder = (error as { folder?: { code?: unknown } } | undefined)?.folder?.code;
    return { kind: "refused", reason: error instanceof Error ? error.message : String(error), ...(typeof folder === "string" ? { folder } : {}) };
  }
  return { kind: "unknown" };
}

/** An error met while an attempt ran, as its outcome (`refused` or `unknown`). */
export const outcomeOfError = (error: unknown, conversationId?: string): AttemptOutcome => failed(error, conversationId);
function failed(error: unknown, conversationId?: string): AttemptOutcome {
  const failure = readFailure(error);
  if (failure.kind === "refused") return { kind: "refused", conversationId, reason: failure.reason, ...(failure.folder ? { folder: failure.folder } : {}) };
  return { kind: "unknown", conversationId, received: failure.kind === "notReceived" ? "no" : "unknown" };
}

/**
 * One run of an attempt: create (the launcher only) → add → send, each step with the identifiers
 * sealed at the Return; a chat that exists skips create. What each row of the design's table
 * «Punto di interruzione» finds is the state of the row that the add answers: `sent` is done;
 * `sending` and `uncertain` are open and nothing is sent again (never `retryUncertain`, and no
 * failure deduced from time); `removed` is refused; `queued` is sent as the Return meant, or done
 * for a «queue» Return. `step` is told before each request (the field says where it is).
 */
export async function runAttempt(attempt: Attempt, wire: AttemptWire, step?: (at: "create" | "add" | "send") => void): Promise<AttemptOutcome> {
  let conversationId = attempt.conversationId;
  if (!conversationId) {
    try {
      step?.("create");
      conversationId = (await wire.create(attempt)).id;
    } catch (error) {
      return failed(error);
    }
  }
  let row: QueuedMessage;
  try {
    step?.("add");
    row = await wire.add(attempt, conversationId);
  } catch (error) {
    return failed(error, conversationId);
  }
  const after = rowOutcome(attempt, conversationId, row);
  if (after !== "send") return after;
  let why: string | undefined;
  try {
    step?.("send");
    row = await wire.send(attempt, conversationId, row);
  } catch (error) {
    const failure = readFailure(error);
    if (failure.kind !== "refused") return failed(error, conversationId);
    // A send refused is never the outcome by itself: the row may have moved meanwhile (sent or
    // being sent from another window, a delivery that failed and is to verify). Its state is read
    // once more, by the same add, and that is the outcome.
    why = failure.reason;
    try {
      step?.("add");
      row = await wire.add(attempt, conversationId);
    } catch (again) {
      return failed(again, conversationId);
    }
  }
  const sent = rowOutcome(attempt, conversationId, row);
  // Sent and still queued: it waits behind another turn, with its reason. A chat's queue shows it
  // from now on (done); the launcher's first message stays in its field, for Return to send it.
  if (sent === "send") {
    const waiting = why && !row.error ? { ...row, error: why } : row;
    return attempt.launchId ? { kind: "open", conversationId, row: waiting } : { kind: "done", conversationId, row: waiting };
  }
  return sent;
}

/** What a row of that Computer's queue says of an attempt; `send` when the Return's send is still to do. */
function rowOutcome(attempt: Attempt, conversationId: string, row: QueuedMessage): AttemptOutcome | "send" {
  switch (row.state) {
    case "sent":
      return { kind: "done", conversationId, row };
    case "removed":
      return { kind: "refused", conversationId, row, reason: "removed" };
    case "sending":
    case "uncertain":
      return { kind: "open", conversationId, row };
    default:
      return attempt.mode === "queue" ? { kind: "done", conversationId, row } : "send";
  }
}

/** A reason as a sentence of the line: trimmed, ending with its stop. */
const sentence = (reason: string) => {
  const text = reason.trim();
  return /[.!?…]$/.test(text) ? text : `${text}.`;
};

/**
 * The words of a held attempt's row (stage 3, the cut: the retained table's words), exact Italian:
 * the conductor shows them to the owner. `state`: the attempt's last known state as the arbiter keeps
 * it; none when nothing is known of it yet (found at a reopening). `sending`: it has a sender now.
 */
/** Delivery 2: what follows a refusal of that Computer's folder rule (the folder stays named in the row). */
export let OTHER_FOLDER = t("composer.attempt.chooseAnotherFolder");
export function rowLine(name: string, state: { kind: string; error?: string; reason?: string; received?: string; folder?: string } | undefined, sending: boolean): string {
  if (sending) return t("composer.attempt.sendingOn", { name });
  switch (state?.kind) {
    case undefined:
      return t("composer.attempt.checkOn", { name });
    case "queued":
      return t("composer.attempt.firstMessageQueuedOn", { name, detail: state.error ? ` ${sentence(state.error)}` : "" });
    case "sending":
      return t("composer.attempt.isCheckingDelivery", { name });
    case "uncertain":
      return t("composer.attempt.checkDeliveryOn", { name });
    case "refused":
      return state.reason === "removed"
        ? t("composer.attempt.anotherWindowRemovedTheMessageFromThe", { name })
        : state.folder
          ? t("composer.attempt.declinedIt", { name, sentence: sentence(state.reason ?? ""), OTHER_FOLDER })
          : t("composer.attempt.declinedItWithValue", { name, sentence: sentence(state.reason ?? "") });
    case "unknown":
      return state.received === "no" ? t("composer.attempt.isUnreachableRightNowAndDidntReceive", { name }) : t("composer.attempt.itsUnclearWhetherReceivedIt", { name });
    case "notStarted":
      return t("composer.attempt.nothingSentAPermissionRequestNeedsYour");
    default:
      return t("composer.attempt.checkOn", { name });
  }
}

/**
 * This Mac's store of «Studio»'s drafts there but not readable, or not opening: the line, and the one
 * way out, the person's, after its warning (messages to verify on this Mac are lost).
 */
export const unopenableLine = (name: string) => t("composer.attempt.thisMacCantOpenTheDraftsSaved", { name, name2: name });
export let START_AGAIN = t("composer.attempt.startOverWithAnEmptyDraft");
export const startAgainWarning = (name: string) => t("composer.attempt.messagesAwaitingVerificationOnThisMacWill", { name });

/** The row's actions and their warnings (each acts only once confirmed). */
export let VERIFY = t("composer.attempt.verifyAndComplete");
export let NEW_ATTEMPT = t("composer.attempt.newAttempt");
export let FORGET = t("composer.attempt.forget");
export let CONFIRM = t("chat.shared.confirm");
export let CANCEL = t("chat.shared.cancel");
export const newAttemptWarning = (name: string) => t("composer.attempt.thePreviousMessageMayAlreadyHaveReached", { name });
export const forgetWarning = (name: string) =>
  t("composer.attempt.thePreviousMessageMayAlreadyHaveReachedWithValue", { name });

/**
 * Why a Return (or a row's action) did nothing, or what it could not do, said in one line: refused on
 * the spot (a Return never waits), or what came back from this Mac's arbiter.
 */
export function returnLine(reason: string, name: string): string {
  switch (reason) {
    case "reading":
      return t("composer.attempt.readingDraftsSavedOnThisMacTry");
    case "held":
      return t("composer.attempt.checkTheMessageForAbove", { name });
    case "theirs":
      return t("composer.attempt.aMessageForAlreadyNeedsCheckingAbove", { name });
    case "uploading":
      return t("composer.attempt.anAttachmentIsStillUploadingNothingSent");
    case "loadout":
      return t("composer.attempt.stillReadingTheSelectedModelNothingSent");
    case "loadoutFailed":
      return t("composer.attempt.cantReadTheModelsOnRetryingNothing", { name });
    case "pick":
      return t("composer.attempt.stillSwitchingModelsNothingSent");
    case "destination":
      return t("composer.attempt.noProjectSelectedForTheNewChat", { name });
    case "tooLong":
      return t("composer.attempt.thisMessageIsTooLongToSave");
    case "full":
      return t("composer.attempt.tooManyMessagesForNeedCheckingOn", { name });
    case "late":
      return t("composer.attempt.savingOnThisMacTimedOutNothing");
    case "claimed":
      return t("composer.attempt.anotherViewIsAlreadySendingThisMessage");
    case "gone":
      return t("composer.attempt.thisMessageIsNoLongerOnThis");
    case "finishLate":
      return t("composer.attempt.couldntUpdateTheStatusOnThisMac", { name });
    case "forgetLate":
      return t("composer.attempt.couldntUpdateTheStatusOnThisMacLabel");
    case "draftChanged":
    case "draftNotEmpty":
      return t("composer.attempt.clearThisChatsInputFieldOnThis");
    case "sending":
      return t("composer.attempt.waitForThisMessageToFinishSending");
    case "writeLate":
      // The arbiter's own deadline passed with a write under way: what it did is not known (it is read
      // at the next start); nothing was dispatched from here.
      return t("composer.attempt.couldntConfirmTheSaveOnThisMac", { name });
    case "notHolder":
    case "stale":
      // This page had stayed behind (another document of its surface, or a Return on content the store
      // had moved past); it now shows what is stored.
      return t("composer.attempt.thisPageWasOutOfDateIt");
    case "notTaken":
    case "spent":
    case "cancelled":
      return t("composer.attempt.thisMacDidntRegisterTheReturnKey");
    default:
      // The store unavailable, for whatever reason it gave (no secure store, a test installation in
      // the background, a file that could not be read, a write that failed or did not finish).
      return t("composer.attempt.thisMacCantSaveDraftsForYou", { name, name2: name });
  }
}

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  OTHER_FOLDER = t("composer.attempt.chooseAnotherFolder");
  START_AGAIN = t("composer.attempt.startOverWithAnEmptyDraft");
  VERIFY = t("composer.attempt.verifyAndComplete");
  NEW_ATTEMPT = t("composer.attempt.newAttempt");
  FORGET = t("composer.attempt.forget");
  CONFIRM = t("chat.shared.confirm");
  CANCEL = t("chat.shared.cancel");
});
