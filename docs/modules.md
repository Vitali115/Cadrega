# Adding modules

Add features at the boundary that owns their state and lifetime. The modules below are implemented; prefer their existing services to a second path for the same operation.

This page says who owns what. For where the files are, which process runs them and which implementation, native or web, draws each part of the window, see the [codebase map](codebase-map.md).

| Module | Owns | Must not own |
| --- | --- | --- |
| `packages/contracts` | Commands, normalized events, transport types, limits | Provider SDKs, databases, React |
| `packages/providers` | Native protocols, session resume, partial tool/text events, approval callbacks, child cleanup | Conversation storage or UI state |
| `packages/workspace` | Environment identity, Git checkpoints, live filesystem diff and worktree restore in a worker | React, provider history, SQLite queries |
| `packages/core` | Admission, turn identity, cancellation, event batching, scoped history broker, the `cadrega-core` CLI | React, synchronous database calls |
| `packages/core/src/bots*` | Bot profiles, message routing and MCP; the engine coordinates turns and inboxes ([bots](features/bots.md)) | Avatar rendering or model-specific UI |
| `packages/core/src/orchestra*` | Started chats, scores, budgets, delivery and durable goals ([Orchestra](features/orchestra.md)) | Provider protocols |
| `packages/core/src/jobs.ts`, `delegations.ts` | Jobs entrusted to and received from paired computers ([Connect](connect.md)) | The transport, which is `packages/connect` |
| `packages/core/src/usage` | Limits and tokens per provider account: reads through each CLI, live updates, the transcript index in its worker, `usage.*` commands and pushes ([usage](providers/usage.md)) | Credentials, provider protocols beyond the reads in `packages/providers/src/usage.ts` |
| `packages/core/src/pull-requests` | Each chat's GitHub pull requests, from the branches its turns worked on and the links its agent registers through the `cadrega_pull_requests` MCP tools: `gh` lookups, a sweep with a per-minute budget and a pause on rate limits, last known state on disk, `pullRequests.*` commands and pushes ([pull requests](features/pull-requests.md)) | Writes to GitHub, credentials (`gh` keeps its own), the pull request view |
| `packages/core/src/wallet` | MCP connections and their sign-ins ([Wallet](features/wallet.md)): sealed store, OAuth, the loopback proxy provider sessions go through with its tool policy, local stdio servers, `wallet.*` commands and pushes | Provider protocols, agent tools that read or add a credential |
| `packages/core/src/apps` | The MCP Apps host's core side: enabled apps, packages and their immutable versions, gates for agent-made apps, `apps.*` commands | Sign-ins, which stay in the Wallet; the page frame, which is the renderer's |
| `packages/core/src/canvas*` | Canvas artifact folders, config validation, the `cadrega_canvas` MCP tools and live pushes ([Canvas](features/canvas.md)) | Rendering, provider SDKs |
| `packages/core/src/artifact-pins.ts`, `packages/contracts/src/artifact-*.ts` | What canvases, Spazio pages, widgets and media share: references attached to messages, pins of widgets and media, the `artifacts.*` commands ([artifacts](features/artifacts.md)) | The artifacts themselves, which stay with their own stores |
| `packages/browser` | Scoped browser MCP, core/desktop access bridge and capability lifetime ([browser](features/browser.md)) | Provider protocols or transcript storage |
| `packages/terminal` | Core-owned PTYs, bounded output, per-conversation process discovery and stop, scoped agent CLI ([terminal](features/terminal.md)) | Transcript persistence, provider protocols, renderer lifetime |
| `packages/connect` | Connect identity, trust list, TLS channel, host, client, pairing, broker ([Connect](connect.md)) | Conversation state, provider credentials |
| `packages/persistence` | SQLite migrations, atomic journal/projections, FTS, paged reads, restart recovery | Provider processes or window lifecycle |
| `packages/client` | Active transcript window, per-item subscriptions, reconnect/snapshot reconciliation | Full transcript loading or tool execution |
| `packages/history-cli`, `crates/history-cli` | The scoped `cadrega-history` CLI agents use to read conversation history ([history](runtime/history.md)) | Writes of any kind |
| `packages/semantic` | Meaning-based search embeddings in a worker: ONNX models through `onnxruntime-node` on macOS, Windows and Linux, and the engine built into macOS there only | Transcript storage |
| `apps/renderer` | Web composer, virtual timelines, workspace tabs, Bot views, Settings, Wallet and Canvas UI | Node access, credentials, SDK orchestration |
| `apps/renderer/src/store` | Settings › App (the App Store: discover, install, update and open apps, `store/apps/`), kept apart from Settings › Connect (the Wallet's cards, `WalletScreen.tsx`). Agents see an app's MCP server as `app_<slug>` and a Wallet service as `wallet_<slug>` (`packages/contracts/src/wallet.ts`) | App packages and versions, which are `packages/core/src/apps`; credentials, which are the Wallet's |
| `apps/desktop` | Electron: native browser, Canvas rendering, file actions, sign-ins. On macOS it is the native shell's helper ([native shell](native-shell.md)); on Windows and Linux it is the whole thin desktop ([cross-platform](cross-platform.md)) | Event normalization or database queries |
| `apps/shell` | The Rust/GPUI desktop app: window, sidebar, tabs, native timeline and composer, gestures ([native shell](native-shell.md)) | Turn admission, provider protocols |
| `crates/core-client`, `crates/transcript`, `crates/sidebar` | Rust client of the core, transcript and sidebar models shared by the shell | UI rendering |
| `crates/bot-cubo` | `cadrega-bot-cubo`: portable animation and projection of the Bot Cubo faces, with no external dependencies, used by the shell; checked in CI against the web engine's references (`crates/bot-cubo/tests`) | Windows, GPU or UI state: the shell places and shows the frames it returns |
| `crates/connect-ios`, `apps/ios` | The iOS client and its Rust Connect bridge (Early Access; see `apps/ios/README.md`) | Running agents |
| `services/relay` | The Connect relay (Cloudflare Worker or Node), see `services/relay/DEPLOY.md` | Content: it forwards sealed bytes only |

## Leaf modules of the contracts

`packages/contracts/src/index.ts` defines every command schema, so importing it loads Zod and the whole schema graph. A worker or a command-line entry that needs only a constant, a type or a plain helper imports the module that defines it instead, by its relative path:

| Leaf module | Holds | Imported directly by |
| --- | --- | --- |
| `packages/contracts/src/file-limits.ts` | `MAX_EDITABLE_FILE_BYTES`, `MAX_READ_FILE_BYTES` | The workspace worker (`packages/workspace/src/files.ts`) |
| `packages/contracts/src/machine.ts` | `MACHINE_KINDS`, `MachineKind`: what kind of computer a Core runs on | Connect (`packages/connect/src/core-file.ts`) |
| `packages/contracts/src/semantic-engines.ts` | The catalog of search-by-meaning engines (`SEMANTIC_ENGINES`, `semanticEngine`) | The semantic worker (`packages/semantic/src/worker.ts`) |
| `packages/contracts/src/chat-record.ts` | Accessors of a chat's stored record shared by the journal and the wire: `instanceId`, `launchOf`, `readStateOf`, `JOB_ASKER_TITLE_PREFIX` | The persistence worker (`packages/persistence/src/database.ts`, `packages/persistence/src/inventory.ts`) |

The rules that keep them leaves:

- A leaf module imports no Zod, and nothing that does; a type-only import is fine. Adding a schema to one puts Zod back into every worker bundle that imports it.
- The names stay exported where they were (`index.ts`, `accounts.ts`, `continuity.ts`, `delegation.ts`, `review.ts` and `semantic.ts` re-export them), so code that imports `@cadrega/contracts` does not change.
- Moving a name between contract files changes the wire fingerprint's sources without changing what crosses. Record the new fingerprint in `packages/contracts/src/wire-compat.json` with the reason, as the split itself did.

Other contract modules without schemas (`activity.ts`, `visual.ts`, `wire.ts`, among others) can be imported the same way. In the renderer and in the Core proper, importing `@cadrega/contracts` remains the normal path.

## Loading on demand

Two imports are deliberately lazy; keep them so.

- **The Claude Agent SDK** is loaded only through `packages/providers/src/claude-sdk.ts`, by a guarded dynamic `import()` at Claude's first use. Never import `@anthropic-ai/claude-agent-sdk` statically, and do not await it at module top level: either would make every start pay for it, and would stop a Core without the optional package from starting. `claudeSdk()` and `claudeSdkAvailable()` wait for the one load; `loadedClaudeSdk()` is for code that cannot wait and runs after something awaited it.
- **Canvas packing** (`packages/core/src/canvas-pack.ts`) imports its HTML and CSS parsers and esbuild when a canvas is first packed.

A new heavy dependency used by one feature should follow the same pattern: import it inside the function that needs it, once, and cache the promise.

## Subscribing in the renderer

Subscribe a component to the smallest part of the client's state that it draws. The list of chats changes whenever any chat does, so `useCell(client.conversations)` makes a component draw again on every chat's every change. Use the selectors in `apps/renderer/src/ui.tsx` instead:

| Hook | Draws again when |
| --- | --- |
| `useConversation(source, id)` | That chat's record changes |
| `useConversationSelector(source, id, select, equal?)` | The selected part of that chat changes |
| `useConversationsIn(source, ids, members?)` | One of those chats changes |
| `useConversationsWhere(source, keep)` | The list the predicate keeps changes |
| `useConversationTitles(source)` | A title changes, or a chat comes or goes |
| `useCellSelector(cell, select, equal?)` | What `select` picks from any cell changes (the hook the others are built on) |

`apps/renderer/src/test/uiSelectors.test.ts` counts renders to hold these guarantees. A new subscriber to the whole list should have a reason.

## Providers and services

For a provider, implement `Adapter(ProviderContext)`. Emit through `TurnEmitter`, bind its native session id and reported model, preserve native item/message references and report native turn/checkpoint identity through `nativeTurn`. Honor `signal`, route approvals through `approve`, and release child processes in `finally` unless ownership is explicitly handed to the core as a retained session runtime. The core owns logical turn IDs and session binding generations; adapters must not fabricate a fork cursor or silently replace a failed resume. Add the provider identifier and registry entry explicitly. Verify partial input/output, final-result deduplication, interruption, failed spawn, and native resume independently of the UI. Do not feed a previous provider's transcript to the new provider.

Keep protocol normalization in a separate stateful class with deterministic fixtures. The [OpenCode](providers/opencode.md) adapter is the most recent example of this split: the wire client, the session, the protocol helpers and the normalizer are separate files. Use `start` once per stable source identity, `update` for activity/native/lane metadata, `partDelta` for genuine increments and `snapshot` for authoritative content. Input, output, progress and diff require distinct part IDs; `final` is the compatibility shorthand for the primary body only. End activities with `complete`, then call `seal` in the adapter's terminal cleanup. A block stop or a spawn acknowledgement is not necessarily a terminal result. Preserve parent item, canonical agent and activation IDs. Do not use text equality as event identity. Test the adapter through persistence and client projections so live, reopened and rebuilt timelines agree; `packages/providers/src/normalization.test.ts` provides that harness. See the [current coverage matrix](runtime/events.md#provider-coverage) before adding a provider-specific UI branch.

Terminal, browser, Git and file access already have services. Extend their namespaced contracts and explicit startup, cancellation and disposal rather than adding a parallel route. Long-lived resources need their own identifiers and bounded subscriptions; they must not be folded into the conversation message store. CPU-heavy indexing or diff computation belongs in a worker or sidecar. A Rust sidecar can implement that same boundary when profiling demonstrates the need; the renderer and conversation identity should not change.

Keep diagnostic adapters visibly separate from real providers. Add deterministic failure fixtures before integrating a new native transport. Extend `pnpm check` with the module's lifecycle and recovery checks; native account tests remain opt-in.

For context usage, call `TurnEmitter.observeContext` with the parent session's current observation, never lifetime usage or summed child-agent usage. Keep model capacity and compaction threshold separate, leave missing fields unknown, and map only non-overlapping category definitions. Root compaction activities invalidate the prior observation. A provider with a live context control API may register a bounded reader through `registerContextReader`; it must unregister on teardown and reject stale async observations. The `context.refresh` command only uses existing processes. The shared session projection and renderer consume the contract without provider-specific JSX. See [context](runtime/context.md).

Fork integration: `packages/core/src/forks.ts` owns the durable operation, `persistence` replays the immutable journal prefix, `packages/providers/src/fork*` creates independent native identities, and `workspace` restores files. Never replace a failed native fork with transcript injection. See [forks](features/forks.md).
