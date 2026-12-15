# Native shell

The Cadrega desktop app is a native macOS application written in Rust with [GPUI](https://gpui.rs/), which draws every frame on the GPU through Apple Metal (GPUI 0.2.2, vendored with the patches described in `vendor/CADREGA.md`). The shell (`apps/shell`) owns the process the user sees: the window, the menu bar, the Dock icon, the sidebar, the tab strip, panels, dividers, gestures and the Panoramica. Web content that is best kept on the web (the bodies of Canvas, Spazio, Files, Review, Terminal and Settings, and the built-in browser) is rendered by an Electron helper and composited into the native window. The supported target is macOS on Apple Silicon. Windows and Linux have no native shell: there the desktop is the thin Electron app described in [cross-platform](cross-platform.md).

For where each native module lives and which web component it stands beside, see the [codebase map](codebase-map.md#native-or-web-which-one-draws-it).

## Processes

```
apps/shell (Rust, GPUI)   owns NSApp, the menu bar, the Dock and the window; starts the core,
  │                       and the Electron helper only when something needs it:
  │  HTTP /rpc + SSE /events ──────────► core (Node, packages/core)
  │  wallet channel (authenticated) ◄──── │ Wallet sealing, Keychain key (wallet_bridge.rs)
  │                                         ▲ desktop link (Unix socket, reconnectable)
  │  Unix socket (JSON lines) ──► Electron helper (apps/desktop in helper mode, on demand)
  │                                 ├─ the core's desktop bridges: browser, Canvas rendering,
  │                                 │  legacy Wallet unsealing, app checks
  │                                 ├─ surfaces: hidden windows with web content
  │                                 └─ browser tabs, sign-ins, Picture-in-Picture, the pill
```

GPUI and Electron each run their own `NSApp`, so they live in separate processes. The shell starts the core itself and talks to it directly over the core's authenticated loopback endpoint. Setting `CADREGA_SHELL_SOCKET` puts `apps/desktop/main.ts` in helper mode: no Dock icon, no main window, a connection to the shell's socket. Messages in both directions are checked against `packages/contracts/src/shell.ts`. The helper reaches the core's bridges over the core's desktop link, so a helper crash does not end any running turn; the shell restarts it and reattaches its surfaces.

**The helper on demand.** The local window does not start Electron with it: the helper is started the first time a web surface or one of the core's desktop services (browser, Canvas rendering, …) is needed, and the traffic meant for it is queued until it is up (`apps/shell/src/helper.rs`). Windows on another Computer, checks and `CADREGA_EAGER_HELPER=1` in a repository run start it with the window. In repository runs, `CADREGA_HELPER_IDLE_MS` also lets an idle helper retire, fail-closed, and the next demand starts a fresh one; see [configuration](configuration.md#idle-retirement-of-the-electron-helper). What the shell draws itself (the timeline, the composer and its drafts, ⌘K, dialogs, the notch, Wallet sealing) needs no helper at all.

## Surfaces

A *surface* is web content shown inside the native window: either an invisible helper window holding the renderer (`/?surface=<kind>`) or a browser tab's `WebContentsView`. The helper reports each surface's Core Animation context; the shell shows it through a `CALayerHost` that it clips, rounds, places and fades in the same frame GPUI draws, so web content never lags behind the native chrome. The window server composes the page at display rate; no frame is copied through the shell.

| Surface | Content |
| --- | --- |
| `chat` | A conversation's column when the native timeline is off |
| `tab` | One tab body (Canvas, Spazio, Files, Review, Terminal, Media, Agents, App, Page) |
| `browser` | A built-in browser page |
| `bot` | A Bot's panel |
| `settings` | Settings, opened on demand |
| `overlay` | Window-wide layers the shell does not draw (the Usage panel, the browser's popovers, the Widget viewer, a new Bot, a fork), opened when one is asked for and let go after it. With `CADREGA_WEB_OVERLAY=1` (repository runs) it draws every layer, as before. |
| `notch` | Only for a realtime voice call, or for the whole island with `CADREGA_WEB_NOTCH=1` (repository runs). Otherwise the island of notices is native ([gestures and notices](features/gestures-and-notices.md)). |

Drawn natively, with no page and no helper:

| What | Where |
| --- | --- |
| ⌘K, the image viewer, the common dialogs (rename, Bot rename and delete, confirm, error) and the «Per dopo» forms («Ricordamelo», the note) | `apps/shell/src/overlay` (`NATIVE_KINDS`) |
| The notch, the island of notices at the top of the window | `apps/shell/src/notch` |
| This Mac's Riepilogo card (another Computer's chat is still drawn by that Computer's page) | `apps/shell/src/panel/activity.rs` |
| The card under a hovered tab | `apps/shell/src/panel/preview.rs` |
| The native composer's drafts and send grants, one writer per Computer | `apps/shell/src/composer/drafts_arbiter.rs` |
| The Picture-in-Picture deck of the agents' browser pages; the helper supplies the cards' pictures (`CADREGA_NATIVE_PIP=0` gives the deck back to the helper's own window) | `apps/shell/src/pip` |

Surfaces of recent chats and tabs are kept so switching between them is free; pages nobody has seen for a while release their renderer and show their last still image until they draw again.

## Native timeline and composer

With `CADREGA_NATIVE_TIMELINE=1` (set by the packaged app) the chat column is drawn natively: `apps/shell/src/timeline` lays out and shapes Markdown, the work log, streaming text and pictures, exposes the transcript to accessibility, and keeps rich web islands only where they are needed. A message edited in place and the diff card's hover preview are drawn natively (`timeline/edit.rs`, `timeline/diffview.rs`, `shell/native_islands.rs`): no page is opened for them, and the pages an agent shows are the timeline's only web islands. The shared transcript model lives in the `crates/transcript` and `crates/sidebar` crates; the core is reached through `crates/core-client`.

The composer is a native GPUI multiline editor (`apps/shell/src/composer`), enabled with `CADREGA_NATIVE_COMPOSER=1`. It provides:

- multiline editing with IME, the macOS Edit menu shortcuts and per-chat drafts kept across switches;
- dictation that stays live while switching chats, and voice input;
- image and file attachments with previews;
- popovers for model, permission level, mentions and stashed prompts;
- an interactive reasoning-effort slider per provider;
- steering a running turn and, where the provider supports it, interrupt-and-send (cancel the current turn and send the new message).

When the native composer is off, the composer is the web renderer's, shown as a surface.

## Interface language

The shell's words come from `cadrega-i18n` (`crates/i18n`), which embeds the `common` and `shell` namespaces of the catalog in `packages/i18n/locales/{en,it}/` at compile time; the other namespaces belong to the web pages, Electron and the Core. `t` returns a `&'static str` without allocating, `tf` fills placeholders, and `t_plural` picks the plural form. A missing key falls back to the other locale.

- **At launch** (`apps/shell/src/main.rs`) the shell reads the saved preference from the appearance document (`crates/core-client/src/appearance.rs`). With none, it takes the first of the system's preferred languages it supports (`CFLocaleCopyPreferredLanguages()`), and English otherwise.
- **Switching** in Settings › Appearance › Interface reaches the shell as an appearance change from the Core (`apps/shell/src/shell.rs`). `set_locale` bumps a generation, `cadrega_i18n::locale_gen()`: the menu bar is rebuilt when it moves (`apps/shell/src/app.rs`), and caches that hold words (the sidebar's kept lists in `sidebar/memo.rs`, side chats' pictures in `side_pictures.rs`) are keyed by it, so the next frame draws in the new language. Nothing restarts, and the helper's pages and the Core switch at the same time.
- **Checks.** `cargo test -p cadrega-i18n` compares the two embedded catalogs; `pnpm check:i18n` checks every `t`, `tf` and `t_plural` call in Rust against them and refuses keys from the other namespaces.

## Frame cost and motion

The shell draws a frame only when something asks for one, and asks the display for its high rate only while something moves or fingers are down: on a ProMotion display that is 120 Hz, where macOS otherwise gives the app 60 (`apps/shell/src/refresh.rs`). The rules below are what keep an idle window at zero frames and a moving one on the display's beat. Most are held by tests beside their modules.

### One motion for the sidebar and the rail

Putting the sidebar away or showing it, and moving the Bots between the rail and the sidebar, are one motion (`apps/shell/src/chrome_motion.rs`). It has two numbers: `p`, how much of the rail shows, and `c`, how much of the sidebar is put away. Each follows a quintic Hermite segment of 300 ms that starts from the current position, speed and acceleration, so a change of mind half way continues the curve instead of restarting it.

- **The layout is a function of the sample.** Every frame of a flight carries its sample in `Frame::chrome` (`apps/shell/src/layout.rs`), and `Frame::regions` computes the rail, the sidebar and the workspace from `p` and `c`. The chat's column, the panel, the titlebar and the hairlines all read the same regions, so everything on screen moves with one clock.
- **Discrete rules are solved at the ends only.** A clamp, a dock that changes side at a window width, or the Panoramica's rows of windows cannot be evaluated at a fraction. `Frame::between` evaluates such a rule at the flight's two ends and mixes the two results by `p` and `c`. The composer's dock (`moving_dock` in `apps/shell/src/poses.rs`), the tab strip's inset and the Panoramica's grid use it; the grid also keeps its last eight solutions (`Grids` in `apps/shell/src/pano.rs`), which covers both chats of a crossing.
- **A page is laid out once per flight.** A web surface is never resized frame by frame. `Frame::page_frame` gives the widest layout of the flight; the page receives that one size (one `surface.size` message), and `Place::reveal` (`apps/shell/src/surfaces.rs`) shows the part inside the live bounds as a crop of its layer, anchored at the centre for a chat, at the right for a tab and at the left for a swapped panel. Chromium lays out once; the window server moves the layer. The floating chat's card and zoomed browser tabs follow the same rule.

`apps/shell/src/chrome_motion/trajectory.rs` flies every flight at 120 Hz (36 intervals) across window widths and both layouts, and checks that the composer and the Riepilogo never step backwards, that a reversal keeps the live speed and acceleration, and that the helper receives only the two end sizes. `CADREGA_MOTION_SLOW=<factor>` makes every flight that many times longer in a repository run, to look at one ([configuration](configuration.md#diagnostics)).

The Panoramica and the switch between chats move surfaces as layers too, on springs of their own (`apps/shell/src/pano.rs`, `apps/shell/src/switch.rs`); see [gestures and notices](features/gestures-and-notices.md).

### No frame at rest

- **The high rate is let go by a timer, not by frames.** A scroll, a gesture or a resize keeps the display's high rate for 600 ms after it ends (`quick_until` in `apps/shell/src/shell.rs`). `Shell::keep_rate` arms one timer for that moment and releases the rate there, drawing nothing. A page that keeps scrolling moves the end, and the timer is armed again for the difference.
- **What only moves in paint is not laid out again.** A work-log row with a live mark, a shimmer or a spinner asks to be painted again at its beat (`Drawn::paint_beat` in `apps/shell/src/timeline/blocks.rs`, set through `Out::paint_every`): the window is drawn, the row is not laid out. A row that changes as it is laid out (a rolling number, the run's glyph, a time's digits) asks for a layout at its own beat instead (`relay_at`, from `Out::ambient_every`), and an elapsed time asks only for the moment its digits change. `beat_of` in `apps/shell/src/timeline/native.rs` wakes the window at the soonest of them; a live mark beats every 80 ms and a shimmer about 30 times a second, never at the display's rate.
- **A block's signature is read only when it can have changed.** The timeline decides whether to lay a block out again from a signature of what it shows. Signatures are kept per block while the chat's window, its rows, the width and the look hold, and a block that shows a clock says until when its signature holds. A frame in a long chat at rest reads none.
- **Scrolling has a budget.** While the reader's hand moves the view, what the view shows is laid out whatever it costs; the 600 px either side of it are laid out within 1.5 ms a frame, nearest first in the direction of travel.

### Sidebar

The sidebar is drawn in every frame in which anything in the window moves, so its cost per frame matters more than its cost per change.

- **Rows are made only in sight.** A long list is placed whole (every line's height, for the spacers that stand for the lines out of view), and a chat's row (its state, age, pull request and Orchestra badge) is made only for a line in view (`apps/shell/src/sidebar/rows.rs`).
- **Lists are kept between frames.** Sorting, grouping and filing forks happen again only when what a list is made of has changed: the chats' revision, the arrangement, the chats waiting for the person, the clock by the minute (`apps/shell/src/sidebar/memo.rs`, two kept lists). With the «Pull request» filter on, nothing is kept.
- **Derived text is cached.** A chat's preview text is kept in a bounded cache of 256 entries (`crates/sidebar/src/preview.rs`), and Orchestra badges are counted once, bottom up, for the whole tree (`crates/sidebar/src/orchestra.rs`).

### Composer

- **One draft write per burst of typing.** A keystroke's save waits for a pause of 300 ms and replaces the save already waiting, so a burst is one sealed file and one pair of `fsync`s (`apps/shell/src/composer/host/deferred.rs`). While an input method's composition is open, the save waits for it to close, at most 2 seconds.
- **What must not wait is written at once**: a send, the field losing the keyboard, a change of chat, a composer going out of view, and quitting, which flushes every waiting draft before it collects the save receipts (`flush_all_deferred`).
- **Paragraphs are shaped once.** The editor keeps each paragraph's shaped rows between edits (`shape_cached` in `apps/shell/src/composer/editor/layout.rs`), so a keystroke shapes the paragraph it changed. The picture of the composer used by miniatures is taken when the typing pauses, not at each keystroke.

### Startup

- **Compiled code is kept per version.** The Core, its workers and the Connect processes run with `NODE_COMPILE_CACHE` set to `cache/node-compile/<version>` in the data directory, so V8 reuses its bytecode across launches and never across releases (`configure_compile_cache` in `apps/shell/src/installation.rs`). A repository run that already sets `NODE_COMPILE_CACHE` keeps its own value; the bundle's self-check uses none.
- **The Connect broker waits for the Core.** The broker starts when the Core reports that it is up, or 1.5 seconds after launch at the latest, so it does not compete with the Core's start. A window that opens on a paired Computer's chat starts it at once (`apps/shell/src/main.rs`).
- **The Electron helper is not started at all** until a web surface or a desktop service needs it ([processes](#processes)).

### Logs

A packaged app prints to nowhere, so the shell writes what it, its helper and its Core say to `~/Library/Logs/app.cadrega.desktop/cadrega.log`, with known secrets redacted, and rotates it to `cadrega.log.1` past 20 MB. From a terminal or a repository run the output stays where it is. If a launcher script redirects that output to a file named `avvio.log`, the app rotates that file at its start once it is past 2 MB (to `avvio.log.1`). A window on another Computer keeps its own `window.log` in its folder (1 MB, one older copy).

## Building and signing

```sh
pnpm install --frozen-lockfile
node scripts/shell/bundle.mjs            # build shell (cargo, release) + app (pnpm build), assemble, sign, verify
node scripts/shell/bundle.mjs --zip      # also produce a zip archive
node scripts/shell/bundle.mjs --zip --check                 # and run scripts/shell/bundle-check.mjs on the archive
node scripts/shell/bundle.mjs --notarize <profile>          # sign, archive, check, notarize, staple, verify
```

The build number is the number of commits in the Git history, so the checkout must be a full clone: a shallow clone (or a source archive without history) is refused with the reason. `git fetch --unshallow` repairs a shallow clone.

`bundle.mjs` assembles `out/Cadrega 3.app`: the shell at `Contents/MacOS`, the Electron helper at `Contents/Helpers/Cadrega 3 Helper.app` (no Dock icon) with the built `dist` and dependencies. The bundle carries no separate Node: the core and its Node children run on the helper's Electron binary started as Node (`ELECTRON_RUN_AS_NODE`), without opening a window. A repository run can name a standalone Node with `CADREGA_NODE` ([configuration](configuration.md)). It signs from the inside out and checks the result with `codesign` and Gatekeeper. `CADREGA_SIGN_IDENTITY` selects a signing identity; without one the bundle is signed **ad hoc** and without the hardened runtime, which is enough to run it locally. A Developer ID identity signs under the hardened runtime with secure timestamps, as notarization requires.

**Notarization.** It uses the team's Apple account through a `notarytool` Keychain profile, stored once with `xcrun notarytool store-credentials <profile> --apple-id <Apple ID> --team-id <team>`. `--notarize <profile>` (a plain profile name, refused before any work otherwise) implies `--zip` and `--check`: after the bundle check holds, it submits the archive, waits for Apple's answer, staples the ticket to the app, makes the archive again from the stapled app and verifies an unpacked copy with Gatekeeper. A rejected submission fails with the notary's log and nothing is stapled. Without `--notarize`, the same steps are printed at the end of the run.

The bundle identifier is `app.cadrega.desktop`, with `app.cadrega.desktop.helper` for the helper.

**What a release build leaves out.** `bundle.mjs` builds `cadrega-shell` with `--remap-path-prefix` for the builder's home, Cargo and rustup folders and the repository root (`shellRustflags` in `scripts/shell/bundle-lib.mjs`), so the binary names no path of the machine that built it. It then writes the debug symbols beside the bundle, in `out/Cadrega 3.app.dSYM`, for symbolicating crash reports, and strips local symbols from the shipped binary (`strip -x`) before signing. The helper keeps only the English, Base and Italian localizations of Electron; source maps stay in `dist/` and are not copied into the app; and the dependencies' copies lose what never runs on this Mac (native builds for other systems, TypeScript declarations, source maps, duplicate binaries; `pruneDependencies`).

The packaged app honours only the switches its `Info.plist` declares; folder and binary overrides apply to repository runs only. See [configuration](configuration.md).

## Direction

Electron is a helper, not the application, but it is still part of it: the helper draws the web surfaces, and in a packaged bundle its binary is also the core's Node runtime. The long-term direction is to move more surfaces into Rust (the timeline, the composer, ⌘K, the image viewer, the dialogs, the notch, the Riepilogo and the tab cards already are) and keep Electron for the built-in browser and a few web-native tools. Reducing the Electron and AppKit-specific surface area is also what would make a native shell on Windows practical; the crates beside the shell (`cadrega-core-client`, `cadrega-sidebar`, `cadrega-transcript`, `cadrega-bot-cubo`, `cadrega-i18n`) already build without macOS. Today Windows and Linux run the thin Electron desktop, as experimental downloadable packages ([cross-platform](cross-platform.md)).

## See also

- [Codebase map](codebase-map.md) for where each native module lives and its web counterpart.
- [Architecture](architecture.md) and [modules](modules.md) for the core's boundaries.
- [Workspace](runtime/workspace.md) for tabs, the composer's behaviour and the activity panel.
- [Connect](connect.md) for windows on other computers.
- [Cross-platform](cross-platform.md) for the thin Electron desktop on Windows and Linux.
