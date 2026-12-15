# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 3.5.x (`v3.5.0` and later patch releases) | Yes |
| Earlier versions | No |

Security fixes are made on the latest 3.5.x release. Early Access / Experimental modules (Connect and the relay, the iOS companion, Orchestra, external apps, and the Windows and Linux desktop preview) are in scope, but their interfaces may change as part of a fix.

## Reporting a vulnerability

**Do not open a public issue, discussion or pull request for a security vulnerability.**

Report it privately through GitHub Security Advisories:

**<https://github.com/Vitali115/Cadrega/security/advisories/new>**

Please include:

- the affected component (for example the Core, the native shell, the Wallet, Connect or the relay) and the Cadrega version or commit;
- your platform (macOS, Linux, Windows or iOS, and architecture);
- steps to reproduce, or a proof of concept;
- the impact you expect (what an attacker can read, change or run);
- any suggested fix or mitigation.

Do not include real credentials, tokens or personal data in a report; redact them.

### What to expect

Cadrega is maintained by a small open-source team, so response times are best effort:

- **Acknowledgement**: within 5 business days.
- **Initial assessment**: within 10 business days of the acknowledgement, including whether the report is accepted.
- **Fix and disclosure**: coordinated with you through the advisory. We aim to release a fix before details are published and will credit you in the advisory unless you prefer otherwise.

Please give us a reasonable time to fix the issue before disclosing it publicly.

## Security architecture

The following boundaries describe what Cadrega is designed to protect. A report that crosses one of them is in scope. For detail, see [architecture](docs/architecture.md), [Connect](docs/connect.md#security-notes), [Wallet](docs/features/wallet.md) and [history](docs/runtime/history.md#secret-redaction).

### Local Core and loopback access

The Core is a local Node process that binds only to `127.0.0.1`. Every launch generates a random 256-bit token; the native shell and the Electron helper present it as a bearer token, and requests without a valid credential are refused. The Core serves the web renderer with a Content Security Policy, validates RPC input and rejects foreign origins. Agent tools (MCP servers, the history command, the Wallet proxy) receive tokens scoped to their session.

### Provider sessions, terminals and processes

Provider credentials stay with each provider's own CLI; managed Codex and Claude Code accounts use isolated home directories per account. Long-running processes run in managed PTYs owned by the Core (`packages/terminal`), each marked with an owner specific to the installation and the chat so that they are attributed to the right conversation; their environment is never exposed to the renderer.

Agents run with the permissions you grant them in each chat and can execute commands on your machine. Running an agent in a folder you do not trust, or approving its actions without reading them, is outside what Cadrega can protect against.

### Wallet credential proxy

Credentials for external services are held by the Wallet. They are sealed through the operating system's keychain by the desktop process and are never given to a provider or placed in a prompt: providers receive a loopback URL and a session token, and the Wallet proxy swaps it for the real credential on the way out. No tool can read or add a credential, and the Wallet refuses to keep secrets when no system keychain is available.

### Apps *(Experimental)*

An app is a package you install from a local folder or from a Git repository over HTTPS; there is no central catalog and no review of third-party packages. Reading a package to preview it runs nothing of it: a repository is cloned without hooks or submodules, and the package is read as text. An app's page is shown in a sandboxed frame with an opaque origin and can reach only the addresses its package declares.

That boundary covers the page only. Once an app is installed, the local `stdio` MCP servers it brings are programs started on your computer with your user's permissions. They receive a narrow environment (their own variables and secrets, your `PATH`, and a few basics such as `HOME` and `USER`), but they are not confined by an operating-system sandbox and can read and write what you can. Install only apps you trust. A way for a previewed package to run code before installation, or for an app's page to escape its frame, is in scope.

### Connect and the relay *(Early Access)*

Between a window and a remote Core, Connect carries TLS 1.3 with Ed25519 identities on both sides, end to end. Each peer's public key is pinned at pairing time and checked on every connection; pairing requires confirmation on both screens and codes expire after 10 minutes. The relay forwards bytes only: it sees neither content nor tokens and cannot act on a Core. A paired computer is trusted with the same powers as a local window, so pair only computers you control.

### History redaction

Agents read past chats only through the read-only `cadrega-history` command, with a token bound to their session. When "Hide secrets from agents" is on (the default), keys, tokens and passwords in its output are replaced with `[REDACTED]` before the text leaves the Core, because what one session reads may reach another provider's model.

### Tests never touch live data

Repository checks are guarded so that they cannot act on an installed Cadrega or a person's real data. The native shield (`apps/shell/src/shield.rs`, launched through `scripts/check-shell.mjs`) refuses to run an unbundled shell against an installed app or its data directory. Every process start in tracked tests and checks must be approved in `scripts/check-shell-allowlist.json`, which `scripts/check-shell-guard.mjs` enforces. Bypassing these guards is considered a security issue.

## Out of scope

- Vulnerabilities in provider CLIs, model providers or third-party services themselves (report them to their vendors).
- Actions an agent performs with permissions you granted.
- What the local servers of an app you chose to install do with your user's permissions.
- Attacks that require an already compromised user account or administrator access on the machine running Cadrega.
- Builds you sign and distribute yourself; Cadrega's own bundles are signed ad hoc for local use.
