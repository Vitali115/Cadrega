import { inOtherWindow } from "./inWindow";
import { Cell, type Client } from "@cadrega/client";
import type { TranscriptView } from "@cadrega/contracts";
import {
  chooseChat,
  cycleChat,
  readDeclined,
  viewOf,
  withDeclined,
  withDefaultView,
} from "../../../packages/client/src/transcript-view";
import { appearanceStore } from "./appearance";
import { useCell } from "./ui";

export {
  TRANSCRIPT_VIEW_LABEL,
  TRANSCRIPT_VIEWS,
  viewOf,
} from "../../../packages/client/src/transcript-view";

const DECLINED_KEY = "cadrega.transcriptView.declined";
function declined(): TranscriptView[] {
  try {
    return readDeclined(localStorage.getItem(DECLINED_KEY));
  } catch {
    return [];
  }
}

/** The offer on screen, if any: the view to make the default. */
export const transcriptNudge = new Cell<TranscriptView | null>(null);

export function useTranscriptView(client: Client, conversationId?: string) {
  return viewOf(useCell(appearanceStore(client).state), conversationId);
}

export function chooseChatView(
  client: Client,
  conversationId: string,
  view: TranscriptView,
) {
  const store = appearanceStore(client);
  const { change, nudge } = chooseChat(store.state.get(), conversationId, view, declined());
  store.update(change);
  transcriptNudge.set(nudge);
}

export function chooseDefaultView(client: Client, view: TranscriptView) {
  const store = appearanceStore(client);
  store.update(withDefaultView(store.state.get(), view));
  transcriptNudge.set(null);
}

/** ⌃O, as in Claude's app: the chat moves to the next view. */
export function cycleChatView(client: Client, conversationId: string) {
  // Another Computer's page inside this Mac's window: the view is the native timeline's (the
  // shell's ⌃O), never that Computer's appearance to write (inWindow.ts).
  if (inOtherWindow()) return;
  const store = appearanceStore(client);
  const { change, nudge } = cycleChat(store.state.get(), conversationId, declined());
  store.update(change);
  transcriptNudge.set(nudge);
}

export function declineNudge(view: TranscriptView) {
  const list = declined(),
    next = withDeclined(list, view);
  if (next !== list) localStorage.setItem(DECLINED_KEY, JSON.stringify(next));
  transcriptNudge.set(null);
}
