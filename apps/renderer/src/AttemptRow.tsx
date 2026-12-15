import { useLocale, useT } from "./i18n";
import { armControl } from "./surfaces/arming";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CANCEL, CONFIRM, FORGET, forgetWarning, NEW_ATTEMPT, newAttemptWarning, rowLine, START_AGAIN, startAgainWarning, unopenableLine, VERIFY } from "./attempt";
import type { AttemptRecord } from "./surfaces/attempts";

/*
 * Where these two cards are drawn (the same in the launcher and in a chat's composer, in the page
 * beside a chat and in the side composer): ABOVE THE COMPOSER'S WHOLE BLOCK, never between the
 * launcher's project tray (ContextBar) and the form, which stay one shape with or without a card. In a
 * chat, right above the field (its footer is anchored at the bottom: the card takes its room upward);
 * in the launcher, above the tray, in the slot NewChatBody gives (ChatColumn.tsx), where it takes no
 * room on the centred page (runtime.css `.composer-attempt-slot`): the field never moves.
 *
 * The one rule of the duplicate: WHAT A CARD SHOWS IS SAID THERE ALONE, never again in another line of
 * the page (Composer.tsx `sayReturn`, launcherPlace.ts `placeLine`).
 */

/**
 * The cards in their one place: in the slot the launcher gives above its tray (a portal: never drawn
 * where the composer renders them, between the tray and the form), nothing while that slot is not
 * mounted yet; without a slot (a chat), where they are rendered, right above the form.
 */
export function AttemptPlace({ slot, children }: { slot?: HTMLElement | null; children: ReactNode }) {
  if (slot === undefined) return <>{children}</>;
  return slot && children ? createPortal(children, slot) : null;
}

/** A row's props, as its two steps draw them. */
type AttemptRowProps = {
  attempt: AttemptRecord;
  sending: boolean;
  name: string;
  fieldEmpty: boolean;
  /** Version 4.3: only the page that holds the typed drafts offers «Nuovo tentativo» (a side composer does not). */
  canNewAttempt?: boolean;
  onVerify(): void;
  onNewAttempt(): void;
  onForget(): void;
};

/**
 * A held attempt of another Computer's chat (stage 3, the cut): its own card above the field, drawn the
 * same way in every view of that key. Its text read-only, where it goes, the retained table's words for
 * its state. While it has a sender: «In invio…», no actions. Otherwise «Verifica e completa» (whatever
 * the field holds; it never touches the field), «Nuovo tentativo» (only while this view's field is
 * empty) and «Dimentica», each acting only once its warning is confirmed.
 */
export function AttemptRow(props: AttemptRowProps) {
  const [asking, setAsking] = useState<"new" | "forget" | null>(null);
  return <AttemptCard {...props} asking={asking} onAsk={setAsking} />;
}

/**
 * The card as drawn in either step: where it goes, its text, the line of its state (the hierarchy:
 * destination, text, reason), then its actions as the app's compact buttons, or, while one asks, its
 * warning followed by «Conferma» (the confirming button) and «Annulla».
 */
export function AttemptCard({
  attempt,
  sending,
  name,
  fieldEmpty,
  canNewAttempt = true,
  asking,
  onAsk,
  onVerify,
  onNewAttempt,
  onForget,
}: AttemptRowProps & { asking: "new" | "forget" | null; onAsk(what: "new" | "forget" | null): void }) {
  const t = useT();
  const content = attempt.content;
  const where = content.conversationId
    ? t("composer.attemptRow.for", { name })
    : t("composer.attemptRow.newChatOn", { name, detail: content.cwd && !content.projectless ? ` · ${content.cwd.split("/").filter(Boolean).at(-1) ?? content.cwd}` : "" });
  return (
    <div className="composer-attempt" role="status" data-attempt-state={sending ? "sending" : attempt.state?.kind ?? "found"}>
      <span className="composer-attempt-body">
        <span className="composer-attempt-where">{where}</span>
        <span className="composer-attempt-text">{content.text || content.attachments.map((a) => a.name).join(", ")}</span>
        <span className="composer-attempt-line">{rowLine(name, attempt.state, sending)}</span>
      </span>
      {!sending && !asking && (
        <span className="composer-attempt-choice">
          <button type="button" className="composer-attempt-button" data-attempt-action="verify" {...armControl} onClick={onVerify}>
            {VERIFY}
          </button>
          {canNewAttempt && (
            <button type="button" className="composer-attempt-button" data-attempt-action="new" disabled={!fieldEmpty} onClick={() => onAsk("new")}>
              {NEW_ATTEMPT}
            </button>
          )}
          <button type="button" className="composer-attempt-button" data-attempt-action="forget" onClick={() => onAsk("forget")}>
            {FORGET}
          </button>
        </span>
      )}
      {!sending && asking && (
        <span className="composer-attempt-choice is-confirming">
          <span className="composer-attempt-warning">{asking === "new" ? newAttemptWarning(name) : forgetWarning(name)}</span>
          <button
            type="button"
            className="composer-attempt-button is-confirm"
            data-attempt-action="confirm"
            {...armControl}
            onClick={() => {
              const what = asking;
              onAsk(null);
              if (what === "new") onNewAttempt();
              else onForget();
            }}
          >
            {CONFIRM}
          </button>
          <button type="button" className="composer-attempt-button" data-attempt-action="cancel" onClick={() => onAsk(null)}>
            {CANCEL}
          </button>
        </span>
      )}
    </div>
  );
}

/**
 * This Mac's store of that Computer's drafts and attempts, there but not readable or not opening
 * (stage 3: unavailable, nothing set aside by itself): the line, and «Ricomincia da vuoto…», acting
 * only once its warning is confirmed. The same card as a held attempt's, in the same place.
 */
export function StoreUnopenable({ name, onStartAgain }: { name: string; onStartAgain(): void }) {
  const [asking, setAsking] = useState(false);
  return <StoreCard name={name} asking={asking} onAsk={setAsking} onStartAgain={onStartAgain} />;
}

/** The store's card as drawn in either step. */
export function StoreCard({ name, asking, onAsk, onStartAgain }: { name: string; asking: boolean; onAsk(asking: boolean): void; onStartAgain(): void }) {
  useLocale();
  return (
    <div className="composer-attempt" role="status" data-attempt-state="unopenable">
      <span className="composer-attempt-body">
        <span className="composer-attempt-line">{unopenableLine(name)}</span>
      </span>
      {!asking ? (
        <span className="composer-attempt-choice">
          <button type="button" className="composer-attempt-button" onClick={() => onAsk(true)}>
            {START_AGAIN}
          </button>
        </span>
      ) : (
        <span className="composer-attempt-choice is-confirming">
          <span className="composer-attempt-warning">{startAgainWarning(name)}</span>
          <button
            type="button"
            className="composer-attempt-button is-confirm"
            {...armControl}
            onClick={() => {
              onAsk(false);
              onStartAgain();
            }}
          >
            {CONFIRM}
          </button>
          <button type="button" className="composer-attempt-button" onClick={() => onAsk(false)}>
            {CANCEL}
          </button>
        </span>
      )}
    </div>
  );
}
