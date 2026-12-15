# Artifacts

An artifact («artefatto») is something a chat made that outlives the message it appeared in: a [canvas](canvas.md), a [Spazio page](spazio.md), a [widget](visuals.md) an agent showed in the chat, or a media file. Cadrega keeps them where they already live and adds four things on top: one gallery to find them again, pins, exports, and references that attach an artifact to a message.

Artifacts are not a second store. Each kind stays in its own place and keeps its own page in this documentation; this page covers what they share.

## The four kinds

| Kind | What it is | Where it lives | Made by |
| --- | --- | --- | --- |
| Canvas | A board editor document: pages, HTML or image boards, notes, shapes. A single board of a canvas can also be referred to. | `<dataDir>/artifacts/<uuid>/` | The person, or an agent with the `canvas_*` tools |
| Page | A Spazio page, made of blocks | `<dataDir>/spazio/pages` | The person, or an agent with the `page_*` tools |
| Widget | A page an agent showed in a chat with `show_widget`, or a board it showed with `canvas_show` | `<dataDir>/widgets/<sha256>.html` for a `show_widget` page. A board shown with `canvas_show` is a board of the chat's canvas and lives in that canvas's folder. | An agent |
| Media | A file a chat keeps as an attachment, such as a generated picture | `<dataDir>/attachments` | The person or an agent |

## Code layout

| Path | Role |
| --- | --- |
| `packages/contracts/src/artifact-references.ts` | The reference: an artifact attached to a message as a pointer; limits and thumbnail types |
| `packages/contracts/src/artifact-pins.ts` | Pins of widgets and media, and their push |
| `packages/core/src/artifact-pins.ts` | `ArtifactPinStore`: the pins' file, written atomically |
| `packages/core/src/engine.ts` | The `artifacts.*` commands and the note the model reads (`attachedArtifactsNote`) |
| `packages/core/src/canvas.ts`, `packages/core/src/spazio.ts` | The zip export of a canvas and the Markdown export of a page |
| `apps/renderer/src/artifacts/` | The gallery (`ArtifactsView.tsx`), each kind's actions (`artifactActions.ts`), pins, thumbnails and attaching |
| `apps/renderer/src/ArtifactTile.tsx`, `apps/renderer/src/artifactDrag.ts` | The tile in the composer, the queue and sent messages; the drag payload |
| `crates/core-client/src/artifacts.rs`, `apps/shell/src/artifact_thumbs.rs` | The same reference and its tiles in the native shell |

## The gallery

«Artefatti» opens window-wide in the place of a new chat, like Immagini: with ⌥⌘A (Ctrl+Alt+A on Windows and Linux), or from the header's «New Chat / Immagini / Artefatti» switch. It is also a tool tab in a chat's panel (tab kind `artifacts`).

- **Segments.** «Tutti» (all), «Canvas», «Pagine» and «Widget». Media appear only when pinned, and only in «Tutti»; the chat's other files stay in the Media tab. In «Tutti» a widget that is a board of a canvas is left out unless it is pinned or «Mostra tavole widget in Tutti» is on, since its canvas is already there.
- **Filters.** Project, environment and a scope that starts at «Tutte le chat» (all chats); «Solo fissati» shows pinned items only, and pinned items are listed first.
- **Sources.** The gallery reads what each kind already offers: `canvas.list`, the Spazio page list, `widgets.list` and the pins. There is no `artifacts.list` command.
- **Actions.** Each kind has its own, among them: «Apri nel canvas», «Esplora», «Duplica», «Esporta zip» and «Elimina» for a canvas; «Apri pagina», «Scarica in formato Markdown» and «Elimina» for a page; «Apri nel canvas» and «Scarica HTML» for a widget; «Scarica», «Copia percorso» and «Mostra nella chat» for a media file. An artifact that belongs to a chat has «Vai alla chat». Every kind has «Fissa» / «Togli dai fissati», and «Allega alla chat» where a composer shares the page.

The [Riepilogo](../runtime/workspace.md#activity-panel-riepilogo) card of a chat has an «Artefatti» section with the chat's latest pictures and widgets, four at most and a count of the rest. Its «Galleria» button opens the Media tab while the chat has pictures and the Widget tab otherwise.

## Pins

`artifacts.pin { ref, pinned }` pins or unpins any kind.

- A canvas and a page keep `pinned` in their own document, and their own push announces the change.
- A widget and a media file have no document of their own, so the Core keeps their pins in `<dataDir>/artifact-pins.json`, each with the reference as it was pinned. `artifacts.pins` lists them, newest first, and an `artifacts` push carries the list after every change.
- At most 500 widgets and media can be pinned at once (`MAX_ARTIFACT_PINS`).
- A single board is not pinned by itself: pin its canvas.
- A pinned media file whose attachment is gone stays listed as «Non disponibile». A pinned widget whose page is gone stays listed too, with its last still or a placeholder. Either can always be unpinned.

## Exports

| Artifact | Export | Route |
| --- | --- | --- |
| Canvas | A zip with `canvas.json` and each board's current source under `assets/`. Previews and posters are left out, and so is everything that only means something on this computer: source hashes, receipts, the project and the chat. | `GET /canvas/<id>/export.zip` |
| Page | Markdown, with the page's title as its first heading | `GET /spazio/<id>/export.md` |
| Widget | The HTML page of a `show_widget` widget, as stored. A widget that is a board is exported with its canvas. | downloaded from the gallery |
| Media | The file itself | downloaded from the gallery |

- A canvas whose single source exceeds 20 MB, or whose export would exceed 512 MB, is refused with a message instead of producing a partial archive.
- Only regular files inside the artifact's own folder are exported; nothing reached through a link is followed.
- The file is named after the artifact's title. The exports are downloads: the browser or the desktop app decides where the file is saved.
- Export routes are served to this computer's windows only.

## Attaching an artifact to a message

An artifact can be attached to a message by dragging its card onto the composer from a gallery (Artefatti, a canvas's album, the Media tab or the Widget tab), or with «Allega alla chat». It shows as a tile in the composer, stays with the message in the queue, and is drawn on the sent message, where a click opens it (a media tile opens only when it is an image).

- **A pointer, not a copy.** The message carries what names the artifact and a title to draw its tile, never its contents. Below the person's words, the model reads one line per artifact with the tool or the file that reads it on demand: `page_read` for a page, `canvas_read` for a canvas, a board or a widget that is a board, the stored file for a `show_widget` page or a media file. The transcript shows the tiles, not that note.
- **Limits.** At most 12 artifacts per message (`MAX_ARTIFACT_ATTACHMENTS`); duplicates are recognised by the artifact, not by its title.
- **Where it is offered.** On a composer of a chat of this computer. «Allega alla chat» is offered where a composer shares the page: not in a native shell tab page, which has no composer of its own, and not in the window-wide gallery. Dragging a card onto a composer of this computer works from any gallery. Neither is offered in a window serving another computer, and a group chat takes text only.
- **Tiles' pictures.** `artifacts.thumb { ref, appearance? }` returns what a tile draws: the artifact's natural size and, where one exists, a picture. That is a canvas's cover boards (up to three stacked), a widget's still in the light or dark appearance, or the media file itself when it is an image. A canvas board's preview or a widget's still that does not exist yet is asked of the desktop app in the background, and the answer says it is pending; without the desktop app the answer is the shape alone. Nothing is rendered or copied by the command itself.

## Limits

- Pins, thumbnails and exports belong to the computer that holds the artifacts: the `artifacts.*` commands and the export routes are refused to a window of another [paired computer](../connect.md).
- Media are artifacts of the gallery only once pinned.
- Canvas sources, widget pages and attachments are not garbage-collected automatically.
- The widgets and boards shown in a chat run under the network and sandbox policy described in [visuals](visuals.md#network-policy).

## Verification

- `packages/core/src/artifact-pins.test.ts`, `artifact-export.test.ts`, `artifact-thumb.test.ts` and `artifact-references.test.ts`: the pins' store and its limit, the zip writer, a canvas's zip, a page's Markdown and the routes, a reference's picture, and the note the model reads.
- `packages/contracts/src/artifact-references.test.ts` and `artifact-pins.test.ts`: the reference and pin schemas, keys and limits.
- `apps/renderer/src/test/artifacts*.test.ts`, `artifactDrag.test.ts`, `composerArtifacts.test.ts` and `artifactTileHeadless.test.ts`: the gallery, the drag payload, attaching in the composer and the tiles.
