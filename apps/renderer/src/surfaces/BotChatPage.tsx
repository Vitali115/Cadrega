import { useT } from "../i18n";
import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import { CHAT_ID, readStateOf, type Conversation } from "@cadrega/contracts";
import { useCell, useConversation } from "../ui";
import { BotQuestionsInFooter, BotTranscript } from "../bots/BotTranscript";
import { BotThreadView, botThread } from "../bots/BotThread";
import { useThreadSaid } from "../bots/threadElsewhere";
import { RingFilters } from "../bots/CharacterPicker";
import { TooltipLayer } from "../Tooltip";
import { TabParked } from "../tabParked";
import { otherComputer } from "../inWindow";
import { useArming } from "./arming";
import { useWindowLook } from "./windowLook";
import { shell } from "./bridge";
import {
  selectChat,
  useFollowedChat,
  useObstacleReport,
  useOccludedReport,
  useScrollerReport,
  useShellShortcuts,
  useSurfaceClient,
  useSurfaceContext,
} from "./hooks";
import "../bots/panel.css";
import "./surfaces.css";

/**
 * The room under the last message before the shell says the composer band's height (`inset`):
 * the composer page's usual band for a Bot (its field on one line, `.bot-chat .followup-wrap`'s
 * 12 px above and 22 px below, and its shadow), a little more than it, never less, so the last
 * bubble is never under the field while the first context is on its way.
 */
export const BOT_CHAT_INSET_FALLBACK = 96;

/**
 * bot-remoto (rule 4, REVISION 1): a Bot's chat of a paired Computer, drawn in this Mac's window as
 * this Mac draws its own Bots' chats (`tab@<pin>/<chat>/bot-chat`, query `{surface: "tab", tab:
 * "bot-chat", conversation: <chat>}`), by that Computer's helper, on that Computer's client: the
 * Bot's TIMELINE (BotTranscript and its rules: bubbles in the Bot's colour, date chips, no row of
 * copy/pin/time under each reply, the read-only exchange between Bots). The composer is NOT here:
 * the shell lays that Computer's composer page over the timeline's bottom (its arbiter, its kept
 * drafts, its keyboard), and says its height (`inset.bottom`), left free under the last message.
 * The Bot's question still waiting is drawn there too, where the keys are (BotQuestionCard
 * `BotPendingQuestion`); «Rispondi» is handed to it (BotReactions `askReply`); while a read-only
 * exchange between Bots is open here, that page shows its footer in the composer's place
 * (threadElsewhere.ts).
 *
 * - Locked to the chat it was opened for, a Bot's chat or a group of Bots that Computer serves (the
 *   helper checked it, computer-media.ts); a chat that stops being one says so, draws nothing else.
 * - This window's look only (`useWindowLook`): that Computer's appearance and style are never read.
 * - Parked (`visible: false`) it follows nothing (`useFollowedChat`), and its timeline stays laid out
 *   for the way back; shown again, the chat is read again.
 * - It never holds the keyboard: the pointer is its own (wheel, selection, links, a bubble's actions).
 * - A file dropped on it is refused, as on a paired chat's native timeline today (nothing takes a
 *   drop there): its drop never reaches the page's default, and the shell hears «none».
 * - Another chat opened from it (a group's member, a mention) goes through the shell
 *   (`conversation.select`, an id of THAT Computer, which the shell qualifies).
 */
export function ComputerBotChatSurface({ chat }: { chat: string }) {
  const t = useT();
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    visible = context.visible ?? true,
    sight = context.sight ?? (visible ? "shown" : "away");
  const openedFor = useRef(chat);
  const valid = CHAT_ID.test(chat) && chat === openedFor.current;
  useWindowLook(context.theme, context.style, context.appearance);
  // A consequential control (a reaction, a member opened) acts only on what has been still for a moment.
  useArming(visible);
  // Shown again while the reader is in earlier messages: followed, not read (its records stay).
  const first = useFollowedChat(client, valid ? chat : "", visible, () => client.followTail);
  useShellShortcuts();
  useOccludedReport();
  useScrollerReport();
  useObstacleReport();
  useRefusedDrops();
  const record = useConversation(client, valid ? chat : undefined),
    loaded = useCell(client.bootstrap) !== null;
  const conversation = record?.bot && !record.botDeletedAt ? record : undefined;
  const openThread = useCell(botThread(client)),
    thread = openThread && conversation && openThread.conversationId === conversation.id ? openThread : null;
  // The exchange, said to the composer page (its composer out of reach meanwhile, as ChatColumn does here).
  useThreadSaid(client, conversation?.id, !!thread);
  const inset = context.inset?.bottom ?? BOT_CHAT_INSET_FALLBACK;
  const [tailReturns, setTailReturns] = useState(0);
  usePresented(client, valid ? chat : "", conversation, visible && sight === "shown" && !thread && !!conversation, visible, tailReturns);
  const name = otherComputer();
  const missing = loaded && !conversation;
  const waiting = !missing && (!conversation || first === "loading");
  return (
    <div id="shell" className="surface surface-tab surface-bot-chat" data-content-ready={waiting ? undefined : ""} data-bot-chat-sight={sight} data-bot-chat={valid ? chat : ""} data-bot-chat-inset={inset}>
      <main id="workspace" aria-label={t("chat.shared.workspace")}>
        <section id="agents" className="agent-area full">
          <div className="split-root">
            <section className="leaf only-pane bot-chat">
              <TabParked.Provider value={!visible}>
                {conversation && !waiting && first !== "failed" ? (
                  <div className="chat-body">
                    {/* The exchange's footer is the composer page's, in the composer's place (useThreadSaid). */}
                    {thread && <BotThreadView key={thread.peers.join()} client={client} thread={thread} inset={inset} />}
                    <BotQuestionsInFooter.Provider value>
                      <BotTranscript key={conversation.id} client={client} conversation={conversation} hidden={!!thread} onOpen={selectChat} inset={thread ? undefined : inset} onTailReturn={() => setTailReturns((n) => n + 1)} />
                    </BotQuestionsInFooter.Provider>
                  </div>
                ) : (
                  <div className="tool-view-empty" role="status" data-bot-chat-missing={missing ? "" : undefined} data-bot-chat-loading={waiting ? "" : undefined}>
                    {missing ? t("chat.botChatPage.thisChatIsNoLongerAvailableOn", { name }) : waiting ? t("chat.botChatPage.loadingChatFrom", { name }) : t("chat.botChatPage.couldntLoadChatFrom", { name })}
                  </div>
                )}
              </TabParked.Provider>
            </section>
          </div>
        </section>
      </main>
      <RingFilters />
      <TooltipLayer />
    </div>
  );
}

/**
 * REVISION 3 (the conductor's decision on Sol's third reading): the shell marks a page-drawn paired
 * Bot chat read only after the page's word (`chat.presented`), and the word certifies ONLY what a
 * `timeline.page` answer the page has drawn holds (`client.drawnOutcome`, that page's
 * `Page.state.outcome`: no event moves it). Each time the page becomes seeable (shown, not near, not
 * covered by the read-only exchange) it reads its tail first, then says it: after hidden the read is
 * useFollowedChat's, otherwise this one's. While seeable, when the chat's outcome grows past what it
 * drew (its record, from any source), it reads its tail again and says what that read drew.
 * Only while the reader follows the tail (Sol's fourth reading): a read replaces the records with
 * the latest page, so one reading earlier messages is never pulled away. Seeable again away from the
 * tail, nothing is read and nothing said; the word waits for the reader back at the tail (then its
 * tail read, then said) or the next growth seen there.
 */
function usePresented(client: Client, chat: string, conversation: Conversation | undefined, seeable: boolean, visible: boolean, tailReturns: number) {
  const drawn = useCell(client.drawnOutcome);
  // The page answers read so far (each sets the cell after its read cleared it).
  const [answers, setAnswers] = useState(0);
  const answersNow = useRef(0);
  answersNow.current = answers;
  useEffect(
    () =>
      client.drawnOutcome.subscribe(() => {
        if (client.drawnOutcome.get() !== null) setAnswers((n) => n + 1);
      }),
    [client],
  );
  const reread = () => {
    if (chat) void client.select(chat).catch(() => {});
  };
  // Seeable again: a read answered since then, before any word; away from the tail, it waits.
  const [since, setSince] = useState<number | null>(null);
  const waiting = useRef(false);
  const readNow = () => {
    waiting.current = false;
    setSince(answersNow.current);
  };
  const wasSeeable = useRef(false),
    wasVisible = useRef(false);
  useEffect(() => {
    const becameVisible = visible && !wasVisible.current;
    wasVisible.current = visible;
    const becameSeeable = seeable && !wasSeeable.current;
    wasSeeable.current = seeable;
    if (!seeable) {
      setSince(null);
      waiting.current = false;
    } else if (becameSeeable && client.followTail) {
      readNow();
      // After hidden useFollowedChat reads it (it asks `followTail` too); otherwise this page.
      if (!becameVisible) reread();
    } else if (becameSeeable) {
      setSince(null);
      waiting.current = true;
    }
  }, [seeable, visible]);
  // Back at the tail with nothing read since it was seen: its tail read, then said.
  useEffect(() => {
    if (!seeable || !waiting.current || !client.followTail) return;
    readNow();
    reread();
  }, [tailReturns]);
  // The chat's outcome grew past what it drew, seen at the tail: its tail read again.
  const recorded = conversation ? readStateOf(conversation).outcome : 0;
  const askedFor = useRef(0);
  useEffect(() => {
    if (!seeable || drawn === null || recorded <= drawn || recorded <= askedFor.current || !client.followTail) return;
    askedFor.current = recorded;
    if (waiting.current) readNow();
    reread();
  }, [seeable, drawn, recorded]);
  const fresh = seeable && since !== null && answers > since && drawn !== null;
  useEffect(() => {
    if (!fresh || !conversation || drawn === null) return;
    void shell.request({ action: "chat.presented", conversationId: conversation.id, outcome: drawn }).catch(() => {});
  }, [fresh, drawn, answers, conversation?.id]);
}

/**
 * A drop on the timeline page: refused, as a paired chat's native timeline refuses it today (the
 * shell finds no page there that takes it). Over the page a drag is told «none» (nothing is taken,
 * the shell shows no copy), and a drop that comes all the same never reaches the page's default (a
 * file would be opened in its place).
 */
function useRefusedDrops() {
  useEffect(() => {
    const over = (event: DragEvent) => {
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    };
    const drop = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
}
