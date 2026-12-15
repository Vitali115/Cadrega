# Cadrega

Cadrega is a desktop workspace for coding agents. One conversation can move between native Codex, Claude Code, Grok, Meta Code, Antigravity and OpenCode sessions, and every chat comes with the tools agents and people need around it: terminals, a built-in browser, Canvas, Spazio pages, file review, Git checkpoint forks, pull requests, Bots and Routines.

**Cadrega 3.5** (`v3.5.0`) is the first public open-source release, with the interface in **English and Italian**. See the [changelog](CHANGELOG.md), the [releases](https://github.com/Vitali115/Cadrega/releases) and the [documentation](docs/README.md).

<!--
  MEDIA SLOTS. Nothing is linked here until the files exist, so no link is broken.
  Record from the 3.5.0 release candidate, save under docs/media/, then replace this comment with
  the three screenshots and the clip, in this order:

    1. docs/media/workspace.png   A chat with the native timeline, the composer and the Riepilogo card.
    2. docs/media/artifacts.png   The Artefatti gallery: canvases, pages, widgets and pinned media.
    3. docs/media/orchestra.png   An Orchestra tree with its message cards.
    4. docs/media/demo.mp4        A 60-90 second walkthrough (or a link to where the clip is hosted).

  Give every image alt text in English. Record one set with the interface in English.
-->

**Contents:** [Why Cadrega](#why-cadrega) · [What ships in 3.5](#what-ships-in-35) · [Interface languages](#interface-languages) · [Architecture](#architecture-native-macos-and-thin-electron) · [Download](#download) · [Build from source](#build-from-source) · [Navigating the repository](#navigating-the-repository-for-humans-and-coding-agents) · [What has been validated](#what-has-been-validated) · [Early Access and roadmap](#early-access-experimental-and-roadmap) · [Known limitations](#known-limitations)

## Why Cadrega

*Cadrega* is Milanese (Lombard) for "chair": a place to sit down and work alongside your coding agents.

Three ideas shape the project:

- **Native sessions, no transcript replay.** Each provider runs as its own native session, with its own sign-in, through the CLI or SDK it ships. Switching provider in a conversation does not paste the transcript into the next model. Agents read earlier chats on demand through the read-only `cadrega-history` command, with secrets redacted ([history](docs/runtime/history.md)).
- **Native where it matters.** On macOS the window, its chrome and the primary coding loop (sidebar, tabs, timeline, composer) are a Rust application drawn on the GPU. Web technology is kept for the surfaces that are web-native: Canvas, Spazio pages, file review, terminals, Settings and the built-in browser.
- **Local first.** A local Node Core owns provider sessions, approvals and persistence in a SQLite journal, behind an authenticated loopback endpoint. Nothing leaves the computer unless you turn on a feature that says so, such as [Connect](docs/connect.md).

## What ships in 3.5

- **Six providers, one conversation.** [Codex](docs/providers/accounts.md), [Claude Code](docs/providers/claude.md), [Grok](docs/providers/grok.md), [Meta Code](docs/providers/meta.md), [Antigravity](docs/providers/antigravity.md) (Google's `agy acp`, 1.5.x) and [OpenCode](docs/providers/opencode.md) (1.x), each with per-account profiles, usage and limits.
- **Native macOS app.** A Rust/[GPUI](https://gpui.rs/) shell on Apple Metal draws the window, sidebar, Bot rail, tab strip, Panoramica, timeline, composer and Riepilogo. See [native shell](docs/native-shell.md).
- **Multi-provider Core.** Turn admission, provider sessions, approvals, MCP servers for agents and SQLite persistence in workers. See [architecture](docs/architecture.md).
- **History on demand.** The `cadrega-history` command (Rust) lets agents search and read past chats without having them injected. See [history](docs/runtime/history.md).
- **Artifacts.** One gallery for what chats make: [Canvas](docs/features/canvas.md) boards, [Spazio pages](docs/features/spazio.md), [widgets](docs/features/visuals.md) and media. Any artifact can be pinned, exported (a canvas as a zip, a page as Markdown) and attached to a message as a tile in the composer. See [artifacts](docs/features/artifacts.md).
- **Riepilogo.** A summary card for each chat: project and branch, goal and turn plan, Orchestra and subagents, jobs entrusted to other computers, pull requests, servers, background processes, routines and artifacts. It stays bound to its chat through swipes and the Panoramica. See [workspace](docs/runtime/workspace.md#activity-panel-riepilogo).
- **Workspace tools.** [Terminals](docs/features/terminal.md), [browser](docs/features/browser.md), [review and files](docs/features/review-files.md), [checkpoints and forks](docs/features/forks.md), [pull requests](docs/features/pull-requests.md).
- **Bots, Routines, Wallet and Apps.** [Bots](docs/features/bots.md) are chats with a profile of their own and an animated cube face (the Bot Cubo); [Routines](docs/features/routines.md) run work on a trigger; the [Wallet](docs/features/wallet.md) connects agents to external services through a credential proxy, so providers never hold the credentials. Settings › App manages the apps your agents build or that you install from a local folder or Git repository; agents see an app's server as `app_<slug>` and a Wallet service as `wallet_<slug>`. There is no central cloud catalog.
- **English and Italian interface, switched live.** See [interface languages](#interface-languages).
- **Turn plan and durable goals.** Agents keep a visible [turn plan](docs/features/turn-plan.md) and multi-turn [goals](docs/features/orchestra.md#durable-goals) that survive provider switches.

## Interface languages

**English and Italian ship in `v3.5.0`.** On first launch Cadrega follows the operating system: it takes the first of your preferred languages that it supports and falls back to **English**. To choose one yourself, open **Settings › Appearance › Interface › Language** (*Impostazioni › Aspetto › Interfaccia › Lingua*). The change applies at once, without a restart, to the native GPUI shell, the macOS menu bar, the Electron helper, the React surfaces and the Core.

How it works:

- **One catalog, two runtimes.** The strings live in `packages/i18n/locales/{en,it}/`: 8,025 keys in 7 namespaces (`common`, `shell`, `settings`, `bots_voice`, `chat`, `workspace`, `desktop`). TypeScript reads them through `@cadrega/i18n` (`packages/i18n`), where literal keys are checked by the type system. Rust reads them through `cadrega-i18n` (`crates/i18n`), which embeds the `common` and `shell` namespaces in the binary at compile time and returns `&'static str` without allocating per lookup.
- **Detection.** On macOS the shell reads the system's preferred languages with `CFLocaleCopyPreferredLanguages()`; Electron passes its own list (`app.getPreferredSystemLanguages()`) to `@cadrega/i18n`. The saved preference is part of the appearance settings the Core keeps, so every process agrees.
- **Live switching.** A change bumps a locale generation (`cadrega_i18n::locale_gen()`); the shell rebuilds its menus when the generation moves and keys its cached text and pictures by it, and React pages re-render through `subscribeLocale` (`useLocale` in `apps/renderer/src/i18n.ts`).
- **Parity.** `pnpm check:i18n` requires the two locales to have exactly the same keys and placeholders, checks every static `t()`, `tf()`, `tPlural()` and `t_plural()` call in `apps/`, `packages/` and `crates/` against the catalog, and refuses Rust calls to keys outside the two embedded namespaces.
- **Next.** The catalog already lists ten more planned locales (`packages/i18n/src/locales.ts`); they are planned for after `3.5.0`. Code, comments, documentation, issues and pull requests are in English.

### Terms you will meet in the code and docs

Some product names are Italian and are kept as identifiers in code, file names and documentation, whatever the interface language. When the English interface translates one, its English label is given.

| Term | What it is | English UI |
| --- | --- | --- |
| **Cadrega** | The product. Milanese for "chair". | Cadrega |
| **Riepilogo** | The activity summary card of a chat ([workspace](docs/runtime/workspace.md#activity-panel-riepilogo)) | Summary |
| **Panoramica** | The overview of a window's chats and workspaces, reached with a gesture ([gestures](docs/features/gestures-and-notices.md#panoramica)) | Overview |
| **Spazio** | Structured pages and documents ([Spazio](docs/features/spazio.md)) | Pages |
| **Artefatti** | The artifacts gallery ([artifacts](docs/features/artifacts.md)) | Artifacts |
| **Per dopo** | Stashed prompts, notes and reminders («Ricordamelo») | Later |
| **Bot Cubo** | The animated cube avatar of every Bot (`crates/bot-cubo`, `apps/renderer/src/bots/cubo/`) | (no label) |
| **Orchestra** | Chats that start and coordinate other chats ([Orchestra](docs/features/orchestra.md)) | Orchestra |
| **Connect** | Reaching the Core of another computer through a relay ([Connect](docs/connect.md)) | Connect |
| **Wallet** | Connections to external services and their credentials ([Wallet](docs/features/wallet.md)) | Wallet |
| **Canvas** | Design boards that agents and people edit together ([Canvas](docs/features/canvas.md)) | Canvas |

## Architecture: native macOS and thin Electron

Cadrega has two desktop builds. They share the Core, the SQLite journal, the React renderer and the i18n catalog. They differ in who owns the window.

| | **macOS, Apple Silicon** (flagship) | **Windows and Linux** (Experimental) |
| --- | --- | --- |
| The app you launch | `cadrega-shell`, a native Rust binary (`apps/shell`) | Electron, single window (`apps/desktop/standalone.ts`, `apps/desktop/unified-window.ts`) |
| Rendering of the chrome | [GPUI](https://gpui.rs/) on Apple Metal: 120 Hz on ProMotion only while something moves, no frames at rest | Chromium |
| Sidebar, Bot rail, tab strip, Panoramica | Native | React (`apps/renderer`) |
| Timeline, composer and drafts, Riepilogo | Native | React |
| ⌘K, image viewer, common dialogs, notch, PiP deck | Native | React |
| Canvas, Spazio, Files and Review, Terminal, Settings, built-in browser | React pages from an Electron helper started on demand, composited into the native window with `CALayerHost` | React pages in the same window |
| Menus, input, secrets | AppKit menus and input methods; Wallet secrets sealed by the shell with a Keychain key | The page's own title bar over the system's window controls; Wallet secrets in the OS secret store through Electron's `safeStorage` |
| Core | Node Core (`packages/core`) | The same Node Core |
| Rust that runs | The shell and its crates (`cadrega-core-client`, `cadrega-sidebar`, `cadrega-transcript`, `cadrega-bot-cubo`, `cadrega-i18n`), and `cadrega-history` | `cadrega-history` |
| Terminals | node-pty | node-pty, with ConPTY on Windows |
| Packages | Developer ID signed, Apple-notarized `.zip` | `.deb`, `.AppImage`, NSIS `Setup.exe`, portable `.zip` (unsigned on Windows) |

**macOS: Electron is a helper, not the application.** The process you start, the Dock icon, the menu bar and the window belong to the Rust shell. Electron (`apps/desktop`) runs as a helper with no Dock icon and no window of its own, and it is not started at launch: the shell starts it the first time you open a web-native surface (Canvas, Spazio, Files or Review, Terminal, Settings or the built-in browser) or the Core needs one of its desktop services, and queues that traffic until it is up. What the shell draws itself needs no helper. To be precise about where Electron remains: in the packaged `.app`, the helper's Electron binary is also the Node runtime of the local Core, started with `ELECTRON_RUN_AS_NODE=1` and without opening a window.

```
macOS (flagship)

cadrega-shell   apps/shell · Rust · GPUI on Metal · AppKit menus, IME, Keychain
 │   window, sidebar, Bot rail, tab strip, Panoramica, timeline, composer and drafts,
 │   Riepilogo, ⌘K, image viewer, dialogs, notch, PiP deck, Wallet sealing
 ├── HTTP /rpc + SSE /events ──► Core   packages/core · Node
 │                                 SQLite journal, provider sessions, MCP servers, PTYs
 └── Unix socket, on demand ───► Electron helper   apps/desktop · no Dock icon
                                   React surfaces and browser pages, shown as CALayerHost layers
```

```
Windows and Linux (experimental)

Electron main   apps/desktop/standalone.ts · one window (unified-window.ts)
 │   apps/renderer (React 19): the whole interface, including what macOS draws natively
 └── starts ───────────────────► Core   packages/core · Node   (the same Core as on macOS)
                                   SQLite journal, provider sessions, MCP servers, PTYs (ConPTY)
```

The Rust crates other than the shell (`cadrega-core-client`, `cadrega-sidebar`, `cadrega-transcript`, `cadrega-bot-cubo`, `cadrega-i18n`, `cadrega-history`) have no macOS-only dependency. Of these, the Windows and Linux desktop ships `cadrega-history`; the others are what a native shell beyond macOS would start from, and that shell is on the roadmap. Details: [native shell](docs/native-shell.md), [cross-platform](docs/cross-platform.md), [codebase map](docs/codebase-map.md#native-or-web-which-one-draws-it).

## Download

Prebuilt builds are on the [releases page](https://github.com/Vitali115/Cadrega/releases).

| Platform | Files | Status |
| --- | --- | --- |
| **macOS, Apple Silicon (`arm64`)** | `Cadrega-3-<version>.zip` with `Cadrega 3.app` | Signed with a Developer ID and notarized by Apple: it opens without a Gatekeeper warning. |
| **Linux `x64` and `arm64`** | `.deb` (installs to `/opt/cadrega-3`), `.AppImage`, and the headless Core as a `cadrega-core-linux-*.tar.gz` tarball | **Experimental.** Built and boot-tested by [`release-desktop.yml`](.github/workflows/release-desktop.yml) on GitHub's Ubuntu runners. |
| **Windows `x64`** | NSIS `Cadrega-3-<version>-win32-x64-Setup.exe` (per user) and a portable `.zip` | **Experimental and unsigned.** Expect a SmartScreen warning and rough edges. |

Each release includes a `SHA256SUMS` file covering its downloadable archives. Provider CLIs (Codex, Claude Code, Grok, Meta Code, Antigravity, OpenCode) keep their own sign-in; Cadrega does not take provider credentials through its environment.

> **Tip for Windows and Linux.** You can hand the setup to a coding agent. Paste `https://github.com/Vitali115/Cadrega` into Claude Code, Codex, OpenCode or another agent and ask it to clone the repository, check the prerequisites, and build and configure the thin Electron desktop or the headless Core for your machine, following [docs/cross-platform.md](docs/cross-platform.md).

## Build from source

### Prerequisites

- **Node.js 24.13.0** or a later 24.x (`engines` in `package.json`; CI uses `24.13.0`).
- **pnpm 11** (`packageManager`: `pnpm@11.7.0`; Corepack can provide it).
- **Rust stable**, installed with [rustup](https://rustup.rs/), which follows the repository's `rust-toolchain.toml`; a Homebrew `rust` does not.
- **Xcode Command Line Tools** on macOS (`xcode-select --install`), for the native shell. The full Xcode is needed only for the iOS app (`apps/ios`).
- About **11 GB** of free disk space for a full build of the macOS app.

### Install

```sh
git clone https://github.com/Vitali115/Cadrega.git
cd Cadrega
pnpm install --frozen-lockfile
```

Use `git clone`, not GitHub's **Download ZIP**: the native app's build number is counted from the Git history, so the build needs a full, **non-shallow** clone (`git fetch --unshallow` repairs a shallow one).

### Web and Core, diagnostic mode (any platform)

```sh
pnpm dev:web
```

Builds the app and starts the Core serving the web renderer at a private local URL, with the diagnostic provider enabled (simulated output, no account needed). Each launch uses a new temporary data directory. The built-in browser and visual Canvas tools need a desktop app.

### Native macOS app

```sh
node scripts/shell/bundle.mjs          # builds the shell and the app, assembles out/Cadrega 3.app
node scripts/shell/bundle.mjs --demo   # the same, with the diagnostic provider enabled
```

Unless `CADREGA_SIGN_IDENTITY` names a signing identity, the bundle is signed ad hoc, which is enough to run it locally. `--zip --check` archives the app and runs the bundle check on the archive; with a Developer ID identity, `--notarize <profile>` also submits the archive to Apple's notary service through a `notarytool` Keychain profile, then staples and verifies it. See [native shell](docs/native-shell.md#building-and-signing).

### Windows and Linux desktop *(Experimental)*

```sh
pnpm dev:desktop:standalone                       # build, then start the thin Electron desktop on a temporary data folder
pnpm package:desktop --build                      # build, then assemble out/desktop/cadrega-desktop-<os>-<arch>/
pnpm package:installers                           # wrap that folder and Electron into .deb and .AppImage, or Setup.exe and .zip
```

These run on Windows and Linux; on macOS the desktop is the native app above. Installers need the system packagers (`dpkg-deb` and `mksquashfs` on Linux, NSIS `makensis` on Windows). See [cross-platform](docs/cross-platform.md) for what works, what does not, and Windows signing.

### Configuration

Cadrega does **not** load `.env` files. The `CADREGA_*` environment variables it reads, and where its data and configuration files live, are documented in [configuration](docs/configuration.md).

### Claude Code and the optional Claude Agent SDK

`@anthropic-ai/claude-agent-sdk` is an **optional dependency**, distributed under Anthropic's own proprietary license. It is loaded only through a guarded dynamic `import()` in `packages/providers/src/claude-sdk.ts` and is excluded from the redistributable Core package (`pnpm package:core`). Cadrega builds, starts and runs all other providers without it; Claude Code turns require it. See [Claude Code](docs/providers/claude.md).

## Navigating the repository (for humans and coding agents)

This section is written to be read by a person or handed to an agent before it edits anything.

### Layers and folders

| Folder | Language | What it is |
| --- | --- | --- |
| `apps/shell` | Rust, GPUI | The native macOS app: window, chrome, timeline, composer, overlays, motion. macOS on Apple Silicon only. |
| `crates/*` | Rust | Crates the shell uses and that build anywhere: `core-client` (the Core's client), `sidebar` and `transcript` (view models), `bot-cubo` (the Bot faces), `i18n` (the chrome's strings), `history-cli` (the `cadrega-history` command). `connect-ios` is the iOS bridge. |
| `apps/renderer` | TypeScript, React 19, Vite | The web interface: the pages the native app shows as surfaces, and the whole interface in `pnpm dev:web` and on Windows and Linux. |
| `apps/desktop` | TypeScript, Electron | The macOS helper, and the whole desktop app on Windows and Linux. |
| `packages/*` | TypeScript on Node 24 | The Core and its parts: `contracts`, `core`, `providers`, `persistence`, `workspace`, `terminal`, `browser`, `connect`, `semantic`, `client`, `shared`, `history-cli`, and `i18n` (the catalog). |
| `services/relay` | TypeScript | The Connect relay: a Cloudflare Worker, or Node. |
| `apps/ios` | Swift | The iOS companion *(Early Access)*. |
| `scripts/` | Node, shell | Builds, bundles, packaging, checks and smokes. |
| `docs/` | Markdown | The documentation. |
| `vendor/` | Rust | GPUI and taffy, vendored with patches described in `vendor/CADREGA.md`. |

### Reading order for an agent entering the repository

1. **`README.md`** (this page): what the product is and how the builds differ.
2. **[`docs/codebase-map.md`](docs/codebase-map.md)**: the four layers, which one draws each part of the window, where each feature starts, and where to start for common changes.
3. **[`docs/architecture.md`](docs/architecture.md)** and **[`docs/modules.md`](docs/modules.md)**: runtime boundaries, and what each package may and may not own.
4. **`packages/contracts/src/index.ts`**: every command a window can send to the Core. The Rust mirror is `crates/core-client`.
5. **The page for the feature or runtime area** (under `docs/features/`, `docs/runtime/`, `docs/providers/`) and the `//!` header at the top of each Rust module, which says what the module owns and why.

### Two interfaces, kept in step

Much of the interface exists twice: native in `apps/shell` for the macOS app, and web in `apps/renderer` for every place without the shell. Which one draws what is in the [codebase map](docs/codebase-map.md#native-or-web-which-one-draws-it). The rules for what a view shows are written once in TypeScript and mirrored in Rust, and fixtures keep the two from drifting:

- `crates/sidebar` and `crates/transcript` replay fixtures written from the TypeScript rules (`scripts/shell/write-sidebar-fixtures.mjs`, `scripts/shell/write-transcript-fixtures.mjs`).
- `crates/core-client/fixtures/contracts.json` mirrors the contracts.
- `crates/bot-cubo/tests` holds references produced by the web engine; CI regenerates them and fails on a difference.
- `crates/i18n` reads the same JSON files as `packages/i18n`, and `pnpm check:i18n` checks both sides.

A change to such a rule is a change in two places and a rewrite of the fixtures.

### Guardrails before you edit

- **One package at the root.** The folders under `apps/` and `packages/` have no `package.json`; they import each other by relative path or through the aliases in `tsconfig.json` (`@cadrega/contracts`, `@cadrega/client`, `@cadrega/core/*`, `@cadrega/i18n`). `services/relay` is the only exception, with its own `package.json` and lockfile.
- **No `.env` files.** Configuration is the `CADREGA_*` variables in [configuration](docs/configuration.md). The packaged app honours only the switches its `Info.plist` declares (`PACKAGED` and `REPOSITORY_ONLY` in `apps/shell/src/installation.rs`).
- **Leaf contracts stay Zod-free.** Workers import the [leaf modules of the contracts](docs/modules.md#leaf-modules-of-the-contracts), which must not import Zod.
- **The Connect wire is recorded.** A change to what crosses between computers raises `WIRE_VERSION` in `packages/contracts/src/wire.ts` or adds a compatibility entry, with its reason, to `packages/contracts/src/wire-compat.json`; `wire.test.ts` enforces it. Storage migrations are additive.
- **Every UI string goes through the catalog**, in both locales; run `pnpm check:i18n`.
- **Stylesheet order is checked.** `pnpm check:css-order` builds the renderer and verifies that Vite keeps the order declared in `apps/renderer/src/styles/prelude.ts` and `main.tsx`; run it when you add or move a stylesheet.
- **Tests never touch real data or a live installation.** Every process a test or check starts is listed in `scripts/check-shell-allowlist.json`, enforced by `scripts/check-shell.test.mjs`; see [CONTRIBUTING](CONTRIBUTING.md#why-some-tests-refuse-to-start-processes).
- **Vendored GPUI and taffy carry patches.** Read `vendor/CADREGA.md` before upgrading or editing them.
- **Some code comments cite older, Italian document names.** The [lookup table](docs/codebase-map.md#older-document-names-in-code-comments) maps them to the current pages.
- **The Claude Agent SDK is loaded only dynamically**, never imported statically.

### Where to start for common tasks

The [codebase map's task table](docs/codebase-map.md#if-you-want-to-change-x-start-here) goes from a change to its first file and what to check next: a sidebar row, a tool call in the timeline, a provider's events, a new provider, a Core command, an MCP tool for agents, a Riepilogo section, a workspace tab, a window animation, a Settings page, an environment switch, storage, the Connect wire, and interface strings.

## What has been validated

This section says what the repository checks and what it does not. The result for a given commit is in the repository's Actions tab and in the pull request, not here. Details are in [verification](docs/verification.md) and [cross-platform](docs/cross-platform.md#github-actions-workflows).

**Checked automatically in CI** (`.github/workflows/ci.yml`, on every push and pull request):

- Core type checking, build and a Vitest subset on Ubuntu and macOS; Core packaging and its tests; the browser fixture tests.
- The Bot Cubo references against the web engine.
- Five of the six portable Rust crates (`cadrega-history`, `cadrega-core-client`, `cadrega-sidebar`, `cadrega-transcript`, `cadrega-bot-cubo`) on Ubuntu and Windows.
- `cargo check` of the shell on macOS when Rust, shell or vendored sources change.
- The OSS snapshot audit (links, private paths and identifiers), the process allow-list guard, and whitespace.

**Checked by the cross-platform workflows:** `cross-platform.yml` runs the portable Core suite and a headless Core smoke on Windows, `cadrega-history.exe` against a stand-in Core, and an Electron boot smoke on Ubuntu and Windows. `release-desktop.yml` builds the `.deb`, `.AppImage`, Core tarball, `Setup.exe` and `.zip`, installs the `.deb` on the runner, and boot-tests the installed `.deb`, the `.AppImage` and the unpacked Windows `.zip`.

**Run locally before a release:** `pnpm check` (strict TypeScript, Vitest including the renderer and contract suites, a production build and a runtime smoke), `pnpm check:i18n`, `pnpm check:css-order`, and the Rust workspace tests, including the shell's motion tests that fly every sidebar and rail animation at 120 Hz (`apps/shell/src/chrome_motion/trajectory.rs`). The macOS release check (`scripts/shell/bundle.mjs --notarize <profile>`) signs with a Developer ID, runs all 117 archive and headless boot checks (`scripts/shell/bundle-check.mjs`), submits to Apple's notary service, staples the ticket and verifies Gatekeeper acceptance.

**Not verified yet:**

- Windows and Linux on physical hardware with a discrete GPU (WebGPU, DirectML or CUDA for search by meaning), and clean-account installs beyond the CI runners. The checklist is in [cross-platform](docs/cross-platform.md#gpu-acceleration-on-physical-windows-hardware).
- Authenticode signing on Windows: the installers are unsigned by default, so SmartScreen warns.
- Windows `arm64`: no workflow builds or runs it.
- VoiceOver on the native notch and the other native overlays.
- `cadrega-i18n`'s own tests are not in the CI list yet; the crate is compiled there as a dependency of `cadrega-sidebar` and `cadrega-transcript`.

## Early Access, Experimental and roadmap

These modules work end to end, but their interfaces, protocols and settings may change between releases.

| Module | Status | Where |
| --- | --- | --- |
| **Connect and Cloudflare relay**: reach the Cadrega Core of another computer, through the default relay or your own | `Early Access` `Experimental` · **off by default** | `packages/connect`, `services/relay`, [docs/connect.md](docs/connect.md) |
| **Orchestra**: chats that start and coordinate other chats | `Early Access` `Experimental` · **off by default** | [docs/features/orchestra.md](docs/features/orchestra.md) |
| **iOS companion**: chats of your paired Macs on iPhone | `Early Access` `Experimental` · a separate track, built from `apps/ios` with Xcode | [apps/ios/README.md](apps/ios/README.md) |
| **External apps**: apps installed in the App Store, and apps built by an agent | `Experimental` | `packages/core/src/apps`, `apps/renderer/src/store` |
| **Windows and Linux desktop**: the thin Electron app | `Experimental` · downloadable, unsigned on Windows | `apps/desktop`, [docs/cross-platform.md](docs/cross-platform.md) |

**Connect and its relay.** Connect («Reachable» / «Raggiungibile» in Settings › Computer) is off by default: nothing connects to a relay until you turn it on or pair a computer. Cadrega ships with a default public relay, `wss://relay.cadrega.app`: best effort and Early Access, a Cloudflare Worker with Durable Objects in the EU jurisdiction, with no accounts and no logs, built from `services/relay/deploy/worker.js`, whose SHA-256 is in `services/relay/deploy/SHA256SUMS`. Everything that crosses it is encrypted end to end between your computers (TLS 1.3 with pinned Ed25519 keys, and a pairing you confirm by comparing four words), so the relay sees no chats, files or provider tokens. Running your own relay stays fully supported: deploy it with [`services/relay/DEPLOY.md`](services/relay/DEPLOY.md) and name it in Settings › Computer › Advanced (*Avanzate*), or with `CADREGA_RELAY_URL` for `cadrega-core`. See [Connect](docs/connect.md#the-default-relay).

### What's next

- **More interface languages.** Ten more locales are listed in `packages/i18n/src/locales.ts` and planned after `3.5.0`.
- **Accessibility.** VoiceOver for the native notch and the other native overlays.
- **More of the app in Rust and GPUI.** The timeline, composer, ⌘K, image viewer, dialogs, notch, Riepilogo and tab cards already are; Electron is meant to keep the built-in browser and a few web-native tools.
- **A native shell beyond macOS.** The portable crates are the starting point; Windows and Linux run the thin Electron desktop until then.
- **Signed Windows builds** through Azure Trusted Signing, already wired into `release-desktop.yml` and waiting for credentials.

## Known limitations

- **Two interface languages.** This release has English and Italian; a system in any other language gets English.
- **Accessibility is partial.** The native window chrome and timeline are exposed to VoiceOver, but the notch (the island of notices) and the other native overlays are not covered yet.
- **External apps run code on your computer.** Reading a package before installing it runs nothing, and an app's page is shown in a sandboxed frame. Once an app is installed, though, the local `stdio` MCP servers it brings are ordinary programs started with your user's permissions, with no operating-system sandbox. Install only apps you trust.
- **Windows and Linux are experimental.** The desktop there is the thin Electron app without the native shell; Windows builds are unsigned; some features are reduced (for example, process and port discovery on Windows). Details are in [cross-platform](docs/cross-platform.md).
- **Electron is still part of the macOS app.** The shell starts the Electron helper only when a web surface or a desktop service needs it, but in a packaged bundle the Core's Node runtime is the bundled Electron binary running as Node.
- **Provider capabilities differ.** Steering, forks, plans and usage are not the same on every provider; unsupported requests fail visibly. See each provider's page and [product limits](docs/verification.md#product-limits).

## Documentation

Start at the [documentation index](docs/README.md). Key guides:

- [Codebase map](docs/codebase-map.md): where everything lives across Rust/GPUI, React, Electron and the Node Core
- [Architecture](docs/architecture.md) and [modules](docs/modules.md)
- [Configuration](docs/configuration.md)
- [Native shell](docs/native-shell.md) and [cross-platform](docs/cross-platform.md) *(Experimental)*
- [Verification](docs/verification.md)
- [Artifacts](docs/features/artifacts.md)
- [Connect](docs/connect.md) *(Early Access)*
- [Orchestra](docs/features/orchestra.md) *(Early Access)*
- Providers: [Codex accounts](docs/providers/accounts.md), [Claude Code](docs/providers/claude.md), [Grok](docs/providers/grok.md), [Meta Code](docs/providers/meta.md), [Antigravity](docs/providers/antigravity.md), [OpenCode](docs/providers/opencode.md)

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, checks and commit conventions, and follow the [Code of Conduct](CODE_OF_CONDUCT.md). To report a vulnerability, see [SECURITY.md](SECURITY.md); please do not open a public issue.

## License

Cadrega is licensed under the [Apache License 2.0](LICENSE). Attributions are in [NOTICE](NOTICE), and third-party software and assets are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
