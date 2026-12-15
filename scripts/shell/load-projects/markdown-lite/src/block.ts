// I blocchi: titoli, paragrafi, elenchi, citazioni e codice recintato.
import { escapeHtml, inline } from "./inline.ts";

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; lines: string[] }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; lines: string[] }
  | { kind: "code"; lang: string; lines: string[] };

export function parse(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      const code: string[] = [];
      while (++i < lines.length && !/^```\s*$/.test(lines[i]!)) code.push(lines[i]!);
      blocks.push({ kind: "code", lang: fence[1] ?? "", lines: code });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2]!.trim() });
      continue;
    }
    if (!line.trim()) continue;
    const item = /^\s*(?:([-*])|(\d+)\.)\s+(.*)$/.exec(line);
    const last = blocks.at(-1);
    if (item) {
      const ordered = !!item[2];
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[3]!);
      else blocks.push({ kind: "list", ordered, items: [item[3]!] });
      continue;
    }
    if (line.startsWith(">")) {
      const text = line.replace(/^>\s?/, "");
      if (last?.kind === "quote") last.lines.push(text);
      else blocks.push({ kind: "quote", lines: [text] });
      continue;
    }
    if (last?.kind === "paragraph" && lines[i - 1]?.trim()) last.lines.push(line.trim());
    else blocks.push({ kind: "paragraph", lines: [line.trim()] });
  }
  return blocks;
}

export function render(markdown: string): string {
  return parse(markdown)
    .map((b) => {
      switch (b.kind) {
        case "heading":
          return `<h${b.level}>${inline(b.text)}</h${b.level}>`;
        case "paragraph":
          return `<p>${inline(b.lines.join(" "))}</p>`;
        case "list": {
          const tag = b.ordered ? "ol" : "ul";
          return `<${tag}>${b.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${tag}>`;
        }
        case "quote":
          return `<blockquote>${render(b.lines.join("\n"))}</blockquote>`;
        case "code":
          return `<pre><code${b.lang ? ` class="language-${b.lang}"` : ""}>${escapeHtml(b.lines.join("\n"))}</code></pre>`;
      }
    })
    .join("\n");
}
