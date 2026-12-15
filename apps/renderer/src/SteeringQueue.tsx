import { useT } from "./i18n";
import { armAnchor, armControl } from "./surfaces/arming";
import { artifactReferenceKey, chatReferenceKey, sameInstance } from "@cadrega/contracts";
import { ChatMention } from "./ChatMention";
import { ArtifactTile } from "./ArtifactTile";
import { useEffect, useRef, useState } from "react";
import type { Conversation, QueuedMessage } from "@cadrega/contracts";
import type { Client } from "@cadrega/client";
import { messageQueue } from "./queue";
import { admissionTarget, STOP_ROW, stopAnswerLine } from "./stopSubject";
import type { StopAnswer } from "@cadrega/contracts";
import { Attachments } from "./Attachments";
import { Icon } from "./ui";
import { useScrollFade } from "./scrollFade";
import "./steering-queue.css";
export function SteeringQueue({
  messages,
  conversation,
  client,
  editingId,
  onEdit,
}: {
  messages: QueuedMessage[];
  conversation: Conversation;
  client: Client;
  editingId?: string;
  onEdit(message: QueuedMessage): void;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(true),
    [menu, setMenu] = useState<string | null>(null),
    [media, setMedia] = useState<string | null>(null);
  useEffect(() => {
    setExpanded(true);
  }, [messages.length]);
  const queue = messageQueue(client),
    running = !!conversation.runId;
  // The message being edited lives in the composer until it is sent back.
  const rows = messages.filter(
    (m) => m.id !== editingId && !queue.through.has(m.id),
  );
  if (!rows.length) return null;
  return (
    <section className="steering-queue" aria-label={t("composer.steeringQueue.queuedMessages")}>
      <div className="steering-queue-header">
        <button
          className="steering-queue-count"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {rows.length} {t("composer.steeringQueue.queued")}
        </button>
        <button
          className="steering-icon"
          aria-label={
            expanded ? t("composer.steeringQueue.collapseQueuedMessages") : t("composer.steeringQueue.expandQueuedMessages")
          }
          onClick={() => setExpanded(!expanded)}
        >
          <Icon name={expanded ? "close" : "down"} />
        </button>
      </div>
      {expanded && (
        <div className="steering-queue-rows">
          {rows.map((m, index) => {
            const sending = m.state === "sending",
              uncertain = m.state === "uncertain";
            const sameTarget = sameInstance(m.selection, {
              provider: conversation.runningProvider ?? conversation.provider,
              providerInstanceId: conversation.runningProviderInstanceId,
            });
            const canInterruptSend =
              running && !conversation.canSteer && !!conversation.canInterruptAndSend && sameTarget;
            const blocked =
              sending ||
              (running && !canInterruptSend && (!conversation.canSteer || !sameTarget));
            const send = (retry = false) => {
              setMenu(null);
              void queue.send(
                m,
                canInterruptSend ? "interrupt_and_send" : running ? "steer" : "next_turn",
                retry,
                conversation.runId ?? undefined,
              );
            };
            // Wire 4: a row being sent stops THAT admission, as this row was drawn (stage 3, point 7).
            const admission = admissionTarget(m);
            const stopAdmission = () => {
              if (!admission) return;
              void client
                .request<StopAnswer>({ method: "run.cancel", conversationId: m.conversationId, target: admission })
                .then((answer) => client.error.set(stopAnswerLine(answer)), (error) => client.error.set(String(error)));
            };
            return (
              <div
                className="steering-entry"
                key={m.id}
                data-queue-id={m.id}
                data-queue-state={m.state}
                // A queued message as the anchor of its send, its stop and its removal (surfaces/arming.ts).
                {...armAnchor(`queue:${m.id}`)}
              >
                <div className="steering-row">
                  {!!m.chats?.length && (
                    <span className="steering-chats">
                      {m.chats.map((chat) => (
                        <ChatMention key={chatReferenceKey(chat)} chat={chat} source={m.conversationId} place="queue" />
                      ))}
                    </span>
                  )}
                  {/* Artefatti v3: its artifacts, small tiles of the line's height with their shape. */}
                  {!!m.artifacts?.length && (
                    <span className="steering-artifacts">
                      {m.artifacts.map((artifact) => (
                        <ArtifactTile key={artifactReferenceKey(artifact)} client={client} artifact={artifact} place="queue" />
                      ))}
                    </span>
                  )}
                  <ScrollingText
                    text={m.text || m.attachments[0]?.name || ""}
                  />
                  {!!m.attachments.length && (
                    <button
                      className="steering-media"
                      aria-label={t("composer.steeringQueue.showAttachmentsForQueuedMessage", { length: m.attachments.length, detail: index + 1 })}
                      aria-expanded={media === m.id}
                      onClick={() => setMedia(media === m.id ? null : m.id)}
                    >
                      <Icon name="paperclip" />
                      {m.attachments.length}
                    </button>
                  )}
                  <button
                    className="steering-send steering-chip"
                    {...armControl}
                    disabled={blocked || uncertain}
                    onClick={() => send()}
                    title={
                      canInterruptSend
                        ? t("composer.steeringQueue.interruptTheCurrentTurnAndSendThis")
                        : running
                          ? t("composer.steeringQueue.sendToTheActiveRun", { value: conversation.runningProvider ?? "provider" })
                          : t("composer.steeringQueue.sendAsTheNextTurn")
                    }
                  >
                    {sending
                      ? t("chat.shared.sending")
                      : uncertain
                        ? t("composer.steeringQueue.unconfirmed")
                        : canInterruptSend
                          ? t("composer.steeringQueue.interruptAndSend")
                          : running
                            ? t("composer.steeringQueue.steer")
                            : t("chat.shared.send")}
                  </button>
                  {admission && (
                    <button
                      className="steering-chip"
                      {...armControl}
                      aria-label={t("composer.steeringQueue.stopSendingQueuedMessage", { value: index + 1 })}
                      title={t("composer.steeringQueue.stopSendingThisMessage")}
                      onClick={stopAdmission}
                    >
                      {STOP_ROW}
                    </button>
                  )}
                  <button
                    className="steering-chip"
                    aria-label={t("composer.steeringQueue.editQueuedMessage", { value: index + 1 })}
                    title={t("composer.steeringQueue.editInTheComposerPutsItBack")}
                    disabled={sending || uncertain || !!editingId}
                    onClick={() => onEdit(m)}
                  >
                    <Icon name="cxPencilSolid" />
                    {t("composer.steeringQueue.edit")}
                  </button>
                  <button
                    className="steering-icon"
                    {...armControl}
                    aria-label={t("composer.steeringQueue.deleteQueuedMessage", { value: index + 1 })}
                    title={t("composer.steeringQueue.delete")}
                    disabled={sending}
                    onClick={() => void queue.remove(m)}
                  >
                    <Icon name="cxTrash" />
                  </button>
                  <button
                    className="steering-icon"
                    aria-label={t("composer.steeringQueue.moreActionsForQueuedMessage", { value: index + 1 })}
                    aria-expanded={menu === m.id}
                    onClick={() => setMenu(menu === m.id ? null : m.id)}
                  >
                    <Icon name="more" />
                  </button>
                </div>
                {media === m.id && (
                  <div className="steering-attachments">
                    <Attachments files={m.attachments} client={client} />
                  </div>
                )}
                {m.error && <div className="steering-error">{m.error}</div>}
                {menu === m.id && (
                  <div className="steering-menu" role="menu">
                    <button
                      role="menuitem"
                      {...armControl}
                      disabled={blocked}
                      onClick={() => send(uncertain)}
                    >
                      {uncertain
                        ? t("composer.steeringQueue.sendAgainMayRepeatDelivery")
                        : canInterruptSend
                          ? t("composer.steeringQueue.interruptAndSendThisMessage")
                          : running
                            ? t("composer.steeringQueue.steerThisMessage")
                            : t("composer.steeringQueue.sendThisMessage")}
                    </button>
                    <button
                      role="menuitem"
                      disabled={sending || uncertain || !!editingId}
                      onClick={() => {
                        setMenu(null);
                        onEdit(m);
                      }}
                    >
                      {t("composer.steeringQueue.editMessageAndAttachments")}
                    </button>
                    <button
                      role="menuitem"
                      disabled={sending}
                      onClick={() => {
                        setMenu(null);
                        void queue.remove(m);
                      }}
                    >
                      {t("chat.shared.deleteQueuedMessage")}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * One line of a queued message: it never pushes the buttons. A longer text
 * scrolls sideways under the trackpad, fading at the edge it continues past.
 */
function ScrollingText({ text }: { text: string }) {
  const line = useRef<HTMLSpanElement>(null);
  const edges = useScrollFade(line, text);
  return (
    <span
      ref={line}
      className="steering-preview"
      data-fade={edges || undefined}
      title={text}
    >
      {text}
    </span>
  );
}
