import { Cell } from "@cadrega/client";
import type { WorkspaceTab } from "../workspaceState";

/**
 * The chat whose tabs are the Panoramica's windows, all of them mounted, each in its
 * own `[data-tab-body]` box (moveset/Moveset.tsx). Outside it, the panel mounts the
 * tab in front and the ones kept below.
 */
export const exposeTabs = new Cell<string | null>(null);

/** How many chats besides the one in front keep tabs mounted. */
export const KEEP = 5;
/**
 * Tab bodies kept mounted, parked out of sight, by chat, the latest first: what
 * a chat had mounted when another came in front, so coming back mounts nothing,
 * and the tabs of the Panoramica's spaces read ahead while it rests, so a space
 * chosen there comes in with nothing to mount. Past KEEP chats (the one in front
 * besides), the one left longest ago lets its tabs go.
 */
export const keptTabs = new Cell<ReadonlyMap<string, readonly string[]>>(new Map());
/**
 * Of the kept tabs, those of the chat in front that are also drawn, in their layers
 * and not shown: showing one, or opening the Panoramica, costs the compositor only.
 * They become so one at a time while nothing moves, and go when another chat comes
 * in front, whose own take their place: drawn layers are memory on the GPU.
 */
export const readyTabs = new Cell<ReadonlySet<string>>(new Set());

/** Keeps tab bodies of `owner`, now the latest chat; none given only moves it
 * ahead. The chat in front (`front`) is never let go, nor counted. */
export function keep(owner: string, ids: Iterable<string>, front: string) {
  const now = keptTabs.get(),
    mine = [...new Set([...(now.get(owner) ?? []), ...ids])],
    next = new Map<string, readonly string[]>();
  if (mine.length) next.set(owner, mine);
  let others = owner === front || !mine.length ? 0 : 1;
  for (const [other, list] of now) {
    if (other === owner) continue;
    if (other === front) next.set(other, list);
    else if (others < KEEP) {
      next.set(other, list);
      others++;
    }
  }
  keptTabs.set(next);
}

/** Tabs that closed, chats that went: nothing is kept for them. */
export function forgetGone(alive: ReadonlySet<string>) {
  const now = keptTabs.get(),
    next = new Map<string, readonly string[]>();
  let changed = false;
  for (const [owner, ids] of now) {
    const left = ids.filter((id) => alive.has(id));
    changed ||= left.length !== ids.length;
    if (left.length) next.set(owner, left);
  }
  if (changed) keptTabs.set(next);
  const drawn = readyTabs.get();
  if ([...drawn].some((id) => !alive.has(id))) readyTabs.set(new Set([...drawn].filter((id) => alive.has(id))));
}

/** A tab's body holds its mounted component (hidden pages draw nothing in it). */
const mounted = (id: string) =>
  !!document.querySelector(`[data-tab-body="${CSS.escape(id)}"]`)?.firstElementChild;

/**
 * A chat leaves the front for `next`: the tabs it had mounted stay so, parked.
 * Called before the panel changes chat, while its bodies are still in the page.
 */
export function keepLeaving(owner: string, tabs: readonly WorkspaceTab[], next: string) {
  if (owner === next) return;
  keep(owner, tabs.filter((t) => !t.pinned && t.owner === owner && mounted(t.id)).map((t) => t.id), next);
  readyTabs.set(new Set());
}
