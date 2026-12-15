import { segnoRender } from "../segno/layer";
import type { IslandQueue } from "../queue";
import { PRIORITY, type ActivityInput } from "../types";

/**
 * A short, quiet confirmation: done, copied, installed, saved. Only for what
 * happened out of sight (an install that finished while the person was
 * elsewhere): a button that confirms beside itself («Copiato» by the copy
 * button) keeps doing so, and the island does not repeat it. It peeks for a
 * moment and goes; the same words again count up («Copiato ×3»).
 */
export interface DoneData {
  text: string;
  detail?: string;
  icon?: "check" | "copy" | "download" | "save";
  count: number;
}

export function doneActivity(d: DoneData, id = `done:${d.text}`): ActivityInput<DoneData> {
  return {
    id,
    kind: "done",
    notificationTopic: "done",
    priority: PRIORITY.quiet,
    label: d.detail ? `${d.text}. ${d.detail}` : d.text,
    tone: "ok",
    data: d,
    persistent: false,
    ttlMs: 2400,
    dismissible: true,
    alert: { ms: 1600, mode: "peek" },
    realert: true,
    shape: "pill",
    // What was done in bold, then its detail and how many times: no mark of its own but Cadrega's.
    render: segnoRender<DoneData>({
      words: (ctx) => ({ subject: ctx.data.text, text: [ctx.data.detail, ctx.data.count > 1 ? `×${ctx.data.count}` : ""].filter(Boolean).join(" ") }),
    }),
  };
}

/** Pushes a confirmation; the same words while it still shows count up. */
export function pushDone(queue: IslandQueue, input: Omit<DoneData, "count">) {
  const id = `done:${input.text}`;
  const known = queue.get(id)?.data as DoneData | undefined;
  return queue.push(doneActivity({ ...input, count: (known?.count ?? 0) + 1 }, id));
}
