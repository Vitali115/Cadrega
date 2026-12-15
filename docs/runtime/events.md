# Events, parts and subagents

Provider adapters translate each native protocol into one event contract that the journal, the client and the UI all consume. `TurnEmitter` in `packages/providers/src/types.ts` keeps item identity, parts and boundaries; each provider has its own normalizer, tested against fixtures. This page describes that contract, how tool images and chat media are kept, how agent lanes and sessions live, and how the journal is stored and compacted.

## Contract

An activity has a semantic kind, native references, an optional parent and lane, and ordered parts: text, reasoning, input, output, progress, diff, plan, error, summary and metadata. Arguments are never concatenated into the result, and stdout and stderr stay separate when the provider exposes them separately.

An `item.part` event names the item, the part, the operation (`append` or `replace`) and revisions. An identical result is not duplicated, an extended result appends only the suffix, and a correction replaces the part. Two equal but distinct deltas are both kept: deduplication uses identity and revisions, never text.

An item keeps the order of its first appearance. Only adjacent appends to the same part with contiguous revisions may be merged; replacements, metadata and terminal boundaries are barriers. Authoritative input and late summaries may enrich a completed result without reopening the activity.

## Provider coverage

| Provider | What the normalizer covers |
| --- | --- |
| Codex | Commands and file changes, MCP and dynamic-tool activity, plans, reasoning, compaction and native collaboration (subagents). |
| Claude Code | Reconciles streamed blocks with `assistant` snapshots, separates background Bash from agent tasks, and handles `AskUserQuestion` questionnaires. |
| Grok | ACP with correlated replay and cursors. See [Grok](../providers/grok.md). |
| Meta Code | MSP with paged gap recovery. See [Meta Code](../providers/meta.md). |
| Antigravity | Its own normalizer (`antigravity-normalizer.ts`). See [Antigravity](../providers/antigravity.md). |
| OpenCode | Its own normalizer (`opencode-normalizer.ts`): HTTP events of the root session and of the child sessions its `task` tool opens, with replay after a reconnection. See [OpenCode](../providers/opencode.md). |

Questions from every provider travel through the same `Questionnaire` contract. Cadrega's own turn plan (`cadrega_turn`, see [turn plan](../features/turn-plan.md)) is published by the core as a plan item shaped like Codex's; the raw tool call never enters the journal (`isTurnPlanTool`), and provider items are never modified. `Engine.observePlan` only reads them, picking the most recently created root plan item that holds a checklist.

Normalizers never invent stdout bytes a provider does not expose. Showing a tool's activity does not mean every executable request shape is implemented: unknown native requests fail explicitly.

## Images in tool results

Images returned by a tool are not turned into text. `keepResultImages` in `packages/providers/src/media.ts` recognises only documented shapes: Anthropic `source.base64` blocks, MCP/ACP `data` + `mimeType`, and OpenAI `input_image` / `image_url` data URLs. Each image goes into the attachment store and is linked to the activity as `detail.media`. A reference is an `Attachment` with width and height read from the header, an origin (`user` or `agent`) and an action (`read`, `created` or `generated`). The output keeps only the remaining text; images keep their order.

The reference is created immediately from the bytes; the file is written in the background and `/attachments/:id` serves it once present. The timeline reserves space from the declared dimensions, so an image never shifts the reading position. When an agent reads one of the person's attachments, the original id is kept. Codex `imageView` copies the file when it is viewed; `imageGeneration` uses the bytes of `result`, with `savedPath` as name and fallback. Neither bytes nor placeholders enter the journal. Without an attachment store the normalizer writes the output as text.

Limits: at most 32 images per activity (`MAX_ITEM_MEDIA`); only PNG, JPEG, GIF and WebP are shown. A result without keepable images keeps its plain output. The `images` scenario of the diagnostic provider exercises the real pipeline without a model.

## Chat media and the viewer

`media.list` returns a chat's images from the whole journal, not from the loaded window: the person's attachments and the `detail.media` of activities. Each image appears once; an attachment an agent re-reads stays the person's, marked `seen`. The client signals changes through `mediaRevision` without touching timeline cells. The same list feeds:

- the Media strip of the activity card (`apps/renderer/src/media/MediaSection.tsx`): four fixed slots, newest on the left, the fourth counting the rest;
- the Media tab of the workspace panel (`MediaTab.tsx`), with All / Mine / Agent filters and an in-panel detail view;
- the image viewer (`ImageViewer.tsx`, `image-viewer.css`), opened from chat attachments (`Attachments.tsx`) and from the Media strip.

The viewer supports zoom, open-with, save and close. While it is open, ⌘= ⌘− ⌘0 zoom the image rather than the app. The "Open with" application list comes from the native module `apps/desktop/native/openwith.mm`, built by `scripts/build.mjs`; without it only the default application is offered. Files are served to the viewer by id through the desktop process (`apps/desktop/media-files.ts`). See also [images](../features/images.md).

## Lanes and session lifetime

An agent execution keeps its own identity; each spawn or resume creates an activation. A spawn confirmation is not a terminal outcome, and frames from an earlier child turn never update a later activation. Child events carry their scope, are delivered only to readers of that lane, and are projected into independent windows.

A child's completion also produces a row in the caller's stream. Agents started together may share one UI row without losing their identities. A targeted stop records a request on the activation; the outcome remains whatever the provider reports.

Tool progress (Claude's `tool_progress`) updates an existing row and never opens one. While a foreground Agent call runs, Claude Code periodically sends a heartbeat (`heartbeat: true`, `tool_name` "Agent", `parent_tool_use_id` set to the call) with an id of the form `<call id>-heartbeat-N`. The heartbeat only feeds the elapsed time (`elapsedMs`) of the call's row; the progress text stays the agent's own (`task_progress`). Progress that matches no known row is dropped. With the parent idle, background agents and commands send `task_started`, `task_progress` and `task_notification` instead (fixtures in `packages/providers/src/fixtures/agents/claude-*-2026-11-16.json`).

Rows made of heartbeats that older journals may contain are read as nothing: not in the timeline (`Database.page`), not among executions (`ExecutionProjection.list`), and therefore not in the activity panel, the Subagents tab, the waiting row, presence counts or Orchestra counts. The rule lives in one place, `heartbeatRow` in `packages/persistence/src/executions.ts` (and its SQL twin `HEARTBEAT_ROW_SQL`): a `tool` row whose native id ends in `-heartbeat-<number>`, with no `input` and no task.

Executions and activations are identified per conversation, because a fork inherits its parent's agent ids and some providers reuse native ids. Every activation names its agent explicitly (`activity.agentId`), including the first. An outcome that arrives for an agent of an earlier turn (after a restart or a limit) updates its latest activation without opening a new one.

Codex and Claude can leave a session with live children or tasks after the parent answers. The core keeps that runtime, seeds known children into later turns and opens continuations when needed. A person's Stop ends only the turn and leaves the session to its live children (see [queue](queue.md)); a second Stop, a stop issued through Orchestra, an incompatible provider or policy change, and shutdown close the session explicitly. Grok and Meta follow their own protocol boundaries.

When a run closes, open items are completed without marking result-less tools as successful. An abandoned approval becomes interrupted, not denied by the person. Late callbacks stay bound to their run identity.

## Persistence and limits

Each part has its own projection; while streaming, SQLite updates only that part. The combined text used for search is materialised at completion and refreshed by late authoritative corrections. Migrations do not invent parts for old tools that stored combined text.

`TurnEmitter` enforces these limits and releases buffers of completed items:

| Limit | Value |
| --- | --- |
| Parts per item | 64 (`MAX_PARTS`) |
| Activities per run | 10,000 |
| Active text across a turn | 32 million UTF-16 units (`MAX_ACTIVE_TEXT`) |
| Text per item | 8 million (`MAX_ITEM_LENGTH`) |

The client applies separate presentation limits; see [timeline](timeline.md). Original text is always readable in pages with `cadrega-history show ITEM_ID --part PART_ID --offset N`, which returns the revision and `nextOffset` (see [history](history.md)).

## Journal folding

The journal of completed turns is rewritten with fewer events, much like Redis rewrites its append-only file: final projections, and everything read at a turn boundary, stay identical (`packages/persistence/src/fold.ts`).

- **Why.** Tool input streams in token by token, and the engine merges only what arrives in the same 32 ms flush (`mergePart` in `packages/core/src/engine.ts`). Most stored events are therefore tiny fragments inside a much larger envelope.
- **What it does.** A run of appends to the same part with consecutive revisions becomes one append at the last event of the run: texts joined, the first event's starting revision, and the last event's revision, `seq`, identity and time. This is the shape `mergePart` already produces, so the projector accepts it unchanged.
- **What is kept as is**, so that `rebuild()` projects the same rows:
  - every event that is not such an append, at its `seq`;
  - the first append of a part, because `item_parts.ord` is its `seq`;
  - appends while the part has no text yet (a subagent's prompt is the first text of its `input` part);
  - appends to a row the turn did not open (for example a late summary on an old row);
  - a run that crosses other events of its row (an update, a delta, the end, a replace), another context, or more text than `FOLD_TEXT` (262,144);
  - legacy schema-1 events, whose identity is their `seq`.
- **Which turns.** Only completed turns, found by `seq` range in `turns`, never one containing a fork cut (`lineage.cutoff`), and nothing while `event_ingress` has rows.
- **When.** The database worker folds between requests: slices of at most 15 ms every 40 ms while work remains, starting 10 s after launch and 5 s after each turn ends. `CADREGA_JOURNAL_FOLD=0` disables it (see [configuration](../configuration.md)). Each slice is a transaction; a slice interrupted by a crash is folded again, and a turn on which folding fails stays as it was. `journal_folds` records folded turns without a schema version, so an older engine reads a folded journal as is.
- **Space.** Removed rows leave free pages. New databases are created with `auto_vacuum=INCREMENTAL` and the worker returns pages after each slice (`incremental_vacuum`).

### Offline compaction

Older databases, including those with forks from before schema version 15 (which copied their source's journal under new ids), are brought to the current shape once, with Cadrega closed:

```
ELECTRON_RUN_AS_NODE=1 <Electron> dist/core/compact-database.mjs <data>/cadrega.sqlite [--check]
```

`packages/persistence/src/compact.ts`:

1. folds the journal in place;
2. on a clone, relinks old copy-forks (`relinkCopyForks`) and rebuilds the rows: copies are removed, each fork takes its original source and the end of the turn it was cut from as `base` (following copies of copies to the first source), events that named a copied row name the source row, and the fork's own edits to inherited rows stay its own (`item_overrides`);
3. checks that every chat shows exactly what it showed before (kind, title, state, reactions and parts of every row, in order, ids aside), keeping one fingerprint per chat; any difference aborts without replacing anything;
4. writes the clone with `VACUUM INTO`, checks the row count of every table and swaps it in.

The previous file stays beside it as `cadrega.before-compact.sqlite` until the person deletes it. `--check` stops after step 3. A fork that cannot be fully relinked, or whose turns change a copied row inside a turn, is left as is and the report says why.

## Verification

`packages/providers/src/normalization.test.ts` runs normalizer, database and client end to end and compares live, reopened and rebuilt state. `packages/persistence/src/fold.test.ts` folds a turn written by the database and checks that `rebuild()` yields the same rows, table by table. Native captures live in `packages/providers/src/fixtures/agents`; synthetic fixtures cover races, Unicode, late results, lanes and recovery. Client suites cover the work-log UI; native smoke tests are kept separate from the deterministic gate (see [verification](../verification.md)).
