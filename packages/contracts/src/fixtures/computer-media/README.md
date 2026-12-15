# Fixtures: the Media view of another Computer's chat (shell ↔ that Computer's helper)

What the shell's half is built against (docs/media-studio.md; the names and reasons in
`../../computer-media.ts`). Pin `KKK…K` (43 characters) stands for Studio, `LLL…L` for another
Computer; chats `c-studio-1`, `c-studio-2`.

| File | What it is | Checked by |
| --- | --- | --- |
| `names.json` | the names of a Media view, `valid` (with their parts) and `invalid` | `computer-media.test.ts` (the Rust mirror should read the same file) |
| `openings.json` | an opening asked of the helper of pin K: name, query, what that Computer's core answers of the chat (`check`: `listed`, `unlisted` for its «no such chat» answer only, `failed` for any other refusal, `unreachable`), and the outcome (`refused`: the `reason` of `surface.gone`, or null when the page opens) | `apps/desktop/computer-media.test.ts`, replayed through the real decision |
