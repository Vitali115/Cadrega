import { subscribeLocale, t } from "./i18n";
import {
  attachedChatOf,
  chatReferenceKey,
  MAX_CHAT_ATTACHMENTS,
  sameChatReference,
  type ChatReference,
  type ChatReferenceResult,
  type ChatReferenceStatus,
  type SurfaceContext,
} from "@cadrega/contracts";

export { attachedChatOf, chatReferenceKey, MAX_CHAT_ATTACHMENTS, sameChatReference };

/**
 * Shown when a person drags or drops a chat on another Computer's composer (first cut: attach only on this Mac).
 * Must match `packages/contracts/src/fixtures/chat-drop.json` (`remote.words`, shared with `apps/shell/src/dnd.rs`);
 * kept inline so `packages/connect/src/helper-table.test.ts` adds no extra file to the composer graph, and locked to
 * the fixture by `chatReferences.test.tsx`.
 */
export let REMOTE_DROP_REFUSED = t("composer.chatReferences.youCanOnlyAttachChatsToMessages");
/** Shown when a person drops the same local chat onto its own composer. */
export let SELF_CHAT_DROP = t("composer.chatReferences.thisChatCanAlreadyReadItsOwn");
/** Shown when a message already carries MAX_CHAT_ATTACHMENTS chats. */
export let MAX_CHATS_REACHED = t("composer.chatReferences.youCanAttachUpToChatsTo", { MAX_CHAT_ATTACHMENTS });

/**
 * The current display name of a referenced chat's Computer: looked up by stable `pin` in
 * `surface.context.chatReferences.computers` (so a rename is reflected immediately), falling back
 * to `ref.computer.name` (when unpaired or before context arrives). Never matches by name.
 */
export function computerNameFor(
  ref: Pick<ChatReference, "computer">,
  context?: Pick<SurfaceContext, "chatReferences"> | null,
): string | null {
  if (!ref.computer) return null;
  const live = context?.chatReferences?.computers.find((c) => c.pin === ref.computer!.pin);
  if (live && live.name.trim()) return live.name;
  return ref.computer.name;
}

/**
 * Visible and VoiceOver label of an attached chat chip:
 * - local chat (no `computer`): `title` (identical to before pairing existed);
 * - chat of another Computer: `{title} · {computerName}` (never `<pin>/chat/<id>`).
 */
export function chatMentionLabel(
  ref: ChatReference,
  context?: Pick<SurfaceContext, "chatReferences"> | null,
): string {
  const computer = computerNameFor(ref, context);
  return computer ? `${ref.title} · ${computer}` : ref.title;
}

/** Human Italian status words shown on the clicked chip when opening a referenced chat does not open immediately. */
export function chatReferenceStatusWords(status: ChatReferenceStatus, computerName: string | null): string {
  switch (status) {
    case "opened":
      return "";
    case "unreachable":
      return computerName ? t("composer.chatReferences.isUnreachableRightNow", { computerName }) : t("composer.chatReferences.computerUnreachableRightNow");
    case "withdrawn":
      return t("composer.chatReferences.chatNoLongerAvailable");
    case "unpaired":
      return computerName ? t("composer.chatReferences.isNoLongerPaired", { computerName }) : t("composer.chatReferences.thisComputerIsNoLongerPaired");
    case "unconfirmed":
      return computerName ? t("composer.chatReferences.confirmPairingWith", { computerName }) : t("composer.chatReferences.confirmPairing");
    case "pending":
      return computerName ? t("composer.chatReferences.checkingOn", { computerName }) : t("composer.chatReferences.checking");
  }
}

/**
 * Merges `more` chats into `current` using `(computer?.pin ?? null, id)`:
 * - skips the message's own local chat (`sameChatReference(chat, { id: own })`), while ALLOWING a
 *   chat of another Computer that happens to share the same `id`;
 * - deduplicates by `sameChatReference` so the same `id` on two Computers produces two chips;
 * - caps at `MAX_CHAT_ATTACHMENTS` (8).
 */
export function mergeDraftChats(
  current: readonly ChatReference[] | undefined,
  more: readonly ChatReference[] | undefined,
  own: string | undefined,
): ChatReference[] {
  const chats = [...(current ?? [])];
  for (const chat of more ?? []) {
    if (own && sameChatReference(chat, { id: own })) continue;
    if (!chats.some((c) => sameChatReference(c, chat))) chats.push(chat);
  }
  return chats.slice(0, MAX_CHAT_ATTACHMENTS);
}

/** Removes ONLY the referenced chat matching `(computer?.pin ?? null, id)`. */
export function removeDraftChat(
  current: readonly ChatReference[] | undefined,
  target: Pick<ChatReference, "id" | "computer">,
): ChatReference[] | undefined {
  return current?.filter((c) => !sameChatReference(c, target));
}

export type ChatDropVerdict =
  | { kind: "ignore" }
  | { kind: "duplicate" }
  | { kind: "refuse"; words: string }
  | { kind: "attach"; chats: ChatReference[] };

/** Judges a dropped chat on a composer: accepted on this Mac (including `composer:side`), refused in words on another Computer's page. */
export function judgeChatDrop(input: {
  chat: ChatReference | null;
  current?: readonly ChatReference[];
  own?: string;
  imagine?: boolean;
  remote: boolean;
}): ChatDropVerdict {
  const { chat, current, own, imagine, remote } = input;
  if (!chat || imagine) return { kind: "ignore" };
  if (remote) return { kind: "refuse", words: REMOTE_DROP_REFUSED };
  if (own && sameChatReference(chat, { id: own })) return { kind: "refuse", words: SELF_CHAT_DROP };
  if ((current ?? []).some((c) => sameChatReference(c, chat))) return { kind: "duplicate" };
  if ((current?.length ?? 0) >= MAX_CHAT_ATTACHMENTS) return { kind: "refuse", words: MAX_CHATS_REACHED };
  return { kind: "attach", chats: mergeDraftChats(current, [chat], own) };
}

let lastRequestId = 0;
/** Monotonic positive safe integer for `OpenChatReference.requestId`. */
export function nextChatRefRequestId(): number {
  lastRequestId += 1;
  return lastRequestId;
}

export interface PendingChatRefOpen {
  requestId: number;
  source: string;
  exposure: number;
  ref: ChatReference;
}

/** True ONLY for the chip whose gesture sent `requestId` in `source` and `exposure` for `ref`. */
export function matchesChatReferenceResult(
  result: ChatReferenceResult | null | undefined,
  pending: PendingChatRefOpen | null,
  currentExposure?: number,
): result is ChatReferenceResult {
  if (!result || !pending) return false;
  if (currentExposure !== undefined && pending.exposure !== currentExposure) return false;
  return result.requestId === pending.requestId && result.source === pending.source && sameChatReference(result.ref, pending.ref);
}

/**
 * Opens a referenced chat chip via the shell's `OpenChatReference` request when the shell supplies
 * `surface.context.chatReferences` (carrying `ref`, `source`, `exposure`, `requestId`), falling back
 * to `fallbackOpen` for local chips outside the native shell.
 */
let bridge: Promise<typeof import("./surfaces/bridge")> | undefined;
export const hasShellBridge = () =>
  typeof window !== "undefined" && Boolean(window.cadregaDesktop?.shell);

export function openChatReference(input: {
  ref: ChatReference;
  source?: string;
  context?: Pick<SurfaceContext, "chatReferences"> | null;
  shellPresent?: boolean;
  send?: (request: {
    action: "OpenChatReference";
    ref: ChatReference;
    source: string;
    exposure: number;
    requestId: number;
  }) => Promise<unknown>;
  fallbackOpen?: (id: string) => void;
}): { kind: "requested"; pending: PendingChatRefOpen } | { kind: "fallback" } | { kind: "noop" } {
  const { ref, source, context, shellPresent = hasShellBridge(), fallbackOpen } = input;
  const exposure = context?.chatReferences?.exposure;
  if (shellPresent && source && typeof exposure === "number" && Number.isSafeInteger(exposure) && exposure >= 1) {
    const requestId = nextChatRefRequestId();
    const wireRef: ChatReference = {
      id: ref.id,
      title: ref.title,
      ...(ref.computer ? { computer: { pin: ref.computer.pin, name: ref.computer.name } } : {}),
    };
    const send =
      input.send ??
      (async (request) => {
        const { shell } = await (bridge ??= import("./surfaces/bridge"));
        return shell.request(request);
      });
    void send({ action: "OpenChatReference", ref: wireRef, source, exposure, requestId }).catch(() => {});
    return { kind: "requested", pending: { requestId, source, exposure, ref: wireRef } };
  }
  if (fallbackOpen && !ref.computer) {
    fallbackOpen(ref.id);
    return { kind: "fallback" };
  }
  return { kind: "noop" };
}

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  REMOTE_DROP_REFUSED = t("composer.chatReferences.youCanOnlyAttachChatsToMessages");
  SELF_CHAT_DROP = t("composer.chatReferences.thisChatCanAlreadyReadItsOwn");
  MAX_CHATS_REACHED = t("composer.chatReferences.youCanAttachUpToChatsTo", { MAX_CHAT_ATTACHMENTS });
});
