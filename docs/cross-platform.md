# Cross-platform: Windows and Linux *(Experimental)*

The Mac app is the native shell. On Windows and Linux the same Core, the same web renderer and the same English and Italian interface run in a thin Electron app, from an experimental package or built from source. This page says what that app is, what works and what does not, how to run, package and check it, and what it still needs before it leaves Experimental.

**Status: Experimental.** Linux (`.deb`, `.AppImage`, the headless `cadrega-core` tarball) and Windows (NSIS `Setup.exe`, portable `.zip`) packages are built from the repository with `pnpm package:installers`, and by `.github/workflows/release-desktop.yml`, which also boot-tests them and can attach them to a draft GitHub Release. The `v3.5.0` packages are offered as Experimental downloads on the [releases page](https://github.com/Vitali115/Cadrega/releases). Windows builds are unsigned unless Azure Trusted Signing credentials are configured, so SmartScreen warns. Nothing here is a generally supported distribution yet.

## Target matrix

| Platform | App | Built from | Status |
| --- | --- | --- | --- |
| macOS, Apple Silicon | Native GPUI shell, with the Electron helper on demand | `apps/shell` + `apps/desktop` (the helper) + `packages/core` + `apps/renderer` | Primary platform; see [native shell](native-shell.md) |
| Windows `x64`, `arm64` | Thin Electron app, one window | `apps/desktop` + `packages/core` + `apps/renderer` | Experimental. `x64`: NSIS `Setup.exe` and portable `.zip` from `release-desktop.yml`, unsigned by default, or from source. `arm64` is a packaging target that no workflow builds or runs. |
| Linux `x64`, `arm64` | Thin Electron app, one window; the headless Core (`cadrega-core`) | `apps/desktop` + `packages/core` + `apps/renderer` | Experimental. `.deb`, `.AppImage` and the Core tarball for both architectures from `release-desktop.yml`, or from source. `ci.yml` and `cross-platform.yml` run on `x64`. |

Six Rust crates have no macOS-only dependency: `cadrega-history`, `cadrega-core-client`, `cadrega-sidebar`, `cadrega-transcript`, `cadrega-bot-cubo` and `cadrega-i18n`. The last one's only macOS code, reading the system's languages through Core Foundation, is behind `cfg(target_os = "macos")`; elsewhere it reads `LANG`. The workflows on Linux and Windows run the tests of the first five; `cadrega-i18n` is compiled there as a dependency of `cadrega-sidebar` and `cadrega-transcript`, but its own tests are not in their lists. Of the six, the thin desktop ships and runs only `cadrega-history`; the others serve the macOS shell today. On Windows, whose C runtime reads neither zone names nor summer-time rules from `TZ`, `cadrega-sidebar` reads a `TZ` written as a POSIX rule itself (`crates/sidebar/src/calendar/zone.rs`) and otherwise takes the system zone from the C runtime.

## What the thin desktop is

Off macOS, `apps/desktop` starts standalone (`apps/desktop/standalone.ts`): it starts the Core, opens one window and shows the web renderer in it. There is no native shell, so everything the shell draws on macOS (the native timeline and composer, the notch, the native overlays) is the renderer's web version here.

- **One window.** By default the local computer and every paired one share a single window (`apps/desktop/unified-window.ts`); a paired computer's pages are embedded views with their own isolated session. «Apri in nuova finestra» opens a paired computer in a window of its own.
- **Title bar.** The page draws its own title bar and the system's minimize, maximize and close sit over its top right (Window Controls Overlay). `CADREGA_WINDOW_FRAME=native` asks for the system's own frame instead, for a Linux window manager or Wayland compositor that draws no overlay.
- **Interface language.** English and Italian, as on macOS. On first launch the window follows Electron's list of the system's preferred languages (`app.getPreferredSystemLanguages()`), and English when none of them is supported; Settings › Appearance › Interface switches the window, Electron and the Core at once, without a restart (`packages/i18n`).
- **Data folder.** `CADREGA_DATA_DIR` when set; otherwise a `Cadrega 3` folder inside the per-user application data folder Electron reports (normally `%APPDATA%` on Windows and `~/.config` on Linux).
- **Terminals.** node-pty, which uses ConPTY on Windows. The default shell there is PowerShell 7 (`pwsh.exe`) when it is on the `PATH`, then Windows PowerShell, then `COMSPEC`, then `cmd.exe`; on Linux it is `$SHELL`, else `/bin/bash`.
- **Provider CLIs on Windows.** npm, pnpm and Yarn install command-line tools as `.cmd` shims. Cadrega never runs them through `cmd.exe`: it reads the shim, accepts only the shapes those package managers write, and starts the tool's script with `node.exe` directly (`packages/providers/src/windows-shim.ts`). Any other shape is refused with an error.
- **Wallet secrets.** Sealed with Electron's `safeStorage`, which uses the operating system's secret storage. Where none is available (on Linux, also when the backend would be plain text), the Wallet refuses to keep secrets; there is no plain-text fallback.
- **Search by meaning.** The ONNX embedding models run through `onnxruntime-node` on all three systems, on the CPU by default. `CADREGA_SEMANTIC_EP` (`cpu`, `dml`, `cuda`, `auto`) opts in to a GPU and always falls back to the CPU; see [configuration](configuration.md#runtime-and-features). It needs glibc 2.28 or later on Linux and the Visual C++ 2019 runtime on Windows, and says so when they are missing. The engine built on Apple's own framework is macOS only.

### Reduced or missing

- **Process discovery on Windows.** Processes and listening ports are read with PowerShell and `netstat`. Windows gives no reading of another process's environment, so a server that an agent started outside a managed terminal is not shown, leftover processes are not reported, and a provider's process tree is not swept after it ends.
- **The voice pill** is created but never shown off macOS, unless `CADREGA_PILL=1`: anchored at the top right, it would sit over the window's own controls.
- **The headless Core package** (`pnpm package:core`, `scripts/install-core.sh`) is built for `darwin-arm64`, `linux-x64` and `linux-arm64`. There is no Windows target.
- **macOS-only parts**: the native shell and everything listed under it in [native shell](native-shell.md), Keychain sealing, and the image viewer's list of applications for a file (elsewhere a file opens with its default application only). «Apri con» for a chat's folder does work on Windows and Linux, with its own list of editors and terminals (`apps/desktop/openers.ts`).

## Running and packaging from source

`pnpm dev:desktop:standalone` runs on Windows or Linux and refuses to run on macOS, where the desktop is the native app. `pnpm package:desktop` packages only Windows and Linux targets: run on one of them it packages for that machine; on macOS it must be given `--os linux|win32` and stages a folder for that target.

```sh
pnpm install --frozen-lockfile
pnpm dev:desktop:standalone            # build, then start Electron on a temporary data folder, removed afterwards
pnpm dev:desktop:standalone --no-build --keep-data --native-frame
pnpm package:desktop --build           # build, then assemble out/desktop/cadrega-desktop-<os>-<arch>/
pnpm package:installers                # wrap the payload + Electron into Linux (.deb, .AppImage) or Windows (NSIS Setup.exe, .zip)
```

`scripts/package-desktop.mjs` assembles Electron's app folder for one target (`linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`): the built Core, Connect, desktop bundles and renderer, the Node modules they load laid out flat, a launcher (`bin/cadrega` or `bin/cadrega.cmd`) and `desktop-manifest.json`, which records the target, the versions, the native files and every file's SHA-256.

- The launcher needs an Electron runtime: `CADREGA_ELECTRON`, or `electron` on the `PATH`.
- Run on the target itself, every native file is present and checked. Run for another target (`--os`, `--arch`), what was installed for this machine is left out and the missing files are named; the result is refused unless `--allow-incomplete`.
- The optional Claude Agent SDK is never part of it.

### Installers and Windows Azure Trusted Signing

`scripts/package-installers.mjs` wraps the audited payload from `scripts/package-desktop.mjs` together with `node_modules/electron/dist` (`asar: false`, so forked Core, Connect, `cadrega-history`, `node-pty` and `onnxruntime-node` load natively) and writes `out/release/SHA256SUMS`:

- **Linux (`--formats deb,appimage`):**
  - `Cadrega-3-<version>-linux-<amd64|arm64>.deb` built natively with `dpkg-deb --root-owner-group`: installs to `/opt/cadrega-3`, links `/usr/bin/cadrega-3`, installs desktop entry + `hicolor` icons from `apps/desktop/resources/desktop/`, sets `chrome-sandbox` `4755`, declares Ubuntu 24.04 `t64` / Debian dual `Depends`, and ships `/etc/apparmor.d/cadrega-3` so Chromium's userns sandbox runs on Ubuntu 24.04 without `--no-sandbox`.
  - `Cadrega-3-<version>-linux-<x64|arm64>.AppImage` built with `mksquashfs` and the immutable `AppImage/type2-runtime` (`20251108`, verified by SHA-256). Its `AppRun` forwards `ELECTRON_RUN_AS_NODE=1` untouched and only falls back to `--no-sandbox` when Ubuntu 24.04 AppArmor blocks unprivileged user namespaces on FUSE mounts.
- **Windows (`--formats nsis,zip`):**
  - Patches `Cadrega 3.exe` with `apps/desktop/resources/desktop/icon.ico` and PE version metadata using immutable `electron/rcedit` `v2.0.0` (verified by SHA-256), compiles the per-user NSIS installer `scripts/desktop/installer.nsi` into `Cadrega-3-<version>-win32-<arch>-Setup.exe`, and archives `Cadrega-3-<version>-win32-<arch>.zip`.
  - **Azure Trusted Signing (opt-in):** pass `--sign-windows` (or `CADREGA_WIN_SIGN=1`, or `-f sign_windows=true` in `release-desktop.yml`) to sign `Cadrega 3.exe`, `cadrega-history.exe`, native `.node`/`.dll`/`.exe` addons, the NSIS `Uninstall.exe` (`!uninstfinalize`) and the final `Setup.exe` via `scripts/desktop/sign-windows.ps1` and verify every file with `signtool verify /pa`. Required GitHub repository variables: `AZURE_SIGN_ENDPOINT`, `AZURE_SIGN_ACCOUNT`, `AZURE_SIGN_CERT_PROFILE`; required OIDC secrets: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`.

## Checks

### GitHub Actions workflows

Three workflows are defined in `.github/workflows`. This page describes what they run; it does not record their results. The state of a given commit is in the repository's Actions tab.

`ci.yml` runs on every push and pull request. Its `rust-portable` job tests five of the six portable crates (all but `cadrega-i18n`) on `ubuntu-latest` and `windows-latest`; the rest is described in [verification](verification.md#continuous-integration).

`cross-platform.yml` runs when started by hand (`workflow_dispatch`), on pull requests that touch the ported parts (`packages/**`, `apps/desktop/**`, `apps/renderer/**`, `crates/**`, `scripts/**`, `package.json`, the lockfiles and the workflow itself) and on pushes to the branch patterns the workflow lists.

`release-desktop.yml` runs by hand (`workflow_dispatch`) to build and smoke-test the Linux (`x64` on `ubuntu-latest`, `arm64` on `ubuntu-24.04-arm`) and Windows (`x64` on `windows-latest`) installers, merge one unified `SHA256SUMS`, and optionally sign Windows with Azure Trusted Signing (`-f sign_windows=true`) or attach the bundle to a draft GitHub Release (`-f publish_release=true -f tag_name=...`). Each Linux job builds `cadrega-history` and runs it against a stand-in Core, installs its `.deb` on the runner and boots the installed app, then boots the `.AppImage`; the Windows job unpacks its `.zip` and boots `Cadrega 3.exe`. Each boot is `scripts/ops/electron-smoke.mjs --packaged`, under `xvfb-run` on Linux. `Setup.exe` itself is built but not run.

| Job | Runner | Checks |
| --- | --- | --- |
| `core-windows` | `windows-latest` | `pnpm typecheck:core`, `pnpm build:core`, the portable Vitest suite, `pnpm build`, the headless Core smoke. The whole core, terminal, connect, semantic and providers suites also run, but only for information: their failures never fail the run. |
| `rust-portable-windows` | `windows-latest` | `cargo test` of five of the six portable crates (all but `cadrega-i18n`), a release build of `cadrega-history`, and `cadrega-history.exe` against a stand-in Core (`scripts/ops/history-smoke.mjs`) |
| `thin-desktop-smoke` | `ubuntu-latest`, `windows-latest` | `pnpm build`, `scripts/package-desktop.mjs`, the headless Core smoke, and the Electron boot smoke: the app's window loads the Core's page, it quits, and nothing is left behind (under `xvfb-run` on Linux). The packaged folder is assembled and its native files are checked, but it is not started: the boot smoke runs Electron on the checkout's own build, with `--no-sandbox` on Linux. |

```sh
gh workflow run cross-platform.yml --ref <branch>                        # by hand
gh workflow run cross-platform.yml --ref <branch> -f broad_tests=false   # without the informational suites
gh run list --workflow cross-platform.yml --limit 5
gh run watch <run-id> --exit-status
gh run view <run-id> --log-failed
```

GitHub dispatches by hand only workflows that exist on the repository's default branch.

Two settings keep Windows runs faithful and fast:

- `git config --global core.autocrlf false` before the checkout. Fixtures compare bytes, and the runner's Git would otherwise write CRLF.
- `pnpm_config_verify_deps_before_run=false`. After an `--ignore-scripts` install, pnpm 11 would otherwise install again before each `pnpm <script>`, with every lifecycle script.

### The same checks by hand

On a Windows or Linux machine with Node 24.13.0, pnpm 11 and Rust stable:

```sh
pnpm install --frozen-lockfile
pnpm typecheck:core && pnpm build:core
pnpm vitest run packages/core/src/cli.test.ts packages/connect/src/computer-locks.test.ts \
  packages/connect/src/channel.test.ts packages/terminal/src/output.test.ts packages/workspace packages/semantic
pnpm build
node scripts/ops/core-smoke.mjs        # an isolated demo Core: HTTP, SSE, stop, no processes left
node scripts/ops/electron-smoke.mjs    # the Electron boot smoke; on Linux without a display: xvfb-run -a node …
cargo test --locked -p cadrega-history -p cadrega-core-client -p cadrega-sidebar -p cadrega-transcript -p cadrega-bot-cubo -p cadrega-i18n
```

`scripts/ops/core-smoke.mjs` starts a demo Core on data, home and temporary folders of its own. It checks that `GET /` answers with the renderer's page, that `GET /events` answers 401 without the token and opens the event stream with it, that `bootstrap` answers over `/rpc`, and that the Core stops and leaves no process behind. On Linux and macOS it must exit 0 on `SIGTERM` with nothing left in its process group; on Windows, which has no `SIGTERM`, it is terminated and no process naming its folders may remain.

On Linux the Electron smoke needs a display server and Chromium's libraries. On Ubuntu 24.04:

```sh
sudo apt-get install -y --no-install-recommends xvfb xauth libgtk-3-0t64 libnss3 libasound2t64 libgbm1 libxss1
```

From a Mac, `scripts/ops/linux-smoke.sh` runs the Node steps above (the install, `typecheck:core`, `build:core`, the portable Vitest suite, `pnpm build`, the Core smoke and, where `xvfb-run` and Chromium's libraries are present, the Electron smoke) inside an [OrbStack](https://orbstack.dev) Linux machine, on a copy of the checkout's own files, and removes the copy afterwards. It does not run `cargo test` or the packaging. It is a convenience for Mac developers, not a requirement:

```sh
scripts/ops/linux-smoke.sh                           # the checkout the script is in, in the machine «cadrega-linux»
scripts/ops/linux-smoke.sh /path/to/checkout --machine <name>
scripts/ops/linux-smoke.sh --tracked-only            # copy only the files Git tracks
scripts/ops/linux-smoke.sh --electron on             # require the Electron smoke instead of skipping it without a display
```

The machine needs Node 24.13.0 and pnpm 11.7.0. The Mac's `node_modules`, which holds macOS binaries, is never used or touched.

## Known gaps

- The whole `packages/core`, `terminal`, `connect`, `semantic` and `providers` suites gate nothing off macOS: on Windows they run for information only, and no workflow runs them on Linux. Only the portable subset must pass. On Linux that subset runs in `ci.yml` without `packages/semantic`, which only the Windows job and the recipe above include.
- The test shield (`check-core.cjs`) needs `process.getuid`, so on Windows the Core smoke runs the demo Core unshielded, though still on folders of its own.
- No workflow runs on Windows `arm64`. Linux `arm64` is covered by `release-desktop.yml` (`ubuntu-24.04-arm`).
- `cadrega-i18n`'s own tests run in no workflow on Linux or Windows; only the recipe above includes them.
- The Windows installer (`Setup.exe`) is built but not installed by any workflow; the packaged boot smoke runs the portable `.zip`.
- Nothing has been verified on physical GPU hardware; see the last section.

## Before Windows and Linux leave Experimental

These are the requirements a release must meet, on the release commit, before the Windows and Linux packages can be called supported:

- [ ] `ci.yml`, `cross-platform.yml` and `release-desktop.yml` green, with all jobs and packaged boot smokes passing.
- [ ] `cargo test --locked` of the six portable crates passes, and `cadrega-history` / `cadrega-history.exe` is in each target package and runs (`scripts/ops/history-smoke.mjs <path>`).
- [ ] The package's native addons (node-pty, onnxruntime-node) are the ones for Electron's ABI and the target architecture. Check with `file` or `dumpbin /headers`.
- [x] Installer packaging is configured (`scripts/package-installers.mjs`, `scripts/desktop/installer.nsi`, `.github/workflows/release-desktop.yml`) directly over `scripts/package-desktop.mjs`'s audited folder.
- [ ] Windows: the installer and executables are Authenticode-signed via Azure Trusted Signing (`scripts/desktop/sign-windows.ps1`, `signtool verify /pa /v`), their properties show the version, and SmartScreen and Defender raise nothing on a clean account.
- [ ] Linux: the package installs on a clean Ubuntu 24.04 `x64` and a Debian-based `arm64`. The app starts without `--no-sandbox` (setuid `chrome-sandbox`, or user namespaces allowed by AppArmor).
- [ ] First launch on a clean user account: the data folder is created where this page says, the interface follows the system's language (English when it is neither English nor Italian), a second launch focuses the first window, and, started with `CADREGA_DEMO=1`, the diagnostic provider answers a turn.
- [ ] The terminal tab runs a shell (PowerShell and `cmd` on Windows, the login shell on Linux) and resizes.
- [ ] Quitting leaves no app, `electron` or `node` processes, and a restart reopens the chats.
- [ ] Without the Visual C++ 2019 runtime, search by meaning says so (`packages/semantic/src/engines.ts`) instead of failing silently.

## GPU acceleration, on physical Windows hardware

Not verified yet. On a Windows `x64` PC with a discrete GPU:

- [ ] **Baseline.** The GPU's driver is current and `dxdiag` shows DirectX 12 on that adapter. On a hybrid laptop, set the app to «High performance» in Settings › System › Display › Graphics.
- [ ] **Chromium WebGPU** (the Bot Cubo player asks for `requestAdapter({ powerPreference: "high-performance" })`). In the app window's DevTools, `(await navigator.gpu.requestAdapter({ powerPreference: "high-performance" })).info` names the discrete GPU's vendor, and the faces animate without falling back.
- [ ] **ONNX: DirectML and CUDA.** Search by meaning runs on the CPU by default; `CADREGA_SEMANTIC_EP=dml|cuda|auto` opts in (`packages/semantic/src/execution-providers.ts`). Confirm that the shipped onnxruntime-node build includes the provider, compare indexing time on CPU and GPU with the same model, and check that results match within tolerance.
- [ ] **Steady state.** Ten minutes of animation, then quitting, return the GPU memory and leave no process holding the device.
