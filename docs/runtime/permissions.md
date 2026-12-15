# Permissions

Each conversation stores a permission mode per provider, chosen from a selector in the composer, and agents ask for individual permissions through cards in the timeline. This page describes the modes and how they map to each provider's native configuration, when a change takes effect, what each grant on a permission card means, and the card's keyboard behaviour. Modes are defined in `packages/contracts/src/permissions.ts` and mapped to native settings in `packages/providers/src/permissions.ts`.

## The selector

The selector sits inside the composer in new chats, open conversations and the floating chat. With a multi-line composer it is a labelled button after "+" and before the model; on a single-line composer it is an icon between the model and the microphone. Under a questions card, where there is no composer, it stays below the card. Plan mode is not part of this selector.

Preferences are saved in the conversation's journal, separately for each provider; they are not part of preferred models or loadouts. Conversations without a stored preference start in `ask`. Selecting full access requires an explicit confirmation.

The UI labels are Italian. Codex and Claude Code map as follows:

| Provider | Mode (UI label) | Native configuration |
| --- | --- | --- |
| Codex | `ask` («Richiedi approvazione», ask for approval) | `on-request`, `workspace-write`, reviewer `user` |
| Codex | `auto` («Approva per me», approve for me) | `on-request`, `workspace-write`, reviewer `auto_review` |
| Codex | `fullAccess` («Accesso completo», full access) | `never`, `danger-full-access`, reviewer `user` |
| Claude Code | `auto` («Auto») | `auto` |
| Claude Code | `ask` («Manuale», manual) | `default` |
| Claude Code | `acceptEdits` («Accetta modifiche», accept edits) | `acceptEdits` |
| Claude Code | `fullAccess` («Ignora autorizzazioni», bypass permissions) | `bypassPermissions` with the explicit `allowDangerouslySkipPermissions` opt-in |

Grok offers the same four modes as Claude Code; Meta Code offers native permissions or full access; Antigravity and OpenCode offer manual, accept edits and full access. See [Grok](../providers/grok.md), [Meta Code](../providers/meta.md), [Antigravity](../providers/antigravity.md) and [OpenCode](../providers/opencode.md) for their protocol limits.

Auto uses the provider's native control, never a callback that always answers yes. Codex must confirm the auto reviewer before the turn is sent, and Claude must report `auto` at initialisation. A provider or account that does not confirm Auto produces an error; there is no fallback to full access. Local rules and the provider's administrative constraints still apply: manual mode does not mean asking for every read the native rules already allow.

## When a change takes effect

The selected preference and the mode applied to the running process are tracked separately. The applied mode is reset when the app restarts and is published only after initialisation or confirmation by the native control.

- **Codex:** a change applies from the next Cadrega turn. Policy and reviewer are sent explicitly on start, resume and parent continuations. Cadrega does not simulate a live sandbox change through an update that would only alter the reviewer or the thread's future settings; the menu shows this while a turn is running.
- **Claude Code:** supported changes are sent with `setPermissionMode` and the app waits for the acknowledgement. Entering bypass from a process started without the dangerous opt-in requires the next turn; the opt-in is not enabled preemptively for manual or auto sessions. An error or timeout on the control call terminates the unconfirmed process and does not record the new preference as applied. The UI keeps selection and error separate.

Switching provider never carries full access over to the other provider. A mode change does not approve open cards. Structured questions keep their own answer path, even in permissive modes.

## Permission cards and grant scope

A card separates title, resource, reason and detail. Deny is on the left; grants are on the right. Provider content is rendered as text, never as HTML.

| Option | Scope | Meaning |
| --- | --- | --- |
| «Nega» / «Consenti una volta» (deny / allow once) | `once` | A decision on the current request only. |
| «Consenti per questo turno» (allow for this turn) | `turn` | For Codex `item/permissions/requestApproval` profiles, the grant lasts until the end of the native turn and also covers later operations. The answer uses `scope: "turn"` and the receipt records the same scope. A legacy `allow: true` or `optionId: "once"` answer is rejected rather than promoted to a turn-wide grant. |
| «Consenti sempre» (always allow) | `persistent` | Offered only for a persistent proposal the provider actually supports. A confirmation shows the rule and its scope before it is saved. It does not change the mode and never grants full access. |
| «Consenti per la sessione» (allow for the session) | `session` | A distinct label when the provider offers only session duration. Cadrega closes the native process at the end of the turn, so this is not a promise across turns or restarts. |

Claude returns the selected SDK proposal through `updatedPermissions` without building a broader rule. User, project and local setting sources are loaded so native rules apply and persistent ones can be found. Bypass proposals and unbounded Bash/Read rules are never turned into a generic "always". Codex returns the proposed prefix amendment, a session decision or the requested profile with an explicit scope. If the provider offers no one-time grant or rememberable rule, the corresponding button grants nothing.

The renderer sends only the option id; the core checks that it belongs to the request and that allow/deny match. A receipt with option and scope is saved before the callback is released. It records the user's decision; it does not prove the provider saved the rule. Expired requests, duplicate answers and native cancellations never release new grants.

## Keyboard

With focus in the card: `1` or Esc denies; `2` or Shift+Cmd/Ctrl+Return opens the scope confirmation; `3` or Cmd/Ctrl+Return activates the primary grant with the duration shown on its button (once or for this turn). Confirming a rule needs a separate action and is never triggered by a held key. Shortcuts never capture text typed in the composer, question fields or inputs, and ignore key repeat and IME composition. Digits in the menu act only on the open menu. Visible focus, popover navigation and inline errors are preserved.

## Cards in the timeline

The receipt `permission-answer:<id>` stays in the journal and in the history CLI, but is not a timeline row; the approved tool keeps its lock icon and carries the receipt in its detail.

The card shows three lines of the resource and five of the detail; the rest opens with «Mostra tutto · N righe» ("show all, N lines") in a bounded scrolling box (`min(280px, 36vh)`), so the buttons stay on screen even for very long commands. Truncation is always stated. When the card appears it takes keyboard focus if focus is on the document or on an empty composer, never on a draft, so a key typed for a message cannot answer a permission. It draws no focus ring, only a slightly stronger border; controls reached with Tab use the app's neutral focus line. The diagnostic provider's message `approval long` exercises a command much taller than the card.

## Verification

`packages/contracts/src/permissions.test.ts`, `packages/providers/src/permissions.test.ts`, `packages/core/src/permissions.test.ts` and `packages/client/src/permissions-ui.test.ts` cover mode mapping, grant scope, mode changes and the UI.
