import { NOTIFICATION_DEFAULTS, type Conversation, type TurnFailure } from "@cadrega/contracts";
import { describe, expect, it, vi } from "vitest";
import { IslandQueue } from "../island/queue";
import { NotchBinder, type NotchActions } from "./bind";
import { NotchDeriver, type Moment, type NotchInput } from "./derive";
import { actionFace } from "../island/types";
import { Client } from "@cadrega/client";
import type { Push } from "@cadrega/contracts";
import { ModelStore } from "../models";

/**
 * The rows docs/notch.md listed as not fed (18 Nov 2026) that this branch feeds: an account that
 * needs the person, another model than asked, a fork's outcome. («Call failed» waits for calls to
 * have an identity of their own in the core.) Each from one source, each said only where the person
 * does not already see it.
 */
const chat = (id: string, patch: Partial<Conversation> = {}): Conversation =>
  ({ id, title: `Chat ${id}`, cwd: "/tmp", provider: "claude", model: "m", state: "idle", runId: null, updatedAt: 0, ...patch }) as Conversation;
const base = (patch: Partial<NotchInput> = {}): NotchInput => ({ now: 1_000_000, front: "a", conversations: [chat("a"), chat("b")], approvals: [], usage: null, online: true, linked: true, ...patch });
const topics = (ms: Moment[]) => ms.map((m) => (m.kind === "notice" ? m.notice.topic : m.kind));
const topicOf = (m: Moment) => (m.kind === "notice" ? m.notice.topic : m.kind);
const noticeOf = (m: Moment | undefined) => (m?.kind === "notice" ? m.notice : undefined);
const actions = (): NotchActions => ({ open: vi.fn(), resolve: vi.fn(), more: vi.fn(async () => null), allowMore: vi.fn(), openProviders: vi.fn(), stopVoice: vi.fn() });
const enabledQueue = () => {
  const q = new IslandQueue();
  q.settings = { ...NOTIFICATION_DEFAULTS, enabled: true };
  return q;
};
const SECRETS = ["diag.person@example.com", "sk-ant-api03-DIAGkeyfragment9", "DIAGtoken42"];
const refused = (need?: TurnFailure["need"]): TurnFailure => ({
  class: "auth",
  message: `401 Unauthorized: invalid API key ${SECRETS[1]} for ${SECRETS[0]} (https://x.example/?token=${SECRETS[2]})`,
  evidence: "text",
  retryable: false,
  ...(need ? { need } : {}),
});

describe("an account that needs the person: one standing notice per account, from the core's one field", () => {
  const names = { "claude:work": "Lavoro", "claude:home": "Casa" };

  it("stands per account, keyed by its id: two accounts of one provider are two notices", () => {
    const d = new NotchDeriver();
    const out = d.update(base({ needs: { "claude:work": "signin", "claude:home": "billing", "grok:default": "key" }, accountNames: names }));
    const notices = out.standing.flatMap((s) => (s.kind === "notice" ? [[s.key, s.notice.topic, s.notice.title, s.account]] : []));
    expect(notices).toEqual([
      ["account:claude:work", "login-expired", "Lavoro: accesso scaduto", "claude:work"],
      ["account:claude:home", "billing-refused", "Casa: pagamento rifiutato", "claude:home"],
      // An account with no name of its own is its provider's.
      ["account:grok:default", "key-invalid", "Grok: chiave non valida", "grok:default"],
    ]);
  });

  it("goes when the core says it no longer stands, and comes back when it does again", () => {
    const q = new IslandQueue();
    const b = new NotchBinder(q, actions());
    const d = new NotchDeriver();
    b.apply(d.update(base({ needs: { "claude:work": "key" }, accountNames: names })), []);
    expect(q.get("account:claude:work")).toBeTruthy();
    b.apply(d.update(base({ needs: {}, accountNames: names })), []);
    expect(q.get("account:claude:work")).toBeUndefined();
    b.apply(d.update(base({ needs: { "claude:work": "key" }, accountNames: names })), []);
    expect(q.get("account:claude:work")).toBeTruthy();
  });

  it("closed by the person, stays away while it stands with that word; another word is news again", () => {
    const q = new IslandQueue();
    const b = new NotchBinder(q, actions());
    const d = new NotchDeriver();
    b.apply(d.update(base({ needs: { "claude:work": "signin" }, accountNames: names })), []);
    expect(q.dismiss("account:claude:work")).toBe(true);
    b.apply(d.update(base({ needs: { "claude:work": "signin" }, accountNames: names })), []);
    expect(q.get("account:claude:work")).toBeUndefined();
    // From «accesso scaduto» to «pagamento rifiutato»: the person has not closed this one.
    b.apply(d.update(base({ needs: { "claude:work": "billing" }, accountNames: names })), []);
    expect(q.get("account:claude:work")?.data).toMatchObject({ topic: "billing-refused" });
    // Closed with this word too, then back to the first: the first was closed in another stretch, so it is news.
    expect(q.dismiss("account:claude:work")).toBe(true);
    b.apply(d.update(base({ needs: { "claude:work": "billing" }, accountNames: names })), []);
    expect(q.get("account:claude:work")).toBeUndefined();
    b.apply(d.update(base({ needs: { "claude:work": "signin" }, accountNames: names })), []);
    expect(q.get("account:claude:work")?.data).toMatchObject({ topic: "login-expired" });
  });

  it("closed by the person, stays away while it stands; two accounts never take each other's place", () => {
    const q = new IslandQueue();
    const b = new NotchBinder(q, actions());
    const d = new NotchDeriver();
    const both = base({ needs: { "claude:work": "signin", "claude:home": "signin" }, accountNames: names });
    b.apply(d.update(both), []);
    expect(q.snapshot().activities.map((a) => a.id).sort()).toEqual(["account:claude:home", "account:claude:work"]);
    expect(q.dismiss("account:claude:work")).toBe(true);
    b.apply(d.update(both), []);
    expect(q.get("account:claude:work")).toBeUndefined();
    expect(q.get("account:claude:home")).toBeTruthy();
  });

  it("«Apri» opens Settings › Providers at that account, and stands for that account and that word", () => {
    const q = new IslandQueue();
    const a = actions();
    const b = new NotchBinder(q, a);
    const d = new NotchDeriver();
    b.apply(d.update(base({ needs: { "claude:home": "billing" }, accountNames: names })), []);
    const shown = q.get("account:claude:home")!;
    const open = shown.actions!.find((x) => x.id === "open")!;
    expect(open).toMatchObject({ label: "Apri", key: "account:claude:home:billing" });
    open.run!({} as never);
    expect(a.openProviders).toHaveBeenCalledWith("claude:home");
    // The word changes under a press armed on the old one: the button is another (rule 4).
    b.apply(d.update(base({ needs: { "claude:home": "signin" }, accountNames: names })), []);
    const now = q.get("account:claude:home")!;
    const next = now.actions!.find((x) => x.id === "open")!;
    expect(next.key).toBe("account:claude:home:signin");
    expect(`${now.seq}\0${actionFace(next)}`).not.toBe(`${shown.seq}\0${actionFace(open)}`);
  });

  it("the chat that failed for it is not told again; a refusal that says no need still is", () => {
    const d = new NotchDeriver();
    d.update(base({ conversations: [chat("a"), chat("b", { state: "running" }), chat("c", { state: "running" })] }));
    const out = d.update(
      base({
        needs: { "claude:default": "key" },
        conversations: [
          chat("a"),
          chat("b", { state: "failed", resume: { turnId: "t", provider: "claude", failure: refused("key") } }),
          chat("c", { state: "failed", resume: { turnId: "t", provider: "claude", failure: refused() } }),
        ],
      }),
    );
    expect(out.moments.map((m) => (m.kind === "notice" ? [m.notice.topic, m.notice.chat] : []))).toEqual([["chat-failed", "c"]]);
    // Nothing the provider said crosses into what the island holds.
    const told = JSON.stringify(out);
    for (const secret of SECRETS) expect(told).not.toContain(secret);
  });
});

describe("another model than asked: once per turn, only when that chat is not in front", () => {
  const swap = (turnId: string) => ({ turnId, asked: "claude-fable-5-2", askedName: "Fable 5.2", got: ["claude-opus-5-5"], gotNames: ["Opus 5.5"] });

  it("is said once for its turn, from the chat's field", () => {
    const d = new NotchDeriver();
    d.update(base());
    const out = d.update(base({ conversations: [chat("a"), chat("b", { modelSwap: swap("t1") })] }));
    expect(out.moments).toEqual([
      {
        kind: "notice",
        conversationId: "b",
        occurrence: "turn:t1",
        notice: { sender: { kind: "provider", provider: "claude" }, topic: "model-swapped", chat: "b", chatName: "Chat b", title: "Ha risposto Opus 5.5", short: "Opus 5.5 invece di Fable 5.2", body: "Questo turno ha girato su Opus 5.5 invece di Fable 5.2. La chat resta su Fable 5.2." },
      },
    ]);
    // The same turn again (a reconnect, another field changing): not again.
    expect(d.update(base({ conversations: [chat("a"), chat("b", { modelSwap: swap("t1"), title: "Altro" })] })).moments).toEqual([]);
    // Another turn that swapped: its own news.
    expect(topics(d.update(base({ conversations: [chat("a"), chat("b", { modelSwap: swap("t2"), title: "Altro" })] })).moments)).toEqual(["model-swapped"]);
  });

  it("is not said for the chat in front (its «Modello» notice says it), nor on a first snapshot", () => {
    const d = new NotchDeriver();
    expect(d.update(base({ conversations: [chat("a", { modelSwap: swap("t0") }), chat("b", { modelSwap: swap("t0") })] })).moments).toEqual([]);
    expect(d.update(base({ conversations: [chat("a", { modelSwap: swap("t1") }), chat("b", { modelSwap: swap("t0") })] })).moments).toEqual([]);
  });
});

describe("a fork's outcome: only where the person does not see it", () => {
  it("«Fork riuscito» from the record alone: a fork entering the list says nothing", () => {
    const d = new NotchDeriver();
    d.update(base());
    const fork = chat("f", { forkOf: "b", createdAt: 1_000_000 - 1000, title: "Chat b (fork 2)" });
    // The tab appears while its history is still copied: no news.
    expect(d.update(base({ conversations: [chat("a"), chat("b"), fork] })).moments).toEqual([]);
    const done = { id: "o1", ok: true, at: 5, turnId: "t", fork: "f", forkTitle: "Chat b (fork 2)", open: "f" };
    const out = d.update(base({ conversations: [chat("a"), chat("b", { forkOutcome: done }), fork] }));
    expect(out.moments.map((m) => [topicOf(m), m.kind === "notice" ? m.conversationId : undefined, m.kind === "notice" ? m.occurrence : undefined])).toEqual([["fork-done", "f", "fork-done:o1"]]);
    expect(noticeOf(out.moments[0])?.chatName).toBe("Chat b (fork 2)");
    // Once.
    expect(d.update(base({ conversations: [chat("a"), chat("b", { forkOutcome: done }), fork] })).moments).toEqual([]);
    // The fork itself in front: its tab says it.
    const d2 = new NotchDeriver();
    d2.update(base({ front: "f", conversations: [chat("a"), chat("b"), fork] }));
    expect(d2.update(base({ front: "f", conversations: [chat("a"), chat("b", { forkOutcome: done }), fork] })).moments).toEqual([]);
    // From the record alone: the fork's tab need not have reached this window yet (review V8).
    const d4 = new NotchDeriver();
    d4.update(base());
    const early = d4.update(base({ conversations: [chat("a"), chat("b", { forkOutcome: done })] }));
    expect(early.moments.map((m) => [topicOf(m), m.kind === "notice" ? m.conversationId : undefined, noticeOf(m)?.chatName])).toEqual([["fork-done", "f", "Chat b (fork 2)"]]);
    // Nothing can be opened (both ends in the Cestino): nothing said (review V3).
    const d5 = new NotchDeriver();
    d5.update(base());
    expect(d5.update(base({ conversations: [chat("a"), chat("b", { forkOutcome: { id: "o2", ok: false, at: 6, turnId: "t" } })] })).moments).toEqual([]);
    // The source in front: told, as before (only the fork in front keeps it quiet).
    const d3 = new NotchDeriver();
    d3.update(base({ front: "b", conversations: [chat("a"), chat("b"), fork] }));
    expect(topics(d3.update(base({ front: "b", conversations: [chat("a"), chat("b", { forkOutcome: done }), fork] })).moments)).toEqual(["fork-done"]);
  });


  it("a fork: told when neither the chat that asked nor the fork is in front; «Apri» goes where its card or banner is", () => {
    const d = new NotchDeriver();
    d.update(base({ front: "c", conversations: [chat("a"), chat("b"), chat("c")] }));
    const listed = d.update(base({ front: "c", conversations: [chat("a"), chat("b", { forkOutcome: { id: "f9", ok: false, at: 9, turnId: "t", fork: "f", open: "f" } }), chat("c")] }));
    expect(listed.moments.map((m) => (m.kind === "notice" ? [m.notice.topic, m.conversationId] : []))).toEqual([["fork-failed", "f"]]);
    const notListed = d.update(base({ front: "c", conversations: [chat("a"), chat("b", { forkOutcome: { id: "f10", ok: false, at: 10, turnId: "t", open: "b" } }), chat("c")] }));
    expect(notListed.moments.map((m) => (m.kind === "notice" ? [m.notice.topic, m.conversationId] : []))).toEqual([["fork-failed", "b"]]);
    // The chat that asked in front (its banner), or the fork (its card): nothing.
    for (const front of ["b", "f"]) {
      const quiet = new NotchDeriver();
      quiet.update(base({ front, conversations: [chat("a"), chat("b")] }));
      expect(quiet.update(base({ front, conversations: [chat("a"), chat("b", { forkOutcome: { id: "f9", ok: false, at: 9, turnId: "t", fork: "f", open: "f" } })] })).moments).toEqual([]);
    }
  });
});

describe("a notice about a chat names it by its title, never its id", () => {
  // «Segno»: the chat's title is the capsule's subject (in bold, in the line), no longer an
  // eyebrow in quotes over the card's headline.
  it("the id is the group's key; the line's subject is the title", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement, Fragment } = await import("react");
    const q = enabledQueue();
    const b = new NotchBinder(q, actions());
    const d = new NotchDeriver();
    const id = "6f0c2a4e-1111-4bbb-8ccc-0123456789ab";
    b.apply(d.update(base({ conversations: [chat("a"), chat(id, { title: "Refactor del core" })] })), []);
    const swap = { turnId: "t", asked: "x", askedName: "Opus 5.5", got: ["y"], gotNames: ["Sonnet 5.5"] };
    b.apply(d.update(base({ conversations: [chat("a"), chat(id, { title: "Refactor del core", modelSwap: swap })] })), []);
    const a = q.snapshot().activities[0]!;
    expect(a.id).toBe(`swap:${id}`);
    const ctx = { activity: a, data: a.data, mode: "expanded", act: () => {}, press: () => {}, dismiss: () => {}, expand: () => {}, collapse: () => {}, reducedMotion: true } as never;
    const html = renderToStaticMarkup(createElement(Fragment, null, a.render.leading!(ctx), a.render.trailing!(ctx), a.render.expanded(ctx)));
    expect(html).toContain("<b>Refactor del core</b>");
    expect(html).not.toContain(id);
  });
});

describe("the window's actions reach the binder whole", () => {
  it("every action passes every argument, read from the window's actions at the press", async () => {
    vi.doMock("../voice/VoiceOrb", () => ({ VoiceOrb: () => null }));
    const { forwardActions } = await import("./NotchIsland");
    const first = actions();
    const latest = { current: first };
    const forwarded = forwardActions(latest);
    const then = actions();
    latest.current = then;
    forwarded.openProviders("claude:work");
    forwarded.open("b");
    forwarded.resolve("p1", true, "once");
    expect(then.openProviders).toHaveBeenCalledWith("claude:work");
    expect(then.open).toHaveBeenCalledWith("b");
    expect(then.resolve).toHaveBeenCalledWith("p1", true, "once");
    expect(first.openProviders).not.toHaveBeenCalled();
    // «Ricordamelo»'s, with their arguments.
    const later = { ...actions(), takeLater: vi.fn(), remind: vi.fn() };
    latest.current = later;
    forwarded.takeLater!("b");
    forwarded.remind!("b", 42);
    expect(later.takeLater).toHaveBeenCalledWith("b");
    expect(later.remind).toHaveBeenCalledWith("b", 42);
    // Every action of the window's is forwarded (a new one added to NotchActions must be too).
    expect(Object.keys(forwarded).sort()).toEqual(["allowMore", "deliver", "more", "open", "openProviders", "ownCall", "remind", "resolve", "stopVoice", "takeLater"]);
  });
});

// Astra's review of ed378aa5 (review-tests/notch.test.ts), as tracked tests.
describe("review: an action's identity holds what it stands for; what is said once is said once", () => {
  const snap = (patch: Partial<NotchInput> = {}): NotchInput => ({ now: 10000, front: "front", conversations: [chat("front"), chat("source")], approvals: [], usage: null, online: true, linked: true, ...patch });

  it("R6 a new fork failure pointing to a different fork must rearm Apri", () => {
    const q = enabledQueue();
    const a = actions();
    const b = new NotchBinder(q, a);
    const d = new NotchDeriver();
    b.apply(d.update(snap()), []);
    // Adapted: a fork failure now names the turn its request asked from (rule 3).
    b.apply(d.update(snap({ conversations: [chat("source", { forkOutcome: { id: "one", ok: false, at: 1, turnId: "t", fork: "fork-one", open: "fork-one" } })] })), []);
    const old = q.get("fork:source")!;
    expect(old).toBeTruthy();
    const before = old.actions![0]!;
    b.apply(d.update(snap({ conversations: [chat("source", { forkOutcome: { id: "two", ok: false, at: 2, turnId: "t", fork: "fork-two", open: "fork-two" } })] })), []);
    const next = q.get("fork:source")!;
    const after = next.actions![0]!;
    // These are exactly the identity and face used by useArming and ctx.press.
    expect(`${old.seq}\0${actionFace(before)}`).not.toBe(`${next.seq}\0${actionFace(after)}`);
    after.run!({} as never);
    expect(a.open).toHaveBeenCalledWith("fork-two");
  });

  it("R6 the same destination failing again later is another occurrence too", () => {
    const q = enabledQueue();
    const b = new NotchBinder(q, actions());
    const d = new NotchDeriver();
    b.apply(d.update(snap()), []);
    b.apply(d.update(snap({ conversations: [chat("source", { forkOutcome: { id: "one", ok: false, at: 1, turnId: "t", open: "source" } })] })), []);
    const old = q.get("fork:source")!;
    const face = actionFace(old.actions![0]!);
    b.apply(d.update(snap({ conversations: [chat("source", { forkOutcome: { id: "two", ok: false, at: 2, turnId: "t", open: "source" } })] })), []);
    const next = q.get("fork:source")!;
    expect(`${old.seq}\0${face}`).not.toBe(`${next.seq}\0${actionFace(next.actions![0]!)}`);
  });

  it("a model swap's «Apri» stands for its turn", () => {
    const q = enabledQueue();
    const b = new NotchBinder(q, actions());
    const d = new NotchDeriver();
    const swap = (turnId: string) => ({ turnId, asked: "x", askedName: "X", got: ["y"], gotNames: ["Y"] });
    b.apply(d.update(snap()), []);
    b.apply(d.update(snap({ conversations: [chat("front"), chat("source", { modelSwap: swap("t1") })] })), []);
    expect(q.get("swap:source")!.actions![0]!.key).toBe("open:source:turn:t1");
    b.apply(d.update(snap({ conversations: [chat("front"), chat("source", { modelSwap: swap("t2") })] })), []);
    expect(q.get("swap:source")!.actions![0]!.key).toBe("open:source:turn:t2");
  });

  it("positive first snapshot and front chat suppress new moments; then each turn occurs once", () => {
    const d = new NotchDeriver();
    const swap = { turnId: "old", asked: "x", askedName: "X", got: ["y"], gotNames: ["Y"] };
    expect(d.update(snap({ conversations: [chat("source", { modelSwap: swap, forkOutcome: { id: "f1", ok: false, at: 1, turnId: "t", open: "source" } })] })).moments).toEqual([]);
    const n = snap({ conversations: [chat("source", { modelSwap: { ...swap, turnId: "new" } })] });
    expect(d.update(n).moments).toHaveLength(1);
    expect(d.update(n).moments).toEqual([]);
    expect(d.update({ ...n, front: "source", conversations: [chat("source", { forkOutcome: { id: "f2", ok: false, at: 2, turnId: "t", open: "source" }, modelSwap: { ...swap, turnId: "newer" } })] }).moments).toEqual([]);
  });

  // Adapted: Astra's proof had a closed notice survive a word change. Rule 2 asks the opposite —
  // what the person closed is remembered with its word, so a need that changes shows again — and
  // the rest of the proof (local to the window, ends when the need clears) holds as written.
  it("positive account dismiss stays local, is news again for another word, ends when the need clears", () => {
    const d = new NotchDeriver();
    const q = new IslandQueue();
    const b = new NotchBinder(q, actions());
    b.apply(d.update(snap({ needs: { "codex:a": "signin", "codex:b": "key" } })), []);
    q.dismiss("account:codex:a");
    b.apply(d.update(snap({ needs: { "codex:a": "signin", "codex:b": "key" } })), []);
    expect(q.get("account:codex:a")).toBeUndefined();
    expect(q.get("account:codex:b")).toBeTruthy();
    b.apply(d.update(snap({ needs: { "codex:a": "billing", "codex:b": "key" } })), []);
    expect(q.get("account:codex:a")).toBeTruthy();
    q.dismiss("account:codex:a");
    b.apply(d.update(snap({ needs: {} })), []);
    b.apply(d.update(snap({ needs: { "codex:a": "billing" } })), []);
    expect(q.get("account:codex:a")).toBeTruthy();
  });

  it("positive needs-only push does not swallow a real account change during an outstanding read", async () => {
    let receive!: (p: Push) => void;
    let resolve!: (v: unknown) => void;
    let reads = 0;
    const client = new Client(
      {
        request: async (c: { method: string }) => {
          if (c.method === "models.list") {
            reads++;
            if (reads === 1) return new Promise((r) => (resolve = r));
            return { models: [], errors: {}, accounts: [{ id: "codex:new" }] };
          }
          return { slots: [null, null, null, null, null], defaultSlot: 0 };
        },
        subscribe: (f: (p: Push) => void) => {
          receive = f;
          return () => {};
        },
      } as never,
      (fn: () => void) => fn(),
    );
    const models = new ModelStore(client);
    const loading = models.load();
    receive({ type: "accounts", needs: { "codex:a": "signin" }, only: "needs" });
    receive({ type: "accounts", needs: { "codex:a": "signin" } });
    receive({ type: "accounts", needs: {}, only: "needs" });
    resolve({ models: [], errors: {}, accounts: [] });
    await loading;
    await vi.waitFor(() => expect(models.catalog.get().accounts).toEqual([{ id: "codex:new" }]));
    expect(reads).toBe(2);
    expect(client.accountNeeds.get()).toEqual({});
    client.dispose();
  });
});

// Astra's second reading of 48ffe8e8 (review-tests/second.test.ts), as a tracked test: each
// failure is told by its own id (rule E), never by its time.
describe("review S4: a failure record has an identity of its own", () => {
  const snap = (c: Conversation): NotchInput => ({ now: 1000, front: "elsewhere", conversations: [c], linked: true, online: true, usage: null, approvals: [] });
  const bare = { id: "a", title: "A", state: "idle", provider: "codex" } as Conversation;

  it("S4 two different failed forks with one timestamp still name the second destination", () => {
    const d = new NotchDeriver();
    d.update(snap(bare));
    // Adapted: the core gives each record its id and where «Apri» goes; the proof's two records carry theirs.
    const fork = (turnId: string) => ({ ...bare, forkOutcome: { id: `failure-${turnId}`, ok: false, at: 999, turnId, fork: turnId, open: turnId } });
    expect(d.update(snap(fork("one"))).moments).toHaveLength(1);
    expect(d.update(snap(fork("two"))).moments).toContainEqual(expect.objectContaining({ conversationId: "two" }));
  });

});
