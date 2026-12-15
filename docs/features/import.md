# Importing Codex chats

Chats from the Codex/ChatGPT app on this computer can be imported as Cadrega chats: their whole history appears in the timeline, is searchable and readable with the history CLI, and lands in the project of its folder. An imported chat can be continued with Codex from the thread's native memory (via a native fork), or with any provider from Cadrega's history. The app's copy-link format is `codex://threads/<id>`. Import reads Codex's files only and never writes to the Codex home. Setting `CADREGA_IMPORT=0` disables the feature entirely (see [Configuration](../configuration.md)).

## Architecture

Two separate halves in `packages/core/src/import/`:

- **The source** (`source.ts`; currently only `codex/`) knows how to read one app: it lists threads (title, dates, folder, size, origin, archived, subagent), streams a thread turn by turn, and rewrites it through its provider's normalizer.
- **The importer** (`importer.ts`) is the same for every source: it writes turns to the journal, chooses the project, moves chats when their project appears, runs batches, and serves the commands, the agent tool and the Settings page.

Another app (for example Claude Code sessions) would be a new source next to `codex/`, registered in `createImporter` (`index.ts`).

The homes searched are the enabled Codex account homes.

## Reading Codex's files

History comes from Codex's files, never from its app-server, which writes logs and state when started on a home. An import must leave `~/.codex` byte-for-byte unchanged.

- **Inside the home only.** Only regular files reached without following links are read, including the top folders (`sessions`, `archived_sessions`); a link named like a rollout or a linked folder could lead outside the home. The home itself may be an alias. `history_base` resolves only among rollouts found this way.
- **Thread list.** From the `threads` table of the newest `state_<n>.sqlite` (for example `state_5.sqlite`), read from a copy (a WAL database opened in place writes its `-shm` even read-only). On APFS the copy is a clone; it is refreshed only when the database changed, retried up to three times if it changes during the copy, then the importer falls back to rollouts alone. Missing columns in older schemas are treated as unknown, not empty. The table is joined with `rollout-*.jsonl[.zst]` files found under `sessions/` and `archived_sessions/`. Names come from `session_index.jsonl`, then `name` and `title`. A thread missing from the table is described from its first `session_meta` record.
- **A thread** is read from its rollouts, plain or zstd, as a stream. Codex pages history: each later file starts with a `session_meta` whose `history_base` says where it resumes (the same thread up to an ordinal, or for a fork, the parent thread).
- **Turns.** `task_started` opens a turn, `item_completed` fills it, `task_complete` or `turn_aborted` closes it. Items Codex writes after a turn's end join the turn in progress; a turn is never repeated.
- **Older format.** Rollouts without turn markers (roughly Codex 0.99 and earlier) are read too: a person's `user_message` opens a turn and the next one closes it; `agent_message`, `agent_reasoning` and response-item tool calls (`function_call`, `custom_tool_call`, `local_shell_call` with outputs, `web_search_call`) fill it. Shell calls become command rows, `apply_patch` becomes file changes. A thread spanning both formats keeps both; a turn with modern rows is read only from them. Plans embedded in a response between `<proposed_plan>` tags are extracted. Instructions Codex sends as user messages (AGENTS.md, environment) are not treated as the person's words. Messages in a shape Cadrega cannot read make the thread «Formato non supportato» (unsupported format), never an empty chat.
- **Rollbacks.** `thread_rolled_back` removes the last `num_turns` turns, as Codex does, before a turn is emitted. A rollback of turns already imported does not remove them (the journal is append-only); the chat reports it (`imported.diverged`).
- **Open last turn.** A final turn without an end is skipped while the file changed in the last ten minutes; after that it appears as interrupted but stays before the cursor, so a later import appends what Codex wrote afterwards under the same `turn_id` without repeating anything.
- **Rows.** Rollout items (`AgentMessage`, `Reasoning`, `CommandExecution`, `McpToolCall`, `FileChange`, web searches, `ImageView`, compactions, subagents) are rewritten in the form the app-server sends live and pass through Cadrega's Codex normalizer, the same as for live chats.
- **Subagents.** A subagent's thread is not a separate chat. Only its own work is read: inherited context (copied before `subagent_history_start_ordinal`, or reached through `history_base`) is left out. When the parent starts a subagent (`SubAgentActivity`, `CollabAgentToolCall`), the child's turns are merged into the parent's by end time and become the agent's lane. One level only.
- **The same id in two homes** (a copied home, another account's) is two threads: chats are identified by home and thread.

## What stays in the original

- Tool output keeps the first 2,048 and last 1,024 characters, with a line noting how many characters remain in the original Codex thread. Messages, reasoning summaries, diffs, commands and tool inputs are kept whole.
- MCP result `_meta` (for example a browser tool surface with screenshots) is not imported.
- Encrypted reasoning, token counts, base instructions and compaction copies of history are not imported.
- Images in results or messages go to the attachment store (`keepResultImages`), never base64 in the journal, with ids derived from the carrying record (`keepAs`), so writing a turn twice finds the same images. File then metadata are written beside and renamed into place; an image half-written by a crash is redone. A store error is shown on the row or the turn.
- Images referenced by path (`ImageView`, local images in a message) are read only if the resolved path is inside the source's home; otherwise the turn says the image was not imported.

## Statuses on the import page

| Status | When | What the page says |
| --- | --- | --- |
| to import | a chat with at least one message | — |
| already imported | a Cadrega chat contains it | link to the chat |
| already imported, thread moved on | the thread has new turns | importing again brings only those |
| already imported (`changed`) | the thread changed in a way the chat cannot follow | without the person's turns: «Importa di nuovo da capo» (re-import from scratch, `fresh`); with them: continue here, the current thread stays in Codex |
| already imported | continued here with the person's turns, and the thread moved on too | new thread turns stay in the Codex app |
| already in Cadrega | it is the native session of a Cadrega chat | link to the chat |
| not importable | subagent | it arrives with the chat that started it |
| not importable | automatic review (`guardian`) | not a chat |
| not importable | no message or preview in the table or the rollout | empty (by link it is attempted anyway) |
| not imported | messages in an unsupported shape | «Formato non supportato: …» |
| not importable | listed by Codex but files are gone | files no longer on this computer |

The last two are not counted as importable or included in the plan. «Importa tutte» (import all) also leaves out threads created by Cadrega itself (originator `cadrega_*`); they can be imported by selecting them. The list reports one `importable` count (the same as the plan), what is left out with reasons (`leftOut`), and where it searched (`searched`).

Errors are shown as import-specific sentences describing what they mean for the person (a damaged compressed file, a missing file, a full disk); library messages are kept alongside (`errorDetail` on the chat, `detail` on batch errors) for logs.

An imported chat that was then continued in Cadrega no longer receives new thread turns: they would interleave with its own in an order that never existed.

## The journal

Each thread turn becomes a Cadrega turn: `turn.started`, the person's row («You»; other messages in the turn as «Steer», each at its moment), the normalizer's rows, `turn.completed`, with the records' timestamps. The chat is created with its first turn; a thread without turns leaves nothing.

- **Identity comes from the record, never from position.** Each rollout record has a key made of what it is: its thread, then the item id (`item_completed`), call id (`call_id`) or turn id, or for id-less text in old rollouts, its type and a text fingerprint; plus an occurrence count for the rare repeated key. Files Codex rewrites or migrates (records inserted, ordinals added, dates reformatted, compressed or not) keep all keys. Event, row, image and part ids are SHA-256 derivations of source, home, thread, generation and that key.
- **The resume point travels with the data.** A turn is written in chunks of about 2 MB cut between records; each chunk carries, in the same transaction, the chat with its resume point (`imported.partial`: turn, part, the short keys of records already written, each with a short fingerprint of its canonical payload). The last chunk carries `turn.completed` and the cursor (`lastTurn`).
- **Restart in the middle.** `Database.recover()` leaves the turn of a chat being imported open (as for fork copies); the import closes it as it continues. On resume, the part replays its records through the normalizer, silently for those already written, so its state (open subagent activations first) matches an uninterrupted import. Each part starts from the agents the chat already shows, read in pages of 200.
- **Changed threads.** If a record the resume point says was written is gone or has different content (same key, different fingerprint), the chat stops taking from that thread and says so. «Importa di nuovo da capo» (`import.thread` with `fresh`) imports it into a new chat with its own generation of ids; the old chat stays, archived, and points to the new one (`imported.replacedBy`). It is refused for a chat with the person's turns or a running turn. The new chat is born archived and replaces the old one only once complete, in one synchronous step that rechecks the conditions; a failed or refused attempt replaces nothing and stays archived with `imported.replaces`. An attempt interrupted by quitting resumes on the next launch by its own id.
- **Parts.** A closed part (a turn shown while the thread was still working, or left by a stopped import) is followed by a next part with the records it lacks (id from `turn#part`).
- **While importing** a chat accepts no turns from the person: the message stays and the chat explains why. Updating an already-imported chat takes the same exclusion and waits for a running turn. A chat whose import stopped on an error is released if the person writes to it: the open turn closes and the thread no longer feeds it.

The chat carries `imported` (`Conversation.imported`): source, thread, home, original folder and branch, last imported turn, count, status (`importing`, `ready`, `failed`) and how the first native turn went.

**Usage.** Imported turns have 64-hex ids and no native session, like old fork copies: `usageAttribution` marks them `copy`, so reports do not count their time or attribute the original thread to the chat. Tokens stay with the app that spent them (environment «Codex app» in the Usage menu; see [Usage](../providers/usage.md)).

## Projects and the sidebar

- If the thread's folder exists, the chat works there and joins its project. An existing Codex worktree stays the chat's folder, with its branch.
- If the folder is gone, the chat goes among project-less chats, in an empty Cadrega folder (`<dataDir>/imports/chats/<id>`), and remembers the original (`imported.folder`).
- When a project for that folder later appears (a chat created there with `conversation.create`, or the folder added as a project), chats that remember it move in once (`imported.homed`). Folders are compared by device and file identity, so aliases and case differences match.

An imported chat's date is its thread's last activity, and it is marked read, so it does not jump to the top. Threads archived in the app arrive archived. Batches import oldest first. A batch of more than 20 threads imports chats idle for more than two weeks as **archived** (`archiveBefore`): they remain in Settings › Archived chats, in search and in the history CLI, and can be restored one by one. The plan says how many beforehand. A single import (link, tool, a few selected threads) never archives, except threads archived in the app.

## Continuing an imported chat

The first Codex turn on the same account (the same `CODEX_HOME`) as the thread makes a **native fork** of the thread at its last imported turn (`thread/fork` with `lastTurnId`, as for Cadrega [forks](forks.md), `packages/providers/src/fork.ts`) and binds it to the chat. The model has the thread's memory; the original thread receives no new turns and its title and date do not change. This never happens at import time, only at the first turn.

One side effect belongs to Codex: a fork refers to the thread's file by byte offset, so Codex rewrites a compressed segment as plain text (`.jsonl.zst` → `.jsonl`) when it needs to read it that way. The decompressed content is identical, and Codex does the same when its app resumes an old thread. The import page mentions this beforehand.

Otherwise the chat continues from Cadrega's history and says so once, with a line in the chat and an instruction to the model to read the imported turns with the [history CLI](../runtime/history.md):

- another provider;
- another Codex account (another home);
- a fork Codex refuses (a thread too old for the current CLI, a missing file);
- the setting `import.settings { nativeFork: false }`, not shown on the page.

The bound session declares the end of the last imported turn as its last native turn, so whatever the chat did afterwards with another provider the model reads through the CLI.

## Interfaces

- **Core commands** (`packages/contracts/src/import.ts`): `import.list` (paged, with search, folder, status and counts), `import.plan` (what it would do: chats, projects, project-less, updates, exclusions and reasons, estimated MB and minutes; writes nothing), `import.thread { ref }` (id or link; waits up to 20 s, then continues in the background), `import.start`, `import.stop`, `import.resume`, `import.status`, `import.settings`.
- **Agent tools:** the `cadrega_import` MCP server (`packages/core/src/import/mcp.ts`) with `import_chat` (link or id) and `importable_chats` (a folder or a search). Pre-approved, offered only to the person's own chats (not Bots, groups or agent-started chats). Paste a link in any chat and ask to import it.
- **Settings › Importa chat** (Import chats): threads by folder, status and search; select some or all; the plan before starting; progress; «Ferma» (stop), «Riprendi» (resume) and links to the created chats.

**Batches** run in the background, one thread at a time, in steps, letting other chats' requests through between turns. State is kept in `<dataDir>/imports/job.json` by a single writer. Of two simultaneous starts, one runs and the other reports that an import is in progress. If the app quits mid-batch, the batch resumes 10 s after launch (not immediately, so an import that crashed the app cannot crash every launch before the person can stop it), from the thread and turn where it was; during the wait the status shows `resumesAt` and «Ferma» stops it. «Ferma» lasts until «Riprendi», across restarts. Failed threads stay in the batch with their reason and are retried by «Riprendi».

The plan estimates each new chat as the largest of three costs: a per-chat base, a per-record cost when the record count is known, and a share of its uncompressed bytes (zstd headers give the uncompressed size). These are estimates, and the page says so.

## Verification

- `packages/core/src/import/import.test.ts` uses a synthetic home (`scripts/import-fixtures.mjs`) with one thread per shape (long output, MCP screenshot with `_meta`, subagent, paged and compressed, fork, missing folder and archived, empty, created by Cadrega, missing from the table). It checks statuses and reasons, a byte-identical home after a full import, rows, truncation, images, lanes, `copy` usage, re-import and update, projects and moves, the plan, the bound native fork, the one-time history fallback notice, the agent tools and late items.
- `packages/core/src/import/import-review.test.ts` covers edge cases: subagents finishing later, messages arriving mid-turn, old-format plans, release surviving turn opening, crash-interrupted images, linked `sessions` folders, aliased homes, changed content under the same id, refused fresh re-imports and late agent work.
- `pnpm build && node scripts/smoke-import.mjs` runs a core from `dist/` on a temporary folder with the synthetic home: listing, import by link, re-import, update, plan, a batch with a core restart in the middle, a project created afterwards, and an identical home.
- `node scripts/smoke-import.mjs --home <copy> [--thread <id>] [--all] [--crash]` does the same on a **copy** of a real home (the script refuses `~/.codex`), with no Codex process on the home (`CADREGA_CODEX_BINARY=/usr/bin/false`), and prints no content. `--crash` imports the same thread twice into two data folders, once whole and once killed with `SIGKILL` mid-turn and resumed on restart, and requires identical rows.
