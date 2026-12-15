# Gestures and notices

Cadrega moves between chats with trackpad gestures and keyboard shortcuts (the "moveset"), lays a chat and its tabs out as windows in the Panoramica, and gathers everything that needs the user's attention into one island of notices at the top centre of the window (the "notch"). This page describes the behaviour of both and where each is implemented, in the native shell (`apps/shell/src`) and in the web window (`apps/renderer/src/moveset/`, `apps/renderer/src/notch/`, `apps/renderer/src/island/`).

## Gestures

Gestures always move the real chat and its real panel; the sidebar never moves. The only picture involved is the chat that has just left, for the instant it crosses into the next: the incoming chat is always live, and nothing black or empty is ever shown.

| Gesture | Effect |
| --- | --- |
| Two fingers sideways, ⌃⌘← ⌃⌘→, three fingers left or right (web window only) | The chat beside |
| ⌘ + two fingers up, ⌃⌘↑, ⌘ twice, three fingers up (web window only), a click on nothing | Open the Panoramica |
| ⌘ + two fingers down, ⌃⌘↓, ⌘ once (while open), three fingers down (web window only), Esc, a click on a window | Close the Panoramica |
| Two fingers up or down, inside the Panoramica | The chat beside, rising or falling |
| ⌃⌥⌘← ⌃⌥⌘→ | Move the tab in front one place |

- **Sideways** needs only two fingers. Over something that scrolls sideways itself (a code block, a table, the tab strip) or a canvas, ⌘ is required, except while a chat is still arriving. **Up and down** always need ⌘; plain two-finger scrolling is unchanged.
- **⌘ twice** is ⌘ pressed and released alone twice within 400 ms; a key, click or scroll while it is held cancels it, and so does holding ⌘ longer than 300 ms (`TAP_HOLD` in `pano.rs`: that is not a tap). With the Panoramica open, one such tap closes it; a tap spent closing it never pairs with the next one, so it does not reopen at once. Settings › Moveset can turn both off (`appearance.doubleCommand`); the other ways remain.
- **A click on nothing** opens the Panoramica: a single click, pressed and released within 4 points and 350 ms, no modifier, no selection, in a window already in front. "Nothing" means the native timeline's margins and the space below its last row (`empty_at` in `timeline/native.rs`; not between rows, where a press starts a selection), the sidebar below its rows, or a non-interactive background in a page (`surfaces/emptyClick.ts`). A press that closes a menu, popover or card, or that lands on the overlay, Settings or a message being edited, does not count (`Shell::empty_click`).
- **Three-finger swipes** are handled only in the web window (Electron's `swipe` event in `apps/desktop/main.ts`, then `Moveset.tsx`), and only when macOS hands them over: in Trackpad › More Gestures, set "Swipe between pages" to three fingers and keep "Swipe between full-screen apps" off three fingers. The native shell does not handle them (GPUI turns a swipe event only into a mouse's back and forward buttons); use two fingers or the keys there.

### Which chats

Settings › Moveset › **Two fingers sideways** (`appearance.movesetWalk`) chooses what a swipe walks:

- **`sidebar`** (default): every chat the sidebar lists, in its order. In Activity, chat by chat (Bots at work, Pinned, then the status groups, folded ones included); in Projects, project by project, each bringing in the chat last open there or its newest.
- **`active`**: only active chats (needing input, running, completed, Bots while they work).

Past either end there is only a rubber-band bounce. The new chat's page is a space of the Panoramica, not a swipe destination.

### The chat beside

`apps/shell/src/switch.rs` (native) and `moveset/Moveset.tsx` (web):

- **Axis and start.** The axis is decided after 10 px and is sideways only when clearly so (twice the vertical motion). The chat stays put for the first 15 px, then follows the fingers 1:1, with growing resistance and a rubber band when there is nothing beside it.
- **Commit.** 120 px in one direction brings the next chat in at once, fingers still down. Lifting short of that changes chat only with a flick of at least 400 px/s past 40 px; otherwise the chat returns home, so half a swipe turned back undoes itself.
- **Fingers and momentum.** macOS reports when fingers touch and lift (`apps/desktop/native/trackpad.mm`, a window event monitor in the web build; the shell's own monitor natively). A gesture ends when the fingers lift; momentum after that moves nothing. One gesture moves one chat; a new gesture, even during the previous arrival, is always a move of its own. Keys and chips pressed meanwhile are queued, not lost.
- **Motion.** The leaving chat travels 56 px on in the fingers' direction; the incoming one slides home from 96 px on a spring carrying the fingers' speed. The two cross-fade over about 100 ms. Natively the fade is `motion::Fade`: the incoming chat rises on a smooth curve while the leaving one stays nearly whole until it is covered (`1 − u⁵`), because two layers whose opacities sum to one let the background show through mid-way; together they always cover at least about 93 % of a pixel, and a crossing turned back half way starts each layer where it was. Both are compositor layers, so the crossing costs only the window server.
- **Preloading.** The client keeps the last page of up to eight chats (`Client.warm`), including those just left; active ones are refreshed nearest first, 600 ms after a switch and at most every 3 s each. A switch shows the cached page at once and the fresh one replaces it keeping the rows still present, so the timeline never goes blank.

### Panoramica

The chat and every tab of its panel come apart as live windows: the timeline, a file, a terminal, the subagents, a new tab's tools. A browser tab not in front shows its last still, since a native page is one view per tab.

- **Motion.** Opens on a critically damped spring at ω 18 (most of the way in about 300 ms) and closes at ω 24 (about 200 ms) (`OPEN_W`, `CLOSE_W` in `pano.rs`). In the native shell the fingers do not drive it: ⌘ + two fingers starts the motion once they have travelled 40 px up (open) or down (close) on a clearly vertical axis (`Shell::pano_wheel`), and the spring runs on its own from there. Inside the Panoramica, two fingers without ⌘ change chat after 60 px.
- **Windows.** Each window has its home size and is only scaled, never laid out again: the chat at its column's width, a tab at the panel's body. Rows are chosen to give the largest common scale. Windows carry no name and show a ring only under the pointer. When a tab opens or the last one closes, the chat's window glides to its new shape at the same height.
- **Bar.** The active chats sit as chips in the titlebar row, each showing its state glyph, title, project, agent mark and age; a Bot at work appears with its face and name. Chips start 12 pt from the workspace's left; «+» (a new chat) follows the last chip; the tabs' box (a new tab of the chat in front) stays at the bar's right. Overflowing chips scroll sideways under a 36 pt fade.
- **«+».** Brings a new chat in from the right as the last space; the Panoramica stays open with the new chat's page as its window. That chat remains a space, last in the bar and in the swipe order, until a conversation starts in it (`moveset/spaces.ts`, kept across launches). Its picture has a × under the pointer that removes the space.
- **✕ on a tab's window** (native): under the pointer every window but the chat's shows a round 22 pt ✕ near its top right corner. Pressed, the window shrinks to 90 % and fades (200 ms) while the others glide into the grid without it (320 ms); then the tab closes exactly as the strip closes it (`close_tabs_of`), freeing a browser tab's page in the helper.
- **Moving.** A chip or two fingers sideways change the chat: the current windows cross out as one picture while the next chat's live windows come in from the other side. Two fingers up or down do the same vertically, rows fanning out and closing up as they land.
- **Closing.** A click on a window brings that tab (or the chat) to the front, and that window flies home into the panel; ⌘ + two fingers down, ⌃⌘↓, a single ⌘ tap and Esc return everything as it was.
- **Side chats at work.** How alive writing chats stay while the Panoramica is open is the user's choice in Settings › Moveset › Panoramica (see [settings](settings.md)).

**Browser pages** are native views drawn by their own process: the moveset never creates a second live view of a page, never scales one and never loads a page to picture it. A page's window shows a picture taken in its own process (`browser.preview`), scaled to at most 960 px, refreshed when the window shows and at most every 10 s per page. The picture-in-picture steps aside while the Panoramica is open and returns as it was.

**Tab strip.** Tabs share the strip equally with titles up to 272 px; the tab in front keeps its whole title. Below 96 px the other tabs become icons, down to 40 px; beyond that the strip scrolls under «+». A dragged tab follows the pointer 1:1 and the others make room (`moveset/stripDrag.ts`).

### Engine (web window)

Motion nobody's fingers hold is computed ahead (`play` in `Moveset.tsx`): the same springs run in advance at 60 steps a second and become Web Animations of `transform` and `opacity`, which Chromium's compositor thread plays at the display rate, so main-thread work (a chat mounting, a list measuring) does not stall it. Whatever reads or changes a running motion first catches up to the animation's own clock (`catchUp`). Animations end on their `finished` promise, with a 500 ms safety margin for a window drawing no frames. In the native shell every window is a surface moved, scaled and faded by the window server, so opening the Panoramica costs no layout.

### Verification

`pnpm stress:switch` (`scripts/stress-switch/run.mjs`) exercises switching under load in a realistic workspace (many chats with long timelines, dozens of tabs, real pages, canvases, diffs and terminals); `--live` streams a turn in every chat and `--throttle 6` slows the main thread six times. Unit tests live in `apps/renderer/src/moveset/*.test.ts` and in the shell's Rust tests. See [verification](../verification.md).

## The notice island

The island (`apps/renderer/src/island/`, with its own README) is the one place for what needs the user's eye wherever they are: a call, an agent waiting for them, a provider or key that stopped working, an error, a reminder. It sits at the top centre of the window, just under the 50 px titlebar band, drawn in the material of the app's menus and popovers in the style and mode in use; what warns or blocks keeps its meaning through its mark and a thin edge in its colour. At rest it is not there: nothing drawn, nothing running, every click passes through.

**How a notice looks («Segno»).** Every notice is one capsule (`island/segno/`): on the left the mark of who speaks (the provider's logo in the text colour, Orchestra always as its circle, Cadrega's own marks), with a badge only for what failed (a red ×) and for what waits for an answer (a yellow ?); then the subject in bold and what happened, the state's word tinted where it matters; what can be done is coloured text, and what else waits is a plain «+N». A thin ring round the mark empties with the time left and stands still under the pointer; a request that stays has none and, once its presentation is over, rests as its mark alone (with how many when more than one). A click on the body opens the card under the line, where the buttons are full ones. Limits are one segment per account: five ticks, the last one amber from the threshold of Settings › Notifiche and red at the limit. The capsule takes the theme's own outline (no edge in a state's colour); its outline moves on springs that never pass their target, words and layers only fade, and with reduced motion sizes jump.

The word "notch" names the mount (`apps/renderer/src/notch/`, `apps/shell/src/notch/`, the notch page); "island" names the framework. In the native shell, web islands of the timeline (`island:*`) are a different thing, and the notch is not one of them.

### One home per event

An event that already has a good place where the user looks for it keeps that place, and the island does not repeat it. The island therefore stays quiet about **the chat in front** (its approval card, error notice and Orchestra rows say it) and speaks for chats that are not in front. A button that confirms beside itself (a copy button's «✓ Copiato») keeps doing so. The one exception is a «Ricordamelo» ("remind me") reminder, which speaks even when its chat is in front, since nothing else in the chat says it.

### Mounting

| Build | Mount | Feed |
| --- | --- | --- |
| Web window | `App.tsx` mounts `NotchIsland` in `#shell` over everything (`.notch-layer`), with a no-drag hole only where the island shows so the titlebar keeps dragging beside it. | The window's client. Its own voice session gives a call its mute, speaker and levels (`notch/ownCall.ts`). |
| Native shell | `apps/shell/src/notch/` draws the island itself: its engine is the web build's, ported (`derive.rs`, `bind.rs`, `engine.rs`), and a capsule in the menus' material says it (`view.rs`) in a child window exactly as large as the capsule (`window.rs`). No page is opened and no helper is needed. The page (`/?surface=notch`, `NotchSurface.tsx`, 460 × 300, above every page and layer) is opened in two cases only: a realtime voice call, whose microphone and connection can only live in a page, and `CADREGA_WEB_NOTCH=1` in a repository run. | What the window already knows from the Core. For a call, the page's own client and the same `NotchIsland`; the shell tells it the chat in front and the window's visibility. |

In the native shell the notch never takes the keyboard (`keyboard.rs`: a press on it does not move focus). Drawn natively, its window is the capsule's size, so everything beside it stays clickable and the titlebar keeps dragging the window; when its page draws it, the page takes the pointer only within the outline it reports (`set_takes`), wide enough for the whole spring while moving and exact when it lands. At rest it costs nothing: no window exists, no timer is armed and nothing is drawn; out of sight its time stands still. It is not counted among the helper's eight timeline islands.

**Making way.** While a menu, a drop-down list or a modal confirmation is open beneath it, the island stays a pill, dims and lets every click through (web: `notch/quiet.ts`, `NOTCH_YIELDS`; native: the pages' own `occluded` reports and the overlay layer). Native menus and tooltips are separate windows above it.

### Buttons act on what was drawn

Every button («Consenti» allow, «Rifiuta» deny, «Concedi» grant, «Apri» open, the call's controls, ×) is armed for exactly what it shows: the activity, its occurrence (`seq`) and the action's face (`actionFace`: words, state and the key it stands for, such as an amount or an approval ID). It accepts a press only after being on screen with that content for 500 ms (`useArming`, counting only time in sight); new content re-arms it. A press goes with the drawn action to `ctx.press` (`Island.tsx`), which acts only if the queue still holds that occurrence with that face. Action keys encode their target: `account:<id>:<need>`, `later:<chat>:<until>`, `open:<chat>:<occurrence>`, `fork-done:<id>`, `fork-failed:<id>`, `turn:<id>`, `call:<chat>`.

The queue remembers how an activity ended (closed by the user, or expired after being seen) and keeps it away only while the underlying state still stands; IDs and groups are stable keys, never built from displayed words.

### Behaviour

- **Priorities:** call › blocking (credits out, limit reached, billing refused, sign-in expired, invalid key, a chat asking, the core gone) › attention (budget, a failure, a limit near, another model, a reminder) › live › info (finished, fork ready, updates) › quiet (confirmations). Ties go to the newest.
- **Arrivals** either open the card (what blocks work) or bring the pill forward ("peek"), at most three in a burst. A call's card is never covered. Under the pointer nothing moves; time stands still under the pointer and while the window is out of sight. Failures stay until seen. Notices can be dismissed (× or Delete, «Chiudi tutte» to close all); calls and work in progress cannot until they are over.
- **Reduced motion:** sizes jump and content only fades.

### What feeds it

One pure deriver (`notch/derive.ts`) reads what the window already has (conversations, approvals, the usage snapshot, the core link `Client.linked`, network state, provider versions) and answers what **stands** (pushed while true, removed when over) and what **just happened** (pushed once). One binder (`notch/bind.ts`) puts it into the window's `IslandQueue` with its buttons.

| State | Source | Island |
| --- | --- | --- |
| Call | `Conversation.voice`; the owning window's voice session for controls | Only when the call's chat is not in front |
| Permission or question in a chat not in front | `client.approvals` | Inline «Consenti» by the pill's rule (`pill/consent.ts`) |
| A started chat finished or failed | `Conversation.state` of chats with `orchestra` | Only when the tree is not in front |
| Orchestra budget or tree used up | `orchestraOver` / `orchestraFull` on the tree's first chat | «Concedi» with the amount the rows offer |
| Fork ready / failed | `Conversation.forkOutcome` (below) | Once per run, unless the fork (or the asking chat) is in front; «Apri» |
| Limit near or reached, credits low or out | `client.usage`, `headroomOf` | Near: once per refill; reached: once per account |
| A chat not in front failed | `Conversation.state`, words from `failureWord` | Attention notice |
| Provider unreachable / back | A chat failing with `failure.class === "transport"` while online | Notice |
| Network down / back | `navigator.onLine` | Notice |
| Core gone / back | `Client.linked`, after 2.5 s of grace | Blocking notice |
| Provider command update | `provider.versions` | Info notice with a button to Settings › Providers |
| Sign-in expired, invalid key, billing refused | `accountNeeds` (below) | One standing notice per account and need, «Apri» to that account in Settings › Providers |
| Another model than asked | `Conversation.modelSwap` | Once per turn, only when that chat is not in front |
| A saved chat's reminder | The sidebar document (`laterCome`) | `kinds/later.tsx`: «Apri», «Fra 1 ora» (in one hour), «Fatto» (done) |

A reminder is persistent with no ×: it opens its card on arrival, then rests as its pill until taken or put off, in every window. The deriver's single timer wakes at the next reminder due (`wakeAt`) and checks again when the page returns (shown, focused, online), because timers stop while the Mac sleeps. See [transcript and sidebar](transcript-and-sidebar.md) for the «Per dopo» list.

### Account needs

A need is raised only on structured evidence from the provider; the core never reads exception text. One rule (`accountNeed` in `packages/providers/src/failure.ts`) works on `{ code, status, credential }` only:

1. **Billing:** a 402 or a billing code (`billing_error`, `payment_required`, `insufficient_quota`, `subscription_required`).
2. **Key:** a code naming the key invalid (`invalid_api_key`, `invalid_x_api_key`, …); on a sign-in account, a sign-in.
3. **Sign in:** a code asking for one (`token_expired`, `not_logged_in`, `verification_required`, …).
4. **Credentials refused** (401, `unauthorized`, `authentication_failed`, `UNAUTHENTICATED`, ACP −32000): a key for a key account, a sign-in for a login account; nothing when the adapter does not know which.
5. **None:** 403, `PERMISSION_DENIED`, `account_on_hold`, anything else.

Each adapter classifies its own refusals (`claudeFailure`, `codexFailure`, `antigravityFailure`, `grokFailure`, `metaFailure`) and determines the credential type from what the provider reports. The need's lifecycle lives in `Engine.needEvent`: raised by a refusal on an existing, enabled account; cleared only by that account's events (a turn that completes, a sign-in completing as reported once by its service through `loginEnded`, a new key, the account turned off). Only needs for existing, enabled accounts are published (`publishedNeeds`), on the `accounts` push with `only: "needs"`. The provider's text stays in the chat's failure record and never reaches the island.

**Limits.** On one account the last turn to end wins. A closed notice is closed for that window only. Needs live in memory and vanish when the core restarts. Grok and Meta sign in outside Cadrega, so their need clears with the next turn that completes. Meta reports no refused payment (its terminal error has no status).

### A fork's outcome

A fork has one outcome, recorded once when its whole command has ended. Forks have one door (`Forks.create`, `packages/core/src/forks.ts`), whose operation covers Orchestra's choice for the source's chats, the fork itself (history, workspace, sessions) and the command's finalisation. Where that operation settles, or where the door refuses a request, the core writes one `forkOutcome` record on the chat the request named: the run's ID, `ok`, time, turn and mode, the fork and its title when listed, and where «Apri» goes. The island derives «Fork riuscito» / «Fork non riuscito» (fork succeeded / failed) from this record only.

- The door, before anything waits: closed → refused; the same request joins the operation at work; another request reusing the ID is refused; at most two operations at once; admission.
- At close, an admission that has not begun to copy is cancelled (a failure record); one that copies or finalises is awaited.
- The fork's tab appears as soon as the first slice of history is copied; only the announcement waits for the outcome. A record belongs to its chat only.
- Limit: the record holds a chat's last run, so two runs ending within one read are told as the last.

### Provider versions

`packages/core/src/provider-versions.ts` checks whether each provider command has a newer version. The installed version is read from disk without running anything; the latest is asked of each provider's public channel with a plain GET that carries nothing of the user's (`credentials: "omit"`). A version is accepted only as a short version string (`validVersion`), and answers are read with a 64 KiB bound. Checks run once a day (a first look a minute after start if the last is a day old) and when Settings › Providers opens (at most every ten minutes); never in a demo or with `CADREGA_PROVIDER_VERSIONS=0`. Results are cached in `provider-versions.json` in the data directory and pushed to every window.

| Provider | Installed, read from | Latest, asked of |
| --- | --- | --- |
| Codex | The binary's release folder (`codex-package.json`) or its npm `package.json` | `registry.npmjs.org/@openai/codex/latest` |
| Claude Code | `claudeCodeVersion` of the bundled `@anthropic-ai/claude-agent-sdk` | `downloads.claude.ai/claude-code-releases/latest` |
| Grok | The binary's name `grok-<v>` or its npm `package.json` | `x.ai/cli/stable` |
| Meta (Muse) | `.muse-version` beside the launcher | `api.meta.ai/muse-code/channels/muse-stable` |
| Antigravity | Its service status (Cadrega's own install) | The Antigravity CLI's release channel (`manifests/<platform>.json`) |
| OpenCode | The package manager's folder (Homebrew's `Cellar/opencode/<version>`, npm's `package.json`), else the binary's own `--version` | `registry.npmjs.org/opencode-ai/latest` |

No update can be started from the app: the update notice's button opens Settings › Providers, which shows "Update available" as a status.

### Scenes

`notch/scenes.ts` plays a named scene (`notice`, `ask`, `call`, `two`, `later`, `later-two`) into the window's real queue, for screenshots and checks only: `CADREGA_NOTCH_SCENE=<name>` for the native shell, `?notch-scene=<name>` for the web window.
