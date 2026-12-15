import { NOTIFICATION_DEFAULTS, type Approval, type Conversation } from "@cadrega/contracts";
import { describe, expect, it, vi } from "vitest";
import { IslandQueue } from "../island/queue";
import { NotchBinder, type NotchActions } from "./bind";
import { LINK_GRACE_MS, NotchDeriver, type Moment, type NotchInput } from "./derive";

const chat = (id: string, patch: Partial<Conversation> = {}): Conversation =>
  ({ id, title: `Chat ${id}`, cwd: "/tmp", provider: "codex", model: "gpt", state: "idle", runId: null, updatedAt: 0, ...patch }) as Conversation;
const approval = (id: string, conversationId: string, detail = "pnpm test"): Approval =>
  ({ id, conversationId, runId: "r", title: "Vuole eseguire un comando", detail, options: [{ id: "once", label: "Consenti", allow: true, scope: "once" }] }) as Approval;
const topicOf = (m: Moment): string => (m.kind === "notice" ? m.notice.topic : m.kind);
const noticeOf = (m: Moment | undefined) => (m?.kind === "notice" ? m.notice : undefined);
const base = (patch: Partial<NotchInput> = {}): NotchInput => ({ now: 1_000_000, front: "a", conversations: [chat("a"), chat("b")], approvals: [], usage: null, online: true, linked: true, ...patch });

describe("what the island holds", () => {
  it("a permission waiting in a chat not in front; the chat in front shows its own card", () => {
    const d = new NotchDeriver();
    const out = d.update(base({ approvals: [approval("p1", "b"), approval("p2", "a")] }));
    expect(out.standing.map((s) => s.key)).toEqual(["ask:p1"]);
  });

  it("a call stands while a chat has its voice on", () => {
    const d = new NotchDeriver();
    expect(d.update(base({ conversations: [chat("a", { voice: "active" })] })).standing.map((s) => s.kind)).toEqual(["call"]);
  });

  it("a tree whose budget or chats are used up, unless the tree is in front", () => {
    const d = new NotchDeriver();
    const root = chat("r", { orchestraOver: { at: 1 }, orchestraFull: { at: 1 } });
    const child = chat("c", { orchestra: { parent: "r", root: "r", depth: 1, key: "k", context: "fresh" } as never });
    expect(d.update(base({ conversations: [chat("a"), root, child] })).standing.map((s) => s.key).sort()).toEqual(["orchestra-budget:r", "orchestra-full:r"]);
    expect(d.update(base({ front: "c", conversations: [chat("a"), root, child] })).standing).toEqual([]);
  });

  it("tells a change once: a chat not in front that failed, a started chat that finished; nothing on the first snapshot", () => {
    const d = new NotchDeriver();
    const child = (state: Conversation["state"]) => chat("c", { state, orchestra: { parent: "x", root: "x", depth: 1, key: "k", context: "fresh" } as never });
    expect(d.update(base({ conversations: [chat("a"), chat("b", { state: "failed" }), child("running")] })).moments).toEqual([]);
    expect(d.update(base({ conversations: [chat("a"), chat("b", { state: "running" }), child("running")] })).moments).toEqual([]);
    const out = d.update(base({ orchestraFinished: "each", conversations: [chat("a"), chat("b", { state: "failed", resume: { turnId: "t", provider: "codex", failure: { class: "rate_limit", message: "busy", evidence: "structured", retryable: true } } }), child("completed")] }));
    expect(out.moments.map((m) => topicOf(m)).sort()).toEqual(["chat-failed", "orchestra-done"]);
    expect(noticeOf(out.moments.find((m) => topicOf(m) === "chat-failed"))!.body).toBe("Provider occupato, si può riprovare.");
    // The chat in front failing: its own red notice says it.
    expect(d.update(base({ conversations: [chat("a", { state: "running" }), chat("b", { state: "failed" }), child("completed")] })).moments).toEqual([]);
    expect(d.update(base({ conversations: [chat("a", { state: "failed" }), chat("b", { state: "failed" }), child("completed")] })).moments).toEqual([]);
  });

  it("a fork entering the list says nothing: its outcome is told from the command's record (events.test.ts)", () => {
    const d = new NotchDeriver();
    d.update(base());
    const fork = chat("f", { forkOf: "a", createdAt: 1_000_000 - 1000, title: "Chat a (fork 2)" });
    expect(d.update(base({ conversations: [chat("a"), chat("b"), fork] })).moments).toEqual([]);
  });

  it("the network down stands, its return is told once; the core only after a grace", () => {
    const d = new NotchDeriver();
    expect(d.update(base({ online: false })).standing.map((s) => s.key)).toEqual(["net"]);
    expect(d.update(base()).moments.map((m) => topicOf(m))).toEqual(["net-back"]);
    expect(d.update(base()).moments).toEqual([]);
    expect(d.update(base({ linked: false })).standing).toEqual([]);
    expect(d.wakeAt()).toBe(1_000_000 + LINK_GRACE_MS);
    expect(d.update(base({ linked: false, now: 1_000_000 + LINK_GRACE_MS })).standing.map((s) => s.key)).toEqual(["core"]);
    expect(d.update(base({ now: 1_000_000 + LINK_GRACE_MS + 10 })).moments.map((m) => topicOf(m))).toEqual(["core-back"]);
    // A quick reconnect is no news.
    d.update(base({ linked: false, now: 2_000_000 }));
    expect(d.update(base({ now: 2_000_500 })).moments).toEqual([]);
  });
});

describe("the binder", () => {
  const actions = (): NotchActions => ({
    open: vi.fn(),
    resolve: vi.fn(),
    more: vi.fn(async () => 15),
    allowMore: vi.fn(),
    openProviders: vi.fn(),
    stopVoice: vi.fn(),
  });

  const enabledQueue = () => {
    const q = new IslandQueue();
    q.settings = { ...NOTIFICATION_DEFAULTS, enabled: true };
    return q;
  };
  it("pushes what stands once, removes it when it is over, and keeps away what the person closed", () => {
    const q = enabledQueue();
    const b = new NotchBinder(q, actions());
    const d = new NotchDeriver();
    const conv = [chat("a"), chat("b")];
    b.apply(d.update(base({ online: false })), conv);
    expect(q.get("net")).toBeTruthy();
    b.apply(d.update(base()), conv);
    // «Di nuovo in rete» takes the place of «Senza rete».
    expect(q.snapshot().activities.map((a) => (a.data as { topic: string }).topic)).toEqual(["net-back"]);

    const limit = { topic: "credits-out" as const, title: "Crediti finiti" };
    b.apply({ standing: [{ key: "credits:x", kind: "notice", notice: limit }], moments: [] }, conv);
    expect(q.dismiss("credits:x")).toBe(true);
    b.apply({ standing: [{ key: "credits:x", kind: "notice", notice: limit }], moments: [] }, conv);
    expect(q.get("credits:x")).toBeUndefined();
    // Over, then true again: it is news again.
    b.apply({ standing: [], moments: [] }, conv);
    b.apply({ standing: [{ key: "credits:x", kind: "notice", notice: limit }], moments: [] }, conv);
    expect(q.get("credits:x")).toBeTruthy();
  });

  it("«reached» arrives as itself over the same account's «near» pill (a new occurrence that opens its card)", () => {
    const q = enabledQueue();
    const b = new NotchBinder(q, actions());
    const near = { topic: "limit-near" as const, title: "Limite al 93 %", provider: "Claude", source: "claude:A" };
    b.apply({ standing: [], moments: [{ kind: "notice", notice: near }] }, []);
    const first = q.get("limit:claude:A")!;
    b.apply({ standing: [{ key: "limit:claude:A", kind: "notice", notice: { topic: "limit-reached", title: "Limite raggiunto", provider: "Claude", source: "claude:A" } }], moments: [] }, []);
    const now = q.get("limit:claude:A")!;
    expect((now.data as { topic: string }).topic).toBe("limit-reached");
    expect(now.seq).not.toBe(first.seq);
    expect(now.alertSeq).not.toBe(first.alertSeq);
  });

  /**
   * P1b: a paired Computer's chat waiting for the person, as the shell says it (notch.rs
   * `notch_elsewhere`): a notice with its title and Computer, and «Apri» alone, which opens it by
   * its qualified key; nothing of it is answered from the island. Gone once it no longer waits.
   */
  it("a paired Computer's chat waiting: a notice with «Apri» alone, opening it by its key", () => {
    const q = new IslandQueue();
    const a = actions();
    const b = new NotchBinder(q, a);
    const d = new NotchDeriver();
    const key = "PIN/chat/c1";
    const out = d.update(base({ elsewhere: [{ key, title: "Rifare il menu del sito", computer: "Studio" }] }));
    expect(out.standing.map((x) => x.key)).toEqual([`elsewhere:${key}`]);
    b.apply(out, []);
    const act = q.get(`elsewhere:${key}`)!;
    const data = act.data as { topic: string; title: string; body: string };
    expect([data.topic, data.title]).toEqual(["chat-elsewhere", "Rifare il menu del sito"]);
    expect(data.body).toContain("«Studio»");
    expect(act.actions!.map((x) => x.label), "no allow, no deny").toEqual(["Apri"]);
    act.actions![0]!.run!({} as never);
    expect(a.open).toHaveBeenCalledWith(key);
    expect(a.resolve).not.toHaveBeenCalled();
    b.apply(d.update(base({ elsewhere: [] })), []);
    expect(q.get(`elsewhere:${key}`)).toBeUndefined();
  });

  it("a consent answers through the window's resolve, with the allow option", () => {
    const q = new IslandQueue();
    const a = actions();
    const b = new NotchBinder(q, a);
    b.apply({ standing: [{ key: "ask:p1", kind: "ask", approval: approval("p1", "b"), chat: chat("b") }], moments: [] }, [chat("b")]);
    const act = q.get("ask:p1")!;
    act.actions!.find((x) => x.id === "open")!.run!({} as never);
    expect(a.open).toHaveBeenCalledWith("b");
    b.apply({ standing: [], moments: [] }, [chat("b")]);
    expect(q.get("ask:p1")).toBeUndefined();
  });

  it("a call of another window has no mute or speaker; when it ends it says «finita» for a moment", () => {
    const q = enabledQueue();
    const a = actions();
    const b = new NotchBinder(q, a);
    const c = chat("b", { voice: "active" });
    b.apply({ standing: [{ key: "call", kind: "call", conversation: c }], moments: [] }, [c]);
    const call = q.get("call")!;
    expect(call.actions!.map((x) => x.id)).toEqual(["open", "end"]);
    call.actions!.find((x) => x.id === "end")!.run!({} as never);
    expect(a.stopVoice).toHaveBeenCalledWith("b");
    b.apply({ standing: [], moments: [] }, [chat("b")]);
    expect((q.get("call")!.data as { phase: string }).phase).toBe("ended");
  });

  it("«Concedi» joins a used-up budget with the amount the tree offers", async () => {
    const q = new IslandQueue();
    const a = actions();
    const b = new NotchBinder(q, a);
    const root = chat("r", { orchestraOver: { at: 1 } });
    b.apply({ standing: [{ key: "orchestra-budget:r", kind: "notice", root: "r", notice: { topic: "orchestra-budget", chat: "r", title: "Il budget è finito" } }], moments: [] }, [root]);
    await Promise.resolve();
    await Promise.resolve();
    const more = q.get("orchestra-budget:r")!.actions!.find((x) => x.id === "more")!;
    expect(more.label).toBe("Concedi altri $15");
    more.run!({} as never);
    expect(a.allowMore).toHaveBeenCalledWith(root, "budget", 15);
  });
});
