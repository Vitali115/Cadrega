# Settings

Settings covers the whole window. It opens from the bottom of the sidebar, with ⌘, or from the search palette (⌘K, Settings category), and closes with **Back to app**, with Esc (after clearing the search) or with ⌘, again. The same React page runs in the web window and, in the native shell, as a window-wide page opened by `Shell::open_settings` (`apps/shell/src/shell.rs`), which remembers the last section shown. This page describes the frame, every section as defined in `apps/renderer/src/settings/sections.ts`, and the rules for a chat's model.

## Frame

- **Layout.** `Settings.tsx` is the frame: a sidebar with grouped sections on the left and the page on the right, a single column of grouped cards. Pages are built only from the blocks in `controls.tsx` (`Page`, `Group`, `Row`, `Line`, `Scene`, `Sheet`, `Tiles`, `Choices`, `Advanced`, `Switch`, `Segmented`, `Select`, `Button`, `Slider`, `Keys`, …). Styles and the light/dark tokens live in `settings.css`.
- **Titlebar.** The window buttons sit above the sidebar; the top 50 px of sidebar and page are a draggable titlebar with no controls. **Back to app** sits below.
- **Search.** The sidebar's search field has focus on open (⌘F returns to it). Typing replaces the sections with results from `SEARCH` in `sections.ts` (title and keywords, in English and Italian, for every row). ↑ ↓ and Return open the page on the row with that `data-setting`, which briefly highlights; collapsed `Advanced` groups open on their own (the `st-reveal` event). A new row must also be added to `SEARCH`. Without a query, ↑ ↓ move between sections.
- **Deep links.** `settingsTarget("providers/<account>")` opens Providers at a specific account card; the notice island's «Apri» on an account uses it.

## Sections

| Group | Section | Component | Contents |
| --- | --- | --- | --- |
| General | Appearance | `AppearanceSettings.tsx` | Mode, theme, accent, font, chats, canvas toolbar, glass (below) |
| General | Stili | `StyleSettings.tsx` | Visual styles, Bot light, style versions; see [styles](styles.md) |
| General | Voice | `voice/VoiceSettings.tsx` | Engine and voice in one selector, language, style, personality, dictation, pill and shortcuts; see [voice](voice.md) |
| General | Moveset | `MovesetSettings.tsx` | Gestures and Panoramica quality (below); see [gestures and notices](gestures-and-notices.md) |
| General | Notifiche | `NotificationSettings.tsx` | What the capsule at the top of the window says, for how long, and when it keeps quiet (below) |
| General | Computer | `ComputerSettings.tsx` | Reachability (off by default), this Mac's state and name, pairing, other Computers, the bridge address (the default relay or your own); see [Connect](../connect.md) |
| General | Dispositivo | `DeviceSettings.tsx` | Device tab, agent access to the simulator, simulator tools |
| Chats | History | `HistorySettings.tsx` | History CLI, semantic search, reading other chats, secret masking; see [history](../runtime/history.md) |
| Chats | Archived chats | `ArchivedChats.tsx` | Chats archived from the sidebar, newest first, each with its project and «Restore» |
| Chats | Importa chat | `ImportSettings.tsx` | Import threads, including from a link; see [import](import.md) |
| Agents | Connect | `store/sections.tsx` | One card per service and what comes with Cadrega, plus the Turn plan switch; see [Wallet](wallet.md) |
| Agents | Providers | `ProviderSettings.tsx` | Accounts as cards (below); see [accounts](../providers/accounts.md) |
| Agents | Default models | `DefaultModels.tsx` | The model for new chats and the five loadout slots |
| Agents | Orchestra | `OrchestraSettings.tsx` | Tree size, budget, stalls, answers, forks, accounts (below) |
| Bots | Bots | `bots/BotsSettings.tsx` | «Chats can message Bots», «Bot color», the Bots' light in the sidebar (on or off, and how it looks in a style of your own); see [Bots](bots.md) |
| Bots | Deleted Bots | `bots/DeletedBotsSettings.tsx` | Restore deleted Bots |

### Appearance

At the top, one interactive preview draws a small Cadrega in the active mode with the chosen theme, font and glass; sidebar, conversation, panels and menus are buttons (also reachable with the arrow keys), and the floating bar under the selected one adjusts its blur and intensity. Below:

- **Appearance** (Auto / Light / Dark), **Theme** (a preset applied to both modes), **Accent** (the macOS colours, the first being the theme's own, or a colour wheel) and **Font**.
- **Font.** Inter 4 variable with the `opsz` axis is bundled (`fonts/`, OFL) with `font-optical-sizing: auto` and slight negative tracking on `body`. «System» is SF Pro without tracking. `body[data-font]` selects `--font`; a new font is an entry in `uiFontSchema` plus its stack in `design.css`.
- **Colour themes** (`chromeTheme.ts`): per mode, a preset or a hand-set background, text, accent and contrast. Stylesheets are written in greys; the theme rewrites them in place through the CSSOM, mapping each grey onto the background→text line and giving the accent to the blues. Whole rules are rewritten from their original text (`cssText`), since per-property `setProperty` breaks shorthands that use `var()`. With Cadrega's defaults nothing is touched. Inline styles and colours set from JavaScript (Bot palettes, terminal, canvas) are not themed.
- **Chats.** The three transcript views as cards, each drawing the same turn as that view does (`appearance.transcriptView`); **Timeline icons** (`timelineIcons`); **Automatic titles** (`autoTitles`, on when absent) and **Titles by** (`titleWriter`, «Automatico» when absent). See [transcript and sidebar](transcript-and-sidebar.md).
- **Canvas.** The two real canvas toolbars (`canvasToolbar`: `fancy` or `simple`), rendered in a shadow root and clickable.
- **Advanced**, collapsed: each mode's colours and every blurred surface row by row. Sidebar, conversation and panels need the translucent window; **Blurred menus and dialogs** (on by default) does not: menus, popovers, tooltips and dialogs take the `--glass-menu-tint` blur (`theme.css`).

### Providers

The page opens with the limits of every account, drawn as the Usage panel draws them (`UsageMenu.tsx` `LimitsCard`: a ring per account, five hours over the week, the accounts with nothing to show behind «Altri»), with the default model and «Aggiungi» beside the page's name; a ring pressed opens its account.

Each account is a card in its colour, in the order the model picker lists them. A card can be dragged to a new position (or moved with ⌥ and the arrow keys); the order is saved on release (`providerCards.ts`). «Add account» (Codex, Claude, or an Anthropic API key), Antigravity setup (`AntigravitySetup.tsx`) and unresponsive providers with «Retry» are cards of the same grid. Under the grid, the selected card's settings:

- **Account:** sign-in state, sign in / sign out, add or change an API key, the in-progress sign-in panel («Open sign-in again», «Copy link», «Cancel», the code), the editable name of Cadrega-managed accounts, and limits where Cadrega has read them.
- **Colour:** ten preset colours with «Back to …» the provider's colour.
- **In the model picker:** shown or hidden, its position, «Move earlier» / «Move later».
- **Turn off or remove** (collapsed): disable or re-enable the account; for an API key, «Remove API key».

The page also lists each provider command's installed and latest version (`ProviderVersions.tsx`, fed by `provider.versions`; see [gestures and notices](gestures-and-notices.md)).

**Sub-agents in their account's colour** (`appearance.providers.subagentTint`, off by default, one switch for all accounts) tints sub-agent marks with twelve shades of the colour of the account their chat runs on (`agentShades.ts`). Every shade keeps at least 3:1 contrast against both page grounds (`#141414` and `#ffffff`, WCAG 1.4.11), lightening or darkening until it does; the white centre of a mark turns dark where white would fall under 1.6:1. `AgentAvatar.tsx` reads them through `agentTint.ts`, fed by `agentTintWatch.ts`; the native timeline draws the same shades (`apps/shell/src/timeline/worklog/tint.rs`), and `agent-shades.json`, written by `agentShades.test.ts`, lets the Rust tests check them digit by digit. Tints follow account changes live through the core's `accounts` push. Switched off, marks are byte-identical to the untinted ones.

### Default models

The model of new chats only (the page says so), and the five loadout slots ⌥1–⌥5, each with a Provider › Model › Effort › Speed menu; slots can be reordered with ⌥← ⌥→ or by dragging. When opened from a composer, «Use in this chat» applies a choice to that chat.

### Moveset

Two tabs, «Gesti» first.

- **⌘ twice** (`doubleCommand`): opens the Panoramica.
- **Two fingers sideways** (`movesetWalk`): walk every chat in the sidebar's order (`sidebar`, the default) or only the active ones (`active`).
- **Up and down in the Panoramica**: an explanation of its spaces.
- **Panoramica** (native shell only, `PanoramicaQuality.tsx`, saved as `appearance.panoramica`): how alive the side chats at work stay while the Panoramica is open. Five presets (Still, Light, Balanced, Fluid, Max) or three numbers by hand (chats alive at once, redraws per second each, redraws per second in total), and a measured preview of six chats at work (how many stay alive, how often one is redrawn, what it costs: `panoramicaLoad` in contracts). At rest it costs nothing whatever the choice.

### Notifiche

One document in the core (`notifications.json`, contract in `packages/contracts/src/notifications.ts`), read and changed by patches through `notificationSettingsStore.ts`; the rows' words, the usage windows and the patches each control sends are in `notificationRows.ts`.

- **Mostra le notifiche** (`enabled`): off, only a live call shows; everything under it is disabled.
- **Categorie** (`categories`): eight switches (`ask`, `orchestra`, `limits`, `background`, `errors`, `reminders`, `connect`, `providers`). A category's own choices show under it only while it is on:
  - Orchestra › **Chat avviate finite** (`orchestraFinished`): one summary when the work is done, or each chat.
  - Limiti › **Avvisa quando l'uso supera** (`limitThreshold`, 50–95 % in steps of 5), **Di' quando un limite si azzera** (`limitReset`), and **Silenzia fino al reset**: one line per usage window of each account (from `client.usage`, in the order of Settings › Providers) with «Silenzia» / «Riattiva», which adds or removes that window in `muted`. A mute ends with its window's reset; one the snapshot no longer lists stays in the list so it can be taken off.
- **Comportamento**: **Durata** (`duration`), **Non disturbare** (`dnd`, with `dndUntil` computed by `notificationDndUntil` when the mode is chosen; a timed mode whose end has passed reads as off) and **Lascia passare ciò che blocca** (`dndPassBlocking`, available while «Non disturbare» is on).

### Orchestra

`OrchestraSettings.tsx` (see [Orchestra](orchestra.md)):

- **Agents can start chats** (`enabled`) and the **Constellation** (`Constellation.tsx`, `constellationLayout.ts`): the current chat at the centre, one ring per level, one bead per chat, those working at once lit, and «+N» for chats not drawn, with the same words for screen readers. A size change animates briefly only when visible and motion is allowed; nothing animates at rest.
- **Size** (`size`: `parallel`, `depth`, `total`, `wakes`): Light, Recommended (default), Large, Max (`ORCHESTRA_SIZES` in contracts) as tiles; the selected tile follows the numbers, not the saved name. A cost note marks parallelism as cool, warm or hot (up to 4, up to 8, beyond). **Numbers by hand** (collapsed): parallel up to 32, levels up to 6, total chats up to 500, wakes up to 200.
- **While they work:** job **budget** in dollars (`budget`, 0 = none, presets $5–$50); **stalled chat** warning after 0–60 minutes without a step (`stallMinutes`, default 10, 0 = never); who **answers** questions (`answers`: the starting agent or the person) and **answers per turn** (`answersPerTurn`, 1–20); **forks** (`forkChats`: bring a copy, the default, or leave them with the original); **sidebar** (`shown`) and **after a restart** (`resume`).
- **Providers and accounts** (`OrchestraAccounts.tsx`): a tile per provider with its switch (`providers`; all on is the empty list, which also covers providers added later; the last one on cannot be turned off) and account chips (`accountsAllowed`, defaulting by `orchestraAllowsAccount`: subscriptions on, API keys off until enabled, with a pay-per-use note). **Which account** (`accounts`): rotation among enabled accounts (the default) or the starting chat's account, when the agent does not name one.

When Orchestra is off the scene dims and only the main switch and the fork choice stay active. Every change is a patch of just the edited fields, applied by the core to the file's current content, so two windows editing different fields both keep their changes. Tests: `orchestraSettings.save.test.ts`, `constellationLayout.test.ts`, `OrchestraSize.test.ts`, `OrchestraBudget.test.ts`, `OrchestraAccounts.test.ts`.

### Connect: Turn plan

The Connect page lists the services an agent can use and what comes with Cadrega. Its only switch is **Turn plan**, on by default: switched off, new chat sessions get neither the `cadrega_turn` server nor its instruction, while sessions already running keep what they started with. See [turn plan](turn-plan.md).

## A chat's model

A chat keeps its model, effort and account across restarts, reloads, chat switches and catalog reloads. Only `conversation.configure` changes it: the user picking another model in that chat's composer, or Orchestra (`orchestra_send` naming a model). Default models applies only to new chats. The rule lives in three places in `packages/core/src/engine.ts` ("The chat's model"):

- **One place saves the model.** Every entry that sets a chat's model goes through `update`: `conversation.configure`, Orchestra's start and send, a new Bot, a new voice chat, a new chat's first message, import. A moving value (`default`, no model, an unversioned alias such as `opus`: `movingModel` in contracts) is saved as the real ID the catalog resolves it to (`resolvedModel`). Without a catalog it stays as is until the next turn's catalog, or the first model the provider reports for that chat (`effectiveModel`), fixes it. A real ID is never overwritten by what the provider reports. A fork takes the source's model when it is a real ID; a provider's fallback for one turn is not inherited.
- **One place gives the turn its model.** `turnSelection` reads the chat's model, effort and account as they are when the turn starts, whatever opens it (a message, a queued one, a page prompt, an answer, a resume, a wake-up, a Bot).
- **One place defines a new chat.** `isNewChat`: no saved model, nothing in its journal, not imported. Only such a chat takes the selection sent with the first message or with voice; for an existing chat the composer sends none and the core ignores any that arrives.

**Changes while work is running.** A chat's account or provider changes only at rest: with a turn running or being admitted, or live background work, the choice is refused ("Questa chat sta lavorando su ‹account›…": stop it or wait). All choices go through `storeSelection`, where check and write are one synchronous step. A turn marks its chat as being admitted synchronously, before its first await, and uses one selection from there (`openTurn`). Stop during admission cancels it and leaves the message where it was. Another model or effort on the same account is accepted at any time and applies from the next turn; a session held open for background work tries to switch live (`setModel`) and reports what it ended up on, or "unknown" when unconfirmed, in which case the next turn asks again. Background work is never closed because of a model change.

**The user's choice is a command.** The composer sends `conversation.configure` when a model is picked and shows the choice while it travels. Choices form one chain: each `configure` waits for the previous reply, and a message waits for the last one; if it fails, nothing is sent and the error is shown. One `run.start` per draft (`apps/renderer/src/Composer.tsx`, `apps/renderer/src/chatModel.ts`).

**Availability is the provider's word.** Cadrega never checks locally whether a model exists. The turn starts, and a provider refusal becomes the chat's message ("Il modello «…» non è disponibile per questo account …", "model not available for this account"); the chat records `modelRefused` and the model button shows "‹id› · non disponibile" until the choice changes or the provider accepts a turn on it. No fallback is written into the chat.

**Fallbacks are reported, not adopted.** At the end of a turn every model that answered (Claude: `system/init` and each root reply; Codex: the turn's model) is compared with the chat's selection. If any reply came from another model, the chat keeps its own and the turn ends with a notice ("Questo turno ha girato su X invece di Y", "this turn ran on X instead of Y"). Cadrega passes no `fallbackModel` to Claude Code. A turn that runs on a different model, account or effort than the previous one opens with "Modello: A → B"; not on a chat's first turn.

Tests: `packages/core/src/modello-*.test.ts` and `apps/renderer/src/chatModel.test.ts`.
