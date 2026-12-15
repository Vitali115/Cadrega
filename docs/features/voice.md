# Voice, dictation and the pill

Cadrega has three voice features. **Voice chat** gives a chat or Bot a speaking voice. Codex chats can use native Codex realtime voice. Grok realtime voice works with every provider. **Dictation** turns speech into composer text through one of several transcription engines, with an optional cleanup pass that can only remove words. **The pill** is a small always-on-top window for starting chats and voice chats and following running work. All engines use sign-ins the person already has on the Mac; Cadrega ships no API keys.

## Voice engines

The voice is chosen in Settings › Voice (`VoiceSettings.realtime.engine`):

| Engine | Where it works | Notes |
| --- | --- | --- |
| Codex | Codex chats and Codex Bots | Codex app-server `thread/realtime/*` (experimental). Needs a Codex account signed in with ChatGPT (`ModelCatalog.voice`); with that sign-in only the WebRTC v3 transport is accepted. |
| Grok | Chats and individual Bots of every provider | xAI realtime voice with the Grok CLI sign-in, using the same conversation and work as the chat. |
| Gemini, Claude, Meta | — | Listed as unavailable, with the reason. Claude and Meta offer speech-to-text only; Gemini's live voice is tied to Antigravity's own conversations. |

`voice.engines` reports each engine's `available` flag, a reason the person can act on when it is not, and for Grok the voices the service lists and a cost note (xAI prices realtime voice per minute and does not state whether a subscription covers it; the session reports zero `usage`, so Cadrega cannot show the cost of a call).

## Core commands

| Command | Purpose |
| --- | --- |
| `voice.start` | Codex voice: answers the renderer's WebRTC offer with the Codex session's SDP. Without `conversationId` (from the pill) it creates a project-less chat in Recents, in the `chat-vocale` folder, titled «Chat vocale» until the person's first words name it. |
| `voice.connect`, `voice.realtime` | Open the Grok call and stream what the service heard and said. |
| `voice.stop` | Ends the call. |
| `voice.text` | Text typed during a call reaches the voice as context, not as a new turn; with `offerId` it sends a held request (see below). |
| `voice.effort` | Sets the chat's effort and applies it to the running thread (`thread/settings/update`). |
| `voice.settings.get` / `voice.settings.save` | `voice.json`: voice, language, style, instructions, suggestion, pill and shortcuts, engine and its voices (`realtime`). `voiceInstructions` turns them into each engine's session instructions. |

`Conversation.voice` (`starting` | `active` | `stopping`) tells every window a call is in progress; it is reset when the core starts. Only one call at a time is allowed.

## Calls in 3.5

The strict RPCs and the types for renderers live in `packages/contracts/src/voice-calls.ts`. The legacy `voice.open` workspace op carries `owner`, a new tab `id`, optional replacement `tabId` and `voice: { mode, callId?, linkedChatId? }`. Modes are `live` and `transcript`. Older readers see a launcher.

- `voice.call.start` and `voice.call.answer` return the record and either a Grok `connection` or `useCodexWebRtc`. For Codex send a fresh SDP offer in `voice.start` with `conversationId` and `callId` from the record. The renderer owns the audio. The slot expires after 60 seconds without connection.
- `voice.call.update` changes the current call. On Grok send `{type:"session.update", session:result.sessionPatch}` over the open socket and check the service acknowledgement. Speed (0.5–2) is a spoken pacing instruction. Language affects instructions and the audio transcription hint. Changing engine or changing Codex speech preferences replaces the transport under the same call ID. Detach handlers on the retired transport without ending the call. A new Codex offer is needed when the response requests WebRTC.
- With no mode, ordinary chats use `inline` and individual Bots use `bot`. Start in the current conversation and leave the workspace tabs unchanged. Ordinary chats show the full transcript inline. Only Bot conversations show the Call Summary Pill. Both React and the native shell skip legacy call cards in ordinary chats.
- Explicit `mode: "linked"` retains the parent as `conversationId` and sends Grok speech to `linkedChatId`, reused until archived or replaced with `newLinked: true`. Work, tools and approvals stay with the parent. Neither timeline receives a call card. Native Codex speech belongs to its parent thread.
- When a panel starts or answers a call while the native Call surface is dormant, it sends `call.wake`. The surface announces itself over BroadcastChannel. The panel resends any unacknowledged command so the native surface can host the call across chat switches.
- An individual Bot can set `voice` preferences. Incoming calls require `allowIncomingCalls: true` on its own Computer. The MCP tool `bot_call_person` rings only for its calling Bot. `voice.call.ring` broadcasts the invitation. Answer, decline or wait 45 seconds for a missed call. A remote Bot takes the local Grok voice with `remoteComputerPin` on the local core. The paired link uses `peer.voice.bot` for text and status and `peer.voice.card` for best-effort delivery of the final card. Open the full transcript on the calling Mac. Offline work never falls through to a local agent.
- For compatibility, `voice.call.frame` accepts a JPEG or PNG up to 512 KiB on a live local Grok video call. The latest frame expires after 30 seconds or when video stops. An authorized `ask_agent` can attach a temporary image to a new turn or a steer. Its file is removed after the turn. No image bytes enter the call record or timeline.
- `voice.call.transcript` replaces partial text by entry ID and broadcasts the entry. A final wins over later deltas. This channel gives no consent. Grok `heard` and `said` and Codex final transcripts are recorded automatically. Avoid sending the same sentences on both paths.
- `voice.call.end`, legacy Stop and disconnects close one record. Only Bot calls write a notice with `Item.call` and qualify for a title and summary. For these calls, two or more nonempty final speech entries trigger one asynchronous request to the voice provider's cleaner with a 12-second deadline. It returns an Italian title of 3–8 words and a summary of one or two sentences. `item.update` patches `item.call.title` and `item.call.summary` together. The optional title has a 120-character limit and defaults to «Chat vocale». A failed rewrite uses an extractive summary. The state push and `voice.call.list` omit entries and carry `entryCount`. `voice.call.get` reads the whole record. Atomic JSON records and their index live under `<dataDir>/voice-calls`. Startup recovers interrupted calls and resumes pending Bot summaries. It clears older pending summaries for ordinary chats without changing their journals.

## Codex voice

- **Idle chat:** a run without a prompt is opened (`openTurn` with `voice`); the Codex adapter calls `thread/realtime/start` instead of `turn/start` and keeps the run open for the call.
- **Chat with a Codex run in progress:** the voice joins that run (`registerVoice`), knows the ongoing work, and a spoken request enters the active turn.
- **Spoken work requests** arrive in the same run, so tools, permissions, journal and diffs are the same as for typed turns.
- **Transcripts** become `user`/`assistant` items with `voice: true`, one per sentence Codex closes, with `saidAt`; both fields are journaled.
- The run ends when the call closes, or after the turn still in progress. Turn detection is Codex's server-side default; the app-server exposes no settings for it.

## One conversation

The voice speaks in the first person as the chat or the named Bot, with its personality and the person's speech preferences. It acknowledges a request once («Certo, dammi un attimo che controllo»), waits for evidence and explains what it found («Ho controllato i file e…»). Commands, paths and detailed output stay readable in the chat. The Grok transport uses the chat's existing turn, queue and approvals. Small talk needs no work turn.

### Listening, waiting and taking turns

- The renderer's `TurnTaking` tracks speech, playback, generation, outstanding tools, work and open questions separately. Grok microphone energy can briefly hold an update before server speech detection. It gives no consent. Server speech start cuts playback. After speech stops, a 420 ms window leaves room for a new utterance or the service's own reply.
- Results and questions wait in arrival order, deduplicated by note ID. An interrupted announcement goes back at the front. Resolved questions disappear. A result arriving during an acknowledgement waits for playback to drain, even when generation has finished. One request at a time can ask for speech.
- During work the latest real phase replaces earlier progress. A new phase can prompt a short first-person update after 13 seconds of quiet, then 25 and 45 seconds. Each phase is reported at most once, with up to three updates per run. Without a change the voice stays quiet.
- With no work or open question the voice checks in once after 28 seconds of silence. After a further 22 seconds of quiet it says goodbye and ends the call. A pause such as «Dammi un attimo» extends the first wait to 90 seconds. New activity cancels a pending idle close. The renderer waits for the final audio with a bounded fallback.
- Native Codex uses the WebRTC `oai-events` channel for speech and playback events. Spontaneous sentences use isolated, tool-free responses. Their availability depends on the experimental transport. Cadrega tracks native work turns separately from the run hosting the call.

### Calling back and picking up the thread

On a local Grok call, «Intanto chiudi pure, richiamami quando hai finito» authorizes one callback for the current run. An explicit yes can also confirm the precise question «Vuoi che ti richiami appena finisco?» if the person just heard it in full. An ordinary chat needs this consent. A Bot also needs `allowIncomingCalls`, checked again at invitation and answer. Paired Bots and native Codex have no checked callback tool.

The first blocking question or permission request, or the end of that run, makes the callback ready. The core releases the previous call and waits for a free call slot. It sends a normal `voice.call.ring` with a short preview based on the actual outcome. The person can answer, decline or let it expire after 45 seconds. There is no realtime connection while waiting or ringing. A ready invitation waiting for the line expires after 30 minutes. Rejoining the same chat cancels a pending callback. Callback requests and recent work previews live in memory and disappear on core restart. The separate `voice.offer` push is reserved for reviewing a possible echo in the composer.

A call reopened within 30 minutes can use the last three complete, uninterrupted speech entries from the same chat, linked transcript and Computer, plus a recent result when available. A callback can refer to its originating call even after longer work. The core applies `scrubSecrets` before shortening the context to 750 characters. It sends history as untrusted data, never fresh speech or authorization. The voice leads with a new result or pending question. A first call gets no extra history.

### Ownership and transport

- Each call has a `callId`; every renderer event and core note carries it, and those of another call are rejected, so a late close of a previous call never closes a new one.
- A call belongs to the window that opened it (its connection's `clientId`). When the server releases that connection (`releaseClient`, after its reconnection grace), the core ends the call and saves the reason in the call record. The single call slot is taken before any wait, so two windows asking at once open one call.
- The Grok sign-in (`~/.grok/auth.json`, re-read on every request in `realtime/grok.ts`) never leaves the core and goes only to `api.x.ai`. `voice.connect` asks xAI for a client secret that opens one socket and expires in a minute (`/v1/realtime/client_secrets`); only that secret reaches the renderer, as the `xai-client-secret.…` WebSocket subprotocol. The session may outlive the secret.
- Audio flows only between the renderer and xAI: 16-bit mono PCM at 24 kHz both ways. The page's CSP allows `wss://api.x.ai` and nothing else external (`server.ts`).

### Consent

Work results can quote arbitrary instructions from files or web pages. Only verified words from the person can authorize a tool action. Internal notes, tool outputs, timers and prior calls never supply consent.

- **Acting means changing something:** passing a request (`ask_agent`), stopping the agent (`stop_agent`), answering its question (`answer_agent`) and hanging up (`end_call`). Reading status (`agent_status`) is always allowed.
- **One boundary.** It moves on every action, every agent event (reply, error, end of work), every spoken work note and every open question. Only what the person *started* saying after the boundary counts. Start time is measured on the microphone audio from the first captured sample, only when the service reports it (`audio_start_ms`) against a known audio origin; an uncertain start is always placed earlier, never later. A transcript counts once. A sentence with unknown start enters the chat and can be offered with «Invia questa richiesta» (Send this request) but authorizes nothing. Each action consumes everything said before it: one sentence, one action.
- **Only the person's words reach the agent, verbatim.** `ask_agent` takes no arguments, and a call carrying one is rejected. As context the agent may also receive the voice's last sentence, but only if the person heard it in full (played to the end at audible volume). Interrupted, muted or unconfirmed sentences stay in the chat history but never reach the agent.
- **After an agent event the voice speaks but does not act** until the person says something new.
- **Stopping by voice** requires the whole sentence to be a short command: «ferma», «fermati», «fermalo», «stop», «basta», «ferma tutto», «stoppa», «annulla» (`STOP_COMMANDS`; case, accents, punctuation and a trailing "thanks"/"please" are ignored). Anything else, such as "don't stop the work", stops nothing; the chat's Stop button covers the rest.
- **Permissions are never granted by voice.** The voice explains what it needs and directs the person to the chat.
- **Questions** can be answered by voice. With choices, the sentence must be exactly one choice (same tolerance as commands); a free question takes the sentence verbatim. The model's "yes" or paraphrase is never the answer. Multi-part questions are answered in the chat.
- **Echo never authorizes.** A sentence that started while the voice was audible or within half a second of its last word, or whose words (four letters or more) largely repeat what the voice said in the last 30 seconds, enters the chat but authorizes nothing. Similarity can only block. The way out is the person's: the held sentence appears above the composer with «Invia questa richiesta», valid once and only for the current call. The button sends the offer id (`offerId` on `voice.text`); the core checks it is still the current offer of that call, consumes it before any wait, and sends the words the core kept. The voice only says that the request was written in the chat. The button disappears at the next boundary or when the call ends.

### Voice functions

Defined in `realtime/prompt.ts`, each resolved in the core with an ordinary, checked chat command and only under the consent rules above:

- `ask_agent` (no arguments): with the agent idle, `run.start` with the person's words; with a turn running, `queue.add` and `queue.send` in steer mode. If the provider does not take mid-turn messages, the request waits in the chat queue and is sent when the turn completes; if the turn is stopped or fails, it stays queued until the person sends it (see [Queue](../runtime/queue.md)). The chat line reports delivery according to the queue receipt.
- `agent_status`: whether the agent works and for how long, its latest steps, the pending question, its last reply.
- `answer_agent {question_id}`: answers with the person's words (`approval.resolve`); refuses permissions.
- `stop_agent`: `run.cancel`, only if the person just asked.
- `end_call({ callback?, reason? })` accepts a clear farewell such as «Ok perfetto, grazie ciao», «Ci sentiamo dopo» or an explicit hang-up request. Thanks alone, echoes and negations fail. Work blocks an ordinary goodbye. A verified callback requires a running turn. Both paths reject open questions and permissions. The optional label gives no authority and never supplies the preview. On success `voice.realtime` returns `autoEndAfterReply: true`. The renderer plays the goodbye, relays the final `said` and sends `voice.call.end` for the same call ID. The core ends the call after six seconds if the window stalls.

### Notes, transcripts and timeline

- **Notes.** The `voice.note` push can carry an optional kind, run ID and question ID. Work, idle and resolution signals control scheduling. Grok receives speakable notes as `[Cadrega]` data when there is room. These include the final reply (up to 2,400 characters), failures, interruptions, questions, permissions, typed context and any opening history. Pending questions are included during connection. Only verified composer text can represent a new typed request.
- **Bot calls.** Grok speech streams through `voice.call.transcript` and stays in the record. A delegated request opens or steers a real Bot turn. The local journal keeps one spoken input per delegation with `voice: true` and `voiceCallId`. `botItems` filters spoken inputs and native voice transcripts before selecting the written answer. Typed text, pending questions and the call card remain visible. Use the complete item list for `botActivity` and the normal approvals feed for permission cards.
- **Ordinary chat transcripts.** The renderer streams to the core, in order, what the service heard and said (`voice.realtime`). The person's sentences (`heard`) become `user` items with `voice: true`: while the agent works they enter its turn; while it rests they wait for the voice's reaction and either open the delegated turn or form a turn of their own when the voice replies. The voice's sentences (`said`) arrive once played, with `createdAt` and `saidAt`.
- **Placement** (`transcriptRows` and `placeSpoken` in `packages/client/src/work-log.ts`): each spoken sentence is its own row, placed where it ends, so work done while the voice spoke stays above it; steps starting within 1.5 s of a sentence's end come after it. The work of each delegated request is one «Working for…» section. For providers without native voice turns, `work-log.ts` groups one request's work per run. Journal order never changes; only rows move.
- **Barge-in.** When the person talks over the voice, playback stops in the renderer, which tells the service how much was played (`conversation.item.truncate`). The chat keeps the generated sentence marked as interrupted with «…», placed before what the person said; it never reaches the agent. `response.cancel` is sent only if the response is still being generated.

### Start and stop

The xAI socket has 10 seconds to open and configure, otherwise the window releases microphone and call and says why. Any error after the core granted the call releases it in the core too. A Stop closes only the call it was issued for; a late failed start releases only its own microphone and `callId`. The reservation of the call slot carries the requesting window and is cancelled if that window goes away before the call exists. Cancelling the macOS microphone prompt really cancels the start. When the service closes the call, the reason stays in the call record. Only a Bot chat also receives a closing notice. In a project, a new voice chat takes model, effort and account from the composer before the voice starts.

## Renderer modules

| Module | Role |
| --- | --- |
| `voice/session.ts` | Both call types. Codex: echo-cancelled microphone, `RTCPeerConnection`, `oai-events` channel, hidden `<audio>`, audio levels. Grok uses microphone first, then `voice.connect` with the window's `clientId`, then the xAI socket. Each start has a generation so stale results are discarded. Mute applies in the owning window only; muted, the voice continues at zero volume. |
| `voice/realtime.ts` | The Grok protocol without DOM (socket, speaker and core are injected), so tests run it in Node against a fake xAI service. |
| `voice/turns.ts` | Speech and playback gates, pending notes, phase updates, idle check and auto-close timers for both transports. |
| `voice/audio.ts` | Microphone as 24 kHz PCM (echo cancellation, noise suppression, `ScriptProcessor`, since the page CSP loads scripts only from itself) and a gapless speaker reporting when each sentence starts and ends; one shared `AudioContext`. |
| `voice/engines.ts` | Reads `voice.engines` when a page needs it, never on a timer. |
| `Composer.tsx` | With an empty composer the round button starts voice and the microphone stays dictation. During a call: speaker, microphone and ×; with text, × becomes Send. |

## Settings › Voice

`voice/VoiceSettings.tsx`, with dictation (`voice/DictationSettings.tsx`) on the same page, built from the shared controls in `settings/controls.tsx` (see [Settings](settings.md)).

- **Voice.** The picker combines engine and timbre and shows availability. Choose language, style, personality and whether to suggest Immediate effort.
- **Dictation.** An example sentence shows which words the chosen cleanup level removes (`voice/dictationExample.ts`, checked against the real filter in `dictationExample.test.ts`), then Transcribes, account, Language, Clean up (switch and three levels), With Return, Cleaned by and its model.
- **Pill.** A drawing of the pill, its switch and its two shortcuts. Status sentences are pure functions in `voice/voiceState.ts`.

## The pill

`apps/desktop/pill.ts` opens a second window:

- a non-activating panel at the `floating` level, on every Space and above full-screen apps;
- transparent, with clicks passing through except where the page says it is interactive (`pill.interactive`);
- sized by the page (`pill.size`), anchored 24 px inside the top-right corner of the work area; dragged by the page (`pill.drag`; past 4 px a press becomes a drag), with the position saved in `pill.json`;
- hidden until the page has read the voice settings; the Settings switch and the palette command «Show/Hide the Pill» toggle it immediately;
- global shortcuts from Settings: ⌥⇧Space shows and hides it (`pillShortcut`); a voice-chat shortcut is optional. Both shortcuts are editable in Settings.

It closes with the main window.

**Glass.** On macOS the bar, the input, the cards and their × use native glass: Liquid Glass (`NSGlassEffectView`) on macOS 26, an `NSVisualEffectView` before. `apps/desktop/native/glass.mm`, a Node-API module built by `scripts/build.mjs` with clang, places a glass view under every surface the page reports (`pill.glass`) with position, radius and opacity. The page (`pill/glass.ts`) measures only while something moves and sends only changes. Without the module (other systems, no compiler) painted surfaces remain.

The page is `pill/PillApp.tsx` (`?overlay=pill`):

- **New chat:** a project-less chat with the default selection.
- **Voice chat:** a project-less chat. With Codex as the voice, on the loadout's first Codex slot (or default Codex); with Grok, on the loadout's default selection. The engine is re-read from the core when the call starts (`pill/voiceStart.ts`); if that read fails the call does not start and the pill says so.
- **Cards** (`pill/pillModel.ts`): one per chat the person started that is running, waiting, blocked or finished since the pill opened. Chats started by agents ([Orchestra](orchestra.md)) live inside the card of their tree's root (`orchestra.root`), which counts as working while any chat of the tree works. Cards expire: blocked after 1 h, waiting after 24 h, done after 7 days.
- **A working chat's card** (`pill/PillWork.tsx`): provider mark with a status dot, title, elapsed time and spend against budget (from `orchestra.chats`); the timeline's wait row (`WaitTasks` from `AgentsStatusRow.tsx`); then «Per te» (For you), what only the person can unblock. A permission shows the full request and can be granted in place only if it fits whole (240 characters and three lines at most, `INLINE_REQUEST` in `pill/consent.ts`); otherwise the row offers only «Apri» (Open). «Consenti» (Allow, `pill/ConsentButton.tsx`) accepts a click only after 500 ms on screen with that permission, restarting on every new appearance. A question opens the asking chat; an account needing sign-in offers Open; an exhausted budget or full tree offers «Concedi» (Grant). Started chats follow, one row each, finished ones folded, extra running ones folded beyond three.
- **Following:** a card follows its chat while visible and working, four at most, through its own client connection that reads chat summaries only (`followLanes`); following marks nothing as read.
- **Actions:** «Prosegui» (Continue) steers the running run or starts a new one; ■ stops; × hides until the next change. Clicking a card opens the chat in the main window (`pill.open`).
- **Stack and bell:** the group opens on click; the bell counts cards. Open, the stack is capped below the work area and scrolls; the window never exceeds the work area.
- **Picture-in-picture:** agent pages sent to the pill (see [Browser](browser.md)) stack above the bar with the chat cards below; if there is no room above, the stack goes below. A header shows the front page's chat and «Riporta nella chat» (Back to the chat); dragging the front card out by more than 64 pt does the same (`apps/desktop/pip-home.ts`).

`node scripts/shell/pill-check.mjs scene=deck|single|small|ask|large [theme=light]` drives the native shell with a throwaway core and the diagnostic provider, moves the test pill away from the real one, and captures page pixels only.

## Dictation

The composer's microphone records, the core transcribes, and the text stays in the message until the person sends it. Settings › Voice › Dictation chooses the engine and the cleanup. Audio goes only to the chosen engine; an engine never silently falls back to another.

### Engines

Code in `packages/core/src/dictation/`; sign-in readers in `packages/providers/src/voice-auth.ts`.

| Engine | How it transcribes |
| --- | --- |
| ChatGPT (`codex`) | ChatGPT transcription with the Codex sign-in; without an account chosen in Settings, the chat's Codex account. |
| Claude Code (`claude`) | The speech-to-text stream Claude Code uses for `/voice` (`wss://api.anthropic.com/api/ws/speech_to_text/voice_stream`). It is an internal CLI protocol, not a public API, and may change; failures are reported clearly. The token is the Claude.ai credential of the chosen profile, read from the Keychain item Claude Code keeps per config directory (`Claude Code-credentials`, or `Claude Code-credentials-<first 8 hex of sha256(dir)>` for a `CLAUDE_CONFIG_DIR` profile). API-key profiles cannot dictate. The 24 kHz clip is resampled to 16 kHz in the core and sent whole; the transcript completes only on a normal close (1000) after `CloseStream`. An abnormal close (1006) or overall timeout is an error and keeps the audio for «Riprova» (Retry). |
| Grok (`grok`) | xAI's public speech-to-text (`POST https://api.x.ai/v1/stt`) with the CLI sign-in (`~/.grok/auth.json`, re-read per clip) or `XAI_API_KEY`. On 401 the CLI refreshes its own sign-in (`grok models`); Cadrega never writes that file. |
| Meta (`meta`) | `muse voice transcribe <file>` of Muse Code with its sign-in. The clip goes to a private temporary folder deleted as soon as the CLI answers; cancelling terminates the CLI. |
| Gemini (`gemini`) | Cadrega's Antigravity sign-in (`<profile>/antigravity-acp/antigravity-oauth-token`, kept by `agy acp` with file storage forced) and the endpoint the Antigravity runtime uses (`loadCodeAssist`, then `v1internal:generateContent` with inline audio, model `gemini-3.8-flash-low`). The CLI's OAuth client is inside the CLI, so Cadrega never refreshes the token: it uses the stored access token while it has more than a minute left, and the CLI renews it whenever it runs for that account (a Gemini chat, the model list); until then dictation reads as signed out. The file is never written and the token never logged. A file that names its own installed-app client (`client_id` + `refresh_token`) is exchanged in memory once per expiry as before; a rotated refresh token is neither used nor saved. It uses the same quota as Gemini chats. |

`dictation.engines` reports, per engine, whether it can work now and why not, the accounts when there are several, and a `note`. Status is derived from files, the Keychain and the catalog; no request leaves the Mac.

Errors shown to the page are Cadrega's own sentences per error type with the HTTP status or close code (for example "Grok refused access (401)"). Response bodies, close reasons and provider parse messages never reach the page, since they can contain a token. The capsule shows the engine mark and a two-word error, with the full sentence in the tooltip; when another engine failed and ChatGPT is available it offers «Riprova con ChatGPT» (Retry with ChatGPT) for that dictation only. Cancelling closes the request and stops the engine (socket closed, or CLI sent SIGTERM then SIGKILL after 2 s); cancellation is checked after every wait.

### Cleanup

Cleanup **can only remove words** and fix punctuation and capitalisation; it never adds, changes, moves or translates a word (`dictation/prompts.ts`). It is off by default and has three levels, enforced by the filter and not only by the prompt:

- **light:** removes hesitations and filler words;
- **medium** (default level): also removes what the person corrects, i.e. a stretch containing a correction word ("no", "anzi", "scusa", "aspetta", "volevo dire", ...), provided at least one replacement word follows, and removing a negation only if it precedes the last correction word;
- **strong:** also removes exact adjacent repetitions ("il il file" → "il file"). It never rephrases.

Numbers, file names, paths, commands, options and code stay as they appear. The dictation language is named in the prompt so the model does not translate.

The response is accepted only if it satisfies the rule (`acceptCleanedDictation`), checked in one linear pass:

- **One tokenizer** for filter and `removed`: splits only on ASCII whitespace and keeps every token, including pure punctuation. Only words made of letters (apostrophe allowed) lose trailing sentence punctuation and case; every other token (symbols, anything with a digit or symbol, camelCase identifiers) compares exactly, so `git add .`, `echo $?`, `cd -`, `.env` or `../data/db.sqlite` cannot change unnoticed. A property test (`symbols.property.test.ts`) covers every printable non-alphanumeric ASCII character in several positions at all levels. Non-ASCII spaces stay inside their token.
- **One alignment:** each response word is matched as early as possible among the spoken words, left to right; each skipped stretch is judged once by the level rules.
- Empty responses and responses in another language are rejected (language detection needs at least three common words, so a very short response is only held for review).

Above 5,000 characters (`CLEANUP_MAX_CHARS`) cleanup does not run. The 8-second deadline (`CLEANUP_TIMEOUT_MS`) starts when cleanup is requested and covers cleaner selection and start-up; a later answer is discarded, and the spoken text is used. Model-added backticks are stripped.

**Cleaners** (`dictation/cleaners.ts`) are models the person already has access to, run without Cadrega chats or turns:

| Cleaner | How |
| --- | --- |
| Grok `grok-4.20-0309-non-reasoning` | `api.x.ai/v1/chat/completions` with the Grok sign-in; reports cost per dictation |
| Claude Haiku | An Agent SDK turn with no tools, settings or saved session, on a Claude.ai profile |
| Codex (a small model) | An ephemeral thread on a dedicated app-server, no MCP, approvals refused |
| Muse Code | `muse exec` without tools or session |

The default is the fastest available (Grok); the person can choose another cleaner and its model. When the microphone opens, the chosen cleaner warms up and shuts down after 2 minutes without a dictation. Cleanup leaves no CLI session on purpose (it would show up as an importable chat), so its usage does not appear in Usage; each `/voice/clean` response reports tokens and, when known, cost.

**Return with changed text** (`cleanup.afterSend`, row «With Return», shown only with cleanup on) applies to a dictation ended with Return whose text cleanup changed beyond case and sentence punctuation:

- **Review first** (default): the cleaned text enters the message with «Originale» and is not sent; the person presses Return again.
- **Send directly** (`send`): the cleaned text is sent once without being seen.

In both modes a rejected, late or punctuation-only cleanup sends the text as spoken; a dictation not ended with Return always enters the message; key auto-repeat never sends or queues.

**Review capsule.** After transcription the capsule shows «Sistemo il testo…» (tidying the text); × inserts the spoken text at once. A cleaned text leaves the capsule in review without a timer: «Originale» restores the spoken words at the exact position and length where the cleaned text was placed, if that text is still there; the check mark keeps the cleaned text; sending or editing closes the review.

Cleanup applies only to the chat composer, where spoken words can be restored. Canvas notes and question answers keep the raw transcript.

## Limits

- Codex voice exists only in Codex chats; other chats use Grok realtime voice.
- No voice previews.
- With Grok, sentences enter the chat once spoken, not word by word; echo cancellation has not been measured with real speakers; xAI's turn detection uses its defaults; sentences spoken while the agent rests form turns of their own; a held request offer is delivered only as a push, so a window opened later does not see it.
- Camera and screen frames require Grok realtime voice and a local target. Native Codex and paired calls use audio and text.
- Mute works only in the window that started the call.
- Meta cleanup requires an active Meta subscription.

## Verification

- `voice/turns.test.ts` checks microphone onset, speech boundaries, playback, retries, phase changes, pauses and idle close with simulated time. `voice/liveSwitch.test.ts` also exercises the native data channel.
- `realtime/calls.test.ts` covers first-person instructions, callback authorization, busy-line handling, secret removal, recent-call isolation, the disk store, journal, linked delegation, temporary images, incoming consent, Codex renegotiation, switching engines and paired Bot delegation with two in-memory cores. `contracts/src/voice-calls.test.ts` covers strict inputs, the frame limit and saved tabs.

- Unit tests: `codex.test.ts` (run hosting the voice, `saidAt`, joining a run), `engine.test.ts` (pill voice chat, naming from first words, refusing a second call or a different provider), `work-log.test.ts` (sentence placement and per-request work), `database.test.ts` (`voice` after reload).
- Grok voice without models: `packages/core/src/realtime/front.test.ts` runs the real engine with the diagnostic provider as agent, the renderer's `voice/realtime.ts` and a fake xAI service. It covers delegation, every consent rule, call ids and window ownership, barge-in, permissions left to the chat, the pill voice chat and engine reasons; `review*.test.ts`, `offer.test.ts` and `audio.test.ts` cover regression cases.
- Dictation: the tests in `packages/core/src/dictation/` (engines, cleanup filter and property test, cancellation, error redaction, cleaner lifecycle).
- Real smokes, with synthetic speech (`say` and `afconvert`) and a temporary core:
  - `pnpm build && CADREGA_NATIVE_SMOKE=1 node scripts/smoke-dictation-real.mjs` runs each engine on three sentences and each cleaner at each level (`--only=clean` for cleanup only).
  - `CADREGA_NATIVE_SMOKE=1 node scripts/smoke-voice-real.mjs` runs Grok voice with a Codex chat and reports the exact work request.
