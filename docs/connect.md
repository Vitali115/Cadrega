# Connect

> **Early Access / Experimental.** Connect works end to end but its protocol, settings and limits may change between releases. Pair only computers you own.

Connect lets one Cadrega window work with the Cadrega core of another computer: read and drive its chats, start chats in its projects, use its Bots, and entrust it with jobs whose result comes back to the chat that asked. The two computers only need to reach the internet, not the same network. The core runs on the computer that does the work, next to its files, agents and provider accounts; windows attach to it and reattach after sleep or network changes.

Code: `packages/connect` (identity, channel, host, client, pairing, broker), `services/relay` (the relay), `packages/core/src/cli.ts` (the `cadrega-core` command), `packages/core/src/jobs.ts` and `delegations.ts` (jobs).

## Architecture

```
window (this computer)                                   core (other computer)
  shell / broker ── connect client ═══ TLS 1.3 + HTTP/2 ═══ connect host ── core (127.0.0.1)
                          │          end-to-end, pinned keys        │
                          └──────── relay (Cloudflare or Node) ─────┘
                                     forwards sealed bytes only
```

- **Core-to-core.** Every computer runs its own core. The core always binds to `127.0.0.1`; nothing on a computer listens for other machines unless explicitly enabled. The Connect host forwards authenticated requests to the local core and proves, with an HMAC challenge, that it is talking to the core that owns the data directory.
- **Channel.** Between a window and a remote core there is a single byte stream (the relay, or a direct LAN route when enabled) carrying TLS 1.3 with Ed25519 keys on both sides and HTTP/2 inside. Each computer has a self-signed identity in its data directory; the peer's public key is pinned at pairing time and compared on every connection. The relay sees neither content nor tokens and cannot act on a core.
- **Relay.** Two computers on different networks cannot reach each other directly, so each one dials out to a relay that joins the two connections and passes sealed bytes. The relay has no accounts and no registry. It runs as a Cloudflare Worker with Durable Objects created in the EU jurisdiction, or as a small Node server for self-hosting and tests. Every route, message and limit is listed in `services/relay/src/protocol.ts`. Cadrega names a [default relay](#the-default-relay), `wss://relay.cadrega.app`; see `services/relay/DEPLOY.md` to deploy your own.
- **Direct route.** On a home network a host started with `--direct` can also accept connections on private addresses; the client races the direct route against the relay and keeps whichever verifies first.

## The default relay

Cadrega ships with a default public relay, so that Connect works without deploying anything first:

```
wss://relay.cadrega.app
```

- **Off by default.** Connect is off on a new installation («Raggiungibile» in Settings › Computer). Naming the relay dials nothing: while the switch is off and no computer is paired, Cadrega creates no Connect file, starts no Connect process and opens no connection to the relay. It connects once you turn «Raggiungibile» on or pair a computer, and from then on to reach the computers you paired.
- **What it is.** The Worker of `services/relay`, on Cloudflare Workers with Durable Objects created in the EU jurisdiction: rooms, pairings and every forwarded byte are handled by objects that run and store in the EU, behind a stateless routing Worker at Cloudflare's edge. It has no accounts and no registry, and its logging is off (Workers Logs, invocation logs, traces and Logpush; the code has no `console` calls). It keeps only each room's public key and an expiry.
- **What it can and cannot see.** Everything that crosses it is sealed end to end between your computers: TLS 1.3 with Ed25519 keys pinned at pairing, which you confirm by comparing four words on both screens. The relay sees no chats, files or provider tokens, and it cannot act on a core. Like any server, it and the network it runs on handle the addresses that connect and the size and timing of what passes; the Worker records none of it.
- **What runs there.** The module is `services/relay/deploy/worker.js`, built from `services/relay/src` with no network access; its SHA-256 is in `services/relay/deploy/SHA256SUMS`, and `node build.mjs --check` (in `services/relay`) rebuilds it and fails if `deploy/` is not what the sources make. Cloudflare lets only the owning account download a deployed Worker, so you cannot fetch the running module yourself. The channel does not rest on that: the relay never holds a key that opens it.
- **Early Access, best effort.** There is no service guarantee and no quota of ours beyond the relay's own bounds (`LIMITS` in `services/relay/src/protocol.ts`). If you need more control, run your own.
- **Your own relay instead.** Deploy one with [`services/relay/DEPLOY.md`](../services/relay/DEPLOY.md) and name it in **Settings › Computer › Avanzate › Ponte**, or with `CADREGA_RELAY_URL` for `cadrega-core`. Nothing is limited when you do. A computer's room belongs to one relay: changing the relay of a computer that others can enter means pairing those computers again. **Usa il ponte di Cadrega**, in the same place, puts the default back.

The address is saved per computer in `connect/settings.json` in the data directory (`bridge`). A file that never named a relay uses the default; an address you saved is kept as it is; a relay you cleared stays cleared, and then no computer on another network can pair or enter until you name one.

## Pairing

Pairing exchanges the two computers' keys through the relay and asks the person to confirm on both screens:

1. The computer to be reached shows a pairing code.
2. The other computer enters the code.
3. Both screens show **four verification words**, derived from the session's keying material and both sides' nonces. Compare them; confirm on both computers only if they are identical. A party in the middle cannot make both sets of words match.
4. Each computer stores the other's key fingerprint in its trust list.

A pairing code expires after 10 minutes. Removing a computer from the trust list closes its sessions.

In the desktop app, pairing and the list of paired computers are in **Settings › Computer**: turn on «Raggiungibile» on the computer to be reached, then pair. Windows on other computers appear in the same sidebar and Panoramica as local chats.

## Running a headless core

`cadrega-core` runs a core without a window, for example on a Linux server or an always-on Mac:

```sh
cadrega-core start [--data DIR] [--port PORT] [--name NAME] [--connect]
cadrega-core status [--data DIR]
cadrega-core pair [--data DIR]
cadrega-core pair-accept CODE [--data DIR]
```

- `--connect` makes the core reachable through a relay. Without it the core reaches no relay.
- The relay is `CADREGA_RELAY_URL` when set; otherwise the one saved in Connect settings; otherwise the default, `wss://relay.cadrega.app`. A relay that was cleared in Connect settings is not replaced by the default: the command stops and asks for `CADREGA_RELAY_URL`.
- `--host` accepts only `127.0.0.1`; remote access always goes through Connect.
- The data directory defaults to `CADREGA_DATA_DIR`, then `~/.cadrega3`.
- `pair` shows a code to enter on the other computer; `pair-accept` enters a code shown elsewhere. Compare the verification words before answering yes.

Prebuilt core archives are produced for `darwin-arm64`, `linux-x64` and `linux-arm64` (`scripts/package-core.mjs`, `scripts/install-core.sh`). The core tarball does not include the optional Claude Agent SDK. It carries the ONNX runtime for its own target, so meaning-based search runs on Linux with the ONNX models (glibc 2.28 or later); only the engine built into macOS is missing there. There is no archive for Windows.

## Jobs between computers

An agent can entrust a job to a paired computer with the `cadrega_computers` MCP tools:

| Tool | Purpose |
| --- | --- |
| `computers_list` | Paired computers, whether each is reachable now and accepts jobs, and the providers it offers |
| `job_start` | Start a job: it becomes an ordinary chat on that computer, using that computer's accounts and limits |
| `job_list`, `job_send`, `job_stop` | Follow, steer and stop the jobs of this chat |
| `job_wait` | A short wait when the agent's next step needs the result |

The job's report is delivered once to the chat that asked, as a new message, even across restarts of either app. A question the job asks is answered by a person on the computer that runs it. Each computer decides in **Settings › Computer** whether it accepts jobs from its other computers and which providers a job may use.

## Security notes

- The core binds only to loopback; the Connect host listens only on loopback or, with `--direct`, on private addresses.
- Identity and trust files must be owned by the user and not readable or writable by others; otherwise Connect refuses to start.
- Paired computers are trusted with the same powers as a local window: a paired computer can run agents in the other computer's projects. Pair only computers you control.
- Each computer keeps its own provider credentials; they never cross the channel.
- The relay, the default one or yours, is outside the trust boundary: it forwards sealed bytes and is never given a key. A relay that misbehaves can refuse or drop connections; it cannot read or alter what passes.

## Current limits

- A restarted remote core closes the windows attached to it; reopen them.
- Some surfaces of a remote chat are read-only or placeholders (remote media, part of the panels).
- Driving another computer's built-in browser pages from this window is not available.
- The default relay is best effort, with no service guarantee. A relay of your own is fully supported (`services/relay/DEPLOY.md`).

See also [configuration](configuration.md) and [architecture](architecture.md).
