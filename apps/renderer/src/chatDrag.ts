import type { DragEvent } from "react";
import { chatReferenceSchema, type ChatReference } from "@cadrega/contracts";

/**
 * A chat dragged from the sidebar (this Mac or another paired Computer): dropped on a local
 * composer, it is attached to the message; dropped on another Computer's composer, it is refused
 * in words. Carries `{ id, title, computer?: { pin, name } }`.
 */
export const CHAT_DRAG_TYPE = "application/x-cadrega-chat";

export function startChatDrag(event: DragEvent, chat: ChatReference) {
  const payload: ChatReference = {
    id: chat.id,
    title: chat.title,
    ...(chat.computer ? { computer: { pin: chat.computer.pin, name: chat.computer.name } } : {}),
  };
  event.dataTransfer.setData(CHAT_DRAG_TYPE, JSON.stringify(payload));
  event.dataTransfer.effectAllowed = "copy";
}

export const isChatDrag = (data: DataTransfer) => data.types.includes(CHAT_DRAG_TYPE);

export function draggedChat(data: DataTransfer): ChatReference | null {
  const raw = data.getData(CHAT_DRAG_TYPE);
  if (!raw) return null;
  try {
    const parsed = chatReferenceSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
