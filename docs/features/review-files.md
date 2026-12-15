# Review and files

The Review tab, the Files tab, the hover diff preview and the turn's file card share one backend (the `packages/workspace` worker) and one rendering module (`apps/renderer/src/code/`). This page describes the diff scopes and RPCs, the renderer pieces, the two tabs, their limits, and how unsaved edits are protected when the app quits.

## Backend: `packages/workspace`

Git reads and file I/O run in the `packages/workspace` worker (a `worker_threads` worker inside the core). The read wrapper `git()` in `packages/workspace/src/git.ts` uses shell-free arguments, literal pathspecs, disabled hooks, a timeout and an output limit. Switching or creating a branch is a separate command (`packages/core/src/git-branch.ts`), asynchronous and never forcing Git; it is not part of the diff service.

### Scopes

`DiffScope` (`packages/contracts/src/review.ts`) has six values:

| Scope | Label | Resolved by |
| --- | --- | --- |
| `turn` | «Ultimo turno» (last turn) | Engine, from saved diffs (durable trees under `refs/cadrega/checkpoints`) |
| `chat` | «Tutta la chat» (whole chat) | Engine, same as above |
| `uncommitted` | «Non committate» (uncommitted) | Worker |
| `staged` | «In stage» (staged) | Worker |
| `unstaged` | «Non in stage» (unstaged) | Worker |
| `branch` | «Ramo» (branch) | Worker: `merge-base` with the upstream, else the remote's default branch, else `main`/`master` |

Engine scopes resolve to a `{ worktree, from, to }` pair. The working-tree side uses a copy of the index with untracked files added via `add --intent-to-add`, so Git counts their lines and detects renames without touching the user's index. On first open the tab shows «Ultimo turno» if the chat has a turn with changes, otherwise «Non committate»; afterwards it reopens on the last scope chosen.

### RPC

| Method | Purpose |
| --- | --- |
| `review.summary` | Statistics only; files in tree order; key derived from content (`tree:tree` or `from:to#hash`) |
| `review.patch` | One patch per file, `--full-index`, configurable context, cut at a hunk boundary |
| `review.contents` | Old and new text, for "show unchanged lines" |
| `review.bases` | Branch, upstream, default base; up to 200 branches per kind |
| `review.remote` | Host, GitHub page and remote branch of the folder |
| `files.list`, `files.listDir`, `files.read`, `files.write`, `files.savedDigest`, `files.remoteUrl` | File browsing, reading, guarded writes, digest checks, remote links |
| `workspace.watch`, `workspace.unwatch` | Watcher leases |

`POST /files` carries saves up to about 8 MB, beyond the 256,000-character limit of `/rpc`. The older APIs `workspace.files`, `workspace.patch`, `git.review` and `git.reviewPatch` no longer exist; `workspace.diff` keeps the turn's durable summary and `git.summary` serves the branch row in the activity panel.

`git.summary` is the light path. The Riepilogo asks it repeatedly and needs only the branch, the number of changed files and the line totals, so `gitSummary` (`packages/workspace/src/service.ts`) asks the review service for the uncommitted summary with `countsOnly: true`: the same Git walk, without hashing the working tree's blobs, looking up unmerged conflicts, sorting into tree order or filling the key and patch caches. Such a summary has no `key` and is never stored where `review.summary` and `review.patch` look. A full summary of the same target that is already running answers the light call too.

### Caching and watchers

- **Results.** Summaries and patches are cached in an LRU in the worker; tree pairs are immutable, so entries are valid as long as memory allows. Concurrent calls for the same summary share one computation.
- **Remotes.** `review.remote` and `files.remoteUrl` share a 64-folder LRU with a 10 s lifetime, cleared when the watcher sees `HEAD` or a ref move. Each Git call in the lookup has a 4 s timeout. `git remote add`, `git remote set-url` and `git branch -u` only touch `.git/config`, which is not watched, so such changes appear only on expiry (up to about 40 s including the Files tab's own 30 s memory). Electron validates the URL before opening it.
- **Leases.** `workspace.watch { clientId, cwd }` opens a reference-counted watcher per folder (shared with turns); `.git` is ignored except `HEAD`, `index` and `refs`. `workspace.changed { cwd, paths?, head?, index? }` reaches only leasing clients, debounced at 150 ms with at most 500 paths. `Client.watchFolder(cwd, listener)` keeps one lease per folder and window and replays it after a lost reply or a reconnection. The stream gives each window a lease identity, kept for 15 s of reconnection; after that the core releases its watchers, and lease commands from a previous identity (including one from before a core restart) are rejected.
- **Turns.** While a turn runs, its folder's diff is also reconciled on a timer, as a net under the watcher: every 10 s once the recursive watcher is attached and healthy (`WATCHER_FALLBACK_ACTIVE_MS`), every second only while no watcher is active or its setup failed (`WATCHER_FALLBACK_UNWATCHED_MS`). The watcher's own events still schedule a reconciliation at once, so a long run no longer takes a snapshot of the tree every second.

### Guarded writes

Every `files.write` carries `expectedVersion`, the SHA-256 of the bytes last read or saved; `null` asks to create a missing file. «Sovrascrivi» ("overwrite") uses the version returned with the conflict. The worker serializes saves per path, prepares an exclusive temporary file in the same folder, syncs it, and rechecks folder, inode and content just before publishing. For an existing file, the check and the following `rename` are two operations, so another process can still change the file in between. For creation, `link` atomically refuses an occupied name; where hard links are unavailable, the `rename` fallback has the same window. The chat's folder is the path boundary, and writes check symlinks.

## Renderer: `apps/renderer/src/code/`

This is the only module that imports `@pierre/diffs` (1.5.1) and `@pierre/trees` (1.0.0-beta.6), pinned to exact versions.

| File | Role |
| --- | --- |
| `pierre.ts` | `pierre-dark` / `pierre-light` themes, `shiki-wasm` highlighter, metrics and CSS, cache keys from blob IDs, stable-identity parsing, placeholders for patches not yet loaded, `diffGetsColours` / `fileGetsColours`, tree and Git states |
| `CodePool.tsx` | One worker pool per renderer process (`codePoolSize`: half the cores clamped to 2–4, one in the chat overlay), LRU of 240 results, closed 30 s after the last user; `primeDiff` / `primeFile` |
| `ReviewCodeView.tsx` | The only `CodeView` wrapper: stable options, headers, skeleton until the first coloured item, "cold" row marking, error boundary with raw text |
| `reviewStore.ts` | One store per client shared by tab, card, preview and live pill: summaries by scope and key, patch queue (4 in flight, nearest to the viewport first), 32 MB text LRU, watcher leases, event-driven refresh (`workspace.diff` every 400 ms during a turn, `workspace.changed`, focus, reconnection) with a 30 s safety refresh |
| `ReviewTab.tsx`, `reviewTabModel.ts` | Review tab |
| `DiffPreviewCard.tsx`, `previewGeometry.ts` | Hover preview |
| `FilesTab.tsx`, `fileSession.ts`, `fileKinds.ts` | Files tab and editing sessions |
| `PathTree.tsx` | The only `@pierre/trees` wrapper, used by Review and Files |
| `FileSurface.tsx`, `EditBoundary.tsx` | Reading and editing a file (`@pierre/diffs/edit` loaded lazily) |

**Readiness.** The skeleton stays over the viewer until the first item looks final. An item is ready when there is no pool, when Pierre will never colour it (plain text, unknown extension, empty diff, over 100,000 lines counted as Pierre counts them), when its result is already cached, or when its lines carry `--diffs-token` spans. The "cold" marking (rows drawn as skeleton bars while an evicted result returns from the workers) uses the same rule, so an item is never both ready and cold.

## Review tab

Opened with `^⇧G`, from the Review card of a new tab, or from the turn's card. The first row holds the repository name (with Copy path and Reveal in Finder), the scope pill, change counters and a tool pill (word wrap, copy patch, reveal in Finder, file search, refresh, collapse/expand all, unified/split, tree). The second row shows `branch → base` with a base picker for the branch scope, otherwise branch and state.

Diffs render on the left in a single virtualized `CodeView`; patches are requested per file as the reader approaches (up to 32 files, two screens ahead) and highlighted in the pool before replacing their placeholder. The tree on the right (285 px) shows Git states, a dot on folders and a file filter. Above a threshold, the banner «Diff di grandi dimensioni: viene mostrato un file alla volta» ("large diff: one file at a time") switches to a single-file view with ‹ › navigation. Scope, file and scroll position are restored on reopen.

## Turn card and hover preview

The turn's file card shows a header with the count, the first rows and a "show N more files" link; header and rows open the Review tab on that turn. Rows come from the same `reviewStore` summary as the tab and the live pill; there is no separate inline patch renderer.

The preview opens 700 ms after the pointer enters a row, follows the row under the pointer with a 40 ms delay (keeping the old content until the new one is coloured), and closes 300 ms after leaving, on Esc, or when scrolling moves the row. It sits just above the row, 48 px wider than the card on each side, up to 480 px tall with a 40.5 px header outside the scroll area, and shows the diff with one line of context (`review.patch { context: 1 }`), up to 400 lines. It does not open while the Review tab is in front. Entering the card prefetches and highlights the first rows' patches so the preview opens already coloured.

## Files tab

`⌘P` turns the new tab in front into «Apri file» ("open file"), or brings the last Files tab forward, and focuses the tree filter (the request waits up to 1.5 s for the tab to mount: `requestFilesFilterFocus` / `onFilesFilterFocus` in `fileSession.ts`). The first file replaces «Apri file»; further files open an italic preview tab that becomes permanent on the first click in the editor, the first edit, or a double-click in the tree.

The header shows a breadcrumb path, a source/preview toggle for Markdown (preview by default up to 256 KB), a tree toggle and a split «Apri» button (installed apps, reveal in folder, open on GitHub when `review.remote` reports GitHub, Save As). The tree is resizable (200–640 px) with Git states. The editor is Pierre's, with an undo/redo pill.

Saves happen automatically 400 ms after the last edit, or immediately with `⌘S`, one write at a time per file. A write refused because the file changed on disk shows «Il file è cambiato sul disco» ("the file changed on disk") with «Ricarica» (reload) and «Sovrascrivi» (overwrite), keeping the buffer; with a clean buffer, `workspace.changed` reloads the file on its own. There is one session per (folder, file), shared by all surfaces and kept 30 s after its last user. Editing starts only once the worker-highlighted lines are in the pool's cache.

## Limits

| Operation | Limit |
| --- | --- |
| Patch per file | 4 MB, cut at a hunk boundary |
| Diff contents | 8 MB |
| Untracked files in a summary | 2,000 files, 1 MB each, 32 MB in total |
| One-file-at-a-time view | Over 150 files or 30,000 changed lines |
| File list / children of an ignored folder | 200,000 / 50,000 |
| Edit / read / save | 1 MB / 32 MB / 8 MB |
| Default Markdown preview | 256 KB |

Summaries of large or very numerous files declare the missing data rather than hiding it. New views should reuse `reviewStore`, `fileSession` and the Pierre pool.

## Saving edits when the app quits

### Recovery copies

Before handing a save to the worker, the core tries to keep the text in `unconfirmed-file-saves` (a folder owned by the user with mode 0700); the worker's confirmation deletes the copy. On the next start the window shows the project path and the leftover copy and can export it to a new file, including an incomplete copy with its problem described. If the copy fails, the worker still attempts the version-checked save and the Files tab reports the missing copy and its cause.

### The quit check

⌘Q, the Quit menu, closing the last window and macOS quit requests all go through the same check. The native shell (`apps/shell/src/quit.rs`) gives each attempt a ticket and a total budget of **15 seconds**: up to 10.5 s for the decision, 0.5 s for the Electron helper to exit and at least 4 s for the core.

1. The shell asks the helper to **freeze** every page that has registered a document: edits are blocked where they enter the editor, including in a page that opens during the check. The freeze lasts the remaining budget plus a 250 ms margin, measured on each process's monotonic clock.
2. Each page answers with a **receipt** listing its documents and revisions; the helper waits at most 1.5 s per page (`RECEIPT_WAIT_MS`). Messages `quit.inventory`, `quit.sealed` and `quit.commit` carry the inventory, the per-page confirmation and the commit of an `allow` proposal.
3. If every page confirms everything is saved, the app quits at once. Otherwise the shell shows «Cadrega non si è chiusa» ("Cadrega did not quit"), listing files and pages without confirmation, with «Apri la scheda File» (open the Files tab), «Riprova» (retry) and «Esci senza salvare» (quit without saving). Return opens the Files tab (or cancels when a page confirmation is missing), Space retries, Esc cancels.
4. Choosing «Esci senza salvare» shows at most one updated, final panel if the list changed. Consent covers the listed revisions and, explicitly, edits still in memory in pages that could not confirm. «Annulla» in either panel keeps the app open and releases every freeze.

A receipt is valid only for its ticket, the connection that issued it and the page owners it lists. Receipts are invalidated on socket change, EOF, a failed write, or when the helper process ends; a replacement helper receives the remaining time and the paths still to verify. Before composing the final report, the helper asks the core for a fresh digest of closed-tab entries (`files.savedDigest`, SHA-256 only, same path checks as the Files tab, at most two reads at a time and 1.5 s); entries whose bytes match are removed from the report.

**Sleep.** The shell samples both Mach clocks (`mach_get_times`) when issuing a ticket and checks their difference at proposal, confirmation, decision and immediately before answering AppKit. If the Mac slept in between, the old confirmation is discarded and the shell collects again with a new ticket.

**Signals and headless quit.** SIGTERM, SIGINT, SIGHUP, package checks and executable replacement during an update request a save without questions; the shell logs any files left unconfirmed and terminates. Within the helper, the only quit entry points are the «Esci da …» ("quit") item of its app menu and its ⌘Q, which send `quit.request` to the shell. The helper's local close or reload of a single page uses its own sheet with «Annulla» (Return, Esc), the explicit discard, and «Riprova il salvataggio» (Space).

«Save As» stays pending under the document name for the whole choice and write. If it completes while the editor is frozen, the Files tab explains the refusal and offers to retry with the same text. Autosaves flush revisions already accepted by the editor before the freeze.

### Limits of the quit check

- Without any reply, a clean tab may also be listed; without any registration, the shell can only say that no File tab answered.
- If the on-disk verification times out, fails, or a paired Computer does not support it, the draft stays listed even if its bytes were saved. After a successful verification another process can still replace the file.
- Final consent includes content left in an unreachable tab's memory and edits accepted after the freeze expired. Names never communicated, and an edit in transit during a navigation, can be lost.
- If the connection drops while the helper is exiting, the final list may reach only the helper's local log. A second signal terminates immediately.
- The log identifies files; recovering text depends on the saved bytes or a confirmed recovery copy. Events held only in the memory of the core or the worker can be lost.

## Tests

- `packages/workspace/src/review.test.ts`, `packages/workspace/src/files.test.ts`, `packages/core/src/review.test.ts`, and the `packages/client/src` suites matching `*review*`, `*file-session*`, `*diff-preview*`, `*code-pierre*`.
- `apps/desktop/quit-preflight.test.ts` and the Rust tests in `apps/shell/src/quit.rs` and `helper.rs` cover receipts, decisions and helper/core release.
- `scripts/shell/quit-check.mjs` (`signal`, `signal-clean`, `ordinary`, `check`, `question`, `shell-question`) runs the packaged shell with modified files and verifies saved bytes and the conflict names in the log. Physical keys, sheet focus, real sleep and executable replacement remain manual checks.
