import { intlLocale, t, useT } from "./i18n";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation, Item, Turn } from "@cadrega/contracts";
import { Icon } from "./ui";
import { fullText } from "./TurnActions";
import { ForkTurnDialog, forkable } from "./ForkTurnAction";
import { fillComposer } from "./Composer";

const PROVIDER_NAMES: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  grok: "Grok",
  meta: "Meta",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  mistral: "Mistral Vibe",
  demo: "Demo",
};

/* One clock for every receipt on screen: "Ora", then "2 minuti fa". */
const ticks = new Set<() => void>();
let ticker: ReturnType<typeof setInterval> | undefined;
const subscribe = (tick: () => void) => {
  ticks.add(tick);
  ticker ??= setInterval(() => ticks.forEach((t) => t()), 30_000);
  return () => {
    ticks.delete(tick);
    if (!ticks.size) {
      clearInterval(ticker);
      ticker = undefined;
    }
  };
};
const useClock = () =>
  useSyncExternalStore(subscribe, () => Math.floor(Date.now() / 30_000));

/** "Ora", "3 minuti fa", "2 ore fa", "ieri": always relative, as in Claude. */
export function receiptTime(at: number, now = Date.now()) {
  const relative = new Intl.RelativeTimeFormat(intlLocale(), { numeric: "auto" });
  const seconds = Math.max(0, (now - at) / 1000);
  const text =
    seconds < 60
      ? relative.format(0, "second")
      : seconds < 3600
        ? relative.format(-Math.floor(seconds / 60), "minute")
        : seconds < 86_400
          ? relative.format(-Math.floor(seconds / 3600), "hour")
          : relative.format(-Math.floor(seconds / 86_400), "day");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The row under a message of the person, after Claude's: when the agent read
 * it, copy, and fork from here. A message sent while the agent works and
 * still in its queue can be taken back to the composer or sent at once.
 */
export function UserMessageActions({
  client,
  item,
  conversation,
  onFork,
  onEdit,
}: {
  client: Client;
  item: Item;
  conversation?: Conversation;
  onFork?: (id: string) => void;
  /**
   * The message's editor, where it has no bubble to click (pictures or artifacts alone): a click on
   * one of those opens it, so the way to the editor is here, beside copy and fork.
   */
  onEdit?: () => void;
}) {
  const t = useT();
  useClock();
  const [copied, setCopied] = useState(false),
    [busy, setBusy] = useState<"withdraw" | "now" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const input = item.userInput;
  const agent = PROVIDER_NAMES[item.provider] ?? item.provider;
  // A steer is read when the provider says so; a message that opened a turn
  // was read as the turn started.
  const seenAt = input
    ? (input.seenAt ??
      (input.delivery === "new_turn" ? item.createdAt : undefined))
    : item.createdAt;
  const awaiting = !!input?.awaiting && !input.seenAt;
  const status = !input
    ? undefined
    : input.delivery === "pending"
      ? t("chat.userMessageActions.sending")
      : input.delivery === "not_sent"
        ? t("chat.userMessageActions.undeliveredStillQueued")
        : input.delivery === "unconfirmed"
          ? t("chat.userMessageActions.deliveryUnconfirmed")
          : undefined;
  async function copy() {
    try {
      await navigator.clipboard.writeText(await fullText(client, item));
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1200);
    } catch (error) {
      client.error.set(t("chat.shared.copyFailed", { String: String(error) }));
    }
  }
  async function control(method: "input.withdraw" | "input.now") {
    if (!input || busy) return;
    setBusy(method === "input.withdraw" ? "withdraw" : "now");
    try {
      const { done } = await client.request<{ done: boolean }>({
        method,
        conversationId: item.conversationId,
        queueId: input.queueId,
      });
      // Taken back before the agent read it: it is the composer's again.
      if (done && method === "input.withdraw")
        fillComposer(item.conversationId, {
          text: item.text,
          files: item.attachments ?? [],
          chats: item.chats,
          artifacts: item.artifacts,
        });
    } catch (error) {
      client.error.set(String(error));
    } finally {
      setBusy(null);
    }
  }
  return (
    <div
      className="user-actions"
      data-pending={awaiting || !!status || undefined}
      role="group"
      aria-label={t("chat.userMessageActions.messageActions")}
    >
      {status ? (
        <span className="user-actions__status">{status}</span>
      ) : seenAt !== undefined && !awaiting ? (
        <span
          className="user-actions__receipt"
          title={t("chat.userMessageActions.readBy", { agent, detail: new Date(seenAt).toLocaleString(intlLocale(), { dateStyle: "full", timeStyle: "short" }) })}
        >
          <Icon name="checkDouble" />
          <span>{receiptTime(seenAt)}</span>
        </span>
      ) : input && !awaiting && input.delivery === "input_channel" ? (
        <span
          className="user-actions__receipt"
          title={t("chat.userMessageActions.deliveredToWhichDoesntReportWhenIt", { agent })}
        >
          <Icon name="check" />
          <span>{t("chat.userMessageActions.sent")}</span>
        </span>
      ) : null}
      {onEdit && (
        <button type="button" className="turn-action" aria-label={t("chat.userMessageActions.editMessage")} title={t("chat.userMessageActions.editMessage")} onClick={onEdit}>
          <Icon name="edit" />
        </button>
      )}
      {!!item.text.trim() && (
        <button
          type="button"
          className="turn-action"
          aria-label={copied ? t("chat.shared.copied") : t("chat.userMessageActions.copyMessage")}
          title={copied ? t("chat.shared.copied") : t("chat.userMessageActions.copyMessage")}
          onClick={() => void copy()}
        >
          <Icon name={copied ? "check" : "copy"} />
        </button>
      )}
      {onFork && conversation && !conversation.bot && (
        <ForkMessageAction
          client={client}
          item={item}
          conversation={conversation}
          onFork={onFork}
        />
      )}
      {awaiting && (
        <>
          <button
            type="button"
            className="turn-action"
            disabled={!!busy}
            aria-label={busy === "withdraw" ? t("chat.userMessageActions.removing") : t("chat.userMessageActions.cancelAndEditMessage")}
            title={busy === "withdraw" ? t("chat.userMessageActions.removing") : t("chat.userMessageActions.cancelAndEditMessage")}
            onClick={() => void control("input.withdraw")}
          >
            <Icon name="close" />
          </button>
          <button
            type="button"
            className="user-actions__now"
            disabled={!!busy}
            title={t("chat.userMessageActions.interruptsTheCurrentStepSoReadsThis", { agent })}
            onClick={() => void control("input.now")}
          >
            {t("chat.userMessageActions.sendNow")}
          </button>
        </>
      )}
    </div>
  );
}

/**
 * "Biforca da qui": a new chat with what came before this message, the
 * message waiting in its composer. This chat stays as it is. A message that
 * opened a turn forks at the end of the turn before; the chat's first message
 * starts a new chat in the same project.
 */
function ForkMessageAction({
  client,
  item,
  conversation,
  onFork,
}: {
  client: Client;
  item: Item;
  conversation: Conversation;
  onFork: (id: string) => void;
}) {
  const t = useT();
  const [target, setTarget] = useState<{
    turn: Turn;
    anchor: HTMLElement;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  // Sent while the agent worked: before it is the middle of a turn, which no
  // provider can fork natively yet.
  const steer = !!item.userInput;
  const message = { text: item.text, files: item.attachments ?? [], chats: item.chats, artifacts: item.artifacts };
  const done = (id: string) => {
    fillComposer(id, message);
    // Only from where the person still is: a long fork must not take them
    // away from the chat they moved to meanwhile.
    if (client.selected === item.conversationId) onFork(id);
  };
  async function open(anchor: HTMLElement) {
    if (busy) return;
    setBusy(true);
    try {
      await forkFromMessage(client, item, conversation, (turn) => setTarget({ turn, anchor }), done);
    } catch (error) {
      client.error.set(String(error));
    } finally {
      setBusy(false);
    }
  }
  const label = steer
    ? t("chat.userMessageActions.forkFromHereUnavailableForMessagesSent")
    : busy
      ? t("chat.shared.preparingFork")
      : t("chat.userMessageActions.forkFromHereStartsANewSession");
  return (
    <>
      <button
        type="button"
        className="turn-action"
        data-busy={busy || undefined}
        disabled={steer || busy}
        aria-haspopup="dialog"
        aria-expanded={!!target}
        aria-label={label}
        title={label}
        onClick={(event) => void open(event.currentTarget)}
      >
        <Icon name="forkChat" />
      </button>
      {target && (
        <ForkTurnDialog
          client={client}
          turn={target.turn}
          anchor={target.anchor}
          onClose={() => setTarget(null)}
          onForked={done}
          onBusy={setBusy}
        />
      )}
    </>
  );
}

/**
 * Where «Biforca da qui» goes from a message: the end of the turn before it (`choose`, the
 * dialog's destinations), or a new chat in the same project when there is none (`done`).
 * Also the native timeline's, through the overlay (OverlaySurface's fork layer).
 */
export async function forkFromMessage(
  client: Client,
  item: Item,
  conversation: Conversation,
  choose: (turn: Turn) => void,
  done: (id: string) => void,
) {
  const earlier = (turns: Turn[]) =>
    turns
      .filter(
        (t) =>
          t.conversationId === item.conversationId &&
          t.runId !== item.runId &&
          t.startSeq < item.order,
      )
      .sort((a, b) => b.startSeq - a.startSeq)[0];
  const previous =
    earlier([...client.turns.values()].map((cell) => cell.get())) ??
    earlier(
      await client.request<Turn[]>({
        method: "turns.list",
        conversationId: item.conversationId,
        before: item.order,
        limit: 2,
      }),
    );
  if (!previous) {
    const fresh = await client.request<Conversation>({
      method: "conversation.create",
      // A chat of Recents gets a folder of its own, as its first message would.
      ...(conversation.projectless
        ? { projectless: true, nameHint: item.text.slice(0, 4000) }
        : { cwd: conversation.cwd }),
      ...(conversation.permissions
        ? { permissions: conversation.permissions }
        : {}),
      provider: conversation.provider,
      ...(conversation.providerInstanceId
        ? { providerInstanceId: conversation.providerInstanceId }
        : {}),
    });
    await client.refresh();
    done(fresh.id);
  } else if (!forkable(previous))
    client.error.set(
      previous.status === "running"
        ? t("chat.userMessageActions.thePreviousTurnIsStillRunning")
        : t("chat.userMessageActions.theProviderHasntConfirmedAResumePoint"),
    );
  else choose(previous);
}
