# Verification

Run checks against the source revision being reviewed. Past screenshots, counts and measurements are not evidence for a new build. Generated reports live under `.test-data/reports` or a script's isolated run directory; include the relevant results and limitations in the PR.

## Routine gate

```sh
pnpm check
```

This runs strict TypeScript checking, Vitest, the browser fixture server tests, a production build and `scripts/smoke-runtime.mjs`. The runtime smoke exercises seven concurrent diagnostic turns in one folder, scoped SSE, cancellation, hard-restart recovery and paged history. It disables usage, pull-request lookups and desktop browser IPC so it also runs correctly from a shell inside Cadrega. It uses simulated provider output with real core, workers, HTTP and persistence.

Captured native frames replayed by `normalization.test.ts` live in `packages/providers/src/fixtures/agents`. They are required fixtures, not generated reports. Their tests compare live, reopened and rebuilt projections.

## Interface strings and stylesheets

`pnpm check` does not include these two; run them when a change touches interface text or the renderer's stylesheets.

```sh
pnpm check:i18n            # English and Italian catalogs: same keys and placeholders; every static call resolved
pnpm check:i18n --leaks    # also lists lines that may still hold untranslated Italian (advisory, never fails)
pnpm check:css-order       # builds the renderer and checks the stylesheet order Vite produces
```

`pnpm check:i18n` (`scripts/check-i18n.mjs`) reads the seven namespaces in `packages/i18n/locales/{en,it}/`, fails on a key, a placeholder or a namespace present in one locale and not the other, and resolves every static `t`, `tf`, `tPlural` and `t_plural` call in `apps/`, `packages/` and `crates/` against the catalog. A Rust call may only use the `common` and `shell` namespaces, the ones `crates/i18n` embeds. It prints the number of locales, namespaces, keys, calls and errors. No workflow runs these checks yet.

## Rust checks

```sh
cargo test --locked -p cadrega-history -p cadrega-core-client -p cadrega-sidebar -p cadrega-transcript -p cadrega-bot-cubo -p cadrega-i18n
cargo check --locked -p cadrega-shell --tests     # macOS only
cargo test --locked -p cadrega-shell              # macOS only, including the 120 Hz motion trajectories
```

The six crates beside the shell have no macOS-only dependency (`cadrega-i18n` reads the system's languages through Core Foundation on macOS only, behind `cfg`). The workflows below test the first five on Linux and Windows; `cadrega-i18n` is compiled there as a dependency of `cadrega-sidebar` and `cadrega-transcript`, but its own tests run only locally. The shell (`apps/shell`) requires macOS and the Xcode Command Line Tools; its motion tests (`apps/shell/src/chrome_motion/trajectory.rs`) fly every sidebar and rail animation at 120 Hz ([native shell](native-shell.md#frame-cost-and-motion)).

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request:

- **core** (Ubuntu and macOS): `pnpm typecheck:core`, `pnpm build:core`, a core/Connect/terminal/workspace subset of Vitest, the browser fixture tests, and a check that the native Bot Cubo references still match the web engine;
- **package-smoke** (Ubuntu and macOS): `pnpm package:core` and its tests;
- **rust-portable** (Ubuntu and Windows): the tests of `cadrega-history`, `cadrega-core-client`, `cadrega-sidebar`, `cadrega-transcript` and `cadrega-bot-cubo`;
- **shell-check** (macOS): `cargo check` of the shell, only when Rust, shell or vendored sources changed;
- **oss-audit** (Ubuntu): the tests of the public snapshot's audit (`scripts/export-oss-snapshot.test.mjs`: links and anchors of the root documents, private paths and identifiers, forbidden folders), the process-start guard (`scripts/check-shell.test.mjs`), and whitespace and final newlines across the tree.

`.github/workflows/cross-platform.yml` covers the Windows and Linux port: the portable core on Windows, the portable crates and `cadrega-history.exe`, and a boot smoke of the thin Electron desktop on Ubuntu and Windows. It runs by hand and on pull requests that touch the ported parts; [cross-platform](cross-platform.md#github-actions-workflows) lists its jobs.

`.github/workflows/release-desktop.yml` runs by hand. It builds the experimental Linux (`.deb`, `.AppImage`, Core tarball; `x64` and `arm64`) and Windows (`Setup.exe`, `.zip`; `x64`) packages, boots the installed or unpacked app, and writes one `SHA256SUMS` ([cross-platform](cross-platform.md#installers-and-windows-azure-trusted-signing)).

These files say what is checked automatically, not that a given commit passed: look at the repository's Actions tab for that. The full `pnpm check`, `pnpm check:i18n`, `pnpm check:css-order`, the shell's own tests, the macOS bundle check, the macOS Electron smokes and native-account checks are not run in CI; run them locally before submitting changes that touch those areas.

## Focused checks

Build first when a command uses `dist`.

| Command | Coverage |
| --- | --- |
| `pnpm smoke:terminal` | Real PTY input, UI mount/unmount, reload, per-chat isolation and a 60-second HTTP server soak |
| `pnpm stress:switch` | Chat and tab switching under load in the real app (long chats, many tabs, real pages): swipes, bursts, two-finger gestures, the Panoramica, interrupted and crossing moves. Fails on leftover state (styles on the wrong tab, wrong canvas, lost keyboard focus). Reports compositor and main-thread frames, latency, React commits, layout, mounted tabs and memory. `--live` streams turns in every chat; `--dist` compares builds; `--trace` and `--profile` (build with `CADREGA_BUILD_READABLE=1`) analyse one scenario; `--hold` keeps the window open; `--visible` shows it |
| `pnpm check:long-timeline` | Wheel scrolling across main/floating chats, Bot history, subagent lane and a long live turn |
| `pnpm smoke:browser` | Real Electron pages, semantics, input, screenshots, popup and capability lifetime |
| `node scripts/smoke-canvas.mjs` | Real MCP and Electron render/inspect/test, packaging and cancellation |
| `node scripts/smoke-tabs.mjs` | Workspace tab controls, view changes, popovers and native page integration |
| `pnpm benchmark` | Synthetic event throughput and retained client data; not UI FPS |
| `pnpm benchmark:workspace` | Git checkpoints, shared watchers and workspace comparisons |
| `CADREGA_NATIVE_SMOKE=1 pnpm smoke:antigravity --install` | Explicit official ACP download, integrity checks and native handshake in a disposable profile; no account or model request |
| `node scripts/ops/core-smoke.mjs` | An isolated demo core on any platform: the renderer's page, the event stream with and without its token, `bootstrap`, a clean stop with no processes left |
| `node scripts/ops/electron-smoke.mjs` | The thin Electron desktop on Windows or Linux: its window loads the core's page, it quits, nothing is left behind. `--packaged --electron <app>` boots an installed or unpacked package instead |
| `node scripts/shell/bundle.mjs --zip --check` | macOS: builds and signs the app, archives it, and runs `scripts/shell/bundle-check.mjs` on the archive: one app and one helper, `codesign --verify --deep --strict`, no path of the building Mac inside, dist byte for byte, the packaged Connect broker, then headless launches of the packaged app on isolated folders that must leave nothing in the real home. It prints how many checks hold |

Interactive diagnostic previews are available through `scripts/preview-activities.mjs` and `scripts/preview-parity.mjs`; they use simulated data. Stop their processes when finished.

## Native account checks

These consume existing provider accounts and are opt-in. Their success is separate from deterministic tests. Use fresh data/workspace directories; do not point fixtures at daily conversation databases.

```sh
CADREGA_NATIVE_SMOKE=1 pnpm smoke:native
CADREGA_NATIVE_SMOKE=1 pnpm smoke:fork
CADREGA_NATIVE_SMOKE=1 node scripts/smoke-fork-destinations.mjs
CADREGA_NATIVE_SMOKE=1 pnpm smoke:terminal-native
CADREGA_NATIVE_SMOKE=1 pnpm smoke:grok
CADREGA_NATIVE_SMOKE=1 pnpm smoke:meta
```

Environment variables used below are described in [configuration](configuration.md). Account routing has `pnpm smoke:accounts` (simulated Codex protocol) and `CADREGA_NATIVE_ACCOUNT_SMOKE=1 pnpm smoke:accounts-native` (two connected ChatGPT accounts). Browser checks can opt into provider runs through `CADREGA_BROWSER_PROVIDER`; consult [Grok](providers/grok.md), [Meta Code](providers/meta.md) and [Mistral Vibe](providers/mistral.md) (`CADREGA_NATIVE_SMOKE=1 pnpm smoke:mistral` runs eight live probes of the adapter, the catalog and the fork). Canvas's multi-provider suites are in `scripts/canvas-live.mjs`; they use native accounts when explicitly enabled.

## Product limits

- The native desktop app targets macOS on Apple Silicon; the headless core also runs on Linux. The thin Electron desktop on Windows and Linux is Experimental: its packages are built and boot-tested on CI runners, Windows builds are unsigned by default, and nothing has been verified on physical GPU hardware ([cross-platform](cross-platform.md)). On Windows, process and port discovery is reduced: a server an agent started outside a managed terminal is not shown.
- The interface is in English and Italian; a system in another language gets English. The native notch and overlays are not exposed to VoiceOver yet.
- An installed external app's local `stdio` servers run with the user's permissions, without an operating-system sandbox; only its page is sandboxed.
- Packaging, Developer ID signing and notarization (`bundle.mjs --notarize <profile>`) are covered in [native shell](native-shell.md#building-and-signing); a notarized build needs the shipper's own Apple Developer account.
- Sidebar bootstrap loads the latest 1,000 conversations; transcript history is cursor-paged.
- Unsent drafts and follow-up queues survive navigation, not a full restart. Stashed prompts are persisted.
- Native provider capabilities differ; unsupported requests fail visibly. See the provider-specific docs instead of assuming full protocol parity.
- Canvas source/evidence and uploaded attachment retention have no automatic garbage collection.
- Headless/runtime measurements do not establish rendering quality, input latency or long-term resource stability. Report which of these was actually tested.
