import { z } from "zod";

/**
 * The pull requests of a chat (docs/pull-requests.md). The core finds
 * them on GitHub through `gh`, from the branches the chat's turns worked on, as
 * T3 Code finds a thread's (GitManager.branchPullRequest), and pushes each
 * chat's list to every window. Nothing here is part of a conversation's
 * journal: a pull request is GitHub's, read again when it may have changed.
 */

/** GitHub's own states. A draft is an open pull request with `isDraft`. */
export type PullRequestState = "open" | "closed" | "merged";
/** What the glyphs and labels show: a draft apart from an open one. */
export type PullRequestStatus = "open" | "draft" | "merged" | "closed";
/** An open pull request's checks in one word (T3 Code's rollupChecksState). */
export type PullRequestChecks = "passing" | "pending" | "failing";
/**
 * The glyph's state (Codex's N1i): an open pull request read with its checks
 * is ready or successful (green dot), in progress (yellow) or failing (red:
 * a failed check or a conflict); without them it is plain "open".
 */
export type PullRequestVisual = PullRequestStatus | "ready" | "successful" | "in_progress" | "failing";

export interface PullRequest {
  /** Its page, and its identity: https://github.com/owner/name/pull/N. */
  url: string;
  host: string;
  /** "owner/name" of the repository that holds it (the base, for a fork's). */
  repository: string;
  number: number;
  title: string;
  state: PullRequestState;
  isDraft: boolean;
  headBranch: string;
  baseBranch: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** The author's login. */
  author: string | null;
  /** Milliseconds, as GitHub reports them. */
  createdAt: number | null;
  updatedAt: number | null;
  mergedAt: number | null;
  closedAt: number | null;
  /** When Cadrega last read it from GitHub. */
  syncedAt: number;
  /** Read for an open pull request only; absent when that read has not happened. */
  checks?: PullRequestChecks | null;
  mergeable?: "mergeable" | "conflicting" | "unknown";
  /** GitHub's mergeStateStatus: CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE, HAS_HOOKS, DRAFT, UNKNOWN. */
  mergeState?: string;
}

/**
 * How a pull request came to a chat: "branch", a branch one of the chat's
 * turns worked on; "agent", registered by the agent with the
 * cadrega_pull_requests link_pull_request tool (Codex's attach_artifact, T3
 * Code's link_pull_request); "manual", linked by the person; "created", made
 * from Cadrega's own "Crea PR", which does not exist yet.
 */
export type PullRequestSource = "branch" | "created" | "agent" | "manual";

export interface ChatPullRequest {
  source: PullRequestSource;
  /** The chat's branch it was found from ("branch"). */
  branch?: string;
  /** Linked, but not read from GitHub yet: only the address, number and
   * repository are known (T3 Code's "status pending"). */
  pending?: true;
  pullRequest: PullRequest;
}

/** Every chat that has pull requests, each with its list, newest first. */
export type PullRequestMap = Record<string, ChatPullRequest[]>;
/** The chats whose lists changed; an empty list means the chat has none any more.
 * The bootstrap carries the whole map. */
export type PullRequestsPush = { type: "pullRequests"; conversations: PullRequestMap };

export const pullRequestCommands = [
  /** Reads again what is stale (a chat's, or every chat's); `force` reads now.
   * Answers at once: the lists arrive as a `pullRequests` push. */
  z.object({
    method: z.literal("pullRequests.refresh"),
    conversationId: z.string().min(1).max(64).optional(),
    force: z.boolean().optional(),
  }),
  /** "Rimuovi la PR dall'attività": the chat stops showing it, for good. */
  z.object({
    method: z.literal("pullRequests.dismiss"),
    conversationId: z.string().min(1).max(64),
    url: z.string().min(1).max(2048),
  }),
  /** Links a pull request to a chat by its address (the person's; the agent has its MCP tool). */
  z.object({
    method: z.literal("pullRequests.link"),
    conversationId: z.string().min(1).max(64),
    url: z.string().min(1).max(2048),
  }),
  /** "Aggiungi alla chat": the pull request as a Markdown file for the composer. */
  z.object({
    method: z.literal("pullRequests.context"),
    conversationId: z.string().min(1).max(64),
    url: z.string().min(1).max(2048),
  }),
] as const;
export interface PullRequestContext {
  /** "PR #12.md". */
  name: string;
  text: string;
}

export const pullRequestStatus = (pr: Pick<PullRequest, "state" | "isDraft">): PullRequestStatus =>
  pr.state === "open" && pr.isDraft ? "draft" : pr.state;

/** Codex's N1i, with canMerge read as a clean merge state. */
export function pullRequestVisual(pr: PullRequest): PullRequestVisual {
  const status = pullRequestStatus(pr);
  if (status !== "open" || pr.checks === undefined) return status;
  const canMerge = pr.mergeable === "mergeable" && /^(CLEAN|HAS_HOOKS|UNSTABLE)$/.test(pr.mergeState ?? "");
  if (pr.mergeable === "conflicting" || pr.checks === "failing") return "failing";
  if (pr.checks === "passing" && !canMerge) return "successful";
  return canMerge ? "ready" : "in_progress";
}

/**
 * The one a chat shows when it has room for one (the sidebar's glyph, the
 * hover card), as Codex picks it (U1i): the open one ready for review updated
 * last, else any open one, else the one updated last.
 */
export function currentPullRequest(list: readonly ChatPullRequest[] | undefined): ChatPullRequest | null {
  if (!list?.length) return null;
  const updated = (c: ChatPullRequest) => c.pullRequest.updatedAt ?? c.pullRequest.syncedAt;
  const sorted = list.toSorted((a, b) => updated(b) - updated(a));
  return (
    sorted.find((c) => c.pullRequest.state === "open" && !c.pullRequest.isDraft) ??
    sorted.find((c) => c.pullRequest.state === "open") ??
    sorted[0]!
  );
}

/**
 * "https://github.com/o/r/pull/12" (with any tail) → its parts; T3 Code's
 * parseChangeRequestUrl, GitHub only: github.com, its subdomains, or a host
 * with a "github" label (GitHub Enterprise).
 */
export function parsePullRequestUrl(value: string): { host: string; repository: string; number: number; url: string } | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (!(host === "github.com" || host.endsWith(".github.com") || host.split(".").includes("github"))) return null;
  const match = /^\/([^/]+\/[^/]+)\/pull\/(\d+)(?:\/|$)/.exec(url.pathname);
  if (!match) return null;
  const repository = match[1]!,
    number = Number(match[2]);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  return { host, repository, number, url: `https://${host}/${repository}/pull/${number}` };
}
