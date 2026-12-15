# Provider settings and Codex accounts

**Settings › Providers** sets the order, visibility, names and colours of providers. Every Codex account appears as a provider of its own in the model picker, in Bots and in loadouts. UI preferences are saved with the loadout (`loadout.get` / `loadout.save`); authentication profiles live in a separate registry described below. Claude Code accounts follow the same model and are covered in [Claude](claude.md).

## Adding a Codex account

1. Open **Settings › Providers**.
2. Choose **Add account › Codex account**. Give it a name (default «Codex N»), a colour and a credential storage, then **Add and sign in**. On macOS the default storage is the system keychain (`keyring`); a private file (`file`) is an explicit choice, and the default elsewhere.
3. The desktop app opens the system browser. While the sign-in is pending the account row shows «Signing in…» with **Open sign-in again**, **Copy link** and **Cancel**. In the web build, use the link. Check the email shown once the sign-in completes.
4. In the model picker each account is a separate provider, with its colour on the provider mark and the effort bar. Bots, loadouts and side chats keep the selected account.

The default account (`codex:default`) uses the existing Codex CLI authentication, including any inherited `CODEX_HOME`. Cadrega does not import or sign out that login; it stays under the CLI's control. A stored model selection without `providerInstanceId` always means `codex:default`.

## Switching accounts

- A change of account applies from the next turn. Different chats can use different accounts at the same time.
- A chat with native work still running in the background keeps its account; it must be stopped before work starts on another account.
- The backend rejects steering aimed at the wrong account and leaves the message queued.
- A missing or disabled account never falls back to the default.
- Each native session binding includes the provider instance. Switching A → B → A resumes A's earlier native session. The Cadrega history of the chat stays shared; the native threads stay separate.

## Identity and storage

- Profiles live in `~/.cadrega/codex-accounts/<hash of the data dir>/`, outside any repository. `CADREGA_ACCOUNTS_DIR` overrides the location for isolated installs and tests (see [configuration](../configuration.md)). New directories are created `0700` and the registry is written atomically as `0600` on POSIX systems.
- The registry holds metadata and a one-way fingerprint of the identity returned by `account/read` (including the workspace identity when the provider reports one). It holds no passwords, tokens or OAuth links. Email and status are read through the native protocol.
- Credentials are stored and refreshed only by Codex. Each account runs with its own process environment; Cadrega never rewrites the global `CODEX_HOME` and never copies the CLI's auth.
- A completed sign-in is verified with `account/read`. On reconnection a profile refuses a different identity; to use another identity, add a new profile. Sessions, forks, the model catalog and dictation also check the identity before acting.
- Model catalogs, voice capabilities and their errors are tracked per account. A voice recording pins the account when it starts, and a retry uses the same profile.
- Sign-in, sign-out and disabling are guarded by references held by live operations and sessions. Only one OAuth flow runs at a time, even across windows.
- New profiles have their own native configuration and sessions. All processes still run as the same operating-system user. The desktop app enforces a single instance; separate web instances must use separate data directories and registries.

The database schema records the provider instance of every binding, and a database written by a newer Cadrega refuses to open in an older one. To downgrade, restore the backup that matches the older app version; do not edit `user_version` by hand.

## Opening the sign-in page

The desktop app denies new windows in general, so a plain `target="_blank"` link cannot start OAuth. The `codex.openLogin` bridge (`apps/desktop/codex-login.ts`) opens the system browser only for trusted senders and only for HTTPS URLs on `auth.openai.com` or `chatgpt.com` without credentials or a port (`codexLoginUrl` in `packages/contracts/src/accounts.ts`). Every other window and navigation stays blocked. Changes to the preload script require a restart of the desktop app.

## Verification

- `pnpm smoke:accounts` exercises a simulated protocol: A/B/A routing, forks and restart.
- `pnpm smoke:accounts-native` requires `CADREGA_NATIVE_ACCOUNT_SMOKE=1`, `CADREGA_ACCOUNTS_DIR` and exactly two already-connected accounts. It sends small real turns and therefore uses their quota. It never signs in, signs out or purchases anything.
- The unit tests for `codex-accounts`, the catalog, permissions and voice routing run as part of `pnpm test`.
