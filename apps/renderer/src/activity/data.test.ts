/**
 * What the Riepilogo shows of a chat, as data (data.rs on the web): the fork and its source, the pull
 * requests' words, the compact «Obiettivo», the processes and the subagents, Orchestra's rows with the
 * exact subject of their stop (e8262b31c), and one «Artefatti» for the pictures and the widgets.
 */
import { describe, expect, it } from "vitest";
import type { ChatMedia, ChatPresence, ChatPullRequest, Conversation, EnvironmentResource, ExecutionSummary, WidgetEntry } from "@cadrega/contracts";
import { agentsOf, artifactsOf, forkOf, isFolded, milestoneWord, picturesOf, prState, processesOf, startedRow, stopRequest, workOf } from "./data";

const chat = (patch: Partial<Conversation>) => ({ id: "c", title: "", ...patch }) as Conversation;

describe("the fork", () => {
  it("opens its source while the window has it, counts its forks still there", () => {
    const all = [chat({ id: "src", title: "Origine" }), chat({ id: "c", forkOf: "src" }), chat({ id: "k1", forkOf: "c" }), chat({ id: "k2", forkOf: "c", botDeletedAt: 1 })];
    expect(forkOf(all[1]!, all)).toEqual({ of: true, parent: { id: "src", title: "Origine" }, forks: 1 });
  });
  it("says «Fork» with no row to open once its source is gone, and none for a chat that is neither", () => {
    expect(forkOf(chat({ id: "c", forkOf: "gone" }), [])).toEqual({ of: true, parent: null, forks: 0 });
    expect(forkOf(chat({ id: "c", forkRoot: "c" }), [])).toBeNull();
    expect(forkOf(chat({ id: "root" }), [chat({ id: "root" }), chat({ id: "k", forkOf: "root" })])).toEqual({ of: false, parent: null, forks: 1 });
    expect(forkOf(chat({ id: "c", forkRoot: "r" }), [chat({ id: "r" })])!.parent).toEqual({ id: "r", title: "chat d'origine" });
  });
});

describe("a pull request's words", () => {
  const pr = (patch: Record<string, unknown>, pending = false) => ({ pending: pending || undefined, pullRequest: { state: "open", isDraft: false, ...patch } }) as unknown as ChatPullRequest;
  it("say the state beside the title, the ones to act on as alarms", () => {
    expect(prState(pr({ isDraft: true }))).toEqual({ word: "bozza", alarm: false });
    expect(prState(pr({ state: "merged" }))).toEqual({ word: "unita", alarm: false });
    expect(prState(pr({ state: "closed" }))).toEqual({ word: "chiusa", alarm: false });
    expect(prState(pr({ checks: "failing" }))).toEqual({ word: "check falliti", alarm: true });
    expect(prState(pr({ checks: "passing", mergeable: "conflicting" }))).toEqual({ word: "conflitti", alarm: true });
    expect(prState(pr({ checks: "pending" }))).toEqual({ word: "check in corso", alarm: false });
    expect(prState(pr({ checks: "passing", mergeable: "mergeable", mergeState: "CLEAN" }))).toEqual({ word: "pronta", alarm: false });
    expect(prState(pr({}))).toEqual({ word: null, alarm: false });
    expect(prState(pr({ checks: "failing" }, true))).toEqual({ word: null, alarm: false });
  });
});

describe("«Obiettivo»", () => {
  const work = {
    goal: "Portare il Riepilogo sul web",
    rev: 3,
    decisions: ["Niente push"],
    milestones: [
      { id: "m1", title: "Leggere il nativo", status: "completed" },
      { id: "m2", title: "Scrivere i test", status: "in_progress", note: "Vitest e Chromium" },
      { id: "m3", title: "Bloccato", status: "blocked" },
      { id: "m4", title: "Figlia", status: "pending", link: { kind: "chat", key: "k" } },
    ],
  };
  it("heads with «done di total», each milestone a mark, its badge from the chat it stands for", () => {
    const child = chat({ id: "kid", title: "Figlia al lavoro", state: "running", orchestra: { parent: "c", key: "k" } as never });
    const view = workOf(chat({ id: "c", work: work as never }), [child])!;
    expect(view.head).toBe("1 di 4");
    expect(view.milestones.map((m) => m.mark)).toEqual(["completed", "running", "failed", "pending"]);
    expect(view.milestones[1]!.note).toBe("Vitest e Chromium");
    expect(view.milestones[3]!.badge).toEqual({ label: "in corso", tone: "running", chat: "kid", title: "Figlia al lavoro" });
    expect(view.decisions).toEqual(["Niente push"]);
    expect(view.finished).toBe(false);
  });
  it("rests folded once every milestone is done, the person's fold the other way from that rest", () => {
    const done = workOf(chat({ work: { ...work, milestones: work.milestones.map((m) => ({ ...m, status: "completed", link: undefined })) } as never }), [])!;
    expect(done.finished).toBe(true);
    expect(isFolded(false, done.finished)).toBe(true);
    expect(isFolded(true, done.finished)).toBe(false);
    expect(isFolded(false, false)).toBe(false);
  });
  it("is none without a goal; «rev N» with no milestone", () => {
    expect(workOf(chat({ work: { ...work, goal: "" } as never }), [])).toBeNull();
    expect(workOf(chat({ work: { goal: "G", rev: 7, milestones: [] } as never }), [])!.head).toBe("rev 7");
  });
  it("says a milestone's state in one word for its tooltip only", () => {
    expect(milestoneWord({ badge: null, mark: "running" })).toBe("in corso");
    expect(milestoneWord({ badge: null, mark: "failed" })).toBe("fermo");
    expect(milestoneWord({ badge: null, mark: "pending" })).toBeNull();
    expect(milestoneWord({ badge: { label: "pronto", tone: "completed" }, mark: "pending" })).toBe("pronto");
  });
});

describe("processes and subagents", () => {
  const r = (patch: Partial<EnvironmentResource>): EnvironmentResource => ({ id: "r", conversationId: "c", kind: "terminal", source: "user", title: "t", pid: 1, status: "running", startedAt: 0, ports: [], ...patch });
  it("are one row per command, a server inside a plain shell on its own, the oldest first", () => {
    const list = processesOf([
      r({ id: "dev", command: "npm run dev", terminalId: "t1", startedAt: 3 }),
      r({ id: "srv", kind: "server", terminalId: "t1", startedAt: 4, ports: [5173] }),
      r({ id: "lone", kind: "server", terminalId: "t9", startedAt: 1, ports: [8080] }),
      r({ id: "shell", startedAt: 0 }),
      r({ id: "gone", command: "x", status: "exited" }),
    ]);
    expect(list.map((p) => p.id)).toEqual(["lone", "dev"]);
  });
  it("show the marks at work, else the latest ended, five at most", () => {
    const e = (id: string, status: ExecutionSummary["status"], lastSeq: number, endedAt?: number) => ({ id, status, lastSeq, endedAt }) as ExecutionSummary;
    expect(agentsOf([])).toBeNull();
    const working = agentsOf([e("a", "running", 1), e("b", "completed", 9, 9), e("c", "waiting", 5)])!;
    expect(working.faces.map((f) => f.id)).toEqual(["c", "a"]);
    expect([working.running, working.finished]).toEqual([2, 1]);
    const ended = agentsOf(Array.from({ length: 7 }, (_, i) => e(`d${i}`, "completed", i, i)))!;
    expect(ended.faces.map((f) => f.id)).toEqual(["d6", "d5", "d4", "d3", "d2"]);
  });
});

describe("Orchestra's rows", () => {
  const presence = (patch: Partial<ChatPresence>) => ({ id: "kid", title: "Revisione", provider: "codex", ...patch }) as ChatPresence;
  it("say where one stands without a word at rest: working, done, red, amber", () => {
    expect(startedRow(presence({}), 1, "Al lavoro", "calm", "running")).toMatchObject({ working: true, done: false, red: false, amber: false, depth: 1, word: "Al lavoro", provider: "codex" });
    expect(startedRow(presence({}), 0, "Finita", "calm", "completed")).toMatchObject({ working: false, done: true });
    expect(startedRow(presence({}), 0, "Non riuscita", "failure", "failed")).toMatchObject({ red: true });
    expect(startedRow(presence({}), 0, "Chiede", "attention", "approval")).toMatchObject({ amber: true, working: false });
    expect(startedRow(presence({ title: "", provider: undefined }), 0, "", "calm", "queued", "opencode")).toMatchObject({ title: "Chat", provider: "opencode", working: true });
  });
  it("stop with `orchestra.stop` and the subject exactly as the core published it", () => {
    const since = 1_765_190_000_123;
    const queued = startedRow(presence({ stop: { kind: "queued", parent: "c", since } }), 0, "", "calm", "queued");
    const request = stopRequest(queued)!;
    expect(request).toEqual({ method: "orchestra.stop", conversationId: "kid", subject: { kind: "queued", parent: "c", since } });
    // The very number, as published: not a float made of it, not a string.
    expect((request.subject as { since: unknown }).since).toBe(since);
    expect(Number.isInteger((request.subject as { since: number }).since)).toBe(true);
    expect(JSON.stringify(request.subject)).toBe('{"kind":"queued","parent":"c","since":1765190000123}');
    expect(request.subject).toBe(queued.stop);
    expect(stopRequest(startedRow(presence({ stop: { kind: "run", parent: "c", runId: "r1" } }), 0, "", "calm", "running"))).toEqual({
      method: "orchestra.stop",
      conversationId: "kid",
      subject: { kind: "run", parent: "c", runId: "r1" },
    });
    expect(JSON.stringify(stopRequest(startedRow(presence({ stop: { kind: "held", parent: "c", turnId: "t9" } }), 0, "", "calm", "waiting"))!.subject)).toBe('{"kind":"held","parent":"c","turnId":"t9"}');
  });
  it("send nothing for a row with nothing at work, or a subject that names nothing", () => {
    expect(stopRequest({ id: "kid", stop: null })).toBeNull();
    expect(stopRequest({ id: "kid", stop: { kind: "run", parent: "c", runId: "" } })).toBeNull();
    expect(stopRequest({ id: "kid", stop: { kind: "held", parent: "c", turnId: "" } })).toBeNull();
    expect(stopRequest({ id: "kid", stop: { kind: "queued", parent: "c", since: "5" as unknown as number } })).toBeNull();
    expect(stopRequest({ id: "kid", stop: { kind: "queued", parent: "c", since: Number.NaN } })).toBeNull();
  });
});

describe("«Artefatti»", () => {
  const picture = (id: string, createdAt?: number, type = "image/png") => ({ id, name: `${id}.png`, type, createdAt }) as ChatMedia;
  const widget = (itemId: string, createdAt?: number, title = itemId) => ({ itemId, conversationId: "c", seq: 1, createdAt, visual: { title } }) as unknown as WidgetEntry;
  it("merges pictures and widgets newest first in four places, each with its place among its own kind", () => {
    const view = artifactsOf([picture("p1", 50), picture("p2", 30), picture("p3", 10)], [widget("w1", 40), widget("w2", 20)])!;
    expect(view.count).toBe(5);
    expect(view.items.map((i) => (i.kind === "picture" ? `${i.media.id}#${i.index}` : `${i.entry.itemId}#${i.index}`))).toEqual(["p1#0", "w1#0", "p2#1", "w2#1"]);
    expect(view.tool).toBe("media");
  });
  it("opens the Widget tab when there are no pictures, and keeps a list's place when a time is missing", () => {
    const view = artifactsOf([], [widget("w1"), widget("w2", 5, "")])!;
    expect(view.tool).toBe("widgets");
    expect(view.items.map((i) => (i.kind === "widget" ? i.title : ""))).toEqual(["w1", "Widget"]);
    expect(artifactsOf([picture("p", undefined)], [widget("w", 9)])!.items.map((i) => i.kind)).toEqual(["widget", "picture"]);
  });
  it("counts only pictures among the media, and is none without any", () => {
    const media = [picture("doc", 1, "application/pdf"), picture("p", 2)];
    expect(picturesOf(media).map((m) => m.id)).toEqual(["p"]);
    expect(artifactsOf(media, [])!.count).toBe(1);
    expect(artifactsOf([], [])).toBeNull();
    expect(artifactsOf(null, undefined)).toBeNull();
  });
});
