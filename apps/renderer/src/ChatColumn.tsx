import { useT } from "./i18n";
import type { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { useCell } from "./ui";
import { ImaginePage } from "./imagine/ImaginePage";
import { ArtifactsView } from "./artifacts/ArtifactsView";
import { BotThreadFooter, BotThreadView, type BotThread } from "./bots/BotThread";
import { BotTranscript } from "./bots/BotTranscript";
import { Transcript, type TranscriptPlace } from "./Transcript";
import { ActivityPanel } from "./ActivityPanel";
import { JobOriginHeader } from "./JobOriginHeader";
import { ChatFooter } from "./ChatFooter";
import { NewChatBody } from "./NewChatBody";

export { ChatFooter } from "./ChatFooter";
export { NewChatBody, chatProjects, connectProvider, noProvidersReady } from "./NewChatBody";

/**
 * The chat's column under its header: a failure, then the Immagini page, the chat (its
 * timeline, then voice, approvals, the live diff and the composer) or the new chat's
 * page, and the activity panel over its corner. Drawn in the window (App.tsx) and alone
 * in a chat surface of the native shell (surfaces/ChatSurface.tsx), which draws the
 * header itself.
 */
export function ChatColumn({
  client,
  conversation,
  imagine,
  artifacts = false,
  thread,
  covered,
  directory,
  projects,
  onDirectory,
  onNewProject,
  onSelect,
  onCreated,
  place,
  draft,
}: {
  client: Client;
  /** The chat in the column; none for the new chat's page. */
  conversation?: Conversation;
  /** Which new chat's page, when it is not "new" (the native shell's "+" makes several). */
  draft?: string;
  /** The Immagini page in place of the new chat (docs/immagini.md). */
  imagine: boolean;
  /** Artefatti in place of the new chat (Artefatti v3): every canvas, page and widget. */
  artifacts?: boolean;
  /** An exchange between Bots, read-only, over the Bot's own chat. */
  thread: BotThread | null;
  /** A full-view workspace tab covers the parent column and its footer. */
  covered: boolean;
  /** The new chat's project, and the ones its bar offers. */
  directory: string;
  projects: string[];
  onDirectory: (cwd: string) => void;
  onNewProject: () => void;
  /** Another chat in front: a fork, a Bot's chat, one started from this chat. */
  onSelect: (id: string) => Promise<void> | void;
  /** The new chat's first message started this chat. */
  onCreated: (id: string) => Promise<void>;
  /** Where the reader was in the timeline, kept by a page that may be closed. */
  place?: TranscriptPlace;
}) {
  const t = useT();
  const error = useCell(client.error);
  return (
    <>
      {error && (
        <div className="error-banner" role="alert">
          {/* Errors arrive as String(error): the person reads the message, not «Error: » before it. */}
          <span>{error.replace(/^Error: /, "")}</span>
          <button onClick={() => client.error.set(null)}>
            {t("chat.shared.close")}
          </button>
        </div>
      )}
      {imagine ? (
        <ImaginePage client={client} />
      ) : artifacts && !conversation ? (
        <div className="artifacts-page">
          <ArtifactsView client={client} mode="global" onOpenChat={(id) => void onSelect(id)} />
        </div>
      ) : conversation ? (
        <div className="chat-body">
          <JobOriginHeader conversation={conversation} />
          {thread && <BotThreadView key={thread.peers.join()} client={client} thread={thread} />}
          {conversation.bot && conversation.bot.display !== "full" ? <BotTranscript key={conversation.id} client={client} conversation={conversation} hidden={!!thread} onOpen={onSelect} /> : <Transcript key={conversation.id} client={client} conversation={conversation} onFork={onSelect} place={place} />}
          {!covered && thread && <div className="followup-wrap"><BotThreadFooter client={client} /></div>}
          {!covered && !thread && <ChatFooter client={client} conversation={conversation} onSelect={onSelect} />}
        </div>
      ) : (
        <NewChatBody
          client={client}
          draft={draft}
          covered={covered}
          directory={directory}
          projects={projects}
          onDirectory={onDirectory}
          onNewProject={onNewProject}
          onCreated={onCreated}
        />
      )}
      {conversation && !conversation.bot && (
        <ActivityPanel client={client} conversation={conversation} />
      )}
    </>
  );
}
