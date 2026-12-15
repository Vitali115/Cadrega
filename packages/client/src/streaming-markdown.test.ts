import { expect, it } from "vitest";
import { streamingBlocks } from "./streaming-markdown";

it("splits settled prose from the block being written", () => {
  const text = "# Title\n\nFirst paragraph.\n\nSecond para";
  expect(streamingBlocks(text).map((b) => b.text)).toEqual([
    "# Title\n",
    "First paragraph.\n",
    "Second para",
  ]);
});
it("leaves settled blocks alone as text is appended", () => {
  const text =
    "Intro\n\n- one\n\n- two\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter **bold** and more";
  let previous = streamingBlocks("");
  for (let i = 1; i <= text.length; i++) {
    const next = streamingBlocks(text.slice(0, i));
    // A list marker may still join the paragraph before it; nothing earlier moves.
    const settled = Math.max(0, previous.length - 2);
    expect(next.slice(0, settled)).toEqual(previous.slice(0, settled));
    expect(
      next
        .map((b) => b.text)
        .join("\n")
        .replace(/\n+/g, "\n")
        .trim(),
    ).toBe(text.slice(0, i).replace(/\n+/g, "\n").trim());
    previous = next;
  }
});
it("keeps loose lists and quotes whole and blank lines inside fences", () => {
  expect(streamingBlocks("- one\n\n- two\n\n  nested\n\nAfter")).toHaveLength(
    2,
  );
  expect(streamingBlocks("> a\n\n> b")).toHaveLength(1);
  expect(streamingBlocks("```\na\n\nb\n```\n\nAfter")).toHaveLength(2);
});
it("exposes an open fence as plain code", () => {
  const blocks = streamingBlocks("Text\n\n```ts\nconst a = 1;\n\nconst");
  expect(blocks.at(-1)).toEqual({
    text: "```ts\nconst a = 1;\n\nconst",
    openFence: "const a = 1;\n\nconst",
  });
  expect(streamingBlocks("```ts\nx\n```").at(-1)?.openFence).toBeUndefined();
  expect(
    streamingBlocks("- item\n\n  ```ts\n  x").at(-1)?.openFence,
  ).toBeUndefined();
});
