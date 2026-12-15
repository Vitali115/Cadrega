import { t } from "../i18n";
/**
 * The Riepilogo's layout, the person's for every chat (apps/shell/src/panel/activity/prefs.rs): the
 * order of the sections under the project (which stays at the top) and those hidden. The native
 * shell keeps it in `riepilogo-layout.json`; this page keeps the same shape in `localStorage`
 * (`STORAGE_KEY`), read once per page and written whole at each change. A value missing,
 * unreadable or of another shape is the card's own order with nothing hidden; a name no section
 * has is passed over; a section the value does not name comes at its place in the card's own
 * order. Storage that is unavailable (a private page, a quota) leaves the layout this page's alone.
 */
import { useSyncExternalStore } from "react";
import { Cell } from "@cadrega/client";

export type SectionKey = "work" | "plan" | "orchestra" | "agents" | "pullRequests" | "servers" | "processes" | "routines" | "artifacts" | "apps";

/**
 * Every section, in the card's own order (the review of 8 December): what the chat is for and how
 * far along, who works on it, then what it made and runs (data.rs `Section::ALL`).
 */
export const SECTIONS: readonly SectionKey[] = Object.freeze(["work", "plan", "orchestra", "agents", "pullRequests", "servers", "processes", "routines", "artifacts", "apps"]);

/** Its title, as the card and the menu say it (data.rs `Section::title`). */
export const SECTION_TITLES: Readonly<Record<SectionKey, string>> = Object.freeze({
  get work() { return t("chat.shared.goal"); },
  get plan() { return t("chat.shared.plan"); },
  pullRequests: "Pull request",
  routines: "Routine",
  servers: "Server",
  get processes() { return t("chat.shared.backgroundProcesses"); },
  orchestra: "Orchestra",
  get agents() { return t("chat.shared.subagents"); },
  get artifacts() { return t("chat.shared.artifacts"); },
  apps: "App",
});

/** A name of the saved layout: the old «Media» and «Widget» are «Artefatti» now (data.rs `from_key`). */
export function sectionFromKey(key: unknown): SectionKey | null {
  if (key === "media" || key === "widgets") return "artifacts";
  return typeof key === "string" && (SECTIONS as readonly string[]).includes(key) ? (key as SectionKey) : null;
}

export interface SectionPrefs {
  /** Every section, once each, in the person's order. */
  readonly order: readonly SectionKey[];
  readonly hidden: ReadonlySet<SectionKey>;
}

export const DEFAULT_PREFS: SectionPrefs = Object.freeze({ order: SECTIONS, hidden: new Set<SectionKey>() });

/** What a saved layout says, as far as it can be read (prefs.rs `from_json`). */
export function prefsFromJson(text: string | null | undefined): SectionPrefs {
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : null;
  } catch {
    return DEFAULT_PREFS;
  }
  if (!value || typeof value !== "object") return DEFAULT_PREFS;
  const names = (key: string) => {
    const list = (value as Record<string, unknown>)[key];
    return Array.isArray(list) ? list.map(sectionFromKey).filter((s): s is SectionKey => !!s) : [];
  };
  const order: SectionKey[] = [];
  for (const section of names("order")) if (!order.includes(section)) order.push(section);
  // A section the value does not name (one added since) goes after the one before it in the card's
  // own order, or first.
  SECTIONS.forEach((section, i) => {
    if (order.includes(section)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const p = order.indexOf(SECTIONS[j]!);
      if (p >= 0) {
        at = p + 1;
        break;
      }
    }
    order.splice(at, 0, section);
  });
  return { order, hidden: new Set(names("hidden")) };
}

/** Written whole: `{ version: 1, order, hidden }`, the hidden in the person's order (prefs.rs `to_json`). */
export function prefsToJson(prefs: SectionPrefs): string {
  return JSON.stringify({ version: 1, order: [...prefs.order], hidden: prefs.order.filter((s) => prefs.hidden.has(s)) });
}

export const isDefaultPrefs = (prefs: SectionPrefs) => prefs.hidden.size === 0 && prefs.order.length === SECTIONS.length && prefs.order.every((s, i) => s === SECTIONS[i]);

/** The sections shown, in order. */
export const visibleSections = (prefs: SectionPrefs) => prefs.order.filter((s) => !prefs.hidden.has(s));
export const allHidden = (prefs: SectionPrefs) => prefs.order.every((s) => prefs.hidden.has(s));

export function toggleSection(prefs: SectionPrefs, section: SectionKey): SectionPrefs {
  const hidden = new Set(prefs.hidden);
  if (!hidden.delete(section)) hidden.add(section);
  return { order: prefs.order, hidden };
}

/**
 * A section dropped at `slot` among those drawn (`shown`, in their order; `shown.length` is after
 * the last): placed before the one at that slot, or right after the last. A drop where it stands
 * changes nothing: the same prefs come back (prefs.rs `drop_at`).
 */
export function dropAt(prefs: SectionPrefs, section: SectionKey, shown: readonly SectionKey[], slot: number): SectionPrefs {
  if (!prefs.order.includes(section) || slot < 0 || slot > shown.length) return prefs;
  if (shown[slot] === section || (slot > 0 && shown[slot - 1] === section)) return prefs;
  const order = prefs.order.filter((s) => s !== section);
  const target = shown[slot];
  if (target !== undefined) {
    const at = order.indexOf(target);
    order.splice(at < 0 ? order.length : at, 0, section);
  } else {
    const last = [...shown].reverse().find((s) => s !== section);
    const p = last === undefined ? -1 : order.indexOf(last);
    order.splice(p < 0 ? order.length : p + 1, 0, section);
  }
  return order.every((s, i) => s === prefs.order[i]) ? prefs : { order, hidden: prefs.hidden };
}

/**
 * The keyboard's move (⌥↑ / ⌥↓ on a section's grip): one place up or down among those drawn.
 * At either end nothing changes.
 */
export function moveBy(prefs: SectionPrefs, section: SectionKey, shown: readonly SectionKey[], delta: -1 | 1): SectionPrefs {
  const at = shown.indexOf(section);
  if (at < 0) return prefs;
  // Up one: before the one above it; down one: before the one two below (or after the last).
  const slot = delta < 0 ? at - 1 : at + 2;
  if (slot < 0 || slot > shown.length) return prefs;
  return dropAt(prefs, section, shown, slot);
}

/** Where a section dragged at `y` would drop: how many of the drawn sections' middles are above it. */
export const slotAt = (y: number, blocks: ReadonlyArray<readonly [top: number, bottom: number]>) => blocks.filter(([top, bottom]) => (top + bottom) / 2 < y).length;

/** How far the pointer goes before a press on a section's title is a drag (prefs.rs `DRAG_THRESHOLD`). */
export const DRAG_THRESHOLD = 5;

/** The dragged band's corner where it meets the card's edge: the card's 12 less its 4.5 padding and 1 rim. */
export const BAND_RADIUS = 6.5;

/**
 * The corners of a section's band (the dragged block's ground and its ring): round only where the
 * band meets the card's own edge — its top corners when it is the first block with nothing above
 * it in the card, its bottom corners when it is the last — and square (0) between other blocks
 * (card.rs `band_corners`).
 */
export function bandCorners(index: number, count: number, above: boolean, radius = BAND_RADIUS): { top: number; bottom: number } {
  return { top: index === 0 && !above ? radius : 0, bottom: count > 0 && index === count - 1 ? radius : 0 };
}

/** `border-radius` for a band: top-left, top-right, bottom-right, bottom-left. */
export const bandRadius = ({ top, bottom }: { top: number; bottom: number }) => `${top}px ${top}px ${bottom}px ${bottom}px`;

// ── This page's copy, shared by every card ─────────────────────────────────────────────────────

/** Where the layout is kept on a page (namespaced; the native shell's own file is apart). */
export const STORAGE_KEY = "cadrega.riepilogo.layout.v1";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
const pageStorage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

export function loadPrefs(storage: Storage | null = pageStorage()): SectionPrefs {
  try {
    return prefsFromJson(storage?.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_PREFS;
  }
}

/** Kept whole; false where storage refuses (the layout still changes on this page). */
export function savePrefs(prefs: SectionPrefs, storage: Storage | null = pageStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEY, prefsToJson(prefs));
    return true;
  } catch {
    return false;
  }
}

let layout: Cell<SectionPrefs> | null = null;
/** The page's layout, read from storage the first time it is asked for. */
export function layoutCell(): Cell<SectionPrefs> {
  return (layout ??= new Cell(loadPrefs()));
}
/** A change by the person: every card of the page draws it at once, and it is kept. */
export function setLayout(next: SectionPrefs) {
  const cell = layoutCell();
  if (next === cell.get()) return;
  cell.set(next);
  savePrefs(next);
}
/** For the checks: the page's copy forgotten, read again from storage at the next ask. */
export function resetLayoutForTests() {
  layout = null;
}

export function useRiepilogoLayout(): SectionPrefs {
  const cell = layoutCell();
  return useSyncExternalStore(cell.subscribe, cell.get, cell.get);
}
