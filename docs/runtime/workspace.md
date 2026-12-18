# Tabs, composer and activity panel

The workspace panel beside a chat holds tool tabs: Browser, Review, Files, side Chat, Canvas, Page, Subagents, Media, Widgets, Device, Terminal and App. The core keeps one shared workspace document for all windows; each page projects the tabs of the chat in front. This page covers ownership and persistence of tabs, mounting and previews, chats without a project, the composer's saved prompts and the activity panel. The renderer side is `apps/renderer/src/workspaceState.ts` (`WorkspaceStore`), `WorkspacePanel.tsx` (drawing) and `workspaceMotion.ts` (geometry and transitions).

## Ownership and persistence

`workspace.json` stores a list of tabs (each with `owner` and `pinned`) and `layouts[owner]` with open state, view, active tab and last use per chat. Panel width, side, floating-chat geometry and the standalone browser are global. `WORKSPACE_NEW_CHAT` identifies the new-chat page; `adoptDraft` moves its tabs to the conversation created by the first message.

The core is the only writer of the document (`packages/core/src/shared-documents.ts`). Every change is an operation of `workspaceOpSchema` (`packages/contracts/src/workspace-state.ts`) that names the chat it acts on (`owner`) and carries the ids of any tabs it may create. The same reducer, `applyWorkspaceOp`, runs in the page, which shows the change at once, and in the core, which receives batches with `workspace.apply { ops, clientId, seq }`, applies them one by one, writes the file, and only then answers `{ revision }` and broadcasts `{ type: "workspace", workspace, revision, clientId }` to every page. Each page rebases its own unacknowledged operations on the core's document (`Replica`, `packages/client/src/replica.ts`); a batch resent after a timeout is not applied twice.

The chat in front belongs to the page: `focus` changes it and records it in the document, while `follow` (the chat shown over native pages) tracks it without sending anything. The panel divider is dragged locally (`previewWidth`) and the width is sent once, on release.

Pinned tabs come before the chat's own tabs and keep their owner. Commands that open Review, Files or Terminal never reuse a pinned tab owned by another chat. Pinning a Files preview makes it permanent. Popups of pinned pages stay reachable outside their owning chat.

A Subagents tab remembers what it shows (`agents.executionId`; absent means the list) and takes the agent's or process's name, so two tabs can show two agents. A delegation row, the status row, or "Subagents" in the activity panel reuse the chat's tabs: first one already on that agent, then one still on the list, otherwise the front (or last) one switches agent. A new tab opens only when the chat has none; a second one is opened deliberately from "+". Two views of the same agent share its lane: `Client.lane` counts holders and the last `closeLane` closes it.

Agents open Canvas and pages in their own conversation's panel, even when another chat is in front. Side chats route openings to the panel that hosts them. Moving a page to another chat moves its tab too.

The cap is `WORKSPACE_MAX_TABS` (2,000). Beyond it the core first removes tabs of the least recently used chats, down to 90%, protecting pinned tabs and the new-chat page; the chat in front counts as the most recently used. A layout with no tabs closes. When reading the file, `workspaceFromSaved` migrates older saves without `layouts`, turns legacy `launcher` tabs into new browser tabs, and drops tabs of tools that no longer exist while keeping the rest.

## Mounting and previews

Only active tools that need it poll. Already-mounted tabs of the last five chats left stay mounted off screen (`keptTabs`) and idle: no clocks, polling or renders until they return. While the overview (Panoramica) rests, tabs of neighbouring spaces are prepared, and the other tabs of the chat in front are also pre-drawn in their layers (`readyTabs`), so returning to a chat remounts nothing; see [gestures and notices](../features/gestures-and-notices.md). Terminal loads xterm on demand; off screen it does not read output, which it finds on return, and it unmounts when the tab leaves the kept set, while PTYs stay in the core. Review and Files share the stores and sessions of the code module ([review and files](../features/review-files.md)). Native pages have a lifetime separate from the React view.

`TabPreview.tsx` handles the container and motion; `tabPreviews.tsx` chooses the content. Browser, Canvas, Files and side chat use an image; Review, Subagents and Terminal read live summaries. "Open file" has no preview. `tabStills.ts` keeps at most 40 images; the terminal preview reads only the last lines, without a second visible terminal.

The floating chat of the full view reuses transcript and composer. Over the native browser it is a separate transparent Electron view (`apps/desktop/chat-overlay.ts`) with explicit exchange of drafts and shortcuts. Menus that cover a native page show a still image of it. See [browser](../features/browser.md).

## Chats without a project (Recents)

«Lavora senza progetto» ("work without a project") in the project picker, the "+" of Recents, or ⌥⌘N prepare a chat without a project. The renderer uses `NO_PROJECT` (`apps/renderer/src/projectless.ts`) as a choice, never as a path. On the first send, `conversation.create { projectless, nameHint }` makes the core create `<root>/<YYYY-MM-DD>/<first six words>` with `outputs/` and `work/` inside (`packages/core/src/chat-workspace.ts`). The root is the `CADREGA_CHATS_DIR` the shell sets for the installation (a `Cadrega Chat` folder in the user's Documents for the packaged app), or `Cadrega 3` in Documents when the variable is unset (see [configuration](../configuration.md)). Accents become plain letters; a name already used that day takes `-2` … `-100`, then a random suffix.

The conversation has `projectless: true`. The sidebar lists it under Recents, below Projects, not as a project. Every turn tells the agent its folder and how to use `outputs/` (finished files) and `work/` (drafts and scratch).

The folder is created on send, not while typing, so abandoned drafts leave no folders. It is not a sandbox: the chat's permission policy applies ([permissions](permissions.md)). Archiving does not delete the folder. A chat cannot currently be moved into a project. ⌘N from a chat without a project prepares another one without a project.

## Composer and saved prompts

In the desktop shell the composer is a native GPUI view; see [native shell](../native-shell.md). The behaviour below is shared by every composer.

A model or account change applies to the next turn. During a turn the queue holds messages and uses steering only when the provider supports it; after an interruption or error it requires an explicit send (see [queue](queue.md)). Drafts and queues are not persisted across restarts.

⌘S / Ctrl+S saves the draft and its already-uploaded attachments to the stash (`stash.json`), clearing the composer only after the write. With no draft it opens or closes the stash. Restore, reorder and archive live in `apps/renderer/src/stashState.ts` and `StashPanel.tsx`. The document is limited to 250,000 characters (`MAX_STASH_CHARS`) and 200 entries (`MAX_STASH_ENTRIES`): archived entries are dropped first, and a draft that is still too large is refused, not lost. A missing attachment is reported on restore. Archived entries have no recovery view. The stash count is a button: in a chat it is the last segment of the model-and-permissions pill; in a new chat, on the page and floating, it is the last item of the project tray.

## Activity panel (Riepilogo)

In the native shell a pinned card sits beside the conversation whenever at least 360 points remain for the chat, that is in chat columns of 741 points or more. The card is always 361 points wide: dragging the divider only moves it. The wide single-chat layout moves the composer with the messages. In narrower columns and split views the composer keeps its full width.

Below 741 points the pinned card tucks away, as it does with a tab in front of the full view. The pin itself stays: once the column is 741 points or wider again, the card is back beside the messages. Until then the messages keep the whole column, its full height and its top fade. The Riepilogo button in the chat header (or in the strip) then opens the card over the messages for the moment, at its usual width and reaching down to the bottom of the window. Escape, a click outside it, the button again, another chat or a wider column closes it, and none of these changes the pin. Notifications stay clear of a visible card and use the whole column while it is tucked away. Panoramica follows the same rule.

The activity panel is the chat's summary card, «Riepilogo» in the interface. `apps/renderer/src/ActivityPanel.tsx` draws it in the web views, and the native shell draws its own for a chat of this Mac (`apps/shell/src/panel/activity.rs`). The project and its branch stay at the top; under them come the sections, in this order unless the person changes it: «Obiettivo» (the durable goal), «Piano» (the turn plan), «Orchestra», «Subagenti», «Pull request», «Server», «Processi in background», «Routine», «Artefatti» and «App». «Personalizza sezioni» reorders and hides sections; the layout is the person's for every chat (`riepilogo-layout.json` in the native shell, `localStorage` in a web page). The branch row switches and creates branches, and shows the chat's forks. The «Artefatti» section is described in [artifacts](../features/artifacts.md).

**Open or closed is each chat's own.** The card's pin is kept per chat (`activity` in that chat's layout in `workspace.json`, set by the `activity.set` operation), so opening the Riepilogo in one chat does not open it in the others, and each chat finds it as it was left. In the native shell a switch or a swipe between two chats that both have it open keeps the card's window where it stands and swaps its content in place: it never fades out and plays no entrance again. Going to a chat whose card is closed fades it out with the chat that leaves; the Panoramica and window-wide layers only hold it out of sight, pin untouched. What the person folded in a chat's card and the terminal chosen from it are remembered per chat, and a chat seen again shows its last content at its last height while the first read refreshes it (`apps/shell/src/panel/activity.rs`).

The native card reads its data in rounds while it is in view, all requests of a round in parallel: processes and executions every round, the branch row (`git.summary`, the light path described in [review and files](../features/review-files.md#rpc)) every twelfth round or when the chat's run changes state, pictures every fourth, pull requests and apps every twenty-fourth. Out of view it reads nothing and keeps what it has.

The card also opens from the full-view control. Managed processes open their own Terminal; every process has a stop button, and «Mostra altri» ("show more") expands the list in the same card. Native processes without a PTY keep their logs in the agent's activity. See [terminal](../features/terminal.md) and [pull requests](../features/pull-requests.md).

## Adding a tool

A new tool needs a tab contract, an entry in the `TOOLS` / `TOOL_CARDS` registry, a view and a preview. Owner and pin must be preserved on every opening path. Save and isolation regressions are covered by `packages/client/src/workspace-state.test.ts` and `workspace-runs.test.ts`; concurrent editing from several pages by `packages/client/src/workspace-authority.test.ts` and `packages/core/src/shared-documents.test.ts`.
