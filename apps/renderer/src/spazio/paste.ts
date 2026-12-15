import { markdownToBlocks, type SpazioBlock, type SpazioBlockInput, type SpazioBlockType } from "@cadrega/contracts";

/** Blocks whose words are edited in place. */
const WORDS = new Set<SpazioBlockType>(["text", "h1", "h2", "h3", "h4", "h5", "h6", "bullet", "numbered", "todo", "quote", "highlight", "code", "instructions", "prompt"]);

/**
 * Pasted text as blocks: Markdown read as Markdown (headings, lists, ticks,
 * quotes, code, tables, rules), and every other line its own paragraph, as a
 * paste of lines is meant.
 */
export function pastedBlocks(text: string): SpazioBlockInput[] {
  return markdownToBlocks(text).flatMap((b) =>
    (b.type ?? "text") === "text" && (b.text ?? "").includes("\n")
      ? (b.text ?? "")
          .split("\n")
          .filter((line) => line.trim())
          .map((line) => ({ type: "text" as const, text: line }))
      : [b],
  );
}

export interface Splice {
  /** The block pasted into, as it is after the paste. */
  current: SpazioBlock;
  /** The blocks that follow it. */
  inserted: SpazioBlock[];
  /** Where the caret goes: the end of what was pasted. */
  focus: { id: string; at: number };
}

/**
 * Where a paste lands in a block: the block keeps what was before the caret,
 * joined to the first pasted line when that is plain text (or becomes the first
 * block, when it was an empty line); the rest follows; what was after the caret
 * closes the last pasted block, or a new line of its own.
 */
export function splicePaste(block: SpazioBlock, before: string, after: string, pasted: SpazioBlockInput[], newId: () => string): Splice {
  const fresh: SpazioBlock[] = pasted.map((b) => ({ ...b, id: newId(), type: b.type ?? "text", text: b.text ?? "" }) as SpazioBlock);
  let current: SpazioBlock = { ...block, text: before };
  let rest = fresh;
  const first = fresh[0];
  if (first?.type === "text") {
    current = { ...block, text: before + first.text };
    rest = fresh.slice(1);
  } else if (first && !before.trim() && block.type === "text") {
    // An empty line takes the first block's kind: a pasted heading stays one.
    const { id: _, ...kind } = first;
    current = { ...block, ...kind, id: block.id };
    rest = fresh.slice(1);
  }
  if (!rest.length) return { current: { ...current, text: current.text + after }, inserted: [], focus: { id: block.id, at: current.text.length } };
  const last = rest[rest.length - 1]!;
  const focus = { id: last.id, at: last.text.length };
  if (after) {
    if (WORDS.has(last.type) && last.type !== "code") last.text += after;
    else rest = [...rest, { id: newId(), type: "text", text: after }];
  }
  return { current, inserted: rest, focus };
}
