import { afterEach, describe, expect, it, vi } from "vitest";
import { computerMediaSource, HELD, type MediaHold, type MediaNet } from "../media/computerMediaSource";

/**
 * The one client of the Media view of another Computer's chat (media/computerMediaSource.ts,
 * docs/media-studio.md): what it asks, what it binds, and what it learns of the link from its reads.
 */
const image = (id: string) => ({ id, name: `${id}.png`, type: "image/png", size: 1, itemId: `i-${id}`, origin: "user", createdAt: 1 });
const flush = () => new Promise((r) => setTimeout(r, 0));

function net(answers: Array<{ status: number; result?: unknown; error?: unknown } | "none">) {
  const asked: Array<{ chat: string; signal: AbortSignal }> = [];
  const pending: Array<(value: { status: number; result?: unknown; error?: unknown }) => void> = [];
  const n: MediaNet & { asked: typeof asked } = {
    asked,
    list(chat, signal) {
      asked.push({ chat, signal });
      const answer = answers.shift();
      if (answer === undefined) return new Promise((resolve) => pending.push(resolve));
      return answer === "none" ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(answer);
    },
    thumb: (id) => `/attachments/${id}/thumb?token=t`,
  };
  return Object.assign(n, {
    /** Answers a read still waiting: the oldest by default, or the `i`-th of those waiting. */
    release: (value: { status: number; result?: unknown; error?: unknown }, i = 0) => pending.splice(i, 1)[0]!(value),
  });
}

/** The page's hold, a test's: a picture of the size asked, taken from nothing. */
const IMG = {} as HTMLImageElement;
function holding(size = 1000) {
  const taken: number[] = [];
  const hold: MediaHold = {
    capture: async () => (taken.push(size), { size } as Blob),
  };
  return { hold, taken };
}
/** Blob addresses of this page, counted as they are made and let go. */
function blobs() {
  let n = 0;
  const made: string[] = [];
  const revoked: string[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    const url = `blob:held/${++n}`;
    made.push(url);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => void revoked.push(url));
  return { made, revoked };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the one client of another Computer's Media view", () => {
  it("asks only the list of the chat it was made for, newest first", async () => {
    const n = net([]);
    const source = computerMediaSource("c1", n);
    source.read();
    expect(n.asked.map((a) => a.chat)).toEqual(["c1"]);
    n.release({ status: 200, result: [image("a1"), image("a2")] });
    await flush();
    expect(source.view.get()).toEqual({ state: "online", list: [image("a2"), image("a1")] });
  });

  it("the latest read asked wins: one asked during an older one supersedes it, whose answer is not taken (MV2-A3)", async () => {
    const n = net([]);
    const source = computerMediaSource("c1", n);
    source.read();
    source.read();
    expect(n.asked.map((a) => a.chat)).toEqual(["c1", "c1"]);
    expect(n.asked[0]!.signal.aborted).toBe(true);
    expect(n.asked[1]!.signal.aborted).toBe(false);
    // The older answer arrives first: not taken.
    n.release({ status: 200, result: [image("a1")] });
    await flush();
    expect(source.view.get()).toEqual({ state: "online", list: null });
    n.release({ status: 200, result: [image("a1"), image("a2")] });
    await flush();
    expect(source.view.get()).toEqual({ state: "online", list: [image("a2"), image("a1")] });
    // The newer answer arrives first: the older, late, is not taken either (nor its failure).
    source.read();
    source.read();
    n.release({ status: 200, result: [image("a3")] }, 1);
    await flush();
    expect(source.view.get().list).toEqual([image("a3")]);
    n.release({ status: 503 });
    await flush();
    expect(source.view.get()).toEqual({ state: "online", list: [image("a3")] });
  });

  it("binds a thumbnail only for an image of that chat's last list, never a file", async () => {
    const source = computerMediaSource("c1", net([{ status: 200, result: [image("a1")] }]));
    expect(source.source("a1")).toBeUndefined();
    source.read();
    await flush();
    expect(source.source("a1")).toBe("/attachments/a1/thumb?token=t");
    // Another chat's image, or any id it did not list: nothing.
    expect(source.source("b1")).toBeUndefined();
    expect(source.source("../x")).toBeUndefined();
  });

  it("holds a thumbnail once it loaded: shown again it is the page's own picture, the link up or down (MV2-A2)", async () => {
    const { made } = blobs();
    const n = net([{ status: 200, result: [image("a1"), image("a2")] }, "none"]);
    const source = computerMediaSource("c1", n, holding().hold);
    source.read();
    await flush();
    expect(source.source("a1")).toBe("/attachments/a1/thumb?token=t");
    source.loaded("a1", IMG);
    await flush();
    // Held: never its address again, online.
    expect(source.source("a1")).toBe(made[0]);
    source.read();
    await flush();
    expect(source.view.get()).toEqual({ state: "offline", list: [image("a2"), image("a1")] });
    // Offline: the held one is the page's picture; the other is no source at all («non caricata»).
    expect(source.source("a1")).toBe(made[0]);
    expect(source.source("a2")).toBeUndefined();
    expect(n.asked).toHaveLength(2);
  });

  it("a picture held after the offline repaint has the grid drawn again; online it does not (MV3-A1)", async () => {
    blobs();
    let finish!: () => void;
    const slow: MediaHold = { capture: () => new Promise((resolve) => (finish = () => resolve({ size: 10 } as Blob))) };
    const n = net([{ status: 200, result: [image("a1"), image("a2")] }, "none", { status: 200, result: [image("a1"), image("a2")] }]);
    const source = computerMediaSource("c1", n, slow);
    let redraws = 0;
    source.view.subscribe(() => redraws++);
    source.read();
    await flush();
    source.loaded("a1", IMG);
    source.read();
    await flush();
    expect(source.view.get().state).toBe("offline");
    const before = redraws;
    finish();
    await flush();
    expect(redraws).toBe(before + 1);
    expect(source.source("a1")).toMatch(/^blob:/);
    // Online: held quietly, nothing drawn again, nothing asked.
    source.read();
    await flush();
    source.loaded("a2", IMG);
    const online = redraws;
    finish();
    await flush();
    expect(redraws).toBe(online);
    expect(source.source("a2")).toMatch(/^blob:/);
    expect(n.asked).toHaveLength(3);
  });

  it("holds each picture once, and only for an image its list has", async () => {
    blobs();
    const { hold, taken } = holding();
    const source = computerMediaSource("c1", net([{ status: 200, result: [image("a1")] }]), hold);
    source.loaded("a1", IMG);
    source.read();
    await flush();
    source.loaded("b1", IMG);
    source.loaded("a1", IMG);
    source.loaded("a1", IMG);
    await flush();
    source.loaded("a1", IMG);
    expect(taken).toHaveLength(1);
  });

  it("bounded by a count: past it the oldest held goes, asked again online, «non caricata» offline", async () => {
    const { made, revoked } = blobs();
    const many = Array.from({ length: HELD.count + 1 }, (_, i) => image(`m${i}`));
    const source = computerMediaSource("c1", net([{ status: 200, result: many }, "none"]), holding(10).hold);
    source.read();
    await flush();
    for (const m of many) source.loaded(m.id, IMG);
    await flush();
    expect(made).toHaveLength(HELD.count + 1);
    expect(revoked).toEqual([made[0]]);
    expect(source.source("m0")).toBe("/attachments/m0/thumb?token=t");
    expect(source.source("m1")).toBe(made[1]);
    source.read();
    await flush();
    expect(source.source("m0")).toBeUndefined();
    expect(source.source(`m${HELD.count}`)).toBe(made[HELD.count]);
  });

  it("bounded by a size: past it the oldest held goes", async () => {
    const { made, revoked } = blobs();
    const source = computerMediaSource("c1", net([{ status: 200, result: [image("a1"), image("a2"), image("a3")] }]), holding(HELD.bytes / 2 - 1).hold);
    source.read();
    await flush();
    for (const id of ["a1", "a2", "a3"]) {
      source.loaded(id, IMG);
      await flush();
    }
    expect(revoked).toEqual([made[0]]);
    expect(source.source("a1")).toBe("/attachments/a1/thumb?token=t");
    expect(source.source("a3")).toBe(made[2]);
  });

  it("lets a picture go when its image leaves the list, all of them when the chat is gone or the page goes", async () => {
    const { made, revoked } = blobs();
    const source = computerMediaSource(
      "c1",
      net([{ status: 200, result: [image("a1"), image("a2"), image("a3")] }, { status: 200, result: [image("a2"), image("a3")] }, { status: 400, error: "Conversation not found" }]),
      holding().hold,
    );
    source.read();
    await flush();
    for (const id of ["a1", "a2", "a3"]) source.loaded(id, IMG);
    await flush();
    source.read();
    await flush();
    expect(revoked).toEqual([made[0]]);
    source.read();
    await flush();
    expect(revoked.sort()).toEqual([...made].sort());
    const other = computerMediaSource("c2", net([{ status: 200, result: [image("b1")] }]), holding().hold);
    other.read();
    await flush();
    other.loaded("b1", IMG);
    await flush();
    other.dispose();
    expect(revoked).toContain(made[3]);
  });

  it("502, 503, 504 are not reachable; only the core's «no such chat» makes the chat's images go (MV-A3)", async () => {
    for (const status of [502, 503, 504]) {
      const source = computerMediaSource("c1", net([{ status: 200, result: [image("a1")] }, { status }]));
      source.read();
      await flush();
      source.read();
      await flush();
      expect(source.view.get().state, String(status)).toBe("offline");
    }
    const source = computerMediaSource("c1", net([{ status: 200, result: [image("a1")] }, { status: 400, error: "Conversation not found" }]));
    source.read();
    await flush();
    source.read();
    await flush();
    expect(source.view.get()).toEqual({ state: "gone", list: null });
    expect(source.source("a1")).toBeUndefined();
  });

  it("any other refusal of a read, the 422 of an unreadable record included, keeps the grid and says the read failed (MV2-A1)", async () => {
    for (const answer of [
      { status: 422, error: "Cadrega non riesce a leggere il record richiesto: x." },
      { status: 400, error: "Il Computer collegato non riesce ad aprire il suo archivio." },
      { status: 403, error: "Conversation not found" },
    ]) {
      const source = computerMediaSource("c1", net([{ status: 200, result: [image("a1"), image("a2")] }, answer]));
      source.read();
      await flush();
      source.read();
      await flush();
      expect(source.view.get(), String(answer.status)).toEqual({ state: "failed", list: [image("a2"), image("a1")] });
      // That Computer answers: its thumbnails can still be asked.
      expect(source.source("a2")).toBe("/attachments/a2/thumb?token=t");
    }
  });

  it("an answer that is not a list of images is no answer", async () => {
    const source = computerMediaSource("c1", net([{ status: 200, result: { workspace: {} } }]));
    source.read();
    await flush();
    expect(source.view.get()).toEqual({ state: "offline", list: null });
  });

  it("disposed, it asks nothing more, cancels its read and takes no answer", async () => {
    const n = net([]);
    const source = computerMediaSource("c1", n);
    source.read();
    source.dispose();
    expect(n.asked[0]!.signal.aborted).toBe(true);
    n.release({ status: 200, result: [image("a1")] });
    await flush();
    expect(source.view.get()).toEqual({ state: "online", list: null });
    source.read();
    expect(n.asked).toHaveLength(1);
  });

  it("through the page's door: POST /rpc with its token, and nothing else; the token taken from the page's address", async () => {
    const calls: Array<[string, RequestInit]> = [];
    const store = new Map<string, string>();
    vi.stubGlobal("location", { hash: "#tok", pathname: "/", search: "?surface=tab" });
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    vi.stubGlobal("history", { replaceState: vi.fn() });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response(JSON.stringify({ result: [image("a1")] }), { status: 200 });
    });
    const source = computerMediaSource("c1");
    source.read();
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0]!;
    expect(url).toBe("/rpc");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(JSON.parse(String(init.body))).toEqual({ method: "media.list", conversationId: "c1" });
    expect(source.source("a1")).toBe("/attachments/a1/thumb?token=tok");
    expect(store.get("cadrega-local-session")).toBe("tok");
    expect(history.replaceState).toHaveBeenCalledWith(null, "", "/?surface=tab");
  });
});
