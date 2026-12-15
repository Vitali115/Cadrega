import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import { delegationRow, type Delegation, type DelegationRow, type ExecutionSummary, type QueuedMessage, type Conversation } from "@cadrega/contracts";

vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("../orchestraChats", async (original) => ({
  ...(await original<typeof import("../orchestraChats")>()),
  useOrchestraTree: () => ({ reload() {} }),
}));
vi.mock("../OrchestraRows", async (original) => ({
  ...(await original<typeof import("../OrchestraRows")>()),
  OrchestraHead: () => null,
  ForYou: () => null,
}));
import { ActivityChats } from "../ActivityChats";
import { ActivityDelegations } from "../ActivityDelegations";
import { createDelegationObserver, stopAllWorkOut, type DelegationObserverSnapshot } from "../delegations";
import { SteeringQueue } from "../SteeringQueue";

const parent = "ask-verification";
const mini = "K".repeat(43);
const studio = "S".repeat(43);
const id = "00112233-4455-4677-8899-aabbccddeeff";
const id2 = "11112233-4455-4677-8899-aabbccddeeff";
const since = 1_700_000_000_000;
const row = (patch: Partial<DelegationRow> = {}): DelegationRow => ({
  delegationId: id, targetPin: mini, targetName: "Mac mini", phase: "working",
  since, createdAt: since, delivered: false, reach: "reachable", jobChatId: "job-same",
  stopSubject: { kind: "job", parent, delegationId: id, phase: "working", since },
  ...patch,
});
const newClient = (request = vi.fn(async (_request: Record<string, unknown>): Promise<unknown> => ({}))) =>
  ({ request, connected: new Cell(true), conversations: new Cell([]), error: new Cell(null) } as unknown as Client);
const card = (...rows: DelegationRow[]) => renderToStaticMarkup(createElement(ActivityDelegations, { rows, owner: parent, client: newClient() }));
const anchor = (html: string) => html.match(/data-arm="(stop-all:[^"]+)"/)?.[1];
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

it("does not show a previous turn's account receipt while the delegation is working again", () => {
  const continued = {
    id, target: { pin: mini, name: "Mac mini" }, jobChatId: "job-same",
    phase: "working", since, createdAt: since, deliveredSeq: 1, lastSeq: 1,
    usage: { tokens: 4200, cost: 0.12 },
  } as Delegation;
  const drawn = delegationRow(parent, continued, { state: "reachable", since });
  expect(drawn.delivered).toBe(false);
  expect(card(drawn)).not.toContain("account di Mac mini");
});

it("keeps the refusal words when the Computer stopped the job before it started", () => {
  expect(card(row({ phase: "stopped", refusal: "stopped", jobChatId: undefined, stopSubject: undefined })))
    .toContain("Fermato prima che partisse su Mac mini");
});

it("shows since when the Computer is away even for the retained done row", () => {
  expect(card(row({ phase: "done", reach: "unreachable", lastHeardAt: since, delivered: true, stopSubject: undefined })))
    .toMatch(/Mac mini non raggiungibile (da|dalle)/);
});

it("reads again until it reaches an announced revision jump when the first reread is older", async () => {
  const pushes = new Set<(push: Record<string, unknown>) => void>();
  const requests = [7, 8, 10];
  const request = vi.fn(async (_request: Record<string, unknown>) => ({ revision: requests.shift(), rows: [row()] }));
  const client = Object.assign(newClient(request), { pushes });
  const snapshots: DelegationObserverSnapshot[] = [];
  const observe = createDelegationObserver(client, parent, (state) => snapshots.push(state));
  try {
    await flush();
    for (const push of pushes) push({ type: "delegation.changed", conversationId: parent, revision: 10 });
    await flush();
    expect(snapshots.at(-1)?.revision).toBe(10);
  } finally {
    observe.dispose();
  }
});

it("retains no delegation reads while the activity visit is parked", async () => {
  const pushes = new Set<(push: Record<string, unknown>) => void>();
  const request = vi.fn(async (_request: Record<string, unknown>) => ({ revision: 3, rows: [row()] }));
  const client = Object.assign(newClient(request), { pushes });
  const observe = createDelegationObserver(client, parent, () => {}, { parked: true });
  try {
    for (const push of pushes) push({ type: "delegation.changed", conversationId: parent, revision: 3 });
    await flush();
    expect(request).not.toHaveBeenCalled();
  } finally {
    observe.dispose();
  }
});

it("bulk-stop's arming subject changes when the same Orchestra row has a new run", () => {
  const render = (runId: string) => renderToStaticMarkup(createElement(ActivityDelegations, {
    client: newClient(), owner: parent, rows: [row()],
    startedChats: [{ id: "child", stop: { kind: "run", parent, runId } }],
  }));
  expect(anchor(render("first-run"))).toBeTruthy();
  expect(anchor(render("first-run"))).not.toBe(anchor(render("second-run")));
});

it("bulk-stop names the Orchestra row under a closed fold in what it arms", () => {
  const chats = [{
    id: "execution", conversationId: parent, kind: "chat", status: "running", startSeq: 1,
    chat: { id: "folded-child", title: "Lavoro nascosto", status: "running", stop: { kind: "run", parent, runId: "folded-run" } },
  }] as unknown as ExecutionSummary[];
  const html = renderToStaticMarkup(createElement(ActivityChats, { ownerId: parent, client: newClient(), chats, delegations: [row()] }));
  expect(html).toContain("Affidato a Mac mini");
  expect(html).not.toContain("Lavoro nascosto");
  expect(anchor(html)).toContain("folded-child");
  expect(anchor(html)).toContain("folded-run");
});

it("bulk-stop uses only per-row commands even when an older Orchestra row has no subject", async () => {
  const request = vi.fn(async (_request: Record<string, unknown>) => ({ stop: "asked" }));
  await stopAllWorkOut(newClient(request), parent, { startedChats: [{ id: "old-child" }], delegations: [row()], fallbackLocalStopAll: true });
  expect(request.mock.calls.map(([command]) => command)).toEqual([
    { method: "delegation.stop", conversationId: parent, subject: row().stopSubject },
  ]);
});

it("bulk-stop keeps outcomes separate for two different pins with the same Computer name", async () => {
  const request = vi.fn(async (_request: Record<string, unknown>) => ({ stop: "asked" }));
  const other = row({ targetPin: studio, delegationId: id2, reach: "unreachable", stopSubject: { ...row().stopSubject!, delegationId: id2 } });
  const report = await stopAllWorkOut(newClient(request), parent, { startedChats: [], delegations: [row(), other] });
  expect(report.outcomes.map(({ asked, unconfirmed }) => [asked, unconfirmed])).toEqual([[1, 0], [0, 1]]);
});

it("the unpaired Mac's local-only queued reference is shown once as before", () => {
  const message = { id: "q1", conversationId: parent, state: "queued", text: "", attachments: [], chats: [{ id: "local", title: "Analisi locale" }], selection: {} } as unknown as QueuedMessage;
  const html = renderToStaticMarkup(createElement(SteeringQueue, {
    messages: [message], conversation: { id: parent } as Conversation, client: newClient(), onEdit() {},
  }));
  expect(html.match(/>Analisi locale</g)).toHaveLength(1);
});

it("bulk-stop does not report a failed fallback request as an arresto richiesto", async () => {
  const request = vi.fn(async (command: Record<string, unknown>) => {
    if (command.method === "orchestra.stop") throw new Error("Core refused the stop.");
    return { stop: "asked" };
  });
  const report = await stopAllWorkOut(newClient(request), parent, {
    startedChats: [{ id: "old-child" }], delegations: [row()], fallbackLocalStopAll: true,
  });
  expect(report.summary).not.toContain("questo Mac: arresto richiesto");
});
