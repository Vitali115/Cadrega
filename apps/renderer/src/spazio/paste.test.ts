import { describe, expect, test } from "vitest";
import type { SpazioBlock } from "@cadrega/contracts";
import { pastedBlocks, splicePaste } from "./paste";

let n = 0;
const id = () => `b${++n}`;
const line = (text: string): SpazioBlock => ({ id: "here", type: "text", text });

describe("multi-line paste", () => {
  test("Markdown becomes its blocks, plain lines their own paragraphs", () => {
    const blocks = pastedBlocks(["## Piano", "prima riga", "seconda riga", "", "- uno", "- [x] fatto", "1. primo", "```ts", "const a = 1;", "", "const b = 2;", "```", "| A | B |", "| --- | --- |", "| 1 | 2 |"].join("\n"));
    expect(blocks.map((b) => b.type ?? "text")).toEqual(["h2", "text", "text", "bullet", "todo", "numbered", "code", "table"]);
    expect(blocks[1]).toMatchObject({ text: "prima riga" });
    // Code keeps its blank lines.
    expect(blocks[6]).toMatchObject({ text: "const a = 1;\n\nconst b = 2;", language: "ts" });
  });

  test("the first line joins the text before the caret, the rest follows, what was after closes it", () => {
    const { current, inserted, focus } = splicePaste(line("Inizio fine"), "Inizio ", "fine", pastedBlocks("uno\ndue\ntre"), id);
    expect(current.text).toBe("Inizio uno");
    expect(inserted.map((b) => b.text)).toEqual(["due", "trefine"]);
    expect(focus).toEqual({ id: inserted[1]!.id, at: 3 });
  });

  test("an empty line becomes the first pasted block; a list item after the caret text gets its own line", () => {
    const empty = splicePaste(line(""), "", "", pastedBlocks("# Titolo\ntesto"), id);
    expect(empty.current).toMatchObject({ id: "here", type: "h1", text: "Titolo" });
    expect(empty.inserted.map((b) => [b.type, b.text])).toEqual([["text", "testo"]]);
    const after = splicePaste(line("ab"), "a", "b", pastedBlocks("- x\n- y\n---"), id);
    expect(after.current.text).toBe("a");
    expect(after.inserted.map((b) => [b.type, b.text])).toEqual([["bullet", "x"], ["bullet", "y"], ["divider", ""], ["text", "b"]]);
  });
});
