# Canvas and artifacts

The Canvas is a board editor in the Workspace panel: pages, HTML or image boards, sticky notes and titles, shapes and pen strokes. Every canvas is an artifact stored in Cadrega's data folder, edited by the person in the panel and by agents through the `cadrega_canvas` MCP server. Writes are versioned, atomic and pushed live to every window; agents can also render, measure and test boards in hidden desktop windows.

What a canvas shares with Spazio pages, widgets and media (the «Artefatti» gallery, pins, the zip export and attaching to a message) is described in [artifacts](artifacts.md).

## Code layout

| Piece | Location |
| --- | --- |
| Editor (shadow-root class, styles, markup, bridge to the core) | `apps/renderer/src/canvas/` (`canvasApp.js`, `canvas.css`, `canvas.html`, `backend.ts`) |
| Page gutter | `apps/renderer/src/canvas/pageGutter.js` |
| Note dictation | `apps/renderer/src/canvas/dictation.ts` |
| Store (`CanvasStore`) | `packages/core/src/canvas.ts` |
| Schema (`canvasConfigSchema`, `normalizeCanvasConfig`) | `packages/contracts/src/canvas.ts` |
| MCP server | `packages/core/src/canvas-mcp.ts` |
| Source packing | `packages/core/src/canvas-pack.ts` |
| Board previews | `packages/core/src/canvas-previews.ts` |
| Offscreen renderer (render, test, check) | `apps/desktop/canvas-renderer.ts` |

## An artifact is a folder

Each canvas lives in `<dataDir>/artifacts/<uuid>/`, never inside a project. Creating, duplicating and deleting an artifact creates, copies and removes that folder. The folder holds `canvas.json` and the board sources.

`canvas.json` uses the v3 canvas format (the format of Claude Design exports), validated by `canvasConfigSchema`:

| Key | Content |
| --- | --- |
| `title`, `launch` | Name and opening page |
| `pages` | `[{ id, name }]`, at least one |
| `boards` | Boards by id: `x, y, w, h, title, page`, plus `is_interactive`, `blank`, `guides`, `print`, `paper` |
| `order` | Boards from bottom to top; also the order in which an agent reads them |
| `notes` | Notes by id: `x, y, page, text`; `w`/`maxH` for stickies; `kind: "title1"` and `maxW` for titles; `size` (number or `s`–`xxl`), `color` (ink palette name), `ink`/`fill` (hex), `bold`, `italic` |
| `shapes` | Shapes by id: `type` (rectangle, rounded, circle, line, arrow, diamond, triangle, star, pen), bounds, `stroke`, `fill`, `strokeWidth`, `points` |
| `createdOnFiles`, `attachments`, `designSystems` | Preserved as received |

Ids double as file names: letters, digits, dot, hyphen and underscore, never `..`. The schema rejects unknown pages, duplicate or dangling `order` entries and unsafe ids; `normalizeCanvasConfig` completes `order` and repairs `launch.page` before validation. A sample file is in `packages/contracts/src/fixtures/quota-canvas.json`.

Around `canvas.json` the artifact keeps `ui` (current page and camera per page), `pinned`, `origin` (`created`, `imported`, `agent`, `duplicated`), timestamps and a `revision`. The revision grows only when the document changes; camera and page selection do not bump it, and an identical save writes nothing and sends no push. The UI sends `baseRevision`; a write against a different revision is refused and the editor reloads, so a late UI save never overwrites an agent's change.

### Board sources

A board's id extension decides its type: `.html`/`.htm` is an HTML board; `.png .jpg .jpeg .webp .gif .svg` an image. New sources are immutable under `sources/<sha256>/<boardId>`; the manifest in `canvas.json` selects the active version with a single atomic replace. Legacy files in `assets/` stay readable. Superseded sources, and sources prepared by a failed publish, remain until the artifact is deleted but are never exposed as current; duplication copies only active sources. A source is at most 20 MB, and `canvas.json` stays under 240,000 characters.

HTML boards render in a sandboxed `iframe` without `allow-same-origin`, served from `/canvas/<id>/assets/<name>` with the shared visual content policy (`VISUAL_POLICY`, see [Visuals in chat](visuals.md)): inline scripts and styles, embedded data, and network access only to the widget CDNs. Reading a source needs only the session's `assetKey`, not the API token; writing and deleting need the token. A parked canvas (a tab out of view) hides its boards so their frames stop drawing, and shows them again without reloading.

## Commands and live updates

The core exposes `canvas.list`, `canvas.get`, `canvas.create`, `canvas.save`, `canvas.duplicate`, `canvas.delete`, `canvas.access` (the source key), plus `canvas.context` and `canvas.check` for harnesses. Every write, from any client, emits a push `{ type: "canvas", kind: created | updated | deleted, artifactId, revision, origin }` to all windows; `kind: "open"` asks the app to show an artifact. The editor reloads the open artifact when the change is not its own and ignores pushes caused by its own writes; `WorkspaceStore.showCanvas` brings the right tab forward or opens one.

## MCP tools for agents

Every Claude, Codex and Grok turn receives the `cadrega_canvas` server: loopback HTTP inside the core, with a per-run token revoked when the turn ends. Claude gets it through the SDK; Codex through `mcp_servers.cadrega_canvas` with the token in `CADREGA_CANVAS_TOKEN` (its native MCP approvals go through Cadrega's approval system); Grok through ACP. A per-session bridge (`SessionMcp`) is rebound to the current turn's token, so no native process keeps an expired token, and stop or close cancels pending requests. The turn instructions (`CANVAS_INSTRUCTION`) explain coordinates, ids and order. The same server also carries the [Spazio](spazio.md) `page_*` tools and the [style](styles.md) `style_*` tools.

| Tool | Purpose |
| --- | --- |
| `canvas_list` | All artifacts with title and counts |
| `canvas_read` | Pages, boards (position, source type, bytes, absolute path), notes, shapes, order, current page, `version`; `page`, `ids` and `fields` narrow the result |
| `canvas_create`, `canvas_duplicate`, `canvas_delete`, `canvas_rename` | Whole artifacts |
| `canvas_page` | `add`, `rename`, `delete`, `move` |
| `canvas_board_put` | Create or update a board from inline `html` or a `sourcePath` (HTML or image); images take their own size; without `x`/`y` the board goes 80 px right of the page's last board |
| `canvas_note_put`, `canvas_shape_put` | Notes and titles; shapes and paths |
| `canvas_remove`, `canvas_order` | Remove a board (with its source), note or shape; reorder boards |
| `canvas_apply` | Up to 100 operations in one atomic commit |
| `canvas_publish` | Pack and publish up to 12 HTML boards in one commit |
| `canvas_pack` | Pack one local HTML entrypoint into a self-contained board |
| `canvas_variant` | Independent copy of a board linked to its original |
| `canvas_context` | Shared assignments, token sets and feedback |
| `canvas_layout` | Measured `stack`, `row` or `grid` layout of up to 100 notes/boards |
| `canvas_inspect`, `canvas_render`, `canvas_test`, `canvas_check` | Measure, screenshot and test boards |
| `canvas_open` | Show an artifact, optionally on a page |
| `show_widget`, `canvas_show`, `canvas_add_widgets` | Visuals in chat (see [Visuals in chat](visuals.md)) |

Schemas are flat JSON Schema (no top-level `anyOf`); input is validated with Zod and errors come back as tool text. Responses to edits are compact; `detail: true` returns full data. A successful save is not a rendering check.

### Atomic writes, versions and retries

All edits, including single-item tools, go through `CanvasStore.mutate`: read, apply on a private copy, normalize, validate, write atomically, push once, one mutation at a time per artifact (different artifacts have independent locks).

- `canvas_read` returns `version` as `documentRevision:sourceRevision`. `baseVersion` rejects a write built on an outdated version, including one superseded by a UI upload.
- `requestId` identifies an attempt. The last 64 receipts are persisted; repeating the same content returns the original result with `replayed: true`. Reusing a key for different content is an error.
- Version checks are per artifact: two agents starting from the same version must re-read after the first commit even if they touch different boards. Resolve conflicts by re-reading and reapplying only your own changes. There is no per-entity merge or owner-based locking.
- Validation errors name the operation index (from 1), the tool and the id.
- Relative `sourcePath` and `rootDirectory` resolve against the chat's working directory carried by the turn token; absolute paths also work.

`canvas_apply({artifactId, baseVersion?, requestId?, operations})` runs up to 100 `{tool, arguments}` operations (boards, notes, shapes, pages, removal, order, title) with at most 40 MB of sources, producing one revision and one push.

`canvas_publish({artifactId, baseVersion, requestId?, boards, dryRun?})` takes up to 12 boards and 40 MB, each with `id`, exactly one of `html` or `sourcePath`, and optional `page`, `title`, `x/y/w/h`, `owner`, `brief`, `variantOf`. Local dependencies are packed before the commit; one bad file blocks the whole publish. Omitted geometry keeps an existing board or places a new one to the right. Variants need a new id and a parent that already exists or is in the same batch (ordered internally, cycles rejected). `dryRun` checks source preparation only; a preparation failure returns `published: false`, `written: false`, the observed version and per-board diagnostics. Inline HTML is assumed self-contained: verify it in the renderer.

### Source packing

`canvas_pack({artifactId, id, sourcePath, rootDirectory?, ...})` builds a self-contained HTML board and publishes it with its metadata (`dryRun`, `baseVersion` and `requestId` as above). The packer inlines CSS (`@import`, `url()`), images, fonts, media, `src`/`poster` attributes and local scripts; JS/TS modules are bundled with esbuild; classic external scripts become data URLs keeping `defer`/`async`. It never executes sources or downloads remote URLs, apart from leaving references to the allowed CDNs remote. Every file, symlinks included, must resolve inside `rootDirectory` (default: the entrypoint's folder). Limits: 200 files, 20 MB input, 20 MB final HTML.

Remote references to other hosts, missing files, out-of-root dependencies, CSS cycles, `srcset`, nested documents and CSS imports with `layer`/`supports` produce diagnostics and block publication; supply a prebuilt self-contained file instead. Dynamically built URLs and resources nested in SVG are not followed. Each board keeps `sourceInfo` (canonical entrypoint, root, HTML hash, and a manifest of every file read with path, hash and size); replacing the source through `canvas_board_put` drops it.

### Shared context, variants and feedback

`canvas_context({artifactId, target?})` returns the current version, saved page, an explicit target (page, board, note or shape), its source, assignments, token sets and feedback. It does not read the UI's transient selection. `patch` atomically updates `assignments`, `tokenSets` and `feedback` (requires `baseVersion`, supports `requestId`; `null` removes an entry).

- An assignment has `owner`, `brief`, `variantOf` and `tokenSet`. The `owner` field is a declared responsibility, not an authenticated identity or a lock. A patch replaces the entry unless `merge: true`; `clearFields` removes `owner`, `brief` or `tokenSet`; `merge: true, rebaseToken: true, value: {}` only refreshes the token hash.
- A token set is bound to its hash; a later change marks the assignment `tokenStale`. Tokens are shared data for producing sources, not injected into board CSS.
- Feedback keeps author, text, open/resolved status, target and `observedVersion`, plus a fingerprint of the observed content: organisational updates do not make it stale, changes to its target or source do. `feedbackStatuses: [{id, status: "resolved"}]` resolves without rewriting.

`canvas_variant` creates an independent board with a copied source, a link to the original, the starting version and inherited token references, in one commit (needs a new id and `baseVersion`). Editing the variant never changes the original.

Undo keeps the current context; an external change to the design invalidates local undo history so another author's geometry is never restored.

### Rendering, tests and layout

These tools need the desktop app; in a web-only core they return `RENDERER_UNAVAILABLE`.

- `canvas_inspect` measures a page or saved board. `canvas_render` adds a PNG as an MCP image block and a local file under `<dataDir>/evidence/canvas/`.
- `canvas_test` runs up to 30 actions (`click`, `type`, `press`, `scroll`, `wait`, `assert`) on an isolated board and returns results and a final screenshot (`screenshot: false` skips it). `scroll` brings a selector into view, including in nested containers; `assert.inViewport` checks viewport intersection separately from DOM visibility. `viewport`, `theme` and `settleMs` fix the conditions. Animations are not frozen.
- `canvas_check({artifactId, boardIds, steps?})` checks up to 12 board/viewport combinations with up to 30 shared steps, without images. Omitting `viewports` uses desktop 1280x900 and mobile 390x844; an empty list is invalid. Vertical scroll is a warning unless `allowVerticalScroll: false`; failed interactions, horizontal overflow, clipping and runtime errors fail. Results report `version`, `currentVersion`, `staleBoardIds`, per-case `passed`, step counts, failures, warnings, `queueMs` (wait in the pool) and `renderMs`; `detail: true` adds geometry, fonts and `strictLayoutPassed`.
- `testsPassed` covers actions and assertions; `layoutPassed` covers clipping, overlap and overflow; `passed` requires both and no runtime errors. `diagnostics.overflowX/Y` and `scrollWidth/Height` help tell intended vertical scrolling from a defect. Intentional overlaps can still yield `passed: false`: these are signals, not an aesthetic certification.
- `stale: true` means the observed content changed during the check (the whole document for pages, the checked source for boards) and fails the aggregate. Board checks are invalidated only by changes to that board's source.
- `canvas_layout` measures real heights and arranges up to 100 notes/boards in `stack`, `row` or `grid` with gap and columns; `items` sets the order and `after` anchors the group. `dryRun` returns positions; otherwise one version-checked commit applies them. Shapes do not move, and a clipped note stays reported.

The desktop renderer keeps two hidden windows active with a FIFO queue of at most 32 jobs; beyond that it returns `RENDERER_BUSY`. Each job has a 40-second budget including the wait, uses an ephemeral partition cleaned between jobs, loads the same `CanvasEditor`, CSS and fonts as the panel, and receives the real CSP headers and hash-identified sources. Jobs cannot download, open windows or navigate; their only network access is the allowed CDNs. Turn revocation, cancellation and core shutdown stop them. No job changes the person's page, camera or selection.

## The editor

- **Toolbar.** A fixed-size toolbar at the top centre: pointer, hand, pen, text, circle and rectangle, arrow, sticky notes. Saving is automatic. The logical interface is 1440 px wide and scales between 0.6 and 1 in the panel; the toolbar pill and the menu icon cancel the scale so they keep their real size. Settings › Appearance › **Canvas toolbar** chooses **Fancy** (pen, shapes, sticky notes) or **Simple** (icons with a shapes menu).
- **Menu.** The three dots at the top right open the canvas's single menu: pages (switch, rename, delete, new), then submenus for the artifact (switch, new, import `canvas.json`, rename, duplicate, export, delete), zoom (in, out, fit, 100%) and view (board grid, guides, import HTML or images, undo and redo). Menus and dialogs use the app's menu surfaces; the canvas background is the app's `--bg` and turns transparent when the panel is blurred.
- **Boards.** Created from the context menu, the empty state (New artboard) or the F key. Their buttons (export, open) appear on hover or selection. New items start where requested but slide right of anything they would cover (`freeSpot`), so nothing overlaps on creation.
- **Import.** Dropping HTML or image files (or importing from the menu) copies the source into the artifact and places the board right of the page's last board; a single file dropped with a board of the same type selected replaces its source.
- **Dictation.** With a note or title selected, the format bar shows a microphone using the chat's dictation engine; the transcribed text is appended to the note. Dictation cleanup is not applied here (see [Voice](voice.md)).
- **Rendering.** Incremental: each world element keeps its DOM node and changes only when it really changes; an HTML board's iframe reloads only when its source or the board order changes.
- **Previews.** Board thumbnails are produced on demand by the desktop and cached by source hash in `packages/core/src/canvas-previews.ts`; moving notes or the camera does not invalidate them.

## Verification

- `pnpm check` runs `packages/contracts/src/canvas.test.ts` (schema, sample file, normalization, ids), `packages/core/src/canvas.test.ts` (folders, sources, duplication, deletion, serialized writes, image sizes, external imports), `packages/core/src/canvas-mcp.test.ts` (a real MCP client: listing, auth and revocation, every tool, validation errors) and `packages/client/src/workspace-state.test.ts` (canvas tabs and open requests).
- `pnpm build && node scripts/smoke-canvas.mjs` drives temporary artifacts through a real MCP client and Electron without touching the user's database: measurements, overlaps, layout, MCP images, typing/click/assert and sandbox JavaScript errors.
- `CADREGA_NATIVE_SMOKE=1 CADREGA_CANVAS_SUITE=concurrency node scripts/canvas-live.mjs` runs ten native chats against reserved and shared canvases to exercise concurrent writes and checks.

See [Verification](../verification.md) for the general test workflow.
