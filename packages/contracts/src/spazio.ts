import { z } from "zod";

/**
 * Spazio's pages (docs/spazio.md): Space's pages, made of blocks, written by the
 * person and by any agent alike. The blocks are Space's own (its «/» menu and its
 * «Trasforma in»); their text is plain, one paragraph per block.
 */
export const SPAZIO_BLOCK_TYPES = [
  "text",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "bullet",
  "numbered",
  "todo",
  "quote",
  "highlight",
  "code",
  "divider",
  /** Istruzioni per l'agente: what agents should know when they work on the page. */
  "instructions",
  /** A request a reader runs in a chat with one click. */
  "prompt",
  /** A page inside this one. */
  "subpage",
  /** A link to another page. */
  "link",
  "table",
  /** Photos: uploaded, pasted, dropped or made in Immagini. */
  "image",
  /** A file kept with the page, to open or download. */
  "file",
] as const;
export type SpazioBlockType = (typeof SPAZIO_BLOCK_TYPES)[number];

export const spazioAuthorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }),
  z.object({
    kind: z.literal("agent"),
    /** The chat whose agent wrote it: its title and provider come from there. */
    conversationId: z.string().max(128).optional(),
  }),
]);
export type SpazioAuthor = z.infer<typeof spazioAuthorSchema>;

const blockId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const pageId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const mediaId = z.string().min(1).max(128);

/** A photo of an Immagine block: an attachment, or an output of Immagini. */
export const spazioImageSchema = z.object({
  id: mediaId,
  kind: z.enum(["attachment", "output"]),
  name: z.string().max(500).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});
export type SpazioImage = z.infer<typeof spazioImageSchema>;
/** A File block's attachment. */
export const spazioFileSchema = z.object({
  id: mediaId,
  name: z.string().max(500),
  size: z.number().int().nonnegative(),
  type: z.string().max(200).default(""),
});
export type SpazioFile = z.infer<typeof spazioFileSchema>;

export const spazioBlockSchema = z.object({
  id: blockId,
  type: z.enum(SPAZIO_BLOCK_TYPES),
  text: z.string().max(100_000).default(""),
  /** An Elenco di controllo's tick. */
  checked: z.boolean().optional(),
  /** A Codice block's language. */
  language: z.string().max(40).optional(),
  /** A Sottopagina or a Link a una pagina: the page it points to. */
  pageId: pageId.optional(),
  /** A Tabella: rows of cells, the first row its header. */
  rows: z.array(z.array(z.string().max(4000)).max(20)).max(50).optional(),
  /** An Immagine: its photos, side by side; its text is the caption. */
  images: z.array(spazioImageSchema).max(8).optional(),
  /** An Immagine made narrower by its side handles: a share of the column, centred. */
  width: z.number().min(0.1).max(1).optional(),
  /** An Immagine being made in Immagini, and the prompt it was made from. */
  generationId: z.string().max(128).optional(),
  prompt: z.string().max(20_000).optional(),
  /** A File: the attachment it shows. */
  file: spazioFileSchema.optional(),
  by: spazioAuthorSchema.optional(),
  updatedAt: z.number().optional(),
});
export type SpazioBlock = z.infer<typeof spazioBlockSchema>;

/** A page's colour, by name, from the Bots' palette: it leans its card's tone, it is never drawn as it is. */
export const SPAZIO_COLORS = ["brown", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta"] as const;
export const spazioColorSchema = z.enum(SPAZIO_COLORS);
export type SpazioColor = z.infer<typeof spazioColorSchema>;

export const spazioPageSchema = z.object({
  id: pageId,
  title: z.string().max(500).default(""),
  /** One of Space's icons, by name; none shows the page glyph. */
  icon: z.string().max(64).optional(),
  blocks: z.array(spazioBlockSchema).max(5000),
  createdAt: z.number(),
  updatedAt: z.number(),
  createdBy: spazioAuthorSchema,
  updatedBy: spazioAuthorSchema,
  pinned: z.boolean().optional(),
  trashedAt: z.number().optional(),
  /** The page this one sits in (a Sottopagina). */
  parentId: pageId.optional(),
  /** The project it belongs to, by folder; none for a generic page. */
  project: z.string().max(4096).optional(),
  /** Words to find it by, beside its project. */
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  /** The tone of its card; none: neutral. */
  color: spazioColorSchema.optional(),
  /** The chat it was made in or for. */
  conversationId: z.string().max(128).optional(),
  revision: z.number().int().min(0),
});
export type SpazioPage = z.infer<typeof spazioPageSchema>;

/** A page as lists show it: without its blocks. */
export interface SpazioPageSummary {
  id: string;
  title: string;
  icon?: string;
  createdAt: number;
  updatedAt: number;
  updatedBy: SpazioAuthor;
  pinned?: boolean;
  trashedAt?: number;
  parentId?: string;
  project?: string;
  tags?: string[];
  color?: SpazioColor;
  conversationId?: string;
  revision: number;
  blocks: number;
  /** The page's opening blocks, for the cards of the lists: a few, cut short. */
  preview: { type: SpazioBlockType; text: string; checked?: boolean }[];
}

/** A block as an edit gives it: everything but its id is optional. */
export const spazioBlockInputSchema = spazioBlockSchema
  .omit({ by: true, updatedAt: true })
  .extend({ id: blockId.optional(), type: z.enum(SPAZIO_BLOCK_TYPES).default("text") });
export type SpazioBlockInput = z.input<typeof spazioBlockInputSchema>;

/** One change to a page. Edits apply in order, block by block: two writers who
 * touch different blocks never overwrite each other. */
export const spazioOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("insert"),
    /** The block the new ones go after; none puts them first, "end" last. */
    after: z.union([blockId, z.literal("end")]).optional(),
    blocks: z.array(spazioBlockInputSchema).min(1).max(1000),
  }),
  z.object({
    op: z.literal("update"),
    id: blockId,
    type: z.enum(SPAZIO_BLOCK_TYPES).optional(),
    text: z.string().max(100_000).optional(),
    checked: z.boolean().optional(),
    language: z.string().max(40).optional(),
    pageId: pageId.optional(),
    rows: z.array(z.array(z.string().max(4000)).max(20)).max(50).optional(),
    images: z.array(spazioImageSchema).max(8).optional(),
    width: z.number().min(0.1).max(1).optional(),
    /** "" clears it: the photos have arrived. */
    generationId: z.string().max(128).optional(),
    prompt: z.string().max(20_000).optional(),
    file: spazioFileSchema.optional(),
  }),
  z.object({ op: z.literal("delete"), id: blockId }),
  z.object({ op: z.literal("move"), id: blockId, after: z.union([blockId, z.literal("start")]) }),
  z.object({ op: z.literal("title"), title: z.string().max(500) }),
  /** The page's tags, all of them (an empty list clears them). */
  z.object({ op: z.literal("tags"), tags: z.array(z.string().min(1).max(40)).max(20) }),
  /** The page's colour; null: neutral. */
  z.object({ op: z.literal("color"), color: spazioColorSchema.nullable() }),
  /** The project the page belongs to, by folder; null: none. */
  z.object({ op: z.literal("project"), project: z.string().min(1).max(4096).nullable() }),
  z.object({ op: z.literal("icon"), icon: z.string().max(64).nullable() }),
]);
export type SpazioOp = z.infer<typeof spazioOpSchema>;

export const spazioCommands = [
  z.object({ method: z.literal("spazio.list"), trash: z.boolean().default(false) }),
  z.object({ method: z.literal("spazio.get"), id: pageId }),
  z.object({
    method: z.literal("spazio.create"),
    title: z.string().max(500).default(""),
    blocks: z.array(spazioBlockInputSchema).max(5000).default([]),
    parentId: pageId.optional(),
    project: z.string().max(4096).optional(),
    conversationId: z.string().max(128).optional(),
  }),
  z.object({ method: z.literal("spazio.edit"), id: pageId, ops: z.array(spazioOpSchema).min(1).max(2000) }),
  z.object({ method: z.literal("spazio.pin"), id: pageId, pinned: z.boolean() }),
  /** Into the Cestino with its subpages; restore brings them back. */
  z.object({ method: z.literal("spazio.trash"), id: pageId }),
  z.object({ method: z.literal("spazio.restore"), id: pageId }),
  /** Gone for good: only from the Cestino. */
  z.object({ method: z.literal("spazio.delete"), id: pageId }),
  /** Cronologia: the versions kept of a page, newest first, without their blocks. */
  z.object({ method: z.literal("spazio.history"), id: pageId }),
  /** One version, whole, to look at. */
  z.object({ method: z.literal("spazio.version"), id: pageId, revision: z.number().int().min(0) }),
  /** The page as it was in a version; what it is now is kept as a version first. */
  z.object({ method: z.literal("spazio.revert"), id: pageId, revision: z.number().int().min(0) }),
] as const;

/**
 * A version of a page kept in its Cronologia. One is kept only where it means
 * something: when another hand starts writing (the person after an agent, or
 * the other way round), after a pause in the writing, before a page is
 * rewritten or loses several blocks at once, and before going back to an
 * older one. Typing never makes versions by itself.
 */
export interface SpazioVersion {
  revision: number;
  at: number;
  by: SpazioAuthor;
  title: string;
  blocks: SpazioBlock[];
  /** Why it was kept, and when (`at` is when the page was so). */
  reason: "author" | "pause" | "rewrite" | "revert";
  keptAt?: number;
}
export type SpazioVersionSummary = Omit<SpazioVersion, "blocks"> & { blocks: number };

export type SpazioPush =
  | {
      type: "spazio";
      kind: "created" | "updated" | "trashed" | "restored" | "deleted";
      pageId: string;
      revision: number;
      by: SpazioAuthor;
    }
  /** page_open: the page comes forward as a tab of the asking agent's chat. */
  | { type: "spazio"; kind: "open"; pageId: string; conversationId?: string };

// ── Markdown, both ways ──────────────────────────────────────────────────
// How agents read and write pages, and what «Copia come Markdown» gives.
// Blocks Markdown has no word for are fenced: :::istruzioni, :::prompt,
// :::evidenza. Page links are [Title](spazio:page/<id>).

const HEADINGS: Record<string, SpazioBlockType> = { "#": "h1", "##": "h2", "###": "h3", "####": "h4", "#####": "h5", "######": "h6" };
const FENCES: Record<string, SpazioBlockType> = { istruzioni: "instructions", instructions: "instructions", prompt: "prompt", evidenza: "highlight", highlight: "highlight" };

export function blocksToMarkdown(
  blocks: Pick<SpazioBlock, "type" | "text" | "checked" | "language" | "pageId" | "rows" | "images" | "file">[],
  titles?: (id: string) => string | undefined,
): string {
  const out: string[] = [];
  let number = 0;
  blocks.forEach((b, i) => {
    number = b.type === "numbered" ? number + 1 : 0;
    const prev = blocks[i - 1];
    const list = (t: SpazioBlockType) => t === "bullet" || t === "numbered" || t === "todo";
    if (i > 0 && !(list(b.type) && prev && list(prev.type))) out.push("");
    switch (b.type) {
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
        out.push(`${"#".repeat(Number(b.type[1]))} ${b.text}`);
        break;
      case "bullet": out.push(`- ${b.text}`); break;
      case "numbered": out.push(`${number}. ${b.text}`); break;
      case "todo": out.push(`- [${b.checked ? "x" : " "}] ${b.text}`); break;
      case "quote": out.push(b.text.split("\n").map((l) => `> ${l}`).join("\n")); break;
      case "code": out.push("```" + (b.language ?? ""), b.text, "```"); break;
      case "divider": out.push("---"); break;
      case "highlight": out.push(":::evidenza", b.text, ":::"); break;
      case "instructions": out.push(":::istruzioni", b.text, ":::"); break;
      case "prompt": out.push(":::prompt", b.text, ":::"); break;
      case "subpage":
      case "link": {
        const title = (b.pageId && titles?.(b.pageId)) || b.text || "Pagina senza titolo";
        out.push(`[${title}](spazio:page/${b.pageId ?? ""})`);
        break;
      }
      case "table": {
        const rows = b.rows?.length ? b.rows : [[""]];
        const width = Math.max(...rows.map((r) => r.length));
        const line = (r: string[]) => `| ${Array.from({ length: width }, (_, k) => (r[k] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
        out.push(line(rows[0]!), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...rows.slice(1).map(line));
        break;
      }
      // Photos and files keep their id, so a page rewritten from Markdown keeps them.
      case "image":
        out.push((b.images ?? []).map((m) => `![${b.text.replace(/[[\]\n]/g, " ")}](cadrega:${m.kind}/${m.id})`).join(" ") || "![](cadrega:attachment/)");
        break;
      case "file":
        out.push(b.file ? `[${b.file.name.replace(/[[\]]/g, "")}](cadrega:file/${b.file.id}?size=${b.file.size}&type=${encodeURIComponent(b.file.type)})` : b.text);
        break;
      default: out.push(b.text);
    }
  });
  return out.join("\n");
}

/** Markdown into blocks: headings, lists, ticks, quotes, code, rules, tables and
 * the fenced blocks above; every other paragraph is a Testo block. */
export function markdownToBlocks(markdown: string): SpazioBlockInput[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: SpazioBlockInput[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: "text", text: paragraph.join("\n") });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) { flush(); continue; }
    const fence = /^```\s*([\w+#.-]*)\s*$/.exec(trimmed);
    if (fence) {
      flush();
      const body: string[] = [];
      while (++i < lines.length && !/^```\s*$/.test(lines[i]!.trim())) body.push(lines[i]!);
      blocks.push({ type: "code", text: body.join("\n"), ...(fence[1] ? { language: fence[1] } : {}) });
      continue;
    }
    const custom = /^:::\s*([a-zà-ù]+)\s*$/i.exec(trimmed);
    if (custom && FENCES[custom[1]!.toLowerCase()]) {
      flush();
      const body: string[] = [];
      while (++i < lines.length && lines[i]!.trim() !== ":::") body.push(lines[i]!);
      blocks.push({ type: FENCES[custom[1]!.toLowerCase()]!, text: body.join("\n").trim() });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) { flush(); blocks.push({ type: HEADINGS[heading[1]!]!, text: heading[2]!.trim() }); continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { flush(); blocks.push({ type: "divider", text: "" }); continue; }
    const todo = /^[-*+]\s+\[([ xX])\]\s*(.*)$/.exec(trimmed);
    if (todo) { flush(); blocks.push({ type: "todo", text: todo[2]!, checked: todo[1] !== " " }); continue; }
    const bullet = /^[-*+](?:\s+(.*))?$/.exec(trimmed);
    if (bullet) { flush(); blocks.push({ type: "bullet", text: bullet[1] ?? "" }); continue; }
    const numbered = /^\d+[.)](?:\s+(.*))?$/.exec(trimmed);
    if (numbered) { flush(); blocks.push({ type: "numbered", text: numbered[1] ?? "" }); continue; }
    if (trimmed.startsWith(">")) {
      flush();
      const body = [trimmed.replace(/^>\s?/, "")];
      while (i + 1 < lines.length && lines[i + 1]!.trim().startsWith(">")) body.push(lines[++i]!.trim().replace(/^>\s?/, ""));
      blocks.push({ type: "quote", text: body.join("\n") });
      continue;
    }
    // Photos (one line of them) and files, as blocksToMarkdown writes them.
    const photo = /!\[([^\]]*)\]\(cadrega:(attachment|output)\/([^)\s]*)\)/g;
    if (trimmed.startsWith("![") && trimmed.replace(photo, "").trim() === "") {
      const found = [...trimmed.matchAll(photo)];
      flush();
      blocks.push({
        type: "image",
        text: found[0]?.[1] ?? "",
        images: found.filter((m) => m[3]).map((m) => ({ id: m[3]!, kind: m[2] as "attachment" | "output" })),
      });
      continue;
    }
    const file = /^\[([^\]]*)\]\(cadrega:file\/([^)?\s]+)(?:\?size=(\d+)&type=([^)]*))?\)$/.exec(trimmed);
    if (file) {
      flush();
      blocks.push({ type: "file", text: "", file: { id: file[2]!, name: file[1]!, size: Number(file[3] ?? 0), type: decodeURIComponent(file[4] ?? "") } });
      continue;
    }
    const link = /^\[([^\]]*)\]\(spazio:page\/([A-Za-z0-9_-]+)\)$/.exec(trimmed);
    if (link) { flush(); blocks.push({ type: "link", text: link[1]!, pageId: link[2]! }); continue; }
    if (trimmed.startsWith("|") && i + 1 < lines.length && /^\|?\s*:?-{3,}/.test(lines[i + 1]!.trim())) {
      flush();
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
      const rows = [cells(trimmed)];
      i++;
      while (i + 1 < lines.length && lines[i + 1]!.trim().startsWith("|")) rows.push(cells(lines[++i]!));
      blocks.push({ type: "table", text: "", rows: rows.slice(0, 50).map((r) => r.slice(0, 20)) });
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}

/**
 * The page_* tools on the cadrega_canvas MCP server. They only touch Spazio's
 * pages, which keep a Cestino: providers let agents use them without asking,
 * as they do for linking a pull request.
 */
export const SPAZIO_TOOL_NAMES = ["page_list", "page_read", "page_create", "page_edit", "page_write", "page_open", "page_trash"] as const;
