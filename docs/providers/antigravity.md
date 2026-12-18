# Antigravity

Cadrega runs Google's official **Antigravity CLI** as an ACP server (`agy acp`, 1.5 or later) with its own installation and its own sign-ins. The person's own `agy` and the Antigravity app can coexist with Cadrega: their credentials, conversations, plugins and processes stay separate, and an account signed in to the person's `agy` does not authenticate Cadrega.

## Setup

1. In **Settings › Providers**, install Antigravity, then sign in with Google (**Add account › Gemini account** adds further Google accounts).
2. Complete the sign-in in the browser and wait for Cadrega to confirm access to the models. The available models depend on the account and are read from the provider.

- Installation only starts from the explicit action in settings. Status checks never download packages or start the model.
- An ordinary request with expired credentials asks the user to sign in again from settings; non-login processes never open a browser on their own.
- Moving from the retired Python runtime (`agy_acp_server` 1.4/1.5.2) needs one new installation and one new sign-in per account: the old runtime and its `acp_token.json` are left where they are (older Cadrega builds sharing the folder keep using them) and are never read.

### Manual installation

Install the [Antigravity CLI](https://antigravity.google/docs/getting-started) and set `CADREGA_ANTIGRAVITY_BINARY` to its `agy` executable (see [configuration](../configuration.md)); a launcher link is kept as given. An invalid explicit path is an error; it never silently switches to another runtime. An `agy` on `PATH` is never picked up on its own: it is the person's, updated on their schedule.

## Accounts and isolation

- `CADREGA_ANTIGRAVITY_DIR` selects Cadrega's private Antigravity directory (by default under `~/.cadrega/antigravity/`).
- The installed CLI lives in `runtime/agy/<target>/versions/<release>` (`<target>` as Google names it, such as `darwin_arm64`; `<release>` the first half of the archive's SHA-512) and is shared by all accounts; `runtime/agy/<target>/active.json` points at the active release.
- The first Google account (`antigravity:default`) uses `profile/`, unless `CADREGA_ANTIGRAVITY_PROFILE_DIR` names another folder. Further accounts are recorded in `accounts.json` and each gets `accounts/<id>/`. Removing an account deletes its record and its own folder, never the shared runtime; a profile folder given through `CADREGA_ANTIGRAVITY_PROFILE_DIR` is never deleted.
- Each process runs `agy acp --gemini-dir <profile> --app-data-dir antigravity-acp` with `GEMINI_HOME=<profile>` and `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`. Since 1.5.16 the CLI ignores `AGY_ACP_FORCE_FILE_STORAGE` and `SSH_*` on macOS and would otherwise share one login through the Keychain; with the switch it reads and writes only `<profile>/antigravity-acp/antigravity-oauth-token`. A profile counts as signed in only when that file is there (a regular file, not a link).
- Inherited Google and Gemini credentials and project selectors (`GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_PROJECT` and similar), `BROWSER` and the retired runtime's variables are removed. Authentication is never copied from the person's `agy` folder, and other providers are not touched.

## Sign-in

`agy acp` answers a session without a sign-in with `-32000 Authentication required`. On `authenticate` it starts its own loopback listener (`http://localhost:<port>/auth/callback`) and opens Google's page (`https://accounts.google.com/o/oauth2/auth`, PKCE) through the `open` (macOS) or `xdg-open` (Linux) on its `PATH`; it ignores `BROWSER`.

- Each process gets its own folder first on `PATH` with a command of that name. A Google sign-in page never opens from there: in a chat or a model probe it is dropped; in the settings sign-in its address is written to that attempt's file, validated (`antigravityLoginUrl`: Google's origin, one `state`, a `code` response, a loopback callback on a port from 1024) and shown as **Open sign-in** / **Copy link**, opened once by the window that started it. Any other `open` (the agent's own `open page.html`) goes on to the system's command.
- The sign-in completes when the browser reaches the CLI's listener; Cadrega then confirms the token file and the account's models. Cancelling ends only that sign-in's own process group.
- On Windows there is no such command to stand in for: the CLI opens the page itself and Settings shows no link.

The resolver (`antigravity-installation.ts`) checks, in order: the explicit `CADREGA_ANTIGRAVITY_BINARY`, then the active managed release.

## Installer

- Reads Google's release channel (`https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<target>.json`: `version`, `url`, `sha512`) and accepts, as T3 Code does, only version 1.5.0 or later and only `https://storage.googleapis.com/antigravity-public/antigravity-cli/<version>-<build>/<folder>/cli_<os>_<cpu>[_musl].tar.gz` (`.exe` on Windows) for this platform. Downloads with time and size limits and verifies the SHA-512 before extraction.
- If the Node transport fails with a timeout or connection drop, it retries once with its own `curl` process restricted to HTTPS, time and size; the result must pass the same integrity checks. HTTP or integrity errors never trigger this fallback. Cancelling terminates only the download process Cadrega started. Without `curl`, manual installation remains possible.
- Size limits and the hash apply to the actual archive bytes, also when Node decompresses an HTTP-compressed body while keeping the compressed `Content-Length`.
- The archive is read in-process (no system `tar`) and must hold exactly one regular file, `antigravity`, with a valid header: paths, `./` names, links, directories, pax or long-name records, a second member, trailing data or a truncated body are rejected. Extraction happens in a private temporary directory; the new release becomes visible only when complete, by atomically switching the active pointer. An interrupted or invalid download keeps the previous version.
- The installer never starts a provider process.
- The update notice compares the installed version with the same release channel.

## Conversations

The adapter keeps the native session reported by the provider and resumes it by its identifier. Messages, activity, requests and diffs are also kept in the Cadrega history. Built-in tools use the same Browser, Canvas, Bot and pull request services as the other providers; each process only receives access issued for its own conversation.

Tool identifiers and outcomes are reported as observed. The provider can expose a delegation as a tool without a separately controllable child process; Cadrega does not invent controllable agents or successful outcomes the provider did not report.

## Steering

A message sent while the agent works joins the running turn when the runtime is the `agy` CLI, 1.5.0 or later (`antigravitySteers` in `antigravity-protocol.ts`). Cadrega sends it as another `session/prompt`: `agy` answers the earlier prompt at once and the turn goes on with the steered one, read at the model's next step. `agy` refuses a prompt while a permission request waits for an answer, so the steer is sent once that request is answered. If `agy` does not take the message into the turn, it stays in Cadrega's queue. While a run takes no steer, the queue offers «Interrompi e invia» (see [Orchestra](../features/orchestra.md#interrupt-and-send)).

## MCP tools

`agy acp` declares MCP tools to the model smallest schema first, until their schemas weigh about 57 KB. A tool past that is written to `<profile>/antigravity-acp/mcp/<server>/<tool>.json` and never declared, and over ACP there is no lazy call that reaches it (measured on 1.5.25: the cut fell between 56.5 and 59.8 KB on three tool sets, the same on Gemini and Claude models; no field of `session/new` or of `mcp_config.json` raises it). With a Wallet service of hundreds of small tools in the session, the largest schemas (`orchestra_start`, `browser`, `set_goals`) were the ones left out.

Cadrega therefore chooses what is declared (`packages/providers/src/antigravity-mcp-gate.ts`):

- When every server's tools fit under 48 KB, agy receives all the servers as they are.
- Otherwise it receives whole servers while they fit, Cadrega's own first (`cadrega_turn`, `cadrega_orchestra`, `cadrega_browser`, Bots, pull requests, import, devices, Computers, Canvas, then the rest in the given order), and one more server, `cadrega_tools`. Its three tools reach every server kept back: `list` (the servers, one server's tools, or a search by words), `schema` (one tool's description and input) and `call` (runs it and returns the tool's own result). `call`'s description names the servers kept back and, where they are few, their tools.
- A call through `cadrega_tools` goes to the same server with the same access as a declared one, so what the person blocked in Connect stays blocked. In the timeline and in an approval it reads as the tool it runs (`Run mcp_<server>_<tool>`), with that tool's input.
- agy reports such a call in two ways, and both are read: the CLI's tool name `mcp_cadrega_tools_call` with the gate's input `{server, tool, arguments}` (1.5.25), and agy's own record of an MCP call, titled «MCP Tool call», `{ServerName: "cadrega_tools", ToolName: "call", Arguments: {server, tool, arguments}}` with `_meta.is_mcp_tool_call` (seen on 2026-12-18). The arguments may be an object or its JSON text. Cadrega 3.5.3 read only the first: a widget shown through the gate in agy's own record ran, but its card never reached the chat.
- A page shown through the gate (`show_widget`, `canvas_show`), or the page of a Wallet's or an app's tool, reaches the chat as a declared call's does: drawn from its arguments while they arrive, then from the tool's result or, when agy hands none back, from the arguments the gate sent the canvas server. The turn emitter reads a call through the gate the same way for any provider (`packages/contracts/src/visual.ts`, `isToolsGateCall`, `toolsGateCall`), and a row saved as the gate's own call before then reads as the call it made when the chat is opened again.
- A server that cannot be listed at the start of the session is left to agy when it is Cadrega's own and kept behind `cadrega_tools` otherwise, where it is listed again when asked.

The registry's retired Python runtime split tools into eager and lazy by itself and is given every server unchanged.

## Forks

Forking is available from finished turns, including turns that failed on a usage limit or were interrupted.

- The ACP runtime exposes session creation and loading, but no operation that clones a verifiable native prefix up to a given turn. Cadrega therefore copies an immutable history up to the selected turn (messages, results and activity already saved); later replies and changes in the source conversation are excluded.
- Antigravity continues in a **new native session**, instructed to read that history through the scoped history CLI before continuing. The model's internal context and running subagents are not transferred. The fork dialog states this, and the transfer is not recorded as a native checkpoint.
- A fork in the current folder uses the files present at that moment. A fork into a separate worktree also requires a real file checkpoint of the selected turn and restores that state; chat history alone never stands in for a missing file checkpoint.
- In conversations that used several providers, the other providers' native sessions keep their own fork mechanism.
- The source's native identifier is never reused. A fork of a fork keeps the same boundaries across restarts and database rebuilds.

The interactive `agy` CLI documents `/fork` and `/rewind` ([CLI reference](https://antigravity.google/docs/cli/reference)), but that does not imply the ACP runtime exposes them over the protocol.

## Verification

- Installer tests (`packages/providers/src/antigravity-installation.test.ts`) use temporary archives and streams, with no authentication or model requests. They cover Google's target names, manifest substitution, resolution without implicit discovery, the explicit path, concurrency, reopening, failed replacement, cancellation, repeated installs, unsafe archives and the transport fallback.
- Runtime tests (`antigravity-runtime.test.ts`) cover the `agy acp` arguments, the forced file token storage, removed ambient credentials and the sign-in page shim (dropped for ordinary processes, captured for a login, other `open`s passed on).
- Gate tests (`antigravity-mcp-gate.test.ts`) cover which servers are declared, the listing, schema and call of the ones kept back, a server that cannot be listed, the gate's own token and path, and a core server that keeps MCP sessions reached through the session bridge.
- Fork tests (`packages/core/src/antigravity-forks.test.ts`) cover completed and failed turns, current folder and worktree, exclusion of later history, mixed-provider use, nested forks, database rebuild and reopening.
- `CADREGA_NATIVE_SMOKE=1 pnpm smoke:antigravity` checks the ACP handshake, authentication methods and declared capabilities against a real CLI (a valid `CADREGA_ANTIGRAVITY_BINARY`), using its own temporary profile and sending no model request. It also requires that the empty profile is refused with `-32000` and that the CLI logs file token storage (`AGY_CLI_FORCE_FILE_TOKEN_STORAGE`), so a version that fell back to the Keychain fails the check. Add `-- --install` to download the official CLI into a temporary directory that is deleted afterwards. The result is written to `.test-data/antigravity/native-initialize.json`. This check does not prove account access or an authenticated turn.
