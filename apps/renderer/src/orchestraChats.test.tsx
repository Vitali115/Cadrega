import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { ChatPresence, ExecutionSummary, OrchestraTreeState } from "@cadrega/contracts";

// They touch the page on import; the mark is the provider's class, which is what is checked.
vi.mock("./ModelPicker", () => ({ ProviderMark: ({ provider }: { provider: string }) => <i className={`provider-mark ${provider}`} /> }));
vi.mock("./Popover", () => ({ Popover: () => null }));
vi.mock("./AgentAvatar", () => ({ ExecutionMark: () => null }));
vi.mock("./models", () => ({
  modelStore: () => ({ catalog: new Cell({ models: [{ provider: "codex", model: "gpt-6", label: "GPT-6" }], errors: {} }) }),
  catalogModelLabel: (m: { label: string }) => m.label,
  thinkingLabel: (e: string) => (e === "high" ? "Alto" : e),
}));

const { chatAtWork, chatState, nestedId, parseNested } = await import("./orchestraChats");
const orchestraTree = await import("./orchestraChats");
const { Beats, OrchestraMark, ORCHESTRA_PATHS, beatAt, drawBeat, ringPath } = await import("./OrchestraMark");

const chat = (id: string, presence: Partial<ChatPresence>, status: ExecutionSummary["status"] = "running"): ExecutionSummary => ({
  id,
  conversationId: "starter",
  runId: "r",
  kind: "agent",
  name: presence.title ?? id,
  parentId: null,
  status,
  startSeq: 1,
  endSeq: null,
  lastSeq: 1,
  startedAt: 1000,
  endedAt: null,
  activations: [],
  items: 0,
  tools: 0,
  pending: 0,
  provider: presence.provider as ExecutionSummary["provider"],
  chat: { id, key: id, depth: 1, ...presence },
});

describe("a started chat's state", () => {
  it("is at work while it works, waits for a place, for its chats or for an answer", () => {
    expect(["running", "queued", "waiting", "approval"].every((s) => chatAtWork(s as never))).toBe(true);
    expect(["completed", "failed", "interrupted", "idle"].some((s) => chatAtWork(s as never))).toBe(false);
  });
  it("falls back on the summary's status when no presence came, and says an ask and a detached chat first", () => {
    const bare = { ...chat("a", {}, "stopped"), chat: { id: "a", key: "a" } };
    expect(chatState(bare)).toBe("interrupted");
    expect(chatState(chat("a", { state: "running", asks: true }))).toBe("approval");
    expect(chatState(chat("a", { state: "completed", detached: true }, "completed"))).toBe("detached");
  });
  it("names a subagent of a started chat with that chat, in one id a tab keeps", () => {
    expect(parseNested(nestedId("chat-1", "agent@x"))).toEqual({ chatId: "chat-1", executionId: "agent@x" });
    expect(parseNested("plain-execution")).toBeNull();
    expect(parseNested(null)).toBeNull();
  });
});

describe("Orchestra's mark", () => {
  it("is the person's squircle at rest, in the text's colour, breathing into their circle", () => {
    const html = renderToStaticMarkup(<OrchestraMark size={16} />);
    expect(html).toContain(`d="${ORCHESTRA_PATHS.squircle}"`);
    expect(html).toContain('stroke="currentColor"');
    expect(html).toContain('stroke-width="2"');
    expect(html).toContain('stroke-linecap="round"');
    // Still: nothing of a beat is in it until one is drawn.
    expect(html).not.toContain("<animate");
    expect(html).not.toContain("data-working");
    // A beat goes from their squircle to their circle and back, by hand.
    expect(ringPath(0)).toBe(ORCHESTRA_PATHS.squircle);
    expect(ringPath(1)).toBe(ORCHESTRA_PATHS.circle);
  });
  it("draws a beat as a turn with a spring and a breath, at rest before, between and after", () => {
    // At rest at both ends, and once the breath is over: nothing is left turned or round.
    expect(beatAt(0, 180)).toEqual({ k: 0, angle: 0 });
    expect(beatAt(1600, 180)).toEqual({ k: 0, angle: 0 });
    expect(beatAt(2900, 180)).toEqual({ k: 0, angle: 0 });
    // Half way through its breath it is the circle; the breath is the same going and coming.
    expect(beatAt(800, 180).k).toBeCloseTo(1, 5);
    expect(beatAt(400, 180).k).toBeCloseTo(beatAt(1200, 180).k, 5);
    // The turn goes past half a turn and comes back to it (the spring), either way round.
    const turns = [300, 600, 900, 1200, 1499].map((ms) => beatAt(ms, 180).angle);
    expect(Math.max(...turns)).toBeGreaterThan(180);
    expect(turns.at(-1)!).toBeCloseTo(180, 0);
    expect(beatAt(600, -180).angle).toBeCloseTo(-beatAt(600, 180).angle, 5);
  });
  it("draws a beat thirty times a second, then one timer to its end, and says its end once", () => {
    vi.useFakeTimers();
    try {
      let now = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const writes: string[] = [];
      const svg = { style: { transform: "" } } as unknown as SVGSVGElement;
      const path = { setAttribute: (_: string, d: string) => writes.push(d) } as unknown as SVGPathElement;
      const beat = drawBeat(svg, path, 180);
      let ended = 0;
      beat.onfinish = () => ended++;
      const tick = (ms: number) => {
        now += ms;
        vi.advanceTimersByTime(ms);
      };
      // The moving part: a frame every 33 ms, 49 of them in 1.6 s, not one a display frame.
      for (let i = 0; i < 48; i++) tick(33);
      expect(writes.length).toBeGreaterThanOrEqual(47);
      expect(writes.length).toBeLessThanOrEqual(50);
      tick(33);
      const drawn = writes.length;
      expect(writes.at(-1)).toBe(ORCHESTRA_PATHS.squircle);
      expect(svg.style.transform).toBe("");
      // Then nothing is drawn until the beat ends, which it says once.
      tick(1000);
      expect(writes.length).toBe(drawn);
      expect(ended).toBe(0);
      tick(500);
      expect(ended).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      // Cancelled mid way, it is at rest at once and nothing is left running.
      const other = drawBeat(svg, path, -180);
      let cancelled = 0;
      other.oncancel = () => cancelled++;
      tick(200);
      other.cancel();
      other.cancel();
      expect([cancelled, svg.style.transform, vi.getTimerCount()]).toEqual([1, "", 0]);
      clock.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });
  it("beats one at a time, each beat starting the next only while it may, and then stops by itself", () => {
    type Fake = { onfinish: (() => void) | null; oncancel: (() => void) | null; cancel: () => void };
    const made: Fake[] = [];
    const beats = new Beats(() => {
      const a: Fake = { onfinish: null, oncancel: null, cancel: () => a.oncancel?.() };
      made.push(a);
      return a;
    });
    let may = true;
    beats.start(() => may);
    expect(made).toHaveLength(1);
    // Asked again while one is under way: no second one over it.
    beats.start();
    expect(made).toHaveLength(1);
    made[0]!.onfinish!();
    expect(made).toHaveLength(2);
    // Out of sight: the beat under way ends, none follows.
    may = false;
    made[1]!.onfinish!();
    expect(made).toHaveLength(2);
    expect(beats.beating).toBe(false);
    // Back in sight, asked: it beats again.
    may = true;
    beats.start();
    expect(made).toHaveLength(3);
    // Nothing works any more: paused, the beat under way ends and nothing follows.
    beats.pause();
    made[2]!.onfinish!();
    expect(made).toHaveLength(3);
    beats.start();
    expect(made).toHaveLength(3);
    // Never allowed (reduced motion): no beat at all.
    const still = new Beats(() => {
      throw new Error("no beat");
    });
    still.start(() => false);
    expect(still.beating).toBe(false);
  });
});

describe("a tree near the person's limit", () => {
  const { allowMore, moreChats, treeUse } = orchestraTree;
  const tree = (used: number, limit: number, more = 0, full = false): OrchestraTreeState => ({
    chats: { used, limit, more },
    atOnce: { working: 2, queued: 0, limit: 4 },
    depth: { used: 2, limit: 2 },
    ...(full ? { full: { at: 1 } } : {}),
  });

  it("says its use only from three quarters of its limit, and nothing from a core that does not say", () => {
    expect(treeUse(undefined)).toBe("");
    expect(treeUse(tree(17, 24))).toBe("");
    expect(treeUse(tree(18, 24))).toBe("18 di 24 chat");
    expect(treeUse(tree(24, 24))).toBe("24 di 24 chat");
  });

  it("says nothing of a part where there is no limit: 0 is «Senza limiti», never a ceiling of zero", () => {
    const { treeFull } = orchestraTree;
    // Any number of chats under no limit: no «34 di 0 chat», no share of nothing.
    for (const used of [0, 1, 34, 5000]) expect(treeUse(tree(used, 0))).toBe("");
    // The other two limits unlocked change nothing of the line.
    expect(treeUse({ ...tree(18, 24), atOnce: { working: 18, queued: 0, limit: 0 }, depth: { used: 9, limit: 0 } })).toBe("18 di 24 chat");
    expect(treeFull(tree(24, 24, 0, true))).toBe("L'albero è arrivato a 24 chat.");
    // Never said full by the core; were it, the chats it holds, not «0 chat».
    expect(treeFull(tree(34, 0, 0, true))).toBe("L'albero è arrivato a 34 chat.");
    // «Concedi» still offers a whole number of chats.
    expect(moreChats(tree(34, 0))).toBe(8);
    expect(moreChats(tree(34, 0, 16))).toBe(8);
  });

  it("allows as many more as the setting gives a tree, at least eight", () => {
    expect(moreChats(tree(24, 24))).toBe(24);
    // Allowed 24 more once already: the next press allows the setting's 24 again, not 48.
    expect(moreChats(tree(48, 48, 24))).toBe(24);
    expect(moreChats(tree(3, 3))).toBe(8);
    expect(moreChats(tree(500, 500))).toBe(500);
  });

  it("asks the core once for the amount on the button", async () => {
    const request = vi.fn().mockResolvedValue({ allowed: 24 });
    const client = { request, error: new Cell(""), conversations: new Cell([]) } as never;
    expect(await allowMore(client, "starter", moreChats(tree(24, 24, 0, true)))).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({ method: "orchestra.more", conversationId: "starter", chats: 24 });
    // Refused: said where errors are said, and the card reads the tree again all the same.
    const error = new Cell("");
    const refusing = { request: vi.fn().mockRejectedValue(new Error("no")), error, conversations: new Cell([]) } as never;
    expect(await allowMore(refusing, "starter", 8)).toBe(false);
    expect(error.get()).toContain("no");
  });
});

// P1a (inWindow.ts): in another Computer's page inside this Mac's window, a started chat's side
// would be that Computer's layout; it comes in front instead (the shell qualifies it by channel).
it("opens a started chat in front rather than at the side, in another Computer's page inside this Mac's window", async () => {
  const was = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { ...(was as object), cadregaDesktop: { computer: "Studio", inWindow: true } };
  try {
    const { openSideChat, setChatOpener } = await import("./orchestraChats");
    const opened = vi.fn();
    setChatOpener(opened);
    openSideChat({} as never, "owner", "c-1", "Una chat");
    expect(opened).toHaveBeenCalledWith("c-1");
  } finally {
    (globalThis as { window?: unknown }).window = was;
  }
});
