# Images

The «Immagini» (Images) page generates images and videos directly from a prompt: the core calls the generator over HTTP with a sign-in already on the Mac, with no agent turn in between. Results are kept in a local library with likes, tags and search. Grok Imagine (images and video) uses the Grok sign-in; GPT Image uses Codex accounts signed in with ChatGPT.

The page opens from the icon at the right of the New Chat row, from the page titles shown while no chat is open, with ⌘I, and from ⌘K actions. Its composer is the chat composer in the same place, height and row, so switching moves nothing.

## Code layout

| Piece | File |
| --- | --- |
| Commands `imagine.generate`, `imagine.list`, `imagine.get`, `imagine.cancel`, `imagine.delete`; push `imagine` | `packages/contracts/src/imagine.ts` |
| Generations on disk, jobs, progress estimates | `packages/core/src/imagine/service.ts` (`<dataDir>/imagine/generations.json`) |
| Grok (`api.x.ai`) calls | `packages/core/src/imagine/grok.ts` |
| GPT Image calls | `packages/core/src/imagine/codex.ts` |
| Local fake pictures for tests (`CADREGA_IMAGINE_FAKE=1`) | `packages/core/src/imagine/fake.ts` |
| MP4 storage and `Range` serving | `AttachmentStore` in `packages/core/src/attachments.ts` |
| Page: home, results, viewer | `apps/renderer/src/imagine/ImaginePage.tsx`, `imagine.css` |
| Library | `apps/renderer/src/imagine/ImagineLibrary.tsx` |
| Toolbar and menus inside the composer | `apps/renderer/src/imagine/ImagineControls.tsx` |
| The composer | `Composer.tsx`, prop `imagine` (`ComposerImagine`) |

The composer is not duplicated: with `imagine` set it drafts media instead of a message. The generation toolbar replaces permissions, context ring and model controls; the draft, attachments, dictation and the send button stay the same. `variant: "edit"` is the viewer's composer (modes as icons, format only); `compact` keeps it on one line until it has content.

## Models

The model button sits after «+» and shows only the provider's logo when closed; it opens the model picker's rows (one group per account) without the effort slider.

- **Grok Imagine** (images and video): the Grok account.
- **GPT Image** (`gpt-image-2`, via `chatgpt.com/backend-api/codex/images/{generations,edits}`): every Codex account signed in with ChatGPT. A Free plan answers 403, so its row is shown disabled. Speed/Quality map to `low`/`medium`. GPT Image returns one image per request regardless of `n`, so Cadrega sends one request per image in parallel. Video always uses Grok.

## Controls and API mapping (Grok)

| Control | Values | Request |
| --- | --- | --- |
| Immagine / Video | segmented | `/v1/images/generations` or `/v1/videos/generations` |
| Velocità / Qualità (speed / quality) | Speed sets the count to Automatic | `grok-imagine-image` / `grok-imagine-image-2.0` |
| ×N | Automatic, ×2, ×4, ×8, ×12 | `n`, in parallel batches of 4; Automatic is 8 for speed, 4 for quality |
| Aspect ratio (image) | Automatic, 2:3, 3:2, 4:3, 1:1, 9:16, 16:9, 21:9, 5:2 | `aspect_ratio` as is |
| Aspect ratio (video) | Automatic, 2:3, 3:2, 1:1, 9:16, 16:9 | `aspect_ratio`, omitted for Automatic |
| Resolution / Duration | 480p, 720p, 1080p / 6 s, 10 s, 15 s | `resolution`, `duration` (`grok-imagine-video-1.5`) |
| Video audio | toggle | stored only; the API has no documented field |
| Attached images (page or viewer) | edit modes and format; Automatic keeps the image's proportions | `/v1/images/edits`, `grok-imagine-image-quality`, `resolution: "2k"`, `n: 1`; a chosen format also applies to a single reference |

References above 400 KB are re-encoded with `sips`. The Grok token is read from `~/.grok/auth.json` on every request; Cadrega never renews it, and an expired token asks the person to run a Grok turn. Each generation records its cost (`costUsd`) when the API reports it.

## Progress

The API sends no progress. The percentage is estimated from the model's measured duration (`etaMs`, averaged per model in `service.ts`). Each pending output is a card showing a twinkling dot grid with «Generazione NN%»; the image then arrives blurred and sharpens. There are only as many cards as outputs expected (`expected`): a batch that returns fewer, or fails while others land, removes its placeholders at once.

## Library

`ImagineLibrary.tsx`. While Images is open, the sidebar shows the latest four pictures and a button to the library above the footer.

- **Filters:** Tutti (all), Apprezzati (liked, from the viewer's heart), one view per tag, and «⋯» to manage tags.
- **View options:** flat or grouped by session (a first prompt and every change made from it); all, images or videos; masonry or compact squares; selection; search over prompts. Selecting turns the bar into «N Selezionati» with add to tag, download and delete.
- Likes and tags are stored by output id in `generations.json` (`imagine.library`, `imagine.like`, `imagine.tag.create/rename/delete/assign`, `imagine.outputs.delete`, push `imagine.library`).

## Resources

- **Thumbnails.** Grids, the sidebar strip and the viewer's strip load `/attachments/<id>/thumb`, a JPEG of at most 768 px made by `sips` next to the file (`thumb.jpg`), at most three at a time, once. New outputs get theirs as they are saved; older ones when first shown. Only the viewer's stage loads the full file.
- **Archive.** One JSON file with up to 5,000 generations; writes are coalesced to 500 ms. The oldest generations beyond 5,000 are removed.
- **Store.** Generations are read in pages of 500 and replaced in place when changed. The library renders 240 tiles at a time and adds more near the end; off-screen tiles skip layout (`content-visibility`); grid videos exist only near the viewport.
- **Disk.** Deleting an image or generation removes its folder (file and thumbnail) once no other generation refers to it, as an output or as an edit's source.
- **Video.** MP4 outputs are served with `Range` support (206 responses).

## Verification

`pnpm vitest run packages/core/src/imagine` covers MP4 size and length, `Range` responses, the service with fake outputs, edit lineage and restart. Setting `CADREGA_IMAGINE_FAKE=1` makes the app generate local pictures instead of calling a provider, for UI harnesses.
