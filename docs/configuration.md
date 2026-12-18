# Configuration

Cadrega is configured through its own Settings, through files it keeps in its data directory, and, for development and self-hosting, through a small set of `CADREGA_*` environment variables. This page lists the public variables the code actually reads and where configuration files live.

Cadrega does **not** load `.env` files. A variable takes effect only when it is present in the environment of the process that starts Cadrega (your shell for `pnpm dev:web` or `cadrega-core`). Provider credentials are never configured through Cadrega's environment: each provider CLI keeps its own sign-in, and other services' credentials are kept in the [Wallet](features/wallet.md).

## Who honours what

- **A repository run** (`pnpm dev:web`, the smoke scripts, and `cadrega-core` from a checkout) honours every variable below.
- **The packaged desktop app** ignores the folder, binary and feature overrides. The bundle's `Info.plist` declares only the switches it needs in `LSEnvironment` (`CADREGA_NATIVE_TIMELINE`, `CADREGA_NATIVE_COMPOSER`, `CADREGA_DEMO`); see [native shell](native-shell.md). The allow-lists are kept in `apps/shell/src/installation.rs` (`PACKAGED`, `REPOSITORY_ONLY`).
- **`cadrega-core`**, the standalone core, honours `CADREGA_DATA_DIR`, `CADREGA_PORT` and `CADREGA_RELAY_URL`, plus its command-line options (see [Connect](connect.md)).

Variables that Cadrega sets for its own child processes (access tokens for its MCP servers, the history CLI's address, process ownership marks, internal sockets) are an internal contract and are not documented here. Do not set them by hand.

## Data and folders

| Variable | Effect | Default |
| --- | --- | --- |
| `CADREGA_DATA_DIR` | The data directory: SQLite journal, settings, attachments, Canvas artifacts, Connect identity. Use a separate one for experiments. | A fresh temporary folder for `pnpm dev:web`; the app's Application Support folder for the desktop app; `~/.cadrega3` for `cadrega-core` |
| `CADREGA_ACCOUNTS_DIR` | Homes of the Codex accounts Cadrega manages | `~/.cadrega/codex-accounts/<hash of the data dir>` |
| `CADREGA_CLAUDE_ACCOUNTS_DIR` | Homes of the Claude Code accounts Cadrega manages | `~/.cadrega/claude-accounts/<hash of the data dir>` |
| `CADREGA_ANTIGRAVITY_DIR` | Antigravity runtime and account profiles | `~/.cadrega/antigravity/<hash of the data dir>` |
| `CADREGA_MISTRAL_DIR` | Cadrega's own Mistral Vibe folder: the sessions its `vibe-acp` processes share (`logs/session`) and Vibe's plugin data. The person's `~/.vibe` (or `VIBE_HOME`) is read and never written (see [Mistral Vibe](providers/mistral.md)) | `~/.cadrega/mistral` |
| `CADREGA_BOTS_DIR` | Bot workspaces | `~/Library/Application Support/Cadrega 3/bots` on macOS, `~/.cadrega3/bots` elsewhere (the packaged app uses `bots` inside its data directory) |
| `CADREGA_CHATS_DIR` | Folders of chats that have no project (one folder per day, one per chat) | `~/Documents/Cadrega 3` (the packaged app uses its own folder under `~/Documents`) |
| `CADREGA_DOWNLOADS_DIR` | Where the built-in browser saves downloads | the system Downloads folder |

The provider homes are derived from the data directory (`packages/core/src/reserved.ts`), so two data directories never share accounts unless you point them at the same folders.

## Runtime and features

| Variable | Effect |
| --- | --- |
| `CADREGA_DEMO` | `1` adds the diagnostic provider, which produces simulated output without any account. For native app bundles, pass `--demo` to `node scripts/shell/bundle.mjs`. |
| `CADREGA_NODE` | Repository shell launches can name an absolute Node executable matching the root `package.json` engines range (the version is not checked). New core, Connect client and broker processes use it with `ELECTRON_RUN_AS_NODE` removed, and the core's own Node children (its workers, the Connect host and link, the history and managed-terminal commands it gives agents) then run on that Node too: none of them starts Electron. Only the Electron helper (web surfaces) and the Screen Sharing viewer it opens are Electron. An unset, empty, relative, missing or non-executable path falls back to `CADREGA_ELECTRON` or the repository’s Electron, run as Node with `ELECTRON_RUN_AS_NODE=1`. Bundles and receipt-verified installations select their own Electron. |
| `CADREGA_EAGER_HELPER` | Repository runs: `1` starts the Electron helper with the window. By default the local window starts it only when a web page or a desktop service is first needed. |
| `CADREGA_HELPER_IDLE_MS` | Repository runs: a positive number of milliseconds turns on idle retirement of the Electron helper (see below). Unset, empty, `0` or anything else: off, and a started helper stays until Cadrega quits. Bundles ignore it. |
| `CADREGA_NATIVE_TIMELINE` | `1` draws the chat column with the native timeline instead of the web page. Bundles built by `scripts/shell/bundle.mjs` declare it in their `LSEnvironment`. |
| `CADREGA_NATIVE_COMPOSER` | `1` uses the native GPUI composer (with its drafts kept by the shell) instead of the web one. A bundle honours the value its `LSEnvironment` declares (see Build and packaging). |
| `CADREGA_WEB_OVERLAY` | Repository runs: `1` gives every window-wide layer back to the overlay page (`/?surface=overlay`), ⌘K, the image viewer and the rename and Bot dialogs included, instead of drawing them natively. The shell's own confirmations and errors stay native. |
| `CADREGA_WEB_NOTCH` | Repository runs: `1` opens the legacy web notice island page (`/?surface=notch`) in the Electron helper for the whole island instead of drawing the native GPUI notch. Without it that page is opened only for a realtime voice call. |
| `CADREGA_NATIVE_PIP` | Repository runs: `0` gives the Picture-in-Picture deck of the agents' browser pages back to the Electron helper's own window. By default the native shell draws it. |
| `CADREGA_SEMANTIC_EP` | Where the ONNX models of search by meaning run: `cpu` (the default, and what any unknown value means), `dml` (DirectML, Windows), `cuda` (NVIDIA CUDA, Windows or Linux `x64`, with CUDA and cuDNN installed) or `auto` (DirectML on Windows, CUDA on Linux, the CPU on macOS). A GPU is always followed by the CPU, and a session the GPU cannot make is made again on the CPU. |
| `CADREGA_NLEMBED_ASSET_TIMEOUT_MS` | macOS: how long search by meaning waits for Apple's embedding assets when the system has to download them, in milliseconds (1 to 120000). Past it the engine reports a timeout instead of holding its worker. Default 20000. Read by the native addon `apps/desktop/native/nlembed.mm`. See [history](runtime/history.md#engines). |
| `CADREGA_JOURNAL_FOLD` | `0` stops the persistence worker from folding the journal of finished turns between requests. See [events](runtime/events.md). |
| `CADREGA_WINDOW_FRAME` | The thin desktop on Windows and Linux: `native` asks for the system's own window frame and title bar instead of the page-drawn title bar with the system's controls over it. See [cross-platform](cross-platform.md). |
| `CADREGA_PILL` | The thin desktop on Windows and Linux: `1` shows the always-on-top voice pill, which is otherwise hidden there because it would cover the window's own controls. |
| `CADREGA_MAX_RUNS` | A positive number caps concurrently running root turns across all conversations. Unset means no global cap (one root run per conversation always applies). |
| `CADREGA_PORT` | Port of the core's loopback HTTP server. `0` (default) picks a free port. The core always binds to `127.0.0.1`. |
| `CADREGA_USAGE` | `0` turns off per-account usage and limit reads; `demo` keeps only the diagnostic provider's records. See [usage](providers/usage.md). |
| `CADREGA_USAGE_RATES` | `0` stops the at-most-daily download of the public model price table used for cost estimates. |
| `CADREGA_PULL_REQUESTS` | `0` turns off GitHub pull request lookups. See [pull requests](features/pull-requests.md). |
| `CADREGA_IMPORT` | `0` turns off importing Codex chats and its MCP server. See [import](features/import.md). |
| `CADREGA_PROVIDER_VERSIONS` | `0` stops checking installed provider CLIs for newer versions (also off with `CADREGA_DEMO=1`). |

### Idle retirement of the Electron helper

The native window starts Electron only when a web surface or a desktop service needs it. With `CADREGA_HELPER_IDLE_MS` set, the helper also ends again once it has been idle that long, and the next web surface or desktop request starts a fresh one. That new helper first receives the window's remembered state (theme, frame, sight, …) and then the request.

- **The shell's holds.** Any open, resting or closing surface, the "Apri con" list, the native composer's binding or a draft request in flight, and a quit or its question each keep the helper.
- **The helper's word.** The full desktop helper reports what only it can see with `helper.quiescence` (`apps/desktop/helper-quiescence.ts`). Retirement is fail-closed: any of the following counts as work, and so does a subsystem that is not yet registered or whose state is unknown.
  - its surfaces, viewers or unanswered closes, a message from the shell being handled;
  - any live browser page, an agent's browser run, a download, a page in picture-in-picture or in the deck, a page watched from another Computer;
  - a canvas render, preview or poster, a wallet request (app checks included), a browser request, a Connect request, Screen Sharing;
  - a dialog or sheet, a write the person chose, edits not on disk, a quit's question;
  - any window in sight (pill, deck, floating chat), DevTools, an observed chat's delegations.

  A visible pill therefore keeps the helper (the pill is shown by default). The pill's global shortcut does not: it is absent before the first helper starts, too. The most recently shown browser pages (`browserKept` in `surface-policy.json`) are never discarded, so a session that showed browser pages keeps its helper.
- **Grace, then a question.** A grace timer starts only on the helper's `quiescent: true`. Any line the shell sends, or any demand (including the core's `link.demand`), clears that word and restarts the timer. After the grace the shell asks `helper.retire`, and the helper decides after every line sent before the question:
  - **Yes:** the helper first lets go of the core's desktop link, so the core's next request asks the shell for a desktop instead of reaching it. It then closes its windows and keeps its sign-ins, and answers. The shell closes the socket and waits for the process to end: `SIGTERM` after 8 s, then `SIGKILL` for it and the processes it started after 12 s.
  - **No:** the helper stays.
  - **No answer within 4 s:** the helper is ended.

  Lines the shell sends while it waits for the answer are held. They go to the helper if it stays, or to the next helper (started at once) if it goes.
- A surface-only peer that never sends `helper.quiescence` keeps the older rule: it retires when its last surface closes and the grace has passed.

## Provider and tool binaries

Each variable replaces the command Cadrega would otherwise find on the `PATH` (or, for Antigravity, install itself).

| Variable | Tool | Default lookup |
| --- | --- | --- |
| `CADREGA_CODEX_BINARY` | Codex CLI | `codex` |
| `CADREGA_CLAUDE_BINARY` | Claude Code CLI used for sign-in, sign-out and `auth status` | the binary bundled with the optional `@anthropic-ai/claude-agent-sdk` package; Claude sessions always use the SDK's own binary (see [Claude](providers/claude.md)) |
| `CADREGA_GROK_BINARY` | Grok CLI | `grok` |
| `CADREGA_META_BINARY` | Meta Code CLI | `muse` |
| `CADREGA_ANTIGRAVITY_BINARY` | Antigravity CLI (`agy`, started as `agy acp`) | the CLI installed under `CADREGA_ANTIGRAVITY_DIR` |
| `CADREGA_OPENCODE_BINARY` | OpenCode CLI (started as `opencode serve`); when set, only this absolute path is tried | `opencode` on the `PATH`, then the official installer's `~/.opencode/bin/opencode` |
| `CADREGA_MISTRAL_BINARY` | Mistral Vibe's ACP runtime (`vibe-acp`); when set, only this command is tried, and one that cannot run is an error | the command chosen in Settings, then `~/.local/bin/vibe-acp` (Mistral's installer), `/opt/homebrew/bin`, `/usr/local/bin`, then the `PATH` |
| `CADREGA_GH_BINARY` | GitHub CLI for pull request lookups | `gh` |
| `CADREGA_HISTORY_BIN` | The `cadrega-history` command the Core names to agents (see [history](runtime/history.md#the-command)) | `dist/bin/cadrega-history`, then `target/release/cadrega-history`, then the Node script `dist/core/history.mjs` |

Two more switches change how [OpenCode](providers/opencode.md) is started:

| Variable | Effect |
| --- | --- |
| `CADREGA_OPENCODE_PURE` | `0` starts `opencode serve` without `--pure`, so OpenCode loads its external plugins. By default Cadrega passes `--pure`. |
| `CADREGA_OPENCODE_DISABLE_MODELS_FETCH` | `0` lets the catalog probe (`opencode models`) fetch OpenCode's model list from the network. By default the probe runs offline. |

## Connect

| Variable | Effect |
| --- | --- |
| `CADREGA_RELAY_URL` | Relay used by `cadrega-core start --connect`, `pair` and `pair-accept`: a `wss://` origin (`ws://` on loopback only). When unset, the relay saved in Connect settings is used; when none was ever saved, the default relay `wss://relay.cadrega.app`. A relay cleared in Connect settings is not replaced by the default. See [Connect](connect.md#the-default-relay) and `services/relay/DEPLOY.md`. |

Connect is off by default, and the default relay is only named until you turn Connect on or pair a computer. In the desktop app the relay is set in **Settings › Computer › Avanzate › Ponte** and saved as `bridge` in `connect/settings.json` in the data directory. `CADREGA_RELAY_URL` is read by `cadrega-core` only, not by the desktop app.

## Wallet

| Variable | Effect |
| --- | --- |
| `CADREGA_WALLET_NO_BROWSER` | `1` does not open the system browser for OAuth sign-ins (useful in tests and headless runs). |
| `CADREGA_WALLET_CLIENT_METADATA_URL` | URL of the OAuth client metadata document the Wallet presents to servers that support it. |
| `CADREGA_WALLET_CALLBACK_PORT` | Fixed loopback port for OAuth callbacks instead of a random one. |

## Build and packaging

| Variable | Effect |
| --- | --- |
| `CADREGA_BUILD_READABLE` | `1` builds without minification, for profiling and stack traces. |
| `CADREGA_SIGN_IDENTITY` | Code-signing identity used by `scripts/electron-app.mjs` and `scripts/shell/bundle.mjs`. Without it the app is signed ad hoc: its designated requirement is then its own code hash, so the Keychain's «Always Allow» for its items (`it.cadrega.shell.drafts`, `it.cadrega.shell.wallet`, `Cadrega 3 Safe Storage`) holds only until the next build. With a Developer ID identity it holds across updates. |
| `CADREGA_NATIVE_COMPOSER` | Read by `scripts/shell/bundle.mjs`: `1` enables the native composer in the bundle it builds. |

## Diagnostics

Repository runs of the native shell only; a bundle ignores them.

| Variable | Effect |
| --- | --- |
| `CADREGA_MOTION_SLOW` | A positive number makes every flight of the sidebar and the Bots' rail that many times longer (`4` turns 300 ms into 1.2 s), to look at one frame by frame. See [native shell](native-shell.md#frame-cost-and-motion). |
| `CADREGA_REDUCE_MOTION` | `1` makes the shell move as macOS's Reduce Motion asks, without changing the Mac's own setting. |

Feature pages name the diagnostic switches of their own area (traces, fixtures and scenes for checks); the full list a repository run may pass on is `REPOSITORY_ONLY` in `apps/shell/src/installation.rs`.

## Node's compile cache

`NODE_COMPILE_CACHE` is Node's own variable, not Cadrega's. The native shell sets it for the Core, its workers and the Connect processes to `cache/node-compile/<version>` inside the data directory, so compiled code is reused across launches and never across versions. A repository run that already sets `NODE_COMPILE_CACHE` keeps its own folder. A bundle does not inherit `NODE_*`, `ELECTRON_*` or `DYLD_*` variables from the environment that started it (`BOOTSTRAP` in `apps/shell/src/installation.rs`), so there the folder is always Cadrega's own. Deleting the folder is safe: it is filled again at the next launch.

## Tests

| Variable | Effect |
| --- | --- |
| `CADREGA_NATIVE_SMOKE` | `1` allows smoke tests that use real provider accounts and quotas. |
| `CADREGA_NATIVE_ACCOUNT_SMOKE` | `1` allows the Codex multi-account smoke (`pnpm smoke:accounts-native`); also requires `CADREGA_ACCOUNTS_DIR`. |
| `CADREGA_BROWSER_PROVIDER` | `grok` or `meta` restricts the browser provider smoke to one provider; otherwise it runs Codex, Claude and Grok. |

See [verification](verification.md) for the commands.

## Configuration files and examples

- **User configuration** lives in the data directory and is written by the app (Settings, accounts, Bots, Routines, Wallet). Edit it through the app, not by hand. Sealed Wallet credentials cannot be read outside the desktop process.
- **iOS app**: copy `apps/ios/Config/Local.xcconfig.example` to `apps/ios/Config/Local.xcconfig` and set your development team and, optionally, your own bundle identifier. See `apps/ios/README.md`.
- **Connect relay**: `services/relay/wrangler.json` is the Cloudflare Worker configuration (Durable Objects, EU jurisdiction, logging off), for the default relay and for one you deploy. See `services/relay/DEPLOY.md`.
