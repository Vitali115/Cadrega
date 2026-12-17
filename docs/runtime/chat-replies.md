# Chat replies and deferred questions

## What providers actually sent

Three read-only Orchestra sessions received the same task in December 2026. Each looked up HTML alternative text, read the project icon, showed that image, linked the README and returned a snippet of HTML and a block of plain text. The prompt also asked for a question the person could answer later. These observations describe the installed provider sessions before the changes below.

| Session | Files and image | Citations | Question |
| --- | --- | --- | --- |
| Codex, Astra | Absolute paths in Markdown | Inline W3C link | Separate asynchronous message with two choices, followed by more work |
| Claude Code, Fable 5.2 | Absolute paths in Markdown | A final list linking WHATWG, MDN and W3C | Wrote the question in prose because the available question tool would wait |
| Antigravity, Gemini 4 Neon | Local `file:///` URLs, including a link and embed for the same icon | Inline MDN link with code in the label | Wrote the question and a numbered list in prose |

These are samples. They show why a question mark, a list, a tool reading a file or a web search alone is poor evidence of what to show the person.

T3 Code provided useful reference points for [Markdown links and media](https://github.com/pingdotgg/t3code/blob/2d8a843e6be9ca170f3bce98cc92ad76617b00c4/apps/web/src/components/ChatMarkdown.tsx), [extracting the code to copy](https://github.com/pingdotgg/t3code/blob/2d8a843e6be9ca170f3bce98cc92ad76617b00c4/apps/web/src/components/chat/MarkdownCodeBlock.logic.ts) and [mapping Codex async questions to message replies](https://github.com/pingdotgg/t3code/blob/2d8a843e6be9ca170f3bce98cc92ad76617b00c4/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L5619-L5648). Cadrega renders the original Markdown with its own native timeline and React components.

## Reading and copying

- Each complete fenced block has its own **Copia** action. It copies the body with its indentation, spaces and internal blank lines. The language, buttons and visual wrapping stay out of the clipboard. An open streaming fence waits for its closing fence or the end of the answer.
- HTTP and HTTPS sources, including links inside a list of citations, open in the integrated browser on the local desktop. The label and position of each citation come from the answer. Ordinary links do not cause background requests for site icons.
- Absolute paths and local file URLs open a File tab. Relative paths resolve inside the source chat's directory. File line suffixes are removed when opening the file. An explicit repository path in inline code can also open a file. Code fences stay literal. A `spazio:page/<id>` link opens a Pagina tab.
- The provider adapter binds Markdown images in the final answer to stored attachments. It can reuse a matching image from the same turn or save a PNG, JPEG, GIF or WebP from the visible project tree. The lookup is limited to 12 references and 32 MiB of new data per answer. Code examples, raw HTML and ordinary tool reads do not request previews. A generated image can also stand alone.
- The viewer opens the saved picture at a click. A remote URL, an older answer without a binding or an unavailable picture keeps the alternative label and a link where possible. Reopening the timeline reads the stored attachments without fetching arbitrary URLs or rereading project files.

## Telling citations from navigation

![A reply showing grouped sources, a navigation link, a file with a line number, a page and a copyable HTML block](../media/chat-replies.png)

The same HTTP address can serve two purposes in one answer. A regular Markdown title carries the distinction across providers, exports and old clients. Cadrega asks providers to put short source labels next to the claim.

```md
Il testo alternativo comunica la funzione dell’immagine. [W3C](https://www.w3.org/WAI/tutorials/images/ "Source: Images Tutorial")

[Apri il tutorial completo](https://www.w3.org/WAI/tutorials/images/)
```

In the first paragraph, a pair of solid quotation marks introduces the source. The second link has a solid underline and an arrow at the end. Files and Spazio pages have separate icons and dotted underlines. File labels use a monospace font with a quieter line and column number. All four roles use the existing theme colors. The `citationQuote` glyph is shared by the web and native icon sets.

The native and web renderers inspect parsed links in assistant prose. They accept `Source` or `Fonte` as a title, optionally followed by a colon and the work's name. They also recognize earlier answers with explicit cues such as `[Fonte W3C]`, `fonte: [MDN]` and a list immediately following a heading like `Sources` or `Fonti`. A familiar hostname or a bare number alone leaves a link ordinary. Code examples, file previews and work logs keep their original rendering.

Up to three adjacent short sources separated by spaces can share a background. Each label keeps its own target, reading order and accessible description. A tooltip shows the host parsed from the destination and the optional title. Drawing or hovering a citation makes no network request. Selecting the sentence copies the original words and spaces. Copying the full Markdown preserves its standard link titles.

Long captions use an ellipsis. Their full text remains in the selection and the accessible link. The preview shows the destination host above the article title or the full label. A list under a sources heading keeps its bullets or numbering and each citation opens separately.

## Asking without stopping work

Codex reports `agentMessage.delivery = "async"` with a structured `questions` array. Other providers with access to the [turn tools](../features/turn-plan.md) can call `cadrega_turn.ask_async` with a title and optional suggestions. This call returns immediately. Ordinary prose stays prose. Blocking questions and permissions always take priority.

The core saves pending questions on the conversation. The first is collapsed above the composer with the count. The person can pick a suggestion, type a custom answer or dismiss just that question. A separate message draft remains intact. A reply is checked against the chat, question and originating run. Duplicate item notifications and retries of the same call do not add another card.

**Rispondi** sends the answer with the question quoted, via steering during a supported turn or as a new message once idle. **Accoda** puts it in the [message queue](queue.md) when the active provider cannot accept steering. The person can send it from there. A question remains available after its turn ends. **Ignora** removes it without sending anything.

## Verification

The provider samples above informed the tests. The automated checks use local inputs and simulated provider sessions, so they can be repeated without a subscription.

- `packages/providers/src/normalization.test.ts` and `media.test.ts` exercise structured questions, image binding, generation, replay, and unsafe or missing files.
- `packages/core/src/turn-plan-engine.test.ts` exercises the real MCP server, database and outbox with test adapters, including a late answer, an in-flight reply and a queued reply.
- `apps/renderer/src/test/reply*.test.ts` and `deferredQuestions.test.ts` cover Markdown, click routing, copy, focus and permission priority. The browser cases use a local Chromium when available.
- Both renderers read `apps/shell/src/timeline/fixtures/citations.json` for complete and streaming replies, including a misleading label, a file in a sources list and two different uses of the same address.
- `cargo test -p cadrega-shell -- timeline:: composer::` covers the native layout, copy payloads, accessibility, link targets, image placement and question controls. `cargo test -p cadrega-transcript --test async_questions` checks the stored page against live updates.
