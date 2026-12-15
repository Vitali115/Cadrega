# Usage: limits, tokens and cost per account

Cadrega shows how much of each account's subscription windows remain, and how much time, tokens and estimated cost were spent, attributed to chats, projects, accounts, models, Bots and environments. Limits are read from the providers; tokens, time and cost come from the CLIs' own transcripts, so work done outside Cadrega counts too. Everything runs in the core (`packages/core/src/usage/`); the renderer only draws what `usage.report` returns.

## What is shown

**Title bar.** A Usage button opens the Usage panel; ⇧⌘U toggles it.

**Usage panel** (`apps/renderer/src/UsageMenu.tsx`, `UsageActivity.tsx`)

- Opens narrow (540 px) and widens by dragging its right edge or with the widen button; the width is remembered (`cadrega.usage.width`). Past 980 px it switches to the wide layout; past 1300 px the list shows every column.
- Header: a Time / Tokens / Cost switch (the measure used by the big number, the charts and the list order), the age of the data, refresh and widen.
- **Usage.** A period selector (a day, this week or last week, 30 or 90 days, all time), the big number (active time, i.e. the union of turns, with summed agent work, runs and chats below), a week chart with an average line, hours of the day, and a legend per account.
- **Limits.** One ring per account around its mark: the outer arc is the five-hour window, the inner arc the long window (weekly, or monthly on free plans), filled by what remains, yellow below 25 %, coral at zero. A single window fills the whole ring. Below it, the name and the figure of the window that ends first. Accounts with nothing to show (API keys, signed out, not yet read) collapse into one «+N Others» ring that expands in place. The tooltip lists every window in words, when it resets and when it was read, including per-model windows. Accumulated Codex reset credits (`resetCredits`) appear as a badge.
- **Wide layout.** The same two sections on the left; on the right the totals (active time, agent work, runs, chats, cost, cache savings, processed tokens, cached and uncached input, output) and a list grouped by chats, projects, accounts, models, Bots or environments, with an environment filter (Cadrega, Codex app, Claude Desktop, Grok CLI, Antigravity and others) and search. «All usage» is the first row; selecting a row redraws charts and totals for it alone. At the bottom: history coverage per harness and the price source.
- The panel is in English.

**Model picker** (`ModelPicker.tsx`). Next to each account, the share left in its binding window (the one with the least margin): grey normally, amber below 25 %, red at zero. The tooltip lists each window with what remains and when it resets.

**Plan.** The plan name appears under the account name in the Limits section and on the account row in **Settings › Providers**. `planLabel` (`packages/contracts/src/usage.ts`) gives one wording for Claude plans and Codex `PlanType` values; the raw `plan` value is kept alongside it.

## Limits

Sources: `packages/providers/src/usage.ts`, `claude-usage.ts`, `codex-accounts.ts`.

- **Codex.** `account/rateLimits/read` in a short-lived app-server per account, after `account/read`, with the same `CODEX_HOME` and rules as the account probe. Only `limitId: "codex"` counts; other limit ids (model-specific or inference pools) are ignored. The window's duration decides its kind; a plan with only a weekly window reports it in `primary`. During turns, `account/rateLimits/updated` reaches the session; it is partial and `null` values erase nothing.
- **Claude.** An SDK query without a prompt, so no model request: no settings loaded and `persistSession: false`, then the SDK's experimental usage read (`skipBehaviors: true`) and `accountInfo()`. `accountInfo()` is preferred for the plan name, since `auth status` and the usage read can report a generic tier. During turns, `rate_limit_event` carries every window in `unifiedWindows`, emitted whenever a window's rounded percentage, reset or status changes. A per-model window is applied only to a window a read has already named. Reads round up and turn events round to nearest, so a one-point drop with the same reset is treated as rounding and ignored (`applyUpdate`); resets are kept to the second. Only the top-level status decides that a limit is exhausted; a `rejected` window whose reset has passed is over.
- **Five-hour window.** Cadrega never infers it from the plan: it shows the window when the usage read reports `five_hour`, as the CLI's `/usage` does. An Ultra account whose read has no five-hour window is drawn as unlimited for that arc. A turn's header never adds the window to an account whose read did not have it.
- **`rate_limits_available: true` with `rate_limits: null`** is a failed read (the last values stay), not an account without limits.
- **Grok.** `GET https://cli-chat-proxy.grok.com/v1/billing?format=credits` with the token in the Grok home's `auth.json`. Not used with `XAI_API_KEY`, custom configs or an `api_key` auth mode. The token is short-lived and refreshed only by the Grok CLI: if it has expired (`exp` check, or 401/403) the read fails and the last values stay, marked stale. Cadrega never refreshes or writes credentials. The plan comes from `subscription_tier_display` in `settings_cache.json`, which the CLI updates on start; when billing reports no credit percentage, the account shows «Not reported».
- **API-key profiles** have no subscription windows and are reported as unsupported («API billing»).
- **Meta Code** does not report its limits («Not reported»).
- **OpenCode** has no limits read, and no scanner reads its sessions for tokens or cost: the model providers behind it are the person's own. See [OpenCode](opencode.md#limits).

## Tokens, time and cost

The usage worker (`usage-worker.mjs`, built from `packages/core/src/usage/worker.ts`) scans transcripts per instance folder:

| Provider | Source | What is read |
|---|---|---|
| Codex | `<CODEX_HOME>/sessions` and `archived_sessions` per account, including `.jsonl.zst` | Tokens from `last_token_usage`, model from `turn_context`, tier from `thread_settings_applied` (priority, flex), turns from `task_started` / `task_complete`, folder, originator and parent thread from `session_meta`. Initial fork copies and repeated `token_count` events are discarded. |
| Claude | `<CLAUDE_CONFIG_DIR>/projects` (default `~/.claude/projects`), subagents included | The first record per message and request id; one-hour cache writes are counted separately (higher price). A turn runs from a prompt to the last record before the next. Records copied by a fork (`forkedFrom`) count only if the original is missing and never open turns. |
| Grok | `<GROK_HOME>/sessions/**/updates.jsonl` | `turn_completed` per model, with its declared cost (`costUsdTicks`, 10^10 per dollar) and duration. |
| Antigravity | `~/.gemini/antigravity*/conversations/*.db` (or the comma-separated folders in `ANTIGRAVITY_DATA_DIR`), plus Cadrega's own ACP profile | One SQLite file per conversation with usage in protobuf (`usage/antigravity.ts`). It feeds history only; it has no limits row. |

**Ledger.** Everything goes into `<dataDir>/usage/ledger.sqlite` (`ledger.ts`), with tables `files` (offset, a 64-byte guard, parser state, folder, originator, title, parent), `usage` (Codex per quarter hour, model and tier), `responses` (Claude, Grok, Antigravity: one row per response), `turns` and `limits`.

- A grown file is read only from its new bytes; a compressed or archived rollout with the same mtime is not re-read; a file the CLI deleted is marked `gone` and keeps counting. Nothing expires.
- The first scan reads the last 8 days first, then everything; core queries are answered between files of a scan.

**Prices** (`pricing.ts`). LiteLLM's public price table. A trimmed copy ships as `rates.json` (regenerated with `node scripts/usage-rates.mjs`); a fresh copy is downloaded at most once a day, only when a report is opened (`CADREGA_USAGE_RATES=0` disables it). Priority and flex tiers use their own rates. Ambiguous family names and models without a price are left out of the cost and counted as `unpriced`. The cost is an estimate at API list prices, not what a subscription charges.

**Attribution** (`report.ts`, with `usageAttribution()` from persistence).

- A native session belongs to the Cadrega chat that used it in its turns (`turns.native.sessionId`); a subagent belongs to its parent; turns a fork copied from its source stay with the source.
- Outside Cadrega, the environment comes from Codex's originator and Claude's entrypoint.
- The project is the folder, with worktrees (`.worktrees/`, `.cadrega/worktrees/`, `~/.codex/worktrees/<id>/<repo>`) mapped back to their repository. Bots, chats without a project and scratch folders each get a group.
- Time comes from Cadrega's own turns for its chats (Meta Code included) and from transcripts otherwise: `activeMs` is the union of turns, `agentMs` their sum.
- The `rate_limits` in Codex rollouts also give a retroactive history of window percentages.

## Service

`packages/core/src/usage/service.ts` keeps one limits snapshot per instance, merged by window id: a failed read keeps the last good value, `unsupported` wins, and a window whose reset has passed returns to full without a time. Instances with the same `account/read` fingerprint are marked `sharedWith`.

Limits are read (no continuous polling):

- 8 seconds after start;
- when the Usage panel or the model picker opens, if the snapshot is older than 5 minutes;
- at the end of a turn, if the turn sent no limit updates (Claude turns normally do, so no extra process is started);
- on request.

At most 2 accounts are read at a time, never the same account twice within 15 seconds, with a 1 / 2 / 5 / 15 minute backoff after failures. Transcripts are rescanned 20 seconds after a turn, or when someone looks if the last scan is over a minute old. What chats started by an agent spent (see [Orchestra](../features/orchestra.md)) is read from their session files only, resuming where the last read stopped.

On disk, under `<dataDir>/usage/`: `ledger.sqlite`, `rates.json`, `limits.json` (last values and identities) and `samples.jsonl` (one point per window when its value changes, kept 400 days).

## Wire

| Method | Purpose |
|---|---|
| `usage.snapshot` | Current limits snapshot |
| `usage.refresh { instanceId?, force? }` | Request a read; answers at once, values arrive by push |
| `usage.history { sinceDay, untilDay, timeZone? }` | Tokens per day, instance and model, plus limit points from rollouts and samples (no UI yet) |
| `usage.report { sinceDay, untilDay, timeZone?, resolution, groupBy?, metric?, search?, limit?, filter? }` | Time, tokens and cost per hour, day, week or month and per series, the rows of a grouping ordered by the chosen measure, history coverage and the price source; used by the Usage panel |

A `usage` push is throttled to 500 ms; the snapshot is also part of `bootstrap`, and the client exposes it as the cell `client.usage`.

## Configuration

- `CADREGA_USAGE=0` turns usage off entirely (the `pnpm check` smoke uses it).
- `CADREGA_USAGE=demo` keeps only the diagnostic provider's records, with no accounts and no real transcripts, for smokes and screenshots.
- `CADREGA_USAGE_RATES=0` disables the price table download.

See [configuration](../configuration.md).

## Verification and limits

`packages/core/src/usage/usage.test.ts` and `packages/providers/src/usage.test.ts` cover parsers, turns, forks, prices, the incremental ledger (including `.zst`, archived and deleted files), time zones, attribution, the service and native notifications. Live reads go through the CLIs and can time out; the service keeps data and error state with backoff.
