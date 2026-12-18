import { useT } from "./i18n";
import { useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { ForkMode, ForkOperation, Turn } from "@cadrega/contracts";
import { Icon, useCell, useCellSelector } from "./ui";
import { ForkDialog } from "./ForkDialog";
import { ownStartedChats, useForkChats, type ForkChats } from "./forkChats";

/**
 * Antigravity transfers a closed Cadrega history; other providers use their confirmed native cursor
 * (OpenCode's is the message it confirmed, `opencode-message`, where its session forks; Mistral
 * Vibe's the turn's last assistant message, `mistral-assistant`, whose turn `session/fork` keeps).
 */
export const forkable = (turn: Pick<Turn, "status" | "selection" | "endSeq" | "checkpoint">) =>
  turn.status !== "running" && (turn.selection.provider === "antigravity" ? !!turn.endSeq : !!turn.checkpoint);

/**
 * The destinations of a fork at the end of `turn` (ForkDialog), and the
 * request. Retries keep their operation identity; another destination is a
 * new operation.
 */
export function ForkTurnDialog({
  client,
  turn,
  anchor,
  onClose,
  onForked,
  onBusy,
}: {
  client: Client;
  turn: Turn;
  anchor: HTMLElement;
  onClose: () => void;
  onForked: (id: string) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const t = useT();
  const diff = useCell(client.diffCell(turn.runId));
  // A choice of its own (another way for the chats it started) is another operation too.
  const requests = useRef<Partial<Record<string, string>>>({});
  // The chats this chat started that are still its own: copies come along, or they stay.
  // Asked only when it has some; the setting's way first, until the person picks the other.
  // Live while the dialog is open: the overlay's page may get the conversations after it opens.
  const chats = useCellSelector(client.conversations, (list) => ownStartedChats(list, turn.conversationId));
  const setting = useForkChats(client, chats > 0);
  const [picked, setPicked] = useState<ForkChats | null>(null);
  const orchestra = picked ?? setting;
  const worktreeReady = diff?.state === "complete" && !!diff.after?.forkable;
  const reason = !diff?.after
    ? t("chat.forkTurnAction.thisTurnHasNoFileCheckpointYou")
    : diff.after.limitations.slice(1).join(" ") ||
      t("chat.forkTurnAction.incompleteFileCheckpoint");
  async function fork(mode: ForkMode) {
    onClose();
    onBusy?.(true);
    const requestId = (requests.current[chats ? `${mode}:${orchestra}` : mode] ??= crypto.randomUUID());
    let opened = false,
      settled = false;
    const open = (id: string) => {
      if (opened) return;
      opened = true;
      onForked(id);
    };
    // A long history is copied in steps, and the fork is listed after the
    // first one: it opens then, and its card shows the rest of the way.
    void (async () => {
      while (!settled) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        if (settled) return;
        const op = await client
          .request<ForkOperation | null>({ method: "fork.get", requestId })
          .catch(() => null);
        if (op && client.conversations.get().some((c) => c.id === op.conversation.id))
          return open(op.conversation.id);
      }
    })();
    try {
      const operation = await client.request<ForkOperation>({
        method: "fork.create",
        conversationId: turn.conversationId,
        turnId: turn.id,
        requestId,
        mode,
        ...(chats ? { orchestra } : {}),
      });
      await client.refresh();
      open(operation.conversation.id);
    } catch (e) {
      // An opened fork says on its own card what failed, and resumes from there.
      if (!opened) client.error.set(String(e));
    } finally {
      settled = true;
      onBusy?.(false);
    }
  }
  return (
    <ForkDialog
      trigger={anchor}
      onClose={onClose}
      worktreeReady={worktreeReady}
      reason={reason}
      note={turn.selection.provider === "antigravity" ? t("chat.forkTurnAction.historyIsCopiedThroughThisTurnAntigravity") : undefined}
      onChoose={(mode) => void fork(mode)}
      chats={chats ? { count: chats, choice: orchestra, onChoice: setPicked } : undefined}
    />
  );
}

/** The fork icon in a reply's action row; the destinations are in ForkDialog. */
export function ForkTurnAction({
  client,
  turn,
  onFork,
}: {
  client: Client;
  turn: Turn;
  onFork: (id: string) => void;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const canFork = forkable(turn);
  if (turn.status === "running") return null;
  const label = busy
    ? t("chat.shared.preparingFork")
    : canFork
      ? turn.status === "completed"
        ? t("chat.forkTurnAction.continueInANewChat")
        : t("chat.forkTurnAction.continueInANewChatFromWhere")
      : turn.selection.provider === "antigravity"
        ? t("chat.forkTurnAction.thisTurnsHistoryIsStillOpen")
      : turn.status === "completed"
        ? t("chat.forkTurnAction.forkingRequiresASessionCheckpoint")
        : t("chat.forkTurnAction.theProviderHasntConfirmedWhereThisTurn");
  return (
    <>
      <button
        type="button"
        className="turn-action"
        data-busy={busy || undefined}
        disabled={!canFork || busy}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        aria-label={label}
        title={label}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      >
        <Icon name="forkChat" />
      </button>
      {anchor && (
        <ForkTurnDialog
          client={client}
          turn={turn}
          anchor={anchor}
          onClose={() => setAnchor(null)}
          onForked={(id) => {
            // A long copy lets the person move on: the fork waits in the
            // sidebar rather than taking them away from where they went.
            if (client.selected === turn.conversationId) onFork(id);
          }}
          onBusy={setBusy}
        />
      )}
    </>
  );
}
