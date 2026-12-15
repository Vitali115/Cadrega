import type { Attachment } from "@cadrega/contracts";
import { askFill } from "../../composerFillBus";
import { FILL_CHANNEL } from "../../surfaces/bridge";

/**
 * Grok Bot's way: a gesture of the panel never opens a form, it writes the request in the chat's
 * composer and the person finishes the sentence («Modifica la tua routine: …»). In the native shell
 * the panel and the chat are two pages: the request crosses on the surfaces' fill channel, as
 * Settings › Stili's «Chiedi all'agente» does; in the web build they share the page.
 */
export function askInComposer(conversationId: string, text: string) {
  askFill(conversationId, { text, files: [] as Attachment[] });
  if (typeof BroadcastChannel !== "function") return;
  const channel = new BroadcastChannel(FILL_CHANNEL);
  channel.postMessage({ key: conversationId, message: { text, files: [] as Attachment[] } });
  channel.close();
}
