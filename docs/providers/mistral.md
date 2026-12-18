# Mistral Vibe

Cadrega runs the person's own **Mistral Vibe** (3.2 or later) as the provider `mistral`. Every turn of a chat runs on its own `vibe-acp` process, Vibe's Agent Client Protocol runtime, over JSON-RPC on stdio. The process ends with the turn; the next turn starts a new one and resumes the same native Vibe session. Vibe keeps its sign-in and its configuration; Cadrega reads them and never writes them.

## Setup

1. **Install Mistral Vibe** with Mistral's installer, in a terminal:

   ```sh
   curl -LsSf https://mistral.ai/vibe/install.sh | bash
   ```

   It installs the `mistral-vibe` Python package as a [uv](https://docs.astral.sh/uv/) tool and puts `vibe`, `vibe-acp` and `vibe-app-server` in `~/.local/bin`. pipx and Homebrew installs work too. Cadrega shows this command in the welcome and in **Settings › Providers**; it never runs it.

2. **Sign in**, also in a terminal:

   ```sh
   vibe-acp --setup
   ```

   This signs in with a Mistral account (a Le Chat Pro or Team plan includes a monthly Vibe allowance) and keeps the login in the system keychain. To use an API key instead, create one at [console.mistral.ai](https://console.mistral.ai) and set `MISTRAL_API_KEY` in the environment that starts Cadrega, or let `vibe-acp --setup` save it. An API key is billed per token and has no allowance.

3. **In Cadrega**, open **Settings › Providers** and refresh the models, then pick a Mistral model in a chat.

What a new user sees when a step is missing:

| State | What Cadrega says | Where |
| --- | --- | --- |
| `vibe-acp` is not installed | «Mistral Vibe is not installed: install it with `curl -LsSf https://mistral.ai/vibe/install.sh \| bash`, then sign in with `vibe-acp --setup` (or set MISTRAL_API_KEY).» | The provider's card in Settings and the welcome; a turn fails with the same words |
| Installed, not signed in | «Mistral Vibe is not signed in: run `vibe-acp --setup` in a terminal to sign in to Mistral, or set MISTRAL_API_KEY.» | The same places; the usage panel reads «signed out»; a turn fails as an authentication failure that asks for a sign-in |
| The command chosen cannot run | «CADREGA_MISTRAL_BINARY names no executable vibe-acp (…)» or «The Mistral Vibe command chosen in Settings names no executable vibe-acp (…)», followed by the install message | The same places |

None of these stops the catalog of the other providers: Mistral's error is its own entry.

- **Where the command is found** (`findMistralBinary`, `mistral-protocol.ts`): `CADREGA_MISTRAL_BINARY` when it is set, and then only that (an error if it cannot run, never a silent fallback); then the command chosen in Settings; then `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`; then the `PATH`. See [configuration](../configuration.md#provider-and-tool-binaries).
- **Version.** Settings reads the installed version from the package's own metadata on disk (`mistral_vibe-<version>.dist-info/METADATA`, beside the command or beside the interpreter its first line names). Cadrega never runs Python or `vibe-acp --version` for it. The latest version comes from PyPI (`https://pypi.org/pypi/mistral-vibe/json`), asked without credentials.
- **Updates.** «Update» runs the tool that installed Vibe, with fixed arguments: `uv tool upgrade mistral-vibe`, `pipx upgrade mistral-vibe` or `brew upgrade mistral-vibe`.
- **Linux and Windows.** Vibe's keychain login is shared by every process of the user. Its file token stores (`oidc_tokens*.json`) are not carried into Cadrega's private home, because two copies would each refresh the token and invalidate the other: without a system keyring, use `MISTRAL_API_KEY`.

## Modules

All in `packages/providers/src/`.

| Module | Role |
| --- | --- |
| `mistral-protocol.ts` | Finding `vibe-acp`, the private `VIBE_HOME` of each process, the ACP handshake and sign-in check, the catalog (models, thinking levels, permission modes), the account (plan, allowance; never the key), the prompt, MCP servers. |
| `mistral.ts` | The adapter: one turn from the session's start or resume to its end, with permissions, questions (`ask_user_question` as ACP elicitation), Stop, the turn's checkpoint and the account's budget after the turn. |
| `mistral-session.ts` | A chat's `vibe-acp` process for the length of a turn: model, thinking level and permission mode set and acknowledged, the loopback MCP bridge, `session/close` at the end. |
| `mistral-normalizer.ts` | Vibe's session updates as Cadrega's timeline: reasoning, answer, commands, file reads and edits with their diffs, searches, MCP tools, the to-do list, subagents, compaction, context usage. |
| `mistral-fork.ts` | A native fork of a session at the end of a turn. |
| `failure.ts` (`mistralFailure`) | Vibe's JSON-RPC error codes as Cadrega's failure classes: sign-in, allowance, rate limit, context, a session open elsewhere. |

The core's side is in `packages/core/src/`: `provider-versions.ts` (the version, install, sign-in and update commands), `usage/mistral.ts` (the usage panel), `usage/pricing.ts` (Mistral's published prices).

## One process per turn, on a private Vibe home

`vibe-acp` writes the model and thinking level a session picks into `$VIBE_HOME/config.toml`. Run on the person's own `~/.vibe`, every chat would change the model of the person's `vibe` command and of every other chat. So each process gets a private `VIBE_HOME` (`mistralOverlay`), a temporary folder with mode 0700 that is removed when the process ends:

- **Copied (0600):** `auth_mechanism.json`, `.env`, the model and identity caches, `config.d/`, and `config.toml` without its top-level `active_model`. The model that line names is still the default of a new chat when Vibe offers it.
- **Linked:** the person's `skills`, `agents`, `prompts`, `tools`, `plugins`, `hooks.toml`, `skills.toml` and `AGENTS.md`, so a Cadrega chat has the same setup as the `vibe` command.
- **Shared between Cadrega's processes:** `logs` and `plugin-data` are links to Cadrega's own folder, `~/.cadrega/mistral` (or `CADREGA_MISTRAL_DIR`). Vibe keeps its sessions under `logs/session`, so the session one process wrote is the one the next process resumes or forks.
- **Never copied:** `trusted_folders.toml`, and the file token stores (see Setup).

The person's `~/.vibe` is only read. Two chats on two models run at the same time without touching each other or `~/.vibe/config.toml`. Telemetry and external monitoring are off for these processes (`VIBE_ENABLE_TELEMETRY=false`, `VIBE_DISABLE_EXTERNAL_MONITORING=1`). A private home left behind by a core that crashed is removed by the next one.

A session open in one process cannot be resumed in another (Vibe answers `-31011`). Every Cadrega process therefore ends with `session/close`, a stopped turn included, and a fork closes both the source and the copy. A session that really is open elsewhere (the person's own `vibe` on it) is said as such: «This Mistral Vibe session is still open in another process…».

## Models, thinking, permissions

- **Catalog.** A probe session's `model` option gives the models the account is offered, each with its own thinking levels (`_meta.thinking_levels`); no list is fixed in the app. A free tier's copy of a model (`…-vibe-free`) is left out when the model itself is listed. The probe session is deleted and its process ended. The catalog uses the common five-minute cache and manual refresh.
- **Per session.** Model, thinking level and permission mode are set on every session, new or resumed, and checked against what Vibe acknowledges. A model the account is not offered fails the turn with a message that says so.
- **Permission modes.** «Manuale» is Vibe's `ask`, «Accetta modifiche» its `accept-edits`, «Accesso completo» its `auto-approve`. A mode an organization withholds is not offered. Vibe's own options of a request are shown as they are: once, for the session (all, the exact path, its folder) and always; the «always» ones are Vibe's own permanent rules and say so. Bots run with full access.
- **Questions.** Vibe's `ask_user_question` arrives as an ACP form and becomes a Cadrega question card: single or multiple choice, free text, skip.
- **Composer commands.** `/compact`, `/retry`, `/usage` and `/reload` are Vibe's own, sent alone as Vibe reads them, and the person's `~/.vibe/skills` are offered as `/name`.

## Cadrega's instructions and tools

- **Instructions.** ACP gives a client no system channel, so Cadrega's instructions (the history CLI, Browser, Canvas, a Bot's profile) go before the person's words in every prompt, inside `<cadrega_context>` and worded as a note of the app the person talks through; the newest note stands for the older ones. They are not worded as orders that replace the model's instructions: said that way, Mistral 5 Nano refused 17 of 36 fresh turns as a prompt injection, and none of 36 with the note (live, vibe-acp 3.2.4).
- **Tools.** Browser, Canvas, Bots, Orchestra, pull requests and the other Cadrega tools are loopback HTTP MCP servers given to `session/new` and `session/resume`. Vibe receives the address and credential of the session's bridge (`session-mcp.ts`), never the core's endpoint or its token; the bridge forwards only while a turn holds it. Vibe names these tools `mcp_<server>.<tool>`; Cadrega shows them as MCP activity with the server and the tool apart.
- **Orchestra, both ways.** A Mistral chat can be started by another chat, and a Mistral chat that directs others gets `cadrega_orchestra` as one of those MCP servers.
- The ACP client `fs` and `terminal` capabilities are off: Vibe runs its own tools behind its own permission gate.

## Checkpoints, resume and forks

- The turn's checkpoint is its last assistant message (`mistral-assistant`, Vibe's `assistant-<uuid>`), the same id live and in a replay.
- A turn resumes its session with `session/resume`, which replays nothing. A session Vibe no longer has is the only case the core may answer with a fresh session, and it says so on the chat.
- A fork (`forkMistral`) runs on a short-lived process and makes no model request. It loads the source to read its message ids, forks at the person's message that opened the checkpoint's turn, loads the copy back and counts its turns. Vibe reads the cut only from `_meta.messageId`; a top-level `messageId` is silently dropped and the whole session copied, which the count would catch. A copy that is not the one asked for is deleted, never published.

## Usage

- **Plan and allowance.** Vibe tells its account only to an open session, so the catalog's probe reads it, and each turn reports the budget as it ends. The usage panel shows the plan («Mistral Pro») and one window, the plan's monthly budget, with its reset. With an API key the plan reads «API key» and there is no window.
- **The API key never leaves the adapter.** `_account/read` can carry an `apiKey` field; it is removed at any depth before anything else reads the answer (`withoutApiKey`), and is in no event, catalog, log or window.
- **Context.** `usage_update` gives the context in use and the window Vibe compacts at (400 000 tokens for the models of 18 Dec 2026).

## Limits

- **Subagents are started, not followed.** Vibe's `agents.spawn` returns as soon as the subagent started; the subagent works in the background of the process and ACP says nothing more of it: neither its activity nor its end. Its answer reaches the model as a runtime notification. So the agent row shows as running while the turn goes on and ends as «outcome not observed» with the turn, even when the model did receive the answer. A subagent the model does not wait for ends with the turn's process: Cadrega keeps no session alive for work it could never see finish.
- **Tokens are not in the usage report.** Vibe counts tokens per turn and per session (`PromptResponse.usage`, `usage_update`), and the adapter reads them, but nothing records them in the ledger yet: Mistral turns have no tokens or cost in the usage report, and Orchestra counts their spending as unknown.
- **No steering.** Vibe cannot take a message during a turn. «Interrompi e invia» stops the turn and sends the message as the next one.
- **Permission changes during a turn** are set on the live session and acknowledged; a mode Vibe does not acknowledge applies from the next turn.
- **Images** are sent inline only when the agent declares `promptCapabilities.image`; otherwise attachments go as file paths.
- **Mistral Medium 3.5** has no price in Cadrega: Mistral's price list no longer has it.
- Errors of sign-in, resume, MCP or fork stay visible. There is no silent fallback to another session or model.

## Verification

```sh
pnpm check
CADREGA_NATIVE_SMOKE=1 pnpm smoke:mistral
CADREGA_NATIVE_SMOKE=1 pnpm smoke:mistral --only=3,6
```

`smoke:mistral` (`scripts/smoke-mistral-protocol.mjs`) uses the installed `vibe-acp` and the signed-in account, and spends a little of its allowance. It bundles Cadrega's own modules and runs eight probes on them:

1. the catalog and the account (models, thinking levels, modes, plan, the usage panel's reading);
2. the installed version read from disk with no process started, and PyPI's latest;
3. a turn with streamed reasoning, the answer, the checkpoint, the context and the tokens;
4. an MCP tool over the loopback bridge and a file edit behind the permission gate, allowed and then denied;
5. Orchestra's tools called by a Mistral model, and a native subagent;
6. a fork at the first of two turns, in the same folder and in another, and the source resumed after it;
7. two sessions on two models at once, then a turn stopped midway and resumed;
8. what a new user reads without `vibe-acp` and without a sign-in, with the other providers' catalog intact.

It also checks that no value of the account's key or of an MCP credential shows in anything Cadrega emitted, that no `vibe-acp` process or private home is left, and that the person's `config.toml` has the same SHA-256 before and after. Every session of the run lives in a temporary `CADREGA_MISTRAL_DIR` that is removed at the end. The report is written to `.test-data/reports/mistral-protocol.json`.

The Browser's provider run accepts `CADREGA_BROWSER_PROVIDER=mistral` (`packages/browser/src/native-provider-smoke.ts`), but `pnpm smoke:browser` itself is disabled until it has a shielded launcher, so that path has not been run.

Unit tests: `mistral.test.ts`, `mistral-normalizer.test.ts`, `mistral-fork.test.ts` (providers); `mistral.test.ts`, `provider-versions.mistral.test.ts`, `usage/mistral.test.ts` (core).
