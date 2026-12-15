# Orchestra

**Early Access / Experimental** — off by default.

Orchestra lets the agent of a chat start other chats, on any provider, follow them, and be told when they finish. A started chat is an ordinary conversation with its own timeline, provider, model, subagents and session, and it may start chats of its own. Its starter sees it the way it sees a native subagent: an agent row in the timeline with the provider's logo, a place in the wait line and in the execution summaries. The core keeps the whole tree; agents only call tools.

## Enabling it

Orchestra is controlled by `OrchestraSettings` (`packages/contracts/src/orchestra.ts`), stored in `orchestra.json` in the data folder. `enabled` defaults to `false`: while it is off no session is offered the tools (`Orchestra.offered` and `Orchestra.notes` in `packages/core/src/orchestra.ts`). Turn it on with the switch at the top of **Settings › Orchestra** (`apps/renderer/src/settings/OrchestraSettings.tsx`). The page writes changes as patches (`orchestra.settings.patch`, applied by `applyOrchestraPatch`); `orchestra.settings.read` returns the settings with their revision.

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Agents may start chats. |
| `size` | `recommended` | Preset for the four numbers below (`ORCHESTRA_SIZES`): `light` 2/1/8/12, `recommended` 4/2/24/24, `large` 8/3/64/48, `max` 16/4/200/100, `unlimited` 0/0/0/0 («Senza limiti», see below), or `custom`. |
| `parallel` | 4 | Chats of one tree at work at once (max 32; 0: no limit). The person's own chat does not count. |
| `depth` | 2 | Levels of the tree (max 6; 0: no limit). At the deepest level only `orchestra_note` is offered. |
| `total` | 24 | Chats a tree may start in all before the person must allow more (max 500; 0: no limit). |
| `wakes` | 24 | Times a chat may be woken between two messages of the person (max 200; 0: no limit). |
| `providers` | all | Providers chats may be started on. |
| `accounts` / `accountsAllowed` | `spread` / `{}` | How an account is chosen when none is named, and which accounts are allowed. Unlisted subscriptions are allowed, API keys are not. |
| `answers` / `answersPerTurn` | `person` / 3 | Who answers a started chat's questions: the person, or the starter's agent (`orchestra_answer`, at most N per turn). Permission requests always go to the person. |
| `stallMinutes` | 10 | Minutes without a step after which the starter is told a chat looks stalled (0: never). |
| `budget` | 0 | Dollars the started chats of one tree may use (0: no budget). |
| `forkChats` | `copy` | Whether a fork of a chat brings copies of its started chats or leaves them (see Forks). |
| `deliver` | `auto` | Whether a finished chat's answer wakes its starter at once, or waits for the person (see Delivery). |
| `shown`, `resume` | `false`, `true` | Started chats appear as sidebar rows from the start; started chats resume by themselves after a restart. |

A started chat never gets more permission than its starter: it takes the highest mode its provider offers without exceeding the starter's (`ceilingMode`).

### «Senza limiti» (`unlimited`)

The fifth preset removes all four ceilings. Each of the four numbers is written `0`, which means "no limit" the way `budget: 0` means no budget and `stallMinutes: 0` means never (`isUnlimitedLimit`, `isUnlimitedOrchestra`, `orchestraCeiling` in the contracts). Settings saved before it read exactly as they did; nothing is migrated. Any one number may be `0` on its own in a `custom` size. What each one unlocks:

| Number at `0` | Effect |
| --- | --- |
| `parallel` | No place to wait for: every started chat begins at once. A branch started with `at_once` still never holds more than that, at any depth. No place is kept for the person's chat, since nothing queues. |
| `depth` | A chat at any level is offered the tools and may start chats. |
| `total` | A start is never refused for the tree's size, the tree is never full, and «Concedi altre chat» is never asked. Shares and reserves are not computed: a `reserve` is granted whole. |
| `wakes` | Answers keep waking their starter; nothing is held with reason `wakes`. |

A budget, a paused chat, an account's own usage limit and `deliver: "person"` still hold what they hold: with every ceiling removed, the budget is the only thing that stops a tree by itself, so set one. When the person raises or unlocks a number while a tree is at work, it applies at once: queued chats start, a tree said full is full no more, and answers held at the wake limit are delivered.

`orchestra_catalog` says `"unlimited"` where a limit's number would be (`limit`, `you_may_start`, `set_aside_for_you`), never `0`, which an agent would read as none left. The pages receive `0` in `OrchestraTreeState` (`chats.limit`, `atOnce.limit`, `depth.limit`) and write nothing for it: no «34 di 0 chat».

In **Settings › Orchestra** the fifth tile replaces the Costellazione with the «Risonanza» scene (`apps/renderer/src/settings/ResonanceScene.tsx` over `resonanceEngine.ts` and `resonanceShaders.ts`, WebGL 2): Max's Costellazione opens into it when the tile is chosen there, and it is simply there when the page opens already on it. It is frameless and draggable to turn; choosing a finite size again plays the transition back into Max's Costellazione. It draws only while in sight, is one still frame under reduced motion, and gives everything back to the GPU when it leaves. Where WebGL 2 is not to be had a static picture stands in its place. The pill and the meter say there is no ceiling. Moving one of the hand-set sliders from «Senza limiti» gives the other three Max's numbers (`finiteOrchestraLimits`), so the size becomes `custom` with four real numbers.

## The model

| What | Where it lives |
| --- | --- |
| A started chat | A `Conversation` with `orchestra: OrchestraLink`: `parent`, `root` (the first chat of the tree), `depth`, the agent's `key`, `role`. |
| Each of its turns, seen by the starter | A `tool` row in the starter's chat with `activity: { kind: "agent", agentId, chat }`. The execution projection treats it as an agent: one execution per chat, one activation per turn. |
| What it is doing now | `ExecutionSummary.chat` (`ChatPresence`): state, last step, counts of subagents, background jobs and chats at work, `settled`, spend, failure. Composed by `Orchestra.decorate`; never stored. |
| What must survive a restart | On the started chat itself: `pending` (words it will start with), `live` (its current turn), `held` (it ended its turn but still waits for its own chats), `report` (how its last turn ended, until the starter has read it). |

There is no separate queue or effect table: each answer is kept on the chat that gave it, so one delivery that fails never blocks another. The code is `packages/core/src/orchestra.ts`, behind the narrow `OrchestraHost` interface of the engine; the MCP server is `packages/core/src/orchestra-mcp.ts`.

## The tools

The `cadrega_orchestra` MCP server runs on loopback with a per-session token bound to the conversation: the caller is whoever holds the token, never an argument. Claude and Codex pre-approve the tools; Grok, Antigravity, Meta Code and OpenCode treat them like any other MCP tool.

| Tool | What it does |
| --- | --- |
| `orchestra_catalog` | Providers with their models (id, efforts, `default_model`), whether a message reaches a chat inside its turn, usable accounts and their headroom when 25% or less is left, providers that cannot run and why, and the limits in force: places at once, chats in all (`used`, `limit`, `you_may_start`, `set_aside_for_you`), depth, budget. `query` searches the models. |
| `orchestra_start` | Starts one chat and returns at once. `key` names it (same key, same chat). Provider, model and effort default to the caller's; an invalid one is refused immediately with the valid ones. `context`: `prompt`, `history` (the starter's chat is attached for the history CLI) or `fork` (with `from`: a copy of another chat the caller started). `workspace`: `same` or `worktree` (clean HEAD worktree works with any `context`, including `prompt`/`history`, verified by manifest on every turn). Also `role` (soft-trimmed at word boundaries to ≤ 40 chars), `reserve`, `at_once`, `minutes` (1–600), `priority` (`high`/`low`), `budget`, `account`, and `detached` (a new chat of the person's own that reports to nobody). |
| `orchestra_send` | Writes to a started chat or to a score task not started yet (`score:task`), including remote tasks in a multi-device score. A finished, failed or stopped chat gets a new turn on the same provider, account and session; a working one receives the message inside its turn where the provider supports it (Claude, Codex), otherwise at its next turn. With `provider`, `model`, `effort` or `account` the chat goes on there, between turns only; the result says `runs_on` and `kept`. |
| `orchestra_wait` | Waits up to 45 seconds for chats, a score or a task, and returns answers and unread notes. Each answer reaches the agent once: either here or as a message, never both. Returns immediately when a waited chat asks the person something or sends an urgent note. |
| `orchestra_list` | The tree and the scores (paged within a 24 KiB UTF-8 wire budget): state, account, last step in plain words, times, spend, priority, budget, unread notes; with `answers` the final answers, with `tail` the last 1,500 characters a chat wrote. |
| `orchestra_stop` | Stops chats and everything under them, including their provider sessions and subagents; a score key stops its running tasks and cancels the rest. |
| `orchestra_score` | Declares a score: tasks with `needs`, optionally targeting paired Computers via `computer` over negotiated `peer.job.plan.*` verbs (`local → remote → local`). The core starts each task when what it needs has completed, distributes the 16,000-character upstream budget via water-filling with head/tail preservation and exact code-point `--offset` hints, skips dependants of a failed task (or stops everything with `on_failure: "stop"`), and tells the author once at the end (or per task with `tell: "each"`). |
| `orchestra_set` | Changes `priority`, `budget`, `minutes` or extends an active turn with `add_minutes` on chats or not-started tasks the caller owns. Without `of`, from the person's chat only, it sets or lowers the whole work's budget. |
| `orchestra_note` | For started chats at any depth: tells the starter something without ending the turn. `urgent` delivers it at once (at most three per turn). |
| `orchestra_answer` | Answers a started chat's question; offered only when `answers` is `starter`. |

Each result with chats still at work carries `next`, one sentence that is true in that state. The normal path is to end the turn: answers arrive as a message beginning `[Orchestra: ...]` that says it does not come from the person. A started chat's task arrives framed the same way.

## Life of a started chat

1. **Created** with its row in the starter and its words in `pending`.
2. **Queued** while `parallel` chats of the same tree are at work (never, for a place of the tree, when `parallel` is `0`). A chat inside `orchestra_wait` lends its place to the chats it waits for. Branches take turns for places (the branch holding fewest goes first), priorities apply within each level, and a branch started with `at_once` never holds more than that.
3. **Working**: `live` names the turn; its last step reaches the starter's summaries at most once a second.
4. **Held**: if it ends its turn while its own chats or score tasks are still pending, it has not finished. It is woken with their answers, and the turn that ends with nothing of its own at work is its answer.
5. **Reported**: `report` with status, times, queued time and `reason` (`person`, `starter`, `restart`, `score`, `time`, `fork`, `lost`). A turn of a Claude or Codex chat stays open while its session still runs background work (`lingers`); the starter's row says what it waits for.
6. **Read** once the answer reaches the starter's agent, from a wait, a list, or the message that wakes it.

A chat is **settled** only when it and everything under it has nothing left at work, whatever the outcome; `OrchestraTreeState.work` records when the whole tree started and ended. Stopping a parent that is idle stops all its chats, deepest first; stopping a parent while it works stops only its own turn (see [queue](../runtime/queue.md)). After a restart a chat cut mid-turn resumes by itself at most 3 times in 5 minutes, with a note asking it to check before repeating a step that changes something.

Failures are reported by class (`usage_limit`, `auth`, `rate_limit`, `transport`, `context_limit`, `provider`; see [limits](../providers/limits.md)) with what the starter can do. A failed chat never moves to another account or model by itself: the starter chooses to `send` again there, `send` with another provider/model/account, or fork it.

## Accounts

The core reads the person's accounts as `accounts.list` lists them. Usable accounts are enabled, connected and allowed for Orchestra (an API key only if the person allowed it). A named account must be usable. Without one, `accounts: "starter"` reuses the starter's account on the same provider; otherwise (`spread`) Cadrega picks the usable account with fewest chats of this tree at work, then fewest in all. An exhausted account is chosen only if all are, and the result says so. See [accounts](../providers/accounts.md).

## Budgets and priorities

- **Priorities.** `priority: "high" | "low"` (on start, a score task, or `orchestra_set`) orders a starter's queued chats and everything under them, at each level, without overtaking a branch a higher starter ranked first.
- **Spend.** Tokens, and dollars where the model's price is known, are read from the app's usage records (`orchestra-spent.ts`, `Ledger.spent`; see [usage](../providers/usage.md)), never estimated: per chat, per branch, per tree. The person's own chat does not count. With usage off (`CADREGA_USAGE=0`) or for providers whose records say nothing, spend is reported as unknown, never as 0.
- **Branch budget.** `budget` on start, on a score task or via `orchestra_set` gives dollars to a chat and what it starts. The chat is told at four fifths; past it the starter is told once (`overBudget`) and decides. Nothing stops by itself.
- **Work budget.** The person's: the `budget` setting, or a tree's own (`orchestra.budget { conversationId, budget }`; 0 means none, `null` returns to the setting), plus what the person allowed past it. The root agent may set one with `orchestra_set` (no `of`) when the person names an amount, only where none is in force or to lower it. Once reached, the root chat gets `orchestraOver`, no chat starts and no started chat opens a new turn; running turns go on. `orchestra.more { budget }` (or `{ chats }` for a full tree) lets the work continue.
- **Tree size.** A tree may start `total` chats plus what the person allowed (`orchestra.more { chats }`). Chats started by one parent share what it may still start equally, except those given a `reserve`. A full tree sets `orchestraFull` on the root chat.

Budgets are in dollars at API list prices, as the usage records are.

## Forks

`fork.create { orchestra: "copy" | "leave" }` decides what a fork does with the chats its source had started (default: the `forkChats` setting).

- **`copy`**: each started chat gets a resting copy under the fork (`link.copyOf`) at its last finished turn before the cut, with the same tree shape, keys, provider, model and account. A copy is never woken and its answer is already read; one that was at work at the cut is reported as stopped by the fork. Keys and original ids address the copies in the fork. Native sessions for the copies are prepared afterwards, one at a time, in a lane of their own. Scores are copied as ended.
- **`leave`**: nothing is copied; the fork's rows show the original chats as memories (`ChatPresence.elsewhere`) that open the original.

Forks made by Orchestra itself (`orchestra_start { context: "fork" }`) always leave. A fork the person makes of a started chat becomes the person's own chat and the root of a new tree. Durable goals (below) are remapped to the copies. See [forks](forks.md).

## Delivery to the person

When a started chat finishes, its answer normally wakes its starter (`deliver: "auto"`). Answers that finish together travel in one message (1.2 s after the last, at most 5 s after the first; 40 ms when nothing else works), each answer up to 12,000 characters and 36,000 per message; the rest is read with the history CLI ([history](../runtime/history.md)). In the starter's timeline each answer appears as a card of that chat ([timeline](../runtime/timeline.md)).

With **`deliver: "person"`** (Settings › Orchestra, "Consegna risposte" / answer delivery, choice "Quando scrivo io", when I write), answers for chats the person started directly are not delivered automatically: they wait, visibly, until the person writes in the chat (they travel as a note before the person's words) or presses **«Consegna ora»** (deliver now). Started chats deeper in a tree always deliver automatically to their starter.

Answers can also be held for other reasons. The core derives `Conversation.orchestraHeld` (`OrchestraHeld`: `count`, `since`, `reason`, optional `retryAt`) live whenever the record is published; it is never stored. Reasons:

| `reason` | Why answers wait |
| --- | --- |
| `paused` | The person pressed Stop on the chat (`orchestraPaused`). |
| `quota` | The chat's account hit a usage limit; delivery resumes after the reset (`retryAt`). |
| `failed` | The chat's last turn failed; transient failures (`transport`, `rate_limit`) are retried on the same account with backoff (5 s doubling, up to 60 s, 3 tries; `retryAt`). |
| `retry_failed` | Those retries ran out; held turns are released as provisional (`report.partial`). |
| `wakes` | The chat was woken `wakes` times since the person last wrote (never when `wakes` is `0`). |
| `budget` | The work's budget is reached. |
| `manual` | `deliver: "person"`. |
| `quiet` | Only reports of turns the person stopped. |

**The banner.** Above the composer (`apps/renderer/src/OrchestraBanner.tsx`, and natively `orchestra_banner` in `apps/shell/src/composer/above.rs`) a one-line strip shows the paused or held state with the count, the reason and the retry time, and offers:

- **«Consegna ora»** (deliver now): `orchestra.deliver { conversationId, turnId? }` delivers the held answers at once, clearing the pause and the wake count. Not offered while the chat works or when the reason is `budget`.
- **«Riprendi consegne»** (resume deliveries): `orchestra.resume` clears the pause and resumes pending deliveries and paused scores.
- **«Ferma anche le chat»** (stop the chats too): after a Stop, `orchestra.stopStarted` stops the started chats still at work, refused if the chat has moved on to a newer turn.

## Durable goals

`set_goals` on the `cadrega_turn` MCP server (beside `update_plan`, see [turn plan](turn-plan.md)) keeps a chat's multi-turn objective in `Conversation.work` (`ConversationWork`): a `goal` (≤ 400 characters), up to 20 `milestones` (`id`, `title`, status `pending`/`in_progress`/`completed`/`blocked`, `note`, and an optional `link` to an Orchestra chat by key or to a score task), up to 12 `decisions`, a revision `rev` and `updatedAt`. It is written by the core only.

- **Calls.** A full write (`goal`, `milestones`, `decisions`), incremental milestone changes (`update` by id), or `clear`. `expectedRevision` rejects stale writes and the error states the current revision and milestones. Validation happens before any change (`reduceWork` in `packages/core/src/turn-plan.ts`).
- **Who gets it.** All providers, on chats the person started and on started chats that may themselves start chats; not on leaf started chats, Bots or groups. It needs the certified app "Turn plan" on. A subagent's call is denied on Claude.
- **What it feeds** (`packages/core/src/work-compose.ts`): the Activity panel's goal section («Obiettivo»: `WorkBlock` in `apps/renderer/src/activity/sections.tsx`, and `work` in `apps/shell/src/panel/activity/card.rs` for the native card), with linked milestones showing the live state of their chat or score; a short read-only frame (≤ 420 characters) prepended to the tasks of started chats and score tasks; and a compact tree memory (≤ 1,400 characters) injected once when a chat binds to a fresh session after a provider or account switch. Goals survive turns, delegation and provider or account changes.

While a chat ends its turn to wait for its started chats, its turn plan is kept open as `ended: "waiting"` and closes when the work completes.

## Interrupt and send

A queued message can interrupt the running turn and be sent at once in the same session: `queue.send { mode: "interrupt_and_send", expectedRunId }`. The engine (`dispatchQueued` in `packages/core/src/engine.ts`) cancels the active run without pausing Orchestra deliveries, waits up to 15 s for it to close, then starts a new turn with the message and a short note telling the agent its previous turn was interrupted on purpose. If the run already changed (`expectedRunId` mismatch) or another interruption is in progress, nothing is cancelled; if the person presses Stop during the handoff or the previous turn does not close in time, nothing is sent. In every refusal the message stays in the queue.

It is offered on Antigravity and OpenCode runs (`Conversation.canInterruptAndSend`, set while such a run is active), while the run takes no steer, and only for a message targeting the same provider account. The queue row's button reads **«Interrompi e invia»** (interrupt and send) in `SteeringQueue.tsx` and in the native composer.

## Where the person sees it

- **Message cards** for what travels between chats (tasks, answers, notes): the other chat's provider mark with an arrow for sent or received, a head that opens that chat and a sheet that expands to the whole message. See [timeline](../runtime/timeline.md#the-card).
- **Timeline rows** for each started chat (provider logo, title, state words, failure reason, stalled time, over-budget, unread notes), and the wait line at the bottom of the directing chat with each chat's live subagents and jobs. Clicking a row opens the chat as a side chat; with ⌘ it comes to the front.
- **Sidebar indicator** on the root chat's row and the Orchestra menu: counts by state, spend against budget, a "for you" block for what only the person can unblock (questions, permissions, an account to reconnect, a reached budget, a full tree), then the tree, with finished chats folded per level.
- **Activity panel** Orchestra section and the Subagents tab, sharing the same model (`orchestraTree.ts`, `orchestraWords.ts`).
- **Questions** from any chat of the tree are collected on the root chat (`Conversation.orchestraAsks`) and shown above the composer with an «Apri» (open) action.
- **Browser pages** driven by started chats appear in the Picture-in-Picture deck of the chat in front (see [browser](browser.md)).
- Started chats are not sidebar rows until shown (`orchestra.show`) or detached (`orchestra.detach`); a detached chat becomes the person's own and reports to nobody.

Nothing polls: presence is pushed with the existing `executions` push (at most every 300 ms per chat, only on change), and at rest nothing runs.

## Verification

- Core suites: `packages/core/src/orchestra*.test.ts` (tree, finishing in levels, spend, forks, resume, settings patches, `orchestra-senza-limiti.test.ts` for the unlocked limits, `orchestra-v2.test.ts`, `orchestra-scale.integration.test.ts`, `orchestra-connect.integration.test.ts`), `packages/persistence/src/orchestra-plan-store.test.ts`, `packages/contracts/src/orchestra.test.ts` (the sizes and their patches), `work-goals.test.ts`, `interrupt-and-send.test.ts`.
- Benchmarks, live multi-provider and physical two-machine verification, and architecture invariants are documented in [Smart Continuity, Scale, and Multi-Device Orchestra](../runtime/continuity-and-scale.md).
- Smoke tests on the real core with the diagnostic provider: `node scripts/smoke-orchestra.mjs` and `node scripts/smoke-orchestra-spesa.mjs` (with `CADREGA_USAGE=demo`). The diagnostic provider understands words such as `orchestra 2 3`, `annidata`, `subagenti 2`, `processo 2`, `fallisce`, `domanda`, `permesso`, `spesa 0.40` and `budget 1.50` to build trees for tests; it is offered to agents only when named in `providers` or from a chat already on `demo`.

## Known limits

- Tool pre-approval exists for Claude and Codex only.
- Antigravity's spend is not read (its sessions cannot be found by id).
- A score task cannot yet name another task with `from`.
- The shell posts no system notification when a started chat asks something.
