import { intlLocale, t, useT } from "./i18n";
import { useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation, OrchestraHeldReason } from "@cadrega/contracts";
import { OrchestraMark } from "./OrchestraMark";
import { useCellSelector } from "./ui";

const HELD_REASON_LABEL: Record<OrchestraHeldReason, string> = {
  get paused() { return t("chat.orchestraBanner.wakeUpsPaused"); },
  get failed() { return t("chat.orchestraBanner.previousTurnFailed"); },
  get quota() { return t("chat.orchestraBanner.accountLimitReached"); },
  get wakes() { return t("chat.orchestraBanner.wakeUpLimitReached"); },
  get quiet() { return t("chat.orchestraBanner.stoppedManually"); },
  get manual() { return t("chat.orchestraBanner.manualDelivery"); },
  get budget() { return t("chat.orchestraBanner.budgetReached"); },
  get retry_failed() { return t("chat.orchestraBanner.deliveryFailed"); },
};

function formatRetryAt(at: number) {
  try {
    return new Date(at).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

/**
 * Over the composer (beside ComposerAsks in ChatColumn): shows two Orchestra states that
 * previously disappeared silently — a post-Stop paused strip (even when the composer has draft
 * text) and held unread answers from started chats with a one-click «Consegna ora».
 */
export function OrchestraBanner({ client, conversation }: { client: Client; conversation: Conversation }) {
  const t = useT();
  // How many chats it started are still at work, counted only while the strip shows: the count
  // moves this strip, another chat's change does not.
  const activeChildren = useCellSelector(client.conversations, (list) =>
    !conversation.orchestraPaused && !((conversation.orchestraHeld?.count ?? 0) > 0)
      ? 0
      : list.filter(
          (c) =>
            c.orchestra?.parent === conversation.id &&
            !c.botDeletedAt &&
            (!!c.orchestra.live || !!c.orchestra.pending || !!c.orchestra.held),
        ).length,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const paused = !!conversation.orchestraPaused;
  const held = conversation.orchestraHeld;
  if (!paused && (!held || held.count <= 0)) return null;

  const running = !!conversation.runId;
  const heldCount = held?.count ?? 0;

  const runAction = (kind: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(kind);
    void fn()
      .catch((error) => client.error.set(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(null));
  };

  const deliver = () =>
    runAction("deliver", () =>
      client.request({
        method: "orchestra.deliver",
        conversationId: conversation.id,
        ...(conversation.lastTurnId ? { turnId: conversation.lastTurnId } : {}),
      }),
    );

  const resume = () =>
    runAction("resume", () =>
      client.request({
        method: "orchestra.resume",
        conversationId: conversation.id,
      }),
    );

  const stopStarted = () => {
    const turnId = conversation.lastTurnId;
    if (!turnId) return;
    runAction("stop", () =>
      client.request({
        method: "orchestra.stopStarted",
        conversationId: conversation.id,
        turnId,
      }),
    );
  };

  let text: string;
  if (paused) {
    const parts = [t("chat.orchestraBanner.turnStopped")];
    if (activeChildren > 0)
      parts.push(`${activeChildren} ${activeChildren === 1 ? t("chat.orchestraBanner.chatContinues") : t("chat.orchestraBanner.chatsContinue")}`);
    if (heldCount > 0)
      parts.push(`${heldCount} ${heldCount === 1 ? t("chat.orchestraBanner.replyWaiting") : t("chat.orchestraBanner.repliesWaiting")}`);
    else parts.push(t("chat.orchestraBanner.wakeUpsPaused"));
    text = parts.join(" · ");
  } else {
    const reason = HELD_REASON_LABEL[held!.reason] ?? held!.reason;
    const retry = held!.retryAt && held!.retryAt > Date.now() ? t("chat.orchestraBanner.retryAt", { formatRetryAt: formatRetryAt(held!.retryAt) }) : "";
    text = `${heldCount} ${heldCount === 1 ? t("chat.orchestraBanner.replyWaiting") : t("chat.orchestraBanner.repliesWaiting")} · ${reason}${retry}`;
  }

  const canDeliver = !running && heldCount > 0 && held?.reason !== "budget";
  const canStopStarted = paused && !running && activeChildren > 0 && !!conversation.lastTurnId;
  const tone = !paused && (held?.reason === "failed" || held?.reason === "retry_failed") ? "failure" : "attention";

  return (
    <div
      className="composer-asks orchestra-banner"
      role="status"
      data-tone={tone}
      aria-label={paused ? t("chat.orchestraBanner.orchestraWakeUpsPaused") : t("chat.orchestraBanner.pendingOrchestraReplies")}
    >
      <div className="composer-ask orchestra-banner-row">
        <span className="orchestra-banner-mark" aria-hidden="true">
          <OrchestraMark size={16} />
        </span>
        <span className="composer-ask-text" title={text}>
          {text}
        </span>
        <span className="orchestra-banner-actions">
          {canStopStarted && (
            <button
              type="button"
              className="composer-ask-open orchestra-banner-btn-secondary"
              disabled={busy !== null}
              onClick={stopStarted}
            >
              {busy === "stop" ? t("chat.orchestraBanner.stopping") : t("chat.orchestraBanner.stopChatsToo")}
            </button>
          )}
          {canDeliver && (
            <button
              type="button"
              className="composer-ask-open"
              disabled={busy !== null}
              onClick={deliver}
            >
              {busy === "deliver" ? t("chat.orchestraBanner.delivering") : t("chat.orchestraBanner.deliverNow")}
            </button>
          )}
          {paused && !canDeliver && (
            <button
              type="button"
              className="composer-ask-open"
              disabled={busy !== null}
              onClick={resume}
            >
              {busy === "resume" ? t("chat.orchestraBanner.resuming") : t("chat.orchestraBanner.resumeDeliveries")}
            </button>
          )}
        </span>
      </div>
    </div>
  );
}
