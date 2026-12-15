import { describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { ModelSelection, VoiceSettings } from "@cadrega/contracts";

vi.mock("../models", () => ({ modelStore: () => ({}) }));
vi.mock("../voice/session", () => ({ voiceSession: () => ({}) }));
vi.mock("../voice/settings", () => ({ voiceSettings: () => ({}) }));
const { startPillVoice } = await import("./voiceStart");

describe("a voice call from the pill (voiceStart.ts)", () => {
  it("starts on the engine Settings says now, not on the one the pill read when it opened", async () => {
    // The pill read «codex» when it opened; the app's window has since chosen another voice.
    const state = new Cell({ realtime: { engine: "codex" } } as unknown as VoiceSettings);
    const order: string[] = [];
    const settings = {
      state,
      load: vi.fn(async (again?: boolean) => {
        order.push(`load ${again ? "again" : "cached"}`);
        if (again) state.set({ realtime: { engine: "openai" } } as unknown as VoiceSettings);
        return true;
      }),
    };
    const start = vi.fn(async (options: { selection: ModelSelection }) => void order.push(`start ${options.selection.provider}`));
    const selection = vi.fn((engine: string): ModelSelection => ({ provider: engine === "codex" ? "codex" : "claude", model: "", effort: "", fast: false }));
    await expect(startPillVoice({} as never, { settings: settings as never, start, selection })).resolves.toBeNull();
    expect(selection).toHaveBeenCalledWith("openai");
    expect(order).toEqual(["load again", "start claude"]);
  });

  it("does not start when the fresh read fails to come", async () => {
    const settings = { state: new Cell({ realtime: { engine: "codex" } } as unknown as VoiceSettings), load: vi.fn().mockRejectedValue(new Error("core gone")) };
    const start = vi.fn();
    await expect(startPillVoice({} as never, { settings: settings as never, start, selection: () => ({ provider: "codex", model: "", effort: "", fast: false }) })).rejects.toThrow("core gone");
    expect(start).not.toHaveBeenCalled();
  });
});
