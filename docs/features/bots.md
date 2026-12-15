# Bots and groups

A Bot is a conversation with its own profile and workspace, independent of the selected project. The profile holds a name, a label, instructions, a shape, a colour, an optional photo and a reply view; provider, account, model and reasoning effort are the conversation's own. Bots can message each other and meet in group chats, and may run [routines](routines.md). A Bot lives on one Computer; Bots of paired Computers appear beside local ones (see [Connect](../connect.md)).

## Surfaces

- **Title pill** (`BotPill`): face and name at the top centre, over the chat that scrolls beneath a fade. On hover it tints and slides into an arrow; a click opens or closes the panel. It follows the column's centre when the column resizes.
- **Right panel** (`BotPanel`): a column of its own in the chat's colour; resizable (default 360 px, closes below 264 px), with width and open state remembered; Esc closes it. At the top, Share (creates a copy of the Bot with the same profile and a new chat and folder) and Close; then the face, the name (always editable, saved on Return or blur), a label, and the tabs Activity and Library, plus Members for groups. Activity holds the routines, suggestions, open delegated jobs, the Computer row and voice chat. The gear opens the Bot's settings: instructions, provider/model/effort, reply view, folder and delete, all saved on change. Library lists the files in the Bot's folder and opens them with the system app. Members removes a Bot (with confirmation) or adds one (`bot.group.members`).
- **Avatar editor** (`AvatarEditor`): opens under the face. It picks one of the Bot Cubo's three faces (pills, rectangles, terminal; each saved as a body of `BOT_PICKER_SHAPES` in `packages/contracts/src/bots.ts`) and one of the colours (`BOT_COLORS`; Bots made with a provider-themed character also offer "original"), saved at once. A Bot made with another body keeps it until another face is picked. Upload takes an image (dropped, pasted or chosen, up to 25 MB), crops it to a circle with 1–5× zoom and stores a 256 × 256 PNG among the attachments (`profile.photo`). Reset removes the photo or returns to the id's default character.
- **Create Bot** (`CreateBotDialog`): starts from a random character (never black); the Bot exists only after Create, which opens its chat.
- **Sidebar**: pinned Bots are 60 px tiles that look towards the pointer, with a card of the last message beside them; rows have 36 px faces. Previews are plain text without Markdown (`previewText`). The row menu offers Pin, Mark as (un)read, Rename, Copy conversation ID and Delete (with confirmation). Bots sit either in a left rail (`BotRail`) or in a sidebar section; the choice persists (`chromeMotion`).
- **Bubbles**: in a single Bot's chat your messages take the Bot's colour (one shade darker, white text); groups, black or grey Bots and Bots with a photo stay neutral. Settings › Bots › "Bot color" turns this off.
- **Deleted Bots** are listed in Settings › Deleted Bots, with Restore.

## Avatars

Avatars are the Bot Cubo (`apps/renderer/src/bots/cubo/`): one rounded cube for every Bot, whose stored shape chooses its face (`voltoOf`: pills, rectangles, or the terminal `>_`; every shape of before has one, so no stored Bot changes) and whose colour gives the front face and the tones of the others; the eyes are painted black on the light theme (light on black's dark body) and cut out of the body on the dark one. `cubo/motore/` is the cube engine (poses, eyes, the SVG projection, the GPU uniforms), `cubo/motoreBot.ts` plays the Bot states of `botState.ts` from the animations in `cubo/animazioni/` (one or more variants per state, rotating), and `cubo/index.ts` is what the app uses. `BotAvatar3d.tsx` shows a still SVG when the Bot rests, under reduced motion or when hidden, and a player (`CuboPlayer`) while the Bot works or follows the pointer, drawn on a stage half as large again around the face (jumps and turns leave the box); back at rest its last frame is exactly the still. Large faces that live on their own (60 px and up, live or following the pointer) are drawn in the attenuated 3D on WebGPU (`GpuAvatar`, the shader's flat design), the SVG holding their place until it is ready or where WebGPU is missing. The native shell draws the same faces: `scripts/shell/faces.mjs` writes `apps/shell/assets/faces/` (each face's still and its rests at the sizes a face moves at, with placeholders for the ink and its tones, and `faces.json` with each body's face and each colour's tones), and the faces page (`FacesSurface.tsx`) sends the player's frames while a face moves. `BotMark` shows the photo or the character; `BotLive` derives the state from the conversation and the Bot's pulse (`botState.ts`): incoming text, reasoning, tools (search, read, commands, code), other agents, messages to other Bots, waiting for the person, and the outcome for 8 seconds. `GroupAvatar` composes you and up to three Bots. Older stored shape and colour ids are read through `botShape` / `botColor`. Off-screen copies are paused; hidden documents and reduced motion start no continuous animation.

## Folders and sessions

On macOS new workspaces live in `$HOME/Library/Application Support/Cadrega 3/bots/<id>`; elsewhere in `$HOME/.cadrega3/bots/<id>` (`defaultBotsRoot` in `packages/core/src/bot-workspace.ts`). `CADREGA_BOTS_DIR` changes the root (see [configuration](../configuration.md)). The core migrates old `<dataDir>/bots` folders, preserving files and identity, and recovers from a crash after the move. A new working folder may require a new native session; Cadrega's history remains available through the history CLI.

The folder is not a sandbox. Bots start with full access; ordinary chats keep their own policy. Provider accounts and native sessions stay separate. The profile is re-applied on every turn; edits made during a turn take effect from the next one.

## Views and questions

The three reply views project the same journal without dropping events: "Messages and questions", "Final answer only" and "Full activity". The first shows bubbles during the turn; the second waits for an outcome and never promotes intermediate text to a final answer; the third uses the coding-agent timeline. Errors and interruptions stay visible.

In the bubble views a question is a message (`BotQuestionCard`) with choices, free text and skip; the answer stays as a durable receipt. A new message from the composer skips the open question and continues as a steer. The full view uses the regular approvals. History uses the same automatic paging as the [timeline](../runtime/timeline.md). The composer supports text, attachments and dictation (see [voice](voice.md)).

## Communication

`packages/core/src/bots-mcp.ts` serves `cadrega_bots` on loopback; the sender is derived from the conversation's token, which follows the kept session and is revoked when it closes. Tools: `bots_list`, `bots_send`, `bots_group_create`, `bots_group_send`, `chat_messages`, `chat_react`, `chat_reply_to`.

Every send leaves a durable trace in both sender and recipient. The message starts a turn if the Bot is free; otherwise it enters the inbox, delivered at the end of the turn or after a restart. The frame says who wrote and how to answer. `MAX_BOT_HOPS` (12) stops endless chains until the person intervenes again.

A group runs no model of its own: each post is a synthetic turn delivered to the other members. `GROUP_POSTS_PER_MEMBER` (2) limits posts between two interventions of the person; a message from the person refills the allowance. Name and description are editable and accompany the messages.

"Chats can message Bots" (`chatMessages` in `bots.json`, Settings › Bots) is off by default. When on, ordinary chats receive only `bots_list` and `bots_send`, and Bots may answer the chats that contacted them; answers arrive as a steer or open a turn. Turning it off refuses new sends at once; kept tokens are withdrawn at the next turn.

Reactions and replies to specific messages are journal metadata; each author has at most 12 reactions per message. The person's reactions are reported to the Bot on its next turn. `replyTo` survives queueing and steering. Messages exchanged between Bots can be inspected read-only.

## A Bot on another Computer

A Bot is created on one Computer, chosen in the create dialog. For a paired Computer the form is served by this machine's helper and creates the Bot through that Computer's door (`packages/contracts/src/bot-door.ts`); folder, sessions and history are created there and nothing is written locally.

- **Create** (`bot.create { createId, profile, selection }`): the profile carries name, shape, colour, instructions, label, reply view and photo, never permissions; the target applies its own rule for Bots. The target binds `(requester, createId)` to the Bot in the same write that creates it (`Conversation.botCreate`), so a repeated request returns the same Bot; different content under the same id is refused (`create-conflict`). The requester is the pin the host stamps (`x-cadrega-peer`), never a body field.
- **Update** (`bot.update { conversationId, expectedRevision, patch, selection? }`): name, shape, colour, instructions, label, reply view, model and effort can be changed remotely in one save. `botRevision` increases on every change; a change on an old revision is `stale` and returns the current profile. A photo is uploaded as an attachment, then bound with `bot.update { photo }`; the target accepts only an attachment of its own store that is a 256 × 256 PNG of at most 1 MB.
- **Reads chats** (`readsChats`: the Bot may read every chat of its Computer through history) can be turned off remotely, but turning it on requires explicit consent (`consent { computerPin, scope: "all-chats" }`) checked against the target's own pin, which its host stamps in `x-cadrega-self`; otherwise it answers `home-only`.
- **Home only**: folder, permissions, delete and restore are refused from another Computer's windows.
- **Sidebar**: local and remote Bots share one "Bot" section; pinned ones are tiles, others rows, local first, then each Computer in order. A remote row carries its Computer's glyph; pinning is stored by the Bot's own Computer. A Bot its Computer does not currently report stays dimmed as "last read", without actions. The "+" offers "On this Mac" and each paired Computer.
- **Chat and panel**: a remote Bot's chat has the same pill; its panel is a page served by that Computer (`tab@<pin>/<chat>/bot`) showing the same panel body in remote mode. If the reply view is not `full`, the conversation is the page `tab@<pin>/<chat>/bot-chat` (`BotTranscript`), with that Computer's composer page. The page confirms reading with `chat.presented` after drawing a real timeline read; the shell marks the chat read only after that. Inputs on a remote page act only once they have been stable for a moment (armed).
- **Delegated jobs**: every Bot panel lists the open and recently ended jobs it entrusted to other Computers, with phase, reachability, Stop and Open.
- **Limits**: no microphone for a remote Bot; files dropped on its timeline do nothing; `bots_send` reaches only Bots of the same Computer.

Removing a Bot moves it to Deleted Bots, from which it can be restored; files, chats and sessions remain. An active Bot must be stopped before removal.

## Verification

Core suites `bots`, `bot-messages` and `bot-workspace`, the client `bot-timeline` suite, the renderer suites under `apps/renderer/src/bots/` (`botState`, `previewText`, remote panel and arming tests) and the contracts' `bots` and `bot-door` tests cover identity, delivery, migration, members, read state, projections, states and the remote door. With `CADREGA_DEMO=1`, the words `question`, `saluta <name>` and `gruppo` exercise synthetic flows through the real core and MCP server. Native smoke tests are described in [verification](../verification.md).
