# Timeline and long chats

The journal is the single source for the main chat, the floating chat, Bot chats and subagent lanes. The client window lives in `packages/client/src/window.ts`, and every view uses `apps/renderer/src/timelinePaging.tsx` for loading, anchoring and returning to the tail. This page covers paging, scroll following, presentation limits and the message cards used for traffic between chats.

## Paging

`timeline.page` with `wholeRuns` returns whole turns when possible. The window normally holds up to 6,000 records (`TIMELINE_WINDOW`) and trims only whole turns while following the tail. A larger turn is read in segments; `partialRuns` marks turns that are incomplete in the page, and a loaded portion is never presented as the whole turn.

Earlier and later pages load as the view nears an edge. Anchoring keeps the row being read in place even when the DOM is re-measured; a window shorter than the viewport can still load more without waiting for a scroll that cannot happen. While reading back, live updates stay available and do not replace what is being read.

## Following the tail

In `Transcript.tsx`:

- A chat opens at the bottom and stays there until the person scrolls up (wheel or trackpad, keys, dragging the scrollbar, touch). The scroll position can also drop by itself, for example when one card shrinks by a few pixels in the same frame another, taller one arrives; that does not detach the view.
- While a turn streams, the view moves at the stream's pace, measured as its growth rate over the last quarter second. Only content that arrives in one block, such as a card, is glided over 90 ms.
- The "↓" button is hidden while the view follows.

Open and closed state of disclosures (turn work, groups, cards) is per chat and kept in memory for the last 50 chats opened (`DISCLOSED_CHATS` in `workLogRules.ts`), so returning to a chat restores them.

## Presentation limits

The parts of one item share 32,768 code points of visible text (`VISIBLE_TEXT_LIMIT`). The original text is always recoverable in pages from persistence (see [events](events.md) and [history](history.md)); visible rows are virtualised. The work log distinguishes the final answer from intermediate messages, and counters and outcomes account for a turn that is only partially loaded.

Subagent lanes follow journal order, interleaving tools and text rather than separating them into two blocks. A lane has its own window and receives only its own events. Failed tools start collapsed like the others; error and result remain inspectable.

## Message cards

A message that arrives from another chat, or is sent to another chat, is drawn as a card. This applies to every item with `botMessage` in a regular chat: Orchestra, Bots and groups. Bot chats themselves (`BotTranscript`, `BotThread`) keep their own rendering.

### Rows

Row building is `transcriptRows` in `packages/client/src/work-log.ts`; the native shell uses the same rule in `crates/transcript`, and both are checked against the shared fixtures `crates/transcript/fixtures/rows.json`, `disclosure.json` and `cards.json`.

- Consecutive cards of one run and one direction, with nothing drawn between them, form a band (`{ type: "messages", direction, ids }`). Things the work log does not draw (silent reasoning, hidden receipts, answered questions; `drawsNothing`) do not split a band. Cards in a band are numbered "2/3" among those loaded.
- A band with no preceding work does not leave an empty row: the "Worked for" header goes to the first segment that has work.
- Segments separated only by bands fold together under their header (`fold`, the header row's id). Folded, the run shows its header, its bands and the answer. After a person's message, folding works as usual.
- The last row of a run is always a work row: after the last band it carries the single "Thinking" indicator while the run works, then the turn's actions and the waiting row. Bands are transparent to the answer: in a finished run the final answer starts at the last message after the person's last message, whatever follows it. The final row names the answer for actions (`answer`) when it is not in its own tail.
- Replies and notes that reach the agent together with the person's message are cards of that turn, placed before the message: a band opens the turn, then the bubble, then the work. They are shown once; a later wake-up does not repeat them.
- A finished tool row (`orchestra_send`, `orchestra_note`) is not drawn when a card names it by id (`botMessage.call`); see [Orchestra](../features/orchestra.md).
- In a voice call a card leaves the request in progress intact: its clock, fold and answer stay one.
- "Thinking" and the live row appear only at the real end of a run (`RowPlace.edge`): a window cut before the end (`partial`) shows its last loaded row, not the end.
- Knowing what follows a segment takes one pass per run, not a scan per band.

### The card

Rendered by `MessageBand.tsx` and `message-cards.css` in the web views; the native shell draws its own.

- **Direction.** Received cards sit on the left with "↙" in the link colour; sent cards on the right with "↗".
- **Header.** The face of the sender or recipient, "from …" or "to …", and on the right the kind and time. Kinds are labelled in the UI's Italian as «Risposta» (reply), «Nota» (note), «Compito» (task) and «Messaggio» (message), `MESSAGE_KIND_LABEL`; a Bot card shows no kind. A sent card shows the target chat's state instead: the newest card of a chat its current state (shimmering while it works), older ones how their turn ended; a send that landed inside a turn says so. A first delivery that dropped (an interrupted row) is marked as not delivered; the real card is the one delivered later.
- **Closed.** A 138 px sheet with the title (`messageEssence`: the Markdown title, a bold opening or the first sentence) and the first 700 characters of the rest, faded. Cards stay on one line while they fit (`bandLayout`: at most 262 px wide, 10 px apart), then wrap; there is no horizontal scrolling, which would conflict with the swipe between chats.
- **Open.** A click or Enter expands the card onto its own line, `openWidth` wide, with the full text as Markdown; another click collapses it. `cardText` decides the text: a sent card shows its message; a received card shows its row's text when that is complete and longer (the task of a started chat), otherwise the message. When text is missing, a footer either links to the other chat («Il resto è nella chat», "the rest is in the chat") for replies, notes, Bots and all sent cards, or states «Testo abbreviato» ("text shortened") with no link for received tasks and messages, since the other chat holds no more.
- **Menu.** "⋯", visible on hover or focus: go to the chat (one entry per destination, disabled where this window cannot reach it), expand or collapse, copy the message. Going to a chat opens it to the side; with ⌘ it opens in front.
- **Orchestra cards.** A card whose peers are Orchestra chats (no Bot and no group among them, `isOrchestraCard` in `orchestraCard.ts`) has a head and a sheet of its own; a Bot's or a group's card is as described above. Its head is the other chat's provider mark in its account's colour, with a small arrow badge (↗ sent, ↙ received), then the chat's name, its state, the time and the counter; a head too narrow gives up the counter first and then the time. The card has two targets. The head opens the chat it names when that chat is here (one directly, several through a choice); under the pointer it says «Apri la chat ↗». The 118 px sheet expands and collapses the card. There is no "⋯" control: the same menu opens with a right click, and from the keyboard with ⇧F10, the Menu key or ⌃Return; in the native timeline VoiceOver reaches it as the card's actions. The native shell draws the same card (`apps/shell/src/timeline/worklog/cards.rs`).
- **Motion.** A card slides in from its side only when it has just arrived (550 ms, staggered 110 ms among new cards) and expands or collapses as one object in 480 ms (a view transition where available). With reduced motion there is no animation.
- **State.** The expanded state is stored with the chat's disclosures as `card:<item id>`. In the web views the reading anchor is the visible card, by item id and offset, because a band's id changes when an older card joins it. A chat's state comes from its latest start row, never from a send that landed in its turn; a fork's copy shows the state it had, without shimmer.

The work log is one of three transcript views (Compact, Reasoning, Detailed); the two expanded views do not fold work under the clock and show a live row. See [transcript and sidebar](../features/transcript-and-sidebar.md).

## Verification

Client tests for the window, the work log and Bot projections check these constraints without a DOM. `pnpm check:long-timeline` (`scripts/long-timeline/run.mjs`) adds a deterministic fixture and wheel input in Electron for a chat, a very long open turn, the floating chat, a Bot, a lane and a streaming turn. It is a navigation check, not a benchmark of native providers.
