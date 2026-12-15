import { useEffect } from "react";
import type { Client } from "@cadrega/client";
import { fillComposer } from "../Composer";
import { cycleChatView } from "../transcriptView";
import { FILL_CHANNEL } from "./bridge";

/** ⌃O, the chat's next transcript view: the timeline's own, so this page keeps it. */
export function useChatKeys(client: Client, conversationId: string | undefined) {
  useEffect(() => {
    if (!conversationId) return;
    const key = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.code === "KeyO") {
        event.preventDefault();
        cycleChatView(client, conversationId);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [client, conversationId]);
}

/** A message another surface writes in this chat's composer (Settings › Stili, «Chiedi all'agente»). */
export function useComposerFills() {
  useEffect(() => {
    if (typeof BroadcastChannel !== "function") return;
    const channel = new BroadcastChannel(FILL_CHANNEL);
    channel.onmessage = (event: MessageEvent<{ key: string; message: Parameters<typeof fillComposer>[1] }>) =>
      fillComposer(event.data.key, event.data.message);
    return () => channel.close();
  }, []);
}
