import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { closed, LATE, message, opened, tagsOf, upgrade, woken, type Peer, type Place } from "./hub";
import { sendBounded, startNodeRelay } from "./node";
import { LIMITS, MAX_FRAME, PING, randomId, type Attachment, type Match } from "./protocol";

/**
 * The relay's bounds (LIMITS in protocol.ts), each held by a test, and GPT-6.2 Astra's proofs of the
 * Worker and the hub at 0bf1eaa9 (review-tests/bounds.review.test.ts and relay.review.test.ts: N7,
 * P1, N8, N10), kept here. Adapted: N10's fixture finds sockets by their tags, as both homes now do
 * (`Place.peers(tag)`); N8 awaits `closed`, which is now asynchronous in both homes.
 */

/** A place as the homes give it: sockets found by tag, storage, one alarm, a clock the test moves. */
function fixture(start = Date.now()) {
  const peers: Peer[] = [];
  // Tags indexed when a socket comes, as both homes do: a lookup reads no socket's state.
  const tagged = new Map<Peer, string[]>();
  const stored = new Map<string, string>();
  const state = { now: start, alarm: 0, reads: 0 };
  const place: Place = {
    peers: (tag) => (tag === undefined ? [...peers] : peers.filter((p) => tagged.get(p)?.includes(tag))),
    get: async (field) => stored.get(field),
    put: async (field, value) => void stored.set(field, value),
    forget: async () => stored.clear(),
    alarm: async (at) => void (state.alarm = at ?? 0),
    now: () => state.now,
  };
  const socket = (attachment: Attachment) => {
    const sent: unknown[] = [];
    let closedWith: number | undefined;
    let tags: string[] | undefined;
    const peer: Peer & { sent: unknown[]; closedWith?: number } = {
      get attachment() {
        state.reads++;
        return attachment;
      },
      setAttachment: (next) => void (attachment = next),
      send: (data) => void sent.push(data),
      close: (code) => void (closedWith = code),
      sent,
      get closedWith() {
        return closedWith;
      },
    };
    tags = tagsOf(attachment);
    tagged.set(peer, tags);
    peers.push(peer);
    return peer;
  };
  return { place, peers, stored, state, socket, tagged };
}
const room = "r".repeat(43);
const match = (route: Match["route"], conn?: string): Match => ({ route, path: "/", socket: true, place: { kind: "room", id: room }, ...(conn ? { conn } : {}) });

describe("the relay's bounds", () => {
  it("frame: a message larger than LIMITS.frame closes its socket", async () => {
    const { place, socket } = fixture();
    const peer = socket({ id: "a", role: "accept", conn: "c".repeat(22) });
    await message(place, peer, new Uint8Array(MAX_FRAME + 1));
    expect(peer.closedWith).toBe(4002);
    expect(LIMITS.frame.value).toBe(MAX_FRAME);
  });

  it("sockets: a room holds at most LIMITS.sockets at once", async () => {
    const { place, socket } = fixture();
    for (let i = 0; i < LIMITS.sockets.value; i++) socket({ id: `s${i}`, role: "accept", conn: randomId(16) });
    expect(await upgrade(place, match("room.connect"))).toMatchObject({ status: 503 });
  });

  it("waiting: at most LIMITS.waiting sockets of a room wait, and a joined one is not counted", async () => {
    const { place, socket, state } = fixture();
    for (let i = 0; i < LIMITS.waiting.value; i++) socket({ id: `w${i}`, role: "window", room, conn: randomId(16), stage: "entering", until: state.now + 1000 });
    socket({ id: "joined", role: "window", room, conn: randomId(16), stage: "joined" });
    expect(await upgrade(place, match("room.connect"))).toMatchObject({ status: 503 });
    expect(await upgrade(place, match("room.host"))).toMatchObject({ status: 503 });
    // One whose wait is over does not hold a place.
    state.now += 1001;
    expect(await upgrade(place, match("room.connect"))).toHaveProperty("attachment");
  });

  it("waitMs: a socket that waits longer than LIMITS.waitMs is closed by the room's alarm", async () => {
    const { place, socket, state } = fixture();
    const answer = await upgrade(place, match("room.connect"));
    if (!("attachment" in answer)) throw new Error("refused");
    expect(answer.attachment.until).toBe(state.now + LIMITS.waitMs.value);
    const peer = socket(answer.attachment);
    await opened(place, peer);
    expect(state.alarm).toBe(state.now + LIMITS.waitMs.value);
    state.now = state.alarm;
    await woken(place);
    expect(peer.closedWith).toBe(LATE);
  });

  it("queue: the Node relay closes a socket whose reader has left LIMITS.queue untaken, and sends nothing more", () => {
    const close = vi.fn();
    const send = vi.fn();
    sendBounded({ readyState: 1, OPEN: 1, bufferedAmount: LIMITS.queue.value, send, close } as never, new Uint8Array(1));
    expect(send).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith(4002, expect.any(String));
    sendBounded({ readyState: 1, OPEN: 1, bufferedAmount: 0, send, close } as never, new Uint8Array(1));
    expect(send).toHaveBeenCalledOnce();
  });

  it("a place with nothing left to wait for and no room kept is forgotten whole (on Cloudflare: its object ceases to exist)", async () => {
    // A pairing: while its two ends are there it waits for its deadline; once both went, forgotten.
    const pairing = fixture();
    let forgotten = 0;
    pairing.place.forget = async () => void (forgotten++, pairing.stored.clear());
    const host = await upgrade(pairing.place, { route: "pairing.host", path: "/", socket: true, place: { kind: "pairing", id: room } });
    if (!("attachment" in host)) throw new Error("refused");
    const offered = pairing.socket(host.attachment);
    await opened(pairing.place, offered);
    expect(pairing.state.alarm).toBe(host.attachment.until);
    const before = forgotten;
    await closed(pairing.place, offered);
    expect({ forgotten: forgotten - before, alarm: pairing.state.alarm }).toEqual({ forgotten: 1, alarm: 0 });
    // A room with its key and its 90 days: kept, whatever goes.
    const kept = fixture();
    kept.place.forget = async () => void (forgotten++, kept.stored.clear());
    kept.stored.set("key", "fixture");
    kept.stored.set("wake", String(kept.state.now + LIMITS.roomIdleMs.value));
    const window = kept.socket({ id: "w", role: "window", room, conn: randomId(16), stage: "entering", until: kept.state.now + 1000 });
    const was = forgotten;
    await closed(kept.place, window);
    expect({ forgotten: forgotten - was, key: kept.stored.get("key") }).toEqual({ forgotten: 0, key: "fixture" });
  });

  it("every bound is stated with what it limits", () => {
    for (const [name, limit] of Object.entries(LIMITS)) {
      expect(Number.isSafeInteger(limit.value) && limit.value > 0, name).toBe(true);
      expect(limit.what.length, name).toBeGreaterThan(20);
    }
  });
});

describe("Astra's proofs of the Worker and the hub", () => {
  function deployed() {
    const text = readFileSync(new URL("../deploy/worker.js", import.meta.url), "utf8");
    const module = text.replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}").replace(/export \{\s*Place,\s*PushGateway,\s*worker_default as default\s*\};/, "globalThis.entry = worker_default;");
    const sandbox = { URL, Request, Response, TextEncoder, Date, entry: undefined as any };
    runInNewContext(module, sandbox);
    return sandbox;
  }

  it("N7 the shipped module with a missing EU binding does not allocate an unrestricted object", async () => {
    const sandbox = deployed();
    const named = vi.fn((name: string) => name);
    const env = { PLACES: { idFromName: named, get: () => ({ fetch: () => new Response("fixture") }) } };
    const answer = await Promise.resolve(sandbox.entry.fetch(new Request("https://relay.invalid/v1/health"), env)).catch(() => undefined);
    expect(named).not.toHaveBeenCalled();
    expect(answer?.status).toBe(500);
  });

  it("P1 only the routing facts are passed from the edge to the room object", async () => {
    const sandbox = deployed();
    let received: Request | undefined;
    const eu = { idFromName: (name: string) => name, get: () => ({ fetch: (req: Request) => ((received = req), new Response("fixture")) }) };
    const env = { PLACES: { jurisdiction: () => eu }, JURISDICTION: "eu" };
    await sandbox.entry.fetch(new Request("https://relay.invalid/v1/health", { headers: { "X-Review-Marker": "fixture" } }), env);
    expect(received).toBeDefined();
    expect(received!.headers.has("x-review-marker")).toBe(false);
    // And a socket's request carries the upgrade and nothing else.
    await sandbox.entry.fetch(new Request(`https://relay.invalid/v1/rooms/${room}/host`, { headers: { upgrade: "websocket", "User-Agent": "someone", Cookie: "x=1" } }), env);
    expect([...received!.headers.keys()]).toEqual(["upgrade"]);
    expect(new URL(received!.url).pathname).toBe(`/v1/rooms/${room}/host`);
  });

  it("N8 a Computer that just disconnected does not lose its room after a single day offline", async () => {
    const { place, peers, stored, state } = fixture();
    const { signAuth } = await import("../../../packages/connect/src/room");
    const { makeRoom } = await import("../../../packages/connect/src/room-rig");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const keys = await makeRoom(mkdtempSync(join(tmpdir(), "case-")), "wss://relay.invalid");
    const start = state.now;
    const day = 86_400_000;
    const result = await upgrade(place, { route: "room.host", path: "/", socket: true, place: { kind: "room", id: keys.room } });
    if (!("attachment" in result)) throw Error("normal host was not admitted");
    let report: { t: string; nonce?: string } | undefined;
    let attachment = result.attachment;
    const host: Peer = { get attachment() { return attachment; }, setAttachment(a) { attachment = a; }, send(msg) { report = JSON.parse(String(msg)); }, close() {} };
    peers.push(host);
    await opened(place, host);
    await message(place, host, JSON.stringify({ t: "auth", key: keys.publicKey, sig: signAuth(keys, report!.nonce!) }));
    expect(report?.t).toBe("ready");
    expect(state.alarm).toBe(start + LIMITS.roomIdleMs.value);
    state.now = start + LIMITS.roomIdleMs.value - day;
    await closed(place, host);
    peers.length = 0;
    if (state.alarm <= state.now + day) {
      state.now = state.alarm;
      await woken(place);
    }
    expect(stored.has("key")).toBe(true);
    // And 90 days after it went, the room is forgotten.
    state.now = state.alarm;
    await woken(place);
    expect(stored.has("key")).toBe(false);
  });

  it("N10 forwarding a single byte to a known peer has constant metadata cost as idle peers increase", async () => {
    async function reads(idle: number) {
      const { place, socket, state } = fixture();
      const source = socket({ id: "window", role: "window", conn: "f".repeat(22), stage: "joined" });
      const dest = socket({ id: "computer", role: "accept", conn: "f".repeat(22) });
      for (let id = 0; id < idle; id++) socket({ id: `i${id}`, role: "window", conn: randomId(16), stage: "entering" });
      state.reads = 0;
      await message(place, source, new Uint8Array(1));
      expect(dest.sent).toHaveLength(1);
      return state.reads;
    }
    expect(await reads(12)).toBe(await reads(0));
  });

  it("the keep-alive is answered and costs no lookup", async () => {
    const { place, socket, state } = fixture();
    const host = socket({ id: "h", role: "host", room, authed: true });
    state.reads = 0;
    await message(place, host, PING);
    expect(host.sent).toEqual(['{"t":"pong"}']);
    expect(state.reads).toBe(0);
  });
});

describe("the Node relay's heartbeat (Astra's N1)", () => {
  it("N1 a healthy Node socket is probed before being declared dead", async () => {
    let heartbeat: (() => void) | undefined;
    const original = globalThis.setInterval;
    vi.spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void, ms: number, ...args: unknown[]) => {
      if (ms === 30000) heartbeat = callback;
      return original(callback, ms, ...args);
    }) as typeof setInterval);
    const home = await startNodeRelay({ listen: "127.0.0.1:0" });
    try {
      const ws = new WebSocket(`${home.url}/v1/rooms/${room}/host`);
      const received: string[] = [];
      ws.addEventListener("message", (e) => received.push(String(e.data)));
      await vi.waitFor(() => expect(received.length).toBeGreaterThan(0));
      expect(heartbeat).toBeTypeOf("function");
      heartbeat!();
      await new Promise((r) => setTimeout(r, 80));
      expect(ws.readyState).toBe(WebSocket.OPEN);
      // A second beat with the pong answered keeps it too; a socket that never answers would go.
      heartbeat!();
      await new Promise((r) => setTimeout(r, 80));
      expect(ws.readyState).toBe(WebSocket.OPEN);
      ws.close();
    } finally {
      vi.restoreAllMocks();
      await home.close();
    }
  });
});

/**
 * GPT-6.2 Astra's second reading, the hub's cases (review-tests/second-hub.test.ts: B1, B2, B3, B4,
 * B6), as written, with her own fixture (renamed beside this file's). B4 holds as written again
 * since the fourth reading's A5: a socket being closed still holds its place until it is gone.
 */
describe("Astra's second reading of the hub", () => {
const room2="r".repeat(43);
const match2=(route:Match["route"]):Match=>({route, path:"/",socket:true,place:{kind:route.startsWith("pairing")?"pairing":"room",id:room2}});
function fixtureB() {
 const peers:Peer[]=[];
 const clock={now:1000,alarm:0};
 const store=new Map<string,string>();
 const place:Place={peers:tag=>peers.filter(p=>!tag || tagsOf(p.attachment).includes(tag)), now:()=>clock.now,
  alarm:async t=>{clock.alarm=t??0;},get:async k=>store.get(k),put:async(k,v)=>{store.set(k,v);},forget:async()=>{store.clear();}};
 const add=(a:Attachment)=>{
   const close=vi.fn(),send=vi.fn();
   const p={get attachment(){return a;},setAttachment(next:Attachment){a=next;},send,close};
   peers.push(p);return p;
 };
 async function admit(route:Match["route"]) {
   const res=await upgrade(place,match2(route));if("status" in res)throw Error(String(res.status));
   const p=add(res.attachment);await opened(place,p);return p;
 }
 return {peers,clock,place,add,admit,store};
}
it("B1 a new arrival cannot postpone an already due alarm",async()=>{
 const f=fixtureB();const first=await f.admit("room.connect");const due=f.clock.alarm;
 f.clock.now=due+1;
 await f.admit("room.connect");
 expect(first.close.mock.calls.length>0 || f.clock.alarm<=f.clock.now).toBe(true);
});
it("B2 the normal staggered deadlines close just the sockets due",async()=>{
 const f=fixtureB();const first=await f.admit("room.connect");const due=f.clock.alarm;
 f.clock.now++;const second=await f.admit("room.connect");expect(f.clock.alarm).toBe(due);
 f.clock.now=due;await woken(f.place);
 expect(first.close).toHaveBeenCalledWith(4008,expect.any(String));expect(second.close).not.toHaveBeenCalled();
 expect(f.clock.alarm).toBe(due+1);f.clock.now++;await woken(f.place);expect(second.close).toHaveBeenCalled();
});
it("B3 at the pairing deadline the code has expired",async()=>{
 const f=fixtureB();const host=await f.admit("pairing.host");
 f.clock.now=host.attachment.until!-1;
 expect(await upgrade(f.place,match2("pairing.client"))).toHaveProperty("attachment");
 f.clock.now++;expect(await upgrade(f.place,match2("pairing.client"))).toHaveProperty("status",404);
});
it("B4 frame, slots, pending slots, idle retention, Node transmit queue at their boundaries",async()=>{
 const f=fixtureB();
 const n=LIMITS.frame.value; const win=f.add({id:"w",role:"window",stage:"joined",conn:"x"});
 const partner=f.add({id:"p",role:"accept",conn:"x"});
 await message(f.place,win,new Uint8Array(n));expect(partner.send).toHaveBeenCalledOnce();
 await message(f.place,win,new Uint8Array(n+1));expect(win.close).toHaveBeenCalledOnce();
 while(f.peers.length<LIMITS.sockets.value-1)f.add({id:"other"+f.peers.length,role:"accept",conn:"z"});
 await f.admit("room.host");expect(f.peers.length).toBe(LIMITS.sockets.value);
 expect(await upgrade(f.place,match2("room.host"))).toHaveProperty("status",503);
 const g=fixtureB();for(let i=0;i<LIMITS.waiting.value;i++)await g.admit("room.connect");
 expect(await upgrade(g.place,match2("room.host"))).toHaveProperty("status",503);
 const h=fixtureB();h.store.set("key","fixture");const idle=h.clock.now+LIMITS.roomIdleMs.value;h.store.set("wake",String(idle));
 h.clock.now=idle-1;await woken(h.place);expect(h.store.has("key")).toBe(true);
 h.clock.now++;await woken(h.place);expect(h.store.has("key")).toBe(false);
 const e={OPEN:1,readyState:1,bufferedAmount:LIMITS.queue.value-1,send:vi.fn(),close:vi.fn()};
 sendBounded(e as never,new Uint8Array(1));expect(e.send).toHaveBeenCalledOnce();
 e.bufferedAmount++;sendBounded(e as never,new Uint8Array(1));expect(e.close).toHaveBeenCalledOnce();
});
it("B6 after ten minutes a suspended pairing has no live route to its partner",async()=>{
 const f=fixtureB();const host=await f.admit("pairing.host");const guest=await f.admit("pairing.client");
 const previous=guest.send.mock.calls.length;
 f.clock.now=host.attachment.until!+1;
 await message(f.place,host,new Uint8Array(1));
 expect(guest.send).toHaveBeenCalledTimes(previous);
});

});
