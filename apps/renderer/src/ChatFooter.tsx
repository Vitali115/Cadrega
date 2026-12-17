import type { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { useCell } from "./ui";
import { BotThreadFooter } from "./bots/BotThread";
import { BotWorking } from "./bots/BotWorking";
import { BotPendingQuestion } from "./bots/BotQuestionCard";
import { closeThreadElsewhere, threadsElsewhere } from "./bots/threadElsewhere";
import { inOtherWindow } from "./inWindow";
import { VoiceStage } from "./voice/VoiceStage";
import { Approvals } from "./Approvals";
import { ComposerAsks } from "./orchestraAsks";
import { OrchestraBanner } from "./OrchestraBanner";
import { LiveDiffPill } from "./LiveDiffPill";
import { Composer } from "./Composer";

/**
 * The chat's interactive footer under its timeline: a Bot at work, voice, the chats it started
 * that ask the person something (one line each), approvals and questionnaires, the running
 * turn's changes, the composer. In ChatColumn, and alone
 * in the native shell's composer surface (surfaces/ComposerSurface.tsx).
 */
export function ChatFooter({
  client,
  conversation,
  onSelect,
  focusInput,
  draftShown,
  floating = false,
}: {
  client: Client;
  conversation: Conversation;
  onSelect: (id: string) => Promise<void> | void;
  focusInput?: boolean;
  draftShown?: boolean;
  /** On the native shell's floating card (floating.rs): the composer is the card's, as FloatingChat's. */
  floating?: boolean;
}) {
  // bot-remoto: a paired Bot chat's read-only exchange is open in its timeline page: its footer here, the
  // composer out of reach. Only while that page draws the Bot (a view other than `full`): drawn natively
  // (`full`), there is no exchange over it, and the composer is back as it was, its draft with it.
  const exchange =
    useCell(threadsElsewhere).has(conversation.id) && !!conversation.bot && conversation.bot.display !== "full" && inOtherWindow();
  return (
    <>
    {exchange && (
      <div className="followup-wrap" data-bot-thread-footer={conversation.id}>
        <BotThreadFooter client={client} onClose={() => closeThreadElsewhere(conversation.id)} />
      </div>
    )}
    <div className="followup-wrap" hidden={exchange || undefined} inert={exchange || undefined}>
      {conversation.bot?.display === "full" && conversation.runId && <BotWorking client={client} conversation={conversation} activity="" />}
      {!conversation.bot && <VoiceStage client={client} conversation={conversation} />}
      {!conversation.bot && <ComposerAsks client={client} conversation={conversation} />}
      {!conversation.bot && <OrchestraBanner client={client} conversation={conversation} />}
      {/* bot-remoto: a paired Computer's Bot chat whose timeline is its page's (never holding the keys): its question waits here, over the composer. */}
      {conversation.bot && conversation.bot.display !== "full" && inOtherWindow() && <BotPendingQuestion client={client} conversationId={conversation.id} />}
      <Approvals client={client} conversationId={conversation.id} deferred={conversation.deferredQuestions} questions={!conversation.bot || conversation.bot.display === "full"} />
      {!conversation.bot && conversation.runId && <LiveDiffPill key={conversation.runId} client={client} conversationId={conversation.id} runId={conversation.runId} />}
      <Composer
        key={conversation.id}
        client={client}
        conversation={conversation}
        cwd={conversation.cwd}
        onCreated={async (id) => {
          await onSelect(id);
        }}
        floating={floating}
        focusInput={focusInput}
        draftShown={draftShown}
      />
    </div>
    </>
  );
}
