import { expect, it } from "vitest";
import type { Command, ContextView, Page, Push, Turn } from "@cadrega/contracts";
import { FooterFeed } from "./footerFeed";

const turn = (runId: string, extra: Partial<Turn> = {}) =>
  ({ id: `t-${runId}`, runId, status: "running", phase: "working", startSeq: 1, endSeq: null, ...extra }) as unknown as Turn;
const context = (seq: number): ContextView => ({ sessions: [], activeTurn: null, seq });

/** A client whose reads wait for the test to answer them, and whose pushes the test makes. */
function fake() {
  const pushes = new Set<(push: Push) => void>();
  const asked: { command: Command; answer: (page: Partial<Page>) => void }[] = [];
  const watched: string[] = [];
  const client = {
    pushes,
    transport: { watch: async (id: string) => void watched.push(id) } as never,
    request: (command: Command) =>
      new Promise((done) =>
        asked.push({
          command,
          answer: (page) => done(command.method === "timeline.page" ? { items: [], turns: [], diffs: [], context: context(0), before: null, ...page } : page),
        }),
      ),
  };
  const push = (push: Push) => pushes.forEach((fn) => fn(push));
  return { client: client as never, asked, watched, push };
}
const settle = () => new Promise((done) => setTimeout(done, 0));

it("follows the chat in front with its latest record only, never a timeline", async () => {
  const { client, asked, watched } = fake();
  const feed = new FooterFeed(client);
  void feed.follow("a");
  await settle();
  expect(watched).toEqual(["a"]);
  expect(asked.map((a) => a.command)).toEqual([
    { method: "timeline.page", conversationId: "a", scope: "root", limit: 1 },
    { method: "executions.list", conversationId: "a" },
  ]);
  asked[0]!.answer({ turns: [turn("r1", { phase: "waiting_for_agents" } as Partial<Turn>)], context: context(7) });
  asked[1]!.answer([] as never);
  await settle();
  expect(feed.data("a").turn("r1")?.get().phase).toBe("waiting_for_agents");
  expect(feed.data("a").context.get().seq).toBe(7);
  // The new chat's page follows nothing and reads nothing.
  void feed.follow("new");
  await settle();
  expect(watched.at(-1)).toBe("");
  expect(asked).toHaveLength(2);
});

it("drops a read answered after another chat came in front", async () => {
  const { client, asked } = fake();
  const feed = new FooterFeed(client);
  void feed.follow("a");
  await settle();
  void feed.follow("b");
  await settle();
  // a's answer comes late: it belongs to no chat any more.
  asked[0]!.answer({ turns: [turn("ra")], context: context(9) });
  asked[1]!.answer([] as never);
  asked[2]!.answer({ turns: [turn("rb")], context: context(3) });
  asked[3]!.answer([] as never);
  await settle();
  expect(feed.data("a").turn("ra")).toBeUndefined();
  expect(feed.data("b").turn("rb")).toBeDefined();
  expect(feed.data("b").context.get().seq).toBe(3);
});

it("gives each chat its own events, and a page never undoes what they said", async () => {
  const { client, asked, push } = fake();
  const feed = new FooterFeed(client);
  feed.data("b");
  void feed.follow("a");
  await settle();
  push({
    type: "events",
    events: [
      { type: "turn.started", seq: 10, conversationId: "a", turn: turn("r1") },
      { type: "turn.phase", seq: 11, conversationId: "a", turnId: "t-r1", phase: "waiting_for_agents" },
      { type: "workspace.diff", seq: 12, conversationId: "b", diff: { runId: "rb", conversationId: "b", revision: 2, files: 3 } },
    ],
  } as unknown as Push);
  // The page was read before those events: its older phase and diff do not win.
  asked[0]!.answer({ turns: [turn("r1", { phase: "working", phaseSeq: 5 } as Partial<Turn>)], diffs: [] });
  asked[1]!.answer([] as never);
  push({ type: "executions", conversationId: "a", executions: [{ id: "x" }] } as unknown as Push);
  await settle();
  expect(feed.data("a").turn("r1")?.get().phase).toBe("waiting_for_agents");
  expect(feed.data("a").context.get().activeTurn?.runId).toBe("r1");
  expect(feed.data("b").diffCell("rb").get()?.revision).toBe(2);
  expect(feed.data("a").diffCell("rb").get()).toBeNull();
  expect(feed.data("a").executions.get()).toEqual([{ id: "x" }]);
  expect(feed.data("b").executions.get()).toEqual([]);
});
