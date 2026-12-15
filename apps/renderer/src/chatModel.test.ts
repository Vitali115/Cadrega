/**
 * The model a composer shows and sends for its chat (chatModel.ts; docs/settings.md ›
 * «Modello della chat»): an existing chat's selection comes from the chat, whatever the
 * loadout does and whenever it arrives; the person's pick is `conversation.configure`, shown
 * while it is on its way; a message carries a selection only to a new chat; «non disponibile»
 * comes only from the provider's refusal.
 */
import { describe, expect, it } from "vitest";
import type { Conversation, ModelDescriptor, ModelSelection } from "@cadrega/contracts";
import { chatSelection, followChat, followLoadout, messageSelection, pick, settled, unavailable, type ChatModel } from "./chatModel";

const row = (label: string, id: string, isDefault: boolean): ModelDescriptor => ({
  provider: "claude",
  model: isDefault ? "default" : id,
  ...(isDefault ? { resolvedModel: id, aliases: [id] } : {}),
  label,
  description: "",
  efforts: ["high"],
  effort: "high",
  fast: false,
  isDefault,
});
const fableDefault = [row("Fable 5.2", "claude-fable-5-2", true), row("Opus 5.5", "claude-opus-5-5", false)];
const opusDefault = [row("Opus 5.5", "claude-opus-5-5", true), row("Fable 5.2", "claude-fable-5-2", false)];
const sel = (model: string, more: Partial<ModelSelection> = {}): ModelSelection => ({ provider: "claude", model, effort: "high", fast: false, ...more });
const chat = (model: string, more: Partial<Conversation> = {}) =>
  chatSelection({ id: "c", provider: "claude", model, effort: "high", fast: false, ...more } as Conversation);
const start = (selection: ModelSelection): ChatModel => ({ selection, picked: null, touched: false });

describe("an existing chat's composer", () => {
  it("shows the chat's model whatever the loadout does, and whenever the chat arrives", () => {
    // Mounted before the chat list arrived: a new chat's state, on the loadout's default.
    let s = start(sel("default"));
    s = followLoadout(s, false, sel("claude-opus-5-5"));
    expect(s.selection.model).toBe("claude-opus-5-5");
    s = followChat(s, chat("claude-fable-5-2"), opusDefault);
    expect(s.selection.model).toBe("claude-fable-5-2");
    // The loadout loads again, or the person edits it in Settings: the chat keeps Fable.
    s = followLoadout(s, true, sel("claude-opus-5-5"));
    expect(s.selection.model).toBe("claude-fable-5-2");
    // The chat first, the loadout after.
    let t = followChat(start(sel("default")), chat("claude-fable-5-2"), fableDefault);
    t = followLoadout(t, true, sel("claude-opus-5-5", { effort: "xhigh" }));
    expect(t.selection).toEqual(chat("claude-fable-5-2"));
  });

  it("shows the person's pick while its configure is on its way, then the chat's model again", () => {
    let s = followChat(start(sel("default")), chat("claude-fable-5-2"), opusDefault);
    // Opus is the default row now: the picker's row is "default".
    s = pick(s, sel("default"));
    // The chat's update from before the configure landed: the pick stays shown.
    s = followChat(s, chat("claude-fable-5-2"), opusDefault);
    expect(s.selection.model).toBe("default");
    // The core saved "default" as the real id: the same row, the pick is done.
    s = followChat(s, chat("claude-opus-5-5"), opusDefault);
    expect(s.picked).toBeNull();
    expect(s.selection.model).toBe("claude-opus-5-5");
    // Orchestra moves the chat later: the composer follows.
    s = followChat(s, chat("gpt-6", { provider: "codex" }), opusDefault);
    expect(s.selection).toMatchObject({ provider: "codex", model: "gpt-6" });
    // A configure refused: the composer shows what the chat still runs on.
    let r = pick(followChat(start(sel("default")), chat("claude-fable-5-2"), opusDefault), sel("claude-opus-5-5"));
    r = settled(r, chat("claude-fable-5-2"));
    expect(r).toMatchObject({ picked: null, selection: chat("claude-fable-5-2") });
  });

  it("sends a selection only with the message that makes a chat", () => {
    expect(messageSelection(sel("claude-opus-5-5"), true)).toEqual({ selection: sel("claude-opus-5-5") });
    expect(messageSelection(sel("claude-opus-5-5"), false)).toEqual({});
  });

  it("keeps a new chat's composer on the loadout until the person picks", () => {
    let s = followLoadout(start(sel("default")), false, sel("claude-opus-5-5"));
    expect(s.selection.model).toBe("claude-opus-5-5");
    s = pick(s, sel("claude-fable-5-2"));
    s = followLoadout(s, false, sel("claude-opus-5-5", { effort: "xhigh" }));
    expect(s.selection.model).toBe("claude-fable-5-2");
    // A chat without a model yet (made, its first turn not landed) changes nothing.
    expect(followChat(s, chat(""), opusDefault)).toBe(s);
  });

  it("says «non disponibile» only after the provider refused that model for this chat, until the pick changes", () => {
    const refused = { id: "c", provider: "claude", model: "claude-fable-5-2", modelRefused: "claude-fable-5-2" } as Conversation;
    expect(unavailable(sel("claude-fable-5-2"), refused)).toBe(true);
    // Another pick in the composer, another account: not that refusal.
    expect(unavailable(sel("claude-opus-5-5"), refused)).toBe(false);
    expect(unavailable(sel("claude-fable-5-2", { providerInstanceId: "claude:lavoro" }), refused)).toBe(false);
    // Nothing refused, no chat yet: never a guess from a list.
    expect(unavailable(sel("claude-fable-5-2"), { ...refused, modelRefused: undefined })).toBe(false);
    expect(unavailable(sel("claude-fable-5-2"), undefined)).toBe(false);
  });

});
