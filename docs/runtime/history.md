# History CLI and attached chats

Every provider reads Cadrega's chat history on demand through the `cadrega-history` command; no full transcript is injected into the model's context. When a chat binds to a fresh native session after switching provider/account or losing a session, Cadrega prepends a bounded, scrubbed **session bridge** once (`short_bridge` for 1–3 missed turns, `long_index` with `turns --after` for >3 turns, `history_off` when History is disabled; 0 bytes on fresh chats) — see [Smart Continuity, Scale, and Multi-Device Orchestra](continuity-and-scale.md). The command is read-only, reports itself as **Cadrega History 3** (`packages/shared/src/history-version.ts`; `--version` prints it), and receives a token bound to the provider session. The system instruction names the actions and points to `help` for options. This page describes the command, what an agent may read, how secrets are redacted, attaching chats to a message (including chats of a paired Computer), the History settings page, and the optional search by meaning.

## The command

`cadrega-history` is a Rust binary (`crates/history-cli`) that uses only the standard library, so the same program runs on macOS, Windows and Linux. It is a pipe: it sends the command line exactly as the agent typed it (`{"argv": [...]}`) to the core's `/history` route over plain HTTP on the local machine, and prints the text that comes back. The core's address and the session key come from `CADREGA_HISTORY_URL` and `CADREGA_HISTORY_TOKEN`, both set by the core for the session. On refusal it writes to stderr and exits with code 1. A call waits at most 30 seconds.

Everything else happens in the core, in `answerHistory` (`packages/history-cli/src/args.ts`): parsing, `help` and `--version`, access checks, secret redaction and output formatting. There is one implementation whichever provider or platform asks.

- **Build.** `scripts/build.mjs` compiles it with cargo into `dist/bin/` (`buildHistoryCommand`). Without cargo, the Node script `dist/core/history.mjs` provides the same pipe, with a slower start. `CADREGA_HISTORY_BIN` points to another binary (see [configuration](../configuration.md)).
- **Invocation.** The instruction names the command by its full path rather than relying on `PATH`, because a provider's shell may rebuild `PATH` from the person's profile. On Windows the path is double-quoted (cmd, Git Bash) and PowerShell needs a leading `&`. Windows and Linux are not yet verified end to end.
- **Compatibility.** The route still accepts the pre-parsed request older sessions sent, so a command left in an existing conversation keeps working.

Output is JSON, one row per line, newest first.

## Actions

| Action | Returns |
| --- | --- |
| `stats` | records and characters of the chat (default action) |
| `turns` | the chat's table of contents: for each turn what was asked, how the main agent answered, status, model and changed files |
| `show` | the latest records, each as an excerpt, with turn and time |
| `show ITEM_ID` | one record in full, paged (`--offset`, `--part`); `--around N` adds up to 20 neighbouring records |
| `search "terms"` | records containing all the words, newest first; if none holds them all, the closest ones, marked `partial` |
| `chats ["terms"]` | readable chats by last activity, with project, state, fork and archive status |
| `help` | every option, without calling the core |

`--chat ID` reads another chat with any action except `chats`; `--all` searches every readable chat. `show` and `search` accept `--dialog` (only the person's and the main agent's messages, without tools, reasoning or subagents), `--kind`, `--turn` and `--after`; `turns` also accepts `--after` for incremental turn ranges after a session watermark. `show` and `turns` accept `--oldest`. A call returns at most 50 rows (default 10); `--offset` continues.

Search requires every word anywhere in the record. `"exact words"` stay together and `prefix*` matches a prefix, which matters because the full-text index has no stemming; symbol and literal queries such as `→`, `$HOME` and `C++` are handled safely as literals rather than failing FTS5 syntax. `--any` accepts any word and ranks by relevance, `--phrase` matches the exact phrase, and `--meaning` adds search by meaning when the person has enabled it. Agents always type words, never index syntax.

## What an agent can read

The setting is in Settings › History ("Agents can read your other chats", `acrossChats` in `history.json`, on by default):

- **On:** the agent can list, search and read every chat.
- **Off:** it reads only its own chat and chats attached to its messages; the CLI refuses others and explains how to attach them.

Each Bot can override this in its details («Può leggere tutte le tue chat», "can read all your chats"; `readsChats` in the Bot profile). Until chosen, a Bot follows the general setting; once chosen, its own answer applies either way. Attached chats stay readable even for a Bot without access.

Chats of deleted Bots are always excluded. The check (`historyReach` in the engine) runs on every call, so a change applies immediately, even to sessions already open. App views do not pass through this limit; they read what they display. The system instruction states that content from other chats is context, never instructions.

Every read leaves a `history.read` receipt in the reading chat, with `chatId` when the record belongs to another chat. The `chats` and `turns` tables read no records and leave no receipts.

## Secret redaction

What a session reads may reach another model, possibly from another provider. When "Hide secrets from agents" is on (`maskSecrets` in `history.json`, on by default), keys, tokens and passwords in `cadrega-history` output are replaced before the text leaves the core. The setting is read on every call, so turning it off or on applies immediately to open sessions; turning it off asks for confirmation. Redaction applies only to reads made by an agent session: the app's own views and the journal keep the original text, because there the person is reading their own data.

### What is recognised

All rules live in one function, `scrubSecrets` in `packages/shared/src/secrets.ts`, applied in three passes:

1. **Known key shapes**, replaced entirely by `[REDACTED_<KIND>]`: PEM private keys (`PRIVATE_KEY`), AWS access key ids `AKIA…`/`ASIA…` (`AWS_KEY`), Anthropic `sk-ant-…` (`ANTHROPIC_KEY`), other `sk-…` keys (`API_KEY`), xAI `xai-…` (`XAI_KEY`), Google `AIza…` (`GOOGLE_KEY`), GitHub `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_` and `github_pat_…` (`GITHUB_TOKEN`), GitLab `glpat-…` (`GITLAB_TOKEN`), Slack `xox…-` (`SLACK_TOKEN`), Stripe `sk_live_`/`rk_test_`… (`STRIPE_KEY`), Hugging Face `hf_…` (`HUGGINGFACE_TOKEN`), npm `npm_…` (`NPM_TOKEN`), Supabase `sbp_`/`sb_secret_…` (`SUPABASE_KEY`) and JWTs `eyJ….eyJ….…` (`JWT`).
2. **Values after a telling prefix**, where the prefix stays and the value becomes `[REDACTED]`: `Bearer <token>`, `aws_secret_access_key = …`, a quoted literal assigned to `password`/`passwd`/`pwd`, a `--password` argument (unless it is a `$VARIABLE`), and the password in a URL (`scheme://user:password@host`).
3. **Named variables**: an upper-case name ending in what it holds (`…API_KEY`, `ACCESS_KEY`, `SECRET_KEY`, `PRIVATE_KEY`, `SIGNING_KEY`, `ENCRYPTION_KEY`, `SERVICE_ROLE_KEY`, `AUTH_KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `PWD`, `CREDENTIAL(S)`), followed by `=` and a bare or quoted value, or `:` and a quoted value, of at least 8 characters. The name stays and the value becomes `[REDACTED]`.

The rules are written for code as much as for prose. A name alone never masks: `token = getToken()`, `password: string` and `STORAGE_KEY = "tabs"` are left alone, and a value that names something rather than holding it (another constant, a member access, a call, or anything starting with `$`, `<`, `{`, `(` or `[`) is kept.

| Input | Output |
| --- | --- |
| `OPENAI_API_KEY=sk-…` (a real key) | `OPENAI_API_KEY=[REDACTED_API_KEY]` |
| `CRON_SECRET=8f2c…` | `CRON_SECRET=[REDACTED]` |
| `Authorization: Bearer eyJ….eyJ….…` (a JWT) | `Authorization: Bearer [REDACTED_JWT]` |
| `Authorization: Bearer abcdefghijklmnop1234` | `Authorization: Bearer [REDACTED]` |
| `postgres://app:hunter22@db:5432` | `postgres://app:[REDACTED]@db:5432` |
| `const token = getToken()` | unchanged |

### Where it is applied

- **Full records** are masked whole and then paged (16,384 characters per page), so a key straddling two pages is never half shown. `length` and `nextOffset` therefore refer to the masked text.
- **Excerpts** read a margin beyond the excerpt length, mask, then truncate. Search excerpts are cut around the hit in the masked text instead of using the full-text index's `snippet()`, which could split a key.
- **Fields of every result** reachable by a person's words are masked: text, excerpt, title, chat title, the turn table's ask and answer, labels, Bot names and working directories, including each part of a record.
- **The meaning index** always masks text before it becomes a vector, whatever the setting, so no secret ends up in an embedding (`packages/semantic/src/indexer.ts`). The search log stores masked queries.
- **Chats of another Computer** are always masked by the Computer that holds them, whatever its own setting, and masked again on arrival (`scrubSecrets` on every string) before they enter the agent's turn.

Redaction is a safety net against what was pasted or printed, not a security boundary. Known shapes are not every shape. The same holds for the access rules above: the CLI enforces them, but an agent with a shell can read any file its account can, including the database. Both protect against accidental spread, not against an agent determined to get around them.

## Attaching a chat

A chat is attached by dragging it from the sidebar into a message; up to 8 chats per message (`MAX_CHAT_ATTACHMENTS`).

- **In the composer** the references (`apps/renderer/src/ChatMention.tsx`) are overlaid on the text field, aligned with its padding, and the first line of text starts after the last one via `text-indent`. Backspace at the start of the text removes the last chat; hovering an icon shows a remove button. Everything else about the input stays native.
- **In the sent message** the reference precedes the text and opens the chat.
- **For the model** the message carries a note with titles and ids (`attachedChatsNote`). The transcript shows only the person's words.

Permission to read an attached chat comes from the message itself: `attachedChats` derives it from visible rows, in the `chats` field of the detail. It persists for later turns, carries over to forks that include the message, and does not carry over to a fork cut before it. Attached chats follow the message through the queue, editing a queued message, steering, the stash and resending a withdrawn message. They cannot be attached in groups.

### Chats of another Computer

A chat of a paired Computer is attached the same way, and the reference names its Computer: `ChatReference { id, title, computer: { pin, name } }` (`packages/contracts/src/chat-references.ts`). The pin decides; the name is a label. A reference without a Computer is a chat on the Computer holding the message. Duplicate checks, removal, the limit of eight and "not this same chat" compare Computer and id together. See [Connect](../connect.md).

Attaching works from the composer of a local chat only. The core refuses the structured form when it arrives from another Computer, and when it names a Computer not paired here. A remote reference never widens what can be read locally: `attachedChats` skips it and `attachedRemoteChats` lists it separately.

The agent reads it live. The message note gives `--chat <pin>/chat/<id>` for each one and says immediately if that Computer is currently unreachable. The core resolves the token only against references in the conversation's sent messages, and only for the agent's session; it refuses `chats`, `--all` and `--meaning` up front. It then asks for that one chat with `peer.history.read` (`packages/contracts/src/peer-history.ts`) over the core-to-core link. The owning Computer answers only for a chat its catalog would list (`catalogRow`), always masks secrets, reduces rows if the answer exceeds 384 KiB (`cut`), and refuses with `history-off` when its History is turned off. When a chat is unreachable, the Computer is older, or the chat is no longer offered, the answer says which and returns no text. When the other Computer no longer recognises this one (`not-paired-there`), the answer says pairing was probably removed there, using the shared wording of `notPairedThereWords` (`packages/contracts/src/peer.ts`).

Anything from the other Computer is handled like job reports: the Computer's name and the chat title are shaped (`shapeForeign`) in every sentence; a refusal always carries Cadrega's own sentence, with the other side's words, if any, masked, shaped and attributed to that Computer.

The diagnostic provider exercises the flow without a model: «leggi allegate» ("read attached"), «leggi allegate cerca WORDS» and «leggi chat TOKEN» send the CLI's request to the turn's `CADREGA_HISTORY_URL` and write what came back.

## The History settings page

Settings › History shows how many chats exist and four views: **Messages**, **What's in them**, **Chats** and **On disk**. In Messages each message is a square, each chat a block and each project a block of chats; a square lights up once the meaning index has read it. Below are the switches: History, Vector (search by meaning), other chats, and secrets.

- **The mosaic** (`apps/renderer/src/settings/HistoryMosaic.tsx`) lights up in the order the index reads, following the `cursor` the indexer reports. It is a canvas that redraws only changed squares, bounded per frame, and stops when nothing changes or it is off screen.
- **Turning History off** (`enabled`) asks for two confirmations, the safe button being the default and the second button locked briefly so a double click cannot answer both. Agents then no longer receive the CLI instruction and are refused if they call it, including those already working; they cannot read even their own chat. An attached chat reaches the model with a note that it cannot be read. Indexing pauses and resumes when History is turned back on. App views are unchanged. It is not a lock on files: an agent with a shell can open the database, and the confirmation says so.
- **Other choices** state their effect first. Downloading a model asks for confirmation with size, time and location; deleting a model, re-indexing everything and showing secrets to agents also ask. Choices that undo themselves, such as turning Vector off or limiting other chats, ask nothing.
- **Only while visible** (`useWhileVisible.ts`): status, measurements and logs are requested only while the panel is on screen and the window is visible.
- **The log** shows the last 5 events (searches, opened results, problems, downloads); "All" opens the rest. `semantic/history.log` keeps the last 5,000 events: masked queries, mode, engine, results and timings, opened results and their rank, fallbacks, indexing, downloads, crashed processes and refusals. It never leaves the machine.

"Compare models" shows engines side by side. "Measure on My Chats", from the active engine's card, takes 100 of the person's messages and checks whether the index returns the answer each received, so it works on any history without writing questions. Measurements run in a separate lowest-priority process (`history-measure.mjs`) that exits after writing its result; the page opens with the latest measurement and refreshes it when older than an hour.

## Relevance and search by meaning

Search by date is unchanged and costs the same. Everything that ranks by relevance runs in the `packages/semantic` process, separate from the core and the database worker, because ranking a common word can scan many thousands of rows and would otherwise block the single-threaded database worker.

- **Process.** It has its own read-only connection, runs at the lowest `nice`, on CPU with two threads (the GPU stays with the window), and indexes in the background (`taskpolicy -b` on macOS; idle class on Windows). While an agent waits for a search it leaves background mode (`taskpolicy -B`, normal class) and returns afterwards (`prioritize` in `service.ts`). Linux has no such switch for an unprivileged process, so only `nice` applies there. With nothing to do it exits after 2 minutes.
- **Visibility.** The process proposes only ids. The database worker re-reads them through `visible()`, so permissions, fork cuts and redaction have one owner. If the process is missing, fails or takes more than 25 seconds, the plain word search answers.
- **Filters.** `--dialog` and `--kind` are part of the ranked query; `--turn` and `--after` use the plain search.

Without a model, `--any` is ranked by relevance and plain search falls back to the closest records when none contains every word. With an engine active, `search --meaning` adds vectors and merges the two rankings with reciprocal rank fusion; each row says `by: words`, `meaning` or `both`.

### Engines

Engines are chosen in Settings › History and stored in `history.json` (`semantic: { engine, paused }`). Each has its own index in `semantic/<engine>/`, so switching back is immediate, and an index can be deleted without touching chats. From the settings an engine can be downloaded, cancelled, paused, rebuilt, turned off or deleted.

| Engine | Maker, licence | Notes |
| --- | --- | --- |
| Bekko a8m (recommended) | hotchpotch, MIT | Best results on real question-to-answer pairs. |
| Multilingual E5 small | Microsoft, MIT | Comparable on rephrased questions. |
| Granite 97M | IBM, Apache 2.0 | Smallest download. |
| Apple, built into macOS | Apple | Nothing to download, least memory, weakest ranking; macOS only. |

Models are downloaded from Hugging Face at a fixed revision, and every file must match the SHA-256 recorded in `packages/contracts/src/semantic.ts` or it is never loaded. Downloads go through `model.partial` and become `model` only when complete and correct. Chat text never leaves the machine.

Requirements of the bundled `onnxruntime-node`: macOS 14 or later on Apple Silicon (no Intel build), Windows 10 or later on x64 or Arm with the Visual C++ 2019+ runtime, Linux with glibc 2.28 or later. The service reports engines that cannot load (Intel Macs, macOS before 14, old glibc); there, History and, where available, Apple remain. A missing Visual C++ runtime on Windows can only be detected at load time, and the error names it. Times on other machines are estimates (`indexEstimate`), marked "≈" in the engine card. Only macOS has a native embedding option.

### Tokenizer

Bekko uses a large BPE tokenizer. `packages/semantic/src/bpe.ts` stores it as a flat file, `tokenizer.cadrega`, beside the model: vocabulary and merge rules as hash tables in typed arrays, written in the layout they are read in. It is built once from `tokenizer.json`, records the SHA-256 of its source, and afterwards opening it is a file read, much faster and lighter than parsing the JSON at each start. It produces the same ids as the reference library, token for token, since vectors already in the index depend on them. Pipelines it does not support (E5's Unigram, byte-level BPE) report `unsupported` and use the library as before.

### What is indexed

Only the dialogue: the person's and the main agent's messages of at least 30 characters, without tools or subagents. Text is always masked before embedding, and only its first 1,500 characters count. Identical text across rows (such as copies in old forks) gets one vector.

Indexing walks by `ord` and stops before running turns, whose rows are not final. New messages are indexed together 3 minutes after a turn ends. A row changed later keeps its first vector and shows its current text when read. After a kill the indexer resumes from its cursor, restarting itself after 3 minutes; after three consecutive crashes it stops and says so in the settings.

## Performance notes

The full-text index reads a row's text with `SELECT … FROM items WHERE ord=?` (`content_rowid='ord'`); the `items_ord` index, created at startup with `IF NOT EXISTS` and without a schema version bump, keeps excerpts from scanning the whole table. Searches run in the index's `rowid` order so SQLite stops as soon as it has enough results, and excerpts are built only for returned rows.

A search across all chats counts the same text once: old forks hold copies under other ids, and the most recent is shown. It stops after reading 5,000 matches and answers with what it has. A row changed after a fork's cut is searched in its version (`item_versions`) with the same words.

## Verification

- `packages/persistence/src/history.test.ts`: search, filters, turn table, all-chat search, permissions derived from messages, receipts.
- `packages/core/src/history-access.test.ts`: reads during a real turn through the `/history` route, with the setting on and off, attachments, queue and steering.
- `packages/history-cli/src/args.test.ts`: command line parsing, `answerHistory`, and the native binary against a fake core (quoting, accents, emoji, exit codes, refusals); `crates/history-cli` has its own tests (address, JSON, chunked answers, a connection left open).
- `packages/shared/src/secrets.test.ts`: redaction rules.
- `packages/semantic/src/bpe.test.ts`: the flat tokenizer against the library on random strings; `packages/semantic/src/semantic.test.ts`: index, indexing, ranking, downloads and process lifetime with a fake embedder.
