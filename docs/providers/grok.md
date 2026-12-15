# Grok

Grok is a native provider that can be selected in chats, loadouts and Bot settings. It shares the same journal, history CLI, approvals, context, message queue, executions, Browser and Canvas as the other providers; it adds no second implementation of the core. The adapter talks to the Grok CLI over ACP (Agent Client Protocol) on stdio.

## Setup

- Install the Grok CLI. Run `grok login` to use the local account, or set `XAI_API_KEY` in the environment that starts Cadrega.
- `CADREGA_GROK_BINARY` selects an explicit executable (default `grok`; see [configuration](../configuration.md)).
- Authentication is never interactive from Cadrega. If it is missing, the catalog shows the error («run `grok login` or configure XAI_API_KEY») without blocking other providers.
- Models and reasoning levels come from the native catalog; no version list is fixed in the app. A Fast variant published by Grok is a separate model, not a Codex-style tier. The catalog uses the common five-minute cache and supports manual refresh.

## Modules

All in `packages/providers/src/`.

| Module | Role |
|---|---|
| `grok-protocol.ts` | Starts an isolated `grok agent --no-leader stdio` process (never attaching to the CLI's shared leader), with consistent `cwd` and `PWD`. Handles ACP JSON-RPC, authentication, catalog, attachments and MCP configuration. |
| `grok.ts` | Sessions (`session/new` / `session/load`), model and reasoning, permissions, questions, plans awaiting approval, native steering, cancellation and checkpoints. Prompts never time out while the model works or waits for the user; control commands do. |
| `grok-normalizer.ts` | Maps text, reasoning, tools (input, output, diffs), plans, context, subagents and background commands to Cadrega events. Replayed history is suppressed, identified events are de-duplicated, and child lanes stay separate from a Bot's final answer. |
| `grok-session.ts` | Keeps the process alive while native work is running. Events arriving between turns go into a bounded buffer and open a core continuation; both `x.ai/session/prompt_complete` and the `turn_completed` of an automatic resume are handled. Re-binds MCP access to the current turn. |
| `session-mcp.ts` | Per-session loopback HTTP MCP bridge with a stable credential for parent and children. Each request is forwarded with the token of the active turn only; between turns it asks the core for a continuation instead of reusing an expired token. Abort and close revoke access. This keeps already-started child agents working, since changing the main session's MCP servers does not update their clients. |
| `grok-fork.ts` | Native historical fork with an inclusive prompt index, in the same workspace or in one prepared by the Git service. Before publishing, it checks identity, `cwd` and a hash of the exact transcript prefix, read page by page. A failure is never turned into a fresh session without history. |

Resuming a session without new deltas uses `session/load` with replay suppressed. No third-party code is loaded at runtime. Wire references: [Grok CLI source](https://github.com/xai-org/grok-build) and [headless / ACP documentation](https://docs.x.ai/build/cli/headless-scripting).

## Instructions, Browser, Canvas

- The Bot profile and the instructions for the history CLI, Browser and Canvas are sent as a dedicated block at the start of every new ACP prompt, replacing the previous block. An empty profile also replaces the previous one.
- Each conversation/workspace has its own native session, as with the other adapters.
- Browser, Canvas and the other Cadrega tools are loopback HTTP MCP servers with tokens issued by the core, never global CLI configuration. HTTP MCP support is negotiated before the turn.
- The ACP client `fs` and `terminal` capabilities are disabled: Grok runs its own tools behind its own permission gate.

## Permissions and questions

- Modes: Manual (ask), Auto, Accept edits and Full access. Starting and loading a session always set the mode explicitly, so a session never inherits full access from a previous one by accident.
- Accept edits approves a single ACP request of kind `edit` and keeps asking for commands and MCP calls.
- Persistent options are shown only when Grok offers them, with their duration.
- Bots start with full access, as with Claude and Codex.
- Native questions become Cadrega question cards (multiple choice, free text, skip, interrupt). Plans awaiting approval are distinct from progress plans.

## Limits

- Changing permissions during a turn takes effect from the next turn. Grok's live-change extension is an unacknowledged notification, so Cadrega does not present it as applied.
- Inline images are sent only when the agent declares `promptCapabilities.image`. Otherwise attachments are passed as file paths for Grok's own tools. Browser MCP screenshots work either way.
- Context usage comes from native observations, not cumulative billing tokens or local estimates. Categories that cannot be reconciled are left out.
- The kept-alive process preserves background work for the lifetime of the core. After the core stops, nothing promises that external processes or children survived: the journal keeps their states and the next turn resumes the native session.
- Errors from authentication, resume, MCP, steering or fork stay visible. There is no silent fallback to another conversation or model.

## Verification

```sh
pnpm check
CADREGA_NATIVE_SMOKE=1 pnpm smoke:grok
CADREGA_NATIVE_SMOKE=1 pnpm smoke:grok --agents-only
CADREGA_NATIVE_SMOKE=1 pnpm smoke:grok --commands-only
CADREGA_NATIVE_SMOKE=1 pnpm smoke:grok --controls-only
CADREGA_NATIVE_SMOKE=1 node scripts/smoke-grok-protocol.mjs
CADREGA_NATIVE_SMOKE=1 CADREGA_BROWSER_PROVIDER=grok pnpm smoke:browser
```

Native smokes use the local Grok account and isolated temporary folders, and need a recent build. The protocol checks cover going back from full access to manual with a denied command, a historical fork that excludes the following turn, and resume across two working directories. Unit tests cover replay, correlated completions, continuations, renewed MCP tokens, questions, edit-only approval, cancellation, context, background output and rejection of non-equivalent forks; core Bot tests switch Grok → Claude → Codex → Grok with independent bindings.

Results are written to `.test-data/reports/grok-*.json` and `.test-data/reports/browser-grok.json`.
