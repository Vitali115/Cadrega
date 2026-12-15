import { t, useT } from "./i18n";
import { useEffect, useRef } from "react";
import type { ForkMode } from "@cadrega/contracts";
import { Icon } from "./ui";
import { FORK_CHATS_LABEL, type ForkChats } from "./forkChats";
import "./search-palette.css";

/** What each way does, under the choice. */
const FORK_CHATS_LINE: Record<ForkChats, string> = {
  get copy() { return t("chat.forkDialog.theForkIncludesACopyOfEach"); },
  get leave() { return t("chat.forkDialog.theyStayWithTheOriginalChatThe"); },
};

/** Shares Search's actual glass surface, rows, footer, backdrop and entrance. */
export function ForkDialog({
  trigger,
  onClose,
  onChoose,
  worktreeReady,
  reason,
  note,
  chats,
}: {
  trigger: HTMLElement;
  onClose: () => void;
  onChoose: (mode: ForkMode) => void;
  worktreeReady: boolean;
  reason: string;
  note?: string;
  /**
   * The chats the forked chat started that are still its own, when it has any: how many, the
   * way chosen (the setting's until the person picks the other), and the pick.
   */
  chats?: { count: number; choice: ForkChats; onChoice: (choice: ForkChats) => void };
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null),
    startedOutside = useRef(false);
  useEffect(() => {
    const el = dialog.current!;
    if (!el.open) el.showModal();
    const frame = requestAnimationFrame(() =>
      el.querySelector<HTMLButtonElement>("button")?.focus(),
    );
    return () => {
      cancelAnimationFrame(frame);
      el.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);
  const outside = (event: React.PointerEvent) => {
    if (event.target !== dialog.current) return false;
    const r = dialog.current.getBoundingClientRect();
    return (
      event.clientX < r.left ||
      event.clientX > r.right ||
      event.clientY < r.top ||
      event.clientY > r.bottom
    );
  };
  return (
    <dialog
      ref={dialog}
      className="glass-search fork-dialog"
      aria-label={t("chat.forkDialog.forkChatFromHere")}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        startedOutside.current = outside(event);
      }}
      onPointerUp={(event) => {
        if (startedOutside.current && outside(event)) onClose();
        startedOutside.current = false;
      }}
      onKeyDown={(event) => {
        if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
        event.preventDefault();
        const buttons = [
          ...dialog.current!.querySelectorAll<HTMLButtonElement>(
            "button:not(:disabled)",
          ),
        ];
        const index = buttons.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        buttons[
          (index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) %
            buttons.length
        ]?.focus();
      }}
    >
      <header className="fork-dialog-heading">
        <h2>{t("chat.forkDialog.forkChatFromHere")}</h2>
        <p>{note ?? t("chat.forkDialog.chooseWhereToContinueFromTheSelected")}</p>
      </header>
      <div className="gs-results">
        <button
          className="gs-result fork-dialog-choice"
          onClick={() => onChoose("current")}
        >
          <span className="gs-result-icon">
            <Icon name="fork" />
          </span>
          <span className="gs-result-content">
            <strong>{t("chat.forkDialog.forkInThisWorkspace")}</strong>
            <small>
              {t("chat.forkDialog.newChatSharingTheCurrentFilesIn")}
            </small>
          </span>
        </button>
        <button
          className="gs-result fork-dialog-choice"
          disabled={!worktreeReady}
          onClick={() => onChoose("worktree")}
        >
          <span className="gs-result-icon">
            <Icon name="fork" />
          </span>
          <span className="gs-result-content">
            <strong>{t("chat.forkDialog.forkInANewWorktree")}</strong>
            <small>
              {worktreeReady
                ? t("chat.forkDialog.newChatAndSeparateBranchWithFiles")
                : reason}
            </small>
          </span>
        </button>
      </div>
      {chats && chats.count > 0 && (
        <div className="fork-dialog-chats">
          <span className="fork-dialog-chats-label">
            {chats.count === 1 ? t("chat.forkDialog.theChatStartedByThisChat") : t("chat.forkDialog.theChatsStartedByThisChat", { count: chats.count })}
          </span>
          <div className="fork-dialog-chats-choices" role="radiogroup" aria-label={t("chat.forkDialog.startedChats")}>
            {(["copy", "leave"] as const).map((way) => (
              <button
                key={way}
                type="button"
                role="radio"
                aria-checked={chats.choice === way}
                className="fork-dialog-chats-choice"
                onClick={() => chats.onChoice(way)}
              >
                {FORK_CHATS_LABEL[way]}
              </button>
            ))}
          </div>
          <small>{FORK_CHATS_LINE[chats.choice]}</small>
        </div>
      )}
      <footer className="gs-footer">
        <span>
          <span className="gs-footer-symbol">↑↓</span> {t("chat.shared.select")}
        </span>
        <span>
          <span className="gs-footer-symbol">↵</span> {t("chat.forkDialog.createFork")}
        </span>
        <span>{t("chat.forkDialog.escClose")}</span>
      </footer>
    </dialog>
  );
}
