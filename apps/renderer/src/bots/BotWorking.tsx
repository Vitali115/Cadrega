import { useEffect, useRef, useState } from "react";
import { Client } from "@cadrega/client";
import { shownStopTarget, type Conversation } from "@cadrega/contracts";
import { IconButton } from "../ui";
import { BotLive } from "./BotMark";
import { useT } from "../i18n";

/** Under the last bubble, the avatar and one line that follows what the Bot is
 *  doing. The line changes word by word (design.css `.status-word`), never faster
 *  than the eye reads it. */
export function BotWorking({
  client,
  conversation,
  activity,
}: {
  client: Client;
  conversation: Conversation;
  activity: string;
}) {
  const t = useT();
  const bot = conversation.bot!;
  const waiting = conversation.state === "approval";
  const label =
    conversation.state === "cancelling"
      ? t("bots.status.stopping")
      : waiting
        ? t("bots.status.awaitingReply")
        : activity || t("bots.status.botWorking", { name: bot.name || t("bots.defaultBotSubject") });
  return (
    <div className="bot-working" role="status" aria-live="polite">
      <BotLive client={client} conversation={conversation} size={65} />
      <StatusWord text={label} shimmer={!waiting} />
      {/* Wire 4: drawn only while there is a run or a turn's residual work to name. */}
      {waiting && shownStopTarget(conversation) && (
        <IconButton
          name="stop"
          label={t("bots.working.stopBot")}
          onClick={() => {
            // Wire 4: the Stop names what it stops; nothing named, nothing armed.
            const target = shownStopTarget(conversation);
            if (target)
              void client
                .request({ method: "run.cancel", conversationId: conversation.id, target })
                .catch((e) => client.error.set(String(e)));
          }}
        />
      )}
    </div>
  );
}

const HOLD = 700, // a word stays at least this long
  SWAP = 230; // the css transition length

function StatusWord({ text, shimmer }: { text: string; shimmer: boolean }) {
  const [shown, setShown] = useState({ text, previous: "", at: 0 });
  const pending = useRef<number>(undefined);
  useEffect(() => {
    if (text === shown.text) return;
    const wait = Math.max(0, shown.at + HOLD - performance.now());
    clearTimeout(pending.current);
    pending.current = window.setTimeout(
      () => setShown({ text, previous: shown.text, at: performance.now() }),
      wait,
    );
    return () => clearTimeout(pending.current);
  }, [text, shown]);
  useEffect(() => {
    if (!shown.previous) return;
    const timer = window.setTimeout(
      () => setShown((s) => ({ ...s, previous: "" })),
      SWAP,
    );
    return () => clearTimeout(timer);
  }, [shown.previous, shown.at]);
  return (
    <span className="bot-status">
      {shown.previous && (
        <span className="status-word departing" aria-hidden="true">
          {shown.previous}
        </span>
      )}
      <span
        key={shown.at}
        className={`status-word ${shimmer ? "shimmer" : ""} ${shown.previous ? "arriving" : ""}`}
      >
        {shown.text}
      </span>
    </span>
  );
}
