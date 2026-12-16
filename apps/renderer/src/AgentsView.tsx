import { EmptyGlyph } from "./EmptyState";
import { intlLocale, t, useT } from "./i18n";
import { modelMatches } from "@cadrega/contracts";
import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ExecutionSummary, Item, Turn } from "@cadrega/contracts";
import type { AgentStopAnswer } from "../../../packages/contracts/src/continuity";
import { Cell, Client, LaneWindow, httpTransport } from "@cadrega/client";
import {
  commandPreview,
  executionName,
  executionNature,
  formatElapsed,
  isBackgroundProcess,
  laneBlocks,
  relativeTime,
  type LaneBlock,
  type LaneRow,
} from "../../../packages/client/src/work-log";
import {
  Clock,
  Entry,
  Motion,
  useDisclosure,
  type DisclosureState,
} from "./WorkLog";
import { TurnActions } from "./TurnActions";
import { ActivityDelegations } from "./ActivityDelegations";
import { useDelegations } from "./delegations";
import { ExecutionMark, ProcessMark } from "./AgentAvatar";
import { Icon, IconButton, useCell, useConversation } from "./ui";
import { HistoryEdge, useTimelinePaging } from "./timelinePaging";
import { workspaceStore, type WorkspaceTab } from "./workspaceState";
import { agentStopCommand, agentStopWords, KEPT_LANES, keptLanes, laneView, opensAsProcess, PROCESS_ELSEWHERE, startedUnder, useComputerLane, type Under } from "./agentsWindow";
import { TabParked } from "./tabParked";
import { modelStore, thinkingLabel } from "./models";
import { ChatMark, findKnownChat, isElsewhere, knownExecutions, LIST_MOVED, nestedId, parseNested, useOrchestraTree, type StopSaid } from "./orchestraChats";
import { armAnchor, armControl, onArmRefused } from "./surfaces/arming";
import { rootOf, treeAsks } from "./orchestraAsks";
import { budgetReached, headSpent, rootVersion, treeSpend } from "./orchestraSpend";
import { anyAtWork, buildNodes, copiesOf, cutsOf, flatten, forYouId, forYouOf, headWords, memoriesOf, openedOf, reportsOf } from "./orchestraTree";
import { ForYou, ForYouChats, MemoryFold, OrchestraHead, Rule, TabLevel, TreeBody } from "./OrchestraRows";
import "./agents-panel.css";

const isLive = (e: ExecutionSummary) =>
  e.status === "running" || e.status === "waiting";

/** A subagent or a process, as its row and its detail name the state. */
const STATE_LABEL: Record<ExecutionSummary["status"], string> = {
  get running() { return t("chat.shared.running"); },
  get waiting() { return t("chat.shared.waiting"); },
  get completed() { return t("orchestra.agentsView.completed"); },
  get failed() { return t("chat.shared.failedLabel"); },
  get stopped() { return t("chat.shared.stopped"); },
  get unobserved() { return t("orchestra.agentsView.outcomeNotReported"); },
};

/** Every second while anything runs; slower when only past times move. */
export function useNow(active: boolean, every = 1000) {
  const [now, setNow] = useState(Date.now);
  // Parked, no clock runs: the time is read when it comes back.
  const parked = useContext(TabParked);
  useEffect(() => {
    if (!active || parked) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [active, every, parked]);
  return now;
}
export function elapsed(e: ExecutionSummary, now: number) {
  if (e.startedAt === null) return null;
  return formatElapsed((e.endedAt ?? now) - e.startedAt);
}
/** A folder by its last steps, where the long ones differ. */
const folderTail = (path: string) => {
  const home = path.replace(/^(\/Users\/[^/]+|\/home\/[^/]+)(?=\/|$)/, "~");
  const steps = home.split("/");
  return home.length > 48 && steps.length > 4
    ? `…/${steps.slice(-3).join("/")}`
    : home;
};

/**
 * The Subagenti tab: what runs now, then the conversation's subagents, then
 * the processes its tools left in the background, each kind with its own mark.
 * A subagent opens on its lane; a process on its command and output. What it
 * shows is its tab's own, so two tabs show two agents, each named after it.
 */
export function AgentsView({
  client,
  tab,
}: {
  client: Client;
  tab: WorkspaceTab;
}) {
  const store = workspaceStore(client);
  const executions = useCell(client.executions);
  const selected = tab.agents?.executionId ?? null;
  const execution = selected
    ? executions.find((e) => e.id === selected)
    : undefined;
  // The tab's title follows the name, which can settle after it was chosen.
  const title = execution ? (execution.chat?.title ?? executionName(execution)).slice(0, 200) : null;
  useEffect(() => {
    if (title && title !== tab.title) store.rename(tab.id, title);
  }, [store, tab.id, tab.title, title]);
  return (
    <AgentsBody
      client={client}
      executions={executions}
      selected={selected}
      open={(id, name) => store.showExecution(id, name, tab.owner)}
      back={() => execution?.chat ? store.setExecution(tab.id, null) : store.showExecution(null, undefined, tab.owner)}
    />
  );
}

/**
 * The Subagenti page of a chat of another Computer, inside this window (contract T1): the same
 * view, whose lane is the WINDOW's: the one this Mac's shell says (`remotePanel.executionId`,
 * remoteWindow.ts), changed by asking it (`remote.panel {op: "agents"}`) with the panel as drawn.
 * Nothing of that Computer's layout is read or written. Its background processes are listed but
 * not opened: their output is read on that Computer.
 *
 * ONE page draws every Subagenti tab its chat has in this window (the list's, and one per
 * subagent): going from one tab to another is the shell saying another lane. So the lanes shown
 * last stay mounted, out of sight (`keptLanes`), and so does the list: the change shows the other
 * as it was left (its records, where it was read, what was unfolded), nothing is read again and
 * no word of waiting is said. A lane kept is let go when more than `KEPT_LANES` were shown since.
 *
 * A lane of a chat the mother started (`<chat>@<execution>`) is followed on a connection of its
 * own (`NestedDetail`), and is hers only while that chat is still one she started, as the chats'
 * links say now (`startedUnder`). Let go («Scollega») while its lane is in front or kept, the lane
 * is let go at once: unmounted, its connection closed, the list in its place. The shell stops
 * telling the lane too (remote_tab/layout.rs `without_orphans`); this is for what it does not tell.
 */
export function ComputerAgentsView({ client }: { client: Client }) {
  const executions = useCell(client.executions);
  const listed = useCell(client.executionsListed) !== null;
  const chats = useCell(client.conversations);
  const chatsRead = useCell(client.bootstrap) !== null;
  const parked = useContext(TabParked);
  const lane = useComputerLane();
  const under = (id: string | null): Under => {
    const nested = parseNested(id);
    return nested ? startedUnder(chatsRead ? chats : null, lane.owner, nested.chatId) : "under";
  };
  const [held, setHeld] = useState<readonly string[]>([]);
  const kept = keptLanes(held, lane.selected, KEPT_LANES, (id) => under(id) !== "not");
  if (kept !== held) setHeld(kept);
  const view = (id: string | null) =>
    laneView({ selected: id, nested: !!parseNested(id), execution: id ? executions.find((e) => e.id === id) : undefined, listed, remote: true, under: under(id) });
  // The lane in front, when it shows one; else the list is.
  const front = view(lane.selected) === "list" ? null : lane.selected;
  // A whole chat its agent started opens at the right, never here: a tab left on one goes back to the list.
  const onChat = !!(lane.selected && executions.find((e) => e.id === lane.selected)?.chat);
  const leave = useRef(lane.back);
  leave.current = lane.back;
  useEffect(() => {
    if (onChat) leave.current();
  }, [onChat]);
  return (
    <>
      <div className="sa-kept" data-kept="list" hidden={front !== null}>
        {/* Out of sight it ticks no clock (`useNow`). */}
        <TabParked.Provider value={parked || front !== null}>
          <InFront.Provider value={front === null}>
            <Overview client={client} executions={executions} listed={listed} onOpen={lane.open} remote />
          </InFront.Provider>
        </TabParked.Provider>
      </div>
      {/* In a fixed order: a lane coming in front moves no element, so none loses where it was read. */}
      {[...kept].sort().map((id) => (
        <div key={id} className="sa-kept" data-kept={id} hidden={id !== front}>
          <InFront.Provider value={id === front}>
            <LaneBody client={client} executions={executions} listed={listed} id={id} open={lane.open} back={lane.back} remote under={under(id)} />
          </InFront.Provider>
        </div>
      ))}
    </>
  );
}

/**
 * Whether a view is the one shown, of those a page keeps mounted (`ComputerAgentsView`): a lane's
 * timeline out of sight has no size, so it follows no tail and notes no scroll, and puts itself
 * back where it was when it shows again. True everywhere else.
 */
const InFront = createContext(true);

function AgentsBody({
  client,
  executions,
  selected,
  open,
  back,
  remote = false,
}: {
  client: Client;
  executions: ExecutionSummary[];
  selected: string | null;
  open: (id: string, name?: string) => void;
  back: () => void;
  /** A chat of another Computer: its processes are not opened, its stops are its own (`remote`). */
  remote?: boolean;
}) {
  // The chat's list as read: before it, an empty list is not «none» and a lane not in it is not gone.
  const listed = useCell(client.executionsListed) !== null;
  const execution = selected
    ? executions.find((e) => e.id === selected)
    : undefined;
  // A whole chat its agent started opens at the right, never here: a tab left on one (an
  // older tab, a row of the last round) goes back to the list.
  const onChat = !!(selected && execution?.chat);
  const leave = useRef(back);
  leave.current = back;
  useEffect(() => {
    if (onChat) leave.current();
  }, [onChat]);
  if (selected && laneView({ selected, nested: !!parseNested(selected), execution, listed, remote }) !== "list")
    return <LaneBody key={selected} client={client} executions={executions} listed={listed} id={selected} open={open} back={back} remote={remote} />;
  return <Overview client={client} executions={executions} listed={listed} onOpen={open} remote={remote} />;
}

/**
 * One lane, by its id (`laneView`): a subagent of a chat its agent started on that chat's lane,
 * a process on its command and output, a subagent on its lane; asked for before the chat's list
 * is read, its frame with no word. Nothing for an id that shows the list instead.
 */
function LaneBody({
  client,
  executions,
  listed,
  id,
  open,
  back,
  remote,
  under,
}: {
  client: Client;
  executions: ExecutionSummary[];
  listed: boolean;
  id: string;
  open: (id: string, name?: string) => void;
  back: () => void;
  remote: boolean;
  /** For a lane of a chat the mother started, on another Computer's page: whether it still is one (`startedUnder`). */
  under?: Under;
}) {
  const t = useT();
  const nested = parseNested(id);
  const execution = executions.find((e) => e.id === id);
  const view = laneView({ selected: id, nested: !!nested, execution, listed, remote, under });
  if (view === "nested" && nested)
    // A subagent of a chat its agent started: that chat's lane, followed while it shows.
    return (
      <NestedDetail
        key={id}
        client={client}
        chatId={nested.chatId}
        executionId={nested.executionId}
        onBack={back}
        onOpen={(inner, name) => open(nestedId(nested.chatId, inner), name)}
        remote={remote}
      />
    );
  if (view === "process" && execution)
    return <ProcessDetail key={execution.id} client={client} execution={execution} onBack={back} />;
  if (view === "lane" && execution)
    // A workflow whose agents ran inside it keeps its lane.
    return <ExecutionDetail key={execution.id} client={client} execution={execution} executions={executions} onBack={back} onOpen={open} remote={remote} />;
  if (view === "wait")
    return (
      <div className="sa-view sa-detail" data-lane={id} data-lane-wait="">
        <IconButton name="back" label={t("orchestra.agentsView.backToList")} onClick={back} />
      </div>
    );
  return null;
}

/**
 * A subagent of a chat its agent started, on its lane. The lane is that chat's, not this
 * tab's: a second client follows that chat for its lanes and summaries only
 * (`Client.followLanes`), on a connection of its own, while the lane shows. Parked, or left,
 * it is disposed and its connection closed; back on screen it follows again and reads the
 * lane's latest page.
 */
function NestedDetail({
  client,
  chatId,
  executionId,
  onBack,
  onOpen,
  remote = false,
}: {
  client: Client;
  chatId: string;
  executionId: string;
  onBack: () => void;
  onOpen: (id: string, name?: string) => void;
  remote?: boolean;
}) {
  const t = useT();
  const parked = useContext(TabParked);
  const [follower, setFollower] = useState<Client | null>(null);
  useEffect(() => {
    if (parked) return;
    const other = new Client(httpTransport());
    let gone = false;
    other
      .followLanes(chatId)
      .then(() => !gone && setFollower(other))
      .catch((error) => !gone && client.error.set(String(error)));
    return () => {
      gone = true;
      setFollower(null);
      other.dispose();
    };
  }, [client, chatId, parked]);
  const followed = useCell(follower?.executions ?? NO_EXECUTIONS);
  const execution =
    followed.find((e) => e.id === executionId) ??
    knownExecutions(chatId)?.find((e) => e.id === executionId);
  // The chat it belongs to, as the starter's summaries tell it: its mark and title in the head.
  const starter = useCell(client.executions);
  const chat = starter.find((e) => e.chat?.id === chatId)?.chat ?? findKnownChat(chatId);
  const where = (
    <span className="sa-nested-where" title={chat?.title ? t("orchestra.agentsView.in", { title: chat.title }) : undefined}>
      <ChatMark provider={chat?.provider} size={14} />
      <span>{chat?.title ?? t("chat.shared.startedChat")}</span>
    </span>
  );
  if (follower && execution)
    return (
      <ExecutionDetail
        client={follower}
        execution={execution}
        executions={followed}
        onBack={onBack}
        onOpen={(id) => onOpen(id, followed.find((e) => e.id === id)?.name)}
        where={where}
        remote={remote}
        laneId={nestedId(chatId, executionId)}
      />
    );
  return (
    <div className="sa-view sa-detail" data-lane={nestedId(chatId, executionId)}>
      <IconButton name="back" label={t("orchestra.agentsView.backToList")} onClick={onBack} />
      {/* On a page of another Computer the window has said the tab is opening: no second word of waiting here. */}
      {(follower || !remote) && (
        <div className="sa-empty">
          {follower ? t("orchestra.agentsView.thisSubagentIsNoLongerInThat") : t("orchestra.agentsView.loadingActivity")}
        </div>
      )}
    </div>
  );
}
const NO_EXECUTIONS = new Cell<ExecutionSummary[]>([]);

/** Sections the reader folded, for as long as the app runs. */
const foldedSections = new Set<string>();

/**
 * The list, read top to bottom as one tree: the chat's own subagents and background work as
 * before (what runs, then the ended subagents, then the processes); then Orchestra, under
 * its mark, with each chat its agent started and, nested under it, what that chat started
 * itself, as deep as it goes.
 */
function Overview({
  client,
  executions,
  listed = true,
  onOpen,
  remote = false,
}: {
  client: Client;
  executions: ExecutionSummary[];
  /** The chat's list has been read: before it, having none says nothing (`Client.executionsListed`). */
  listed?: boolean;
  onOpen: (id: string, name?: string) => void;
  remote?: boolean;
}) {
  const t = useT();
  const owner = useCell(client.executionsListed) ?? "";
  const parked = useContext(TabParked);
  const { rows, refresh } = useDelegations(client, owner, parked || !owner);
  const jobs = rows.filter((row) => row.orchestraKey);
  const own = executions.filter((e) => !e.chat);
  const chats = executions.filter((e) => !!e.chat);
  const live = own.filter(isLive);
  const ended = own
    .filter((e) => !isLive(e))
    .sort((a, b) => (b.endedAt ?? b.lastSeq) - (a.endedAt ?? a.lastSeq));
  // Subagents lead what runs; inside each kind, the latest to move first.
  const running = [...live].sort(
    (a, b) =>
      Number(isBackgroundProcess(a)) - Number(isBackgroundProcess(b)) ||
      b.lastSeq - a.lastSeq,
  );
  const agents = ended.filter((e) => !isBackgroundProcess(e));
  const processes = ended.filter((e) => isBackgroundProcess(e));
  // A clock only while something here shows a running time: the chat's own subagents and
  // processes at work. Orchestra's rows show none (their times are in their tips), and at rest
  // nothing ticks; a past time («6 m fa») is read again whenever the list draws again.
  const ticking = useNow(live.length > 0);
  const now = live.length > 0 ? ticking : Date.now();
  const [folded, setFolded] = useState(() => new Set(foldedSections));
  const toggle = (id: string) => {
    if (!foldedSections.delete(id)) foldedSections.add(id);
    setFolded(new Set(foldedSections));
  };
  const section = (id: string, label: string, list: ExecutionSummary[]) =>
    list.length > 0 && (
      <section className="sa-group" key={id} data-section={id}>
        <button
          type="button"
          className="sa-section"
          aria-expanded={!folded.has(id)}
          onClick={() => toggle(id)}
        >
          <span className="sa-section-label">{label}</span>
          <span className="sa-section-chevron" data-open={!folded.has(id)}>
            <Icon name="right" />
          </span>
          <span className="sa-section-count">{list.length}</span>
        </button>
        {!folded.has(id) &&
          list.map((e) => (
            <ExecutionRow key={e.id} execution={e} now={now} onOpen={remote && opensAsProcess(e) ? undefined : onOpen} />
          ))}
      </section>
    );
  return (
    <div className="sa-view">
      {listed && !executions.length && !jobs.length && (
        <div className="sa-empty sa-empty-list">
          <EmptyGlyph kind="agents" size={44} />
          <strong>{t("orchestra.agentsView.noSubagentsTitle")}</strong>
          <span>{t("orchestra.agentsView.noSubagentsOrBackgroundProcessesInThis")}</span>
        </div>
      )}
      {section("live", t("chat.shared.running"), running)}
      {section("agents", t("chat.shared.subagents"), agents)}
      {section("processes", t("chat.shared.backgroundProcesses"), processes)}
      {jobs.length > 0 && (
        <section className="sa-group sa-orchestra-jobs" aria-label={t("orchestra.agentsView.orchestraOnOtherComputers")}>
          <ActivityDelegations client={client} owner={owner} rows={jobs} standalone onChanged={refresh} />
        </section>
      )}
      {chats.length > 0 && <OrchestraSection client={client} chats={chats} onOpen={onOpen} />}
    </div>
  );
}

/**
 * Orchestra in the Subagenti, as the design «D» draws it (15 November 2026): the heading (the
 * mark, the states counted or «Finito · 4 chat in 25 min», what the work used against its budget,
 * the «⋯» with the budget and «Ferma tutte»), «Per te» with what waits for the person, then the
 * tree level by level, the finished in levels: each active chat on two lines with what it runs
 * under it (its subagents and processes at work, the ended ones folded, its own chats), then
 * what ended badly, then «N finite» folded at its level. A score heads its own chats; a fork's
 * memories of the original's chats are one folded line at the end.
 */
function OrchestraSection({
  client,
  chats,
  onOpen,
}: {
  client: Client;
  chats: ExecutionSummary[];
  onOpen: (id: string, name?: string) => void;
}) {
  const owner = chats[0]!.conversationId;
  // The tree's first chat keeps its asks and its budget on its conversation, pushed as they change.
  const conversations = useCell(client.conversations);
  const rootId = rootOf(conversations, owner);
  const root = conversations.find((c) => c.id === rootId);
  const { scores, tree, chats: read, reload } = useOrchestraTree(client, owner, chats, rootVersion(root));
  // A report read shows at once: its own conversation says it before the summaries do.
  const nodes = buildNodes(chats, read, reportsOf(conversations));
  const cuts = cutsOf(conversations);
  const first = owner === rootId;
  // Only what the person alone can unblock (an ask, an account to sign in again until they open it); each chat once.
  const items = forYouOf(nodes, treeAsks(conversations, owner, tree?.asks), openedOf(conversations));
  const inForYou = new Set(items.map(forYouId));
  const reached = budgetReached(tree, root);
  const waits = items.length > 0 || reached || !!tree?.full;
  return (
    <section className="sa-group sa-orchestra od-section" data-kind="tab" data-section="orchestra">
      <OrchestraHead
        kind="tab"
        client={client}
        owner={owner}
        root={rootId}
        rootConversation={root}
        tree={tree}
        words={headWords(nodes, cuts, first ? tree?.work : undefined, copiesOf(conversations), inForYou)}
        figure={treeSpend(tree, headSpent(chats.filter((e) => !isElsewhere(e)), tree, first))}
        working={anyAtWork(nodes)}
        onChange={reload}
      />
      <ForYou
        kind="tab"
        client={client}
        owner={owner}
        root={rootId}
        rootConversation={root}
        tree={tree}
        reached={reached}
        items={items}
        conversations={conversations}
        onMore={reload}
      />
      {waits && <Rule />}
      <ForYouChats.Provider value={inForYou}>
        <TreeBody
          nodes={nodes}
          scores={scores}
          all={flatten(nodes)}
          level={(list, key) => <TabLevel client={client} owner={owner} nodes={list} cuts={cuts} parent={key} onOpen={onOpen} />}
        />
      </ForYouChats.Provider>
      <MemoryFold client={client} owner={owner} kind="tab" memories={memoriesOf(chats)} />
    </section>
  );
}

/**
 * One row, at the sidebar's two-line measure: the mark, the name and its time,
 * then what it is doing or how it went. A process shows its command.
 */
function ExecutionRow({
  execution: e,
  now,
  onOpen,
}: {
  execution: ExecutionSummary;
  now: number;
  /** None: the row is read, not opened (a process of another Computer, `PROCESS_ELSEWHERE`). */
  onOpen?: (id: string) => void;
}) {
  const t = useT();
  const live = isLive(e);
  const process = isBackgroundProcess(e);
  const time = live
    ? (elapsed(e, now) ?? "")
    : e.endedAt !== null
      ? relativeTime(e.endedAt, now)
      : "";
  const meta: ReactNode[] = [];
  if (e.status !== "completed" && e.status !== "running")
    meta.push(
      <span key="state" className="sa-meta-state" data-status={e.status}>
        {STATE_LABEL[e.status]}
      </span>,
    );
  if (process) {
    if (e.command)
      meta.push(
        <code key="command" className="sa-meta-command">
          {commandPreview(e.command)}
        </code>,
      );
    else if (e.lastProgress)
      meta.push(
        <span key="progress" className="sa-meta-text">
          {e.lastProgress}
        </span>,
      );
  } else if (live)
    meta.push(
      <span key="progress" className="sa-meta-text">
        {e.lastProgress ?? e.lastActivity ?? t("orchestra.agentsView.processing")}
      </span>,
    );
  else {
    const took =
      e.startedAt !== null && e.endedAt !== null && e.endedAt - e.startedAt >= 1000
        ? elapsed(e, now)
        : null;
    if (took) meta.push(<span key="took">{took}</span>);
    if (e.tools)
      meta.push(
        <span key="tools">
          {e.tools === 1 ? t("orchestra.agentsView.1Tool") : t("orchestra.agentsView.tools", { tools: e.tools })}
        </span>,
      );
  }
  // Every row keeps its second line: at least, how it went.
  if (!meta.length)
    meta.push(
      <span key="state" className="sa-meta-state" data-status={e.status}>
        {STATE_LABEL[e.status]}
      </span>,
    );
  const body = (
    <>
      <span className="sa-avatar">
        <ExecutionMark execution={e} size={18} />
      </span>
      <span className="sa-text">
        <span className="sa-title">
          <span className="sa-name">{executionName(e)}</span>
          <span className="sa-time">{time}</span>
        </span>
        <span className="sa-meta">
          {meta.flatMap((part, i) =>
            i
              ? [<span key={`sep${i}`} className="sa-meta-sep" aria-hidden="true" />, part]
              : [part],
          )}
        </span>
      </span>
    </>
  );
  // What the window scenes' look reads of the row (apps/desktop/check-t1-page.ts): never its name.
  const marks = { "data-row-id": e.id, "data-row-nature": process ? "process" : "subagent", "data-row-state": e.status };
  if (!onOpen)
    return (
      <div
        className={`sa-row is-still${live ? " is-live" : ""}`}
        data-nature={executionNature(e)}
        {...marks}
        title={[process && e.command ? e.command : null, PROCESS_ELSEWHERE].filter(Boolean).join("\n")}
      >
        {body}
      </div>
    );
  return (
    <button
      type="button"
      className={`sa-row${live ? " is-live" : ""}`}
      data-nature={executionNature(e)}
      {...marks}
      data-row-open=""
      onClick={() => onOpen(e.id)}
      title={process && e.command ? e.command : undefined}
    >
      {body}
    </button>
  );
}

/**
 * Stop an execution from its detail; the provider reports the outcome. A subagent is stopped
 * ALONE, as its row was drawn (delivery 1): `execution.stop` with its subject, the activation the
 * row was drawn with; the core checks it before any effect, and a provider that cannot stop one
 * subagent says so (the run is never stopped instead). The same on this Mac and on another
 * Computer's page, where it is the only stop its door lets through. A background process is
 * stopped by the bare form, on this Mac's own pages only.
 */
/** A lane as the anchor of its stop (surfaces/arming.ts): the subagent as drawn, with its activation. */
const laneAnchor = (execution: ExecutionSummary) => armAnchor(`lane:${execution.conversationId}:${execution.id}:${execution.activations.at(-1)?.id ?? ""}`);

function useStopButton(client: Client, execution: ExecutionSummary, remote = false) {
  const [stopping, setStopping] = useState(false);
  const [said, setSaid] = useState<StopSaid>(null);
  const activation = execution.activations.at(-1)?.id;
  // A subagent is stopped by its subject as drawn (agentsWindow.ts); a process by the bare form.
  const command = agentStopCommand(execution);
  useEffect(() => setSaid(null), [execution.id, activation]);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), 8000);
    return () => clearTimeout(timer);
  }, [said]);
  // A press refused because the lane changed under it (surfaces/arming.ts): said beside the stop.
  const button = useRef<HTMLButtonElement>(null);
  const offeredNow = isLive(execution) && (!remote || !!command);
  useEffect(() => onArmRefused(button.current, () => setSaid({ key: "moved", words: LIST_MOVED })), [offeredNow]);
  const agent = !!command;
  const stop = async () => {
    setStopping(true);
    try {
      if (command) {
        setSaid(agentStopWords(await client.request<AgentStopAnswer>(command)));
      } else {
        const result = await client.request<{
          accepted: boolean;
          reason?: string;
        }>({
          method: "execution.stop",
          conversationId: execution.conversationId,
          executionId: execution.id,
        });
        if (!result.accepted && result.reason) client.error.set(result.reason);
      }
    } catch (error) {
      // The core's refusal says itself (`state`: it started again since it was drawn; `wrong_chat`).
      if (agent) setSaid({ key: "refused", words: error instanceof Error ? error.message : String(error) });
      else client.error.set(String(error));
    } finally {
      setStopping(false);
    }
  };
  const control = execution.control;
  // Another Computer's: a subagent only, with its subject; its processes are that Computer's to stop.
  const offered = isLive(execution) && (!remote || agent);
  return (
    <>
      {said && (
        <span className="sa-stop-said" role="status" data-row-said={said.key}>
          {said.words}
        </span>
      )}
      {offered && (
        <button
          ref={button}
          type="button"
          className="sa-stop"
          data-row-stop=""
          {...armControl}
          title={
            control?.stop === "requested"
              ? t("orchestra.agentsView.stopRequested")
              : control?.stop === "failed"
                ? t("orchestra.agentsView.couldNotStop", { value: control.error ?? "" })
                : isBackgroundProcess(execution)
                  ? t("orchestra.agentsView.stopThisProcess")
                  : t("orchestra.agentsView.stopThisAgent")
          }
          disabled={stopping || control?.stop === "requested"}
          onClick={() => void stop()}
        >
          <Icon name="stop" />
        </button>
      )}
    </>
  );
}

function ExecutionDetail({
  client,
  execution,
  executions,
  onBack,
  onOpen,
  where,
  remote = false,
  laneId,
}: {
  client: Client;
  execution: ExecutionSummary;
  executions: ExecutionSummary[];
  onBack: () => void;
  onOpen: (id: string) => void;
  /** In place of the model: the chat it belongs to, when that is not this tab's. */
  where?: ReactNode;
  remote?: boolean;
  /** The lane's id as its tab names it (a subagent of a started chat: `<chat>@<execution>`). */
  laneId?: string;
}) {
  const t = useT();
  // The lane window lives as long as the detail: closing it releases the
  // records and stops the child's tokens from travelling to this client.
  const [lane] = useState(() => client.lane(execution.id));
  useEffect(() => () => client.closeLane(execution.id), [client, execution.id]);
  // Model and effort as the conversation runs them, in the reference's corner.
  const conversation = useConversation(client, execution.conversationId);
  const catalog = useCell(modelStore(client).catalog);
  const rawModel = execution.model ?? execution.requestedModel;
  const provider = execution.provider ?? conversation?.provider;
  const model =
    rawModel && provider
      ? catalog.models.find(
          (m) =>
            m.provider === provider &&
            modelMatches(m, {
              provider: m.provider,
              providerInstanceId: m.providerInstanceId,
              model: rawModel,
            }),
        )
      : undefined;
  const modelLabel = [
    model?.label ?? rawModel,
    execution.effort ? thinkingLabel(execution.effort) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const stop = useStopButton(client, execution, remote);
  return (
    <div className="sa-view sa-detail" data-lane={laneId ?? execution.id} {...laneAnchor(execution)}>
      <LaneTimeline
        client={client}
        lane={lane}
        execution={execution}
        executions={executions}
        onOpen={onOpen}
      />
      <div className="sa-lane-actions" role="group" aria-label={execution.name}>
        <IconButton name="back" label={t("orchestra.agentsView.backToList")} onClick={onBack} />
        {where ?? (modelLabel ? <span className="sa-model">{modelLabel}</span> : null)}
        {stop}
      </div>
    </div>
  );
}

type PartRef = { id: string; kind: string; length: number };
/** The parts of a process worth reading, by the name a person gives them. */
const partLabel = (p: PartRef) =>
  p.kind === "output"
    ? p.id === "stderr"
      ? t("orchestra.agentsView.errors")
      : "Output"
    : p.kind === "summary" || p.kind === "progress"
      ? t("orchestra.agentsView.outcome")
      : p.kind === "error"
        ? t("orchestra.agentsView.error")
        : null;
const PART_TAIL = 16_384;
const PROCESS_KIND_LABEL = {
  get shell() { return t("chat.shared.backgroundProcess"); },
  get monitor() { return t("orchestra.agentsView.backgroundMonitor"); },
  get mcp() { return t("orchestra.agentsView.backgroundMCPTask"); },
  get workflow() { return t("orchestra.agentsView.backgroundWorkflow"); },
} as const;

/**
 * A background process: its command and folder, how long it ran, and what it
 * reported, read from the conversation's own record. While it runs the
 * output's tail is read again every two seconds.
 */
function ProcessDetail({
  client,
  execution,
  onBack,
}: {
  client: Client;
  execution: ExecutionSummary;
  onBack: () => void;
}) {
  const t = useT();
  const live = isLive(execution);
  const now = useNow(live);
  const stop = useStopButton(client, execution);
  const [parts, setParts] = useState<
    { id: string; label: string; text: string; cut: boolean; prose: boolean }[] | null
  >(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false,
      timer = 0;
    const read = async () => {
      try {
        const item = await client.request<{ parts: PartRef[] }>({
          method: "history",
          action: "show",
          conversationId: execution.conversationId,
          itemId: execution.id,
        });
        const present = item.parts.filter((p) => p.length > 0 && partLabel(p));
        // The progress line repeats the summary once the summary exists.
        const shown = present.filter(
          (p) =>
            p.kind !== "progress" || !present.some((q) => q.kind === "summary"),
        );
        const texts = await Promise.all(
          shown.map((p) =>
            client.request<{ text: string }>({
              method: "history",
              action: "show",
              conversationId: execution.conversationId,
              itemId: execution.id,
              partId: p.id,
              offset: Math.max(0, p.length - PART_TAIL),
            }),
          ),
        );
        if (cancelled) return;
        setParts(
          shown.map((p, i) => ({
            id: p.id,
            prose: p.kind === "summary" || p.kind === "progress",
            label: partLabel(p)!,
            text: texts[i]!.text,
            cut: p.length > PART_TAIL,
          })),
        );
        setError("");
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
      if (!cancelled && live) timer = window.setTimeout(read, 2000);
    };
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, execution.conversationId, execution.id, live]);
  const nature = executionNature(execution);
  const started =
    execution.startedAt !== null
      ? new Date(execution.startedAt).toLocaleString(intlLocale(), {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        })
      : null;
  return (
    <div className="sa-view sa-detail" data-lane={execution.id} {...laneAnchor(execution)}>
      <header className="sa-head">
        <IconButton name="back" label={t("orchestra.agentsView.backToList")} onClick={onBack} />
        <span className="sa-avatar">
          <ProcessMark
            kind={nature === "agent" ? "shell" : nature}
            live={live}
            size={20}
          />
        </span>
        <span className="sa-name">{executionName(execution)}</span>
        <span className="sa-model" data-status={execution.status}>
          {STATE_LABEL[execution.status]}
        </span>
        {stop}
      </header>
      <div className="sa-process">
        <div className="sa-meta sa-process-facts">
          {[
            PROCESS_KIND_LABEL[nature === "agent" ? "shell" : nature],
            started && t("orchestra.agentsView.started", { started }),
            elapsed(execution, now) &&
              `${live ? t("chat.shared.for") : t("orchestra.agentsView.duration")} ${elapsed(execution, now)}`,
          ]
            .filter(Boolean)
            .flatMap((fact, i) => [
              ...(i ? [<span key={`sep${i}`} className="sa-meta-sep" aria-hidden="true" />] : []),
              <span key={i}>{fact}</span>,
            ])}
        </div>
        {execution.command && (
          <section className="sa-process-part">
            <div className="sa-process-label">{t("orchestra.agentsView.command")}</div>
            <pre className="sa-process-command">{execution.command}</pre>
            {execution.cwd && (
              <div className="sa-process-cwd" title={execution.cwd}>
                in {folderTail(execution.cwd)}
              </div>
            )}
          </section>
        )}
        {parts?.map((part) => (
          <section key={part.id} className="sa-process-part">
            <div className="sa-process-label">{part.label}</div>
            {part.prose ? (
              <p className="sa-process-prose">{part.text}</p>
            ) : (
              <pre className="sa-process-output">
                {part.cut ? "…\n" : ""}
                {part.text}
              </pre>
            )}
          </section>
        ))}
        {parts && !parts.length && (
          <div className="sa-empty">
            {live
              ? t("orchestra.agentsView.noOutputYetTheProcessIsRunning")
              : t("orchestra.agentsView.theProcessLeftNoOutputInThis")}
          </div>
        )}
        {error && <div className="sa-empty">{error}</div>}
      </div>
    </div>
  );
}

/** "Messaggio inviato a Agente due", "Messaggio inviato al genitore". */
function eventLabel(
  item: Item,
  executions: ExecutionSummary[],
  self: ExecutionSummary,
) {
  const receivers = item.activity?.collaboration?.receiverThreadIds ?? [];
  const names = receivers.map(
    (thread) => executions.find((e) => e.nativeThreadId === thread)?.name,
  );
  if (receivers.length && names.every((n) => !n))
    return t("orchestra.agentsView.messageSentToParent");
  if (names.some(Boolean))
    return t("orchestra.agentsView.messageSentTo", { filter: names.filter(Boolean).join(", ") });
  if (item.title === "SendMessage") {
    try {
      const input = JSON.parse(
        item.parts?.find((p) => p.id === "input")?.text ?? "{}",
      );
      const to = String(input.to ?? "");
      const target = executions.find(
        (e) => e.taskId === to || e.id === to || e.name === to,
      );
      if (target && target.id !== self.id)
        return t("orchestra.agentsView.messageSentTo", { filter: target.name });
      if (to) return t("orchestra.agentsView.messageSentTo", { filter: to });
    } catch {
      /* no readable input */
    }
  }
  return t("orchestra.agentsView.messageSent");
}

const LaneTimeline = memo(function LaneTimeline({
  client,
  lane,
  execution,
  executions,
  onOpen,
}: {
  client: Client;
  lane: LaneWindow;
  execution: ExecutionSummary;
  executions: ExecutionSummary[];
  onOpen: (id: string) => void;
}) {
  const t = useT();
  const ids = useCell(lane.ids),
    layout = useCell(lane.layout),
    before = useCell(lane.before),
    error = useCell(lane.error),
    // Its first page read: before it, having no record says nothing.
    read = useCell(lane.read);
  const shown = useContext(InFront);
  const activations = execution.activations;
  const blocks = useMemo(
    () =>
      laneBlocks(
        ids.map((id) => lane.items.get(id)!.get()),
        (id) => {
          const a = activations.find((a) => a.id === id);
          return a && (a.status === "running" || a.status === "waiting");
        },
      ),
    [ids, layout, lane, activations],
  );
  const disclosures = useRef<DisclosureState>(new Map());
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const top = useRef(0);
  // Follow the tail while the agent works; a reader who scrolled up stays put.
  useEffect(() => {
    const e = scroller.current;
    if (e && shown && pinned.current) e.scrollTop = e.scrollHeight;
  }, [ids, layout, shown]);
  // Kept out of sight it had no size: shown again, the tail if it followed it, else where it was read.
  useLayoutEffect(() => {
    const e = scroller.current;
    if (e && shown) e.scrollTop = pinned.current ? e.scrollHeight : top.current;
  }, [shown]);
  // The chat's own paging: earlier activity arrives by itself, what is read holds still.
  const paging = useTimelinePaging({
    scroller,
    store: lane,
    anchors: "[data-item-id]",
    holdsPosition: () => !pinned.current,
  });
  const onScroll = () => {
    const e = scroller.current;
    // Out of sight it has no size: nothing it reports there is the reader's.
    if (!e || !shown || !e.clientHeight) return;
    const gap = e.scrollHeight - e.scrollTop - e.clientHeight;
    pinned.current = gap < 80;
    top.current = e.scrollTop;
    lane.followTail = pinned.current;
    paging.onScroll();
  };
  const live = isLive(execution);
  return (
    <div
      className="sa-lane"
      ref={scroller}
      onScroll={onScroll}
      onWheel={(event) => paging.onWheel(event.deltaY)}
      onPointerDownCapture={(event) => {
        if (event.target === scroller.current) paging.release();
      }}
    >
      {error && <div className="sa-empty">{error}</div>}
      {read && !ids.length && !error && (
        <div className="sa-empty">
          {live
            ? t("orchestra.agentsView.waitingForTheFirstActivity")
            : t("orchestra.agentsView.noActivityRecorded")}
        </div>
      )}
      {before !== null && (
        <HistoryEdge
          loading={paging.loading === "older"}
          label={t("orchestra.agentsView.loadingEarlierActivity")}
        />
      )}
      <div className="sa-lane-body">
        {blocks.map((block, i) => (
          <Activation
            key={block.activationId || i}
            block={block}
            activation={execution.activations.find(
              (a) => a.id === block.activationId,
            )}
            first={i === 0 && before === null}
            client={client}
            lane={lane}
            execution={execution}
            executions={executions}
            disclosures={disclosures.current}
            onOpen={onOpen}
          />
        ))}
      </div>
    </div>
  );
});

/**
 * One activation of the agent, in the chat's own work section: the input it
 * received as a user message, the clock header with its rule, the register
 * behind the chevron, the agent's prose as the reply, the reply's actions.
 */
function Activation({
  block,
  activation,
  first,
  client,
  lane,
  execution,
  executions,
  disclosures,
  onOpen,
}: {
  block: LaneBlock;
  activation?: ExecutionSummary["activations"][number];
  first: boolean;
  client: Client;
  lane: LaneWindow;
  execution: ExecutionSummary;
  executions: ExecutionSummary[];
  disclosures: DisclosureState;
  onOpen: (id: string) => void;
}) {
  const t = useT();
  const live = activation
    ? activation.status === "running" || activation.status === "waiting"
    : block.live;
  const turn: Turn = {
    id: block.activationId,
    conversationId: execution.conversationId,
    runId: activation?.runId ?? execution.runId,
    selection: { provider: "claude", model: "", effort: "", fast: false },
    effectiveModel: null,
    workspace: "",
    providerInstanceId: "",
    sessionBindingId: null,
    sessionGeneration: null,
    status: live
      ? "running"
      : activation?.status === "failed"
        ? "failed"
        : activation?.status === "stopped"
          ? "interrupted"
          : "completed",
    startedAt: activation?.startedAt ?? Number.NaN,
    endedAt: activation?.endedAt ?? null,
    startSeq: activation?.startSeq ?? 0,
    endSeq: activation?.endSeq ?? null,
    native: {},
    checkpoint: null,
    legacy: activation?.startedAt == null,
  };
  const hasWork = block.rows.length > 0 || !!block.thinking;
  const [expanded, toggle] = useDisclosure(
    `activation:${block.activationId}`,
    disclosures,
    false,
  );
  const open = live || expanded;
  // Rows of the register and of the reply read the same: the chat's own entries.
  const laneRow = (row: LaneRow) =>
    row.type === "event" ? (
      <div key={row.item.id} className="sa-event" data-item-id={row.item.id}>
        <Icon name="forkChat" />
        <span>{eventLabel(row.item, executions, execution)}</span>
      </div>
    ) : (
      <Entry
        key={row.entry.id}
        entry={row.entry}
        client={client}
        live={live}
        disclosures={disclosures}
        store={lane}
        onOpenAgent={onOpen}
        groupsOpen
      />
    );
  const answer = block.tail.flatMap((row) =>
    row.type === "entry"
      ? row.entry.ids.filter(
          (id) => lane.items.get(id)?.get().kind === "assistant",
        )
      : [],
  );
  return (
    <section
      className="work-turn sa-activation"
      data-run-status={turn.status}
      data-first={first || undefined}
    >
      {activation?.prompt && (
        <div className="user-turn sa-prompt">
          <div className="user-message runtime-message">
            <div className="user-text">{activation.prompt}</div>
          </div>
        </div>
      )}
      <div className="cadrega-run-work-section" data-run-work-open={open}>
        <button
          className="cadrega-run-work-section__header"
          aria-expanded={!live && hasWork ? open : undefined}
          aria-disabled={live || !hasWork ? true : undefined}
          onClick={!live && hasWork ? toggle : undefined}
        >
          <span className="cadrega-run-work-section__title">
            <Clock turn={turn} />
          </span>
          {!live && hasWork && (
            <span className="cadrega-run-work-section__chevron">
              <Icon name={open ? "down" : "right"} />
            </span>
          )}
        </button>
        <div className="cadrega-run-work-section__rule" aria-hidden="true" />
        <Motion
          open={open && hasWork}
          className="cadrega-run-work-section__body-wrap"
        >
          <div className="cadrega-run-work-section__body">
            {block.rows.map(laneRow)}
            {block.thinking && (
              <div className="work-thinking-placeholder sa-thinking">
                {t("orchestra.agentsView.thinking")}
              </div>
            )}
          </div>
        </Motion>
      </div>
      {block.tail.length > 0 && (
        <div className="work-final-answer">{block.tail.map(laneRow)}</div>
      )}
      {!live && answer.length > 0 && (
        <TurnActions
          client={client}
          turn={turn}
          answer={answer}
          latest={false}
          onFork={() => {}}
          store={lane}
          fork={false}
        />
      )}
    </section>
  );
}
