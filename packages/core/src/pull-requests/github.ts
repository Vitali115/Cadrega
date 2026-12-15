import { person } from "../../../shared/src/processes";
import { personEnvironment } from "../../../shared/src/person-environment";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { parsePullRequestUrl, type PullRequest, type PullRequestState } from "@cadrega/contracts";

/**
 * A branch's pull request on GitHub, read through `gh` as T3 Code reads it
 * (apps/server/src/git/GitManager.ts, branchPullRequest and the lookups under
 * it; sourceControl/gitHubPullRequests.ts for the decoding). The branch need
 * not be checked out: a chat's turns may have worked on it long ago.
 */

/** T3 Code's bound for every `gh` call (GitHubCli.ts, DEFAULT_TIMEOUT_MS). */
const GH_TIMEOUT_MS = 30_000;
const GIT_TIMEOUT_MS = 5_000;
/** Synara's single read: the fields the indicator and the menu need, diff counts included. */
export const PR_JSON_FIELDS =
  "number,title,url,baseRefName,headRefName,state,isDraft,mergedAt,closedAt,createdAt,updatedAt,additions,deletions,changedFiles,author,isCrossRepository,headRepository,headRepositoryOwner";

export type GitHubFailure = "unavailable" | "auth" | "rate-limit" | "not-found" | "failed";
/** A failed read: `gh` missing or signed out, a rate limit, anything else. */
export class GitHubError extends Error {
  constructor(
    readonly kind: GitHubFailure,
    message: string,
  ) {
    super(message);
  }
}

export interface Runner {
  git(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }>;
  gh(cwd: string, args: string[]): Promise<string>;
}

/** `gh` on PATH, or where its installers put it: an app opened from the Finder has a short PATH. */
export async function ghBinary(env: NodeJS.ProcessEnv = personEnvironment()) {
  if (env.CADREGA_GH_BINARY) return env.CADREGA_GH_BINARY;
  for (const directory of [
    ...(env.PATH ?? "").split(delimiter).filter(Boolean),
    join(homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ]) {
    const path = join(directory, process.platform === "win32" ? "gh.exe" : "gh");
    try {
      await access(path, constants.X_OK);
      return path;
    } catch {
      /* next installation */
    }
  }
  return null;
}

const classify = (stderr: string): GitHubFailure =>
  /auth login|not logged in|authentication|HTTP 401|bad credentials/i.test(stderr)
    ? "auth"
    : /rate limit|HTTP 403.*limit|secondary rate/i.test(stderr)
      ? "rate-limit"
      : /could not resolve to a (pull ?request|repository)|HTTP 404|not found/i.test(stderr)
        ? "not-found"
        : "failed";

export function processRunner(env: NodeJS.ProcessEnv = personEnvironment()): Runner {
  let binary: Promise<string | null> | undefined;
  return {
    git: (cwd, args) =>
      new Promise((done) =>
        person.execFile("git", ["-C", cwd, ...args], { timeout: GIT_TIMEOUT_MS, maxBuffer: 4_000_000 }, (error, stdout) =>
          done({ ok: !error, stdout: String(stdout) }),
        ),
      ),
    async gh(cwd, args) {
      const path = await (binary ??= ghBinary(env));
      if (!path) {
        binary = undefined;
        throw new GitHubError("unavailable", "GitHub CLI (gh) non trovata: installala e accedi con gh auth login.");
      }
      return new Promise((done, fail) =>
        person.execFile(
          path,
          args,
          {
            cwd,
            timeout: GH_TIMEOUT_MS,
            maxBuffer: 4_000_000,
            // Never a prompt or an update notice in a pipe nobody reads.
            env: { ...env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" },
          },
          (error, stdout, stderr) => {
            if (!error) return done(String(stdout));
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
              binary = undefined;
              return fail(new GitHubError("unavailable", "GitHub CLI (gh) non trovata."));
            }
            const text = String(stderr).trim() || error.message;
            const kind = classify(text);
            fail(new GitHubError(kind, kind === "auth" ? "GitHub CLI non ha accesso: esegui gh auth login." : text.split("\n")[0]!));
          },
        ),
      );
    },
  };
}

// ── Decoding (gitHubPullRequests.ts) ────────────────────────────────────────

interface Raw {
  number?: unknown;
  title?: unknown;
  url?: unknown;
  baseRefName?: unknown;
  headRefName?: unknown;
  state?: unknown;
  isDraft?: unknown;
  mergedAt?: unknown;
  closedAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  additions?: unknown;
  deletions?: unknown;
  changedFiles?: unknown;
  author?: { login?: unknown } | null;
  isCrossRepository?: unknown;
  headRepository?: { name?: unknown; nameWithOwner?: unknown } | null;
  headRepositoryOwner?: { login?: unknown } | null;
}
/** A decoded list entry, with what the head match needs. */
export interface Listed extends PullRequest {
  isCrossRepository?: boolean;
  headRepository?: string;
  headOwner?: string;
}
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
const time = (value: unknown) => {
  const at = typeof value === "string" && value ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};
/** A non-empty mergedAt is merged whatever the state says. */
export function normalizeState(state: unknown, mergedAt: unknown): PullRequestState {
  const s = typeof state === "string" ? state.trim().toUpperCase() : "";
  if (text(mergedAt) || s === "MERGED") return "merged";
  return s === "CLOSED" ? "closed" : "open";
}
function decodeEntry(raw: Raw, syncedAt: number): Listed | null {
  const number = raw.number,
    title = text(raw.title),
    url = text(raw.url),
    headBranch = text(raw.headRefName),
    baseBranch = text(raw.baseRefName);
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) return null;
  if (!title || !url || !headBranch || !baseBranch) return null;
  const parsed = parsePullRequestUrl(url);
  if (!parsed) return null;
  const withOwner = text(raw.headRepository?.nameWithOwner),
    name = text(raw.headRepository?.name),
    // Before gh 2.47 headRepository is { name } only.
    headOwner = text(raw.headRepositoryOwner?.login) ?? (withOwner?.includes("/") ? withOwner.split("/")[0]! : null),
    headRepository = withOwner ?? (headOwner && name ? `${headOwner}/${name}` : null);
  return {
    url: parsed.url,
    host: parsed.host,
    repository: parsed.repository,
    number,
    title,
    state: normalizeState(raw.state, raw.mergedAt),
    isDraft: raw.isDraft === true,
    headBranch,
    baseBranch,
    additions: count(raw.additions),
    deletions: count(raw.deletions),
    changedFiles: count(raw.changedFiles),
    author: text(raw.author?.login),
    createdAt: time(raw.createdAt),
    updatedAt: time(raw.updatedAt),
    mergedAt: time(raw.mergedAt),
    closedAt: time(raw.closedAt),
    syncedAt,
    ...(typeof raw.isCrossRepository === "boolean" ? { isCrossRepository: raw.isCrossRepository } : {}),
    ...(headRepository ? { headRepository } : {}),
    ...(headOwner ? { headOwner } : {}),
  };
}
/** One bad entry never drops the others. */
export function decodePullRequestList(json: string, syncedAt = Date.now()): Listed[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) throw new GitHubError("failed", "gh returned something other than a list");
  return value.flatMap((entry) => {
    const decoded = entry && typeof entry === "object" ? decodeEntry(entry as Raw, syncedAt) : null;
    return decoded ? [decoded] : [];
  });
}
/** What leaves the lookup: the contract's fields only. */
export const toPullRequest = ({ isCrossRepository: _c, headRepository: _r, headOwner: _o, ...pr }: Listed): PullRequest => pr;

// ── The branch's head (GitManager.resolveBranchHeadContext) ─────────────────

/** "git@github.com:o/r.git", "https://github.com/o/r", "ssh://git@host/o/r" → "o/r". */
export function repositoryOfRemote(url: string | null): string | null {
  if (!url) return null;
  const match =
    /^(?:[\w.-]+@[\w.-]+:|(?:ssh|git|https?):\/\/(?:[^@/]+@)?[\w.-]+(?::\d+)?\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return match ? `${match[1]}/${match[2]}` : null;
}

export interface HeadContext {
  localBranch: string;
  /** The branch's name on its remote. */
  headBranch: string;
  remoteName: string | null;
  headRepository: string | null;
  headOwner: string | null;
  isCrossRepository: boolean;
}

/** GitManager.matchesBranchHeadContext: same head branch, and the same repository when both are known. */
export function matchesHead(pr: Listed, head: HeadContext) {
  if (pr.headBranch !== head.headBranch) return false;
  const expectedOwner = head.headOwner?.toLowerCase() ?? null,
    expectedRepo = head.headRepository?.toLowerCase() ?? null,
    owner = pr.headOwner?.toLowerCase() ?? pr.headRepository?.split("/")[0]?.toLowerCase() ?? null,
    repo = pr.headRepository?.toLowerCase() ?? null;
  if (expectedRepo && repo && expectedRepo !== repo) return false;
  if (expectedOwner && owner && expectedOwner !== owner) return false;
  if (head.isCrossRepository) {
    if (pr.isCrossRepository === false) return false;
    return !((expectedRepo || expectedOwner) && !repo && !owner);
  }
  // A fork's pull request with a branch of the same name is not this branch's.
  if (pr.isCrossRepository === true && ((!expectedRepo && !expectedOwner) || (!repo && !owner))) return false;
  return true;
}

/** GitManager.findLatestPrForHeadContext: the open one updated last, else the one updated last. */
export function pickLatest(prs: Listed[]): Listed | null {
  const byNumber = new Map<string, Listed>();
  for (const pr of prs) byNumber.set(pr.url, pr);
  const sorted = [...byNumber.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return sorted.find((pr) => pr.state === "open") ?? sorted[0] ?? null;
}

const lines = (stdout: string) =>
  stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

async function config(run: Runner, cwd: string, key: string) {
  const result = await run.git(cwd, ["config", "--get", key]);
  return result.ok ? result.stdout.trim() || null : null;
}
/** origin/HEAD's branch, if the clone recorded it. */
async function defaultBranch(run: Runner, cwd: string, remote: string) {
  const result = await run.git(cwd, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]);
  const ref = result.ok ? result.stdout.trim() : "";
  return ref.startsWith(`refs/remotes/${remote}/`) ? ref.slice(`refs/remotes/${remote}/`.length) : null;
}
/** The remote holding refs/remotes/<remote>/<branch>: the preferred one, origin, else the first. */
async function trackingRemote(run: Runner, cwd: string, remotes: string[], branch: string, preferred: string | null) {
  const refs = new Set(
    lines((await run.git(cwd, ["for-each-ref", "--format=%(refname)", ...remotes.map((r) => `refs/remotes/${r}/${branch}`)])).stdout),
  );
  const matching = remotes.filter((r) => refs.has(`refs/remotes/${r}/${branch}`));
  if (preferred && matching.includes(preferred)) return preferred;
  return matching.includes("origin") ? "origin" : (matching[0] ?? null);
}

export type BranchLookup =
  /** Nothing to ask GitHub: no remote, or a branch that never left this machine. */
  | { lookup: false; reason: "no-remote" | "unpublished" | "not-github" }
  | { lookup: true; head: HeadContext; defaultBranch: string | null };

/**
 * Where GitHub would know the branch from: its upstream, else a remote that
 * holds a ref of its name (a push without -u, or a branch deleted here after
 * its merge). A branch whose upstream is the default branch (`git worktree add
 * -b feature origin/main`) is looked up under its own name, and only when a
 * remote has it: that upstream is its base, not its head.
 */
export async function branchHead(run: Runner, cwd: string, branch: string): Promise<BranchLookup> {
  const remotes = lines((await run.git(cwd, ["remote"])).stdout);
  if (!remotes.length) return { lookup: false, reason: "no-remote" };
  const exact = lines(
    (
      await run.git(cwd, [
        "for-each-ref",
        "--format=%(refname)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)",
        `refs/heads/${branch}`,
      ])
    ).stdout,
  ).find((line) => line.split("\0", 1)[0] === `refs/heads/${branch}`);
  const [, upstream = "", upstreamRemote = "", upstreamRef = ""] = exact?.split("\0") ?? [];
  let remoteName: string | null = null,
    headBranch = branch;
  if (upstream && upstreamRemote && upstreamRef.startsWith("refs/heads/")) {
    remoteName = upstreamRemote;
    headBranch = upstreamRef.slice("refs/heads/".length);
  } else {
    remoteName = await trackingRemote(run, cwd, remotes, branch, null);
    if (!remoteName) {
      // A repository that never fetched cannot tell a published branch from a local one.
      const tracksAny = lines((await run.git(cwd, ["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes"])).stdout).length > 0;
      if (tracksAny) return { lookup: false, reason: "unpublished" };
    }
  }
  const baseRemote = remotes.includes("origin") ? "origin" : remotes[0]!;
  const base = await defaultBranch(run, cwd, baseRemote);
  if (headBranch !== branch && (headBranch === base || (!base && /^(main|master)$/.test(headBranch)))) {
    remoteName = await trackingRemote(run, cwd, remotes, branch, remoteName);
    if (!remoteName) return { lookup: false, reason: "unpublished" };
    headBranch = branch;
  }
  const [headUrl, originUrl] = await Promise.all([
    remoteName ? config(run, cwd, `remote.${remoteName}.url`) : Promise.resolve(null),
    config(run, cwd, `remote.${baseRemote}.url`),
  ]);
  const headRepository = repositoryOfRemote(headUrl),
    originRepository = repositoryOfRemote(originUrl);
  if (!headRepository && !originRepository) return { lookup: false, reason: "not-github" };
  const isCrossRepository =
    headRepository && originRepository
      ? headRepository.toLowerCase() !== originRepository.toLowerCase()
      : remoteName !== null && remoteName !== baseRemote && headRepository !== null;
  return {
    lookup: true,
    defaultBranch: base,
    head: {
      localBranch: branch,
      headBranch,
      remoteName,
      headRepository,
      headOwner: headRepository?.split("/")[0] ?? null,
      isCrossRepository,
    },
  };
}

/**
 * The pull request of `branch` in the repository at `cwd`: the open one, else
 * the one updated last; none on the default branch unless it is open (a
 * merged one there is history, not this chat's). `gh` picks the repository
 * from the folder's remotes (the upstream of a fork), as in T3 Code.
 */
export async function branchPullRequest(run: Runner, cwd: string, branch: string, now = Date.now()): Promise<PullRequest | null> {
  const found = await branchHead(run, cwd, branch);
  if (!found.lookup) return null;
  const { head } = found;
  const selectors = [...new Set([head.headBranch, branch])];
  const listed: Listed[] = [];
  for (const selector of selectors) {
    const json = await run.gh(cwd, ["pr", "list", "--head", selector, "--state", "all", "--limit", "20", "--json", PR_JSON_FIELDS]);
    listed.push(...decodePullRequestList(json, now).filter((pr) => matchesHead(pr, head)));
  }
  const latest = pickLatest(listed);
  if (!latest) return null;
  const onDefault = branch === found.defaultBranch || (!found.defaultBranch && /^(main|master)$/.test(branch));
  if (onDefault && latest.state !== "open") return null;
  return toPullRequest(latest);
}

// ── An open pull request's checks, and the text for the chat ────────────────

interface RawCheck {
  name?: unknown;
  context?: unknown;
  workflowName?: unknown;
  status?: unknown;
  conclusion?: unknown;
  state?: unknown;
  completedAt?: unknown;
  startedAt?: unknown;
  detailsUrl?: unknown;
  targetUrl?: unknown;
}
type CheckStatus = "success" | "failure" | "pending" | "action-required" | "cancelled" | "skipped" | "neutral";
/** T3 Code's toCheckStatus: a check run's status then conclusion, a commit status's state. */
function checkStatus(raw: RawCheck): CheckStatus {
  const status = typeof raw.status === "string" ? raw.status.trim().toUpperCase() : "";
  if (status && status !== "COMPLETED") return "pending";
  const verdict = text(raw.conclusion) ?? text(raw.state);
  switch (verdict?.toUpperCase()) {
    case "SUCCESS":
      return "success";
    case "ACTION_REQUIRED":
      return "action-required";
    case "FAILURE":
    case "ERROR":
    case "TIMED_OUT":
    case "STARTUP_FAILURE":
      return "failure";
    case "CANCELLED":
      return "cancelled";
    case "SKIPPED":
      return "skipped";
    case "PENDING":
    case "EXPECTED":
      return "pending";
    default:
      return "neutral";
  }
}
/** GitHub writes this where a run has not reached that moment yet. */
const stamp = (value: unknown) => {
  const at = text(value);
  return at && at !== "0001-01-01T00:00:00Z" ? at : null;
};
export interface Check {
  name: string;
  status: CheckStatus;
  url: string | null;
}
/**
 * One row per check, not per run (pullRequestChecks.ts dedupeChecks): the
 * newest run of each workflow/name, in the order each first appeared, named
 * "workflow / name" when two workflows share a name. Nameless rows count as
 * they come.
 */
export function checksOf(raw: unknown): Check[] {
  if (!Array.isArray(raw)) return [];
  const newest = new Map<string, { check: Check; workflow: string; at: string | null }>();
  const nameless: Check[] = [];
  for (const entry of raw as RawCheck[]) {
    if (!entry || typeof entry !== "object") continue;
    const name = text(entry.name) ?? text(entry.context);
    const check: Check = { name: name ?? "", status: checkStatus(entry), url: text(entry.detailsUrl) ?? text(entry.targetUrl) };
    if (!name) {
      nameless.push(check);
      continue;
    }
    const workflow = text(entry.workflowName) ?? "",
      at = stamp(entry.completedAt) ?? stamp(entry.startedAt),
      key = `${workflow} ${name}`,
      kept = newest.get(key);
    if (!kept || (at === null ? kept.at === null : kept.at === null || at >= kept.at)) newest.set(key, { check, workflow, at });
  }
  const survivors = [...newest.values()],
    names = new Map<string, number>();
  for (const s of survivors) names.set(s.check.name, (names.get(s.check.name) ?? 0) + 1);
  return [
    ...survivors.map((s) => (s.workflow && names.get(s.check.name)! > 1 ? { ...s.check, name: `${s.workflow} / ${s.check.name}` } : s.check)),
    ...nameless,
  ];
}
/** A failure outranks anything still running; no checks at all is no verdict (rollupChecksState). */
export function rollupChecks(checks: Check[]): PullRequest["checks"] {
  const statuses = checks.map((c) => c.status);
  if (!statuses.length) return null;
  if (statuses.includes("failure")) return "failing";
  if (statuses.includes("pending") || statuses.includes("action-required")) return "pending";
  return statuses.includes("success") ? "passing" : null;
}
const repoArg = (pr: Pick<PullRequest, "host" | "repository">) =>
  pr.host === "github.com" ? pr.repository : `${pr.host}/${pr.repository}`;

/**
 * A pull request by its address (a link the agent or the person made): T3
 * Code's `gh pr view <n> --repo <host/owner/name>`, any folder being fine.
 */
export async function viewPullRequest(run: Runner, url: string, cwd: string, now = Date.now()): Promise<PullRequest> {
  const ref = parsePullRequestUrl(url);
  if (!ref) throw new GitHubError("not-found", "Not a GitHub pull request's address");
  const json = await run.gh(cwd, ["pr", "view", String(ref.number), "--repo", repoArg(ref), "--json", PR_JSON_FIELDS]);
  const found = decodePullRequestList(`[${json}]`, now)[0];
  if (!found) throw new GitHubError("failed", "gh returned a pull request Cadrega cannot read");
  return toPullRequest(found);
}
const mergeableOf = (value: unknown): PullRequest["mergeable"] =>
  value === "MERGEABLE" ? "mergeable" : value === "CONFLICTING" ? "conflicting" : "unknown";

/** The second read of an open pull request: its checks and whether it merges. */
export async function openDetails(run: Runner, pr: PullRequest, cwd: string): Promise<Partial<PullRequest>> {
  const raw = JSON.parse(
    await run.gh(cwd, ["pr", "view", String(pr.number), "--repo", repoArg(pr), "--json", "statusCheckRollup,mergeable,mergeStateStatus"]),
  ) as { statusCheckRollup?: unknown; mergeable?: unknown; mergeStateStatus?: unknown };
  return {
    checks: rollupChecks(checksOf(raw.statusCheckRollup)),
    mergeable: mergeableOf(raw.mergeable),
    ...(text(raw.mergeStateStatus) ? { mergeState: text(raw.mergeStateStatus)! } : {}),
  };
}

const BODY_CHARS = 600;
const COMMENT_CHARS = 400;
/**
 * What "Aggiungi alla chat" hands the agent, after Codex's summary (gw): the
 * address, title and repository, the branches, the state and the revision,
 * review, checks and merge state, the start of the description, and the last
 * few comments. The agent reads the rest with gh when it needs it.
 */
export async function pullRequestContext(run: Runner, pr: PullRequest, cwd: string): Promise<string> {
  const raw = JSON.parse(
    await run.gh(cwd, [
      "pr",
      "view",
      String(pr.number),
      "--repo",
      repoArg(pr),
      "--json",
      `${PR_JSON_FIELDS},body,headRefOid,reviewDecision,mergeable,mergeStateStatus,statusCheckRollup,comments`,
    ]),
  ) as Raw & {
    body?: unknown;
    headRefOid?: unknown;
    reviewDecision?: unknown;
    mergeable?: unknown;
    mergeStateStatus?: unknown;
    statusCheckRollup?: unknown;
    comments?: { author?: { login?: unknown }; body?: unknown; createdAt?: unknown }[];
  };
  const fresh = decodePullRequestList(JSON.stringify([raw]))[0] ?? { ...pr };
  const status = fresh.state === "open" && fresh.isDraft ? "draft" : fresh.state;
  const checks = checksOf(raw.statusCheckRollup),
    waiting = checks.filter((c) => c.status === "failure" || c.status === "pending" || c.status === "action-required");
  const body = (text(raw.body) ?? "").replace(/\r\n/g, "\n");
  const comments = Array.isArray(raw.comments) ? raw.comments : [];
  const lines = [
    `# Pull request: ${fresh.title}`,
    "",
    `- URL: ${fresh.url}`,
    `- Repository: ${fresh.repository} (${fresh.host}) · #${fresh.number}`,
    `- Workspace: ${cwd}`,
    `- Branch: ${fresh.headBranch} -> ${fresh.baseBranch}`,
    `- Status: ${status}${fresh.mergedAt ? ` (merged ${new Date(fresh.mergedAt).toISOString()})` : ""}`,
    ...(text(raw.headRefOid) ? [`- Head revision: ${text(raw.headRefOid)}`] : []),
    `- Changes: +${fresh.additions} -${fresh.deletions} in ${fresh.changedFiles} files`,
    ...(fresh.author ? [`- Author: ${fresh.author}`] : []),
    ...(text(raw.reviewDecision) ? [`- Review: ${text(raw.reviewDecision)}`] : []),
    ...(fresh.state === "open"
      ? [`- Merge: ${text(raw.mergeStateStatus) ?? "UNKNOWN"} (${mergeableOf(raw.mergeable)})`]
      : []),
    ...(checks.length
      ? [
          `- Checks: ${rollupChecks(checks) ?? "none"} — ${checks.filter((c) => c.status === "success").length} passed, ${checks.filter((c) => c.status === "failure").length} failed, ${checks.filter((c) => c.status === "pending" || c.status === "action-required").length} pending`,
          ...waiting.slice(0, 8).map((c) => `  - ${c.status}: ${c.name}${c.url ? ` (${c.url})` : ""}`),
        ]
      : []),
    ...(comments.length ? [`- Comments: ${comments.length}`] : []),
  ];
  if (body)
    lines.push("", "## Description", "", body.length > BODY_CHARS ? `${body.slice(0, BODY_CHARS).trimEnd()}…` : body);
  if (comments.length) {
    lines.push("", "## Latest comments");
    for (const c of comments.slice(-5)) {
      const said = (text(c.body) ?? "").replace(/\r\n/g, "\n");
      lines.push(
        "",
        `**${text(c.author?.login) ?? "someone"}**${text(c.createdAt) ? ` · ${text(c.createdAt)}` : ""}`,
        "",
        said.length > COMMENT_CHARS ? `${said.slice(0, COMMENT_CHARS).trimEnd()}…` : said,
      );
    }
  }
  return lines.join("\n") + "\n";
}

/** The worktree and branch of a folder now; null outside Git or on a detached HEAD. */
export async function currentBranch(run: Runner, cwd: string) {
  const top = await run.git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return null;
  const branch = (await run.git(cwd, ["branch", "--show-current"])).stdout.trim();
  return branch ? { worktree: top.stdout.trim(), branch } : null;
}
