import { afterEach, expect, it, vi } from "vitest";
import { frameIdentity, JsonRpcProcess, MAX_FRAME_BYTES, ProviderFrameTooLarge, type OversizedFrame } from "./json-rpc";

// Frames the core reads from a provider (docs/limits.md › «Frame dei provider»). Most cases feed
// the reader directly, chunk by chunk as a pipe would cut them, from an idle child; the limit's
// own number is proved through a real pipe by a child that streams its line in pieces.
/** A JSON escape's backslash and its letter: `${U}0069d` is the key `id` written as an escape. */
const U = String.fromCharCode(92) + "u";
const idle = ["-e", "setTimeout(()=>{},60000)"];
const open: JsonRpcProcess[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((rpc) => rpc.dispose()));
});
function reader(options: { maxFrameBytes?: number } = {}, protocol: "codex" | "acp" = "codex") {
  const rpc = new JsonRpcProcess(process.execPath, idle, "/tmp", process.env, protocol, options);
  open.push(rpc);
  const feed = (data: string | Buffer) => rpc.child.stdout.emit("data", typeof data === "string" ? Buffer.from(data) : data);
  return { rpc, feed };
}
/** `bytes` exactly, as UTF-8, newline excluded: `{"id":N,"result":"…"}` with two-byte letters inside. */
function answer(id: number, bytes: number) {
  const head = `{"id":${id},"result":"`, end = `"}`;
  let body = bytes - Buffer.byteLength(head + end);
  const letters = "è".repeat(Math.floor(body / 4)); // 2 bytes each: half of the body
  body -= Buffer.byteLength(letters);
  return Buffer.from(head + letters + "x".repeat(body) + end);
}

it("reads a line one byte under the limit, and reads past one a byte over it, failing only its request", async () => {
  const { rpc, feed } = reader({ maxFrameBytes: 4096 });
  const under = rpc.request("thread/resume", {});
  const over = rpc.request("thread/resume", {});
  const other = rpc.request("model/list", {});
  feed(Buffer.concat([answer(1, 4095), Buffer.from("\n")]));
  expect(typeof (await under)).toBe("string");
  feed(Buffer.concat([answer(2, 4097), Buffer.from("\n")]));
  const error = await over.catch((e) => e);
  expect(error).toBeInstanceOf(ProviderFrameTooLarge);
  expect(error).toMatchObject({ method: "thread/resume", bytes: 4097, limit: 4096, kind: "response" });
  // The channel lives: the next answer is read and nobody else was failed.
  feed('{"id":3,"result":{"data":[]}}\n');
  expect(await other).toEqual({ data: [] });
  expect(rpc.child.killed).toBe(false);
});

it("reads the default limit's own number through a real pipe: 16 MiB is read, 16 MiB and a byte is not, and the channel goes on", async () => {
  // The child streams each answer in 1 MiB pieces as asked: neither side holds a copy beyond its pipe.
  const script = `const w=(s)=>new Promise(d=>process.stdout.write(s)?d():process.stdout.once('drain',d));
require('node:readline').createInterface({input:process.stdin}).on('line',async line=>{const m=JSON.parse(line);
if(m.method==='ping'){await w(JSON.stringify({id:m.id,result:'pong'})+'\\n');return}
const head='{"id":'+m.id+',"result":"',end='"}';let left=m.params.bytes-head.length-end.length;await w(head);
const piece='x'.repeat(1<<20);while(left>0){const n=Math.min(left,piece.length);await w(n===piece.length?piece:piece.slice(0,n));left-=n}
await w(end+'\\n')})`;
  const rpc = new JsonRpcProcess(process.execPath, ["-e", script], "/tmp", process.env);
  open.push(rpc);
  const under = await rpc.request<string>("thread/resume", { bytes: MAX_FRAME_BYTES }, 0);
  expect(under.length).toBe(MAX_FRAME_BYTES - '{"id":1,"result":""}'.length);
  await expect(rpc.request("thread/resume", { bytes: MAX_FRAME_BYTES + 1 }, 0)).rejects.toMatchObject({
    name: "ProviderFrameTooLarge", method: "thread/resume", bytes: MAX_FRAME_BYTES + 1, limit: MAX_FRAME_BYTES,
  });
  expect(await rpc.request("ping", {})).toBe("pong");
}, 30_000);

it("decodes a multi-megabyte line cut into thousands of chunks, with two-byte letters split at the chunks' edges", async () => {
  const { rpc, feed } = reader();
  const pending = rpc.request<string>("thread/read", {});
  const line = Buffer.concat([answer(1, 3_000_000), Buffer.from("\n")]);
  // 997 is odd: about half the cuts fall inside an «è».
  let chunks = 0;
  for (let at = 0; at < line.length; at += 997, chunks++) feed(line.subarray(at, at + 997));
  expect(chunks).toBeGreaterThan(3000);
  const text = await pending;
  expect(text).toBe(JSON.parse(line.toString("utf8")).result);
  expect(text).not.toContain("�");
});

it("reads a long line in time linear in its length, however small its chunks", async () => {
  // Before 26 Nov 2026 every chunk searched the whole pending text again: an 8 MB line in 1 KB
  // chunks cost seconds and many times its size in memory.
  const { rpc, feed } = reader();
  const pending = rpc.request<string>("thread/read", {});
  const line = Buffer.concat([answer(1, 8_000_000), Buffer.from("\n")]);
  const started = performance.now();
  for (let at = 0; at < line.length; at += 1024) feed(line.subarray(at, at + 1024));
  await pending;
  expect(performance.now() - started).toBeLessThan(1500);
});

it("reads many lines that came in one chunk, in time linear in their number", async () => {
  const { rpc, feed } = reader();
  let seen = 0;
  rpc.onMessage = () => { seen++; };
  const lines: string[] = [];
  for (let n = 0; n < 200_000; n++) lines.push(`{"method":"item/agentMessage/delta","params":{"delta":"parola ${n} è"}}`);
  const pending = rpc.request("ping", {});
  const started = performance.now();
  feed(lines.join("\n") + '\n{"id":1,"result":"pong"}\n');
  expect(await pending).toBe("pong");
  expect(seen).toBe(200_000);
  expect(performance.now() - started).toBeLessThan(3000);
});

it("drops an oversized notification between two good ones: they arrive, it is said, the channel lives", async () => {
  const { rpc, feed } = reader({ maxFrameBytes: 2048 });
  const seen: string[] = [];
  const dropped: OversizedFrame[] = [];
  rpc.onMessage = (m) => seen.push(String(m.params?.n));
  rpc.onOversized = (frame) => dropped.push(frame);
  const big = `{"method":"item/completed","params":{"n":"big","item":{"result":"${"x".repeat(10_000)}"}}}`;
  // The big one arrives across several chunks, its neighbours share chunks with it.
  const all = `{"method":"item/started","params":{"n":"before"}}\n${big}\n{"method":"item/started","params":{"n":"after"}}\n`;
  for (let at = 0; at < all.length; at += 3000) feed(all.slice(at, at + 3000));
  expect(seen).toEqual(["before", "after"]);
  expect(dropped).toEqual([{ kind: "notification", method: "item/completed", bytes: Buffer.byteLength(big), limit: 2048 }]);
  const ping = rpc.request("ping", {});
  feed('{"id":1,"result":"pong"}\n');
  expect(await ping).toBe("pong");
});

it("answers an oversized server request with an error, so the provider never waits on it", async () => {
  const { rpc, feed } = reader({ maxFrameBytes: 1024 }, "acp");
  const written: string[] = [];
  const write = rpc.child.stdin.write.bind(rpc.child.stdin);
  rpc.child.stdin.write = ((frame: string) => { written.push(frame); return write(frame); }) as typeof rpc.child.stdin.write;
  const dropped: OversizedFrame[] = [];
  rpc.onOversized = (frame) => dropped.push(frame);
  feed(`{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"text":"${"y".repeat(5000)}"}}\n`);
  expect(dropped).toMatchObject([{ kind: "request", id: 0, method: "session/request_permission", limit: 1024 }]);
  expect(written.map((frame) => JSON.parse(frame))).toMatchObject([
    { jsonrpc: "2.0", id: 0, error: { code: -32600, message: expect.stringContaining("session/request_permission") } },
  ]);
});

it("finds an answer's id written after its result, and fails nobody for a line whose bytes name nobody", async () => {
  const { rpc, feed } = reader({ maxFrameBytes: 1024 }, "acp");
  const resume = rpc.request("session/load", {});
  feed(`{"result":{"replay":"${"z".repeat(5000)}"},"id":1,"jsonrpc":"2.0"}\n`);
  await expect(resume).rejects.toMatchObject({ name: "ProviderFrameTooLarge", method: "session/load", kind: "response" });
  // No id anywhere: nobody is failed by guess; it is said, and the waiting request still hears its answer.
  const waiting = rpc.request<string>("session/prompt", {});
  const dropped: OversizedFrame[] = [];
  rpc.onOversized = (frame) => dropped.push(frame);
  const nobody = `{"jsonrpc":"2.0","whatever":"${"q".repeat(5000)}"}`;
  feed(nobody + "\n" + '{"jsonrpc":"2.0","id":2,"result":"answered"}\n');
  expect(await waiting).toBe("answered");
  expect(dropped).toEqual([{ kind: "unknown", bytes: Buffer.byteLength(nobody), limit: 1024 }]);
});

it("does not wake a request that already ended when its oversized answer comes late", async () => {
  const { rpc, feed } = reader({ maxFrameBytes: 512 });
  await expect(rpc.request("thread/resume", {}, 5)).rejects.toThrow("timed out");
  feed(Buffer.concat([answer(1, 4000), Buffer.from("\n")]));
  const ping = rpc.request("ping", {});
  feed('{"id":2,"result":"pong"}\n');
  expect(await ping).toBe("pong");
});

it("reads a frame's identity exactly: first level only, whole tokens, escapes followed", () => {
  expect(frameIdentity('{"id":7,"result":{"thread":{"id":"01a2","method":"x"')).toEqual({ id: 7, answer: true, known: true });
  expect(frameIdentity('{"jsonrpc":"2.0","method":"session/update","params":{"id":3,"text":"a \\"}\\" {"')).toEqual({ method: "session/update", answer: false, known: true });
  expect(frameIdentity('{"params":{"x":"', 'yyy"},"method":"late"}')).toEqual({ method: "late", answer: false, known: true });
  expect(frameIdentity('{"result":{"t":"', 'xx"},"id":"r-9"}')).toEqual({ id: "r-9", answer: true, known: true });
  expect(frameIdentity('{"result":{"', 'x":{"id":3}}}')).toEqual({ answer: true, known: true });
  // From the independent reading of 26 Nov 2026 (GPT-6.2 Sol, protocollo-reader.test.ts):
  expect(frameIdentity('{"id":1e1,"result":0}')).toEqual({ id: 10, answer: true, known: true });
  expect(frameIdentity('{"result":"x', String.raw`","prefix\"id":7}`).id).toBeUndefined();
  expect(frameIdentity('{"result":0,"id":7').id).toBeUndefined();
  expect(frameIdentity(String.raw`{"` + U + String.raw`0069d":-4,"` + U + String.raw`0072esult":{"id":3,"word":"\"method\":\"x\""}, "s":"`)).toEqual({ id: -4, answer: true, known: true });
  expect(frameIdentity('[{"id":7,"result":"', 'x"}]')).toEqual({ answer: false, known: false });
  expect(frameIdentity(`{"id":"${"9".repeat(300)}","result":0}`).id).toBeUndefined();
});

it("fails only the request whose id the line really carries: 1e1 is 10, not 1, and the good answer to 1 beside it is read", async () => {
  const { rpc, feed } = reader({ maxFrameBytes: 2048 }, "acp");
  const pending = Array.from({ length: 10 }, (_, n) => rpc.request(`request/${n + 1}`, {}, 1000).catch((e: Error) => e));
  feed('{"id":1');
  feed(`e1,"result":"${"x".repeat(4096)}"}\n{"id":1,"result":"right response"}\n`);
  expect(await pending[0]).toBe("right response");
  expect(await pending[9]).toMatchObject({ name: "ProviderFrameTooLarge", kind: "response", method: "request/10" });
});

it("reads an id key written with an escape at the line's end, for a request that already timed out: nobody else fails", async () => {
  const { rpc, feed } = reader({ maxFrameBytes: 2048 }, "acp");
  await expect(rpc.request("timed out", {}, 5)).rejects.toThrow("timed out");
  const other = rpc.request("ping", {});
  feed('{"result":"' + "x".repeat(4096) + `","${U}0069d":1}` + '\n{"id":"2","result":"pong"}\n');
  expect(await other).toBe("pong");
});

it("leaves a CRLF ending's CR out of the count: exactly the limit is read, also with the CR and the newline in two chunks", async () => {
  const { rpc, feed } = reader({ maxFrameBytes: 4096 });
  const at = rpc.request<string>("ping", {});
  const prefix = '{"id":1,"result":"', suffix = '"}';
  const payload = "x".repeat(4096 - prefix.length - suffix.length);
  feed(prefix);
  feed(payload);
  feed(suffix + "\r");
  feed("\n");
  expect((await at).length).toBe(payload.length);
  // One more byte that is not a CR is over it.
  const over = rpc.request("ping", {});
  feed(`{"id":2,"result":"${payload}x"}\r\n`);
  await expect(over).rejects.toMatchObject({ name: "ProviderFrameTooLarge", bytes: 4097 });
});

it("acknowledges an oversized server request whose method follows its large params", async () => {
  const { rpc, feed } = reader({ maxFrameBytes: 2048 }, "acp");
  const send = vi.spyOn(rpc, "send");
  const dropped: OversizedFrame[] = [];
  rpc.onOversized = (frame) => dropped.push(frame);
  feed(`{"id":17,"params":{"text":"${"x".repeat(4096)}"},"method":"session/request_permission"}\n`);
  expect(send).toHaveBeenCalledWith({ id: 17, error: { code: -32600, message: expect.any(String) } });
  expect(dropped).toMatchObject([{ kind: "request", id: 17, method: "session/request_permission" }]);
});

it("never lets its own error reply close the channel: with the input queue full the request is said unanswered and the next answer is read", async () => {
  const { rpc, feed } = reader({ maxFrameBytes: 2048 }, "acp");
  const other = rpc.request("ping", {});
  const dropped: OversizedFrame[] = [];
  rpc.onOversized = (frame) => dropped.push(frame);
  const full = vi.spyOn(rpc.child.stdin, "writableLength", "get").mockReturnValue(64 * 1024 * 1024);
  try {
    feed(`{"id":17,"method":"session/request_permission","params":{"text":"${"x".repeat(4096)}"}}\n{"id":1,"result":"pong"}\n`);
    expect(await other).toBe("pong");
  } finally { full.mockRestore(); }
  expect(dropped).toMatchObject([{ kind: "request", id: 17, unanswered: true }]);
});

it("keeps nothing of a line read past its limit, however long, and lets go of an unfinished line when the channel fails", () => {
  const { rpc, feed } = reader({ maxFrameBytes: 4096 });
  const state = rpc as unknown as { chunks: Buffer[]; lineBytes: number; skipping?: { bytes: number } };
  const chunk = Buffer.alloc(65536, 120);
  feed('{"method":"update","params":{"text":"');
  for (let n = 0; n < 1024; n++) feed(chunk);
  expect(state.chunks).toHaveLength(0);
  expect(state.skipping!.bytes).toBeGreaterThan(64 * 1024 * 1024);
  const second = reader();
  const open = second.rpc as unknown as { chunks: Buffer[]; lineBytes: number };
  second.feed('{"result":"' + "x".repeat(4096));
  second.rpc.child.stdout.emit("error", new Error("pipe went away"));
  expect({ bytes: open.lineBytes, chunks: open.chunks.length }).toEqual({ bytes: 0, chunks: 0 });
});

/** A small deterministic generator (mulberry32): the same frames at every run. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A JSON text of a frame with nesting, escapes, short and long strings, decoy `id` and `method` keys inside. */
function frame(r: () => number) {
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;
  const text = () => {
    const parts: string[] = [];
    const length = pick([0, 3, 40, 63, 64, 65, 200, 3000]);
    for (let i = 0; i < length; i++) parts.push(pick(["a", "è", '"', U.slice(0, 1), "\n", "{", "}", "]", ":", ","]));
    return parts.join("");
  };
  const value = (depth: number): unknown =>
    depth > 3 ? pick([1, "s", null]) : pick([
      () => Math.floor(r() * 1000) - 500, () => text(), () => true, () => null,
      () => Array.from({ length: Math.floor(r() * 4) }, () => value(depth + 1)),
      () => Object.fromEntries(Array.from({ length: Math.floor(r() * 4) }, (_, k) => [pick(["id", "method", "result", "x", `k${k}`]), value(depth + 1)])),
    ])();
  const members: Array<[string, unknown]> = [];
  if (r() < 0.8) members.push(["id", r() < 0.5 ? Math.floor(r() * 50) : `s-${Math.floor(r() * 50)}`]);
  if (r() < 0.4) members.push(["method", `m/${Math.floor(r() * 9)}`]);
  members.push([pick(["result", "error", "params", "other"]), value(0)]);
  if (r() < 0.5) members.push(["jsonrpc", "2.0"]);
  members.sort(() => r() - 0.5);
  const space = () => pick(["", " ", "\n", "\t "]);
  return "{" + members.map(([k, v]) => `${space()}${JSON.stringify(k)}${space()}:${space()}${JSON.stringify(v)}`).join(",") + space() + "}";
}

it("reads 400 generated frames' identity exactly as JSON.parse does", () => {
  const r = random(26_11_2026);
  for (let n = 0; n < 400; n++) {
    const text = frame(r);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const keys = Object.keys(parsed);
    const expected = {
      ...(typeof parsed.id === "number" || typeof parsed.id === "string" ? { id: parsed.id } : {}),
      ...(typeof parsed.method === "string" ? { method: parsed.method } : {}),
      answer: "result" in parsed || "error" in parsed,
      known: keys.some((k) => ["id", "method", "params", "result", "error"].includes(k)),
    };
    expect(frameIdentity(text), text).toEqual(expected);
  }
});

it("fails exactly the request a generated oversized answer carries, however its bytes are cut", async () => {
  const r = random(42);
  const { rpc, feed } = reader({ maxFrameBytes: 256 }, "acp");
  for (let n = 0; n < 150; n++) {
    const asked = Array.from({ length: 3 }, (_, k) => rpc.request(`m/${n}/${k}`, {}, 0).then(() => "answered", (e: Error) => (e as ProviderFrameTooLarge).method ?? e.message));
    const pending = (rpc as unknown as { pending: Map<number, unknown> }).pending;
    const ids = [...pending.keys()].slice(-3);
    const target = ids[Math.floor(r() * 3)]!;
    // An answer to `target`, its id anywhere among its members, with a body far past the limit.
    const body = JSON.parse(frame(r).replace(/^\{/, '{"pad":' + JSON.stringify("é".repeat(300)) + ","));
    delete body.id; delete body.method; delete body.error;
    const members = Object.entries({ ...body, result: body.result ?? "x".repeat(400) }).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`);
    members.splice(Math.floor(r() * (members.length + 1)), 0, `"id":${target}`);
    const line = Buffer.from(`{${members.join(",")}}\n` + ids.filter((id) => id !== target).map((id) => `{"id":${id},"result":1}\n`).join(""));
    for (let at = 0; at < line.length; ) {
      const size = 1 + Math.floor(r() * 97);
      feed(line.subarray(at, at + size));
      at += size;
    }
    const outcomes = await Promise.all(asked);
    expect(outcomes.filter((o) => o !== "answered")).toEqual([`m/${n}/${ids.indexOf(target)}`]);
  }
});
