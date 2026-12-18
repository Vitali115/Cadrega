import type { HistoryChatEntry, HistoryContents, HistoryDisk, HistoryMapEntry, SemanticStatus } from "@cadrega/contracts";
import { semanticEngine } from "@cadrega/contracts";
import { formatNumber, t } from "../i18n";

/** A colour of the map: what produced a box, or who, or which part of the disk. CSS has the hues. */
export type MapTint = "tools" | "subagents" | "dialogue" | "thinking" | "other" | "claude" | "codex" | "grok" | "meta" | "antigravity" | "opencode" | "mistral" | "journal" | "records" | "parts" | "words" | "meaning";
export interface MapNode {
  name: string;
  /** A chat's title need not be unique. */
  id?: string;
  label?: string;
  messages?: number;
  last?: boolean;
  value: number;
  bytes: number;
  records: number;
  tint: MapTint;
  /** What search by meaning reads. */
  dialogue?: boolean;
  /** A fork that copied its parent. */
  copied?: boolean;
  note?: string;
  children?: MapNode[];
}
export type MapMeasure = "size" | "records";
export interface MapOptions {
  measure: MapMeasure;
  /** Count what old forks copied from their parents. */
  copies: boolean;
}
export const size = (bytes: number) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${bytes >= 1e7 ? Math.round(bytes / 1e6) : Number((bytes / 1e6).toFixed(1))} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
/** For the sentences still said in English only (the activity, the models' sheet): English digits. */
export const count = (value: number) => Math.round(value).toLocaleString("en-US");
/** A size in the language in use: «1,5 MB» in Italian, «1.5 MB» in English. */
export const localSize = (bytes: number) =>
  bytes >= 1e9
    ? `${formatNumber(bytes / 1e9, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB`
    : bytes >= 1e6
      ? `${bytes >= 1e7 ? formatNumber(Math.round(bytes / 1e6)) : formatNumber(Number((bytes / 1e6).toFixed(1)), { maximumFractionDigits: 1 })} MB`
      : `${formatNumber(Math.max(1, Math.round(bytes / 1e3)))} KB`;
/** A chat's project has this many squares before the rest count as one. */
const MAX_CHATS = 56;
const TOP_TINTS: Record<string, MapTint> = { Tools: "tools", Subagents: "subagents", Dialogue: "dialogue", Thinking: "thinking" };
const PROVIDER_TINTS: Record<string, MapTint> = { claude: "claude", codex: "codex", grok: "grok", meta: "meta", antigravity: "antigravity", opencode: "opencode", mistral: "mistral" };

const byValue = (a: MapNode, b: MapNode) => Number(!!a.last) - Number(!!b.last) || b.value - a.value;
/** What the core names in English, as the map says it: keys resolved when drawn, never at load. */
const LABELS: Record<string, string> = {
  Tools: "settings.history.tree.tools",
  Subagents: "settings.history.tree.subagents",
  Dialogue: "settings.history.tree.dialogue",
  Thinking: "settings.history.tree.thinking",
  Other: "settings.history.tree.other",
  You: "settings.history.tree.you",
  Agents: "settings.history.tree.agents",
  "Their answers": "settings.history.tree.theirAnswers",
  Journal: "settings.history.tree.journal",
  Records: "settings.history.tree.records",
  Parts: "settings.history.tree.parts",
  "Search by words": "settings.history.tree.searchByWords",
  "Everything else": "settings.history.tree.everythingElse",
  "Copied by old forks": "settings.history.tree.copiedByOldForks",
  "Your chats": "settings.history.tree.yourChats",
  "Its indexes": "settings.history.tree.itsIndexes",
  "Text of records": "settings.history.tree.textOfRecords",
  "Their indexes": "settings.history.tree.theirIndexes",
  "Parts of records": "settings.history.tree.partsOfRecords",
  "Word index": "settings.history.tree.wordIndex",
  "Turns, diffs and more": "settings.history.tree.turnsDiffs",
};
const DISK_NOTES: Record<string, string> = {
  "every event as it happened": "settings.history.tree.note.events",
  "to find events by chat and identity": "settings.history.tree.note.find",
  "what a chat shows": "settings.history.tree.note.shows",
  "each record's output, input and diff": "settings.history.tree.note.records",
};
function diskNote(text: string) {
  if (Object.hasOwn(DISK_NOTES, text)) return t(DISK_NOTES[text]!);
  const forks = /^(\d+) forks that copied their parent's events$/.exec(text);
  return forks ? t("settings.history.tree.note.forks", { count: forks[1]! }) : text;
}
function label(name: string) {
  if (Object.hasOwn(LABELS, name)) return t(LABELS[name]!);
  const others = /^(\d+) others$/.exec(name);
  return others ? t("settings.history.tree.others", { count: others[1]! }) : name;
}
const sum = (nodes: MapNode[], pick: (node: MapNode) => number) => nodes.reduce((total, node) => total + pick(node), 0);
const parent = (name: string, tint: MapTint, children: MapNode[], extra: Partial<MapNode> = {}): MapNode => ({
  name,
  tint,
  value: sum(children, (c) => c.value),
  bytes: sum(children, (c) => c.bytes),
  records: sum(children, (c) => c.records),
  children: children.sort(byValue),
  ...extra,
});
function entryNode(entry: HistoryMapEntry, tint: MapTint, dialogue: boolean, options: MapOptions): MapNode | null {
  const bytes = options.copies ? entry.bytes : entry.uniqueBytes;
  const records = options.copies ? entry.records : entry.uniqueRecords;
  const value = options.measure === "size" ? bytes : records;
  if (value <= 0) return null;
  const children = entry.children?.flatMap((child) => entryNode(child, tint, dialogue, options) ?? []);
  return {
    name: entry.name,
    label: label(entry.name),
    value,
    bytes,
    records,
    tint,
    dialogue,
    ...(children?.length ? { children: children.sort(byValue) } : {}),
  };
}
/** Every chat together, by what produced the text. */
export function contentsTree(contents: HistoryContents, options: MapOptions): MapNode {
  const children = contents.made.flatMap((entry) => entryNode(entry, TOP_TINTS[entry.name] ?? "other", entry.name === "Dialogue", options) ?? []);
  return parent(t("settings.history.tree.allChats"), "other", children);
}
function chatNode(chat: HistoryChatEntry, options: MapOptions): MapNode {
  const value = options.measure === "size" ? chat.bytes : chat.records;
  const pieces: [string, number, MapTint, boolean?][] = [
    ["Tools", chat.tools, "tools"],
    ["Subagents", chat.subagents, "subagents"],
    ["Dialogue", chat.dialogue, "dialogue", true],
    ["Thinking", chat.thinking, "thinking"],
  ];
  return {
    id: chat.id,
    name: chat.title,
    value,
    bytes: chat.bytes,
    records: chat.records,
    tint: PROVIDER_TINTS[chat.provider] ?? "other",
    copied: chat.copied,
    note: chat.copied ? t("settings.history.tree.forkCopy", { provider: chat.provider }) : chat.provider,
    // Only sizes are kept by kind for a single chat.
    ...(options.measure === "size"
      ? {
          children: pieces
            .filter(([, bytes]) => bytes > 0)
            .map(([name, bytes, tint, dialogue]) => ({ name, label: label(name), value: bytes, bytes, records: 0, tint, dialogue }))
            .sort(byValue),
        }
      : {}),
  };
}
/** Projects, then their chats, then what each chat holds. */
export function chatsTree(contents: HistoryContents, options: MapOptions): MapNode {
  const projects = new Map<string, MapNode[]>();
  const messages = new Map(contents.mosaic?.map((c) => [c.id, c.steps.length]));
  for (const chat of contents.perChat) {
    if (chat.copied && !options.copies) continue;
    const node = chatNode(chat, options);
    if (!node.value) continue;
    node.messages = messages.get(chat.id);
    (projects.get(chat.project) ?? projects.set(chat.project, []).get(chat.project)!).push(node);
  }
  const children = [...projects].map(([name, chats]) => {
    chats.sort(byValue);
    const rest = chats.splice(MAX_CHATS);
    if (rest.length)
      chats.push({
        name: rest.length === 1 ? t("settings.history.tree.oneMore") : t("settings.history.tree.more", { count: rest.length }),
        last: true,
        messages: sum(rest, (c) => c.messages ?? 0),
        value: sum(rest, (c) => c.value),
        bytes: sum(rest, (c) => c.bytes),
        records: sum(rest, (c) => c.records),
        tint: "other",
      });
    return parent(name, "other", chats, { messages: sum(chats, (c) => c.messages ?? 0) });
  });
  return parent(t("settings.history.tree.allChats"), "other", children);
}
/** The file's tables, and beside them what search by meaning keeps on disk. */
export function diskTree(disk: HistoryDisk, status: SemanticStatus | null): MapNode {
  const tints: Record<string, MapTint> = { Journal: "journal", Records: "records", Parts: "parts", "Search by words": "words" };
  const group = (name: string, parts: { name: string; bytes: number; note?: string }[], tint: MapTint) =>
    parent(
      label(name),
      tint,
      parts
        .filter((p) => p.bytes > 0)
        .map((p) => ({ name: label(p.name), value: p.bytes, bytes: p.bytes, records: 0, tint, ...(p.note ? { note: diskNote(p.note) } : {}) })),
    );
  const children = disk.groups.map((g) => group(g.name, g.parts, tints[g.name] ?? "other")).filter((g) => g.value > 0);
  const meaning = (status?.engines ?? []).flatMap((engine) => {
    const name = semanticEngine(engine.id)?.name ?? engine.id;
    return [
      ...(engine.modelBytes ? [{ name: t("settings.history.tree.model", { name }), bytes: engine.modelBytes, note: t("settings.history.tree.outsideDb") }] : []),
      ...(engine.indexBytes ? [{ name: t("settings.history.tree.vectors", { name }), bytes: engine.indexBytes, note: t("settings.history.tree.messages", { count: formatNumber(engine.indexed) }) }] : []),
    ];
  });
  if (meaning.length) children.push(group(t("settings.history.tree.meaning"), meaning, "meaning"));
  return parent(t("settings.history.tree.thisComputer"), "other", children);
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** Squarified layout: rows of boxes kept as close to square as the space allows. */
export function squarify<T extends { value: number }>(nodes: readonly T[], rect: Rect): (Rect & { node: T })[] {
  const total = nodes.reduce((all, node) => all + node.value, 0);
  if (!total || rect.w <= 0 || rect.h <= 0) return [];
  const scale = (rect.w * rect.h) / total;
  const items = nodes.filter((node) => node.value > 0).map((node) => ({ node, area: node.value * scale }));
  const out: (Rect & { node: T })[] = [];
  let { x, y, w, h } = rect;
  let row: typeof items = [];
  const worst = (candidate: typeof items, side: number) => {
    let all = 0,
      most = 0,
      least = Infinity;
    for (const item of candidate) {
      all += item.area;
      most = Math.max(most, item.area);
      least = Math.min(least, item.area);
    }
    return Math.max((side * side * most) / (all * all), (all * all) / (side * side * least));
  };
  const place = () => {
    const all = row.reduce((t, item) => t + item.area, 0);
    if (w >= h) {
      const across = all / h;
      let down = y;
      for (const item of row) {
        const tall = item.area / across;
        out.push({ node: item.node, x, y: down, w: across, h: tall });
        down += tall;
      }
      x += across;
      w -= across;
    } else {
      const tall = all / w;
      let along = x;
      for (const item of row) {
        const across = item.area / tall;
        out.push({ node: item.node, x: along, y, w: across, h: tall });
        along += across;
      }
      y += tall;
      h -= tall;
    }
    row = [];
  };
  for (let i = 0; i < items.length; ) {
    const side = Math.min(w, h);
    if (!row.length || worst([...row, items[i]!], side) <= worst(row, side)) row.push(items[i++]!);
    else place();
  }
  if (row.length) place();
  return out;
}
/** Keep a remainder last. Try at most 5! orders, leaving large regions in place. */
export function bestSquarify<T extends { value: number; last?: boolean }>(nodes: readonly T[], rect: Rect, cost: (box: Rect & { node: T }) => number) {
  const last = nodes.filter((node) => node.last);
  const sorted = nodes.filter((node) => !node.last).sort((a, b) => b.value - a.value);
  const split = Math.max(1, sorted.length - 5);
  const fixed = sorted.slice(0, split),
    tail = sorted.slice(split);
  let score = Infinity;
  let best: (Rect & { node: T })[] = [];
  function tryOrder(at: number) {
    if (at === tail.length) {
      const boxes = squarify([...fixed, ...tail, ...last], rect);
      const next = boxes.reduce((sum, box) => sum + cost(box), 0);
      if (next < score) {
        best = boxes;
        score = next;
      }
      return;
    }
    for (let i = at; i < tail.length; i++) {
      [tail[i], tail[at]] = [tail[at]!, tail[i]!];
      tryOrder(at + 1);
      [tail[i], tail[at]] = [tail[at]!, tail[i]!];
    }
  }
  tryOrder(0);
  return best;
}

export type TextWidth = (text: string, px: number, weight: number) => number;
export const estimateText: TextWidth = (text, px) => text.length * px * 0.56;
export function wrapFit(text: string, room: number, max: number, measure: (text: string) => number) {
  const lines: string[] = [];
  for (const word of text.trim().split(/\s+/)) {
    const prev = lines.at(-1);
    if (prev && measure(`${prev} ${word}`) <= room) lines[lines.length - 1] += ` ${word}`;
    else if (lines.length < max && measure(word) <= room) lines.push(word);
    else return null;
  }
  return lines;
}

/** The direction matters more than a slightly closer diagonal. */
export function nearest(items: readonly Rect[], index: number, key: string) {
  const current = items[index];
  if (!current) return items.length ? 0 : -1;
  let score = Infinity,
    next = index;
  items.forEach((rect, i) => {
    const dx = rect.x - current.x + (rect.w - current.w) / 2,
      dy = rect.y - current.y + (rect.h - current.h) / 2;
    const along = key === "ArrowRight" ? dx : key === "ArrowLeft" ? -dx : key === "ArrowUp" ? -dy : dy;
    const distance = along + 2.2 * Math.abs(key === "ArrowRight" || key === "ArrowLeft" ? dy : dx);
    if (along > 1 && distance < score) {
      score = distance;
      next = i;
    }
  });
  return next;
}

export interface MapBox extends Rect {
  node: MapNode;
  /** The box of the level shown it belongs to: what a click opens. */
  top: MapNode;
  /** Holds smaller boxes, under its own title. */
  holds: boolean;
  /** How strong its colour is: bigger boxes stand out. */
  weight: number;
}
const TITLE = 20;
const GAP = 1;
/** Two levels of a node, as a flat list of boxes in the order they are drawn. */
export function layoutBoxes(
  current: MapNode,
  width: number,
  height: number,
  { leavesInside = false, meter = estimateText }: { leavesInside?: boolean; meter?: TextWidth } = {},
): MapBox[] {
  const boxes: MapBox[] = [];
  const children = current.children ?? [];
  const need = new Map(children.map((node) => [node, meter(node.label ?? node.name, 11.5, 500) + 14]));
  const top = bestSquarify(children, { x: 0, y: 0, w: width, h: height }, ({ node, w, h }) => {
    const missing = need.get(node)! - w;
    return (missing > 0 ? 1000 + missing * 10 : 0) + (h < 24 ? 400 : 0) + Math.max(w / Math.max(1, h), h / Math.max(1, w));
  });
  for (const one of top) {
    const holds = !leavesInside && !!one.node.children?.length && one.w > 64 && one.h > 46;
    boxes.push({ ...inset(one), node: one.node, top: one.node, holds, weight: 0.42 });
    if (!holds) continue;
    for (const inner of squarify(one.node.children!, { x: one.x + 2, y: one.y + TITLE, w: one.w - 4, h: one.h - TITLE - 2 }))
      boxes.push({ ...inset(inner), node: inner.node, top: one.node, holds: false, weight: 0.22 + 0.38 * Math.sqrt(inner.node.value / (one.node.value || 1)) });
  }
  return boxes;
}
const inset = (rect: Rect): Rect => {
  const dx = Math.min(GAP, rect.w / 4),
    dy = Math.min(GAP, rect.h / 4);
  return { x: rect.x + dx, y: rect.y + dy, w: rect.w - 2 * dx, h: rect.h - 2 * dy };
};
