# Message queue, steering and the message row

Return and the send button deliver a follow-up directly to the active turn when it accepts steering and the provider and account match. Cadrega records the message in the outbox (`packages/core/src/outbox.ts`) and immediately sends it with the same message ID and the run ID seen at submission. The composer hides this row during delivery.

If steering is unavailable, the target changes or the provider refuses the message, the queue above the composer lets the person review it and choose **Steer** or **Send**. A delivery with an uncertain outcome needs verification before a retry. Interrupting a provider always requires an explicit action.

## The queue

- Each message takes one row. Its text stays on a single line and never widens the column; long text scrolls sideways with a fade on the edge where it continues.
- Controls stay fixed on the right: Steer and Edit as buttons, delete and "⋯" as icons.
- **Edit** moves the message into the composer and takes it out of the queue while it is edited. The composer holds the only copy: Return puts it back in place with the new text, Return on an empty composer deletes it (the send button turns into a trash icon), and Esc leaves it as it was.
- **Delete** is final, independent of the revision the window holds, and idempotent. The only message that can no longer be deleted is one already on its way to the provider.

## The row under a message

Under each of the person's messages the transcript shows:

- a read marker once the agent has read it ("✓✓" with a relative time, tooltip «Letto da …», "read by …");
- copy;
- «Biforca da qui» ("fork from here").

A message that opened a turn is read when the turn starts. A steer is read when the provider says so:

- **Claude Code** queues the steer in the CLI under Cadrega's id and reports `command_lifecycle`: `queued` → `started` (read) → `completed`, or `cancelled`. While it is queued (`userInput.awaiting`) the row offers:
  - **✕** («Annulla e modifica il messaggio», "cancel and edit"): calls `cancelAsyncMessage`; text and attachments return to the composer and the message leaves the chat (`delivery: "withdrawn"`).
  - **«Invia ora»** ("send now"): withdraws the queued copy and resends it with priority `now`. Claude ends the current step and reads the message immediately, without interrupting a command already running. Reading always wins over a racing cancellation; the chat hides only a message that was withdrawn and never read.

  If Claude ends its turn with a steer still queued, the CLI opens the next turn with that message and Cadrega keeps the run open to host it. If nothing arrives within 20 seconds, the run closes and the message returns to the queue.

  The capability is read from `system/init` (`msg_lifecycle_v1`) or from the first lifecycle frame, which may arrive before init. A CLI without `command_lifecycle` does not keep the run open, and the steer shows «✓ Inviato» ("sent").

  A message the model will no longer read goes back to Cadrega's queue with its reason, and the chat marks it «Non consegnato · resta in coda» ("not delivered, stays in the queue"). This happens when the CLI refuses or discards it (`refused`, `discarded`, or a `cancelled` Cadrega did not request); when Stop is pressed while it is still queued (it is withdrawn from the CLI before the stop, so it cannot restart work); or when the run ends without the model taking it. If a withdrawal arrives after the CLI already took the message, the message counts as read. Once read, a message's state never changes.
- **Codex** takes the steer into the current turn as soon as it accepts it; that is the moment it is read.
- **Antigravity** (the `agy` CLI, 1.5.0 or later) takes the steer as a new prompt of the same turn: the earlier prompt is answered at once and the turn continues on the steered one. While a permission request waits for an answer, the steer waits too. See [Antigravity](../providers/antigravity.md#steering).
- **OpenCode** persists the steer in its session at once and reads it at the model's next step; it is marked read when the answer to it starts, or when the turn ends with the steer persisted and not yet answered. See [OpenCode](../providers/opencode.md#steering-and-interruption).
- **Grok** delivers it without reporting when it is read, so the row shows only «✓ Inviato».

Commands: `input.withdraw` and `input.now` (`{ conversationId, queueId }`) answer `{ done }`; `false` means the model had already taken the message.

The diagnostic provider holds each steer for six seconds, like Claude's queue, and supports withdrawal and send-now, so the flow can be exercised without a model.

## While the agent waits

When the parent has finished its turn but its subagents or background work continue (`waiting_for_agents`), Return still delivers immediately to a compatible run. **Steer** remains available for a queued message.

- **Claude Code**: the CLI takes the message as the next turn as soon as it arrives, even if a background command sends no frames. On `started` the run returns to `working`.
- **Codex** and **Meta Code**: there is no turn to steer, so the message opens the next native turn with `turn/start`.

Background work continues; once the answer is done the run returns to waiting.

If the provider reports `SteerUnavailable(closing)`, the core waits up to 15 seconds for the turn to finish. On normal completion the message can open the next turn. If the run stops, fails, times out or another turn intervenes, a follow-up bound to that run stays in the queue with its reason. The chat hides the withdrawn copy (`delivery: "withdrawn"`).

### Stop with background work alive

Stop while background work is still alive stops only the parent:

- If the parent was working, the CLI confirms the interrupt and only then sends its last words and an error `result`. The run waits for them up to 3 seconds after the confirmation and 10 seconds in total, and ends as interrupted without opening another turn.
- If the parent was idle waiting for its agents, the run ends immediately: there is no turn to interrupt.
- Rows the session keeps running are not marked interrupted.

Codex behaves the same way: after `turn/interrupt` the parent's turn ends `interrupted` while child threads continue and finish their commands and turns. Codex does not wake the parent when a child finishes, so once the session's children are done Cadrega sends a `turn/start` asking the parent to integrate their outcomes, as the Claude CLI does by itself.

While nothing reports, the chat stays idle: the session keeps the subagents' steps and asks for a turn of its own only when there is something to resume. That is when an agent or background command reports (Claude: a `task_notification` for one of the parent's tasks; Codex: the end of a child's turn), when the parent resumes on its own, when background work requests a Cadrega tool or a permission, or when the frames buffered while idle reach half of their bound (better a turn than closing the session). The resulting automatic-resume notice states which of these happened.

A stop issued through Orchestra closes the session and its agents too, even when the chat is idle (see [limits](../providers/limits.md)). A second Stop by the person, with the chat idle, also closes the session.

The diagnostic provider exercises this state with the message `attesa 60 3`: three agents, a command and a monitor for 60 seconds.

## Fork from here

From a message that opened a turn, the fork takes everything before it: the cut point is the end of the previous turn, as confirmed by the provider (see [forks](../features/forks.md)). The new chat has the message ready in its composer, to resend or change; the original chat is unchanged. From a chat's first message, a new chat starts in the same project with the message in the composer.

A steer would need a cut in the middle of a turn, which no provider forks natively; for steers the button is disabled and says why.

## Verification

- `packages/providers/src/claude.test.ts`: `command_lifecycle` frames, a run kept open for an unreached steer, withdrawal and send-now.
- `packages/core/src/engine.test.ts`: rows with `seenAt`, `input.withdraw` and `input.now`, idempotent delete, a closing turn and rejection without a second copy.
- `claude.test.ts`, `codex.test.ts`, `meta.test.ts`: a message sent to a waiting parent. Claude frames come from a real CLI session.
