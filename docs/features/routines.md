# Routines

A routine is a saved instruction that a chat or a Bot runs by itself when one of its triggers fires: a time of day, every N minutes, once, or the end of a turn in a chat. There is no cloud service: a routine lives on the Computer of its conversation and runs while that Computer's core is up.

**Routines are not configured through a form.** The person asks the agent ("every weekday morning around nine, tell me what I left open"), and the agent creates or changes the routine with the `cadrega_routines` tools. The panel shows it read-only; the only direct actions are Pause/Resume, Run now and Delete. "Modifica" (edit) writes `Modifica la routine «…» (rt_…): ` into the composer, and the person finishes the sentence.

## Where it lives

A routine belongs to one conversation, chat or Bot, and is stored on its record: `Conversation.routines` (`packages/contracts/src/routines.ts`). Only the core of that conversation's Computer writes it, so the run a trigger admits and the turn it opens are written in the same transaction (`openTurn` with `commit(run)`): after a restart both exist or neither does. Each routine keeps its last 30 runs (`ROUTINE_RUNS_KEPT`) and its last 12 revisions (`ROUTINE_REVISIONS_KEPT`), which can be restored. A conversation holds at most 50 routines. Deleting hides a routine (`deletedAt`); it can be restored within 30 days.

## Triggers

| Kind | Fields | Panel wording (examples) |
|---|---|---|
| `schedule` | 5-field `cron`, IANA `timeZone`, `window` in minutes | "Giorni feriali verso le 9:00" (weekdays around 9:00), "Ogni lunedì alle 8:30" |
| `every` | `minutes` ≥ 5, optional `from` | "Ogni 30 minuti", "Ogni 2 ore" |
| `once` | local `at` `YYYY-MM-DDTHH:MM`, `timeZone` | "Il 3 dicembre 2026 alle 9:00" (on 3 December 2026 at 9:00) |
| `chat-turn` | optional `conversationId`, `outcome`, `by` | "Quando un turno di questa chat finisce (iniziato da te)" (when a turn of this chat ends, started by you) |

- **"around" vs "at".** With `window > 0` the run starts at a minute within that window after the hour; the minute is stable per routine and day. Without a window it starts on the exact minute.
- **Calculation.** Cron is evaluated in the routine's time zone (`packages/core/src/routines/schedule.ts`). A time skipped by a DST change moves forward by the gap; a repeated time counts once, the first.
- **`once`** pauses the routine after it fires.
- **`chat-turn`.** With `by: "person"` (default) only turns started by the person count; with `by: "any"` every turn counts except this routine's own runs. A chain of routines triggering each other stops beyond 4 hops (`ROUTINE_MAX_DEPTH`).

Wallet services, webhooks, events from other Computers and mail are not triggers yet. `routines_catalog` says so, and the agent can propose a scheduled trigger that checks them instead.

## The clock

A tick every 30 seconds compares each time trigger with its cursor (`cursors[triggerId]`, the last slot handled). A slot is admitted once, because the cursor moves before admission.

- **Sleep.** Two ticks more than 2 minutes apart mean the Mac was asleep; the first tick after start-up knows Cadrega was closed.
- **Catch-up.** A missed slot still runs late within `catchUpHours` (default 2 hours, 24 for `once`), and the run says how late and why. Beyond that it stays as a "not run" receipt with the reason in words.
- **Backlog.** Several missed slots become one receipt with a count.
- **Resume.** Re-enabling a routine starts from now: a week of pause does not become a week of backlog.

The core lives while a Cadrega window is open, or as the resident core (`CADREGA_CORE_RESIDENT`, see [configuration](../configuration.md)). For reliable overnight routines, put them in a chat on a Computer that stays on.

## A run

- **Waiting.** An admitted run is `waiting` until the chat is free: the person goes first, then Bot messages. A run waiting more than 120 minutes expires (`ROUTINE_WAIT_MINUTES`).
- **One at a time.** Each routine has at most one run at work. A new signal while one waits folds into it (`count`); while one works, the signal is skipped and says so.
- **Rate.** At most `perHour` runs per hour (default 6).
- **The turn** opens with a "Routine «Name»" row (`routine` on the item; the timeline centres it) and a text for the model stating what woke it and why, the person's instruction as the run's only directive, and how to close.
- **Closing.** The agent calls `routine_finish` with `report` if it wrote to the person, or `silent` if there is nothing to say. A silent run leaves only its opening row in the chat; the rest is in the routine's activity. Without `routine_finish`, a completed turn counts as delivered; a failed or interrupted one stays so.

## Agent tools

`cadrega_routines` is served on the Wallet's loopback proxy at `/routines` ([wallet](wallet.md)). Every chat or Bot session (not groups) receives it with the session token; the chat is the token's, never an argument. Code: `packages/core/src/routines/mcp.ts`, `routines.ts`.

| Tool | What it does |
|---|---|
| `routines_catalog` | Possible triggers with examples; time zone, Computer name, current time, limits |
| `routines_list` | The chat's routines: id, name, revision, triggers in words, next start, last run |
| `routines_get` | One routine in full, with its next three starts and its revisions |
| `routines_preview` | Checks a definition without saving it |
| `routines_create` | A new routine for this chat |
| `routines_update` | Changes only the given fields, on the revision read (`expectedRevision`); otherwise refused with the current definition. A trigger keeping its id keeps its cursor |
| `routines_restore` | Restores an earlier revision as a new one, or brings back a deleted routine (paused) |
| `routines_set_enabled` | Pauses or resumes |
| `routines_run` | Run now: a real run with the same limits; a paused routine stays paused |
| `routines_history` | Recent runs, including those that did not start, with reasons |
| `routines_delete` | Deletes (restorable) |
| `routine_finish` | Only inside a run: `report` or `silent` |

On Claude, reads and `routine_finish` need no permission; create, update and delete ask like any other action unless the chat's permission mode allows them (Bots have full access). Every turn the agent receives one line listing the chat's routines and the rule: no forms, use the tools, and confirm in one sentence when the routine runs next.

## Panel

In the Bot panel (`apps/renderer/src/bots/routines/`):

- **Activity tab**: "Routine", one row per routine with the dot of its last outcome, the triggers in words, the next start and a switch in the Bot's colour; "Suggerimenti" (suggestions) such as "Crea una routine", which write a request into the composer; "In corso", open jobs delegated to other Computers; the Computer row and voice chat.
- **Detail**: state and next start; instruction, when, where; the run history with reasons ("Perché non è partita?", why did it not start), catch-up and limits; at the bottom Pause · Edit · Run now · Delete.
- **From another Computer's window**, the person's actions go through the `routine.action` command with exactly those fields.

## Tests

- `packages/core/src/routines/schedule.test.ts`: cron, time zones, DST, windows, time limits.
- `packages/contracts/src/routines.test.ts`: the wording.
- `packages/core/src/routines/routines.test.ts`: clock, catch-up, sleep, app closed, waiting for the chat, limits, chains, revisions, pause, deletion, once, run now, errors.
- `packages/core/src/routines/mcp.test.ts`: the tools through a real MCP client.
- `packages/core/src/routines/engine-routines.test.ts`: a run on the real engine, with turn and record written together.

## Not yet implemented

- Triggers from Wallet services, with polling and a durable cursor.
- Webhooks through an optional Worker in the person's own Cloudflare account.
- Running a routine on another Computer through a delegated job.
- The routine row in the native timeline of ordinary chats.
