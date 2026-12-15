// GPT-6.2 Sol's reading of prestazioni/silenzio-nucleo at 31c0f032 (27 Nov 2026), review-tests/silenzio-superfici.test.ts,
// copied next to the code as it was proved; only its import paths are rewritten for this folder, and one
// cast goes through `unknown` for the typecheck (the file was untracked there).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Client } from "../../../../packages/client/src";
import type { Approval, Conversation, Push, Transport, Turn } from "../../../../packages/contracts/src";

vi.mock("@numeric-text/react", () => ({ default: ({ value }: { value: string }) => createElement("span", null, value) }));
vi.mock("../Attachments", () => ({ Attachments: () => null }));
vi.mock("../AgentsView", () => ({ useNow: () => 20 }));
vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("../Popover", () => ({ Popover: () => null }));
vi.mock("../AgentAvatar", () => ({ ExecutionMark: () => null, AgentAvatar: () => null, ProcessMark: () => null }));

const { RunFooter } = await import("../TranscriptFlow");

it("rests the glyph and shimmer in an open chat transcript while the elapsed time stays visible", () => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
  const turn = { conversationId: "c1", runId: "r1", startedAt: Date.now() - 9000 } as Turn;
  const record = { id: "c1", state: "running", runId: "r1", silent: true } as Conversation;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  try {
    client.conversations.set([record]);
    const html = renderToStaticMarkup(createElement(RunFooter, { client, turn, view: "detailed" }));
    expect(html).toContain("9s");
    expect(html).toContain('data-run-progress-variant="static"');
    expect(html).not.toContain("work-shimmer");
  } finally {
    client.dispose();
    vi.unstubAllGlobals();
  }
});

const { PillWork } = await import("./PillWork");
const { pillCards } = await import("./pillModel");

it("draws the active run's glyph moving even while a question from a recovered run is shown on its card", () => {
  const parent = { id: "c1", title: "Lavoro", cwd: "/w", provider: "claude", model: "m",
    state: "running", runId: "new", updatedAt: 10 } as Conversation;
  const child = { ...parent, id: "child", runId: "child-run",
    orchestra: { root: parent.id, parent: parent.id, id: "launch" } } as unknown as Conversation;
  const approvals = [{ id: "old-question", title: "Choose", detail: "Which files?", conversationId: parent.id,
    runId: "old", recovery: "new_turn" }] as Approval[];
  const conversations = [parent, child];
  const cards = pillCards({ conversations, approvals, since: 0, now: 20 });
  const card = cards.find((c) => c.c.id === parent.id)!;
  expect(card.kind).toBe("waiting");
  expect(card.started).toHaveLength(1);
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
  client.conversations.set(conversations);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  try {
    const html = renderToStaticMarkup(createElement(PillWork, { client, card, approvals, follow: false, onOpen() {}, meta() {} }));
    expect(html).toContain("data-cadrega-run-progress-glyph");
    expect(html).toContain('aria-label="Running"');
  } finally {
    client.dispose();
    vi.unstubAllGlobals();
  }
});

it("keeps tied pill-card order when only the silence flag changes through the live client", () => {
  const a = { id: "a", title: "a", cwd: "/w", provider: "codex", state: "running", runId: "r", updatedAt: 1 } as Conversation;
  const b = { ...a, id: "b", title: "b" };
  let receive: (push: Push) => void = () => {};
  const client = new Client({
    request: async <T>() => null as T,
    subscribe: (callback) => { receive = callback; return () => {}; },
  } satisfies Transport, () => {});
  const order = () => pillCards({ conversations: client.conversations.get(), approvals: [], since: 0, now: 2 }).map((card) => card.c.id);
  try {
    client.conversations.set([a, b]);
    expect(order()).toEqual(["a", "b"]);
    receive({ type: "events", events: [{ type: "conversation", conversation: { ...b, silent: true }, seq: 5 }] });
    client.drain();
    expect(client.conversations.get().find((c) => c.id === b.id)?.silent).toBe(true);
    expect(order()).toEqual(["a", "b"]);
  } finally { client.dispose(); }
});
