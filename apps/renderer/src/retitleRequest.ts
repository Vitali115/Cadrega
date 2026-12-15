import type { Client } from "@cadrega/client";
import { retitling } from "./retitleState";

/**
 * Asks this Mac's core to write a chat's title again (`conversation.retitle`). The new title comes
 * with the chat's record; a refusal (no model, the time ran out) is said where the other menu
 * actions say theirs (`client.error`). One ask per chat at a time: a second press while one runs
 * is nothing (the core would join it anyway).
 */
export async function retitleChat(client: Pick<Client, "request" | "refresh" | "error">, conversationId: string) {
  if (retitling.get().has(conversationId)) return;
  retitling.set(new Set([...retitling.get(), conversationId]));
  try {
    await client.request({ method: "conversation.retitle", conversationId });
    await client.refresh();
  } catch (error) {
    client.error.set(String(error).replace(/^Error: /, ""));
  } finally {
    const left = new Set(retitling.get());
    left.delete(conversationId);
    retitling.set(left);
  }
}
