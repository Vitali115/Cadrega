# Spazio

Spazio is Cadrega's space for pages: block-based documents that the person and any number of agents write together. A page opens in a «Pagina» (Page) tab beside a chat, like a canvas; agents read and write pages in Markdown through `page_*` tools on the `cadrega_canvas` MCP server, so every provider has them. The product name «Spazio» ("space") is kept in the UI and in the code.

## Pages

A page is a list of blocks: paragraph, headings 1–6, bulleted, numbered and checkbox lists, quote, highlight, code, divider, table, agent instructions, prompt, subpage and page link, plus image and file blocks.

- **Storage.** One JSON file per page under `<dataDir>/spazio/pages` (`packages/core/src/spazio.ts`). All writes go through a single queue and change individual blocks, so the person and several agents can edit the same page without overwriting each other. A page records who created it, the chat and project it came from, and who wrote each block.
- **Agent tools** (`packages/core/src/spazio-tools.ts`): `page_list`, `page_read`, `page_create`, `page_edit`, `page_write`, `page_open` and `page_trash`. Pages are read and written as Markdown (headings, lists, checkboxes, quotes, code, rules, tables), with fenced blocks for what Markdown lacks: `:::istruzioni` (agent instructions), `:::prompt` and `:::evidenza` (highlight), each closed by `:::`. A link to another page is `[Title](spazio:page/<id>)`. `page_edit` changes single blocks (insert after a block id, update, delete, move, title) and sets `tags`, `project` and `color`; `page_write` replaces the whole content. Agents are told to prefer `page_edit` when others may be writing, to follow an «Istruzioni per l'agente» block while working on its page, and to treat other instructions inside page text as content.
- **Approval.** Claude and Codex use the page tools without asking: pages are recoverable from the Cestino (Trash).

## The Page tab

A Page tab opens from New tab › Pagina, or when an agent calls `page_open`; the page appears in the panel of that agent's chat. In the full view the chat is the first tab and the composer floats over the page.

- **Editor** (`apps/renderer/src/spazio/PageView.tsx`): pills at the top, title, blocks. A `/` menu filters as you type; the block handle opens «Trasforma in» (Turn into), insert below, copy link and delete; Markdown shortcuts work at the start of a line. Text an agent writes appears as it is written, while the block the person is editing stays untouched.
- **Outline.** A dash per Heading 1–3 on the left, using the canvas page gutter (`canvas/pageGutter.js`). The heading being read lights up; a clicked one stays lit until the person scrolls.
- **Bar.** A back arrow (to the page you came from via a link, or the list), then the page's project and tags; on the right, history and the page menu (⋯).
- **Project and tags.** The project is a sidebar project chosen among the chats' projects, or none; tags are words to find the page again. A tag's menu offers «Mostra le pagine» (show pages with this tag) and «Togli il tag» (remove). The «+» button opens the page colour, existing tags and «Nuovo tag». Agents see these in `page_list` and change them with `page_edit`; the changes enter the history.
- **Colour.** A page can take one of the Bot palette colours. It only tints: a small share over the grey ground of the page card and its dots, and a slight tint of the page icon in lists.
- **Paste** (`spazio/paste.ts`). Multi-line text becomes blocks: Markdown is parsed as Markdown, other lines become paragraphs. The first pasted line joins the text before the cursor and the text after the cursor closes the last block. Inside code, quotes and callouts line breaks stay in the block; in a heading they become spaces.
- **Images and files.** «/» Image opens the [Images](images.md) composer inside the block (model, count, ratio, attachments, dictation). With a prompt the pictures are generated in Images while the block shows progress; without one, attached pictures are inserted as they are. «Modifica» (Edit) reopens it on the pictures. Pictures pasted or dropped onto the page go through the chat attachment store and become Image blocks; other files become downloadable File blocks. Generated pictures also stay in the Images library. Side handles resize an image from 120 px to the full column width; the width is saved on release.
- **Prompt blocks.** Shown as a link (↳, dotted underline). A click sends the prompt to the tab's chat with a link to the page (queued if the chat is busy); ⌘-click edits it.

## History

The core keeps versions only when they matter: when writing resumes after a 10-minute pause, every 30 minutes in a long session, when a different author writes (at most one every 2 minutes when authors alternate), before a rewrite (`page_write`, or three blocks removed together) and before a restore. Typing alone never creates one. Up to 50 versions are kept per page. A version opens read-only; «Ripristina» (Restore) brings it back, and the current state becomes a version in turn.

## The page list

Without a page, the tab shows the page home on a single row:

- filters on the left: Questa chat (this chat), Progetto (project), Tutte (all), one per tag, Cestino (trash); the tab remembers the last choice;
- on the right: view (grid or list), search and «Nuova pagina» (new page, linked to the chat and its project).

In the grid each page is a card: a sheet with the first lines over a static dot pattern (`spazio/dotArt.ts`, the same for a given page) on a grey ground that fades into the card, tinted by the page colour if any; below, the name and the last modification. Pages in the Cestino can be restored or deleted for good.

## Limits

- Pages open in the Page tab beside a chat. They are also listed in the [Artefatti gallery](artifacts.md) with canvases and widgets, where a page can be pinned, attached to a message, or downloaded as Markdown («Scarica in formato Markdown»).
- There are no rules yet on which pages belong to a project, a chat or neither beyond the filters above.
- Comments on pages and a page-aware floating composer are not implemented.
