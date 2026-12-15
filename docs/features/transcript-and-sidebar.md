# Transcript views and the chat sidebar

A chat's turns can be drawn in three transcript views, from the most folded to the most open, and every chat is listed in the sidebar, which offers three views of its own: Projects (families of forks as decks of cards), Activity (chats by state) and «Per dopo» (chats saved for later, with reminders). This page describes both, the automatic chat titles, and the shared logic between the web pages and the native shell (`apps/renderer/src/sidebarView.ts` ↔ `crates/sidebar`).

## Transcript views

| View | Value | What it shows |
| --- | --- | --- |
| «Compatta» (compact) | `compact` | The work log: a turn's work folds under "Worked for…" when it ends, groups take one line, the final answer stays outside. Default. |
| «Ragionamento» (reasoning) | `reasoning` | The turn as it happened, unfolded: intermediate messages in place, thinking in grey where it occurred, tools grouped on one line. A group seen while it was working stays open; groups read later start closed. |
| «Dettagliata» (detailed) | `detailed` | Like reasoning, without groups: every activity has its own open card (command with `$` and output, diff with line numbers, Read with path and content, Write as added lines, `key: value` inputs, images). Cards can be closed one by one. |

In the two open views the final answer follows the work in the same list: nothing folds or moves when the turn ends. A voice call keeps its own fold in every view. The native timeline (`apps/shell/src/timeline/`) draws the same three views.

### Choosing a view

- Settings › Appearance › Chats: the default view (`appearance.transcriptView`).
- The chat's «⋯» menu: a view for that chat only (`appearance.transcriptViews`, at most 300 chats, oldest choices dropped first). If the chat does not use the default, the menu offers to make its view the default.
- ⌃O cycles the chat to the next view.
- When the same non-default view is chosen in a second chat, a card at the bottom right offers to make it the default. Dismissing it stops the offer for that view (`localStorage` key `cadrega.transcriptView.declined`).

### The live row

At the end of a running turn, in the open views: the progress glyph, elapsed time, tokens written so far and the current activity ("12s · 1.3k tokens · Running pnpm test"). Above it, the turn's to-do list (Claude's TodoWrite, Codex's plan) while the turn runs.

While a turn waits for its agents or background work, in every view, the row keeps its glyph, time and tokens; the last words become a chip with the animated icons of what is alive in the chat (agents first, then terminals and the rest) and "N tasks running". Three icons are visible (five when there are at least eight); the rest fade at the edge, scroll sideways, and a count says how many. Each icon opens that task in the panel. In the detailed view the row also shows how long tasks have run (from the oldest), the tokens they used (Claude reports them for subagents via `task_progress`; other providers and commands may not) and their names while room allows.

Tokens are an estimate until the provider reports them: messages, thinking and tool inputs of the turn at four characters per token (`runOutputTokens`).

**The glyph** (`RunProgressGlyph.tsx`, `runProgressGlyphModel.ts`) draws block characters from ❘ to ▟ one frame at a time. Each turn has its own programme of six scale variants lasting two to four minutes each; one turn in twenty uses the classic 120 ms cycle. With reduced motion it stays on ▚. Each glyph centres its ink on the cap height of the adjacent text: bars by their own ink, blocks by the ink of █ (the grid they are drawn on), with the baseline read from the page and ink measured on a canvas.

### Effects

- **Rolling numbers:** time and tokens in the live row, group counts and diff `+n −n` go through `NumericText`; screen readers read the value from `aria-label`. The component is `inline-block` (`work-log.css`) so it sits on its digits' baseline.
- **Shimmer:** the live row's status and running verbs ("Running", "Thinking", pending questions) use `work-shimmer`.
- **Streaming text:** thinking, messages and command output pass through `useSmoothText`; the core sends text in chunks of about 60 ms and the view releases it every frame at the display rate.
- **Entrance:** rows, groups and thinking that arrived less than 1.2 s ago (`useFresh`) rise in over 180 ms (`flow-footer-enter`); switching view or revisiting a turn animates nothing.

With reduced motion, numbers do not roll, text appears whole and there is no entrance. Off-screen cards cost no paint (`content-visibility: auto`), but in the detailed view a very long turn mounts all its cards.

The native timeline draws the same effects on two separate beats. A shimmer, a spinner and a live mark only move as they are painted, so their row is drawn again at their beat and never laid out again for it (`paint_beat`). A rolling number, the run's glyph and a ticking time change as they are laid out, so only their row is laid out again, at the moment its digits change. Neither runs at the display's rate. See [native shell](../native-shell.md#no-frame-at-rest).

The DOM-free logic is in `packages/client/src/transcript-view.ts`; the live row and cards in `apps/renderer/src/TranscriptFlow.tsx`; styles in `transcript-view.css`.

## Sidebar

### Organising chats

The bar above the list holds «Organizza chat» ("organise chats") and a quick switch **Projects · Activity · Per dopo**. The first two select grouping by project and by state, keeping filters and sort order; the third shows saved chats. The full menu also offers grouping by date, provider or none; with those, none of the three buttons is selected.

- **Group by:** project, state, date, provider, none. State distinguishes «Richiede input» (needs input), «In corso» (running), «Completate» (completed) and «Inattivo» (idle). Open questions and approvals take precedence over the conversation's state, the same for every provider.
- **Sort by:** last update, creation date or name, ascending or descending; names compare naturally (Chat 2 before Chat 10). Manual order and pinned projects remain in the project view.
- **Filter:** all, needs input, running, completed, idle, or with a pull request. The filter applies to pinned chats too; a chip above the list removes it. Archived chats and hidden projects are excluded; archived chats are restored from Settings › Archived chats.
- **Show:** metadata (chat counts beside projects, project names after pinned chat titles) and empty groups.

Two fingers sideways over the list switch to the neighbouring view in switch order (Projects › Activity › Per dopo), one per gesture, without wrapping (`sidebarStep`). The first movement locks the axis. A horizontal swipe switches at 12 px and consumes vertical drift and momentum, even at the ends. A vertical scroll stays vertical if the fingers drift sideways. The lists slide over 220 ms and can reverse from their current position. With reduced motion the views swap at once.

**Completed** collects chats whose last turn ended after they were last read. The core writes `turnEndedAt` at the end of every turn (completed, failed or interrupted), except when the turn closes because the app is quitting. The transcript sends `conversation.read` when the chat is open and the window is visible and focused (natively, `Shell::see_front`). The open chat stays in Completed after reading; once left, it moves to Idle only after the user has rested on another chat for 350 ms, so chats read during fast scrolling move down together (`SidebarHeld` in `sidebarView.ts`, `held.rs` in `crates/sidebar`). `conversation.read` with `unread` brings a chat back to Completed.

The creation date is independent of activity; for older chats it is read from the first journal event via the `(conversation_id, seq)` index. A fork gets its own creation date.

### Persistence

Preferences live in `sidebar.json`, written only by the core. Every change is a `sidebarOpSchema` operation (`packages/contracts/src/sidebar-state.ts`), applied immediately in the page and sent with `sidebar.apply`; every page receives `{ type: "sidebar", sidebar, revision, clientId }`. Pin and archive travel as the value they set, so two pages pinning two chats at once keep both. The same document holds the sidebar width (`width`, 240–460 px) and whether it is hidden (`hidden`, ⌘B). Each group keeps its own open state; resetting the view keeps pins, archives and Bot layout.

### Row layout

Both views share one column grid (CSS variables in `sidebar.css`): the state mark's axis at 17 px, titles from 37 px, the last end mark's right edge 11 px in.

**Row end**, from left: saved-for-later bookmark · pull request (number and glyph) · Computer · Orchestra · tail (a fork's age, or «+N» / the fork count on an original) (`projectsEnd`). Under the pointer only the pull request yields its place to the chat's «⋯» button. When the title would be truncated narrower than 96 px, marks give way in order: bookmark, pull request number, Orchestra number, whole pull request (`PROJECTS_GIVE_WAY`, measured by the row itself in `fitGiveWay`); the tail and the state mark never yield. The Computer mark appears only in the native shell, which merges chats from other Computers.

**Orchestra mark:** a 12 px square and a number: what waits for the user (questions, permissions, an account to reconnect, a finished budget, a full tree), otherwise the started chats not yet finished, otherwise how many there were. Amber when something waits for the user, beating while a chat works (`sidebarOrchestras`, like `Orchestras::indicator` in `crates/sidebar`). A chat whose started chats ask something sits in «Richiede input» (`orchestraAsks` of the tree's first chat), while its own state mark stays its own.

**Chat menu** (`chatRowMenuItems` in `ChatMenu.tsx`), from «⋯» or a right-click: Apri in › (apps that open the chat's folder) | Pin / Unpin, Mark as read / unread, Rename, «Rigenera titolo» (regenerate title), Create fork › | Archive, or «Archivia la famiglia» (archive the family) on a closed deck's original. Shared items come from the same functions as the header menu (`chatActions`, `openerItems`, `forkSubmenu`). The «⋯» button is in the Tab order after the title.

### Projects: the deck

With the filter on all chats, a chat and its forks (forks of forks included) form a deck of cards. The original is the top card. A closed deck keeps all forks inside, including the selected fork and any interrupted or active ones. The original shows «+N» and up to three edges below it (`sidebarDeck`). It stays highlighted when a fork is selected and shows the most urgent state in the family, in descending order of priority from a question to running work, failure, an unread result and interruption.

The count, its arrow on hover and the edges toggle the family. Clicking the row opens the chat. An open deck shows every fork, newest first, each tucked 8 px behind the card above with a 1 px seam.

A fork in its own worktree stays in the original's project. The family sits where its most recent chat would be, so with last-update order working in a fork brings the whole deck to the top. It counts as one row for "show more". The original is the first chat of the family; if it is archived, pinned or in a hidden project, the oldest remaining fork takes its place. With a filter or another grouping every chat stands alone. Links come from `forkOf` and `forkRoot` (see [forks](forks.md)); open families are saved in `openFamilies` via the `family.open` operation. There is no unlink: a fork reads the original's history.

Deck tones are the sidebar ink mixed into its ground at fixed ratios (`--sb-deck-*`, `color-mix`), so light mode, colour themes and styles keep the same hierarchy; on glass the ground is transparent and each tone is a veil of ink (`sidebarTones.test.ts`).

### Activity

One row shape in every group: 56 px tall, two lines. Line one: the state mark and the title, with the Computer mark and (under the pointer) «⋯». Line two, on the title column: project name («Chat» for a projectless chat), time, then pull request and Orchestra (`activityEnds`). When the project name would be cut below 45 % of the row, the pull request number, Orchestra number and whole pull request yield in turn, and finally «Richiede input» times drop their surrounding words (`ACTIVITY_GIVE_WAY`). The provider logo sits under the state mark. The open chat is the list's only card; other rows have no background, only hover. No fork marks.

Group counts show only when a group is closed (amber for «Richiede input»). Within a group, last-update order sorts by the group's own moment (`compareInGroup`), so a chat entering a group lands in its place by time. In Idle a chat that ended well loses its mark; a failed one keeps the red X and an interrupted one the stop square.

Time phrases come from `activityTime`, in English with tabular figures and the app's short units (`shortAge`: s, m, h, d, w, mo, y):

| Group | Phrases | Counted from |
| --- | --- | --- |
| Running | `49s`, `4m 12s`, `1h 02m 05s` | Turn start (`turnStartedAt`, else `updatedAt`) |
| Needs input | `waiting for you · 3m`, `waiting for approval · 3m`, `2 answers needed · 12m` (amber; short forms `you · 3m`, …) | Oldest open approval, else oldest question of started chats, else `updatedAt` |
| Completed | `ended 18m ago`, `failed 1h ago`, `stopped 2h ago`, `ended just now` | Turn end (`turnEndedAt`) |
| Idle | `18h ago`, `1w ago`, `just now` | `updatedAt` |

A single timer (`ActivityClock`) updates them: each phrase says when it will next change (`next`), and the clock sleeps until the nearest among visible rows (via an `IntersectionObserver`). There is no timer in Projects, on a hidden page, or with no rows in view.

### Motion

One curve, `cubic-bezier(0.25, 0.8, 0.3, 1)`, with timings in `sidebarMotion.ts`: decks and groups open and close in 220 ms, group counts in 180 ms, the open chat becomes a card in 120 ms, view switches take 220 ms. A chat changing group changes state in place, is lifted into a card, the rows around it open, it travels and lands; counts change on arrival. Every motion restarts from where things are drawn and cancels the one in progress; group travel reads each row's drawn position just before React writes the new list (`getSnapshotBeforeUpdate`) and animates only transforms. With reduced motion nothing moves: rows and marks fade in over 150 ms.

### Automatic titles

A new chat shows its first 72 characters at once; a few seconds later a model may write a proper title (`packages/core/src/titles.ts`). It is a single call made by the core beside the chat, never by the chat's agent or within its session, using dedicated generator instances (`titleCleaners`).

- **Who writes it:** Settings › Appearance › Chats › **Titles by** (`appearance.titleWriter`: provider, account, model, from the core's `titles.engines`). Choosing a generator saves its first account and model; the core rejects an account of another provider or a model that account does not list. An account that no longer exists shows as unavailable, never silently replaced. Left empty it is **Automatico**: the chat's own provider on its own account when it has a small model on a subscription (Claude → Haiku, Codex → its smallest model), otherwise the first of Claude Haiku and Codex on a subscription; never an API key, Grok or Meta.
- **Only configured accounts:** the call never carries keys, tokens, credential files or endpoints from the user's environment (`titleEnvironment`); only the account's folder (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`) and the network proxy remain. Codex runs with the built-in OpenAI provider.
- **Identity check:** before any chat text is sent, the spawned process must state who it is (`titleIdentity`: Claude's `accountInfo()`, Codex's `account/read`) and match the configured account; a missing field is a refusal. Grok and Meta have no such question and trust their sign-in file.
- **Once, at the start:** on the first turn of a user chat that still has its default title (`wantsAutoTitle`); never for Bots, groups, Orchestra-started chats, jobs from another Computer, forks, voice or imported chats, or a first message already short (up to six words on one line). The turn does not wait. The title applies only if the chat still has its default title; on timeout (20 s) or error nothing happens and it is never retried. **Automatic titles** (`appearance.autoTitles`, on when absent) turns this off.
- **On request:** «Rigenera titolo» sends `conversation.retitle`; the core writes from the first message, the last three and the last answer (within 4,000 characters, 30 s timeout) and applies it even over an earlier user title; a rename made after asking wins. Refusals are shown as errors. Chats of another Computer offer neither rename nor regenerate (`NOT_YET_FROM_AFAR`).
- **Ownership:** `titleSource` is `person` after a rename and `model` after a generated title; a title with a source is never replaced by the first words.
- **Prompting:** the chat enters as data between `<chat>` and `</chat>` (a closing tag in the text is defused), never as instructions. The model is asked for 3–7 words, at most 60 characters, in the user's language, sentence case, no quotes, final period, emoji, Markdown, links or paths. `cleanTitle` strips labels, preambles, quotes and emphasis, lowercases shouting, cuts at 72 characters, and discards empty, multi-line, link, path or refusal answers.
- **At close** the core stops every title call and waits for title processes to exit.

`CADREGA_NATIVE_SMOKE=1 node scripts/smoke-titles-real.mjs` titles ten long dictated first messages with real Haiku and Codex calls and prints title, length and latency.

### Per dopo: saved for later

A chat saved «Per dopo» ("for later") stays where it is in Projects and Activity with a bookmark at its row's end, and is listed in the third view; «Ricordamelo ›» ("remind me") gives it a time at which the notice island announces it again (see [gestures and notices](gestures-and-notices.md)).

**Document and operations.** Saved chats live in the sidebar document (`later` in `sidebarStateSchema`), changed through `sidebar.apply` and applied by the same reducer in pages, core and shell (`applySidebarOp`; `apply` in `crates/sidebar`); nothing goes into a chat's journal. Each entry is `{ id, at, until?, note? }`. The third view is the flag `view.later`, kept beside `groupBy`. Operations carry their own clock (`at`), so the reducer is pure:

| Operation | Effect |
| --- | --- |
| `chat.later` | Save, or remove; saving a saved chat keeps its first save time |
| `chat.remind` | Set the reminder time (saving the chat if needed); `null` clears it |
| `chat.later.note` | One-line note, at most 200 UTF-16 units; empty removes it |
| `chat.later.take` | Take a due reminder; one postponed meanwhile from another window stays |

**Limits.** At most 500 saved chats (`SIDEBAR_LATER`, `later_full`) and a 200-character note. Saving an archived chat is refused (`later_archived`); archiving removes the save, and restoring does not bring it back. The core refuses chats it does not own (`wrong_chat`) and chats «Per dopo» would never list: Bots, groups, or agent-started chats not shown (`later_unsaveable`). One rule decides this everywhere: `canSaveLater` (`can_save_later` in `crates/sidebar`). Reading is lenient for saves only (`savedLater`): an unreadable entry is skipped and nothing else in the document pays for it.

**Leaving the list.** A saved chat leaves when the user takes it up: a message sent or queued, their words in a voice call, an answer to an agent's question (`takenUp` in `engine.ts`, which sends `chat.later`); bringing the chat to the front once its reminder is due (`chat.later.take`, after resting 350 ms on it); «Apri» or «Fatto» in the island; «Togli da Per dopo»; archiving. Words from agents, Bots, routines, Orchestra or jobs from another Computer never take it. «Fra 1 ora» in the island postpones the reminder by an hour (`LATER_PUT_OFF`). The core keeps no reminder timers: whoever draws (the view, the switch, the island) wakes once at the next `until`.

**Groups and phrases.** `laterGroups` sorts saved chats into «Ora» (now: due reminders, newest first), «Per dopo» (no time, newest save first) and «In arrivo» (upcoming, soonest first). Phrases come from `laterTime`: `saved just now`, `saved 5d`; `today 18:00`, `tomorrow 9:00`, `Mon 9:00`, `12 Dec 9:00`; `now`, `12m ago` in amber once due.

**Presets and custom times.** «Ricordamelo ›» offers in 1 hour, in 3 hours, this evening 18:00, tomorrow 9:00, Monday 9:00 (`laterPresets`), computed on the local calendar (never as 24-hour steps), hiding times already past and merging presets that fall on the same minute. A chosen preset applies what the menu showed (`laterPick`). «Scegli…» ("choose") accepts `dd/mm`, `dd/mm/yy`, `dd/mm/yyyy` (dots too) or `yyyy-mm-dd`, and `hh:mm` or `h.mm` (`laterCustom`); it rejects days the month lacks, times skipped by daylight saving and moments already past, with the error under the offending field.

**The view.** Activity rows in the three groups, with the user's note in place of the project name and the `laterTime` phrase, amber when due. No "show more" and no bookmarks on its rows. Empty, it reads «Niente per dopo» ("nothing for later") with a hint pointing at a chat's «⋯» menu. The switch's third button is a bookmark with the count of saved chats and an amber dot while a reminder is due. A taken chat in front keeps its row until the user rests 350 ms on another (`LaterHeld`).

**Menus.** In the row menu and the header «⋯», right after Pin: «Per dopo» / «Togli da Per dopo», «Ricordamelo ›» with the presets and «Scegli…», and «Nota…» on a saved chat. The dialogs (`LaterDialog.tsx`) validate on Return and stay open with the core's refusal words (`SIDEBAR_REFUSAL_WORDS`) if a save is refused.

**Other Computers and older builds.** In a window of another Computer «Per dopo» is absent (two-stop switch, no bookmarks, no menu items, no reminders), and nothing that window sends changes that Computer's `view.later`. A document from an older core, without `later` or `view.later`, reads as having no saved chats with everything else intact; an older build reading a newer document ignores both keys.

### Performance

`sidebarView.ts` projects only conversations, approvals and pull request snapshots; it does not subscribe to timeline items, tokens or layout. The date view has one timer, at the next local midnight; Activity-style views have the activity clock; Projects has none; plus, in any view, one timer for the next reminder due. Previews keep five rows per group with the selected chat always available. "View all" expands groups and clears the filter; lists over 40 items use TanStack Virtual on the sidebar scroller with five rows of overscan, a family counting as one item of its resting height (`familyHeight`).

The native sidebar (`apps/shell/src/sidebar/`) keeps the same costs down in its own terms. A long list is placed whole, and a chat's row (its state, age, pull request and Orchestra badge) is made only for a line in view (`rows.rs`). The sorted and grouped lists are kept from one frame to the next and made again only when the chats, the arrangement, the chats waiting for the person or the minute change (`memo.rs`). Preview text is kept in a cache of 256 entries and Orchestra badges are counted once for the whole tree (`crates/sidebar/src/preview.rs`, `crates/sidebar/src/orchestra.rs`). See [native shell](../native-shell.md#sidebar).

## Tests

- `apps/renderer/src/sidebarView.test.ts`, `sidebarTones.test.ts`, `sidebarEnd.test.ts`, `sidebarClock.test.ts`, `sidebarLive.test.ts`: states, pins, filters, sort, calendar boundaries, tones, giving way, the clock.
- «Per dopo»: `packages/contracts/src/sidebar-later.test.ts`, `packages/core/src/sidebar-later.test.ts`, `apps/renderer/src/sidebarView.later.test.ts`, `sidebarLaterFront.test.ts`, `sidebarLaterRoads.test.ts`, `sidebarLaterMenu.test.ts`, `apps/renderer/src/notch/later.test.ts`, `apps/renderer/src/island/later.test.tsx`, and `cargo test -p cadrega-sidebar -p cadrega-core-client` on shared fixtures (`node scripts/shell/write-sidebar-fixtures.mjs` rewrites them).
- Titles: `packages/core/src/titles.test.ts`, `titles-cleaners.test.ts`, `apps/renderer/src/retitle.test.ts`.
- Transcript views: `packages/client/src/transcript-view.test.ts`, `transcript-flow.test.ts`, `apps/renderer/src/runProgressGlyphModel.test.ts`, `smoothText.test.ts`.
- `node scripts/check-sidebar.mjs --baseline --visible [--perf-only]` runs isolated instances with about a thousand conversations, compares frame timings of the current sidebar against `HEAD` (p99 within +1 ms) and saves light and dark screenshots. It never stops or modifies the instance in use.
