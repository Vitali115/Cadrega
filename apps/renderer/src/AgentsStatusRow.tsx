import { useT } from "./i18n";
import { createContext, useContext } from "react";
import NumericText from "@numeric-text/react";
import type { Client } from "@cadrega/client";
import type { ChatPresence, Conversation, ExecutionSummary, TranscriptView } from "@cadrega/contracts";
import {
  executionName,
  formatElapsed,
  formatTokens,
  isBackgroundProcess,
  isLiveExecution,
  waitOrder,
  type ExecutionNature,
} from "../../../packages/client/src/work-log";
import { AgentAvatar, ExecutionMark, ProcessMark } from "./AgentAvatar";
import { useCell, useConversationsIn } from "./ui";
import { workspaceStore } from "./workspaceState";
import { useNow } from "./AgentsView";
import { OrchestraMark } from "./OrchestraMark";
import { restClass, runRests } from "./runRest";
import { ChatMark, chatState, nestedId, openSideChat } from "./orchestraChats";
import { Signs } from "./OrchestraRows";
import { counted } from "./orchestraWords";
import { fresh, reportsOf, type Reports } from "./orchestraTree";
import "./orchestra.css";

/**
 * The line at the end of a chat's timeline: what still works in it, and the way to each. As the
 * design «D» draws it (.test-data/design-orchestra/waitline.mjs): the chat's own subagents and
 * processes first, each its mark; then, past a hairline, each chat its agent started, its
 * provider's mark in the provider's colour with separate signs and counts for its subagents,
 * its processes and its own chats at work (nothing where a count is zero), a dot in the
 * attention ink when it asks, faded with a red dot when it failed while others still work. The
 * words count the kinds apart: «2 subagenti · 1 processo · 2 chat al lavoro · 1 chiede una
 * risposta». When the chat itself is at rest, Orchestra's mark leads the line; when its turn
 * works, its own glyph leads and the started chats sit at the line's end behind a small mark.
 */

/**
 * Where the line's marks lead. In a chat's timeline an execution opens in the Subagenti tab (one
 * of a started chat by its nested id, `null` for the whole list) and a started chat opens at the
 * side; the pill, outside the app, brings the chat itself in front instead (pill/PillWork.tsx).
 */
export interface WaitActions {
  execution(client: Client, id: string | null, name?: string): void;
  chat(client: Client, owner: string, id: string, title: string): void;
}
export const WaitActionsContext = createContext<WaitActions>({
  execution: (client, id, name) => workspaceStore(client).showExecution(id, name),
  chat: openSideChat,
});

/** One opens as itself, several on their list. */
const openLive = (actions: WaitActions, client: Client, live: ExecutionSummary[]) =>
  actions.execution(client, live.length === 1 ? live[0]!.id : null);

/** Chat marks in view: five from eight chats, else three, then «+N». */
const chatsShown = (n: number) => (n >= 8 ? 5 : 3);

/**
 * What the line holds: the chat's own work at work, and its started chats at work, with those
 * that failed while it is news (their starter's agent has not read how they ended,
 * `ChatPresence.unread`) and only while the others still work: a failure read is among the
 * finished, and when nothing works the line goes (the rule of 15 November 2026). A fork's
 * memories and the chats the person detached are not its own.
 */
export function lineOf(executions: ExecutionSummary[], reports: Reports = () => false) {
  const own = executions.filter((e) => !e.chat && isLiveExecution(e));
  const chats = executions.filter((e) => e.chat && !e.chat.elsewhere && chatState(e) !== "detached");
  const atWork = chats.filter((e) => ["running", "waiting", "queued", "approval"].includes(chatState(e)));
  // Unread as its own conversation says it too: the summary's `unread` can be late.
  const failed = own.length || atWork.length ? chats.filter((e) => chatState(e) === "failed" && !!fresh(e.chat!, reports).unread) : [];
  const shown = [...atWork, ...failed].sort((a, b) => a.startSeq - b.startSeq);
  return { own: waitOrder(own), chats: shown, live: [...own, ...atWork] };
}

/** The line's words, the kinds apart: what works, then who asks (attention), who failed (red). */
function LineWords({ own, chats }: { own: ExecutionSummary[]; chats: ExecutionSummary[] }) {
  const t = useT();
  const agents = own.filter((e) => !isBackgroundProcess(e)).length;
  const processes = own.length - agents;
  const asking = chats.filter((e) => chatState(e) === "approval").length;
  const failed = chats.filter((e) => chatState(e) === "failed").length;
  const working = chats.length - asking - failed;
  const parts = [
    agents ? { text: counted(agents, t("orchestra.agentsStatusRow.subagent"), t("orchestra.agentsStatusRow.subagents")) } : null,
    processes ? { text: counted(processes, t("orchestra.agentsStatusRow.process"), t("orchestra.agentsStatusRow.processes")) } : null,
    working ? { text: t("orchestra.agentsStatusRow.activeChats", { working }) } : null,
    asking ? { text: counted(asking, t("chat.shared.needsAReply"), t("orchestra.agentsStatusRow.needAReply")), tone: "attention" } : null,
    failed ? { text: counted(failed, t("chat.shared.failed"), t("orchestra.agentsStatusRow.failed")), tone: "failure" } : null,
  ].filter((p): p is { text: string; tone?: string } => !!p);
  return (
    <>
      {parts.map((p, i) => (
        <span key={p.text} data-tone={p.tone}>
          {i > 0 && <span className="wait-sep"> · </span>}
          {p.text}
        </span>
      ))}
    </>
  );
}

/** What a started chat runs itself now, as the line draws it: each its execution's id and nature. */
interface RunningMark {
  id: string;
  nature: ExecutionNature;
  name?: string;
  provider?: string;
}

/**
 * A started chat's own agents and processes at work, the oldest first, as the core lists them
 * (`ChatPresence.running`, each with its execution's id in that chat, so the mark its own
 * timeline and the Subagenti tab draw). None when the core lists none: nothing runs.
 */
function runningOf(chat: ChatPresence): RunningMark[] {
  return (chat.running ?? []).map((r) => ({ id: r.id, nature: r.kind === "agent" ? "agent" : "shell", name: r.name, provider: chat.provider }));
}

/**
 * A started chat in the line: its provider's mark (a press opens it at the side), its dot, then
 * the marks of its own agents and processes at work, each its own (the creature or the shape
 * drawn from its execution's id, the terminal's tile), moving while it works as in its row; a
 * press opens its lane. Then its own chats at work, as Orchestra's small mark with their number.
 */
function ChatInLine({ client, execution: e, rests = false }: { client: Client; execution: ExecutionSummary; rests?: boolean }) {
  const t = useT();
  const actions = useContext(WaitActionsContext);
  const chat = e.chat!;
  const state = chatState(e);
  const title = chat.title || e.name || "Chat";
  const failed = state === "failed";
  const running = runningOf(chat);
  // The core lists 48 at most: the rest as a number.
  const beyond = Math.max(0, (chat.agents ?? 0) + (chat.jobs ?? 0) - running.length);
  return (
    <span className={`wait-chat${restClass(rests)}`} data-failed={failed || undefined}>
      <button
        type="button"
        className="wait-mark wait-chat-mark"
        aria-label={title}
        title={[title, chat.doing].filter(Boolean).join(" · ")}
        onClick={() => actions.chat(client, e.conversationId, chat.id, title)}
      >
        <ChatMark provider={chat.provider ?? e.provider} size={18} />
        {(state === "approval" || failed) && <span className="wait-chat-dot" data-tone={failed ? "failure" : "attention"} />}
      </button>
      {!failed &&
        running.map((r) => (
          <button
            type="button"
            key={r.id}
            className="wait-mark wait-chat-own"
            aria-label={r.name ?? (r.nature === "agent" ? t("orchestra.agentsStatusRow.subagentLabel") : t("chat.shared.backgroundProcess"))}
            title={[r.name, title].filter(Boolean).join(" · ")}
            onClick={() => actions.execution(client, nestedId(chat.id, r.id), r.name)}
          >
            {r.nature === "agent" ? <AgentAvatar id={r.id} provider={r.provider} conversationId={chat.id} size={16} live /> : <ProcessMark kind={r.nature} size={16} live />}
          </button>
        ))}
      {!failed && running.length > 0 && beyond > 0 && <span className="wait-chat-more">+{beyond}</span>}
      {!failed && <Signs agents={0} jobs={0} chats={chat.chatsAtWork ?? 0} size={11} />}
    </span>
  );
}

/** The started chats' marks, the first few and «+N»; each chat's own rest when its record says it (`resting`). */
function ChatMarks({ client, chats, resting }: { client: Client; chats: ExecutionSummary[]; resting: ReadonlySet<string> }) {
  const t = useT();
  const actions = useContext(WaitActionsContext);
  const shown = chatsShown(chats.length);
  return (
    <>
      {chats.slice(0, shown).map((e) => (
        <ChatInLine key={e.id} client={client} execution={e} rests={resting.has(e.chat!.id)} />
      ))}
      {chats.length > shown && (
        <button type="button" className="wait-more" aria-label={t("orchestra.agentsStatusRow.moreChats", { value: chats.length - shown })} onClick={() => actions.execution(client, null)}>
          +{chats.length - shown}
        </button>
      )}
    </>
  );
}

/**
 * The box of the marks: the chat's own work (agents first, then terminals), every one shown,
 * each its own mark and the way to itself; past a hairline, the chats it started. When they do
 * not fit on the line the box wraps onto another rather than cut a mark; the words give way first.
 */
function WaitBox({ client, own, chats, rest, resting }: { client: Client; own: ExecutionSummary[]; chats: ExecutionSummary[]; rest: boolean; resting: ReadonlySet<string> }) {
  const actions = useContext(WaitActionsContext);
  const now = Date.now();
  return (
    <span className="wait-box">
      {own.map((e) => (
        <button
          type="button"
          className={`wait-mark${restClass(rest)}`}
          key={e.id}
          aria-label={executionName(e)}
          title={[executionName(e), e.lastProgress ?? e.lastActivity, e.startedAt !== null ? formatElapsed(now - e.startedAt) : ""]
            .filter(Boolean)
            .join(" · ")}
          onClick={() => actions.execution(client, e.id)}
        >
          <ExecutionMark execution={e} size={18} />
        </button>
      ))}
      {own.length > 0 && chats.length > 0 && <span className="wait-div" aria-hidden="true" />}
      {chats.length > 0 && <ChatMarks client={client} chats={chats} resting={resting} />}
    </span>
  );
}

/**
 * What a paused run, or a chat at rest, waits for: the box of the marks and the words. The
 * words give way first when the line is narrow; nothing on them moves. `rest`: the chat this line
 * is of says nothing, or waits for the person (runRest.ts): its own marks stand still. Each chat it
 * started rests by its own record, and Orchestra's mark beats only while one of them is at work and
 * not resting.
 */
export function WaitTasks({ client, executions, lead = false, rest = false }: { client: Client; executions: ExecutionSummary[]; lead?: boolean; rest?: boolean }) {
  const actions = useContext(WaitActionsContext);
  const conversations = useStartedChats(client, executions);
  const { own, chats, live } = lineOf(executions, reportsOf(conversations));
  const resting = restingChats(conversations, chats);
  const working = chats.some((e) => ["running", "waiting"].includes(chatState(e)) && !resting.has(e.chat!.id));
  return (
    <span className="wait-tasks">
      {lead && chats.length > 0 && (
        <span className="wait-lead">
          <OrchestraMark size={18} working={working} />
        </span>
      )}
      <WaitBox client={client} own={own} chats={chats} rest={rest} resting={resting} />
      <button type="button" className="wait-label" onClick={() => openLive(actions, client, live)}>
        <LineWords own={own} chats={chats} />
      </button>
    </span>
  );
}

/**
 * The records of the chats these executions started, the only ones the line reads (their reports,
 * their rest): a running turn's line draws again when one of them changes, not at every chat's.
 */
function useStartedChats(client: Client, executions: readonly ExecutionSummary[]) {
  return useConversationsIn(client, executions.map((e) => e.chat?.id));
}

/** The started chats in the line whose own record rests (runRest.ts), read in one pass. */
function restingChats(conversations: readonly Conversation[], chats: readonly ExecutionSummary[]): ReadonlySet<string> {
  if (!chats.length) return NONE;
  const wanted = new Set(chats.map((e) => e.chat!.id));
  const out = new Set<string>();
  for (const c of conversations) if (wanted.has(c.id) && runRests(c)) out.add(c.id);
  return out;
}
const NONE: ReadonlySet<string> = new Set();

/**
 * At the end of a running turn's line: the chats it started that are at work, behind a small
 * Orchestra mark; nothing when it started none.
 */
export function RunningChats({ client, executions }: { client: Client; executions: ExecutionSummary[] }) {
  const conversations = useStartedChats(client, executions);
  const { chats } = lineOf(executions, reportsOf(conversations));
  if (!chats.length) return null;
  const resting = restingChats(conversations, chats);
  const working = chats.some((e) => ["running", "waiting"].includes(chatState(e)) && !resting.has(e.chat!.id));
  return (
    <span className="wait-box wait-running">
      <OrchestraMark size={13} working={working} />
      <span className="wait-div" aria-hidden="true" />
      <ChatMarks client={client} chats={chats} resting={resting} />
    </span>
  );
}

/**
 * Dettagliata only: how long they have been at it, since the oldest began, the
 * tokens they have used when the provider says, and their names while there is
 * room. A shell reports no tokens.
 */
export function WaitDetail({
  client,
  live,
  now,
}: {
  client: Client;
  live: ExecutionSummary[];
  now: number;
}) {
  const actions = useContext(WaitActionsContext);
  const since = Math.min(...live.map((e) => e.startedAt ?? Infinity));
  const reported = live.filter((e) => e.tokens !== undefined);
  const tokens = formatTokens(
    reported.reduce((sum, e) => sum + (e.tokens ?? 0), 0),
  );
  const unit = tokens.lastIndexOf(" ");
  return (
    <>
      {Number.isFinite(since) && (
        <>
          <span className="flow-footer-sep" aria-hidden="true">
            ·
          </span>
          <span className="flow-footer-number">
            <NumericText
              value={formatElapsed(now - since)}
              respectMotionPreference
            />
          </span>
        </>
      )}
      {!!reported.length && (
        <>
          <span className="flow-footer-sep" aria-hidden="true">
            ·
          </span>
          <span className="flow-footer-number">
            <NumericText
              value={tokens.slice(0, unit)}
              respectMotionPreference
            />
            {tokens.slice(unit)}
          </span>
        </>
      )}
      <button
        type="button"
        className="wait-names"
        onClick={() => openLive(actions, client, live)}
      >
        <span>{waitOrder(live).map((e) => e.chat?.title || executionName(e)).join(", ")}</span>
      </button>
    </>
  );
}

/**
 * Under a closed turn: what is still at work in the chat, and the way to it. An earlier turn's
 * shell counts too, as it does in the activity panel. It goes when all has ended. A clock only in
 * Dettagliata, which shows how long they have been at it.
 */
export function AgentsStatusRow({
  client,
  view,
}: {
  client: Client;
  view: TranscriptView;
}) {
  const executions = useCell(client.executions);
  const { live } = lineOf(executions);
  const now = useNow(live.length > 0 && view === "detailed");
  if (!live.length) return null;
  return (
    <div className="work-agents-status">
      <WaitTasks client={client} executions={executions} lead />
      {view === "detailed" && <WaitDetail client={client} live={live} now={now} />}
    </div>
  );
}
