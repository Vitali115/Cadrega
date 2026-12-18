import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Cell } from "@cadrega/client";
import type { Conversation, Provider } from "@cadrega/contracts";
import { icons } from "./icons";
import { CODEX_ICONS } from "./codexIcons";
export const useCell = <T,>(cell: Cell<T>) =>
  useSyncExternalStore(cell.subscribe, cell.get, cell.get);

/**
 * A part of a cell: the component draws again only when `select` picks something new (by `equal`,
 * `Object.is` unless given), not at every change of the cell. As React's own
 * `useSyncExternalStoreWithSelector`: read twice with the cell unchanged, the snapshot is the same
 * reference (no render loop); and a selector made again at each render (an inline function) hands
 * back the value last drawn while what it picks is equal, so nothing below sees a new reference.
 * The selector of the last render is the one asked at the next change: no stale closure.
 */
export function useCellSelector<T, R>(cell: Cell<T>, select: (value: T) => R, equal: (a: R, b: R) => boolean = Object.is): R {
  // The last pick, for the cell value, selector and equality it was made with: read again with the
  // same three, the same reference. Only refs, React's store hook and an effect (no memo hooks), so
  // the pages' tests that stand in for a few React hooks run it as React does.
  const memo = useRef<{ cell: Cell<T>; select: (value: T) => R; equal: (a: R, b: R) => boolean; source: T; value: R } | null>(null);
  // What the component last committed, for a selector made again (another render) to compare with.
  const drawn = useRef<{ value: R } | null>(null);
  const getSnapshot = () => {
    const source = cell.get();
    let last = memo.current;
    if (last && (last.cell !== cell || last.select !== select || last.equal !== equal)) last = null;
    if (last && Object.is(last.source, source)) return last.value;
    const next = select(source);
    const prior = last ?? drawn.current;
    const value = prior && equal(prior.value, next) ? prior.value : next;
    memo.current = { cell, select, equal, source, value };
    return value;
  };
  const value = useSyncExternalStore(cell.subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    drawn.current = { value };
  }, [value]);
  return value;
}

/** The same items in the same order (each by `Object.is`): a derived list that changed nothing. */
export function sameItems<T>(a: readonly T[], b: readonly T[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}
/** The same keys with the same values (each by `Object.is`). */
export function sameEntries<K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (!b.has(k) || !Object.is(b.get(k), v)) return false;
  return true;
}
/** The same members. */
export function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}
/** The same own keys with the same values (each by `Object.is`), one level deep. */
export function shallowEqual<T extends object>(a: T, b: T) {
  if (Object.is(a, b)) return true;
  const ka = Object.keys(a) as (keyof T)[];
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && Object.is(a[k], b[k]));
}

/** What the conversation hooks read: a client, or anything with the client's list of chats. */
export type ConversationsSource = { readonly conversations: Cell<Conversation[]> };

/** Each list of chats by id, made once per list (the cell holds a new list after each change). */
const indexes = new WeakMap<readonly Conversation[], ReadonlyMap<string, Conversation>>();
export function conversationIndex(list: readonly Conversation[]): ReadonlyMap<string, Conversation> {
  let index = indexes.get(list);
  if (!index) {
    const made = new Map<string, Conversation>();
    // The first of an id, as `find` gives it.
    for (const c of list) if (!made.has(c.id)) made.set(c.id, c);
    indexes.set(list, (index = made));
  }
  return index;
}
/** The chat with this id in the list, as `list.find((c) => c.id === id)`; none for no id. */
export const findConversation = (list: readonly Conversation[], id: string | null | undefined) =>
  id ? conversationIndex(list).get(id) : undefined;
/**
 * The chats of these ids that the list holds, each once, in the order asked; with `members`, a
 * group's members too (its avatar draws them). What a view that looks some chats up by id reads.
 */
export function pickConversations(list: readonly Conversation[], ids: Iterable<string | null | undefined>, members = false): Conversation[] {
  const index = conversationIndex(list);
  const seen = new Set<string>();
  const out: Conversation[] = [];
  const add = (id: string | null | undefined) => {
    if (!id || seen.has(id)) return undefined;
    seen.add(id);
    const c = index.get(id);
    if (c) out.push(c);
    return c;
  };
  for (const id of ids) {
    const c = add(id);
    if (members && c?.group) for (const m of c.group.members) add(m);
  }
  return out;
}

/**
 * One chat of the client's list, by id: the component draws again only when that chat's record
 * changes (the client keeps every other chat's reference when one changes), never for another chat.
 */
export function useConversation(source: ConversationsSource, id: string | null | undefined): Conversation | undefined {
  // One lookup in the list's index (made once per list): cheap enough to make the selector anew.
  return useCellSelector(source.conversations, (list) => findConversation(list, id));
}
/** A part of one chat (its title, its folder, its state…): drawn again only when that part changes. */
export function useConversationSelector<R>(
  source: ConversationsSource,
  id: string | null | undefined,
  select: (conversation: Conversation | undefined) => R,
  equal?: (a: R, b: R) => boolean,
): R {
  return useCellSelector(source.conversations, (list) => select(findConversation(list, id)), equal);
}
/**
 * The chats of these ids (with `members`, their groups' members too), looked up as
 * `pickConversations` does: the same list, drawn again only when one of those chats changes.
 */
export function useConversationsIn(source: ConversationsSource, ids: readonly (string | null | undefined)[], members = false): Conversation[] {
  // A few lookups in the list's index: `sameItems` keeps the reference while they find the same chats.
  return useCellSelector(source.conversations, (list) => pickConversations(list, ids, members), sameItems);
}
/** The chats a predicate keeps, in the list's order: drawn again only when that list changes. */
export function useConversationsWhere(source: ConversationsSource, keep: (conversation: Conversation) => boolean): Conversation[] {
  return useCellSelector(source.conversations, (list) => list.filter(keep), sameItems);
}
const titlesOf = (list: readonly Conversation[]): ReadonlyMap<string, string> => {
  const titles = new Map<string, string>();
  for (const c of list) if (!titles.has(c.id)) titles.set(c.id, c.title);
  return titles;
};
/** Each chat's title by id: drawn again only when a title changes, or a chat comes or goes. */
export function useConversationTitles(source: ConversationsSource): ReadonlyMap<string, string> {
  return useCellSelector(source.conversations, titlesOf, sameEntries);
}
export function Icon({
  name,
  className = "",
}: {
  name: string;
  className?: string;
}) {
  // Panel icons carry their own viewBox and paint.
  const codex = CODEX_ICONS[name];
  if (codex)
    return (
      <svg
        data-icon={name}
        className={`icon is-codex ${className}`}
        viewBox={codex.viewBox}
        fill="currentColor"
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: codex.body }}
      />
    );
  return (
    <svg
      data-icon={name}
      className={`icon ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{
        __html: icons[name] ?? icons["terminal"] ?? "",
      }}
    />
  );
}
export function IconButton({
  name,
  label,
  onClick,
}: {
  name: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      className="icon-button"
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      <Icon name={name} />
    </button>
  );
}
export const basename = (path: string) =>
  path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
export const providerLabel = (p: Provider) =>
  p === "demo" ? "Diagnostic stream" : p === "codex" ? "Codex" : p === "grok" ? "Grok" : p === "meta" ? "Muse Code" : p === "antigravity" ? "Antigravity" : p === "opencode" ? "OpenCode" : p === "mistral" ? "Mistral Vibe" : "Claude";
