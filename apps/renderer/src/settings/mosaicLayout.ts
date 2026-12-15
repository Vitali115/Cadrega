import type { HistoryMosaicChat } from "@cadrega/contracts";
import { formatNumber } from "../i18n";
import { bestSquarify, estimateText, squarify, type Rect, type TextWidth } from "./historyTree";

/** A chat with its messages' places in the history, oldest first. */
export interface MosaicChat {
  id: string;
  title: string;
  project: string;
  provider: string;
  ords: number[];
}
export function decodeMosaic(chats: readonly HistoryMosaicChat[]): MosaicChat[] {
  return chats.map(({ steps, ...chat }) => {
    let ord = 0;
    return { ...chat, ords: steps.map((step) => (ord += step)) };
  });
}
/** How many of these sorted places the index has reached. */
export function reached(ords: ArrayLike<number>, cursor: number) {
  let low = 0,
    high = ords.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ords[middle]! <= cursor) low = middle + 1;
    else high = middle;
  }
  return low;
}
/** The chats whole in the index, and the rest. */
export function tally(chats: readonly MosaicChat[], total: number, cursor: number | null) {
  const vector = cursor === null ? 0 : chats.filter((chat) => chat.ords.at(-1)! <= cursor).length;
  return { vector, history: Math.max(0, total - vector) };
}

const PITCH = 3,
  REGION_GAP = 3,
  HEADER = 7,
  MIN_CELLS = 30;
export interface MosaicRun {
  chat: MosaicChat;
  /** A continuous span of cells, exclusive at the end. */
  from: number;
  to: number;
}
export interface MosaicTile extends Rect {
  project: string;
  kind: "chat" | "group";
  chat?: MosaicChat;
  runs: MosaicRun[];
  size: number;
  /** Integer coordinates in the grid, before scaling to device pixels. */
  cx: number;
  cy: number;
  cw: number;
  ch: number;
}
export interface MosaicLayout {
  tiles: MosaicTile[];
  heads: (Rect & { name: string; count: number; label: boolean })[];
  pitch: number;
  side: number;
  ox: number;
  oy: number;
  dpr: number;
  width: number;
  height: number;
}

/** Round edges, never lengths: adjacent regions share the same boundary. */
function snap<T>({ x, y, w, h, node }: Rect & { node: T }) {
  const x0 = Math.round(x),
    y0 = Math.round(y);
  return { x: x0, y: y0, w: Math.round(x + w) - x0, h: Math.round(y + h) - y0, node };
}

function tilesFor(chats: MosaicChat[], inner: Rect, limit: number) {
  const sorted = [...chats].sort((a, b) => b.ords.length - a.ords.length);
  const total = sorted.reduce((n, c) => n + c.ords.length, 0);
  const per = (inner.w * inner.h) / total;
  let keep = Math.min(sorted.length > limit ? limit - 1 : limit, sorted.length);
  while (keep && sorted[keep - 1]!.ords.length * per < MIN_CELLS) keep--;
  // The gaps can turn an apparently large enough chat into a sliver. Fold the
  // smallest into the remainder and place the row again until everything fits.
  for (; keep >= 0; keep--) {
    const nodes: { chat?: MosaicChat; value: number }[] = sorted.slice(0, keep).map((chat) => ({ chat, value: chat.ords.length }));
    if (keep < sorted.length) nodes.push({ value: total - nodes.reduce((sum, c) => sum + c.value, 0) });
    const placed = squarify(nodes, inner).map(snap);
    if (keep && placed.some(({ w, h }) => w < 4 || h < 4 || (w - 1) * (h - 1) < MIN_CELLS)) continue;
    return placed
      .filter((t) => t.w > 1 && t.h > 1)
      .map((t) => ({
        ...t,
        members: t.node.chat ? [t.node.chat] : sorted.slice(keep).sort((a, b) => a.ords[0]! - b.ords[0]!),
      }));
  }
  return [];
}

/** Reserve one cell per member when possible. Apportion the rest by cumulative
 * weight so rounding never overruns the tile or leaves its last cell empty. */
function runsFor(chats: MosaicChat[], cells: number, total: number) {
  let at = 0,
    weight = 0;
  const reserve = cells >= chats.length ? 1 : 0;
  return chats.map((chat, i) => {
    const from = at;
    weight += chat.ords.length;
    at = (i + 1) * reserve + Math.round(((cells - chats.length * reserve) * weight) / total);
    return { chat, from, to: at };
  });
}

export function layoutMosaic(
  chats: readonly MosaicChat[],
  width: number,
  height: number,
  dpr: number,
  project?: string,
  meter: TextWidth = estimateText,
): MosaicLayout {
  const W = Math.floor(width * dpr),
    H = Math.floor(height * dpr);
  const pitch = Math.max(3, Math.round(PITCH * dpr)),
    side = pitch - (dpr >= 1.5 ? 2 : 1);
  const cols = Math.floor(W / pitch),
    rows = Math.floor(H / pitch);
  const ox = Math.floor((W - cols * pitch) / 2),
    oy = Math.floor((H - rows * pitch) / 2);
  const layout: MosaicLayout = { tiles: [], heads: [], pitch, side, ox, oy, dpr, width: W, height: H };
  if (!cols || !rows) return layout;
  const groups = new Map<string, MosaicChat[]>();
  for (const chat of chats) {
    if (!chat.ords.length || (project !== undefined && chat.project !== project)) continue;
    const group = groups.get(chat.project);
    if (group) group.push(chat);
    else groups.set(chat.project, [chat]);
  }
  const projects = [...groups].map(([name, list]) => ({
    name,
    list,
    value: list.reduce((sum, c) => sum + c.ords.length, 0),
    need: ((meter(`${name}  ${formatNumber(list.length)}`, 12, 500) + 14) * dpr) / pitch,
  }));
  const inside = project !== undefined;
  const gap = inside ? 0 : REGION_GAP;
  const field = { x: 0, y: 0, w: cols + gap, h: rows + gap };
  // Give very small projects enough room to remain reachable. In a crowded
  // field omit the header before sacrificing the project's entire hit area.
  const header = inside || projects.length * 240 > cols * rows ? 0 : HEADER;
  const floor = Math.min(0.5 / Math.max(1, projects.length), ((header + gap + 8) * (gap + 9)) / (cols * rows));
  const total = projects.reduce((sum, p) => sum + p.value, 0);
  for (const group of projects) group.value = Math.max(group.value, floor * total);
  let regions = bestSquarify(projects, field, ({ node, w, h }) => {
    w -= gap;
    h -= gap + header;
    return (w < node.need ? 1000 + (node.need - w) * 10 : 0) + (h < 8 ? 1000 : 0) + Math.max(w / Math.max(1, h), h / Math.max(1, w));
  }).map(snap);
  if (regions.some((r) => r.h <= header + gap + 2 || r.w <= gap + 2)) {
    // Extremely uneven projects can leave a region thinner than one header.
    const across = Math.min(projects.length, Math.ceil(Math.sqrt((projects.length * cols) / rows)));
    const down = Math.ceil(projects.length / across);
    regions = projects.map((node, i) => {
      const row = Math.floor(i / across),
        w = field.w / Math.min(across, projects.length - row * across),
        h = field.h / down;
      return snap({ node, w, h, x: w * (i % across), y: h * row });
    });
  }
  for (const { node, x, y, w, h } of regions) {
    if (!inside)
      layout.heads.push({
        name: node.name,
        count: node.list.length,
        label: !!header,
        x: (ox + x * pitch) / dpr,
        y: (oy + y * pitch) / dpr,
        w: ((w - gap) * pitch) / dpr,
        h: ((h - gap) * pitch) / dpr,
      });
    const inner = { x, y: y + header, w: w - gap + 1, h: h - gap - header + 1 };
    for (const t of tilesFor(node.list, inner, inside ? 120 : 56)) {
      const cw = t.w - 1,
        ch = t.h - 1;
      layout.tiles.push({
        kind: t.members.length === 1 ? "chat" : "group",
        chat: t.members.length === 1 ? t.members[0] : undefined,
        project: node.name,
        size: t.node.value,
        runs: runsFor(t.members, cw * ch, t.node.value),
        cx: t.x,
        cy: t.y,
        cw,
        ch,
        x: (ox + t.x * pitch) / dpr,
        y: (oy + t.y * pitch) / dpr,
        w: ((cw - 1) * pitch + side) / dpr,
        h: ((ch - 1) * pitch + side) / dpr,
      });
    }
  }
  return layout;
}

export function runAt(tile: MosaicTile, pitch: number, x: number, y: number) {
  const col = Math.max(0, Math.min(tile.cw - 1, Math.floor((x - tile.x) / pitch)));
  const row = Math.max(0, Math.min(tile.ch - 1, Math.floor((y - tile.y) / pitch)));
  return tile.runs.find((r) => row * tile.cw + col < r.to)?.chat;
}

export function litCells(run: MosaicRun, cursor: number) {
  return Math.round(((run.to - run.from) * reached(run.chat.ords, cursor)) / run.chat.ords.length);
}
