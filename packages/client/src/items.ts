import {
  VISIBLE_TEXT_LIMIT,
  boundParts,
  codePointLength,
  withParts,
  type Item,
  type SavedEvent,
} from "@cadrega/contracts";

export type ItemEvent = Extract<
  SavedEvent,
  {
    type:
      | "item.start"
      | "item.delta"
      | "item.part"
      | "item.update"
      | "item.complete";
  }
>;
export const isItemEvent = (e: SavedEvent): e is ItemEvent =>
  e.type === "item.start" ||
  e.type === "item.delta" ||
  e.type === "item.part" ||
  e.type === "item.update" ||
  e.type === "item.complete";
export const itemEventId = (e: ItemEvent) =>
  e.type === "item.start" ? e.item.id : e.itemId;
/** The lane an event belongs to, as the core stamped it; unstamped events are root. */
export const eventScope = (e: SavedEvent) => e.context?.scope ?? "root";

/**
 * One event applied to the loaded record. `stale` is an older or repeated
 * event; `resync` means a part revision no longer chains and the window must
 * reload; `undefined` is an event for a record that is not loaded.
 */
export function mergeItemEvent(
  previous: Item | undefined,
  e: ItemEvent,
): Item | "stale" | "resync" | undefined {
  if (e.type === "item.start") {
    if (previous && previous.seq >= e.seq) return "stale";
    return {
      ...e.item,
      attachments: e.item.attachments ?? [],
      native: e.item.native ?? {},
      text: e.item.text.slice(-VISIBLE_TEXT_LIMIT),
      length: codePointLength(e.item.text),
      order: e.seq,
      seq: e.seq,
    };
  }
  if (!previous) return undefined;
  if (previous.seq >= e.seq) return "stale";
  if (e.type === "item.update")
    return {
      ...previous,
      ...e.patch,
      activity: e.patch.activity
        ? { ...previous.activity, ...e.patch.activity }
        : previous.activity,
      agent: e.patch.agent
        ? { ...previous.agent, ...e.patch.agent }
        : previous.agent,
      native: { ...previous.native, ...e.patch.native },
      seq: e.seq,
    };
  if (e.type === "item.part") {
    const parts = previous.parts ?? [];
    const old = parts.find((p) => p.id === e.part.id);
    if (old && old.revision >= e.revision) return "stale";
    if ((old?.revision ?? 0) !== e.baseRevision) return "resync";
    const part = {
      ...e.part,
      text: e.operation === "append" ? (old?.text ?? "") + e.text : e.text,
      length:
        (e.operation === "append" ? (old?.length ?? 0) : 0) +
        codePointLength(e.text),
      revision: e.revision,
      order: old?.order ?? e.seq,
      seq: e.seq,
    };
    return withParts(
      { ...previous, seq: e.seq },
      boundParts(
        old
          ? parts.map((p) => (p.id === part.id ? part : p))
          : [...parts, part],
        VISIBLE_TEXT_LIMIT,
      ),
    );
  }
  if (e.type === "item.delta")
    return {
      ...previous,
      text: (previous.text + e.text).slice(-VISIBLE_TEXT_LIMIT),
      length: previous.length + codePointLength(e.text),
      seq: e.seq,
    };
  return { ...previous, status: e.status, seq: e.seq };
}
