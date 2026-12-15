// Every icon of the renderer as a complete SVG file, for the native shell
// (apps/shell/assets/icons, checked in):
//
//   node scripts/shell/export-icons.mjs
//
// The files are the components' own markup: Icon (ui.tsx: icons.ts, stroked, and
// codexIcons.ts, filled), SideIcon (sidebarIcons.tsx) and SpIcon (spazio/SpazioUI.tsx) are
// rendered by React's server renderer for each name, so whatever the components add
// (viewBox, fill, stroke, caps, joins) is there as they write it. What the stylesheets
// change on top is applied here, from STYLESHEET below; the rest of their rules place and
// size icons, which the shell's caller decides. Paths:
//
//   icons/<name>.svg          <Icon name>
//   icons/sidebar/<name>.svg  <SideIcon name>
//   icons/spazio/<name>.svg   <SpIcon name>
//   icons/event/<name>.svg    <EventIcon item>: the timeline's leading glyphs (EventIcons.tsx),
//                             one per kind of activity it tells apart
import { build } from "esbuild";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const OUT = "apps/shell/assets/icons";

/**
 * The paint the stylesheets put on the components' classes, in cascade order: a CSS
 * declaration beats a presentation attribute, so design.css's `svg.icon` makes Icon's
 * strokes 1.5 where its attribute says 1.6, and `svg.icon.is-codex` fills the Codex ones.
 */
const STYLESHEET = [
  [["icon"], { fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }],
  [["icon", "is-codex"], { stroke: "none", "stroke-width": "0", fill: "currentColor" }],
];

// The components, bundled for Node with React's JSX and the app's aliases. sidebarIcons.tsx
// keeps its glyph table to itself: the names are read from it by exporting it here.
const entry = `
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { Icon } from "./ui";
  import { icons, mcp } from "./icons";
  import { actArrow, agentArrow, cardGlyphs, prDot, prGlyphs } from "./inlineIcons";
  import { permissionGlyphs } from "./PermissionIcon";
  import { CODEX_ICONS } from "./codexIcons";
  import { SideIcon, __glyphs } from "./sidebarIcons";
  import { SpIcon } from "./spazio/SpazioUI";
  import { SPAZIO_ICONS } from "./spazio/icons";
  import { EventIcon } from "./EventIcons";
  // An activity of each kind EventIcon draws apart, by the glyph it draws; "tool" and
  // "unknown" draw a text mark (UNKNOWN_TOOL_MARK), not an SVG.
  const EVENT = {
    terminal: { kind: "command" },
    reading: { kind: "file.read" },
    edit: { kind: "file.change", files: [{ path: "a" }] },
    delete: { kind: "file.change", files: [{ path: "a", operation: "delete" }] },
    image: { kind: "image" },
    mcp: { kind: "mcp" },
    app: { kind: "mcp", server: "app_cadrega" },
    search: { kind: "search" },
    square: { kind: "agent" },
  };
  const draw = (component, name) => renderToStaticMarkup(createElement(component, { name }));
  export const inline = { actArrow, agentArrow, cardGlyphs, mcp, permissionGlyphs, prDot, prGlyphs };
  export const sets = [
    { dir: "", names: [...Object.keys(icons), ...Object.keys(CODEX_ICONS)], draw: (n) => draw(Icon, n) },
    // The native tab uses the sidebar file verbatim under its historical name.
    { dir: "", names: ["codexArtifacts"], draw: () => draw(SideIcon, "artifacts") },
    { dir: "sidebar", names: Object.keys(__glyphs), draw: (n) => draw(SideIcon, n) },
    { dir: "spazio", names: Object.keys(SPAZIO_ICONS), draw: (n) => draw(SpIcon, n) },
    { dir: "event", names: Object.keys(EVENT), draw: (n) => renderToStaticMarkup(createElement(EventIcon, { item: { activity: EVENT[n] } })) },
  ];
`;
const src = resolve("apps/renderer/src");
const bundle = await build({
  stdin: { contents: entry, resolveDir: src, loader: "tsx" },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  logLevel: "error",
  alias: {
    "@cadrega/contracts": resolve("packages/contracts/src/index.ts"),
    "@cadrega/i18n": resolve("packages/i18n/src/index.ts"),
    "@cadrega/client": resolve("packages/client/src/index.ts"),
  },
  loader: { ".css": "empty" },
  plugins: [
    {
      name: "side-glyphs",
      setup(b) {
        b.onLoad({ filter: /sidebarIcons\.tsx$/ }, async ({ path }) => {
          return { contents: `${await readFile(path, "utf8")}\nexport { glyphs as __glyphs };\n`, loader: "tsx" };
        });
      },
    },
  ],
});
const scratch = await mkdtemp(join(tmpdir(), "cadrega-icons-"));
await writeFile(join(scratch, "icons.cjs"), bundle.outputFiles[0].text);
const { sets, inline } = createRequire(import.meta.url)(join(scratch, "icons.cjs"));
await rm(scratch, { recursive: true });

/** The component's markup as a file: its class's stylesheet paint applied, the page-only attributes gone. */
function file(markup) {
  const open = markup.slice(0, markup.indexOf(">") + 1);
  const attrs = Object.fromEntries([...open.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
  const classes = (attrs.class ?? "").split(/\s+/);
  for (const [selector, paint] of STYLESHEET) if (selector.every((c) => classes.includes(c))) Object.assign(attrs, paint);
  // Without a stroke, the stroke's width, caps and joins draw nothing.
  const drop = ["class", "data-icon", "aria-hidden", "width", "height", ...(attrs.stroke === "none" ? ["stroke", "stroke-width", "stroke-linecap", "stroke-linejoin"] : [])];
  for (const k of drop) delete attrs[k];
  const head = Object.entries({ xmlns: "http://www.w3.org/2000/svg", ...attrs })
    .map(([k, v]) => `${k}="${v}"`)
    .join(" ");
  const body = markup.slice(open.length).replace(/ class="ico-(?:pane|div|pencil)"/g, "");
  return `<svg ${head}>${body}\n`;
}

await rm(OUT, { recursive: true, force: true });
let count = 0;
for (const set of sets) {
  const dir = set.dir ? `${OUT}/${set.dir}` : OUT;
  await mkdir(dir, { recursive: true });
  for (const name of [...new Set(set.names)].sort()) {
    await writeFile(`${dir}/${name}.svg`, file(set.draw(name)));
    count++;
  }
}
console.log(`${count} icons in ${OUT}`);

// Only update the mapped files. Other inline directories contain independent artwork.
const dest = "apps/shell/assets/inline";
const copy = (target, source) => copyFile(`${OUT}/${source}.svg`, `${dest}/${target}.svg`);
const drawInline = (name, body) => writeFile(`${dest}/${name}.svg`, file(`<svg viewBox="0 0 24 24">${body}</svg>`));
const aliases = {
  "act/chevron": "down", "act/diff": "cxReview",
  "act/media": "image", "act/more": "more", "act/terminal": "terminal",
  "ctx/branch": "branch", "ctx/local": "laptop", usage: "gauge",
};
for (const [name, icon] of Object.entries(aliases)) await copy(name, icon);
await drawInline("act/arrow", inline.actArrow);
for (const [dir, glyphs] of Object.entries({ cc: inline.cardGlyphs, permission: inline.permissionGlyphs, pr: inline.prGlyphs })) {
  for (const [name, body] of Object.entries(glyphs)) await drawInline(`${dir}/${name}`, body);
}
const { cx, cy, r } = inline.prDot;
await drawInline("pr/check", `<circle cx="${cx}" cy="${cy}" r="${r}" fill="currentColor"/>`);
await drawInline("mcp", inline.mcp);
await drawInline("agent-arrow", `<path d="${inline.agentArrow}" fill="currentColor"/>`);
await drawInline("agent-arrow-halo", `<path d="${inline.agentArrow}" fill="currentColor" stroke="currentColor" stroke-width="4.2" stroke-linejoin="round"/>`);
