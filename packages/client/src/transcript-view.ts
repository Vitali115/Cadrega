import type { Appearance, TranscriptView } from "@cadrega/contracts";

/**
 * The three ways a chat's turns are drawn (docs/transcript-view.md), after the
 * "Vista trascrizione" of Claude's app (Normale, Ragionamento, Dettagliato):
 * Compatta is Cadrega's own folded work log; Ragionamento keeps every turn
 * in the open with its thinking; Dettagliata opens every activity's card.
 * Settings hold the default; a chat's own menu changes only that chat.
 */
export const TRANSCRIPT_VIEWS: readonly TranscriptView[] = [
  "compact",
  "reasoning",
  "detailed",
];
/** Chats remembered with a view of their own; the oldest choices go first. */
export const MAX_CHAT_VIEWS = 300;

/** The views' names, in the chat menu's Italian. */
export const TRANSCRIPT_VIEW_LABEL: Record<TranscriptView, string> = {
  compact: "Compatta",
  reasoning: "Ragionamento",
  detailed: "Dettagliata",
};

export const viewOf = (appearance: Appearance, conversationId?: string) =>
  (conversationId && appearance.transcriptViews[conversationId]) ||
  appearance.transcriptView;

export const nextView = (view: TranscriptView) =>
  TRANSCRIPT_VIEWS[
    (TRANSCRIPT_VIEWS.indexOf(view) + 1) % TRANSCRIPT_VIEWS.length
  ]!;

/** One chat's choice. The default needs no entry: the chat follows it again. */
export function withChatView(
  appearance: Appearance,
  conversationId: string,
  view: TranscriptView,
): Pick<Appearance, "transcriptViews"> {
  const views = { ...appearance.transcriptViews };
  delete views[conversationId];
  if (view !== appearance.transcriptView) views[conversationId] = view;
  const keys = Object.keys(views);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_CHAT_VIEWS)))
    delete views[key];
  return { transcriptViews: views };
}

/** A new default. Chats that had picked that same view now simply follow it. */
export function withDefaultView(
  appearance: Appearance,
  view: TranscriptView,
): Pick<Appearance, "transcriptView" | "transcriptViews"> {
  const views = Object.fromEntries(
    Object.entries(appearance.transcriptViews).filter(([, v]) => v !== view),
  );
  return { transcriptView: view, transcriptViews: views };
}

/**
 * Claude's nudge: the view just picked is not the default and more than one
 * chat has it now. A view whose offer was turned down is not offered again.
 */
export function nudgeFor(
  appearance: Appearance,
  picked: TranscriptView,
  declined: readonly TranscriptView[],
): TranscriptView | null {
  if (picked === appearance.transcriptView || declined.includes(picked))
    return null;
  const chats = Object.values(appearance.transcriptViews).filter(
    (view) => view === picked,
  ).length;
  return chats >= 2 ? picked : null;
}

/**
 * A chat's view picked from its menu: the appearance's change, and the offer to make it the
 * default, judged on the appearance with that change.
 */
export function chooseChat(
  appearance: Appearance,
  conversationId: string,
  view: TranscriptView,
  declined: readonly TranscriptView[],
): { change: Pick<Appearance, "transcriptViews">; nudge: TranscriptView | null } {
  const change = withChatView(appearance, conversationId, view);
  return { change, nudge: nudgeFor({ ...appearance, ...change }, view, declined) };
}

/** ⌃O, as in Claude's app: the chat moves to the next view. */
export const cycleChat = (
  appearance: Appearance,
  conversationId: string,
  declined: readonly TranscriptView[],
) => chooseChat(appearance, conversationId, nextView(viewOf(appearance, conversationId)), declined);

/** The offers turned down, as kept: a list, or nothing usable. */
export function readDeclined(stored: string | null): TranscriptView[] {
  try {
    const value = JSON.parse(stored ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/** The list with one more offer turned down; the same list when it was there already. */
export const withDeclined = (list: TranscriptView[], view: TranscriptView) =>
  list.includes(view) ? list : [...list, view];
