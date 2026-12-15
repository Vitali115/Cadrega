import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { ChatPresence, Conversation, ExecutionSummary, OrchestraAsk, OrchestraTreeState } from "@cadrega/contracts";

// As in orchestraChats.test.tsx: they touch the page on import; the mark is the provider's class.
vi.mock("./ModelPicker", () => ({ ProviderMark: ({ provider }: { provider: string }) => <i className={`provider-mark ${provider}`} /> }));
vi.mock("./Popover", () => ({ Popover: () => null }));
vi.mock("./AgentAvatar", () => ({ ExecutionMark: () => null }));
vi.mock("./models", () => ({
  modelStore: () => ({ catalog: new Cell({ models: [], errors: {} }) }),
  catalogModelLabel: (m: { label: string }) => m.label,
  thinkingLabel: (e: string) => e,
}));

const { ChatMark } = await import("./orchestraChats");
const { forkSubmenu, ownStartedChats } = await import("./forkChats");
const spend = await import("./orchestraSpend");
const { ComposerAsks, askText, treeAsks } = await import("./orchestraAsks");
const { ForkDialog } = await import("./ForkDialog");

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

/** A conversation as the client lists it: only what these pages read. */
const conversation = (id: string, change: Partial<Conversation> = {}) => ({ id, title: id, provider: "claude", ...change }) as Conversation;
const started = (id: string, parent: string, root: string, change: Partial<Conversation> = {}) =>
  conversation(id, { orchestra: { parent, root, depth: 1, key: id, context: "prompt" } as Conversation["orchestra"], ...change });

const clientWith = (conversations: Conversation[] = [], request = vi.fn()) =>
  ({ request, error: new Cell(""), conversations: new Cell(conversations) }) as never;

const tree = (budget?: OrchestraTreeState["budget"], spent?: OrchestraTreeState["spent"]): OrchestraTreeState => ({
  chats: { used: 3, limit: 24, more: 0 },
  atOnce: { working: 1, queued: 0, limit: 4 },
  depth: { used: 1, limit: 2 },
  ...(budget ? { budget } : {}),
  ...(spent ? { spent } : {}),
});

describe("what started chats used (W2a)", () => {
  const { budgetLabel, treeSpend, headSpent, moreBudget } = spend;

  it("writes a budget the person chose in whole dollars", () => {
    expect(budgetLabel(15)).toBe("$15");
    expect(budgetLabel(12.5)).toBe("$12.50");
  });

  it("puts the tree's figure against its budget, amber from three quarters", () => {
    expect(treeSpend(tree({ limit: 15, more: 0 }, { tokens: 900_000, cost: 6.2 }))).toEqual({ text: "$6.20 di $15", warn: false });
    expect(treeSpend(tree({ limit: 15, more: 0 }, { tokens: 900_000, cost: 11.25 }))).toEqual({ text: "$11.25 di $15", warn: true });
    expect(treeSpend(tree({ limit: 15, more: 0, reached: { at: 1 } }, { tokens: 9, cost: 2 })).warn).toBe(true);
    // No budget: the figure alone; no price known: the tokens; nothing used: nothing.
    expect(treeSpend(tree(undefined, { tokens: 900_000, cost: 6.2 }))).toEqual({ text: "$6.20", warn: false });
    expect(treeSpend(tree(undefined, { tokens: 900_000, cost: 0 })).text).toBe("900K");
    expect(treeSpend(tree()).text).toBe("");
    expect(treeSpend(undefined).text).toBe("");
    // Spending unknown (usage off, or nothing said for its providers): the budget alone, not «$0.00».
    expect(treeSpend(tree({ limit: 5, more: 0 }))).toEqual({ text: "budget $5", warn: false });
    expect(treeSpend(tree({ limit: 5, more: 0, reached: { at: 1 } }))).toEqual({ text: "budget $5", warn: true });
    expect(treeSpend(tree({ limit: 0, more: 0, own: true })).text).toBe("");
    expect(treeSpend(tree({ limit: 5, more: 0 }, { tokens: 0, cost: 0 })).text).toBe("$0.00 di $5");
    // No budget for this work (its own is 0): the figure alone.
    expect(treeSpend(tree({ limit: 0, more: 0, own: true }, { tokens: 900_000, cost: 6.2 }))).toEqual({ text: "$6.20", warn: false });
  });

  it("sums the rows on the tree's first chat, fresher than the tree read, and leaves out what is not this tree's", () => {
    const rows = [
      chat("a", { spent: { tokens: 100_000, cost: 1 }, branch: { tokens: 300_000, cost: 3 } }),
      chat("b", { spent: { tokens: 50_000, cost: 0.5 } }),
      chat("c", { spent: { tokens: 999_000, cost: 99 }, elsewhere: "orig-c" }),
      chat("d", { spent: { tokens: 999_000, cost: 99 }, state: "detached", detached: true }, "completed"),
    ];
    expect(headSpent(rows, tree(undefined, { tokens: 100, cost: 0.01 }), true)).toEqual({ tokens: 350_000, cost: 3.5 });
    // The tree read is newer than the rows (a chat of it is not a row here): it wins.
    expect(headSpent(rows, tree(undefined, { tokens: 400_000, cost: 4 }), true)).toEqual({ tokens: 400_000, cost: 4 });
    // Under a started chat in front, the rows are only its branch: the tree's own figure.
    expect(headSpent(rows, tree(undefined, { tokens: 100, cost: 0.01 }), false)).toEqual({ tokens: 100, cost: 0.01 });
  });

  it("allows the budget's own size again, at least $5", () => {
    expect(moreBudget(tree({ limit: 15, more: 0 }))).toBe(15);
    // $15 allowed once already: the next press allows $15 again, not $30.
    expect(moreBudget(tree({ limit: 30, more: 15 }))).toBe(15);
    expect(moreBudget(tree({ limit: 2, more: 0 }))).toBe(5);
    expect(moreBudget(undefined, conversation("root", { orchestraBudget: 25 }))).toBe(25);
  });

  it("lists this work's budget sizes with the one in force checked, and sends the choice as the core takes it", async () => {
    const choose = vi.fn();
    const items = (setting: number, own: number | undefined) =>
      spend.budgetItems({ setting, own, choose }).filter((i) => i.kind !== "heading" && i.kind !== "separator" && i.kind !== "custom") as Array<{ label: string; checked?: boolean; onSelect?: () => void }>;
    const checked = (list: ReturnType<typeof items>) => list.filter((i) => i.checked).map((i) => i.label);
    // The setting's budget is offered only when there is one; with none of its own, it is in force.
    expect(items(15, undefined).map((i) => i.label)).toEqual(["Come nelle impostazioni ($15)", "Nessuno", "$5", "$10", "$25", "$50", "$100"]);
    expect(checked(items(15, undefined))).toEqual(["Come nelle impostazioni ($15)"]);
    expect(items(0, undefined).map((i) => i.label)[0]).toBe("Nessuno");
    expect(checked(items(0, undefined))).toEqual(["Nessuno"]);
    expect(checked(items(15, 0))).toEqual(["Nessuno"]);
    expect(checked(items(15, 25))).toEqual(["$25"]);
    // An agent's $12 is listed in its place.
    expect(items(0, 12).map((i) => i.label)).toEqual(["Nessuno", "$5", "$10", "$12", "$25", "$50", "$100"]);
    items(15, undefined)[0]!.onSelect!();
    items(15, undefined)[1]!.onSelect!();
    items(15, undefined)[3]!.onSelect!();
    expect(choose.mock.calls).toEqual([[null], [0], [10]]);
    const request = vi.fn().mockResolvedValue({});
    expect(await spend.setTreeBudget(clientWith([], request), "root", null)).toBe(true);
    expect(request).toHaveBeenCalledWith({ method: "orchestra.budget", conversationId: "root", budget: null });
    expect(spend.ownBudget(conversation("root", { orchestraBudget: 0 }), undefined)).toBe(0);
    expect(spend.ownBudget(undefined, tree({ limit: 30, more: 5, own: true }))).toBe(25);
    expect(spend.ownBudget(undefined, tree({ limit: 30, more: 5 }))).toBeUndefined();
  });

});

describe("the chats that ask the person (W2b, W4)", () => {
  const asks: OrchestraAsk[] = [
    { chat: "kid", at: 1, kind: "question", question: "Quale branch uso?" },
    { chat: "grandkid", at: 2, kind: "permission", question: "Run pnpm test", approval: "ap1" },
    { chat: "other", at: 3, kind: "question", offered: true },
  ];
  const conversations = [
    conversation("root", { orchestraAsks: asks }),
    started("kid", "root", "root", { title: "Revisore", provider: "codex" }),
    started("grandkid", "kid", "root", { title: "Test", provider: "grok" }),
    started("other", "root", "root", { title: "Docs" }),
  ];

  it("says what each asks in a line", () => {
    expect(askText(asks[0]!)).toBe("chiede: Quale branch uso?");
    expect(askText(asks[1]!)).toBe("chiede un permesso: Run pnpm test");
    expect(askText(asks[2]!)).toBe("chiede una risposta");
    expect(askText({ chat: "x", at: 1, kind: "permission" })).toBe("chiede un permesso");
  });

  it("gives each chat the asks of the chats under it, never its own", () => {
    expect(treeAsks(conversations, "root").map((a) => a.chat)).toEqual(["kid", "grandkid", "other"]);
    expect(treeAsks(conversations, "kid").map((a) => a.chat)).toEqual(["grandkid"]);
    expect(treeAsks(conversations, "grandkid")).toEqual([]);
    // A tree whose first chat is not listed: what `orchestra.chats` said.
    expect(treeAsks([], "root", [asks[0]!]).map((a) => a.chat)).toEqual(["kid"]);
  });

  it("puts one compact line per ask over the composer of the chat in front, with «Apri», and takes no focus", () => {
    const client = clientWith(conversations);
    const html = renderToStaticMarkup(<ComposerAsks client={client} conversation={conversations[0]!} />);
    expect(html.match(/class="composer-ask"/g)).toHaveLength(3);
    expect(html).toContain('<span class="composer-ask-title">Revisore</span> chiede: Quale branch uso?');
    expect(html).toContain('<span class="composer-ask-title">Test</span> chiede un permesso: Run pnpm test');
    expect(html.match(/>Apri</g)).toHaveLength(3);
    expect(html).not.toContain("autofocus");
    expect(html).not.toContain("dialog");
    // In front of the chat in the middle: only what its own chats ask.
    const middle = renderToStaticMarkup(<ComposerAsks client={client} conversation={conversations[1]!} />);
    expect(middle.match(/class="composer-ask"/g)).toHaveLength(1);
    expect(renderToStaticMarkup(<ComposerAsks client={clientWith([conversation("root")])} conversation={conversation("root")} />)).toBe("");
  });
});

describe("a started chat's mark (W2e)", () => {
  it("is Orchestra's for a provider missing or unknown, never the diagnostic one", () => {
    const none = renderToStaticMarkup(<ChatMark provider={undefined} />);
    expect(none).toContain("orchestra-ring");
    expect(none).not.toContain("provider-mark");
    const unknown = renderToStaticMarkup(<ChatMark provider="mistery" />);
    expect(unknown).toContain("orchestra-ring");
    expect(unknown).not.toContain("provider-mark demo");
    // Named, the diagnostic provider is drawn as itself (the app's own checks run there).
    expect(renderToStaticMarkup(<ChatMark provider="demo" />)).toContain("provider-mark demo");
    expect(renderToStaticMarkup(<ChatMark provider="claude" />)).toContain("provider-mark claude");
    expect(none).toContain("orchestra-mark-unknown");
  });
});

describe("forks of a chat that started chats (W3)", () => {
  it("counts the chats still its own: not the detached, not another chat's", () => {
    const conversations = [
      conversation("me"),
      started("a", "me", "me"),
      started("b", "me", "me"),
      started("c", "a", "me"),
      conversation("d", { orchestraWas: { parent: "me", key: "d", at: 1 } }),
    ];
    expect(ownStartedChats(conversations, "me")).toBe(2);
    expect(ownStartedChats(conversations, "a")).toBe(1);
    expect(ownStartedChats(conversations, "d")).toBe(0);
  });

  it("asks in the chat's menu where its chats go, under each destination, the setting's way first", () => {
    const fork = vi.fn();
    type Item = { kind?: string; label?: string; submenu?: Item[]; onSelect?: () => void; trailing?: unknown };
    const plain = forkSubmenu(0, "copy", fork) as Item[];
    expect(plain.map((i) => [i.label, !!i.submenu])).toEqual([["In locale", false], ["In un nuovo worktree", false]]);
    plain[1]!.onSelect!();
    expect(fork).toHaveBeenLastCalledWith("worktree");
    // One level: a heading per destination with its two ways, no menu opening over another.
    const copy = forkSubmenu(2, "copy", fork) as Item[];
    expect(copy.map((i) => (i.kind === "separator" ? "—" : i.kind === "heading" ? `# ${i.label}` : i.label))).toEqual([
      "# In locale",
      "Con le chat avviate",
      "Senza le chat avviate",
      "—",
      "# In un nuovo worktree",
      "Con le chat avviate",
      "Senza le chat avviate",
    ]);
    expect(copy.some((i) => i.submenu)).toBe(false);
    expect(copy[1]!.trailing).toBeTruthy();
    expect(copy[2]!.trailing).toBeUndefined();
    copy[2]!.onSelect!();
    expect(fork).toHaveBeenLastCalledWith("current", "leave");
    const leave = forkSubmenu(2, "leave", fork) as Item[];
    expect([leave[5]!.label, leave[6]!.label]).toEqual(["Senza le chat avviate", "Con le chat avviate"]);
    leave[5]!.onSelect!();
    expect(fork).toHaveBeenLastCalledWith("worktree", "leave");
  });

  it("offers the choice in the turn's fork dialog only for a chat with chats of its own", () => {
    const trigger = {} as HTMLElement;
    const base = { trigger, onClose: () => {}, onChoose: () => {}, worktreeReady: true, reason: "" };
    const without = renderToStaticMarkup(<ForkDialog {...base} />);
    expect(without).not.toContain("fork-dialog-chats");
    const withChats = renderToStaticMarkup(<ForkDialog {...base} chats={{ count: 3, choice: "copy", onChoice: () => {} }} />);
    expect(withChats).toContain("Le 3 chat avviate da questa chat");
    expect(withChats).toMatch(/role="radio" aria-checked="true" class="fork-dialog-chats-choice">Con le chat avviate/);
    expect(withChats).toMatch(/role="radio" aria-checked="false" class="fork-dialog-chats-choice">Senza le chat avviate/);
    expect(withChats).toContain("Il fork porta una copia di ognuna");
    const one = renderToStaticMarkup(<ForkDialog {...base} chats={{ count: 1, choice: "leave", onChoice: () => {} }} />);
    expect(one).toContain("La chat avviata da questa chat");
    expect(one).toContain("Restano alla chat originale");
  });
});
