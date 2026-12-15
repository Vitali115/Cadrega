// The sidebar's sidebar-state.ts as the line had it at commit dc86d03db, for the way-back test of
// «Per dopo» (sidebar-later.test.ts, decision 2). Below these three lines, that file byte for byte, as
// `git show dc86d03db:packages/contracts/src/sidebar-state.ts` prints it. Never edited.
import { z } from "zod";

/**
 * The sidebar's arrangement: presentation only, never part of a conversation's
 * journal. Like the workspace (workspace-state.ts) the core holds it and every
 * page changes it with ops, which the core and the page apply with the same
 * reducer (docs/sidebar.md).
 */
const groupBy = z.enum(["project", "status", "date", "provider", "none"]),
  sortBy = z.enum(["updated", "created", "title"]),
  direction = z.enum(["desc", "asc"]),
  filter = z.enum(["all", "attention", "running", "done", "inactive", "pull-request"]);
export const sidebarViewSchema = z.object({
  groupBy: groupBy.default("project"),
  sortBy: sortBy.default("updated"),
  direction: direction.default("desc"),
  filter: filter.default("all"),
  metadata: z.boolean().default(true),
  emptyGroups: z.boolean().default(false),
  /**
   * «Per computer»: one outer group per paired Computer over whichever grouping is shown, in the
   * native shell's window (guscio-centrale.md §22). Absent is off. The web build reads it and
   * ignores it: it lists no other Computer. A boolean only: what names a Computer (its order, its
   * folds, its hiding) is the shell's own and never enters this document, which reaches paired Macs.
   */
  byComputer: z.boolean().optional(),
});
export type SidebarView = z.infer<typeof sidebarViewSchema>;
/** How narrow and how wide the person may drag the sidebar. */
export const SIDEBAR_WIDTH = { min: 240, max: 460 } as const;
/** The most chats pinned, and archived: past them the addition is refused (`sidebarOpRefusal`). */
export const SIDEBAR_PINS = 500;
export const SIDEBAR_ARCHIVED = 5000;
export const sidebarStateSchema = z.object({
  pinned: z.array(z.string().max(64)).max(SIDEBAR_PINS).default([]),
  projectOrder: z.array(z.string().max(4096)).max(500).default([]),
  collapsed: z.array(z.string().max(4096)).max(500).default([]),
  /** Chats moved out of the sidebar with "Archivia"; the search still finds them. */
  archived: z.array(z.string().max(64)).max(SIDEBAR_ARCHIVED).default([]),
  /** Where the Bots live: Codex's left rail, or a section of the sidebar. */
  bots: z.enum(["rail", "sidebar"]).default("rail"),
  /** Project folders kept at the head of the list ("Fissa progetto"). */
  pinnedProjects: z.array(z.string().max(4096)).max(500).default([]),
  /** Project folders taken out of the sidebar ("Rimuovi progetto"); their chats stay searchable. */
  hiddenProjects: z.array(z.string().max(4096)).max(500).default([]),
  view: sidebarViewSchema.default(() => sidebarViewSchema.parse({})),
  /** Independent of folder disclosures, so changing views preserves both. */
  collapsedGroups: z.array(z.string().max(4096)).max(500).default([]),
  /** How wide the sidebar was dragged (CSS px, the rail apart); absent, the stylesheet's. */
  width: z.number().int().min(SIDEBAR_WIDTH.min).max(SIDEBAR_WIDTH.max).optional(),
  /** The sidebar put away (⌘B); absent until it first is, when a narrow window starts without it. */
  hidden: z.boolean().optional(),
  /** The fork families shown open under their original, by the family's first chat. */
  openFamilies: z.array(z.string().max(64)).max(500).default([]),
});
export type SidebarState = z.infer<typeof sidebarStateSchema>;

const chat = z.string().min(1).max(64),
  folder = z.string().min(1).max(4096),
  folders = z.array(folder).max(500);
/** One change to the arrangement. Toggles travel as what they set: two pages
 * pinning the same chat at once leave it pinned. */
export const sidebarOpSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat.pin"), id: chat, pinned: z.boolean() }),
  /** "Archivia": out of the sidebar and of the pins; the search still finds it. */
  z.object({ type: z.literal("chat.archive"), id: chat, archived: z.boolean() }),
  /** A fork family's forks shown under its original, or folded into it; `id` is the family's first chat. */
  z.object({ type: z.literal("family.open"), id: chat, open: z.boolean() }),
  z.object({ type: z.literal("folder.collapse"), cwd: folder, collapsed: z.boolean() }),
  z.object({ type: z.literal("group.collapse"), id: folder, collapsed: z.boolean() }),
  /** Every folder's or group's disclosure at once; a list not given stays as it is. */
  z.object({ type: z.literal("collapsed.set"), collapsed: folders.optional(), collapsedGroups: folders.optional() }),
  /** "Visualizza tutto": every folder and group open, and no filter. */
  z.object({ type: z.literal("groups.expand") }),
  z.object({ type: z.literal("projects.order"), order: folders }),
  /** "Fissa progetto": the folder heads the list until it is unpinned. */
  z.object({ type: z.literal("project.pin"), cwd: folder, pinned: z.boolean() }),
  /** "Rimuovi progetto", and the folder back with a chat opened or started in it. */
  z.object({ type: z.literal("project.hide"), cwd: folder, hidden: z.boolean() }),
  /** The fields of the view given; the others stay. */
  z.object({
    type: z.literal("view.set"),
    view: z.object({
      groupBy: groupBy.optional(),
      sortBy: sortBy.optional(),
      direction: direction.optional(),
      filter: filter.optional(),
      metadata: z.boolean().optional(),
      emptyGroups: z.boolean().optional(),
      byComputer: z.boolean().optional(),
    }),
  }),
  /** The view as it starts, every group open; pins, archive and Bots stay. */
  z.object({ type: z.literal("view.reset") }),
  z.object({ type: z.literal("bots.set"), bots: z.enum(["rail", "sidebar"]) }),
  z.object({ type: z.literal("width.set"), width: z.number() }),
  z.object({ type: z.literal("hidden.set"), hidden: z.boolean() }),
]);
export type SidebarOp = z.infer<typeof sidebarOpSchema>;

/**
 * Wire 4: what a window on another Computer may change of that Computer's arrangement, its row's
 * menu: exactly ONE op, a pin or an archive as an absolute value, and no other field (no `clientId`,
 * no `seq`). The core applies it with the reducer every page runs.
 */
const flagOpSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat.pin"), id: chat, pinned: z.boolean() }).strict(),
  z.object({ type: z.literal("chat.archive"), id: chat, archived: z.boolean() }).strict(),
]);
export const sidebarFlagApplySchema = z
  .object({ method: z.literal("sidebar.apply"), ops: z.tuple([flagOpSchema]) })
  .strict();

/** Why the reducer refuses a pin or an archive; the same words as the core's 409 (continuity.ts). */
export type SidebarRefusal = "pin_archived" | "pins_full" | "archived_full";

/**
 * Whether an op is refused on this arrangement, for every page and the core alike: a pin of an
 * archived chat, a pin past `SIDEBAR_PINS`, an archive past `SIDEBAR_ARCHIVED`. A value already there
 * is never refused (it changes nothing). A refused op leaves both flags as they were.
 */
export function sidebarOpRefusal(s: SidebarState, op: SidebarOp): SidebarRefusal | undefined {
  if (op.type === "chat.pin" && op.pinned && !s.pinned.includes(op.id)) {
    if (s.archived.includes(op.id)) return "pin_archived";
    if (s.pinned.length >= SIDEBAR_PINS) return "pins_full";
  }
  if (op.type === "chat.archive" && op.archived && !s.archived.includes(op.id) && s.archived.length >= SIDEBAR_ARCHIVED)
    return "archived_full";
  return undefined;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, i) => value === b[i]);

/** The arrangement after one op: the same object when the op changed nothing, or is refused. */
export function applySidebarOp(s: SidebarState, op: SidebarOp): SidebarState {
  if (sidebarOpRefusal(s, op)) return s;
  switch (op.type) {
    case "chat.pin":
      if (s.pinned.includes(op.id) === op.pinned) return s;
      return {
        ...s,
        pinned: op.pinned ? [op.id, ...s.pinned] : s.pinned.filter((p) => p !== op.id),
      };
    case "chat.archive":
      if (s.archived.includes(op.id) === op.archived) return s;
      return op.archived
        ? {
            ...s,
            archived: [op.id, ...s.archived],
            pinned: s.pinned.filter((p) => p !== op.id),
          }
        : { ...s, archived: s.archived.filter((a) => a !== op.id) };
    case "family.open":
      if (s.openFamilies.includes(op.id) === op.open) return s;
      return {
        ...s,
        openFamilies: op.open
          ? [...s.openFamilies, op.id]
          : s.openFamilies.filter((f) => f !== op.id),
      };
    case "folder.collapse":
      if (s.collapsed.includes(op.cwd) === op.collapsed) return s;
      return {
        ...s,
        collapsed: op.collapsed
          ? [...s.collapsed, op.cwd]
          : s.collapsed.filter((c) => c !== op.cwd),
      };
    case "group.collapse":
      if (s.collapsedGroups.includes(op.id) === op.collapsed) return s;
      return {
        ...s,
        collapsedGroups: op.collapsed
          ? [...s.collapsedGroups, op.id]
          : s.collapsedGroups.filter((g) => g !== op.id),
      };
    case "collapsed.set": {
      const collapsed = op.collapsed ?? s.collapsed,
        collapsedGroups = op.collapsedGroups ?? s.collapsedGroups;
      if (sameList(collapsed, s.collapsed) && sameList(collapsedGroups, s.collapsedGroups))
        return s;
      return { ...s, collapsed, collapsedGroups };
    }
    case "groups.expand":
      return {
        ...s,
        collapsed: [],
        collapsedGroups: [],
        view: { ...s.view, filter: "all" },
      };
    case "projects.order":
      return sameList(op.order, s.projectOrder) ? s : { ...s, projectOrder: op.order };
    case "project.pin":
      if (s.pinnedProjects.includes(op.cwd) === op.pinned) return s;
      return {
        ...s,
        pinnedProjects: op.pinned
          ? [op.cwd, ...s.pinnedProjects]
          : s.pinnedProjects.filter((p) => p !== op.cwd),
      };
    case "project.hide":
      // Its chats stay searchable; adding the folder again, or a new chat in it,
      // brings it back.
      if (!op.hidden)
        return s.hiddenProjects.includes(op.cwd)
          ? { ...s, hiddenProjects: s.hiddenProjects.filter((p) => p !== op.cwd) }
          : s;
      return {
        ...s,
        hiddenProjects: [op.cwd, ...s.hiddenProjects.filter((p) => p !== op.cwd)],
        pinnedProjects: s.pinnedProjects.filter((p) => p !== op.cwd),
      };
    case "view.set": {
      const given = Object.entries(op.view).filter(([, v]) => v !== undefined);
      if (given.every(([key, v]) => s.view[key as keyof SidebarView] === v)) return s;
      return { ...s, view: { ...s.view, ...Object.fromEntries(given) } };
    }
    case "view.reset":
      return { ...s, view: sidebarViewSchema.parse({}), collapsedGroups: [] };
    case "bots.set":
      return s.bots === op.bots ? s : { ...s, bots: op.bots };
    case "width.set": {
      const width = Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, Math.round(op.width)));
      return s.width === width ? s : { ...s, width };
    }
    case "hidden.set":
      return s.hidden === op.hidden ? s : { ...s, hidden: op.hidden };
  }
}

/** Two ops waiting to travel as one: a width dragged keeps the last. */
export const mergeSidebarOps = (a: SidebarOp, b: SidebarOp): SidebarOp | undefined =>
  a.type === b.type && (b.type === "width.set" || b.type === "hidden.set") ? b : undefined;
