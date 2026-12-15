# Contributing to Cadrega

Thank you for your interest in Cadrega. This guide covers how to set up a development environment, which checks to run, and how to submit changes.

By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues are not handled through issues or pull requests: see [SECURITY.md](SECURITY.md).

## Before you start

- **Finding your way**: the [codebase map](docs/codebase-map.md) shows the four layers of the repository (the Rust/GPUI shell, the React renderer, Electron and the Node Core), which of them draws each part of the window, and where to start for common changes. Many parts of the interface exist twice, native and web: the map says which files to change together.
- **Bugs and feature requests**: open an issue using the templates. Search existing issues first.
- **Larger changes** (new providers, new modules, protocol or storage changes): open an issue to discuss the design before writing code. [Modules](docs/modules.md) explains which package owns what and how to add a provider or a service.
- **Interface localization**: Cadrega 3.5 ships with live **English and Italian** UI through `@cadrega/i18n` (`packages/i18n`) and `crates/i18n`. When adding or changing UI copy, update both locales in `packages/i18n/locales/{en,it}/` and verify parity with `pnpm check:i18n`. Code, comments, documentation, issues and pull requests are in English.

## Development setup

### Prerequisites

- Node.js 24.13.0 or a later 24.x (`engines` in `package.json`; CI uses `24.13.0`)
- pnpm 11 (`packageManager`: `pnpm@11.7.0`)
- Rust stable, installed with [rustup](https://rustup.rs/) so that `rust-toolchain.toml` is followed (a Homebrew `rust` ignores it)
- Xcode Command Line Tools on macOS (`xcode-select --install`), for the native shell (`apps/shell`); the full Xcode only for the iOS app (`apps/ios`)
- About 11 GB of free disk space for a full build of the macOS app from source

### Install and run

```sh
pnpm install --frozen-lockfile

pnpm dev:web                           # web renderer + Core, diagnostic provider, fresh temporary data dir per launch
node scripts/shell/bundle.mjs          # native macOS app: out/Cadrega 3.app (ad hoc signed, needs a non-shallow clone)
node scripts/shell/bundle.mjs --demo   # native app with the diagnostic provider enabled
pnpm dev:desktop:standalone            # Windows and Linux only: the thin Electron desktop (experimental)
```

Clone with `git clone`, not GitHub's Download ZIP: the native app's build number is counted from the Git history, and a shallow clone or an archive without history is refused. See [cross-platform](docs/cross-platform.md) for the Windows and Linux desktop.

The Connect relay in `services/relay` is not part of the pnpm workspace and has its own lockfile:

```sh
pnpm --dir services/relay install --ignore-workspace --frozen-lockfile
```

Cadrega does not load `.env` files. Use the `CADREGA_*` variables in [configuration](docs/configuration.md) for experiments, and always point `CADREGA_DATA_DIR` (and the other folder variables) at disposable directories rather than your everyday data.

### The optional Claude Agent SDK

`@anthropic-ai/claude-agent-sdk` is an optional dependency under Anthropic's proprietary license. It must only be loaded through the guarded dynamic `import()` in `packages/providers/src/claude-sdk.ts`; never import it statically. Cadrega must build, start and run without it, and `pnpm package:core` fails if the SDK ends up in the redistributable Core. See [Claude Code](docs/providers/claude.md).

## Checks

[Verification](docs/verification.md) describes every check in detail. Before opening a pull request, run the ones that cover your change.

### TypeScript and builds

```sh
pnpm typecheck:core
pnpm typecheck
pnpm check:i18n
pnpm check:css-order
pnpm build:core
pnpm build
pnpm format:check
```

### Tests

```sh
pnpm test                              # Vitest
pnpm test:browser-fixtures
node --test scripts/check-shell.test.mjs scripts/shell/bundle.test.mjs scripts/shell/bundle-shell.test.mjs
```

`pnpm check` runs type checking, Vitest, the browser fixture tests, the native build tests, a production build and the runtime smoke in one command.

### Rust

```sh
cargo test --locked -p cadrega-i18n -p cadrega-history -p cadrega-core-client -p cadrega-sidebar -p cadrega-transcript -p cadrega-bot-cubo
cargo check --locked -p cadrega-shell --tests   # macOS only, as in CI
cargo test --locked -p cadrega-shell            # macOS only
```

### Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request: Core type checking, build and a Vitest subset on Ubuntu and macOS; Core packaging and its tests; the portable Rust crates on Ubuntu and Windows; and a `cargo check` of the shell on macOS when Rust, shell or vendored sources change. `.github/workflows/cross-platform.yml` checks the Windows and Linux port on pull requests that touch it ([cross-platform](docs/cross-platform.md#github-actions-workflows)). The full `pnpm check`, the macOS Electron smokes and the native-account checks do not run in CI, so run them locally when your change touches those areas.

### Why some tests refuse to start processes

Tests and checks must never touch a live Cadrega installation or a person's real data. Two guards enforce this:

- **The shield** (`apps/shell/src/shield.rs`, with `scripts/check-shell.mjs`). An unbundled shell launched for a check runs only through the shielded launcher, refuses to act on an installed app or its data directory, and exits with a dedicated violation code if it would.
- **The process-start allow-list** (`scripts/check-shell-allowlist.json`, enforced by `scripts/check-shell-guard.mjs` and `scripts/check-shell.test.mjs`). Every place a tracked test or check starts a process is listed with a hash. If you add or change a `spawn`/`exec`-style call in a test or check script, the guard test fails until the call is reviewed and the allow-list is updated in the same pull request.

If one of these tests fails, do not weaken the guard: run the check through its launcher with disposable data directories.

## Commit messages

Cadrega uses [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<optional scope>): <short summary in the imperative>

<optional body: what changed and why>
```

Common types:

| Type | Use for |
| --- | --- |
| `feat:` | A new feature |
| `fix:` | A bug fix |
| `docs:` | Documentation only |
| `refactor:` | Code changes that neither fix a bug nor add a feature |
| `test:` | Adding or correcting tests |
| `ci:` | CI configuration |
| `chore:` | Maintenance: dependencies, tooling, housekeeping |

Examples: `fix(terminal): keep PTY output after a reload`, `docs: explain the Wallet proxy`. Mark breaking changes with `!` after the type (`feat!:`) or a `BREAKING CHANGE:` footer. A pull request title should follow the same format.

A Developer Certificate of Origin (`Signed-off-by`) is **not** required.

## Pull requests

- Keep each pull request focused on one change, and keep it up to date with the target branch.
- Describe what changed, why, and how you tested it, including which checks you ran and on which platform.
- Update the documentation in `docs/` when behaviour, configuration or interfaces change, and the [codebase map](docs/codebase-map.md) when you add, move or rename a module it names.
- Never include secrets, tokens, personal data or machine-specific paths in code, fixtures, logs or screenshots.
- Do not add dependencies whose license is incompatible with Apache-2.0. New third-party code or assets must be recorded in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) (and in [NOTICE](NOTICE) when their license requires it).

## License of contributions

Cadrega is licensed under the [Apache License 2.0](LICENSE). Unless you explicitly state otherwise, any contribution you intentionally submit for inclusion in Cadrega is licensed under the Apache License 2.0, without any additional terms or conditions, as described in Section 5 of the license ("inbound = outbound").
