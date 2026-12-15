import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { Approval, Conversation, ExecutionSummary } from "@cadrega/contracts";
import { Client } from "@cadrega/client";

/**
 * A card at work whose chat says nothing (`Conversation.silent`, the core's: silence.ts) or waits
 * for the person rests what moves for its run (runRest.ts): the glyph still, the shimmer stopped,
 * its own marks still in their shape and colour; each chat it started by its own record. Its words
 * and its place stay; it moves again as soon as the record loses the flag.
 */
const seen = vi.hoisted(() => ({ glyph: [] as boolean[], orchestra: [] as boolean[] }));
vi.mock("../RunProgressGlyph", () => ({
  RunProgressGlyph: ({ active }: { active: boolean }) => {
    seen.glyph.push(active);
    return <span data-glyph={active ? "moving" : "still"} />;
  },
}));
// As orchestraD.test.tsx: these touch the page on import. A mark says whether it is drawn live,
// which is what is checked (its own drawing is AgentAvatar.tsx's, and the rest is CSS above it).
vi.mock("@numeric-text/react", () => ({ default: ({ value }: { value: string }) => <span>{value}</span> }));
vi.mock("../ModelPicker", () => ({ ProviderMark: ({ provider }: { provider: string }) => <i className={`provider-mark ${provider}`} /> }));
vi.mock("../Popover", () => ({ Popover: () => null }));
vi.mock("../AgentAvatar", () => ({
  ExecutionMark: ({ execution }: { execution: ExecutionSummary }) => <i className={`exec-mark ${execution.kind}${execution.status === "running" ? " is-live" : ""}`} />,
  AgentAvatar: ({ id, provider, live }: { id: string; provider?: string; live?: boolean }) => <i className={`agent-avatar ${provider} ${id}${live ? " is-live" : ""}`} />,
  ProcessMark: ({ kind, live }: { kind?: string; live?: boolean }) => <i className={`process-mark ${kind}${live ? " is-live" : ""}`} />,
}));
vi.mock("../AgentsView", () => ({ useNow: () => 20 }));
vi.mock("../OrchestraMark", () => ({
  OrchestraMark: ({ working }: { working?: boolean }) => {
    seen.orchestra.push(!!working);
    return <span data-orchestra={working ? "beats" : "still"} />;
  },
}));
const { PillWork } = await import("./PillWork");
const { WaitTasks } = await import("../AgentsStatusRow");
const { pillCards } = await import("./pillModel");
const { runRests } = await import("../runRest");

beforeEach(() => {
  seen.glyph.length = 0;
  seen.orchestra.length = 0;
});

const chat = (over: Partial<Conversation> = {}): Conversation =>
  ({ id: "c1", title: "Lavoro", cwd: "/w", provider: "claude", model: "m", state: "running", runId: "r1", updatedAt: 10, createdAt: 1, ...over }) as Conversation;
const clientWith = (conversations: Conversation[]) => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
  client.conversations.set(conversations);
  return client;
};
const card = (c: Conversation) => pillCards({ conversations: [c], approvals: [], since: 0, now: 20 })[0]!;
const draw = (c: Conversation, approvals: Approval[] = []) =>
  renderToStaticMarkup(<PillWork client={clientWith([c])} card={card(c)} follow={false} approvals={approvals} onOpen={() => {}} meta={() => {}} />);

it("a card's glyph and shimmer rest while its chat is silent, and move again when the flag goes; its words stay", () => {
  const moving = draw(chat());
  expect(seen.glyph).toEqual([true]);
  expect(moving).toContain('class="pl-shimmer"');
  expect(moving).not.toContain("data-rest");
  const quiet = draw(chat({ silent: true }));
  expect(seen.glyph).toEqual([true, false]);
  expect(quiet).toContain('class="pl-shimmer is-resting"');
  expect(quiet).toContain('data-rest="true"');
  // The same words, the same card: only the motion differs.
  expect(quiet.replace(/ is-resting| data-rest="true"|still/g, "")).toBe(moving.replace(/moving/g, ""));
  draw(chat());
  expect(seen.glyph).toEqual([true, false, true]);
});

it("a card that waits for the person (its own approval) rests too", () => {
  const approval = { id: "p1", conversationId: "c1", runId: "r1", title: "Bash", detail: "ls" } as Approval;
  const asked = draw(chat(), [approval]);
  expect(seen.glyph).toEqual([false]);
  expect(asked).toContain("pl-shimmer is-resting");
  expect(runRests(chat({ state: "approval", runId: "r1" }))).toBe(true);
  expect(runRests(chat())).toBe(false);
  expect(runRests(undefined)).toBe(false);
});

const exec = (over: Partial<ExecutionSummary>): ExecutionSummary =>
  ({ id: "e1", conversationId: "c1", runId: "r1", kind: "agent", name: "Ricerca", parentId: null, status: "running", startSeq: 1, endSeq: null, lastSeq: 2, startedAt: 1, endedAt: null, activations: [], items: 0, tools: 0, pending: 0, provider: "claude", ...over }) as ExecutionSummary;

it("the card's own agents and processes stand still with it, in their shape and colour (still live marks), and move again", () => {
  const own = [exec({}), exec({ id: "e2", kind: "background-command", name: "pnpm build", command: "pnpm build" })];
  const client = clientWith([chat()]);
  const moving = renderToStaticMarkup(<WaitTasks client={client} executions={own} />);
  const quiet = renderToStaticMarkup(<WaitTasks client={client} executions={own} rest />);
  expect(moving.match(/class="wait-mark"/g)).toHaveLength(2);
  expect(quiet.match(/class="wait-mark run-rest"/g)).toHaveLength(2);
  // The marks themselves are the same: still `is-live`, the same shape and ink; only the class above them.
  expect(quiet.replace(/ run-rest/g, "")).toBe(moving);
  expect(quiet).toContain("is-live");
});

it("each started chat in the line rests by its own record; Orchestra's mark beats only for one at work and not resting", () => {
  const started = (id: string) =>
    exec({ id: `x-${id}`, kind: "agent", name: id, chat: { id, title: id, provider: "claude", state: "running", running: [{ id: `a-${id}`, kind: "agent", name: "Sub" }] } as never });
  const line = [started("k1"), started("k2")];
  const draw2 = (k1: Partial<Conversation>, k2: Partial<Conversation>) =>
    renderToStaticMarkup(<WaitTasks client={clientWith([chat(), chat({ id: "k1", ...k1 }), chat({ id: "k2", ...k2 })])} executions={line} lead />);
  const both = draw2({}, {});
  expect(both).not.toContain("run-rest");
  expect(seen.orchestra.at(-1)).toBe(true);
  const one = draw2({ silent: true }, {});
  expect(one.match(/class="wait-chat run-rest"/g)).toHaveLength(1);
  expect(seen.orchestra.at(-1)).toBe(true);
  const none = draw2({ silent: true }, { state: "approval" });
  expect(none.match(/class="wait-chat run-rest"/g)).toHaveLength(2);
  expect(seen.orchestra.at(-1)).toBe(false);
  draw2({}, {});
  expect(seen.orchestra.at(-1)).toBe(true);
});

it("a card is never dropped, reordered or changed in kind by the flag", () => {
  const chats = [chat({ id: "a", updatedAt: 30 }), chat({ id: "b", updatedAt: 20 }), chat({ id: "c", updatedAt: 10, state: "approval" })];
  const approvals: Approval[] = [];
  const shape = (list: Conversation[]) => pillCards({ conversations: list, approvals, since: 0, now: 40 }).map((k) => [k.c.id, k.kind, k.at]);
  const before = shape(chats);
  expect(before.map((k) => k[0])).toEqual(["c", "a", "b"]);
  expect(shape(chats.map((c) => ({ ...c, silent: true as const })))).toEqual(before);
  expect(shape(chats.map((c, i) => (i === 1 ? { ...c, silent: true as const } : c)))).toEqual(before);
});

it("the rest stops every animation the moving parts run: the marks as reduced motion draws them, the shimmer in its colour", () => {
  const css = readFileSync(new URL("../agent-avatar.css", import.meta.url), "utf8");
  const rest = css.slice(css.indexOf(".run-rest .agent-mark.is-live .agent-step-a"));
  for (const part of [".run-rest .agent-mark.is-live .agent-step-a", ".run-rest .agent-mark.is-shape.is-live .agent-dot", ".run-rest .process-layer"]) expect(rest).toContain(part);
  expect(rest).toMatch(/\.run-rest \.process-layer \{\s*animation: none;/);
  expect(rest).toMatch(/\.run-rest \.agent-mark\.is-live \.agent-step-b \{\s*display: none;/);
  // Every infinite animation of the marks has its rest above.
  const infinite = [...css.matchAll(/^([^{}@/][^{}]*)\{[^}]*animation: [^;]*infinite/gm)].map((m) => m[1]!.trim());
  expect(infinite.length).toBeGreaterThanOrEqual(4);
  const pill = readFileSync(new URL("./pill.css", import.meta.url), "utf8");
  expect(pill).toMatch(/\.pl-shimmer\.is-resting \{\s*animation: none;\s*background: none;\s*-webkit-text-fill-color: currentColor;/);
});

it("rests only for the chat's CURRENT run: a question of an earlier run rests nothing, the transcript asks its own run", async () => {
  const { approvalOfRun, useRunRests } = await import("../runRest");
  const now = chat({ runId: "new" });
  const old = { id: "q-old", conversationId: "c1", runId: "old", title: "Choose", detail: "Which files?", recovery: "new_turn" } as Approval;
  const current = { ...old, id: "q-new", runId: "new", recovery: undefined } as Approval;
  expect(approvalOfRun(now, [old])).toBe(false);
  expect(approvalOfRun(now, [old, current])).toBe(true);
  expect(approvalOfRun(chat({ runId: null }), [old])).toBe(false);
  draw(now, [old]);
  expect(seen.glyph).toEqual([true]);
  // The transcript's own run: resting only while it is the chat's current run and that run rests.
  const Probe = ({ client, runId }: { client: Client; runId: string }) => <i>{useRunRests(client, "c1", runId) ? "rest" : "moving"}</i>;
  const quiet = clientWith([chat({ runId: "new", silent: true })]);
  expect(renderToStaticMarkup(<Probe client={quiet} runId="new" />)).toBe("<i>rest</i>");
  expect(renderToStaticMarkup(<Probe client={quiet} runId="old" />)).toBe("<i>moving</i>");
  expect(renderToStaticMarkup(<Probe client={clientWith([chat({ runId: "new" })])} runId="new" />)).toBe("<i>moving</i>");
});

it("a resting transcript turn stops every live shimmer and spinner of the work log, as reduced motion draws them, its verb still visible", () => {
  const css = readFileSync(new URL("../work-log.css", import.meta.url), "utf8");
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce) {\n  .cadrega-timeline-activity-group"));
  const selectors = reduced.slice(reduced.indexOf("{") + 1, reduced.indexOf("{", reduced.indexOf("{") + 1)).split(",").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  expect(selectors.length).toBeGreaterThanOrEqual(11);
  const flat = css.replace(/\s+/g, " ");
  for (const selector of selectors) expect(flat).toContain(`.run-rest ${selector}`);
  expect(flat).toMatch(/\.run-rest \.work-shimmer \{ animation: none; background: none;/);
  expect(flat).toMatch(/\.run-rest \.plan-steps li\[data-state="running"\] \.plan-step-mark \{ animation: none; \}/);
  // The live group's verb keeps a transparent fill for its sweep; at rest it takes its colour back,
  // with more weight than the rule that empties it.
  expect(flat).toContain('.work-turn.run-rest .cadrega-timeline-activity-group[data-timeline-activity-group-live="true"] .work-verb.work-shimmer { -webkit-text-fill-color: currentColor; }');
});

it("cards of the same time are ordered by id, whatever order the records come in", () => {
  const order = (list: Conversation[]) => pillCards({ conversations: list, approvals: [], since: 0, now: 40 }).map((k) => k.c.id);
  const a = chat({ id: "a", updatedAt: 30 }), b = chat({ id: "b", updatedAt: 30 }), c = chat({ id: "c", updatedAt: 30, silent: true });
  expect(order([a, b, c])).toEqual(["a", "b", "c"]);
  expect(order([c, b, a])).toEqual(["a", "b", "c"]);
  expect(order([b, { ...c, silent: undefined }, a])).toEqual(["a", "b", "c"]);
});
