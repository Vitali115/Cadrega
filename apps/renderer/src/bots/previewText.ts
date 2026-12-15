/**
 * A message as the sidebar's second line shows it: the words without their
 * Markdown. A preview is one line cut with an ellipsis, so headings, lists,
 * quotes and tables lose their markers, emphasis and code lose their
 * delimiters, links and images keep their text. Previews stored before this
 * may already have their line breaks collapsed: the inline rules still apply.
 */
export function previewText(markdown: string): string {
  const lines: string[] = [];
  let fenced = false;
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      if (line) lines.push(line);
      continue;
    }
    // A table's separator row and a thematic break say nothing.
    if (/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line) || /^([-*_])(\s*\1){2,}$/.test(line)) continue;
    const text = line
      .replace(/^(>\s?)+/, "")
      .replace(/^#{1,6}\s+/, "")
      .replace(/^([-*+]|\d{1,9}[.)])\s+/, "")
      .replace(/^\[[ xX]\]\s+/, "")
      .replace(/^\|(.*)\|$/, "$1")
      .replace(/\s*\|\s*/g, " · ");
    if (text) lines.push(text);
  }
  return inline(lines.join(" "))
    .replace(/\s+/g, " ")
    .trim();
}

function inline(text: string): string {
  return (
    text
      // Images and links keep what they say; reference links lose their label.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      .replace(/<((?:https?|mailto):[^>\s]+)>/g, "$1")
      // Code first, so the emphasis rules leave its stars alone.
      .replace(/`+([^`]+?)`+/g, "$1")
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
      .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\w)/g, "$1$2")
      .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1$2")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/?[a-z][^>]*>/gi, "")
      .replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, "$1")
  );
}
