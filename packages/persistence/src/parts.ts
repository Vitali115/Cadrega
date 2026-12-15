import { ProjectionViolation } from "./projection-violation";
import { storedRow, useRow } from "./stored-row";
import type { DatabaseSync } from "node:sqlite";
import type { Event, ItemPart, ItemDetail, PartEvent } from "@cadrega/contracts";
import { MAX_ITEM_LENGTH, MAX_PARTS, VISIBLE_TEXT_LIMIT } from "../../contracts/src/activity";

/** An activity patch over a row's detail: its activity and agent merge field by field. */
export function mergeDetail(old: ItemDetail, detail: Partial<ItemDetail>): ItemDetail {
  return {
    ...old,
    ...detail,
    ...(detail.activity
      ? { activity: { ...old.activity, ...detail.activity } as ItemDetail["activity"] }
      : {}),
    ...(detail.agent ? { agent: { ...old.agent, ...detail.agent } as ItemDetail["agent"] } : {}),
  };
}

/** Full parts live in their own rows: a delta never serializes all tool output. */
export class PartProjection {
  constructor(private db: DatabaseSync) {}
  apply(event: PartEvent, seq: number) {
    const item = this.db
      .prepare(
        "SELECT status,text,ord FROM items WHERE id=? AND conversation_id=?",
      )
      .get(event.itemId, event.conversationId);
    if (!item) throw new ProjectionViolation("Unknown part owner");
    // A result may precede its tool-use frame. Late input/summary enrich the closed row,
    // and a block that closed when its stream ended may still receive the provider's
    // authoritative text or thought once; output/progress deltas must never reopen a
    // terminal activity.
    if (
      (item.status !== "running" &&
        !(item.status === "completed" || item.status === "failed")) ||
      (item.status !== "running" &&
        !["input", "summary", "text", "reasoning"].includes(event.part.kind))
    )
      throw new ProjectionViolation("Part update after item completion");
    const old = this.db
      .prepare(
        "SELECT revision,kind,format,length(text) AS length FROM item_parts WHERE item_id=? AND id=?",
      )
      .get(event.itemId, event.part.id);
    if (
      event.baseRevision !== Number(old?.revision ?? 0) ||
      event.revision <= event.baseRevision
    )
      throw new ProjectionViolation("Part revision mismatch");
    if (
      old &&
      (old.kind !== event.part.kind || old.format !== event.part.format)
    )
      throw new ProjectionViolation("Part identity changed");
    const sizes = this.db
      .prepare(
        "SELECT count(*) AS count,coalesce(sum(length(text)),0) AS length FROM item_parts WHERE item_id=?",
      )
      .get(event.itemId)!;
    if (!old && Number(sizes.count) >= MAX_PARTS)
      throw new ProjectionViolation("Too many item parts");
    const added = Number(
      this.db.prepare("SELECT length(?) AS length").get(event.text)!.length,
    );
    const difference =
      added - (event.operation === "replace" ? Number(old?.length ?? 0) : 0);
    if (Number(sizes.length) + difference > MAX_ITEM_LENGTH)
      throw new ProjectionViolation("Item exceeded the storage limit");
    if (item.status !== "running")
      this.db
        .prepare(
          "INSERT INTO item_search(item_search,rowid,text) VALUES('delete',?,?)",
        )
        .run(Number(item.ord), String(item.text));
    this.db
      .prepare(
        `INSERT INTO item_parts VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(item_id,id) DO UPDATE SET text=${event.operation === "append" ? "item_parts.text||excluded.text" : "excluded.text"},revision=excluded.revision,seq=excluded.seq,label=excluded.label`,
      )
      .run(
        event.itemId,
        event.part.id,
        event.part.kind,
        event.part.format,
        event.part.label ?? null,
        event.text,
        event.revision,
        seq,
        seq,
      );
    this.db.prepare("UPDATE items SET seq=? WHERE id=?").run(seq, event.itemId);
    this.db
      .prepare(
        "UPDATE conversation_stats SET characters=characters+?,watermark=? WHERE conversation_id=?",
      )
      .run(difference, seq, event.conversationId);
    if (item.status !== "running") {
      this.settle(event.itemId);
      this.db
        .prepare(
          "INSERT INTO item_search(rowid,text) SELECT ord,text FROM items WHERE id=?",
        )
        .run(event.itemId);
    }
  }
  update(event: Extract<Event, { type: "item.update" }>, seq: number) {
    const row = this.db
      .prepare(
        "SELECT detail,native,title FROM items WHERE id=? AND conversation_id=?",
      )
      .get(event.itemId, event.conversationId);
    if (!row) throw new ProjectionViolation("Unknown activity");
    const { title, native, ...detail } = event.patch;
    const old = storedRow<ItemDetail>("items", event.itemId, row.detail, "detail");
    const references = { ...storedRow<object>("items", event.itemId, row.native, "native"), ...native };
    const merged = useRow("items",event.itemId,row.detail,() => mergeDetail(old,detail),"detail");
    if (Buffer.byteLength(JSON.stringify(merged)) > 32000)
      throw new ProjectionViolation("Activity metadata exceeded its budget");
    this.db
      .prepare("UPDATE items SET detail=?,native=?,title=?,seq=? WHERE id=?")
      .run(
        JSON.stringify(merged),
        JSON.stringify(references),
        title ?? row.title,
        seq,
        event.itemId,
      );
    return {
      previous: old,
      merged,
      title: title ?? String(row.title),
      native: references,
    };
  }
  settle(itemId: string) {
    if (
      this.db
        .prepare("SELECT 1 FROM item_parts WHERE item_id=? LIMIT 1")
        .get(itemId)
    )
      this.db
        .prepare(
          "UPDATE items SET text=(SELECT group_concat(text,char(10)||char(10)) FROM (SELECT text FROM item_parts WHERE item_id=? ORDER BY ord)) WHERE id=?",
        )
        .run(itemId, itemId);
  }
  page(itemId: string): ItemPart[] {
    const count = Number(
      this.db
        .prepare("SELECT count(*) AS n FROM item_parts WHERE item_id=?")
        .get(itemId)!.n,
    );
    if (!count) return [];
    return this.db
      .prepare(
        "SELECT id,kind,format,label,substr(text,-?) AS text,length(text) AS length,revision,ord,seq FROM item_parts WHERE item_id=? ORDER BY ord",
      )
      .all(Math.floor(VISIBLE_TEXT_LIMIT / count), itemId)
      .map((r) => ({
        id: String(r.id),
        kind: r.kind as ItemPart["kind"],
        format: r.format as ItemPart["format"],
        ...(r.label ? { label: String(r.label) } : {}),
        text: String(r.text),
        length: Number(r.length),
        revision: Number(r.revision),
        order: Number(r.ord),
        seq: Number(r.seq),
      }));
  }
}

/** The live history path reads committed parts; settled items use their FTS cache. */
export const historyText = `CASE WHEN status='running' AND EXISTS(SELECT 1 FROM item_parts WHERE item_id=items.id) THEN (SELECT group_concat(text,char(10)||char(10)) FROM (SELECT text FROM item_parts WHERE item_id=items.id ORDER BY ord)) ELSE text END`;
