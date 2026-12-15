import { afterEach, expect, it, vi } from "vitest";
import { Client, httpTransport } from "./index";
import type { Push } from "@cadrega/contracts";

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: string }) => void;
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  close() {
    this.closed = true;
  }
}
function setup() {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("location", { hash: "", pathname: "/", protocol: "http:", host: "127.0.0.1:4000" });
  vi.stubGlobal("sessionStorage", { getItem: () => "test" });
  const transport = httpTransport(),
    pushes: Push[] = [];
  const dispose = transport.subscribe((p) => pushes.push(p));
  return { transport, pushes, dispose };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("names the paired Computer from the window when its archive fails", () => {
  vi.stubGlobal("cadregaDesktop", { computer: "Mac mini" });
  const { pushes, dispose } = setup();
  FakeSocket.all[0]!.onmessage!({ data: JSON.stringify({ type: "reset", error: "remote diagnosis" }) });
  expect(pushes).toEqual([{ type: "reset", error: "Mac mini non riesce ad aprire il suo archivio." }]);
  dispose();
});
it("recovers a late first open after the readiness deadline, then accepts the same watch", async () => {
  const { transport, pushes, dispose } = setup();
  const ready = transport.watch!("c");
  const rejected = expect(ready).rejects.toThrow("timed out");
  await vi.advanceTimersByTimeAsync(10001);
  await rejected;
  const current = FakeSocket.all.at(-1)!;
  current.onopen!();
  expect(pushes).toEqual([{ type: "reset" }]);
  await expect(transport.watch!("c")).resolves.toBeUndefined();
  // Dropped, the connection opens again; the snapshot comes on its open.
  current.onclose!();
  await vi.advanceTimersByTimeAsync(250);
  const again = FakeSocket.all.at(-1)!;
  expect(again).not.toBe(current);
  expect(again.url).toBe(current.url);
  expect(pushes).toHaveLength(1);
  again.onopen!();
  expect(pushes).toHaveLength(2);
  again.onclose!();
  dispose();
  expect(vi.getTimerCount()).toBe(0);
  expect(again.closed).toBe(true);
});
it("reads the live events from the page's own host, over a WebSocket", () => {
  const { dispose } = setup();
  expect(FakeSocket.all[0]!.url).toMatch(/^ws:\/\/127\.0\.0\.1:4000\/events\?token=test&conversationId=&client=/);
  dispose();
});
it("ignores replaced connections and clears their pending readiness timers", async () => {
  const { transport, pushes, dispose } = setup();
  const old = FakeSocket.all[0]!;
  const ready = transport.watch!("new");
  old.onopen!();
  old.onmessage!({ data: JSON.stringify({ type: "reset" }) });
  expect(pushes).toEqual([]);
  FakeSocket.all.at(-1)!.onopen!();
  await ready;
  dispose();
  FakeSocket.all.at(-1)!.onopen!();
  expect(pushes).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

it("lets a newer chat replace pending readiness without hiding a current connection failure", async () => {
  const { transport, dispose } = setup();
  vi.stubGlobal("fetch", vi.fn(async () =>
    Response.json({ result: { items: [], before: null, after: null } }),
  ));
  const client = new Client(transport, () => {});
  try {
    const first = client.select("first");
    const second = client.select("second");
    await expect(first).resolves.toBeUndefined();
    FakeSocket.all.at(-1)!.onopen!();
    await second;
    expect(client.error.get()).toBeNull();
    const failed = expect(client.select("unavailable")).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(10001);
    await failed;
  } finally {
    client.dispose();
    dispose();
  }
});

// A window on another Computer reads each board and widget with a capability for that resource of
// that element, signed with its own token, never the core's asset key (contracts/src/read-capability.ts).
it("signs each board's and widget's URL for that resource where the core says the boards are read at the client, and leaves the key as given elsewhere", async () => {
  const { readCapability: sign, describeResource } = await import("@cadrega/contracts");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const readCapability = (secret: string, element: any, route: any, params: Record<string, string>, asked: Record<string, string> = {}) => sign(secret, describeResource(element, route, params, asked)!);
  vi.stubGlobal("location", { hash: "", pathname: "/", protocol: "http:", host: "127.0.0.1:4000" });
  vi.stubGlobal("sessionStorage", { getItem: () => "the-secret" });
  let answer: unknown = { key: "k".repeat(64) };
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ result: answer }) })));
  const transport = httpTransport();
  const canvas = "00000000-0000-0000-0000-000000000000";
  // This Mac's own core: its key, as before.
  expect(await transport.request({ method: "canvas.access" })).toEqual({ key: "k".repeat(64) });
  expect(transport.canvasAssetURL!(canvas, "one.html", "k".repeat(64))).toBe(`/canvas/${canvas}/assets/one.html?key=${"k".repeat(64)}`);
  // Another Computer's: a mark, then a capability per resource.
  answer = { key: null, atClient: true };
  const { key } = await transport.request<{ key: string }>({ method: "canvas.access" });
  expect(key).toBe("at-client");
  const board = { kind: "board" as const, canvas, board: "one.html" };
  expect(transport.canvasAssetURL!(canvas, "one.html", key)).toBe(`/canvas/${canvas}/assets/one.html?key=${readCapability("the-secret", board, "canvas.assets", { id: canvas, name: "one.html" })}`);
  expect(transport.canvasPreviewURL!(canvas, "p.png", key, "one.html")).toBe(`/canvas/${canvas}/previews/p.png?key=${readCapability("the-secret", board, "canvas.previews", { id: canvas, name: "p.png" })}`);
  expect(transport.canvasPosterURL!(canvas, "s.jpg", key, "one.html")).toBe(`/canvas/${canvas}/posters/s.jpg?key=${readCapability("the-secret", board, "canvas.posters", { id: canvas, name: "s.jpg" })}`);
  const sha = "a".repeat(64);
  expect(transport.widgetURL!(`${sha}.html`, key)).toBe(`/widgets/${sha}.html?key=${readCapability("the-secret", { kind: "widget", sha256: sha }, "widgets.page", { name: `${sha}.html` })}`);
  expect(transport.widgetURL!("posters/x.jpg", key, sha)).toBe(`/widgets/posters/x.jpg?key=${readCapability("the-secret", { kind: "widget", sha256: sha }, "widgets.poster", { name: "x.jpg" })}`);
  expect(transport.widgetURL!("stream/item-1", key)).toBe(`/widgets/stream/item-1?key=${readCapability("the-secret", { kind: "stream", item: "item-1" }, "widgets.stream", { name: "item-1" })}`);
  // No URL carries the token itself.
  expect(transport.canvasAssetURL!(canvas, "one.html", key)).not.toContain("the-secret");
});

// Delivery 2: a refusal of a Computer's folder rule (contracts folders.ts: HTTP 403, `{error, folder:
// {code}}`) keeps its code on the error, so a launcher's send says it as a certain refusal.
it("keeps a folder refusal's code on the error, with its status and that Computer's words", async () => {
  vi.stubGlobal("location", { hash: "", pathname: "/", protocol: "http:", host: "127.0.0.1:4000" });
  vi.stubGlobal("sessionStorage", { getItem: () => "test" });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 403, json: async () => ({ error: "La cartella non c'è più.", folder: { code: "missing" } }) })));
  const transport = httpTransport();
  const error = await transport.request({ method: "folders.list", path: "/x" }).catch((e: unknown) => e);
  expect(error).toMatchObject({ message: "La cartella non c'è più.", status: 403, folder: { code: "missing" } });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: "No." }) })));
  const plain = await transport.request({ method: "folders.list", path: "/x" }).catch((e: unknown) => e);
  expect(plain).toMatchObject({ message: "No.", status: 400 });
  expect(plain).not.toHaveProperty("folder");
});
