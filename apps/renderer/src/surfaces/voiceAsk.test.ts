import { beforeEach, describe, expect, it } from "vitest";
import type { ModelSelection } from "@cadrega/contracts";
import { VOICE_ASK_FRESH_MS, freshVoiceAsk, resetVoiceAsks, startAskedVoice } from "../notch/voiceAsk";

const selection: ModelSelection = { provider: "codex", model: "gpt-6", effort: "high", fast: false };

function deps(fail?: string) {
  const calls: string[] = [];
  return {
    calls,
    start: async (options: { conversationId?: string; selection?: ModelSelection; onConversation?: (id: string) => void }) => {
      if (fail) throw new Error(fail);
      calls.push(`start ${options.conversationId ?? "new"} ${options.selection?.model ?? "-"}`);
      options.onConversation?.("made-by-core");
    },
    create: async (cwd: string, chosen: ModelSelection | undefined) => {
      calls.push(`create ${cwd} ${chosen?.provider ?? "-"}`);
      return { id: "made-here" };
    },
    select: (id: string) => void calls.push(`select ${id}`),
  };
}

describe("a realtime voice the native composer asks the island's page for", () => {
  beforeEach(resetVoiceAsks);

  it("starts each ask once, and never an old one", () => {
    const now = 1_800_000_000_000;
    expect(freshVoiceAsk({ n: 1, at: now }, now + 50)).toBe(true);
    // The context is told again at every change: the same ask is not a second call.
    expect(freshVoiceAsk({ n: 1, at: now }, now + 900)).toBe(false);
    expect(freshVoiceAsk({ n: 2, at: now }, now + 1000)).toBe(true);
    // A page made again long after the press does not start what the composer already gave up on.
    resetVoiceAsks();
    expect(freshVoiceAsk({ n: 3, at: now }, now + VOICE_ASK_FRESH_MS + 1)).toBe(false);
    expect(freshVoiceAsk({ n: 3, at: now }, now + VOICE_ASK_FRESH_MS)).toBe(true);
  });

  it("calls on the chat it names, with the model the composer shows", async () => {
    const d = deps();
    expect(await startAskedVoice({ n: 1, at: 0, chat: "c1", selection }, d)).toBeNull();
    expect(d.calls).toEqual(["start c1 gpt-6"]);
  });

  it("without a project lets the core make the chat, and brings it in front", async () => {
    const d = deps();
    expect(await startAskedVoice({ n: 1, at: 0, chat: null, cwd: null, selection }, d)).toBeNull();
    expect(d.calls).toEqual(["start new gpt-6", "select made-by-core"]);
  });

  it("in a folder makes the chat there first, in front, then calls on it", async () => {
    const d = deps();
    expect(await startAskedVoice({ n: 1, at: 0, cwd: "/work/app", selection }, d)).toBeNull();
    expect(d.calls).toEqual(["create /work/app codex", "select made-here", "start made-here gpt-6"]);
  });

  it("says what went wrong as a person reads it", async () => {
    expect(await startAskedVoice({ n: 1, at: 0, chat: "c1" }, deps("La chat vocale è già attiva"))).toBe("La chat vocale è già attiva");
  });
});
