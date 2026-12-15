# Architecture

Cadrega 3.5 is a desktop workspace in which one conversation can continue across native Codex, Claude Code, Grok, Meta Code, Antigravity and OpenCode sessions. This page describes the runtime boundaries. See [modules](modules.md) for entrypoints and extension rules and [configuration](configuration.md) for environment variables.

> **Looking for a file?** The [codebase map](codebase-map.md) says where each layer and feature lives (Rust/GPUI shell, React renderer, Electron, Node Core) and which implementation, native or web, draws each part of the window.

## Processes and platforms

| Process | Code | Role |
| --- | --- | --- |
| Native shell | `apps/shell` (Rust, GPUI) | The macOS app: window, sidebar, tabs, native timeline and composer, native overlays and notices, composer drafts, Wallet sealing in the Keychain. See [native shell](native-shell.md). |
| Core | `packages/core` (Node) | Turn admission, provider sessions, approvals, persistence workers, MCP servers for agents. |
| Electron helper | `apps/desktop` | On macOS, started on demand by the shell: web surfaces, built-in browser, Canvas rendering, sign-ins, legacy Wallet unsealing. On Windows and Linux the same code is the whole desktop app. |
| Web renderer | `apps/renderer` | React surfaces shown by the shell, and the whole UI in `pnpm dev:web`. |

The native desktop app targets macOS on Apple Silicon. On Windows and Linux an experimental thin Electron desktop runs the same core and renderer in one window, built from source, without the native shell; see [cross-platform](cross-platform.md). The core also runs headless as `cadrega-core` on macOS and Linux (x64 and arm64), reachable from a window through [Connect](connect.md). A headless core has no desktop bridges: no built-in browser, no Canvas rendering and no Wallet sealing.

## Runtime boundaries

The renderer owns drafts, navigation and bounded transcript windows. The shell and the Electron helper own native views; the core runs as a separate process. The core owns turn admission, provider sessions, approvals and service lifetimes. SQLite runs in a persistence worker; Git/files and usage scans have separate workers. See [modules](modules.md) for entrypoints and extension rules.

**What loads when.** The Core's start does not wait for code it may never use. The optional Claude Agent SDK is imported at Claude's first use, not at boot (`packages/providers/src/claude-sdk.ts`), so a Core that never runs Claude, or runs without the SDK, starts the same. The HTML and CSS parsers and the bundler that `canvas_pack` needs are imported when a canvas is first packed (`packages/core/src/canvas-pack.ts`). Workers import the [leaf modules of the contracts](modules.md#leaf-modules-of-the-contracts) instead of the whole command schema, so they do not load Zod. On macOS the shell keeps Node's compiled code per version ([native shell](native-shell.md#startup)).

## Conversation and provider identity

A conversation is independent of its provider. Each provider/account/workspace has a native session binding; A → B → A resumes A's binding. Choosing the next provider does not change the running turn. Cadrega supplies a scoped [history CLI](runtime/history.md) instead of injecting previous providers' transcripts into prompts. A failed native resume stays visible; it is not replaced silently.

Only one root run is admitted per conversation. Concurrent conversations may share a folder; there is no default global cap (`CADREGA_MAX_RUNS` can set one). They share a workspace watcher but keep independent checkpoint baselines, cancellation and approvals. Their diffs list overlapping conversations; filesystem observations are not proof of authorship.

A provider session can outlive its root turn when it owns background work. The core retains its runtime and handles continuation turns, compatible next turns, explicit Stop, provider/policy changes and shutdown. The adapter must hand ownership back explicitly. Native session semantics differ; see [events](runtime/events.md), [Grok](providers/grok.md) and [Meta Code](providers/meta.md).

## Transport and persistence

The shell and the Electron helper receive the core's randomly authenticated loopback endpoint. The core serves the renderer with CSP, validates RPC, and rejects foreign origins. Preload exposes explicit native operations for folders, browser, files, capture, login and the chat overlay. Provider credentials remain owned by their native CLIs; managed Codex profiles use isolated homes. Credentials for the person's other services are the [Wallet](features/wallet.md)'s: sealed by the desktop around the core (on macOS the native shell, with a key in the Keychain, through `apps/shell/src/wallet_bridge.rs`, where secrets sealed earlier with Electron's `safeStorage` are moved when next read; on Windows and Linux the thin desktop's `safeStorage`) and used through a loopback proxy, so no provider process holds them.

Ordinary events batch for up to 32 ms with a 128 KB target and a 4 MB pending-output cap. Replacements and terminal boundaries preserve ordering; cancellation and approvals do not queue behind text batches. Oversized production fails explicitly instead of dropping output. Slow SSE subscribers are disconnected and recover from durable projections.

A page reads the live events over an event stream or a WebSocket (`packages/core/src/live-socket.ts`). A push is serialized once for each distinct selection of events it carries, and the pages that read the same selection over a WebSocket share one encoded frame, so a broadcast costs by distinct payload, not by window. What a reader may see is still checked for each reader, and a local archive diagnosis is never reused for a remote page.

Journal events have a schema version, stable event identity, observation timestamp and turn/run context. SQLite assigns commit sequence numbers. Appending an event and updating projections is atomic; identical retries retain their original sequence, conflicting reuse fails. Equal text with different identities remains distinct. Full-text search indexes settled records; the history CLI can read committed live output too.

Indexes are additive (`CREATE INDEX IF NOT EXISTS` in `packages/persistence/src/database.ts`), so an older engine reads the same file and ignores them. Where a query only ever asks for a subset, the index is partial: running turns (`turns_running`), finished turns by end sequence (`turns_finished`), and workspace diffs by branch (`workspace_branches`, `workspace_other`). The background fold of finished turns' journals (`foldJournal`, see [events](runtime/events.md)) walks `turns_finished` with an exact `(end_seq, rowid)` cursor: each slice resumes after the last turn it handled instead of scanning from the start.

Startup marks unfinished durable runs and abandoned approvals interrupted. It reads the inventory of chats from the persistence worker a page at a time, each page with its chats' startup summaries (`startupInventory` in `packages/persistence/src/inventory.ts`), not one request per chat. It does not attribute denial to the person or pretend a provider checkpoint exists. Database migrations preserve the original journal and unknown legacy fields; projection rebuilds are maintenance/test operations, not startup work.

## Reading and streaming

SSE delivers active transcript/lane payloads only to subscribers reading them. Other chats contribute compact summaries. Selection subscribes before loading a snapshot and reconciles racing events by sequence. A content delta updates only its item subscribers, without copying or regrouping the complete transcript.

The client pages whole runs, normally retaining up to 6,000 records, with 32,768 Unicode code points shared across each item's parts. It evicts whole runs while following the tail, preserves the part being read, and reads oversized runs in bounded segments. UI rows are virtualized. See [timeline](runtime/timeline.md) for paging and final-answer selection.

The list of chats is one cell of the client, and it changes whenever any chat does. A React component therefore subscribes to the part it draws, not to the list: `useConversation(source, id)` draws again only when that chat's record changes, `useConversationSelector` only when one field of it does, `useConversationsIn` and `useConversationsWhere` only when the chats they pick do; all are built on `useCellSelector` (`apps/renderer/src/ui.tsx`). `useCell` on the whole list is for the few views that really show every chat. The native shell applies the same idea per frame: what it derives from the list is kept until the list's revision moves ([native shell](native-shell.md#sidebar)).

History credentials identify a conversation and run. Queries record the item revision, returned range and whether content was excerpted. Those receipts prove a completed query, not understanding or retained model memory. The previous native turn's end sequence is not a history-read watermark.

## Tools beyond the transcript

Browser pages retain their own native views and cookies; agent access ends with its capability. Canvas artifacts own revisioned sources and isolated visual checks; canvases, Spazio pages, widgets and media share one gallery, pins and exports ([artifacts](features/artifacts.md)). Terminal PTYs belong to the core, not to a panel or provider turn. Review/file work stays in the workspace worker. Usage and pull-request services publish compact snapshots with bounded polling and caches.

Those resources are not transcript entries. Their lifecycle, cancellation and limits belong to their services. UI state may disappear without destroying work: hiding a terminal tab does not kill its process, and closing the activity summary stops only its polling.

Forks coordinate an immutable journal prefix, provider-native checkpoints and optional Git worktree restoration through a durable operation. They never manufacture native continuity by replaying chat text. See [forks](features/forks.md).
