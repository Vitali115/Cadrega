import { useT } from "./i18n";
import { useEffect, useState } from "react";
import type { ChatReference, ChatReferenceStatus } from "@cadrega/contracts";
import { Icon, useCell } from "./ui";
import { surfaceContext } from "./surfaces/context";
import {
  chatMentionLabel,
  chatReferenceKey,
  chatReferenceStatusWords,
  computerNameFor,
  hasShellBridge,
  matchesChatReferenceResult,
  openChatReference,
  type PendingChatRefOpen,
} from "./chatReferences";
import "./chat-mention.css";

export type ChatMentionPlace = "composer" | "queue" | "message";

/**
 * A chat attached to a message, in the message's own line (as ChatGPT shows
 * one): its mark and its title, plus « · {computerName}» when the chat belongs
 * to another paired Computer (never `<pin>/chat/<id>`). A sent or queued
 * message chip opens it via `OpenChatReference` (or `onOpen` outside the native
 * shell), showing any non-opened status on THIS chip alone without moving front;
 * in a draft the mark takes it off by `(computer?.pin ?? null, id)`.
 */
export function ChatMention({
  chat,
  source,
  place,
  onOpen,
  onRemove,
}: {
  chat: ChatReference;
  source?: string;
  place?: ChatMentionPlace;
  onOpen?: (id: string) => void;
  onRemove?: (id: string, chat: ChatReference) => void;
}) {
  const t = useT();
  const context = useCell(surfaceContext);
  const [pending, setPending] = useState<PendingChatRefOpen | null>(null);
  const exposure = context.chatReferences?.exposure;
  const result = context.chatReferenceResult;

  // Clear per-chip result when the shell signals a visit change (null) or exposure changes.
  useEffect(() => {
    if (result === null) setPending(null);
  }, [result]);
  useEffect(() => {
    setPending(null);
  }, [exposure, source]);

  const computerName = computerNameFor(chat, context);
  const label = chatMentionLabel(chat, context);
  const chipKey = chatReferenceKey(chat);
  const chipPlace: ChatMentionPlace = place ?? (onRemove ? "composer" : "message");
  const activePending = pending && pending.exposure === exposure && pending.source === source ? pending : null;
  const matched = matchesChatReferenceResult(result, activePending, exposure) ? result : null;
  const chipState: "ready" | ChatReferenceStatus = matched && matched.status !== "opened" ? matched.status : "ready";
  const statusWords = chipState !== "ready" ? chatReferenceStatusWords(chipState, computerName) : "";

  const dataMarks = {
    "data-chat-chip": chipKey,
    "data-chip-computer": chat.computer?.pin ?? "",
    "data-chip-place": chipPlace,
    "data-chip-state": chipState,
  };

  const content = (
    <>
      <span className="chat-mention-title" data-chip-title="">{label}</span>
      {statusWords && (
        <span className="chat-mention-status" role="status">
          {statusWords}
        </span>
      )}
    </>
  );

  if (onRemove)
    return (
      <span className="chat-mention is-draft" title={label} {...dataMarks}>
        <button
          type="button"
          className="chat-mention-remove"
          aria-label={t("chat.chatMention.removeChat", { label })}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onRemove(chat.id, chat)}
        >
          <Icon name="chatBubble" />
          <Icon name="close" />
        </button>
        {content}
      </span>
    );

  const canShellOpen = hasShellBridge() && !!source && typeof exposure === "number" && exposure >= 1;
  if (onOpen || canShellOpen)
    return (
      <button
        type="button"
        className={`chat-mention${chipState !== "ready" ? " has-status" : ""}`}
        title={statusWords ? `${label} — ${statusWords}` : label}
        aria-label={statusWords ? t("chat.chatMention.openChat", { label, statusWords }) : t("chat.shared.openChat", { label })}
        {...dataMarks}
        onClick={(event) => {
          // The message around it opens its editor on a click.
          event.stopPropagation();
          const outcome = openChatReference({ ref: chat, source, context, fallbackOpen: onOpen });
          if (outcome.kind === "requested") setPending(outcome.pending);
        }}
      >
        <Icon name="chatBubble" />
        {content}
      </button>
    );

  return (
    <span className="chat-mention" title={label} {...dataMarks}>
      <Icon name="chatBubble" />
      {content}
    </span>
  );
}
