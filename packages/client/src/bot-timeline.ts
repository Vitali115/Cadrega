import type { Item, Turn } from "@cadrega/contracts";

/** `final` waits for the answer; `messages` shows every text the Bot says, each when it is whole. */
export type BotDisplay = "final" | "messages";

/** A message to or from another Bot: a line in the chat, never a bubble. */
export const isBotMessage = (i: Item) =>
  !!i.botMessage && (i.kind === "user" || i.kind === "notice");

/** A question is a card in the chat: open while it waits, a one-line trace when abandoned.
 *  Once answered, the `answer:` user item carries the whole exchange in its place. */
const openQuestion = (i: Item) =>
  i.kind !== "user" &&
  (i.questionnaire?.state === "pending" ||
    i.questionnaire?.state === "interrupted");

/** A projection over the same journal. Tool results and reasoning stay in history. */
export function botItems(
  items: Item[],
  turns: ReadonlyMap<string, Turn>,
  display: BotDisplay = "final",
): Item[] {
  // Remove spoken rows before selecting the last answer. A native voice
  // transcript can otherwise displace the Bot's written result in the same run.
  items = items.filter((i) => i.call || (i.kind !== "user" && i.kind !== "assistant") || !(i.voice || i.voiceCallId));
  const shown = new Set<string>();
  const byRun = new Map<string, Item[]>();
  for (const item of items) {
    if (item.agent || item.parentItemId) continue;
    const run = byRun.get(item.runId) ?? [];
    run.push(item);
    byRun.set(item.runId, run);
  }
  for (const [runId, run] of byRun) {
    if (display === "messages") {
      // Commentary is the point here: short texts, often, instead of one at the end.
      // As in the reference each arrives whole; while it is written the avatar types.
      for (const i of run)
        if (i.kind === "assistant" && i.status === "completed" && i.text.trim())
          shown.add(i.id);
      continue;
    }
    if (turns.get(runId)?.status !== "completed") continue;
    const messages = run.filter(
      (i) => i.kind === "assistant" && i.status === "completed",
    );
    const explicit = messages.filter(i => i.responsePhase === "final");
    if (explicit.length) {
      for (const message of explicit) shown.add(message.id);
      continue;
    }
    const last = messages.at(-1);
    // A terminal tool without an answer must not turn an earlier commentary into one.
    if (!last || last.responsePhase === "commentary") continue;
    const after = run.filter((i) => i.order > last.order);
    if (
      last.responsePhase !== "final" &&
      // A routine's own ending (routine_finish) after its report is no further work.
      after.some((i) => (i.kind === "tool" && !routineFinish(i)) || i.kind === "user")
    )
      continue;
    shown.add(last.id);
    if (last.native?.messageId)
      for (const item of messages)
        if (
          item.native?.messageId === last.native.messageId &&
          item.responsePhase !== "commentary"
        )
          shown.add(item.id);
  }
  return items.filter(
    (i) =>
      !i.agent &&
      !i.parentItemId &&
      (i.kind === "user" ||
        shown.has(i.id) ||
        openQuestion(i) ||
        isBotMessage(i) ||
        // A routine's lines (its creation, a change, a run's opening): one quiet line each.
        !!i.routine ||
        // A completed/missed voice call card (Dots-style summary pill) always stays in Bot chats.
        !!i.call ||
        (i.kind === "notice" && ["failed", "interrupted"].includes(i.status) && !i.questionnaire)),
  );
}

/** What the Bot is doing now, in the chat's own words: the latest root item still
 *  running names the activity; between two of them the model is thinking. */
export function botActivity(
  items: Item[],
  runId: string | null,
  phase?: Turn["phase"],
): string {
  if (!runId) return "";
  const live = items.filter(
    (i) => i.runId === runId && !i.agent && !i.parentItemId && i.status === "running",
  );
  const current = live.at(-1);
  if (!current)
    return phase === "waiting_for_agents" ? "In attesa…" : "Sta pensando…";
  const a = current.activity;
  const files =
    a?.files?.map((f) => f.path.split(/[\\/]/).at(-1)).filter(Boolean).join(", ") ?? "";
  const queries = a?.queries?.filter(Boolean).join(", ") ?? "";
  switch (current.kind) {
    case "reasoning":
      return "Sta pensando…";
    case "assistant":
      return "Sta scrivendo…";
    case "user":
    case "notice":
      return "Sta lavorando…";
  }
  switch (a?.kind) {
    case "approval":
      return a.decision === "pending" ? "Aspetto la tua risposta" : "Sta lavorando…";
    case "command":
      return `Sta eseguendo ${brief(a.command ?? current.title)}`;
    case "file.read":
      return `Sta leggendo ${files || brief(current.title)}`;
    case "file.change":
      return a.scope === "turn" ? "Sta lavorando…" : `Sta modificando ${files || brief(current.title)}`;
    case "search":
      return queries ? `Sta cercando ${queries}` : "Sta cercando nei file";
    case "web":
      return queries ? `Sta cercando sul web ${queries}` : "Sta cercando sul web";
    case "mcp":
      return `Sta usando ${a.tool ?? a.server ?? brief(current.title)}`;
    case "agent":
      return "Aspetta i sottoagenti…";
    case "compaction":
      return "Sta riordinando il contesto…";
    case "plan":
      return "Sta aggiornando il piano…";
    case "image":
      return "Sta guardando un'immagine";
    default:
      return `Sta usando ${a?.tool || brief(current.title) || "uno strumento"}`;
  }
}
/** One line of the label: the first line of a command, cut where it stops reading. */
function brief(text: string): string {
  const line = text.split("\n")[0]!.trim();
  return line.length > 48 ? line.slice(0, 47) + "…" : line;
}

export type BotRow =
  | { type: "date"; id: string; at: number }
  | { type: "new"; id: "new" }
  /** Consecutive messages with other Bots, between two bubbles: one line. */
  | { type: "notice"; id: string; items: Item[] }
  /** A routine's line, centred: «Creazione della routine ⏱ Il filo di ieri», a run's opening. */
  | { type: "routine"; id: string; item: Item }
  | { type: "item"; id: string; item: Item };

/** A time gap long enough to write the date again. */
const DATE_GAP = 60 * 60 * 1000;
const sameDay = (a: number, b: number) =>
  new Date(a).toDateString() === new Date(b).toDateString();

/**
 * The chat's rows: the date when a conversation resumes after a pause, the
 * "new" line before what arrived since the person last read, and messages
 * between Bots folded into one line between two bubbles.
 */
export function botRows(
  items: Item[],
  /** What arrived after `after` and by `until` (when the chat was opened) is new. */
  unread?: { after: number; until: number },
  timeOf: (item: Item) => number | undefined = (i) => i.createdAt,
): BotRow[] {
  const rows: BotRow[] = [];
  let previous: number | undefined;
  let marked = !unread;
  for (const item of items) {
    const at = timeOf(item);
    if (at !== undefined && (previous === undefined || at - previous >= DATE_GAP || !sameDay(at, previous)))
      rows.push({ type: "date", id: `date:${item.id}`, at });
    if (at !== undefined) previous = at;
    // What the person wrote is never news to them, nor what arrived while they watched.
    const own = item.kind === "user" && !item.botMessage && !item.routine;
    if (!marked && at !== undefined && at > unread!.after && at <= unread!.until && !own) {
      rows.push({ type: "new", id: "new" });
      marked = true;
    }
    const last = rows.at(-1);
    if (item.routine) rows.push({ type: "routine", id: item.id, item });
    else if (isBotMessage(item)) {
      if (last?.type === "notice") last.items.push(item);
      else rows.push({ type: "notice", id: `bm:${item.id}`, items: [item] });
    } else rows.push({ type: "item", id: item.id, item });
  }
  return rows;
}

/** "Oggi 3:05", "Ieri 2:08", "lun 21 set 2:24", "21 set 2025 2:24". */
export function botDate(at: number, now = Date.now()) {
  const date = new Date(at);
  const time = date.toLocaleTimeString("it-IT", { hour: "numeric", minute: "2-digit" });
  const today = new Date(now);
  if (sameDay(at, now)) return `Oggi ${time}`;
  if (sameDay(at, new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime()))
    return `Ieri ${time}`;
  const day = date.toLocaleDateString("it-IT", {
    ...(date.getFullYear() === today.getFullYear() ? { weekday: "short" } : {}),
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
  return `${day.replace(/\./g, "").replace(/,/g, "")} ${time}`;
}

/** A routine's own ending (`routine_finish`), however a provider names the call. */
const routineFinish = (i: Item) => /(^|__|\.)routine_finish$/.test(i.activity?.tool ?? "") || /(^|__)routine_finish$/.test(i.title ?? "");
