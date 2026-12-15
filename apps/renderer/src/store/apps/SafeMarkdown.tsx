import { Fragment, type ReactNode } from "react";

/**
 * A package's words (its description, its story, its changelog) drawn as React elements: no HTML is
 * ever parsed, so a manifest cannot put markup or script on the page. Headings, paragraphs, bold,
 * italic, inline code, lists, quotes and `https://` links; anything else stays plain text.
 */

export type MdInline =
  | { t: "text"; v: string }
  | { t: "strong"; c: MdInline[] }
  | { t: "em"; c: MdInline[] }
  | { t: "code"; v: string }
  | { t: "link"; href: string; c: MdInline[] };
export type MdBlock =
  | { t: "h"; level: 1 | 2 | 3; c: MdInline[] }
  | { t: "p"; c: MdInline[] }
  | { t: "ul"; items: MdInline[][] }
  | { t: "ol"; items: MdInline[][]; start: number }
  | { t: "quote"; c: MdBlock[] }
  | { t: "hr" };

/** Only `https://` links survive; every other address stays as its words. */
export const safeHref = (href: string) => (/^https:\/\/[^\s<>"']+$/i.test(href.trim()) ? href.trim() : undefined);

export function parseInline(text: string): MdInline[] {
  const out: MdInline[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) out.push({ t: "text", v: buffer });
    buffer = "";
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const ch = text[i]!;
    if (ch === "\\" && i + 1 < text.length && /[\\`*_[\]()#>-]/.test(text[i + 1]!)) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i) {
        flush();
        out.push({ t: "code", v: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    const strong = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest);
    if (strong) {
      flush();
      out.push({ t: "strong", c: parseInline(strong[2]!) });
      i += strong[0].length;
      continue;
    }
    const em = /^(\*|_)(?=\S)([\s\S]*?\S)\1(?![*_])/.exec(rest);
    if (em && (ch === "*" || !/\w/.test(text[i - 1] ?? ""))) {
      flush();
      out.push({ t: "em", c: parseInline(em[2]!) });
      i += em[0].length;
      continue;
    }
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
    if (link) {
      flush();
      const href = safeHref(link[2]!);
      if (href) out.push({ t: "link", href, c: parseInline(link[1]!) });
      else out.push(...parseInline(link[1]!));
      i += link[0].length;
      continue;
    }
    buffer += ch;
    i++;
  }
  flush();
  return out;
}

export function parseMarkdown(source: string): MdBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push({ t: "h", level: Math.min(3, heading[1]!.length) as 1 | 2 | 3, c: parseInline(heading[2]!) });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) quoted.push(lines[i++]!.replace(/^\s*>\s?/, ""));
      blocks.push({ t: "quote", c: parseMarkdown(quoted.join("\n")) });
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: MdInline[][] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        let item = lines[i++]!.replace(/^\s*[-*+]\s+/, "");
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !/^\s*[-*+]\s+/.test(lines[i]!)) item += ` ${lines[i++]!.trim()}`;
        items.push(parseInline(item));
      }
      blocks.push({ t: "ul", items });
      continue;
    }
    const ordered = /^\s*(\d{1,9})[.)]\s+/.exec(line);
    if (ordered) {
      const items: MdInline[][] = [];
      while (i < lines.length && /^\s*\d{1,9}[.)]\s+/.test(lines[i]!)) {
        let item = lines[i++]!.replace(/^\s*\d{1,9}[.)]\s+/, "");
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !/^\s*\d{1,9}[.)]\s+/.test(lines[i]!)) item += ` ${lines[i++]!.trim()}`;
        items.push(parseInline(item));
      }
      blocks.push({ t: "ol", items, start: Number(ordered[1]) });
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,6}\s|\s*>|\s*[-*+]\s+|\s*\d{1,9}[.)]\s+)/.test(lines[i]!) && !/^\s*([-*_])(\s*\1){2,}\s*$/.test(lines[i]!)) paragraph.push(lines[i++]!.trim());
    blocks.push({ t: "p", c: parseInline(paragraph.join(" ")) });
  }
  return blocks;
}

function Inline({ nodes }: { nodes: MdInline[] }) {
  return (
    <>
      {nodes.map((node, index): ReactNode => {
        switch (node.t) {
          case "text":
            return <Fragment key={index}>{node.v}</Fragment>;
          case "code":
            return <code key={index}>{node.v}</code>;
          case "strong":
            return <strong key={index}><Inline nodes={node.c} /></strong>;
          case "em":
            return <em key={index}><Inline nodes={node.c} /></em>;
          case "link":
            return (
              <a key={index} href={node.href} target="_blank" rel="noopener noreferrer nofollow">
                <Inline nodes={node.c} />
              </a>
            );
        }
      })}
    </>
  );
}
function Blocks({ blocks }: { blocks: MdBlock[] }) {
  return (
    <>
      {blocks.map((block, index): ReactNode => {
        switch (block.t) {
          case "h":
            return block.level === 1 ? <h3 key={index} className="ax-md-h1"><Inline nodes={block.c} /></h3> : block.level === 2 ? <h4 key={index} className="ax-md-h2"><Inline nodes={block.c} /></h4> : <h5 key={index} className="ax-md-h3"><Inline nodes={block.c} /></h5>;
          case "p":
            return <p key={index}><Inline nodes={block.c} /></p>;
          case "ul":
            return <ul key={index}>{block.items.map((item, at) => <li key={at}><Inline nodes={item} /></li>)}</ul>;
          case "ol":
            return <ol key={index} start={block.start}>{block.items.map((item, at) => <li key={at}><Inline nodes={item} /></li>)}</ol>;
          case "quote":
            return <blockquote key={index}><Blocks blocks={block.c} /></blockquote>;
          case "hr":
            return <hr key={index} />;
        }
      })}
    </>
  );
}

/** Markdown as safe React elements, in a `.ax-md` block. */
export function SafeMarkdown({ text, className = "" }: { text: string; className?: string }) {
  return (
    <div className={`ax-md ${className}`.trim()}>
      <Blocks blocks={parseMarkdown(text)} />
    </div>
  );
}
