import { useEffect, useRef, useState } from "react";
import {
  BOT_READS_CHATS_REFUSED,
  botReadsChatsConsentWords,
  type BotReadsChatsConsent,
} from "@cadrega/contracts";
import { armAnchor, armControl, armingGate, onArmRefused } from "../surfaces/arming";
import { buildReadsChatsUpdate } from "./remoteBotPanelModel";
import { useT } from "../i18n";

/**
 * D3: «Legge le chat» on ANY page of another Computer (both `RemoteBotPanel` inside this Mac's
 * window and `BotDetails` in an «Apri» window).
 *
 * Never renders a plain checkbox toggle:
 * - Turning ON opens an explicit confirmation dialog with `botReadsChatsConsentWords(bot, computer)`,
 *   armed like every consequential control on a page of another Computer. Cancelling changes
 *   nothing. Confirming builds `{ computerPin, scope: "all-chats" }` (never displaying the pin).
 * - Turning OFF is one armed press sending `{ readsChats: false }` with no consent.
 */
export function ReadsChatsRemote({
  botName,
  computerName,
  computerPin,
  conversationId,
  revision,
  readsChats,
  disabled = false,
  busy = false,
  shown = true,
  onCommit,
  onRefused,
}: {
  botName: string;
  computerName: string;
  computerPin: string | null;
  conversationId: string;
  revision: number;
  readsChats: boolean | undefined;
  disabled?: boolean;
  busy?: boolean;
  shown?: boolean;
  onCommit(enable: boolean, consent?: BotReadsChatsConsent): Promise<void>;
  onRefused(message: string): void;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [armHint, setArmHint] = useState(false);
  const offAnchorRef = useRef<HTMLDivElement>(null);
  const confirmAnchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onRefuse = () => {
      setArmHint(true);
      clearTimeout(timer);
      timer = setTimeout(() => setArmHint(false), 3000);
    };
    const off1 = onArmRefused(offAnchorRef.current, onRefuse);
    const off2 = onArmRefused(confirmAnchorRef.current, onRefuse);
    return () => {
      off1();
      off2();
      clearTimeout(timer);
    };
  }, [confirming, readsChats]);

  // Close the confirmation if the Bot or its revision changes underneath.
  useEffect(() => {
    setConfirming(false);
  }, [conversationId]);

  const words = botReadsChatsConsentWords(botName, computerName);

  const handleTurnOff = () => {
    if (disabled || busy || !shown) return;
    const gate = armingGate();
    if (gate && (!offAnchorRef.current || !gate.armed(offAnchorRef.current))) {
      setArmHint(true);
      return;
    }
    setArmHint(false);
    void onCommit(false);
  };

  const handleConfirmOn = () => {
    if (disabled || busy || !shown) return;
    const gate = armingGate();
    if (gate && (!confirmAnchorRef.current || !gate.armed(confirmAnchorRef.current))) {
      setArmHint(true);
      return;
    }
    const payload = buildReadsChatsUpdate(conversationId, revision, true, computerPin);
    setConfirming(false);
    setArmHint(false);
    if (!payload?.consent) {
      onRefused(BOT_READS_CHATS_REFUSED);
      return;
    }
    void onCommit(true, payload.consent);
  };

  const statusLine =
    readsChats === true
      ? t("bots.readsChats.on", { computer: computerName })
      : readsChats === false
        ? t("bots.readsChats.off")
        : t("bots.readsChats.inherit", { computer: computerName });

  return (
    <section
      className="bp-section bp-remote-reads-chats"
      data-bot-panel-reads-chats=""
      data-bot-reads-chats-state={readsChats === true ? "on" : readsChats === false ? "off" : "inherit"}
    >
      <h3 className="bp-section-title">{t("bots.readsChats.title")}</h3>
      <p className="bp-hint">{statusLine}</p>
      <div className="bp-reads-chats-actions">
        {readsChats !== true && (
          <button
            type="button"
            className="bp-button"
            data-bot-reads-chats-enable=""
            disabled={disabled || busy || !shown}
            onClick={() => {
              setArmHint(false);
              setConfirming(true);
            }}
          >
            {t("bots.readsChats.enable")}
          </button>
        )}
        {readsChats !== false && (
          <div
            ref={offAnchorRef}
            className="cb-submit-anchor"
            {...(shown ? armAnchor(`bot-reads-chats-off:${conversationId}:${revision}`) : {})}
          >
            <button
              type="button"
              className="bp-button"
              data-bot-reads-chats-disable=""
              disabled={disabled || busy || !shown}
              onClick={handleTurnOff}
              {...armControl}
            >
              {readsChats === true ? t("bots.readsChats.disable") : t("bots.readsChats.limitOwn")}
            </button>
          </div>
        )}
      </div>
      {armHint && !confirming && (
        <p className="cb-notice" role="status">
          {t("bots.armHint.confirm")}
        </p>
      )}
      {confirming && (
        <div
          className="bp-reads-chats-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-label={words.title}
          data-bot-reads-chats-dialog=""
          onKeyDown={(e) => {
            if (e.key === "Escape" && !busy) {
              e.preventDefault();
              e.stopPropagation();
              setConfirming(false);
            }
          }}
        >
          <h4 className="bp-reads-chats-dialog-title">{words.title}</h4>
          <p className="bp-reads-chats-dialog-body">{words.body}</p>
          {armHint && (
            <p className="cb-notice" role="status">
              {t("bots.armHint.confirm")}
            </p>
          )}
          <div className="bp-reads-chats-dialog-actions">
            <button
              type="button"
              className="bp-button"
              data-bot-reads-chats-cancel=""
              disabled={busy}
              onClick={() => {
                setArmHint(false);
                setConfirming(false);
              }}
            >
              {words.cancel}
            </button>
            <div
              ref={confirmAnchorRef}
              className="cb-submit-anchor"
              {...(shown ? armAnchor(`bot-reads-chats-on:${conversationId}:${revision}`) : {})}
            >
              <button
                type="button"
                className="bp-button is-primary"
                data-bot-reads-chats-confirm=""
                disabled={disabled || busy || !shown}
                onClick={handleConfirmOn}
                {...armControl}
              >
                {words.confirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
