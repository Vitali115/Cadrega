/**
 * The turn plan's races and boundaries (docs/piano-di-turno.md), from the two independent readings
 * (fd585a8e, 19a473b8) as the conductor decided them on 1 Dec 2026: a call belongs to the run it was
 * made in; a retry is the same tool use or the same MCP request (its JSON-RPC id with its type, a
 * long one hashed whole), never a time window; a cancelled call is never applied; the record is a
 * read-only derivation of the run's last-created plan item that is a list, the timeline checklist's
 * own rule, and a provider's item is never touched; the end rule on Cadrega's item and on the
 * record; the raw call matched by its exact server; the close by the run's final outcome; the open
 * list as live state, never journaled; the bridge lets a client end its MCP session.
 * A provider's items reaching the journal as on the main line: turn-plan-journal.test.ts. A
 * sub-agent's call, denied before it runs: providers/src/provider-turn-mcp.test.ts.
 */
import { afterEach, describe, expect, it } from "vitest";
import { isTurnPlanTool, turnPlanPosition, type Push, type SavedEvent } from "@cadrega/contracts";
import { TurnEmitter } from "../../providers/src/types";
import { TURN_CANCELLED, TURN_EARLIER_RUN } from "./turn-plan";
import { checklistOf, FIVE, planner, statuses, turnCore } from "./turn-plan.harness";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const rawCalls = (events: SavedEvent[]) => events.filter((e) => (e.type === "item.start" && isTurnPlanTool(e.item.activity, "claude")) || /mcp__cadrega_turn__update_plan/.test(JSON.stringify(e)));
const planParts = (events: SavedEvent[]) => events.filter((e): e is Extract<SavedEvent, { type: "item.part" }> => e.type === "item.part" && e.part.kind === "plan");
/** A provider's own plan item, as Codex's normalizer projects turn/plan/updated. */
const native = (emit: TurnEmitter, key: string, steps: Array<{ content?: string; step?: string; status: string }>, extra: Record<string, unknown> = {}) => {
  emit.start(key, "tool", "Plan", "", { itemId: key }, { activity: { kind: "plan", scope: "turn", planActionable: false } });
  emit.snapshot(key, { id: "plan", kind: "plan", format: "json" }, JSON.stringify({ ...extra, steps }));
};

describe("1. a call belongs to the run it was made in", () => {
  it("a retry of an earlier run's call, from the session kept for background work, never touches the next run's list", async () => {
    let turns = 0;
    const said: string[] = [];
    const runtime = { key: "", liveTasks: () => 1, stopTask: async () => {}, close: async () => {} };
    const { chat, run, finish, shown } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        if (++turns === 1) {
          said.push((await p.call({ items: FIVE }, "previous")).text);
          ctx.keepRuntime?.(runtime as never);
          return;
        }
        // The same tool use again: answered as it was, nothing applied.
        said.push((await p.send({ items: FIVE }, "previous")).text);
      },
    });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    await run(c, "unrelated");
    await finish(c);
    expect(said).toEqual(["Plan shown (5 steps).", "Plan shown (5 steps)."]);
    expect(shown(c.id).plan).toBeUndefined();
  });
});

describe("2. a retry is the same tool use or the same MCP request", () => {
  it("the same JSON-RPC request in the same session is applied once; two requests are two calls, however close", async () => {
    const answers: Array<{ status: number; text: string; error: boolean }> = [];
    const lists: string[][] = [];
    const { chat, run, finish, shown } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        await p.call({ items: FIVE });
        answers.push(await p.raw(9001, { advance: true }));
        answers.push(await p.raw(9001, { advance: true }));
        lists.push(statuses(shown(ctx.conversationId).plan?.steps));
        await p.send({ advance: true });
        await p.send({ advance: true });
        lists.push(statuses(shown(ctx.conversationId).plan?.steps));
      },
    });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    expect(answers).toEqual([
      { status: 200, text: "Plan updated: step 2 of 5 is in progress.", error: false },
      { status: 200, text: "Plan updated: step 2 of 5 is in progress.", error: false },
    ]);
    expect(lists).toEqual([
      ["completed", "in_progress", "pending", "pending", "pending"],
      ["completed", "completed", "completed", "in_progress", "pending"],
    ]);
  });

  it("a numeric id and its string twin are two requests; two long string ids sharing their first 200 characters are two requests (the second reading's probe 1)", async () => {
    const answers: string[] = [];
    const { chat, run, finish } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        await p.send({ items: FIVE });
        answers.push((await p.raw(9999, { advance: true })).text);
        answers.push((await p.raw("9999", { advance: true })).text);
        const long = "r".repeat(300);
        answers.push((await p.raw(`${long}-a`, { advance: true })).text);
        answers.push((await p.raw(`${long}-b`, { advance: true })).text);
        // Each again: its own answer, nothing applied.
        answers.push((await p.raw("9999", { advance: true })).text);
        answers.push((await p.raw(`${long}-a`, { advance: true })).text);
      },
    });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    expect(answers).toEqual([
      "Plan updated: step 2 of 5 is in progress.",
      "Plan updated: step 3 of 5 is in progress.",
      "Plan updated: step 4 of 5 is in progress.",
      "Plan updated: step 5 of 5 is in progress.",
      "Plan updated: step 3 of 5 is in progress.",
      "Plan updated: step 4 of 5 is in progress.",
    ]);
  });

  it("a call cancelled by its own request is never applied, and is no call to answer again (the second reading's probe 5)", async () => {
    let said = "";
    let after: string[] = [];
    const { chat, run, finish, engine, shown } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        await p.call({ items: FIVE });
        const call = (engine as unknown as { turnPlanCall(chat: string, args: unknown, meta: unknown, signal: AbortSignal): string }).turnPlanCall.bind(engine);
        try {
          call(ctx.conversationId, { advance: true }, { toolUseId: "cancelled" }, AbortSignal.abort());
        } catch (error) {
          said = (error as Error).message;
        }
        after = statuses(shown(ctx.conversationId).plan?.steps);
        // The same tool use once more, not cancelled: a call of its own, applied.
        call(ctx.conversationId, { advance: true }, { toolUseId: "cancelled" }, new AbortController().signal);
      },
    });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    expect(said).toBe(TURN_CANCELLED);
    expect(after).toEqual(["in_progress", "pending", "pending", "pending", "pending"]);
    expect(statuses(shown(c.id).plan?.steps)).toEqual(["completed", "completed", "pending", "pending", "pending"]);
  });
});

describe("3. the record reads the run's last-created list, as the timeline's checklist does, and touches no provider item", () => {
  it("in every interleaving the record and the checklist agree; Cadrega's update after a provider's list is a new item; the provider's item stays as written", async () => {
    const steps: Array<{ record: string[]; checklist: string[]; source?: string }> = [];
    let journalOf!: () => Promise<SavedEvent[]>;
    const { chat, run, finish, shown, journal, engine } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        const look = async () => {
          const plan = shown(ctx.conversationId).plan;
          steps.push({ record: (plan?.steps ?? []).map((s) => `${s.content}:${s.status[0]}`), checklist: (checklistOf(await journalOf(), ctx.runId) ?? []).map((s) => `${s.content}:${s.status[0]}`), source: plan?.source });
        };
        await p.call({ items: [{ content: "Ours one", status: "in_progress" }, { content: "Ours two", status: "pending" }] });
        await look();
        // A provider's own list, created after ours: it is the list now.
        native(p.emit, "native-1", [{ content: "Theirs", status: "in_progress" }]);
        await look();
        // Ours updated: a new item, the last created.
        await p.call({ advance: true });
        await look();
        // The provider updates its item in place: ours is still the last created.
        native(p.emit, "native-1", [{ content: "Theirs", status: "completed" }]);
        await look();
        // A new provider item, then a partial JSON of it: no list reads, here as in the checklist, until it does.
        p.emit.start("native-2", "tool", "Plan", "", { itemId: "native-2" }, { activity: { kind: "plan", scope: "turn", planActionable: false } });
        p.emit.partDelta("native-2", { id: "plan", kind: "plan", format: "json" }, '{"steps": [{"content": "Late", "sta');
        await look();
        p.emit.partDelta("native-2", { id: "plan", kind: "plan", format: "json" }, 'tus": "pending"}]}');
        await look();
      },
    });
    const c = await chat("claude");
    journalOf = async () => {
      await engine.flush();
      return journal(c);
    };
    await run(c);
    await finish(c);
    expect(steps.map((s) => s.record)).toEqual([
      ["Ours one:i", "Ours two:p"],
      ["Theirs:i"],
      ["Ours one:c", "Ours two:i"],
      ["Ours one:c", "Ours two:i"],
      [],
      ["Late:p"],
    ]);
    for (const s of steps) expect(s.checklist).toEqual(s.record);
    expect(steps.map((s) => s.source)).toEqual(["cadrega", "provider", "cadrega", "cadrega", undefined, "provider"]);
    // The provider's items, as they were written; Cadrega's in two items.
    const events = journal(c);
    expect(planParts(events).filter((e) => events.some((x) => x.type === "item.start" && x.item.id === e.itemId && x.item.native?.itemId === "native-1")).map((e) => JSON.parse(e.text).steps)).toEqual([
      [{ content: "Theirs", status: "in_progress" }],
      [{ content: "Theirs", status: "completed" }],
    ]);
    expect(events.filter((e) => e.type === "item.start" && e.item.title === "Plan" && !e.item.native?.itemId)).toHaveLength(2);
  });

  it("a provider's 13-step list with the 13th at work reads «13 di 13», with the app «plan» off (the second reading's probe 2)", async () => {
    let open: ReturnType<typeof turnPlanPosition> | undefined;
    const { chat, run, finish, shown, journal } = await turnCore(cleanup, {
      codex: async (ctx) => {
        const e = new TurnEmitter(ctx);
        native(e, "native", Array.from({ length: 13 }, (_, i) => ({ step: `native step ${i + 1}`, status: i === 12 ? "inProgress" : "completed" })), { explanation: "why" });
        open = turnPlanPosition(shown(ctx.conversationId).plan!);
        e.complete("native");
      },
    }, { apps: { on: new Set() } });
    const c = await chat("codex");
    await run(c);
    await finish(c);
    expect(open).toEqual({ at: 13, total: 13, done: false });
    expect(JSON.stringify(journal(c))).toContain("native step 13");
    expect(JSON.stringify(journal(c))).toContain('\\"explanation\\":\\"why\\"');
    expect(shown(c.id).plan?.steps).toHaveLength(13);
  });

  it("an actionable proposal and a child's list keep their rows and are no candidates; the bootstrap tells an open native list (the second reading's probe 6)", async () => {
    let boot: { conversations: Array<{ id: string; plan?: { steps: unknown[] } }> } | undefined;
    const { chat, run, finish, engine, journal } = await turnCore(cleanup, {
      codex: async (ctx) => {
        const e = new TurnEmitter(ctx);
        e.start("proposal", "tool", "proposal", "", { itemId: "proposal" }, { activity: { kind: "plan", planActionable: true } });
        e.snapshot("proposal", { id: "proposal", kind: "plan", format: "text" }, "Proposed design");
        e.start("child", "tool", "child plan", "", { itemId: "child" }, { activity: { kind: "plan" }, agent: { id: "child", name: "Child" } } as never);
        e.snapshot("child", { id: "plan", kind: "plan", format: "json" }, JSON.stringify({ steps: [{ step: "Child", status: "pending" }] }));
        native(e, "native", FIVE);
        boot = (await engine.request({ method: "bootstrap" })) as never;
      },
    });
    const c = await chat("codex");
    await run(c);
    await finish(c);
    expect(boot!.conversations.find((x) => x.id === c.id)!.plan!.steps).toHaveLength(5);
    const starts = journal(c).flatMap((e) => (e.type === "item.start" ? [e.item.native?.itemId] : []));
    expect(starts).toEqual(expect.arrayContaining(["proposal", "child", "native"]));
  });
});

describe("4. the end rule: Cadrega's item and the record; a provider's item as its provider left it", () => {
  it("a provider's list ended regularly with a step in progress: the record completes it, the provider's item and the checklist stay as written", async () => {
    const { chat, run, finish, shown, journal } = await turnCore(cleanup, {
      codex: async (ctx) => native(new TurnEmitter(ctx), "plan", [{ step: "Inspect", status: "completed" }, { step: "Patch", status: "inProgress" }, { step: "Ship", status: "pending" }]),
    });
    const c = await chat("codex");
    const r = await run(c);
    await finish(c);
    expect(shown(c.id).plan).toMatchObject({ source: "provider", ended: "completed", steps: [{ status: "completed" }, { status: "completed" }, { status: "pending" }] });
    expect(statuses(checklistOf(journal(c), r.id))).toEqual(["completed", "in_progress", "pending"]);
    expect(planParts(journal(c))).toHaveLength(1);
  });

  it("Cadrega's own list ended regularly: its item is closed in place, never a new one", async () => {
    const { chat, run, finish, shown, journal } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        await p.call({ items: FIVE });
        native(p.emit, "native", [{ content: "Theirs", status: "in_progress" }]);
      },
    });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    const events = journal(c);
    const ours = events.filter((e) => e.type === "item.start" && e.item.title === "Plan" && !e.item.native?.itemId);
    expect(ours).toHaveLength(1);
    const oursParts = planParts(events).filter((e) => e.type === "item.part" && ours.some((o) => o.type === "item.start" && o.item.id === e.itemId));
    expect(JSON.parse(oursParts.at(-1)!.text).steps[0].status).toBe("completed");
    // The record reads the last created, the provider's, closed for the record only.
    expect(shown(c.id).plan).toMatchObject({ source: "provider", ended: "completed", steps: [{ content: "Theirs", status: "completed" }] });
  });
});

describe("5. the raw call by its exact server", () => {
  it("another server's update_plan keeps its row; ours never reaches the journal", async () => {
    const { chat, run, finish, journal } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        p.emit.start("foreign", "tool", "Foreign", "", {}, { activity: { kind: "mcp", server: "cadrega_turn_archive", tool: "update_plan" } });
        p.emit.start("foreign-2", "tool", "Foreign 2", "", {}, { activity: { kind: "mcp", tool: "mcp__cadrega_turn_archive__update_plan", server: "cadrega_turn_archive" } });
        await p.call({ items: FIVE });
      },
    });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    const titles = journal(c).flatMap((e) => (e.type === "item.start" ? [e.item.title] : []));
    expect(titles).toEqual(expect.arrayContaining(["Foreign", "Foreign 2"]));
    expect(rawCalls(journal(c))).toEqual([]);
  });
});

describe("6. the list closes with the run's final outcome", () => {
  it("cleanup that fails after the adapter returned: the run failed, its step in progress stays in progress", async () => {
    const { chat, run, finish, shown, journal } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        await p.call({ items: FIVE });
      },
    }, { browser: async () => ({ access: { url: "http://127.0.0.1:1/browser", token: "t" }, close: async () => { throw new Error("the browser would not close"); } }) });
    const c = await chat("claude");
    const r = await run(c);
    await finish(c);
    expect(shown(c.id).plan).toMatchObject({ ended: "failed", steps: [{ status: "in_progress" }, { status: "pending" }, { status: "pending" }, { status: "pending" }, { status: "pending" }] });
    expect(statuses(checklistOf(journal(c), r.id))[0]).toBe("in_progress");
  });

  it("a Stop during cleanup: the run is interrupted, its step in progress stays in progress", async () => {
    let stop = () => {};
    const { chat, run, finish, shown, engine } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        await p.call({ items: FIVE });
      },
    }, {
      browser: async () => ({
        access: { url: "http://127.0.0.1:1/browser", token: "t" },
        close: async () => {
          stop();
          await new Promise((resolve) => setTimeout(resolve, 50));
        },
      }),
    });
    const c = await chat("claude");
    const r = await run(c);
    stop = () => void engine.request({ method: "run.cancel", conversationId: c.id, target: { kind: "run", runId: r.id } });
    await finish(c);
    expect(shown(c.id).plan).toMatchObject({ ended: "interrupted", steps: [{ status: "in_progress" }, { status: "pending" }, { status: "pending" }, { status: "pending" }, { status: "pending" }] });
  });
});

describe("7. the open list is live state, never journaled", () => {
  it("each change is pushed with the record, outside the journal; what is stored is the list as the run ended, in the end's record", async () => {
    const counts: number[] = [];
    const { chat, run, finish, journal, pushes, engine } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        await p.call({ items: FIVE });
        for (let i = 0; i < counts.length; i++) await p.call({ advance: true });
      },
    });
    const c = await chat("claude");
    const stored = () => journal(c).filter((e) => e.type === "conversation");
    const recordsOf = (runId: string) => {
      const events = journal(c);
      const start = events.find((e) => e.type === "turn.started" && e.turn.runId === runId)!.seq;
      const end = events.find((e) => e.type === "turn.completed" && e.context?.runId === runId)!.seq;
      return events.filter((e) => e.type === "conversation" && e.seq >= start && e.seq <= end).length;
    };
    counts.push(0);
    const one = await run(c);
    await finish(c);
    counts.push(0, 0, 0);
    const before = pushes.length;
    const four = await run(c, "again");
    await finish(c);
    expect(recordsOf(four.id)).toBe(recordsOf(one.id));
    for (const e of stored()) if (e.type === "conversation" && e.conversation.plan) expect(e.conversation.plan.ended).toBeDefined();
    const live = pushes
      .slice(before)
      .flatMap((p: Push) => (p.type === "events" ? p.events : []))
      .filter((e) => e.type === "conversation" && e.conversation.plan && !e.conversation.plan.ended);
    expect(live.length).toBeGreaterThanOrEqual(4);
    expect(engine.conversations.get(c.id)!.plan).toMatchObject({ ended: "completed", steps: [{ status: "completed" }, { status: "completed" }, { status: "completed" }, { status: "completed" }, { status: "completed" }] });
  });
});

describe("8. the bridge lets a client end its MCP session (the second reading's probe 7)", () => {
  it("an authenticated DELETE with the session's id ends it upstream", async () => {
    const { SessionMcp } = await import("../../providers/src/session-mcp");
    let status = 0;
    let after = 0;
    const { chat, run, finish } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        const bridge = await SessionMcp.open(ctx, ctx.signal);
        try {
          const access = bridge!.access.turn!;
          status = (await fetch(access.url, { method: "DELETE", headers: { Authorization: `Bearer ${access.token}`, "mcp-session-id": p.transport.sessionId! } })).status;
          // The session is gone upstream: its next request starts again (404).
          after = (await p.raw(1, { items: FIVE })).status;
        } finally {
          await bridge!.bridge.close();
        }
      },
    });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    expect(status).toBe(200);
    expect(after).toBe(404);
  });
});

describe("9 and 10. the diagnostic's steps, and a call that names no tool use", () => {
  it("the diagnostic keeps five steps of work, none of them the answer", async () => {
    const { demo } = await import("../../providers/src/demo");
    const { chat, run, finish, journal } = await turnCore(cleanup, { demo });
    const c = await chat("demo");
    await run(c, "piano 5 3");
    await finish(c);
    const words = planParts(journal(c)).flatMap((e) => JSON.parse(e.text).steps.map((s: { content: string }) => s.content));
    expect(words.length).toBeGreaterThan(0);
    expect(words.some((w: string) => /rispost|answer/i.test(w))).toBe(false);
  });

  it("an older CLI's call with no tool use in _meta: applied, and known by its MCP request when sent again", async () => {
    const said: string[] = [];
    const { chat, run, finish, shown } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        said.push((await p.send({ items: FIVE })).text);
        said.push((await p.raw(77, { advance: true })).text);
        said.push((await p.raw(77, { advance: true })).text);
      },
    });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    expect(said).toEqual(["Plan shown (5 steps).", "Plan updated: step 2 of 5 is in progress.", "Plan updated: step 2 of 5 is in progress."]);
    expect(statuses(shown(c.id).plan?.steps)).toEqual(["completed", "completed", "pending", "pending", "pending"]);
  });
});

describe("11. the third reading", () => {
  it("a call whose tool use appeared in an earlier run, first delivered in the next one, is refused and changes nothing", async () => {
    let turns = 0;
    const said: string[] = [];
    const runtime = { key: "", liveTasks: () => 1, stopTask: async () => {}, close: async () => {} };
    const { chat, run, finish, shown } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const p = await planner(cleanup, ctx);
        if (++turns === 1) {
          // The row of a call made in this run, whose request has not come yet.
          p.row("late", { items: FIVE });
          ctx.keepRuntime?.(runtime as never);
          return;
        }
        said.push((await p.send({ items: FIVE }, "late")).text);
        // A tool use that appeared nowhere yet is the current run's.
        said.push((await p.send({ items: FIVE }, "fresh")).text);
      },
    });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    const second = await run(c, "unrelated");
    await finish(c);
    expect(said).toEqual([TURN_EARLIER_RUN, "Plan shown (5 steps)."]);
    expect(shown(c.id).plan).toMatchObject({ runId: second.id, steps: [{ content: FIVE[0]!.content }, {}, {}, {}, {}] });
  });

  it.each(["promoted", "reassigned", "demoted", "made actionable"])("an item whose kind or scope changes after its start: the record follows the checklist (%s)", async (mode) => {
    const lengths: Array<[number | undefined, number | undefined]> = [];
    let journalOf!: () => Promise<SavedEvent[]>;
    const { chat, run, finish, shown, journal, engine } = await turnCore(cleanup, {
      codex: async (ctx) => {
        const e = new TurnEmitter(ctx);
        const look = async () => lengths.push([shown(ctx.conversationId).plan?.steps.length, checklistOf(await journalOf(), ctx.runId)?.length]);
        e.start("list", "tool", "List", "", {}, { activity: { kind: mode === "promoted" ? "tool" : "plan", planActionable: false } });
        e.snapshot("list", { id: "plan", kind: "plan", format: "json" }, JSON.stringify({ steps: FIVE }));
        await look();
        if (mode === "promoted") e.update("list", { activity: { kind: "plan", planActionable: false } });
        if (mode === "reassigned") e.update("list", { agent: { id: "child", name: "Child" } } as never);
        if (mode === "demoted") e.update("list", { activity: { kind: "tool" } });
        if (mode === "made actionable") e.update("list", { activity: { kind: "plan", planActionable: true } });
        await look();
      },
    });
    const c = await chat("codex");
    journalOf = async () => {
      await engine.flush();
      return journal(c);
    };
    await run(c);
    await finish(c);
    for (const [record, checklist] of lengths) expect(record).toEqual(checklist);
    expect(lengths.at(-1)).toEqual(mode === "promoted" ? [5, 5] : [undefined, undefined]);
  });

  it("a row of another server named cadrega_turn keeps its place in a session without our tool", async () => {
    const { chat, run, finish, journal } = await turnCore(cleanup, {
      claude: async (ctx) => {
        expect(ctx.turn).toBeUndefined();
        const e = new TurnEmitter(ctx);
        e.start("local", "tool", "External", "", { itemId: "foreign-use" }, { activity: { kind: "mcp", server: "cadrega_turn", tool: "mcp__cadrega_turn__update_plan" } });
        e.complete("local");
      },
    }, { apps: { on: new Set() } });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    expect(journal(c).some((e) => e.type === "item.start" && e.item.native?.itemId === "foreign-use")).toBe(true);
  });

  it("the bridge passes on the outcome of the DELETE it forwards", async () => {
    const { SessionMcp } = await import("../../providers/src/session-mcp");
    let status = 0;
    const { chat, run, finish } = await turnCore(cleanup, {
      claude: async (ctx) => {
        const bridge = await SessionMcp.open(ctx, ctx.signal);
        try {
          const access = bridge!.access.turn!;
          // A session the server does not hold: its 404 comes back, not a 200.
          status = (await fetch(access.url, { method: "DELETE", headers: { Authorization: `Bearer ${access.token}`, "mcp-session-id": "no-such-session" } })).status;
        } finally {
          await bridge!.bridge.close();
        }
      },
    });
    const c = await chat("claude");
    await run(c);
    await finish(c);
    expect(status).toBe(404);
  });
});
