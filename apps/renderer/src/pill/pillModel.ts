import type { Approval, Conversation, OrchestraAsk } from "@cadrega/contracts";
import { endedBadly, finished, splitLevel, type Cuts, type OrchestraNode } from "../orchestraTree";

/**
 * What the pill shows (docs/voice.md, «Pill»), without its drawing: a card for each chat the
 * person started that is at work, waits for them, or has news, and under it the chats its agent
 * started (Orchestra, docs/orchestra.md), never as cards of their own. A tree reads as one piece
 * of work: its card is at work while any chat of it is, and waits for the person while one of
 * them asks, or the work's budget or its tree is used up.
 */

export type Kind = "running" | "waiting" | "failed" | "done";

export interface PillCard {
  c: Conversation;
  kind: Kind;
  /** Its own question or permission, when it asks one itself. */
  approval?: Approval;
  /** The chats its agent started, at any depth, as the conversations say them. */
  started: Conversation[];
  /** How many of those are at work now (running, asking, stopping). */
  atWork: number;
  /** What the chats of its tree ask the person, the oldest first (`orchestraAsks`). */
  asks: OrchestraAsk[];
  /** When anything of it last changed: its own time, or its tree's. */
  at: number;
}

/** Codex's card life: blocked an hour, waiting a day, done a week. */
export const EXPIRY = { failed: 3_600_000, waiting: 86_400_000, done: 7 * 86_400_000 };

const working = (c: Conversation) => c.state === "running" || c.state === "cancelling" || c.state === "approval";

/** A chat started under another that has a card (not a Bot's, not a group's): it shows inside that card. */
export const nested = (c: Conversation, byId: ReadonlyMap<string, Conversation>) => {
  const root = c.orchestra?.root;
  const starter = root && root !== c.id ? byId.get(root) : undefined;
  return !!starter && !starter.bot && !starter.group;
};

/**
 * The cards, the ones that wait for the person first, then the most recent. A card is news: what
 * ran or finished while the pill was on (`since`); one closed with × comes back only when its
 * work changes again (`dismissed`, by its time then).
 */
export function pillCards({
  conversations,
  approvals,
  since,
  dismissed = {},
  now = Date.now(),
}: {
  conversations: readonly Conversation[];
  approvals: readonly Approval[];
  since: number;
  dismissed?: Readonly<Record<string, number>>;
  now?: number;
}): PillCard[] {
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const trees = new Map<string, Conversation[]>();
  for (const c of conversations) {
    const root = c.orchestra?.root;
    if (root && root !== c.id) trees.set(root, [...(trees.get(root) ?? []), c]);
  }
  // Each chat's first approval, read once: looked up for every chat of the catalogue at every push.
  const approvalOf = new Map<string, Approval>();
  for (const a of approvals) if (!approvalOf.has(a.conversationId)) approvalOf.set(a.conversationId, a);
  const out: PillCard[] = [];
  for (const c of conversations) {
    if (c.bot || c.group || nested(c, byId)) continue;
    const started = (trees.get(c.id) ?? []).sort((a, b) => (a.createdAt ?? a.updatedAt) - (b.createdAt ?? b.updatedAt));
    const approval = approvalOf.get(c.id);
    const asks = c.orchestraAsks ?? [];
    const atWork = started.filter(working).length;
    const asking = !!approval || c.state === "approval" || asks.length > 0 || !!c.orchestraOver || !!c.orchestraFull;
    const kind: Kind | null = asking
      ? "waiting"
      : c.state === "running" || c.state === "cancelling" || atWork > 0
        ? "running"
        : c.state === "failed"
          ? "failed"
          : c.state === "completed" || c.state === "interrupted" || (started.length > 0 && c.state === "idle")
            ? "done"
            : null;
    if (!kind) continue;
    const at = Math.max(c.updatedAt, ...started.map((s) => s.updatedAt));
    if (kind !== "running" && kind !== "waiting" && at < since) continue;
    if ((dismissed[c.id] ?? 0) >= at) continue;
    if (kind !== "running" && now - at > (kind === "failed" ? EXPIRY.failed : kind === "waiting" ? EXPIRY.waiting : EXPIRY.done)) continue;
    out.push({ c, kind, approval, started, atWork, asks, at });
  }
  // Ties by id: a card never moves for a change that leaves its time (Sol's reading, 27 Nov: two
  // cards of the same time swapped places when one fell silent, its record pushed again).
  return out.sort((a, b) => Number(b.kind === "waiting") - Number(a.kind === "waiting") || b.at - a.at || (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0));
}

/** A line of a card's tree, in D's order: a chat at its depth, or a fold. */
export type PillRow =
  | { kind: "chat"; node: OrchestraNode; depth: number }
  | { kind: "done"; nodes: OrchestraNode[]; depth: number; key: string }
  | { kind: "more"; nodes: OrchestraNode[]; depth: 0 };

/**
 * A card's tree as lines, the way the design «D» files a level: the active, each with the level
 * under it, then what ended badly and is still news, then «N finite» folded where they live. A
 * chat «Per te» holds is drawn there, not here; its own chats keep their place. A small session
 * reads whole: past `cap` chats at work in sight (and one more, which a fold would only replace),
 * the first level's other active branches fold as one line, «altre N al lavoro», which the person
 * opens (`open`). What ended badly is never folded with them. Pure: the pill and its tests use it.
 */
export function pillRows(nodes: OrchestraNode[], { cuts, inForYou = new Set(), cap = 3, open = false }: { cuts: Cuts; inForYou?: ReadonlySet<string>; cap?: number; open?: boolean }): PillRow[] {
  const branch = (n: OrchestraNode, depth: number): PillRow[] => {
    const shown = !inForYou.has(n.chat.id);
    return [...(shown ? [{ kind: "chat" as const, node: n, depth }] : []), ...(n.children.length ? level(n.children, shown ? depth + 1 : depth, n.chat.id) : [])];
  };
  const level = (list: OrchestraNode[], depth: number, key: string): PillRow[] => {
    const { active, bad, done } = splitLevel(list, cuts);
    const folded = done.filter((n) => !inForYou.has(n.chat.id));
    return [...[...active, ...bad].flatMap((n) => branch(n, depth)), ...(folded.length ? [{ kind: "done" as const, nodes: folded, depth, key }] : [])];
  };
  const { active, bad, done } = splitLevel(nodes, cuts);
  const groups = active.map((n) => ({ node: n, rows: branch(n, 0) }));
  const chats = (rows: PillRow[]) => rows.filter((r) => r.kind === "chat").length;
  const total = groups.reduce((sum, g) => sum + chats(g.rows), 0);
  const rows: PillRow[] = [];
  const rest: OrchestraNode[] = [];
  let used = 0;
  for (const g of groups) {
    const size = chats(g.rows);
    if (!open && total > cap + 1 && (rest.length || (rows.length && used + size > cap))) rest.push(g.node);
    else {
      rows.push(...g.rows);
      used += size;
    }
  }
  if (rest.length) rows.push({ kind: "more", nodes: rest, depth: 0 });
  rows.push(...bad.flatMap((n) => branch(n, 0)));
  const folded = done.filter((n) => !inForYou.has(n.chat.id));
  if (folded.length) rows.push({ kind: "done", nodes: folded, depth: 0, key: "root" });
  return rows;
}

/** Whether anything of a card's tree still works: its marks move only then. */
export const treeWorks = (nodes: OrchestraNode[], cuts: Cuts) =>
  nodes.some((n) => !finished(n, cuts) && !endedBadly(n, cuts));

// The rule for a «Consenti» outside the chat lives in consent.ts, shared with the island.
export { CONSENT_ARM_MS, INLINE_REQUEST, consentShown, consentShownNow, fullRequest } from "./consent";
