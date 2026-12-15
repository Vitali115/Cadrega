# Meta Code

Cadrega uses the official Node package `@muse-code/sdk` to start the local Meta Code CLI as `muse serve --trust-workspace` and talk to it over MSP. No separate API key is needed: the adapter uses the sign-in already configured in Meta Code.

## Setup

The CLI is looked up on `PATH`, then in `~/.local/bin` (`muse`, or `muse.exe` on Windows). `CADREGA_META_BINARY` selects another installation (see [configuration](../configuration.md)). If none is found, the provider reports «Meta Code CLI not found. Install muse or set CADREGA_META_BINARY.»

## Behaviour

- **Catalog.** Meta Code appears in the catalog, the model picker and Bot settings. Models, descriptions and reasoning effort come from `model/list`, including any variants and terms the provider publishes. There is no app-side model list.
- **Sessions.** Each conversation keeps a Meta session independent of its sessions with other providers. Resume checks identity and workspace and re-applies the selected model and permissions. The current Bot profile and the Cadrega instructions accompany every new turn.
- **Events.** Text, reasoning, tool input/output, plans, context usage and results become Cadrega events. Identifiers include session and item; revisions and cursors prevent duplicates. Gaps are recovered in order through MSP paging before the next stream is consumed.
- **Subagents.** Subagents have native lanes and identities, links to their parent and support for nested children. The Cadrega turn stays open while they work in the background and during the parent's automatic follow-up answer. Stopping a child uses `subagent/stop` or `task/stop`; stopping the turn uses `turn/cancel`. Steering requires a native receipt for the expected turn.
- **Tools.** The history CLI receives the same instructions and conversation-scoped credentials as with other providers. Browser, Canvas and Bots are exposed as session MCP servers through the Cadrega bridge, with turn-scoped credentials. No global MCP configuration is rewritten.
- **Bots.** A Bot can use Meta Code as its provider, with its profile, dedicated directory and persistent session. A Meta chat can message Bots when that option is enabled in settings; incoming messages can start the reply turn.
- **Approvals and questions.** Approvals keep the options and scopes offered by the provider, even when the request changes stage. Native questions become Cadrega question cards. In Full access, native requests for known subjects are approved for that single action only, without saving new persistent rules.

## Permissions

| Cadrega mode | MSP mode | CLI flag |
|---|---|---|
| Native permissions | `onRequest` (the CLI's own sandbox and policy) | none |
| Full access | `allowAll` | `--disable-sandbox` |

The TUI's Read-only and Auto-review menus have no verified controllable equivalent in `muse serve`, so they are not offered. A permission change during a turn goes through the core's existing safe-restart path.

## Known limits

- **Subagent identity.** The Muse 1.4 CLI does not project native subagent items into the MSP stream, and `view/subscribe` answers `sessionNotFound` for their transcripts (which `session/read` and `view/page` can read). For this reason only, `meta-native-children.ts` reads the `subagent_control` identity and lifecycle records from the exact `session.jsonl` announced by the server, after checking that the path lies under Muse's sessions directory and belongs to that session. Child text still comes through MSP. The reader is bounded in memory, size, number of children and pages, and never interprets prose or tool output as agent identity.
- **Provisional terminals.** The projection of a still-running child can synthesise `incomplete` on the cursor that the real result will later occupy; the adapter does not consume that provisional terminal. A child's registration can also arrive after `start_attested`; the read is retried without creating or restarting another session.
- **Forks.** An MSP fork stays in the source workspace; a fork into another worktree is rejected explicitly (`meta-fork.ts`). Forking from the latest completed turn works; an earlier checkpoint can be rejected with `forkBoundaryInvalid`, which Cadrega reports without falling back to newer content. Transcripts are never copied to imitate a native fork.
- **Truncated output.** Output that Muse exposes as truncated stays marked truncated; the adapter keeps the visible text and the patch summary. Workspace Git information still comes from the existing diff service.
- **Context.** Context usage comes from `session/contextUsage`, not cumulative billing tokens.
- **Subagent detail.** Meta events carry `agent.activationId`, including for nested children, so the subagent detail panel can find the activation. For older stored history the panel falls back to `parentItemId`; when no time is available it still offers the answer and copy, without showing an invented time.

## Verification

`pnpm check` runs typecheck, the unit suite, the Browser fixtures, the build and the persistent-runtime smoke.

The following probes use the local account, temporary directories and databases, synthetic pages and test Bots:

```sh
CADREGA_NATIVE_SMOKE=1 pnpm smoke:meta
CADREGA_NATIVE_SMOKE=1 pnpm smoke:meta -- --agents-only
CADREGA_NATIVE_SMOKE=1 pnpm smoke:meta -- --bots-only
CADREGA_NATIVE_SMOKE=1 pnpm smoke:meta -- --controls-only
CADREGA_NATIVE_SMOKE=1 CADREGA_BROWSER_PROVIDER=meta pnpm smoke:browser
```

Credential-free summaries are written to `.test-data/reports/meta-*.json` and `.test-data/reports/browser-meta.json`. The Browser probe checks the actual field value, the click count, the screenshot and that no lease or debugger is left active. The Bot probe checks the round trip and the resume in the original chat. The subagent probe reads the child's activity, Canvas after the parent's answer, and stopping the child.

## References

- [Muse Code SDK](https://github.com/meta-models/muse-code-sdk)
- [MSP and SDK documentation](https://meta-models.github.io/muse-code-sdk/next/)
- The local CLI's TypeScript schema: `muse schema generate-ts`.
