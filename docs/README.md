# Cadrega documentation

These pages describe the implementation of Cadrega 3.5: how it is built, how its parts fit together and how to configure, extend and verify it. Pages marked **Early Access / Experimental** describe features that work but whose interfaces may change.

## Start here

- **[Codebase map](codebase-map.md)**: read this first. The four layers (Rust/GPUI shell, React renderer, Electron, Node Core), which of them draws each part of the window and when, where every feature starts, and a "to change X, start here" list.
- [Architecture](architecture.md): processes, runtime boundaries, transport and persistence.
- [Modules](modules.md): which package owns what, and how to add a provider or a service.
- [Configuration](configuration.md): the `CADREGA_*` environment variables and configuration files.
- [Verification](verification.md): `pnpm check`, focused smokes, native-account tests and CI.
- [Native shell](native-shell.md): the Rust/GPUI desktop app on Metal, the Electron helper, the native composer, the interface language, signing and notarization.
- [Cross-platform](cross-platform.md) *(Experimental)*: the thin Electron desktop on Windows and Linux, as experimental packages or from source.
- [Connect](connect.md) *(Early Access)*: working with the Cadrega core of another computer through a relay.

## Conversation runtime

- [Events and subagents](runtime/events.md)
- [Timeline and long chats](runtime/timeline.md)
- [Chat replies, links, images and deferred questions](runtime/chat-replies.md)
- [Session context](runtime/context.md)
- [Message queue and steering](runtime/queue.md)
- [Permissions](runtime/permissions.md)
- [History CLI and attached chats](runtime/history.md)
- [Workspace: tabs, composer and activity panel](runtime/workspace.md)

## Providers

- [Codex accounts and provider settings](providers/accounts.md)
- [Claude Code](providers/claude.md)
- [Grok](providers/grok.md)
- [Meta Code](providers/meta.md)
- [Antigravity](providers/antigravity.md)
- [OpenCode](providers/opencode.md)
- [Mistral Vibe](providers/mistral.md)
- [Provider limits and failed turns](providers/limits.md)
- [Usage: limits and tokens per account](providers/usage.md)

## Features

- [Orchestra](features/orchestra.md) *(Early Access)*: chats that start and coordinate other chats.
- [Turn plan](features/turn-plan.md)
- [Bots and groups](features/bots.md)
- [Routines](features/routines.md)
- [Wallet](features/wallet.md): connections to other services and their credentials.
- [Browser](features/browser.md)
- [Artifacts](features/artifacts.md): the gallery, pins, exports and attaching canvases, pages, widgets and media to a message.
- [Canvas](features/canvas.md)
- [Spazio](features/spazio.md): pages and documents.
- [Styles](features/styles.md)
- [Voice and the pill](features/voice.md)
- [Images](features/images.md)
- [Visuals in chat](features/visuals.md)
- [Importing Codex chats](features/import.md)
- [Terminals and processes](features/terminal.md)
- [Review and files](features/review-files.md)
- [Checkpoints and forks](features/forks.md)
- [Pull requests](features/pull-requests.md)
- [Settings](features/settings.md)
- [Gestures and notices](features/gestures-and-notices.md)
- [Transcript view and sidebar](features/transcript-and-sidebar.md)

## Elsewhere in the repository

- [iOS client](../apps/ios/README.md) *(Early Access)*
- [Deploying the Connect relay](../services/relay/DEPLOY.md) *(Early Access)*

Superseded plans and dated reports are not kept in this folder; they remain available through Git history.
