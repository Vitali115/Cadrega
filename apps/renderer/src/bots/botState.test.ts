import { describe, expect, it } from "vitest";
import type { BotPulse, Conversation } from "@cadrega/contracts";
import { avatarStateOf, SETTLED_MS } from "./botState";

const bot = (patch: Partial<Conversation> = {}): Conversation =>
  ({ id: "b", title: "B", cwd: "/", provider: "codex", model: "", state: "idle", runId: null, updatedAt: 0, bot: { name: "B" }, ...patch }) as Conversation;
const pulse = (patch: Partial<BotPulse>): BotPulse => ({ doing: "idle", at: 1000, ...patch });

describe("avatarStateOf", () => {
  it("rests without a turn, and shows a turn's outcome for 8 s, as Grok Bot does", () => {
    expect(avatarStateOf(bot(), undefined, 5000)).toBe("idle");
    const ended = pulse({ event: { type: "ended", at: 1000, status: "completed" } });
    expect(avatarStateOf(bot(), ended, 1000 + SETTLED_MS - 1)).toBe("done");
    expect(avatarStateOf(bot(), ended, 1000 + SETTLED_MS)).toBe("idle");
    expect(avatarStateOf(bot(), pulse({ event: { type: "ended", at: 1000, status: "failed" } }), 2000)).toBe("failed");
    expect(avatarStateOf(bot(), pulse({ event: { type: "ended", at: 1000, status: "interrupted" } }), 2000)).toBe("idle");
  });

  it("shows what a running turn does: text, thinking, tools, agents, messages", () => {
    const running = bot({ runId: "r" });
    expect(avatarStateOf(running, pulse({ doing: "writing" }), 2000)).toBe("streaming");
    expect(avatarStateOf(running, pulse({ doing: "reasoning" }), 2000)).toBe("thinking");
    expect(avatarStateOf(running, pulse({ doing: "tool", tool: "command" }), 2000)).toBe("running");
    expect(avatarStateOf(running, pulse({ doing: "tool", tool: "web" }), 2000)).toBe("searching");
    expect(avatarStateOf(running, pulse({ doing: "tool", tool: "file.change" }), 2000)).toBe("coding");
    expect(avatarStateOf(running, pulse({ doing: "tool", tool: "notice" }), 2000)).toBe("working");
    expect(avatarStateOf(running, pulse({ doing: "agents" }), 2000)).toBe("orbit");
    expect(avatarStateOf(running, pulse({ doing: "writing", event: { type: "sent", at: 1500 } }), 2000)).toBe("sending");
    expect(avatarStateOf(running, undefined, 2000)).toBe("working");
  });

  it("waits for the person before anything else", () => {
    expect(avatarStateOf(bot({ runId: "r", state: "approval" }), pulse({ doing: "writing" }), 2000)).toBe("waiting");
  });
});
