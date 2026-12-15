import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
vi.mock("./check-shield", async (original) => ({ ...(await original<typeof import("./check-shield")>()), neutralizeCheck: () => true }));
import { ShellHost } from "./shell-host";
import { DelegationObservation } from "./delegation-observe";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function composer() {
  const host = Object.create(ShellHost.prototype);
  const sent: Record<string, unknown>[] = [];
  const surface = {
    id: "composer#4", turn: 1, seq: 5, epoch: 1, confirmed: "A",
    context: { composer: { front: "A", keyboard: "A", bandGeneration: 12 } },
    watching: undefined as object | undefined,
    contents: { isDestroyed: () => false, getZoomFactor: () => 1, send() {} },
  };
  Object.assign(host, { surfaces: new Map([[surface.id, surface]]), say: (m: Record<string, unknown>) => sent.push(m), warn() {} });
  const band = (id: string, generation: number) => {
    surface.context.composer = { front: id, keyboard: id, bandGeneration: generation };
    surface.confirmed = id;
  };
  return { host, sent, surface, band };
}

it("does not publish a named edit's late surface.dropped across A to B to A", async () => {
  const { host, sent, surface, band } = composer();
  const refused = deferred<string>();
  host.isolated = () => refused.promise;
  const editing = host.named(surface, 'text "x"', "A", "insert", { chat: "A", band: 12, text: "x" });
  band("B", 13);
  band("A", 14);
  refused.resolve("refused");
  await editing;
  expect(sent).toEqual([]);
});

it("does not publish a rejected Return's old drop readdressed to the new A band", async () => {
  const { host, sent, surface, band } = composer();
  const expected = host.expectReturn(surface, "A", 1, undefined, undefined, 12);
  host.returnWord(surface, { kind: "expecting", ticket: 1 });
  const tag = await expected;
  expect(tag).toBeTypeOf("number");
  band("B", 13);
  band("A", 14);
  host.returnWord(surface, { kind: "seen", tag, chat: "A", passed: false, why: "band changed" });
  expect(sent).toEqual([]);
});

it("reads back the new band's first field when a stale watch consumed its version", async () => {
  const { host, sent, surface, band } = composer();
  const field = { caret: [1, 2, 3, 4] };
  const next = deferred<unknown>();
  const seen: string[] = [];
  host.isolated = (_s: unknown, code: string) => {
    seen.push(code);
    if (seen.length === 1) return next.promise;
    if (seen.length > 2) surface.watching = undefined;
    return Promise.resolve([7, field, "A", 14]);
  };
  const watching = host.watch(surface);
  band("B", 13);
  band("A", 14);
  next.resolve([7, field, "A", 14]);
  await watching;
  expect(sent).toEqual([{ type: "surface.field", id: surface.id, seq: 5, field, chat: "A", bandGeneration: 14 }]);
});

it("suppresses the read started unbanded when it completes on a new band", async () => {
  const { host, sent, surface, band } = composer();
  Object.assign(surface.context.composer, { bandGeneration: undefined });
  const next = deferred<unknown>();
  let reads = 0;
  host.isolated = () => {
    if (++reads === 1) return next.promise;
    surface.watching = undefined;
    return Promise.resolve([7, null, "A", 12]);
  };
  const watching = host.watch(surface);
  band("A", 12);
  next.resolve([7, null, "A", 12]);
  await watching;
  expect(sent).toEqual([]);
});

it("rereads after a push received during a delegation snapshot that gets a transient refusal", async () => {
  const first = deferred<{ ok: false; status: number }>();
  let push!: (p: Record<string, unknown>) => void;
  const request = vi.fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ ok: true, result: { revision: 8, rows: [] } });
  const sent: unknown[] = [];
  const observer = new DelegationObservation({ request, events: (events) => { push = events.push; return () => {}; } }, (message) => sent.push(message));
  try {
    observer.observe("A", 1);
    push({ type: "delegation.changed", conversationId: "A", revision: 8 });
    first.resolve({ ok: false, status: 503 });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(sent).toEqual([{ type: "delegation.rows", owner: "A", watch: 1, revision: 8, rows: [] }]);
  } finally {
    observer.dispose();
  }
});

it("stops the delegation event subscription when the ShellHost socket ends", async () => {
  const { host } = composer();
  const socket = new PassThrough();
  const stopped = vi.fn();
  host.unsaved = { shellDisconnected: vi.fn() };
  host.sheetLifetime = new AbortController();
  host.remote = {};
  host.delegationObservation = new DelegationObservation({
    request: async () => ({ ok: true, result: { revision: 1, rows: [] } }),
    events: () => stopped,
  }, () => {});
  host.delegationObservation.observe("A", 1);
  const closed = deferred<void>();
  try {
    await host.connect("unused", () => closed.resolve(), socket);
    socket.destroy();
    await closed.promise;
    expect(stopped).toHaveBeenCalledOnce();
  } finally {
    socket.destroy();
    host.delegationObservation.dispose();
  }
});

it("A to B to A reports only the last visit, independently of another Computer's watch", async () => {
  const calls: Array<{ owner: unknown; answer: ReturnType<typeof deferred<{ ok: true; result: { revision: number; rows: [] } }>> }> = [];
  const messages: unknown[] = [];
  const observation = () => new DelegationObservation({
    request: (command) => {
      const answer = deferred<{ ok: true; result: { revision: number; rows: [] } }>();
      calls.push({ owner: command.conversationId, answer });
      return answer.promise;
    },
    events: () => () => {},
  }, (message) => messages.push(message));
  const ourHelper = observation(), pairedHelper = observation();
  try {
    ourHelper.observe("A", 1);
    pairedHelper.observe("A", 11);
    ourHelper.observe("B", 2);
    ourHelper.observe("A", 3);
    expect(calls.map(({ owner }) => owner)).toEqual(["A", "A", "B", "A"]);
    for (const [index, revision] of [[0, 14], [2, 15], [1, 16], [3, 17]]) {
      calls[index]!.answer.resolve({ ok: true, result: { revision, rows: [] } });
    }
    await Promise.resolve();
    expect(messages).toEqual([
      { type: "delegation.rows", owner: "A", watch: 11, revision: 16, rows: [] },
      { type: "delegation.rows", owner: "A", watch: 3, revision: 17, rows: [] },
    ]);
  } finally {
    ourHelper.dispose();
    pairedHelper.dispose();
  }
});
