# OpenCode

Cadrega runs the person's own **OpenCode** (1.x) as a provider: every turn of a chat runs on its own `opencode serve` process on the loopback interface, never shared with another chat, and Cadrega talks to it over HTTP and server-sent events. The process ends with the turn; the next turn starts a new one and resumes the same native OpenCode session. OpenCode keeps its sign-ins, its configuration and its sessions; Cadrega adds its tools for the length of the turn, and the provider writes none of OpenCode's files.

## Setup

1. Install OpenCode from [opencode.ai](https://opencode.ai) (the official installer, Homebrew or npm). Cadrega never installs or updates it.
2. Connect a model provider in OpenCode itself: `opencode providers login` (`opencode auth login` is the same command). OpenCode Zen's free models need none.
3. In Cadrega, refresh the models in **Settings › Providers**, then pick an OpenCode model in a chat.

- **Version.** OpenCode 1.14.19 or later (`OPENCODE_MIN_VERSION`); an older server is refused at start with a message that says so. The wire was verified against 1.19.6.
- **Where the binary is found** (`findOpencodeBinary` in `packages/providers/src/opencode-runtime.ts`): `CADREGA_OPENCODE_BINARY` when it is set, and then only that path; otherwise the first `opencode` on the person's `PATH`; otherwise the official installer's `~/.opencode/bin/opencode`. On Windows a `PATH` folder offers `opencode.exe` first and then npm's `opencode.cmd`, which is started without `cmd.exe` (`windows-shim.ts`).
- **Not installed** is a plain message in Settings, never a crash of the model catalog.

See [configuration](../configuration.md#provider-and-tool-binaries) for the variables.

## Modules

| File (`packages/providers/src`) | Role |
| --- | --- |
| `opencode.ts` | The adapter: one turn from the first prompt to its end, with approvals, questions, steering and interruption. |
| `opencode-session.ts` | A chat's live session for the length of a turn: its server, its event stream, its MCP servers and the gate to the large ones. |
| `opencode-runtime.ts` | Finding the binary, the version probe, starting and ending `opencode serve`, redacting what is shown of its output. |
| `opencode-client.ts` | The HTTP and SSE wire of OpenCode 1.x: Basic authentication, typed calls, the stream's watchdog and reconnection. No SDK. |
| `opencode-protocol.ts` | Permission rules, MCP configuration, message ids, questions and failure classes. |
| `opencode-normalizer.ts` | OpenCode's events turned into Cadrega's timeline items: text, tools, diffs, subagents, the plan, compaction, context usage. |
| `opencode-models.ts` | The model catalog, from `opencode models --verbose`. |
| `opencode-fork.ts` | A native fork of a session at the end of a turn. |

## One server per turn, never shared

`OpenCodeServer.start` runs `opencode serve --hostname 127.0.0.1 --port 0 --pure` in the chat's folder.

- **Loopback only.** The port is read from the server's own ready line, never assumed. A server that reports any address other than `http://127.0.0.1` is refused, and the wire client (`opencode-client.ts`) connects only to a loopback address and follows no redirect.
- **Basic authentication.** Every server gets a new random password (32 random bytes, kept in memory only) with the username `opencode`. A password or username inherited from the environment is dropped, so a server never starts open or with a known secret.
- **Never shared between chats.** An OpenCode process has one MCP registry, so two chats never share a server and the access token of one chat's tools is never visible to another.
- **One process per turn.** The server is started for a turn and ended with it. The next turn starts a new one, with a new port and a new password, and resumes the native session by its id. If OpenCode no longer has that session, the turn fails with a message that says so; Cadrega does not start another session in its place.
- **The person's configuration is not written.** Cadrega's MCP servers are passed through `OPENCODE_CONFIG_CONTENT`, OpenCode's highest-priority configuration layer, merged over whatever inline configuration the person already set. `~/.config/opencode` and the project's own files are read by OpenCode as usual and never changed by the provider. The one place where Cadrega edits `~/.config/opencode/opencode.json` is the [Wallet](../features/wallet.md)'s «Move here», which the person asks for explicitly.
- **No updates, no plugins.** The server and the probes run with `OPENCODE_DISABLE_AUTOUPDATE=1`. `--pure` starts OpenCode without external plugins (its built-in ones stay); `CADREGA_OPENCODE_PURE=0` in a repository run turns that off.
- **Start.** The server must print its ready line within 30 seconds and then answer `GET /global/health`. A locked shared database at start (`SQLITE_BUSY`) is retried, three attempts in all.
- **End.** The process receives `SIGTERM`, then `SIGKILL` after 1.5 seconds. On macOS and Linux, the processes it still held when it was closed (MCP servers, a command of the agent) are ended about two seconds after it has gone. A process that listens on a TCP port (a dev server) and anything the agent detached on purpose are left running.
- **What is shown of its output.** Only the tail of the server's standard error, with the password, `Authorization` values, bearer tokens and `…KEY=`, `…TOKEN=`, `…SECRET=` and `…PASSWORD=` assignments replaced by `[REDACTED]`. A failed `opencode models` probe shows the last 500 characters of its own standard error as they are.

The event stream (`GET /event`) is watched: 30 seconds of silence counts as a dead stream (OpenCode sends a heartbeat every 10 seconds), and reconnection is tried after 250 ms, 1 s, 2.5 s and 5 s. After a reconnection the adapter reads back pending permission requests, pending questions, the session's status and the root session's latest 20 messages, so the answer and the requests of the gap are recovered. Subagents' own rows and to-do updates sent during the gap are not read back. If every attempt fails, the turn ends with a transport failure, which is retryable.

## Models and effort

The catalog comes from the person's own `opencode models --verbose`, run offline (`OPENCODE_DISABLE_MODELS_FETCH=1`, unless `CADREGA_OPENCODE_DISABLE_MODELS_FETCH=0`). It lists only the providers the person connected, plus OpenCode Zen's free models.

- A model is named `provider/model`, exactly as OpenCode names it, so models of different providers never collide in the picker.
- The reasoning levels of a model are its own `variants`, sent back by name with every prompt. The default is a model's single variant when it has only one; otherwise `high` for models of OpenCode's `anthropic`, `google`, `google-vertex` and `google-vertex-anthropic` providers when the model offers it, and `medium` when it offers that; otherwise none. It follows OpenCode's provider, not the model's maker: a Claude model reached through another provider gets `medium`.
- A model whose provider is no longer connected fails the turn with a message that names the sign-in command, not with a generic error.
- Image attachments are sent inline unless the model's capabilities say it cannot read images; in that case they are not sent as pixels, and the message lists them by name and path for the agent to open with its own tools. The same happens to an image over the inline limits (format, size or count).

## Permissions and questions

OpenCode is offered three of Cadrega's permission modes (there is no `auto` for it). Each is written as an OpenCode session ruleset (`opencodePermissionRules`); the session's rules win over the defaults of OpenCode's `build` agent.

| Mode | What runs without asking | What asks |
| --- | --- | --- |
| «Manuale» (`ask`) | Reading, searching, the to-do list, questions, subagents, skills | Commands, edits, web fetch and search, folders outside the project, repeated identical calls, reading `.env` files, and every other tool, MCP tools included |
| «Accetta modifiche» (`acceptEdits`) | The same, plus file edits | The rest of that list |
| «Accesso completo» (`fullAccess`) | Everything | Nothing. A rule of the person's own OpenCode configuration that still asks is answered with «once». |

- A request offers «Nega» (deny), «Consenti una volta» (allow once) and «Consenti sempre» (always allow). «Always» becomes a native OpenCode rule held by that server process, so it lasts until the turn ends.
- The mode can be changed during a turn; the new ruleset is installed on the session and on its subagents at once.
- OpenCode's `question` tool arrives as Cadrega's question card, with single or multiple choice and free text.
- At most 64 requests may be pending at once; past that the turn fails instead of queueing without bound.

## Steering and interruption

- **Steering.** A message sent while the agent works is persisted in the native session at once (`POST /session/:id/prompt_async`), and the model reads it at its next step. The message is marked read when the answer to it starts, or when the turn ends with the message persisted and not yet answered. If OpenCode refuses it, the message stays in Cadrega's queue with the reason.
- **Interrupt and send.** While an OpenCode run takes no steer, the queue offers «Interrompi e invia» (see [Orchestra](../features/orchestra.md#interrupt-and-send)).
- **Stop.** Stopping aborts the root session and every subagent session still working; aborting the root alone would leave them running.
- **The end of a turn.** OpenCode repeats its «idle» event and sends one before a steered run takes over, so an idle alone does not end a turn at once. A turn ends when the root session is idle after the turn's prompt, every message of the turn is persisted, the answer to the last one has finished, and no subagent is still at work. If the root stays idle and reading the session back (every 250 ms) finds no such answer, the turn ends after 10 seconds on what it has. While subagents continue after the answer, the chat shows that it is waiting for them.

See [message queue and steering](../runtime/queue.md).

## Subagents

OpenCode's `task` tool opens a child session. Cadrega shows it as an agent row with the child's own steps beneath it, taken from the same event stream.

- A child session copies only its parent's deny rules when it is created, so it stays closed until Cadrega installs the full ruleset of the current mode on it. If that fails, the child keeps the denies: it asks or is refused, and never runs with wider permissions than the chat.
- A permission request or a question from a subagent appears in the chat like any other.
- A single subagent can be stopped from its row.

## MCP tools and the `cadrega_tools` gate

Cadrega's own servers (browser, Canvas and Spazio, Bots, pull requests, import, devices, Orchestra, Computers, and `cadrega_turn` for the chat's goals) and the person's [Wallet](../features/wallet.md) services are given to the chat's server as remote HTTP MCP servers. Each carries a bearer token issued for that session.

OpenCode sends the schema of every tool it is given with every request, without a limit of its own. A large Wallet service can add hundreds of kilobytes, enough to push a model past its compaction threshold on every turn. Cadrega therefore decides what is declared (`OPENCODE_EAGER_BYTES` in `opencode-protocol.ts`, with the gate in `antigravity-mcp-gate.ts`, shared with [Antigravity](antigravity.md#mcp-tools)):

- When every server's tools weigh under 48 KB together, OpenCode receives all the servers as they are.
- Otherwise it receives whole servers while they fit, Cadrega's own first, and one more server, `cadrega_tools`, whose three tools reach every server kept back: `list`, `schema` and `call`. The prompt's system text names the servers that are behind it.
- A server whose tools could not be listed when the turn started is not weighed: one of Cadrega's own is declared anyway, and any other goes behind `cadrega_tools`.
- A call through `cadrega_tools` goes to the same server with the same access, so what the person blocked in Connect stays blocked. It reads as the tool it runs: «server · tool» in the timeline, «Usa server · tool» in an approval. «Always allow» is not offered for a call through the gate, because it would allow every tool behind it.

## Context and compaction

- The context indicator is read from the token counts of each step of the root session and from the model's limits as the turn's server reports them (`GET /config/providers`); the observation is named `opencode-context-usage`.
- OpenCode compacts its own context. The request it writes for that and the summary that answers it are not shown as messages: one row, «Contesto compattato», stands for them.
- If the first answer after a compaction fills the context again, the instructions and tools of the session alone exceed the model's threshold, and OpenCode would compact forever. Cadrega stops the turn with a `context_limit` failure that says so and suggests a model with a larger window or fewer MCP servers.

## Timeline

- File edits (`edit`, `multiedit`, `apply_patch`, `write`) show as inline diffs. A `write` over an existing file shows the new content only, without counts, because OpenCode keeps no earlier version.
- OpenCode's own to-do list (`todo.updated`) is the chat's plan. Cadrega's [turn plan](../features/turn-plan.md) tool is not offered to OpenCode.
- `show_widget` and `canvas_show` draw in the chat as for the other providers (see [visuals](../features/visuals.md)); images returned by tools are kept as attachments.
- The native OpenCode session is titled with the first non-empty line of the first message, 80 characters at most.

## Forks

A fork at the end of a turn is native (`POST /session/:id/fork`), prepared on a short-lived server in the source's folder, with no model request. The copy is checked message by message, and the source session is left untouched. A session that is still working cannot be forked. See [forks](../features/forks.md).

## Failures

A failure OpenCode states is classified by its name, HTTP status and the provider's own error code (`opencodeFailure`): sign-in and payment problems as `auth`, a full context as `context_limit`, quotas as `usage_limit`, HTTP 429 as `rate_limit`, the rest as `provider`. A lost server or stream, a broken connection or an HTTP 5xx answer of the server is `transport`, which is retryable; an HTTP 4xx answer of the server is `provider`, with the code `http_<status>`. A failure to start (OpenCode not installed, too old, no ready line) is a plain message without a class. An abort is never reported as a failure. See [provider limits](limits.md).

## Limits

- OpenCode is not offered as a realtime voice.
- No scanner reads OpenCode's sessions for tokens or cost, and no limits are read for it, so [Usage](usage.md) shows neither. The live context indicator is available.
- Cadrega shows an update notice for OpenCode but never updates it: use `opencode upgrade` or your package manager.
- Only the OpenCode 1.x wire is implemented. The version check has a floor and no ceiling: a later major version is not refused at start, and nothing is verified against it.
- Every prompt runs OpenCode's `build` agent; the person's other OpenCode agents cannot be chosen from Cadrega.
- The `cadrega_tools` gate weighs only the servers Cadrega gives. MCP servers of the person's own OpenCode configuration stay declared whole, and large ones can alone cause the compaction loop described above.

## Verification

- `packages/providers/src/opencode.test.ts`: whole turns against a stand-in server: one server, password and MCP token per chat, the permission modes and a live mode change, questions, steering, subagents and their rulesets, Stop, forks, a lost and recovered stream, the `cadrega_tools` gate, and compaction with its loop breaker.
- `opencode-client.test.ts`, `opencode-normalizer.test.ts`, `opencode-models.test.ts`: the wire, the event normalization and the catalog parser.
- There is no native-account smoke for OpenCode in this release; check a real turn by hand after changing the adapter.
