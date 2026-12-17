import { t, useT } from "./i18n";
import { GoalBanner, goalPlaceholder, visibleGoal } from "./Goal";
import { onAskFill } from "./composerFillBus";
import { inOtherWindow, KEYBOARD_SEND_HELD, keyboardSendHeld, launcherUndelivered, otherComputer, servesOtherComputer, undelivered } from "./inWindow";
import { draggedChat, isChatDrag } from "./chatDrag";
import { draggedArtifact, isArtifactDrag, onAttachArtifactRequest } from "./artifactDrag";
import { ARTIFACT_DROP_HINT, artifactReferenceKey, artifactsLeftOut, artifactsOver, judgeArtifactDrop, leftAfterSend, MAX_ARTIFACTS_REACHED, mergeDraftArtifacts, removeDraftArtifact, wellFormedReference } from "./artifactReferences";
import { ArtifactTile } from "./ArtifactTile";
import { ChatMention } from "./ChatMention";
import { attachedChatOf, chatReferenceKey, judgeChatDrop, mergeDraftChats, REMOTE_DROP_REFUSED, removeDraftChat } from "./chatReferences";
import { instanceId, modelMatches, type Approval, type StopAnswer } from "@cadrega/contracts";
import { isNoProject, realDirectory } from "./projectless";
import { clearWorktreeDraft, worktreeCreateFields, worktreeDraftOf } from "./ContextBarWorktree";
import { voiceSession } from "./voice/session";
import { voiceSettings } from "./voice/settings";
import { voiceEngines } from "./voice/engines";
import { callStore } from "./voice/callStore";
import { botFill, useLightTheme } from "./voice/callTint";
import { inkOn } from "./voice/callFormat";
import { composerVoice } from "./voice/composerVoice";
import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useContext,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { Client, appendTranscript } from "@cadrega/client";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  type ArtifactReference,
  type Attachment,
  type ChatReference,
  type Conversation,
  type ModelSelection,
  type PermissionPreferences,
} from "@cadrega/contracts";
import { useCell, Icon } from "./ui";
import { modelStore, pickerPermissionModes } from "./models";
import { defaultPermissionLevel, permissionsAt } from "./onboarding/defaultPermissions";
import { useProviders } from "./providerState";
import { ModelPicker, cliBehind, modelLabelParts } from "./ModelPicker";
import { providerUpdates } from "./notch/updates";
import { ModelTrigger } from "./ModelTrigger";
import { useModelFit } from "./modelFit";
import { chatSelection as chatModelOf, followChat, followLoadout, messageSelection, pick, settled, unavailable as modelGone } from "./chatModel";
import { Settings } from "./CatalogSurface";
import { resetLabel } from "./resetLabel";
import { Attachments, type DraftAttachment } from "./Attachments";
import {
  ATTACHMENT_LIMITS,
  MAX_MESSAGE_CHARS,
  PASTED_TEXT_FILE_CHARS,
  clipboardSources,
  dropSources,
  prepareInline,
  storeSource,
  type AttachSource,
} from "./attach";
import { CommandMenu, ModeButtons, applyCommand, slashQuery, toggleMode } from "./ComposerCommands";
import type { TurnMode } from "@cadrega/contracts";
import { messageQueue, type PendingMessage } from "./queue";
import { botReply } from "./bots/BotReactions";
import { SteeringQueue } from "./SteeringQueue";
import { PermissionPicker } from "./PermissionPicker";
import { ContextUsage } from "./ContextUsage";
import { useVoiceRecorder } from "./voiceRecorder";
import { DictationCapsule } from "./voice/DictationStrip";
import { stashStore } from "./stashState";
import { StashPanel, StashPill } from "./StashPanel";
import { composerFiles } from "./pullRequests";
import type { ImagineSettings, ModelDescriptor } from "@cadrega/contracts";
import { ImageModelMenu, ImagineLeadingControls, ImagineTrailingControls } from "./imagine/ImagineControls";
import { SIDE_COMPOSER, SURFACE } from "./surfaces/bridge";
import { committedRange, type DraftMark } from "./surfaces/sideDraftInput";
import { useShownDraft } from "./surfaces/shownDraft";
import { clearNow, fieldAfterRead, holdsDrafts, keptDrafts, onKeptDraftsReloaded } from "./surfaces/memory";
import { chatMovedOn, composerStop, STOP_CHANGED, STOP_WAITS, stopAnswerLine, type ComposerStop } from "./stopSubject";
import { ARBITER, attemptsNow, attemptsVersion, beginSend, claimHeld, dispatch as dispatchAttempt, fieldOf, forgetHeld, isLocked, onAttempts, onDraftGiven, onFieldEmptied, registerField, RESETTABLE, startAgainFromEmpty, whenUnlocked, type AttemptContent, type AttemptRecord, type FieldOwner } from "./surfaces/attempts";
import { armControl } from "./surfaces/arming";
import { AttemptRow, StoreUnopenable, AttemptPlace } from "./AttemptRow";
import { followUp, returnLine } from "./attempt";
import { launcherVisit } from "./surfaces/launcherVisit";
import { placeHeldLine, type ComposerPlace } from "./launcherPlace";
import { useFooterData } from "./footerData";
import { ownChatAtWork } from "./orchestraChats";
import { ComposerSessionContext, useFrontOnly } from "./composerSession";
import { importPlaceholder } from "./ImportedBanner";
interface Draft {
  modes?: TurnMode[];
  text: string;
  files: DraftAttachment[];
  /** Chats attached to the message: its agent may read them. */
  chats?: ChatReference[];
  /** Artefatti v3: canvases, pages, widgets and media attached as pointers the agent reads on demand. */
  artifacts?: ArtifactReference[];
  selection: ModelSelection;
  permissions?: PermissionPreferences;
  /**
   * Another Computer's page (stage 3, the cut, version 4.3): the clear number of the store's content this
   * draft is based on, one fact with it (surfaces/memory.ts): set only with content the store gave (a
   * read, the field's own begin emptying it, «Nuovo tentativo» giving it back), carried by every change
   * made on it, named by its save. Never sent as content.
   */
  clear?: number;
}
// In a surface of the native shell the page may be closed while a draft is half
// written: drafts are kept where the page opened again finds them (surfaces/memory.ts).
const drafts = new Map<string, Draft>(SURFACE ? keptDrafts.all<Draft>() : []);
/** Read the portable draft when a native field starts showing the chat.
 * Upload placeholders belong to the mounted field and never enter storage. */
export function readShownDraft(key: string) {
  const local = drafts.get(key);
  const next = keptDrafts.onShow(key, local);
  if (next === local) return local;
  if (next) drafts.set(key, next);
  else drafts.delete(key);
  return next;
}
// Over a native page the chat is drawn by a second view of the app. What is being
// typed follows it there and back; a file still uploading stays where it started.
const draftChannel = window.cadregaDesktop?.chat;
draftChannel?.on("draft", (value) => {
  const { key, draft } = value as { key: string; draft?: Draft };
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
});
/** Messages to put back in a chat's composer, by its key, until it takes them. */
const fills = new Map<string, { text: string; files: Attachment[]; chats?: ChatReference[]; artifacts?: ArtifactReference[] }>();
const fillListeners = new Set<(key: string) => void>();
/**
 * Puts a message in a chat's composer: a steer taken back before the agent
 * read it, a forked chat's message. What is typed there stays, before it.
 */
export function fillComposer(
  key: string,
  message: { text: string; files: Attachment[]; chats?: ChatReference[]; artifacts?: ArtifactReference[] },
) {
  fills.set(key, message);
  for (const listener of fillListeners) listener(key);
}
// The Bot panel's requests in the same page (composerFillBus.ts): «Modifica la routine …».
onAskFill((key, message) => fillComposer(key, message));
// Mounted composers own their caret. If a column was unmounted during a switch, its draft
// still lives in this page's per-conversation store.
const draftEditors = new Map<string, (text: string, mark?: DraftMark) => "read-only" | void>();
export function commitComposerText(key: string, text: string, defaultSelection: () => ModelSelection, mark?: DraftMark) {
  const edit = draftEditors.get(key);
  if (edit) return edit(text, mark);
  // A page of another Computer: nothing is written into a field its gesture holds (stage 3).
  if (ARBITER && isLocked(key)) return "read-only";
  const draft = drafts.get(key) ?? { text: "", files: [], selection: defaultSelection(), ...(ARBITER ? { clear: clearNow(key) } : {}) };
  const [start, end] = committedRange(draft.text, mark, draft.text.length, draft.text.length);
  keepDraft(key, { ...draft, text: draft.text.slice(0, start) + text + draft.text.slice(end) });
}
/** Whether a draft shows exactly what a gesture's attempt took (its text, attachments and chats). */
const ids = (list: { id: string }[] | undefined) => (list ?? []).map((item) => item.id).join("\n");
const chatKeys = (list: readonly ChatReference[] | undefined) => (list ?? []).map(chatReferenceKey).join("\0");
const showsSent = (draft: Draft, sent: AttemptContent) =>
  (draft.modes ?? []).join() === (sent.modes ?? []).join() && draft.text === sent.text && ids(draft.files.filter((file) => !file.loading)) === ids(sent.attachments) && chatKeys(draft.chats) === chatKeys(sent.chats);
/** A field showing the draft «Nuovo tentativo» gave back, with its clear number; its uploads under way kept. */
function draftGiven(files: DraftAttachment[], given: unknown, clear: number | undefined, selection?: ModelSelection): Draft {
  const draft = (given ?? {}) as Partial<Draft>;
  return {
    text: draft.text ?? "",
    modes: draft.modes,
    files: [...(draft.files ?? []).map((f) => ({ ...f })), ...files.filter((f) => f.loading)],
    chats: draft.chats,
    selection: (draft.selection ?? selection)!,
    ...(clear !== undefined ? { clear } : {}),
  };
}
// A page of another Computer that applied a read (stage 3, version 5.1): for each key whose content the
// read replaced (its clear number changed), the page's copy is what is stored, mounted field or not; a
// key of the same number keeps the person's content.
if (ARBITER)
  onKeptDraftsReloaded(({ replaced }) => {
    const stored = new Map(keptDrafts.all<Draft>());
    for (const key of replaced) {
      const draft = stored.get(key);
      if (draft) drafts.set(key, draft);
      else drafts.delete(key);
    }
  });
// A page of another Computer (stage 3, version 5.1): «Nuovo tentativo» gave the attempt's text back as
// the key's draft, with its number: the page's copy shows it (on the page only: it is on this Mac already).
if (ARBITER)
  onDraftGiven((key, given, clear) => {
    const draft = drafts.get(key);
    keepDraft(key, draftGiven(draft?.files ?? [], given, clear, draft?.selection), false, false);
  });
// A page of another Computer (stage 3, the cut): a gesture's attempt took its field's draft in the
// arbiter's one write. The page's copy is emptied too if it is that content, on the page only (the
// arbiter emptied it on this Mac): a field's other text is the person's and stays.
if (ARBITER)
  onFieldEmptied((key, sent, clear) => {
    const draft = drafts.get(key);
    if (draft && showsSent(draft, sent))
      keepDraft(key, { ...draft, text: "", modes: undefined, files: draft.files.filter((file) => file.loading), chats: [], ...(clear !== undefined ? { clear } : {}) }, false, false);
  });
/** A draft's chats with these too: each once by (computer?.pin ?? null, id), never this local chat. */
const withChats = mergeDraftChats;
/** What is being typed in a chat's composer: the chat tab's preview shows it as "Bozza". */
export const draftText = (key: string) => drafts.get(key)?.text ?? "";
/** A new chat's page closed for good (the native shell's "+" ones): what was typed there goes. */
export const forgetDraft = (key: string) => {
  if (drafts.has(key)) keepDraft(key, undefined);
};
/**
 * `cleared` (another Computer's page, stage 3, surfaces/memory.ts): the clear number the person's
 * change was made under (none: now), or `false` for a change the person did not make in this field,
 * kept on the page only.
 */
const keepDraft = (key: string, draft?: Draft, upload = false, cleared?: false) => {
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  if (SURFACE) {
    const portable = draft && { ...draft, files: draft.files.filter(file => !file.loading) };
    if (upload) keptDrafts.saveUpload(key, portable, cleared);
    else keptDrafts.save(key, portable, cleared);
  }
  // Beside the native shell the second view is never made (the shell floats the chat's own
  // surface): a copy sent there at every keystroke was only kept by the helper, for nobody.
  if (SURFACE) return;
  void draftChannel
    ?.draft({
      key,
      draft: draft && {
        ...draft,
        files: draft.files.filter((file) => !file.loading),
      },
    })
    .catch(() => {});
};
/** The composer drafting images and videos instead of a message (the Immagini page):
 * Grok Imagine's toolbar takes the place of permissions and model. */
export interface ComposerImagine {
  settings: ImagineSettings;
  onSettings: (change: Partial<ImagineSettings>) => void;
  /** Whose draft this is: the page's prompt, or the edit of one image. */
  draftKey: string;
  placeholder: string;
  onGenerate: (prompt: string, sources: Attachment[]) => Promise<void>;
  /** One line until there is something in it, as under the viewer's image. */
  compact?: boolean;
  /** "edit": the viewer's composer, which changes the image it shows. */
  variant?: "page" | "edit";
  /** Our model picker, with the image models of the signed-in accounts. */
  models: ModelDescriptor[];
  selection: ModelSelection;
  onModel: (selection: ModelSelection) => void;
  modelLabel: string;
}
/** A sent message reopened in place: same composer, no queue, no draft store. */
export interface MessageEdit {
  id: string;
  text: string;
  files: Attachment[];
  chats?: ChatReference[];
  artifacts?: ArtifactReference[];
  /** `sent` is true when the edited text went out as a new message. */
  onClose: (sent?: boolean) => void;
}
const EDIT_MAX_HEIGHT = 224; // eight 26px lines plus the textarea padding
const totalSize = (files: DraftAttachment[]) =>
  files.reduce((n, f) => n + f.size, 0);
/** "Pasted text.txt", then "Pasted text 2.txt": each one the agent can tell apart. */
const pastedName = (files: DraftAttachment[]) => {
  const taken = files.filter((f) => /^Pasted text( \d+)?\.txt$/.test(f.name)).length;
  return taken ? t("composer.composer.pastedTextTxt", { value: taken + 1 }) : t("chat.shared.pastedTextTxt");
};
/** Dropped folders go into the prompt as paths, quoted when they have spaces. */
const withPaths = (text: string, paths: string[]) =>
  (text && !/\s$/.test(text) ? text + " " : text) +
  paths.map((path) => (/\s/.test(path) ? `"${path}"` : path)).join(" ") +
  " ";
/** The same files in the same order, a finished upload still counting as itself. */
const sameFiles = (a: DraftAttachment[], b: DraftAttachment[]) =>
  a.length === b.length &&
  a.every(
    (f, i) => (f.fingerprint ?? f.id) === (b[i]!.fingerprint ?? b[i]!.id),
  );
function useDragEndReset(active: boolean, clear: () => void) {
  const front = useFrontOnly(clear);
  const latest = useRef(clear);
  latest.current = clear;
  useEffect(() => {
    if (!front || !active) return;
    const onEnd = () => latest.current();
    window.addEventListener("dragend", onEnd);
    return () => window.removeEventListener("dragend", onEnd);
  }, [front, active]);
}

export function Composer({
  client,
  conversation,
  cwd,
  onCreated,
  edit,
  focusInput,
  draftShown = true,
  floating = false,
  imagine,
  newChat,
  place,
  attemptSlot,
}: {
  client: Client;
  conversation?: Conversation;
  /** A new chat's page other than "new" (the native shell's "+" makes several): whose draft. */
  newChat?: string;
  cwd: string;
  /**
   * `visit`: the launcher's visit that made the gesture (stage 3: a late success opens its chat only for
   * it); `placeVisit`: the shell's visit of the place as it stood at the send (delivery 2).
   */
  onCreated: (id: string, visit?: number, placeVisit?: number) => Promise<void>;
  /**
   * Delivery 2: a new chat whose place the shell tells (launcherPlace.ts): a Return is held, said on
   * the spot, while a request of the page is not answered or no folder is chosen. Absent: as before.
   */
  place?: ComposerPlace;
  /**
   * Where the card of a held send or of the store that does not open is drawn (AttemptRow.tsx): the
   * launcher's slot above its project tray (ChatColumn.tsx `NewChatBody`), so that the tray and the form
   * stay one shape; null while that slot is not mounted yet (nothing drawn meanwhile). Absent: right
   * above the form, as in a chat.
   */
  attemptSlot?: HTMLElement | null;
  edit?: MessageEdit;
  focusInput?: boolean;
  draftShown?: boolean;
  /** Floats over a maximized workspace panel. It is the same follow-up composer,
   * untouched; the only difference is that a new chat starts compact too. */
  floating?: boolean;
  imagine?: ComposerImagine;
}) {
  const t = useT();
  const simple = !!conversation?.bot;
  // The bubble views answer questions in the chat; the full view keeps the docked card.
  const inChatQuestions = simple && conversation?.bot?.display !== "full";
  const key = edit ? `edit:${edit.id}` : imagine ? `imagine:${imagine.draftKey}` : (conversation?.id ?? newChat ?? "new"),
    store = modelStore(client),
    catalog = useCell(store.catalog),
    modelRead = useCell(store.readState),
    { entries: providers, prefs: providerPrefs } = useProviders(client),
    usage = useCell(client.usage),
    loadout = useCell(store.loadout),
    queue = messageQueue(client),
    queued = useCell(queue.entries),
    stash = stashStore(client),
    stashed = useCell(stash.entries);
  const approvals = useCell(client.approvals);
  // Kept by the native shell's composer surface among other chats' (composerSession.ts):
  // none in the app's window.
  const shared = useContext(ComposerSessionContext),
    footerData = useFooterData(client);
  // In a Bot chat, the message the person is answering (the reply button beside a bubble).
  const pendingReply = useCell(botReply(client));
  const reply =
    simple && !edit && conversation && pendingReply?.conversationId === conversation.id
      ? pendingReply.ref
      : undefined;
  useEffect(() => {
    if (reply) input.current?.focus();
  }, [reply?.itemId]);
  const ownSelection: ModelSelection | undefined = conversation && {
    provider: conversation.provider,
    providerInstanceId: conversation.providerInstanceId,
    model: conversation.model,
    effort: conversation.effort ?? "",
    fast: conversation.fast ?? false,
  };
  // The model the chat runs on, once a turn or the picker has set it: a chat just
  // created has none until its first turn's update arrives.
  const picked = useRef<ModelSelection | null>(null);
  const chatSelection = chatModelOf(conversation);
  const nativeChat = SURFACE?.surface === "composer" && !!conversation && !edit && !imagine;
  const [draft, setDraft] = useShownDraft<Draft>(key, nativeChat && draftShown, () => {
    const kept = edit ? undefined : nativeChat ? readShownDraft(key) : drafts.get(key);
    // The chat's own model wins over a kept draft: another composer of the same
    // chat (the floating one, the overlay) may have changed it since.
    if (kept) {
      const selection = picked.current ?? chatSelection;
      return selection && !simple ? { ...kept, selection } : kept;
    }
    return {
      text: edit?.text ?? "",
      files: edit?.files.map((f) => ({ ...f })) ?? [],
      chats: edit?.chats,
      // A sent message edited again goes as a new message: from a page or a window serving another
      // Computer its artifacts cannot go with it (that core refuses them), so they are not offered.
      artifacts: servesOtherComputer() ? undefined : edit?.artifacts,
      selection: ownSelection ?? store.defaultSelection(),
      // Another Computer's page (version 4.3): an empty field shows the store's emptiness of that key,
      // with its number as this page has it now (one fact, fixed here, never taken later).
      ...(ARBITER && !edit ? { clear: clearNow(key) } : {}),
    };
  });
  const latest = useRef(draft);
  latest.current = draft;
  /**
   * This field as the owner of its key (stage 3, version 5.3; another Computer's page): what this field
   * still does once it is gone (a change a lock deferred, an upload's result, a dictation) goes to the
   * key's field mounted at that moment, or to the key's page copy when none is.
   */
  const owner = useMemo<FieldOwner>(() => ({ gone: false, update: () => {}, text: () => "" }), [key]);
  /**
   * A page of another Computer inside this window (stage 3, the cut): STATIC, its composers' Returns go
   * by that Computer's one arbiter (surfaces/attempts.ts). What the arbiter says is drawn through one
   * subscription; a key's lock (a gesture's round trip) makes the field read-only, here and in any
   * remounted field of that key.
   */
  const toOther = ARBITER && !edit && !imagine;
  useSyncExternalStore(onAttempts, attemptsVersion);
  const lockedNow = toOther && isLocked(key);
  const pendingAttempt = toOther ? attemptsNow().attempts[key] : undefined;
  const steeringId = pendingAttempt?.sending && pendingAttempt.attempt.content.mode === "steer" ? pendingAttempt.attempt.ids.queueId : undefined;
  const heldNow = steeringId ? undefined : pendingAttempt;
  /** This Mac's store there but not readable or not opening: the person may start again from empty. */
  const unopenable = toOther && attemptsNow().state === "unavailable" && RESETTABLE.has(attemptsNow().reason ?? "");
  useEffect(() => {
    if (!toOther) return;
    // «Nuovo tentativo» gave the text back (version 5.1: by its receipt, inside the key's lock): the field
    // shows it with its number; what the person did meanwhile comes after it.
    return onDraftGiven((givenKey, given, clear) => {
      if (givenKey !== key) return;
      const next = { ...latest.current, ...draftGiven(latest.current.files, given, clear, latest.current.selection) };
      latest.current = next;
      setDraft(next);
    });
  }, [key, toOther]);
  useEffect(() => {
    if (!toOther) return;
    // A gesture's attempt took this field's content (the gesture's own field, or this key's field
    // remounted while it was locked): emptied here, never saved (the arbiter emptied it on this Mac).
    // A field showing other text keeps it: it is the person's.
    return onFieldEmptied((emptiedKey, sent, clear) => {
      if (emptiedKey !== key || !showsSent(latest.current, sent)) return;
      // Emptied WITH the number of the begin that emptied it (one fact).
      const next = { ...latest.current, text: "", modes: undefined, files: latest.current.files.filter((file) => file.loading), chats: [], ...(clear !== undefined ? { clear } : {}) };
      latest.current = next;
      setDraft(next);
    });
  }, [key, toOther]);
  useEffect(() => {
    if (!toOther) return;
    // A read covering this key (version 5.1): if its clear number is no longer this field's, the field
    // shows what is stored, with its number (one fact); the same number, the person's content stays.
    return onKeptDraftsReloaded(({ numbers }) => {
      const next = fieldAfterRead(latest.current, numbers[key], drafts.get(key));
      if (!next) return;
      latest.current = next;
      setDraft(next);
    });
  }, [key, toOther]);
  /**
   * The field changed. Another Computer's page (stage 3, the cut, version 4) saves it to this Mac ONLY
   * as the direct consequence of the person's change in this field, under the clear number its content
   * carries (version 4.3: `Draft.clear`, one fact with it); `cleared: false`, a change the person did not
   * make here (a model that followed the chat or the loadout, a draft the arbiter already holds), kept on
   * the page only. Never on mount, unmount, focus or blur. Every other page saves as before.
   */
  const update = (change: Partial<Draft> | ((current: Draft) => Partial<Draft>), upload = false, cleared?: false) => {
    // Nothing changes a field while a lock holds it (stage 3): A LOCK DEFERS, IT NEVER DROPS. What
    // arrives meanwhile is done when the lock ends, on the key's field as it is then (version 5.3: the
    // one mounted then; a change given as a function of the field is computed then). What a field
    // already gone still does goes there too, at once.
    if (toOther && (owner.gone || isLocked(key))) {
      const base = latest.current.text;
      const apply = () => {
        const target = owner.gone ? fieldOf(key) : owner;
        const copy = drafts.get(key);
        const now = target ? target.text() : copy?.text ?? "";
        // The field's text changed meanwhile (a receipt emptied it or gave a draft back, a read replaced
        // it, another field of the key shows it): a text made from the one before goes onto what is
        // there now only for what it ADDED (a dictation, a pasted path); the rest of the change as it was.
        const made: typeof change =
          typeof change === "function" || change.text === undefined || now === base
            ? change
            : { ...change, text: now ? now + (change.text.startsWith(base) ? change.text.slice(base.length) : "") : (change.text.startsWith(base) ? change.text.slice(base.length) : "").trimStart() };
        if (target) return target.update(made, upload, cleared);
        // No field of the key mounted: its page copy, kept as the field would keep it.
        const draft = copy ?? { text: "", files: [], chats: [], selection: owner.selection as ModelSelection };
        keepDraft(key, { ...draft, ...(typeof made === "function" ? made(draft) : made) }, upload && nativeChat, cleared);
      };
      return isLocked(key) ? whenUnlocked(key, apply) : apply();
    }
    const next = { ...latest.current, ...(typeof change === "function" ? change(latest.current) : change) };
    latest.current = next;
    if (!edit) keepDraft(key, next, upload && nativeChat, cleared);
    setDraft(next);
  };
  owner.update = update;
  owner.text = () => latest.current.text;
  owner.selection = draft.selection;
  useLayoutEffect(() => {
    if (!toOther) return;
    owner.gone = false;
    const off = registerField(key, owner);
    return () => {
      owner.gone = true;
      off();
    };
  }, [owner, toOther]);
  useEffect(() => {
    if (simple && ownSelection) update({ selection: ownSelection }, false, false);
  }, [simple, conversation?.provider, conversation?.providerInstanceId, conversation?.model, conversation?.effort, conversation?.fast]);
  // The button shows what the chat runs on (chatModel.ts): when its first turn lands, or
  // Orchestra or another composer changes it, the selection follows. The person's pick
  // here waits for the chat's update, and is sent as a choice until it comes.
  /** The chain of picks' `conversation.configure`, by its tail: a message waits for it, and does not go if it failed. */
  const configuring = useRef<Promise<boolean> | null>(null);
  /** A send on its way: another Return does nothing until it is done (one `run.start` per draft). */
  const sending = useRef(false);
  const chatNow = useRef(chatSelection);
  chatNow.current = chatSelection;
  const modelState = () => ({ selection: latest.current.selection, picked: picked.current, touched: touched.current });
  useEffect(() => {
    if (simple || edit) return;
    const next = followChat(modelState(), chatSelection, catalog.models);
    picked.current = next.picked;
    if (next.selection !== latest.current.selection) update({ selection: next.selection }, false, false);
  }, [simple, conversation?.provider, conversation?.providerInstanceId, conversation?.model, conversation?.effort, conversation?.fast, catalog]);
  const selection = draft.selection,
    model = catalog.models.find(
      (m) => modelMatches(m, selection),
    );
  const [picker, setPicker] = useState<HTMLElement | null>(null),
    // The picker stays on the page while it fades out after closing.
    [pickerShown, setPickerShown] = useState(false),
    [context, setContext] = useState<HTMLElement | null>(null),
    [showCatalog, setShowCatalog] = useState<false | "models" | "providers" | "versions">(
      false,
    ),
    [busy, setBusy] = useState(false),
    [expanded, setExpanded] = useState((!conversation && !floating && !imagine?.compact) || !!edit),
    [dragging, setDragging] = useState<"files" | "chat" | "artifact" | "chat-refused" | null>(null);
  const [slash, setSlash] = useState<string | null>(null);
  const commandKeys = useRef<((e: React.KeyboardEvent) => boolean) | null>(null);
  useEffect(() => { setSlash(null); setContext(null); }, [key]);
  const mentions = useRef<HTMLDivElement>(null);
  // Opening the picker is looking: limits older than five minutes are read again.
  useEffect(() => {
    if (picker) void client.request({ method: "usage.refresh" }).catch(() => {});
  }, [picker, client]);
  useDragEndReset(dragging !== null, () => {
    depth.current = 0;
    setDragging(null);
  });
  const [editing, setEditing] = useState<PendingMessage | null>(null);
  /**
   * A queued row of another Computer's chat edited from its page or an «Apri» window: its artifacts
   * stay with the row there (that core keeps them on an edit from here and takes none), so they are
   * drawn read-only beside the field, never in the draft, never sent.
   */
  const keptArtifacts = editing && servesOtherComputer() ? (editing.artifacts ?? []) : [];
  useEffect(() => {
    if (edit) return;
    const take = (target: string) => {
      const message = target === key ? fills.get(target) : undefined;
      if (!message) return;
      // Held by its gesture's round trip: the message waits for the field (stage 3).
      if (toOther && isLocked(key)) return;
      fills.delete(target);
      const current = latest.current;
      update({
        text: !message.text
          ? current.text
          : current.text.trim()
            ? `${current.text.replace(/\s+$/, "")}\n\n${message.text}`
            : message.text,
        files: [
          ...current.files,
          ...message.files
            .filter((f) => !current.files.some((g) => g.id === f.id))
            .map((f) => ({ ...f })),
        ],
        chats: withChats(current.chats, message.chats, conversation?.id),
        artifacts: mergeDraftArtifacts(current.artifacts, message.artifacts),
      });
      // The message comes back whole but for the artifacts beyond the cap: kept up to it, and said.
      const over = artifactsOver(current.artifacts, message.artifacts);
      if (over) client.error.set(artifactsLeftOut(over));
      input.current?.focus();
    };
    take(key);
    fillListeners.add(take);
    return () => {
      fillListeners.delete(take);
    };
  }, [key, lockedNow]);
  // «Allega alla chat» from a gallery in this page (Artefatti v3): this chat's composer takes it as a
  // drop (a new chat's, the request naming none). Never in a page or an «Apri» window serving another
  // Computer (whose core refuses artifacts from here), on Immagini or in an edit.
  const attachedConversation = conversation?.id;
  useEffect(() => {
    if (edit || imagine || toOther || servesOtherComputer()) return;
    return onAttachArtifactRequest(
      (id) => (id ? id === attachedConversation : !attachedConversation),
      (ref) => {
        const verdict = judgeArtifactDrop({ ref, current: latest.current.artifacts, remote: false });
        if (verdict.kind === "refuse") return client.error.set(verdict.words);
        if (verdict.kind === "attach") owner.update((now: Draft) => ({ artifacts: mergeDraftArtifacts(now.artifacts, [ref]) }));
      },
    );
  }, [key, attachedConversation, !!edit, !!imagine, toOther, owner, client]);
  /** The stash panel's anchor, the textarea, while it is open. */
  const [stashAnchor, setStashAnchor] = useState<HTMLElement | null>(null);
  const stashing = useRef(false);
  /** The end of the new chat's bar, on the page or floating: the stash's pill goes there. */
  const [tray, setTray] = useState<HTMLElement | null>(null);
  const beforeEdit = useRef<Draft | null>(null);
  const dispatch = useRef<{ draft: Draft; id: string } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null),
    composer = useRef<HTMLDivElement>(null),
    modelButton = useRef<HTMLButtonElement>(null),
    /** The model button's width when the composer was last one line (its rows' sizing). */
    lineButton = useRef<number | null>(null),
    fileInput = useRef<HTMLInputElement>(null),
    pending = useRef(new Map<string, AbortController>()),
    touched = useRef(!!conversation || drafts.has(key)),
    depth = useRef(0),
    // ⇧⌘V / Ctrl+Shift+V: the next paste stays text, however long.
    rawPaste = useRef(0);
  useLayoutEffect(() => {
    if (!SIDE_COMPOSER || edit || imagine) return;
    const commit = (text: string, mark?: DraftMark) => {
      const field = input.current;
      if (busy || field?.readOnly) return "read-only";
      const value = latest.current.text;
      const [start, end] = committedRange(value, mark, field?.selectionStart ?? value.length, field?.selectionEnd ?? value.length);
      flushSync(() => update({ text: value.slice(0, start) + text + value.slice(end) }));
      field?.setSelectionRange(start + text.length, start + text.length);
    };
    draftEditors.set(key, commit);
    return () => { if (draftEditors.get(key) === commit) draftEditors.delete(key); };
  }, [key, !!edit, !!imagine, busy]);
  useLayoutEffect(() => {
    if (focusInput) input.current?.focus({ preventScroll: true });
  }, [focusInput]);
  // How the last press of the round button came: a pointer's click (detail 1 or more), or the
  // keyboard activating it (detail 0), read by `sendHeld` as the form submits.
  const submitVia = useRef<"pointer" | "keyboard" | undefined>(undefined);
  // Another Computer's page inside this Mac's window (P5, inWindow.ts `undelivered`): its sends go
  // through the queue and what its door did not deliver is said; this Mac's pages: none.
  const otherPage = inOtherWindow() ? { undelivered: (e: unknown) => undelivered(e, otherComputer(), { resent: true }) } : null;
  // A send from the KEYBOARD held while a permission waits in this chat, in another Computer's
  // page inside this Mac's window (inWindow.ts `keyboardSendHeld`), judged where the send is about
  // to happen, with the state of that moment: Return in the field and the round button activated
  // from the keyboard are the keyboard's; a click is the pointer's, and sends. Said, and true.
  // How the send now under way came (read once, at its entrance: `again` asks once more after a
  // wait, with the provenance it read then). The approvals are read as they are at that instant
  // (the store, not this render's), so a permission raised while the send waited for a model's pick
  // holds it (the eleventh reading). The limit, declared: the page judges with what it knows the
  // instant it sends; a permission the other Computer raises while the message is on its way is that
  // Computer's core's (the message goes to its queue and never decides the permission).
  // And once the send's first request has left (`queue.add`), the send completes as it was meant
  // when Return was pressed, including the id of the turn to steer. The hold is for a Return pressed
  // WHILE a permission shows, not for a permission that appears after the person has sent (the
  // twelfth reading: a second finding in this hold, so it is declared and not extended).
  const heldVia = useRef<"pointer" | "keyboard">("pointer");
  const sendHeld = (event?: FormEvent, again = false) => {
    if (!again) {
      heldVia.current = event && "key" in event ? "keyboard" : submitVia.current ?? (event ? "keyboard" : "pointer");
      submitVia.current = undefined;
    }
    if (heldVia.current === "pointer" || !keyboardSendHeld(client.approvals.get(), conversation?.id)) return false;
    client.error.set(KEYBOARD_SEND_HELD);
    return true;
  };
  // No turn, but chats its agent started still work (Orchestra): Stop ends them, as `run.cancel`
  // does for an idle chat. Read as a yes or no, so a push that changes nothing else redraws nothing.
  const chatsAtWork = useSyncExternalStore(footerData.executions.subscribe, () =>
    !!conversation &&
    footerData.executions.get().some((e) => e.conversationId === conversation.id && ownChatAtWork(e)),
  );
  /** The turn whose Stop this page asked for and has no answer of yet (`stopping`). */
  const [stopAsked, setStopAsked] = useState<string | null>(null);
  /** The Stop drawn again from the chat as it is now (a press refused because the chat moved on). */
  const [, redrawStop] = useState(0);
  const running = !!conversation?.runId,
    hasContent = !!draft.text.trim() || !!draft.files.length || !!draft.chats?.length || !!draft.artifacts?.length || keptArtifacts.length > 0,
    // The chat itself is idle: a message typed meanwhile is sent, and the button is Send. Wire 4:
    // the press names the chat's last turn as drawn (`lastTurnId`); none published, none armed.
    stoppingChats = !running && chatsAtWork && !hasContent && !!conversation?.lastTurnId,
    stoppable = (running || stoppingChats) && !edit,
    // A Stop under way: the turn is being stopped (`cancelling`, its run still there), or this
    // page asked for it and the answer has not come. The button says so and sends no second
    // `run.cancel` (S1 of the review of another Computer's chats; this Mac's chats alike). A
    // refused or lost Stop leaves it pressable again; the next turn is not touched.
    stopping = running && (conversation!.state === "cancelling" || stopAsked === conversation!.runId),
    loading = draft.files.some((f) => f.loading);
  /**
   * What the Stop drawn now names (wire 4, stage 3 point 7): one press stops what one press stopped
   * on the line before wire 4, each part by its own target: the run shown; or, the chat idle, the
   * chats it started (`orchestra.stopStarted`, never the chat itself) and the residual work the core
   * published as one turn's. None: the Stop is not armed, and says what it waits for.
   */
  const stopSubject = stoppable ? composerStop(conversation, { stoppingChats }) : undefined;
  const resumable =
    !edit &&
    !running &&
    !hasContent &&
    (conversation?.state === "interrupted" ||
      conversation?.state === "failed") &&
    !!conversation.resume;
  // A sent message edited in place, or a queued one, is not a draft to park.
  // Not in another Computer's page inside this Mac's window: the stash is that Computer's (inWindow.ts).
  const stashable = !simple && !edit && !editing && !imagine && !inOtherWindow();
  // The diagnostic provider has no permission modes to pick from.
  const permissioned = !simple && !edit && !imagine && selection.provider !== "demo" && pickerPermissionModes(selection.provider, catalog).length > 0;
  const voiceAccount = selection.provider === "codex" ? instanceId(selection) : "codex:default";
  const voiceEnabled = catalog.voiceAccounts?.[voiceAccount] ?? (voiceAccount === "codex:default" && catalog.voice);
  // A send asked for while dictating runs once the text is in: the latest submit.
  const sendNow = useRef<() => Promise<void>>(async () => {});
  sendNow.current = () => submit();
  // The dictation belongs to this composer's draft: leaving the chat while it
  // records puts the text in the draft, and a failure waits here to be retried.
  const voice = useVoiceRecorder({
    accountId: voiceAccount,
    client,
    cwd: realDirectory(cwd),
    key,
    inline: true,
    onText(text, intent) {
      // Committed now, so the caret can go after the text it just received
      // and a send sees it.
      const next = appendTranscript(latest.current.text, text);
      flushSync(() => update({ text: next }));
      const textarea = input.current;
      if (textarea) {
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        textarea.scrollTop = textarea.scrollHeight;
      }
      if (intent === "send") void sendNow.current();
      // Where the text went: appended last, so «Originale» knows its range.
      return text.trim() ? next.length - text.trim().length : undefined;
    },
    orphan: (text, owner) => fillComposer(owner, { text, files: [] }),
    // «Originale»: the words as said in place of the cleaned text, at its range
    // only, and only if the text there is still exactly the cleaned one.
    onSwap(from, to, at) {
      const current = latest.current.text;
      if (current.slice(at, at + from.length) !== from) return false;
      update({ text: current.slice(0, at) + to + current.slice(at + from.length) });
      return true;
    },
    text: draft.text,
  });
  // ChatGPT's transcription needs this chat's Codex login; another engine, its own (Settings › Voice).
  const engineReady = voice.engine === "codex" ? !!voiceEnabled : voice.engineStatus?.available !== false;
  const dictation = engineReady && !!client.transport.transcribe,
    // The strip is up from the click to the text: recording, then transcribing.
    dictating = voice.busy,
    // The capsule where the microphone was: recording, transcribing, closing on
    // the total, or holding a failure with its retry.
    capsule = dictating || voice.closing || voice.state === "failed" || !!voice.review,
    dictationTitle = dictation
      ? t("composer.composer.dictate")
      : voice.engine !== "codex"
        ? voice.engineStatus?.reason ?? t("composer.composer.dictationIsNotAvailableYet")
        : voiceEnabled === false
          ? t("composer.composer.dictationNeedsCodexSignedInWithChatGPT")
          : t("composer.composer.dictationIsNotAvailableYet");
  // The round button is the microphone on an empty composer; while dictating it
  // sends, once the text is there, and the strip's own stop only writes it.
  // The realtime voice of this chat: Codex's own (Codex chats with a ChatGPT login), or
  // a voice in front of the chat's agent, in chats of every provider (Settings › Voice).
  const call = useCell(voiceSession(client).state);
  const inCall = !!conversation && call.phase !== "idle" && call.conversationId === conversation.id;
  // A call on this chat owned by another window (the pill): only its end is here.
  const callElsewhere = !!conversation?.voice && !inCall;
  const voiceEngine = useCell(voiceSettings(client).state).realtime.engine;
  const engineStates = useCell(voiceEngines(client).state);
  useEffect(() => {
    void voiceSettings(client).load();
    // Every engine's state: a chat Codex cannot speak in is called with Grok, and a Bot with its own voice.
    void voiceEngines(client).load();
  }, [client, voiceEngine]);
  // The voice button shows on every chat and on the Bots as soon as one engine can speak there
  // (Voce & Chiamate 3.5): Codex's own voice in a Codex chat with its login, Grok in front of any agent.
  const callVoice = composerVoice({
    configured: voiceEngine,
    codexReady: selection.provider === "codex" && !!voiceEnabled && (!conversation || conversation.provider === "codex"),
    grokReady: !!engineStates?.find((e) => e.engine === "grok")?.available,
    group: !!conversation?.group,
  });
  const voiceReady = callVoice.ready;
  // On a Bot too: the waveform beside the microphone calls it (its own voice, the core's choice).
  const realtime = !edit && !editing && !imagine && voiceReady && !!navigator.mediaDevices;
  // The window's call, wherever it is held: while one is on, no other starts from here.
  const callUi = useCell(callStore(client).state);
  const callBusy = callUi.phase !== "idle" && callUi.phase !== "failed";
  // The waveform wears the Bot's own colour (bots/palette.ts), with the ink that reads on it; a chat's keeps the app's.
  const lightTheme = useLightTheme();
  const callFill = conversation?.bot && !conversation.group ? botFill(conversation.bot.color, conversation.bot.shape, lightTheme) : undefined;
  // Kept among other chats' footers: what is alive here pins it, so leaving the chat never
  // ends an upload, a dictation or a send; and leaving it closes what it had open, as a
  // press elsewhere would.
  const alive = loading || busy || voice.busy || inCall;
  useEffect(() => {
    if (!shared || edit) return;
    shared.alive(key, alive);
  }, [shared, key, alive]);
  useEffect(() => () => shared?.alive(key, false), [shared, key]);
  useEffect(() => {
    if (!shared || shared.active) return;
    setPicker(null);
    setContext(null);
    setStashAnchor(null);
    setShowCatalog(false);
  }, [shared?.active]);
  // Another Computer's page inside this Mac's window has no voice of that Computer's (inWindow.ts),
  // not even a call it holds in its own window: the round button stays the send.
  // In a call only words go (`sendToVoice`): what is attached alone offers no send.
  const action = !inOtherWindow() && (inCall || callElsewhere)
    ? !!draft.text.trim() && inCall && call.phase === "active"
      ? "voiceSend"
      : call.phase === "stopping" && inCall
        ? "voiceStopping"
        : "voiceEnd"
    : dictating
    ? "dictating"
    : editing
      ? hasContent
        ? "save"
        : "discard"
      : stoppable
        ? "stop"
        : hasContent
          ? "send"
          : resumable
            ? "resume"
            : realtime && call.phase === "idle" && !inOtherWindow()
              ? "voice"
              // Another Computer's page inside this Mac's window: its voice and dictation would
              // use that Computer's accounts (inWindow.ts); the round button is the send, idle.
              : inOtherWindow()
                ? "send"
                : "dictate";
  const round = {
    dictating: {
      label: t("composer.composer.stopAndSend"),
      title: t("composer.composer.stopDictationAndSendTheMessageAs"),
      icon: "send",
    },
    save: {
      label: t("composer.composer.updateQueuedMessage"),
      title: t("composer.composer.updateTheQueuedMessageInItsPlace"),
      icon: "send",
    },
    // The composer is the queued message while it is edited: emptied, it goes.
    discard: {
      label: t("chat.shared.deleteQueuedMessage"),
      title: t("composer.composer.deleteTheQueuedMessageEscKeepsIt"),
      icon: "cxTrash",
    },
    stop: stopping
      ? { label: t("composer.composer.stopping"), title: t("composer.composer.stopping"), icon: "stop" }
      : !stopSubject
      ? { label: stoppingChats ? t("composer.composer.stopStartedChats") : t("composer.composer.stopResponse"), title: STOP_WAITS, icon: "stop" }
      : stoppingChats
      ? { label: t("composer.composer.stopStartedChats"), title: t("composer.composer.stopTheChatsTheAgentStarted"), icon: "stop" }
      : { label: t("composer.composer.stopResponse"), title: t("composer.composer.stopResponse"), icon: "stop" },
    send: { label: t("composer.composer.sendMessage"), title: t("composer.composer.sendMessageLabel"), icon: "send" },
    resume: {
      label: t("composer.composer.resumeRun"),
      // A usage limit fails again until it resets: say when, without blocking.
      title:
        conversation?.resume?.failure?.resetAt !== undefined &&
        conversation.resume.failure.resetAt > Date.now()
          ? t("composer.composer.resumeInThePreviousProviderSession", { resetLabel: resetLabel(conversation.resume.failure.resetAt) })
          : t("composer.composer.resumeInThePreviousProviderSessionLabel"),
      icon: "play",
    },
    dictate: { label: t("composer.composer.startDictation"), title: dictationTitle, icon: "mic" },
    voice: conversation?.bot
      ? { label: t("composer.composer.call", { value: conversation.bot.name || t("composer.composer.theBot") }), title: callBusy ? t("composer.composer.aCallIsAlreadyInProgress") : t("composer.composer.call", { value: conversation.bot.name || t("composer.composer.theBot") }), icon: "wave" }
      : { label: t("composer.composer.startVoiceChat"), title: callBusy ? t("composer.composer.aCallIsAlreadyInProgress") : t("composer.composer.startVoiceChat"), icon: "wave" },
    voiceEnd: {
      label: call.phase === "starting" || conversation?.voice === "starting" ? t("composer.composer.cancelVoiceChat") : t("composer.composer.stopVoiceChat"),
      title: call.phase === "starting" || conversation?.voice === "starting" ? t("composer.composer.cancelVoiceChat") : t("composer.composer.stopVoiceChat"),
      icon: "close",
    },
    voiceSend: { label: t("composer.composer.sendToVoiceChat"), title: t("composer.composer.sendToVoiceChatLabel"), icon: "send" },
    voiceStopping: { label: t("composer.composer.closingVoiceChat"), title: t("composer.composer.closingVoiceChat"), icon: "close" },
  }[action];
  const startVoice = async () => {
    // The window's call (voice/callStore.ts): the floating pill shows it from this press, «Mi
    // collego…» first, and says what fails with a way out. On a chat, in the chat; on a Bot,
    // a call with the Bot; with no chat, a new one (in the folder chosen, or with no project).
    const engine = callVoice.engine ? { engine: callVoice.engine } : {};
    try {
      await callStore(client).start(
        conversation
          ? { conversationId: conversation.id, selection, mode: conversation.bot ? "bot" : "inline", ...engine }
          : { selection, ...(isNoProject(cwd) ? {} : { cwd }), ...engine },
        { onConversation: (id) => void onCreated(id) },
      );
    } catch {
      // Said on the pill (callStore.ts), or in this page's own notice when no page holds the pill.
    }
  };
  const endVoice = () => {
    if (inCall) void voiceSession(client).stop();
    else if (conversation)
      void client.request({ method: "voice.stop", conversationId: conversation.id }).catch((e) => client.error.set(String(e)));
  };
  const sendToVoice = async () => {
    const text = latest.current.text.trim();
    if (!text) return;
    try {
      await voiceSession(client).text(text);
      // Only the words go to the call: what is attached stays in the draft, to be sent after it.
      update({ text: "" });
    } catch (error) {
      client.error.set(String(error).replace(/^Error: /, ""));
    }
  };
  const finishEdit = () => {
    const previous = beforeEdit.current;
    beforeEdit.current = null;
    setEditing(null);
    // What was there before the edit comes back with the clear number it carries (stage 3, one fact):
    // a send or «Nuovo tentativo» since then makes its save refused, and the page reads again.
    // A draft kept without chats or artifacts (a new chat's, a written one) has none: the row's go.
    update(previous ? { ...previous, modes: previous.modes, chats: previous.chats ?? [], artifacts: previous.artifacts ?? [] } : { text: "", files: [], chats: [], artifacts: [], modes: undefined });
  };
  const choose = (s: ModelSelection) => {
    const next = pick(modelState(), s);
    touched.current = next.touched;
    update({ selection: next.selection });
    // A new chat takes it with its first message; an existing one through its own command.
    if (!conversation || edit) return;
    picked.current = next.picked;
    // One chain of picks: each configure goes after the previous one has answered, and the
    // chain's tail is the latest pick, which a message waits for (`submit`).
    const configure = () => client.request<Conversation>({ method: "conversation.configure", conversationId: conversation.id, ...s });
    const before = configuring.current;
    const request: Promise<boolean> = (before ? before.then(configure) : configure())
      .then((saved) => chatModelOf(saved) ?? null, (e) => { client.error.set(String(e)); return null; })
      .then((saved) => {
        if (configuring.current === request) {
          configuring.current = null;
          // What the chat saved (the real id), or, when it was refused, what it still runs on.
          const after = settled(modelState(), saved ?? chatNow.current);
          picked.current = after.picked;
          if (after.selection !== latest.current.selection) update({ selection: after.selection }, false, false);
        }
        return !!saved;
      });
    configuring.current = request;
  };
  useEffect(() => {
    void store.load();
  }, [store]);
  useLayoutEffect(() => {
    if (picker) setPickerShown(true);
  }, [picker]);
  useEffect(() => {
    void stash.load();
  }, [stash]);
  // Only a new chat has the bar, and it can mount after the composer.
  useLayoutEffect(() => {
    setTray(conversation || edit ? null : (composer.current?.closest(".new-agent-wrap, .floating-chat")?.querySelector<HTMLElement>(".fc-tray-end") ?? null));
  });
  // Editing a queued message takes the composer over, and the panel with it.
  useEffect(() => {
    if (!stashable) setStashAnchor(null);
  }, [stashable]);
  // The loadout's default is a new chat's: an existing chat keeps its own model, also
  // when its composer mounted before the chat's update arrived.
  useEffect(() => {
    const next = followLoadout(modelState(), !!conversation, store.defaultSelection());
    if (next.selection !== latest.current.selection) update({ selection: next.selection }, false, false);
  }, [loadout]);
  /**
   * An attached chat sits in the message's own line. A textarea holds only text,
   * so the mentions lie over it, on its padding, and its first line starts after
   * the last one (its indent, and its padding when they fill rows); the text
   * wraps under them on its own. When too little of the line is left, it starts
   * on the next.
   */
  const placeMentions = () => {
    const textarea = input.current,
      line = mentions.current?.firstElementChild as HTMLElement | null | undefined;
    if (!textarea) return;
    textarea.style.textIndent = "";
    textarea.style.paddingTop = "";
    const last = line?.lastElementChild;
    if (!line || !last) return;
    const style = getComputedStyle(textarea),
      left = parseFloat(style.paddingLeft),
      right = parseFloat(style.paddingRight),
      top = parseFloat(style.paddingTop),
      height = parseFloat(style.lineHeight) || 26;
    line.style.padding = `${top}px ${right}px 0 ${left}px`;
    line.style.fontSize = style.fontSize;
    line.style.lineHeight = style.lineHeight;
    line.style.fontWeight = style.fontWeight;
    mentions.current!.style.width = `${textarea.offsetWidth}px`;
    const from = line.getBoundingClientRect(),
      to = last.getBoundingClientRect();
    let indent = to.right - from.left - left + 6,
      below = to.top - from.top - top;
    if (textarea.clientWidth - left - right - indent < 72) {
      indent = 0;
      below += height;
    }
    textarea.style.textIndent = `${indent}px`;
    textarea.style.paddingTop = `${top + below}px`;
  };
  /** The mentions keep to the text field's box and scroll with its text. */
  const followMentions = () => {
    const textarea = input.current,
      over = mentions.current;
    if (!textarea || !over) return;
    over.style.left = `${textarea.offsetLeft}px`;
    over.style.top = `${textarea.offsetTop}px`;
    over.style.width = `${textarea.offsetWidth}px`;
    over.style.height = `${textarea.offsetHeight}px`;
    (over.firstElementChild as HTMLElement).style.transform = `translateY(${-textarea.scrollTop}px)`;
  };
  // The context ring, in the row before the model (ContextUsage.tsx).
  const ringed = !!conversation && !edit && !simple && !imagine;
  const gone = !simple && !imagine && modelGone(selection, conversation);
  const noProviders = !conversation && !simple && !imagine && !inOtherWindow() && modelRead === "read" && !catalog.models.some((m) => m.provider !== "demo");
  // The command behind the chosen provider's models has a newer version: a dot on the model button,
  // and the picker says what to do. On this computer only: another Computer's commands are its own.
  const cliVersions = useCell(providerUpdates(client).versions);
  useEffect(() => {
    if (!inOtherWindow()) providerUpdates(client).load();
  }, [client]);
  const behind = !inOtherWindow() && !noProviders && cliBehind(cliVersions?.versions, selection.provider);
  const labelParts = modelLabelParts(selection, model, gone, noProviders);
  // How much of the model's label the row has room for (modelFit.ts). Found before the
  // field's own sizing below, which reads the button's width to decide the composer's rows.
  const goal = !edit && !imagine ? visibleGoal(conversation?.goal) : undefined;
  const fieldPlaceholder =
    // Emptied while it edits a queued message: what ↵ and Esc do now.
    editing ? t("composer.composer.emptyDeletesTheQueuedMessageEscKeeps") :
    imagine ? imagine.placeholder :
    // An imported chat still being written takes no turn yet: the composer says so before a send is refused.
    importPlaceholder(conversation) ??
    goalPlaceholder(draft.modes) ??
    (reply ? t("composer.composer.reply") : simple ? t("composer.composer.writeTo", { value: conversation?.bot?.name || t("composer.composer.newBot") }) : conversation
      ? t("composer.composer.sendFollowUp")
      : t("composer.composer.planBuildForSkillsForContext"));
  const rowStep = useModelFit({
    composer,
    button: modelButton,
    parts: labelParts,
    placeholder: fieldPlaceholder,
    expanded: expanded || !!reply,
    permission: permissioned,
    micMayAppear:
      !hasContent && !stoppable && !resumable && action !== "voice" && !inCall && !callElsewhere && !capsule && !inOtherWindow(),
    // Immagini's button is its logo alone; an open picker keeps its anchor where it is.
    disabled: simple || !!imagine,
    frozen: !!picker,
    key: [
      draft.modes?.join(","),
      labelParts.name,
      labelParts.effort,
      labelParts.account,
      selection.fast,
      permissioned,
      ringed,
      // The stash's pill, with its count's digits (StashPill below).
      stashable && !tray && stashed.length,
      inCall || callElsewhere,
      capsule,
      floating,
    ].join("|"),
  });
  useLayoutEffect(() => {
    const el = composer.current,
      textarea = input.current;
    if (!el || !textarea) return;
    const size = () => {
      placeMentions();
      if (edit) {
        // The virtual timeline compensates its own scroll; only fit the text.
        setExpanded(true);
        const scroll = textarea.scrollTop;
        textarea.style.height = "0px";
        const natural = textarea.scrollHeight;
        textarea.style.height = `${Math.min(EDIT_MAX_HEIGHT, natural)}px`;
        textarea.style.overflowY =
          natural > EDIT_MAX_HEIGHT ? "auto" : "hidden";
        textarea.scrollTop = scroll;
        followMentions();
        return;
      }
      // In the composer surface the timeline is the shell's, which places it above this
      // footer from the height the page reports: nothing here moves it.
      const timeline = shared
        ? null
        : el.closest(".leaf")?.querySelector<HTMLElement>(".chat-scroll");
      const oldScroll = timeline?.scrollTop ?? 0;
      const followed =
        !!timeline &&
        timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight <
          100;
      const style = getComputedStyle(textarea),
        canvas = document.createElement("canvas"),
        measure = canvas.getContext("2d")!;
      measure.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      // The model button as the one line has it: on the controls' own row it may show more
      // of its label (modelFit.ts), which the line would not have room for.
      const button = modelButton.current?.getBoundingClientRect().width;
      if (!expanded && button) lineButton.current = button;
      const inline = Math.max(
        24,
        el.clientWidth -
          (el.querySelector(".composer-modes")?.getBoundingClientRect().width ?? 0) -
          20 -
          30 -
          30 -
          (simple ? 0 : (expanded ? lineButton.current : button) ?? button ?? 100) -
          (hasContent || running ? 32 : 0) -
          // The dictation capsule, wider than the microphone it replaces.
          (capsule ? 150 : 0) -
          // The permission icon's column and its gap.
          (permissioned ? 40 : 0) -
          30,
      );
      const grow =
        (!conversation && !floating && !imagine?.compact) ||
        draft.files.length > 0 ||
        !!draft.chats?.length ||
        !!draft.artifacts?.length ||
        draft.text.includes("\n") ||
        measure.measureText(draft.text).width > inline - 4;
      setExpanded(grow);
      const scroll = textarea.scrollTop;
      if (grow) {
        const minimum = draft.files.length ? 46 : 78,
          height = shared?.height ?? el.closest(".leaf")?.clientHeight ?? innerHeight,
          attachments = el.querySelector(".attachment-list")?.clientHeight ?? 0,
          max = Math.max(
            minimum,
            Math.min(288, Math.round(height * 0.43) - attachments - 100),
          );
        textarea.style.height = "0px";
        const natural = textarea.scrollHeight;
        textarea.style.height = `${Math.max(minimum, Math.min(max, natural))}px`;
        textarea.style.overflowY = natural > max ? "auto" : "hidden";
        textarea.scrollTop = scroll;
      } else {
        textarea.style.height = "30px";
        textarea.style.overflowY = "hidden";
      }
      followMentions();
      if (timeline)
        timeline.scrollTop = followed ? timeline.scrollHeight : oldScroll;
    };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(el);
    return () => observer.disconnect();
  }, [
    draft.text,
    draft.modes,
    draft.files,
    draft.chats,
    draft.artifacts,
    editing?.id,
    expanded,
    conversation?.id,
    picker,
    selection,
    hasContent,
    running,
    permissioned,
    capsule,
    shared?.height,
  ]);
  useEffect(() => {
    if (!edit) return;
    const textarea = input.current;
    if (textarea) {
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }
    // Menus, the catalog and previews are portalled outside the editor.
    const outside = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (
        composer.current?.contains(target) ||
        target.closest(
          ".menu,.runtime-catalog,.modal-backdrop,.attachment-lightbox,.model-picker-layer",
        )
      )
        return;
      edit.onClose();
    };
    const portals =
      ".menu,.runtime-catalog,.modal-backdrop,.attachment-lightbox,.model-picker-layer";
    // Registered before any popover opens, so an open one keeps its own Escape.
    const escape = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !e.isComposing &&
        !document.querySelector(portals)
      )
        edit.onClose();
    };
    // Outside the front-only rule: only a message edited in place (`edit`), never a footer's composer.
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [edit?.id]);
  useEffect(() => {
    const keyboard = (e: KeyboardEvent) => {
      if (
        (shared && !(shared.keys ?? shared.active)) ||
        simple ||
        e.isComposing ||
        showCatalog ||
        document.querySelector(".runtime-catalog")
      )
        return;
      // Shortcuts belong to the composer that holds focus.
      const focused = !!composer.current?.contains(document.activeElement);
      if (edit ? !focused : !!document.querySelector(".message-editor")) return;
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        setPicker((p) => (p ? null : modelButton.current));
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "e" &&
        model?.fastTier
      ) {
        e.preventDefault();
        choose({
          ...latest.current.selection,
          fast: !latest.current.selection.fast,
        });
      }
      if (e.altKey && /^[1-5]$/.test(e.key)) {
        const s = loadout.slots[Number(e.key) - 1];
        if (s) {
          e.preventDefault();
          choose(s);
        }
      }
    };
    // Outside the front-only rule: its first line returns when this footer is not in front (`shared.active`).
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  });
  // "Aggiungi alla chat" in the summary panel: the pull request arrives as a
  // file, taken as a long paste is, and the composer gets the focus.
  const incoming = useCell(composerFiles);
  useEffect(() => {
    if (!incoming || edit || incoming.key !== key) return;
    composerFiles.set(null);
    void addFiles([{ file: incoming.file }]);
    input.current?.focus();
  }, [incoming?.serial]);
  async function addFiles(sources: AttachSource[]) {
    // A lock holds the field (stage 3): the files dropped or pasted are added when it ends.
    if (toOther && isLocked(key)) return whenUnlocked(key, () => void addFiles(sources));
    if (busy) return;
    for (const source of sources) {
      const file = source.file;
      if ((simple || imagine) && !/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
        client.error.set(imagine ? t("composer.composer.youCanUsePNGJPEGGIFOr") : t("chat.shared.youCanAttachPNGJPEGGIFOr"));
        continue;
      }
      const current = latest.current.files,
        fingerprint = `${file.name}:${file.size}:${file.lastModified}`;
      if (current.some((f) => f.fingerprint === fingerprint)) continue;
      if (current.length >= MAX_ATTACHMENTS) {
        client.error.set(t("composer.composer.youCanAttachUpToFiles", { MAX_ATTACHMENTS }));
        break;
      }
      if (
        file.size > MAX_ATTACHMENT_BYTES ||
        totalSize(current) + file.size > MAX_MESSAGE_ATTACHMENT_BYTES
      ) {
        client.error.set(ATTACHMENT_LIMITS);
        continue;
      }
      const id = crypto.randomUUID(),
        controller = new AbortController();
      pending.current.set(id, controller);
      // On the key's field as it is now (stage 3: possibly another mounted field of the key).
      update((now) => ({
        files: [
          ...now.files,
          {
            id,
            name: file.name,
            size: file.size,
            type: file.type,
            loading: true,
            fingerprint,
          },
        ],
      }), true);
      try {
        const attachment = await storeSource(client, source, controller.signal);
        // Images too large for a provider get their provider-sized copy now.
        await prepareInline(client, attachment, file, controller.signal);
        // On the field as it is when this lands (a lock defers it, stage 3: computed then).
        update((now) => ({
          files: now.files.map((f) =>
            f.id === id ? { ...attachment, fingerprint } : f,
          ),
        }), true);
      } catch (error) {
        update((now) => ({ files: now.files.filter((f) => f.id !== id) }), true);
        if (!controller.signal.aborted)
          client.error.set(error instanceof Error ? error.message : String(error));
      } finally {
        pending.current.delete(id);
      }
    }
  }
  /**
   * The Stop of the work this composer shows, with the subject drawn with it (wire 4): the chats it
   * started by `orchestra.stopStarted` (never the chat itself: on a chat another chat started,
   * `orchestra.stop` would stop it too), and the run shown or a turn's residual work by
   * `run.cancel`; none, nothing is sent. Its answer is said when it is not «requested». Declared
   * (the core's owner): the press before wire 4 also cancelled the chat's admissions by
   * resemblance; on wire 4 an admission is stopped only by its own named target.
   */
  function stopShown(subject: ComposerStop | undefined, run: string | null) {
    if (!subject || !conversation) return;
    const id = conversation.id;
    // The chat's last turn as the control was drawn (the subject is the drawn one), never as it is
    // at the press: a chat that moved on since refuses it, stops nothing, and the control is drawn again.
    if (subject.children)
      void client
        .request({ method: "orchestra.stopStarted", conversationId: id, turnId: subject.children.turnId })
        .catch((e) => {
          if (chatMovedOn(e)) {
            client.error.set(STOP_CHANGED);
            redrawStop((n) => n + 1);
            return;
          }
          client.error.set(undelivered(e, otherComputer(), { resent: false, gesture: t("composer.composer.stopRequest") }) ?? String(e));
        });
    const target = subject.target;
    if (!target) return;
    if (run) setStopAsked(run);
    void client
      .request<StopAnswer>({ method: "run.cancel", conversationId: id, target })
      .then((answer) => {
        if (answer?.stop === "gone" || answer?.stop === "unavailable") {
          setStopAsked((asked) => (asked === run ? null : asked));
          client.error.set(stopAnswerLine(answer));
        }
      })
      .catch((e) => {
        // Not received, or not known: pressable again, and said.
        setStopAsked((asked) => (asked === run ? null : asked));
        client.error.set(undelivered(e, otherComputer(), { resent: false, gesture: t("composer.composer.stopRequest") }) ?? String(e));
      });
  }
  /**
   * A Return in a page of another Computer inside this window (stage 3, the cut, version 2). It never
   * waits: the state is read at this instant, and anything unresolved refuses it on the spot with its
   * line (nothing is kept to act later). Something sendable in the field and no attempt: a NEW send,
   * `begin` under its own grant, the key locked for the round trip. Nothing sendable and an attempt held
   * with no sender: `claim`, the owner's «riapro e premo Invio». Something in the field and an attempt
   * held: refused, pointing at the row. The store reading or unavailable NEVER falls through to an
   * ordinary send. True when it took the Return: in such a page always, but for a queued row being
   * edited (the installed line's own edit) and a sent message edited in place (to the chat's field).
   */
  async function sendToOther(_event: FormEvent | undefined): Promise<boolean> {
    // A sent message edited in place, in such a page: it goes to the chat's own field, where its
    // Return is that field's (one owner of a draft).
    if (edit && conversation && ARBITER) {
      fillComposer(conversation.id, { text: latest.current.text, files: latest.current.files.filter((f) => !f.loading), chats: latest.current.chats });
      edit.onClose(false);
      return true;
    }
    if (!toOther) return false;
    const name = otherComputer();
    const say = sayReturn;
    // A lock holds the key: nothing else starts, a queued row's edit included, and the Return SAYS it
    // was not taken (never in silence).
    if (isLocked(key)) return say("notTaken"), true;
    if (editing) return false;
    const arbiter = attemptsNow();
    if (arbiter.state !== "open") {
      say(arbiter.state === "reading" ? "reading" : arbiter.reason ?? "unavailable");
      return true;
    }
    // How this gesture came (keyboard or pointer), as `sendHeld` read it at the entry: the permission
    // guard asks again with it right before the first effect on the other Computer.
    const via = heldVia.current;
    const held = arbiter.attempts[key];
    const field = latest.current;
    const sendable = !!field.text.trim() || field.files.length > 0 || !!field.chats?.length;
    if (!sendable) {
      if (held && !held.sending) void completeHeld(held.attempt.attemptId, via);
      return true;
    }
    if (held) {
      say("held");
      return true;
    }
    // A NEW send: everything resolved at this instant, or refused here.
    if (field.files.some((f) => f.loading)) return say("uploading"), true;
    // The models not read yet: refused and said, never held to go later (a Return here never waits).
    // A first read that FAILED is said as such and tried again at once, so a Return a moment later can go.
    if (!store.isLoaded()) {
      const failed = store.readState.get() === "failed";
      if (failed) void store.retry();
      return say(failed ? "loadoutFailed" : "loadout"), true;
    }
    if (conversation && configuring.current) return say("pick"), true;
    // Delivery 2: the place the shell tells not confirmed yet, or no folder: held, said.
    const placeHeld = conversation ? null : place?.held();
    if (placeHeld) return client.error.set(placeHeldLine(placeHeld, name)), true;
    if (!conversation && !cwd) return say("destination"), true;
    // The Bot's open question this Return skips (as the requests are now), and what the Return means,
    // kept with it: «accoda» stays «accoda» at a recovery.
    const skip = inChatQuestions && conversation
      ? client.approvals.get().find((a) => a.conversationId === conversation.id && a.questions?.length)
      : undefined;
    const content: AttemptContent = {
      ...(conversation
        ? { conversationId: conversation.id }
        : {
            ...(isNoProject(cwd) ? { projectless: true } : { cwd }),
            // The page inside this window never sets a new chat's permission level (its door refuses it).
          }),
      text: field.text,
      ...(field.modes?.length ? { modes: field.modes } : {}),
      attachments: field.files.map(({ id, name, size, type }): Attachment => ({ id, name, size, type })),
      ...(field.chats?.length ? { chats: field.chats } : {}),
      ...(reply ? { replyTo: reply.itemId } : {}),
      selection: { ...field.selection },
      ...followUp(conversation, field.selection, !!skip, field.modes),
      computer: name,
    };
    const visit = conversation ? undefined : launcherVisit();
    const placeVisit = conversation ? undefined : place?.visit();
    void (async () => {
      // The Return names the clear number of the field's content (version 5: one fact, as a save does).
      const taken = await beginSend(key, content, typeof field.clear === "number" ? field.clear : clearNow(key));
      if (taken.kind === "refused") return say(taken.reason);
      if (taken.kind === "theirs") return say("theirs");
      // Made, but no longer this page's to send (a newer state said so): its row shows it held.
      if (taken.kind === "held") return;
      await runHeld(taken.grant, taken.attempt, via, skip, visit, placeVisit);
    })();
    return true;
  }
  /** Completing a held attempt (the empty-field Return, or the row's «Verifica e completa»): `claim`, then its run. */
  async function completeHeld(attemptId: string, via: "pointer" | "keyboard") {
    if (isLocked(key)) return sayReturn("notTaken");
    const visit = conversation ? undefined : launcherVisit();
    const placeVisit = conversation ? undefined : place?.visit();
    const taken = await claimHeld(key, attemptId);
    if (taken.kind === "refused") return sayReturn(taken.reason);
    if (taken.kind === "theirs") return sayReturn("claimed");
    if (taken.kind === "held") return;
    await runHeld(taken.grant, taken.attempt, via, undefined, visit, placeVisit);
  }
  /**
   * The run of an attempt under this page's live grant (surfaces/attempts.ts `dispatch`, outside this
   * component: it goes on if the field unmounts). Certain success: the launcher's chat opened, only for
   * the visit that made the gesture.
   */
  async function runHeld(grant: string, attempt: AttemptRecord, via: "pointer" | "keyboard", skip: Approval | undefined, visit: number | undefined, placeVisit?: number) {
    const end = await dispatchAttempt(grant, attempt, {
      client,
      queue,
      // P1, asked again right before the first effect: a permission that appeared keeps the attempt.
      held: () => via === "keyboard" && keyboardSendHeld(client.approvals.get(), attempt.content.conversationId),
      skip,
    });
    // Kept, not started, for a permission that appeared: its card says so («Non è partito: c'è un
    // permesso da decidere.»), so the page's line does not say it again (`sayReturn`'s rule).
    if (end.kind === "held") return;
    // Stopped before a step: this page no longer held its grant (version 4.2). What it knows: nothing
    // left if no step had gone, else the state on this Mac could not be updated.
    if (end.kind === "stopped") {
      const now = attemptsNow();
      return sayReturn(end.issued ? "finishLate" : now.state === "unavailable" ? now.reason ?? "unavailable" : "cancelled");
    }
    // Its end not recorded (late or refused): the grant is given up, the row shows its last known
    // state with its actions, and nothing is done as on a success, the new chat not opened either.
    if (end.recorded !== "ok") return sayReturn("finishLate");
    if (end.outcome.kind !== "done") return;
    if (reply) botReply(client).set(null);
    if (!attempt.content.conversationId) await onCreated(end.outcome.conversationId, visit, placeVisit);
  }
  /** «Nuovo tentativo», confirmed: only while this view's field is empty; the attempt's content becomes the typed draft in the arbiter's one write. */
  async function newAttemptFromRow(attemptId: string) {
    if (isLocked(key)) return sayReturn("notTaken");
    const field = latest.current;
    if (field.text.trim() || field.files.length || field.chats?.length) return sayReturn("draftNotEmpty");
    const forgot = await forgetHeld(key, attemptId, "draft");
    if (forgot.kind === "refused") return sayReturn(forgot.reason);
    // The draft given back is shown by the receipt itself, inside the key's lock, WITH its clear number
    // (one fact; `onDraftGiven` below): what the person did meanwhile is added after it.
  }
  /** «Dimentica», confirmed: the attempt let go on this Mac (what Studio may have stays there). */
  async function forgetFromRow(attemptId: string) {
    if (isLocked(key)) return sayReturn("notTaken");
    const forgot = await forgetHeld(key, attemptId, "nothing");
    if (forgot.kind === "refused") sayReturn(forgot.reason);
  }
  /**
   * Why a Return or a card's action did nothing, said in the page's one line, WITH THE ONE RULE OF THE
   * DUPLICATE (AttemptRow.tsx): what a card shows is said there alone. The store's card says the store
   * that does not open (its reasons, `RESETTABLE`), so that refusal is not said again here; and a send
   * kept for a permission is its attempt's card's state (`runHeld`). Any other reason is said as before
   * (a Return refused while an attempt is held says it and keeps the text: `held`, `theirs`).
   */
  function sayReturn(reason: string) {
    if (!RESETTABLE.has(reason)) client.error.set(returnLine(reason, otherComputer()));
  }
  async function submit(event?: FormEvent) {
    event?.preventDefault();
    // Another Computer's page with a permission waiting in this chat: the keyboard does not send
    // (`sendHeld`), before the draft or the queue is touched; the text stays, a click sends.
    if (sendHeld(event)) return;
    // Focus can still point at the old field for one frame after a Bot exchange covers it.
    if (event?.currentTarget?.closest?.("[inert]")) return;
    // One send at a time: another Return while this one is on its way does nothing.
    if (sending.current) return;
    sending.current = true;
    try {
    // The person's picks of a model come first, in their order: a message waits for the latest
    // (`choose`), and does not go at all when it failed (its error is shown). A voice chat's too.
    const picksDone = async () => {
      while (conversation && configuring.current) {
        const tail = configuring.current;
        if (!(await tail)) return false;
        if (configuring.current === tail) break;
      }
      return true;
    };
    if (inCall && call.phase === "active") {
      if (!(await picksDone())) return;
      // Asked again after every wait that comes before the send (`sendHeld`).
      if (sendHeld(event, true)) return;
      await sendToVoice();
      return;
    }
    // A page of another Computer inside this window: its Return goes by that Computer's arbiter, and
    // never waits (`sendToOther`); this Mac's pages, and «Apri», go on as before.
    if (await sendToOther(event)) return;
    // Enter while recording finishes the dictation into the text; only the
    // round button sends it.
    if (voice.busy) {
      if (voice.state === "recording") voice.toggle();
      return;
    }
    if (editing && !busy && !loading && !hasContent) {
      // Emptied while edited: the queued message is deleted.
      setBusy(true);
      try {
        await queue.remove(
          queuedMessages.find((m) => m.id === editing.id) ?? editing,
        );
        finishEdit();
      } finally {
        setBusy(false);
      }
      return;
    }
    if (imagine) {
      if (busy || loading || !hasContent) return;
      const snapshot = latest.current;
      // Emptied as it goes, as on grok.com; given back if the generator refuses it.
      update({ text: "", files: [], chats: [], artifacts: [], modes: undefined });
      setBusy(true);
      try {
        await imagine.onGenerate(
          snapshot.text,
          snapshot.files.map(({ id, name, size, type }): Attachment => ({ id, name, size, type })),
        );
      } catch (error) {
        if (!latest.current.text && !latest.current.files.length) update({ text: snapshot.text, files: snapshot.files });
        client.error.set(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(false);
      }
      return;
    }
    // Delivery 2, this Mac's new chat with a place the shell tells: held while not confirmed, said.
    if (!conversation && place && !busy && !loading && hasContent) {
      const held = place.held();
      if (held) return client.error.set(placeHeldLine(held, null));
    }
    const placeVisit = conversation ? undefined : place?.visit();
    if (busy || loading || !hasContent || !cwd) return;
    if (!(await picksDone())) return;
    if (sendHeld(event, true)) return;
    const snapshot = latest.current,
      attachments = snapshot.files.map(
        ({ id, name, size, type }): Attachment => ({ id, name, size, type }),
      );
    // Another Computer's page (P5): an existing chat is written to through its queue even when it
    // is not working, the same id for the same draft, so a send pressed again after the link
    // dropped never makes a second turn (packages/core/src/outbox.ts: `queue.add` by id, `queue.send`
    // of one sent).
    const throughQueue = !!otherPage && !!conversation && !running && !editing;
    if (editing || (running && conversation) || throughQueue) {
      setBusy(true);
      try {
        const message = {
          text: snapshot.text,
          attachments,
          chats: snapshot.chats,
          ...(snapshot.artifacts?.length ? { artifacts: snapshot.artifacts.map(wellFormedReference) } : {}),
          selection: { ...snapshot.selection },
          ...(snapshot.modes?.length ? { modes: snapshot.modes } : {}),
        };
        if (editing) {
          // The latest revision: the row may have moved while it was edited.
          await queue.edit(
            queuedMessages.find((m) => m.id === editing.id) ?? editing,
            message,
          );
          finishEdit();
        } else {
          // In the Bot chat a message typed past an open question ignores it:
          // the question closes as skipped and the text goes into the same turn.
          const ignored = inChatQuestions
            ? approvals.find(
                (a) => a.conversationId === conversation!.id && a.questions?.length,
              )
            : undefined;
          if (ignored) {
            await client.request({
              method: "approval.resolve",
              conversationId: ignored.conversationId,
              runId: ignored.runId,
              id: ignored.id,
              allow: true,
              answers: {},
              skipped: ignored.questions!.map((q) => q.id),
            });
            if (sendHeld(event, true)) return;
          }
          if (dispatch.current?.draft !== snapshot)
            dispatch.current = { draft: snapshot, id: crypto.randomUUID() };
          const delivery = followUp(conversation, snapshot.selection, !!ignored, snapshot.modes);
          if (delivery.mode === "steer" || throughQueue) queue.through.add(dispatch.current.id);
          const saved = await queue.add(conversation!.id, { ...message, replyTo: reply?.itemId }, dispatch.current.id);
          if (reply) botReply(client).set(null);
          dispatch.current = null;
          if (latest.current === snapshot) update({ text: "", files: [], chats: [], artifacts: [], modes: undefined });
          edit?.onClose(true);
          if (delivery.mode === "steer") await queue.send(saved, "steer", false, delivery.expectedRunId);
          // Another Computer's page: added, then sent from its queue there. A send that fails
          // there is said by the queue itself (queue.ts `send`, inWindow.ts `queuedNotSent`): the
          // message is in its queue, sent from it by the person once that Computer is back.
          else if (throughQueue) await queue.send(saved, "next_turn");
        }
      } catch (e) {
        // Not added: a later try on this draft must show in the queue.
        if (dispatch.current) queue.through.delete(dispatch.current.id);
        client.error.set(otherPage?.undelivered(e) ?? String(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    // Whether this send made its chat (another Computer's launcher says so when its first message
    // did not go: a new send makes a new chat, as on this Mac).
    let made = false;
    try {
      let c = conversation;
      if (!c) {
        // «Nuovo worktree» armed on the tray (ContextBar.tsx «•••»): made by the core now, with this
        // message, and never before; the branch is named after it (`nameHint`).
        const worktree = worktreeCreateFields(cwd, snapshot.text, worktreeDraftOf(cwd), inOtherWindow());
        c = await client.request<Conversation>({
          method: "conversation.create",
          // Without a project the core makes the chat's folder, named after this message.
          ...(isNoProject(cwd) ? { projectless: true, nameHint: snapshot.text } : { cwd, ...worktree }),
          provider: snapshot.selection.provider,
          providerInstanceId: snapshot.selection.providerInstanceId,
          // Another Computer's page never chooses that Computer's permission level (its door
          // refuses it, as `permissions.configure`): the chat starts at that Computer's default.
          ...(inOtherWindow() ? {} : { permissions: snapshot.permissions ?? permissionsAt(defaultPermissionLevel.get()) }),
        });
        // The chat (and its worktree) is made: the tray's switch goes off for the next new chat.
        if ("worktree" in worktree) clearWorktreeDraft(cwd);
        if (sendHeld(event, true)) return;
      }
      made = !conversation;
      await client.request({
        method: "run.start",
        conversationId: c.id,
        text: snapshot.text,
        ...(snapshot.modes?.length ? { modes: snapshot.modes } : {}),
        attachments: attachments.map((a) => a.id),
        ...(snapshot.chats?.length ? { chats: snapshot.chats.map(attachedChatOf) } : {}),
        ...(snapshot.artifacts?.length ? { artifacts: snapshot.artifacts.map(wellFormedReference) } : {}),
        // A selection only for the chat this message makes: an existing one runs on its own.
        ...(simple ? {} : messageSelection(snapshot.selection, !conversation)),
        ...(reply ? { replyTo: reply.itemId } : {}),
      });
      if (reply) botReply(client).set(null);
      // What was attached while the message went (a drop meanwhile) stays: only what it sent goes. In
      // this chat's draft; from a new chat's page, into the chat its message made.
      const left = leftAfterSend(latest.current, snapshot);
      update(conversation ? { text: "", modes: undefined, files: [], ...left } : { text: "", files: [], chats: [], artifacts: [], modes: undefined });
      edit?.onClose(true);
      if (!conversation) {
        keepDraft(key);
        // The chat's composer opens on the model the turn started with, not on
        // the default: the conversation's own update lands a frame later. It takes
        // what was attached on the new chat's page while its first message went.
        if (left.chats.length || left.artifacts.length) {
          const into = drafts.get(c.id) ?? { text: "", files: [], selection: { ...snapshot.selection } };
          keepDraft(c.id, { ...into, chats: withChats(into.chats, left.chats, c.id), artifacts: mergeDraftArtifacts(into.artifacts, left.artifacts) });
        } else if (!simple && !drafts.has(c.id))
          keepDraft(c.id, { text: "", files: [], selection: { ...snapshot.selection } });
        await onCreated(c.id, undefined, placeVisit);
      }
    } catch (error) {
      client.error.set(launcherUndelivered(error, otherComputer(), made) ?? String(error));
    } finally {
      setBusy(false);
    }
    } finally {
      sending.current = false;
    }
  }
  const closeStash = () => {
    setStashAnchor(null);
    input.current?.focus({ preventScroll: true });
  };
  /** ⌘S: parks the visible draft; on an empty composer, shows what is parked. */
  async function stashDraft() {
    if (!stashable) return;
    const snapshot = latest.current,
      ready = snapshot.files.filter((f) => !f.loading);
    if (!snapshot.text.trim() && !snapshot.files.length) {
      if (stashAnchor) closeStash();
      else setStashAnchor(input.current);
      return;
    }
    if (busy || stashing.current || voice.busy) return;
    if (!snapshot.text.trim() && !ready.length) {
      client.error.set(
        t("composer.composer.attachmentsAreStillUploadingTheresNothingTo"),
      );
      return;
    }
    stashing.current = true;
    try {
      await stash.add({
        id: crypto.randomUUID(),
        text: snapshot.text,
        ...(snapshot.modes?.length ? { modes: snapshot.modes } : {}),
        // A running upload has only a provisional ID, nothing on disk to point at.
        attachments: ready.map(({ id, name, size, type }) => ({
          id,
          name,
          size,
          type,
        })),
        ...(snapshot.chats?.length ? { chats: snapshot.chats } : {}),
        ...(snapshot.artifacts?.length ? { artifacts: snapshot.artifacts.map(wellFormedReference) } : {}),
        savedAt: Date.now(),
        conversationId: conversation?.id ?? null,
      });
    } catch (error) {
      client.error.set(String(error));
      return;
    } finally {
      stashing.current = false;
    }
    // Saved first, cleared after: a failed write has left the draft in place. A
    // draft that changed meanwhile is newer work, and stays too.
    const current = latest.current;
    if (
      current.text === snapshot.text &&
      sameFiles(current.files, snapshot.files)
    ) {
      for (const file of current.files)
        if (file.loading) pending.current.get(file.id)?.abort();
      update({ text: "", files: [], chats: [], artifacts: [], modes: undefined });
    }
    const dropped = snapshot.files.length - ready.length;
    if (dropped)
      client.error.set(
        dropped === 1
          ? t("composer.composer.1AttachmentWasStillUploadingAndWasnt")
          : t("composer.composer.attachmentsWereStillUploadingAndWerentSaved", { dropped }),
      );
  }
  /** Takes a prompt back, files and all, already uploaded. On a draft that is
   * already here it joins it rather than replacing it. */
  function restoreStash(id: string, missing: ReadonlySet<string>) {
    // A lock holds the field (stage 3): the prompt stays in the stash and comes back when the lock ends.
    if (toOther && isLocked(key)) return whenUnlocked(key, () => restoreStash(id, missing));
    const current = latest.current,
      entry = stash.entries.get().find((e) => e.id === id);
    // A send in flight empties the composer when it lands, taken prompt and all.
    if (!entry || busy) return;
    // A file the panel found gone would only fail the send: it stays behind.
    const kept = entry.attachments.filter((a) => !missing.has(a.id)),
      lost = entry.attachments.length - kept.length,
      files = [
        ...current.files,
        ...kept
          .filter((a) => !current.files.some((f) => f.id === a.id))
          .map((a) => ({ ...a })),
      ];
    // Checked before the take: a prompt that cannot come back stays in the stash.
    if (files.length > MAX_ATTACHMENTS)
      return client.error.set(t("composer.composer.youCanAttachUpToFiles", { MAX_ATTACHMENTS }));
    if (totalSize(files) > MAX_MESSAGE_ATTACHMENT_BYTES)
      return client.error.set(ATTACHMENT_LIMITS);
    if (artifactsOver(current.artifacts, entry.artifacts)) return client.error.set(MAX_ARTIFACTS_REACHED);
    const taken = stash.take(id);
    if (!taken) return;
    // On the key's field as it is when this is done (stage 3: a lock defers it; another mounted field of
    // the key may show it by then).
    flushSync(() =>
      update((now) => ({
        text: !now.text.trim()
          ? taken.text
          : !taken.text.trim()
            ? now.text
            : `${now.text.trimEnd()}\n\n${taken.text}`,
        files: [...now.files, ...kept.filter((a) => !now.files.some((f) => f.id === a.id)).map((a) => ({ ...a }))],
        chats: withChats(now.chats, taken.chats, conversation?.id),
        modes: [...new Set([...(now.modes ?? []), ...(taken.modes ?? [])])],
        artifacts: mergeDraftArtifacts(now.artifacts, taken.artifacts),
      })),
    );
    setStashAnchor(null);
    if (lost)
      client.error.set(
        lost === 1
          ? t("composer.composer.1AttachmentWasNoLongerOnDisk")
          : t("composer.composer.attachmentsWereNoLongerOnDiskAnd", { lost }),
      );
    const textarea = input.current;
    if (!textarea) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    textarea.scrollTop = textarea.scrollHeight;
  }
  // A chat of this Mac dropped on another Computer's page would carry its id there: not offered
  // (no drop promise, no preventDefault; the helper's table refuses commands that attach chats: helper-table.ts).
  // An artifact (Artefatti v3) likewise, and also in the «Apri» window serving another Computer (its
  // core refuses artifacts from this Mac's windows: actor "remote"): a pointer for this Mac's chats
  // only, never a file to upload.
  const droppable = (data: DataTransfer) =>
    data.types.includes("Files") ||
    (isChatDrag(data) && !imagine && !inOtherWindow()) ||
    (isArtifactDrag(data) && !imagine && !servesOtherComputer());
  // Over another Computer's page a chat drag is refused (not accepted) while showing why in muted form;
  // an artifact drag over any page or window serving another Computer the same way.
  const refusedChatDrag = (data: DataTransfer) =>
    (isChatDrag(data) && !imagine && inOtherWindow()) || (isArtifactDrag(data) && !imagine && servesOtherComputer());
  const outbox = conversation ? (queued[conversation.id] ?? []) : [];
  const queuedMessages = steeringId ? outbox.filter((m) => m.id !== steeringId) : outbox;
  // Sent or deleted elsewhere while edited: what is typed stays, as a draft.
  useEffect(() => {
    if (editing && !queuedMessages.some((m) => m.id === editing.id)) {
      beforeEdit.current = null;
      setEditing(null);
    }
  }, [editing, queuedMessages]);
  const stashPill = stashable && stashed.length > 0 && (
    <StashPill
      count={stashed.length}
      open={!!stashAnchor}
      inTray={!!tray}
      onOpen={() => setStashAnchor(input.current)}
      onClose={closeStash}
    />
  );
  // A new chat with no level of its own starts at the one the welcome asked («Permessi predefiniti»,
  // onboarding/defaultPermissions.ts): on this Mac only, another Computer's chat is born at its own.
  const startLevel = useCell(defaultPermissionLevel);
  const startPermissions = conversation || inOtherWindow() ? undefined : permissionsAt(startLevel);
  const permissions = !simple && !edit && !imagine && <PermissionPicker
    key={`${conversation?.id ?? "new"}:${selection.provider}`}
    client={client} conversation={conversation} provider={selection.provider}
    // Another Computer's page inside this Mac's window: a chat that is there changes its level
    // (its door admits `permissions.configure`); its launcher's new chat is born at that
    // Computer's own level, so there the control is read only (inWindow.ts).
    draftPermissions={draft.permissions ?? startPermissions} disabled={busy || (inOtherWindow() && !conversation)}
    onDraftChange={(value) => update({ permissions: value })}
    onOpen={() => { setPicker(null); setContext(null); }}
  />;
  // The card of the store that does not open and the held attempt's card, above the composer's whole
  // block (AttemptRow.tsx): right above the form, or in the launcher's slot above its tray.
  const attemptCards = (unopenable || heldNow) && (
    <>
      {unopenable && (
        <StoreUnopenable
          name={otherComputer()}
          onStartAgain={() =>
            void startAgainFromEmpty().then((done) => {
              // Refused because the store opened meanwhile (another view's start again): the push redraws, nothing to say.
              // Still not opening for a reason its card shows: the card says it (`sayReturn`'s rule), nothing again here.
              const now = attemptsNow();
              if (done === "refused" && now.state === "unavailable" && !RESETTABLE.has(now.reason ?? "")) client.error.set(returnLine("unavailable", otherComputer()));
            })
          }
        />
      )}
      {heldNow && (
        <AttemptRow
          attempt={heldNow.attempt}
          sending={heldNow.sending}
          name={otherComputer()}
          fieldEmpty={!draft.text.trim() && !draft.files.length && !draft.chats?.length}
          // «Nuovo tentativo» only where its text can become a durable draft: the page that holds them.
          canNewAttempt={holdsDrafts()}
          onVerify={() => void completeHeld(heldNow.attempt.attemptId, "pointer")}
          onNewAttempt={() => void newAttemptFromRow(heldNow.attempt.attemptId)}
          onForget={() => void forgetFromRow(heldNow.attempt.attemptId)}
        />
      )}
    </>
  );
  // Keep the ordinary draft mounted while the question-specific composer is shown.
  // The Bot chat answers in place, so its composer stays.
  if (
    !edit &&
    !inChatQuestions &&
    approvals.some(
      (a) => a.conversationId === conversation?.id && a.questions?.length,
    )
  )
    return <div className="permission-footer">{permissions}</div>;
  return (
    <>
      {!edit && queuedMessages.length > 0 && conversation && (
        <SteeringQueue
          messages={queuedMessages}
          conversation={conversation}
          client={client}
          editingId={editing?.id}
          onEdit={(message) => {
            // Held by a gesture's round trip (stage 3): the edit does not begin, as no other change does.
            if (toOther && isLocked(key)) return;
            beforeEdit.current = latest.current;
            setEditing(message);
            update({
              text: message.text,
              modes: message.modes,
              files: message.attachments.map((a) => ({ ...a })),
              chats: message.chats,
              // Another Computer's row keeps its artifacts there (its core does not take them from
              // here): shown, not this field's to change or send (`keptArtifacts`).
              artifacts: servesOtherComputer() ? [] : message.artifacts,
              selection: { ...message.selection },
            });
            input.current?.focus();
          }}
        />
      )}
      <AttemptPlace slot={attemptSlot}>{attemptCards}</AttemptPlace>
      {goal && conversation && <GoalBanner key={goal.createdAt} client={client} conversationId={conversation.id} goal={goal} />}
      <form
        onSubmit={submit}
        className="composer-form"
        // On the form, not the window: the stash takes the draft this composer
        // shows. The panel is portalled, yet its keys bubble here too.
        onKeyDown={(e) => {
          if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
          if (e.key.toLowerCase() !== "s") return;
          // Whatever happens next, the page's own Save dialog never opens.
          e.preventDefault();
          if (!e.repeat && !e.nativeEvent.isComposing) void stashDraft();
        }}
        onDragEnter={(e) => {
          if (droppable(e.dataTransfer)) {
            e.preventDefault();
            depth.current++;
            setDragging(isChatDrag(e.dataTransfer) ? "chat" : isArtifactDrag(e.dataTransfer) ? "artifact" : "files");
          } else if (refusedChatDrag(e.dataTransfer)) {
            depth.current++;
            setDragging("chat-refused");
          }
        }}
        onDragOver={(e) => {
          if (droppable(e.dataTransfer)) e.preventDefault();
        }}
        onDragLeave={() => {
          if (--depth.current <= 0) {
            depth.current = 0;
            setDragging(null);
          }
        }}
        onDragEnd={() => {
          depth.current = 0;
          setDragging(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          depth.current = 0;
          setDragging(null);
          if (isChatDrag(e.dataTransfer)) {
            const chat = draggedChat(e.dataTransfer);
            const verdict = judgeChatDrop({
              chat,
              current: latest.current.chats,
              own: conversation?.id,
              imagine: Boolean(imagine),
              remote: inOtherWindow(),
            });
            if (verdict.kind === "refuse") return client.error.set(verdict.words);
            if (verdict.kind === "attach") {
              update((now) => ({ chats: withChats(now.chats, [chat!], conversation?.id) }));
              input.current?.focus();
            }
            return;
          }
          // An artifact attaches its pointer: never read as a file, never uploaded.
          if (isArtifactDrag(e.dataTransfer)) {
            const ref = draggedArtifact(e.dataTransfer);
            const verdict = judgeArtifactDrop({ ref, current: latest.current.artifacts, imagine: Boolean(imagine), remote: servesOtherComputer() });
            if (verdict.kind === "refuse") return client.error.set(verdict.words);
            if (verdict.kind === "attach") {
              update((now) => ({ artifacts: mergeDraftArtifacts(now.artifacts, [ref!]) }));
              input.current?.focus();
            }
            return;
          }
          const { sources, folders, unnamedFolders } = dropSources(
            e.dataTransfer,
          );
          if (folders.length && !simple)
            update((now) => ({ text: withPaths(now.text, folders) }));
          if (unnamedFolders || (folders.length && simple))
            client.error.set(
              t("composer.composer.foldersAreNotAttachedDropTheFiles"),
            );
          void addFiles(sources);
        }}
      >
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          accept={simple || imagine ? "image/png,image/jpeg,image/gif,image/webp" : undefined}
          aria-label={simple || imagine ? t("composer.composer.attachPhotos") : t("composer.composer.addFiles")}
          onChange={(e) => {
            void addFiles(
              [...(e.target.files ?? [])].map((file) => ({
                file,
                path: window.cadregaDesktop?.pathForFile?.(file) || undefined,
              })),
            );
            e.target.value = "";
          }}
        />
        {tray && stashPill && createPortal(stashPill, tray)}
        <div
          ref={composer}
          // The permission's label on the controls' own row, a step of the row's room (modelFit.ts).
          data-permission={permissioned ? rowStep.permission : undefined}
          className={`composer chat-composer ${edit ? "message-editor" : ""} ${floating ? "is-floating" : ""} ${conversation || floating ? "is-followup" : "is-home"} ${expanded || reply ? "is-expanded" : "is-compact"} ${reply ? "is-replying" : ""} ${capsule ? "has-dictation" : ""} ${draft.files.length || draft.artifacts?.length || keptArtifacts.length ? "has-attachments" : ""} ${(hasContent || stoppable || resumable || action === "voice" || capsule) && !inCall && !callElsewhere ? "has-secondary-mic" : ""} ${realtime && !inOtherWindow() ? "has-voice-pair" : ""} ${inCall || callElsewhere ? "has-voice-controls" : ""} ${permissioned ? "has-permissions" : ""} ${ringed ? "has-context" : ""} ${stashPill && !tray ? "has-stash" : ""} ${imagine ? `is-imagine is-imagine-${imagine.settings.mode}` : ""}`}
        >
          {reply && (
            <div className="composer-reply">
              <Icon name="replied" />
              <span title={reply.text}>{reply.text}</span>
              <button
                type="button"
                className="composer-reply-close"
                aria-label={t("composer.composer.dontReplyToThisMessage")}
                onClick={() => {
                  botReply(client).set(null);
                  input.current?.focus();
                }}
              >
                <Icon name="close" />
              </button>
            </div>
          )}
          <Attachments
            files={draft.files}
            client={client}
            onRemove={(id) => {
              pending.current.get(id)?.abort();
              update((now) => ({
                files: now.files.filter((f) => f.id !== id),
              }));
            }}
            // Artefatti v3: the artifacts beside the pictures, with the shape of the thing (ArtifactTile.tsx);
            // another Computer's queued row's own, read-only.
            after={
              <>
                {draft.artifacts?.map((artifact) => (
                  <ArtifactTile
                    key={artifactReferenceKey(artifact)}
                    client={client}
                    artifact={artifact}
                    place="composer"
                    onRemove={(target) => {
                      update((now) => ({ artifacts: removeDraftArtifact(now.artifacts, target) }));
                      input.current?.focus({ preventScroll: true });
                    }}
                  />
                ))}
                {keptArtifacts.map((artifact) => (
                  <ArtifactTile key={`kept:${artifactReferenceKey(artifact)}`} client={client} artifact={artifact} place="composer" kept />
                ))}
              </>
            }
          />
          {!!draft.chats?.length && (
            <div ref={mentions} className="composer-mentions">
              <div className="composer-mentions-line">
                {draft.chats.map((chat) => (
                  <ChatMention
                    key={chatReferenceKey(chat)}
                    chat={chat}
                    source={conversation?.id ?? key}
                    place="composer"
                    onRemove={(_id, target) => {
                      update((now) => ({ chats: removeDraftChat(now.chats, target) }));
                      input.current?.focus({ preventScroll: true });
                    }}
                  />
                ))}
              </div>
            </div>
          )}
          <textarea
            ref={input}
            data-field-chat={!edit && !imagine ? key : undefined}
            className={`composer-input ${conversation || floating ? "" : "new-prompt"}`}
            rows={1}
            aria-label={
              edit
                ? t("chat.shared.editMessage")
                : conversation
                  ? t("composer.composer.sendFollowUp")
                  : t("composer.composer.message")
            }
            // On one line, its longest reading the field holds (modelFit.ts): whole clauses, never a cut word.
            placeholder={rowStep.placeholder}
            spellCheck={false}
            // Read-only while a message goes (`busy`), never disabled: a field disabled with the
            // focus loses it, and enabled again does not get it back, so what was typed next went
            // nowhere (the typing check, 2026-11-17: the focus on the page's body after every
            // send). Read-only it keeps the focus and takes no text, as a disabled one took none.
            readOnly={busy || lockedNow}
            aria-busy={busy || undefined}
            value={draft.text}
            onSelect={(e) => {
              const field = e.currentTarget;
              if (slash !== null && (field.selectionStart !== field.selectionEnd || field.selectionStart !== slash.length + 1)) setSlash(null);
            }}
            // A locked field is read-only: a keystroke that still comes is not taken (the whole text it carries is the field's before the lock).
            onChange={(e) => {
              if (toOther && isLocked(key)) return;
              setSlash(slashQuery(e.target.value, e.target.selectionStart));
              update({ text: e.target.value });
            }}
            onKeyDownCapture={(e) => {
              if (!busy && !lockedNow && !context) commandKeys.current?.(e);
            }}
            onScroll={followMentions}
            onPaste={(e) => {
              // While a message goes the field takes nothing, as when it was disabled (read-only).
              if (busy) return e.preventDefault();
              // A lock holds the field (stage 3, read-only): its text is not taken, but the files on the
              // clipboard are taken NOW (the event's data ends with it) and added when the lock ends.
              if (lockedNow) {
                e.preventDefault();
                const sources = performance.now() - rawPaste.current < 1000 ? [] : clipboardSources(e.clipboardData);
                rawPaste.current = 0;
                if (sources.length) void addFiles(sources);
                return;
              }
              const raw = performance.now() - rawPaste.current < 1000;
              rawPaste.current = 0;
              const sources = raw ? [] : clipboardSources(e.clipboardData);
              if (sources.length) {
                e.preventDefault();
                void addFiles(sources);
                return;
              }
              // Long text travels as a file the agent reads, as in T3 Code.
              const text = e.clipboardData.getData("text/plain"),
                target = e.currentTarget,
                kept =
                  target.value.length -
                  (target.selectionEnd - target.selectionStart);
              if (
                !simple &&
                ((!raw && text.length >= PASTED_TEXT_FILE_CHARS) ||
                  kept + text.length > MAX_MESSAGE_CHARS)
              ) {
                e.preventDefault();
                void addFiles([
                  {
                    file: new File([text], pastedName(latest.current.files), {
                      type: "text/plain",
                    }),
                  },
                ]);
              }
            }}
            onKeyDown={(e) => {
              // While a message goes no key acts here, as when the field was disabled and got none:
              // read-only it still gets them (Escape during a queued edit's save ended the edit,
              // and its end, after the save, took the earlier draft away).
              if (busy) return;
              // A lock holds the field (stage 3): no key acts here but a fresh Return, which is told it was
              // not taken («Questo Invio non è stato preso…», as the button says it: `sendToOther`).
              if (lockedNow) {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!e.repeat) void submit(e);
                }
                return;
              }
              if (
                (e.metaKey || e.ctrlKey) &&
                e.shiftKey &&
                e.key.toLowerCase() === "v"
              )
                rawPaste.current = performance.now();
              // Before the first character is the last chat attached: it goes as a character would.
              if (
                e.key === "Backspace" &&
                !e.nativeEvent.isComposing &&
                !e.currentTarget.selectionEnd &&
                (latest.current.chats?.length || latest.current.artifacts?.length)
              ) {
                e.preventDefault();
                // The artifacts come after the chats in the line: the last one drawn goes first.
                if (latest.current.artifacts?.length) update({ artifacts: latest.current.artifacts.slice(0, -1) });
                else update({ chats: latest.current.chats!.slice(0, -1) });
                return;
              }
              // A queued message being edited stays as it was.
              if (e.key === "Escape" && editing && !e.nativeEvent.isComposing) {
                e.preventDefault();
                finishEdit();
                return;
              }
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                // Only a fresh press sends: a held Enter's auto-repeat never sends or
                // queues, so a text a dictation review has just put here waits for one.
                if (e.repeat) return;
                void submit(e);
              }
            }}
          />
          <div className="composer-controls">
            <button
              type="button"
              className="icon-button attachment-button"
              aria-label={simple ? t("composer.composer.attachPhotos") : imagine ? t("composer.composer.upload") : t("composer.composer.addContext")}
              aria-expanded={!!context}
              onClick={() => {
                if (simple || imagine || edit) { fileInput.current?.click(); return; }
                setPicker(null);
                setSlash(null);
                setContext((c) => (c ? null : composer.current));
              }}
            >
              <Icon name="plus" />
            </button>
            {/* Labelled after the + while the composer has rows; on one line the
                grid moves it to an icon between the model and the microphone. */}
            {permissions}
            {/* The context ring is in the row, before the model, as in Codex's
                floating chat; the chat column no longer has a row under it. On one
                line it stands just outside the model's pill; on the controls' own
                row it is a segment of that pill (shapes.css). */}
            {ringed && (
              <ContextUsage
                client={client}
                conversation={conversation}
                selection={selection}
                composer={composer}
              />
            )}
            {/* The model button: its label gives way part by part as the row narrows
                (modelFit.ts), and keeps its width while its picker is open, so the
                picker's anchor does not move under it. */}
            {!simple && imagine?.variant !== "edit" && (
              <ModelTrigger
                buttonRef={modelButton}
                selection={selection}
                model={model}
                gone={gone}
                noProviders={noProviders}
                cliBehind={behind}
                entries={providers}
                open={!!picker}
                fit={rowStep.fit}
                imagine={imagine ? { provider: imagine.selection.provider, modelLabel: imagine.modelLabel } : undefined}
                onClick={(e) => {
                  setContext(null);
                  setSlash(null);
                  setPicker((p) => (p ? null : e.currentTarget));
                }}
              />
            )}
            {/* In a chat the stash is the last segment of the model's pill. */}
            {!tray && stashPill}
            {!!draft.modes?.length && <ModeButtons modes={draft.modes} disabled={busy || lockedNow}
              remove={mode => { update({ modes: toggleMode(draft.modes, mode) }); input.current?.focus(); }}/>}
            {/* Grok Imagine's toolbar after our model, as the chat has its own. */}
            {imagine && (
              <span className="ig-controls ig-leading">
                <ImagineLeadingControls settings={imagine.settings} onChange={imagine.onSettings} variant={imagine.variant} editing={draft.files.length > 0} />
              </span>
            )}
            <span className="control-spacer" />
            {imagine && (
              <span className="ig-controls ig-trailing">
                <ImagineTrailingControls settings={imagine.settings} onChange={imagine.onSettings} variant={imagine.variant} editing={draft.files.length > 0} />
              </span>
            )}
            {(inCall || callElsewhere) && (
              <span className="voice-controls">
                <button
                  type="button"
                  className={`voice-control ${call.outMuted && inCall ? "is-muted-out" : ""}`}
                  disabled={!inCall || call.phase !== "active"}
                  aria-label={call.outMuted ? t("composer.composer.unmuteSpeakers") : t("composer.composer.muteSpeakers")}
                  title={call.outMuted ? t("composer.composer.unmuteSpeakers") : t("composer.composer.muteSpeakers")}
                  aria-pressed={call.outMuted}
                  onClick={() => voiceSession(client).toggleOut()}
                >
                  <Icon name={call.outMuted && inCall ? "speakerOff" : "speaker"} />
                </button>
                <button
                  type="button"
                  className={`voice-control ${call.micMuted && inCall ? "is-muted-mic" : ""}`}
                  disabled={!inCall || call.phase !== "active"}
                  aria-label={call.micMuted ? t("composer.composer.unmuteMicrophone") : t("composer.composer.muteMicrophone")}
                  title={call.micMuted ? t("composer.composer.unmuteMicrophone") : t("composer.composer.muteMicrophone")}
                  aria-pressed={call.micMuted}
                  onClick={() => voiceSession(client).toggleMic()}
                >
                  <Icon name={call.micMuted && inCall ? "micOff" : "mic"} />
                </button>
              </span>
            )}
            {capsule && (
              <DictationCapsule
                take={voice.take}
                info={voice.info}
                closing={voice.closing}
                onCancel={() => {
                  voice.cancel();
                  input.current?.focus();
                }}
                onStop={() => voice.finish("insert")}
                onRetry={voice.retry}
                onRetryWithChatGPT={voice.retryWithChatGPT}
                onDismiss={() => {
                  voice.dismiss();
                  input.current?.focus();
                }}
                engine={voice.engine}
                onSkipCleanup={voice.skipCleanup}
                onOriginal={() => {
                  voice.original();
                  input.current?.focus();
                }}
                onKeep={() => {
                  voice.keep();
                  input.current?.focus();
                }}
              />
            )}
            <button
              type="button"
              className="dictation-button"
              hidden={(!hasContent && !stoppable && !resumable && action !== "voice") || inCall || callElsewhere || capsule || inOtherWindow()}
              disabled={busy || !dictation}
              title={dictationTitle}
              aria-label={t("composer.composer.dictate")}
              onClick={voice.toggle}
            >
              <Icon name="mic" />
            </button>
            <button
              className={`submit-button ${action.startsWith("voice") ? "is-voice" : ""} ${action === "voice" ? "is-call" : ""}`}
              data-call-button={action === "voice" ? "" : undefined}
              data-tinted={action === "voice" && callFill ? "" : undefined}
              style={action === "voice" && callFill ? ({ "--call-fill": callFill, "--call-ink": inkOn(callFill) } as React.CSSProperties) : undefined}
              // Send, the run's Stop, «Ferma le chat avviate»: on another Computer's page they act only on a band
              // that has been still for a moment (surfaces/arming.ts; its anchor is the band).
              {...armControl}
              type={
                action === "save" || action === "discard" || action === "send" || action === "voiceSend" ? "submit" : "button"
              }
              aria-label={round.label}
              title={round.title}
              disabled={
                action === "voiceStopping"
                  ? true
                  : action === "voice"
                  ? busy || callBusy
                  : action === "voiceEnd" || action === "voiceSend"
                  ? busy
                  : action === "dictating"
                  ? // Once asked, the send waits for the text; it cannot be asked twice.
                    busy ||
                    (!cwd && !imagine) ||
                    voice.state === "starting" ||
                    (voice.state === "transcribing" && voice.info.intent === "send")
                  : action === "dictate"
                    ? busy || !dictation || voice.busy
                    : busy ||
                      loading ||
                      // One Stop per turn: once asked, it is under way (`stopping`).
                      (action === "stop" && stopping) ||
                      // Nothing named, nothing armed (wire 4).
                      (action === "stop" && !stopSubject) ||
                      // Nothing leaves while a transcript is still on its way.
                      ((action === "save" || action === "send") && voice.busy) ||
                      (action !== "discard" &&
                        !stoppable &&
                        !resumable &&
                        (!hasContent || (!cwd && !imagine)))
              }
              onClick={
                action === "voice"
                  ? () => void startVoice()
                  : action === "voiceEnd"
                  ? endVoice
                  : action === "dictating"
                  ? () => voice.finish("send")
                  : action === "dictate"
                  ? voice.toggle
                  : action === "stop"
                    ? () => stopShown(stopSubject, conversation!.runId ?? null)
                    : action === "resume"
                      ? async () => {
                          setBusy(true);
                          try {
                            await client.request({
                              method: "run.resume",
                              conversationId: conversation!.id,
                              turnId: conversation!.resume!.turnId,
                            });
                          } catch (error) {
                            client.error.set(String(error));
                          } finally {
                            setBusy(false);
                          }
                        }
                      : (e: React.MouseEvent) => {
                          // The form submits after this: how the press came (`sendHeld`).
                          submitVia.current = e.detail > 0 ? "pointer" : "keyboard";
                        }
              }
            >
              {action === "voiceStopping" || (action === "stop" && stopping) ? <span className="voice-spinner" aria-hidden="true" /> : <Icon name={round.icon} />}
            </button>
          </div>
          {dragging && (
            <div
              className={`composer-drop-overlay${dragging === "chat-refused" ? " is-refused" : ""}`}
              role={dragging === "chat-refused" ? "status" : undefined}
              data-drop-refused={dragging === "chat-refused" ? "1" : undefined}
            >
              <Icon name={dragging === "files" ? "upload" : dragging === "artifact" ? "artifacts" : "chatBubble"} />
              {dragging === "chat-refused"
                ? REMOTE_DROP_REFUSED
                : dragging === "chat"
                  ? t("composer.composer.dropToAttachChat")
                  : dragging === "artifact"
                    ? ARTIFACT_DROP_HINT
                    : t("composer.composer.dropFilesToAddContext")}
            </div>
          )}
        </div>
        {stashable && stashAnchor && composer.current && (
          <StashPanel
            client={client}
            entries={stashed}
            // Over the bar when there is one: its button stays in sight, and closes the panel.
            composer={tray?.closest<HTMLElement>(".fc-tray") ?? composer.current}
            anchor={stashAnchor}
            onRestore={restoreStash}
            onArchive={(id) => {
              stash.archive(id);
              // An emptied list has nothing left to show.
              if (!stash.entries.get().length) closeStash();
            }}
            onMove={(id, index) => stash.move(id, index)}
            onClose={() => setStashAnchor(null)}
          />
        )}
      </form>
      {imagine && picker && (
        <ImageModelMenu
          anchor={picker}
          models={imagine.models}
          selection={imagine.selection}
          onChange={imagine.onModel}
          onClose={() => setPicker(null)}
          onProviders={() => {
            setPicker(null);
            setShowCatalog("providers");
          }}
        />
      )}
      {!imagine && (picker || pickerShown) && modelButton.current && (
        <ModelPicker
          open={!!picker}
          anchor={picker ?? modelButton.current}
          models={catalog.models}
          entries={providers}
          accountColors={providerPrefs?.colors}
          selection={selection}
          onChange={choose}
          onClose={() => setPicker(null)}
          onExited={() => setPickerShown(false)}
          onCatalog={(section = "models") => {
            setPicker(null);
            setShowCatalog(section);
          }}
          placement={edit ? "below" : undefined}
          usage={usage}
          loaded={modelRead === "read"}
          client={client}
        />
      )}
      {!edit && !simple && !imagine && !busy && !lockedNow && composer.current &&
        (context || (slash !== null && slashQuery(draft.text, slash.length + 1) === slash)) && (
        <CommandMenu key={JSON.stringify([key, selection.provider, selection.providerInstanceId, selection.model, cwd, !!context])}
          client={client} selection={selection} conversation={conversation} cwd={realDirectory(cwd)}
          anchor={composer.current} slash={context ? null : slash} modes={draft.modes ?? []} keys={commandKeys}
          close={() => { setContext(null); setSlash(null); }}
          attach={() => { setContext(null); fileInput.current?.click(); }}
          pick={cmd => {
            const next = applyCommand(draft.text, draft.modes, cmd, !context);
            flushSync(() => { update(next); setSlash(null); setContext(null); });
            input.current?.focus();
            const caret = cmd.mode ? next.text.length : cmd.command.length + 1;
            input.current?.setSelectionRange(caret, caret);
          }}
        />
      )}
      {showCatalog && (
        <Settings
          client={client}
          initialSection={showCatalog === "versions" ? "providers" : showCatalog}
          // The picker's «a command is behind»: Settings › Provider on its Versioni tab.
          initialAddress={showCatalog === "versions" ? "providers/versioni" : undefined}
          onClose={() => setShowCatalog(false)}
          onChoose={choose}
        />
      )}
    </>
  );
}
