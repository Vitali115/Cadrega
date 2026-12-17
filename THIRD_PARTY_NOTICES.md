# Third-party notices

Cadrega is licensed under the [Apache License, Version 2.0](LICENSE); attributions required by
section 4(d) are in [NOTICE](NOTICE). This file lists the third-party software and assets that
Cadrega vendors, bundles or depends on, and the licenses they are distributed under.

The inventory was taken on 6 December 2026 from this repository's lockfiles: `pnpm licenses list
--json` (after `pnpm install --frozen-lockfile --ignore-scripts`) for npm, and `cargo metadata
--offline --locked` plus the crates' own `Cargo.toml` for Rust. License identifiers are the ones
each package declares; the license texts themselves ship with each package. Where something could
not be verified offline it is said so below. The Rust direct dependencies and the workspace's crate count were
checked again against `Cargo.lock` on 7 December 2026.

## 1. Vendored components

These are copied into the repository, with Cadrega's changes described in
[vendor/CADREGA.md](vendor/CADREGA.md) and marked in their source by comments naming that file.

| Component | Version | License | Copyright | License file |
| --- | --- | --- | --- | --- |
| [GPUI](https://github.com/zed-industries/zed) (`vendor/gpui`) | 0.2.2 | Apache-2.0 | 2022 - 2025 Zed Industries, Inc. | [vendor/gpui/LICENSE-APACHE](vendor/gpui/LICENSE-APACHE) |
| [Taffy](https://github.com/DioxusLabs/taffy) (`vendor/taffy`) | 0.9.0 | MIT | The Taffy authors (Alice Cecile, Johnathan Kelley, Nico Burns and contributors); forked from `stretch`, 2018 Visly Inc. | [vendor/taffy/LICENSE-MIT](vendor/taffy/LICENSE-MIT) |

The published Taffy crate does not carry its license file; `vendor/taffy/LICENSE-MIT` is the
upstream `LICENSE.md` of the `v0.9.0` tag.

## 2. Code ported from other projects

| Project | License | Copyright | Where |
| --- | --- | --- | --- |
| [T3 Code](https://github.com/pingdotgg/t3code) | MIT | 2026 T3 Tools Inc. | GitHub pull request lookups (`packages/core/src/pull-requests`, [docs/features/pull-requests.md](docs/features/pull-requests.md)); the sidebar's reminder presets (`crates/sidebar/src/later.rs`, `apps/renderer/src/sidebarView.ts`); other behaviours modelled on it are named in comments and in `docs/`. |

The MIT license text of T3 Code is reproduced in [NOTICE](NOTICE). Other projects mentioned in
`docs/` as references (Synara, Cadrega 2 and similar) were compared, not copied, and are not
runtime dependencies.

## 3. Fonts and assets

| Asset | Version | License | Notes |
| --- | --- | --- | --- |
| [Inter](https://github.com/rsms/inter) typeface | (as committed) | OFL-1.1 | © 2016 The Inter Project Authors, designed by Rasmus Andersson. Files in `apps/shell/assets/fonts` and `apps/renderer/src/fonts`, license in `Inter-LICENSE.txt` beside them. |
| [emojibase-data](https://github.com/milesj/emojibase) | 17.0.0 | MIT | © 2017-2019 Miles Johnson. Italian emoji names and keywords, shipped with the web build (`scripts/build.mjs`). |
| [three.js](https://github.com/mrdoob/three.js) | 0.187.0 | MIT | © 2010-2026 three.js authors. |
| [@pierre/diffs](https://github.com/pierrecomputer/pierre) | 1.5.1 | Apache-2.0 | Code and diff viewer. |
| [@pierre/trees](https://github.com/pierrecomputer/pierre) | 1.0.0-beta.6 | Apache-2.0 | File tree. Its `NOTICE.md` (code derived from `@headless-tree/core`, MIT, © 2023 Lukas Bach) is copied into the core package as `licenses/pierre-trees-NOTICE.md`. |
| @pierre/theme, @pierre/theming | 2.0.0, 1.0.1 | Apache-2.0 | Dependencies of the two above. |
| [simple-icons](https://simpleicons.org) | 16.36.0 | CC0-1.0 | Development dependency. `scripts/wallet-logos.mjs` generates the Wallet logos in `apps/renderer/src/wallet/logos.ts`: 22 of its 26 marks come from simple-icons; the other 4 (`slack`, `consensus`, `canva`, `granola`), which simple-icons does not carry, come from `scripts/wallet-logos/*.svg`. The brands depicted remain their owners' (see [Trademarks](#8-trademarks)). |

## 4. npm dependencies

### Direct runtime dependencies (`package.json` → `dependencies`)

| Package | Version | License |
| --- | --- | --- |
| @huggingface/tokenizers | 0.2.0 | Apache-2.0 |
| @modelcontextprotocol/sdk | 1.32.2 | MIT |
| @muse-code/sdk | 1.4.13 | MIT |
| @numeric-text/react | 0.1.4 | MIT |
| @pierre/diffs | 1.5.1 | Apache-2.0 |
| @pierre/trees | 1.0.0-beta.6 | Apache-2.0 |
| @tanstack/react-virtual | 3.14.5 | MIT |
| @xterm/addon-fit | 0.11.0 | MIT |
| @xterm/xterm | 6.0.0 | MIT |
| emojibase-data | 17.0.0 | MIT |
| esbuild | 0.25.12 | MIT |
| mdast-util-from-markdown | 2.0.3 | MIT |
| node-pty | 1.1.0 | MIT |
| onnxruntime-node | 1.31.1 | MIT |
| parse5 | 8.0.1 | MIT |
| postcss | 8.5.28 | MIT |
| postcss-value-parser | 4.2.0 | MIT |
| react, react-dom | 19.2.7 | MIT |
| react-markdown | 10.1.0 | MIT |
| remark-gfm | 4.0.1 | MIT |
| three | 0.187.0 | MIT |
| vgpu | 0.6.0 | MIT |
| ws | 8.21.0 | MIT |
| zod | 4.4.3 | MIT |

### Optional proprietary dependency: Claude Agent SDK

`@anthropic-ai/claude-agent-sdk` 0.3.321 (and its platform package
`@anthropic-ai/claude-agent-sdk-darwin-arm64`) is an **optional dependency under a proprietary
license**: its `package.json` declares `SEE LICENSE IN README.md`, and its `LICENSE.md` reads
"© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here:
https://code.claude.com/docs/en/legal-and-compliance."

- It is listed under `optionalDependencies` and is **not** covered by Cadrega's Apache-2.0 license.
- Cadrega loads it with a dynamic `import()` only when the person uses a Claude account; without it
  the rest of Cadrega works.
- It is **never redistributed**: `scripts/package-core.mjs` excludes it (and pnpm's store folder for
  it) from the Core tarballs, and `scripts/package-core.test.mjs` checks the exclusion
  ("never redistributes Claude's Agent SDK").
- Whoever installs it accepts Anthropic's terms directly.

### Transitive runtime dependencies

`pnpm licenses list --prod` resolves 278 packages (the optional SDK included). By declared license:

| License | Packages |
| --- | --- |
| MIT | 250 |
| ISC | 11 |
| BSD-3-Clause | 6 |
| Apache-2.0 | 5 |
| BSD-2-Clause | 2 |
| Unlicense | 1 |
| MIT OR CC0-1.0 | 1 |
| Proprietary (Claude Agent SDK, see above) | 2 |

The non-MIT runtime packages, by name:

- **Apache-2.0**: @huggingface/tokenizers, @pierre/diffs, @pierre/theme, @pierre/theming, @pierre/trees
- **BSD-3-Clause**: @webgpu/types, diff, fast-uri, global-agent, qs, source-map-js
- **BSD-2-Clause**: entities, json-schema-typed
- **ISC**: @ungap/structured-clone, inherits, isexe, once, picocolors, pixelmatch, semver, setprototypeof, which, wrappy, zod-to-json-schema
- **Unlicense**: fast-sha256
- **MIT OR CC0-1.0**: type-fest

### Development dependencies

The whole tree (development included) is 376 packages. Development-only additions beyond the
runtime set are tooling that is not shipped: TypeScript (Apache-2.0), Vite, Vitest, Prettier,
Electron's downloader and type packages (MIT), plus caniuse-lite (CC-BY-4.0, browser data used by
the build tooling), @dimforge/rapier3d-compat, baseline-browser-mapping, expect-type, sumchecker
(Apache-2.0), @electron-internal/extract-zip (BSD-2-Clause), electron-to-chromium, graceful-fs,
lru-cache, siginfo, yallist (ISC) and simple-icons (CC0-1.0).

### Cadrega Connect relay (`services/relay`)

The relay depends at runtime on `ws` (MIT). Its development dependencies (`wrangler`,
`@cloudflare/workers-types`, `@types/ws`) build and deploy it to Cloudflare Workers and are not
redistributed; their licenses were not re-inventoried here (the relay has its own lockfile and was
not installed for this inventory).

## 5. Rust dependencies

### Direct dependencies of Cadrega's crates

Crates: `cadrega-shell` (`apps/shell`), `cadrega-bot-cubo` (`crates/bot-cubo`, Apache-2.0),
`cadrega-core-client`, `cadrega-history`, `cadrega-sidebar`, `cadrega-transcript`.
`cadrega-history` and `cadrega-bot-cubo` use only the standard library (no external dependencies).

| Crate | Version(s) | License | Used by |
| --- | --- | --- | --- |
| base64 | 0.22.1, 0.23.1 | MIT OR Apache-2.0 | shell |
| block | 0.1.6 | MIT | shell |
| cocoa | 0.25.0, 0.26.0 | MIT OR Apache-2.0 | shell |
| core-foundation | 0.10.0 | MIT OR Apache-2.0 | shell (macOS) |
| fancy-regex | 0.14.0 | MIT | sidebar |
| futures | 0.3.34 | MIT OR Apache-2.0 | core-client, shell |
| gpui (vendored) | 0.2.2 | Apache-2.0 | shell |
| icu_collator, icu_locale_core | 2.4.0 | Unicode-3.0 | sidebar |
| image | 0.25.10 | MIT OR Apache-2.0 | shell |
| indexmap | 2.14.2 | Apache-2.0 OR MIT | core-client, shell, transcript |
| libc | 0.2.191 | MIT OR Apache-2.0 | shell, sidebar |
| mime_guess | 2.0.5 | MIT | shell |
| objc | 0.2.7 | MIT | shell |
| pulldown-cmark | 0.13.6 | MIT | shell |
| raw-window-handle | 0.6.2 | MIT OR Apache-2.0 OR Zlib | shell |
| resvg | 0.45.1 | Apache-2.0 OR MIT | shell |
| ring | 0.17.14 | Apache-2.0 AND ISC | shell |
| rust-embed | 8.13.0 | MIT | shell |
| security-framework | 3.7.0 | MIT OR Apache-2.0 | shell (macOS) |
| security-framework-sys | 2.17.0 | MIT OR Apache-2.0 | shell (macOS) |
| serde, serde_json | 1.0.229, 1.0.154 | MIT OR Apache-2.0 | core-client, shell, sidebar, transcript |
| sha2 | 0.10.9, 0.11.1 | MIT OR Apache-2.0 | core-client, shell |
| smallvec | 1.16.4 | MIT OR Apache-2.0 | shell |
| taffy (vendored, via gpui) | 0.9.0 | MIT | shell |
| tempfile | 3.27.0 | MIT OR Apache-2.0 | shell; core-client (dev) |
| unicode-bidi | 0.3.18 | MIT OR Apache-2.0 | shell |
| unicode-linebreak | 0.1.5 | Apache-2.0 | shell |
| unicode-segmentation | 1.13.3 | MIT OR Apache-2.0 | shell |
| ureq | 3.5.0 | MIT OR Apache-2.0 | core-client |
| url | 2.5.8 | MIT OR Apache-2.0 | shell |
| uuid | 1.29.0 | Apache-2.0 OR MIT | core-client, shell |
| zeroize | 1.9.1 | Apache-2.0 OR MIT | shell |

### Whole workspace graph (`Cargo.lock`)

728 third-party crates (all targets: macOS, Linux, Windows, build and dev), by declared license
expression, spellings normalised:

| License | Crates |
| --- | --- |
| MIT OR Apache-2.0 (any spelling) | 448 |
| MIT | 156 |
| Unicode-3.0 | 22 |
| Apache-2.0 | 20 |
| BSD-3-Clause | 10 |
| MIT OR Apache-2.0 OR Zlib (any order) | 18 |
| Unlicense OR MIT | 9 |
| Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | 7 |
| Zlib | 5 |
| BSD-2-Clause | 4 |
| Apache-2.0 OR ISC OR MIT | 4 |
| MPL-2.0 | 3 |
| ISC | 3 |
| other combinations (one or two crates each) | 19 |

Licenses worth naming:

- **MPL-2.0** (file-level copyleft; unmodified sources available from crates.io):
  - `cbindgen` 0.28.0, a **build dependency** of GPUI (generates headers at build time; not linked
    into the binary);
  - `option-ext` 0.2.0, linked through `dirs-sys` → `dirs` → `zed-font-kit` → GPUI;
  - `dwrote` 0.11.5, Windows only (not compiled for macOS).
- **Unicode-3.0**: the ICU4X crates (`icu_*`, `zerovec`, `zerotrie`, `yoke`, `tinystr`,
  `litemap`, `writeable`, `potential_utf`, `zerofrom`), and `unicode-ident`, `unicode-properties`
  under `(MIT OR Apache-2.0) AND Unicode-3.0`.
- **BSL-1.0**: `ryu` (`Apache-2.0 OR BSL-1.0`).
- **BSD-3-Clause**: `avif-serialize`, `bindgen`, `exr`, `instant`, `lebe`, `ravif`, `sha1_smol`,
  `subtle`, `tiny-skia`, `tiny-skia-path`.
- **Zlib**: `foldhash`, `nanorand`, `slotmap`, `zlib-rs`.
- **ISC / Apache-2.0 AND ISC**: `libloading`, `rustls-webpki`, `untrusted`; `ring`.
- **CC0-1.0**: `hexf-parse`, `tiny-keccak`.
- **NCSA**: `libfuzzer-sys` (`(MIT OR Apache-2.0) AND NCSA`).
- Crates offered under a choice that includes a copyleft license are used under their permissive
  alternative: `self_cell` (`Apache-2.0 OR GPL-2.0-only`), `r-efi`
  (`MIT OR Apache-2.0 OR LGPL-2.1-or-later`).

### Cadrega Connect for iOS (`crates/connect-ios`)

A separate workspace with its own `Cargo.lock` (186 third-party crates), built into the iOS app.
Its dependencies (hyper, rustls with ring, tokio, tokio-tungstenite, rcgen, x509-parser, netdev and
their trees) are under MIT, MIT OR Apache-2.0, Apache-2.0 OR ISC OR MIT, ISC and
Apache-2.0 AND ISC, with one addition: **`webpki-roots`** (Mozilla's root certificates, via
`tokio-tungstenite`'s `rustls-tls-webpki-roots`) is under **CDLA-Permissive-2.0** (verified for
1.0.12; 0.26.11 in the lockfile is the compatibility release that re-exports 1.x). Not verified
offline: `dlopen2`, `netlink-packet-core`, `netlink-packet-route`, `netlink-sys`, which are
Linux/Windows-only dependencies of `netdev` and are not compiled for iOS.

## 6. Runtimes shipped with Cadrega

- **Node.js**: the Core tarballs (`scripts/package-core.mjs`) include a Node.js 24 runtime, with its
  license copied as `licenses/node-LICENSE`. Node.js is MIT and bundles third-party components
  listed in that file.
- **Electron / Chromium**: the desktop app runs on Electron 44.4.3 (MIT), which embeds Chromium
  (BSD-3-Clause) and its third-party components (among them FFmpeg under LGPL-2.1, ICU, V8 and
  others). Electron distributes their notices with every build (`LICENSE` and
  `LICENSES.chromium.html` in the Electron distribution); a desktop bundle carries them as Electron
  ships them.

## 7. Regenerating this inventory

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm licenses list --json --prod   # runtime
pnpm licenses list --json          # whole tree
cargo metadata --offline --locked --format-version 1   # Rust workspace
```

## 8. Trademarks

Names, logos and other marks of third-party providers and services that Cadrega mentions or
shows (for example AI providers and their models, the services in the Wallet's catalog and their
logos, and the apps in the Store) are trademarks of their respective owners. They are used only
to identify those products and services; their use does not imply endorsement or affiliation,
and they are not licensed under the Apache License 2.0 that covers Cadrega's code.
