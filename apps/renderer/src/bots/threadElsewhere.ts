import { useEffect, useRef } from "react";
import { Cell, type Client } from "@cadrega/client";
import { inOtherWindow } from "../inWindow";
import { botThread } from "./BotThread";

/**
 * bot-remoto (REVISION 3): a paired Computer's Bot chat is two pages of that Computer, its timeline
 * (`tab@<pin>/<chat>/bot-chat`) and the composer page under it. Locally, while a read-only exchange
 * between Bots covers the timeline, ChatColumn shows the exchange's footer in place of the composer;
 * here the exchange lives in the timeline page, so it says so to the composer page on this channel
 * (pages of one Computer's helper share their origin, as «Rispondi» and the panel's suggestions do),
 * keyed by the chat's id: open, the composer page shows the read-only footer and keeps the composer
 * out of reach; closed (from either page), the composer is back. A composer page that starts asks
 * the timeline pages where they are.
 */
export const THREAD_CHANNEL = "cadrega-surface-threads";

type Said = { kind: "thread"; conversationId: string; open: boolean } | { kind: "thread.close"; conversationId: string } | { kind: "thread.ask" };

const post = (said: Said) => {
  if (typeof BroadcastChannel !== "function") return;
  const channel = new BroadcastChannel(THREAD_CHANNEL);
  channel.postMessage(said);
  channel.close();
};
const isSaid = (value: unknown): value is Said => {
  const v = value as { kind?: unknown; conversationId?: unknown; open?: unknown } | null;
  if (!v) return false;
  if (v.kind === "thread.ask") return true;
  if (typeof v.conversationId !== "string" || !v.conversationId) return false;
  return v.kind === "thread.close" || (v.kind === "thread" && typeof v.open === "boolean");
};

/** The timeline page: says its exchange open or closed, answers an ask, and closes it when the composer page asks. */
export function useThreadSaid(client: Client, conversationId: string | undefined, open: boolean) {
  const now = useRef({ conversationId, open });
  now.current = { conversationId, open };
  useEffect(() => {
    if (!inOtherWindow() || !conversationId) return;
    post({ kind: "thread", conversationId, open });
  }, [conversationId, open]);
  useEffect(() => {
    if (!inOtherWindow() || !conversationId) return;
    // Gone (the chat changed, the page closed): its exchange with it.
    return () => post({ kind: "thread", conversationId, open: false });
  }, [conversationId]);
  useEffect(() => {
    if (!inOtherWindow() || typeof BroadcastChannel !== "function") return;
    const channel = new BroadcastChannel(THREAD_CHANNEL);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const said = event.data;
      if (!isSaid(said)) return;
      const mine = now.current;
      if (said.kind === "thread.ask" && mine.conversationId) post({ kind: "thread", conversationId: mine.conversationId, open: mine.open });
      if (said.kind === "thread.close" && said.conversationId === mine.conversationId) botThread(client).set(null);
    };
    return () => channel.close();
  }, [client]);
}

/** The composer page: the chats whose timeline page shows a read-only exchange now. */
export const threadsElsewhere = new Cell<ReadonlySet<string>>(new Set());

/** The composer page: hears the timeline pages (once for the page), and asks where they are as it starts. */
export function useThreadsElsewhere() {
  useEffect(() => {
    if (!inOtherWindow() || typeof BroadcastChannel !== "function") return;
    const channel = new BroadcastChannel(THREAD_CHANNEL);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const said = event.data;
      if (!isSaid(said) || said.kind !== "thread") return;
      const was = threadsElsewhere.get();
      if (was.has(said.conversationId) === said.open) return;
      const next = new Set(was);
      if (said.open) next.add(said.conversationId);
      else next.delete(said.conversationId);
      threadsElsewhere.set(next);
    };
    post({ kind: "thread.ask" });
    return () => channel.close();
  }, []);
}

/** The composer page's «Chiudi chat»: the timeline page closes its exchange (and says so). */
export function closeThreadElsewhere(conversationId: string) {
  post({ kind: "thread.close", conversationId });
}
