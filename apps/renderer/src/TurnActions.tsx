import { intlLocale, useT } from "./i18n";
import { useEffect, useRef, useState } from "react";
import type { Cell, Client } from "@cadrega/client";
import { codePointLength, type Item, type Turn } from "@cadrega/contracts";
import { Icon, useCellSelector } from "./ui";
import { goalDuration } from "./Goal";
import { ForkTurnAction } from "./ForkTurnAction";
import "./workspace-diff.css";

/** 24-hour clock, as the reference shows it: "18:58". */
export function turnTime(at: number) {
  return new Date(at).toLocaleTimeString(intlLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function GoalCompletion({ cell }: { cell: Cell<Item> }) {
  const t = useT();
  const seconds = useCellSelector(cell, item => item.kind === "assistant" ? item.goalCompleted?.elapsedSeconds : undefined);
  return seconds === undefined ? null : <span className="goal-achieved">
    <Icon name="checkCircle" />{t("composer.goal.achieved", { duration: goalDuration(seconds) })}
  </span>;
}

type HistoryPage = { text: string; nextOffset: number | null };
/** An item's whole text: the client keeps only the last 32 KB of a long one. */
export async function fullText(client: Client, item: Item) {
  if (codePointLength(item.text) >= item.length) return item.text;
  let text = "",
    offset: number | null = 0;
  while (offset !== null) {
    const page: HistoryPage = await client.request<HistoryPage>({
      method: "history",
      action: "show",
      conversationId: item.conversationId,
      itemId: item.id,
      offset,
    });
    text += page.text;
    offset = page.nextOffset;
  }
  return text;
}

/**
 * The row under a finished reply, after Cadrega-2's rail and the reference:
 * copy, fork, and the time the turn ended. The fork lives only here, one per
 * turn. Visible on the latest reply, on hover on the others.
 */
export function TurnActions({
  client,
  turn,
  answer,
  latest,
  onFork,
  store = client,
  fork = true,
}: {
  client: Client;
  turn: Turn;
  /** The final answer's item IDs; its text is what "Copia" copies. */
  answer: string[];
  latest: boolean;
  onFork: (id: string) => void;
  /** Where the replies live: the chat, or an agent's lane window. */
  store?: { items: Map<string, Cell<Item>> };
  /** A lane owns no fork: the conversation does. */
  fork?: boolean;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const replies = answer
    .map((id) => store.items.get(id)?.get())
    .filter((item): item is Item => item?.kind === "assistant");
  async function copy() {
    try {
      const texts = await Promise.all(
        replies.map((item) => fullText(client, item)),
      );
      await navigator.clipboard.writeText(texts.join("\n\n"));
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1400);
    } catch (error) {
      client.error.set(t("chat.shared.copyFailed", { String: String(error) }));
    }
  }
  const ended = turn.endedAt ?? turn.startedAt;
  // Legacy or incomplete agent lanes may have no activation clock. Keep the
  // answer/copy controls usable instead of throwing from toISOString().
  const date = new Date(ended);
  const hasTime = Number.isFinite(date.getTime());
  return (
    <div
      className="turn-actions"
      data-latest={latest || undefined}
      data-copied={copied || undefined}
      role="group"
      aria-label={t("chat.turnActions.responseActions")}
    >
      {replies.some((item) => item.text.trim()) && (
        <button
          type="button"
          className="turn-action"
          aria-label={t("chat.turnActions.copyResponse")}
          title={t("chat.shared.copy")}
          onClick={() => void copy()}
        >
          <Icon name="copy" />
        </button>
      )}
      {fork && <ForkTurnAction client={client} turn={turn} onFork={onFork} />}
      {answer.map(id => {
        const cell = store.items.get(id);
        return cell && <GoalCompletion key={id} cell={cell} />;
      })}
      {hasTime && (
        <time
          className="turn-actions__time"
          dateTime={date.toISOString()}
          title={date.toLocaleString(intlLocale(), {
            dateStyle: "full",
            timeStyle: "short",
          })}
        >
          {turnTime(ended)}
        </time>
      )}
      {copied && (
        <span className="turn-actions__copied" aria-live="polite">
          <Icon name="check" />
          {t("chat.shared.copied")}
        </span>
      )}
    </div>
  );
}
