# Cadrega for iPhone

> **Early Access / Experimental.** The iOS client depends on [Connect](../../docs/connect.md), which is itself experimental. Interfaces, contracts and pairing may change between releases.

A native iOS 26+ client (SwiftUI, Liquid Glass) for Cadrega: the chats of every paired Mac in one place (Projects · Activity · Later); a composer that starts and drives a chat on the Mac you pick, with that Mac's own projects, providers, accounts, models, reasoning efforts and permission levels; a live streaming timeline with approvals and questions; the Bots of every Mac in their own tab; Spazio pages, canvases, widgets and media under Artifacts; and a Computer sheet to pair a Mac, see how each one is reached and check its screen-sharing tunnel.

## Build

```sh
# 1. The Rust Connect bridge, once and after changes to crates/connect-ios:
apps/ios/scripts/build-rust-xcframework.sh          # → apps/ios/Frameworks/CadregaConnectFFI.xcframework (gitignored)

# 2. The Xcode project is generated and committed; run this only when a target, folder,
#    framework or build setting changes (python3 standard library, no xcodegen):
python3 apps/ios/scripts/generate-xcodeproj.py

# 3. Build, test, device build (pick any available simulator)
xcodebuild -project apps/ios/Cadrega.xcodeproj -scheme Cadrega -destination 'platform=iOS Simulator,name=<simulator>' build
xcodebuild -project apps/ios/Cadrega.xcodeproj -scheme Cadrega -destination 'platform=iOS Simulator,name=<simulator>' test
xcodebuild -project apps/ios/Cadrega.xcodeproj -scheme Cadrega -sdk iphoneos -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build
```

The project uses Xcode's synchronized folders: any file added under `Sources/ConnectBridge`, `Sources/CadregaKit`, `Sources/CadregaApp`, `Resources` (app) or `Tests/CadregaTests` (tests) is built without touching the project. Swift 6 language mode, strict concurrency, deployment target 26.0.

**Signing.** The bundle identifier is `app.cadrega.ios`. Copy `Config/Local.xcconfig.example` to `Config/Local.xcconfig`, set `DEVELOPMENT_TEAM` and, if you sign with your own team, set `CADREGA_BUNDLE_ID` to an identifier you own. Signing is automatic.

The app icon uses the desktop's Cadrega glyph on a solid near-black background (`#101010`). Run `sh apps/ios/scripts/sync-app-icon.sh` to refresh `Resources/AppIcon.icon` and the launch-screen images. Bot avatars are drawn natively in Swift with the Bot Cubo soft-cube engine (`pillole`, `rettangoli`, `terminale` faces and OKLab face tones); Reduce Motion uses their resting pose.

## Running

To install on an iPhone, connect it via USB, unlock it, trust the Mac and enable Developer Mode, and let Xcode finish preparing the device. From the repository root run `apps/ios/scripts/deploy-iphone.sh "<device name or UDID>"`. The script rebuilds the Rust framework, asks Xcode to register the device and provision the app, verifies the signature, installs and launches it. The signed-in Xcode account needs device-registration and provisioning access for the configured team.

- **A paired Mac**: Computer pill (top right) › pair a Mac › enter the ten-character code shown on the Mac under Settings › Computer (`wss://relay.cadrega.app` is prefilled by default; custom relays stay editable under Avanzate) › compare the four verification words and confirm on both devices. Repeat for each Mac. With no Mac paired the sheet opens by itself at launch. The bridge keeps a loopback endpoint per Mac (`local_base_url` + `local_token`); all traffic below goes through it.
- **A core on the same Mac, from the Simulator** (the Simulator shares the Mac's loopback): Computer pill › direct local connection (development / LAN) › URL, bearer token and a name, or paste the line the core prints (`Cadrega 3: http://127.0.0.1:<port>/#<token>`); or launch with `SIMCTL_CHILD_CADREGA_CORE='Cadrega 3: http://127.0.0.1:…/#…' xcrun simctl launch booted app.cadrega.ios` (`CADREGA_CORE_NAME` names it). Stored in the Keychain.
- **Sample data**: `SIMCTL_CHILD_CADREGA_DEMO=1` at launch, or the sample Mac entry in the Computer sheet: several Macs with chats in every state, approvals, reminders, catalogs, Bots, editable Spazio pages, canvases with live HTML boards, a widget and generated pictures. `SIMCTL_CHILD_CADREGA_DEMO_PAIRING=1` makes the pairing wizard play itself (no Mac, no relay).

In the Simulator, WebKit paints its first page several seconds after a cold launch; an earlier screenshot shows an empty viewer.

## Composer and conversation

- **Composer** (`Composer/ComposerBar.swift`): one glass capsule at rest (+, a few words, a microphone);
  focused or written in, two rows: the text, then +, the provider's mark with the model's short name and
  its effort (for example «Opus 5.5 Alto», *High*), the Mac of a new chat when more than one is paired, and Send (Queue while a
  turn runs, Stop when there is nothing to send). + opens a system popover (`ComposerPlusMenu`): camera,
  photos, files, then Mac, project, permissions and account. The model's line opens the effort slider
  (`EffortSlider`: the selected model's own `efforts`, drag or tap, a light impact per level) with a pill
  above it for the model sheet (`ModelPickerSheet`: Mac, providers, accounts, models) and the Mac.
  Nothing of this floats outside the bar's own bounds: views drawn above a `safeAreaBar` take no touches.
- **Provider marks** (`ProviderMark.swift`, `CadregaKit/ProviderLogo.swift`): vector shapes for Claude,
  Codex, Gemini/Antigravity, Grok, Meta and a chip for any other; Codex's and Grok's outlines are the
  desktop's own path data, read by `SVGPath`.
- **Conversation**: the person's bubble at the trailing edge, the agent's Markdown straight on the page
  with copy and share under the answer that closes a turn, work between messages as one line
  (`WorkSummary`, for example «4 steps · read 2 files») that opens in place, Bots as soft bubbles with a
  status line, approvals and questions as plain cards with one solid answer.
- **Launch arguments for checks** (never stored): `-ui.tab bots|hub`, `-ui.route <place>`, `-ui.drawer YES`,
  `-ui.chat <computerID>/<conversationID>`, `-ui.botChat <computerID>/<conversationID>`, `-ui.compose YES`, `-ui.draft "…"`, `-ui.composer plus|effort|focus`,
  `-ui.homeList projects|activity|later`, `-ui.sidebarSearch "…"`, `-ui.devicesPillState settled|connecting|changed`,
  `-ui.usage YES`, `-ui.workFooter sticky` (with `-ui.chat <demo computer id>/p1`: the work line floating above the
  composer; without it, the line at the page's end; `…/p3` is a chat at rest whose started chats still work),
  `-ui.panoramica YES`, `-ui.panoramicaChat <computerID>/<conversationID>`, `-ui.chromeProbe YES` (DEBUG only).

## How it talks to a core

The core has few HTTP routes (`packages/shared/src/core-routes.ts`): commands are `POST /rpc` with
`{ method, ...params }` answered `{ result }` / `{ error }`; files are `POST /attachments?name=` with
the raw bytes; live state is `GET /events?conversationId=&client=` upgraded to a WebSocket, one JSON
push per text frame (the Connect bridge proxies exactly this upgrade). `CadregaKit` mirrors
`crates/core-client` (types, pushes, timeline, lenient decoding, surrogate mending) and `crates/sidebar`
(status, grouping, Later's groups, counts and reminder presets).

| Need | Command |
|---|---|
| Chats, approvals, providers, projects, Bots' pulses | `bootstrap`, then `events` / `approvals` / `projects` / `bot.pulse` pushes |
| Arrangement (pins, archive, Later, reminders) | `sidebar.get`; `sidebar.apply` with `chat.pin` / `chat.archive` / `chat.later` / `chat.remind` / `chat.later.take`; `sidebar` push |
| Catalog per Mac: models, efforts, accounts, dynamic permission modes | `models.list` (never `refresh` from another Mac) and `accounts` push |
| Default model per Mac | `loadout.get` (`slots[defaultSlot]`) |
| New chat | `conversation.create` with `launchId` + `selection` (+ `permissions` only to a core reached directly; a paired Mac's chat is born at its own level, then `permissions.configure`), then `run.start` with `selection` |
| Message, queue, stop | `run.start`; `queue.add` while a turn runs; `run.cancel` with wire 4's `target` |
| Model / level of a chat | `conversation.configure`; `permissions.configure` |
| Timeline | `timeline.page` (`wholeRuns`), then `item.*` / `turn.*` events on the chat's own socket; `.reset` after a break rereads |
| Approvals, questions | `approval.resolve` with `optionId`, or `answers` / `skipped` / `details` |
| Read state | `conversation.read` `{through}` or `{unread: true}` |
| Bots | no command of their own: a Bot is a chat with `bot` (its profile: name, label, description, shape, colour, `photo` an attachment id); a group has `group`; `bot.pulse` says what each is doing |
| Spazio | `spazio.list` `{trash:false}`, `spazio.get` `{id}`, `spazio.create` `{title, blocks, project?}`, `spazio.edit` `{id, ops}` (a tick is `{op:"update", id, checked}`; a note `{op:"insert", after:"end", blocks}`), `spazio.pin`, `spazio.trash`; `spazio` push |
| Canvases, widgets | `canvas.list`, `canvas.get` (`config` v3 + `assets`), `canvas.previews`; `widgets.list` `{limit ≤ 200, before?}`; `canvas` push |
| Media | `imagine.list` `{limit}` (the Images library; outputs are attachments) and `media.list` `{conversationId}` for the most recent chats |
| Files | `GET /attachments/<id>` and `/thumb`, `/canvas/<id>/assets/<board>` (`?hash=`), `/canvas/<id>/previews/<file>`, `/widgets/<sha256>.html` (`?bridge=1`), `/widgets/posters/<file>`: always with the bearer, never a `token` or `key` in the address (the Connect bridge strips them and puts the Mac's own credential) |
| Screen | no core command: `ConnectBridge.openScreenTunnel` (an HTTP/2 CONNECT `screen` in the sealed channel), refused by the Mac's host with a reason (`off`, `no-service`, `busy`, `later`, `not-apple`, `unverified`, `closing`) |

## Layout

```
apps/ios/
  Cadrega.xcodeproj/                 generated (scripts/generate-xcodeproj.py), committed
  Config/Info.plist                  display name, local network + ATS loopback, photo library (save), scenes
  Resources/Assets.xcassets/         adaptive app icon (light, dark, tinted), accent colour
  Frameworks/                        CadregaConnectFFI.xcframework (built, gitignored)
  Sources/ConnectBridge/             the Swift wrapper of the Rust bridge
  Sources/CadregaKit/                no SwiftUI: models, client, socket, hub, lists, composer, timeline
    JSONValue.swift                  Sendable JSON, lossy lists, surrogate mending
    CoreModels.swift                 Conversation, Approval, Bootstrap, Projects, Outbox
    CatalogModels.swift              ModelSelection, ModelDescriptor, ProviderAccount, ModelCatalog, Loadout, permission levels
    SidebarModels.swift              SidebarState, LaterEntry, SidebarOp (+ the reducer, for optimistic rows)
    TimelineModels.swift, Push.swift Items, parts, turns, pages; pushes (incl. spazio, canvas, imagine) and journal events
    CoreClient.swift                 /rpc, /attachments, typed commands in the door's exact forms
    CoreClient+Artifacts.swift       Spazio, canvas, widgets, media commands; files read with the bearer
    EventSocket.swift                /events WebSocket: ping keep-alive, backoff reconnect, reset after a break
    Computer.swift                   one Mac: link, its whole live state, its row actions and approvals
    Computer+Artifacts.swift         its pages, canvases, widgets, media; page edits; files and pages' HTML
    ComputerHub.swift                every Mac: bridge, pairing, direct cores, reconnect, screen check
    ComputerReach.swift              how a Mac is reached: direct LAN, relay, connecting, offline, invalid key
    ChatLists.swift                  Projects / Activity / Later over several Macs (crates/sidebar's rules)
    BotLists.swift                   the Bot tab: only Bots and their groups, status, order, search
    SpazioModels.swift               pages, blocks, ops, Markdown both ways (contracts/spazio.ts)
    ArtifactModels.swift             canvases and boards, widgets (VisualRef), media, CoreFile
    ArtifactLists.swift              All / Pages / Canvas / Media over several Macs, with search
    VisualTheme.swift                the theme's style variables, as the core computes them (OKLab)
    PageDocument.swift               a page made ready for the web view: policy, theme, a board's frame
    Pairing.swift                    the code's and the relay's form, phases, the wizard's model
    ScreenReadiness.swift            what a check of the screen tunnel found, and the check itself
    ComposerOptions.swift            a Mac's providers → accounts → models → efforts → levels; resolution
    ComposerModel.swift              the draft, retargeting between Macs, uploads, send / queue / stop
    TimelineState.swift, ChatTimeline.swift   the timeline reducer and its live wrapper
    Markdown.swift, DemoData.swift, DemoArtifacts.swift
  Sources/CadregaApp/                SwiftUI, iOS 26 Liquid Glass
    CadregaApp.swift, RootView.swift, Theme.swift, Components.swift
    Chat/                            the list screen, switcher with amber due dot, Mac chips, rows, menus
    Conversation/                    timeline screen, Markdown, work cards, approval and question cards
    Composer/                        composer bar, option pills, model and project pickers, new chat
    Bots/BotsScreen.swift            Bot cards, avatar with its light, summary
    Artifacts/                       ArtifactsScreen (filter, cards, grids), PageReaderScreen (+ quick note,
                                     new page), SpazioBlockViews, CanvasViews (web viewer, boards, widgets),
                                     MediaViews (tiles, lightbox)
    Computers/                       ComputerViews (pill, manager, cards, direct core), PairingFlowView,
                                     ScreenSharingSheet
  Tests/CadregaTests/                decoding, timeline, lists, composer, Markdown, Bots, Spazio, artifacts,
                                     pairing, screen and reach, and a live fake core (chats and artifacts)
```

## Bots, Artifacts and Computers

- **Bot** (`BotsScreen`): the Bot tab opens on the dedicated Bots landing page (`BotLists.entries` over every Mac's `Computer.botSource`: a chat with `bot` that is not deleted, not archived and not started under another, or a `group`, never an ordinary chat) with pinned cubes at top and rich rows underneath. Order: needs input, running, then the most recent. Each avatar draws its photo or live Bot Cubo soft-cube face. Tapping a Bot pushes `ConversationScreen(ref:)` onto `botsPath` (standard Back returns to the Bots page; the Bot tab icon is the matching rectangular/cubic silhouette).
- **Panoramica** (`PanoramicaScreen`, `PanoramicaTransition`): full-bleed 2D iOS App-Switcher deck opened either by dragging upward from the bottom dock (including the empty spaces beside the center pill) or tapping the bottom-left Panoramica button. Horizontal cards overlap in a shingled depth stack with continuous multi-card momentum scrolling; vertical slots stack full-bleed edge-to-edge (flowing behind top/bottom controls) and remember each chat's horizontal card; tapping a chat expands 1:1 with an atomic zero-fade handoff.
- **Artifacts** (`ArtifactsScreen`): `ArtifactLists.view` with the filter in `AppRouter.artifactFilter`.
  - *Pages*: `PageReaderScreen` draws Spazio's blocks natively; a checklist item ticks at once and is
    sent as one `update` op; the bar at the bottom appends a note (Markdown for a plain note, one
    block per line for a list); a block's menu edits, transforms or deletes it; the page follows the
    core's `spazio` pushes. `NewPageSheet` creates a page on the Mac picked.
  - *Canvas*: `CanvasViewerScreen` reads `canvas.get`, then the board's HTML with the bearer, and
    hands the web view `PageDocument.artboard`: the page in a sandboxed frame of the board's exact size
    (its `100vh` is the board's height) inside a document WebKit fits to the screen and zooms and pans
    natively. Boards are light by default, as on the Mac's canvas; the menu switches the scheme,
    reloads, and goes full screen. An image board zooms as a picture. `WidgetViewerScreen` shows a
    chat's widget with `bridge=1`, as wide as the phone.
  - *Media*: `Computer.media` (the Images library's outputs + the images of the most recent chats, more on
    demand); `MediaLightbox` pages between them with pinch, pan and double tap, and hands the original
    file to the share sheet.
- **Computer** (`ComputerManagerSheet`): a card per Mac (`ComputerReach`, latency, core version, default
  for new chats, reconnect, screen, forget); `PairingFlowView` drives `PairingModel`
  (`entry → connecting → words → waitingPeer → saving → completed | failed`); `ScreenSharingSheet`
  runs `ComputerHub.checkScreen` (`ScreenProbe`: open the tunnel, read the twelve bytes of the RFB
  greeting, close it) and says what it found. It shows no picture of the screen.

## Not yet available

- **The screen's canvas**: `ConnectBridge.openScreenTunnel(id)` gives a loopback port that carries RFB
  to the Mac's Screen Sharing for one connection; `ScreenReadiness` already tells the refusals apart.
  The Mac leaves a few seconds between two openings (`later`).
- **Bots**: creating and editing a Bot (`bot.create`, `bot.update` with `expectedRevision`) and a
  group's members are not offered here yet; `Conversation.bot` is the whole profile.
- **Pages**: images and files in a page are read, not added; `spazio.history` / `spazio.revert` and
  moving blocks are not offered. `SpazioOp` has the forms to add.
- **Media**: videos are read whole before they play (no ranged streaming); `media.list` is asked per
  chat, sixteen more chats at a time.
- **Navigation**: `AppRouter` (`tab`, `chatPath`, `botsPath`, `artifactsPath`, `open(_:bot:)`,
  `compose(on:cwd:text:)`, `forget(_:)`).

## Verification coverage

The Rust interop test starts the repository's Node Connect host and relay with a disposable core fixture. It compares pairing words, exchanges authenticated HTTP and WebSocket traffic, opens a screen tunnel and exchanges an RFB greeting, then checks reconnection, revocation and key-pin mismatch.

The Swift tests cover decoding, the timeline reducer, lists, the composer, Markdown, Bots, Spazio, artifacts, pairing, screen readiness and reachability, plus a live fake core. A Keychain regression test creates and migrates a disposable identity and checks its accessibility.

Signed installation, on-device pairing, local-network permission and screen readiness on physical hardware require a USB-connected iPhone and a development profile; they are not part of the automated tests.
