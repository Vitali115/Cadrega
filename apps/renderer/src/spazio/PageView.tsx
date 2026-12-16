import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { Client } from "@cadrega/client";
import { blocksToMarkdown, type Attachment, type SpazioAuthor, type SpazioBlock, type SpazioBlockType, type SpazioOp, type SpazioVersion } from "@cadrega/contracts";
import { intlLocale, useT } from "../i18n";
import { useCell, useConversationTitles } from "../ui";
import { SpIcon } from "./SpazioUI";
import { SpMenu, type SpMenuItem } from "./SpMenu";
import { PageOutline, type OutlineHeading } from "./PageOutline";
import { PageTags } from "./PageTags";
import { FileBlock, ImageBlock } from "./MediaBlocks";
import { HistoryPanel, VersionView } from "./HistoryPanel";
import { clipboardSources, dropSources, storeSource, type AttachSource } from "../attach";
import { pastedBlocks, splicePaste } from "./paste";
import type { SpazioIconName } from "./icons";
import { spazioStore } from "./store";
import "./page.css";

/** Blocks whose text is edited in place. */
const TEXTUAL = new Set<SpazioBlockType>(["text", "h1", "h2", "h3", "h4", "h5", "h6", "bullet", "numbered", "todo", "quote", "highlight", "code", "instructions", "prompt"]);
/** Enter makes another of the same kind (Space's lists). */
const CONTINUES = new Set<SpazioBlockType>(["bullet", "numbered", "todo"]);
/** Enter is a new line inside them; ⌘↵ leaves. */
const MULTILINE = new Set<SpazioBlockType>(["code", "quote", "highlight", "instructions", "prompt"]);
const blockId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);

/** «Trasforma in», as Space lists it (0:42 in the recording). */
const TRANSFORM: (SpazioBlockType | "sep")[] = ["text", "h1", "h2", "h3", "h4", "h5", "h6", "sep", "bullet", "numbered", "todo", "sep", "quote", "highlight", "code"];
const TYPE_ICON: Record<string, SpazioIconName> = {
  text: "paragraph",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  bullet: "list",
  numbered: "numbered",
  todo: "todo",
  quote: "quote",
  highlight: "highlight",
  code: "code",
};
function headingHint(type: SpazioBlockType, t: ReturnType<typeof useT>): string | undefined {
  switch (type) {
    case "h1": return t("spazio.block.h1");
    case "h2": return t("spazio.block.h2");
    case "h3": return t("spazio.block.h3");
    case "h4": return t("spazio.block.h4");
    case "h5": return t("spazio.block.h5");
    case "h6": return t("spazio.block.h6");
    default: return undefined;
  }
}
function typeLabel(type: SpazioBlockType, t: ReturnType<typeof useT>): string {
  switch (type) {
    case "text": return t("spazio.block.text");
    case "h1": return t("spazio.block.h1");
    case "h2": return t("spazio.block.h2");
    case "h3": return t("spazio.block.h3");
    case "h4": return t("spazio.block.h4");
    case "h5": return t("spazio.block.h5");
    case "h6": return t("spazio.block.h6");
    case "bullet": return t("spazio.block.bullet");
    case "numbered": return t("spazio.block.numbered");
    case "todo": return t("spazio.block.todo");
    case "quote": return t("spazio.block.quote");
    case "highlight": return t("spazio.block.highlight");
    case "code": return t("spazio.block.code");
    default: return type;
  }
}

type SlashAction =
  | { type: SpazioBlockType }
  | { special: "divider" | "table" | "subpage" | "link" | "image" | "file" }
  | { soon: true };
interface SlashEntry { group: string; label: string; icon: SpazioIconName; desc?: string; hint?: string; keys: string; action: SlashAction }
/** Space's «/» menu, group by group (0:20–0:32 in the recording). */
function slashEntriesFor(t: ReturnType<typeof useT>): SlashEntry[] {
  const create = t("spazio.slash.group.create");
  const media = t("spazio.slash.group.media");
  const basic = t("spazio.slash.group.basic");
  return [
    { group: create, label: t("spazio.slash.page.label"), icon: "page", desc: t("spazio.slash.page.desc"), keys: t("spazio.slash.page.keys"), action: { special: "subpage" } },
    { group: media, label: t("spazio.slash.image.label"), icon: "images", desc: t("spazio.slash.image.desc"), keys: t("spazio.slash.image.keys"), action: { special: "image" } },
    { group: media, label: t("spazio.slash.file.label"), icon: "attach", desc: t("spazio.slash.file.desc"), keys: t("spazio.slash.file.keys"), action: { special: "file" } },
    { group: basic, label: t("spazio.block.instructions"), icon: "agent", keys: t("spazio.slash.instructions.keys"), action: { type: "instructions" } },
    { group: basic, label: t("spazio.block.h1"), icon: "heading", hint: "#", keys: t("spazio.slash.h1.keys"), action: { type: "h1" } },
    { group: basic, label: t("spazio.block.h2"), icon: "heading", hint: "##", keys: t("spazio.slash.h2.keys"), action: { type: "h2" } },
    { group: basic, label: t("spazio.block.h3"), icon: "heading", hint: "###", keys: t("spazio.slash.h3.keys"), action: { type: "h3" } },
    { group: basic, label: t("spazio.block.bullet"), icon: "list", hint: "-", keys: t("spazio.slash.bullet.keys"), action: { type: "bullet" } },
    { group: basic, label: t("spazio.block.numbered"), icon: "numbered", hint: "1.", keys: t("spazio.slash.numbered.keys"), action: { type: "numbered" } },
    { group: basic, label: t("spazio.block.todo"), icon: "todo", hint: "[]", keys: t("spazio.slash.todo.keys"), action: { type: "todo" } },
    { group: basic, label: t("spazio.block.quote"), icon: "quote", hint: ">", keys: t("spazio.slash.quote.keys"), action: { type: "quote" } },
    { group: basic, label: t("spazio.block.code"), icon: "code", hint: "```", keys: t("spazio.slash.code.keys"), action: { type: "code" } },
    { group: basic, label: t("spazio.slash.table.label"), icon: "table", keys: t("spazio.slash.table.keys"), action: { special: "table" } },
    { group: basic, label: t("spazio.slash.divider.label"), icon: "divider", hint: "---", keys: t("spazio.slash.divider.keys"), action: { special: "divider" } },
    { group: basic, label: t("spazio.slash.link.label"), icon: "link", keys: t("spazio.slash.link.keys"), action: { special: "link" } },
    { group: basic, label: t("spazio.slash.prompt.label"), icon: "prompt", keys: t("spazio.slash.prompt.keys"), action: { type: "prompt" } },
    { group: basic, label: t("spazio.block.highlight"), icon: "highlight", keys: t("spazio.slash.highlight.keys"), action: { type: "highlight" } },
  ];
}

function filterSlash(all: SlashEntry[], query: string) {
  const q = query.trim().toLowerCase();
  return q ? all.filter((e) => e.label.toLowerCase().includes(q) || e.keys.toLowerCase().includes(q)) : all;
}
/** The keyboard lands only on what can be chosen now: «In arrivo» is skipped. */
function nextUsable(list: SlashEntry[], from: number, step: 1 | -1) {
  for (let k = 1; k <= list.length; k++) {
    const i = (((from + step * k) % list.length) + list.length) % list.length;
    if (!("soon" in list[i]!.action)) return i;
  }
  return from;
}
const firstUsable = (list: SlashEntry[]) => (list.length ? nextUsable(list, -1, 1) : 0);

function caretOffset(el: HTMLElement) {
  const sel = getSelection();
  if (!sel?.rangeCount || !el.contains(sel.anchorNode)) return 0;
  const range = sel.getRangeAt(0);
  const pre = range.cloneRange();
  pre.selectNodeContents(el);
  pre.setEnd(range.endContainer, range.endOffset);
  return pre.toString().length;
}
function setCaret(el: HTMLElement, at: number | "end") {
  el.focus();
  const sel = getSelection();
  if (!sel) return;
  const range = document.createRange();
  let left = at === "end" ? Infinity : at;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node: Node | null, last: Node | null = null;
  while ((node = walker.nextNode())) {
    last = node;
    const len = node.textContent?.length ?? 0;
    if (left <= len) {
      range.setStart(node, left);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    left -= len;
  }
  if (last) range.setStart(last, last.textContent?.length ?? 0);
  else range.setStart(el, 0);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}
/** The selection inside a block, as character offsets of its text. */
function selectionOffsets(el: HTMLElement): [number, number] {
  const sel = getSelection();
  if (!sel?.rangeCount || !el.contains(sel.anchorNode)) return [el.textContent?.length ?? 0, el.textContent?.length ?? 0];
  const range = sel.getRangeAt(0);
  const at = (node: Node, offset: number) => {
    const pre = document.createRange();
    pre.selectNodeContents(el);
    pre.setEnd(node, offset);
    return pre.toString().length;
  };
  return [at(range.startContainer, range.startOffset), at(range.endContainer, range.endOffset)];
}
function caretRect(el: HTMLElement) {
  const sel = getSelection();
  const r = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
  return r && (r.width || r.height) ? r : el.getBoundingClientRect();
}
const onFirstLine = (el: HTMLElement) => caretRect(el).top - el.getBoundingClientRect().top < 12;
const onLastLine = (el: HTMLElement) => el.getBoundingClientRect().bottom - caretRect(el).bottom < 12;

/** A paragraph edited in place: plain text, kept in step from outside unless it has the focus. */
function Editable({
  text,
  placeholder,
  className = "",
  onText,
  onKeyDown,
  bind,
}: {
  text: string;
  placeholder?: string;
  className?: string;
  onText: (text: string, el: HTMLElement) => void;
  onKeyDown?: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
  bind?: (el: HTMLElement | null) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && el.textContent !== text && document.activeElement !== el) el.textContent = text;
  }, [text]);
  return (
    <div
      ref={(el) => {
        ref.current = el;
        bind?.(el);
      }}
      className={`spz-edit ${className}`}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck
      data-placeholder={placeholder}
      onInput={(e) => onText(e.currentTarget.textContent ?? "", e.currentTarget)}
      onKeyDown={onKeyDown}
    />
  );
}

function lastEditedLabel(by: SpazioAuthor | undefined, titleOf: (id: string) => string | undefined, t: ReturnType<typeof useT>) {
  if (!by || by.kind === "user") return t("spazio.block.lastEditedByYou");
  const chat = by.conversationId ? titleOf(by.conversationId) : undefined;
  return chat ? t("spazio.block.lastEditedByAgentInChat", { chat }) : t("spazio.block.lastEditedByAgent");
}
function writtenByAgentLabel(by: SpazioAuthor | undefined, titleOf: (id: string) => string | undefined, t: ReturnType<typeof useT>) {
  const chat = by?.kind === "agent" && by.conversationId ? titleOf(by.conversationId) : undefined;
  return chat ? t("spazio.block.writtenByAgentInChat", { chat }) : t("spazio.block.writtenByAgent");
}
const when = (at?: number) =>
  at ? new Date(at).toLocaleString(intlLocale(), { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/**
 * A page of Spazio as a tab (docs/spazio.md): Space's pills on top, the title,
 * and the blocks. Every change is sent block by block, so an agent writing the
 * same page at the same time lands beside it, not over it.
 */
export function PageView({
  client,
  id,
  onOpenPage,
  onShowPages,
  onShowTag,
  onBack,
  backLabel,
  onTitle,
  onRunPrompt,
}: {
  client: Client;
  id: string;
  /** Where a link to another page leads: the same Pagina tab. */
  onOpenPage: (pageId: string) => void;
  /** «Mostra pagine»: the tab's list of pages. */
  onShowPages: () => void;
  /** A tag's «Mostra le pagine»: the list, filtered by it. */
  onShowTag?: (tag: string) => void;
  /** The arrow before the page's pill: the page this one was opened from, or the list. */
  onBack: () => void;
  backLabel: string;
  /** The page's title as saved, for the tab that shows it. */
  onTitle?: (title: string) => void;
  /** A Prompt block clicked: sent to the chat beside the page. None outside a chat's tab. */
  onRunPrompt?: (text: string) => Promise<void> | void;
}) {
  const t = useT();
  const allSlash = useMemo(() => slashEntriesFor(t), [t]);
  const store = spazioStore(client);
  const server = useCell(store.doc(id));
  // The chats' titles only (the authors' names): another chat at work draws nothing in the editor.
  const titles = useConversationTitles(client);
  const pages = useCell(store.pages);
  const showAuthors = useCell(store.showAuthors);
  const [blocks, setBlocks] = useState<SpazioBlock[] | null>(null);
  const [title, setTitle] = useState("");
  const blocksRef = useRef<SpazioBlock[]>([]);
  blocksRef.current = blocks ?? [];
  const refs = useRef(new Map<string, HTMLElement>());
  const titleRef = useRef<HTMLDivElement>(null);
  const pending = useRef(new Map<string, string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const titlePending = useRef<string | null>(null);
  const titleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const inflight = useRef(0);
  const stale = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const focusNext = useRef<{ id: string; at: number | "end" } | null>(null);
  const [slash, setSlash] = useState<{ blockId: string; start: number; query: string; active: number; x: number; y: number; flipY: number } | null>(null);
  const [handle, setHandle] = useState<{ blockId: string; x: number; y: number } | null>(null);
  const [pageMenu, setPageMenu] = useState<{ x: number; y: number } | null>(null);
  const [picker, setPicker] = useState<{ blockId: string; x: number; y: number } | null>(null);
  /** The Prompt block being written: the others are links that send themselves. */
  const [editingPrompt, setEditingPrompt] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  /** Cronologia open, and the version being looked at. */
  const [history, setHistory] = useState(false);
  const [version, setVersion] = useState<SpazioVersion | null>(null);
  // The outline: Titolo 1–3, and the one the reading has reached.
  const scroller = useRef<HTMLDivElement>(null);
  const headings = useMemo<OutlineHeading[]>(
    () =>
      (blocks ?? [])
        .filter((b) => (b.type === "h1" || b.type === "h2" || b.type === "h3") && b.text.trim())
        .map((b) => ({ id: b.id, name: b.text.trim(), level: Number(b.type[1]) })),
    [blocks],
  );
  const [reading, setReading] = useState(0);
  /** A heading picked on the outline stays lit until the reader scrolls on their own:
   * near the end the page cannot bring it to the top. */
  const chosen = useRef<number | null>(null);
  const follow = () => {
    const box = scroller.current;
    if (!box || !headings.length) return;
    if (chosen.current !== null) return setReading(Math.min(chosen.current, headings.length - 1));
    const rect = box.getBoundingClientRect();
    const tops = headings.map((h) => box.querySelector(`[data-block="${h.id}"]`)?.getBoundingClientRect().top ?? Infinity);
    let at = 0;
    tops.forEach((top, i) => {
      if (top <= rect.top + 96) at = i;
    });
    // At the end of the page the last heading in sight is the one being read.
    if (box.scrollTop + box.clientHeight >= box.scrollHeight - 4)
      tops.forEach((top, i) => {
        if (top < rect.bottom - 24) at = i;
      });
    setReading(at);
  };
  const ownScroll = () => {
    chosen.current = null;
  };
  useEffect(follow, [headings]);
  const titleOf = useCallback((cid: string) => titles.get(cid), [titles]);
  const summary = pages.find((p) => p.id === id);
  const savedTitle = server?.title;
  useEffect(() => {
    if (savedTitle !== undefined) onTitle?.(savedTitle || t("spazio.untitled"));
  }, [savedTitle, t]);

  // The server's copy is taken when nothing of ours is on its way: at first, and
  // after an agent wrote. What is being typed stays as typed.
  useEffect(() => {
    if (!server) return;
    if (inflight.current) {
      stale.current = true;
      return;
    }
    setBlocks(server.blocks.map((b) => (pending.current.has(b.id) ? { ...b, text: pending.current.get(b.id)! } : b)));
    if (titlePending.current === null) setTitle(server.title);
  }, [server]);
  // A page is never empty: there is always a line to write on.
  useEffect(() => {
    if (blocks && blocks.length === 0 && server && !server.blocks.length) {
      const b: SpazioBlock = { id: blockId(), type: "text", text: "" };
      setBlocks([b]);
      send([{ op: "insert", blocks: [b] }]);
    }
  }, [blocks, server]);
  useLayoutEffect(() => {
    const want = focusNext.current;
    if (!want) return;
    const el = refs.current.get(want.id);
    if (!el) return;
    focusNext.current = null;
    setCaret(el, want.at);
  });
  useEffect(() => () => flushAll(), []);

  const send = (ops: SpazioOp[]) => {
    inflight.current++;
    queue.current = queue.current
      .then(() => store.edit(id, ops))
      .catch((e) => client.error.set(t("spazio.error.prefix", { message: e instanceof Error ? e.message : String(e) })))
      .finally(() => {
        inflight.current--;
        if (!inflight.current && stale.current) {
          stale.current = false;
          void store.refetch(id);
        }
      });
  };
  const flushText = (bid: string) => {
    clearTimeout(timers.current.get(bid));
    timers.current.delete(bid);
    const text = pending.current.get(bid);
    if (text === undefined) return;
    pending.current.delete(bid);
    if (blocksRef.current.some((b) => b.id === bid)) send([{ op: "update", id: bid, text }]);
  };
  const flushTitle = () => {
    clearTimeout(titleTimer.current);
    if (titlePending.current === null) return;
    const value = titlePending.current;
    titlePending.current = null;
    send([{ op: "title", title: value }]);
  };
  function flushAll() {
    for (const bid of [...pending.current.keys()]) flushText(bid);
    flushTitle();
  }
  const typed = (b: SpazioBlock, text: string) => {
    pending.current.set(b.id, text);
    clearTimeout(timers.current.get(b.id));
    timers.current.set(b.id, setTimeout(() => flushText(b.id), 400));
    setBlocks((list) => list?.map((x) => (x.id === b.id ? { ...x, text } : x)) ?? list);
  };
  /** A structural change: what was typed goes first, then the change. */
  const change = (next: SpazioBlock[], ops: SpazioOp[], focus?: { id: string; at: number | "end" }) => {
    flushAll();
    setBlocks(next);
    if (focus) focusNext.current = focus;
    send(ops);
  };
  const textOf = (b: SpazioBlock) => refs.current.get(b.id)?.textContent ?? b.text;

  const convert = (b: SpazioBlock, type: SpazioBlockType, text = textOf(b)) => {
    const list = blocksRef.current;
    pending.current.delete(b.id);
    const next = list.map((x) => (x.id === b.id ? { ...x, type, text, ...(type === "todo" ? { checked: false } : {}) } : x));
    change(next, [{ op: "update", id: b.id, type, text, ...(type === "todo" ? { checked: false } : {}) }], { id: b.id, at: "end" });
  };
  /** `focus` null: nothing takes the caret (a photo, a file). */
  const insertAfter = (b: SpazioBlock | null, fresh: SpazioBlock[], focus?: { id: string; at: number | "end" } | null) => {
    const list = blocksRef.current;
    const at = b ? list.findIndex((x) => x.id === b.id) + 1 : list.length;
    const next = [...list.slice(0, at), ...fresh, ...list.slice(at)];
    change(
      next,
      [{ op: "insert", ...(b ? { after: b.id } : { after: "end" as const }), blocks: fresh }],
      focus === null ? undefined : (focus ?? (fresh[0] ? { id: fresh[0].id, at: 0 } : undefined)),
    );
  };
  /**
   * Photos and files into the page, as the chat's composer takes them (attach.ts):
   * a file on this Mac is imported by its path, anything else uploaded. Photos
   * make an Immagine (eight at most each), other files a File each; an empty
   * line they land on gives them its place.
   */
  const placeFiles = async (sources: AttachSource[], replace: SpazioBlock | null, after: SpazioBlock | null) => {
    if (!sources.length) return;
    const stored = (
      await Promise.all(
        sources.map((s) =>
          storeSource(client, s).catch((e) => {
            client.error.set(t("spazio.error.prefix", { message: e instanceof Error ? e.message : String(e) }));
            return null;
          }),
        ),
      )
    ).filter((a): a is Attachment => !!a);
    const photos = stored.filter((a) => a.type.startsWith("image/"));
    const fresh: SpazioBlock[] = [];
    for (let i = 0; i < photos.length; i += 8)
      fresh.push({ id: blockId(), type: "image", text: "", images: photos.slice(i, i + 8).map((a) => ({ id: a.id, kind: "attachment" as const, name: a.name })) });
    for (const a of stored.filter((x) => !x.type.startsWith("image/")))
      fresh.push({ id: blockId(), type: "file", text: "", file: { id: a.id, name: a.name, size: a.size, type: a.type } });
    if (!fresh.length) return;
    const list = blocksRef.current;
    const at = replace ? list.findIndex((x) => x.id === replace.id) : -1;
    if (replace && at >= 0)
      return change([...list.slice(0, at), ...fresh, ...list.slice(at + 1)], [{ op: "insert", after: replace.id, blocks: fresh }, { op: "delete", id: replace.id }]);
    insertAfter(after && list.some((x) => x.id === after.id) ? after : null, fresh, null);
  };
  const pickFiles = (replace: SpazioBlock | null, after: SpazioBlock | null) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = () => void placeFiles([...(input.files ?? [])].map((file) => ({ file, path: window.cadregaDesktop?.pathForFile?.(file) || undefined })), replace, after);
    input.click();
  };
  /**
   * Text of several lines pasted into a block (paste.ts): Markdown becomes its
   * blocks, plain lines paragraphs, joined to the line pasted into. Code, quotes
   * and the boxes keep their own line breaks; the title takes the lines as one.
   */
  const pasteLines = (e: ReactClipboardEvent<HTMLElement>) => {
    const text = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    if (!text.includes("\n")) return;
    const target = e.target as Element;
    if (target.closest?.(".spz-doc-title")) {
      e.preventDefault();
      document.execCommand("insertText", false, text.replace(/\s*\n\s*/g, " ").trim());
      return;
    }
    const id = target.closest?.("[data-block]")?.getAttribute("data-block");
    const b = blocksRef.current.find((x) => x.id === id);
    const el = b && refs.current.get(b.id);
    if (!b || !el || !TEXTUAL.has(b.type) || MULTILINE.has(b.type) || target.closest?.(".spz-image-caption")) return;
    const pasted = pastedBlocks(text);
    if (!pasted.length) return;
    e.preventDefault();
    const full = el.textContent ?? "";
    const [start, end] = selectionOffsets(el);
    const { current, inserted, focus } = splicePaste({ ...b, text: full }, full.slice(0, start), full.slice(end), pasted, blockId);
    el.textContent = current.text;
    pending.current.delete(b.id);
    const list = blocksRef.current;
    const at = list.findIndex((x) => x.id === b.id);
    const next = [...list.slice(0, at), current, ...inserted, ...list.slice(at + 1)];
    const { id: _, by: __, updatedAt: ___, ...fields } = current;
    // Long pastes go in steps the core takes (a thousand blocks an insert at most).
    const ops: SpazioOp[] = [{ op: "update", id: b.id, ...fields }];
    for (let i = 0, after = b.id; i < inserted.length; i += 500) {
      const chunk = inserted.slice(i, i + 500);
      ops.push({ op: "insert", after, blocks: chunk });
      after = chunk.at(-1)!.id;
    }
    change(next, ops, focus);
  };
  /** The block the caret is in (what is pasted lands there), and whether it is an empty line. */
  const caretBlock = () => {
    const id = (document.activeElement as HTMLElement | null)?.closest?.("[data-block]")?.getAttribute("data-block");
    const b = blocksRef.current.find((x) => x.id === id) ?? null;
    return { b, empty: !!b && b.type === "text" && !textOf(b).trim() };
  };

  const remove = (b: SpazioBlock, focus?: { id: string; at: number | "end" }) => {
    pending.current.delete(b.id);
    change(blocksRef.current.filter((x) => x.id !== b.id), [{ op: "delete", id: b.id }], focus);
  };

  const openSlash = (b: SpazioBlock, el: HTMLElement, start: number) => {
    const r = caretRect(el);
    setSlash({ blockId: b.id, start, query: "", active: firstUsable(allSlash), x: el.getBoundingClientRect().left - 6, y: r.bottom + 8, flipY: r.top - 8 });
  };
  const slashEntries = useMemo(() => (slash ? filterSlash(allSlash, slash.query) : []), [slash, allSlash]);
  const applySlash = async (entry: SlashEntry) => {
    if (!slash) return;
    const b = blocksRef.current.find((x) => x.id === slash.blockId);
    const el = refs.current.get(slash.blockId);
    setSlash(null);
    if (!b || !el) return;
    if ("soon" in entry.action) return;
    const text = el.textContent ?? "";
    const clean = text.slice(0, slash.start) + text.slice(slash.start + 1 + slash.query.length);
    el.textContent = clean;
    pending.current.delete(b.id);
    const action = entry.action;
    if ("type" in action) return convert(b, action.type, clean);
    const empty = !clean.trim();
    if (action.special === "image") {
      // The line becomes the Immagine (Immagini's composer in it), or one comes after it.
      const made: SpazioBlock = { id: blockId(), type: "image", text: "" };
      if (!empty) return insertAfter(b, [made], undefined);
      const list = blocksRef.current;
      const at = list.findIndex((x) => x.id === b.id);
      return change([...list.slice(0, at), made, ...list.slice(at + 1)], [{ op: "insert", after: b.id, blocks: [made] }, { op: "delete", id: b.id }]);
    }
    if (action.special === "file") return pickFiles(empty ? b : null, b);
    if (action.special === "divider" || action.special === "table") {
      const line: SpazioBlock = { id: blockId(), type: "text", text: "" };
      const made: SpazioBlock =
        action.special === "divider" ? { id: blockId(), type: "divider", text: "" } : { id: blockId(), type: "table", text: "", rows: [["", "", ""], ["", "", ""], ["", "", ""]] };
      if (empty) {
        const list = blocksRef.current;
        const at = list.findIndex((x) => x.id === b.id);
        const next = [...list.slice(0, at), made, line, ...list.slice(at + 1)];
        return change(next, [{ op: "insert", after: b.id, blocks: [made, line] }, { op: "delete", id: b.id }], { id: line.id, at: 0 });
      }
      return insertAfter(b, [made, line], { id: line.id, at: 0 });
    }
    if (action.special === "link") {
      const r = el.getBoundingClientRect();
      return setPicker({ blockId: b.id, x: r.left - 6, y: r.bottom + 8 });
    }
    if (action.special === "subpage") {
      flushAll();
      const child = await store.create({ parentId: id });
      // The core puts the new page's block at the end of this one: here it goes where the «/» was.
      const fresh = await client.request<{ blocks: SpazioBlock[] }>({ method: "spazio.get", id });
      const made = fresh.blocks.find((x) => x.type === "subpage" && x.pageId === child.id);
      if (made) {
        const ops: SpazioOp[] = [{ op: "move", id: made.id, after: b.id }];
        if (empty) ops.push({ op: "delete", id: b.id });
        await queue.current;
        const page = await store.edit(id, ops);
        setBlocks(page.blocks);
      }
      onOpenPage(child.id);
    }
  };

  const keyDown = (b: SpazioBlock, e: ReactKeyboardEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (slash && slash.blockId === b.id) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (slashEntries.length) setSlash({ ...slash, active: nextUsable(slashEntries, slash.active, e.key === "ArrowDown" ? 1 : -1) });
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const entry = slashEntries[slash.active];
        if (entry) void applySlash(entry);
        else setSlash(null);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlash(null);
        return;
      }
    }
    const text = el.textContent ?? "";
    const at = caretOffset(el);
    const collapsed = getSelection()?.isCollapsed ?? true;
    const list = blocksRef.current;
    const i = list.findIndex((x) => x.id === b.id);
    if (e.key === "Enter" && (e.shiftKey || (MULTILINE.has(b.type) && !(e.metaKey || e.ctrlKey)))) {
      e.preventDefault();
      document.execCommand("insertText", false, "\n");
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (CONTINUES.has(b.type) && !text.trim()) return convert(b, "text", "");
      const before = text.slice(0, at);
      const after = text.slice(at);
      const type: SpazioBlockType = CONTINUES.has(b.type) ? b.type : "text";
      const fresh: SpazioBlock = { id: blockId(), type, text: after, ...(type === "todo" ? { checked: false } : {}) };
      el.textContent = before;
      pending.current.delete(b.id);
      const next = list.map((x) => (x.id === b.id ? { ...x, text: before } : x));
      next.splice(i + 1, 0, fresh);
      return change(next, [{ op: "update", id: b.id, text: before }, { op: "insert", after: b.id, blocks: [fresh] }], { id: fresh.id, at: 0 });
    }
    if (e.key === "Backspace" && collapsed && at === 0) {
      if (b.type === "image" || b.type === "file") return;
      if (b.type !== "text") {
        e.preventDefault();
        return convert(b, "text", text);
      }
      const prev = list[i - 1];
      if (!prev) return;
      e.preventDefault();
      if (TEXTUAL.has(prev.type)) {
        const prevText = textOf(prev);
        const merged = prevText + text;
        const prevEl = refs.current.get(prev.id);
        if (prevEl) prevEl.textContent = merged;
        pending.current.delete(prev.id);
        pending.current.delete(b.id);
        const next = list.filter((x) => x.id !== b.id).map((x) => (x.id === prev.id ? { ...x, text: merged } : x));
        return change(next, [{ op: "update", id: prev.id, text: merged }, { op: "delete", id: b.id }], { id: prev.id, at: prevText.length });
      }
      return remove(prev, { id: b.id, at: 0 });
    }
    if (e.key === "ArrowUp" && onFirstLine(el)) {
      const prev = [...list.slice(0, i)].reverse().find((x) => refs.current.has(x.id));
      if (prev) {
        e.preventDefault();
        setCaret(refs.current.get(prev.id)!, "end");
      } else if (titleRef.current) {
        e.preventDefault();
        setCaret(titleRef.current, "end");
      }
      return;
    }
    if (e.key === "ArrowDown" && onLastLine(el)) {
      const next = list.slice(i + 1).find((x) => refs.current.has(x.id));
      if (next) {
        e.preventDefault();
        setCaret(refs.current.get(next.id)!, 0);
      }
    }
  };

  const onText = (b: SpazioBlock, text: string, el: HTMLElement) => {
    const at = caretOffset(el);
    // «/» at the start of a line or after a space opens the menu; what follows filters it.
    if (slash && slash.blockId === b.id) {
      if (at <= slash.start || text[slash.start] !== "/") setSlash(null);
      else {
        const query = text.slice(slash.start + 1, at);
        if (/\s{2}|\n/.test(query) || query.length > 30) setSlash(null);
        else setSlash({ ...slash, query, active: firstUsable(filterSlash(allSlash, query)) });
      }
    } else if (text[at - 1] === "/" && (at === 1 || /\s/.test(text[at - 2] ?? ""))) openSlash(b, el, at - 1);
    // Markdown at the start of a Testo line turns it into its block, as in Space.
    if (b.type === "text") {
      const rules: [RegExp, SpazioBlockType][] = [
        [/^###\s$/, "h3"], [/^##\s$/, "h2"], [/^#\s$/, "h1"], [/^[-*]\s$/, "bullet"], [/^1[.)]\s$/, "numbered"],
        [/^\[\s?\]\s$/, "todo"], [/^>\s$/, "quote"], [/^```$/, "code"],
      ];
      const head = text.slice(0, at);
      for (const [rule, type] of rules)
        if (rule.test(head)) {
          el.textContent = text.slice(at);
          return convert(b, type, text.slice(at));
        }
      if (/^---$/.test(text)) {
        el.textContent = "";
        const line: SpazioBlock = { id: blockId(), type: "text", text: "" };
        const list = blocksRef.current;
        const i = list.findIndex((x) => x.id === b.id);
        const next = list.map((x) => (x.id === b.id ? { ...x, type: "divider" as const, text: "" } : x));
        next.splice(i + 1, 0, line);
        pending.current.delete(b.id);
        return change(next, [{ op: "update", id: b.id, type: "divider", text: "" }, { op: "insert", after: b.id, blocks: [line] }], { id: line.id, at: 0 });
      }
    }
    typed(b, text);
  };

  const download = () => {
    const titleText = title || t("spazio.untitled");
    const md = `# ${titleText}\n\n${blocksToMarkdown(blocksRef.current, (pid) => store.title(pid))}\n`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
    a.download = `${titleText.replace(/[\\/:*?"<>|]+/g, "-")}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  // The page's menu: Space's entries that work here, and the Cronologia.
  const pageItems = (): SpMenuItem[] => [
    { label: t("spazio.action.showPages"), icon: "showPages", hint: "⇧⌘E", onSelect: onShowPages },
    { kind: "sep" },
    { label: t("spazio.action.rename"), icon: "pencil", onSelect: () => titleRef.current && setCaret(titleRef.current, "end") },
    summary?.pinned
      ? { label: t("spazio.action.unpin"), icon: "unpin", onSelect: () => void store.pin(id, false) }
      : { label: t("spazio.action.pin"), icon: "pin", onSelect: () => void store.pin(id, true) },
    { label: t("common.delete"), icon: "trash", danger: true, onSelect: () => void store.trash(id) },
    { kind: "sep" },
    { label: t("spazio.action.attachMedia"), icon: "attach", onSelect: () => pickFiles(null, caretBlock().b ?? blocksRef.current.at(-1) ?? null) },
    {
      label: t("common.copy"),
      icon: "copy",
      submenu: [
        { label: t("spazio.action.copyLink"), icon: "link", onSelect: () => void navigator.clipboard.writeText(`spazio:page/${id}`) },
        { label: t("spazio.action.copyMarkdown"), icon: "copy", onSelect: () => void navigator.clipboard.writeText(blocksToMarkdown(blocksRef.current, (pid) => store.title(pid))) },
      ],
    },
    { label: t("spazio.action.downloadMarkdown"), icon: "download", onSelect: download },
    { kind: "sep" },
    { label: t("spazio.action.showAuthors"), icon: "authors", checked: showAuthors, onSelect: () => store.showAuthors.set(!showAuthors) },
  ];
  const handleItems = (b: SpazioBlock): SpMenuItem[] => [
    {
      label: t("spazio.block.turnInto"),
      icon: "transform",
      submenu: TRANSFORM.map((kind): SpMenuItem => (kind === "sep" ? { kind: "sep" } : { label: typeLabel(kind, t), icon: TYPE_ICON[kind]!, checked: b.type === kind, onSelect: () => convert(b, kind) })),
      disabled: !TEXTUAL.has(b.type),
    },
    { label: t("spazio.block.insertBelow"), icon: "plus", onSelect: () => insertAfter(b, [{ id: blockId(), type: "text", text: "" }]) },
    { label: t("spazio.action.copyLink"), icon: "link", onSelect: () => void navigator.clipboard.writeText(`spazio:page/${id}#${b.id}`) },
    { kind: "sep" },
    { label: t("common.delete"), icon: "trash", danger: true, onSelect: () => remove(b) },
    { kind: "sep" },
    { kind: "footer", content: <>{lastEditedLabel(b.by, titleOf, t)}<br />{when(b.updatedAt ?? server?.updatedAt)}</> },
  ];

  const number = (i: number) => {
    let n = 1;
    for (let k = i - 1; k >= 0 && blocksRef.current[k]?.type === "numbered"; k--) n++;
    return n;
  };
  const bind = (bid: string) => (el: HTMLElement | null) => {
    if (el) refs.current.set(bid, el);
    else refs.current.delete(bid);
  };
  const block = (b: SpazioBlock, i: number) => {
    const editable = (className = "", placeholder?: string) => (
      <Editable
        text={b.text}
        className={className}
        placeholder={placeholder}
        bind={bind(b.id)}
        onText={(text, el) => onText(b, text, el)}
        onKeyDown={(e) => keyDown(b, e)}
      />
    );
    let body;
    switch (b.type) {
      case "todo":
        body = (
          <div className="spz-todo">
            <button
              type="button"
              className={`spz-check ${b.checked ? "is-on" : ""}`}
              aria-label={b.checked ? t("spazio.todo.markUndone") : t("spazio.todo.markDone")}
              onClick={() => change(blocksRef.current.map((x) => (x.id === b.id ? { ...x, checked: !b.checked } : x)), [{ op: "update", id: b.id, checked: !b.checked }])}
            >
              {b.checked && <SpIcon name="check" size={14} />}
            </button>
            {editable(b.checked ? "is-done" : "", t("spazio.todo.placeholder"))}
          </div>
        );
        break;
      case "bullet":
        body = <div className="spz-li"><span className="spz-marker">•</span>{editable("", t("spazio.list.placeholder"))}</div>;
        break;
      case "numbered":
        body = <div className="spz-li"><span className="spz-marker is-number">{number(i)}.</span>{editable("", t("spazio.list.placeholder"))}</div>;
        break;
      case "highlight":
        body = <div className="spz-callout"><SpIcon name="highlight" size={17} />{editable("", t("spazio.block.highlight"))}</div>;
        break;
      case "instructions":
        body = (
          <div className="spz-agentbox">
            <div className="spz-agentbox-head"><SpIcon name="agent" size={15} />{t("spazio.block.instructions")}</div>
            {editable("", t("spazio.instructions.placeholder"))}
          </div>
        );
        break;
      case "prompt": {
        // A prompt is a link (↳, dotted): a click sends it to the chat, ⌘-click writes it.
        const editing = editingPrompt === b.id || !b.text.trim();
        const write = () => {
          focusNext.current = { id: b.id, at: "end" };
          setEditingPrompt(b.id);
        };
        const run = async () => {
          if (!onRunPrompt) return write();
          await onRunPrompt(b.text.trim());
          setSent(b.id);
          setTimeout(() => setSent((x) => (x === b.id ? null : x)), 1600);
        };
        body = (
          <div className={`spz-prompt ${editing ? "is-editing" : ""} ${sent === b.id ? "is-sent" : ""}`}>
            <SpIcon name="promptArrow" size={17} className="spz-prompt-arrow" />
            {editing ? (
              <Editable
                text={b.text}
                className="spz-prompt-text"
                placeholder={t("spazio.prompt.placeholder")}
                bind={(el) => {
                  bind(b.id)(el);
                  if (!el) return;
                  el.onfocus = () => setEditingPrompt(b.id);
                  el.onblur = () => setEditingPrompt((x) => (x === b.id ? null : x));
                }}
                onText={(text, el) => onText(b, text, el)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !(slash && slash.blockId === b.id)) {
                    e.preventDefault();
                    flushText(b.id);
                    e.currentTarget.blur();
                    return;
                  }
                  keyDown(b, e);
                }}
              />
            ) : (
              <span
                role="button"
                tabIndex={0}
                className="spz-prompt-text"
                data-tip={onRunPrompt ? t("spazio.prompt.tipSend") : t("spazio.prompt.tipEditOnly")}
                onClick={(e) => (e.metaKey || e.ctrlKey ? write() : void run())}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  if (e.metaKey || e.ctrlKey) write();
                  else void run();
                }}
              >
                {b.text}
              </span>
            )}
          </div>
        );
        break;
      }
      case "code":
        body = editable("spz-code", t("spazio.block.code"));
        break;
      case "divider":
        body = <hr className="spz-divider" />;
        break;
      case "subpage":
      case "link": {
        const target = b.pageId;
        const name = (target && store.title(target)) || b.text || t("spazio.untitled");
        body = (
          <button type="button" className="spz-pagelink" onClick={() => target && onOpenPage(target)}>
            <SpIcon name={b.type === "subpage" ? "page" : "link"} size={17} />
            <span>{name}</span>
          </button>
        );
        break;
      }
      case "image":
        body = (
          <ImageBlock
            client={client}
            block={b}
            caption={editable("spz-caption", t("spazio.image.captionPlaceholder"))}
            onUpdate={(u) =>
              change(
                blocksRef.current.map((x) => (x.id === b.id ? { ...x, ...u, ...(u.generationId === "" ? { generationId: undefined } : {}) } : x)),
                [{ op: "update", id: b.id, ...u }],
              )
            }
          />
        );
        break;
      case "file":
        body = <FileBlock client={client} block={b} />;
        break;
      case "table":
        body = <TableBlock block={b} onRows={(rows) => change(blocksRef.current.map((x) => (x.id === b.id ? { ...x, rows } : x)), [{ op: "update", id: b.id, rows }])} />;
        break;
      default:
        body = editable(TEXTUAL.has(b.type) ? `is-${b.type}` : "", headingHint(b.type, t) ?? t("spazio.editor.placeholder"));
    }
    const agent = b.by?.kind === "agent";
    return (
      <div
        key={b.id}
        className={`spz-block t-${b.type} ${showAuthors && agent ? "by-agent" : ""} ${handle?.blockId === b.id ? "is-picked" : ""}`}
        data-block={b.id}
        title={showAuthors && agent ? writtenByAgentLabel(b.by, titleOf, t) : undefined}
      >
        <button
          type="button"
          className="spz-handle"
          aria-label={t("spazio.block.menuAria")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            // Space opens it to the handle's left, level with the block (0:42).
            const r = e.currentTarget.getBoundingClientRect();
            const row = e.currentTarget.parentElement!.getBoundingClientRect();
            setHandle({ blockId: b.id, x: r.left - 6 - 236, y: row.top });
          }}
        >
          <SpIcon name="drag" size={16} />
        </button>
        {body}
      </div>
    );
  };

  const handleBlock = handle ? blocksRef.current.find((b) => b.id === handle.blockId) : undefined;
  const pickerItems: SpMenuItem[] = pages
    .filter((p) => p.id !== id)
    .slice(0, 30)
    .map((p) => ({
      label: p.title || t("spazio.untitled"),
      icon: "page" as const,
      onSelect: () => {
        const b = picker && blocksRef.current.find((x) => x.id === picker.blockId);
        if (b) change(blocksRef.current.map((x) => (x.id === b.id ? { ...x, type: "link" as const, text: p.title, pageId: p.id } : x)), [{ op: "update", id: b.id, type: "link", text: p.title, pageId: p.id }]);
      },
    }));

  // In the Cestino, or gone: said in place of the page, with the way back.
  if (server === null || server?.trashedAt)
    return (
      <div className="spz-pageview">
        <div className="spz-empty">
          <div className="spz-empty-title">{server ? t("spazio.page.inTrashTitle") : t("spazio.page.deletedTitle")}</div>
          <div className="spz-empty-text">{server ? t("spazio.page.inTrashText") : t("spazio.page.deletedText")}</div>
          <div className="spz-empty-actions">
            {server && (
              <button type="button" className="spz-chip-btn" onClick={() => void store.restore(id)}>
                {t("spazio.action.restore")}
              </button>
            )}
            <button type="button" className="spz-chip-btn" onClick={onShowPages}>
              {t("spazio.action.showPages")}
            </button>
          </div>
        </div>
      </div>
    );
  return (
    <div className={`spz-pageview ${headings.length >= 2 ? "has-outline" : ""}`}>
      <div className="spz-ptoolbar">
        <button type="button" className="spz-icon-btn" aria-label={backLabel} data-tip={backLabel} onClick={onBack}>
          <SpIcon name="back" size={17} />
        </button>
        {server && <PageTags client={client} page={server} onOps={send} onShowTag={onShowTag} />}
        <span className="spz-ptoolbar-space" />
        <button
          type="button"
          className={`spz-icon-btn ${history ? "is-on" : ""}`}
          aria-label={t("spazio.history.title")}
          data-tip={t("spazio.history.title")}
          aria-pressed={history}
          onClick={() => {
            setHistory((h) => !h);
            setVersion(null);
          }}
        >
          <SpIcon name="clock" size={18} />
        </button>
        <button
          type="button"
          className={`spz-icon-btn ${pageMenu ? "is-on" : ""}`}
          aria-label={t("spazio.page.menuAria")}
          data-tip={t("spazio.page.moreTip")}
          aria-haspopup="menu"
          aria-expanded={!!pageMenu}
          onClick={(e) => {
            // Under the dots, flush with their right edge, as the canvas's menu.
            const r = e.currentTarget.getBoundingClientRect();
            setPageMenu({ x: r.right - 260, y: r.bottom + 4 });
          }}
        >
          <SpIcon name="more" size={18} />
        </button>
      </div>
      <div
        ref={scroller}
        className="spz-docscroll"
        onScroll={follow}
        onWheel={ownScroll}
        onTouchMove={ownScroll}
        onKeyDown={ownScroll}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          if (version || (e.target as Element).closest?.(".spz-image-compose")) return;
          const { sources } = dropSources(e.dataTransfer);
          if (!sources.length) return;
          e.preventDefault();
          // After the block they are dropped on, or at the end.
          const id = (e.target as Element).closest?.("[data-block]")?.getAttribute("data-block");
          void placeFiles(sources, null, blocksRef.current.find((x) => x.id === id) ?? null);
        }}
        onMouseDown={(e) => {
          // A click under the last block writes on: into it, or on a new line.
          if (version) return;
          if (e.target !== e.currentTarget && !(e.target as Element).classList.contains("spz-doc-tail")) return;
          const tail = e.currentTarget.querySelector(".spz-doc-tail")?.getBoundingClientRect();
          if (!tail || e.clientY < tail.top) return;
          e.preventDefault();
          const list = blocksRef.current;
          const last = list.at(-1);
          if (last && TEXTUAL.has(last.type) && !textOf(last)) setCaret(refs.current.get(last.id)!, "end");
          else insertAfter(null, [{ id: blockId(), type: "text", text: "" }]);
        }}
      >
        {version && (
          <div className="spz-version-bar">
            {t("spazio.history.viewingVersion", { time: new Date(version.at).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" }) })}
            <button type="button" onClick={() => setVersion(null)}>
              {t("spazio.history.backToPage")}
            </button>
            <button
              type="button"
              className="is-primary"
              onClick={() => {
                // What is there now is kept first (the core), so this too can be undone.
                void client
                  .request({ method: "spazio.revert", id, revision: version.revision })
                  .then(() => store.refetch(id))
                  .then(() => setVersion(null))
                  .catch((e) => client.error.set(String(e).replace(/^Error: /, "")));
              }}
            >
              {t("spazio.action.restore")}
            </button>
          </div>
        )}
        {version && <VersionView client={client} version={version} />}
        <article
          className="spz-doc"
          hidden={!!version}
          onPaste={(e) => {
            // Photos and files pasted land here; Immagini's composer takes its own.
            if ((e.target as Element).closest?.(".spz-image-compose")) return;
            const sources = clipboardSources(e.clipboardData);
            if (sources.length) {
              e.preventDefault();
              const { b, empty } = caretBlock();
              return void placeFiles(sources, empty ? b : null, b);
            }
            pasteLines(e);
          }}
        >
          <div
            ref={titleRef}
            className="spz-doc-title"
            role="textbox"
            aria-label={t("spazio.page.titleAria")}
            contentEditable="plaintext-only"
            suppressContentEditableWarning
            data-placeholder={t("spazio.untitled")}
            onInput={(e) => {
              const value = (e.currentTarget.textContent ?? "").replace(/\n/g, " ");
              titlePending.current = value;
              setTitle(value);
              clearTimeout(titleTimer.current);
              titleTimer.current = setTimeout(flushTitle, 400);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || (e.key === "ArrowDown" && onLastLine(e.currentTarget))) {
                e.preventDefault();
                const first = blocksRef.current.find((b) => refs.current.has(b.id));
                if (first) setCaret(refs.current.get(first.id)!, 0);
              }
            }}
          >
          </div>
          <TitleSync el={titleRef} title={title} />
          <div className="spz-blocks">{(blocks ?? []).map(block)}</div>
          <div className="spz-doc-tail" />
        </article>
      </div>
      {history && server && (
        <HistoryPanel
          client={client}
          page={server}
          chosen={version?.revision ?? null}
          onChoose={setVersion}
          onClose={() => {
            setHistory(false);
            setVersion(null);
          }}
        />
      )}
      <PageOutline
        headings={headings}
        current={reading}
        onSelect={(i) => {
          const h = headings[i];
          chosen.current = i;
          setReading(i);
          scroller.current?.querySelector(`[data-block="${h?.id}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
        }}
      />
      {slash && (
        <SpMenu
          className="is-slash"
          width={340}
          maxHeight={394}
          at={{ x: slash.x, y: slash.y, flipY: slash.flipY }}
          active={slash.active}
          onActive={(n) => setSlash((s) => (s ? { ...s, active: n } : s))}
          onClose={() => setSlash(null)}
          items={
            slashEntries.length
              ? slashEntries.flatMap((entry, k): SpMenuItem[] => {
                  const item: SpMenuItem = { label: entry.label, icon: entry.icon, ...(entry.desc ? { desc: entry.desc } : {}), hint: "soon" in entry.action ? t("spazio.slash.comingSoon") : entry.hint, disabled: "soon" in entry.action, onSelect: () => void applySlash(entry) };
                  return !slash.query && slashEntries[k - 1]?.group !== entry.group ? [{ kind: "heading", label: entry.group }, item] : [item];
                })
              : [{ kind: "footer", content: t("spazio.slash.noResults") }]
          }
        />
      )}
      {handle && handleBlock && <SpMenu at={{ x: handle.x, y: handle.y }} width={236} items={handleItems(handleBlock)} onClose={() => setHandle(null)} />}
      {pageMenu && <SpMenu className="is-page" at={{ x: pageMenu.x, y: pageMenu.y }} width={260} maxHeight={412} items={pageItems()} onClose={() => setPageMenu(null)} />}
      {picker && <SpMenu at={{ x: picker.x, y: picker.y }} width={300} maxHeight={360} items={pickerItems.length ? pickerItems : [{ kind: "footer", content: t("spazio.picker.noOtherPages") }]} onClose={() => setPicker(null)} />}
    </div>
  );
}

/** The title stays as typed while it has the focus; from outside it follows the page. */
function TitleSync({ el, title }: { el: { current: HTMLDivElement | null }; title: string }) {
  useLayoutEffect(() => {
    const node = el.current;
    if (node && node.textContent !== title && document.activeElement !== node) node.textContent = title;
  }, [el, title]);
  return null;
}

/** A Tabella: cells edited in place, the first row its header; + adds a row or a column. */
function TableBlock({ block, onRows }: { block: SpazioBlock; onRows: (rows: string[][]) => void }) {
  const t = useT();
  const rows = block.rows?.length ? block.rows : [[""]];
  const width = Math.max(...rows.map((r) => r.length));
  const set = (r: number, c: number, value: string) => {
    if ((rows[r]?.[c] ?? "") === value) return;
    onRows(rows.map((row, i) => (i === r ? Array.from({ length: width }, (_, k) => (k === c ? value : row[k] ?? "")) : row)));
  };
  return (
    <div className="spz-table-wrap">
      <table className="spz-table">
        <tbody>
          {rows.map((row, r) => (
            <tr key={r} className={r === 0 ? "is-head" : ""}>
              {Array.from({ length: width }, (_, c) => (
                <td key={c}>
                  <Editable text={row[c] ?? ""} className="spz-cell" onText={() => {}} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), (e.currentTarget as HTMLElement).blur())} bind={(el) => el && (el.onblur = () => set(r, c, el.textContent ?? ""))} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="spz-table-tools">
        <button type="button" onClick={() => rows.length < 50 && onRows([...rows, Array.from({ length: width }, () => "")])}>{t("spazio.table.addRow")}</button>
        <button type="button" onClick={() => width < 20 && onRows(rows.map((row) => [...Array.from({ length: width }, (_, k) => row[k] ?? ""), ""]))}>{t("spazio.table.addColumn")}</button>
      </div>
    </div>
  );
}
