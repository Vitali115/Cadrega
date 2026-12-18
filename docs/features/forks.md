# Checkpoints and forks

Every turn records a workspace baseline before the provider starts and a final checkpoint when it ends; a fork creates an independent conversation from the end of any recorded turn. The fork shares the parent's history instead of copying it, prepares its own native provider session, and optionally gets a separate Git worktree restored to that turn's files.

## Checkpoints

The baseline is captured before the provider runs and the final checkpoint at the end of the turn, including after Stop or an error. Changes that existed before the turn are not counted as the turn's work, and a commit made during the turn does not reset its diff. Binary files and unknown counts stay distinct from zero. When the final checkpoint is missing, the summary says the data is incomplete.

Several conversations can work in the same worktree: they share one watcher, keep independent baselines and record overlaps in `sharedWith`. A diff is an observation of the filesystem, not proof of who wrote the files. Review surfaces read these diffs through the [review and files service](review-files.md).

## Destinations

The fork dialog, opened from a turn or from the chat menus («Crea fork» / «Crea un fork», "create a fork"), offers two destinations:

- **`current`** keeps the current folder, files and branch. Native forks require a valid checkpoint, but neither Git nor a restorable file checkpoint.
- **`worktree`** creates a separate branch and worktree in the data directory and restores files and staging to the checkpoint, without changing the parent's HEAD, branch or index. Untracked files remain untracked in the child. It requires a complete checkpoint.

A failed turn can also be a fork point if the provider confirmed where it stopped (see [provider limits](../providers/limits.md)); otherwise the button is disabled and says why. Repositories without commits use `head: null` and an orphan destination, adding no visible commits to the parent. Checkpoints that failed in the past cannot be reconstructed from current files.

## Shared history

The child reads the parent's history rather than copying it. The journal is append-only, so everything the parent wrote up to the cut is immutable. The fork records `base: { conversationId, cutoff }` in the `lineage` table, fixed at creation. Every read (pages, agent lanes, search, the history CLI, media, turns, file and agent summaries) merges the child's own rows with those of its base chain, each up to its own cutoff. Creating a fork writes three events regardless of the chat's length. A fork cut at an inherited turn reads directly from the turn's owner, so chains do not grow longer than necessary.

- **Inherited rows** appear as the child's own: same ID, the child's `conversationId`, turns without the parent's native session. Actions the child takes on them (reactions, for example) go to `item_overrides` and never touch the parent.
- **Late changes.** When a row changes after its turn ended, the previous version is first saved in `item_versions` (valid from `seq` to `seq_to`), so forks cut at that point read the version they saw. For rows changed before versions existed, the fork replays only those rows' events in a savepoint. If the replay fails, the fork falls back to the stepwise copy described below.
- **Integrity.** SQLite triggers from `guardLineage` refuse to delete a base conversation, its events and rows up to the cut, its versions, or to move or remove a live fork's lineage. Only a rebuild lifts the triggers, inside its own transaction.
- **Schema.** Shared forks require schema version 15, which earlier builds refuse. Before the first migration to it, the database and its WAL are cloned beside it as `cadrega.v14.sqlite` (`cp -c` on APFS, a reflink on Linux; no full copy is made where cloning is unavailable). The clone stays until it is deleted.
- **Not inherited:** outbox, approvals and context measurements. Context stays unknown until a new native observation.

Agents keep their identity in the child: executions and activations are keyed per conversation, so a child event never touches the parent's summary. An agent still running at the cut appears as `unobserved` with `resolution: "fork"`; the child inherits its history, not its process or controls. Chats the agent started through Orchestra either come along as idle copies or stay with the original; see [Orchestra](orchestra.md).

## Family and title

Each fork records `forkOf` (the chat it was created from) and `forkRoot` (the first, non-fork chat of the family); a fork of a fork inherits its origin's `forkRoot`. The sidebar groups families with these fields: in Projects a family is a deck of cards (see [transcript and sidebar](transcript-and-sidebar.md)); in Activity a fork is an ordinary row.

The title is the origin's title without previous fork suffixes, followed by "(fork)" for the family's first fork and "(fork N)" for the others, archived ones included.

## Providers

Each provider present at the cut prepares an independent session from its last included checkpoint, including that of a failed turn. Native preparation runs in a worker (`packages/providers/src/fork*.ts`):

| Provider | Method |
| --- | --- |
| Codex | `thread/fork` with boundary verification; the newest turn is read with `thread/turns/list` when the response no longer lists turns. Account identity is preserved. |
| Claude | `forkSession` with UUID and prefix verification. After a compaction, an earlier message is verified by reading the session as it was at that message from an in-memory store. With a different folder only the new SDK transcript is moved, never the source. |
| Grok, Meta | Dedicated preparers (`grok-fork.ts`, `meta-fork.ts`). Meta refuses a different worktree and unsupported historical boundaries. |
| [OpenCode](../providers/opencode.md) | `POST /session/:id/fork` on a short-lived server in the source's folder, at the turn's last assistant message. The copy is checked message by message; a session still working is refused. |
| [Mistral Vibe](../providers/mistral.md) | `session/fork` on a short-lived `vibe-acp` in the source's folder, cut at the person's message that opened the checkpoint's turn (`_meta.messageId`). The copy is loaded back and its turns counted; a copy that is not the one asked for is deleted. Both sessions are closed before the process ends. |
| [Antigravity](../providers/antigravity.md) | No ACP fork to a selected turn: the UI declares a history transfer. The journal up to the cutoff is copied, a new native session starts, and the model is told to read history with the history CLI. Internal context and subagent processes are not transferred. |

There is no fallback to the most recent turn and no transcript injection to fake a fork.

## Preparation and recovery

`packages/core/src/forks.ts` persists the phases `preparing → history_ready → workspace_ready → native_ready → ready`. A retry with the same request ID reuses the prepared IDs and does not restore an already completed destination again. After a crash it verifies tree, staging, HEAD and branch before adopting a destination; a partial or modified destination requires inspection. A chat still being prepared cannot start turns.

The fallback copy proceeds in steps of about 250 ms, each a transaction that saves its own cursor (`history`: events read up to `through`, `copied` of `total`), so other chats' requests run in between. The fork appears in the sidebar from the first step; its panel shows the phase, the share copied and an estimated time. «Riprendi la preparazione» ("resume preparation") appears only when the fork failed or has made no progress for 30 s. On restart, `recover()` leaves a half-finished copy's turns, rows and checkpoints open; they close as the copy continues.

Responsibilities: `persistence` rebuilds the journal prefix, `workspace` captures and restores files, `providers/src/fork*` prepares native sessions, the core coordinates the operation and the UI shows state and retry. How a fork's success or failure is announced is described in [gestures and notices](gestures-and-notices.md).

## Tests

`packages/persistence/src/fork.test.ts`, `packages/core/src/forks.test.ts`, `fork-door.test.ts`, `fork-outcome.test.ts`, `packages/workspace/src/workspace.test.ts` and the provider fork suites cover replay, isolation, restore and failure recovery. Native smokes are opt-in: `pnpm smoke:fork` and `node scripts/smoke-fork-destinations.mjs`, both with `CADREGA_NATIVE_SMOKE=1`.
