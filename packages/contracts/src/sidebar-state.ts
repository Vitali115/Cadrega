import { z } from "zod";
import type { Conversation } from "./index";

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
  /**
   * «Per dopo», the third view: shown when on, whatever `groupBy` says (docs/sidebar.md «Per
   * dopo»). A flag beside the grouping, never a value of it, so a build that does not know it
   * reads the document as it always has and shows the grouping kept under it. Absent is off.
   */
  later: z.boolean().optional(),
});
export type SidebarView = z.infer<typeof sidebarViewSchema>;
/** How narrow and how wide the person may drag the sidebar. */
export const SIDEBAR_WIDTH = { min: 240, max: 460 } as const;
/** The most chats pinned, and archived: past them the addition is refused (`sidebarOpRefusal`). */
export const SIDEBAR_PINS = 500;
export const SIDEBAR_ARCHIVED = 5000;
/** The most chats saved «Per dopo»: past it a save is refused (`later_full`). */
export const SIDEBAR_LATER = 500;
/** The longest note a saved chat carries, in UTF-16 units, on one line (`laterNote`). */
export const SIDEBAR_LATER_NOTE = 200;
/** The longest note an op may carry before `laterNote` makes it one line and cuts it. */
const LATER_NOTE_SENT = 1000;
/** A moment, in ms since the epoch, that JavaScript's `Date` can hold. */
const moment = z.number().finite().min(0).max(8.64e15);
/**
 * A chat saved «Per dopo» (docs/sidebar.md «Per dopo»): `at` when it was saved; `until`, when its
 * reminder («Ricordamelo») comes; `note`, the person's one line on why. Arrangement, like a pin:
 * it leaves when the person takes the chat up again (the core's exits), is taken away, or the chat
 * is archived.
 */
export const laterSchema = z.object({
  id: z.string().min(1).max(64),
  at: moment,
  until: moment.optional(),
  note: z.string().max(SIDEBAR_LATER_NOTE).optional(),
});
export type Later = z.infer<typeof laterSchema>;
/**
 * The saves as a document holds them (crates/sidebar `saved_later`), read leniently: the rest of
 * the arrangement never pays for them (a list this build cannot read whole, a later build's shape,
 * a hand edit). An entry that does not read is left out; a chat saved twice keeps its first entry,
 * the most recently saved (the list keeps those first); past `SIDEBAR_LATER` the oldest go. No list
 * is none: a document of before «Per dopo», or of an older Computer's core.
 */
export function savedLater(raw: unknown): Later[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(),
    out: Later[] = [];
  for (const entry of raw) {
    const read = laterSchema.safeParse(entry);
    if (!read.success || seen.has(read.data.id)) continue;
    seen.add(read.data.id);
    out.push(read.data);
    if (out.length === SIDEBAR_LATER) break;
  }
  return out;
}
export const sidebarStateSchema = z.object({
  pinned: z.array(z.string().max(64)).max(SIDEBAR_PINS).default([]),
  projectOrder: z.array(z.string().max(4096)).max(500).default([]),
  collapsed: z.array(z.string().max(4096)).max(500).default([]),
  /** Chats moved out of the sidebar with "Archivia"; the search still finds them. */
  archived: z.array(z.string().max(64)).max(SIDEBAR_ARCHIVED).default([]),
  /** Where the Bots live: Codex's left rail, or a section of the sidebar. */
  bots: z.enum(["rail", "sidebar"]).default("sidebar"),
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
  /** The chats saved «Per dopo», the most recently saved first, one entry a chat (`savedLater`). */
  later: z.unknown().default([]).transform(savedLater),
});
export type SidebarState = z.infer<typeof sidebarStateSchema>;
/**
 * A sidebar document as a page or a shell receives it from a core (`sidebar.get`, the sidebar
 * push), whatever that core's build (crates/core-client's `SidebarState` reads it the same way): with
 * this schema's defaults, so an older Computer's document (no `later`, no `view.later`) has no save
 * and no third view. One this build cannot read whole keeps what it holds as it came, its saves read
 * as they can.
 */
export function sidebarStateOf(raw: unknown): SidebarState {
  const read = sidebarStateSchema.safeParse(raw ?? {});
  if (read.success) return read.data;
  const doc = (raw !== null && typeof raw === "object" ? raw : {}) as Partial<SidebarState>;
  return { ...sidebarStateSchema.parse({}), ...doc, later: savedLater(doc.later) };
}

const chat = z.string().min(1).max(64),
  folder = z.string().min(1).max(4096),
  folders = z.array(folder).max(500);
/** One change to the arrangement. Toggles travel as what they set: two pages
 * pinning the same chat at once leave it pinned. */
export const sidebarOpSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat.pin"), id: chat, pinned: z.boolean() }),
  /** "Archivia": out of the sidebar and of the pins; the search still finds it. */
  z.object({ type: z.literal("chat.archive"), id: chat, archived: z.boolean() }),
  /** «Per dopo» and «Togli da Per dopo»: `at`, the moment of the save. */
  z.object({ type: z.literal("chat.later"), id: chat, later: z.boolean(), at: moment }),
  /**
   * «Ricordamelo»: the reminder at `until`, the chat saved at `at` if it is not; `null` takes the
   * time away and leaves the chat saved.
   */
  z.object({ type: z.literal("chat.remind"), id: chat, until: moment.nullable(), at: moment }),
  /** «Nota…»: a saved chat's one line (`laterNote`); empty takes it away. A chat not saved stays as it is. */
  z.object({ type: z.literal("chat.later.note"), id: chat, note: z.string().max(LATER_NOTE_SENT) }),
  /**
   * A reminder taken («Apri», «Fatto», or the chat taken up): the chat leaves «Per dopo» if its
   * reminder has come by `at`; one put off meanwhile stays.
   */
  z.object({ type: z.literal("chat.later.take"), id: chat, at: moment }),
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
      /** «Per dopo» on; a grouping given without it turns it off (`applySidebarOp`). */
      later: z.boolean().optional(),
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

/** Why the reducer refuses a pin, an archive or a save; the same words as the core's 409 (continuity.ts). */
export type SidebarRefusal = "pin_archived" | "pins_full" | "archived_full" | "later_archived" | "later_full";
/**
 * The person's words for a refused pin, archive or save «Per dopo», one copy for whoever says it: the
 * core's 409 (packages/core shared-documents.ts, and `later_unsaveable`, which only the engine can tell,
 * knowing the chat) and a page whose own reducer refuses the op before it is sent (sidebarState.ts).
 */
export const SIDEBAR_REFUSAL_WORDS: Readonly<Record<SidebarRefusal | "later_unsaveable", string>> = {
  pin_archived: "Questa chat è archiviata: ripristinala prima di fissarla.",
  pins_full: "Ci sono già 500 chat fissate: togline una prima di fissarne un'altra.",
  archived_full: "Ci sono già 5.000 chat archiviate: non se ne possono archiviare altre.",
  later_archived: "Questa chat è archiviata: ripristinala prima di salvarla per dopo.",
  later_full: "Ci sono già 500 chat salvate per dopo: togline una prima di salvarne un'altra.",
  later_unsaveable: "I Bot, i gruppi e le chat avviate da un agente e non mostrate nella sidebar non si salvano per dopo.",
};

/**
 * A chat an agent started that lives under its starter only, behind its Orchestra mark, not a row
 * of the sidebar (crates/core-client `is_hidden_started`): «Mostra nella sidebar» (`shown`) makes
 * it one. A fork the person makes of one is theirs (`orchestraWas`, no link): a row.
 */
export const isHiddenStarted = (c: Pick<Conversation, "orchestra">) => !!c.orchestra && !c.orchestra.shown;
/** Each document's archive as a set, made once a document (documents are never changed in place). */
const archivedSets = new WeakMap<SidebarState, ReadonlySet<string>>();
const archivedOf = (s: SidebarState) => {
  let set = archivedSets.get(s);
  if (!set) archivedSets.set(s, (set = new Set(s.archived)));
  return set;
};
/**
 * Why a chat cannot be saved «Per dopo», if it cannot (crates/sidebar `later_refusal_of`): a Bot, a
 * group or a chat an agent started that is no row is one «Per dopo» would never list
 * (`later_unsaveable`, refused by the core, which knows the chat); an archived one waits for its
 * restore (`later_archived`, refused by the reducer too). A project's hiding is no reason: a save is
 * an intention about the chat.
 */
export function laterRefusalOf(c: Pick<Conversation, "id" | "bot" | "group" | "orchestra">, s: SidebarState): "later_unsaveable" | "later_archived" | undefined {
  if (c.bot || c.group || isHiddenStarted(c)) return "later_unsaveable";
  return archivedOf(s).has(c.id) ? "later_archived" : undefined;
}
/**
 * «Can this chat be saved for later?» (crates/sidebar `can_save_later`): the one rule of the menus
 * that offer «Per dopo» and «Ricordamelo», and of what «Per dopo» lists, counts and says.
 */
export const canSaveLater = (c: Pick<Conversation, "id" | "bot" | "group" | "orchestra">, s: SidebarState) => laterRefusalOf(c, s) === undefined;

/** The saves of a document, none when it has no list (one taken raw from an older core). */
export const laterSaves = (s: SidebarState): readonly Later[] => s.later ?? [];
const saves = laterSaves;
/** The chat's entry in «Per dopo», if it is saved. */
export const laterOf = (s: SidebarState, id: string) => saves(s).find((l) => l.id === id);

/**
 * Whether an op is refused on this arrangement, for every page and the core alike: a pin of an
 * archived chat, a pin past `SIDEBAR_PINS`, an archive past `SIDEBAR_ARCHIVED`, a save of an
 * archived chat or past `SIDEBAR_LATER`. A value already there is never refused (it changes
 * nothing). A refused op leaves every flag as it was.
 */
export function sidebarOpRefusal(s: SidebarState, op: SidebarOp): SidebarRefusal | undefined {
  if (op.type === "chat.pin" && op.pinned && !s.pinned.includes(op.id)) {
    if (s.archived.includes(op.id)) return "pin_archived";
    if (s.pinned.length >= SIDEBAR_PINS) return "pins_full";
  }
  if (op.type === "chat.archive" && op.archived && !s.archived.includes(op.id) && s.archived.length >= SIDEBAR_ARCHIVED)
    return "archived_full";
  // A save of a chat not saved yet: «Per dopo», or «Ricordamelo» on a chat not saved.
  if (((op.type === "chat.later" && op.later) || op.type === "chat.remind") && !laterOf(s, op.id)) {
    if (s.archived.includes(op.id)) return "later_archived";
    if (saves(s).length >= SIDEBAR_LATER) return "later_full";
  }
  return undefined;
}

/** What separates words in a note, and what a note may not hold: control characters, spaces, line and paragraph breaks, the BOM. */
const NOTE_BREAKS = /[\p{Cc}\p{Zs}\p{Zl}\p{Zp}\uFEFF]+/gu;
/**
 * A note as the arrangement keeps it (crates/sidebar `later_note`): one line, its breaks and runs
 * of spaces one space, trimmed, well formed, at most `SIDEBAR_LATER_NOTE` UTF-16 units, cut
 * between characters. Empty means none.
 */
export function laterNote(text: string): string {
  // In Unicode mode a paired surrogate is one character: only lone halves match.
  const line = text.replace(/\p{Surrogate}/gu, "\uFFFD").replace(NOTE_BREAKS, " ").trim();
  let out = "";
  for (const ch of line) {
    if (out.length + ch.length > SIDEBAR_LATER_NOTE) break;
    out += ch;
  }
  return out.trimEnd();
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
            later: saves(s).filter((l) => l.id !== op.id),
          }
        : { ...s, archived: s.archived.filter((a) => a !== op.id) };
    case "chat.later": {
      const saved = laterOf(s, op.id);
      if (!!saved === op.later) return s;
      return { ...s, later: op.later ? [{ id: op.id, at: op.at }, ...saves(s)] : saves(s).filter((l) => l.id !== op.id) };
    }
    case "chat.remind": {
      const saved = laterOf(s, op.id);
      if (!saved) return { ...s, later: [{ id: op.id, at: op.at, ...(op.until === null ? {} : { until: op.until }) }, ...saves(s)] };
      if ((saved.until ?? null) === op.until) return s;
      const { until: _until, ...kept } = saved;
      return { ...s, later: saves(s).map((l) => (l.id === op.id ? (op.until === null ? kept : { ...kept, until: op.until }) : l)) };
    }
    case "chat.later.note": {
      const saved = laterOf(s, op.id);
      if (!saved) return s;
      const note = laterNote(op.note);
      if ((saved.note ?? "") === note) return s;
      const { note: _note, ...kept } = saved;
      return { ...s, later: saves(s).map((l) => (l.id === op.id ? (note ? { ...kept, note } : kept) : l)) };
    }
    case "chat.later.take": {
      const saved = laterOf(s, op.id);
      if (!saved || saved.until === undefined || saved.until > op.at) return s;
      return { ...s, later: saves(s).filter((l) => l.id !== op.id) };
    }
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
      // One of Projects, Activity, «Per dopo» or the menu's other groupings is shown: a grouping
      // given without the third view's flag leaves the third view.
      const patch = op.view.groupBy !== undefined && op.view.later === undefined ? { ...op.view, later: false } : op.view;
      const given = Object.entries(patch).filter(([, v]) => v !== undefined);
      if (given.every(([key, v]) => (key === "later" ? !!s.view.later === v : s.view[key as keyof SidebarView] === v))) return s;
      const { later, ...rest } = { ...s.view, ...Object.fromEntries(given) } as SidebarView;
      // Off, the document says nothing of it, as a document from before it.
      return { ...s, view: later ? { ...rest, later } : rest };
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
