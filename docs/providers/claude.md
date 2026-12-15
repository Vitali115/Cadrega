# Claude Code accounts and adapter

Cadrega drives Claude Code through the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`). Several Claude profiles can be configured side by side: the default profile reuses the system CLI login, and managed profiles are either a Claude subscription sign-in or an Anthropic API key. Each profile has its own name, colour, enable switch, native configuration directory and sessions. Codex accounts follow the same model and are described in [provider settings and Codex accounts](accounts.md).

## The SDK is an optional dependency

`@anthropic-ai/claude-agent-sdk` is declared in `optionalDependencies` of the root `package.json`, not in `dependencies`. It is distributed under its own proprietary licence, so:

- an install from sources (`pnpm install`) normally fetches it, together with the platform package that carries the native Claude Code CLI;
- the packaged Core never redistributes it: `scripts/package-core.mjs` excludes the SDK and its platform packages, and fails the build if one ends up in the payload.

No module imports the SDK statically. `packages/providers/src/claude-sdk.ts` is the single loader: it runs one guarded dynamic `import()` when the module is first evaluated and keeps the result.

- `claudeSdkAvailable()` reports whether the SDK loaded.
- `claudeSdk()` returns it, or throws.
- A missing package (`ERR_MODULE_NOT_FOUND` / `MODULE_NOT_FOUND`, also when wrapped as the `cause` of a loader error) becomes `ClaudeSdkUnavailableError` (code `CLAUDE_SDK_UNAVAILABLE`). Any other load failure is kept as is and thrown where Claude is used, not at start-up.

When the SDK is absent:

- the Core starts and serves every other provider normally;
- the model catalog reports Claude as unavailable, with the message that the optional package is not installed, instead of Claude models;
- account commands that need the native CLI (sign-in, `auth status`, sign-out) fail with the same error, because the CLI is resolved from the SDK's platform package (unless `CADREGA_CLAUDE_BINARY` points to one);
- usage reads, forks of Claude sessions and new Claude turns cannot run;
- the Claude dictation cleanup engine is listed as unavailable; other engines are unaffected.

To enable Claude on such an install, add the package beside the Core (for example `pnpm add @anthropic-ai/claude-agent-sdk`) and restart.

## Profiles

In **Settings › Providers**, **Add account** offers **Claude account** (subscription sign-in) and **Anthropic API key**; the dialog can still switch between the two. The model picker lists enabled profiles.

- **Sign-in.** **Sign in with Claude** opens the browser. If the loopback callback does not arrive, paste the full code returned by Claude into the dialog («Paste the sign-in code»).
- **API key.** Enter the key; it can be replaced later from the same settings.
- **Sign out** removes the login or the key of that profile. Profiles in use by chats or background work must be released first.
- A chat can change profile mid-conversation: the choice applies from the next turn, the Cadrega history stays single, and each profile keeps a separate native session. Background work keeps its original profile until it is stopped.

## Isolation and storage

- Managed profiles each get their own `CLAUDE_CONFIG_DIR` under `~/.cadrega/claude-accounts/<hash of the data dir>/`; `CADREGA_CLAUDE_ACCOUNTS_DIR` overrides the root (see [configuration](../configuration.md)). `HOME` is left unchanged so the correct macOS keychain stays reachable.
- OAuth credentials are managed by the Claude CLI; Cadrega neither reads nor copies tokens.
- API keys are stored in a private file (`0600`, inside a `0700` directory), separate from the profile registry. Neither the registry nor any renderer response contains the key.
- The default profile keeps the CLI's own environment.

For managed profiles, `claudeEnvironment()` (`packages/providers/src/claude-instance.ts`) builds each process environment:

1. it removes inherited `ANTHROPIC_*` variables, alternative OAuth tokens and Claude backend selectors;
2. it sets `CLAUDE_CONFIG_DIR` to the profile directory;
3. for API-key profiles only, it sets `ANTHROPIC_API_KEY` and `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1`. User and project settings still load, but they cannot replace the key, provider or endpoint chosen by the app, and the key never appears in process arguments.

Subscription profiles do not receive `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST`: with it the CLI expects the host to supply a token and ignores the sign-in it stored itself. Their protection is an identity check before the first prompt (`verifyClaudeIdentity`), which rejects API keys, external tokens and a different account. If the sign-in response lacks an email, Cadrega reads it from `auth status` before discarding the sign-in.

The backend keeps a fingerprint of the verified identity and a profile revision. A session holds a lease until it closes; sign-in, sign-out and key replacement are blocked while a profile is in use. Configurations and transcripts of different accounts stay separate through resume and fork.

## Boundary with the CLI

The SDK exposes the native controls `claudeAuthenticate`, `claudeOAuthCallback` and `claudeOAuthWaitForCompletion` at runtime. They are not part of its public type declarations, so their use is confined to `claude-accounts.ts`, which checks they are present before relying on them. The native CLI shipped with the SDK handles PKCE, the loopback callback and credential storage. Before opening the browser, Cadrega checks that the destination is an HTTPS URL on `claude.ai`, `claude.com`, `platform.claude.com` or `console.anthropic.com` (`claudeLoginUrl`). Status and sign-out use `auth status --json` and `auth logout`.

Sign-in and local reads use an SDK input that produces no messages, so they never send a request to the model.

## Catalog and plan

- The picker and the settings read the same per-account catalog: `supportedModels()` for Claude, `model/list` for Codex. There is no hard-coded model list; a model appears only when the runtime reports it. Effort and Fast capabilities come from the model metadata, and runtime aliases let saved selections be recognised without duplicating entries.
- For API-key profiles the native catalog is intersected with the authenticated `GET /v1/models` list (`claude-model-access.ts`). An error or incomplete read does not enable models by assumption, and the read sends no prompt.
- Subscription plans are read from the provider; there is no local plan/model matrix. An exhausted quota is not treated as a removed model, and usage history of earlier models is kept. Slots for models that are no longer available stay marked as such and are never mapped to another model.
- API keys have no subscription windows: usage reports them as unsupported rather than inventing values.
- An explicit refresh re-reads the account state as well. Settings and [Usage](usage.md) show the plan of the same instance, distinguishing API keys from subscriptions; refreshing the Usage panel also refreshes the catalog.

## Verification

`node scripts/smoke-claude-accounts-native.mjs` runs against a temporary empty profile: it checks the real `auth status` response, SDK initialisation, both OAuth URLs and the loopback callback, then stops the process and removes the directory. It does not open a browser or complete a real sign-in, and requires the SDK to be installed. Re-run it whenever the SDK version changes; the completed-callback path is covered by fixtures.

## References

- [Agent SDK (TypeScript)](https://platform.claude.com/docs/en/agent-sdk/typescript)
- [Models API](https://platform.claude.com/docs/en/api/models/list)
- [Model configuration](https://code.claude.com/docs/en/model-config)
- [Claude Code authentication](https://code.claude.com/docs/en/iam)
- [CLI reference](https://code.claude.com/docs/en/cli-reference)
- [Environment variables](https://code.claude.com/docs/en/env-vars)
