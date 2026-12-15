import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { ChatPresence, Conversation, ExecutionSummary, OrchestraAsk, OrchestraScore, OrchestraTreeState, TurnFailure } from "@cadrega/contracts";
import type { Cuts, ForYouItem, OrchestraNode, TreeChat } from "./orchestraTree";

// They touch the page on import; the mark is the provider's class, which is what is checked.
vi.mock("./ModelPicker", () => ({ ProviderMark: ({ provider }: { provider: string }) => <i className={`provider-mark ${provider}`} /> }));
vi.mock("./Popover", () => ({ Popover: () => null }));
vi.mock("./AgentAvatar", () => ({
  ExecutionMark: ({ execution }: { execution: ExecutionSummary }) => <i className={`exec-mark ${execution.kind}`} />,
  // The marks a chat's own agents and processes have in its rows: the id draws the creature.
  AgentAvatar: ({ id, provider, live }: { id: string; provider?: string; live?: boolean }) => <i className={`agent-avatar ${provider} ${id}${live ? " is-live" : ""}`} />,
  ProcessMark: ({ kind, live }: { kind?: string; live?: boolean }) => <i className={`process-mark ${kind}${live ? " is-live" : ""}`} />,
}));
// The line's numbers roll with a library that loads a stylesheet; the tab's clock is the tab's.
vi.mock("@numeric-text/react", () => ({ default: ({ value }: { value: string }) => <span>{value}</span> }));
vi.mock("./AgentsView", () => ({ useNow: () => Date.now() }));
vi.mock("./models", () => ({
  modelStore: () => ({ catalog: new Cell({ models: [{ provider: "codex", model: "gpt-6", label: "GPT-6" }], errors: {} }) }),
  catalogModelLabel: (m: { label: string }) => m.label,
  thinkingLabel: (e: string) => e,
}));

const words = await import("./orchestraWords");
const model = await import("./orchestraTree");
const rows = await import("./OrchestraRows");
const { ActivityChats } = await import("./ActivityChats");
const { WaitTasks, RunningChats, lineOf } = await import("./AgentsStatusRow");

const row = (id: string, presence: Partial<ChatPresence>, status: ExecutionSummary["status"] = "running", startSeq = 1): ExecutionSummary => ({
  id: `row-${id}`,
  conversationId: "starter",
  runId: "r",
  kind: "agent",
  name: presence.title ?? id,
  parentId: null,
  status,
  startSeq,
  endSeq: null,
  lastSeq: startSeq,
  startedAt: 1000,
  endedAt: null,
  activations: [],
  items: 0,
  tools: 0,
  pending: 0,
  provider: (presence.provider ?? "claude") as ExecutionSummary["provider"],
  chat: { id, key: id, depth: 1, provider: "claude", ...presence },
});
/** A chat of the tree as `orchestra.chats` returns it. */
const read = (id: string, presence: Partial<ChatPresence>, under: TreeChat[] = []): TreeChat => ({
  id,
  key: id,
  title: id,
  provider: "claude",
  ...presence,
  under,
});
const node = (id: string, presence: Partial<ChatPresence>, children: OrchestraNode[] = [], depth = 0): OrchestraNode => ({
  chat: { id, key: id, title: id, provider: "claude", ...presence },
  depth,
  children,
  startedAt: 1_000,
  endedAt: presence.state === "completed" ? 1_000 + 18 * 60_000 + 4_000 : null,
});
const done = (id: string, presence: Partial<ChatPresence> = {}, children: OrchestraNode[] = []) =>
  node(id, { state: "completed", settled: true, chatsAtWork: 0, ...presence }, children);
const clientWith = (conversations: Conversation[] = [], request = vi.fn().mockResolvedValue({})) =>
  ({ request, error: new Cell(""), conversations: new Cell(conversations), executions: new Cell([]) }) as never;
const failure = (cls: TurnFailure["class"], resetAt?: number) => ({ class: cls, message: "", evidence: "structured", retryable: false, ...(resetAt ? { resetAt } : {}) }) as TurnFailure;

describe("the vocabulary (vocab.mjs)", () => {
  it("has one word per state, «Al lavoro» and not «Lavora», and the past for a fork's memory", () => {
    expect(words.STATE_WORD.running).toBe("Al lavoro");
    expect(words.STATE_WORD.approval).toBe("Chiede una risposta");
    expect(words.STATE_WORD.waiting).toBe("Aspetta le sue chat");
    expect(words.MEMORY_WORD.running).toBe("Era al lavoro");
    expect(words.MEMORY_WORD.waiting).toBe("Aspettava le sue chat");
  });

  it("says why a chat failed as the native menu does, with the account by name", () => {
    const today = new Date(2026, 10, 15, 12, 0).getTime();
    const at = new Date(2026, 10, 15, 18, 20).getTime();
    expect(words.failureWord(failure("usage_limit", at), "Lavoro", today)).toBe("limite d'uso di Lavoro, si azzera alle 18:20");
    expect(words.failureWord(failure("usage_limit", at), undefined, today)).toBe("limite d'uso raggiunto, si azzera alle 18:20");
    expect(words.failureWord(failure("rate_limit"))).toBe("provider occupato, si può riprovare");
    expect(words.failureWord(failure("context_limit"))).toBe("non entra più nel contesto");
    expect(words.failureWord(failure("auth"))).toBe("l'account ha bisogno di te");
    expect(words.failureWord(failure("transport"))).toBe("connessione interrotta");
    expect(words.failureWord(failure("provider"))).toBe("errore del provider");
  });

  it("says a long stand-still in hours, the question alone, a task's wait in guillemets", () => {
    expect(words.stalledWord(12 * 60_000)).toBe("ferma da 12 min");
    expect(words.stalledWord(120 * 60_000)).toBe("ferma da 2 h");
    expect(words.askWord({ kind: "question", question: "Uso main?" })).toBe("Uso main?");
    expect(words.askWord({ kind: "permission", question: "Bash: pnpm test" })).toBe("chiede un permesso: Bash: pnpm test");
    expect(words.OFFERED).toBe("può rispondere anche l'agente");
    const score = { tasks: [{ id: "a", title: "Schema del database" }, { id: "b", title: "Migrazione dei dati" }] } as OrchestraScore;
    expect(words.taskWord(score, { id: "c", title: "", prompt: "", needs: ["a"], state: "blocked" })).toBe("Aspetta «Schema del database»");
    expect(words.taskWord(score, { id: "c", title: "", prompt: "", needs: [], state: "blocked" })).toBe("Sta per partire");
    expect(words.taskWord(score, { id: "c", title: "", prompt: "", needs: ["b"], state: "skipped", skippedFor: "b" })).toBe("Parte se «Migrazione dei dati» riesce");
    expect(words.taskWord(score, { id: "c", title: "", prompt: "", needs: ["b"], state: "skipped" })).toBe("Non partirà");
  });

  it("says how long a work and a chat took", () => {
    expect(words.durationWords(25 * 60_000)).toBe("25 min");
    expect(words.durationWords(65 * 60_000)).toBe("1 h 5 min");
    expect(words.durationWords(4_000)).toBe("4 s");
    expect(words.tookWords(18 * 60_000 + 4_000)).toBe("in 18m");
    expect(words.tookWords(48_000)).toBe("in 48s");
  });
});

describe("the finished in levels (D)", () => {
  it("builds the tree in the order its chats were made, never by activity, with what is under each", () => {
    const top = [row("b", { title: "B", state: "running" }, "running", 5), row("a", { title: "A", state: "completed" }, "completed", 2), row("m", { elsewhere: "orig" }, "running", 9)];
    expect(model.buildNodes(top).map((n) => n.chat.id)).toEqual(["a", "b"]);
    const tree = model.buildNodes(top, [read("a", { state: "completed" }, [read("a1", { state: "running" })]), read("b", { state: "running" })]);
    expect(tree.map((n) => n.chat.id)).toEqual(["a", "b"]);
    expect(tree[0]!.children[0]!.chat.id).toBe("a1");
    // The first level is the chat's own rows: live with every summary.
    expect(tree[0]!.execution?.id).toBe("row-a");
    expect(model.memoriesOf(top).map((e) => e.chat!.id)).toEqual(["m"]);
  });

  it("files a chat among the finished only when it and everything under it has ended well", () => {
    expect(model.finished(done("a"))).toBe(true);
    // Its turn ended, its own still run: not finished.
    expect(model.finished(node("a", { state: "completed", settled: false, jobs: 1 }))).toBe(false);
    // A chat under it still works, or failed and its starter has not read it yet: it stays in sight.
    expect(model.finished(done("a", { settled: false }, [node("k", { state: "running", settled: false })]))).toBe(false);
    expect(model.finished(done("a", {}, [node("k", { state: "failed", settled: true, unread: true })]))).toBe(false);
    // Stopped by the person: with the finished. Cut by a fork: in sight while it is news.
    expect(model.finished(node("a", { state: "interrupted", settled: true }))).toBe(true);
    const cuts: Cuts = (id) => (id === "c" ? "fork" : undefined);
    expect(model.finished(node("c", { state: "interrupted", settled: true, unread: true }), cuts)).toBe(false);
    expect(model.endedBadly(node("c", { state: "interrupted" }), cuts)).toBe(true);
    // From an older core without `settled`: what its counts say.
    expect(model.finished(node("a", { state: "completed" }))).toBe(true);
    expect(model.finished(node("a", { state: "completed", lingers: true }))).toBe(false);
  });

  it("splits a level: the active in sight, then what ended badly, then the finished", () => {
    const level = [done("d"), node("f", { state: "failed", settled: true, unread: true }), node("r", { state: "running", settled: false }), done("e")];
    const { active, bad, done: fin } = model.splitLevel(level);
    expect([active.map((n) => n.chat.id), bad.map((n) => n.chat.id), fin.map((n) => n.chat.id)]).toEqual([["r"], ["f"], ["d", "e"]]);
  });

  it("says what a chat waits for when it answered and still runs something", () => {
    expect(model.rowWord(node("a", { state: "running", lingers: true, jobs: 1 }))).toBe("Aspetta un suo processo");
    expect(model.rowWord(node("a", { state: "running", lingers: true, agents: 2 }))).toBe("Aspetta i suoi subagenti");
    expect(model.rowWord(node("a", { state: "waiting", chatsAtWork: 2 }))).toBe("Aspetta le sue chat");
    // Held with no chat of its own at work (its budget, its kept session): not «le sue chat».
    expect(model.rowWord(node("a", { state: "waiting", chatsAtWork: 0 }))).toBe("Al lavoro");
    expect(model.rowWord(node("a", { state: "completed", settled: false, jobs: 2 }))).toBe("Aspetta i suoi processi");
    expect(model.rowWord(node("a", { state: "queued", priority: 1 }))).toBe("In coda · prima");
    expect(model.rowWord(node("a", { state: "interrupted" }), () => "unstarted")).toBe("Fermata · mai partita");
    expect(model.rowWord(node("a", { state: "interrupted" }), () => "fork")).toBe("Fermata · interrotta dal fork");
    expect(model.rowWord(node("a", { state: "running", asks: true }))).toBe("Chiede una risposta");
  });

  it("gives a row the signs of what it runs: subagents, processes, its own chats at work", () => {
    expect(model.signsOf(node("a", { agents: 2, jobs: 1, chatsAtWork: 3 }))).toEqual({ agents: 2, jobs: 1, chats: 0 });
    // Its own chats at work are its direct children, as D's `pairs` counts them, not `chatsAtWork` at any depth.
    const sec = node("sec", { state: "waiting", chatsAtWork: 1, settled: false }, [node("wauth", { state: "running", settled: false })]);
    expect(model.signsOf(node("rev", { state: "waiting", chatsAtWork: 2, settled: false }, [done("a11y"), sec]))).toEqual({ agents: 0, jobs: 0, chats: 1 });
  });

  it("writes the heading as D: «Finito · N chat in T» once all finished well, else the states it counts", () => {
    const work = { startedAt: 0, chats: 4, atWork: 0, endedAt: 25 * 60_000 };
    expect(model.headWords([done("a", {}, [done("a1")]), done("b"), done("c")], undefined, work)).toBe("Finito · 4 chat in 25 min");
    // A fork whose chats are all copies at rest: no time that says nothing.
    expect(model.headWords([done("a"), done("b")], undefined, { startedAt: 0, chats: 2, atWork: 0, endedAt: 2_000 }, () => true)).toBe("Finito · 2 chat");
    const s12 = [
      node("rev", { state: "waiting", chatsAtWork: 2, settled: false }, [done("a11y"), node("sec", { state: "waiting", chatsAtWork: 1, settled: false }, [node("wauth", { state: "running", settled: false })])]),
      done("docs", {}, [done("ex")]),
      done("e2e"),
    ];
    expect(model.headWords(s12)).toBe("3 al lavoro · 4 finite");
    const mixed = [node("a", { state: "running", asks: true, settled: false }), node("b", { state: "queued", settled: false }), node("c", { state: "failed", settled: true, unread: true }), node("d", { state: "interrupted", settled: true }), node("e", { state: "running", settled: false })];
    // Stopped by the person is among the finished; a failure counts while it is in sight.
    expect(model.headWords(mixed)).toBe("1 al lavoro · 1 chiede una risposta · 1 in coda · 1 non riuscita · 1 finita");
  });

  it("lists in «Per te» only what the person alone can unblock: the asks, then an account to sign in again", () => {
    const tree = [
      node("over", { state: "completed", settled: true, overBudget: true, budget: 5 }),
      node("fail", { state: "failed", settled: true, failure: failure("usage_limit") }),
      node("auth", { state: "failed", settled: true, failure: failure("auth") }),
      node("ask", { state: "running", asks: true }),
      node("stuck", { state: "running", stalled: 1 }),
    ];
    const asks: OrchestraAsk[] = [{ chat: "ask", at: 1, kind: "question", question: "Main?" }];
    expect(model.forYouOf(tree, asks).map((i) => `${i.kind}:${model.forYouId(i)}`)).toEqual(["ask:ask", "auth:auth"]);
    // Each chat once, for its most urgent reason.
    expect(model.forYouOf([node("x", { state: "failed", failure: failure("auth"), asks: true })], [{ chat: "x", at: 1, kind: "question" }]).map((i) => i.kind)).toEqual(["ask"]);
  });

  it("keeps an account to sign in again in «Per te» only until the person opens that chat, or it is given more work", () => {
    const tree = [node("auth", { state: "failed", settled: true, failure: failure("auth") })];
    const conversation = (readAt: number) => ({ id: "auth", turnEndedAt: 5_000, readAt }) as unknown as Conversation;
    expect(model.forYouOf(tree, [], model.openedOf([conversation(4_000)])).map((i) => i.kind)).toEqual(["auth"]);
    expect(model.forYouOf(tree, [], model.openedOf([conversation(5_000)]))).toEqual([]);
    // Given more work: at work again, no longer failed.
    expect(model.forYouOf([node("auth", { state: "running", failure: failure("auth") })], [])).toEqual([]);
  });

  it("folds what did not end well once its starter has read it and it has settled, and the fold says how many", () => {
    const failed = node("f", { state: "failed", settled: true, failure: failure("usage_limit") });
    expect(model.finished(failed)).toBe(true);
    expect(model.finished({ ...failed, chat: { ...failed.chat, unread: true } })).toBe(false);
    expect(model.finished({ ...failed, chat: { ...failed.chat, settled: false } })).toBe(false);
    const cuts: Cuts = (id) => (id === "c" ? "fork" : id === "l" ? "lost" : undefined);
    expect(model.finished(node("c", { state: "interrupted", settled: true }), cuts)).toBe(true);
    expect(model.endedBadly(node("l", { state: "interrupted" }), cuts)).toBe(true);
    const fold = [done("a"), done("b", {}, [done("b1")]), failed, done("d"), node("c", { state: "interrupted", settled: true })];
    expect(model.foldWords(fold, cuts)).toBe("6 finite · 1 non riuscita · 1 interrotta");
    expect(model.foldWords([done("a")])).toBe("1 finita");
    // Read: the heading says nothing of it any more.
    expect(model.headWords([node("r", { state: "running", settled: false }), failed])).toBe("1 al lavoro · 1 finita");
    expect(model.headWords([node("r", { state: "running", settled: false }), { ...failed, chat: { ...failed.chat, unread: true } }])).toBe("1 al lavoro · 1 non riuscita");
  });

  it("says on the card's row, in amber, a chat that stands still or went past its budget", () => {
    const now = Date.now();
    expect(model.rowAlert(node("s", { state: "running", stalled: now - 12 * 60_000 }), now)).toEqual({ word: "Ferma da 12 min", tone: "attention" });
    expect(model.rowAlert(node("o", { state: "completed", overBudget: true }), now)).toEqual({ word: "Oltre il budget", tone: "attention" });
    expect(model.rowAlert(node("f", { state: "failed", overBudget: true }), now)).toBeUndefined();
    const html = renderToStaticMarkup(<rows.CompactRow client={clientWith()} owner="starter" node={node("s", { title: "Banco", state: "running", stalled: now - 12 * 60_000 })} indent={0} cuts={() => undefined} />);
    expect(html).toContain('data-tone="attention"');
    expect(html).toContain('<span class="od-word">Ferma da 12 min</span>');
  });

  it("counts a score once, as the core does, else its completed tasks", () => {
    const score = { id: "s", title: "S", tasks: [{ id: "a", chat: "a" }, { id: "b", chat: "b" }, { id: "c" }], progress: { completed: 2, ended: 3 } } as unknown as OrchestraScore;
    expect(model.scoreDone(score, [])).toBe("2 di 3");
    expect(model.scoreDone({ ...score, progress: undefined }, [done("a"), node("b", { state: "failed" })])).toBe("1 di 3");
  });
});

describe("the card (D's placeD, card)", () => {
  it("is closed by default: the heading and «Per te», nothing of the tree", () => {
    const conversations = [{ id: "starter", title: "Starter", orchestraAsks: [{ chat: "rev", at: 1, kind: "question", question: "Uso main?", offered: true }] } as unknown as Conversation];
    const html = renderToStaticMarkup(
      <ActivityChats
        client={clientWith(conversations)}
        chats={[row("rev", { title: "Revisione del flusso", role: "revisione", state: "running", asks: true }), row("e2e", { title: "Test end-to-end", state: "running", agents: 2 }, "running", 2)]}
      />,
    );
    expect(html).toContain('<span class="od-head-name">Orchestra</span>');
    expect(html).toContain("1 al lavoro · 1 chiede una risposta");
    expect(html).toContain('aria-label="Mostra le chat"');
    expect(html).toContain(">Per te<");
    expect(html).toContain('<span class="od-ask-open">Apri</span>');
    expect(html).toContain("Uso main?");
    expect(html).toContain("può rispondere anche l&#x27;agente");
    // Closed: no row of the tree.
    expect(html).not.toContain("od-row1");
    // The «⋯» is in sight, not only with the pointer.
    expect(html).toContain('aria-label="Azioni di Orchestra"');
  });

  it("opened, draws every level on one line per chat, the finished folded where they live", () => {
    const tree = [
      node("rev", { title: "Revisione del flusso", role: "revisione", state: "waiting", chatsAtWork: 1, settled: false, branch: { tokens: 1_400_000, cost: 6.1 } }, [
        done("a11y", { title: "Controllo accessibilità", spent: { tokens: 420_000, cost: 1.9 } }),
        node("sec", { title: "Sicurezza dei token", state: "running", agents: 2, settled: false }, [], 1),
      ]),
      node("bad", { title: "Documentazione", state: "failed", settled: true, unread: true, failure: failure("transport") }),
      done("e2e", { title: "Test end-to-end", spent: { tokens: 96_000, cost: 0.41 } }),
    ];
    const html = renderToStaticMarkup(<rows.CardLevel client={clientWith()} owner="starter" nodes={tree} depth={0} cuts={() => undefined} parent="root" />);
    // In the tree's order, the active first with the level under it, then what failed, then «N finite».
    let at = 0;
    for (const text of ["Revisione del flusso", "Sicurezza dei token", "1 finita", "Documentazione", "1 finita"]) {
      const next = html.indexOf(text, at);
      expect(next, text).toBeGreaterThanOrEqual(at);
      at = next + text.length;
    }
    expect(html).toContain('<span class="od-role">revisione</span>');
    expect(html).toContain('<span class="od-word">Aspetta le sue chat</span>');
    expect(html).toContain('<span class="od-figure">$6.10</span>');
    // The second level, indented, with its signs.
    expect(html).toContain('style="padding-left:16px"');
    expect(html).toMatch(/title="2 subagenti al lavoro">.*2<\/span>/);
    // What failed: red, without signs.
    expect(html).toContain('data-tone="failure"');
    expect(html).toContain('<span class="od-word">Non riuscita</span>');
    // The finished fold says what they used together.
    expect(html).toContain('<span class="od-fold-label">1 finita</span><span class="od-figure">$0.41</span>');
  });
});

describe("the Subagenti tab (D's rowD2 and branchD)", () => {
  it("draws an active chat on two lines with what it does, its signs and tokens, and what it runs under it", () => {
    const tree = [
      node("rev", { title: "Revisione del flusso", role: "revisione", state: "running", doing: "Legge src/auth/passkey.ts", agents: 2, agentsTotal: 5, jobs: 1, jobsTotal: 1, settled: false, branch: { tokens: 820_000, cost: 3.2 } }),
      done("e2e", { title: "Test end-to-end", spent: { tokens: 96_000, cost: 0.41 } }),
    ];
    const html = renderToStaticMarkup(<rows.TabLevel client={clientWith()} owner="starter" nodes={tree} cuts={() => undefined} parent="root" onOpen={() => {}} />);
    expect(html).toContain('<span class="od-word">Al lavoro</span><span class="od-doing"> · Legge src/auth/passkey.ts</span>');
    expect(html).toContain('<span class="od-figure">$3.20</span>');
    expect(html).toContain('<span class="od-figure od-tokens">820K</span>');
    // The ended ones fold with it; before its list is read, how many its presence says.
    expect(html).toContain('<span class="od-fold-label">3 terminati</span>');
    expect(html).toContain('class="od-branch"');
    expect(html).toContain('<span class="od-fold-label">1 finita</span>');
  });

  it("says a failure, a stand-still and a budget passed in their inks on the second line", () => {
    const now = Date.now();
    const html = renderToStaticMarkup(
      <rows.TwoLineRow
        client={clientWith()}
        owner="starter"
        node={node("bench", { title: "Banco", state: "running", stalled: now - 12 * 60_000, overBudget: true, budget: 5, notes: 2, settled: false })}
        cuts={() => undefined}
      />,
    );
    expect(html).toContain('<span class="od-mark-word" data-tone="attention"> · ferma da 12 min</span>');
    expect(html).toContain('<span class="od-mark-word" data-tone="attention"> · oltre il budget di $5</span>');
    expect(html).toContain('<span class="od-quiet"> · 2 note</span>');
    const failed = renderToStaticMarkup(
      <rows.TwoLineRow client={clientWith()} owner="starter" node={node("docs", { title: "Docs", state: "failed", account: "Lavoro", failure: failure("usage_limit"), settled: true })} cuts={() => undefined} />,
    );
    expect(failed).toContain('<span class="od-mark-word" data-tone="failure"> · limite d&#x27;uso di Lavoro</span>');
  });
});

describe("«Per te» and the heading", () => {
  const tree = (over: Partial<OrchestraTreeState> = {}): OrchestraTreeState => ({ chats: { used: 3, limit: 24, more: 0 }, atOnce: { working: 1, queued: 0, limit: 4 }, depth: { used: 1, limit: 2 }, ...over });

  it("says each thing that waits with «Apri»: a question, an account that needs the person in red", () => {
    const items: ForYouItem[] = [
      { kind: "ask", ask: { chat: "q", at: 1, kind: "question", question: "Quale branch?" }, node: node("q", { title: "Domanda", state: "running", asks: true }) },
      { kind: "auth", node: node("docs", { title: "Documentazione", state: "failed", account: "Lavoro", failure: failure("auth") }) },
    ];
    const html = renderToStaticMarkup(
      <rows.ForYou kind="card" client={clientWith()} owner="starter" root="starter" rootConversation={undefined} tree={tree()} reached={false} items={items} conversations={[]} onMore={() => {}} />,
    );
    expect(html).toContain("Quale branch?");
    expect(html).toContain('data-tone="failure"');
    expect(html).toContain("Non riuscita · l&#x27;account ha bisogno di te");
    expect(html.match(/od-ask-open/g)).toHaveLength(2);
  });

  it("puts a spent budget and a full tree first, with the buttons that let the work go on", () => {
    const html = renderToStaticMarkup(
      <rows.ForYou
        kind="tab"
        client={clientWith()}
        owner="starter"
        root="starter"
        rootConversation={undefined}
        tree={tree({ budget: { limit: 15, more: 0, reached: { at: 1 } }, full: { at: 1 }, chats: { used: 24, limit: 24, more: 0 } })}
        reached
        items={[]}
        conversations={[]}
        onMore={() => {}}
      />,
    );
    expect(html).toContain("Il budget di $15 è finito.");
    expect(html).toContain("Concedi altri $15");
    expect(html).toContain("L&#x27;albero è arrivato a 24 chat.");
    expect(html).toContain("Concedi altre 24");
    // Nothing waits: nothing drawn.
    expect(renderToStaticMarkup(<rows.ForYou kind="card" client={clientWith()} owner="s" root="s" rootConversation={undefined} tree={tree()} reached={false} items={[]} conversations={[]} onMore={() => {}} />)).toBe("");
  });

  it("draws the heading whole: the name, the counts that give way, the figure in its ink, the card's chevron, the «⋯»", () => {
    const html = renderToStaticMarkup(
      <rows.OrchestraHead kind="card" client={clientWith()} owner="s" root="s" rootConversation={undefined} tree={tree()} words="3 al lavoro · 2 chiedono una risposta" figure={{ text: "$11.50 di $15", warn: true }} working open={false} onToggle={() => {}} onChange={() => {}} />,
    );
    expect(html).toContain('<span class="od-head-counts" title="3 al lavoro · 2 chiedono una risposta">3 al lavoro · 2 chiedono una risposta</span>');
    expect(html).toContain('data-warn="true"');
    expect(html).toContain("$11.50 di $15");
    expect(html).toContain("od-head-chevron");
    const tab = renderToStaticMarkup(
      <rows.OrchestraHead kind="tab" client={clientWith()} owner="s" root="s" rootConversation={undefined} tree={tree()} words="Finito · 4 chat in 25 min" figure={{ text: "$8.57 di $15", warn: false }} working={false} onChange={() => {}} />,
    );
    expect(tab).not.toContain("od-head-chevron");
    expect(tab).toContain('aria-label="Azioni di Orchestra"');
  });
});

describe("the line at the chat's end (waitline.mjs)", () => {
  const own = (id: string, kind: "agent" | "process") => ({ ...row(id, {}), id, chat: undefined, kind: kind === "agent" ? "agent" : "command", tool: kind === "process" ? "Bash" : undefined }) as unknown as ExecutionSummary;

  it("holds the chat's own work, its started chats at work, and a failed one while others work", () => {
    const executions = [
      own("ag", "agent"),
      row("a", { state: "running" }, "running", 2),
      row("f", { state: "failed", unread: true }, "failed", 3),
      row("m", { state: "running", elsewhere: "orig" }, "running", 4),
      row("d", { state: "completed" }, "completed", 5),
      row("g", { state: "failed" }, "failed", 6),
    ];
    executions[2]!.endedAt = 2_000;
    const line = lineOf(executions);
    expect(line.own.map((e) => e.id)).toEqual(["ag"]);
    // A failure stays while its starter has not read it; a read one is among the finished.
    expect(line.chats.map((e) => e.chat!.id)).toEqual(["a", "f"]);
    // Nothing at work: no line, a failure alone is not news here.
    expect(lineOf([row("f", { state: "failed", unread: true }, "failed")]).chats).toEqual([]);
  });

  it("says the kinds apart in its words, an ask in the attention ink and a failure in red, without a shimmer", () => {
    const executions = [
      own("ag1", "agent"),
      own("ag2", "agent"),
      row("a", { state: "running", agents: 2, jobs: 1, running: [{ id: "x1", kind: "agent" }, { id: "x2", kind: "agent" }, { id: "j1", kind: "background-command" }] }, "running", 2),
      row("q", { state: "running", asks: true }, "running", 3),
      row("f", { state: "failed", unread: true }, "failed", 4),
      row("g", { state: "failed" }, "failed", 5),
    ];
    executions[4]!.endedAt = 5_000;
    const html = renderToStaticMarkup(<WaitTasks client={clientWith()} executions={executions} lead />);
    expect(html).toContain("2 subagenti");
    expect(html).toContain("1 chat al lavoro");
    expect(html).toContain('<span data-tone="attention"><span class="wait-sep"> · </span>1 chiede una risposta</span>');
    expect(html).toContain('<span data-tone="failure"><span class="wait-sep"> · </span>1 non riuscita</span>');
    expect(html).not.toContain("work-shimmer");
    expect(html).not.toContain("task in esecuzione");
    // Orchestra's mark leads while the chat itself rests; the hairline between its own and its chats.
    expect(html).toContain("wait-lead");
    expect(html).toContain("wait-div");
    // Each chat its provider's mark with the marks of what it runs; the failed one faded with its dot.
    expect(html).toContain("agent-avatar claude x1 is-live");
    expect(html).toContain('data-failed="true"');
    expect(html).toContain('<span class="wait-chat-dot" data-tone="failure"></span>');
    expect(html).toContain('<span class="wait-chat-dot" data-tone="attention"></span>');
  });

  it("draws a started chat's own agents and processes each with its own mark, moving, and all of them", () => {
    const chat = row("a", {
      state: "running",
      provider: "claude",
      agents: 4,
      jobs: 1,
      chatsAtWork: 2,
      running: [
        { id: "ag-1", kind: "agent", name: "Cerca gli usi" },
        { id: "ag-2", kind: "agent" },
        { id: "ag-3", kind: "agent" },
        { id: "ag-4", kind: "agent" },
        { id: "job-1", kind: "background-command", name: "pnpm bench" },
      ],
    });
    const html = renderToStaticMarkup(<WaitTasks client={clientWith()} executions={[chat]} lead />);
    // Each agent the creature its id draws in that chat's own rows (a Claude chat's: creatures), at work.
    for (const id of ["ag-1", "ag-2", "ag-3", "ag-4"]) expect(html).toContain(`agent-avatar claude ${id} is-live`);
    expect(html).toContain("process-mark shell is-live");
    // No generic sign with a number for them; its own chats at work still are Orchestra's mark with theirs.
    expect(html).not.toContain('title="4 subagenti al lavoro"');
    expect(html).toContain('title="2 chat sue al lavoro"');
    // A press on one opens its lane in that chat.
    expect(html).toContain('aria-label="Cerca gli usi"');
    // Another provider's agents are shapes: the provider says which.
    const codex = renderToStaticMarkup(<WaitTasks client={clientWith()} executions={[row("b", { state: "running", provider: "codex", running: [{ id: "x", kind: "agent" }] })]} lead />);
    expect(codex).toContain("agent-avatar codex x is-live");
    // The core lists none: nothing runs, no mark and no count.
    const none = renderToStaticMarkup(<WaitTasks client={clientWith()} executions={[row("c", { state: "running", agents: 2 })]} lead />);
    expect(none).not.toContain("agent-avatar");
    expect(none).not.toContain('title="2 subagenti al lavoro"');
    // Past the 48 the core lists, the rest as a number.
    const many = renderToStaticMarkup(<WaitTasks client={clientWith()} executions={[row("d", { state: "running", agents: 50, running: [{ id: "a1", kind: "agent" }, { id: "a2", kind: "agent" }] })]} lead />);
    expect(many).toContain('<span class="wait-chat-more">+48</span>');
  });

  it("shows every one of the chat's own marks, none folded into «+N»", () => {
    const seven = Array.from({ length: 7 }, (_, i) => ({ ...own(`ag${i}`, "agent"), startSeq: i + 1 }));
    const html = renderToStaticMarkup(<WaitTasks client={clientWith()} executions={seven} />);
    expect(html.match(/exec-mark agent/g)).toHaveLength(7);
    expect(html).not.toContain("wait-more");
    expect(html).toContain("7 subagenti");
  });

  it("shows five marks and «+N» from eight chats, three before; at the end of a running turn, behind a small mark", () => {
    const nine = Array.from({ length: 9 }, (_, i) => row(`c${i}`, { state: "running", provider: "codex" }, "running", i + 1));
    const html = renderToStaticMarkup(<WaitTasks client={clientWith()} executions={nine} lead />);
    expect(html.match(/class="wait-mark wait-chat-mark"/g)).toHaveLength(5);
    expect(html).toContain('aria-label="Altre 4 chat">+4<');
    expect(html).toContain("9 chat al lavoro");
    const four = renderToStaticMarkup(<WaitTasks client={clientWith()} executions={nine.slice(0, 4)} lead />);
    expect(four.match(/class="wait-mark wait-chat-mark"/g)).toHaveLength(3);
    const running = renderToStaticMarkup(<RunningChats client={clientWith()} executions={nine.slice(0, 2)} />);
    expect(running).toContain("wait-running");
    expect(running).toContain("orchestra-ring");
    expect(renderToStaticMarkup(<RunningChats client={clientWith()} executions={[own("ag", "agent")]} />)).toBe("");
  });
});

describe("the rule of 15 November 2026: what ended badly is news, then finished; «Per te» is the person's alone", () => {
  it("draws a chat in «Per te» once: not again in the tree while it is there, its own chats in its place", () => {
    const tree = [
      node("ask", { title: "Domanda sul branch", state: "running", asks: true, settled: false }, [node("kid", { title: "Figlia al lavoro", state: "running", settled: false }, [], 1)]),
      node("w", { title: "Al lavoro qui", state: "running", settled: false }),
    ];
    const level = (hidden: string[]) =>
      renderToStaticMarkup(
        <rows.ForYouChats.Provider value={new Set(hidden)}>
          <rows.CardLevel client={clientWith()} owner="starter" nodes={tree} depth={0} cuts={() => undefined} parent="root" />
        </rows.ForYouChats.Provider>,
      );
    const there = level(["ask"]);
    expect(there).not.toContain("Domanda sul branch");
    expect(there).toContain("Figlia al lavoro");
    // Its child takes its place: not indented under a row that is not there.
    expect(there).not.toContain('style="padding-left:16px"');
    // Out of «Per te»: back in its place, its child under it.
    const back = level([]);
    expect(back.indexOf("Domanda sul branch")).toBeLessThan(back.indexOf("Figlia al lavoro"));
    expect(back).toContain('style="padding-left:16px"');
  });

  it("opened, the fold keeps a read failure's red word and why", () => {
    const html = renderToStaticMarkup(
      <rows.FinishedRow client={clientWith()} owner="starter" node={node("f", { title: "Revisore", state: "failed", settled: true, account: "Lavoro", failure: failure("usage_limit") })} indent={20} cuts={() => undefined} />,
    );
    expect(html).toContain('data-tone="failure"');
    expect(html).toContain('<span class="od-word od-finished-why">Non riuscita · limite d&#x27;uso di Lavoro</span>');
    const calm = renderToStaticMarkup(<rows.FinishedRow client={clientWith()} owner="starter" node={done("d", { title: "Docs" })} indent={20} cuts={() => undefined} />);
    expect(calm).not.toContain("od-finished-why");
  });

  it("files the owner's three: failed long ago, read and settled, in «finite», and the line without them", () => {
    const three = ["fable", "res1", "res2"].map((id) => node(id, { title: id, state: "failed", settled: true, failure: failure(id === "fable" ? "usage_limit" : "provider") }));
    const tree = [node("w", { state: "running", settled: false }), ...three];
    const { active, bad, done: fin } = model.splitLevel(tree);
    expect([active.length, bad.length, fin.length]).toEqual([1, 0, 3]);
    expect(model.foldWords(fin)).toBe("3 finite · 3 non riuscite");
    expect(model.forYouOf(tree, [])).toEqual([]);
    expect(model.headWords(tree)).toBe("1 al lavoro · 3 finite");
    const line = lineOf([row("w", { state: "running" }, "running", 1), ...three.map((n, i) => row(n.chat.id, { state: "failed" }, "failed", i + 2))]);
    expect(line.chats.map((e) => e.chat!.id)).toEqual(["w"]);
  });
});

describe("a report read shows at once, from the chat's own conversation", () => {
  it("drops `unread` where the summaries are late, in the tree and on the line", () => {
    const conversations = [{ id: "f", orchestra: { report: { read: true } } }] as unknown as Conversation[];
    const reports = model.reportsOf(conversations);
    const rows = [row("w", { state: "running" }, "running", 1), row("f", { state: "failed", unread: true, settled: true }, "failed", 2)];
    expect(model.buildNodes(rows).find((n) => n.chat.id === "f")!.chat.unread).toBe(true);
    const nodes = model.buildNodes(rows, undefined, reports);
    expect(nodes.find((n) => n.chat.id === "f")!.chat.unread).toBeUndefined();
    expect(model.splitLevel(nodes).done.map((n) => n.chat.id)).toEqual(["f"]);
    expect(lineOf(rows).chats.map((e) => e.chat!.id)).toEqual(["w", "f"]);
    expect(lineOf(rows, reports).chats.map((e) => e.chat!.id)).toEqual(["w"]);
  });
});

describe("an account to sign in again, in «Per te», is not counted again", () => {
  it("stays out of the fold and of «finite» while «Per te» holds it, and in sight as «non riuscita»", () => {
    const auth = node("a", { title: "Account", state: "failed", settled: true, failure: failure("auth") });
    const tree = [node("w", { state: "running", settled: false }), done("d"), auth];
    const inForYou = new Set(model.forYouOf(tree, []).map(model.forYouId));
    expect([...inForYou]).toEqual(["a"]);
    expect(model.headWords(tree, undefined, undefined, undefined, inForYou)).toBe("1 al lavoro · 1 non riuscita · 1 finita");
    expect(model.foldWords([done("d"), auth], undefined, inForYou)).toBe("1 finita");
    const html = renderToStaticMarkup(
      <rows.ForYouChats.Provider value={inForYou}>
        <rows.CardLevel client={clientWith()} owner="starter" nodes={tree} depth={0} cuts={() => undefined} parent="root" />
      </rows.ForYouChats.Provider>,
    );
    expect(html).toContain('<span class="od-fold-label">1 finita</span>');
    expect(html).not.toContain("Account");
    // Opened, it leaves «Per te» and is with the finished.
    expect(model.headWords(tree)).toBe("1 al lavoro · 2 finite");
  });
});

describe("what the window scenes' look reads of a started chat's row (apps/desktop/check-t1-page.ts)", () => {
  const tree = (): OrchestraTreeState => ({ chats: { used: 3, limit: 24, more: 0 }, atOnce: { working: 1, queued: 0, limit: 4 }, depth: { used: 1, limit: 2 } });
  it("its id, nature, state and work, its open control and its stop, never its title in a mark", () => {
    const working = renderToStaticMarkup(
      <rows.CompactRow
        client={clientWith()}
        owner="starter"
        node={node("c1", { title: "Banco", state: "running", stop: { kind: "run", parent: "starter", runId: "r1" } })}
        indent={0}
        cuts={() => undefined}
      />,
    );
    expect(working).toContain('data-row-id="c1"');
    expect(working).toContain('data-row-nature="chat"');
    expect(working).toContain('data-row-state="running"');
    expect(working).toContain('data-row-at-work=""');
    expect(working).toMatch(/class="od-row-body" data-row-open=""/);
    expect(working).toContain('data-row-stop=""');
    // Nothing at work: no stop drawn.
    const idle = renderToStaticMarkup(<rows.CompactRow client={clientWith()} owner="starter" node={node("c2", { title: "Docs", state: "running" })} indent={0} cuts={() => undefined} />);
    expect(idle).not.toContain("data-row-stop");
    const finished = renderToStaticMarkup(<rows.FinishedRow client={clientWith()} owner="starter" node={done("d", { title: "Docs" })} indent={20} cuts={() => undefined} />);
    expect(finished).toContain('data-row-finished=""');
    expect(finished).toContain('data-row-open=""');
    expect(finished).not.toContain("data-row-at-work");
    for (const html of [working, finished]) expect(html).not.toMatch(/data-row-[a-z-]+="(Banco|Docs)"/);
  });

  it("a chat under «Per te» is that chat's row too, its «Apri» the control; never «at work» or «finished» for the card's counts", () => {
    const items: ForYouItem[] = [
      { kind: "ask", ask: { chat: "q", at: 1, kind: "question", question: "Quale branch?" }, node: node("q", { title: "Domanda", state: "approval", asks: true }) },
      { kind: "ask", ask: { chat: "x", at: 2, kind: "question", question: "Quale?" } },
    ];
    const html = renderToStaticMarkup(
      <rows.ForYou kind="tab" client={clientWith()} owner="starter" root="starter" rootConversation={undefined} tree={tree()} reached={false} items={items} conversations={[]} onMore={() => {}} />,
    );
    expect(html).toMatch(/data-ask-id="q" data-row-id="q" data-row-nature="chat" data-row-state="approval"/);
    // An ask on a chat the tree does not hold: waiting for the person.
    expect(html).toMatch(/data-ask-id="x" data-row-id="x" data-row-nature="chat" data-row-state="approval"/);
    expect(html).not.toContain("data-row-at-work");
    expect(html).not.toContain("data-row-finished");
  });

  it("the card's Orchestra head says whether the section is open, where the scenes press it", () => {
    const html = renderToStaticMarkup(
      <rows.OrchestraHead kind="card" client={clientWith()} owner="s" root="s" rootConversation={undefined} tree={tree()} words="1 al lavoro" figure={{ text: "", warn: false }} working open={false} onToggle={() => {}} onChange={() => {}} />,
    );
    expect(html).toMatch(/class="od-head-title" data-section-head="" aria-expanded="false"/);
  });
});
