# Provider limits and failed turns

A provider limit ends the attempt as a `failed` turn. The turn keeps the reason (`Turn.failure`, contract in `packages/contracts/src/failure.ts`) and, when the provider confirmed one, its native boundary (`Turn.checkpoint`), so the chat can be resumed or forked from there. A fork does not reset the account's quota. This page also covers the size limits on provider frames and on the journal, which can end a turn on their own.

## Classification

`ProviderFailure` (`packages/providers/src/failure.ts`) carries the class, the provider's message, the native code, the exhausted windows, `resetAt` (epoch ms) and the evidence: `structured` when read from native fields, `text` when the reset time was parsed from the message.

| Class | Meaning |
|---|---|
| `usage_limit` | The account's quota is exhausted until it resets |
| `rate_limit` | Transient throttling or overload; a retry can work |
| `context_limit` | The conversation no longer fits the model's window |
| `auth` | Sign-in, billing or account state |
| `transport` | The connection to the provider broke |
| `provider` | Any other reported error |

**Claude.** A failure is `usage_limit` when a 429 (`api_error_status`, or `assistant.error = rate_limit`) comes with quota evidence: a `rejected` window in the session's latest `rate_limit_event` with no overage in use, or the CLI's synthetic message (`<synthetic>`), which the CLI builds only from quota headers. This mirrors the CLI's own rule. `allowed_warning` and a window covered by overage do not stop the turn. `resetAt` is the latest reset among the exhausted windows (all of them must reset); without windows it is parsed from text such as «resets 1:20am (Europe/Rome)». `prompt_too_long` and `blocking_limit` mean the context window.

**Codex.** `usageLimitExceeded` is the quota. `rateLimitExceeded` or a 429 counts as quota only with a window at 100 % or a `rateLimitReachedType`. `account/rateLimits/updated` snapshots are partial and merged per `limitId`. When no window is exhausted, the reset comes from text such as «try again at 6:16 PM», in the app-server's local time.

## One failure card

Claude's synthetic quota message does not become an assistant reply, and a Codex main-thread `error` with `willRetry: false` does not become a separate notice. The failure card says it once, with a title per class («Usage limit reached») and the reset time. An `error` with `willRetry: true` is shown as «Retrying» and fails nothing. The resume button shows when the limit resets but does not block: the account can be switched or topped up.

## Boundary of a failed turn

A failed turn keeps a checkpoint only if the provider confirms it at the moment of failure; a cursor seen earlier in the same turn can lag behind its end.

- Claude: the last main-thread assistant message with no pending tool call, typically the synthetic limit message.
- Codex: the failed native turn; `thread/fork` cuts exactly there.
- An unclassified error (process died, stream closed) leaves no checkpoint, and neither does an interrupted turn.

## Agents at the moment of the limit

When a turn fails the session closes, and agents still running are marked `unobserved`. The same happens after an app restart or a core crash (`recover()`). On resume the CLI reports their outcome; that outcome updates the last saved activation (`TurnEmitter.adopt`) and adds the caller's "work finished" row, without a new "work started" row.

Claude Code reports that outcome before answering: a `task_notification` with `stopped` for each lost agent, then an empty turn of its own (`result` with `num_turns` 0 and no model call), and only then the turn that answers the message. That empty `result` does not close the user's turn: the adapter waits for the next turn in the same run, as for an unread steer, for up to 20 seconds. If no answer arrives, the turn ends **interrupted** (not completed) with a plain «Nessuna risposta» ("No answer") notice; the message is kept and Resume sends it again.

## Continuations and kept sessions

A continuation is the turn of a session kept alive after its turn ended (see [queue](../runtime/queue.md)); it cannot exist without that session.

- The core attaches a turn to a kept session only by the key it computed itself when it kept the session, never by the key the session reports about itself. That key includes the permission mode the session runs with.
- If the session went away while the continuation was opening, the turn does not call the provider: it says «Lavoro in background perso» ("background work lost") once and ends interrupted, not failed. «Ripresa automatica» ("automatic resume") is shown only when the session is actually there.
- A continuation runs with the permissions the chat shows now, never wider. If the user narrowed them after a Stop, the live session adopts them when it can (Claude narrows its mode with `setPermissionMode`; never towards Full access unless it started there, never towards Auto). Otherwise the session closes before anything runs, and the chat says once that background work was lost because permissions changed.
- A user turn handed a kept session that exits while the turn is being prepared goes on with a fresh session, with the tokens and account it had taken.
- A continuation waits until the turn that kept the session has reported its outcome to [Orchestra](../features/orchestra.md).

### Stops

- The user's **Stop** on a chat stops only the turn: agents keep working and their outcome reopens the chat in the same session. A second Stop closes the session.
- A stop through Orchestra (`orchestra_stop`, `orchestra.stop`, a score, the time limit, or the user stopping the chat that started others) also closes the session and the agents it was running, marked `stopped`, even when the chat has no open turn. The chat does not resume by itself; the next message opens a new session.
- A stop that arrives while a continuation is being prepared closes the session that turn was about to take.

## Provider frames

Codex's `thread/resume` and `thread/fork` are requested with `excludeTurns: true`: Cadrega reads none of the returned turns, and a long thread's full answer can otherwise be tens of megabytes on one line. The fork takes its last turn from the response if an older CLI still includes it, otherwise from `thread/turns/list`. ACP has no such giant response: `session/load` replays a session one update per line.

The JSON-RPC reader (`packages/providers/src/json-rpc.ts`) keeps incoming chunks as bytes, searches for the line end only in new bytes and decodes each line once, so reading is linear in line length.

| Limit | Value | Triggered by | Effect |
|---|---|---|---|
| Provider line (`MAX_FRAME_BYTES`) | 16 MiB, in bytes, excluding the CR of a CRLF | A longer JSON-RPC line | The line is read past without being kept: a streaming scanner follows strings, escapes and nesting and keeps only the top-level `id` and `method` tokens (up to 256 bytes each). A response fails only the request whose `id` it carries (`ProviderFrameTooLarge`: method, size, limit). A provider request gets an error reply. A notification is dropped and reported (`onOversized`; in a Codex turn, a notice). Anything that cannot be identified exactly is dropped and reported; nothing fails by guesswork. |
| Outbound queue to the provider | 64 MiB, 128 pending requests | Writes the provider does not read | That request is refused; the channel stays open |
| Buffer between turns (Codex, Claude) | 4000 frames or 8,000,000 characters | Background work no turn is reading | Halfway, a turn is requested; beyond the limit the session closes and the next message resumes |
| Item (`MAX_ITEM_LENGTH`) | 8,000,000 characters | A longer item | The turn fails, once |
| Active text of a turn (`MAX_ACTIVE_TEXT`) | 32,000,000 characters | All open text of the turn | The turn fails, once |
| Journal backlog (`CHAT_PENDING_BYTES`) | 4,000,000 bytes per chat, plus up to `MAX_ACTIVE_TEXT` characters of continued parts | Events of one chat the archive has not yet written | Only that chat's turn fails, once («Output exceeded the 4 MB pending this chat may have for the archive»); other chats are unaffected and the next turn starts clean |
| Events of a not-yet-linked Codex agent | 256 frames or 1 MB | A subagent emitting before the row that links it arrives | Further frames are dropped and reported once; the turn continues |

One line limit applies to every frame kind: a notification carries at most one item, and the largest legitimate item is an inline image; a resume response without turns is small; and a line of that size is held once as bytes and once as text and parsed on the core's single event loop, which serves every chat.

The journal backlog is counted per chat. An addition that continues an already-accepted part (the rest of the same write or stream) is counted separately, in characters, up to `MAX_ACTIVE_TEXT`, so an item the item limit allows always fits. A long-stalled archive fails the writing chat's turn once, with memory bounded per chat. Journal rules are unchanged: a rejected event leaves nothing behind and a group is written whole.

### Unreadable sessions

If a resume is still too large to read (a CLI that ignores `excludeTurns`), the chat does not stay stuck:

1. The Codex session asks the core through `ProviderContext.sessionUnreadable`, once per turn and only for that typed error; every other resume refusal stays as it is.
2. The core supplies the instruction for a fresh session: native sequence 0, and either "read the earlier turns with the history CLI" or a note that history is off.
3. The new thread starts on the same process, which survived the oversized line.
4. The switch takes effect only when the provider reports the new session id. The core then opens the next generation of the chat's binding for that provider and shows «Sessione nuova» ("new session") once. If the new thread fails to start, the previous binding stays, the failed turn remains resumable and nothing is shown.

A chat started from Orchestra reports to its starter that it finished "in a fresh session" rather than failed, and whether that session reads the earlier turns (`OrchestraReport.freshSession`).

## Not implemented

Automatic resume at the reset time is not implemented. `resetAt` is persisted on the turn and on the conversation (`Conversation.resume.failure`) so it can be added later.

## Verification

| Area | Tests |
|---|---|
| Classification | `packages/providers/src/failure.test.ts` (real Claude synthetic 429 and Codex frames) |
| Adapters, single card, checkpoint | `claude.test.ts`, `codex.test.ts` (providers), `engine.test.ts` (core); `claude.test.ts` also covers resume with lost agents, unanswered messages and closed sessions |
| Kept sessions | `packages/core/src/sessione-tenuta.test.ts`: stops by the user and by Orchestra, continuation without a session, narrowed permissions, stop during preparation, budgets |
| Fork boundary | `packages/persistence/src/fork-agents.test.ts`, `packages/providers/src/fork-codex.test.ts` |
| Frames | `json-rpc-frames.test.ts` (one byte under and over the limit, multibyte characters split across chunks, linear-time reading, oversized notifications and requests, trailing `id`), `codex-session-resume.test.ts`, `acp-load-frames.test.ts`, `codex-normalizer.test.ts` |
| Unreadable sessions | `packages/core/src/sessione-illeggibile.test.ts` |
| Journal backlog | `packages/core/src/coda-diario.test.ts` |

Native smokes, gated by `CADREGA_NATIVE_SMOKE=1`: `scripts/smoke-restart-agents.mjs` kills the core while a subagent works, restarts it and checks that the next message is answered in its own turn; `scripts/smoke-sessions-real.mjs` runs the same for Codex and Claude, plus the user's Stop, automatic resume in ordinary, started and fast chats, and Orchestra's stop. CLI frames are written to `.test-data/reports`.
