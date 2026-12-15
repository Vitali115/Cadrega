# Styles

A style describes how Cadrega's surfaces look, as data rather than CSS. Styles are chosen and edited in Settings › Stili (Styles) and by agents through `style_*` tools. The app ships certified, read-only styles (Flat, the default, and Fumé); custom styles are copies that can be changed freely and keep a version history.

## Certified and custom styles

- **Certified** styles ship with the app (`CERTIFIED_STYLES` in `packages/contracts/src/styles.ts`) and cannot be modified. The rule lives in `StyleStore.editable` (`packages/core/src/styles.ts`), so it applies to the Settings page and to agents alike; a file on disk cannot pretend to be certified.
- **Custom** styles are created only as a copy of another style. Their ids always start with `custom-` and certified ids never do, so a copy can never shadow a certified style or `active.json`.

To add a certified style, add one entry to `CERTIFIED_STYLES`, written as values. Changing an existing certified style changes it for everyone; custom copies keep their own values.

## No free-form CSS

A style holds only colours (`#rrggbb` or `#rrggbbaa`, optionally as gradient stops), numbers and choices from fixed lists, validated by `styleDocSchema`; `resolveStyle` generates the CSS variables. A style therefore cannot load external resources, run code or remove a control. It can make something hard to read with a bad colour, so `styleWarnings` reports low-contrast text, and Settings keeps its own colours that no style touches, so a broken style can always be fixed from there.

## Structure

1. **Materials** (`sheet`, `well`, `raised`, `pearl`, `line`, `frame`, `page`): fill, edge, light, inner shade and drop shadow, with separate values for the light theme.
2. **Families** (`panel`, `chip`, `card`, `tab`, `field`, `selected`, `button`, `primary`, `divider`, `frame`): which material each family is made of, at what elevation and radius. Changing a family changes every member.
3. **Exceptions** (`STYLE_COMPONENTS`): a single component that differs from its family (for example `composer`, `sidebar`, `tabbar`, `message`, `turn`, `code`, `menu`, `dialog`, `search`). Exceptions can be partial: a field set to `null` returns to the family, and the whole exception set to `null` removes it. An exception may declare its own light-theme colours (`light`); otherwise they are derived by mirroring the dark ones.
4. **Shapes**: non-colour choices applied through style queries in `apps/renderer/src/styles/shapes.css`: `run` (`separate` | `joined`), `corners` (`round` | `squircle`), `selection` (`fill` | `veil` | `line`) and `views` (`pill` | `titles`).

## How a style reaches the stylesheets

Each rule reads its component token and falls back to the family token, then to the original value:

```css
.chat-composer { background: var(--s-composer-bg, var(--s-panel-bg, #1d1d1d)); }
```

`resolveStyle` writes only the properties that differ from Flat. Flat defines none, so the app with Flat is exactly the stylesheets' defaults. Existing tokens (`--tool-fill`, `--raised`, `--bg`, ...) follow the materials with a solid colour, so surfaces not yet wired to a component still follow the ground colour. `packages/core/src/styles.test.ts` keeps the tokens read by the stylesheets and those written by the resolver aligned.

The core injects the active style into `index.html`, so a window never opens on Flat and then switches. Changes arrive with the `style` push (main window, floating chat, pill; picture-in-picture picks it up when it opens). Previews use a wrapper carrying the variables (`stylePreviewVars`) and never touch the window.

## The Settings page

Settings › Stili reuses the Appearance building blocks (`Line`, `Choices`, `Advanced` in `apps/renderer/src/settings/controls.tsx`). At the top a live preview (`settings/StylePreview.tsx`) shows real app parts, scaled, under the style's variables; clicking a part shows what it is made of and, in a custom style, lets you change it. Below: the style picker (applies at once), the Bot light, and copying. A certified style shows only what distinguishes it from Flat; a custom style opens Shapes and Materials, with Families and Exceptions under Advanced, plus differences and versions.

## Bot light

`botLight` (`light`, `blur`, `colour`) paints the Bots' colours behind their sidebar section, in the manner of an ambient-light mode. `apps/renderer/src/bots/BotLight.tsx` draws the Bots' still faces (`stillSvg`) into a canvas a few pixels wide so only colour remains; CSS stretches, blurs and fades it. It does not react to the pointer and redraws only when a working Bot breathes or something changes.

The light is off until turned on (Settings › Stili, or `style_bot_light` for an agent). The switch is a preference stored next to the active style in `styles/active.json`, not a style value: it works with any style without duplicating a certified one. The style only says how the light looks when on. When off, with no Bots, or in rail mode, no element is rendered.

## Versions and storage

- `<dataDir>/styles/<id>.json` and `<dataDir>/styles/history/<id>.json`.
- The first version, named versions and the latest 200 are kept, each with its author. Edits by the same author within one minute merge into one version, unless the previous one is named or the edit describes itself.
- A style file corrupted by another program stays where it is, out of the list; a corrupted history is moved aside as `.broken`, never overwritten. If the folder cannot be read, the app still opens with the stylesheet defaults.
- Restoring creates a new version, so it can be undone the same way.
- The active style is stored in `styles/active.json`, not in Appearance, so an agent can change it without racing the renderer's settings save.

## Agent tools

`style_list`, `style_read`, `style_create`, `style_update`, `style_activate`, `style_bot_light`, `style_history` and `style_revert` on the `cadrega_canvas` MCP server (`packages/core/src/style-tools.ts`). There is no delete: only the person deletes styles. Claude and Codex use them without asking (`STYLE_TOOL_NAMES`), as for [Spazio](spazio.md) pages, because custom styles can be restored and certified ones refuse changes; other providers apply their own approval rules. `style_read` reports what a style differs in from its parent and any readability warnings.

## Style and theme

Style and the Appearance **Theme** combine. The style decides what surfaces and shapes are made of; the theme decides the colours and repaints every grey of the stylesheets, text included (`chromeTheme.ts`), including the style's own sheet. A style on its own tints only wired surfaces and works best within greys; a real hue (blue, for example) currently comes from combining it with a theme. A style cannot yet declare its own theme.

## Coverage

- **Wired:** page, sidebar, composer, panels, menus, dialogs, search, tabs, browser, tools, terminal, environment panel, messages (Bots included), events, final card, plans, requests, queues, code blocks, Spazio, Images, Review, Files, Subagents, Media, canvas bars and viewer controls. Components that matter have their own exception; the rest follow their family.
- **Tab bar and sidebar:** the tab bar is painted only through the `tabbar` exception. The sidebar takes the solid colour of the frames, and a gradient only through the `sidebar` exception. Sidebar cards are the sidebar ink mixed into that solid colour (see [Transcript and sidebar](transcript-and-sidebar.md)); a single selected chat uses the `selected` family and the `selection` shape.
- **Left to the stylesheets:** text colours, many hovers, status colours (green, red, permissions), light action buttons, Usage charts, inline code, canvas content and widgets.
- **Settings** keeps its own colours on purpose.
- **The pill** on macOS is native glass: the page paints no background or ring there, so a style affects it only where glass is absent.
- **Not in the format:** fonts, sizes, spacing, icons, animations, composer layout.

## Extending

- A component: one line in `STYLE_COMPONENTS` and the chain `var(--s-component-x, var(--s-family-x, value))` in the stylesheet. Existing custom copies make it follow its family.
- A shape: a value in its list and its rules in `styles/shapes.css`.
