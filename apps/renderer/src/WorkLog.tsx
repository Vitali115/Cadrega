import { useT } from "./i18n";
import { fileActivityDiffs } from "../../../packages/client/src/file-activity";
import { RoutineLine } from "./bots/routines/RoutineLine";
import { DiffNumbers } from "./DiffNumbers";
import { BotMessageLine } from "./bots/BotPeers";
import { WorkspaceDiffCard } from "./WorkspaceDiffCard";
import { TurnActions } from "./TurnActions";
import {
  Fragment,
  lazy,
  memo,
  Suspense,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import NumericText from "@numeric-text/react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Cell, Client } from "@cadrega/client";
import {
  isAppOrWalletTool,
  isVisualTool,
  type Item,
  type TranscriptView,
  type Turn,
} from "@cadrega/contracts";
import { resetLabel } from "./resetLabel";
import {
  activityHeadline,
  activitySummary,
  joinNames,
  formatDuration,
  workDuration,
  type VoiceWork,
  type TranscriptRow,
  type WorkEntry,
} from "../../../packages/client/src/work-log";
import {
  agentsRowShape,
  carryDisclosure,
  eligibleAgainIn,
  groupDisclosure,
  groupShape,
  initialDisclosure,
  isFresh,
  itemDisclosure,
  proseShape,
  toggleDisclosure,
  workDisclosureKey,
  workFallback,
  workItemShape,
  workLogShape,
  type DisclosureState,
} from "./workLogRules";
import { AgentsStatusRow } from "./AgentsStatusRow";
import { AgentAvatar } from "./AgentAvatar";
import { workspaceStore } from "./workspaceState";
import { TabParked } from "./tabParked";
import { ActivityDetails } from "./ActivityDetails";
import { Icon, useCell } from "./ui";
import { EventIcon } from "./EventIcons";
import { PlanCard } from "./PlanCard";
import { FlowThought, RunFooter, ToolCard } from "./TranscriptFlow";
import { useRunRests } from "./runRest";
import "./work-log.css";
import { useSmoothText } from "./smoothText";
import { VisualSlot } from "./visual/VisualBlock";
const Markdown = lazy(() => import("./MarkdownContent"));
const StreamingMarkdown = lazy(() =>
  import("./MarkdownContent").then((m) => ({ default: m.StreamingMarkdown })),
);
const emptyTurn = new Cell<Turn | undefined>(undefined);
export type { DisclosureState } from "./workLogRules";
/** Where a row's records live: the root transcript, or one agent's lane window. */
export type ItemStore = { items: Map<string, Cell<Item>> };

// Cadrega-2 uses 180ms disclosures, a two-frame entrance and a 60ms exit grace.
// Keep closed details unmounted: opening the work log never eagerly mounts tool output.
export function Motion({
  open,
  className,
  children,
}: {
  open: boolean;
  className: string;
  children: ReactNode;
}) {
  const [present, setPresent] = useState(open);
  const [state, setState] = useState(open ? "entered" : "exiting");
  const previous = useRef(open);
  useEffect(() => {
    let frame = 0,
      next = 0,
      timer = 0;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (open) {
      setPresent(true);
      if (!previous.current && !reduced) {
        setState("pre-enter");
        frame = requestAnimationFrame(() => {
          next = requestAnimationFrame(() => setState("entered"));
        });
      } else setState("entered");
    } else {
      setState("exiting");
      timer = window.setTimeout(() => setPresent(false), reduced ? 0 : 240);
    }
    previous.current = open;
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(next);
      clearTimeout(timer);
    };
  }, [open]);
  if (!present) return null;
  return (
    <div
      className={className}
      data-panel-motion-state={state}
      inert={!open || undefined}
    >
      {children}
    </div>
  );
}

/** Who reads a key of a chat's disclosures: a run's fold is one state for all its segments. */
const readers = new WeakMap<DisclosureState, Map<string, Set<() => void>>>();
/**
 * A disclosure every mounted reader of its key follows (`workDisclosureKey`): the run's header and
 * the segments its bands split off open and fold together, wherever they are drawn.
 */
export function useSharedDisclosure(key: string, state: DisclosureState, fallback: boolean) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let byKey = readers.get(state);
    if (!byKey) readers.set(state, (byKey = new Map()));
    let set = byKey.get(key);
    if (!set) byKey.set(key, (set = new Set()));
    set.add(redraw);
    return () => void set!.delete(redraw);
  }, [key, state]);
  const open = state.get(key) ?? fallback;
  return [
    open,
    () => {
      toggleDisclosure(state, key, [], open);
      for (const read of [...(readers.get(state)?.get(key) ?? [])]) read();
    },
  ] as const;
}

export function useDisclosure(
  key: string,
  state: DisclosureState,
  fallback: boolean,
  aliases: string[] = [],
) {
  const [value, setValue] = useState(() => initialDisclosure(state, key, aliases));
  // A prepended page changes a group's first item. Carry the user's choice through
  // overlapping members; Transcript prunes these aliases with the loaded window.
  useEffect(() => {
    carryDisclosure(state, key, aliases, value);
  }, [key, state, value, aliases]);
  const open = value ?? fallback;
  return [open, () => setValue(toggleDisclosure(state, key, aliases, open))] as const;
}

export const Clock = memo(function Clock({ turn }: { turn?: Turn }) {
  const t = useT();
  const [now, setNow] = useState(Date.now);
  // Parked out of sight it waits, and reads the time again when it comes back.
  const parked = useContext(TabParked);
  useEffect(() => {
    if (turn?.status !== "running" || parked) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [turn?.id, turn?.status, parked]);
  const duration = workDuration(turn, now);
  if (duration === null) return <>{t("chat.workLog.workDetailsDurationUnavailable")}</>;
  const label =
    turn?.status === "running"
      ? turn.phase === "waiting_for_agents"
        ? t("chat.shared.waitingLabelAlt")
        : t("chat.workLog.workingFor")
      : turn?.status === "interrupted"
        ? t("chat.workLog.interruptedAfter")
        : turn?.status === "failed"
          ? t("chat.workLog.failedAfter")
          : t("chat.workLog.workedFor");
  return (
    <>
      {label} <span className="work-clock">{duration}</span>
    </>
  );
});

/** The clock of Codex's work during a call: from its first step to the voice's next words. */
function VoiceClock({ work }: { work: VoiceWork }) {
  const t = useT();
  const active = work.state === "active";
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const end = active ? now : work.until;
  const label = active
    ? t("chat.workLog.workingFor")
    : work.state === "stopped"
      ? t("chat.workLog.interruptedAfter")
      : t("chat.workLog.workedFor");
  if (work.since === null || end === null)
    return <>{active ? t("chat.shared.working") : t("chat.workLog.worked")}</>;
  return (
    <>
      {label}{" "}
      <span className="work-clock">{formatDuration(end - work.since)}</span>
    </>
  );
}

export const WorkLog = memo(function WorkLog({
  row,
  client,
  disclosures,
  partial = false,
  onFork,
  lastSegment,
  edge = lastSegment,
  latest = false,
  view = "compact",
}: {
  row: Extract<TranscriptRow, { type: "work" }>;
  client: Client;
  disclosures: DisclosureState;
  partial?: boolean;
  onFork: (id: string) => void;
  lastSegment: boolean;
  /** The run's true end is here (`RowPlace.edge`): «Thinking» and the live footer only there. */
  edge?: boolean;
  /** The last turn in the transcript: its action row stays visible. */
  latest?: boolean;
  /** Compatta folds the work under its clock; the open views never fold it. */
  view?: TranscriptView;
}) {
  const t = useT();
  const turn = useCell(client.turns.get(row.runId) ?? emptyTurn);
  // A segment the run's bands split off opens and folds with the run's header: one state.
  const [expanded, toggle] = useSharedDisclosure(workDisclosureKey(row), disclosures, workFallback(row, turn));
  const hasWork = row.entries.length > 0;
  const [now, setNow] = useState(Date.now);
  // Read again when a short live turn reaches six seconds: its header appears then.
  const live = turn?.status === "running";
  // Its run says nothing, or waits for the person (runRest.ts): what shimmers or spins for it in
  // this turn stands still (`run-rest`, work-log.css); its clock goes on.
  const rests = useRunRests(client, turn?.conversationId, live ? row.runId : undefined);
  useEffect(() => {
    const wait = eligibleAgainIn(turn, Date.now());
    if (wait === null) return;
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [live, turn?.startedAt]);
  const { waiting, eligible, open, foldable, thinking, flow, body } = workLogShape(row, turn, view, expanded, now, edge);
  const [intro] = useState(live);
  // Older journals give a finished call its own row. Skip its spacing and turn actions too.
  if (!hasWork && row.tail.length === 1 && client.items.get(row.tail[0]!.id)?.get().call) return null;
  // The run's last row after its last band, with nothing of its own: it only carries the turn's
  // end (its actions, the wait line), with no header, no body and no margin.
  const carrier = !eligible && !hasWork && !row.tail.length && !thinking || undefined;
  // Ragionamento and Dettagliata: the turn as it happened, nothing folded
  // under a clock, and a live row with Cadrega 2's glyph while it runs. The
  // final answer follows the work in the same list, so nothing moves when
  // the turn ends. A voice call keeps its own fold.
  if (flow)
    return (
      <section
        className={`work-turn work-flow${rests ? " run-rest" : ""}`}
        data-carrier={carrier}
        data-last={lastSegment || undefined}
        data-transcript-view={view}
        data-run-id={row.runId}
        data-run-status={turn?.status ?? "unknown"}
      >
        {partial && hasWork && (
          <div className="work-window-note">
            {t("chat.workLog.countsReferToLoadedActivity")}
          </div>
        )}
        <div className="work-flow-body">
          {[...row.entries, ...row.tail].map((entry) => (
            <Fragment key={entry.id}>
              <Entry
                entry={entry}
                client={client}
                live={live}
                disclosures={disclosures}
                view={view}
              />
              <Visuals client={client} entries={[entry]} />
            </Fragment>
          ))}
        </div>
        {edge && live && turn && (
          <RunFooter client={client} turn={turn} view={view} />
        )}
        {lastSegment && turn && turn.status !== "running" && (
          <>
            <WorkspaceDiffCard client={client} turn={turn} />
            <TurnActions
              client={client}
              turn={turn}
              answer={row.answer ?? row.tail.flatMap((entry) => entry.ids)}
              latest={latest}
              onFork={onFork}
            />
          </>
        )}
        {lastSegment && latest && turn && !live && (
          <AgentsStatusRow client={client} view={view} />
        )}
      </section>
    );
  return (
    <section
      className={`work-turn${rests ? " run-rest" : ""}`}
      data-carrier={carrier}
      data-last={lastSegment || undefined}
      data-run-id={row.runId}
      data-voice-work={row.voice?.state}
      data-run-status={turn?.status ?? "unknown"}
    >
      <div
        className="cadrega-run-work-section"
        data-run-work-open={open}
        data-run-work-intro={intro ? "true" : undefined}
      >
        {eligible && (
          <>
            <button
              className="cadrega-run-work-section__header"
              aria-expanded={foldable ? open : undefined}
              aria-disabled={foldable ? undefined : true}
              onClick={foldable ? toggle : undefined}
            >
              <span className="cadrega-run-work-section__title">
                {row.voice ? (
                  <VoiceClock work={row.voice} />
                ) : (
                  <Clock turn={turn} />
                )}
              </span>
              {foldable && (
                <span className="cadrega-run-work-section__chevron">
                  <Icon name={open ? "down" : "right"} />
                </span>
              )}
            </button>
            <div
              className="cadrega-run-work-section__rule"
              aria-hidden="true"
            />
          </>
        )}
        {partial && hasWork && (
          <div className="work-window-note">
            {t("chat.workLog.countsReferToLoadedActivity")}
          </div>
        )}
        <Motion open={body} className="cadrega-run-work-section__body-wrap">
          <div className="cadrega-run-work-section__body">
            {thinking && (
              <div className="work-thinking-placeholder">
                <span className="work-shimmer">{t("chat.shared.thinking")}</span>
              </div>
            )}
            {row.entries.map((entry) => (
              <Entry
                key={entry.id}
                entry={entry}
                client={client}
                live={live}
                disclosures={disclosures}
              />
            ))}
          </div>
        </Motion>
      </div>
      <Visuals client={client} entries={row.entries} />
      {!!row.tail.length && (
        <div className="work-final-answer">
          {row.tail.map((entry) => (
            <Entry
              key={entry.id}
              entry={entry}
              client={client}
              live={live}
              disclosures={disclosures}
            />
          ))}
        </div>
      )}
      {lastSegment && turn && turn.status !== "running" && (
        <>
          <WorkspaceDiffCard client={client} turn={turn} />
          <TurnActions
            client={client}
            turn={turn}
            answer={row.answer ?? row.tail.flatMap((entry) => entry.ids)}
            latest={latest}
            onFork={onFork}
          />
        </>
      )}
      {edge && latest && turn && waiting && (
        <RunFooter client={client} turn={turn} view={view} />
      )}
      {lastSegment && latest && turn && !live && (
        <AgentsStatusRow client={client} view={view} />
      )}
    </section>
  );
});

/**
 * The pages agents showed in the chat (canvas_show), in their order. In
 * Compatta they stand above the answer, outside the folded work; in the open
 * views right after their tool. Only the root lane: an agent's lane shows its
 * own tools.
 */
function Visuals({
  client,
  entries,
}: {
  client: Client;
  entries: WorkEntry[];
}) {
  const ids = entries
    .flatMap((entry) => entry.ids)
    .filter((id) => {
      const item = client.items.get(id)?.get();
      return (
        !!item &&
        !item.agent &&
        !item.parentItemId &&
        (isVisualTool(item.activity) || isAppOrWalletTool(item.activity))
      );
    });
  return ids.map((id) => (
    <VisualSlot key={id} client={client} cell={client.items.get(id)!} />
  ));
}

/**
 * In the open views, what has just arrived rises into place in 180 ms, as
 * Cadrega 2's live row does; what was already there (a view switched, a turn
 * scrolled back into view) simply is. Compatta stays as it was.
 */
function useFresh(createdAt: number | undefined, view: TranscriptView) {
  const [fresh] = useState(() => isFresh(createdAt, view, Date.now()));
  return fresh || undefined;
}

export function Entry({
  entry,
  client,
  live,
  disclosures,
  store = client,
  onOpenAgent,
  groupsOpen = false,
  view = "compact",
}: {
  entry: WorkEntry;
  client: Client;
  live: boolean;
  disclosures: DisclosureState;
  store?: ItemStore;
  onOpenAgent?: (executionId: string) => void;
  /** Groups start open: inside an agent's lane the register itself is the point. */
  groupsOpen?: boolean;
  view?: TranscriptView;
}) {
  if (entry.kind)
    return (
      <AgentsRow
        entry={entry}
        client={client}
        store={store}
        onOpenAgent={onOpenAgent}
      />
    );
  if (entry.ids.length === 1)
    return (
      <WorkItem
        cell={store.items.get(entry.id)!}
        client={client}
        live={live}
        disclosures={disclosures}
        approvals={entry.approvals[entry.id]}
        store={store}
        onOpenAgent={onOpenAgent}
        view={view}
      />
    );
  // Dettagliata has no groups: every activity stands on its own, open.
  if (view === "detailed")
    return (
      <>
        {entry.ids.map((id) => (
          <WorkItem
            key={id}
            cell={store.items.get(id)!}
            client={client}
            live={live}
            disclosures={disclosures}
            approvals={entry.approvals[id]}
            store={store}
            onOpenAgent={onOpenAgent}
            view={view}
          />
        ))}
      </>
    );
  return (
    <ActivityGroup
      entry={entry}
      client={client}
      live={live}
      disclosures={disclosures}
      store={store}
      onOpenAgent={onOpenAgent}
      groupsOpen={groupsOpen}
      view={view}
    />
  );
}

/**
 * The summary of a group changes many times a second while it runs. Only its
 * counts roll; animating the whole sentence left the words half written.
 */
function PhraseDetail({ text }: { text: string }) {
  return (
    <>
      {text.split(/(?<![\w.-])(\d+)(?![\w.-])/).map((token, i) =>
        i % 2 ? (
          <NumericText key={i} value={token} respectMotionPreference />
        ) : (
          token && (
            <span key={`${i}:${token}`} className="work-detail-word">
              {token}
            </span>
          )
        ),
      )}
    </>
  );
}

/**
 * Agents that started together, or finished together, on one line: their
 * marks, their names and the event ("Agente uno e Agente due: fine del
 * lavoro"). The line leads to the first of them in the Subagenti panel.
 */
function AgentsRow({
  entry,
  client,
  store,
  onOpenAgent,
}: {
  entry: WorkEntry;
  client: Client;
  store: ItemStore;
  onOpenAgent?: (executionId: string) => void;
}) {
  const executions = useCell(client.executions);
  const items = entry.ids
    .map((id) => store.items.get(id)?.get())
    .filter((i): i is Item => !!i);
  const { agents, live, event } = agentsRowShape(entry, items, executions);
  const open = (executionId: string) =>
    onOpenAgent
      ? onOpenAgent(executionId)
      : workspaceStore(client).showExecution(executionId);
  return (
    <div className="work-item work-agents" data-kind={entry.kind}>
      <button
        type="button"
        className="work-item-toggle work-agents-toggle"
        onClick={() => open(agents[0]!.id)}
      >
        <span className="work-agents-marks">
          {agents.map((a) => (
            <AgentAvatar
              key={a.item.id}
              id={a.id}
              provider={a.item.provider}
              conversationId={a.item.conversationId}
              size={16}
              live={a.live}
            />
          ))}
        </span>
        <span className="work-item-title">
          <span className="work-agents-names">
            {joinNames(agents.map((a) => a.name))}
          </span>
          <span className={`work-agents-event${live ? " work-shimmer" : ""}`}>
            {event}
          </span>
        </span>
      </button>
    </div>
  );
}

function ActivityGroup({
  entry,
  client,
  live,
  disclosures,
  store,
  onOpenAgent,
  groupsOpen = false,
  view = "compact",
}: {
  entry: WorkEntry;
  client: Client;
  live: boolean;
  disclosures: DisclosureState;
  store: ItemStore;
  onOpenAgent?: (executionId: string) => void;
  groupsOpen?: boolean;
  view?: TranscriptView;
}) {
  const items = entry.ids.map((id) => store.items.get(id)!.get());
  // In Ragionamento a group seen at work stays open, as in Claude's app;
  // groups read later start closed.
  const seenLive = useRef(false);
  const { active, icon, phrase, liveId, seenLive: seen } = groupShape(items, live, seenLive.current);
  seenLive.current = seen;
  const disclosure = groupDisclosure(entry, view, groupsOpen, seenLive.current);
  const [open, toggle] = useDisclosure(disclosure.key, disclosures, disclosure.fallback, disclosure.aliases);
  const fresh = useFresh(items[0]?.createdAt, view);
  return (
    <article
      className="cadrega-timeline-activity-group"
      data-timeline-activity-group-live={active ? "true" : undefined}
      data-fresh={fresh}
    >
      <button
        className="cadrega-timeline-activity-group__title"
        aria-expanded={open}
        onClick={toggle}
        title={activitySummary(items)}
      >
        <EventIcon item={icon!} />
        <span className="cadrega-timeline-activity-group__title-text work-phrase">
          <span className={`work-verb${active ? " work-shimmer" : ""}`}>
            {phrase.verb}
          </span>{" "}
          <span className="work-detail">
            <PhraseDetail text={phrase.detail} />
          </span>
        </span>
        <span className="cadrega-timeline-activity-group__chevron">
          <Icon name={open ? "down" : "right"} />
        </span>
      </button>
      <Motion
        open={open}
        className="cadrega-timeline-activity-group__items-wrap"
      >
        <GroupScroll
          entry={entry}
          client={client}
          liveId={liveId}
          disclosures={disclosures}
          store={store}
          onOpenAgent={onOpenAgent}
          view={view}
        />
      </Motion>
    </article>
  );
}

function GroupScroll({
  entry,
  client,
  liveId,
  disclosures,
  store,
  onOpenAgent,
  view = "compact",
}: {
  entry: WorkEntry;
  client: Client;
  liveId?: string;
  disclosures: DisclosureState;
  store: ItemStore;
  onOpenAgent?: (executionId: string) => void;
  view?: TranscriptView;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [fades, setFades] = useState({ top: false, bottom: false });
  const virtual = useVirtualizer({
    count: entry.ids.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 38,
    getItemKey: (i) => entry.ids[i]!,
    overscan: 4,
  });
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = () =>
      setFades({
        top: el.scrollTop > 1,
        bottom: el.scrollHeight - el.scrollTop - el.clientHeight > 1,
      });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener("scroll", update);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, []);
  return (
    <div
      className="cadrega-timeline-activity-group__items-viewport"
      data-fade-top={fades.top || undefined}
      data-fade-bottom={fades.bottom || undefined}
    >
      <div className="cadrega-timeline-activity-group__items" ref={scroller}>
        <div
          style={{
            height: virtual.getTotalSize(),
            position: "relative",
            width: "100%",
          }}
        >
          {virtual.getVirtualItems().map((v) => {
            const id = entry.ids[v.index]!;
            return (
              <div
                key={v.key}
                ref={virtual.measureElement}
                data-index={v.index}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${v.start}px)`,
                }}
              >
                <WorkItem
                  cell={store.items.get(id)!}
                  client={client}
                  live={liveId === id}
                  disclosures={disclosures}
                  approvals={entry.approvals[id]}
                  store={store}
                  onOpenAgent={onOpenAgent}
                  view={view}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const WorkItem = memo(function WorkItem({
  cell,
  client,
  live,
  disclosures,
  approvals = [],
  store = client,
  onOpenAgent,
  view = "compact",
}: {
  cell: Cell<Item>;
  client: Client;
  live: boolean;
  disclosures: DisclosureState;
  approvals?: string[];
  store?: ItemStore;
  onOpenAgent?: (executionId: string) => void;
  view?: TranscriptView;
}) {
  const t = useT();
  const item = useCell(cell);
  // A failure is told by the row itself, in red with "· failed": its card opens
  // on request like any other, or long runs fill with output nobody asked for.
  // Dettagliata opens every card; it can still be closed one by one.
  const disclosure = itemDisclosure(item, view);
  const [open, toggle] = useDisclosure(disclosure.key, disclosures, disclosure.fallback);
  const fresh = useFresh(item.createdAt, view);
  const fileDiffs = fileActivityDiffs(item);
  const reasoning = item.kind === "reasoning";
  const { active, thinking, silent, thought, phrase, label, preview, flowThought, body, press, agent, details } = workItemShape(item, live, view, open);
  // Entry can also be drawn on its own. Only BotTranscript renders call cards.
  if (item.call) return null;
  // The open views keep a thought where it was thought, in grey and whole.
  if (flowThought) return <FlowThought item={item} fresh={fresh} />;
  return (
    <article
      className={`work-item work-kind-${item.kind}${item.agent ? " work-agent-lane" : ""}`}
      data-fresh={fresh}
      data-item-id={item.id}
      data-item-kind={item.activity?.kind ?? item.kind}
      data-item-status={item.status}
    >
      {item.agent && (
        <div className="work-agent-label">
          ↳ {item.agent.name ?? t("chat.shared.agent")}
          {item.agent.parentAgentId && t("chat.workLog.nested")}
        </div>
      )}
      {body === "questions" ? (
        <div className="work-asking-questions">
          <span
            className={
              item.questionnaire!.state === "pending" ? "work-shimmer" : ""
            }
          >
            {item.questionnaire!.state === "pending"
              ? t("chat.workLog.askingQuestions")
              : t("chat.workLog.questionsInterrupted")}
          </span>
        </div>
      ) : body === "prose" ? (
        <Prose item={item} />
      ) : body === "plan" ? (
        <PlanCard item={item} />
      ) : body === "bot-message" ? (
        <BotMessageLine item={item} client={client} />
      ) : body === "routine" ? (
        <RoutineLine item={item} />
      ) : body === "notice" ? (
        <div className={`runtime-notice ${item.status}`}>
          <strong>{item.title}</strong>
          <pre>
            {item.text}
            {item.title === "Modello" && item.bridge
              ? ` · ${
                  item.bridge.mode === "short_bridge"
                    ? t("chat.workLog.theNewModelReceivedASummaryOf", { value: item.bridge.missed === 1 ? t("chat.workLog.theTurn") : t("chat.workLog.theTurns", { missed: item.bridge.missed }) })
                    : item.bridge.mode === "long_index"
                      ? t("chat.workLog.theNewModelReceivedAnIndexOf", { missed: item.bridge.missed })
                      : t("chat.workLog.historyOffTheNewModelCantSee", { value: item.bridge.missed === 1 ? t("chat.workLog.thePreviousTurn") : t("chat.workLog.thePreviousTurns", { missed: item.bridge.missed }) })
                }`
              : ""}
          </pre>
          {item.failure?.resetAt !== undefined && (
            <div className="runtime-notice-reset">
              {resetLabel(item.failure.resetAt)}
            </div>
          )}
        </div>
      ) : (
        <>
          <button
            className="work-item-toggle"
            aria-expanded={silent ? undefined : open}
            aria-disabled={silent || undefined}
            onClick={
              press === "none"
                ? undefined
                : press === "agent"
                  ? // A delegation row leads to the agent itself, in the panel.
                    () =>
                      onOpenAgent
                        ? onOpenAgent(agent!)
                        : workspaceStore(client).showExecution(agent!)
                  : toggle
            }
            title={label}
          >
            {!reasoning && <EventIcon item={item} />}
            <span
              className={`work-item-title work-phrase${fileDiffs.length ? " work-file-phrase" : ""}`}
            >
              <span
                className={`work-verb${active || thinking ? " work-shimmer" : ""}`}
              >
                {phrase.verb}
              </span>
              {fileDiffs.length ? (
                <span className="work-event-files">
                  {fileDiffs.map((file) => (
                    <span className="work-event-file" key={file.path}>
                      <span className="work-detail" title={file.path}>
                        {file.path.split(/[\\/]/).at(-1)}
                      </span>
                      {file.diff && <DiffNumbers diff={file.diff} />}
                    </span>
                  ))}
                  {item.status === "failed" && <span> {t("chat.workLog.failed")}</span>}
                </span>
              ) : (
                phrase.detail && (
                  <>
                    {" "}
                    <span className="work-detail">{phrase.detail}</span>
                  </>
                )
              )}
            </span>
            {!!approvals.length && (
              <span
                className="work-approval-mark"
                title={t("chat.workLog.includesApprovalDetails")}
              >
                <Icon name="lock" />
              </span>
            )}
            {!silent && (
              <span className="work-item-chevron">
                <Icon name={open ? "down" : "right"} />
              </span>
            )}
          </button>
          <Motion open={details} className="cadrega-timeline-detail-body">
            <div className="cadrega-timeline-detail-body__inner">
              {reasoning ? (
                <Thought text={thought} active={active} preview={preview} />
              ) : view === "compact" ? (
                <ActivityDetails item={item} client={client} />
              ) : (
                <ToolCard item={item} client={client} />
              )}
              {approvals.map((id) => (
                <ApprovalReceipt
                  key={id}
                  cell={store.items.get(id)!}
                  client={client}
                />
              ))}
            </div>
          </Motion>
        </>
      )}
    </article>
  );
});
/** The text of a thought; while it streams it rolls in frame by frame. */
function Thought({
  text,
  active,
  preview,
}: {
  text: string;
  active: boolean;
  preview: boolean;
}) {
  const shown = useSmoothText(text, active);
  return (
    <div className="work-reasoning-text" data-preview={preview || undefined}>
      {shown}
    </div>
  );
}
function ApprovalReceipt({
  cell,
  client,
}: {
  cell: Cell<Item>;
  client: Client;
}) {
  const item = useCell(cell);
  return (
    <details className="work-approval-receipt">
      <summary>{activityHeadline(item).title}</summary>
      <ActivityDetails item={item} client={client} />
    </details>
  );
}
export function Prose({ item }: { item: Item }) {
  const t = useT();
  const text = useSmoothText(item.text, item.status === "running");
  const { streaming, truncated } = proseShape(item, text);
  return (
    <div className="markdown work-prose">
      <Suspense
        fallback={<span style={{ whiteSpace: "pre-wrap" }}>{text}</span>}
      >
        {/* Markdown takes shape while it is written; the settled text is parsed whole. */}
        {streaming ? (
          <StreamingMarkdown text={text} />
        ) : (
          <Markdown text={text} />
        )}
      </Suspense>
      {truncated && (
        <div className="truncation">
          {t("chat.shared.showingTheLatestPortionFullOriginalHistory")}{" "}
          <code>{item.id}</code>.
        </div>
      )}
    </div>
  );
}
