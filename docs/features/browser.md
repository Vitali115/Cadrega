# Browser

Cadrega has a built-in browser: one Chromium page per tab, a `WebContentsView` living in the desktop process, so showing, covering or parking it never recreates the DOM, forms or signed-in sessions. Each page is a tab in the main toolbar, beside Canvas; the browser bar holds navigation, the address field and the ⋮ menu. The browser works without a conversation: opening it gives the tab a local owner without creating a chat. From a selected conversation, **⋮ → Usa in questa conversazione** (use in this conversation) hands the existing page to it, keeping sign-ins and forms intact. Agents drive pages through one MCP tool; the person follows them in the panel or in a Picture-in-Picture deck over the chat.

## Agent access

The core asks the desktop process for an MCP capability for each run. Claude receives it through the SDK, Codex through its app-server configuration. The random token stays in the provider process's environment, never in CLI arguments. Transport is authenticated loopback HTTP, with no CDP server, WebSocket or SSE exposed. One conversation's run holds the browser at a time: a new bind waits for the previous one and closes it.

There is one tool, `browser` (`packages/browser/src/mcp.ts`), with actions for tabs, open, navigate (with `waitUntil`), back/forward/reload, snapshot, screenshot, click, hover, type, keys, scroll, select, upload, dialogs, `wait`, `evaluate`, logs, viewport, close and `batch`. Every command is serialized per tab and receives a cancellation signal. No input is retried automatically: a cancelled command may already have reached the page.

**Tab names.** The agent knows its tabs as `t1`, `t2`… in the order they open in the conversation, popups included; a name never moves to another tab (a closed tab's name gives `TabClosed`). Without `tabId` the tab it opened or named last is used; a popup does not change that. Observations are `o1`, `o2`… per page. The host and UI keep using UUIDs, which the agent may still pass.

**Observing.** A snapshot is one line per element: ref, role, name, value and state (`checked`, `disabled`, `level`…). Password values arrive masked from Chromium and become `(hidden)`. `interactive` keeps only actionable elements, `query` filters by text, `ref` scopes to a subtree; pagination counts lines (`nextOffset`). Iframes appear indented under their element with their own refs: same-site ones from their accessibility tree, cross-site ones through the CDP sessions Chromium opens for their process. A ref names the same element until the page navigates; numbering does not restart, so a ref from the previous document gives `StaleRef`. Coordinates need the id of the latest observation. Instead of a ref, a **locator** names an element by what a person sees: role and name, text and label from the accessibility tree; placeholder, `data-testid` and CSS from the DOM, in an isolated world that crosses open shadow roots. Matching is case-insensitive substring unless `exact`, the exact name preferred; `nth` picks among matches; multiple matches give an error listing candidates and their refs.

**Acting.** click, hover, type and select wait (`timeoutMs`, default 5 s) until the element is present, visible, enabled (editable for typing), stable, and the one that receives the pointer at its centre: a cookie banner or modal backdrop makes the click fail naming what covers it. The check runs in the element document's isolated world, so the page cannot fake it; inside iframes every enclosing `<iframe>` must receive the point too, and iframe coordinates account for position and CSS transforms. With a locator, a node replaced during the wait is looked up again; with a ref it is not. Results name the element reached (`target`).

`wait` waits for text, a locator in a state, a URL or a load state (`networkidle`: no request for 500 ms, streams excluded). `evaluate` runs a script in the page and returns its JSON (64 KB max). `batch` runs up to 25 actions on one tab and stops at the first failure, reporting which and what the earlier ones did. `upload` gives a file input (even hidden, or through its label) files from the conversation's workspace: relative or absolute paths inside it, symlinks followed only if they stay inside, regular files, no size cap.

**Errors** are JSON `{error:{code, message, phase, retryable, effectMayHaveCommitted}}`; `effectMayHaveCommitted` is true only if an input, script or navigation had already started. `logs` shows the page console and the requests made while an agent is attached (method, URL, status, type, duration; no headers, cookies or bodies, long query values shortened). Action and navigation results report the page errors they caused (`pageErrors`).

**Dialogs.** Electron has no `prompt()`. While an agent drives a page, `prompt()` returns what the agent armed with `dialog` (or Cancel), and every result lists the page's questions; the armed answer applies to the page and its iframes, and only for the turn that armed it. `alert`, `confirm` and `beforeunload` remain real dialogs to accept or dismiss with `dialog`.

**Hidden and minimized.** Tabs not in the panel are parked hidden; their compositor surface is created only when a capture asks for it, so the first capture fails (`UnknownVizError`) and the next one, a frame later, succeeds. With the Cadrega window minimized, pages driven by an agent move to an invisible service window (no clicks, no focus, on all Spaces) and return on restore. With the app hidden (⌘H) no capture is possible: screenshots fail at once with the reason, and click and scroll are sent as page events (declared in the result).

**Tab limit.** There is no fixed number: a new page opens while open pages, measured on their processes (`app.getAppMetrics`), plus a typical new one (150 MB) stay under 60% of installed memory; beyond that, `LimitReached` says how much they use. 400 tabs is a safety cap. A tab that fails to start is closed and the agent receives `NavigationFailed` with the reason.

Turn end, Stop, takeover, core exit and desktop exit revoke capabilities, close servers and detach debuggers. The core waits for the drain before publishing the turn's terminal state. Tabs and cookies are independent of the control session: closing a tab destroys the page; ending a turn ends the agent's access. Codex's native MCP approval is forwarded through Cadrega's approval system, restricted to the browser tool and to field-less approvals.

## The agent's cursor

Over the page it drives, the agent has a visible cursor (black arrow, white border, blue halo) that flies to each target before the input. The tip is the click point in view pixels, including page zoom and fixed-viewport scaling. The motion is one pure module, `packages/browser/src/cursor-motion.ts`. It is drawn where the page is seen:

- **Electron panel**: in a transparent child window over the view (`apps/desktop/browser-cursor.ts`), so it takes no clicks and is invisible to the site and to screenshots.
- **Native shell panel**: the same page runs in an unseen window (`apps/desktop/shell-cursor.ts`) whose layers the shell hosts above the page (`surface.overlay`, `apps/shell/src/surfaces.rs`), moving, clipping and fading with it and taking no input.
- **Deck cards**: drawn live by the deck over the image (`apps/renderer/src/pip/PipCursor.tsx`) from the points the host sends (`pip.cursor`); captures never contain it.

A click waits at most 600 ms for the cursor, only with the app in front and the page in its panel. There is one cursor per turn, on the page of the agent's latest command (`packages/browser/src/presence.ts`); it stays at its last point between actions and disappears at turn end, on Stop, on tab close, when the panel shows something else or a menu covers the page, when the agent moves to another page, or when it starts another tool (`browser.activity`). The tab strip's agent mark follows the same rule (`BrowserTab.agent`).

## Person and agent on the same page

A touch by the person on a page an agent drives is a pause, not a takeover (`packages/browser/src/hold.ts`, a pure state machine):

- **The running command always stops.** Any click, wheel or key from the person interrupts the agent's command on that tab at once; after a brief touch the error is `InterruptedByHuman` with `retryable: true`.
- **Brief touch: the page is held.** Clicks, wheel and non-typing keys (arrows, Tab, Esc, Space or Return outside a field, ⌘/Ctrl/Alt shortcuts) hold the page while the person acts and give it back 4 s after their last input (`HOLD_QUIET_MS`). Meanwhile the agent's commands on that tab wait up to 15 s (`HOLD_WAIT_MS`), then fail with `HeldByHuman`, `retryable: true` (an `open` opens a new tab instead). The agent's first result after a touch carries `personTouched`: it should take a new snapshot before reusing refs or coordinates.
- **Real use: the page becomes the person's** when they type text into a field, paste, cut, undo or redo (`personInput`), submit a form (a document POST, seen through `webRequest.onSendHeaders`), keep using it for 8 s without a 4 s pause (`HOLD_SUSTAIN_MS`), or choose **Tienila** (keep it). Commands then fail with `InterruptedByHuman`, `retryable: false`, until the person chooses **⋮ → Restituisci all'agente** (give back to the agent) or a new turn starts.
- **A field with text keeps it held**: when the 4 s run out, the page is not returned while a focused editable field contains text, unless the person has been inactive for 30 s (`HOLD_FIELD_MS`). Focus is read in an isolated world the page cannot alter.

The agent's own input is expected by type and position for 1.5 s and recognized once, so it never counts as the person's. Keys the agent sends via CDP reach only the page, never app menus or the system, and agent actions never call `focus()` on the view.

While the person holds the page, a calm line replaces the address field: "Stai usando la pagina · l'agente riprende tra 4 s" (you are using the page, the agent resumes in 4 s), or "… · l'agente aspetta che tu lasci il campo" (waiting for you to leave the field), with **Tienila**. It is drawn by `apps/shell/src/panel/browser.rs` natively and `BrowserHeld.tsx` on the web, and shown only on pages the agent worked on in the turn. The state travels as `BrowserTab.held` / `takenOver`, `surface.page`, and `PipCard`.

## Picture-in-Picture deck

A page an agent opens does not open the panel: it enters the tab strip and the person follows it in a deck of live images over the chat (`apps/renderer/src/pip/`, window in `apps/desktop/pip.ts`), so the view does not split and a stray click does not take the page from the agent.

- **What it shows.** After each agent command and each finished load the host captures the tab (`BrowserPage.thumbnail`, JPEG, 800 px long side), one capture at a time. One card per page touched in the turn, popups included; cards leave at turn end. Pages driven by chats started with [Orchestra](orchestra.md) appear too, at any depth, with the provider logo and the chat title (`deck_chats` in `apps/shell/src/deck.rs`, `startedUnder` in `pip/deck.ts`).
- **Cost.** The deck tells the host which cards it shows (`pip.showing`) and captures follow each card's place (`apps/desktop/pip-budget.ts`): the front card at most four per second, other visible ones one per second, cards beyond the five shown none.
- **Layout.** Up to five cards, the front one first, then the four most recently active, then a discreet "+N". Long side 100 to 400 pt, resized from the corners; the size persists in `pip.json`. The deck snaps to the four corners of the chat area, 24 pt from the edges, flung with springs; it avoids floating obstacles such as the Activity panel (`data-pip-obstacle`). A drag always ends, wherever the release lands.
- **Interaction.** Clicking the front card opens its page in the panel; clicking a card behind brings it forward. A started chat's page opens in the panel of the chat in front. No input ever reaches the page from a card: it is an image. "× Nascondi per questa chat" hides the deck until the next turn.
- **Pill.** "Invia alla pillola" (send to the pill) moves the deck into the pill with pages from all active chats; "Riporta nella chat" (bring back), the control on the front card, or dragging the front card out of the pill returns it, bringing the app forward (`apps/desktop/pip-home.ts`).
- **Native shell window.** With the native shell the deck is a helper panel in another process; it steps aside (transparent, click-through) as soon as the shell window moves or resizes and returns 180 ms after it stops (`ShellFollower` in `apps/desktop/pip-follow.ts`). `CADREGA_DECK_LOG=1` logs this.
- **Person's pages.** Any page can be pinned to the deck with **⋮ → Mostra nel Picture-in-Picture** (show in PiP); it carries a "Tua" (yours) badge and stays over every chat until removed.
- **Video in PiP.** A page playing video offers **⋮ → Video in PiP**, which sends the largest playing video into Chromium's own Picture-in-Picture window (`packages/browser/src/video-pip.ts`). The host grants user activation to a single call in a fresh isolated world of the video's frame, resolving the exact video node it read (`backendNodeId`), so page code never runs with that activation. Only the person's commands reach it.

## Address field and history

- **Most viewed.** An empty tab shows the sites the person returns to, ordered by visits (`BrowserMostViewed.tsx`, logic in `browserSites.ts`), eight at a time.
- **History** (`apps/desktop/browser-history.ts`) keeps one row per page with `visits` and `typed` counts and at most 2,000 pages (`HISTORY_MAX`); the least valuable page leaves first. A visit counts when the page reaches a new address; pages driven by agents count nothing. Icons are stored once per site. The file (`browser/history/shared.json`) is rewritten atomically, and an unreadable file is never overwritten. History never leaves the machine. "Cancella cronologia di navigazione" (clear browsing history) removes only the history.
- **Suggestions** (`packages/browser/src/omnibox.ts`, shared by both builds): matching visited pages with highlights, earlier searches, and finally a search for the typed text. The best page completes inline. Score is *match × frequency*: match 4 for the start of the site name, 2 for the start of a word, 1 inside a word; frequency `(1 + visits + 2 · typed) · max(0.05, 0.5^(days since last visit / 14))`. Inline completion comes only from a page whose site starts with the text and that was typed at least once, visited at least twice, or is the site root. Matching ignores case, accents, scheme and `www.`; internationalized domains display in their script. On the web the page computes it (`BrowserAddress.tsx`); in the native shell the desktop process answers `browser.suggest` and the shell draws the list (`apps/shell/src/panel/omnibox.rs`). Keys: ↑/↓ select, Return opens, → or End accepts the completion, Esc restores, ⇧⌦ forgets a row.

## Error page

When a tab's main load fails (name not resolved, no connection, refused, timed out, invalid certificate, too many redirects, invalid or blocked address, or an aborted load leaving the tab empty), the tab shows Cadrega's own page (`packages/browser/src/net-error.ts`) in the current theme: a short title, the site, a line on what to do, and «Riprova» (retry) and «Cerca "…"» (search) when they make sense. There is no "proceed anyway" for certificates. A site's own 404 stays the site's.

The page has no address of its own: the desktop process writes it into Chromium's error document (`Page.setDocumentContent`) after `did-fail-load`, so the tab keeps the failed URL, Back returns to the previous page, and Reload retries. It is inert: HTML and CSS only, CSP `default-src 'none'`, no scripts or network resources. Its buttons are links to `cadrega-error:retry` and `cadrega-error:search?q=…`, honoured only while that page is shown. `CADREGA_BROWSER_ERROR_WORDS=row` moves the words into the browser bar instead of the page. The agent receives "Navigation failed: … The tab now shows Cadrega's own error page, not the site's", and a snapshot begins with the same note.

## Profile, cookies and network

All pages, the person's and the agents', in every chat, use one persistent profile, `persist:cadrega-browser` (`apps/desktop/browser-profile.ts`): a sign-in made once works everywhere and after a restart. A one-time migration (`apps/desktop/browser-migration.ts`) merged older per-chat partitions into it. "Cancella dati di navigazione" (clear browsing data) acts on the shared profile.

**Encryption at rest.** `scripts/electron-app.mjs` (`pnpm prepare:electron`, also run on `postinstall`) prepares the Electron.app Cadrega starts from: it enables the `EnableCookieEncryption` fuse, so Chromium encrypts cookies with the "Cadrega 3 Safe Storage" keychain key; sets the icon; and signs it with a Developer ID identity from the keychain if present, otherwise ad hoc. It clones the bundle first so the pnpm store is untouched, and is idempotent.

Session cookies, which Chromium drops on exit, are saved on each clean exit encrypted with `safeStorage` and restored once at the next start before the first page loads. A tab remembers its address and title in the workspace state and reloads the first time it is shown.

**Network guard.** No browser page can reach cloud metadata addresses or non-web schemes (`apps/desktop/browser-guard.ts`). The web, this machine and the local network stay reachable on purpose: development servers and devices are common agent targets, and Chromium's Private Network Access still asks public sites for permission.

## Full-panel pages and the floating chat

A native view paints over everything the app page draws, so:

- **Coordinates** are converted between app-page pixels and window points with the zoom factor (`windowBounds`).
- **Floating chat.** With the panel full-window, the chat floats over the page in a second transparent view of the same app (`apps/desktop/chat-overlay.ts`, `ChatOverlayApp.tsx`), sized to the chat and growing only while the pointer is over it; the main page keeps a placeholder (`ChatOverlaySlot.tsx`).
- **App menus.** When a menu or dialog must cover the page, the native view is hidden and a still image takes its place (`browser.freeze`).

With a fixed resolution larger than the panel the page is scaled down and the agent's pointer input is scaled by the same factor (`BrowserPage.inputScale`). Screenshots capture the viewport with `capturePage`, normalized to the declared CSS size, returned to the model as an MCP image and saved as local evidence; the `cadrega-evidence:` link opens only PNGs in the evidence folder. No video is recorded.

Popups adopt the WebContents Electron creates (opener, POST and initial navigation included) and become extra tabs. Passwords: a vault encrypted by the OS keeps one account per origin; saving and filling are manual UI commands, never MCP tools. Snapshots never show password values, but an authorized agent can still interact with a signed-in page.

## Verification

- `pnpm smoke:browser`: synthetic pages on an isolated Electron desktop; `pnpm test:browser-fixtures`: the fixture server.
- `node scripts/shell/cursor-check.mjs scene=today|agente|pannello|pin`: the cursor on the deck and in the panel, the tab mark, pinned pages and Video in PiP in the native shell, on throwaway data.
- `node scripts/shell/pill-check.mjs scene=deckwindow|deckdrag|deckpanel`: the deck window and drags.
- `node scripts/browser-omnibox/run.mjs` and `node scripts/shell/omnibox-check.mjs theme=dark|light words=page|row`: the error page, history and suggestions, offline.
- `node scripts/shell/orchestra-pip-bench.mjs`: capture cost with started chats' pages.
- Unit tests beside the modules in `packages/browser/src/` (`hold`, `presence`, `cursor-motion`, `omnibox`, `net-error`, `mcp`, `upload`).

Real-provider runs are listed in [verification](../verification.md).
