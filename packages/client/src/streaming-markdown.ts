export interface StreamingBlock {
  text: string;
  /** The code written so far when the block is a fence that has not closed. */
  openFence?: string;
}
const fence = /^ {0,3}(`{3,}|~{3,})/;
/** Lines that continue the structure before a blank line: lists, quotes, indentation. */
const continues = /^(\s|[-*+]\s|\d{1,9}[.)]\s|>)/;

/**
 * Splits Markdown being streamed into blocks that can be parsed on their own:
 * at blank lines outside fences, never inside a list or a quote. Appending
 * text only ever changes the last block.
 */
export function streamingBlocks(text: string): StreamingBlock[] {
  const blocks: StreamingBlock[] = [];
  const lines = text.split("\n");
  let current: string[] = [];
  let open: { marker: string; own: boolean } | null = null;
  let blank = false;
  const flush = () => {
    if (current.some((line) => line.trim()))
      blocks.push({ text: current.join("\n") });
    current = [];
  };
  for (const line of lines) {
    const mark = fence.exec(line)?.[1];
    if (open) {
      current.push(line);
      if (
        mark &&
        mark[0] === open.marker[0] &&
        mark.length >= open.marker.length &&
        !line.trim().slice(mark.length).trim()
      )
        open = null;
      continue;
    }
    if (!line.trim()) {
      blank = true;
      current.push(line);
      continue;
    }
    if (blank && !continues.test(line)) flush();
    blank = false;
    if (mark) {
      // A fence at the margin is a block of its own: its growth never reparses
      // the prose above. An indented one belongs to its list.
      const own = !/^\s/.test(line);
      if (own) flush();
      open = { marker: mark, own };
    }
    current.push(line);
  }
  if (open?.own && current.length) {
    blocks.push({
      text: current.join("\n"),
      openFence: current.slice(1).join("\n"),
    });
    return blocks;
  }
  flush();
  return blocks;
}
