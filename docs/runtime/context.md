# Session context

The context indicator in the composer shows how much of the model's context window the selected session uses: a 16 px ring with thresholds above 70% and at 100% or more, and a popover as wide as the composer. Every measurement carries its source, the time it was observed, the model and, when available, the compaction threshold. The component and styles are `apps/renderer/src/ContextUsage.tsx` and `design.css`.

## What the values mean

Every `context.updated` event belongs to a turn, a session binding, a generation and a native id. `measuredAt` is when Cadrega received the measurement; `seq` orders its persistence. `source` distinguishes provider-reported, estimated and unknown values. A measurement reports what the provider exposes; it does not prove what the model retained or understood.

| Provider | Numerator | Capacity | Breakdown |
| --- | --- | --- | --- |
| Codex | `thread/tokenUsage/updated.tokenUsage.last.totalTokens` of the latest request, for the active root thread and turn only | `modelContextWindow` reported by the protocol | Not available, shown as `—` |
| Claude Code (SDK) | `Query.getContextUsage().totalTokens` | `rawMaxTokens` | Top-level categories exposed by the SDK control call |

Codex's `total` is cumulative usage, not current context. Cache and reasoning tokens are already included in the native counters and are not added again. If `last` is missing it is not replaced with `total`. No capacity is ever inferred from a model's marketing name.

For Claude, `maxTokens` (the effective limit) and `autoCompactThreshold` are kept separately and never replace the nominal capacity `rawMaxTokens`. The mapped categories are System prompt, System tools, Memory files, Skills, MCP tools, Custom agents and Messages. Missing categories stay unknown; nested lists and `isDeferred` entries are not summed again. "Subagent definitions" describes definitions, not the consumption of child processes, and a child's compaction events do not invalidate the parent's report.

Claude's per-category numbers are provider estimates and may not add up to the total. The legend keeps the original numbers; if their sum exceeds the total, the bar uses the total alone and the popover flags the discrepancy. If the sum is lower, the unattributed remainder is shown in grey. Numbers are never rescaled to match.

## Continuity and refresh

- During a turn the indicator describes that turn's fixed selection. The model chosen in the composer for the next message does not change the active report.
- At rest, switching A → B → A restores each session's report. A previous measurement is labelled `Last report`, with its real model and time.
- An unconfirmed model change never reuses the previous model's report. The requested alias is kept alongside the observed model. For Claude, an omitted model and the SDK alias `default` are the same selection; other aliases are not guessed.
- Start and end of a root compaction invalidate the previous measurement. An asynchronous read started before the invalidation is discarded; a fresh valid observation is needed to fill the ring again.
- Context measurements and history CLI receipts are independent: reading chat B's history does not tell how much of it A retains, and contexts of A and B are never added together.

Claude's context is read at initialisation or resume, at response boundaries and after compaction, with at least five seconds between ordinary reads. Reads never block event iteration. Opening the popover sends `context.refresh`, which only refreshes a control channel that is already live; it never starts a provider or sends a prompt. Concurrent requests are coalesced. The final result requires a fresh read before the process closes.

A read waits at most 1.5 seconds. If a read is pending at the final boundary, the core waits for it and then for a new read, up to 3 seconds in total. A timed-out request keeps the slot busy until the control call returns, so unresolved SDK requests never pile up. Stop, cancellation and close disable late callbacks. If the control channel is unavailable, the last dated report or an "unreported" state remains.

The Claude prompt is sent through an asynchronous input that stays open until the final read: with a plain string prompt the SDK closes the query before the control response arrives (`Query closed before response received`). Keeping stdin open lets the control command answer without an extra model turn.

## Persistence and loading

SQLite migration v7 adds `context_snapshots`, a projection of the latest observation per binding. All observations and invalidations remain in the journal. The write transaction checks the active run, binding, generation, native session and, when present, native turn. Idempotent retries and rebuilds preserve the projection.

`timeline.page` also returns the current sessions (at most 32), the active turn regardless of which timeline page is loaded, and a read watermark. The client reconciles the stream received during loading and discards events older than the watermark; historical pages never roll the context back. A dedicated `Cell` updates the indicator without invalidating timeline layout or text.

## Modules

- Contract: [`packages/contracts/src/context.ts`](../../packages/contracts/src/context.ts)
- Measurement and bounded control reads: [`packages/providers/src/context.ts`](../../packages/providers/src/context.ts)
- Projection: [`packages/persistence/src/database.ts`](../../packages/persistence/src/database.ts)
- Client selection: [`packages/client/src/context.ts`](../../packages/client/src/context.ts)
- Component: [`apps/renderer/src/ContextUsage.tsx`](../../apps/renderer/src/ContextUsage.tsx)

## Verification

`packages/providers/src/context.test.ts`, `packages/client/src/context.test.ts` and the engine tests cover normalisation, invalidation and per-session selection. `smoke:native` checks provider switching with real accounts; its counts depend on the session and are not UI benchmarks.
