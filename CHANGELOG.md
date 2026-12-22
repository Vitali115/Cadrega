# Changelog

All notable changes to Cadrega are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.5.5] - 2026-12-22

Updated **Claude Agent SDK to `0.3.354`** (CLI `2.1.354`) with native **Claude Opus 5.6** and **Claude Sonnet 5.6** support, refreshed bundled usage pricing for Claude 5.6 and Gemini 4, and fixed Windows one-click Claude SDK / npm CLI installation and global npm fallback detection.

### Added

- **Claude Agent SDK `0.3.354` & Claude 5.6 models (`package.json`, `packages/providers/src/catalog.ts`)**: updated the optional `@anthropic-ai/claude-agent-sdk` dependency from `0.3.321` to `0.3.354` (CLI `2.1.354`), surfacing **Opus 5.6** (`claude-opus-5-6`) and **Sonnet 5.6** (`claude-sonnet-5-6`) natively while moving Opus 5.5 and Sonnet 5.5 to secondary models, and fixed `claudeLabel()` so SDK `0.3.354`'s API-key default description (`"Use the default model (currently Opus 5.6)"`) renders cleanly as **Opus 5.6**.
- **Claude 5.6 & Gemini 4 usage pricing (`packages/core/src/usage/pricing.ts`, `antigravity.ts`, `rates.json`)**: refreshed bundled LiteLLM list prices to include `claude-opus-5-6` and `claude-sonnet-5-6`, enabled `gemini/gemini-*` prefixed LiteLLM fallback entries (while keeping bare keys authoritative) so **Gemini 4** (`gemini-4-carbon`, `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-helium`, `gemini-4-argon`, `gemini-4-live`) are priced out of the box, and generalized Antigravity transcript model-name normalization for Claude 5.x and Gemini 4.

### Fixed

- **Windows official `npm.cmd` / `npx.cmd` shim parsing (`packages/providers/src/windows-shim.ts`)**: strictly recognizes Node.js's official `npm.cmd` and `npx.cmd` wrappers (`NODE_EXE`, `NPM_CLI_JS`/`NPX_CLI_JS`, `NPM_PREFIX_JS`) and launches `node.exe` directly with `shell: false`, unblocking one-click npm installs and updates on Windows for Claude SDK, Codex, and OpenCode without weakening arbitrary-shim rejection.
- **Windows shim diagnostics (`packages/core/src/provider-versions.ts`)**: surfaces `CADREGA_WINDOWS_SHIM` with its safe enum reason (never paths or credentials) instead of collapsing it into a generic `"CLI update failed"`.
- **Global npm Claude SDK detection (`packages/providers/src/claude-sdk.ts`, `packages/core/src/provider-versions.ts`)**: `detectUserClaudeSdk()` now also checks global npm `node_modules` roots derived from the environment (`NPM_CONFIG_PREFIX`, `%APPDATA%\npm`, `PATH` siblings) alongside Cadrega's managed prefix, selecting whichever copy is newer so running `npm install -g @anthropic-ai/claude-agent-sdk` from the Terminal works as advertised.
- **Retry after manual Terminal install (`apps/renderer/src/settings/cliParts.tsx`, `onboarding/providerSteps.tsx`, `ProviderRows.tsx`, `packages/core/src/provider-versions.ts`)**: clicking **Retry** after a failed install now rechecks disk first, clears the stale install error, resets the Claude SDK loader, and advances directly to sign-in when the CLI is already installed instead of blindly re-running `install()` or requiring an app restart.

## [3.5.4] - 2026-12-18

Native **Mistral Vibe (`vibe-acp`)** provider across core, renderer, native macOS shell, and iOS — complete with official 5-stripe branding, 12 iconic animated pixel cats, real subagent transcripts from Vibe's session store, bidirectional Orchestra, and native fork — plus a redesigned zero-lag narrow-column **Riepilogo / Ambiente**, reliable parked subagent transcript refresh, and visual card rendering through the `cadrega_tools` gate.

### Added

- **Mistral Vibe provider (`"mistral"`, `packages/providers`, `packages/core`, `apps/renderer`, `apps/shell`, `apps/ios`)**: first-class ACP v1 provider (`vibe-acp`) with isolated per-process `0700` `VIBE_HOME` overlays, `MISTRAL_API_KEY` redaction, interactive API-key login and CLI install/update with offline metadata version detection, usage budget & pricing tracking, bidirectional Orchestra, and native `_meta.messageId` fork (`docs/providers/mistral.md`).
- **Mistral brand identity & 12 pixel cats (`apps/renderer`, `apps/shell`, `apps/ios`)**: official 5-stripe brand logo and monochrome mark, satin 3D provider relief (`mistral.png`), dedicated **Mistral** flame default color preset (`#ff8205` / `#c94f00`) across Settings, native shell, and iOS, and 12 animated pixel cats (`MistralCatCreature`) with Mistral's iconic coat palette byte-identical between Web and Rust.
- **Mistral subagent transcripts & real completion status (`packages/providers/src/mistral-subagents.ts`)**: reads Vibe's on-disk unified session store read-only while child sessions run to stream reasoning, tool calls, diffs, outputs, token totals, and real `completed`/`failed`/`stopped` outcomes for both `agents.spawn` and follow-up `agents.send_message` turns.

### Fixed

- **Riepilogo / Ambiente in narrow columns & drag/swipe performance (`apps/shell`)**: keeps the pinned `361 pt` card docked beside messages at `>= 741 pt` (leaving messages readable and the composer full width in splits and medium columns, and reserving reader space for paired chats in wide `Normal-Full`). Below `741 pt`, the pinned card now auto-tucks cleanly just like `FullTab` — preserving the user's pin, giving messages the full column with their normal top fade, eliminating per-pixel `NSWindow` resize lag during divider drags, and opening a fixed `361 pt` transient popover on demand via the header or strip toggle (dismissed reliably by `Esc` even when the composer or timeline has focus, by clicking outside, or by toggling, while keeping notifications inside window bounds).
- **Parked subagent tabs showing «Nessuna attività registrata.» (`packages/client`)**: `Client.select()` and `Client.followLanes()` now serialize `events.scopes` updates, re-register open lanes after reconnecting or returning from parked tabs, and reload tail-following or empty lanes without disturbing readers scrolled back into older history or losing buffered events during overlapping reads; live `executions` pushes also no longer get overwritten by stale `executions.list` responses.
- **Widgets, boards and app pages shown through the `cadrega_tools` gate (`packages/contracts/src/visual.ts`, `packages/providers`, `packages/core/src/canvas-show.ts`)**: a `show_widget`, `canvas_show`, or Wallet/app tool called through the gate's `call` proxy now renders its card in the chat for every provider (with camelCase/JSON-string argument unwrapping, approvals, streaming, and >16 KB DB read-back).
- **Subagent account-tint fidelity (`apps/shell/src/timeline/worklog/tint.rs`, `apps/ios`)**: fixed `native_preset()` and `account_presets()` so Mistral's default palette and user-selected account colors are respected consistently across macOS and iOS.

## [3.5.3] - 2026-12-17

New 4-step **Welcome 3.5** onboarding with interactive WebGL 2 planet, redesigned **Settings › Providers & Models**, cleaner zero-provider empty state across native macOS and React, rich assistant reply rendering, faster new tabs, freer floating chat placement, and provider auth/CLI reliability fixes.

### Added

- **Welcome 3.5 guided onboarding (`apps/renderer/src/onboarding/`)**: split 2-column setup modal with the trailer's WebGL 2 sunrise planet (clickable to replay, with static fallback), real auto-detection of installed CLIs, connected accounts, Voice, Audio Transcription, and default permissions, plus one-click CLI install/update, OAuth verification code entry, and Claude API key setup.
- **Redesigned Settings › Providers & Models (`apps/renderer/src/ProviderSettings.tsx`, `DefaultModels.tsx`, `ProviderVersions.tsx`)**: unified header with inline default model switcher, satin 3D provider reliefs across **Account** (segmented tick-bar usage meters, account detail sub-view, and unconfigured provider rows), **Models** (`⌥ 1–⌥ 5` composer shortcuts + filterable catalog + JSON export), and **Versions** (1-click CLI install/update with live progress phases and multi-binary switching).
- **Zero-provider empty state parity (React & native GPUI shell)**: clean centered orbital 3D illustration (adaptive Light/Dark `@2x` assets in GPUI) and single **Connect a provider →** CTA while keeping empty new chats clean once a provider is connected.
- **Richer assistant reply rendering (`apps/shell`, `apps/renderer`, `packages/core`)**: distinguishes grouped source citations, navigation links, file references with line numbers, linked pages, and copyable HTML blocks natively in GPUI and React.
- **Free floating chat positioning & faster new tabs**: floating chats can now be dragged freely anywhere in the workspace with gentle bottom re-docking within 36 pt (preserving the clean `Senza progetto` tray on unstarted chats and keeping the header always visible on started chats); opening `+` new tabs now responds immediately via optimistic opens, hover prewarm, and faster layer readiness.
- **Muse Code rebrand & refreshed SVG mark**: updated the Muse vector silhouette and **Muse Code** labels consistently across native GPUI, React pickers, notch/island, sidebar, and core.

### Fixed

- **Provider authentication & CLI packaging (`packages/core`, `packages/providers`)**: fixed Gemini (`agy acp --login`) OAuth verification code completion (`accounts.completeLogin` / `antigravity.completeLogin`), moved optional Claude SDK runtime loading on-demand outside the `.app` bundle, hardened managed account removal, and reported live CLI update phases.
- **Canvas accidental Panoramic View**: clicking inside Canvas Shadow DOM controls or using `⌘ + scroll` over a Canvas tab no longer triggers Panoramica accidentally.
- **Windows Cross-platform CI (`packages/workspace`)**: guarded POSIX-only `0700` permission-bit, executable-mode, and `\n`/`\t` filename assertions so the Windows portable test suite passes cleanly.

## [3.5.2] - 2026-12-16

Real one-click in-app auto-updater across macOS, Windows, and Linux, with cryptographic verification and clean restart.

### Added

- **One-click in-app auto-updater (`packages/core`, `apps/shell`, `apps/desktop`, `apps/renderer`)**: clicking **Update · vX.Y.Z** / **Aggiorna · vX.Y.Z** now streams the release asset inside Cadrega with live progress (`%`), cancel support, and mandatory SHA-256 verification against `SHA256SUMS` from the same pinned GitHub Release before staging.
- **Native macOS bundle verification & atomic swap (`apps/shell/src/update.rs`)**: extracts and verifies `Info.plist` (`app.cadrega.desktop` + anti-downgrade semver), `codesign --verify --deep --strict`, signing `TeamIdentifier` pinning against the running app, `spctl --assess` Gatekeeper/notarization verification, and CDHash re-verification right before replacing `.app` with automatic rollback on failure after the normal `quit.rs` save preflight. Automatically moves `AppTranslocation` launches into `/Applications/Cadrega 3.app` (or `~/Applications/Cadrega 3.app`).
- **macOS menu bar check (`Cadrega › Check for Updates…` / `Controlla aggiornamenti…`)**: forces an immediate release check on demand with live feedback if already up to date.
- **Windows & Linux self-update**: silent NSIS upgrade (`/S /RELAUNCH`, waiting up to 15 s for app exit) on Windows, atomic `$APPIMAGE` swap with rollback on Linux AppImage, and verified `.deb` / portable installer handoff otherwise.

## [3.5.1] - 2026-12-16

UI cohesion pass, composer modes & provider slash commands, native Codex Goal/Plan integration, and shell/composer reliability fixes.

### Added

- **Unified Design System across native macOS shell & React surfaces**: aligned 52 px toolbars, 36 px capsule controls, 32 px circular icon buttons (`24 px` tab close buttons), unified confirmation sheets («Abilitare Accesso completo?», confirmations, destructive actions), redesigned **Pagina** (Spazio) library view, and a single unified **Nuovo Bot** creation flow with empty-rail Bot Cubo cue.
- **Six adaptive monochrome empty-state illustrations**: **Canvas** («Il primo tratto»), **Pagina**, **Subagenti / Orchestra**, **Widget**, **File**, **Artefatti**, and **Media**, adapting automatically across Light/Dark and Flat/Fumé styles.
- **Composer modes & real provider slash commands**: **Plan** and **Goal** modes wired directly into the composer `+` / `/` menus and native Codex `0.177.1` Goal/Plan protocol, with sidebar Goal timer badges, live GPUI model catalog sync across accounts, and **Senza progetto** as the default for fresh local chats.
- **Canvas palette icon**: replaced the generic brush icon with the painter's palette icon across Strumenti, Artefatti, tabs, Panoramica, `⌘K`, and Connect.

### Fixed

- **Composer reliability in Panoramica & under low memory**: prevented the composer from disappearing inside Panoramica (both web focus-emulation preview handoff and native Metal capture fallback + automatic retry), aligned `Cadrega Collaudo` with `CADREGA_NATIVE_COMPOSER=1`, and hardened automatic recovery when the composer renderer stalls or the helper process restarts under memory pressure.
- **Empty-tabs horizontal swipe**: swiping sideways with zero open chats or past list ends now applies rubber-band resistance, springs back cleanly to `0`, and clips the sliding header cleanly behind the sidebar edge.
- **Riepilogo & sidebar polish**: fixed vertical anchoring during window live-resize, restored empty-sidebar spacing and narrow-width button layout, removed the static orange orb from the floating voice call pill for non-Bot calls, and fixed a double-`.hover()` panic on the empty Bot rail in debug builds.

## [3.5.0] - 2026-12-15

Initial public open-source release, with the interface in English and Italian. Cadrega follows the operating system's language on first launch, falls back to English, and switches language without a restart, through one catalog shared by TypeScript (`@cadrega/i18n`) and Rust (`crates/i18n`). See the [README](README.md#known-limitations) for the known limitations of this release.

### Added

#### Desktop app

- **Native macOS app**: a Rust/GPUI shell (`apps/shell`), drawn on the GPU with Apple Metal, with a native sidebar, tab strip, timeline and multiline composer (IME, dictation, attachments, model and effort controls, steering and interrupt-and-send). Bundles are built with `node scripts/shell/bundle.mjs`, signed ad hoc by default (see *Platforms* for Developer ID signing and notarization).
- **Bilingual interface (English and Italian)**: the native shell, the macOS menu bar, the Electron helper, the React surfaces and the Core read their strings from one catalog of 8,025 keys in 7 namespaces (`packages/i18n/locales/{en,it}`). On first launch Cadrega takes the first of the system's preferred languages it supports (`CFLocaleCopyPreferredLanguages()` on macOS) and otherwise English. Settings › Appearance › Interface › Language switches every process at once, without a restart: the shell rebuilds its menus and its locale-keyed caches when `cadrega_i18n::locale_gen()` moves. TypeScript reads the catalog through `@cadrega/i18n`; Rust through `cadrega-i18n`, which embeds the `common` and `shell` namespaces at compile time. `pnpm check:i18n` enforces key and placeholder parity between the two locales and checks every static call against the catalog.
- **Native surfaces**: the shell itself draws ⌘K, the image viewer, the common dialogs, the «Per dopo» forms, the notch (the island of notices), the Riepilogo card of a local chat, the card under a hovered tab, the timeline's message editor and diff preview, and the Picture-in-Picture deck of the agents' browser pages. None of them opens a web page. Repository runs can hand the window-wide layers and the notch back to their pages with `CADREGA_WEB_OVERLAY=1` and `CADREGA_WEB_NOTCH=1`.
- **Electron helper on demand**: web surfaces (the bodies of Canvas, Spazio, Files, Review, Terminal and Settings, and the built-in browser) come from an Electron helper that the shell starts when the first one is needed, queueing the traffic meant for it until it is up. Electron is still part of the app: in a packaged bundle the Core's Node runtime is the bundled Electron binary running as Node. Repository runs can start the Core, the Connect client and the broker on a standalone Node with `CADREGA_NODE`.
- **Native composer drafts**: the shell keeps the composer's drafts, with one writer per computer; they survive chat switches, and quitting waits for edits still being saved.
- **Riepilogo**: a summary card for each chat, with the project and its branch (searchable branch switch and create, fork navigation, upstream ahead and behind counts), the goal, the turn plan, Orchestra and subagents, jobs entrusted to other computers (a section of their own), pull requests with their state, servers with their ports, background processes, routines, artifacts and apps. Sections can be reordered and hidden («Personalizza sezioni»), and the layout is remembered. In a wide window the timeline and the composer move aside for the open card instead of being covered by it. The card stays bound to its chat: it moves with the chat in a swipe and into the Panoramica, also for a chat not yet loaded, and a swipe reversed half way continues from where the card is on screen.
- **Top fade under the tab strip**: in full-screen and side chats, text scrolling under the tab strip fades out at the top, as it does in the chat column.
- **Update notice**: the Core checks GitHub Releases (`Vitali115/Cadrega`) once on startup and every six hours (never in demo or offline mode). When a newer release is published, a dismissible pill («Update · vX.Y.Z» / «Aggiorna · vX.Y.Z») appears at the bottom of the sidebar on both macOS (native GPUI) and Windows/Linux (React) and opens the release page.
- **First-run defaults**: **Cadrega Dark Pro** (`#0a0a0a`) with the **Fumé** style, Panoramica quality at **Max** (`16 / 30 / 120`), chat transcript view on **Reasoning** with timeline icons off, notifications and the floating Voice Pill off by default, Settings › App opening directly on **My Apps** (agent-built and folder/Git installs), and Settings › Connect featuring direct one-click OAuth MCP services.
- **Notifications**: Settings › Notifications (*Notifiche*) — categories, the usage-limit threshold, per-window mutes, duration, do not disturb — stored by the Core, with every notice drawn as one capsule.

#### Providers

- **Multi-provider Core**: one conversation across native Codex, Claude Code, Grok, Meta Code, Antigravity and OpenCode sessions, with per-account profiles, usage and limits. The Claude Agent SDK is an optional dependency, loaded dynamically and excluded from the redistributable Core package.
- **OpenCode (1.x)**: each turn of a chat runs on its own `opencode serve` on the loopback interface, never shared between chats and protected by a random password (HTTP Basic). Cadrega's tools reach it as per-session HTTP MCP servers, so no token is shared between chats. Supported: the three permission modes (ask, accept edits, full access), questions, steering a running turn, native subagents, inline diffs, image attachments, the model catalog with each model's reasoning variants, native session forks, and context usage. Tool sets too large to declare on every request are reached through one small server, `cadrega_tools`, and OpenCode's own context compaction shows as a single row. See [OpenCode](docs/providers/opencode.md).
- **Antigravity on Google's `agy acp` (1.5.x)**: Cadrega installs Google's official CLI from its release manifest, verifying its checksum, and keeps it and its sign-ins apart from the person's own `agy`. Supported: steering a running turn (CLI 1.5.0 or later), the three permission modes, HTTP MCP servers, and `cadrega_tools` for the tools `agy` would otherwise drop. See [Antigravity](docs/providers/antigravity.md).
- **GPT-6.3 Astra** (Codex): listed once the Codex CLI offers it, with its own reasoning level past Ultra, shown as «Persistente», and bundled list prices for usage estimates.

#### Workspace

- **Artifacts**: one gallery («Artefatti») for what chats make: canvases, Spazio pages, widgets and pinned media. Any of them can be pinned; a canvas exports as a zip and a page as Markdown; and an artifact can be attached to a message, where it shows as a tile in the composer and on the sent message. The agent receives a pointer to read it on demand, never a copy of its contents. See [artifacts](docs/features/artifacts.md).
- **Workspace tools**: Canvas, Spazio pages, managed terminals, the built-in browser, review and file editing, Git checkpoint forks, pull requests attached to chats, voice input and styles.
- **Local persistence and history**: a SQLite journal with paged history, and the read-only `cadrega-history` command that lets agents read past chats on demand, with secret redaction.
- **Turn plan and durable goals**: a visible per-turn plan and multi-turn goals that survive provider switches.

#### Bots, Routines, Wallet and apps

- **Bots and Routines**: Bot chats and groups, and routines triggered by time or by other chats.
- **Bot Cubo**: every Bot's avatar is an animated cube with one of three faces. The native shell plays it through the dependency-free `cadrega-bot-cubo` crate, whose output CI compares with the web engine's.
- **Wallet**: connections to external MCP services through a loopback credential proxy, so providers never hold the credentials. On macOS the native shell seals the secrets with an AES-256-GCM key kept in the Keychain, also while the Electron helper is not running.
- **App Store** *(external apps: Experimental)*: Settings › App, separate from the Wallet's services in Settings › Connect. It holds the twelve apps included with Cadrega and the apps you install from a local folder or from a Git repository over HTTPS; there is no central cloud catalog. A package is read as text and shown before anything of it runs, and an app's page is displayed in a sandboxed frame. The local servers an installed app brings run with the user's permissions, outside any operating-system sandbox. Agents see an app as `app_<slug>` and a Wallet service as `wallet_<slug>`. An app's section in the Riepilogo shows only on the chats that use it.

#### Early Access and Experimental

- **Connect and Cloudflare relay** *(Early Access / Experimental)*: end-to-end encrypted access to the Core of another paired computer, and jobs between computers. Off by default. It works without deploying anything through the default public relay, `wss://relay.cadrega.app` (best effort; EU jurisdiction, no accounts, no logs), which forwards only bytes the two computers sealed for each other; a relay you deploy yourself can replace it in Settings › Computer › Advanced (*Avanzate*) or with `CADREGA_RELAY_URL`.
- **iOS companion** *(Early Access / Experimental)*: a native iPhone client for the chats of paired Macs.
- **Orchestra** *(Early Access / Experimental, off by default)*: chats that start and coordinate other chats, with scores, budgets and priorities. Messages between chats appear in the timeline as cards: the provider's mark with an arrow for sent or received, a head that opens the chat, and a sheet that expands to the whole message; the card's menu is reachable from the keyboard and from VoiceOver.

#### Platforms

- **Windows and Linux desktop** *(Experimental)*: a thin Electron app with one window for the local computer and every paired one, ConPTY terminals on Windows, and provider CLIs installed as `.cmd` shims started without `cmd.exe`. `.github/workflows/release-desktop.yml` builds downloadable packages and boot-tests them: a `.deb` and an `.AppImage` for Linux (`x64`, `arm64`), the headless `cadrega-core` tarball for Linux, and a per-user NSIS `Setup.exe` and a portable `.zip` for Windows (`x64`), with one `SHA256SUMS`. Windows builds are unsigned unless Azure Trusted Signing is configured. See [cross-platform](docs/cross-platform.md).
- **macOS release bundles**: `scripts/shell/bundle.mjs` signs with a Developer ID identity (`CADREGA_SIGN_IDENTITY`) under the hardened runtime, submits to Apple's notary service with `--notarize <profile>`, staples the ticket and verifies the unpacked archive with Gatekeeper. `--check` runs `scripts/shell/bundle-check.mjs` on the archive.
- **Headless Core**: `cadrega-core` for macOS (`arm64`) and Linux (`x64`, `arm64`), plus the portable Rust crates `cadrega-history`, `cadrega-core-client`, `cadrega-sidebar`, `cadrega-transcript`, `cadrega-bot-cubo` and `cadrega-i18n`.

#### Project

- **Licensing**: Apache License 2.0, with `NOTICE` and `THIRD_PARTY_NOTICES.md`.

### Changed

These entries matter to people who ran builds made before this release.

- **Antigravity**: the retired Python runtime is replaced by Google's CLI. Upgrading takes one new installation and one new sign-in per account.
- **Wallet secrets**: secrets sealed earlier with Electron's `safeStorage` are sealed again with the Keychain key when they are next read.
- **Composer drafts**: drafts kept by the Electron helper are moved into the native shell's store.
- **Riepilogo**: the former «Media» and «Widget» sections are one section, «Artefatti».
- **Settings › App**: a full-width bar with the sections, search and a link to Connect replaces the Store's side rail.
- **Bundles**: macOS bundles leave out node-pty's Windows sources and a duplicate ONNX Runtime library.

### Fixed

- **Antigravity lost Cadrega's largest tools**: `agy acp` declares MCP tools smallest schema first, up to about 57 KB, and drops the rest. With a large Wallet service in the session, `orchestra_start`, `browser` and `set_goals` were never offered to the model. Cadrega now gives `agy` the servers that fit, its own first, and reaches the others through `cadrega_tools`.
- **OpenCode compacted without end with large tool sets**: OpenCode sends every declared tool schema with every request. The same `cadrega_tools` gate keeps the declared set small, and a turn whose context fills again right after a compaction is stopped with an explanation instead of compacting forever.
- **Riepilogo across chat switches**: the card reads its data in parallel, remembers each chat's content and height, and no longer replays its entrance animation when switching chats.
- **Draft errors on a fast send followed by a swipe**: draft writes are ordered per composer, so an older save can no longer be reported as a failure of a newer one.
- **Repeated Keychain prompts**: the shell reads its draft and Wallet keys from the Keychain once per session.
- **Native shell**: Panoramica and ⌘-tap edge cases, a grey flash on new tabs, leaked file descriptors of paired-computer windows, slow drawing of tall expanded Orchestra cards, and panics on non-ASCII chat ids and input-method ranges.
- **Wallet and helper**: secret cache fills are fenced across a credential rotation, truncated draft archives are rejected, and the helper's pending requests are drained before it retires.
- **Windows and Linux desktop**: the caption buttons no longer cover the page's controls, a paired computer's page follows the host's theme, and the always-on-top pill is hidden unless `CADREGA_PILL=1`.

[Unreleased]: https://github.com/Vitali115/Cadrega/compare/v3.5.0...HEAD
[3.5.0]: https://github.com/Vitali115/Cadrega/releases/tag/v3.5.0
