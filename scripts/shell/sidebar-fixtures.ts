/**
 * What the native sidebar (crates/sidebar) is checked against: the web build's own functions
 * (buildSidebarView, sortSidebarChats, sidebarDate, sidebarStatus, orderedBots, previewText,
 * currentPullRequest, pullRequestVisual, askedChats, activityTime and its neighbours, the row
 * ends, the deck, «Per dopo»'s reducer, groups, phrases, presets, custom times, stops and held
 * rows) run on one varied set of chats, under arrangements that walk every grouping, sort,
 * direction, filter and option, and what they answered. Activity's times and «Per dopo»'s are
 * asked across every boundary of their words, with the moment each says it changes.
 * `write-sidebar-fixtures.mjs` writes it; a renderer test fails when the written file is
 * older than the TypeScript. Dates are read in one time zone, written with them, so the
 * calendar's 23- and 25-hour days are part of the check wherever it runs.
 */
import {
  applySidebarOp,
  askedChats,
  canSaveLater,
  laterRefusalOf,
  currentPullRequest,
  laterNote,
  readStateOf,
  pullRequestVisual,
  sidebarOpRefusal,
  sidebarStateSchema,
  type Approval,
  type Later,
  type SidebarOp,
  type ChatPullRequest,
  type Conversation,
  type PullRequest,
  type PullRequestMap,
  type SidebarState,
  type SidebarView,
} from "../../packages/contracts/src/index";
import {
  ACTIVITY_GIVE_WAY,
  PROJECTS_GIVE_WAY,
  activityAt,
  activityEnds,
  activityTime,
  buildSidebarView,
  chatsAtWork,
  forkShowsComputer,
  heldIds,
  laterCome,
  laterCount,
  laterCustom,
  laterGroups,
  LaterHeld,
  laterPick,
  laterPresets,
  laterTime,
  ownStatus,
  sidebarStep,
  sidebarStop,
  stopView,
  type LaterKept,
  rowStatus,
  SidebarHeld,
  movesetActive,
  sidebarOrchestras,
  projectsEnd,
  relativeTime,
  runningTime,
  shortAge,
  sidebarDate,
  sidebarDeck,
  sidebarFamilies,
  sidebarStatus,
  sidebarWaiting,
  sortSidebarChats,
  type SidebarStatus,
} from "../../apps/renderer/src/sidebarView";
import { orderedBots } from "../../apps/renderer/src/bots/botOrder";
import { previewText } from "../../apps/renderer/src/bots/previewText";
import { NO_PROJECT } from "../../apps/renderer/src/projectless";
import * as before from "../../packages/contracts/src/fixtures/sidebar-state-dc86d03db";

export const TIME_ZONE = "Europe/Rome";
const HOUR = 3_600_000,
  DAY = 24 * HOUR;
/** Monday 26 October 2026, 11:30 in Rome: the day after summer time ended (a 25-hour Sunday). */
const NOW = Date.UTC(2026, 9, 26, 10, 30);
/** Monday 30 March 2026, 00:10 in Rome: just past midnight, the day after a 23-hour Sunday. */
const SPRING = Date.UTC(2026, 2, 29, 22, 10);

const APP = "/Users/ada/work/app",
  API = "/Users/ada/work/api",
  NOTES = "/Users/ada/Notes e appunti",
  OLD = "/srv/old",
  EMPTY = "/Users/ada/work/empty",
  CHATS = "/Users/ada/.cadrega/chats";

type Patch = Partial<Conversation> & Record<string, unknown>;
const chat = (id: string, title: string, at: number, patch: Patch = {}): Conversation =>
  ({
    id,
    title,
    cwd: APP,
    provider: "codex",
    model: "",
    state: "completed",
    runId: null,
    updatedAt: at,
    createdAt: at - 2 * HOUR,
    ...patch,
  }) as Conversation;
// The face does not matter to the sidebar: any the contracts allow.
const bot = (name: string, label = ""): NonNullable<Conversation["bot"]> => ({ name, label, description: "", shape: "blob", color: "original", photo: "", display: "final" });

/** The records written without their «letta» pair. */
const WITHOUT_PAIR = new Set(["c33", "c34"]);
/** One of each thing the sidebar tells apart. */
const conversations: Conversation[] = [
  chat("c01", "Chat 10", NOW - 5 * 60_000, { provider: "claude", runId: "run-1", state: "running", turnEndedAt: NOW - DAY, readAt: NOW - DAY, turnStartedAt: NOW - 3 * HOUR }),
  chat("c02", "Chat 2", NOW - 20 * 60_000, { state: "approval", runId: "run-2" }),
  chat("c03", "chat 3", NOW - 2 * HOUR, { turnEndedAt: NOW - 2 * HOUR, readAt: NOW - 3 * HOUR }),
  chat("c04", "Éclair", NOW - 11 * HOUR, { cwd: API, state: "failed", turnEndedAt: NOW - 11 * HOUR, readAt: NOW - 10 * HOUR }),
  chat("c05", "eclair", NOW - 11 * HOUR, { cwd: API, state: "interrupted" }),
  chat("c06", "Zeta", NOW - 30 * HOUR, { cwd: API, provider: "grok", createdAt: NOW - 40 * DAY }),
  chat("c07", "àlfa", NOW - 35 * HOUR, { provider: "meta", state: "cancelling" }),
  chat("c08", "_bozza", NOW - 3 * DAY, { cwd: NOTES, provider: "antigravity" }),
  chat("c09", "#12 fix", NOW - 6 * DAY, { cwd: NOTES, provider: "demo", turnEndedAt: NOW - 6 * DAY }),
  chat("c10", "🚀 Lancio", NOW - 8 * DAY, { cwd: NOTES }),
  chat("c11", "Ünïcode", NOW - 29 * DAY, { cwd: OLD }),
  chat("c12", "日本語のチャット", NOW - 31 * DAY, { provider: "claude", runningProvider: "codex" }),
  chat("c13", "  spazi", NOW - 90 * DAY, { cwd: `${CHATS}/spazi`, projectless: true }),
  chat("c14", "", NOW - 4 * HOUR, { cwd: `${CHATS}/vuota`, projectless: true, turnEndedAt: NOW - 4 * HOUR }),
  chat("c15", "Chat 02", NOW - 5 * DAY, { cwd: `${CHATS}/zero`, projectless: true, state: "idle" }),
  chat("c16", "Archiviata", NOW - HOUR, { cwd: API }),
  chat("c17", "Fissata", NOW - 40 * DAY, { cwd: API, provider: "claude" }),
  chat("c18", "Fissata in corso", NOW - 7 * DAY + HOUR, { runId: "run-18", turnStartedAt: NOW - 10 * 60_000 }),
  chat("c26", "In corso da poco", NOW - 40 * DAY, { runId: "run-26", state: "running", turnStartedAt: NOW - 49_000 }),
  chat("c27", "Finita male di recente", NOW - 30 * DAY, { state: "failed", turnEndedAt: NOW - 30 * 60_000 }),
  chat("c28", "Interrotta, appena", NOW - 20 * DAY, { cwd: API, state: "interrupted", turnEndedAt: NOW - 20_000 }),
  // A tree's first chat, read and at rest, whose started chats ask: Richiede input.
  chat("c29", "Le avviate chiedono", NOW - 3 * DAY, { orchestraAsks: [{ chat: "k9", at: NOW - 7 * 60_000, kind: "question" }] }),
  // Chats c29's agent started: one under its starter only, at work and asking; one the person
  // showed in the sidebar; a fork the person made of one, theirs.
  chat("k9", "Avviata, sotto la sua", NOW - 6 * 60_000, { runId: "run-k9", state: "approval", orchestra: { parent: "c29", root: "c29", depth: 1, key: "k9", context: "prompt", live: { runId: "run-k9", turnId: "t", startedAt: NOW - HOUR, by: "starter" } } as unknown as Conversation["orchestra"] }),
  chat("k10", "Avviata, mostrata", NOW - 8 * 60_000, { runId: "run-k10", state: "running", orchestra: { parent: "c29", root: "c29", depth: 1, key: "k10", context: "prompt", shown: true, live: { runId: "run-k10", turnId: "t", startedAt: NOW - HOUR, by: "starter" } } as unknown as Conversation["orchestra"] }),
  chat("k11", "Avviata (fork)", NOW - 9 * 60_000, { forkOf: "k9", forkRoot: "k9", orchestraWas: { parent: "c29", key: "k9", at: NOW - HOUR } as unknown as Conversation["orchestraWas"] }),
  chat("c19", "Domanda", NOW - 25 * HOUR, { cwd: API }),
  chat("c20", "Tenuta", NOW - 26 * HOUR, { turnEndedAt: NOW - 26 * HOUR, readAt: NOW - 25 * HOUR }),
  chat("c21", "Ieri a mezzanotte", Date.UTC(2026, 9, 24, 23, 0), { cwd: NOTES }),
  chat("c22", "Domenica all'una", Date.UTC(2026, 9, 25, 0, 0), { cwd: NOTES, createdAt: Date.UTC(2026, 9, 18, 22, 59) }),
  chat("c23", "Uguale", NOW - 12 * HOUR, { createdAt: NOW - 12 * HOUR }),
  chat("c24", "Uguale", NOW - 12 * HOUR, { createdAt: NOW - 12 * HOUR }),
  chat("c25", "Senza creazione", NOW - 13 * HOUR, { createdAt: undefined, cwd: "" }),
  // A fork family: forks of forks, one in a worktree of its own, one running, one pinned, two
  // made at once; another whose first chat is archived; one without a project.
  chat("f01", "Famiglia", NOW - 9 * DAY, { createdAt: NOW - 10 * DAY }),
  chat("f02", "Famiglia (fork)", NOW - 3 * HOUR, { forkOf: "f01", forkRoot: "f01", createdAt: NOW - 2 * DAY }),
  chat("f03", "Famiglia (fork 2)", NOW - 4 * DAY, { forkOf: "f02", forkRoot: "f01", cwd: "/Users/ada/.cadrega/worktrees/f03", runId: "run-f3", createdAt: NOW - DAY }),
  chat("f04", "Famiglia (fork 3)", NOW - 5 * DAY, { forkOf: "f01", forkRoot: "f01", createdAt: NOW - 6 * DAY }),
  chat("f05", "Famiglia (fork 4)", NOW - 6 * DAY, { forkOf: "f03", forkRoot: "f01", createdAt: NOW - 2 * DAY }),
  chat("f06", "Orfana", NOW - 20 * DAY, { cwd: API }),
  chat("f07", "Orfana (fork)", NOW - 15 * DAY, { cwd: API, forkOf: "f06", forkRoot: "f06", createdAt: NOW - 16 * DAY }),
  chat("f08", "Orfana (fork 2)", NOW - 14 * DAY, { cwd: API, forkOf: "f07", forkRoot: "f06", turnEndedAt: NOW - 14 * DAY, createdAt: NOW - 15 * DAY }),
  chat("f09", "Libera", NOW - 2 * DAY, { cwd: `${CHATS}/libera`, projectless: true }),
  chat("f10", "Libera (fork)", NOW - 50 * 60_000, { cwd: `${CHATS}/libera`, projectless: true, forkOf: "f09", forkRoot: "f09", state: "approval" }),
  chat("b01", "Ada", NOW - 30 * 60_000, { bot: bot("Ada", "Ricercatrice"), cwd: `${CHATS}/ada`, projectless: true, preview: { text: "Ho **finito** il [rapporto](x)", at: NOW - 30 * 60_000 }, readAt: NOW - HOUR }),
  chat("b02", "Bea", NOW - 2 * DAY, { bot: bot("Bea"), cwd: `${CHATS}/bea`, projectless: true, state: "approval" }),
  chat("b03", "Cleo", NOW - 3 * DAY, { bot: bot("Cleo"), cwd: `${CHATS}/cleo`, projectless: true, botDeletedAt: NOW - DAY }),
  chat("b04", "Gruppo", NOW - HOUR, { bot: bot(""), group: { members: ["b01", "b02"], createdBy: "b01", budget: 10 }, cwd: `${CHATS}/g`, projectless: true, preview: { text: "- ok", at: NOW - HOUR, author: "b02" } }),
  chat("b05", "Dora", NOW - 9 * DAY, { bot: bot("Dora"), cwd: `${CHATS}/dora`, projectless: true, runId: "run-b5" }),
  // Wire 4's «letta» where the dates say otherwise: marked unread after a read; read on another
  // window before this one's date moved. The pair decides.
  chat("c30", "Segnata come non letta", NOW - 70 * 60_000, { turnEndedAt: NOW - 70 * 60_000, readAt: NOW - 10 * 60_000, outcome: 2, seen: 1 }),
  chat("c31", "Letta altrove", NOW - 80 * 60_000, { turnEndedAt: NOW - 80 * 60_000, readAt: NOW - 3 * HOUR, outcome: 1, seen: 1 }),
  // A started chat that ended well while its own started chat still waits for a place: c29's
  // tree; and a chat whose started chat is queued, its own turn read and over: In corso.
  chat("c32", "Le sue avviate sono in coda", NOW - 4 * DAY, { turnEndedAt: NOW - 4 * DAY, readAt: NOW - 3 * DAY }),
  chat("k12", "In coda per c32", NOW - 4 * DAY, { orchestra: { parent: "c32", root: "c32", depth: 1, key: "k12", context: "prompt", pending: { text: "vai", at: NOW } } as unknown as Conversation["orchestra"] }),
  // Records without their pair, as a catalog kept from before wire 4 gives them: both sides read
  // them as the one-time migration does (an ending past the last read is unread).
  chat("c33", "Senza coppia, non letta", NOW - 2 * HOUR, { turnEndedAt: NOW - 2 * HOUR, readAt: NOW - 3 * HOUR }),
  chat("c34", "Senza coppia, letta", NOW - 5 * HOUR, { cwd: API, turnEndedAt: NOW - 5 * HOUR, readAt: NOW - 4 * HOUR }),
  // Every other record carries its «letta» pair as the core publishes it (engine.ts `held`,
  // continuity.ts `readStateOf`); the chats above that set their own pair keep it.
].map((c) => (WITHOUT_PAIR.has(c.id) ? c : { ...c, ...readStateOf(c) }));
const ids = conversations.map((c) => c.id);
/** The chats whose started chats are at work, as a window's state marks them. */
const atWork = chatsAtWork(conversations);

const pr = (number: number, patch: Partial<PullRequest> = {}): PullRequest => ({
  url: `https://github.com/ada/app/pull/${number}`,
  host: "github.com",
  repository: "ada/app",
  number,
  title: `PR ${number}`,
  state: "open",
  isDraft: false,
  headBranch: `b${number}`,
  baseBranch: "main",
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  author: "ada",
  createdAt: NOW - 3 * DAY,
  updatedAt: NOW - DAY,
  mergedAt: null,
  closedAt: null,
  syncedAt: NOW,
  ...patch,
});
const linked = (pullRequest: PullRequest, patch: Partial<ChatPullRequest> = {}): ChatPullRequest => ({ source: "branch", pullRequest, ...patch });
const pullRequests: PullRequestMap = {
  c01: [linked(pr(1, { state: "merged", updatedAt: NOW - HOUR })), linked(pr(2, { isDraft: true, updatedAt: NOW - 2 * HOUR })), linked(pr(3, { updatedAt: NOW - 3 * HOUR }))],
  c03: [linked(pr(4, { checks: "passing", mergeable: "mergeable", mergeState: "CLEAN" }))],
  c04: [linked(pr(5, { checks: "passing", mergeable: "mergeable", mergeState: "BLOCKED" }))],
  c06: [linked(pr(6, { checks: "pending", mergeable: "unknown" }))],
  c08: [linked(pr(7, { checks: "failing" })), linked(pr(8, { state: "closed", updatedAt: null, syncedAt: NOW + HOUR }))],
  c10: [linked(pr(9, { checks: null, mergeable: "conflicting" }))],
  c12: [linked(pr(10, { isDraft: true })), linked(pr(11, { isDraft: true, updatedAt: NOW }))],
  c14: [linked(pr(12, { checks: null, mergeable: "mergeable", mergeState: "HAS_HOOKS" }), { pending: true })],
  c19: [],
};
const attention = new Set(["c19", "b02"]);
/** The approvals open: c19's question, asked long after its last update; b02's permission. */
const approvals: Approval[] = [
  { id: "q19", conversationId: "c19", runId: "run-19", title: "Domanda", detail: "", createdAt: NOW - 2 * 60_000, questions: [{ id: "q", question: "Quale branch?", options: [] }] },
  { id: "p02", conversationId: "b02", runId: "run-b2", title: "Bash", detail: "", createdAt: NOW - 3 * HOUR },
  { id: "p19", conversationId: "c19", runId: "run-19", title: "Bash", detail: "", createdAt: NOW - 60_000 },
  { id: "pf10", conversationId: "f10", runId: "run-f10", title: "Bash", detail: "" },
];
const asked = askedChats(approvals);

/** The person's arrangement, as they would leave it. */
const arranged = (view: Partial<SidebarView> = {}, patch: Partial<SidebarState> = {}) =>
  sidebarStateSchema.parse({
    pinned: ["c17", "c18", "b01", "missing", "c16", "f04"],
    archived: ["c16", "f06"],
    hiddenProjects: [OLD, `${CHATS}/spazi`],
    projectOrder: [API, "/Users/ada/gone", APP],
    pinnedProjects: [NOTES, EMPTY],
    collapsed: [API],
    collapsedGroups: ["status:inactive"],
    ...patch,
    view,
  });

const GROUPS = ["project", "status", "date", "provider", "none"] as const;
const SORTS = ["updated", "created", "title"] as const;
const DIRECTIONS = ["desc", "asc"] as const;
const FILTERS = ["all", "attention", "running", "done", "inactive", "pull-request"] as const;

interface Case {
  name: string;
  state: SidebarState;
  directory: string;
  /** The chats held among Completate (`SidebarHeld`), as a set of ids. */
  held: string[];
  now: number;
}
const cases: Case[] = [];
const add = (name: string, state: SidebarState, directory = "", held: string[] = [], now = NOW) => cases.push({ name, state, directory, held, now });
for (const groupBy of GROUPS)
  for (const sortBy of SORTS)
    for (const direction of DIRECTIONS) add(`${groupBy} by ${sortBy} ${direction}`, arranged({ groupBy, sortBy, direction }));
for (const groupBy of GROUPS)
  for (const filter of FILTERS)
    for (const emptyGroups of [false, true])
      add(`${groupBy} filtered ${filter}${emptyGroups ? ", empty groups" : ""}`, arranged({ groupBy, filter, emptyGroups }), APP, ["c20"]);
for (const directory of ["", NO_PROJECT, "/Users/ada/new", OLD, API, "/Users/ada/work/api/"])
  for (const emptyGroups of [false, true]) add(`project with the new chat in "${directory}"${emptyGroups ? ", empty groups" : ""}`, arranged({ emptyGroups }), directory);
add("status holding the chat in front", arranged({ groupBy: "status" }), "", ["c20"]);
add("status holding two chats left while swiping", arranged({ groupBy: "status" }), "", ["c20", "c34"]);
add("status holding a chat that is running", arranged({ groupBy: "status" }), "", ["c01"]);
add("date in spring, by creation", arranged({ groupBy: "date", sortBy: "created" }), "", [], SPRING);
add("date in spring", arranged({ groupBy: "date" }), "", [], SPRING);
add("a first launch", sidebarStateSchema.parse({}), "");
add("a first launch, without a project", sidebarStateSchema.parse({}), NO_PROJECT);
add("pins only", arranged({ groupBy: "status", filter: "running" }, { pinned: ["c18", "c01", "c18"] }));
add("every project hidden", arranged({}, { hiddenProjects: [APP, API, NOTES, OLD, EMPTY, ""] }), APP);

const listed = (list: Conversation[]) => list.map((c) => c.id);

export function fixtures() {
  const zone = process.env.TZ;
  process.env.TZ = TIME_ZONE;
  try {
    return {
      timeZone: TIME_ZONE,
      now: NOW,
      conversations,
      pullRequests,
      attention: [...attention],
      views: cases.map(({ name, state, directory, held, now }) => {
        const view = buildSidebarView(conversations, state, directory, attention, pullRequests, now, heldIds(held), asked);
        return {
          name,
          state,
          directory,
          held,
          now,
          pinned: listed(view.pinned),
          hasActive: view.hasActive,
          groups: view.groups.map((g) => ({
            id: g.id,
            label: g.label,
            cwd: g.cwd ?? null,
            chats: listed(g.chats),
            forks: Object.fromEntries(Object.entries(g.forks).map(([id, forks]) => [id, listed(forks)])),
          })),
        };
      }),
      sorts: SORTS.flatMap((sortBy) =>
        DIRECTIONS.map((direction) => ({
          sortBy,
          direction,
          ids: listed(sortSidebarChats(conversations, sidebarStateSchema.parse({ view: { sortBy, direction } }).view)),
        })),
      ),
      statuses: HELD_SETS.map((held) => ({ held, statuses: Object.fromEntries(conversations.map((c) => [c.id, sidebarStatus(c, attention, heldIds(held), atWork)])) })),
      rows: HELD_SETS.map((held) => ({
        held,
        rows: Object.fromEntries(conversations.map((c) => [c.id, { own: ownStatus(c, attention, heldIds(held), atWork), lead: rowStatus(c, ownStatus(c, attention, heldIds(held), atWork)), grouped: rowStatus(c, sidebarStatus(c, attention, heldIds(held), atWork)) }])),
      })),
      dates: [NOW, SPRING].flatMap((now) =>
        [-61, -60, -1, 0, 1].flatMap((minutes) =>
          [0, 1, 2, 6, 7, 8, 29, 30, 31].map((days) => {
            const at = midnightBefore(now, days) + minutes * 60_000;
            return { at, now, date: sidebarDate(at, now) };
          }),
        ),
      ),
      bots: [[], ["b01"], ["b02", "b01", "c01"], ["b03", "b05", "b04"]].map((pinned) => {
        const { tiles, rows } = orderedBots(conversations, pinned);
        return { pinned, tiles: listed(tiles), rows: listed(rows) };
      }),
      pullRequestsShown: Object.fromEntries(
        Object.entries(pullRequests).map(([id, list]) => {
          const current = currentPullRequest(list);
          return [id, current ? { number: current.pullRequest.number, visual: pullRequestVisual(current.pullRequest) } : null];
        }),
      ),
      previews: PREVIEWS.map((markdown) => ({ markdown, text: previewText(markdown) })),
      approvals,
      asked: Object.fromEntries(asked),
      ages: AGES.map((seconds) => ({ seconds, ...shortAge(seconds), running: runningTime(seconds), relative: relativeTime(NOW - seconds * 1000 - 400, NOW) })),
      times: TIME_CHATS.flatMap((c) =>
        STATUSES.flatMap((status) =>
          TIME_OFFSETS.map((offset) => {
            const given = asked.get(c.id) ?? TIME_ASKED[c.id];
            const now = activityAt(c, status, given) + offset * 1000;
            return { id: c.id, status, now, at: activityAt(c, status, given), waiting: status === "attention" ? sidebarWaiting(c, given) : null, ...activityTime(c, status, given, now) };
          }),
        ),
      ),
      timeChats: TIME_CHATS,
      timeAsked: TIME_ASKED,
      ends: SIGNS.flatMap((has) =>
        [false, true].map((hovered) => ({
          has,
          hovered,
          projects: projectsEnd(has, hovered),
          activity: activityEnds(has, hovered),
        })),
      ),
      giveWay: { projects: PROJECTS_GIVE_WAY, activity: ACTIVITY_GIVE_WAY },
      decks: decks(),
      moveset: cases
        .filter((c) => c.state.view.groupBy === "status" && c.state.view.filter === "all" && !c.state.view.emptyGroups)
        .flatMap(({ name, state }) => HELD_SETS.map((held) => ({ name, held, ids: listed(movesetActive(conversations, state, attention, asked, heldIds(held))) }))),
      held: HELD_RUNS.map(({ name, chats, steps }) => ({ name, chats, steps: heldRun(chats, steps) })),
      orchestraChats: ORCHESTRA_CHATS,
      orchestras: Object.fromEntries(sidebarOrchestras(ORCHESTRA_CHATS)),
      computers: COMPUTERS.map(([fork, head]) => ({ fork, head, shows: forkShowsComputer(fork, head) })),
      ids,
      later: laterFixtures(),
    };
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
}

/** The sets of chats held the statuses, rows and moveset are asked under. */
const HELD_SETS: string[][] = [[], ["c20"], ["c03"], ["c20", "c03", "c34"]];
const STATUSES: SidebarStatus[] = ["attention", "running", "done", "inactive"];
/** Seconds past a row's moment: every boundary of the times' words, and a step either side. */
const TIME_OFFSETS = [-5, 0, 1, 49, 59, 60, 61, 119, 252, 3599, 3600, 3725, 86_399, 86_400, 6 * 86_400, 7 * 86_400 + 1, 29 * 86_400, 30 * 86_400, 364 * 86_400, 365 * 86_400];
const AGES = [0, 1, 59, 60, 61, 3599, 3600, 3661, 86_399, 86_400, 6 * 86_400, 7 * 86_400, 13 * 86_400, 14 * 86_400, 28 * 86_400, 29 * 86_400 + 5, 30 * 86_400, 59 * 86_400, 359 * 86_400, 360 * 86_400, 364 * 86_400, 365 * 86_400, 729 * 86_400, 730 * 86_400];
/**
 * Chats for Activity's times, each said in every group: a turn's start or none (a core before
 * it), an ending of each kind or none, a tree whose chats ask, an approval state with no approval
 * known, a date ahead of the clock.
 */
const TIME_CHATS: Conversation[] = [
  chat("t1", "Al lavoro", NOW - HOUR, { runId: "r1", state: "running", turnStartedAt: NOW - 4 * 60_000 }),
  chat("t2", "Senza inizio", NOW - 2 * HOUR, { runId: "r2", state: "running" }),
  chat("t3", "Finita", NOW - 5 * HOUR, { turnEndedAt: NOW - 18 * 60_000 }),
  chat("t4", "Fallita", NOW - 5 * HOUR, { state: "failed", turnEndedAt: NOW - HOUR }),
  chat("t5", "Interrotta", NOW - 5 * HOUR, { state: "interrupted", turnEndedAt: NOW - 2 * HOUR }),
  chat("t6", "L'albero chiede", NOW - DAY, { orchestraAsks: [{ chat: "k1", at: NOW - 5 * 60_000, kind: "question" }, { chat: "k2", at: NOW - 12 * 60_000, kind: "permission" }] }),
  chat("t7", "Un'altra chiede", NOW - DAY, { orchestraAsks: [{ chat: "k3", at: NOW - 30_000, kind: "question" }] }),
  chat("t8", "In attesa, senza richiesta nota", NOW - 7 * 60_000, { state: "approval", runId: "r8", orchestraAsks: [{ chat: "k4", at: NOW - HOUR, kind: "question" }] }),
  chat("t9", "Avanti all'orologio", NOW + 5_000, { runId: "r9", state: "running", turnStartedAt: NOW + 5_000 }),
  chat("t10", "Domanda", NOW - DAY, { state: "approval", runId: "r10" }),
  chat("t11", "Permesso senza data", NOW - 40 * 60_000, { state: "approval", runId: "r11" }),
];
/** What the times' chats' own approvals say (`askedChats`). */
const TIME_ASKED: Record<string, { since?: number; permission: boolean }> = {
  t10: { since: NOW - 3 * 60_000, permission: false },
  t11: { permission: true },
};
const SIGNS = [false, true].flatMap((later) =>
  [false, true].flatMap((pullRequest) =>
    [false, true].flatMap((computer) => [false, true].flatMap((orchestra) => [false, true].map((tail) => ({ later, pullRequest, computer, orchestra, tail })))),
  ),
);
/** Orchestra's trees: one of every state a started chat can be in, at two depths; a tree full and
 * over its budget; one all over; a broken link that loops; a Bot that starts nothing here. */
const link = (parent: string, root: string, more: Record<string, unknown> = {}) =>
  ({ parent, root, depth: 1, key: `k-${parent}`, context: "prompt", ...more }) as unknown as NonNullable<Conversation["orchestra"]>;
const report = (status: string, more: Record<string, unknown> = {}) => ({ report: { status, at: NOW - HOUR, ...more } });
const live = { live: { runId: "r", turnId: "t", startedAt: NOW - HOUR, by: "starter" } };
const ORCHESTRA_CHATS: Conversation[] = [
  chat("p1", "Avvia tante chat", NOW - HOUR, { orchestraAsks: [{ chat: "p1-asks", at: NOW - 5 * 60_000, kind: "question" }] }),
  chat("p1-runs", "Lavora", NOW - HOUR, { runId: "r1", state: "running", orchestra: link("p1", "p1", live) }),
  chat("p1-asks", "Chiede", NOW - HOUR, { runId: "r2", state: "approval", orchestra: link("p1", "p1", live) }),
  chat("p1-silent", "Tace", NOW - HOUR, { runId: "r3", state: "running", silent: true, orchestra: link("p1", "p1", live) }),
  chat("p1-queued", "In coda", NOW - HOUR, { orchestra: link("p1", "p1", { pending: { text: "vai", at: NOW } }) }),
  chat("p1-held", "Aspetta le sue", NOW - HOUR, { orchestra: link("p1", "p1", { held: { at: NOW } }) }),
  chat("p1-held-kid", "Sotto, lavora", NOW - HOUR, { runId: "r4", state: "running", orchestra: link("p1-held", "p1", { ...live, depth: 2 }) }),
  chat("p1-done", "Finita e letta", NOW - HOUR, { orchestra: link("p1", "p1", report("completed", { read: true })) }),
  chat("p1-failed", "Fallita, non letta", NOW - HOUR, { orchestra: link("p1", "p1", report("failed")) }),
  chat("p1-auth", "Account da ricollegare", NOW - HOUR, { readAt: NOW - 2 * HOUR, orchestra: link("p1", "p1", report("failed", { failure: { class: "auth", message: "" }, read: true })) }),
  chat("p1-auth-seen", "Account, vista", NOW - HOUR, { readAt: NOW, orchestra: link("p1", "p1", report("failed", { failure: { class: "auth", message: "" }, read: true })) }),
  chat("p1-stopped", "Fermata, letta", NOW - HOUR, { orchestra: link("p1", "p1", report("interrupted", { read: true })) }),
  chat("p2", "Albero pieno e oltre il budget", NOW - DAY, { orchestraFull: { at: NOW }, orchestraOver: { at: NOW } }),
  chat("p2-done", "Finita", NOW - DAY, { orchestra: link("p2", "p2", report("completed", { read: true })) }),
  chat("p3", "Tutto finito", NOW - DAY),
  chat("p3-a", "Finita", NOW - DAY, { orchestra: link("p3", "p3", report("completed", { read: true })) }),
  chat("p3-b", "Finita anche lei", NOW - DAY, { orchestra: link("p3", "p3", report("completed")) }),
  chat("loop-a", "Giro", NOW - DAY, { orchestra: link("loop-b", "loop-a", live) }),
  chat("loop-b", "Giro", NOW - DAY, { orchestra: link("loop-a", "loop-a", live) }),
  chat("bot", "Un Bot", NOW - DAY, { bot: bot("Bot"), projectless: true, orchestra: link("p3", "p3", live) }),
];
/**
 * The chats held among Completate, step by step: at each step the instant, the open chat, what the
 * core read (`read`: seen up to outcome), what ended (`ended`: one outcome more) and what is gone;
 * after each, the set and the wake. The chats start as `chats` say (`[id, outcome, seen]`).
 */
type HeldStep = { now: number; selected: string; read?: string[]; ended?: string[]; gone?: string[] };
const HELD_RUNS: Array<{ name: string; chats: Array<[string, number, number]>; steps: HeldStep[] }> = [
  {
    name: "back on A within the rest: it stays, and stays open past it",
    chats: [["a", 1, 0], ["b", 0, 0]],
    steps: [{ now: 0, selected: "a" }, { now: 50, selected: "a", read: ["a"] }, { now: 100, selected: "b" }, { now: 300, selected: "a" }, { now: 5000, selected: "a" }],
  },
  {
    name: "read while swiping: the chats left go down together, once, from the last opening",
    chats: [["a", 0, 0], ["b", 1, 0], ["c", 1, 0]],
    steps: [
      { now: 0, selected: "b" }, { now: 10, selected: "b", read: ["b"] }, { now: 100, selected: "c" }, { now: 120, selected: "c", read: ["c"] },
      { now: 300, selected: "a" }, { now: 649, selected: "a" }, { now: 650, selected: "a" }, { now: 2000, selected: "a" },
    ],
  },
  {
    name: "read as it arrives, then nothing in front",
    chats: [["a", 1, 0]],
    steps: [{ now: 0, selected: "" }, { now: 10, selected: "a", read: ["a"] }, { now: 20, selected: "" }, { now: 370, selected: "" }],
  },
  {
    name: "the same step twice, and a chat gone",
    chats: [["a", 1, 0], ["b", 0, 0]],
    steps: [{ now: 0, selected: "a" }, { now: 100, selected: "b" }, { now: 100, selected: "b" }, { now: 110, selected: "b", gone: ["a"] }],
  },
  {
    name: "a turn that ends on the open chat, read, then left",
    chats: [["a", 0, 0], ["b", 0, 0]],
    steps: [{ now: 0, selected: "a" }, { now: 40, selected: "a", ended: ["a"] }, { now: 60, selected: "a", read: ["a"] }, { now: 900, selected: "b" }, { now: 1100, selected: "a" }, { now: 1600, selected: "b" }, { now: 1950, selected: "b" }],
  },
];
function heldRun(start: Array<[string, number, number]>, steps: HeldStep[]) {
  let chats = start.map(([id, outcome, seen]) => ({ id, outcome, seen }));
  const machine = new SidebarHeld();
  return steps.map((s) => {
    chats = chats
      .filter((c) => !s.gone?.includes(c.id))
      .map((c) => (s.ended?.includes(c.id) ? { ...c, outcome: c.outcome + 1 } : c))
      .map((c) => (s.read?.includes(c.id) ? { ...c, seen: c.outcome } : c));
    const wake = machine.step(chats.map((c) => chat(c.id, c.id, 1, { outcome: c.outcome, seen: c.seen })), s.selected, s.now);
    return { ...s, chats, held: machine.ids(), wake };
  });
}
const COMPUTERS: Array<[string | null, string | null]> = [[null, null], [null, "book"], ["mini", "mini"], ["mini", "book"], ["mini", null]];

/** Every family of the chats, open and closed, with nothing, an original, a fork or a stranger in front, and a chat held. */
function decks() {
  const { heads, forks } = sidebarFamilies(sortSidebarChats(conversations.filter((c) => !c.bot), sidebarStateSchema.parse({}).view));
  return heads
    .filter((h) => forks[h.id])
    .flatMap((head) =>
      [false, true].flatMap((open) =>
        ["", head.id, forks[head.id]!.at(-1)!.id, "c01"].flatMap((selected) =>
          [[], [forks[head.id]![0]!.id]].map((held) => ({
            head: head.id,
            forks: forks[head.id]!.map((f) => f.id),
            open,
            selected,
            held,
            ...sidebarDeck(head, forks[head.id]!, open, selected, attention, heldIds(held), atWork),
          })),
        ),
      ),
    );
}

/** The local midnight `days` before `now`'s day, as sidebarDate finds it. */
function midnightBefore(now: number, days: number) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d.getTime();
}

const PREVIEWS = [
  "Ho **finito** il [rapporto](https://x.y) e l'![immagine](a.png).",
  "# Titolo\n\n- uno\n- due\n1. tre\n> citazione\n\n---\n\n| a | b |\n| --- | :-: |\n| 1 | 2 |",
  "```ts\nconst a = 1;\n\n```\ndopo il codice `x*y*z` e *corsivo* e _anche_ e snake_case_name",
  "~~barrato~~ e __forte__ e ** non forte** e un\\*asterisco\\* e <br/> a capo <b>grassetto</b>",
  "- [x] fatto\n- [ ] da fare\n<https://example.com> e [ref][1]",
  "   \n\n  ",
  "***\n* * *\n___",
  "a*b*c e 2*3*4 e *inizio",
];

/* «Per dopo». Everything below is asked inside `fixtures()`, once the zone is set: the local
 * days and times are built in it. */

/** A local moment in the fixtures' zone: `Date`'s own reading of a day and a time. */
const local = (year: number, month: number, day: number, hours = 0, minutes = 0, seconds = 0) => new Date(year, month - 1, day, hours, minutes, seconds).getTime();

/**
 * The reducer's runs: from a start, op after op, the refusal if any, whether it changed, and what
 * the ops touch of the state after it (the pins, the archive, the view, the saves; the 500 saves
 * of the limit's run, `o0`…, counted rather than written each time).
 */
function laterRuns() {
  const others = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `o${i}`, at: NOW - i }));
  const runs: Array<{ name: string; start: SidebarState; ops: SidebarOp[] }> = [
    {
      name: "save, remind, note, put off, take",
      start: sidebarStateSchema.parse({ pinned: ["a"] }),
      ops: [
        { type: "chat.later", id: "a", later: true, at: NOW },
        { type: "chat.later", id: "b", later: true, at: NOW + 1 },
        { type: "chat.later", id: "a", later: true, at: NOW + 2 },
        { type: "chat.remind", id: "a", until: NOW + HOUR, at: NOW + 3 },
        { type: "chat.later.note", id: "a", note: " riprendere\n\t«dal  piano» 🚀 " },
        { type: "chat.later.note", id: "c", note: "non salvata" },
        { type: "chat.later.take", id: "a", at: NOW + HOUR - 1 },
        { type: "chat.remind", id: "a", until: NOW + 2 * HOUR, at: NOW + HOUR },
        { type: "chat.remind", id: "a", until: NOW + 2 * HOUR, at: NOW + HOUR },
        { type: "chat.later.take", id: "a", at: NOW + 2 * HOUR },
        { type: "chat.later.take", id: "b", at: NOW + 9 * HOUR },
        { type: "chat.remind", id: "c", until: null, at: NOW },
        { type: "chat.remind", id: "c", until: NOW, at: NOW + 5 },
        { type: "chat.remind", id: "c", until: null, at: NOW + 6 },
        { type: "chat.later.note", id: "c", note: "x" },
        { type: "chat.later.note", id: "c", note: " " },
        { type: "chat.later", id: "b", later: false, at: NOW },
        { type: "chat.later", id: "b", later: false, at: NOW },
      ],
    },
    {
      name: "archive drops the save, refuses a new one, and restoring brings none back",
      start: sidebarStateSchema.parse({}),
      ops: [
        { type: "chat.pin", id: "a", pinned: true },
        { type: "chat.remind", id: "a", until: NOW, at: NOW },
        { type: "chat.archive", id: "a", archived: true },
        { type: "chat.later", id: "a", later: true, at: NOW },
        { type: "chat.remind", id: "a", until: NOW, at: NOW },
        { type: "chat.archive", id: "a", archived: false },
        { type: "chat.later", id: "a", later: true, at: NOW },
      ],
    },
    {
      name: "at the limit, a new save is refused and a saved one still changes",
      start: sidebarStateSchema.parse({ later: others(500) }),
      ops: [
        { type: "chat.later", id: "new", later: true, at: NOW },
        { type: "chat.remind", id: "new", until: null, at: NOW },
        { type: "chat.remind", id: "o7", until: NOW + HOUR, at: NOW },
        { type: "chat.later", id: "o8", later: false, at: NOW },
        { type: "chat.later", id: "new", later: true, at: NOW },
      ],
    },
    {
      name: "the third view's flag beside the grouping",
      start: sidebarStateSchema.parse({ view: { groupBy: "status", byComputer: true } }),
      ops: [
        { type: "view.set", view: { later: true } },
        { type: "view.set", view: { later: true } },
        { type: "view.set", view: { filter: "running" } },
        { type: "view.set", view: { groupBy: "status" } },
        { type: "view.set", view: { groupBy: "project", later: true } },
        { type: "view.set", view: { later: false } },
        { type: "view.set", view: { later: true } },
        { type: "view.reset" },
      ],
    },
  ];
  return runs.map(({ name, start, ops }) => {
    let s = start;
    const steps = ops.map((op) => {
      const refusal = sidebarOpRefusal(s, op) ?? null;
      const next = applySidebarOp(s, op);
      const changed = next !== s;
      s = next;
      return { op, refusal, changed, pinned: s.pinned, archived: s.archived, view: s.view, saved: s.later.length, later: s.later.filter((l) => !/^o\d+$/.test(l.id)) };
    });
    return { name, start, steps };
  });
}

const LATER_NOTES = [
  "riprendere dal piano",
  "  a\r\nb c d\te f　g﻿h\u0007i\u0085j  ",
  // A lone half of a pair is the TypeScript's alone (sidebar-later.test.ts): a Rust string holds none.
  "x 🚀 y",
  "a".repeat(250),
  `${"a".repeat(199)}🚀`,
  `${"a".repeat(199)} b`,
  `${"€".repeat(210)}`,
  " \n\t ",
  "",
];

/** The third view's chats and arrangements: every group, ties, the filter, chats it never lists. */
function laterViews() {
  const later: Later[] = [
    { id: "c01", at: NOW - 5 * DAY },
    { id: "c03", at: NOW - DAY, until: NOW - 12 * 60_000, note: "Riprendere" },
    { id: "c04", at: NOW - 2 * DAY, until: NOW + 3 * HOUR },
    { id: "c06", at: NOW - 3 * DAY, until: NOW + 2 * DAY },
    { id: "c08", at: NOW - 3 * DAY, until: NOW - 2 * HOUR },
    { id: "c10", at: NOW - HOUR },
    { id: "c20", at: NOW - HOUR },
    { id: "c19", at: NOW - HOUR, until: NOW + 30 * DAY },
    { id: "c23", at: NOW - 2 * HOUR, until: NOW + 5 * HOUR },
    { id: "c24", at: NOW - 2 * HOUR, until: NOW + 5 * HOUR },
    { id: "c12", at: NOW - 4 * HOUR, until: NOW },
    // Never listed: a project hidden, archived, a Bot, a chat not there.
    { id: "c11", at: NOW - HOUR },
    { id: "c16", at: NOW - HOUR, until: NOW - HOUR },
    { id: "b01", at: NOW - HOUR },
    { id: "missing", at: NOW - HOUR, until: NOW - HOUR },
  ];
  const KEPT: LaterKept[][] = [
    [],
    [
      // Taken while in front: a chat no longer saved, shown where it stood when taken.
      { id: "c02", at: NOW - DAY, until: NOW - HOUR, taken: NOW - 10 * 60_000 },
      { id: "c05", at: NOW - DAY, until: NOW + HOUR, taken: NOW - 60_000 },
      // Saved again: the document's entry wins; archived: not listed.
      { id: "c01", at: NOW - 9 * DAY, taken: NOW - 60_000 },
      { id: "c16", at: NOW - DAY, taken: NOW - 60_000 },
    ],
  ];
  const states = Object.fromEntries(FILTERS.map((filter) => [filter, arranged({ filter, groupBy: "status", later: true }, { later })]));
  const cases: unknown[] = [];
  for (const filter of FILTERS)
    for (const held of [[], ["c20"]])
      for (const [kept, set] of KEPT.entries())
        for (const now of [NOW, NOW + 3 * HOUR, NOW + 40 * DAY]) {
          const state = states[filter]!;
          const groups = laterGroups(conversations, state, attention, pullRequests, now, heldIds(held), set);
          cases.push({
            filter,
            held,
            kept,
            now,
            groups: groups.map((g) => ({ id: g.id, label: g.label, rows: g.rows.map((r) => ({ id: r.chat.id, taken: r.taken })) })),
            count: laterCount(conversations, state, now),
            come: ((c) => ({ rows: c.rows.map((r) => r.chat.id), next: c.next }))(laterCome(conversations, state, now)),
          });
        }
  return { states, kept: KEPT, cases };
}

/** Phrases across every boundary of their words: saved, to come on every kind of day, come; taken. */
function laterTimes() {
  const nows = [NOW, SPRING, local(2026, 10, 24, 23, 30), local(2026, 3, 28, 23, 30), local(2026, 12, 31, 23, 59), local(2027, 2, 28, 10)];
  const out: unknown[] = [];
  for (const now of nows) {
    const today = new Date(now);
    for (const seconds of [0, 1, 59, 60, 61, 3599, 3600, 86_399, 86_400, 7 * 86_400])
      for (const [kind, later] of [
        ["saved", { id: "t", at: now - seconds * 1000 }],
        ["come", { id: "t", at: now - 9 * DAY, until: now - seconds * 1000 }],
      ] as const)
        for (const taken of [null, now + 5 * 60_000]) out.push({ kind, later, now, taken, ...laterTime(later, now, taken) });
    for (const days of [0, 1, 2, 3, 6, 7, 8, 30, 364, 365, 366, 400])
      for (const [hours, minutes] of [[0, 0], [2, 30], [9, 0], [23, 59]] as const) {
        const until = local(today.getFullYear(), today.getMonth() + 1, today.getDate() + days, hours, minutes);
        if (until <= now) continue;
        const later = { id: "t", at: now - HOUR, until };
        out.push({ kind: "coming", later, now, taken: null, ...laterTime(later, now) });
      }
  }
  // The 29th of February a year and more ahead: the year leaves on the 1st of March.
  const leap = { id: "t", at: NOW, until: local(2028, 2, 29, 9) };
  for (const now of [local(2027, 2, 27, 12), local(2027, 2, 28, 23, 59), local(2027, 3, 1, 0, 1)]) out.push({ kind: "coming", later: leap, now, taken: null, ...laterTime(leap, now) });
  return out;
}

/** The presets on the days that trap a menu of times: summer time's two Sundays, a Monday, an exact minute. */
function laterPresetCases() {
  const nows = [
    NOW,
    local(2026, 10, 26, 15),
    local(2026, 10, 26, 17, 59, 30),
    local(2026, 10, 26, 18),
    local(2026, 10, 26, 23, 30),
    local(2026, 10, 25, 1, 30),
    local(2026, 10, 24, 23, 30),
    local(2026, 3, 28, 23, 30),
    local(2026, 3, 29, 1, 30),
    local(2026, 3, 29, 10),
    local(2026, 3, 30, 8),
    local(2026, 3, 30, 9),
    local(2026, 10, 30, 10),
    local(2026, 11, 1, 8, 59, 59),
  ];
  return nows.map((now) => {
    const rows = laterPresets(now);
    const later = now + 5 * 60_000;
    return {
      now,
      rows,
      picks: [...rows.map((r) => r.id), "at:sunday:09:00", "nothing"].map((id) => ({ id, now: later, until: laterPick(rows, id, later) })),
      // Only what the menu showed: from a menu without a row, no span resolves.
      unshown: ["after:60", "after:180"].map((id) => ({ id, now: later, until: laterPick([], id, later) })),
    };
  });
}

const LATER_CUSTOM: Array<[string, string]> = [
  ["27/10", "9:00"],
  ["26/10", "11:00"],
  ["26/10", "12:00"],
  ["26/10", "11:30"],
  ["25/10", "10:00"],
  ["25/10/2026", "10:00"],
  ["31/02", "9:00"],
  ["29/02/2028", "9:00"],
  ["29/02/2027", "9:00"],
  ["28/03/2027", "2:30"],
  ["28/03/2027", "3:30"],
  ["31/10/2027", "2:30"],
  ["2026-12-25", "18.30"],
  ["2026-12-25", "18:30"],
  ["1/1", "7:05"],
  ["12/13", "9:00"],
  ["0/10", "9:00"],
  ["aa", "9:00"],
  ["27/10", "25:00"],
  ["27/10", "9"],
  ["27/10", "9:60"],
  [" 27/10 ", " 9:00 "],
  ["27-10", "9:00"],
  ["27/10/26", "9:00"],
  ["27.10.2026", "23.59"],
  ["2026-1-05", "9:00"],
  ["27/10/226", "9:00"],
];

/** The switch's stops from every view, and the op that shows each. */
function laterStops() {
  return GROUPS.flatMap((groupBy) =>
    [false, true].map((later) => {
      const view = sidebarStateSchema.parse({ view: { groupBy, ...(later ? { later } : {}) } }).view;
      return { view, stop: sidebarStop(view), right: sidebarStep(view, 1), left: sidebarStep(view, -1) };
    }),
  );
}

/** LaterHeld, step by step: the saved entries (`[id, until?]`), the chats listed, the chat in front; after each, the held, the kept and the wake. */
type LaterHeldStep = { now: number; selected: string; later: Array<[string, number?]>; chats?: string[]; archived?: string[] };
const LATER_HELD_RUNS: Array<{ name: string; steps: LaterHeldStep[] }> = [
  {
    name: "taken in front, it stays while in front; left, it goes once the opening rests",
    steps: [
      { now: 0, selected: "a", later: [["a", 0], ["b"]] },
      { now: 50, selected: "a", later: [["b"]] },
      { now: 60, selected: "a", later: [["b"]] },
      { now: 100, selected: "b", later: [["b"]] },
      { now: 449, selected: "b", later: [["b"]] },
      { now: 450, selected: "b", later: [["b"]] },
    ],
  },
  {
    name: "taken as it arrives: saved at the step before, gone at the arrival",
    steps: [
      { now: 0, selected: "", later: [["a", 0]] },
      { now: 10, selected: "a", later: [] },
      { now: 20, selected: "", later: [] },
      { now: 370, selected: "", later: [] },
    ],
  },
  {
    name: "back on it before the rest keeps it, the same step twice is the same",
    steps: [
      { now: 0, selected: "a", later: [["a"]] },
      { now: 10, selected: "a", later: [] },
      { now: 100, selected: "b", later: [] },
      { now: 100, selected: "b", later: [] },
      { now: 300, selected: "a", later: [] },
      { now: 5000, selected: "a", later: [] },
    ],
  },
  {
    name: "archived while in front, it is held by nothing; restored while still in front, it does not come back",
    steps: [
      { now: 0, selected: "a", later: [["a", 0]] },
      { now: 10, selected: "a", later: [], archived: ["a"] },
      { now: 20, selected: "a", later: [] },
      { now: 400, selected: "a", later: [] },
    ],
  },
  {
    name: "a chat gone from the list leaves at once; one taken long ago and opened again is not held",
    steps: [
      { now: 0, selected: "a", later: [["a"]], chats: ["a", "b"] },
      { now: 10, selected: "a", later: [], chats: ["a", "b"] },
      { now: 20, selected: "a", later: [], chats: ["b"] },
      { now: 9000, selected: "b", later: [], chats: ["a", "b"] },
      { now: 99_000, selected: "a", later: [], chats: ["a", "b"] },
    ],
  },
];
function laterHeldRuns() {
  return LATER_HELD_RUNS.map(({ name, steps }) => {
    const machine = new LaterHeld();
    return {
      name,
      steps: steps.map((s) => {
        const later = s.later.map(([id, until]) => ({ id, at: 1, ...(until === undefined ? {} : { until }) }));
        const chats = (s.chats ?? ["a", "b", "c"]).map((id) => chat(id, id, 1));
        const archived = s.archived ?? [];
        const wake = machine.step(sidebarStateSchema.parse({ later, archived }), chats, s.selected, s.now);
        return { ...s, chats: chats.map((c) => c.id), later, archived, held: ["a", "b", "c"].filter((id) => machine.holds(id)), kept: machine.kept(), wake };
      }),
    };
  });
}

/**
 * Documents as they come to a reader: dc86d03db's core's (no save list), one with a chat saved
 * twice, invalid entries and a later build's shape beside good fields; read by each side's own
 * reader (sidebarStateSchema here, serde's SidebarState there) and asked the same questions.
 */
function laterDocuments() {
  const raw = [
    JSON.parse(JSON.stringify(before.sidebarStateSchema.parse({ pinned: ["c17"], archived: ["c16"], view: { groupBy: "status" } }))),
    {
      pinned: ["c17"],
      archived: ["c16"],
      later: [
        { id: "c03", at: NOW - HOUR, until: NOW - 60_000, note: "la più recente" },
        { id: "c03", at: NOW - DAY, until: NOW - 2 * HOUR },
        { id: "c04", at: NOW - DAY },
        { id: "c04", at: NOW - 2 * DAY, until: NOW + HOUR },
        { id: "", at: NOW },
        { id: "c05", at: -1 },
        { id: "c06", at: NOW, until: null },
        { id: "c08", at: NOW, note: 7 },
        "c10",
        { id: "c19", at: NOW - 3 * HOUR, until: NOW + DAY, shape: "a later build's" },
      ],
      view: { groupBy: "status", later: true },
    },
  ];
  return raw.map((doc) => {
    const state = sidebarStateSchema.parse(doc);
    const groups = laterGroups(conversations, state, attention, pullRequests, NOW);
    const taken = applySidebarOp(state, { type: "chat.later.take", id: "c03", at: NOW });
    const noted = applySidebarOp(state, { type: "chat.later.note", id: "c04", note: "una nota" });
    return {
      raw: doc,
      later: state.later,
      view: state.view,
      groups: groups.map((g) => ({ id: g.id, label: g.label, rows: g.rows.map((r) => ({ id: r.chat.id, taken: r.taken })) })),
      count: laterCount(conversations, state, NOW),
      come: ((c) => ({ rows: c.rows.map((r) => r.chat.id), next: c.next }))(laterCome(conversations, state, NOW)),
      taken: taken.later,
      noted: noted.later,
    };
  });
}

/**
 * «Can this chat be saved for later?», one row for each kind: a chat, one of a removed project, one
 * without a project, an archived one, a Bot, a group, a chat an agent started under its starter
 * only, one shown in the sidebar, a fork the person made of one.
 */
function laterSaveable() {
  const state = arranged({ groupBy: "status" });
  return ["c01", "c11", "c13", "c16", "b01", "b04", "k9", "k10", "k11"].map((id) => {
    const c = conversations.find((x) => x.id === id)!;
    return { id, can: canSaveLater(c, state), why: laterRefusalOf(c, state) ?? null, state };
  });
}

function laterFixtures() {
  return {
    saveable: laterSaveable(),
    documents: laterDocuments(),
    runs: laterRuns(),
    notes: LATER_NOTES.map((text) => ({ text, note: laterNote(text) })),
    views: laterViews(),
    times: laterTimes(),
    presets: laterPresetCases(),
    customs: LATER_CUSTOM.map(([day, time]) => ({ day, time, now: NOW, answer: laterCustom(day, time, NOW) })),
    stops: laterStops(),
    stopViews: (["projects", "activity", "later"] as const).map((stop) => ({ stop, view: stopView(stop) })),
    held: laterHeldRuns(),
  };
}
