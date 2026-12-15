import { t } from "../../i18n";
import { segnoRender } from "../segno/layer";
import { PRIORITY, type ActivityAction, type ActivityInput } from "../types";

/**
 * «Ricordamelo»: a chat saved «Per dopo» whose reminder has come (docs/sidebar.md «Per dopo»). It
 * has no other home — the sidebar's third view lists it, but the person asked to be told — so it
 * is said wherever the person is, its own chat in front included (docs/notch.md, the one rule's
 * exception). It opens the card when it arrives, then rests as its pill with «Apri» and stays
 * until the person takes it («Apri», «Fatto»), puts it off («Fra 1 ora»), or takes the chat up
 * any other way: the sidebar's document says so, and the window takes it away (notch/bind.ts).
 */
export interface LaterData {
  conversationId: string;
  /** The chat's title. */
  chat: string;
  /** The person's own line on why it was saved, when there is one. */
  note?: string;
  /** The reminder's time (ms): what the card's buttons stand for. */
  until: number;
}

export interface LaterHandlers {
  /** «Apri»: the chat in front, the reminder taken. */
  onOpen: () => void;
  /** «Fra 1 ora»: the reminder put off (by sidebarView.ts `LATER_PUT_OFF`). */
  onPutOff: () => void;
  /** «Fatto»: the reminder taken, the chat left where it is. */
  onDone: () => void;
}

/**
 * What every button stands for: this chat's reminder at this time. A press armed on one reminder
 * does nothing once the same chat's reminder is another (put off from another window, saved
 * again): parts.tsx `IslandButton`, Island.tsx `press`.
 */
export const laterKey = (d: Pick<LaterData, "conversationId" | "until">) => `later:${d.conversationId}:${d.until}`;

/** A reminder as the island's activity: one per chat (`later:<chat id>`). */
export function laterActivity(d: LaterData, handlers: LaterHandlers): ActivityInput<LaterData> {
  const key = laterKey(d);
  const actions: ActivityAction[] = [
    { id: "open", label: t("common.open"), tone: "primary", compact: true, key, run: () => handlers.onOpen() },
    { id: "put-off", label: t("island.later.inOneHour"), key, run: () => handlers.onPutOff() },
    { id: "done", label: t("island.later.done"), key, run: () => handlers.onDone() },
  ];
  return {
    id: `later:${d.conversationId}`,
    kind: "later",
    notificationTopic: "later",
    priority: PRIORITY.attention,
    label: d.note ? t("island.later.labelWithNote", { chat: d.chat, note: d.note }) : t("island.later.label", { chat: d.chat }),
    tone: "warn",
    data: d,
    actions,
    persistent: false,
    ttlMs: 8000,
    // It goes when it is taken or put off, never by a ×: the person asked for it.
    dismissible: false,
    alert: { ms: 8000, mode: "peek" },
    shape: "card",
    // «Promemoria», then the chat and the person's own line on it: the bookmark is the mark.
    render: segnoRender<LaterData>({
      words: (ctx) => ({
        subject: t("island.later.subject"),
        text: ctx.data.note ? t("island.later.textWithNote", { chat: ctx.data.chat, note: ctx.data.note }) : ctx.data.chat,
      }),
    }),
  };
}
