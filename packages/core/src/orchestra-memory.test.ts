import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import type { Conversation, ConversationWork, OrchestraScore } from "@cadrega/contracts";
import { composeChildWorkFrame, composeTreeMemory, composeWorkSummary, planTreeMemory } from "./work-compose";
import { scopeTreeAsks, treeEntries, type RemoteView } from "./orchestra-view";

const parent = { id: "p" } as Conversation;
const child = (id: string, state = "running", updatedAt = 0, extra = {}) => ({
  id, state, updatedAt, orchestra: { key: id, parent: "p", ...extra },
} as Conversation);
const job = (id: string, since: number, patch: Partial<RemoteView> = {}): RemoteView => ({
  id, since, computer: "Mini", phase: "working", sends: 0, stopPending: false,
  reach: "unknown", lastSeq: 0, deliveredSeq: 0, ...patch,
});
const work: ConversationWork = {
  goal: "Keep things working", rev: 7, updatedAt: 1,
  milestones: [{ id: "first", title: "Now", status: "in_progress" }], decisions: ["Agreed"],
};
function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) freeze(v);
    Object.freeze(value);
  }
  return value;
}

it("keeps all signals, sorts current actions before unread and failures, alternates active work, then plans and recent closures", () => {
  const children = freeze([
    child("live", "running", 12), child("old", "completed", 2), child("failed", "failed", 109),
    child("new", "completed", 7), child("ask"), child("approve", "approval", 15),
    child("held", "completed", 11, { held: { at: 11 } }),
    child("retry", "cancelling", 10, { report: { status: "failed", read: true } }),
    child("blocked", "completed", 14, { pending: { at: 14, text: "PRIVATE" } }),
    child("noted", "completed", 8, { quiet: true, notes: [{ at: 8, text: "PRIVATE", urgent: true }] }),
    child("done", "completed", 0, { report: { status: "completed", at: 4, read: false, text: "PRIVATE" } }),
    child("foreign", "running", 8, { parent: "other" }), { ...child("deleted"), botDeletedAt: 9 },
  ]);
  const scores = freeze([{ id: "going", tasks: [{ state: "blocked" }] },
    { id: "restarted", endedAt: 1, tasks: [{ chat: "live", state: "started" }] },
    { id: "ended", endedAt: 5, tasks: [] }] as OrchestraScore[]);
  const extra = freeze({
    asks: [{ chat: "ask", kind: "question" as const, at: 22, question: "PRIVATE" }],
    blocked: new Map([["blocked", "budget"]]),
    jobs: [job("send", 13, { sends: 1, phase: "done" }), job("work", 10), job("waiting", 20, { phase: "waitingForPerson" }),
      job("gap", 19, { gap: true, stopPending: true, lastSeq: 3, deliveredSeq: 1 }),
      job("inflight", 6, { lastSeq: 1 }), job("oldjob", 6, { phase: "stopped" })],
  });
  const result = planTreeMemory({ ...parent, work }, children, scores, extra)!;
  expect(result.rendered.map(e => e.id)).toEqual([
    "ask", "waiting", "gap", "approve", "blocked", "noted", "inflight", "done", "failed",
    "send", "live", "work", "held", "retry", "restarted", "going", "new", "oldjob", "ended", "old",
  ]);
  expect(result.text).toContain("live (running)");
  expect(result.text).toContain("done (completed, unread answer)");
  expect(result.text).toContain("working, stop pending, gap, 2 in transit");
  expect(result.text).toContain("working, 1 in transit");
  expect(result.text).toContain("queued, budget");
  expect(result.text).not.toContain("PRIVATE");
  expect(result.text.indexOf("Milestone: Now")).toBeGreaterThan(result.text.indexOf("going (going"));
  expect(result.text.indexOf("Decision: Agreed")).toBeLessThan(result.text.indexOf("new (completed)"));
  expect(composeTreeMemory({ ...parent, work }, children, scores, extra)).toBe(result.text);
});

it("projects only own delegations, with cached reach and no content, rejects orphans and hides descendant ids", () => {
  const raw = { ...job("own", 1), target: { name: "Laptop", pin: "PRIVATE" }, start: { task: "PRIVATE" },
    sends: [{ text: "PRIVATE" }], stopAskedAt: 0 };
  const chat = freeze({ ...parent, delegations: [raw, { ...raw, id: "gone", orphaned: true }] } as unknown as Conversation);
  expect(composeTreeMemory(parent, [], [])).toBeUndefined();
  expect(composeTreeMemory(chat, [], [])).toContain("own @Laptop (working, stop pending, sends 1)");
  const planned = { ...parent, delegations: [{ ...raw, orchestra: {
    key: "score:task", score: { id: "score", task: "task" }, gap: { from: 1, to: 2 },
  } }] } as unknown as Conversation;
  expect(composeTreeMemory(planned, [], [], { jobs: [job("own", 2)] })).toContain("score:task @Mini (working, gap)");
  const text = composeTreeMemory(chat, [], [], { jobs: [job("own", 3, { reach: "unreachable" }), job("gone", 0)],
    fallbackTitle: "Release\nsk-abcdefghijklmnopqrstuvwxyz" })!;
  expect(text.match(/own @/g)).toHaveLength(1);
  expect(text).toContain("unreachable");
  expect(text).toContain("Goal hint: Release [REDACTED_API_KEY]");
  expect(text).not.toMatch(/PRIVATE|gone|sk-abc/);
  const a = child("a");
  const branch = [a, child("grandchild", "idle", 1, { parent: "a" }), child("other", "idle", 2, { parent: "other" })];
  const asks = scopeTreeAsks("p", ["grandchild", "other", "missing"].map(chat => ({ chat, at: 1, kind: "permission" })),
    id => branch.find(c => c.id === id));
  const memory = composeTreeMemory(parent, [a], [], { asks, rootGoal: "Root", fallbackTitle: "Title" })!;
  expect(memory).toContain("Root goal: Root");
  expect(memory).toContain("1 ask below");
  expect(memory).not.toMatch(/grandchild|other|Title/);
});

it("reduces the goal before live signals when the bridge allowance shrinks", () => {
  const children = Array.from({ length: 10 }, (_, i) => child("task-" + i));
  const compact = planTreeMemory({ ...parent, work: { ...work, goal: "x".repeat(900) } }, children, [], { maxChars: 420 })!;
  expect(compact.rendered).toHaveLength(10);
  expect(compact.text.length).toBeLessThanOrEqual(420);
  expect(composeTreeMemory(parent, [], [], { rootGoal: "Root" })).toContain("Root goal: Root");
  expect(composeTreeMemory(parent, [], [], { fallbackTitle: "just a title" })).toBeUndefined();
  expect(composeTreeMemory(parent, children, [], { maxChars: NaN })).toBeUndefined();
});

it("resolves remote score tasks in summaries and marks an ended plan going again", () => {
  const scores = [{ id: "s", tasks: [{ id: "t", title: "Remote", state: "started" }], endedAt: 1 }] as OrchestraScore[];
  const linked: ConversationWork = { ...work, milestones: [
    { ...work.milestones[0]!, link: { kind: "score", score: "s", task: "t" } },
    { ...work.milestones[0]!, link: { kind: "score", score: "s" } },
  ] };
  const jobs = [job("j", 10, { key: "s:t", score: "s", phase: "waitingForPerson" })];
  expect(composeWorkSummary(linked, [], scores, jobs).map(m => m.liveStatus)).toEqual(["blocked", "running"]);
  expect(treeEntries(parent, [], scores, { jobs })[1]?.state).toBe("going");
});

it("reserves active identities even behind 100 errors and gives exact counts across budgets, without splitting clusters", () => {
  const emoji = "👩🏿‍💻";
  const huge = emoji.repeat(100);
  const p = freeze({ ...parent, work: { ...work, goal: huge, decisions: [huge, huge], milestones:
    Array.from({ length: 20 }, (_, i) => ({ ...work.milestones[0]!, title: huge, note: huge, id: String(i) })) } });
  const children = freeze([
    ...Array.from({ length: 100 }, (_, i) => child("err" + i, "failed", i)),
    ...Array.from({ length: 200 }, (_, i) => child("active" + i, "running", i, { key: huge })),
    child("unread", "completed", 1, { report: { at: 1, status: "completed" } }),
  ]);
  const jobs = Array.from({ length: 6 }, (_, i) => job("rem" + i, i, { key: huge, computer: huge }));
  const scores = Array.from({ length: 9 }, (_, i): OrchestraScore => ({
    id: "s" + i, title: "", endedAt: i + 1, createdAt: i, tasks: [], tell: "end", onFailure: "stop",
  }));
  for (const maxChars of [0, 25, 100, 359, 360, 361, 480, 600, 779, 962, 1399, 1400, 10000]) {
    const { text, rendered, omitted } = planTreeMemory(p, children, scores, { jobs, maxChars })!;
    expect(text.length).toBeLessThanOrEqual(Math.min(1400, maxChars));
    expect(text.replaceAll(emoji, "")).not.toMatch(/[\u200d👩🏿💻\ud800-\udfff]/u);
    expect(omitted.length + rendered.length).toBe(316);
    if (maxChars < 360) expect(rendered).toHaveLength(0);
    else {
      expect(rendered.map(e => e.id)).toEqual(expect.arrayContaining(["unread", "active199", "rem5"]));
      expect(text.split("\n").slice(0, 2).join("\n").length).toBeLessThanOrEqual(260);
      expect(text.split("\n").at(-1)!.length).toBeLessThanOrEqual(180);
    }
    if (maxChars >= 100) {
      expect(text).toContain("chats " + omitted.filter(e => e.kind === "chat").length +
        ", jobs " + omitted.filter(e => e.kind === "job").length + ", scores 9");
      expect(text).toContain("active " + omitted.filter(e => e.live).length + ", urgent " +
        omitted.filter(e => e.priority === 1).length + ". See orchestra_list / job_list");
    }
  }
  expect(composeChildWorkFrame(p, undefined)!.length).toBeLessThanOrEqual(420);
  const dozen = Array.from({ length: 12 }, (_, i) => child("live" + i));
  expect(planTreeMemory(p, [children.at(-1)!, ...dozen], scores)!.rendered.filter(e => e.live)).toHaveLength(12);
});

// Read only the anonymised literal arrays. No evaluation, mutation or pre-sort of the benchmark.
const benchmark = "outputs/orchestrazione-cadrega-t3-2026-12-13.mjs";
const path = [resolve(benchmark), resolve("../..", benchmark)].find(p => existsSync(p));
it.skipIf(!path)("historical unsorted release, 60/60 all visible, 0/60 invisible, 145/145 presences", () => {
  const source = readFileSync(path!, "utf8");
  function literal<T>(name: string): T {
    const value = source.split("const " + name + " = ")[1]!.split(";")[0]!;
    return JSON.parse(value.replace(/,\s*\]/g, "]"));
  }
  const times = literal<number[]>("parent");
  const rows = literal<[number, [number, number | null, string][]][]>("rows");
  const plans = literal<[number, number, number][]>("plans");
  expect([times.length, rows.length, rows.flatMap(r => r[1]).length]).toEqual([116, 61, 76]);
  function sample(at: number) {
    const children = rows.flatMap(([n, turns], i) => {
      const turn = turns.findLast(([start]) => start <= at);
      if (!turn) return [];
      const [, end, status] = turn;
      const state = end === null || at < end ? "running" : status;
      const key = ("c" + String(i + 1).padStart(3, "0")).padEnd(n, "x");
      return [{ orchestra: { key }, state }];
    }) as Conversation[];
    const scores = plans.filter(([t]) => t <= at).map(([, n, size], i) => ({
      id: ("s" + i).padEnd(n, "x"), tasks: Array(size),
    })) as OrchestraScore[];
    const summary = composeTreeMemory({} as Conversation, children, scores) ?? "";
    const ids = planTreeMemory(parent, children.map((c, i) => child(c.orchestra!.key, c.state, rows[i]![1][0]![0],
      c.state === "running" ? {} : { report: { read: true, status: c.state } })),
      scores.map((s, i) => ({ ...s, createdAt: plans[i]![0], tasks: Array.from(s.tasks, (_, j) =>
        ({ id: "synthetic-" + j, state: "started", title: "", prompt: "", needs: [] })) })))?.rendered.map(e => e.id) ?? [];
    const live = children.filter(c => c.state === "running");
    const visible = live.filter(c => summary.includes(c.orchestra!.key + " (running)") && ids.includes(c.orchestra!.key));
    expect(summary.length).toBeLessThanOrEqual(1400);
    return { children: children.length, active: live.length, visible: visible.length };
  }
  const busy = times.map(sample).filter(point => point.active);
  const all = busy.filter(p => p.visible === p.active);
  expect([busy.length, all.length, busy.filter(p => !p.visible).length]).toEqual([60, 60, 0]);
  expect(all.reduce((sum, p) => sum + p.visible, 0)).toBe(145);
  expect([10, 30].map(n => all.filter(p => p.children > n).length)).toEqual([47, 33]);
  expect(sample(literal("cutoff"))).toEqual({ children: 61, active: 2, visible: 2 });
});
