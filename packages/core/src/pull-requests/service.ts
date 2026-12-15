import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parsePullRequestUrl,
  type ChatPullRequest,
  type PullRequest,
  type PullRequestMap,
  type PullRequestSource,
  type PullRequestsPush,
} from "@cadrega/contracts";
import { GitHubError } from "./github";

/**
 * Each chat's pull requests (docs/pull-requests.md), from two
 * sources, as in T3 Code:
 * - the branches its turns worked on: every turn's workspace diff names its
 *   worktree and branch, and the branch at the end of a turn is noted too. Each
 *   branch is looked up once for every chat on it (T3 Code's reactor groups
 *   threads per branch);
 * - the links the agent makes with the cadrega_pull_requests tools (Codex's
 *   attach_artifact) or the person makes, read by their address.
 *
 * The answers are kept on disk, so a restart shows the last known state at
 * once. Reads happen at start, after a turn, when someone looks (the summary
 * panel) and when a link is made; a slow sweep re-reads open pull requests
 * every few minutes to catch a merge, within a budget per minute, and stops for
 * a while when GitHub says it is rate limited or gh cannot be used. A merged
 * pull request is final, as in T3 Code's sync reactor and Codex's summary query.
 */

export interface SeenBranch {
  conversationId: string;
  worktree: string;
  branch: string;
  at: number;
}
type Lookup = (cwd: string, branch: string) => Promise<PullRequest | null>;
/** A pull request by its address. */
type View = (url: string, cwd: string) => Promise<PullRequest>;
/** Extra fields for an open pull request (checks, mergeability), a second read. */
type Details = (pr: PullRequest, cwd: string) => Promise<Partial<PullRequest>>;
type Context = (pr: PullRequest, cwd: string) => Promise<string>;

type Target = { kind: "branch"; worktree: string; branch: string } | { kind: "url"; url: string; cwd: string };
interface Entry {
  target: Target;
  pr: PullRequest | null;
  checkedAt: number;
  /** When its checks were last read (an open pull request's second read). */
  detailsAt?: number;
  failures: number;
  error?: string;
}
/** Why a read happens: a turn ended or a link was made (checks are read too),
 * someone looks (checks when running or older than a few minutes), or the sweep
 * (checks only while running). */
type Reason = "turn" | "look" | "sweep";
interface Link {
  source: Exclude<PullRequestSource, "branch">;
  at: number;
}
interface Saved {
  version: 1;
  seen: Record<string, { worktree: string; branch: string; at: number }[]>;
  answers: Record<string, { worktree?: string; branch?: string; url?: string; cwd?: string; pr: PullRequest | null; checkedAt: number }>;
  dismissed: Record<string, string[]>;
  links?: Record<string, { url: string; source: Link["source"]; at: number }[]>;
}
/** What the link tool answers. */
export interface LinkResult {
  url: string;
  /** Read from GitHub; null while it could not be read yet. */
  pullRequest: PullRequest | null;
  pending: boolean;
  note?: string;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Branches kept per chat, the ones seen last. */
const BRANCHES_PER_CHAT = 8;
/** Links kept per chat, and removals remembered per chat. */
const LINKS_PER_CHAT = 50;
const DISMISSED_PER_CHAT = 200;
/** Branches and links read from GitHub, in all; the ones no chat used for longest go first. */
const MAX_ENTRIES = 2000;
/** Someone is looking (the summary panel, every minute): an open pull request older than
 * this is read again, as Codex refetches an open one's summary; anything else after 5 minutes. */
const LOOK_STALE = MINUTE;
const LOOK_STALE_QUIET = 5 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const QUIET_STALE = 15 * MINUTE;
/**
 * Without anyone looking, how old an answer may get, by what it said and by
 * how long ago a chat last worked on the branch or linked it (T3 Code reads
 * an unsettled thread's open pull request every sweep, a settled one every 15
 * minutes). A merged one is final; a branch without one that nobody touched
 * for a month is read only when someone looks or a turn ends on it.
 */
function staleAfter(state: PullRequest["state"] | "none", idle: number): number {
  if (state === "merged") return Infinity;
  if (state === "open") return idle < DAY ? 5 * MINUTE : idle < 7 * DAY ? 30 * MINUTE : 6 * HOUR;
  if (state === "closed") return idle < 7 * DAY ? 30 * MINUTE : DAY;
  // One the agent opens arrives at the end of its turn and through its tool: this only catches one opened elsewhere.
  return idle < DAY ? 30 * MINUTE : idle < 7 * DAY ? 2 * HOUR : idle < 30 * DAY ? 12 * HOUR : Infinity;
}
/** Checks and mergeability are read again for the pull requests someone is working with. */
const ACTIVE = DAY;
/** At most one line in the log per this long about reads that failed. */
const LOG_EVERY = 10 * MINUTE;
/** Never two reads of one branch closer than this, even when asked. */
const FLOOR = 10 * SECOND;
/** After failures: 20 s doubling, up to 15 minutes (T3 Code's prLookupFailureTtl). */
const backoff = (failures: number) => Math.min(QUIET_STALE, 20 * SECOND * 2 ** Math.max(0, failures - 1));
const SWEEP = MINUTE;
/** Background reads started by one sweep: at most 240 an hour, a small share of GitHub's 5000. */
const SWEEP_BUDGET = 4;
/** gh missing, signed out or rate limited: the sweep waits this long. */
const PAUSE = 15 * MINUTE;
/**
 * GitHub cannot be reached at all: gh's words for a name that does not resolve ("error
 * connecting to api.github.com"), and Go's and Git's for a connection that fails. It is the
 * same for every branch, as a rate limit is, so the sweep waits: a minute at first, twice as
 * long after each probe that fails again, up to the other pauses' quarter of an hour.
 */
const UNREACHABLE =
  /error connecting to|could not resolve host|no such host|dial tcp|i\/o timeout|TLS handshake timeout|connection (?:refused|reset)|network is (?:unreachable|down)|no route to host/i;
const unreachablePause = (failures: number) => Math.min(PAUSE, MINUTE * 2 ** Math.max(0, failures - 1));
/** A link waits this long for its first read before answering the agent. */
const LINK_WAIT = 20 * SECOND;

const branchKey = (worktree: string, branch: string) => `${worktree}\0${branch}`;
/** One pull request whatever the case of its owner and name (Codex's identityKey). */
export const identity = (url: string) => {
  const ref = parsePullRequestUrl(url);
  return ref ? ref.url.toLowerCase() : null;
};
const urlKey = (id: string) => `url\0${id}`;
/** What is known of a linked pull request before its first read. */
function placeholder(url: string, now: number): PullRequest {
  const ref = parsePullRequestUrl(url)!;
  return {
    url: ref.url,
    host: ref.host,
    repository: ref.repository,
    number: ref.number,
    title: "",
    state: "open",
    isDraft: false,
    headBranch: "",
    baseBranch: "",
    additions: 0,
    deletions: 0,
    changedFiles: 0,
    author: null,
    createdAt: null,
    updatedAt: null,
    mergedAt: null,
    closedAt: null,
    syncedAt: now,
  };
}

export class PullRequestService {
  readonly listeners = new Set<(push: PullRequestsPush) => void>();
  /** Per chat: its branches' keys, with when each was last worked on. */
  private seen = new Map<string, Map<string, number>>();
  /** Per chat: its links, by identity. */
  private links = new Map<string, Map<string, Link>>();
  private entries = new Map<string, Entry>();
  private dismissed = new Map<string, Set<string>>();
  private queue: string[] = [];
  private running = new Map<string, Promise<void>>();
  private timers = new Set<NodeJS.Timeout>();
  private pushTimer?: NodeJS.Timeout;
  private saveTimer?: NodeJS.Timeout;
  private writing: Promise<void> = Promise.resolve();
  /** The last list each window was sent, per chat. */
  private pushed = new Map<string, string>();
  private pausedUntil = 0;
  /** Reads in a row that could not reach GitHub. While there are any, one read goes at a
   * time, each a probe: the first that succeeds puts the sweep back as it was. */
  private unreachable = 0;
  /** Why each queued key was asked for; the strongest reason wins. */
  private reasons = new Map<string, Reason>();
  private loggedAt = -Infinity;
  private unlogged = 0;
  private closed = false;
  private readonly file: string;

  constructor(
    private options: {
      dataDir: string;
      lookup: Lookup;
      view?: View;
      details?: Details;
      context?: Context;
      /** The branches the chats' turns worked on, as the journal knows them. */
      history?: () => Promise<SeenBranch[]>;
      /** The worktree and branch of a folder now; null outside Git or detached. */
      current?: (cwd: string) => Promise<{ worktree: string; branch: string } | null>;
      exists?: (path: string) => Promise<boolean>;
      now?: () => number;
      /** Milliseconds before the first reads, off the start-up path. */
      startDelay?: number;
      /** Branches read at once. */
      concurrency?: number;
    },
  ) {
    this.file = join(options.dataDir, "pull-requests.json");
  }
  private now() {
    return this.options.now?.() ?? Date.now();
  }
  /** The app is off (docs/apps.md): no reads in the background; what is known stays. */
  active: () => boolean = () => true;
  private later(ms: number, fn: () => void) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.closed) fn();
    }, ms);
    timer.unref?.();
    this.timers.add(timer);
  }

  async start() {
    let text: string | undefined;
    try {
      text = await readFile(this.file, "utf8");
    } catch {
      /* first start */
    }
    if (text !== undefined) {
      try {
        this.load(JSON.parse(text) as Saved);
      } catch (error) {
        // A damaged file is kept aside, not overwritten: everything is read again.
        console.error("Pull requests: the saved state could not be read, kept aside:", error);
        await rename(this.file, `${this.file}.damaged-${this.now()}`).catch(() => {});
        this.seen.clear();
        this.links.clear();
        this.entries.clear();
        this.dismissed.clear();
      }
    }
    try {
      for (const s of (await this.options.history?.()) ?? []) this.note(s.conversationId, s.worktree, s.branch, s.at);
    } catch (error) {
      console.error("Pull requests: the journal's branches could not be read:", error);
    }
    for (const [id, list] of Object.entries(this.snapshot())) this.pushed.set(id, JSON.stringify(list));
    this.later(this.options.startDelay ?? 10 * SECOND, () => this.tick());
  }
  private load(saved: Saved) {
    if (saved.version !== 1) return;
    for (const [id, list] of Object.entries(saved.seen ?? {}))
      for (const s of list) this.note(id, s.worktree, s.branch, s.at);
    for (const [id, list] of Object.entries(saved.links ?? {}))
      for (const l of list) {
        const key = identity(l.url);
        if (key) this.addLink(id, key, l.url, l.source, l.at, "");
      }
    for (const [key, a] of Object.entries(saved.answers ?? {})) {
      const entry = this.entries.get(key);
      if (entry) Object.assign(entry, { pr: a.pr, checkedAt: a.checkedAt });
      else if (a.url && identity(a.url))
        this.entries.set(key, { target: { kind: "url", url: a.url, cwd: a.cwd ?? "" }, pr: a.pr, checkedAt: a.checkedAt, failures: 0 });
    }
    for (const [key, entry] of this.entries)
      if (entry.target.kind === "url" && !entry.target.cwd) {
        const cwd = (saved.answers?.[key]?.cwd as string | undefined) ?? "";
        entry.target = { ...entry.target, cwd };
      }
    for (const [id, urls] of Object.entries(saved.dismissed ?? {}))
      this.dismissed.set(id, new Set(urls.flatMap((u) => identity(u) ?? [])));
  }

  /** Every chat that has pull requests, each with its list, the one updated last first. */
  snapshot(): PullRequestMap {
    const out: PullRequestMap = {};
    for (const id of new Set([...this.seen.keys(), ...this.links.keys()])) {
      const list = this.listOf(id);
      if (list.length) out[id] = list;
    }
    return out;
  }
  /** One chat's pull requests: its links first, then its branches', one row per pull request. */
  listOf(conversationId: string): ChatPullRequest[] {
    const dismissed = this.dismissed.get(conversationId);
    const rows = new Map<string, ChatPullRequest>();
    for (const [id, link] of this.links.get(conversationId) ?? []) {
      if (dismissed?.has(id)) continue;
      const entry = this.entries.get(urlKey(id));
      if (!entry || entry.target.kind !== "url") continue;
      rows.set(id, {
        source: link.source,
        ...(entry.pr ? {} : { pending: true as const }),
        pullRequest: entry.pr ?? placeholder(entry.target.url, link.at),
      });
    }
    for (const key of this.seen.get(conversationId)?.keys() ?? []) {
      const entry = this.entries.get(key);
      const pr = entry?.pr;
      if (!entry || !pr || entry.target.kind !== "branch") continue;
      const id = identity(pr.url);
      if (!id || dismissed?.has(id)) continue;
      const linked = rows.get(id);
      // A link and a branch that found the same one: the link's source, the fresher read.
      if (linked) {
        const fresher = linked.pending || pr.syncedAt > linked.pullRequest.syncedAt;
        rows.set(id, { source: linked.source, branch: entry.target.branch, pullRequest: fresher ? pr : linked.pullRequest });
        continue;
      }
      rows.set(id, { source: "branch", branch: entry.target.branch, pullRequest: pr });
    }
    const updated = (c: ChatPullRequest) => c.pullRequest.updatedAt ?? c.pullRequest.syncedAt;
    return [...rows.values()].sort((a, b) => updated(b) - updated(a));
  }

  /** A turn worked on this branch (its workspace diff said so). */
  observe(conversationId: string, worktree: string, branch: string | null) {
    if (!branch || !worktree) return;
    const key = branchKey(worktree, branch),
      known = this.seen.get(conversationId)?.has(key),
      fresh = !this.entries.has(key);
    this.note(conversationId, worktree, branch, this.now());
    this.save();
    // A diff arrives on every change of the turn: only a branch new to the chat changes its list.
    if (fresh) this.request(key, "turn");
    else if (!known) this.changed();
  }

  /**
   * A turn ended: the branch the folder is on now joins the chat's, and the
   * chat's latest branches and the links it made in the last hour are read
   * again. A turn can open a pull request, or start a new one on a merged
   * branch; a lookup in back-off keeps waiting.
   */
  async turnEnded(conversationId: string, cwd: string) {
    try {
      const now = await this.options.current?.(cwd);
      if (now) this.note(conversationId, now.worktree, now.branch, this.now());
    } catch {
      /* not a repository any more: the branches already seen still count */
    }
    this.save();
    this.changed();
    const branches = [...(this.seen.get(conversationId)?.entries() ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 2);
    const recentLinks = [...(this.links.get(conversationId) ?? [])]
      .filter(([, l]) => this.now() - l.at < 60 * MINUTE)
      .map(([id]) => urlKey(id));
    for (const key of [...branches.map(([k]) => k), ...recentLinks]) {
      const entry = this.entries.get(key);
      if (entry?.failures && this.now() - entry.checkedAt < backoff(entry.failures)) continue;
      if (entry && this.now() - entry.checkedAt < FLOOR) continue;
      this.request(key, "turn");
    }
  }

  /**
   * Someone looks at a chat's pull requests (or everyone's): what is older
   * than a minute is read again; `force` reads every one of the chat's now.
   * The answers arrive as a push.
   */
  refresh(conversationId?: string, force = false) {
    const now = this.now();
    const keys = conversationId
      ? [...(this.seen.get(conversationId)?.keys() ?? []), ...[...(this.links.get(conversationId)?.keys() ?? [])].map(urlKey)]
      : [...this.entries.keys()];
    for (const key of keys) {
      const entry = this.entries.get(key);
      if (!entry) continue;
      const age = now - entry.checkedAt;
      if (age < FLOOR) continue;
      if (entry.failures && age < backoff(entry.failures)) continue;
      const stale = entry.pr?.state === "open" ? LOOK_STALE : LOOK_STALE_QUIET;
      if (force || (entry.pr?.state !== "merged" && age >= stale)) this.request(key, force ? "turn" : "look");
    }
  }

  /**
   * Links a pull request to a chat (the agent's link_pull_request, the
   * person's link). A removal of the same one is forgotten: the latest choice
   * wins. Waits for its first read, briefly: a pull request GitHub does not
   * know is refused, one that cannot be read now stays linked and pending.
   */
  async link(conversationId: string, url: string, source: Link["source"], cwd: string): Promise<LinkResult> {
    const id = identity(url);
    if (!id) throw new Error(`Not a GitHub pull request's address: ${url}`);
    const canonical = parsePullRequestUrl(url)!.url;
    const key = urlKey(id);
    const had = this.links.get(conversationId)?.has(id);
    this.dismissed.get(conversationId)?.delete(id);
    this.addLink(conversationId, id, canonical, source, this.now(), cwd);
    const entry = this.entries.get(key)!;
    if (entry.target.kind === "url" && cwd && entry.target.cwd !== cwd) entry.target = { ...entry.target, cwd };
    this.save();
    this.changed();
    if (!this.options.view) return { url: canonical, pullRequest: entry.pr, pending: !entry.pr };
    // GitHub is paused (rate limited, gh missing or signed out): linked now, read when it is back.
    if (this.paused())
      return { url: entry.pr?.url ?? canonical, pullRequest: entry.pr, pending: !entry.pr, note: "Linked; GitHub cannot be read right now, it will be read later." };
    if (!entry.pr || this.now() - entry.checkedAt >= FLOOR || entry.failures) this.request(key, "turn");
    const work = this.running.get(key) ?? (this.queue.includes(key) ? this.waitFor(key) : undefined);
    if (work) await Promise.race([work, new Promise((done) => setTimeout(done, LINK_WAIT).unref?.())]);
    if (entry.error && entry.failures && /^not-found:/.test(entry.error)) {
      // GitHub says it does not exist: the link goes, unless it was there before.
      if (!had) this.links.get(conversationId)?.delete(id);
      this.save();
      this.changed();
      throw new Error(`GitHub does not know ${canonical}: ${entry.error.slice("not-found:".length)}`);
    }
    return {
      url: entry.pr?.url ?? canonical,
      pullRequest: entry.pr,
      pending: !entry.pr,
      ...(entry.pr ? {} : { note: entry.error ? `Linked; GitHub could not be read yet (${entry.error}).` : "Linked; its details are being read." }),
    };
  }
  private waitFor(key: string) {
    return new Promise<void>((done) => {
      const check = () => {
        if (this.closed || (!this.running.has(key) && !this.queue.includes(key))) return done();
        const work = this.running.get(key);
        if (work) void work.then(() => done());
        else setTimeout(check, 50).unref?.();
      };
      check();
    });
  }

  /**
   * "Rimuovi la PR dall'attività", or the agent's unlink_pull_request: the
   * chat stops showing it, even when its branch finds it again, until it is
   * linked again.
   */
  dismiss(conversationId: string, url: string) {
    const id = identity(url);
    if (!id) throw new Error("Not a pull request's address");
    this.links.get(conversationId)?.delete(id);
    let set = this.dismissed.get(conversationId);
    if (!set) this.dismissed.set(conversationId, (set = new Set()));
    set.delete(id);
    set.add(id);
    if (set.size > DISMISSED_PER_CHAT) set.delete(set.values().next().value!);
    this.save();
    this.changed();
  }

  /** The chats that still exist: everything of the others goes, and what no chat uses. */
  retain(conversationIds: Iterable<string>) {
    const alive = new Set(conversationIds);
    for (const map of [this.seen, this.links, this.dismissed] as Map<string, unknown>[])
      for (const id of [...map.keys()]) if (!alive.has(id)) map.delete(id);
    const used = new Set<string>();
    for (const keys of this.seen.values()) for (const key of keys.keys()) used.add(key);
    for (const links of this.links.values()) for (const id of links.keys()) used.add(urlKey(id));
    for (const key of [...this.entries.keys()]) if (!used.has(key)) this.entries.delete(key);
    this.save();
    this.changed();
  }

  /** The pull request as text for the chat ("Aggiungi alla chat"), read fresh. */
  async context(conversationId: string, url: string): Promise<{ name: string; text: string }> {
    const id = identity(url);
    const row = id ? this.listOf(conversationId).find((c) => identity(c.pullRequest.url) === id) : undefined;
    if (!row || row.pending) throw new Error("This chat has no such pull request");
    const cwd = await this.folderFor(conversationId, row);
    const text = cwd && this.options.context ? await this.options.context(row.pullRequest, cwd).catch(() => describe(row.pullRequest)) : describe(row.pullRequest);
    return { name: `PR #${row.pullRequest.number}.md`, text };
  }
  private async folderFor(conversationId: string, row: ChatPullRequest) {
    const id = identity(row.pullRequest.url)!;
    const candidates = [
      ...[...(this.seen.get(conversationId)?.keys() ?? [])].map((k) => this.entries.get(k)?.target),
      this.entries.get(urlKey(id))?.target,
    ];
    for (const t of candidates) {
      const path = t?.kind === "branch" ? t.worktree : t?.cwd;
      if (path && (await this.usable(path))) return path;
    }
    return null;
  }

  private note(conversationId: string, worktree: string, branch: string, at: number) {
    const key = branchKey(worktree, branch);
    let keys = this.seen.get(conversationId);
    if (!keys) this.seen.set(conversationId, (keys = new Map()));
    keys.set(key, Math.max(keys.get(key) ?? 0, at));
    if (keys.size > BRANCHES_PER_CHAT) keys.delete([...keys.entries()].sort((a, b) => a[1] - b[1])[0]![0]);
    if (!this.entries.has(key)) {
      this.entries.set(key, { target: { kind: "branch", worktree, branch }, pr: null, checkedAt: 0, failures: 0 });
      this.trim();
    }
  }
  private addLink(conversationId: string, id: string, url: string, source: Link["source"], at: number, cwd: string) {
    let links = this.links.get(conversationId);
    if (!links) this.links.set(conversationId, (links = new Map()));
    links.delete(id);
    links.set(id, { source, at });
    if (links.size > LINKS_PER_CHAT) links.delete(links.keys().next().value!);
    if (!this.entries.has(urlKey(id))) {
      this.entries.set(urlKey(id), { target: { kind: "url", url, cwd }, pr: null, checkedAt: 0, failures: 0 });
      this.trim();
    }
  }
  /** When a chat last used a key: worked on its branch, or linked it. */
  private usedAt(key: string) {
    let at = 0;
    if (key.startsWith("url\0")) for (const links of this.links.values()) at = Math.max(at, links.get(key.slice(4))?.at ?? 0);
    else for (const keys of this.seen.values()) at = Math.max(at, keys.get(key) ?? 0);
    return at;
  }
  private lastUsed() {
    const last = new Map<string, number>();
    for (const keys of this.seen.values()) for (const [key, at] of keys) last.set(key, Math.max(last.get(key) ?? 0, at));
    for (const links of this.links.values())
      for (const [id, l] of links) last.set(urlKey(id), Math.max(last.get(urlKey(id)) ?? 0, l.at));
    return last;
  }
  /** Past the cap, what no chat used for longest is forgotten. */
  private trim() {
    if (this.entries.size <= MAX_ENTRIES) return;
    const last = this.lastUsed();
    const order = [...this.entries.keys()].sort((a, b) => (last.get(a) ?? 0) - (last.get(b) ?? 0));
    for (const key of order.slice(0, this.entries.size - MAX_ENTRIES)) {
      this.entries.delete(key);
      for (const keys of this.seen.values()) keys.delete(key);
      if (key.startsWith("url\0")) for (const links of this.links.values()) links.delete(key.slice(4));
    }
  }

  private tick() {
    if (!this.active()) {
      this.later(SWEEP, () => this.tick());
      return;
    }
    this.sweepNow();
    this.later(SWEEP, () => this.tick());
  }
  /**
   * The slow sweep: what is due, by its state, as T3 Code's isDue, stalest
   * first and at most a few per minute; nothing while GitHub is paused.
   */
  sweepNow() {
    const now = this.now();
    if (this.paused()) return;
    const last = this.lastUsed();
    const due: [string, number][] = [];
    for (const [key, entry] of this.entries) {
      if (this.running.has(key) || this.queue.includes(key)) continue;
      const age = now - entry.checkedAt;
      // A link not read yet is shown pending: it is asked again as an open one is.
      const state = entry.pr?.state ?? (entry.target.kind === "url" ? "open" : "none");
      const stale = staleAfter(state, now - (last.get(key) ?? 0));
      // A read that failed waits out its back-off, and never less than one that had succeeded
      // would: on the back-off alone, a branch nobody touched for a month was asked again
      // every quarter of an hour for as long as its reads failed.
      const isDue = entry.failures ? age >= Math.max(backoff(entry.failures), stale) : !entry.checkedAt || age >= stale;
      if (isDue) due.push([key, entry.checkedAt]);
    }
    const budget = this.unreachable ? 1 : SWEEP_BUDGET;
    for (const [key] of due.sort((a, b) => a[1] - b[1]).slice(0, budget)) this.request(key, "sweep");
  }

  /** While GitHub is paused nothing asks it anything: the sweep picks up what waited. */
  private paused() {
    return this.now() < this.pausedUntil;
  }
  private request(key: string, reason: Reason) {
    if (this.paused() || !this.entries.has(key)) return;
    const rank = { sweep: 0, look: 1, turn: 2 } as const,
      had = this.reasons.get(key);
    if (!had || rank[reason] > rank[had]) this.reasons.set(key, reason);
    if (this.running.has(key) || this.queue.includes(key)) return;
    this.queue.push(key);
    this.pump();
  }
  private pump() {
    const limit = this.unreachable ? 1 : (this.options.concurrency ?? 2);
    while (!this.closed && this.running.size < limit && this.queue.length) {
      const key = this.queue.shift()!;
      const work = this.read(key)
        .catch((error) => console.error("Pull requests: a read failed unexpectedly:", error))
        .finally(() => {
          this.running.delete(key);
          this.pump();
        });
      this.running.set(key, work);
    }
  }
  private async usable(path: string) {
    if (!path) return false;
    try {
      return this.options.exists ? await this.options.exists(path) : (await access(path), true);
    } catch {
      return false;
    }
  }
  private async read(key: string) {
    const entry = this.entries.get(key);
    // Queued before a pause began: it waits for the sweep after it.
    if (!entry || this.paused()) return;
    const t = entry.target;
    const folder = t.kind === "branch" ? t.worktree : t.cwd;
    // A branch's worktree removed since: its last answer stays, nothing to ask Git.
    if (t.kind === "branch" && !(await this.usable(folder))) {
      entry.checkedAt = this.now();
      return;
    }
    try {
      let pr =
        t.kind === "branch"
          ? await this.options.lookup(t.worktree, t.branch)
          : this.options.view
            ? await this.options.view(t.url, (await this.usable(folder)) ? folder : this.options.dataDir)
            : entry.pr;
      // Checks are read after a turn (a push), while they run, and when someone
      // looks at ones older than a few minutes (Codex polls faster only while they
      // run): settled checks change with a push, which a turn makes.
      const reason = this.reasons.get(key) ?? "sweep";
      this.reasons.delete(key);
      const same = entry.pr?.url === pr?.url;
      const settled = same && (entry.pr?.checks === "passing" || entry.pr?.checks === "failing" || entry.pr?.checks === null);
      const wanted =
        reason === "turn" ||
        (reason === "look" && (!settled || this.now() - (entry.detailsAt ?? 0) >= LOOK_STALE_QUIET)) ||
        (reason === "sweep" && !settled && this.now() - this.usedAt(key) < ACTIVE);
      if (pr?.state === "open" && this.options.details && wanted) {
        const extra = await this.options.details(pr, (await this.usable(folder)) ? folder : this.options.dataDir).catch(() => ({}));
        pr = { ...pr, ...extra };
        entry.detailsAt = this.now();
      } else if (pr?.state === "open" && entry.pr?.url === pr.url) {
        // Not read this time: the last known checks stay, not a plain glyph.
        const { checks, mergeable, mergeState } = entry.pr;
        pr = { ...pr, ...(checks !== undefined ? { checks } : {}), ...(mergeable ? { mergeable } : {}), ...(mergeState ? { mergeState } : {}) };
      }
      entry.pr = pr;
      entry.failures = 0;
      entry.error = undefined;
      this.unreachable = 0;
    } catch (error) {
      // A failed read keeps the last known pull request (T3 Code's lookupStatusPr).
      entry.failures++;
      const kind = error instanceof GitHubError ? error.kind : "failed";
      entry.error = `${kind}: ${error instanceof Error ? error.message : String(error)}`;
      // gh missing, signed out or rate limited is the same for every branch: the sweep waits.
      if (kind === "unavailable" || kind === "auth" || kind === "rate-limit") this.pausedUntil = this.now() + PAUSE;
      // So is a GitHub that cannot be reached: without a pause every branch that was due
      // failed in its turn, a few each minute, for as long as the network was away.
      const offline = kind === "failed" && UNREACHABLE.test(entry.error);
      if (offline) this.pausedUntil = Math.max(this.pausedUntil, this.now() + unreachablePause(++this.unreachable));
      // A line now and then: a flaky network must not fill the log. An outage says so at
      // its first read; its probes are counted in the next line.
      if (kind === "failed") {
        if (this.now() - this.loggedAt >= LOG_EVERY && !(offline && this.unreachable > 1)) {
          console.error(
            `Pull requests: ${t.kind === "branch" ? t.branch : t.url} could not be read:`,
            entry.error,
            ...(this.unlogged ? [`(and ${this.unlogged} other failed reads since the last line)`] : []),
          );
          this.loggedAt = this.now();
          this.unlogged = 0;
        } else this.unlogged++;
      }
    }
    entry.checkedAt = this.now();
    this.save();
    this.changed();
  }

  /** Sends the chats whose lists changed, to every window. */
  private changed() {
    if (this.pushTimer || this.closed) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = undefined;
      const now = this.snapshot(),
        conversations: PullRequestMap = {};
      for (const [id, list] of Object.entries(now)) {
        const text = JSON.stringify(list);
        if (this.pushed.get(id) === text) continue;
        this.pushed.set(id, text);
        conversations[id] = list;
      }
      for (const id of [...this.pushed.keys()])
        if (!now[id]) {
          this.pushed.delete(id);
          conversations[id] = [];
        }
      if (!Object.keys(conversations).length) return;
      for (const listener of this.listeners) listener({ type: "pullRequests", conversations });
    }, 50);
    this.pushTimer.unref?.();
  }
  private save() {
    if (this.saveTimer || this.closed) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.write();
    }, 1000);
    this.saveTimer.unref?.();
  }
  /** One write at a time, each replacing the file whole. */
  private write() {
    this.writing = this.writing.then(() => this.writeNow());
    return this.writing;
  }
  private async writeNow() {
    const saved: Saved = {
      version: 1,
      seen: Object.fromEntries(
        [...this.seen].map(([id, keys]) => [
          id,
          [...keys].flatMap(([key, at]) => {
            const t = this.entries.get(key)?.target;
            return t?.kind === "branch" ? [{ worktree: t.worktree, branch: t.branch, at }] : [];
          }),
        ]),
      ),
      links: Object.fromEntries(
        [...this.links].map(([id, links]) => [
          id,
          [...links].flatMap(([key, l]) => {
            const t = this.entries.get(urlKey(key))?.target;
            return t?.kind === "url" ? [{ url: t.url, source: l.source, at: l.at }] : [];
          }),
        ]),
      ),
      answers: Object.fromEntries(
        [...this.entries]
          .filter(([, e]) => e.checkedAt || e.target.kind === "url")
          .map(([key, e]) => [key, { ...e.target, kind: undefined, pr: e.pr, checkedAt: e.checkedAt }]),
      ),
      dismissed: Object.fromEntries([...this.dismissed].map(([id, urls]) => [id, [...urls]])),
    };
    try {
      await mkdir(this.options.dataDir, { recursive: true });
      const temporary = join(this.options.dataDir, `pull-requests-${randomBytes(6).toString("hex")}.tmp`);
      await writeFile(temporary, JSON.stringify(saved), { mode: 0o600 });
      await rename(temporary, this.file);
    } catch (error) {
      console.error("Pull requests: the state could not be saved:", error);
    }
  }

  /** Waits for the reads under way, and for the push they cause unless told not to (tests). */
  async idle(push = true) {
    while (this.running.size || this.queue.length) await Promise.all([...this.running.values()]);
    if (push && this.pushTimer) await new Promise((done) => setTimeout(done, 60));
  }
  /** What the service holds, for the long-run checks. */
  diagnostics() {
    return {
      chats: new Set([...this.seen.keys(), ...this.links.keys()]).size,
      entries: this.entries.size,
      links: [...this.links.values()].reduce((n, l) => n + l.size, 0),
      dismissed: [...this.dismissed.values()].reduce((n, d) => n + d.size, 0),
      queued: this.queue.length,
      running: this.running.size,
      timers: this.timers.size,
      paused: this.paused(),
    };
  }
  async close() {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    clearTimeout(this.pushTimer);
    this.pushTimer = undefined;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
      await this.write();
    }
    await this.writing;
  }
}

/** The pull request in a few lines, when GitHub cannot be asked for more. */
export function describe(pr: PullRequest) {
  const state = pr.state === "merged" ? "merged" : pr.state === "closed" ? "closed" : pr.isDraft ? "draft" : "open";
  return [
    `# ${pr.title}`,
    "",
    `- URL: ${pr.url}`,
    `- Repository: ${pr.repository} · #${pr.number}`,
    `- Branch: ${pr.headBranch} -> ${pr.baseBranch}`,
    `- Status: ${state}`,
    `- Changes: +${pr.additions} -${pr.deletions} in ${pr.changedFiles} files`,
    ...(pr.author ? [`- Author: ${pr.author}`] : []),
  ].join("\n");
}
