/**
 * Every option Cadrega gives @pierre/diffs and @pierre/trees lives here, so an
 * upgrade of either library (both pinned exactly; edit mode, the worker pool and
 * `unsafeCSS` are marked experimental) touches one file. The components in this
 * folder are the only other importers of the two packages.
 *
 * The look is Codex's, measured on the 27/09 recordings
 * (docs/review-files.mdand
 * video-card-hover.md §6) at Cadrega's scale, Codex CSS × 1.143.
 */
import { ByteLru, fileCacheKey, hashText, isBlobId } from "./fileCache";
export { ByteLru, codeFile, fileCacheKey, hashText, isBlobId } from "./fileCache";
import { useSyncExternalStore, type CSSProperties } from "react";
import { subscribeLocale, t, tPlural } from "../i18n";
import {
  DEFAULT_TOKENIZE_MAX_LENGTH,
  getFiletypeFromFileName,
  parsePatchFiles,
  processFile,
  type CodeViewDiffItem,
  type CodeViewFileItem,
  type CodeViewLayout,
  type FileContents,
  type FileDiffMetadata,
  type HighlighterTypes,
  type SupportedLanguages,
  type VirtualFileMetrics,
} from "@pierre/diffs";
import type {
  FileTreeBatchOperation,
  FileTreeIcons,
  GitStatus,
} from "@pierre/trees";

// ── Highlighting ────────────────────────────────────────────────────────────

/**
 * Both token colours are baked into every highlighted line as CSS variables, so
 * light/dark is only `themeType`: `pool.setRenderOptions({ theme })` would throw
 * away every cached highlight and repaint every mounted item.
 */
export const CODE_THEMES = { dark: "pierre-dark", light: "pierre-light" } as const;
/**
 * Oniguruma in wasm, as t3code and DiffsHub chose: the JS regex engine can
 * backtrack catastrophically and hang a worker. Needs 'wasm-unsafe-eval' in the
 * core's CSP. The main-thread highlighter (the file being edited) is a
 * first-caller-wins singleton, so every surface passes this same value.
 */
export const HIGHLIGHTER: HighlighterTypes = "shiki-wasm";
/** Grammars sent to the workers at start-up; others load on first use. */
export const PRELOADED_LANGS: SupportedLanguages[] = [
  "typescript",
  "tsx",
  "javascript",
  "json",
  "css",
  "markdown",
  "shellscript",
];

// ── Metrics and the CSS that produces them ──────────────────────────────────
// CodeView virtualizes with these numbers before it measures anything; if the
// CSS below paints a different size, the scrollbar and scroll targets drift.
// Change a number here and the CSS follows.

export const CODE_METRICS = {
  /** Row pitch: Codex 13 px × 1.8 at 120 %, 56 px in the 2× frames. */
  lineHeight: 26.7,
  /** SF Mono 13 Codex px; 8.94 px advance. */
  fontSize: 14.86,
  /** Change bar at the left edge of the number cell (4 Codex px). */
  bar: 4.8,
  /** The number cell after the bar; numbers right-aligned. */
  numberColumn: 57,
  /**
   * Digits the number cell always holds. CodeView virtualizes rows, so a width
   * that followed the numbers in the DOM would widen at line 1000 and narrow
   * back while scrolling; files past 99999 lines get one width of their own.
   */
  numberDigits: 5,
  /** Space between the number and the cell's right edge. */
  numberPadding: 9,
  /** Background-coloured gap between the number cell and the code. */
  gap: 2,
  /** From the code cell's left edge to the first glyph. */
  codePadding: 11,
  /** File header above each item (Codex ≈ 33 px native). */
  headerHeight: 38,
  /** The preview's hunk separator: a plain band. */
  simpleSeparator: 4.3,
  /** Pierre's own height for the line-info and metadata separators. */
  infoSeparator: 32,
  /** Pierre paints this under the last line and between hunks' blocks. */
  spacing: 8,
} as const;

export type CodeSeparators = "simple" | "line-info-basic" | "metadata" | "line-info";
/** The item metrics that match the CSS for one kind of hunk separator. */
export function codeItemMetrics(
  separators: CodeSeparators,
  header = true,
): Partial<VirtualFileMetrics> {
  return {
    hunkLineCount: 1,
    lineHeight: CODE_METRICS.lineHeight,
    diffHeaderHeight: header ? CODE_METRICS.headerHeight : 0,
    hunkSeparatorHeight:
      separators === "simple"
        ? CODE_METRICS.simpleSeparator
        : CODE_METRICS.infoSeparator,
    spacing: CODE_METRICS.spacing,
  };
}
/** Items follow each other with no gap: each header is the separation. */
export const CODE_LAYOUT: CodeViewLayout = { paddingTop: 0, paddingBottom: 0, gap: 0 };

const m = CODE_METRICS;
/**
 * Inside Pierre's shadow root (layer "unsafe", after its own). Only data
 * attributes are targeted, as Pierre asks. Colours come from Cadrega tokens
 * (code.css, light and dark) where one exists, from Codex's frames otherwise.
 */
export const CADREGA_CODE_CSS = /* css */ `
:host {
  --diffs-dark-bg: var(--code-bg);
  --diffs-light-bg: var(--code-bg);
  --diffs-font-family: var(--code-font);
  --diffs-header-font-family: var(--font);
  /* A surface may set its own size (ReviewCodeView surface.metrics): the
     variables come through the host from the light DOM. */
  --diffs-font-size: var(--code-font-size, ${m.fontSize}px);
  --diffs-line-height: var(--code-line-height, ${m.lineHeight}px);
  --diffs-addition-color-override: var(--code-addition);
  --diffs-deletion-color-override: var(--code-deletion);
  --diffs-fg-number-override: var(--code-number);
  --diffs-bg-separator-override: var(--code-separator);
  --diffs-gap-style: ${m.gap}px solid var(--diffs-bg);
}
/*
 * A fixed cell, not a minimum: the per-file default Pierre puts on the <pre>
 * is read here, below it, so a file longer than the fixed digits still gets
 * one width for all its rows. The padding keeps the numbers' right edge where
 * Codex has it.
 */
[data-line-number-content], [data-gutter-buffer]::before {
  min-width: max(calc(var(--code-number-digits, ${m.numberDigits}) * 1ch), var(--diffs-min-number-column-width-default, 3ch));
}
/* A lone file (the File tab) sizes the cell from its own line count instead:
   --code-number-digits and --code-number-lead on the surface. */
[data-column-number], [data-gutter-buffer] {
  padding-left: var(--code-number-lead, calc(${m.bar + m.numberColumn - m.numberPadding}px - ${m.numberDigits}ch));
  padding-right: ${m.numberPadding}px;
}
[data-line], [data-no-newline] { padding-inline: ${m.codePadding}px ${m.codePadding}px; }
[data-indicators=bars] [data-column-number]::before { width: ${m.bar}px; }
/* Codex tints changed rows less than Pierre does, the number cell least. */
[data-line], [data-no-newline] { --mix-dark: 85%; }
[data-gutter-buffer], [data-column-number] { --mix-dark: 93%; }
[data-separator=simple] { min-height: ${m.simpleSeparator}px; height: ${m.simpleSeparator}px; }
[data-diffs-header=custom] {
  height: ${m.headerHeight}px;
  min-height: ${m.headerHeight}px;
  background-color: var(--diffs-bg);
}
[data-diffs-header=custom][data-sticky] { box-shadow: 0 1px 0 var(--code-rule); }
/* The editor (File tab, video-files.md §2.9): the caret's line in a flat tint
   with its number lit, and a blue caret. Tokens in code.css. */
[data-line][data-editor-active-line], [data-column-number][data-editor-active-line] {
  --diffs-computed-editor-active-line-bg: var(--code-active-line);
}
/* The editor's own sheet is unlayered, so it is steered through its variables. */
[data-line][data-editor-active-line] { --diffs-editor-line-highlight-border: transparent; }
[data-column-number][data-editor-active-line] { color: var(--code-active-number); }
:host { --diffs-bg-caret-override: var(--code-caret); }
[data-content] { --diffs-bg-caret: var(--code-caret); }
/*
 * A file whose patch is still on its way (placeholderDiff): its blank rows keep
 * the room the patch will take and show as the skeleton's bars, 16 px tall and
 * as long as code tends to be, so a lazily loaded list never shows empty rows
 * or line numbers of nothing. ReviewCodeView sets the host attribute.
 */
:host([data-code-placeholder]) [data-column-number] { color: transparent; }
:host([data-code-placeholder]) [data-separator] { visibility: hidden; }
/*
 * A diff painted before its highlighting (ReviewCodeView marks the host when a
 * result the pool's cache let go is being highlighted again): its rows keep
 * their tints and numbers, and the text shows as the same bars until the
 * colours land, never as plain white text (design §5).
 */
:host([data-code-cold]) [data-line],
:host([data-code-cold]) [data-line] * { color: transparent !important; }
:host([data-code-placeholder]) [data-line]::after,
:host([data-code-cold]) [data-line]::after {
  content: '';
  position: absolute;
  left: ${m.codePadding + 9}px;
  top: calc(50% - 8px);
  height: 16px;
  width: min(62%, 560px);
  border-radius: 4px;
  background: var(--code-skeleton);
}
:host([data-code-placeholder]) [data-line$='1']::after, :host([data-code-placeholder]) [data-line$='6']::after,
:host([data-code-cold]) [data-line$='1']::after, :host([data-code-cold]) [data-line$='6']::after { width: min(38%, 340px); }
:host([data-code-placeholder]) [data-line$='2']::after, :host([data-code-placeholder]) [data-line$='9']::after,
:host([data-code-cold]) [data-line$='2']::after, :host([data-code-cold]) [data-line$='9']::after { width: min(74%, 660px); }
:host([data-code-placeholder]) [data-line$='4']::after, :host([data-code-cold]) [data-line$='4']::after { width: min(51%, 460px); }
:host([data-code-placeholder]) [data-line$='7']::after, :host([data-code-cold]) [data-line$='7']::after { width: min(84%, 740px); }
`;

/**
 * DiffsHub's scroller: `overflow-anchor: none` stops Chromium's scroll anchoring
 * from fighting CodeView's own (Pierre #1075), `contain: strict` keeps layout of
 * thousands of rows inside the box, `overscroll-behavior` keeps the wheel from
 * reaching the chat behind a preview.
 */
export const CODE_CONTAINER_STYLE: CSSProperties = {
  overflowY: "auto",
  overflowX: "clip",
  overscrollBehavior: "contain",
  contain: "strict",
  overflowAnchor: "none",
  willChange: "scroll-position",
};

// ── Theme ───────────────────────────────────────────────────────────────────

const isLight = () => document.body.classList.contains("synara-light");
function watchTheme(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}
/**
 * The theme on screen, read from the class appearance.ts puts on body. Pierre's
 * shadow roots declare `color-scheme: light dark`, which would follow the
 * system, not the app: surfaces pass this as `themeType` / host `color-scheme`.
 */
export function useCodeTheme(): "light" | "dark" {
  return useSyncExternalStore(
    watchTheme,
    () => (isLight() ? "light" : "dark"),
    () => "dark",
  );
}

// ── Content-addressed cache keys ────────────────────────────────────────────

/** A 31-bit number from a string, for CodeView item versions. */
export function hashNumber(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 1;
}

/**
 * The worker cache key of a diff. Built from the two blob ids, so the same file
 * change seen in the turn, the whole chat, the uncommitted view and the hover
 * preview is highlighted once. `variant` names whatever else shapes the hunks
 * (context lines, whitespace mode): `u3`, `u1`, `u3w`. Without full blob ids
 * (a patch from elsewhere) the patch text itself is the content.
 */
export function diffCacheKey(
  fileDiff: FileDiffMetadata,
  variant = "u3",
  raw?: string,
): string | undefined {
  const { prevObjectId, newObjectId } = fileDiff;
  if (isBlobId(prevObjectId) && isBlobId(newObjectId))
    return `d:${prevObjectId}:${newObjectId}:${fileDiff.prevName ?? ""}:${fileDiff.name}:${variant}`;
  return raw === undefined ? undefined : `p:${hashText(raw)}:${fileDiff.name}:${variant}`;
}
/**
 * What an ended edit session of a file item settles on. Pierre refuses an
 * accepted file that keeps the replaced file's cache key, and it ends sessions
 * on unmount too, so an unchanged text is rejected (the same text either way)
 * and a changed one gets a key of its own, so the worker cache cannot hand the
 * old rows back. Mutates `completed`: it is the object Pierre installs.
 */
export function settleFileEdit(
  completed: FileContents,
  original: FileContents,
  decision: "accept" | "reject",
): "accept" | "reject" {
  if (decision !== "accept" || completed.contents === original.contents) return "reject";
  const key = fileCacheKey(completed.name, completed.contents);
  // Only a hash collision, or an original keyed by hand the same way, lands here.
  completed.cacheKey = key === original.cacheKey ? `${key}:e${++editGeneration}` : key;
  return "accept";
}
let editGeneration = 0;

// ── Parsing ─────────────────────────────────────────────────────────────────

/** Splits `git diff` output into one text per file, each starting at "diff --git ". */
export function splitGitPatch(patch: string): string[] {
  const starts: number[] = [];
  if (patch.startsWith("diff --git ")) starts.push(0);
  for (let i = patch.indexOf("\ndiff --git "); i !== -1; i = patch.indexOf("\ndiff --git ", i + 1))
    starts.push(i + 1);
  return starts.map((start, index) => patch.slice(start, starts[index + 1] ?? patch.length));
}

export interface ReviewPatch {
  files: FileDiffMetadata[];
  /** UTF-16 bytes of the text, the unit of the cache budget. */
  bytes: number;
}
interface ParsedEntry {
  text: string;
  parsed: ReviewPatch;
}
/** Parsed patches stay alive while they fit: 64 MB of patch text. */
const parsed = new ByteLru<string, ParsedEntry>(64 * 1024 * 1024);
const rawText = new WeakMap<FileDiffMetadata, string>();
const itemIds = new WeakMap<FileDiffMetadata, string>();

/**
 * Git lists a type change (file ↔ symlink, file ↔ submodule) as a deletion and
 * an addition of the same path, and CodeView throws on duplicate ids. The first
 * entry keeps the bare path (what the tree's selection scrolls to), later ones
 * get their change type after it.
 */
function assignItemIds(files: readonly FileDiffMetadata[]) {
  const used = new Set<string>();
  for (const fileDiff of files) {
    let id = fileDiff.name;
    if (used.has(id)) id = `${fileDiff.name}#${fileDiff.type}`;
    for (let n = 2; used.has(id); n++) id = `${fileDiff.name}#${fileDiff.type}${n}`;
    used.add(id);
    itemIds.set(fileDiff, id);
  }
}
/** The CodeView id of a parsed diff: its path, unique within its patch. */
export const diffItemId = (fileDiff: FileDiffMetadata) => itemIds.get(fileDiff) ?? fileDiff.name;

/**
 * Parses a patch once per scope key and returns the same objects afterwards.
 * Identity matters: CodeView hydrates a partial diff in place when
 * `loadDiffFiles` resolves, and a fresh object would start from scratch.
 * A new text under the same key (a live turn) parses again.
 */
export function parseReviewPatch(
  patch: string,
  scopeKey: string,
  variant = "u3",
): ReviewPatch {
  const hit = parsed.get(scopeKey);
  if (hit && hit.text === patch) return hit.parsed;
  const files: FileDiffMetadata[] = [];
  const chunks = splitGitPatch(patch);
  if (chunks.length) {
    for (const chunk of chunks) {
      const fileDiff = processFile(chunk, { isGitDiff: true });
      if (!fileDiff) continue;
      fileDiff.cacheKey = diffCacheKey(fileDiff, variant, chunk);
      rawText.set(fileDiff, chunk);
      files.push(fileDiff);
    }
  } else {
    // Not Git's format: Pierre's own parser, with the whole text as fallback.
    for (const fileDiff of parsePatchFiles(patch, `${scopeKey}:${hashText(patch)}`).flatMap((p) => p.files)) {
      fileDiff.cacheKey = diffCacheKey(fileDiff, variant) ?? fileDiff.cacheKey;
      rawText.set(fileDiff, patch);
      files.push(fileDiff);
    }
  }
  assignItemIds(files);
  const result = { files, bytes: patch.length * 2 };
  parsed.set(scopeKey, { text: patch, parsed: result }, result.bytes);
  return result;
}
/** The patch text a diff was parsed from: the error fallback shows it. */
export const rawPatchOf = (fileDiff: FileDiffMetadata) => rawText.get(fileDiff);
/** Drops parsed patches, for tests and memory pressure. */
export const clearParsedPatches = () => parsed.clear();

export function diffStats(fileDiff: FileDiffMetadata) {
  let additions = 0,
    deletions = 0;
  for (const hunk of fileDiff.hunks) {
    additions += hunk.additionLines;
    deletions += hunk.deletionLines;
  }
  return { additions, deletions };
}

// ── CodeView items ──────────────────────────────────────────────────────────

const placeholders = new WeakSet<FileDiffMetadata>();
/**
 * A stand-in for a file whose patch is not loaded yet (the Revisione list
 * loads patches as the reader nears them): `rows` blank rows, so CodeView
 * reserves about the room the patch will take and the scrollbar does not
 * jump when it lands, painted as skeleton bars by CADREGA_CODE_CSS. All
 * placeholders of one size share a worker cache entry: they are the same
 * blank text in the same plain-text grammar.
 */
export function placeholderDiff(name: string, rows: number, prevName?: string): FileDiffMetadata {
  const n = Math.max(0, Math.min(Math.round(rows), 1_000_000));
  const text = `diff --git a/placeholder b/placeholder\n--- a/placeholder\n+++ b/placeholder\n${
    n ? `@@ -1,${n} +1,${n} @@\n${" \n".repeat(n)}` : ""
  }`;
  const fileDiff: FileDiffMetadata = processFile(text, { isGitDiff: true }) ?? {
    name,
    type: "change",
    hunks: [],
    splitLineCount: 0,
    unifiedLineCount: 0,
    isPartial: true,
    deletionLines: [],
    additionLines: [],
  };
  fileDiff.name = name;
  if (prevName && prevName !== name) fileDiff.prevName = prevName;
  else delete fileDiff.prevName;
  fileDiff.lang = "text";
  fileDiff.cacheKey = `ph:${n}`;
  placeholders.add(fileDiff);
  return fileDiff;
}
export const isPlaceholderDiff = (fileDiff: FileDiffMetadata | undefined) =>
  !!fileDiff && placeholders.has(fileDiff);

/**
 * Whether the workers will colour a diff at all: Pierre's own tests
 * (isDiffPlainText, isDiffMassive), which it does not export. A plain-text
 * diff (.txt, an unknown extension), an empty one or one past the tokenizer's
 * limit is painted uncoloured on purpose and never enters the pool's cache,
 * so nothing should wait for its colours. Placeholders are plain text too.
 */
export function diffGetsColours(fileDiff: FileDiffMetadata): boolean {
  const lines = Math.max(fileDiff.additionLines.length, fileDiff.deletionLines.length);
  if (!lines || lines > DEFAULT_TOKENIZE_MAX_LENGTH) return false;
  const lang = fileDiff.lang ?? getFiletypeFromFileName(fileDiff.name);
  const previous = fileDiff.lang ?? (fileDiff.prevName ? getFiletypeFromFileName(fileDiff.prevName) : "text");
  return lang !== "text" || previous !== "text";
}
const fileLineCounts = new WeakMap<FileContents, number>();
/**
 * The same for a whole file: FileRenderer's forcePlainText (empty contents,
 * isFilePlainText, isFileMassive). Lines are counted like Pierre's
 * linesFromFileContents: "\r\n", a lone "\r" and "\n" are one break each.
 */
export function fileGetsColours(file: FileContents): boolean {
  const { contents } = file;
  if (contents.length === 0) return false;
  if ((file.lang ?? getFiletypeFromFileName(file.name)) === "text") return false;
  let lines = fileLineCounts.get(file);
  if (lines === undefined) {
    lines = 1;
    for (let i = 0; i < contents.length; i++) {
      const code = contents.charCodeAt(i);
      if (code === 10) lines++;
      else if (code === 13) {
        if (contents.charCodeAt(i + 1) === 10) i++;
        lines++;
      }
    }
    fileLineCounts.set(file, lines);
  }
  return lines <= DEFAULT_TOKENIZE_MAX_LENGTH;
}

/**
 * A diff item whose version follows its content and state: CodeView re-renders
 * an id only when the version changes, so the same content keeps its DOM.
 */
export function toDiffItem<A = undefined>(
  fileDiff: FileDiffMetadata,
  state: { collapsed?: boolean; edit?: boolean; id?: string } = {},
): CodeViewDiffItem<A> {
  return {
    id: state.id ?? diffItemId(fileDiff),
    type: "diff",
    fileDiff,
    collapsed: state.collapsed,
    edit: state.edit,
    version: hashNumber(`${fileDiff.cacheKey ?? fileDiff.name}:${state.collapsed ? 1 : 0}:${state.edit ? 1 : 0}`),
  };
}
export function toFileItem<A = undefined>(
  file: FileContents,
  state: { collapsed?: boolean; edit?: boolean; id?: string } = {},
): CodeViewFileItem<A> {
  return {
    id: state.id ?? file.name,
    type: "file",
    file,
    collapsed: state.collapsed,
    edit: state.edit,
    version: hashNumber(`${file.cacheKey ?? file.name}:${state.collapsed ? 1 : 0}:${state.edit ? 1 : 0}`),
  };
}

/** Line lengths of ordinary code for the skeleton: 50–92 % of the column, the same for the same file. */
export function skeletonWidths(seed: string, count: number): number[] {
  let state = hashNumber(seed) || 1;
  const widths: number[] = [];
  for (let i = 0; i < count; i++) {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    widths.push(50 + (state % 43));
  }
  return widths;
}

/**
 * Highlighting workers for a renderer: half the cores, at least 2 and at most 4
 * (highlighting is bursty and the renderer's own thread needs a core); one for
 * the chat over native pages, which only ever shows one small preview.
 */
export const codePoolSize = (cores: number, overlay: boolean) =>
  overlay ? 1 : Math.max(2, Math.min(4, Math.floor((cores || 4) / 2)));

// ── Localized separators ────────────────────────────────────────────────────

/**
 * Pierre writes its hunk separators in English, with no option to change them:
 * "30 unmodified lines". Returns the localized text, or undefined for any other.
 */
export function italianSeparator(text: string): string | undefined {
  const trimmed = text.trim();
  const lines = /^(\d+) unmodified lines?$/.exec(trimmed);
  if (lines) return tPlural("code.diff.unmodifiedLines", Number(lines[1]));
  if (trimmed === "More unchanged context may be available")
    return t("code.diff.moreUnchangedContext");
  // The button of long gaps a loader can fill in chunks.
  if (trimmed === "Expand all") return t("code.diff.expandAll");
  return undefined;
}
const translated = new WeakMap<Node, () => void>();
const separatorSource = new WeakMap<Element, string>();
const separatorWritten = new WeakMap<Element, string>();
const localizedRoots = new Set<WeakRef<ShadowRoot | HTMLElement>>();
let localeSubscribed = false;
function ensureSeparatorLocaleSync() {
  if (localeSubscribed) return;
  localeSubscribed = true;
  subscribeLocale(() => {
    for (const ref of localizedRoots) {
      const root = ref.deref();
      if (!root) {
        localizedRoots.delete(ref);
        continue;
      }
      translated.get(root)?.();
    }
  });
}
/**
 * Keeps a Pierre shadow root's separators in the active locale. The observer
 * runs before the frame is painted, so the untranslated text is never on screen.
 */
export function localizeSeparators(root: ShadowRoot | HTMLElement) {
  const existing = translated.get(root);
  if (existing) {
    existing();
    return;
  }
  const fix = () => {
    for (const node of root.querySelectorAll("[data-unmodified-lines], [data-separator-content], [data-expand-all-button]")) {
      if (node.childElementCount !== 0) continue;
      const current = node.textContent ?? "";
      const raw = separatorWritten.get(node) === current ? (separatorSource.get(node) ?? current) : current;
      const next = italianSeparator(raw);
      if (next !== undefined) {
        separatorSource.set(node, raw);
        separatorWritten.set(node, next);
        if (current !== next) node.textContent = next;
      }
    }
  };
  translated.set(root, fix);
  localizedRoots.add(new WeakRef(root));
  ensureSeparatorLocaleSync();
  fix();
  new MutationObserver(() => fix()).observe(root, { childList: true, subtree: true });
}

/** "apps/renderer/src/App.tsx" → dir "apps/renderer/src/", base "App.tsx". */
export function splitPath(path: string) {
  const cut = path.lastIndexOf("/") + 1;
  return { dir: path.slice(0, cut), base: path.slice(cut) };
}

// ── File tree ───────────────────────────────────────────────────────────────

export const TREE_METRICS = {
  /** Codex ≈ 29 native px. */
  rowHeight: 33.3,
  indent: 9.9,
  /** The chevron / file-icon slot. */
  icon: 16,
  /** Icon slot to name. */
  iconGap: 7.8,
  /** Row box inset from the column; the badge sits 6 px inside the row. */
  inset: 5,
  rowPadding: 4,
  badge: 17,
  folderDot: 6.7,
  fontSize: 15,
} as const;
export const TREE_ICONS: FileTreeIcons = { set: "complete", colored: true };

const tm = TREE_METRICS;
/**
 * Codex's tree over Pierre's: names never tinted by status, folders bright and
 * files quiet, indent guides always on at each folder chevron's centre, and the
 * status as an outlined square (plus / dot / minus / arrow) instead of a letter.
 */
export const TREE_CSS = /* css */ `
:host {
  --trees-bg-override: transparent;
  --trees-fg-override: var(--code-tree-file);
  --trees-fg-muted-override: var(--code-tree-chevron);
  --trees-bg-muted-override: var(--code-tree-hover);
  --trees-selected-bg-override: var(--code-tree-selected);
  --trees-selected-fg-override: var(--code-tree-strong);
  --trees-selected-focused-border-color-override: transparent;
  --trees-focus-ring-color-override: var(--code-tree-focus);
  --trees-font-family-override: var(--font);
  --trees-font-size-override: ${tm.fontSize}px;
  --trees-border-radius-override: 5px;
  --trees-padding-inline-override: ${tm.inset}px;
  --trees-item-margin-x-override: 0px;
  --trees-item-padding-x-override: ${tm.rowPadding}px;
  --trees-item-row-gap-override: ${tm.iconGap}px;
  --trees-icon-width-override: ${tm.icon}px;
  --trees-git-lane-width-override: ${tm.badge}px;
  --trees-indent-guide-bg-override: var(--code-tree-guide);
  --trees-scrollbar-thumb-override: var(--code-tree-scrollbar);
  --trees-git-added-color-override: var(--code-addition);
  --trees-git-untracked-color-override: var(--code-addition);
  --trees-git-deleted-color-override: var(--code-deletion);
  --trees-git-modified-color-override: var(--code-modified);
  --trees-git-renamed-color-override: var(--code-modified);
  --trees-git-ignored-color-override: var(--code-tree-ignored);
}
[data-type='item'][data-item-type='folder'] > [data-item-section='content'],
[data-type='item']:hover > [data-item-section='content'],
[data-type='item'][data-item-selected='true'] > [data-item-section='content'] { color: var(--code-tree-strong); }
[data-item-git-status] > [data-item-section='content'] { color: inherit; }
[data-item-git-status='ignored'] > [data-item-section='content'] { color: var(--code-tree-ignored); }
[data-type='item'][data-item-focused='true']:not(:focus-visible)::before { outline-color: var(--code-tree-pointer-ring, transparent); }
/* A surface that rings the clicked row (the File tab sets the colour) shows it only while the tree has focus. */
:host(:not(:focus-within)) [data-type='item'][data-item-focused='true']::before { outline-color: transparent; }
[data-item-section='spacing'] { padding-left: 0; margin-right: calc(-1 * var(--trees-item-row-gap)); }
[data-item-section='spacing-item'],
[data-item-section='spacing-item'] + [data-item-section='spacing-item'] {
  flex: none;
  width: ${tm.indent}px;
  margin: 0;
  border: 0;
  opacity: 1;
  transform: none;
  background: linear-gradient(to right, transparent ${tm.icon / 2 - 0.5}px, var(--trees-indent-guide-bg) ${tm.icon / 2 - 0.5}px, var(--trees-indent-guide-bg) ${tm.icon / 2 + 0.5}px, transparent ${tm.icon / 2 + 0.5}px);
}
[data-item-section='git'] { margin-right: 2px; }
[data-item-git-status] > [data-item-section='git'] { font-weight: inherit; }
[data-item-git-status] > [data-item-section='git'] > span {
  position: relative;
  width: ${tm.badge}px;
  height: ${tm.badge}px;
  box-sizing: border-box;
  border: 1px solid currentColor;
  border-radius: 2.4px;
  font-size: 0;
  line-height: 0;
}
[data-item-git-status] > [data-item-section='git'] > span::before,
[data-item-git-status] > [data-item-section='git'] > span::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  background: currentColor;
  transform: translate(-50%, -50%);
}
[data-item-git-status='added'] > [data-item-section='git'] > span::before,
[data-item-git-status='untracked'] > [data-item-section='git'] > span::before,
[data-item-git-status='deleted'] > [data-item-section='git'] > span::before { width: 9px; height: 1.2px; }
[data-item-git-status='added'] > [data-item-section='git'] > span::after,
[data-item-git-status='untracked'] > [data-item-section='git'] > span::after { width: 1.2px; height: 9px; }
[data-item-git-status='modified'] > [data-item-section='git'] > span::before { width: 3.4px; height: 3.4px; border-radius: 50%; }
[data-item-git-status='deleted'] > [data-item-section='git'] > span::after,
[data-item-git-status='modified'] > [data-item-section='git'] > span::after { display: none; }
[data-item-git-status='renamed'] > [data-item-section='git'] > span::before {
  content: '→';
  background: none;
  font-size: 12px;
  line-height: 1;
  color: currentColor;
}
[data-item-git-status='renamed'] > [data-item-section='git'] > span::after { display: none; }
[data-item-contains-git-change='true'] > [data-item-section='git'] { color: var(--code-modified); opacity: 0.45; }
[data-item-section='git'] [data-icon-name='file-tree-icon-dot'] { width: ${tm.folderDot}px; height: ${tm.folderDot}px; transform: none; }
[data-item-section='decoration'] { font-variant-numeric: tabular-nums; font-size: 13px; }
/*
 * Long names are cut at the end with no dots, as Codex does (design §7).
 * Pierre's middle truncation (two segments, a hidden copy that wraps to
 * detect overflow, a «…» marker painted over the text) went wrong in these
 * rows: in a narrow tree the marker never showed, the halves overlapped
 * ("diff-pr.ecss") or only the extension was left ("ts"). Its wrappers are
 * flattened to the one visible copy of the name, clipped by the row.
 */
[data-item-section='content'] { white-space: nowrap; text-overflow: clip; }
[data-item-section='content'] :is([data-truncate-group-container], [data-truncate-segment-priority], [data-truncate-container], [data-truncate-grid], [data-truncate-grid] > div:not([data-truncate-marker-cell], [data-truncate-fill])) { display: contents; }
[data-item-section='content'] [data-truncate-content='visible'] { display: inline; direction: ltr; }
[data-item-section='content'] :is([data-truncate-content='overflow'], [data-truncate-marker-cell], [data-truncate-fill]) { display: none; }
`;

/**
 * Names cut hard at the row's right edge, no «…» (video-files.md §2.4:
 * “IMPLEMENTAZIONE_COMPLETA.m|”). Pierre splits a name in two
 * truncating halves; here they flow as one line of text that is clipped.
 */
export const TREE_CLIP_CSS = /* css */ `
[data-truncate-group-container] { display: block; overflow: hidden; white-space: nowrap; }
[data-truncate-group-container] [data-truncate-segment-priority],
[data-truncate-group-container] [data-truncate-container],
[data-truncate-group-container] [data-truncate-grid],
[data-truncate-group-container] [data-truncate-grid] > div { display: inline; height: auto; margin: 0; overflow: visible; }
[data-truncate-group-container] [data-truncate-grid] > [data-truncate-marker-cell],
[data-truncate-group-container] [data-truncate-grid] > [data-truncate-fill],
[data-truncate-group-container] [data-truncate-content='overflow'] { display: none; }
[data-truncate-group-container] [data-truncate-content='visible'] { display: inline; direction: ltr; }
`;

export type PathStatus = GitStatus;

/**
 * The adds and removes that turn one path list into another, so a tree keeps
 * the reader's open folders (t3code's fileTreePathReconciliation): removals
 * shallowest first, skipping what a removed folder takes with it; additions
 * shallowest first. Folder paths end in "/".
 *
 * A folder the tree made up for a file's path stays after its last file goes,
 * so every folder with nothing left under it in `next` is removed too, and a
 * folder listed only before is kept while `next` still has something inside.
 * Ancestry is checked by walking a path's own prefixes: O(depth), not
 * O(removed folders), which at 20k paths is the difference from half a second.
 */
export function pathUpdates(
  previous: readonly string[],
  next: readonly string[],
): FileTreeBatchOperation[] {
  const before = new Set(previous),
    after = new Set(next);
  // Every folder that still exists afterwards, listed or implied.
  const kept = new Set<string>();
  for (const path of next) {
    if (path.endsWith("/")) kept.add(path);
    forEachAncestor(path, (dir) => kept.add(dir));
  }
  const removed = new Set<string>();
  for (const path of previous) {
    if (after.has(path) || kept.has(path)) continue;
    removed.add(path);
    forEachAncestor(path, (dir) => {
      if (!kept.has(dir)) removed.add(dir);
    });
  }
  const depth = (p: string) => p.split("/").length - (p.endsWith("/") ? 1 : 0);
  const ops: FileTreeBatchOperation[] = [];
  const gone = new Set<string>();
  for (const path of [...removed].sort((a, b) => depth(a) - depth(b))) {
    let inside = false;
    forEachAncestor(path, (dir) => {
      inside ||= gone.has(dir);
    });
    if (inside) continue;
    if (path.endsWith("/")) {
      gone.add(path);
      ops.push({ type: "remove", path, recursive: true });
    } else ops.push({ type: "remove", path });
  }
  const added = next.filter((p) => !before.has(p)).sort((a, b) => depth(a) - depth(b));
  for (const path of added) ops.push({ type: "add", path });
  return ops;
}
/** "a/b/c.ts" → "a/", "a/b/"; a folder path's own entry is not its ancestor. */
function forEachAncestor(path: string, visit: (dir: string) => void) {
  const end = path.endsWith("/") ? path.length - 1 : path.length;
  for (let cut = path.indexOf("/"); cut !== -1 && cut < end; cut = path.indexOf("/", cut + 1))
    visit(path.slice(0, cut + 1));
}

/**
 * The tree's file-type colours (@pierre/trees 1.0.0-beta.6 style.css), for the
 * same icons drawn outside a tree: diff headers, skeletons.
 */
const ICON_PALETTE: Record<string, [light: string, dark: string]> = {
  gray: ["#84848a", "#adadb1"],
  red: ["#d52c36", "#ff6762"],
  orange: ["#d47628", "#ffa359"],
  yellow: ["#d5a910", "#ffd452"],
  green: ["#199f43", "#5ecc71"],
  teal: ["#17a5af", "#64d1db"],
  cyan: ["#1ca1c7", "#68cdf2"],
  blue: ["#1a85d4", "#69b1ff"],
  indigo: ["#693acf", "#9d6afb"],
  purple: ["#a631be", "#d568ea"],
  pink: ["#d32a61", "#ff678d"],
  mauve: ["#594c5b", "#79697b"],
};
const ICON_TOKEN_COLOR: Record<string, keyof typeof ICON_PALETTE> = {
  astro: "purple", babel: "yellow", bash: "green", biome: "blue", bootstrap: "indigo",
  browserslist: "yellow", bun: "mauve", c: "blue", cpp: "blue", claude: "orange",
  css: "indigo", database: "purple", docker: "blue", eslint: "indigo", go: "cyan",
  graphql: "pink", html: "orange", image: "pink", javascript: "yellow", json: "orange",
  markdown: "green", mcp: "teal", npm: "red", postcss: "red", prettier: "teal",
  python: "blue", react: "cyan", ruby: "red", rust: "orange", sass: "pink", svg: "orange",
  svelte: "red", svgo: "green", swift: "orange", table: "teal", text: "gray",
  tailwind: "cyan", terraform: "indigo", typescript: "blue", vite: "purple",
  vscode: "blue", vue: "green", wasm: "indigo", webpack: "blue", yml: "red",
  zig: "orange", zip: "orange",
};
export function iconColor(token: string | undefined): string {
  const [light, dark] = ICON_PALETTE[ICON_TOKEN_COLOR[token ?? ""] ?? "gray"];
  return `light-dark(${light}, ${dark})`;
}
