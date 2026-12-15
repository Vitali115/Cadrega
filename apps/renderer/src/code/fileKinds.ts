/**
 * What kind of document a path is, for the File tab and its tab icon. Plain
 * string rules, no Pierre: the tab strip uses this without loading the editor.
 */
const extension = (path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
};

const MARKDOWN = new Set(["md", "markdown", "mdown", "mkd", "mdx"]);
const TEXT = new Set(["txt", "text", "log", "rst", "adoc", "csv", "tsv"]);
const JSON_LIKE = new Set(["json", "jsonc", "json5", "jsonl", "ndjson", "webmanifest"]);
/** Files that are not code even though they have an extension. */
const DATA = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "bmp", "pdf", "zip", "gz", "tgz", "woff", "woff2", "ttf", "otf", "mp4", "mov", "mp3", "wav", "lock", "env", "local"]);

/** Shown as a rendered page first, with «Visualizza fonte» to edit it. */
export const isMarkdown = (path: string) => MARKDOWN.has(extension(path));

/**
 * The monochrome glyph of a File tab (video-files.md §2.6): the page for
 * «Apri file» and files without a type, the page with lines for Markdown and
 * text, `{ }` for JSON, `</>` for source code.
 */
export function fileTabIcon(path: string | undefined): string {
  if (!path) return "cxPage";
  const ext = extension(path);
  if (MARKDOWN.has(ext) || TEXT.has(ext)) return "cxPageLines";
  if (JSON_LIKE.has(ext)) return "cxBraces";
  if (!ext || DATA.has(ext)) return "cxPage";
  return "cxCodeFile";
}
