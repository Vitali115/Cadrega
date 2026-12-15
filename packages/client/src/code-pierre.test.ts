import { afterEach, describe, expect, it } from "vitest";
import {
  ByteLru,
  CADREGA_CODE_CSS,
  CODE_METRICS,
  TREE_CSS,
  TREE_METRICS,
  clearParsedPatches,
  codeFile,
  codeItemMetrics,
  codePoolSize,
  diffCacheKey,
  diffItemId,
  diffStats,
  fileCacheKey,
  hashNumber,
  hashText,
  iconColor,
  isBlobId,
  italianSeparator,
  parseReviewPatch,
  pathUpdates,
  rawPatchOf,
  settleFileEdit,
  skeletonWidths,
  splitGitPatch,
  splitPath,
  toDiffItem,
  toFileItem,
} from "../../../apps/renderer/src/code/pierre";
import PierreWorker from "@pierre/diffs/worker/worker.js?worker";
import { CodeView, File, type FileContents, type FileEditCompleteEvent } from "@pierre/diffs";
import { FileTree } from "@pierre/trees";

const A = "1".repeat(40),
  B = "2".repeat(40),
  C = "3".repeat(40),
  Z = "0".repeat(40);
const fileOne = `diff --git a/src/one.ts b/src/one.ts
index ${A}..${B} 100644
--- a/src/one.ts
+++ b/src/one.ts
@@ -1,3 +1,4 @@
 export const a = 1;
-export const b = 2;
+export const b = 3;
+export const c = 4;
 export const d = 5;
`;
const fileTwo = `diff --git a/README.md b/README.md
new file mode 100644
index ${Z}..${C}
--- /dev/null
+++ b/README.md
@@ -0,0 +1,2 @@
+# Titolo
+Testo
`;
const patch = fileOne + fileTwo;

afterEach(() => clearParsedPatches());

describe("cache keys", () => {
  it("accepts only full object ids", () => {
    expect(isBlobId(A)).toBe(true);
    expect(isBlobId("a".repeat(64))).toBe(true);
    expect(isBlobId("abc1234")).toBe(false);
    expect(isBlobId(undefined)).toBe(false);
  });
  it("keys a diff by its blobs, so the same change in two scopes shares a key", () => {
    const turn = parseReviewPatch(patch, "turn:1").files[0];
    const chat = parseReviewPatch(fileOne, "chat:1").files[0];
    expect(turn).not.toBe(chat);
    expect(turn.cacheKey).toBe(`d:${A}:${B}::src/one.ts:u3`);
    expect(chat.cacheKey).toBe(turn.cacheKey);
    // A different context is a different set of hunks.
    expect(parseReviewPatch(fileOne, "card:1", "u1").files[0].cacheKey).toBe(`d:${A}:${B}::src/one.ts:u1`);
  });
  it("falls back to the patch text when the ids are abbreviated", () => {
    const short = fileOne.replace(`${A}..${B}`, "1111111..2222222");
    const fileDiff = parseReviewPatch(short, "s").files[0];
    expect(fileDiff.cacheKey).toMatch(/^p:/);
    expect(diffCacheKey(fileDiff, "u3", short)).toBe(fileDiff.cacheKey);
    expect(diffCacheKey(fileDiff, "u3", short + " ")).not.toBe(fileDiff.cacheKey);
    expect(diffCacheKey(fileDiff)).toBeUndefined();
  });
  it("keys files by blob id or by content", () => {
    expect(fileCacheKey("a.ts", "x", A)).toBe(`b:${A}:a.ts`);
    expect(fileCacheKey("a.ts", "x")).toBe(fileCacheKey("a.ts", "x"));
    expect(fileCacheKey("a.ts", "x")).not.toBe(fileCacheKey("a.ts", "y"));
    expect(codeFile("a.ts", "x").cacheKey).toBe(fileCacheKey("a.ts", "x"));
  });
  it("hashes stably and spreads close inputs", () => {
    expect(hashText("abc")).toBe(hashText("abc"));
    expect(hashText("abc")).not.toBe(hashText("abd"));
    expect(hashNumber("abc")).toBeGreaterThanOrEqual(0);
    expect(hashNumber("abc")).toBeLessThan(2 ** 31);
  });
});

describe("parsing", () => {
  it("splits a Git patch into one text per file", () => {
    expect(splitGitPatch(patch)).toEqual([fileOne, fileTwo]);
    expect(splitGitPatch("not a patch")).toEqual([]);
  });
  it("returns the same objects for the same scope and text, new ones for new text", () => {
    const first = parseReviewPatch(patch, "turn:1");
    expect(parseReviewPatch(patch, "turn:1")).toBe(first);
    const live = parseReviewPatch(fileOne, "turn:1");
    expect(live).not.toBe(first);
    expect(live.files).toHaveLength(1);
  });
  it("keeps each file's own text for the error fallback", () => {
    const [one, two] = parseReviewPatch(patch, "x").files;
    expect(rawPatchOf(one)).toBe(fileOne);
    expect(rawPatchOf(two)).toBe(fileTwo);
    expect(two.type).toBe("new");
  });
  it("counts added and removed lines", () => {
    const [one, two] = parseReviewPatch(patch, "x").files;
    expect(diffStats(one)).toEqual({ additions: 2, deletions: 1 });
    expect(diffStats(two)).toEqual({ additions: 2, deletions: 0 });
  });
});

describe("ByteLru", () => {
  it("evicts the least recently used entries past the byte budget", () => {
    const lru = new ByteLru<string, number>(10);
    lru.set("a", 1, 4);
    lru.set("b", 2, 4);
    expect(lru.get("a")).toBe(1); // a is now the most recent
    lru.set("c", 3, 4);
    expect(lru.get("b")).toBeUndefined();
    expect(lru.get("a")).toBe(1);
    expect(lru.bytes).toBe(8);
  });
  it("refuses an entry larger than the whole budget instead of emptying the cache", () => {
    const lru = new ByteLru<string, number>(10);
    lru.set("a", 1, 4);
    lru.set("huge", 2, 11);
    expect(lru.get("huge")).toBeUndefined();
    expect(lru.get("a")).toBe(1);
  });
  it("replaces an entry's size on update", () => {
    const lru = new ByteLru<string, number>(10);
    lru.set("a", 1, 4);
    lru.set("a", 2, 6);
    expect(lru.bytes).toBe(6);
    expect(lru.size).toBe(1);
    expect(lru.delete("a")).toBe(true);
    expect(lru.bytes).toBe(0);
  });
});

describe("items", () => {
  it("versions follow content and state, not identity", () => {
    const [one] = parseReviewPatch(patch, "x").files;
    const open = toDiffItem(one);
    expect(open.id).toBe("src/one.ts");
    expect(toDiffItem(one).version).toBe(open.version);
    expect(toDiffItem(one, { collapsed: true }).version).not.toBe(open.version);
    const file = toFileItem(codeFile("a.ts", "x"));
    expect(toFileItem(codeFile("a.ts", "y")).version).not.toBe(file.version);
    expect(toFileItem(codeFile("a.ts", "x"), { edit: true }).version).not.toBe(file.version);
  });
  it("gives a type change's two entries for one path distinct ids", () => {
    // `rm t.txt && ln -s f.txt t.txt && git diff`: Git deletes the file and adds the link.
    const typeChange = `diff --git a/t.txt b/t.txt
deleted file mode 100644
index ${A}..${Z}
--- a/t.txt
+++ /dev/null
@@ -1 +0,0 @@
-testo
diff --git a/t.txt b/t.txt
new file mode 120000
index ${Z}..${B}
--- /dev/null
+++ b/t.txt
@@ -0,0 +1 @@
+f.txt
\\ No newline at end of file
`;
    const files = parseReviewPatch(fileOne + typeChange, "x").files;
    const ids = files.map((file) => toDiffItem(file).id);
    expect(ids).toEqual(["src/one.ts", "t.txt", "t.txt#new"]);
    expect(diffItemId(files[1])).toBe("t.txt");
    expect(new Set(files.map((file) => file.cacheKey)).size).toBe(3);
  });
  it("splits a path into folder and name", () => {
    expect(splitPath("apps/renderer/App.tsx")).toEqual({ dir: "apps/renderer/", base: "App.tsx" });
    expect(splitPath("README.md")).toEqual({ dir: "", base: "README.md" });
  });
});

describe("metrics and CSS agree", () => {
  it("the diff CSS paints the rows and header CodeView reserves", () => {
    const metrics = codeItemMetrics("line-info-basic");
    expect(metrics.lineHeight).toBe(CODE_METRICS.lineHeight);
    // The default row pitch; a surface's own (surface.metrics) comes through --code-line-height.
    expect(CADREGA_CODE_CSS).toContain(`--diffs-line-height: var(--code-line-height, ${CODE_METRICS.lineHeight}px)`);
    expect(CADREGA_CODE_CSS).toContain(`height: ${CODE_METRICS.headerHeight}px`);
    expect(metrics.diffHeaderHeight).toBe(CODE_METRICS.headerHeight);
    expect(codeItemMetrics("simple").hunkSeparatorHeight).toBe(CODE_METRICS.simpleSeparator);
    expect(CADREGA_CODE_CSS).toContain(`height: ${CODE_METRICS.simpleSeparator}px`);
    expect(codeItemMetrics("simple", false).diffHeaderHeight).toBe(0);
  });
  it("the gutter adds up to Codex's bar + number column", () => {
    expect(CADREGA_CODE_CSS).toContain(
      `calc(${CODE_METRICS.bar + CODE_METRICS.numberColumn - CODE_METRICS.numberPadding}px - ${CODE_METRICS.numberDigits}ch)`,
    );
  });
  it("fixes the number cell's width instead of letting rows in view widen it", () => {
    // Pierre's own rule is a min-width from a variable; ours must not be a bare minimum of 3.
    expect(CADREGA_CODE_CSS).not.toContain("--diffs-min-number-column-width:");
    expect(CADREGA_CODE_CSS).toContain(
      `min-width: max(calc(var(--code-number-digits, ${CODE_METRICS.numberDigits}) * 1ch), var(--diffs-min-number-column-width-default, 3ch))`,
    );
    // The File tab sizes it from the document instead, through the same variable.
    expect(CADREGA_CODE_CSS).toContain("var(--code-number-lead,");
    expect(CODE_METRICS.numberDigits).toBeGreaterThanOrEqual(5);
  });
  it("the tree CSS uses the tree metrics", () => {
    expect(TREE_CSS).toContain(`width: ${TREE_METRICS.indent}px`);
    expect(TREE_CSS).toContain(`--trees-git-lane-width-override: ${TREE_METRICS.badge}px`);
  });
});

describe("tree paths", () => {
  it("removes a folder once, without its children, and adds shallowest first", () => {
    const ops = pathUpdates(
      ["a/", "a/b.ts", "a/c/d.ts", "e.ts"],
      ["e.ts", "f/g/h.ts", "f/"],
    );
    expect(ops).toEqual([
      { type: "remove", path: "a/", recursive: true },
      { type: "add", path: "f/" },
      { type: "add", path: "f/g/h.ts" },
    ]);
  });
  it("removes folders left empty, which the tree would otherwise keep", () => {
    expect(pathUpdates(["a/b/x.ts", "c.ts"], ["c.ts"])).toEqual([
      { type: "remove", path: "a/", recursive: true },
    ]);
    expect(pathUpdates(["a/b/x.ts", "a/y.ts"], ["a/y.ts"])).toEqual([
      { type: "remove", path: "a/b/", recursive: true },
    ]);
    // A folder listed only before stays while something is still inside it.
    expect(pathUpdates(["a/", "a/x.ts"], ["a/x.ts"])).toEqual([]);
  });
  it("ends with the same rows as a fresh tree of the new list", () => {
    const rows = (tree: FileTree) => tree.getVisibleRows(0, tree.getVisibleCount()).map((row) => row.path);
    const cases: [string[], string[]][] = [
      [["a/b/x.ts", "c.ts"], ["c.ts"]],
      [["a/b/x.ts", "a/b/y.ts", "a/z.ts", "d/e.ts"], ["a/b/y.ts", "d/f/g.ts"]],
      [["a", "c.ts"], ["a/b.ts", "c.ts"]],
    ];
    for (const [previous, next] of cases) {
      const live = new FileTree({ paths: previous, initialExpansion: "open", flattenEmptyDirectories: false });
      live.batch(pathUpdates(previous, next));
      const fresh = new FileTree({ paths: next, initialExpansion: "open", flattenEmptyDirectories: false });
      expect(rows(live)).toEqual(rows(fresh));
    }
  });
  it("stays linear at the reconcile limit", () => {
    const previous: string[] = [],
      next: string[] = [];
    for (let i = 0; i < 10_000; i++) previous.push(`d${i}/`, `d${i}/f.ts`);
    for (let i = 0; i < 20_000; i++) next.push(`e${i}.ts`);
    const started = performance.now();
    const ops = pathUpdates(previous, next);
    expect(ops).toHaveLength(30_000);
    // Was ~520 ms with a scan of every removed folder per path.
    expect(performance.now() - started).toBeLessThan(150);
  });
  it("does nothing for the same list", () => {
    expect(pathUpdates(["a.ts", "b/"], ["a.ts", "b/"])).toEqual([]);
  });
  it("keeps icon colours for both themes", () => {
    expect(iconColor("typescript")).toBe("light-dark(#1a85d4, #69b1ff)");
    expect(iconColor("nothing")).toBe(iconColor("text"));
  });
});

describe("separators", () => {
  it("puts Pierre's English separator text into Italian", () => {
    expect(italianSeparator("30 unmodified lines")).toBe("30 righe invariate");
    expect(italianSeparator("1 unmodified line")).toBe("1 riga invariata");
    expect(italianSeparator("More unchanged context may be available")).toBe(
      "Potrebbero esserci altre righe invariate",
    );
    expect(italianSeparator("Expand all")).toBe("Espandi tutto");
    expect(italianSeparator("30 righe invariate")).toBeUndefined();
  });
});

describe("pool and skeleton", () => {
  it("sizes the pool from the cores, one worker for the overlay", () => {
    expect(codePoolSize(10, false)).toBe(4);
    expect(codePoolSize(4, false)).toBe(2);
    expect(codePoolSize(2, false)).toBe(2);
    expect(codePoolSize(0, false)).toBe(2);
    expect(codePoolSize(16, true)).toBe(1);
  });
  it("draws ragged but repeatable skeleton lines", () => {
    const widths = skeletonWidths("src/App.tsx", 40);
    expect(skeletonWidths("src/App.tsx", 40)).toEqual(widths);
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(50);
    expect(Math.max(...widths)).toBeLessThanOrEqual(92);
    expect(new Set(widths).size).toBeGreaterThan(10);
  });
  it("stubs the highlighting worker under Vitest", () => {
    const worker = new PierreWorker({ name: "test" });
    expect(() => worker.postMessage({})).not.toThrow();
    worker.terminate();
  });
});

describe("ending an edit session", () => {
  // Pierre's own settle path (File.settleEditSession → CodeView.completeFileItemEdit)
  // with FileSurface's handler, on a stand-in for the mounted component.
  function endSession(original: FileContents, text: string, install: boolean) {
    const item = toFileItem(original, { id: "file", edit: true });
    const view = {
      requireItemFromState: (CodeView.prototype as unknown as { requireItemFromState: unknown }).requireItemFromState,
      idToItem: new Map([["file", { item }]]),
      updateItem() {},
      options: {
        onItemEditComplete: (
          event: FileEditCompleteEvent<undefined, undefined>,
          _item: unknown,
          next: { file: FileContents },
        ) => settleFileEdit(next.file, event.originalFile, "accept"),
      },
    };
    const session: FileContents = { name: original.name, contents: text };
    const component = {
      editSession: { file: session },
      file: original,
      options: {
        onEditComplete: (event: unknown) =>
          (CodeView.prototype as unknown as { completeFileItemEdit: (...a: unknown[]) => unknown }).completeFileItemEdit.call(
            view,
            { id: "file" },
            event,
          ),
      },
      fileRenderer: { endEditSession() {} },
      rerender() {},
    };
    (File.prototype as unknown as { settleEditSession: (...a: unknown[]) => void }).settleEditSession.call(
      component,
      install,
      { __emitEditComplete() {} },
    );
    return component.file;
  }
  it("settles an unchanged text on unmount (discard) and on edit off (install)", () => {
    const original = codeFile("src/a.ts", "const a = 1;\n");
    expect(() => endSession(original, original.contents, false)).not.toThrow();
    expect(endSession(original, original.contents, true)).toBe(original);
  });
  it("installs a changed text under a new key", () => {
    const original = codeFile("src/a.ts", "const a = 1;\n");
    const installed = endSession(original, "const a = 2;\n", true);
    expect(installed.contents).toBe("const a = 2;\n");
    expect(installed.cacheKey).toBe(fileCacheKey("src/a.ts", "const a = 2;\n"));
  });
  it("never reuses the original key, even one made the same way by hand", () => {
    const completed: FileContents = { name: "a.ts", contents: "b" };
    const original: FileContents = { name: "a.ts", contents: "a", cacheKey: fileCacheKey("a.ts", "b") };
    expect(settleFileEdit(completed, original, "accept")).toBe("accept");
    expect(completed.cacheKey).not.toBe(original.cacheKey);
    expect(settleFileEdit({ name: "a.ts", contents: "b" }, original, "reject")).toBe("reject");
  });
});
