import { t } from "./i18n";
import type { Asked, CatalogPulse, CatalogRow, Conversation, SidebarView } from "@cadrega/contracts";
import type { UnifiedComputerSnapshot, UnifiedSnapshot } from "../../../packages/contracts/src/unified-window";

/**
 * The host sidebar of the standalone one window over every paired Computer (Windows and Linux,
 * Wave 10), after the native shell's (apps/shell/src/sidebar/merged.rs): this machine's list as
 * it always was, and each paired Computer's chats and Bots from its catalog rows, in one list by
 * default or one group per Computer («Per computer», `view.byComputer`). Pure: no drawing, no
 * clock but the one given, no bridge.
 *
 * Identity is structural:
 * - every row is a chat of ONE Computer, its key a `MergedChatKey`, never a bare id: a local and a
 *   remote chat (or Bot) may share a raw id;
 * - a paired Computer's project folder is a group of its own, keyed `<pin>/project/<path>`, never a
 *   local folder with the same path;
 * - what changes this machine's arrangement (`SidebarOp`: pin, archive, hide, drag) is made from a
 *   local key only (`localId`, `localOp`); a paired Computer's row has none to give, and offers the
 *   window's own actions instead (show it here, in a window of its own, close its view).
 */

export type MergedChatKey = { computer: "here"; id: string } | { computer: "paired"; pin: string; id: string };
export type PairedChatKey = Extract<MergedChatKey, { computer: "paired" }>;

export const hereKey = (id: string): MergedChatKey => ({ computer: "here", id });
export const pairedKey = (pin: string, id: string): PairedChatKey => ({ computer: "paired", pin, id });
/** The key as one string (React keys, sets): `here:<id>` or `<pin>:<id>` (a pin is 43 characters, never «here»). */
export const keyText = (key: MergedChatKey) => (key.computer === "here" ? `here:${key.id}` : `${key.pin}:${key.id}`);
export const sameKey = (a: MergedChatKey, b: MergedChatKey) => keyText(a) === keyText(b);
/** The local id a `SidebarOp` may name, or null for another Computer's row. */
export const localId = (key: MergedChatKey): string | null => (key.computer === "here" ? key.id : null);
/** Runs a change of this machine's arrangement for a local row only; another Computer's row changes nothing. */
export function localOp<T>(key: MergedChatKey, op: (id: string) => T): T | undefined {
  const id = localId(key);
  return id === null ? undefined : op(id);
}

/** A folder's group key: this machine's its path, as always; a paired Computer's `<pin>/project/<path>`. */
export function folderKey(on: "here" | { pin: string }, cwd: string): string {
  return on === "here" ? cwd : `${on.pin}/project/${cwd}`;
}
/** A paired Computer's chats without a project (its Recents). */
export const recentsKey = (pin: string) => `${pin}/recents`;

const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

// ── A paired Computer's state ────────────────────────────────────────────────────────────────

export type ReachDot = "ok" | "connecting" | "off" | "unknown";
export interface ComputerReach {
  dot: ReachDot;
  /** A word or two, beside the dot. */
  label: string;
  /** Why it cannot be shown now; none when it can. */
  reason?: string;
}
/** A Computer's state in the sidebar's words: whether it can be shown, and why not when it cannot. */
export function computerReach(c: Pick<UnifiedComputerSnapshot, "name" | "reach" | "access" | "version" | "readable">): ComputerReach {
  if (c.access.state === "removed") return { dot: "off", label: t("sidebar.mergedSidebar.removedYou"), reason: t("sidebar.mergedSidebar.removedYouPairAgain", { name: c.name }) };
  if (c.access.state === "unreadable") return { dot: "off", label: t("sidebar.mergedSidebar.unreadablePairing"), reason: t("sidebar.mergedSidebar.cantReadThePairingWithPairAgain", { name: c.name }) };
  if (c.version.state === "other") {
    const update = c.version.olderSide === "here" ? t("sidebar.mergedSidebar.updateCadregaOnThisComputer") : c.version.olderSide === "there" ? t("sidebar.mergedSidebar.updateCadregaOn", { name: c.name }) : "";
    return { dot: "off", label: t("sidebar.mergedSidebar.differentProtocol"), reason: t("sidebar.mergedSidebar.opensWhenTheTwoVersionsMatch", { value: update ? ` ${update}` : "" }) };
  }
  if (c.reach.state === "unreachable") return { dot: "off", label: t("sidebar.mergedSidebar.unreachable"), reason: t("sidebar.mergedSidebar.isUnreachableRightNow", { name: c.name }) };
  const said: ComputerReach =
    c.reach.state === "reachable"
      ? { dot: "ok", label: c.reach.road === "direct" ? t("sidebar.mergedSidebar.sameNetwork") : c.reach.road === "bridge" ? t("sidebar.mergedSidebar.viaBridge") : t("chat.shared.reachable") }
      : c.reach.state === "connecting"
        ? { dot: "connecting", label: t("chat.shared.connecting") }
        : { dot: "unknown", label: t("sidebar.mergedSidebar.notCheckedYet") };
  return c.readable ? said : { ...said, dot: "off", reason: t("sidebar.mergedSidebar.cantBeOpenedHereRightNow", { name: c.name }) };
}

/** What the window says of a Computer's view while it is chosen. */
export function viewWords(c: Pick<UnifiedComputerSnapshot, "name" | "viewState" | "viewError">): string {
  switch (c.viewState) {
    case "starting":
      return t("sidebar.mergedSidebar.connectingTo", { name: c.name });
    case "error":
      return c.viewError?.trim() || t("sidebar.mergedSidebar.theViewOfClosed", { name: c.name });
    case "ready":
      return c.name;
    default:
      return t("sidebar.mergedSidebar.isntOpenInThisWindow", { name: c.name });
  }
}
/** A view that runs (its client started or its page shown): «Chiudi vista» has something to close. */
export const viewRunning = (c: Pick<UnifiedComputerSnapshot, "viewState">) => c.viewState === "starting" || c.viewState === "ready";

// ── Rows ─────────────────────────────────────────────────────────────────────────────────────

/** A remote row's state as the sidebar leads with it. */
export type RemoteTone = "waiting" | "running" | "resting" | "unread" | "idle";
export const TONE_WORDS: Record<RemoteTone, string> = {
  get waiting() { return t("chat.shared.needsInput"); },
  get running() { return t("chat.shared.running"); },
  get resting() { return t("chat.shared.running"); },
  get unread() { return t("sidebar.mergedSidebar.unread"); },
  idle: "",
};

interface RemoteCommon {
  key: PairedChatKey;
  /** `keyText(key)`. */
  text: string;
  pin: string;
  computer: string;
  id: string;
  waiting: boolean;
  asked?: Asked;
  running: boolean;
  unread: boolean;
  tone: RemoteTone;
  /** It may be shown (its Computer readable); otherwise drawn muted and no button. */
  readable: boolean;
  /** Its catalog is live (not a saved copy until the live baseline). */
  live: boolean;
  /** It is the row the window shows now (its Computer chosen, its page saying this chat). */
  active: boolean;
  updatedAt: number;
}
export interface RemoteChatRow extends RemoteCommon {
  title: string;
  cwd: string;
  folder: string;
  projectless: boolean;
  provider: string;
  fork: boolean;
}
export interface RemoteBot extends RemoteCommon {
  name: string;
  /** Its second line: what it last said, its label otherwise. */
  line: string;
  shape?: string;
  color?: string;
  group: boolean;
  pulse?: CatalogPulse;
  /** A minimal record for the avatar's state (bots/botState.ts `avatarStateOf`). */
  state: string;
  runId?: string;
}

function common(c: UnifiedComputerSnapshot, row: CatalogRow, snap: UnifiedSnapshot | null): RemoteCommon {
  const key = pairedKey(c.pin, row.id);
  const asked = c.asked[row.id] ?? (row.asked ? { since: row.asked.since, permission: !!row.asked.permission } : undefined);
  const waiting = row.waiting || c.waitingIds.includes(row.id) || !!asked;
  const running = !!row.runId;
  const unread = row.outcome !== undefined && row.seen !== undefined ? row.outcome > row.seen : !!row.preview && row.preview.at > (row.readAt ?? 0);
  const tone: RemoteTone = waiting ? "waiting" : running ? (row.silent ? "resting" : "running") : unread ? "unread" : "idle";
  const active = !!snap && snap.active.kind === "computer" && snap.active.pin === c.pin && c.selection?.chatId === row.id;
  return { key, text: keyText(key), pin: c.pin, computer: c.name, id: row.id, waiting, ...(asked ? { asked } : {}), running, unread, tone, readable: c.readable, live: c.live, active, updatedAt: row.updatedAt };
}
const isBotRow = (row: CatalogRow) => !!row.bot || !!row.group;
/** A row the list leaves out: archived, its project hidden on its Computer, or a chat Orchestra started and gathered under its starter. */
const leftOut = (row: CatalogRow) => !!(row.jobOrigin && row.jobInOrchestra) || !!row.archived || !!row.hidden || (!!row.orchestra && !row.orchestra.shown);

/** A paired Computer's chats as rows of the host sidebar (its Bots apart: `remoteBots`). */
export function remoteChats(c: UnifiedComputerSnapshot, snap: UnifiedSnapshot | null = null): RemoteChatRow[] {
  const out: RemoteChatRow[] = [];
  for (const row of c.rows) {
    if (isBotRow(row) || leftOut(row)) continue;
    const cwd = row.projectCwd ?? row.cwd;
    out.push({
      ...common(c, row, snap),
      title: row.title || t("chat.shared.newChat"),
      cwd,
      folder: row.projectless ? recentsKey(c.pin) : folderKey({ pin: c.pin }, cwd),
      projectless: !!row.projectless,
      provider: row.runningProvider ?? row.provider,
      fork: !!row.forkRoot && row.forkRoot !== row.id,
    });
  }
  return out;
}

/** A paired Computer's Bots (and groups between Bots), with their face, their work and what waits. */
export function remoteBots(c: UnifiedComputerSnapshot, snap: UnifiedSnapshot | null = null): RemoteBot[] {
  const out: RemoteBot[] = [];
  for (const row of c.rows) {
    if (!isBotRow(row) || row.archived) continue;
    const name = row.bot?.name || row.title || "Bot";
    const said = row.preview?.text?.replace(/\s+/g, " ").trim();
    out.push({
      ...common(c, row, snap),
      name,
      line: said || (row.waiting ? t("sidebar.mergedSidebar.waitingForYou") : row.bot?.label || ""),
      ...(row.bot?.shape ? { shape: row.bot.shape } : {}),
      ...(row.bot?.color ? { color: row.bot.color } : {}),
      group: !!row.group,
      ...(c.pulses?.[row.id] ? { pulse: c.pulses[row.id] } : {}),
      state: row.waiting ? "approval" : row.state,
      ...(row.runId ? { runId: row.runId } : {}),
    });
  }
  // Pinned on their Computer first, then by their last word.
  const pinned = new Set(c.rows.filter((r) => r.pinned).map((r) => r.id));
  return out.sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)) || b.updatedAt - a.updatedAt);
}

/** The local Bots as they always were, and every paired Computer's beside them, in the Computers' order. */
export function mergedBots(localBots: Conversation[], snap: UnifiedSnapshot | null | undefined): { local: Conversation[]; remote: RemoteBot[] } {
  if (!snap || !snap.enabled) return { local: localBots, remote: [] };
  return { local: localBots, remote: snap.computers.flatMap((c) => remoteBots(c, snap)) };
}

// ── The list ─────────────────────────────────────────────────────────────────────────────────

export interface MergedGroup {
  key: string;
  label: string;
  /** The Computer's name, on a group of the unified list. */
  computer?: string;
  pin?: string;
  rows: RemoteChatRow[];
}
export interface MergedComputer {
  pin: string;
  name: string;
  machine?: string;
  reach: ComputerReach;
  readable: boolean;
  live: boolean;
  viewState: UnifiedComputerSnapshot["viewState"];
  /** The window shows it now. */
  shown: boolean;
  /** Its view runs: «Apri in nuova finestra» and «Chiudi vista» are offered. */
  running: boolean;
  groups: MergedGroup[];
  /** Rows listed in its groups. */
  count: number;
  /** Its chats that wait for the person. */
  waiting: number;
}
export interface MergedSidebar {
  /** The window lists other Computers at all. */
  on: boolean;
  byComputer: boolean;
  /** The unified list's groups of the paired Computers, after this machine's list. */
  groups: MergedGroup[];
  /** «Per computer»: each paired Computer, after this machine. */
  computers: MergedComputer[];
  /** The row the window shows, as a key's text; null on this machine's pages. */
  active: string | null;
}
export const MERGED_OFF: MergedSidebar = { on: false, byComputer: false, groups: [], computers: [], active: null };

type ViewLike = Pick<SidebarView, "groupBy" | "filter" | "sortBy" | "direction"> & { byComputer?: boolean };

/** The sidebar's filter over remote rows (no pull requests come from afar). */
export function passesFilter(row: RemoteChatRow, filter: SidebarView["filter"]): boolean {
  switch (filter) {
    case "attention":
      return row.waiting;
    case "running":
      return row.running && !row.waiting;
    case "done":
      return row.unread && !row.running && !row.waiting;
    case "inactive":
      return !row.running && !row.waiting && !row.unread;
    case "pull-request":
      return false;
    default:
      return true;
  }
}
function sortRows(rows: RemoteChatRow[], view: ViewLike): RemoteChatRow[] {
  const sign = view.direction === "asc" ? -1 : 1;
  return rows.sort((a, b) => (view.sortBy === "title" ? -sign * a.title.localeCompare(b.title) : sign * (b.updatedAt - a.updatedAt)));
}
const STATUS_GROUPS: { id: RemoteTone | "rest"; label: string; has: (r: RemoteChatRow) => boolean }[] = [
  { id: "waiting", get label() { return t("chat.shared.needsInput"); }, has: (r) => r.waiting },
  { id: "running", get label() { return t("chat.shared.running"); }, has: (r) => !r.waiting && r.running },
  { id: "rest", get label() { return t("sidebar.mergedSidebar.recents"); }, has: (r) => !r.waiting && !r.running },
];

/** Groups of rows of one scope (a Computer, or all of them in the unified list), by the view's grouping. */
function groupRows(scope: string, rows: RemoteChatRow[], view: ViewLike, computers: Map<string, UnifiedComputerSnapshot>, named: boolean): MergedGroup[] {
  if (view.groupBy === "project") {
    const byFolder = new Map<string, RemoteChatRow[]>();
    for (const row of rows) byFolder.get(row.folder)?.push(row) ?? byFolder.set(row.folder, [row]);
    const groups = [...byFolder.entries()].map(([key, list]): MergedGroup & { order: number; recent: number } => {
      const first = list[0]!,
        computer = computers.get(first.pin);
      // The owner's order of its projects (its catalog's block), the folders it does not list by recency after.
      const index = first.projectless ? -1 : (computer?.projects?.items.findIndex((p) => p.cwd === first.cwd) ?? -1);
      return {
        key,
        label: first.projectless ? "Recents" : lastPart(first.cwd),
        ...(named ? { computer: first.computer } : {}),
        pin: first.pin,
        rows: sortRows(list, view),
        order: first.projectless ? Number.MAX_SAFE_INTEGER : index < 0 ? Number.MAX_SAFE_INTEGER - 1 : index,
        recent: Math.max(...list.map((r) => r.updatedAt)),
      };
    });
    return groups
      .sort((a, b) => a.order - b.order || b.recent - a.recent)
      .map(({ order: _order, recent: _recent, ...group }) => group);
  }
  return STATUS_GROUPS.flatMap(({ id, label, has }) => {
    const list = rows.filter(has);
    return list.length ? [{ key: `${scope}/status/${id}`, label, rows: sortRows(list, view) }] : [];
  });
}

/**
 * The host sidebar's part of the paired Computers: off (`MERGED_OFF`) where the window lists none
 * (no one window, or no pairing); otherwise the unified list's groups, or one section per Computer.
 */
export function mergedSidebar(snap: UnifiedSnapshot | null | undefined, view: ViewLike): MergedSidebar {
  if (!snap || !snap.enabled || !snap.computers.length) return MERGED_OFF;
  const computers = new Map(snap.computers.map((c) => [c.pin, c]));
  const rowsOf = (c: UnifiedComputerSnapshot) => remoteChats(c, snap).filter((r) => passesFilter(r, view.filter));
  const activeComputer = snap.active.kind === "computer" ? computers.get(snap.active.pin) : undefined;
  const active = activeComputer?.selection?.chatId ? keyText(pairedKey(activeComputer.pin, activeComputer.selection.chatId)) : null;
  if (view.byComputer) {
    return {
      on: true,
      byComputer: true,
      groups: [],
      active,
      computers: snap.computers.map((c) => {
        const rows = rowsOf(c);
        return {
          pin: c.pin,
          name: c.name,
          ...(c.machine ? { machine: c.machine } : {}),
          reach: computerReach(c),
          readable: c.readable,
          live: c.live,
          viewState: c.viewState,
          shown: snap.active.kind === "computer" && snap.active.pin === c.pin,
          running: viewRunning(c),
          groups: groupRows(c.pin, rows, view, computers, false),
          count: rows.length,
          waiting: rows.filter((r) => r.waiting).length,
        };
      }),
    };
  }
  const rows = snap.computers.flatMap(rowsOf);
  return { on: true, byComputer: false, groups: groupRows("paired", rows, view, computers, true), computers: [], active };
}
