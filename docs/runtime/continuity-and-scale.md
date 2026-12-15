# Smart Continuity, Scale, and Multi-Device Orchestra (v2)

This document records the architecture, invariants, measured benchmarks, live verification results, and engineering lessons of **History & Orchestra v2** (shipped in `release/3.5.0`, commit `a28b854c0` and verified on `d01ab6460` / `d2796c141`).

Together, these two subsystems remove the two main failure modes of long multi-provider workflows:
1. **Cold context switches and lost sessions** when a conversation changes provider, account, or loses its native rollout file.
2. **Orchestra scale bottlenecks** on large trees (30–200+ started chats, deep DAGs, long score answers, and tasks spanning paired Computers over Connect).

---

## 1. Pull-First Smart Continuity (Session Bridge)

Cadrega stays **pull-first**: full transcripts are never injected into a model's context, and `cadrega-history` remains the single read-only channel for deep inspection. When a native provider session is bound to a conversation that already has turns it has not seen — because the person switched provider/account, or because the native session was lost — `packages/core/src/session-bridge.ts` prepends a bounded, scrubbed **session bridge** once on that turn.

### Modes and Hard Budgets

`decide(input)` selects one of five modes:

| Mode | Condition | Character Cap | Behavior |
| --- | --- | ---: | --- |
| `fresh_chat` | `priorTurns === 0` | **0 B** | Zero overhead on new chats; no bridge emitted. |
| `none` | Continuation or `digest.total === 0` | **0 B** | Session is already caught up (`knownThrough` covers all turns). |
| `short_bridge` | History ON and `1 ≤ missed ≤ 3` | **6,000** | Compact digest of the 1–3 missed turns (user ask + final assistant answer, head/tail excerpted cleanly on code-point boundaries). Lets the new model answer immediately with **0 `cadrega-history` tool calls**. |
| `long_index` | History ON and `missed > 3` | **3,500** | Bounded table of contents (up to 8 recent turns) plus the exact `cadrega-history turns --after <seq>` command so the model pulls only what it needs. |
| `history_off` | History OFF (`history.json` `enabled: false`) | **500** | Neutral notice stating how many prior turns are hidden, with zero chat text and no `cadrega-history` command. |

### Safety and Wire Invariants

- **Anti-duplication (`bridgePrefix` vs `instruction`):** The bridge is composed once for the switch turn and attached as a turn-level prefix (`ProviderContext.text` / `bridgePrefix`), never permanently embedded into system instructions. Once the turn settles and advances the session watermark, follow-up turns on the same session emit `none` (0 extra bridge records).
- **Defense-in-depth scrubbing:** Every string quoted in a bridge passes through `scrubSecrets` (`packages/shared/src/secrets.ts`) plus dedicated redaction of private binding fields (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `CADREGA_HISTORY_URL`, `CADREGA_HISTORY_TOKEN`, `providerInstanceId`, `accountId`, `accountName`), `/history` loopback URLs, split-PEM head/tail boundaries, control/BiDi characters, and leading `[Cadrega` spoofing markers (rewritten to `(Cadrega`).
- **Visible receipt (`ItemDetail.bridge`):** When a bridge is injected on a switch, `engine.ts` attaches a typed `BridgeReceipt` (`mode`, `missed`, `fromOrdinal`, `toOrdinal`, `afterSeq`, `throughSeq`, `providers`, `chars`, `truncated`, `masked`, optional `lost`) to the «Modello» notice item (`WorkLog.tsx` renders it via `item.bridge`).
- **Live diagnostics:** Setting `CADREGA_BRIDGE_TRACE=1` writes one scrubbed JSONL line per emitted bridge to `<dataDir>/diagnostics/bridge.jsonl` (`0600`).
- **Unified `sessionLost` recovery:** Across all 5 provider adapters (`codex`, `claude`, `antigravity`, `grok`, `opencode`), missing rollouts (`not_found`) and oversized native frames (`frame_too_large`) map to a unified `sessionLost` signal. The engine emits a clean «Sessione nuova» notice (guarded against `NaN` size formatting), opens a fresh native session, and bridges the missed turns automatically.
- **FTS5 literal search & incremental turn lookup:** `packages/persistence/src/history.ts` and `cadrega-history` support literal symbol queries that previously tripped raw FTS5 syntax — including Unicode arrows (`→`), shell variables (`$HOME`), and punctuation (`C++`) — alongside `turns --after <seq>` for delta inspection.

---

## 2. Orchestra v2: Scale, Isolation, and Multi-Device DAGs

All new scale and continuity modules live under `packages/core/src/orchestra-*.ts` and `packages/persistence/src/orchestra-plan-store.ts`, wired through `packages/core/src/orchestra.ts` and `engine.ts`:

| Capability | Module | Invariant / Design |
| --- | --- | --- |
| **Priority `composeTreeMemory`** | `work-compose.ts` / `orchestra.ts` | Ranks active/blocked/pending chats and open scores first before settled history, eliminating blind instants on large unsorted trees within the 1,400-char memory budget. |
| **Bounded MCP Wire Paging** | `orchestra-pages.ts` / `orchestra-mcp.ts` | Caps `orchestra_list` and tree tool payloads at **24,576 bytes UTF-8** with stable cursor pagination so large trees never blow provider tool-result limits. |
| **Water-Filling Score Answers** | `orchestra-answers.ts` | Distributes the 16,000-character upstream budget fairly across dependencies (short answers stay intact; long answers get remaining headroom with head/tail preservation and exact Unicode code-point `--offset` continuation hints). |
| **Soft-Trimmed Roles** | `orchestra-input` / `orchestra.ts` | Long role strings are softly trimmed at word boundaries (≤ 40 chars) instead of hard-failing `orchestra_start` / `orchestra_score`. |
| **Deadline Extension (`add_minutes`)** | `orchestra-deadline.ts` | Extends an active turn's deadline cleanly via `orchestra_set` without restarting the child chat. |
| **Clean HEAD Worktrees without `fork`** | `orchestra-worktree.ts` | `workspace: "worktree"` works directly from `context: "prompt"` or `"history"` (no `fork` required), using a durable prepared→created→bound manifest under `.cadrega-orchestra/<id>.json`, symlink/device/inode verification before every turn, and crash-safe reconciliation. |
| **Explicit Child Handoff** | `orchestra-handoff.ts` | `cadrega-handoff` records structured handoff summaries on a child chat for crisp upstream reporting and resume continuity. |
| **Anti-Race `LiveQuestions`** | `orchestra-questions.ts` | Prevents stale `orchestra_answer` calls from colliding with resolved or superseded questions on rapidly advancing child chats. |
| **Multi-Device Score DAGs (`peer.job.plan.*`)** | `orchestra-remote.ts` + `orchestra-plan-store.ts` | A single `orchestra_score` can mix local tasks and remote `computer` tasks (`local → remote → local`) using negotiated `peer.job.plan.{start,send,state}` verbs over Connect. Plans, remote reports, and pending intents persist in dedicated SQLite tables (`orchestra_mixed_plans`, `orchestra_remote_reports`, `orchestra_plan_intents`) while public views expose only the Computer's name, never its pin. |

### Downgrade-Safe Lazy Plan Store

`packages/persistence/src/database.ts` uses a read-only probe (`PLAN_TABLE_PROBE_SQL` / `existingPlanStore()`) at startup and on read paths (`planScores()`, `planIntents()`). Legacy archives that have never created a multi-device plan execute **zero** `CREATE TABLE` DDL on open, preserving byte-level downgrade safety across all 150 differential archive seeds; the plan tables are created lazily on the first actual mixed-plan write.

---

## 3. Measured Benchmarks (`103eac6e0` vs `release/3.5.0`)

Measured with `outputs/orchestrazione-cadrega-t3-2026-12-13.mjs --candidate-root <release-3.5.0> --json` against the pre-v2 baseline `103eac6e0` on a real 116-turn / 61-child / 9-score unsorted Orchestra trace:

| Metric | Baseline (`103eac6e0`) | History & Orchestra v2 (`release/3.5.0`) |
| --- | ---: | ---: |
| `treeMemory` active presences visible | `51 / 145` | **`145 / 145` (100%)** |
| `treeMemory` all-visible instants | `14 / 60` | **`60 / 60` (100%)** |
| `treeMemory` blind instants | `42 / 60` | **`0 / 60`** |
| `treeMemory` cutoff accuracy | `0 / 2` | **`2 / 2`** |
| Water-filling score answers (`[9495, 6528]` in 16k) | Equal-split truncation | **`[9472, 6528]`** (`shortAnswerIntact: true`, `hardwareWarningPreserved: true`, exact code-point `--offset`) |
| Role soft-trim (48-char input) | Hard validation error | **39 chars** (`trimmed: true`) |
| MCP wire payload cap (`orchestra_list`) | Unbounded | **24,576 bytes UTF-8** |
| Session Bridge: fresh chat | — | **0 B** |
| Session Bridge: 2-turn switch (`short_bridge`) | — | **480 B** (`shortBridgeRedacted: true`) |
| Session Bridge: 12-turn switch (`long_index`) | — | **1,041 B** (includes `turns --after`) |

---

## 4. Live End-to-End Verification (Real CLIs & Two Physical Macs)

### Single-Machine Live Suite (Real Provider CLIs, `d01ab6460`)

Executed against an isolated production `dist/core/core.mjs` bundle with `CADREGA_BRIDGE_TRACE=1`, isolated `CODEX_HOME`, and real provider CLIs (`codex/gpt-6-luna`, `opencode/deepseek-v4.1-flash-free`, `grok/grok-4.7`) + real Rust binary `dist/bin/cadrega-history`:

| Scenario | Providers / Path | Result | Measured Evidence |
| --- | --- | --- | --- |
| **L1** Fresh chat | `codex/gpt-6-luna` | **PASS** | `0` bridge records, answered `PRONTO_L1` |
| **L2** Short switch (2 turns) | `codex` → `opencode` | **PASS** | `short_bridge` (`503` chars, `missed: 2`), **0** `cadrega-history` tool calls, `item.bridge` set on «Modello» notice, recalled both `CORALLO-7741` & `AMBRA-92` |
| **L2b** Third real provider switch | `grok/grok-4.7` → `codex` | **PASS** | `short_bridge` (`373` chars, `missed: 1`), recalled `PERLA-314` |
| **L3** Anti-duplication on follow-up | `opencode` turn 4 | **PASS** | Bridge count stayed at `1` across turns 3 and 4 (`AMBRA-92`) |
| **L4** Long switch (4 turns) | `codex` → `opencode` | **PASS** | `long_index` (`702` chars ≤ 3,500), includes `turns --after`, answered `4` |
| **L5** Canary secret redaction | Anthropic + GitHub fake keys | **PASS** | `maskedCount: 2`, `436` chars, zero leak in `bridge.jsonl` and model answer (`REDACTED`) |
| **L6** History OFF | `enabled: false` | **PASS** | `history_off` (`289` chars ≤ 500), zero leak of `ZIRCONE-558` in trace or answer (`NON_VISIBILE`) |
| **L7** Real `sessionLost: not_found` | Deleted 7 real Codex rollouts | **PASS** | Clean «Sessione nuova» notice (no `NaN`), `short_bridge` (`515` chars, `receipt.lost: "not_found"`), new Codex session recovered `FARO-3319` |
| **L8** Real `cadrega-history` CLI | Real Codex turn executing 4 CLI calls | **PASS** | Exit `0` on `turns --after 0`, `search '→'`, `search '$HOME'`, and `search 'C++'` |

### Real Physical Two-Machine Multi-Device DAG (`MacBook Pro ↔ Mac-mini`, `d2796c141` / `5d580c3eb`)

Executed between two physical Macs — MacBook Pro (`release/3.5.0` `dist/core/core.mjs`) and physical `Mac-mini` (`/Applications/Cadrega 3.app` `5d580c3eb` launched via headless `core.mjs?headless=1&bridge=...`) — paired over real `connect.mjs pair-offer` / `pair-accept` (words verified) with an isolated local relay:

- **`computers_list`** reported `Mac-mini-LiveDAG` as `reachable` with `codex` offered.
- **`orchestra_score` (`key: "twomac"`, `tell: "end"`)** executed a 3-task cross-machine DAG with real `codex/gpt-6-luna` in **1m 06s**:
  1. `base` (local MacBook) → `VALORE=37`
  2. `mini` (remote **physical Mac-mini**, `needs: ["base"]`) → received `VALORE=37`, returned `SOMMA=42`, persisted remote conversation `Calcolo su Mac-mini` (`jobOrigin` set) on Mac-mini SQLite, and delivered signed report `{ seq: 1, status: "completed", text: "SOMMA=42", generation: 1, settled: true }` back to MacBook.
  3. `check` (local MacBook, `needs: ["mini"]`) → received `SOMMA=42`, verified `VERIFICATO=42`.
- **MacBook SQLite verification:** `orchestra_mixed_plans = 1|twomac`, `orchestra_remote_reports = 1|1`, `orchestra_plan_intents = 0`, Turn 2 woke once (`turnCount: 2`, both `completed`) carrying `VALORE=37`, `SOMMA=42`, and `VERIFICATO=42`.

---

## 5. Engineering Lessons Learned During Integration

1. **Lazy DDL is mandatory for downgrade-safe archives:** Calling `ensurePlanStore()` from startup reads (`planScores()`/`planIntents()`) caused `CREATE TABLE IF NOT EXISTS orchestra_mixed_plans` to run on all 150 legacy archive seeds. Splitting read-only `existingPlanStore()` (`PLAN_TABLE_PROBE_SQL`) from write-path `ensurePlanStore()` preserved zero DDL on legacy boots and kept all 150 differential archive seeds green (`archive-differential.test.ts` 8/8).
2. **Never emit explicit `undefined` keys in RAM state patches:** Assigning `{ turnLimit: undefined, handoffSummary: undefined }` mutates `Object.keys()` shape compared to untouched records, creating spurious diffs in state comparison tests. Omit optional fields unless set or explicitly clearing a previous value, and preserve canonical property order (`id, title, ...placeFields`).
3. **Serialize `CodexAccounts.login()` against background catalog probes:** `CodexAccounts.list()` returned early on cached connected values while `catalog.read()` still held a short probe lease, causing immediate `login()` calls to fail with `"Account in uso"`. Awaiting any in-flight `this.probing.get(key)?.done` inside `login()` eliminated the flake cleanly (`engine.test.ts` 95/95, `codex-accounts.test.ts` 10/10).
4. **Never inspect `error.message` in core policy checks:** Use typed error codes (`{ code: "framing_too_large" }`) rather than `.message.includes(...)`, enforced by `start-words.test.ts`.
5. **Respect macOS symlink & `TMPDIR` invariants in Connect tests:**
   - Job folders on macOS must use canonical paths (`/private/tmp/...`, not symlinked `/tmp/...`) or the job-folder integrity check rightly refuses execution (`class: "place"`).
   - `linkSocketPlace` (`packages/core/src/peer-link.ts`) skips `preferred` when `!ownFolder(preferred, uid)`; if a test explicitly forces `TMPDIR=/tmp`, `preferred === short === "/tmp"` causes both loop iterations to skip `/tmp`. Use a `0700` user-owned `TMPDIR` (or macOS's default per-user `TMPDIR`).
