# Codebase map

Where each part of Cadrega lives, which process runs it, and which of its two user interfaces draws what you are looking at. Read this page first when you open the repository; then [architecture](architecture.md) for the runtime boundaries and [modules](modules.md) for what each package may and may not own.

Every source path on this page was checked against the repository for the 3.5.0 release. Outputs under `dist/`, `target/` and `out/` exist only after a build.

## The four layers

Cadrega is four kinds of code in one repository. Most features touch at least two of them.

| Layer | Written in | Code | Runs as |
| --- | --- | --- | --- |
| **Native shell** | Rust, [GPUI](https://gpui.rs/) on Apple Metal | `apps/shell`, with the crates `crates/core-client`, `crates/sidebar`, `crates/transcript`, `crates/bot-cubo` and `crates/i18n` (`cadrega-i18n`, the chrome's strings). GPUI and taffy are vendored with patches in `vendor/` (`vendor/CADREGA.md`). | The macOS app's own process, `cadrega-shell`: the window and everything drawn natively in it. macOS on Apple Silicon only. |
| **Web renderer** | TypeScript, React 19, Vite | `apps/renderer` | Pages in Chromium. Inside the macOS app, each page the shell shows is a *surface* (`/?surface=<kind>`, `apps/renderer/src/surfaces/`). In `pnpm dev:web` and in the thin desktop it is the whole interface (`apps/renderer/src/App.tsx`). |
| **Electron** | TypeScript, Electron | `apps/desktop` | On macOS, a helper with no Dock icon and no window of its own, started by the shell when a web page or a desktop service is first needed (`CADREGA_SHELL_SOCKET`). On Windows and Linux it is the whole desktop app (`apps/desktop/standalone.ts`, `apps/desktop/unified-window.ts`). |
| **Core and services** | TypeScript on Node 24 | `packages/*`, `services/relay` | The Core process (`packages/core/src/server.ts`) with its workers, the Connect processes (`packages/connect/src/main.ts`) and the relay (`services/relay/src`). No window: it is the same on every platform, and runs headless as `cadrega-core` (`packages/core/src/cli.ts`). `packages/i18n` (`@cadrega/i18n`) holds the interface's string catalog, which the renderer, Electron, the Core and `crates/i18n` all read. |

Two more folders are clients of the Core rather than layers of the desktop app: `apps/ios` with `crates/connect-ios` (the iOS companion, Early Access) and `crates/history-cli` (the `cadrega-history` command agents run).

### Who starts whom

```
cadrega-shell  (apps/shell, Rust)                 the macOS app
 ├─ starts ──────────────► Core  (packages/core, Node)
 │                           HTTP /rpc + SSE /events on 127.0.0.1, authenticated
 │                           ├─ workers: persistence (SQLite), workspace (Git, files), usage, semantic search
 │                           ├─ provider sessions: Codex, Claude Code, Grok, Meta Code, Antigravity, OpenCode
 │                           └─ loopback MCP servers for agents, managed PTYs, the Wallet proxy
 ├─ starts on demand ────► Electron helper  (apps/desktop)     JSON lines on a Unix socket
 │                           └─ Chromium pages: apps/renderer surfaces, built-in browser tabs
 └─ starts once the Core is up ► Connect broker  (packages/connect), for paired Computers
                             └─ relay (services/relay) ─► the other Computer's Connect host ─► its Core
```

On Windows and Linux there is no shell: `apps/desktop/main.ts` starts the Core itself and shows `apps/renderer` in one window. In `pnpm dev:web` there is no Electron either: `scripts/dev.mjs` starts the Core, which serves the renderer to a browser.

### What the build produces

| Entry point | Built by | Output |
| --- | --- | --- |
| `apps/shell/src/main.rs` | `cargo build -p cadrega-shell` | `target/release/cadrega-shell`, assembled into `out/Cadrega 3.app` by `scripts/shell/bundle.mjs` |
| `packages/core/src/server.ts`, `packages/core/src/cli.ts` | `scripts/build-core.mjs` | `dist/core/core.mjs`, `dist/core/cli.mjs` |
| `packages/persistence/src/worker.ts`, `packages/workspace/src/worker.ts`, `packages/core/src/usage/worker.ts`, `packages/semantic/src/worker.ts`, `packages/providers/src/fork-worker.ts` | `scripts/build-core.mjs` | `dist/core/*-worker.mjs` |
| `packages/terminal/src/cli.ts`, `packages/history-cli/src/index.ts` | `scripts/build-core.mjs` | `dist/core/environment.mjs`, `dist/core/history.mjs` (the commands agents are given) |
| `packages/connect/src/main.ts` | `scripts/build-core.mjs` | `dist/connect/connect.mjs` (host, client, broker, pairing) |
| `apps/desktop/main.ts`, `apps/desktop/preload.ts` | `scripts/build.mjs` | `dist/desktop/` |
| `apps/renderer/index.html`, `apps/renderer/canvas-agent.html` | `scripts/build.mjs` (Vite) | the renderer's pages, served by the Core |
| `crates/history-cli/src/main.rs` | `scripts/build.mjs` (cargo) | `dist/bin/cadrega-history` |

The folders under `apps/` and `packages/` have no `package.json` of their own: the repository is one package (the root `package.json`), and its folders import each other by relative path or through the aliases in `tsconfig.json` (`@cadrega/contracts`, `@cadrega/client`, `@cadrega/core/*`, `@cadrega/i18n`). `services/relay` is the exception, with its own `package.json` and lockfile.

## Native or web: which one draws it

The interface exists twice. The shell draws the window's own parts natively; the renderer draws the same parts for every place that has no shell. Which one you are looking at depends on how Cadrega was started:

| Started as | Sidebar, tabs, Panoramica | Timeline | Composer | Tab bodies, Settings, browser |
| --- | --- | --- | --- | --- |
| The macOS app (`node scripts/shell/bundle.mjs`) | Native | Native (`CADREGA_NATIVE_TIMELINE=1`, declared by the bundle) | Native when the bundle was built with `CADREGA_NATIVE_COMPOSER=1` ([configuration](configuration.md#build-and-packaging)); otherwise the `composer` web surface | Web surfaces from the Electron helper |
| `pnpm dev:web` | Web | Web | Web | Web (no built-in browser, no Canvas rendering) |
| The thin desktop on Windows and Linux | Web | Web | Web | Web, in Electron |

What a surface shows, in which order and with which words is decided once and kept in step on both sides. The rules are TypeScript in `packages/client` and `apps/renderer/src`, mirrored in Rust by `crates/sidebar` and `crates/transcript`. Fixtures written from the TypeScript rules (`scripts/shell/write-sidebar-fixtures.mjs`, `scripts/shell/write-transcript-fixtures.mjs`) are replayed by the Rust tests (`crates/sidebar/fixtures`, `crates/transcript/fixtures`, `crates/core-client/fixtures`), so the two cannot drift apart unnoticed. A change to such a rule is a change in two places, and a rewrite of the fixtures. The words themselves are shared, not mirrored: `crates/i18n` embeds the `common` and `shell` namespaces of the same JSON catalog that `packages/i18n` reads, and `pnpm check:i18n` checks both sides.

### Surfaces that exist twice

| Surface | Native: `apps/shell` and crates | Web: `apps/renderer/src` | Shared rules and documents | When the native one draws |
| --- | --- | --- | --- | --- |
| **Sidebar** | `apps/shell/src/sidebar/` (`rows.rs` rows, `memo.rs` kept lists, `deck.rs` fork decks, `motion.rs`); the Bots' rail in `apps/shell/src/rail.rs` | `Sidebar.tsx`, `SidebarRows.tsx`, `SidebarChatRow.tsx`, `SidebarActivity.tsx` | `apps/renderer/src/sidebarView.ts` ↔ `crates/sidebar`; the document in `packages/contracts/src/sidebar-state.ts` | Always in the macOS app. See [transcript and sidebar](features/transcript-and-sidebar.md). |
| **Timeline / transcript** | `apps/shell/src/timeline/` (`native.rs` the list and its frames, `blocks.rs` layout, `worklog/` the work log, `markdown.rs`); a side chat in `apps/shell/src/side.rs` | `Transcript.tsx`, `TranscriptFlow.tsx`, `WorkLog.tsx`, `ChatColumn.tsx`; Bot chats in `bots/BotTranscript.tsx` | `packages/client/src/transcript-view.ts`, `packages/client/src/work-log.ts`, `packages/client/src/window.ts` ↔ `crates/transcript` | With `CADREGA_NATIVE_TIMELINE=1`: this Mac's chats, side chats and a paired Computer's chats (`apps/shell/src/paired.rs`). Otherwise the `chat` surface (`surfaces/ChatSurface.tsx`). See [timeline](runtime/timeline.md). |
| **Composer and drafts** | `apps/shell/src/composer/` (`editor/` the text field, `host.rs` and `host/deferred.rs` window ownership and deferred saves, `picker/` popovers, `dictation.rs`); the drafts store, one writer per Computer, in `apps/shell/src/composer/drafts_arbiter.rs` | `Composer.tsx`, `composerSession.ts`, `ChatFooter.tsx`; the page `surfaces/ComposerSurface.tsx` | `run.start` and the other commands in `packages/contracts/src/index.ts`; `crates/core-client/src/composer.rs` | With `CADREGA_NATIVE_COMPOSER=1`: the chat's column, a side chat, the floating chat and a paired Computer's chat (`Placement` in `apps/shell/src/composer/layout.rs`). Otherwise the `composer` surface. See [workspace](runtime/workspace.md#composer-and-saved-prompts). |
| **Riepilogo (activity panel)** | `apps/shell/src/panel/activity.rs` with `apps/shell/src/panel/activity/card.rs`, `data.rs`, `prefs.rs` and `branch_menu.rs` | `ActivityPanel.tsx`, `activity/`; the page `surfaces/ActivitySurface.tsx` | Its data are Core commands (`git.summary` in `packages/workspace/src/service.ts`, the turn plan, pull requests, processes) | For a chat of this Mac. A paired Computer's chat is drawn by that Computer's page. See [workspace](runtime/workspace.md#activity-panel-riepilogo). |
| **Panoramica, chat switch, window motion** | `apps/shell/src/layout.rs` (a `Frame` into `Regions`), `chrome_motion.rs` (the sidebar and rail in flight), `poses.rs`, `pano.rs`, `pano_morph.rs`, `switch.rs`, `surfaces.rs` (where each page's layer goes), `shell.rs` (the frame) | `moveset/` (`Moveset.tsx`, `windows.ts`, `spaces.ts`, `physics.ts`), `chromeMotion.ts`, `workspaceMotion.ts`, `sidebarMotion.ts` | Springs and window placement: `apps/shell/src/motion.rs` follows `moveset/windows.ts` | Always in the macOS app: pages are moved, scaled and faded as layers. See [native shell](native-shell.md#frame-cost-and-motion) and [gestures and notices](features/gestures-and-notices.md). |
| **Tab strip and workspace panel** | `apps/shell/src/panel/strip.rs`, `panel/strip_layout.rs`, `tab_engine.rs`, `workspace.rs`; the card under a hovered tab in `panel/preview.rs` | `WorkspacePanel.tsx`, `workspaceState.ts`, `WorkspaceTools.tsx`, `TabPreview.tsx`; tab bodies in `surfaces/TabSurface.tsx` | `packages/contracts/src/workspace-state.ts` (`applyWorkspaceOp`), written only by the Core (`packages/core/src/shared-documents.ts`) | The strip is native. A tab's body is a web page (the `tab` surface, or `browser` for a browser page), except a side chat, which is native (`apps/shell/src/side.rs`). |
| **Notch (island of notices)** | `apps/shell/src/notch/` | `notch/`, `island/` | `packages/contracts/src/notifications.ts` | Native, except during a realtime voice call or with `CADREGA_WEB_NOTCH=1`. |
| **⌘K, image viewer, dialogs** | `apps/shell/src/overlay/` | `SearchPalette.tsx`, `media/ImageViewer.tsx`; the page `surfaces/OverlaySurface.tsx` | | Native by default; `CADREGA_WEB_OVERLAY=1` gives them back to the page (repository runs). |
| **Bot faces (Bot Cubo)** | `crates/bot-cubo`, `apps/shell/src/faces.rs`, stills in `apps/shell/assets/faces/` | `bots/cubo/` | CI compares the crate with the web engine's references (`crates/bot-cubo/tests`) | Wherever the shell draws a Bot's face, such as the rail and the sidebar. See [bots](features/bots.md). |

Paths in the "Web" column are relative to `apps/renderer/src/`.

### Features and where they start

Features that are not a second drawing of the window live in the Core, with their interface in the renderer. "Native side" lists what the shell adds; an empty cell means the shell only hosts the page.

| Feature | Core and services (Node) | Contracts | Interface (`apps/renderer/src`) | Native side |
| --- | --- | --- | --- | --- |
| **Six providers, one conversation** | `packages/providers/src/`: per provider `<name>.ts` (the adapter), `<name>-session.ts`, `<name>-normalizer.ts`; `types.ts` (`Adapter`, `TurnEmitter`). Admission and session bindings in `packages/core/src/engine.ts`; adapters are registered in `packages/core/src/server.ts`. | `packages/contracts/src/accounts.ts` (`providerSchema`), `packages/contracts/src/continuity.ts` | `ModelPicker.tsx`, `ProviderSettings.tsx`, `providers.ts` | `apps/shell/src/composer/picker/model.rs` |
| **Continuity without replay** | The history broker in `packages/history-cli/src/args.ts` (`answerHistory`), served by the Core; the command itself is `crates/history-cli`. Storage in `packages/persistence/src/database.ts`. See [history](runtime/history.md). | `packages/contracts/src/journal.ts`, `packages/contracts/src/peer-history.ts` | `settings/HistorySettings.tsx` | |
| **Orchestra**, «Senza limiti», Risonanza | `packages/core/src/orchestra.ts`, `packages/core/src/orchestra-mcp.ts`, `packages/core/src/orchestra-spent.ts`. See [Orchestra](features/orchestra.md). | `packages/contracts/src/orchestra.ts` | `OrchestraBanner.tsx`, `OrchestraRows.tsx`, `orchestraTree.ts`, `orchestraCard.ts`; Settings in `settings/OrchestraSettings.tsx`, `settings/OrchestraSize.tsx`; the Risonanza scene in `settings/ResonanceScene.tsx` over `settings/resonanceEngine.ts` and `settings/resonanceShaders.ts` | `apps/shell/src/orchestra_mark.rs`, `apps/shell/src/sidebar/orchestra.rs`, `apps/shell/src/composer/above.rs`; badges in `crates/sidebar/src/orchestra.rs` |
| **Canvas** | `packages/core/src/canvas.ts`, `canvas-mcp.ts`, `canvas-pack.ts`, `canvas-render.ts`, `canvas-publication.ts`. See [Canvas](features/canvas.md). | `packages/contracts/src/canvas.ts`, `packages/contracts/src/canvas-tools.ts` | `canvas/` | Rendering and checks run in the helper: `apps/desktop/canvas-renderer.ts`, `apps/desktop/canvas-previewer.ts` |
| **Spazio pages** | `packages/core/src/spazio.ts`, `packages/core/src/spazio-tools.ts`. See [Spazio](features/spazio.md). | `packages/contracts/src/spazio.ts` | `spazio/` | |
| **Widgets and visuals in chat** | `packages/core/src/widgets.ts`, `packages/core/src/widget-stream.ts`, `packages/core/src/canvas-show.ts`. See [visuals](features/visuals.md). | `packages/contracts/src/widgets.ts`, `packages/contracts/src/visual.ts` | `visual/` (the block in the timeline and its gate), `widgets/` (the Widgets tab and viewer) | `apps/shell/src/timeline/islands.rs` (the pages an agent shows are the native timeline's web islands) |
| **Artifacts and the gallery** | `packages/core/src/artifact-pins.ts`. See [artifacts](features/artifacts.md). | `packages/contracts/src/artifact-pins.ts`, `packages/contracts/src/artifact-references.ts` | `artifacts/` (the «Artefatti» view), `gallery/` (the grid and stage it is built on), `media/` | `apps/shell/src/artifact_thumbs.rs`, `crates/core-client/src/artifacts.rs` |
| **Built-in browser** | `packages/browser/src/` (the `cadrega_browser` MCP in `mcp.ts`, capability lifetime in `lifetime.ts`). See [browser](features/browser.md). | `packages/contracts/src/browser.ts` | `BrowserView.tsx`, `BrowserAddress.tsx`, `pip/` | The pages are Electron's: `apps/desktop/browser-host.ts`, `apps/desktop/browser-page.ts`, `apps/desktop/browser-session.ts`. The address bar and deck are native: `apps/shell/src/panel/browser.rs`, `apps/shell/src/panel/omnibox.rs`, `apps/shell/src/pip/` |
| **Connect and the relay** | `packages/connect/src/` (`host.ts`, `client.ts`, `broker.ts`, `pairing.ts`, `channel.ts`, `trust.ts`); the Core's side in `packages/core/src/connect-host.ts`; jobs between Computers in `packages/core/src/jobs.ts` and `packages/core/src/delegations.ts`; the relay in `services/relay/src/` (`worker.ts` for Cloudflare, `node.ts` for Node, `protocol.ts`). See [Connect](connect.md). | `packages/contracts/src/wire.ts` (the wire's version), `packages/contracts/src/wire-compat.json`, `packages/contracts/src/computers.ts`, `packages/shared/src/core-routes.ts` (what may cross) | `settings/ComputerSettings.tsx` | `apps/shell/src/broker/` (the broker process and its model), `apps/shell/src/paired.rs`, `apps/shell/src/computers_view.rs`, `apps/shell/src/remote_tab/` |
| **Wallet** | `packages/core/src/wallet/` (`service.ts`, `store.ts`, `oauth.ts`, `proxy.ts`, `stdio.ts`, `seal.ts`). See [Wallet](features/wallet.md). | `packages/contracts/src/wallet.ts` | `store/WalletScreen.tsx`, `wallet/` (the card deck), `settings/WalletSettings.tsx` | Sealing with a Keychain key: `apps/shell/src/wallet_bridge.rs`, `apps/shell/src/platform/keychain.rs`. Legacy unsealing in `apps/desktop/wallet-process.ts` |
| **MCP apps (the App Store)** | `packages/core/src/apps/` (`service.ts`, `package.ts`, `gates.ts`, `mcp.ts`) | `packages/contracts/src/apps.ts` | `store/apps/`, `AppView.tsx` | An app's page is a sandboxed frame in a web page; Electron confines its network in `apps/desktop/app-frames.ts` and checks an agent-made app in `apps/desktop/app-check.ts` |
| **Bots and groups** | Turns and inboxes in `packages/core/src/engine.ts`; the `cadrega_bots` MCP (`bots_send`, `bots_group_create`, …) in `packages/core/src/bots-mcp.ts`; workspaces in `packages/core/src/bot-workspace.ts`. See [bots](features/bots.md). | `packages/contracts/src/bots.ts`, `packages/contracts/src/bot-messages.ts`, `packages/contracts/src/bot-door.ts` | `bots/` (`BotPanel.tsx`, `BotTranscript.tsx`, `GroupAvatar.tsx`, `BotsSettings.tsx`) | `apps/shell/src/bot.rs`, `apps/shell/src/rail.rs`, `apps/shell/src/sidebar/bots.rs` |
| **Routines** | `packages/core/src/routines/` (`routines.ts`, `schedule.ts`, `mcp.ts`). See [routines](features/routines.md). | `packages/contracts/src/routines.ts` | `bots/routines/` | |
| **Voice, dictation and the pill** | `packages/core/src/voice.ts`, `packages/core/src/realtime/`, `packages/core/src/dictation/`. See [voice](features/voice.md). | `packages/contracts/src/voice-engines.ts`, `packages/contracts/src/voice-realtime.ts`, `packages/contracts/src/dictation.ts` | `voice/`, `pill/` | The pill's window is Electron's (`apps/desktop/pill.ts`); dictation in the native composer is `apps/shell/src/composer/dictation.rs` and `apps/shell/src/composer/voice.rs` |
| **Terminals and processes** | `packages/terminal/src/` (`service.ts` PTYs, `output.ts`, `processes.ts`, `cli.ts` the agents' command). See [terminal](features/terminal.md). | `packages/contracts/src/terminal.ts` | `TerminalPanel.tsx` | |
| **Review, files and Git** | The worker in `packages/workspace/src/` (`review.ts`, `files.ts`, `git.ts`, `watch.ts`, `service.ts`); branches in `packages/core/src/git-branch.ts`. See [review and files](features/review-files.md). | `packages/contracts/src/review.ts`, `packages/contracts/src/workspace-diff.ts` | `code/` (`ReviewTab.tsx`, `FilesTab.tsx`, `reviewStore.ts`) | The diff card's preview and a message edited in place: `apps/shell/src/timeline/diffview.rs`, `apps/shell/src/timeline/edit.rs` |
| **Checkpoints and forks** | `packages/core/src/forks.ts`, `packages/providers/src/fork.ts`, `packages/providers/src/fork-worker.ts`. See [forks](features/forks.md). | `packages/contracts/src/fork.ts` | `ForkDialog.tsx`, `forkChats.tsx` | |
| **Pull requests** | `packages/core/src/pull-requests/`. See [pull requests](features/pull-requests.md). | `packages/contracts/src/pull-requests.ts` | `pullRequests.tsx`, `PullRequestMenu.tsx` | |
| **Usage and limits** | `packages/core/src/usage/`, `packages/providers/src/usage.ts`. See [usage](providers/usage.md). | `packages/contracts/src/usage.ts` | `UsageMenu.tsx`, `UsageActivity.tsx` | |
| **Search by meaning** | `packages/semantic/src/` (a worker; ONNX models, and Apple's embedding on macOS through `apps/desktop/native/nlembed.mm`) | `packages/contracts/src/semantic.ts`, `packages/contracts/src/semantic-engines.ts` | `settings/SemanticSettings.tsx` | |
| **Turn plan and durable goals** | `packages/core/src/turn-plan.ts`. See [turn plan](features/turn-plan.md). | `packages/contracts/src/turn-plan.ts` | `PlanCard.tsx`, `PlanSection.tsx` | |
| **Settings and styles** | `packages/core/src/styles.ts`, `packages/core/src/style-tools.ts` | `packages/contracts/src/styles.ts`, `packages/contracts/src/look.ts` | `settings/` (`sections.ts` lists the pages, `Settings.tsx`), `styles/` | Settings is a surface of its own; the shell reads the look in `apps/shell/src/kit/theme.rs` and `apps/shell/src/kit/style.rs` |
| **Localization / UI language** (English and Italian) | The catalog: `packages/i18n/locales/{en,it}/` (seven namespaces: `common`, `shell`, `settings`, `bots_voice`, `chat`, `workspace`, `desktop`) and `packages/i18n/src/` (`index.ts`: `t`, `tPlural`, formatters, `subscribeLocale`; `locales.ts`: active and planned locales). The Core applies the saved preference and tells the desktop side (`packages/core/src/server.ts`). The check is `scripts/check-i18n.mjs`. | `languagePreferenceSchema` in `packages/contracts/src/look.ts`, the `language` field of the appearance | `i18n.ts` (`useLocale`, `useT`), `settings/LanguageRow.tsx` (Settings › Appearance › Interface), `appearance.ts` | `crates/i18n` (`t`, `tf`, `t_plural`, `locale_gen`, the system's languages through `CFLocaleCopyPreferredLanguages()`); menus rebuilt in `apps/shell/src/app.rs`; the preference read in `crates/core-client/src/appearance.rs`. Electron's side is `apps/desktop/main.ts` |

## One message, end to end

Following one message through the macOS app touches every layer:

1. **Typing.** The native composer (`apps/shell/src/composer/editor/`) edits the draft; the drafts store (`apps/shell/src/composer/drafts_arbiter.rs`) writes it once the typing pauses. With the native composer off, the `composer` surface (`apps/renderer/src/Composer.tsx`) does the same in a page.
2. **Sending.** The shell sends `run.start` through `crates/core-client` to the Core's `/rpc`. The command is validated against `commandSchema` in `packages/contracts/src/index.ts` and dispatched by `packages/core/src/server.ts` to `packages/core/src/engine.ts`, which admits one root run per conversation.
3. **Running.** The engine calls the provider's adapter (`packages/providers/src/`), which drives the native CLI or SDK session and emits normalized events through `TurnEmitter`.
4. **Storing.** Events are appended to the journal and its projections by the persistence worker (`packages/persistence/src/database.ts`), atomically.
5. **Streaming.** The Core batches events and pushes them on `/events` to the pages and windows that read that chat (`packages/core/src/live-socket.ts`).
6. **Drawing.** The shell's `crates/core-client` feeds `crates/transcript`, and `apps/shell/src/timeline/` lays out and paints the rows. A web page receives the same events through `packages/client/src/index.ts` (`Client`) and draws them with `apps/renderer/src/Transcript.tsx`.

## If you want to change X, start here

| To change… | Start at | Then check |
| --- | --- | --- |
| How a chat row looks in the sidebar | `apps/shell/src/sidebar/rows.rs` (native), `apps/renderer/src/SidebarChatRow.tsx` (web) | What a row shows is decided in `crates/sidebar/src/rows.rs` and `apps/renderer/src/sidebarView.ts`; `node scripts/shell/write-sidebar-fixtures.mjs` rewrites the shared fixtures |
| How a tool call is drawn in the timeline | `apps/shell/src/timeline/worklog/` (native), `apps/renderer/src/WorkLog.tsx` (web) | The grouping rules: `crates/transcript/src/work_log.rs` and `packages/client/src/work-log.ts` |
| How an assistant reply looks and where it opens | `apps/shell/src/timeline/{layout,citations,links}.rs` (native), `apps/renderer/src/ReplyMarkdown.tsx` (web) | [Chat replies and deferred questions](runtime/chat-replies.md), `packages/providers/src/reply-images.ts` and the shared `timeline/fixtures/citations.json` |
| What a provider emits for a turn | `packages/providers/src/<name>-normalizer.ts` | `packages/providers/src/normalization.test.ts`, then [events](runtime/events.md#provider-coverage) |
| Add a provider | `packages/providers/src/types.ts` (`Adapter`), a new `<name>.ts`, `providerSchema` in `packages/contracts/src/accounts.ts`, the registration in `packages/core/src/server.ts` | [Modules](modules.md), which lists the rules an adapter must keep |
| Add or change a Core command | `commandSchema` in `packages/contracts/src/index.ts`, its handler in `packages/core/src/engine.ts` | The Rust mirror in `crates/core-client/src/types.rs` and `crates/core-client/fixtures/contracts.json`; if it can cross Connect, `packages/contracts/src/wire.ts` and `packages/contracts/src/wire-compat.json` |
| Add a tool for agents (MCP) | The feature's `*-mcp.ts` in `packages/core/src/` (for example `packages/core/src/canvas-mcp.ts`) | How a provider session receives it: `packages/providers/src/session-mcp.ts` |
| Add a section to the Riepilogo | `apps/renderer/src/activity/sections.tsx` (web), `apps/shell/src/panel/activity/card.rs` and `data.rs` (native) | [Workspace](runtime/workspace.md#activity-panel-riepilogo) |
| Add a workspace tab (a tool) | `packages/contracts/src/workspace-state.ts`, `TOOLS` and `TOOL_CARDS` in `apps/renderer/src/workspaceState.ts`, the body in `apps/renderer/src/surfaces/TabSurface.tsx` | The native strip's rules in `apps/shell/src/tab_engine.rs`; [workspace](runtime/workspace.md#adding-a-tool) |
| Tune a window animation | `apps/shell/src/chrome_motion.rs` (sidebar and rail), `apps/shell/src/pano.rs` (Panoramica), `apps/shell/src/switch.rs` (chat switch) | The tests that fly every frame at 120 Hz: `apps/shell/src/chrome_motion/trajectory.rs`; [native shell](native-shell.md#frame-cost-and-motion) |
| Add a Settings page | `apps/renderer/src/settings/sections.ts`, then a component beside `apps/renderer/src/settings/Settings.tsx` | [Settings](features/settings.md) |
| Add an environment switch | The allow-lists in `apps/shell/src/installation.rs` (`PACKAGED`, `REPOSITORY_ONLY`) | Document it in [configuration](configuration.md) |
| Change what is stored | `packages/persistence/src/database.ts` (migrations are additive) | [Architecture](architecture.md#transport-and-persistence) |
| Change the Connect wire or the relay | `packages/connect/src/`, `services/relay/src/protocol.ts` | `WIRE_VERSION` in `packages/contracts/src/wire.ts`; [Connect](connect.md) |
| Add or change an interface string | The key in both `packages/i18n/locales/en/` and `packages/i18n/locales/it/`, in the namespace of its area; `t()`/`tPlural()` in TypeScript, `t`/`tf`/`t_plural` from `cadrega_i18n` in Rust (only `common` and `shell` keys reach the Rust binary) | `pnpm check:i18n` (same keys and placeholders in both locales, every static call resolved); `cargo test -p cadrega-i18n` after a change to `common` or `shell` |

## Reading the source

- **Rust module headers.** Nearly every file in `apps/shell/src` and the crates starts with a `//!` comment that says what the module owns and why. Start there; `apps/shell/src/main.rs` lists the modules, and `apps/shell/src/shell.rs` holds the window's state and its frame.
- **The renderer's two entries.** `apps/renderer/src/main.tsx` mounts either the whole interface (`App.tsx`) or one surface, chosen by the `surface` query parameter. The components under `surfaces/` are the pages the native shell places in its window; everything else is shared with the whole-interface build.
- **Contracts first.** `packages/contracts/src/index.ts` is the list of everything a window can ask the Core. Workers import the Zod-free leaf modules beside it instead (see [modules](modules.md#leaf-modules-of-the-contracts)).
- **Tests sit beside the code**: `*.test.ts` next to the TypeScript source, `#[cfg(test)]` modules and `tests/` folders in Rust. [Verification](verification.md) lists the commands.

### Older document names in code comments

Source comments were written against an earlier, internal layout of this folder and still cite its file names. The pages were renamed for the public repository; the comments were not. Read them as follows:

| A comment cites | Read |
| --- | --- |
| `docs/shell.md` | [native-shell.md](native-shell.md). Its section «Quanto costa» is [frame cost and motion](native-shell.md#frame-cost-and-motion). |
| `docs/orchestra.md` | [features/orchestra.md](features/orchestra.md) |
| `docs/sidebar.md`, `docs/transcript-view.md`, `docs/work-log-ui.md` | [features/transcript-and-sidebar.md](features/transcript-and-sidebar.md) |
| `docs/notch.md`, `docs/moveset.md` | [features/gestures-and-notices.md](features/gestures-and-notices.md) |
| `docs/cronologia.md` | [runtime/history.md](runtime/history.md) |
| `docs/timeline.md`, `docs/events.md`, `docs/queue.md`, `docs/workspace.md` | The pages of the same name under [runtime/](README.md#conversation-runtime) |
| `docs/limits.md`, `docs/usage.md` | [providers/limits.md](providers/limits.md), [providers/usage.md](providers/usage.md) |
| `docs/piano-di-turno.md` | [features/turn-plan.md](features/turn-plan.md) |
| `docs/stili.md`, `docs/routine.md`, `docs/visivi.md`, `docs/immagini.md` | [features/styles.md](features/styles.md), [features/routines.md](features/routines.md), [features/visuals.md](features/visuals.md), [features/images.md](features/images.md) |
| `docs/galleria.md` | [features/artifacts.md](features/artifacts.md) |
| `docs/browser.md`, `docs/import.md`, `docs/settings.md`, `docs/voice.md`, `docs/wallet.md`, `docs/spazio.md`, `docs/forks.md`, `docs/pull-requests.md`, `docs/review-files.md` | The pages of the same name under [features/](README.md#features) |
| `docs/shield-checks.md` | [CONTRIBUTING.md](../CONTRIBUTING.md#why-some-tests-refuse-to-start-processes) and [verification.md](verification.md) |
| `.test-data/…`, `docs/collaudo.md`, `docs/archive-compatibility.md`, and other names not listed here | Internal working notes and earlier pages with no public counterpart. The comment's own text is the reference. |
