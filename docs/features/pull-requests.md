# Pull requests

A chat shows the GitHub pull requests of the branches its turns worked on, plus those its agent registers with the `link_pull_request` tool. They appear in three places: an icon at the end of the chat's sidebar row, a line in the chat's hover card, and the «Pull request» section of the activity summary with its «⋯» menu. The service reads GitHub through the `gh` CLI, polls on a bounded budget and persists the last known state; a full local review/checks view is not implemented.

## Where a chat's pull requests come from

| Source | How |
| --- | --- |
| Turn branches | Each turn records its worktree and branch in its workspace diff (`workspace_diffs.environment`). The service loads them at start (`Database.workspaceBranches`) and receives them live with each diff (`Engine.workspaceUpdated`). |
| End-of-turn branch | At the end of each turn the folder's current branch is also recorded (`turnEnded`), because the agent may create the branch and open the PR within the same turn. |
| Agent tool (`source: "agent"`) | The `cadrega_pull_requests` MCP server: `link_pull_request`, `list_pull_requests`, `unlink_pull_request`. A PR registered this way stays on the chat whatever branch the folder is on later (the agent opens a PR and returns to `main`, or opens it from another folder). Every chat's system prompt tells the agent to register each PR it creates and existing ones the user asks it to work on. |
| User link (`source: "manual"`) | The `pullRequests.link` command. |

A lookup runs once per worktree + branch pair and applies to every chat on that branch, so two chats on the same branch show the same PR.

## Reading GitHub

`packages/core/src/pull-requests/github.ts`:

- **`branchHead`** finds where GitHub knows the branch: from its upstream, otherwise from a remote that has a ref with the same name (a push without `-u`, or a branch deleted locally after merge). A never-published branch costs no GitHub call. A branch whose upstream is the default branch (`worktree add -b x origin/main`) is looked up by its own name, only if a remote has it.
- **`branchPullRequest`** runs `gh pr list --head <branch> --state all --limit 20 --json …`; `gh` picks the repository from the remotes (the upstream repository for a fork). Entries are decoded one by one so a broken entry does not lose the others; a non-empty `mergedAt` means merged. `matchesHead` discards a fork's PR with the same branch name; `pickLatest` prefers the most recently updated open PR, otherwise the most recently updated one. On the default branch only an open PR is shown.
- **`openDetails`** is a second read for open PRs (`gh pr view N --repo … --json statusCheckRollup,mergeable,mergeStateStatus`). Checks are deduplicated by workflow/name keeping the latest run and summarised with `rollupChecksState`; the icon's dot depends on it.
- **`pullRequestContext`** builds the text for «Aggiungi alla chat» ("add to chat"): URL, repository, head → base, state, review decision, merge and check status (at most 8 failing or pending checks), the first 600 characters of the description and the last 5 comments.
- **Binary.** `gh` is looked up on the PATH, then `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`, since an app launched from the Finder has a short PATH. `CADREGA_GH_BINARY` overrides it.
- **Calls** have a 30 s timeout and `GH_PROMPT_DISABLED=1`; errors are classified as missing CLI, access denied, rate limit or generic.

## The agent tool

`packages/core/src/pull-requests/mcp.ts` serves a loopback MCP server, like `cadrega_bots`:

- **Tokens.** Each token belongs to one chat, is given to the provider session for the turn and revoked when the session ends. Wrong or revoked tokens and requests carrying a page origin are refused. At most 32 connections and a 1 MB body.
- **`link_pull_request({url})`** accepts a GitHub PR URL in any case, with `/files` or other suffixes. It waits up to 20 s for the first read: a PR GitHub does not know is refused with an error for the agent; if GitHub cannot be read, the PR stays linked as pending and is read later. A link cancels an earlier removal of the same PR (the last choice wins).
- **`unlink_pull_request({url})`** is the same as «Rimuovi la PR dall'attività» ("remove the PR from activity"); **`list_pull_requests`** lists the chat's PRs and their sources.
- **Permissions.** Registering a PR only writes Cadrega state, so it asks for none. Codex runs with `mcp_servers.cadrega_pull_requests.default_tools_approval_mode="approve"`; Claude has the three tools in `allowedTools`; Grok and Meta Code receive the server through the shared MCP bridge (`grokMcp`, `metaMcp`), where «Ask» mode shows their normal permission card.
- **Who gets it.** Chats only, not Bots, which have no project to open PRs in.
- **Diagnostic provider.** "collega la PR <url>" and "scollega la PR <url>" call the real server, for tests.

## When it reads

`PullRequestService` (`packages/core/src/pull-requests/service.ts`):

- **At start** it shows the last known state from `<dataDir>/pull-requests.json`, then refreshes what is needed after 10 s.
- **At the end of a turn** it rereads the chat's two most recent branches, even if their PR is merged (a merged branch can get a new PR).
- **While someone is looking** (the summary open, one request every 60 s) it rereads an open PR older than one minute and anything else after 5 minutes. Merged PRs are never reread.
- **In the background** it sweeps once a minute with at most 4 reads per sweep (240 per hour). The refresh interval depends on the last answer and on when a chat last worked on or linked the branch:

  | Answer | Branch used within a day | Within 7 days | Within 30 days | Older |
  | --- | --- | --- | --- | --- |
  | Open PR | 5 min | 30 min | 6 h | 6 h |
  | Closed PR | 30 min | 30 min | 24 h | 24 h |
  | No PR | 30 min | 2 h | 12 h | never |
  | Merged PR | never | never | never | never |

- **Checks** of an open PR are reread after a turn or a link (there may have been a push), when someone looks if they are pending or older than 5 minutes, and by the background sweep only while pending on an active branch.
- **Failures** keep the last known PR and back off from 20 s, doubling up to 15 minutes; in the sweep, a failing branch is never retried sooner than a successful read would have been. An unread link counts as an open PR.
- **GitHub paused.** Rate limit, missing `gh` or access denied apply to all branches: no read (background or explicit) starts for 15 minutes; links made meanwhile stay pending and the sweep resumes afterwards.
- **GitHub unreachable** (no network, DNS failure) also applies to all branches: the pause starts at 1 minute and doubles with each failed probe up to 15 minutes, with a single read at a time acting as the probe.
- **Log.** At most one line every 10 minutes about failed reads, with the count of suppressed ones.

### Limits and storage

- At most 2 concurrent reads; a branch is never reread within 10 s.
- 8 branches per chat, 50 links per chat, 200 remembered removals per chat, 2,000 entries in total; beyond the cap the least recently used entries go. At start, data for chats that no longer exist is dropped (`retain`).
- The state file is written at most once per second, one write at a time, always whole (temporary file + rename). An unreadable file is moved aside as `pull-requests.json.damaged-<time>` instead of being overwritten.
- A deleted worktree keeps its last answer.
- «Rimuovi la PR dall'attività» is saved per chat in the same file: that PR never returns to that chat, even if its branch finds it again; other chats keep it.
- `CADREGA_PULL_REQUESTS=0` turns the service off.

## Contract

`packages/contracts/src/pull-requests.ts`:

- `PullRequest`, with `checks`, `mergeable` and `mergeState` for open PRs only.
- `ChatPullRequest { source, branch?, pending?, pullRequest }`; `pending` is an unread link, shown as "PR #N" without counts or state.
- The push `{ type: "pullRequests", conversations }` carries only changed chats (an empty list removes the chat); `bootstrap.pullRequests` carries the whole map.
- Commands `pullRequests.refresh | dismiss | link | context`.
- Helpers `pullRequestVisual`, `currentPullRequest` and `parsePullRequestUrl`.

The client exposes them as `client.pullRequests`.

## User interface

- **Icons** (20 × 20, `currentColor`): open (branch with +), draft (dashed), merged, closed (branch with ×), and an open PR with checks read (branch with arrow and a dot: green when mergeable or checks pass, yellow when pending, red for a failed check or a conflict). In the sidebar and hover card, merged is purple (`#ad7bf9`, light theme `#924ff7`), closed red (`#ff6764`, light `#e02e2a`), the rest grey; in summary rows only merged is coloured (`pull-requests.css`).
- **Sidebar row** (`SidebarEnd.tsx`, `.sb-pr`): the PR number and glyph sit in the row's end marks, always visible. Under the pointer the PR yields its place to the chat's «⋯» menu button. The PR shown is an open one ready for review, then any open one, then the most recently updated.
- **Hover card** (`SidebarCards.tsx`): under the folder, a line with the icon and the PR title ("PR #N" without a title). It is a link that opens the PR in the system browser.
- **Activity summary** (`ActivityPanel.tsx`, `PullRequestRow`): a PR of the folder's current branch sits under the branch row; others go to the collapsible «Pull request» section, which shows "· N" when collapsed. A row has the icon, a title that fades at the edge and a «⋯» on hover; clicking the row equals «Visualizza PR».
- **Menu** (`PullRequestMenu.tsx`), in order:
  1. «Visualizza PR» ("view PR"), with «Copia link» and «Apri su GitHub» icons on the same line.
  2. «Modifiche al codice» ("code changes") with +A −D; opens the `/files` page.
  3. «Stato» ("state"): merged N ago, ready for review, draft or closed; «In lettura…» ("reading") for a pending link.
  4. «Aggiungi alla chat»: the context text becomes `PR #N.md` in the chat's composer, as a long paste, and the composer takes focus. Disabled for a pending link.
  5. A separator and «Rimuovi la PR dall'attività» (not shown in a window of another Computer).

  «Visualizza PR» opens the page in a tab of the chat's browser. Remove is not drawn in red, following the rule that deletion is never red. Fix and merge actions are not offered.

## Tests and limits

`packages/core/src/pull-requests/pull-requests.test.ts` covers the service, lookup and MCP server; `pull-requests.soak.test.ts` simulates a month of use and checks budget, timeouts, restart and backoff; `packages/providers/src/provider-pull-requests-mcp.test.ts` checks how each provider receives the server. These are deterministic tests included in `pnpm test`, with no real GitHub requests.

Creating and merging pull requests remain operations of the agent or the user, not of the monitoring service.
