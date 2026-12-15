# Terminal and conversation processes

Each conversation can run long-lived processes (development servers, watchers) in managed PTYs. `packages/terminal` owns the PTYs, their output buffers, process detection and the agent CLI; the core controls their lifetime and the renderer only draws views. Closing a tab, switching chat or ending a turn never stops a server; quitting the app closes the managed PTYs.

## User interface

The Terminal tab lets the user pick a session, open a new one, clear it, stop it, or remove a session that has exited. The activity summary lists the managed commands and the TCP listeners attributed to the chat, with a stop action and, when available, a link to the exact terminal. The list shows the first six processes; «Mostra altri N» ("show N more") expands the rest. There is no separate environment panel.

## Agent CLI

The core gives each agent session the correct runtime and path of `dist/core/environment.mjs` in its instructions:

```text
start --command 'npm run dev' --title 'Dev server'
list
read TERMINAL_ID --offset 0
stop RESOURCE_ID
```

`start` maps to `terminal.open`, `list` to `environment.list`, `read` to `terminal.read` and `stop` to `environment.stop` (`packages/terminal/src/cli.ts`). The process runs in the foreground in the conversation's folder, with no turn timeout. The `/environment` endpoint authenticates the token, derives the chat from its scope and accepts only those four methods. Terminals do not inherit Cadrega or Electron credentials.

## Attribution

Every managed process inherits `CADREGA_PROCESS_OWNER=<namespace>:<chat>`, specific to the installation and the chat; PTYs also carry their own ID. `ps` and `lsof` attribute listeners only by that marker, never by process name or folder. The environment is read solely to extract the marker and is never exposed to the renderer. Because the namespace is persisted, listeners that survive a crash can be found again (`leftovers.ts`), although their PTYs and logs cannot be recreated.

Detection covers POSIX TCP listeners that carry the inherited marker. It does not attribute remote servers, containers that strip the variable, UDP sockets, or pre-existing processes without the marker. A watcher with no ports must be started through the managed CLI to be visible. For processes started outside the PTYs, logs remain in the agent's original activity. A listener is not necessarily HTTP.

## Limits

| Resource | Limit |
| --- | --- |
| Output retained per PTY | 262,144 UTF-16 units (`OutputRing`) |
| Read page | 32,768 units, absolute cursor, explicit reset when the reader has fallen behind |
| xterm scrollback | 2,000 lines |
| Active PTYs | 16 per chat, 64 in total |
| Retained sessions | 96 |

The visible terminal waits for output to be consumed before requesting more pages; previews read only the tail. No limit ever terminates active work.

**Polling.** The Terminal tab reads its PTY's output by polling (`createTerminalPoller` in `apps/renderer/src/TerminalPanel.tsx`). While output arrives it reads every 120 ms; when a read brings nothing it backs off to 250, 500 and then 1,000 ms (`TERMINAL_POLL_DELAYS_MS`). A key typed, a resize, the tab coming back into view or new output returns it to 120 ms at once, and a full page is followed by the next without waiting. A hidden window or a tab kept off screen reads nothing, and finds its output on return. An idle terminal therefore costs one small request a second, not eight.

## Tests

`packages/terminal/src/*.test.ts` cover PTYs, input and resize, buffering, attribution and stopping. `pnpm smoke:terminal` additionally checks the UI and that servers keep running across navigation and reload. `CADREGA_NATIVE_SMOKE=1 pnpm smoke:terminal-native` uses a real provider to start a server through the CLI.
