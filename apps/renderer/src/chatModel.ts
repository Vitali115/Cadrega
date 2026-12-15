/**
 * The model a composer shows and sends for its chat (docs/settings.md › «Modello della
 * chat»). An existing chat runs on its own model: the composer shows it, whatever the
 * loadout does and whenever the chat's update arrives. The person's pick is one command,
 * `conversation.configure`; the composer shows the pick while it is on its way, and its
 * message waits for it. A message carries a selection only to a new chat. The loadout's
 * default is for new chats only. 16 November 2026: a chat on Fable ran on Opus after a
 * restart; the core is the authority (packages/core/src/engine.ts › «The chat's model»).
 */
import { sameInstance, modelMatches, type Conversation, type ModelDescriptor, type ModelSelection } from "@cadrega/contracts";

export type ChatModel = {
  /** What the model button shows and a message carries. */
  selection: ModelSelection;
  /** The person's pick in this composer, while its `conversation.configure` is on its way. */
  picked: ModelSelection | null;
  /** The person picked here: the loadout no longer changes a new chat's selection. */
  touched: boolean;
};

/** The chat's own model, once it has one: a chat just made has none until its first turn. */
export function chatSelection(c: Conversation | undefined): ModelSelection | undefined {
  return c?.model
    ? { provider: c.provider, providerInstanceId: c.providerInstanceId, model: c.model, effort: c.effort ?? "", fast: c.fast ?? false }
    : undefined;
}

const equal = (a: ModelSelection, b: ModelSelection) =>
  a.provider === b.provider &&
  (a.providerInstanceId ?? "") === (b.providerInstanceId ?? "") &&
  a.model === b.model &&
  (a.effort ?? "") === (b.effort ?? "") &&
  !!a.fast === !!b.fast;

/** The same model, effort and account: the provider's «default» and the id it stands for are one row. */
export function sameSelection(a: ModelSelection, b: ModelSelection, models: ModelDescriptor[]) {
  if (!sameInstance(a, b) || (a.effort ?? "") !== (b.effort ?? "") || !!a.fast !== !!b.fast) return false;
  return a.model === b.model || models.some((m) => modelMatches(m, a) && modelMatches(m, b));
}

/**
 * The chat's update arrived or changed (its turn, Orchestra, another composer of the
 * same chat): the composer shows it. A pick of this composer's still on its way stays
 * until the chat shows it, or its configure has answered (`settled`).
 */
export function followChat(state: ChatModel, chat: ModelSelection | undefined, models: ModelDescriptor[]): ChatModel {
  if (!chat) return state;
  if (state.picked && !sameSelection(state.picked, chat, models)) return state;
  if (!state.picked && equal(state.selection, chat)) return state;
  return { ...state, selection: chat, picked: null };
}

/** The loadout's default: a new chat's composer before the person picks. Never an existing chat's. */
export function followLoadout(state: ChatModel, hasChat: boolean, defaults: ModelSelection): ChatModel {
  return hasChat || state.touched || equal(state.selection, defaults) ? state : { ...state, selection: defaults };
}

/** The person's pick in this composer. */
export function pick(_state: ChatModel, selection: ModelSelection): ChatModel {
  return { selection, picked: selection, touched: true };
}

/** The pick's `conversation.configure` answered, done or refused: the composer shows the chat's model again. */
export function settled(state: ChatModel, chat: ModelSelection | undefined): ChatModel {
  return { ...state, picked: null, selection: chat ?? state.selection };
}

/** What a message carries: a selection only to a chat it makes. An existing chat runs on its own. */
export function messageSelection(selection: ModelSelection, newChat: boolean): { selection?: ModelSelection } {
  return newChat ? { selection } : {};
}

/**
 * «non disponibile» on the button: only after the provider refused this model for this chat
 * (`modelRefused`), until the pick changes. Never a guess from a list.
 */
export function unavailable(selection: ModelSelection, chat: Conversation | undefined) {
  return !!chat?.modelRefused && chat.modelRefused === selection.model && sameInstance(chat, selection);
}
