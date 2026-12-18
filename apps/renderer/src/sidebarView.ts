import { intlLocale, t } from "./i18n";
import {
  canSaveLater,
  currentPullRequest,
  isHiddenStarted,
  laterSaves,
  readStateOf,
  type Asked,
  type Conversation,
  type Later,
  type PullRequestMap,
  type SidebarState,
  type SidebarView,
} from "@cadrega/contracts";
import { isNoProject } from "./projectless";

export const GROUP_LABELS: Record<SidebarView["groupBy"], string> = {
  get project() { return t("sidebar.sidebarView.project"); },
  get status() { return t("chat.shared.status"); },
  get date() { return t("sidebar.sidebarView.date"); },
  provider: "Provider",
  get none() { return t("chat.shared.none"); },
};
export const SORT_LABELS: Record<SidebarView["sortBy"], string> = {
  get updated() { return t("sidebar.sidebarView.lastUpdated"); },
  get created() { return t("sidebar.sidebarView.dateCreated"); },
  get title() { return t("sidebar.sidebarView.name"); },
};
export const FILTER_LABELS: Record<SidebarView["filter"], string> = {
  get all() { return t("sidebar.sidebarView.allChats"); },
  get attention() { return t("chat.shared.needsInput"); },
  get running() { return t("chat.shared.running"); },
  get done() { return t("sidebar.sidebarView.completed"); },
  get inactive() { return t("sidebar.sidebarView.inactive"); },
  get "pull-request"() { return t("sidebar.sidebarView.withPullRequest"); },
};
export const PROVIDER_LABELS = {
  codex: "Codex",
  claude: "Claude",
  grok: "Grok",
  meta: "Muse Code",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  mistral: "Mistral Vibe",
  get demo() { return t("sidebar.sidebarView.diagnosticStream"); },
};
export type SidebarStatus = "attention" | "running" | "done" | "inactive";
/**
 * A turn ended after the person was last shown the chat (crates/sidebar `unseen_ending`): wire 4's
 * «letta», an outcome past the one seen (`readStateOf`); a Bot's words alone belong to its tile.
 */
export const unseenEnding = (c: Conversation) => {
  const read = readStateOf(c);
  return read.outcome > read.seen && (!c.bot || c.turnEndedAt !== undefined);
};
const NOBODY_AT_WORK: ReadonlySet<string> = new Set();
/** How long the opening of chats must rest before the chats left go down (activity.css, T.rest). */
export const HELD_REST = 350;
/** «Is this chat held among Completate?» (crates/sidebar `Holds`). */
export interface Holds {
  holds(id: string): boolean;
}
/** Holds no chat (crates/sidebar `NothingHeld`): a list that holds none by design. */
export const nothingHeld: Holds = { holds: () => false };
/**
 * The chats held, and the chat in front with them (crates/sidebar `HeldWithFront`): the active
 * chats' walk and the bar count the chat in front among Completate, as the moveset always has.
 */
export const heldWithFront = (held: Holds, front: string): Holds => ({ holds: (id) => held.holds(id) || (front !== "" && front === id) });
/** A set of ids read back (fixtures, tests): crates/sidebar's `Holds for Vec<String>`. */
export const heldIds = (ids: readonly string[]): Holds => ({ holds: (id) => ids.includes(id) });
/**
 * The one rule that keeps a chat where it is while the person is on it (crates/sidebar `Holding`):
 * the open chat is held when it qualifies, or when it has just come in front and qualified at the
 * step before (its core changed it as it arrived); once in, it stays while open. Left, it goes only
 * once the opening of chats has rested `HELD_REST`, all those left together, once; coming back to
 * it before that keeps it. Pure: the caller says the instant and arms the one wake it answers.
 */
class Holding implements Holds {
  /** The open chat as last said ("" for none). */
  private front = "";
  private held = new Set<string>();
  /** When the open chat last changed (ms). */
  private since = 0;
  /** The chats that qualified at the last step. */
  private before: ReadonlySet<string> = new Set();

  /**
   * One step, at `now` (ms): the chats that qualify now, the chats still listed (a chat no longer
   * listed leaves at once), the open chat ("" for none). Answers `wake`. The same step twice is
   * the same.
   */
  step(qualifying: ReadonlySet<string>, listed: ReadonlySet<string>, selected: string, now: number): number | null {
    const arrived = selected !== this.front;
    if (arrived) {
      this.front = selected;
      this.since = now;
    }
    if (selected && listed.has(selected) && (qualifying.has(selected) || (arrived && this.before.has(selected)))) this.held.add(selected);
    if (now - this.since >= HELD_REST) for (const id of [...this.held]) if (id !== this.front) this.held.delete(id);
    for (const id of [...this.held]) if (!listed.has(id)) this.held.delete(id);
    this.before = qualifying;
    return this.wake();
  }

  /** When the chats left go: `since + HELD_REST` while a chat other than the open one is held; null otherwise. */
  wake(): number | null {
    return [...this.held].some((id) => id !== this.front) ? this.since + HELD_REST : null;
  }

  holds(id: string) {
    return this.held.has(id);
  }

  /** The chats held, in id order. */
  ids(): string[] {
    return [...this.held].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
}
/**
 * The chats held among Completate (crates/sidebar `Held`): a chat that ended unseen, opened, stays
 * there while it is open; left, it goes down to Inattivo only once the opening of chats has rested
 * `HELD_REST` (`Holding`).
 */
export class SidebarHeld implements Holds {
  private holding = new Holding();

  /**
   * One step, at `now` (ms), with the chats as they are and the open chat ("" for none): the open
   * chat joins the set if it ended unseen now, or if it has just come in front and had ended unseen
   * at the step before (read by its core as it arrived). Answers `wake`.
   */
  step(conversations: readonly Conversation[], selected: string, now: number): number | null {
    const unseen = new Set(conversations.filter(unseenEnding).map((c) => c.id));
    return this.holding.step(unseen, new Set(conversations.map((c) => c.id)), selected, now);
  }

  /** When the chats left go down (`Holding.wake`). */
  wake(): number | null {
    return this.holding.wake();
  }

  holds(id: string) {
    return this.holding.holds(id);
  }

  /** The chats held, in id order. */
  ids(): string[] {
    return this.holding.ids();
  }
}
/**
 * The chats whose started chats are at work (crates/core-client `chats_at_work`): the starter of
 * every chat waiting for a place, in a turn, or waiting for its own. A chat waiting for its own is
 * `held`, so a chat's own started chats say it for its whole tree.
 */
export function chatsAtWork(conversations: readonly Conversation[]): Set<string> {
  return new Set(conversations.filter(startedAtWork).map((c) => c.orchestra!.parent));
}
/**
 * The chat's own state, without what its started chats ask (crates/sidebar `own_status`): what
 * its row leads with. `held`: the open chat that ended unseen, which stays among Completate
 * until the person moves to another one. A chat whose own turn has ended while chats it started
 * still work (`atWork`, `chatsAtWork`) is In corso once it has nothing of its own to say.
 */
export function ownStatus(
  c: Conversation,
  attention: ReadonlySet<string>,
  held: Holds = nothingHeld,
  atWork: ReadonlySet<string> = NOBODY_AT_WORK,
): SidebarStatus {
  if (c.state === "approval" || attention.has(c.id)) return "attention";
  if (c.runId || c.state === "running" || c.state === "cancelling")
    return "running";
  if (held.holds(c.id) || unseenEnding(c)) return "done";
  return atWork.has(c.id) ? "running" : "inactive";
}
/** How a run ended, on the run indicator's square standing still (crates/sidebar `Still`). */
export type Still = "failed" | "stopped" | "done";
/** What a row leads with (crates/sidebar `RowStatus`): a run's moving dots, a square standing still, or a dot. */
export interface RowStatus {
  /** Its tooltip. */
  label: string;
  tone: "amber" | "sky" | "red" | "muted";
  /** Running: the indicator's pattern is the run's. */
  runId?: string;
  /** Its run's decoration rests: it waits for the person, or its core said it silent. */
  resting: boolean;
  still?: Still;
}
/**
 * The state a row shows, from the chat and its status (crates/sidebar `row_status`): amber while
 * it waits for the person, the run's dots while it works, the X of a failure and the still square
 * of a stop wherever it stands (Inattivo too), the middle row of an ending among Completate; an
 * ending that went well has no mark once read.
 */
export function rowStatus(c: Conversation, status: SidebarStatus): RowStatus | null {
  if (status === "attention") return { label: t("chat.shared.needsInput"), tone: "amber", resting: false };
  if (c.state === "approval") return { label: t("sidebar.sidebarView.pendingApproval"), tone: "amber", resting: false };
  if (c.runId) return { label: t("sidebar.status.working"), tone: "sky", runId: c.runId, resting: runRests(c) };
  if (c.state === "failed") return { label: t("sidebar.status.failed"), tone: "red", resting: false, still: "failed" };
  if (c.state === "interrupted") return { label: t("sidebar.sidebarView.interrupted"), tone: "muted", resting: false, still: "stopped" };
  return status === "done" ? { label: t("sidebar.sidebarView.completedLabel"), tone: "muted", resting: false, still: "done" } : null;
}
/**
 * Where a chat stands for Activity, the filter and the moveset (`sidebar_status`): its own
 * state, or Richiede input while a chat its agent started, at any depth, asks the person
 * something (`orchestraAsks`, kept on the tree's first chat; docs/sidebar.md).
 */
export function sidebarStatus(
  c: Conversation,
  attention: ReadonlySet<string>,
  held: Holds = nothingHeld,
  atWork: ReadonlySet<string> = NOBODY_AT_WORK,
): SidebarStatus {
  const own = ownStatus(c, attention, held, atWork);
  return own !== "attention" && c.orchestraAsks?.length ? "attention" : own;
}

const SECOND = 1000,
  MINUTE = 60,
  HOUR = 3600,
  DAY = 86_400;
const NO_ONE_ASKED: ReadonlyMap<string, Asked> = new Map();
/** Whole seconds from `at` to `now`, never below zero (a date a little ahead of this clock). */
const secondsSince = (at: number, now: number) =>
  Math.max(0, Math.floor((now - at) / SECOND));
/**
 * A span in the app's short units (crates/sidebar `format::age`): "12s", "5m", "3h", "2d", "1w",
 * "4mo", "1y", and the whole second, counted from the span's start, at which the text becomes
 * another (the next unit's boundary, or the next unit).
 */
export function shortAge(seconds: number): { text: string; next: number } {
  const s = Math.max(0, Math.floor(seconds));
  if (s < MINUTE) return { text: `${s}s`, next: s + 1 };
  const m = Math.floor(s / MINUTE);
  if (m < 60) return { text: `${m}m`, next: (m + 1) * MINUTE };
  const h = Math.floor(m / 60);
  if (h < 24) return { text: `${h}h`, next: (h + 1) * HOUR };
  const d = Math.floor(h / 24);
  if (d < 7) return { text: `${d}d`, next: (d + 1) * DAY };
  if (d < 30) {
    const w = Math.floor(d / 7);
    return { text: `${w}w`, next: Math.min((w + 1) * 7, 30) * DAY };
  }
  if (d < 365) {
    const mo = Math.floor(d / 30);
    return { text: `${mo}mo`, next: Math.min((mo + 1) * 30, 365) * DAY };
  }
  const y = Math.floor(d / 365);
  return { text: `${y}y`, next: (y + 1) * 365 * DAY };
}
/**
 * How long ago, in the fewest characters (crates/sidebar `relative_time`): «now» for the first
 * minute, then the app's short units ("5m", "3h", "2d", "1w", "4mo", "1y"). A fork's age in
 * Projects: it changes at most once a minute, so Projects rests.
 */
export function relativeTime(at: number, now: number) {
  const s = secondsSince(at, now);
  return s < MINUTE ? "now" : shortAge(s).text;
}
const pad2 = (n: number) => String(n).padStart(2, "0");
/** A turn's running time, to the second: "49s", "4m 12s", "1h 02m 05s". */
export function runningTime(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  if (s < MINUTE) return `${s}s`;
  if (s < HOUR) return `${Math.floor(s / MINUTE)}m ${pad2(s % MINUTE)}s`;
  return `${Math.floor(s / HOUR)}h ${pad2(Math.floor((s % HOUR) / MINUTE))}m ${pad2(s % MINUTE)}s`;
}

/** What a chat in Richiede input waits for, and since when (crates/sidebar `Waiting`). */
export interface SidebarWaiting {
  what: "you" | "approval" | "answers";
  /** How many of its tree's chats ask (`orchestraAsks`), for "answers". */
  count: number;
  since: number;
}
/**
 * Why a chat waits for the person and since when: its own oldest open approval (leave asked, or
 * an answer; `askedChats`); its approval state with none known; else what its tree's chats ask
 * (`orchestraAsks`, the oldest's moment). Without a date, its `updatedAt`.
 */
export function sidebarWaiting(c: Conversation, asked: Asked | undefined): SidebarWaiting {
  if (asked)
    return { what: asked.permission ? "approval" : "you", count: 0, since: asked.since ?? c.updatedAt };
  const asks = c.orchestraAsks ?? [];
  if (c.state !== "approval" && asks.length)
    return { what: "answers", count: asks.length, since: Math.min(...asks.map((a) => a.at)) };
  return { what: "you", count: 0, since: c.updatedAt };
}
/**
 * The moment a chat's place in its Activity group counts from, and its time is said from: when
 * it began working (its turn's start), was first asked, ended, or was last updated.
 */
export function activityAt(c: Conversation, status: SidebarStatus, asked: Asked | undefined) {
  switch (status) {
    case "attention":
      return sidebarWaiting(c, asked).since;
    case "running":
      return c.turnStartedAt ?? c.updatedAt;
    case "done":
      return c.turnEndedAt ?? c.updatedAt;
    case "inactive":
      return c.updatedAt;
  }
}
/** A row's time in Activity, said for its group (crates/sidebar `ActivityTime`). */
export interface ActivityTime {
  text: string;
  /**
   * The same time without its framing words, Activity's last step of giving way ("time-words"):
   * «approval · 3m», «you · 3m», «2 answers · 12m». The same as `text` where there is no shorter
   * form (every group but Richiede input).
   */
  short: string;
  /** Richiede input's: drawn in amber. */
  amber: boolean;
  /** The moment (ms) the words become others: the only one the view must wake at for this row. */
  next: number;
}
/**
 * A row's time in Activity, as its group says it (English, the app's units): In corso how long
 * it has worked ("4m 12s"); Richiede input what it waits for and since when, in amber ("waiting
 * for approval · 3m"); Completate how it ended and when ("failed 1h ago", "ended just now");
 * Inattivo its age ("18h ago", "just now"; the row's mark says how it ended). `next`: the moment
 * (ms) the words become others, the only one the view must wake at for this row.
 */
export function activityTime(
  c: Conversation,
  status: SidebarStatus,
  asked: Asked | undefined,
  now: number,
): ActivityTime {
  const at = activityAt(c, status, asked);
  const s = secondsSince(at, now);
  const when = (next: number) => at + next * SECOND;
  const plain = (text: string, next: number): ActivityTime => ({ text, short: text, amber: false, next: when(next) });
  const ago = (word: string) => {
    if (s < MINUTE) return plain(word ? `${word} just now` : "just now", MINUTE);
    const age = shortAge(s);
    return plain(word ? `${word} ${age.text} ago` : `${age.text} ago`, age.next);
  };
  switch (status) {
    case "running":
      return plain(runningTime(s), s + 1);
    case "attention": {
      const w = sidebarWaiting(c, asked);
      const answers = `${w.count} ${w.count === 1 ? "answer" : "answers"}`;
      const [what, short] =
        w.what === "approval" ? ["waiting for approval", "approval"] : w.what === "answers" ? [`${answers} needed`, answers] : ["waiting for you", "you"];
      const age = shortAge(s);
      return { text: `${what} · ${age.text}`, short: `${short} · ${age.text}`, amber: true, next: when(age.next) };
    }
    case "done":
      return ago(c.state === "failed" ? "failed" : c.state === "interrupted" ? "stopped" : "ended");
    case "inactive":
      return ago("");
  }
}

/**
 * A sign at a row's end (crates/sidebar `EndSign`); "actions" is the chat's menu button («⋯»),
 * "later" the bookmark of a chat saved «Per dopo».
 */
export type EndSign = "later" | "pull-request" | "computer" | "actions" | "goal" | "orchestra" | "tail";
/** The signs a row has to show at its end. */
export interface EndSigns {
  /** Saved «Per dopo»: the bookmark, amber once its reminder has come (`laterDue`). Absent: not saved. */
  later?: boolean;
  pullRequest: boolean;
  computer: boolean;
  orchestra: boolean;
  goal?: boolean;
  /** Projects only: a fork's age, or an original's «+N» or count. */
  tail: boolean;
}
/**
 * Projects' row end, left to right: bookmark · pull request · Computer · Orchestra · tail, the tail
 * on the right thread (ages make one column). Under the pointer only the pull request gives way:
 * the menu button («⋯») takes its place, left of the Computer; the bookmark, the Computer,
 * Orchestra and the tail stay where they are at rest.
 */
export function projectsEnd(has: EndSigns, hovered: boolean): EndSign[] {
  const out: EndSign[] = [];
  if (has.later) out.push("later");
  if (hovered) out.push("actions");
  else if (has.pullRequest) out.push("pull-request");
  if (has.computer) out.push("computer");
  if (has.goal) out.push("goal");
  if (has.orchestra) out.push("orchestra");
  if (has.tail) out.push("tail");
  return out;
}
/**
 * Activity's two line ends. The first, on the right thread after the title: the Computer the chat
 * lives on; under the pointer the menu button («⋯») comes left of it, the Computer staying where
 * it is. The second, after the project's name and the time: bookmark · pull request · Orchestra,
 * always last; the pointer changes nothing there.
 */
export function activityEnds(has: Omit<EndSigns, "tail">, hovered: boolean): { first: EndSign[]; second: EndSign[] } {
  const first: EndSign[] = [...(hovered ? (["actions"] as const) : []), ...(has.computer ? (["computer"] as const) : [])];
  const second: EndSign[] = [];
  if (has.later) second.push("later");
  if (has.pullRequest) second.push("pull-request");
  if (has.goal) second.push("goal");
  if (has.orchestra) second.push("orchestra");
  return { first, second };
}
/** What gives way, one step at a time, when there is no room (crates/sidebar `GiveWay`). */
export type GiveWay = "later" | "pull-request-number" | "orchestra-number" | "pull-request" | "time-words" | "goal-time" | "goal";
/**
 * Projects: a step at a time while the title would be cut and narrower than its minimum (96): the
 * bookmark, then the pull request's number, then Orchestra's, then the whole pull request. The
 * tail, the Computer, Orchestra's square and the state mark never go, and no sign is ever cut.
 */
export const PROJECTS_GIVE_WAY: readonly GiveWay[] = ["later", "pull-request-number", "orchestra-number", "pull-request", "goal-time", "goal"];
/**
 * Activity's second line: a step at a time while the project's name would be cut below its share
 * of the line (45 %): Projects' four, then, last, Richiede input's time without its framing words
 * (`activityTime`'s `short`: «approval · 3m»). The name and the time never go: only the name grows
 * shorter.
 */
export const ACTIVITY_GIVE_WAY: readonly GiveWay[] = ["later", "pull-request-number", "orchestra-number", "pull-request", "time-words", "goal-time", "goal"];

/** The most edges a closed deck shows under its last card in sight. */
export const DECK_EDGES = 3;
/**
 * A closed family keeps its height even when a fork becomes current or changes state.
 * The top card shows the count and the family's most urgent signal (crates/sidebar `Deck`).
 */
export function sidebarDeck(
  head: Conversation,
  forks: readonly Conversation[],
  open: boolean,
  selected: string,
  attention: ReadonlySet<string>,
  held: Holds = nothingHeld,
  /** `chatsAtWork` of every chat. */
  atWork: ReadonlySet<string> = NOBODY_AT_WORK,
) {
  const rank = (c: Conversation) => {
    const status = ownStatus(c, attention, held, atWork);
    if (status === "attention") return 5;
    if (status === "running") return 4;
    if (c.state === "failed") return 3;
    if (status === "done") return 2;
    return c.state === "interrupted" ? 1 : 0;
  };
  const out = open ? forks : [];
  const inDeck = open ? [] : forks;
  let best = rank(head);
  let lends: Conversation | undefined;
  for (const f of inDeck) {
    const score = rank(f);
    if (score > best || (score === best && lends && f.id === selected)) {
      best = score;
      lends = f;
    }
  }
  return {
    out: out.map((f) => f.id),
    hidden: inDeck.length,
    edges: Math.min(DECK_EDGES, inDeck.length),
    /** The edges hang under the last fork out, else under the original. */
    underFork: out.length > 0,
    /** «+N» at rest; otherwise the original's tail is its forks' count, under the pointer. */
    plus: !open && inDeck.length > 0 ? inDeck.length : null,
    lends: lends?.id ?? null,
  };
}
/** A Computer is said once per family, on the original: a fork says its own only when it lives on another one. */
export const forkShowsComputer = (fork: string | null, head: string | null) => fork !== null && fork !== head;

/**
 * Which of two chats of one Activity group comes first (crates/sidebar `compare_in_group`): by
 * last update, the group's own moment (`activityAt`), the most recent first unless the direction
 * says otherwise; by another sort, the person's. Ties by id.
 */
export function compareInGroup(
  [a, aAsked]: [Conversation, Asked | undefined],
  [b, bAsked]: [Conversation, Asked | undefined],
  status: SidebarStatus,
  view: SidebarView,
) {
  if (view.sortBy !== "updated") return compareSidebarChats(a, b, view);
  const sign = view.direction === "asc" ? 1 : -1;
  return sign * (activityAt(a, status, aAsked) - activityAt(b, status, bAsked)) || a.id.localeCompare(b.id);
}
const ACTIVE: readonly SidebarStatus[] = ["attention", "running", "done"];
/** A chat an agent started that is no row of the sidebar (contracts `isHiddenStarted`). */
export { isHiddenStarted };
/**
 * The chats the moveset walks when it goes through the active ones (crates/sidebar
 * `moveset_active`): Richiede input, In corso, Completate, each in the order Activity shows it
 * (`compareInGroup`); never an archived or softly deleted chat, nor one an agent started that is
 * no row; a Bot only while it works. `held`: see `ownStatus`.
 */
export function movesetActive(
  conversations: readonly Conversation[],
  state: SidebarState,
  attention: ReadonlySet<string>,
  asked: ReadonlyMap<string, Asked> = NO_ONE_ASKED,
  held: Holds = nothingHeld,
): Conversation[] {
  const archived = new Set(state.archived);
  const atWork = chatsAtWork(conversations);
  const groups = new Map<SidebarStatus, Conversation[]>(ACTIVE.map((s) => [s, []]));
  for (const c of conversations) {
    if (c.botDeletedAt || archived.has(c.id) || isHiddenStarted(c)) continue;
    const status = sidebarStatus(c, attention, held, atWork);
    if (c.bot && status !== "running") continue;
    groups.get(status)?.push(c);
  }
  return ACTIVE.flatMap((s) => groups.get(s)!.sort((a, b) => compareInGroup([a, asked.get(a.id)], [b, asked.get(b.id)], s, state.view)));
}

/**
 * What a starter's row carries at its end, Orchestra's mark (crates/sidebar `Indicator`): how
 * many chats its tree holds at every depth, whether any works, how many have not ended, what
 * waits for the person («Per te»), how many ask, whether the tree is full or its budget used;
 * and the two the mark is drawn from, `wants` (amber) and `number`.
 */
export interface OrchestraIndicator {
  count: number;
  working: boolean;
  active: number;
  forYou: number;
  full: boolean;
  asks: number;
  over: boolean;
  /** Something here waits for the person: the mark in amber. */
  wants: boolean;
  /** What waits for the person while anything does, else the chats not ended, else how many there were. */
  number: number;
}
const present = (v: unknown) => v !== undefined && v !== null;
/** Not done: waiting for a place, in a turn, or waiting for chats of its own (`OrchestraLink::at_work`). */
const startedAtWork = (c: Conversation) => !!c.orchestra && (present(c.orchestra.pending) || present(c.orchestra.live) || present(c.orchestra.held));
/** How its last turn ended, once it is not at work. */
const reportOf = (c: Conversation) => (c.orchestra && !startedAtWork(c) ? c.orchestra.report : undefined);
/** It failed, or was stopped (`ended_not_well`). */
const endedNotWell = (c: Conversation) => reportOf(c)?.status === "failed" || reportOf(c)?.status === "interrupted";
/** Its starter's agent has not read how it ended (`unread_by_starter`). */
const unreadByStarter = (c: Conversation) => !!reportOf(c) && !reportOf(c)!.read;
/** A failure only the person can unblock: its account wants a sign-in, unseen since (`for_the_person`). */
function forThePerson(c: Conversation) {
  const report = reportOf(c);
  if (!report) return false;
  const ended = report.at ?? c.turnEndedAt ?? 0;
  return report.status === "failed" && report.failure?.class === "auth" && (c.readAt == null || c.readAt < ended);
}
/** The decoration of its run rests: it waits for the person, or its core said it silent (`RunActivity::rests`). */
const runRests = (c: Conversation) => c.runId != null && (c.state === "approval" || !!c.silent);
/**
 * Orchestra's mark for every chat whose agent started chats (crates/sidebar `Orchestras` and its
 * `indicator`), from the chats alone: their links, the asks and the full and over flags the core
 * keeps on each tree's first chat. A Bot starts no tree here.
 */
export function sidebarOrchestras(conversations: readonly Conversation[]): Map<string, OrchestraIndicator> {
  const children = new Map<string, Conversation[]>();
  for (const c of conversations)
    if (!c.bot && c.orchestra) {
      const list = children.get(c.orchestra.parent);
      if (list) list.push(c);
      else children.set(c.orchestra.parent, [c]);
    }
  const made = (c: Conversation) => c.createdAt ?? c.updatedAt;
  for (const list of children.values()) list.sort((a, b) => made(a) - made(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const asks = new Set(conversations.flatMap((c) => (c.orchestraAsks ?? []).map((a) => a.chat)));
  const settled = (c: Conversation, seen: Set<string>): boolean => {
    if (startedAtWork(c) || (endedNotWell(c) && unreadByStarter(c))) return false;
    return (children.get(c.id) ?? []).every((k) => {
      if (seen.has(k.id)) return true;
      seen.add(k.id);
      return settled(k, seen);
    });
  };
  const tree = (starter: string) => {
    const out: Conversation[] = [];
    const seen = new Set([starter]);
    const stack = [...(children.get(starter) ?? [])].reverse();
    while (stack.length) {
      const c = stack.pop()!;
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push(c);
      stack.push(...[...(children.get(c.id) ?? [])].reverse());
    }
    return out;
  };
  const out = new Map<string, OrchestraIndicator>();
  for (const id of children.keys()) {
    const nodes = tree(id);
    const working = nodes.some((n) => {
      const asking = present(n.orchestra?.live) && asks.has(n.id);
      const workingChild = (children.get(n.id) ?? []).some(startedAtWork);
      return !asking && startedAtWork(n) && !runRests(n) && !(workingChild && n.runId == null && present(n.orchestra?.held));
    });
    const asking = nodes.filter((n) => asks.has(n.id)).length;
    const active = nodes.filter((n) => !settled(n, new Set([n.id])) && !endedNotWell(n)).length;
    const waits = nodes.filter((n) => asks.has(n.id) || forThePerson(n)).length;
    const owner = conversations.find((c) => c.id === id);
    const full = !!owner && present(owner.orchestraFull);
    const over = !!owner && present(owner.orchestraOver);
    const held = owner?.orchestraHeld?.count ?? 0;
    const forYou = waits + Number(over) + Number(full) + Number(held > 0);
    out.set(id, {
      count: nodes.length,
      working,
      active,
      forYou,
      full,
      asks: asking,
      over,
      wants: forYou > 0 || asking > 0 || full || over,
      number: forYou > 0 ? forYou : active > 0 ? active : nodes.length,
    });
  }
  return out;
}

export interface SidebarGroup {
  id: string;
  label: string;
  chats: Conversation[];
  /** Only real projects have folder actions and can be reordered. */
  cwd?: string;
  /** A fork family's other chats under its original (in `chats`), by the original's id. */
  forks: Record<string, Conversation[]>;
}
/** A chat's fork family: the family's first chat, which is itself when it is no fork. */
export const familyOf = (c: Conversation) => c.forkRoot ?? c.id;
const created = (c: Conversation) => c.createdAt ?? c.updatedAt;
/**
 * A project shows a fork family as one row, its original, with the other chats
 * under it: forks of forks too, one level deep, the newest first. The family
 * stands where its first chat in the list's order would. Its original is the
 * family's first chat, or the oldest listed when that one is not (archived,
 * pinned, or in a hidden project). `chats` come in the list's order.
 */
export function sidebarFamilies(chats: Conversation[]) {
  const members = new Map<string, Conversation[]>();
  for (const c of chats) {
    const family = members.get(familyOf(c));
    if (family) family.push(c);
    else members.set(familyOf(c), [c]);
  }
  const heads: Conversation[] = [];
  const forks: Record<string, Conversation[]> = {};
  for (const [root, family] of members) {
    const head =
      family.find((c) => c.id === root) ??
      family.toSorted((a, b) => created(a) - created(b) || a.id.localeCompare(b.id))[0]!;
    heads.push(head);
    if (family.length > 1)
      forks[head.id] = family
        .filter((c) => c !== head)
        .sort((a, b) => created(b) - created(a) || a.id.localeCompare(b.id));
  }
  return { heads, forks };
}
const nameOf = (cwd: string) =>
  cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;
const collators = new Map<string, Intl.Collator>();
function titleCollator() {
  const locale = intlLocale();
  let current = collators.get(locale);
  if (!current) {
    current = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
    collators.set(locale, current);
  }
  return current;
}
/** Which of two chats comes first in the view's order (`compare_chats`); alike, by id. */
export function compareSidebarChats(a: Conversation, b: Conversation, view: SidebarView) {
  const sign = view.direction === "asc" ? 1 : -1;
  const order =
    view.sortBy === "title"
      ? titleCollator().compare(a.title, b.title)
      : view.sortBy === "created"
        ? (a.createdAt ?? a.updatedAt) - (b.createdAt ?? b.updatedAt)
        : a.updatedAt - b.updatedAt;
  return sign * order || a.id.localeCompare(b.id);
}
export function sortSidebarChats(
  chats: Conversation[],
  view: SidebarView,
): Conversation[] {
  return chats.toSorted((a, b) => compareSidebarChats(a, b, view));
}
/** Calendar boundaries in the person's timezone, including 23/25-hour DST days. */
export function sidebarDate(at: number, now: number) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const start = (days: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() - days);
    return d.getTime();
  };
  return at >= start(0)
    ? "today"
    : at >= start(1)
      ? "yesterday"
      : at >= start(7)
        ? "week"
        : at >= start(30)
          ? "month"
          : "older";
}
const DATES = {
  get today() { return t("sidebar.sidebarView.today"); },
  get yesterday() { return t("sidebar.sidebarView.yesterday"); },
  get week() { return t("sidebar.sidebarView.last7Days"); },
  get month() { return t("sidebar.sidebarView.last30Days"); },
  get older() { return t("sidebar.sidebarView.earlier"); },
};

/**
 * The chats the sidebar lists at all (crates/sidebar `eligible`): Bots and their groups have their
 * own section; archived chats and hidden projects none; chats an agent started live under their
 * starter, unless they were made rows.
 */
function eligibleChats(conversations: readonly Conversation[], state: SidebarState) {
  const archived = new Set(state.archived),
    hidden = new Set(state.hiddenProjects);
  return conversations.filter(
    (c) =>
      !c.bot &&
      !c.group &&
      !isHiddenStarted(c) &&
      !archived.has(c.id) &&
      (c.projectless || !hidden.has(c.projectCwd ?? c.cwd)),
  );
}
/** Whether a chat passes the view's filter (crates/sidebar `passes`). */
function passesFilter(
  c: Conversation,
  view: SidebarView,
  attention: ReadonlySet<string>,
  prs: PullRequestMap,
  held: Holds,
  atWork: ReadonlySet<string>,
) {
  return (
    view.filter === "all" ||
    (view.filter === "pull-request"
      ? !!currentPullRequest(prs[c.id])
      : sidebarStatus(c, attention, held, atWork) === view.filter)
  );
}

/** Summaries only: no items, deltas, timeline reads, filesystem work or frame loop. */
export function buildSidebarView(
  conversations: Conversation[],
  state: SidebarState,
  directory: string,
  attention: ReadonlySet<string>,
  prs: PullRequestMap,
  now = Date.now(),
  held: Holds = nothingHeld,
  /** Each chat's own open approvals, said by the oldest (`askedChats`): Richiede input's order. */
  asked: ReadonlyMap<string, Asked> = NO_ONE_ASKED,
) {
  const atWork = chatsAtWork(conversations);
  const hidden = new Set(state.hiddenProjects),
    pins = new Set(state.pinned);
  const eligible = eligibleChats(conversations, state);
  const visible = eligible.filter((c) => passesFilter(c, state.view, attention, prs, held, atWork));
  const byId = new Map(visible.map((c) => [c.id, c]));
  const hasActive = visible.some(
    (c) => sidebarStatus(c, attention, held, atWork) !== "inactive",
  );
  const pinned = state.pinned.flatMap((id) =>
    byId.has(id) ? [byId.get(id)!] : [],
  );
  const chats = sortSidebarChats(
    visible.filter((c) => !pins.has(c.id)),
    state.view,
  );
  const groups = new Map<string, SidebarGroup>();
  const add = (id: string, label: string, cwd?: string) => {
    let group = groups.get(id);
    if (!group) {
      group = { id, label, chats: [], ...(cwd ? { cwd } : {}), forks: {} };
      groups.set(id, group);
    }
    return group;
  };
  switch (state.view.groupBy) {
    case "project": {
      const project = (c: Conversation) => {
        const cwd = c.projectCwd ?? c.cwd;
        return add(cwd, nameOf(cwd), cwd);
      };
      // Retain empty known projects only when requested; the freshly chosen folder stays usable.
      // A fork's own folder (a worktree) is its family's, not a project.
      if (state.view.emptyGroups) {
        for (const cwd of state.projectOrder)
          if (!hidden.has(cwd)) add(cwd, nameOf(cwd), cwd);
        for (const c of eligible)
          if (!c.projectless && !c.forkRoot) project(c);
      }
      // Families only in the whole list: a filter shows each chat for itself.
      const { heads, forks } =
        state.view.filter === "all"
          ? sidebarFamilies(chats)
          : { heads: chats, forks: {} as Record<string, Conversation[]> };
      for (const c of heads) {
        const group = c.projectless
          ? add("recent", "Recents")
          : project(c);
        group.chats.push(c);
        if (forks[c.id]) group.forks[c.id] = forks[c.id];
      }
      // The folder just chosen stays in sight while still empty; «Nessun progetto» (a new chat's
      // default) adds no empty Recents: Recents shows only with a projectless chat in it, so with
      // no project and no chat the view is empty and says «Nessun progetto».
      if (directory && state.view.filter === "all") {
        const selected = conversations.find((c) => c.projectCwd && c.cwd === directory)?.projectCwd ?? directory;
        if (!isNoProject(selected) && !hidden.has(selected)) add(selected, nameOf(selected), selected);
      }
      const folders = [...groups.values()].filter((g) => g.cwd);
      const order = [
        ...state.pinnedProjects,
        ...folders
          .filter((g) => !state.projectOrder.includes(g.id))
          .map((g) => g.id),
        ...state.projectOrder,
      ];
      const rank = new Map([...new Set(order)].map((id, i) => [id, i]));
      folders.sort(
        (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity),
      );
      return {
        pinned,
        hasActive,
        groups: [...folders, ...[...groups.values()].filter((g) => !g.cwd)],
      };
    }
    case "status":
      for (const id of ["attention", "running", "done", "inactive"] as const)
        add(`status:${id}`, FILTER_LABELS[id]);
      for (const c of chats)
        groups
          .get(`status:${sidebarStatus(c, attention, held, atWork)}`)!
          .chats.push(c);
      // By last update, each group goes by its own moment (`activityAt`): a chat that enters a
      // group stands where its time puts it, not at the top.
      if (state.view.sortBy === "updated")
        for (const id of ["attention", "running", "done", "inactive"] as const)
          groups.get(`status:${id}`)!.chats.sort((a, b) => compareInGroup([a, asked.get(a.id)], [b, asked.get(b.id)], id, state.view));
      break;
    case "date":
      for (const [id, label] of Object.entries(DATES)) add(`date:${id}`, label);
      for (const c of chats)
        groups
          .get(
            `date:${sidebarDate(state.view.sortBy === "created" ? (c.createdAt ?? c.updatedAt) : c.updatedAt, now)}`,
          )!
          .chats.push(c);
      break;
    case "provider":
      for (const [id, label] of Object.entries(PROVIDER_LABELS))
        add(`provider:${id}`, label);
      for (const c of chats)
        groups.get(`provider:${c.provider}`)!.chats.push(c);
      break;
    case "none":
      add("all", t("sidebar.sidebarView.allChats")).chats = chats;
      break;
  }
  return {
    pinned,
    hasActive,
    groups: [...groups.values()].filter(
      (g) => g.chats.length || state.view.emptyGroups,
    ),
  };
}

/* «Per dopo» (docs/sidebar.md «Per dopo»; crates/sidebar `later`): the third view, its phrases,
 * the switch's number, «Ricordamelo»'s times. The document's own rules (the ops, the refusals, the
 * note) are the reducer's (packages/contracts sidebar-state.ts). */

/** «Fra 1 ora» in the island: a come reminder put off by this much (ms). */
export const LATER_PUT_OFF = 60 * 60_000;
/** A reminder that has come by `now`: its chat stands in «Ora», amber, and the island says it. */
export const laterDue = (l: Later, now: number) => l.until !== undefined && l.until <= now;

/** A saved chat's entry the view keeps after it left «Per dopo» while the chat was in front (`LaterHeld`). */
export interface LaterKept extends Later {
  /** When it left «Per dopo» (ms). */
  taken: number;
}
/**
 * The chats «Per dopo» keeps while the person is on them (crates/sidebar `LaterHeld`): a saved
 * chat in front that is taken up (a message, «Apri», «Togli», brought to the front after its time)
 * keeps its row as it was, without amber, while it is in front; left, it goes once the opening of
 * chats has rested `HELD_REST`, as a chat read in Completate does (`Holding`, the same rule). An
 * archived chat is held by nothing: archived, it loses its row at once, and restored it does not
 * come back. The document says nothing of it: the view keeps the entry as it last saw it. Pure:
 * the caller says the instant and arms the one wake it answers.
 */
export class LaterHeld implements Holds {
  private holding = new Holding();
  /** The entries as the last step saw them, by chat. */
  private saved: ReadonlyMap<string, Later> = new Map();
  /** The held chats' entries no longer saved, and when they left. */
  private gone = new Map<string, LaterKept>();

  /**
   * One step, at `now` (ms), with the arrangement (its saves and its archive), the chats as they
   * are and the open chat ("" for none). Answers `wake`. The same step twice is the same.
   */
  step(state: SidebarState, conversations: readonly Conversation[], selected: string, now: number): number | null {
    const saved = new Map(laterSaves(state).map((l) => [l.id, l]));
    const archived = new Set(state.archived);
    const listed = new Set(conversations.flatMap((c) => (archived.has(c.id) ? [] : [c.id])));
    const wake = this.holding.step(new Set(saved.keys()), listed, selected, now);
    const gone = new Map<string, LaterKept>();
    for (const id of this.holding.ids()) {
      const kept = this.gone.get(id),
        was = this.saved.get(id);
      if (saved.has(id)) continue;
      if (kept) gone.set(id, kept);
      else if (was) gone.set(id, { ...was, taken: now });
    }
    this.gone = gone;
    this.saved = saved;
    return wake;
  }

  /** When the chats left go (`Holding.wake`). */
  wake(): number | null {
    return this.holding.wake();
  }

  holds(id: string) {
    return this.holding.holds(id);
  }

  /** The held chats' entries no longer saved, in id order: the rows the third view still shows. */
  kept(): LaterKept[] {
    return [...this.gone.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((id) => this.gone.get(id)!);
  }
}

export type LaterGroupId = "later:due" | "later:saved" | "later:coming";
/** The third view's groups, in their order (crates/sidebar `LATER_GROUPS`). */
export const LATER_GROUPS: ReadonlyArray<{ id: LaterGroupId; label: string }> = [
  { id: "later:due", get label() { return t("chat.shared.time"); } },
  { id: "later:saved", get label() { return t("chat.shared.later"); } },
  { id: "later:coming", get label() { return t("sidebar.sidebarView.upcoming"); } },
];
/** A row of the third view. */
export interface LaterRow {
  chat: Conversation;
  later: Later;
  /** When it left «Per dopo» while in front (`LaterHeld`); null while it is saved. */
  taken: number | null;
}
export interface LaterGroup {
  id: LaterGroupId;
  label: string;
  rows: LaterRow[];
}
/** The group an entry stands in at a moment: «Ora» once its reminder has come, «In arrivo» before, «Per dopo» without one. */
export const laterGroupOf = (l: Later, at: number): LaterGroupId =>
  l.until === undefined ? "later:saved" : l.until <= at ? "later:due" : "later:coming";
/**
 * The chats «Per dopo» lists (crates/sidebar `saveable`): every chat that can be saved
 * (contracts `canSaveLater`), whatever its project's hiding.
 */
function saveableChats(conversations: readonly Conversation[], state: SidebarState) {
  return conversations.filter((c) => canSaveLater(c, state));
}
/**
 * The third view (crates/sidebar `later_groups`): the saved chats «Per dopo» lists
 * (`saveableChats`) that pass the sidebar's filter, and the ones the view keeps (`LaterHeld.kept`),
 * each where it stood (a kept one where it stood when it was taken). «Ora» the most recently come
 * first; «Per dopo» the most recently saved first; «In arrivo» the soonest first; ties by id. Sort
 * and «Mostra» do not apply: only groups with rows, the list whole.
 */
export function laterGroups(
  conversations: readonly Conversation[],
  state: SidebarState,
  attention: ReadonlySet<string>,
  prs: PullRequestMap,
  now: number,
  held: Holds = nothingHeld,
  kept: readonly LaterKept[] = [],
): LaterGroup[] {
  const atWork = chatsAtWork(conversations);
  const shown = new Map(
    saveableChats(conversations, state)
      .filter((c) => passesFilter(c, state.view, attention, prs, held, atWork))
      .map((c) => [c.id, c]),
  );
  const rows = new Map<LaterGroupId, LaterRow[]>(LATER_GROUPS.map((g) => [g.id, []]));
  const saved = new Set(laterSaves(state).map((l) => l.id));
  for (const later of laterSaves(state)) {
    const chat = shown.get(later.id);
    if (chat) rows.get(laterGroupOf(later, now))!.push({ chat, later, taken: null });
  }
  for (const { taken, ...later } of kept) {
    const chat = shown.get(later.id);
    if (chat && !saved.has(later.id)) rows.get(laterGroupOf(later, taken))!.push({ chat, later, taken });
  }
  const id = (a: LaterRow, b: LaterRow) => a.chat.id.localeCompare(b.chat.id);
  rows.get("later:due")!.sort((a, b) => b.later.until! - a.later.until! || id(a, b));
  rows.get("later:saved")!.sort((a, b) => b.later.at - a.later.at || id(a, b));
  rows.get("later:coming")!.sort((a, b) => a.later.until! - b.later.until! || id(a, b));
  return LATER_GROUPS.flatMap(({ id, label }) => (rows.get(id)!.length ? [{ id, label, rows: rows.get(id)! }] : []));
}

/** The switch's button (crates/sidebar `LaterCount`): how many chats are saved, how many reminders have come, and when the next comes. */
export interface LaterCount {
  saved: number;
  due: number;
  /** The moment (ms) the next reminder comes, when `due` grows: the only one the switch must wake at. */
  next: number | null;
}
/** The saved chats «Per dopo» lists (`saveableChats`), the filter aside, with their entries: what the switch and the island count. */
function listedLater(conversations: readonly Conversation[], state: SidebarState) {
  const listed = new Map(saveableChats(conversations, state).map((c) => [c.id, c]));
  return laterSaves(state).flatMap((later) => {
    const chat = listed.get(later.id);
    return chat ? [{ chat, later }] : [];
  });
}
/** The first reminder still to come after `now`, among these. */
const nextComing = (rows: ReadonlyArray<{ later: Later }>, now: number) => {
  const coming = rows.flatMap(({ later }) => (later.until !== undefined && later.until > now ? [later.until] : []));
  return coming.length ? Math.min(...coming) : null;
};
/** The switch's number and amber dot (crates/sidebar `later_count`): the saved chats «Per dopo» lists, the filter aside. */
export function laterCount(conversations: readonly Conversation[], state: SidebarState, now: number): LaterCount {
  const rows = listedLater(conversations, state);
  return { saved: rows.length, due: rows.filter(({ later }) => laterDue(later, now)).length, next: nextComing(rows, now) };
}
/** The reminders come, for the island (crates/sidebar `LaterCome`). */
export interface LaterCome {
  /** The saved chats whose reminder has come, the most recently come first. */
  rows: Array<{ chat: Conversation; later: Later }>;
  /** The moment (ms) the next reminder comes: the only one the island must wake at. */
  next: number | null;
}
/**
 * What the island says (crates/sidebar `later_come`): the saved chats «Per dopo» lists whose
 * reminder has come by `now`, the filter aside, the most recently come first (ties by id), and the
 * next reminder to come. One reading with the switch's (`laterCount`).
 */
export function laterCome(conversations: readonly Conversation[], state: SidebarState, now: number): LaterCome {
  const listed = listedLater(conversations, state);
  const rows = listed
    .filter(({ later }) => laterDue(later, now))
    .sort((a, b) => b.later.until! - a.later.until! || a.chat.id.localeCompare(b.chat.id));
  return { rows, next: nextComing(listed, now) };
}

/** A local day and time, as the person's calendar has it (crates/sidebar `calendar::Local`). */
interface LocalParts {
  year: number;
  /** 1–12. */
  month: number;
  day: number;
  hours: number;
  minutes: number;
  /** 0 Sunday … 6 Saturday. */
  weekday: number;
}
const localParts = (at: number): LocalParts => {
  const d = new Date(at);
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hours: d.getHours(), minutes: d.getMinutes(), weekday: d.getDay() };
};
/** A calendar day's number, counted the same in every zone: days between two local dates are whole. */
const dayNumber = (p: Pick<LocalParts, "year" | "month" | "day">) => Date.UTC(p.year, p.month - 1, p.day) / 86_400_000;
/**
 * The moment a local day and time stand for (crates/sidebar `local_time`): the earlier of two when
 * the clock goes back; null when there is no such moment (a day the month lacks, an hour the clock
 * skips forward).
 */
function localTime(year: number, month: number, day: number, hours: number, minutes: number): number | null {
  const d = new Date(year, month - 1, day, hours, minutes);
  if (year < 100) d.setFullYear(year);
  const p = localParts(d.getTime());
  return p.year === year && p.month === month && p.day === day && p.hours === hours && p.minutes === minutes ? d.getTime() : null;
}
/** The local day `days` after a day, by the calendar, never by 24 hours (a summer-time Sunday has 23). */
function addDays(p: Pick<LocalParts, "year" | "month" | "day">, days: number) {
  const d = new Date(p.year, p.month - 1, p.day + days, 12);
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
}
/** The local midnight a day begins at (crates/sidebar `midnight_of`). */
const midnightOf = (p: Pick<LocalParts, "year" | "month" | "day">) => new Date(p.year, p.month - 1, p.day).getTime();
/** A time of day as the sidebar writes it: «9:00», «18:30». */
const clock = (hours: number, minutes: number) => `${hours}:${pad2(minutes)}`;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A row's time in the third view (crates/sidebar `LaterTime`). */
export interface LaterTime {
  text: string;
  /** A reminder come and not taken: drawn in amber. */
  amber: boolean;
  /** The moment (ms) the words or the row's group change: the only one the view must wake at for this row; null for a row taken, which no longer changes. */
  next: number | null;
}
/**
 * A row's time in the third view, English like Activity's (crates/sidebar `later_time`): saved
 * without a time, how long ago it was saved («saved just now», «saved 5d»); a reminder to come,
 * when («today 18:00», «tomorrow 9:00», «Mon 9:00», «12 Dec 9:00», «3 Jan 2028 9:00» a year or more
 * ahead), its words changing at the local midnight they become others and when it comes; a
 * reminder come, in amber, since when («now», then «12m ago»). A row taken while in front
 * (`taken`) says what it said then, without amber, and changes no more.
 */
export function laterTime(l: Later, now: number, taken: number | null = null): LaterTime {
  if (taken !== null) return { ...laterTime(l, taken), amber: false, next: null };
  if (l.until === undefined) {
    const s = secondsSince(l.at, now);
    if (s < MINUTE) return { text: "saved just now", amber: false, next: l.at + MINUTE * SECOND };
    const age = shortAge(s);
    return { text: `saved ${age.text}`, amber: false, next: l.at + age.next * SECOND };
  }
  if (l.until <= now) {
    const s = secondsSince(l.until, now);
    if (s < MINUTE) return { text: "now", amber: true, next: l.until + MINUTE * SECOND };
    const age = shortAge(s);
    return { text: `${age.text} ago`, amber: true, next: l.until + age.next * SECOND };
  }
  const from = localParts(now),
    to = localParts(l.until);
  const days = dayNumber(to) - dayNumber(from);
  const time = clock(to.hours, to.minutes);
  const yearAhead = dayNumber(to) >= dayNumber({ year: from.year + 1, month: from.month, day: from.day });
  // A clock set back across midnight can put a moment still to come on an earlier date: today's.
  const text =
    days <= 0
      ? `today ${time}`
      : days === 1
        ? `tomorrow ${time}`
        : days < 7
          ? `${WEEKDAYS[to.weekday]} ${time}`
          : `${to.day} ${MONTHS[to.month - 1]}${yearAhead ? ` ${to.year}` : ""} ${time}`;
  // The midnight the words become others: «today» on its day, «tomorrow» the day before, the
  // weekday six days before; the year leaves the day after the same date a year before (the 1st
  // of March for a 29th of February).
  let next = l.until;
  if (days === 1) next = midnightOf(to);
  else if (days > 1 && days < 7) next = midnightOf(addDays(to, -1));
  else if (days >= 7) {
    next = midnightOf(addDays(to, -6));
    if (yearAhead) {
      const back = addDays({ year: to.year - 1, month: to.month, day: to.day }, 0);
      next = Math.min(next, midnightOf(back.month === to.month && back.day === to.day ? addDays(back, 1) : back));
    }
  }
  return { text, amber: false, next };
}

/** «Ricordamelo ›»'s rows, T3 Code's presets (crates/sidebar `LATER_PRESETS`): a span from now, or a day and a time. */
export type LaterPresetSetting =
  | { kind: "after"; minutes: number }
  | { kind: "at"; day: "today" | "tomorrow" | number; hours: number; minutes: number };
/** The menu's presets, in their order; a weekday is 0 Sunday … 6 Saturday, its next one after today. */
export const LATER_PRESETS: readonly LaterPresetSetting[] = [
  { kind: "after", minutes: 60 },
  { kind: "after", minutes: 180 },
  { kind: "at", day: "today", hours: 18, minutes: 0 },
  { kind: "at", day: "tomorrow", hours: 9, minutes: 0 },
  { kind: "at", day: 1, hours: 9, minutes: 0 },
];
const DAY_IDS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const dayNames = () => [t("sidebar.sidebarView.sunday"), t("sidebar.sidebarView.monday"), t("sidebar.sidebarView.tuesday"), t("sidebar.sidebarView.wednesday"), t("sidebar.sidebarView.thursday"), t("sidebar.sidebarView.friday"), t("sidebar.sidebarView.saturday")];
const shortDays = () => [t("chat.shared.sun"), t("chat.shared.mon"), t("chat.shared.tue"), t("chat.shared.wed"), t("chat.shared.thu"), t("chat.shared.fri"), t("chat.shared.sat")];
/** One of «Ricordamelo ›»'s rows (crates/sidebar `LaterPreset`). */
export interface LaterPreset {
  /** The preset's own («after:60», «at:today:18:00», «at:monday:09:00»): what `laterPick` is given back. */
  id: string;
  /** Its words: «Fra 1 ora», «Stasera», «Domani», «Lunedì». */
  label: string;
  /** When, at the row's end: «19:42», «lun 0:42» on another day, «18:00». */
  when: string;
  until: number;
}
const presetId = (p: LaterPresetSetting) =>
  p.kind === "after" ? `after:${p.minutes}` : `at:${typeof p.day === "number" ? DAY_IDS[p.day] : p.day}:${pad2(p.hours)}:${pad2(p.minutes)}`;
/** «Fra 1 ora», «Fra 3 ore», «Fra 90 minuti». */
const spanWords = (minutes: number) =>
  minutes % 60 === 0 ? t("sidebar.sidebarView.in", { value: minutes / 60, detail: minutes === 60 ? t("chat.shared.hour") : t("chat.shared.hours") }) : t("sidebar.sidebarView.in", { value: minutes, detail: minutes === 1 ? t("sidebar.sidebarView.minute") : t("sidebar.sidebarView.minutes") });
/** One preset at `now`, or null when its time has passed (T3 Code's `resolveSnoozePreset`). */
function resolvePreset(p: LaterPresetSetting, now: number): LaterPreset | null {
  const today = localParts(now);
  if (p.kind === "after") {
    const until = now + p.minutes * 60_000;
    const at = localParts(until);
    const when = clock(at.hours, at.minutes);
    return { id: presetId(p), label: spanWords(p.minutes), when: dayNumber(at) === dayNumber(today) ? when : `${shortDays()[at.weekday]} ${when}`, until };
  }
  // The days ahead by the calendar: a weekday is its next one after today, a week on when it is today.
  const ahead = p.day === "today" ? 0 : p.day === "tomorrow" ? 1 : (p.day - today.weekday + 7) % 7 || 7;
  const day = addDays(today, ahead);
  const until = localTime(day.year, day.month, day.day, p.hours, p.minutes);
  // A time already past is not offered (a «today» one comes back tomorrow); nor one the clock skips.
  if (until === null || until <= now) return null;
  // The words follow the real gap: a Monday on a Sunday reads «Domani».
  const weekday = localParts(until).weekday;
  const label =
    ahead === 0
      ? p.hours < 12
        ? t("sidebar.sidebarView.thisMorning")
        : p.hours < 17
          ? t("sidebar.sidebarView.thisAfternoon")
          : t("sidebar.sidebarView.thisEvening")
      : ahead === 1
        ? t("sidebar.sidebarView.tomorrow")
        : ahead === 7
          ? weekday === 0 ? t("sidebar.sidebarView.next", { day: dayNames()[weekday]! }) : t("sidebar.sidebarView.nextLabel", { day: dayNames()[weekday]! })
          : dayNames()[weekday]!;
  return { id: presetId(p), label, when: clock(p.hours, p.minutes), until };
}
/**
 * «Ricordamelo ›»'s rows at `now` (crates/sidebar `later_presets`; T3 Code's `resolveSnoozePresets`):
 * soonest first, a time already past left out, one row per wake minute (the first preset in the
 * list keeps it). Days by the local calendar, never by 24 hours.
 */
export function laterPresets(now: number): LaterPreset[] {
  const minute = (p: LaterPreset) => Math.floor(p.until / 60_000);
  const rows = LATER_PRESETS.flatMap((p) => resolvePreset(p, now) ?? []).sort((a, b) => minute(a) - minute(b));
  return rows.filter((p, i) => i === 0 || minute(rows[i - 1]!) !== minute(p));
}
/**
 * The reminder a row picked stands for (crates/sidebar `later_pick`; T3 Code's `pickSnoozePreset`):
 * only a row the menu showed; a span counts from the moment it is picked; a day and a time stay as
 * the menu showed them, while still to come. Null: no such row, or its time has passed.
 */
export function laterPick(shown: readonly LaterPreset[], id: string, now: number): number | null {
  const row = shown.find((p) => p.id === id);
  if (!row) return null;
  const span = LATER_PRESETS.find((p) => p.kind === "after" && presetId(p) === id);
  if (span) return resolvePreset(span, now)!.until;
  return row.until > now ? row.until : null;
}

/** «Scegli…»'s answer (crates/sidebar `LaterCustom`): the reminder's moment, or which field is wrong and why, in the person's words. */
export type LaterCustom = { until: number } | { field: "day" | "time"; error: string };
const DAY_ITALIAN = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2}|\d{4}))?$/;
const DAY_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{1,2})[:.](\d{2})$/;
/**
 * «Scegli…»: a day and a time the person wrote, at `now` (crates/sidebar `later_custom`; T3 Code's
 * `resolveCustomSnooze`). The day as «gg/mm», «gg/mm/aa», «gg/mm/aaaa» (or with dots) or a date
 * field's «aaaa-mm-gg»; without a year, this year's, or next year's when that day has gone by. The
 * time as «hh:mm» or «h.mm». Refused: a day the month lacks, an hour the clock skips that day, a
 * moment already past.
 */
export function laterCustom(day: string, time: string, now: number): LaterCustom {
  const iso = DAY_ISO.exec(day.trim()),
    italian = iso ? null : DAY_ITALIAN.exec(day.trim());
  if (!iso && !italian) return { field: "day", error: t("sidebar.sidebarView.enterTheDayAsDdMm") };
  const clockOf = TIME.exec(time.trim());
  const today = localParts(now);
  const [d, m] = iso ? [Number(iso[3]), Number(iso[2])] : [Number(italian![1]), Number(italian![2])];
  const written = iso ? Number(iso[1]) : italian![3] ? Number(italian![3]) + (italian![3].length === 2 ? 2000 : 0) : null;
  const year = written ?? (m < today.month || (m === today.month && d < today.day) ? today.year + 1 : today.year);
  if (localTime(year, m, d, 12, 0) === null && localTime(year, m, d, 0, 0) === null) return { field: "day", error: t("sidebar.sidebarView.thisDateDoesntExist") };
  if (dayNumber({ year, month: m, day: d }) < dayNumber(today)) return { field: "day", error: t("sidebar.sidebarView.thisDateHasPassed") };
  if (!clockOf || Number(clockOf[1]) > 23 || Number(clockOf[2]) > 59) return { field: "time", error: t("sidebar.sidebarView.enterTheTimeAsHhMm") };
  const until = localTime(year, m, d, Number(clockOf[1]), Number(clockOf[2]));
  if (until === null) return { field: "time", error: t("sidebar.sidebarView.thisTimeDoesntExistOnThatDay") };
  if (until <= now) return { field: "time", error: t("sidebar.sidebarView.thisTimeHasPassed") };
  return { until };
}

/** The views the quick switch and the two-finger swipe stop at, left to right (crates/sidebar `SidebarStop`). */
export type SidebarStop = "projects" | "activity" | "later";
export const SIDEBAR_STOPS: readonly SidebarStop[] = ["projects", "activity", "later"];
/** Which stop the view shows; null for the menu's other groupings (Data, Provider, Nessuno). */
export function sidebarStop(view: SidebarView): SidebarStop | null {
  if (view.later) return "later";
  return view.groupBy === "project" ? "projects" : view.groupBy === "status" ? "activity" : null;
}
/**
 * One step of the switch or of a swipe (crates/sidebar `sidebar_step`): `direction` 1 toward
 * «Per dopo» (the fingers to the right), -1 toward Projects; one stop a step, no wrap at the ends
 * (null: nothing to change). From one of the menu's other groupings, as before the third view:
 * Activity to the right, Projects to the left.
 */
export function sidebarStep(view: SidebarView, direction: 1 | -1): SidebarStop | null {
  const at = sidebarStop(view);
  if (at === null) return direction > 0 ? "activity" : "projects";
  return SIDEBAR_STOPS[SIDEBAR_STOPS.indexOf(at) + direction] ?? null;
}
/** The `view.set` that shows a stop: a grouping turns «Per dopo» off, the flag keeps the grouping under it. */
export function stopView(stop: SidebarStop): Partial<SidebarView> {
  return stop === "later" ? { later: true } : { groupBy: stop === "projects" ? "project" : "status" };
}
