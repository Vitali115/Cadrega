# Visuals in chat

An agent can answer with a chart, table, diagram or small interactive app shown inside the chat, above its final answer, with a single call to the `cadrega_canvas` MCP server. The page streams in while the agent writes the call, runs in an isolated sandboxed frame, follows the person's theme, and can be moved into the chat's canvas for iteration. A Widgets panel lists every visual ever shown.

- `show_widget`: the page on its own, without a canvas. This is the normal choice.
- `canvas_show`: the page as a board of the chat's canvas, for a design to iterate on; «Apri nel canvas» (Open in canvas) shows it in the panel.

Tool calls are recognised for every provider by name (`isVisualTool` in `packages/contracts/src/visual.ts`): `mcp__cadrega_canvas__show_widget` (Claude), `show_widget` on server `cadrega_canvas` (Codex) and `cadrega_canvas_show_widget` (Antigravity, OpenCode), and the same for `canvas_show`.

## A separate channel

The timeline receives one thing, once: the reference `ItemDetail.visual` (`VisualRef` in `packages/contracts/src/visual.ts`) with artifact, board, source hash, width, height and the two poster names. `TurnEmitter.complete` reads it from the tool result when the tool finishes, never per token.

Everything else bypasses the journal, chat events and React state:

- pages and posters are served over HTTP by the core (`/canvas/<id>/assets/<board>?hash=…`, `/canvas/<id>/posters/<file>`, `/widgets/<sha256>.html`, `/widgets/posters/<file>`) with `immutable` caching, since the name is the version;
- a live page runs in an `iframe` with `sandbox="allow-scripts allow-forms"` and no `allow-same-origin`, in its own renderer process;
- the gate (`apps/renderer/src/visual/visualGate.ts`) adds and removes iframes directly in the DOM, so a page becoming live or returning to its poster renders no component;
- the page talks only to the gate, through `postMessage` messages injected by the core's bootstrap (`VISUAL_BOOTSTRAP`): hello, height, hover, heartbeat, long tasks, WebGL context loss.

## Drawn while the agent writes

1. Claude streams tool input (`input_json_delta`). `TurnEmitter` passes the growing input of `show_widget` and `canvas_show` to the core (`ProviderContext.visualStream`) and `null` when the call ends. Codex and Antigravity send arguments all at once, so the page appears whole when the call is written.
2. `packages/core/src/widget-stream.ts` decodes the `html` string from the growing JSON (including split escapes and surrogate pairs) and serves it to the block's iframe as a single growing HTTP response (`/widgets/stream/<item>`). The frame's HTML parser draws progressively; scripts run when their tag is complete.
3. The block appears with the call at 96 px and grows with the page. The frame stays transparent until the page reports its height with its first `hello`, so resizing happens before it is visible.
4. While a page is being drawn (`data-drawing`, until 1.5 s after the call ends) the timeline follows it only until its top edge reaches 32 px from the top of the view (`followLimit`); beyond that the page grows below, so scripts that run at the end and relayout the page do not push its top out of view.
5. When the call finishes, the reference arrives and the block keeps the same frame: nothing reloads. If the stream carried nothing (the page came from a file), the frame is replaced by the saved page.

Only during streaming the core adds an entry style: each element fades in (180 ms; SVG children are not animated one by one), and from the first script on the page waits at 70% opacity without accepting clicks until the call ends and its scripts have run. `CADREGA_WIDGET_ENTER=none` disables this for diagnosis. A new frame stays transparent until it has loaded or sent its first message, then fades in over 160 ms.

## Network policy

Widgets and canvas boards may reach the same CDNs and nothing else: `cdnjs.cloudflare.com`, `cdn.jsdelivr.net`, `unpkg.com`, `esm.sh` (`VISUAL_CDN`), for scripts, styles, fonts, images, module imports and `connect-src`. One policy (`VISUAL_POLICY`) applies everywhere a page is shown: the chat widget, the streaming page, the canvas board, and the hidden windows used for previews, posters, `canvas_check`, `canvas_test` and `canvas_render`. The packer leaves references to those origins remote and rejects any other host. The poster previewer emulates reduced motion, so animated charts are captured at rest.

## `show_widget`

1. Takes `html` (a full document, or a fragment of markup or SVG that becomes the body of a themed page) or `sourcePath`, a local `.html`. With `sourcePath` the canvas packer (`packages/core/src/canvas-pack.ts`, esbuild) compiles `.ts`, `.tsx` and `.jsx` scripts and inlines local imports, packages (React included), CSS, images and fonts into one page.
2. Saves the page by hash in `<dataDir>/widgets/<sha256>.html`, without an artifact.
3. Where the desktop runs, measures and photographs it as described under `canvas_show`; without the desktop it returns no height and no posters, and the page reports its own height when loaded.
4. Remembers the reference for the call's arguments. A provider that does not return the tool result (Antigravity's ACP reports only the title) finds it again from the call input (`ProviderContext.visualOf`).

The tool description asks agents to put scripts at the end, to give script-filled elements (charts, generated tables or lists) their final height in CSS so nothing jumps, to leave the background transparent, not to wrap the whole visual in a card, border or shadow (inner cards are fine), and to use the theme variables below unless the person asks for a specific style.

## `canvas_show`

1. Puts the page as a board in the chat's «Visivi della chat» (chat visuals) canvas, one per chat (`<dataDir>/artifacts/chat-visuals.json`). With `id` the same board is updated; with `artifactId` + `boardId` it shows an existing board at its width without touching its geometry.
2. The desktop's offscreen previewer loads it at the chat text width in a 24 px-tall viewport (so the document is exactly as tall as its content), measures, resizes and captures it at 2x in dark and light (`prefers-color-scheme` emulated), with the same Chromium and fonts as the timeline.
3. The board takes the measured height. The same source at the same width is measured once.

Without the desktop the board arrives without height and posters, like a widget.

## From widget to canvas

- **From the chat:** the «Apri nel canvas» button appears in the widget's top-right corner on hover (the page itself reports pointer enter and leave). The `visual.toCanvas` command creates the board and the Canvas panel opens it.
- **From the agent:** `canvas_add_widgets` takes the chat's widgets by `sha256`, or all of them without arguments; the agent then opens the canvas with `canvas_open`.

The board holds the widget's page byte for byte, its title, layout width and measured height, in the same «Visivi della chat» canvas. Asking again finds the board that still has that page instead of copying it. The core remembers each chat's widgets in `<dataDir>/artifacts/chat-widgets.json`, up to 200 per chat.

## In the timeline

In the compact view, blocks sit above the final answer, outside the folded work; in expanded views they follow their tool. The box has the aspect ratio measured from the first frame (`aspect-ratio`, `contain: strict`), so poster and live page fill it without moving anything. The poster is a `<picture>` that follows `prefers-color-scheme`.

- **No card.** The block has no border, radius, shadow, background or caption of its own. The bootstrap gives the page `color-scheme: light dark` before its styles (a frame is transparent only when its scheme matches the chat's). Posters are captured on the chat background (`--bg`). Once the live page is in, the poster is removed.
- **Width.** A block is indented like `.response-block` and a new widget is laid out at the width of the answer text. The renderer reports that width (`visual.width`); the core lays out, measures and captures later pages at it, and the width is stored in the reference. Earlier pages keep their width and scale down if the chat narrows.
- **The person's theme.** Every page first receives the MCP Apps style variables: `--color-background-*`, `--color-text-*`, `--color-border-*`, `--color-ring-*`, `--font-sans`, `--font-mono`, text and heading sizes, weights and line heights, `--border-radius-*`, `--border-width-regular`, `--shadow-*`, plus `--color-chart-1…8`, a colour-blind-safe categorical palette (`visualStyleSheet`). Colours derive from the light and dark palettes in Settings › Appearance and are written as `light-dark(light, dark)`: in chat they follow the app mode; on a canvas board, which declares no scheme, they stay light. They are registered with `@property` as `<color>`, so `getComputedStyle(...).getPropertyValue('--color-chart-1')` returns `rgb(…)` for Chart.js or a canvas. A new palette reaches live pages through the gate without reload; cached pages are requested again (the URL carries `&theme=`); posters are retaken next time the page shows.

## The gate

Rules are pure functions in `apps/renderer/src/visual/gateRules.ts`, tested in `gateRules.test.ts`.

- **One observer.** A single `IntersectionObserver` for all blocks in the window; a virtualizer row is a whole turn, so virtualization alone is not enough.
- **Nothing changes while scrolling.** 150 ms after the last scroll, the three blocks showing the most pixels (`LIVE_LIMIT`) become live; others return to posters. While the view follows a running turn to the end, no page becomes live.
- **No shift.** A live page is laid out at the poster's size and scaled to the column with a `transform`.
- **Height follows the page.** The bootstrap reports height on change, applied at most once per frame (the last value wins; equal values are ignored; capped at 4000 px). A block above the view shifts the scroll by its growth so the text being read stays still; a block in view grows downward; a view anchored at the end stays at the end. A page reporting more than 30 heights per second is treated as busy. Height is reported when the page is idle (`requestIdleCallback`, at most 600 ms).
- **Used pages stay live.** A page the person used (a click or key that woke it, or focus combined with pointer presence or a Tab) stays loaded off-screen, up to six (`PIN_LIMIT`). Focus taken by the page's own script does not count.
- **A widget does not take the keyboard by itself.** In the web timeline, a frame that takes focus without a sign from the person (pointer inside it, a Tab just before) gives it back one task later to the element that had it, with its selection. After the third such attempt in a minute the widget returns to its poster with «Questo widget prendeva la tastiera · Ricarica» (this widget was taking the keyboard · Reload). In the native timeline the island page never has window focus.
- **A click wakes a page.** A click or Enter/Space on a non-live page (poster, placeholder or abandoned row) makes it live at once, before any other, and keeps it as used. If the budget is full, the last page in order leaves first. The waking click does not reach the page; a second click is needed.
- **Never a hole.** A page without a poster shows a calm placeholder with its title until the live page is in.
- **At most eight live frames** (`MAX_LIVE`): the three in view, used or woken pages, pages without posters; beyond that the least-used off-screen page leaves first. All frames share one renderer process, and Chromium allows about 16 WebGL contexts per process. In the web build the gate owns frames (`settle`, closing before opening); in the native timeline `Pages` in `apps/shell/src/timeline/islands.rs` owns them for the whole window, eight live and six pinned across the front chat and the side chat (see [Native shell](../native-shell.md)).
- **Busy pages.** A page holding its main thread makes the timeline's compositor wait while the timeline moves. The bootstrap reports long tasks; a page that reported one in the last 3 s (`BUSY_MS`) is set to `opacity: 0` over its poster from the first scroll until the next settle, staying loaded with its state. Only that page is affected, and only while the view moves.
- **Unresponsive pages return to the poster.** The bootstrap sends a heartbeat every second. A page that held its thread for 5 s or more (`SILENT_MS`), a page in view silent for 15 s (`HUNG_MS`), or a page that lost a WebGL context without getting it back within 2 s (`LOST_MS`) is abandoned: the frame leaves, the poster returns with «Questo widget non risponde · Ricarica» (this widget is not responding · Reload), and a click, Enter or Space reloads it. The clock restarts when the window becomes visible again or the frame comes back into view, and a gate timer that fires more than a second late restarts counting instead of judging. This also recovers WebGL pages after a GPU process restart.
- **Wheel over a frame.** The wheel goes to the iframe; a pointer resting on a frame counts as the reader's hand, so scrolling up detaches the timeline from the end as elsewhere.
- **«Apri» (Open)** in the corner opens the page alone in the Widgets viewer when one is registered (`setVisualViewer` in `visual/viewer.ts`; each open also dispatches `cadrega:visual-open`), otherwise in the chat's canvas.

## Errors and empty pages

- The previewer collects page exceptions and console errors while measuring. `show_widget` and `canvas_show` return them in `errors`, with a `warning` if the page drew almost nothing, so the agent can fix and re-show the page in the same turn.
- A page that reported errors and drew nothing (`visual.empty`) is not shown in the chat.
- Measurement waits for drawing: the poster measures height once it stops changing (400 ms stable, 5 s at most).
- The page announces its first frame (`hello`) even if still empty, so the block keeps the streamed frame for pages that draw only with their final script.

## The Widgets panel

All widgets shown in any chat, newest first: the person's chats, chats started by [Orchestra](orchestra.md), and [Bots](bots.md).

- **Opening.** A tab tool next to Media: New tab › Tools › Widget, in the web build and in the native shell (tab kind `widgets`). A chat's Riepilogo card has an «Artefatti» section with the chat's latest pictures and widgets, four at most with «+N» for the rest; its «Galleria» button opens the Media tab while the chat has pictures and this tab otherwise. Widgets of every chat are also in the [Artefatti gallery](artifacts.md), where they can be pinned and attached to a message.
- **Source.** The journal: main-lane (`scope_id = 'root'`) `items` rows with a `visual` in their `detail`, read one chat at a time through the `items_scope` index (`Database.visuals`, in the persistence worker). No second store: pages stay in `<dataDir>/widgets/<sha256>.html` and posters in `<dataDir>/widgets/posters` (boards' posters in their canvas).
- **Command.** `widgets.list` (`WidgetIndex` in `packages/core/src/widgets.ts`) returns pages of 60 by default, at most 200, with a `next` cursor (`<time>/<chat>/<seq>`) over a total order, so widgets shown in the same instant are never lost between pages. Search matches the widget's and the chat's title, accent- and case-insensitive; filters are per chat (`conversationId`) or project (`cwd`). Each entry carries the item and its `seq`, the time, the `VisualRef` and the chat (title, provider, folder, Bot, started, archived). A chat's rows are cached until its `updated_at` changes; reading stops as soon as no remaining chat can contribute to the page.
- **Trash and archive.** Chats of deleted Bots never appear. Archived chats do, labelled «Archiviata». Deleting a chat or trashing a Bot removes its widgets at once, including from an open detail or viewer.
- **Old widgets without posters** get one when their cell mounts: the tab asks `widgets.still` (one at a time, once per session) and the core makes it with the desktop previewer (`CanvasShow.still` in `packages/core/src/canvas-show.ts`). Without the desktop, the placeholder stays.
- **Grid** (`apps/renderer/src/widgets/WidgetsTab.tsx`): resizable cells, a capsule bar, optional metadata, keyboard navigation, and per-tab view state under `widgets:<tab>`. Search «Cerca per titolo o chat» queries the core 250 ms after the last key; the filter menu offers all chats, this chat and projects. Actions: «Vai alla chat» (go to chat) and «Apri nel canvas», plus Open and Info in the cell menu.
- **Detail.** An opened widget (double-click, Enter, Open) flies from its cell into the panel and becomes live and usable; ← and → move to the neighbouring widget and unmount the previous one, so there is always one live page. The detail does not zoom (the page owns its gestures); a page taller than recorded scrolls inside the box. Esc or Back returns it to its cell. In the native shell the tab page is outside the shell's page budget, so the detail shows the poster with «Apri dal vivo» (open live), which opens the viewer overlay (`detailHasPlace`).
- **Go to chat.** Opens the chat at the message that showed the widget and flashes it. The request passes through `localStorage` (valid 15 s) because the chat may live in another page; the chat page loads older timeline pages until it finds the message, at most 40. In the native timeline the shell receives `conversation.select` with the item and its turn and scrolls to it.
- **Viewer.** Opens from Open on a timeline block, the `cadrega:open-widget` event, the summary strip and, in the native shell, «Apri dal vivo». The widget is live at its width, scaled to fit; ← and → walk the same list as the grid (search and filter included); Esc closes; a strip of posters surrounds it. Only one page is live. In the web build it is a window layer that traps and restores focus; in the shell it is the `widget` layer of the overlay surface.
- **API.** `openWidget({ conversationId, itemId })` or the `cadrega:open-widget` event opens the viewer by item; `viewVisual({ conversationId, visual })` opens it by page through the viewer registered with `setVisualViewer` (`holdVisualViewer`). App pages (`kind: "app"`) and empty pages stay in the canvas.
- **Saved tabs.** In `workspace.json` the Widgets tab is written as a launcher tab with `tool: "widgets"`, so older builds that reject unknown tab kinds still load the file. Unknown tab kinds are skipped, and an unreadable settings file is kept aside as `<name>.unreadable-<time>-<hash>.json` (five most recent) rather than overwritten.

## Diagnostics

- `CADREGA_WIDGET_ENTER=none` disables the streaming entry style.
- `CADREGA_VISUAL_STILLS=0` shows visuals without measurement or posters.

See [Configuration](../configuration.md) for all environment variables.

## Limits

- The wheel over a live page does not trigger history paging; older timeline pages arrive from scrolling only.
- Widgets are not deleted with their chat: `<dataDir>/widgets` grows by hash.
- A script-drawn chart appears only when its script is complete; the page structure arrives first.
- Codex and Antigravity do not stream MCP tool arguments, so their pages appear whole only after the call is written.
- When a final script relayouts a tall page, the timeline can drop one or two frames at that instant.
- Main lane only: a subagent's visuals stay in its activity, and the Widgets panel does not list them (Open shows them alone in the viewer).
- «Vai alla chat» searches at most 40 older timeline pages; beyond that it opens the chat without scrolling to the message.
- A widget without a poster on a core without the desktop keeps the placeholder in the panel.
- A page holding its thread for 5 s is abandoned even if it recovers later; its row reloads it.
- In the native timeline, side-chat pages are live only while the side chat is visible.
- MCP Apps from external servers are not connected yet.

## Verification

- `gateRules.test.ts` and the tests in `apps/renderer/src/widgets/` cover gate rules and the Widgets panel.
- `scripts/shell/widget-vivi.mjs` drives live widgets in the native shell (for example `only=frames` for frame timing, or the `gpu` scene, which kills the helper's GPU process to check WebGL recovery).
