import { DEFAULT_TOKENIZE_MAX_LENGTH, parseDiffFromFile } from "@pierre/diffs";
import { describe, expect, it } from "vitest";
import { diffGetsColours, fileGetsColours } from "../../../apps/renderer/src/code/pierre";

// Mirrors of FileRenderer's forcePlainText (empty contents, isFilePlainText,
// isFileMassive over linesFromFileContents) and of isDiffPlainText/isDiffMassive.
const MAX = DEFAULT_TOKENIZE_MAX_LENGTH;
const breaks = (line: string, lines: number) => line.repeat(lines - 1) + "x";

describe("fileGetsColours", () => {
  it("is false for an empty file, as Pierre renders it as plain text", () => {
    expect(fileGetsColours({ name: "a.ts", contents: "" })).toBe(false);
    expect(fileGetsColours({ name: "a.ts", contents: "\n" })).toBe(true);
  });
  it("is false for plain-text names and a plain-text language", () => {
    expect(fileGetsColours({ name: "notes.txt", contents: "hello\n" })).toBe(false);
    expect(fileGetsColours({ name: "a.ts", contents: "x", lang: "text" })).toBe(false);
    expect(fileGetsColours({ name: "a.ts", contents: "x" })).toBe(true);
    expect(fileGetsColours({ name: "a.md", contents: "# x" })).toBe(true);
  });
  for (const [label, sep] of [["LF", "\n"], ["CRLF", "\r\n"], ["CR", "\r"]] as const) {
    it(`counts ${label} lines like linesFromFileContents at the tokenizer limit`, () => {
      expect(fileGetsColours({ name: "a.ts", contents: breaks(sep, MAX - 1) })).toBe(true);
      expect(fileGetsColours({ name: "a.ts", contents: breaks(sep, MAX) })).toBe(true);
      expect(fileGetsColours({ name: "a.ts", contents: breaks(sep, MAX + 1) })).toBe(false);
      // A trailing break opens a final empty line.
      expect(fileGetsColours({ name: "a.ts", contents: sep.repeat(MAX) })).toBe(false);
      expect(fileGetsColours({ name: "a.ts", contents: sep.repeat(MAX - 1) })).toBe(true);
    });
  }
  it("counts mixed endings with CRLF as one break", () => {
    expect(fileGetsColours({ name: "a.json", contents: "\r\n".repeat(MAX / 2) + "\r".repeat(MAX / 2 - 1) + "x" })).toBe(true);
    expect(fileGetsColours({ name: "a.json", contents: "\r\n".repeat(MAX / 2) + "\r".repeat(MAX / 2) + "x" })).toBe(false);
    // "\n\r\n" is two breaks: a lone LF, then one CRLF.
    expect(fileGetsColours({ name: "a.json", contents: "\n\r\n".repeat(MAX / 2) })).toBe(false);
    expect(fileGetsColours({ name: "a.json", contents: "\n\r\n".repeat(MAX / 2 - 1) + "\nx" })).toBe(true);
  });
});

describe("diffGetsColours", () => {
  it("is false for a plain-text diff unless a rename leaves text", () => {
    const text = parseDiffFromFile({ name: "a.txt", contents: "a\n" }, { name: "a.txt", contents: "b\n" });
    expect(diffGetsColours(text)).toBe(false);
    const code = parseDiffFromFile({ name: "a.ts", contents: "a\n" }, { name: "a.ts", contents: "b\n" });
    expect(diffGetsColours(code)).toBe(true);
    const renamed = parseDiffFromFile({ name: "a.ts", contents: "a\n" }, { name: "a.txt", contents: "b\n" });
    expect(diffGetsColours(renamed)).toBe(true);
  });
});
