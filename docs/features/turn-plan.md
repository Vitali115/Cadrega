# Turn plan

While it works, the agent of a chat keeps a short list of steps: which ones there are, which one is in progress, which are done, until the turn ends. The person follows it above the live row of the timeline, or in the Activity panel's "Piano" (plan) group if they move it there, never in both. In this version Cadrega's own list is offered to Claude (and the diagnostic provider); other providers show their own native plan, which the panel reads the same way. The same MCP server also carries `set_goals`, the durable multi-turn goals described in [Orchestra](orchestra.md#durable-goals).

## Contract

- **Server and tool.** A built-in core MCP server, `cadrega_turn`, with `update_plan` (`packages/core/src/turn-plan.ts`). Fields: `items` (the whole list in order, each step `{content, status}` with `pending` | `in_progress` | `completed`), `advance: true`, `done: [n…]`, `start: n` (1-based). The tool is read-only (`readOnlyHint`): it changes no file, command or service, only what Cadrega shows, so it also runs in plan mode.
- **Reducer** (`reducePlan`). `items` replaces the list: 1 to 12 steps (`TURN_PLAN_MAX_STEPS`), empty steps dropped, words cut at 200 characters. Otherwise `done`, then `start`, then `advance` apply. `advance` completes the first step in progress and starts the first pending one after it (or before it, if none follows); with nothing in progress it starts the first pending step. `items` together with incremental fields: the list wins and the answer says the rest was not applied. Out-of-range or non-integer indexes are refused. Everything is validated before the state changes. An unknown field (for example `steps`) gets a hint about where the list goes.
- **Answers** are short confirmations: "Plan shown (5 steps).", "Plan updated: step 2 of 5 is in progress.", "Plan updated: all 3 steps are done.", or, without a list, "There is no list yet in this turn: send the whole plan first…".
- **A call belongs to the run it was made in; a retry is the same call.** A call is identified by Claude Code's tool-use id (`_meta["claudecode/toolUseId"]`) and always by its MCP request: the server keeps Streamable HTTP sessions (`Mcp-Session-Id`), and the key is session plus JSON-RPC id, including the id's type, with long ids hashed whole. The core remembers, per chat, each identity with its answer while the session that could resend it lives (`planCalls`, at most 500), so the same call gets the same answer and changes nothing again. It also remembers in which run each tool use appeared (`planRuns`): a call whose row appeared in an earlier run is refused. A call cancelled by its own request is never applied. A call with no run at work in the chat changes nothing and says so.
- **Subagents.** Claude's session registers a `PreToolUse` hook on the tool (`turnPlanHook` in `packages/providers/src/claude-session.ts`). Claude Code passes `agent_id` only for subagent calls: the main thread's call is allowed without asking the person, in every permission mode; a subagent's call is denied ("This list belongs to the chat's main agent…") and never reaches the server. An older CLI that does not pass `agent_id` would let a subagent's call through.
- **A plan belongs to one run and closes with it.** A new run starts without a list. At a regular end the step in progress becomes completed (in place); pending steps stay pending: the core never completes a step the model did not start. The list closes with the run's final outcome (`TurnPlan.ended`). Interrupted or failed: left as it was. A run that has answered but still waits for its own background work stays open and accepts updates. A run that ends to wait for its Orchestra chats keeps the list as `ended: "waiting"` until that work completes. A fork starts without the source chat's list.
- **Who calls** is whoever holds the token the core issues with the provider session (`turnMcp.issue`); it dies with that session. The session bridge (`packages/providers/src/session-mcp.ts`) passes `Mcp-Session-Id` through and forwards `DELETE`.

## Cadrega's list and the providers' lists

Provider items are never altered: what a provider's normalizer emits reaches the journal unchanged. The only thing kept out of the transcript is the raw call of Cadrega's own tool (`isTurnPlanTool`, and `isTurnGoalsTool` for `set_goals`), recognized by its exact name for that provider (`mcp__cadrega_turn__update_plan` for Claude), and only in a session that was given the tool. An `update_plan` from any other server keeps its row.

Cadrega's list is published as the run's plan item, in the shape of Codex's native plan: a `tool` item "Plan" with `activity { kind: "plan", scope: "turn", planActionable: false }` and a JSON `plan` part `{ steps: [{content, status}] }`, updated in place. If a provider's plan item was created after it, the next update is a new item, so the newest item is always the latest list.

**The record is a read-only derivation** (`Engine.observePlan`): the root plan item created last that contains a list (not actionable, not a subagent's), with its latest content. This is the same rule as the timeline checklist (`latestChecklist` in `packages/client/src/work-log.ts`, `latest_checklist` in `crates/transcript/src/work_log.rs`), so the panel and the timeline show the same list by construction. The reader (`turnPlanSteps`) keeps every step; the record keeps at most 100 steps around the current one (`turnPlanWindow`, with `offset` and `total`) and 300 characters per step.

While the run is open the list is live state, pushed to every window as a `conversation` update outside the journal, without touching `updatedAt` or the read mark; an open list is never stored. What is stored is the list as it stands at the run's end, so after a restart a stopped or failed run still reads "stopped at N of M". A run cut by a core crash loses the list; the transcript still has its items.

## Providers

- **Claude** receives `cadrega_turn` through the session bridge like the other built-in MCP servers, without a permission prompt and always loaded (`alwaysLoad: true` and `_meta["anthropic/alwaysLoad"]`, so the tool is not deferred behind tool search), with the subagent hook. While the tool is on, Claude's own `TodoWrite`, `TaskCreate`, `TaskUpdate`, `TaskList` and `TaskGet` are disallowed, so there is a single list. Plan mode stays available.
- **The diagnostic provider** receives it as well.
- **Codex, Grok, Antigravity, Meta Code and OpenCode** do not receive `update_plan` in this version; they show their own list. The set is one constant, `TURN_PROVIDERS` in `packages/contracts/src/turn-plan.ts`. Offering the tool to another provider needs its exact raw call name, a way to tell a subagent's call apart before it runs, its route through the session bridge, and its name in the instruction. All providers may receive `set_goals` on the same server.
- **Bots and group chats** do not receive the server.

## Instruction

`turnPlanInstruction(provider)` is under 190 words (a test enforces it) and is added only when the session really has the tool. It says what the list is and where the person follows it; when a request needs one (editing files or running more than one command, not conversation or a single-command answer); that the first call goes in the same message as the turn's first tool call, with the whole list and the starting step `in_progress`; that `advance` goes beside the call that starts the next step, never in a message of its own; that several steps done in one message are marked together (`{"done": [2, 3], "start": 4}`); that a changed plan resends the whole list; that writing the answer is not a step; and that steps are short imperative phrases in the person's language, not repeated in the answer.

## Switch

The plan is the certified app **"plan"** ("Turn plan", `off: "agents"`, in `CERTIFIED_APPS`, `packages/contracts/src/apps.ts`), checked as `appOn("plan")` in the engine. It is on by default and switched off from its row in the Cadrega card of **Settings › Connect** (`apps/renderer/src/store/WalletScreen.tsx`); Settings search finds it as "Turn plan". A session keeps the apps it started with: switching does not close a session with live work and applies from the chat's next session. When off, a new session has neither the tool nor the instruction; the panel still shows the provider's own list.

## Panel

`apps/renderer/src/PlanSection.tsx`, the "Piano" group of `ActivityCard`, used by the docked panel, the popover and the native shell's Activity surface.

- Header: "Piano · 2 di 5" (the step in progress, otherwise the first to do, counted on the whole list). Collapsible like the other sections.
- One row per step: a mark and up to two lines of text, the full text in the tooltip. Done: ring with a check, quiet text. In progress: ring with three dots and the timeline's working shimmer, which stops when the run rests or the tab is parked. Pending: dashed ring, secondary text.
- Open run: follows every update. Regular end: the group fades out (240 ms; immediately with reduced motion). Stopped or failed run: the group stays, frozen, "Piano · fermo a 3 di 5" (stopped at 3 of 5), until the chat's next run. Waiting for Orchestra work: "in attesa · 3 di 5" (waiting). No plan: no group.

## Placement

The plan is shown in one place only, chosen for all chats in `Appearance.planPlacement` (`"chat" | "panel"`, default `"chat"`; `apps/renderer/src/planPlacement.ts`).

- **`"chat"`**: above the live row in the Reasoning and Detailed views; the panel has no plan group. In the Compact view the list stays in the work log's fold.
- **`"panel"`**: in the chat's Activity panel while it is pinned open; when the panel is closed the plan returns to the chat (a working plan is never hidden).
- **Arrows**: hovering the card in the chat shows "→" ("Sposta nel Riepilogo", move to the summary), which selects `"panel"` and opens the panel; in the panel "←" ("Riporta in chat", back to the chat) selects `"chat"`.
- **Rendering**: in the chat the native timeline draws the card (`run_footer` / `checklist_card` in `apps/shell/src/timeline/worklog/rows.rs`), and the web build draws `Checklist` in `TranscriptFlow.tsx`. Pages of a paired Computer keep the plan in the chat, without arrows. The card is a veiled sheet (`.plan-veil` in `plan-marks.css`, natively `WorkLook::checklist`), and the marks are one family (`PlanMark.tsx`, icons `planPending`, `planRunning`, `planDone`, `planFailed`).

## Diagnostic command

With the diagnostic provider (`CADREGA_DEMO=1`) a plan is driven through the real tool, each call beside a line of work (`planDemo` in `packages/providers/src/demo.ts`):

- `piano 5 20`: five steps in about twenty seconds, including a mid-way replan, an out-of-order update and a regular end.
- `piano 5 20 ferma`: stops at step 3 and waits for the person's Stop.
- `piano 5 20 fallisce`: fails at step 3.
- `piano 5 20 lascia`: ends regularly at step 3 with steps left to do.
- `piano 5 20 attesa`: answers at step 3, then waits for its own background command before ending.

Steps 3 to 12, seconds 3 to 600. With the app off it answers that `cadrega_turn` is not there.

## Tests

- `packages/core/src/turn-plan.test.ts`: the reducer, validation, combined fields, end rule, record window, raw call names, call identity, instruction and schema, the real server.
- `packages/core/src/turn-plan-journal.test.ts`: provider items reach the journal unchanged with the app on and off (reference in `packages/core/src/fixtures/turn-plan-native-journal.json`).
- `packages/core/src/turn-plan-races.test.ts` (with `turn-plan.harness.ts`): run ownership, retries, cancellation, interleaving with provider plans, end rules, `DELETE` through the bridge.
- `packages/core/src/turn-plan-engine.test.ts`: the tool inside the engine with synthetic adapters, the switch and kept sessions, the diagnostic command.
- `packages/core/src/work-goals.test.ts`: `set_goals`.
- `packages/providers/src/provider-turn-mcp.test.ts`: Claude through the bridge, always loaded, without its to-do tools, with the subagent hook.
- `apps/renderer/src/planSection.test.tsx`: the group's states.
- `scripts/smoke-piano.mjs` (never in the suite): real Claude turns on a fresh data folder over six fixed requests, measuring whether and when a list appears and how it is kept. It needs a claude.ai subscription login, never an API key:

  ```
  pnpm build && CADREGA_NATIVE_SMOKE=1 node scripts/smoke-piano.mjs [report.json] haiku opus [--only indagine,steer] [--claude-home <profile folder>]
  ```
