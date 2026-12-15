import { once } from "node:events";
import { request } from "node:http";
import { mkdir, readdir, rm, stat, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startClient, StartFailure, type Dial } from "./client";
import { call, dialTcp } from "./fake-core";
import { liveRoad, Meter, publishRoad, readRoadFile, readRoadLine, readRoadState, ROAD_FILE_AHEAD_MS, ROAD_FILE_STALE_MS, roadFileName, roadsDir, ROAD_LINE_PREFIX } from "./meter";
import { startHost } from "./host";
import { loadIdentity } from "./identity";
import { stage } from "./rig";

/**
 * Step A of the direct road (docs/connect.md, «La strada diretta»): the road is said only once the
 * session on it is verified, and the counters count what the client already does, by road and class.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { scratch, rig } = stage(cleanup);

describe("the road, said once the session on it is verified", () => {
  it("a verified session says its road, with the time to it (cold), and nothing before", async () => {
    const meter = new Meter("chat");
    const roads: unknown[] = [];
    meter.onChange((kind) => kind === "road" && roads.push(meter.current));
    const { start } = await rig({ client: { meter } });
    expect(meter.current).toBeNull();
    const client = await start();
    expect(client.road).toBe("direct");
    expect(roads).toEqual(["direct"]);
    const state = meter.state();
    expect(state.road).toBe("direct");
    expect(state.roads.direct?.sessions).toBe(1);
    expect(state.roads.direct?.coldReadyMs).toBeGreaterThanOrEqual(0);
    expect(state.roads.direct?.warmReadyMs).toBeUndefined();
    // The hello it read is counted as control.
    expect(state.roads.direct?.classes.control.in).toBeGreaterThan(0);
  });

  it("a carrier that opened to a host with another key never says a road", async () => {
    const meter = new Meter("chat");
    const { clientOptions } = await rig({ client: { meter } });
    const impostorDir = await scratch();
    await loadIdentity(join(impostorDir, "id"), "Impostor");
    await mkdir(join(impostorDir, "data"));
    const impostor = await startHost({ dataDir: join(impostorDir, "data"), listen: "127.0.0.1:0", identityDir: join(impostorDir, "id") });
    cleanup.push(() => impostor.close());
    // The carrier opens (the old code said «by the direct road» here); the key does not match.
    await expect(
      startClient({ ...clientOptions, carrier: () => dialTcp(impostor.address.port), startTimeout: 2000 }),
    ).rejects.toBeInstanceOf(StartFailure);
    expect(meter.current).toBeNull();
    expect(meter.state().roads).toEqual({});
  });

  it("a host that does not let this Mac in never says a road either", async () => {
    const meter = new Meter("chat");
    const { start } = await rig({ trusted: false, client: { meter, startTimeout: 1500 } });
    await expect(start()).rejects.toBeInstanceOf(StartFailure);
    expect(meter.current).toBeNull();
  });

  it("a dial says which road it verified; a lost session says none until the next one", async () => {
    const meter = new Meter("chat");
    const { host, clientOptions } = await rig();
    let dialed = 0;
    const dial: Dial = async (verify, signal) => {
      dialed++;
      return { ...(await verify(await dialTcp(host.address.port), signal)), road: "relay" };
    };
    const client = await startClient({ ...clientOptions, meter, dial });
    cleanup.push(() => client.close());
    expect(client.road).toBe("relay");
    const lost = once(client.events, "down");
    // The host's sessions cut: the client's session goes.
    await host.close();
    await lost;
    expect(client.road).toBeNull();
    expect(meter.current).toBeNull();
    expect(dialed).toBe(1);
  });
});

describe("the counters, by road and class", () => {
  it("a request and its answer count as rpc; the events tunnel as events", async () => {
    const meter = new Meter("chat");
    const { start } = await rig({ client: { meter } });
    const client = await start();
    const answer = await call(client.origin, "/rpc", { method: "POST", body: "x".repeat(1000), headers: { origin: client.origin, "content-type": "application/json" } });
    expect(answer.status).toBe(200);
    const rpc = meter.state().roads.direct!.classes.rpc;
    expect(rpc.streams).toBe(1);
    expect(rpc.out).toBe(1000);
    expect(rpc.in).toBeGreaterThan(0);
    expect(meter.state().roads.direct!.classes.events.streams).toBe(0);
  });
});

describe("the road state said and kept", () => {
  it("a line on stdout and a private file, read back field by field; the file goes at the end", async () => {
    const data = join(await scratch(), "data");
    const pin = "A".repeat(43);
    const meter = new Meter("chat");
    const lines: string[] = [];
    const published = publishRoad(meter, { line: (text) => lines.push(text), file: { data, pin }, fileEvery: 10 });
    meter.ready("relay", 123.4);
    meter.stream("rpc").out(5);
    published.now();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) expect(line.startsWith(ROAD_LINE_PREFIX) && line.endsWith("\n")).toBe(true);
    const last = readRoadLine(lines.at(-1)!.trimEnd())!;
    expect(last.road).toBe("relay");
    expect(last.roads.relay).toMatchObject({ sessions: 1, coldReadyMs: 123 });
    const file = join(roadsDir(data), roadFileName(pin, "chat"));
    expect(((await stat(file)).mode & 0o777).toString(8)).toBe("600");
    expect(((await stat(roadsDir(data))).mode & 0o777).toString(8)).toBe("700");
    const kept = await readRoadFile(data, pin, "chat");
    expect(kept).toMatchObject({ road: "relay", pid: process.pid });
    await published.close();
    expect(await readdir(roadsDir(data))).toEqual([]);
  });

  it("a reader takes only what it knows: another road, a negative count, a bad file are nothing", async () => {
    expect(readRoadState({ v: 1, role: "chat", road: "satellite", roads: {}, at: 1 })).toBeUndefined();
    expect(readRoadState({ v: 2, role: "chat", road: null, roads: {}, at: 1 })).toBeUndefined();
    expect(readRoadState({ v: 1, role: "chat", road: "lan", roads: { lan: { sessions: -1 } }, at: 1 })).toEqual({ v: 1, role: "chat", road: "lan", roads: {}, at: 1 });
    expect(readRoadLine("connect-road {not json")).toBeUndefined();
    expect(readRoadLine('cadrega-core-ready {"v":1}')).toBeUndefined();
    const data = join(await scratch(), "data");
    const pin = "B".repeat(43);
    await mkdir(roadsDir(data), { recursive: true, mode: 0o700 });
    const file = join(roadsDir(data), roadFileName(pin, "chat", 1));
    await writeFile(file, JSON.stringify({ v: 1, role: "chat", road: "lan", roads: {}, at: 1, pid: 1 }), { mode: 0o644 });
    // Not 0600: not read.
    expect(await readRoadFile(data, pin, "chat", 1)).toBeUndefined();
    await chmod(file, 0o600);
    expect(await readRoadFile(data, pin, "chat", 1)).toMatchObject({ road: "lan", pid: 1 });
    // A file whose name and content name two processes is nothing.
    await writeFile(join(roadsDir(data), roadFileName(pin, "chat", 2)), JSON.stringify({ v: 1, role: "chat", road: "lan", roads: {}, at: 1, pid: 1 }), { mode: 0o600 });
    expect(await readRoadFile(data, pin, "chat", 2)).toBeUndefined();
  });
});

describe("the road of an open window, for this Mac's Settings", () => {
  it("only a fresh file of a living process says a road; a stale one or a dead writer's says nothing", async () => {
    const data = join(await scratch(), "data");
    const pin = "C".repeat(43);
    await mkdir(roadsDir(data), { recursive: true, mode: 0o700 });
    const now = Date.now();
    const write = (fields: Record<string, unknown>, pid = process.pid) =>
      writeFile(join(roadsDir(data), roadFileName(pin, "chat", pid)), JSON.stringify({ v: 1, role: "chat", road: "lan", since: now - 1000, roads: {}, at: now, pid, ...fields }), { mode: 0o600 });
    await write({});
    expect(await liveRoad(data, pin, "chat", now)).toMatchObject({ road: "lan", since: now - 1000 });
    await write({ at: now - ROAD_FILE_STALE_MS - 1 });
    expect(await liveRoad(data, pin, "chat", now)).toBeUndefined();
    // A pid no process of this user's has (the largest a Mac gives is 99998).
    await rm(join(roadsDir(data), roadFileName(pin, "chat")));
    await write({}, 2_000_000_000);
    expect(await liveRoad(data, pin, "chat", now)).toBeUndefined();
  });

  it("two chat clients of one Computer (a window's, the single window's helper's): each its own file; the one written last is said, and the one left is said at once when the other ends", async () => {
    const data = join(await scratch(), "data");
    const pin = "D".repeat(43);
    await mkdir(roadsDir(data), { recursive: true, mode: 0o700 });
    // The other client: another process that is alive (this test's parent), its file on the house's network.
    const other = process.ppid;
    const now = Date.now();
    await writeFile(join(roadsDir(data), roadFileName(pin, "chat", other)), JSON.stringify({ v: 1, role: "chat", road: "lan", roads: {}, at: now - 5000, pid: other }), { mode: 0o600 });
    expect(await liveRoad(data, pin, "chat")).toMatchObject({ road: "lan" });
    // This process's client, on the bridge, written after it: said.
    const meter = new Meter("chat");
    const published = publishRoad(meter, { file: { data, pin }, fileEvery: 10 });
    meter.ready("relay", 10);
    published.now();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await liveRoad(data, pin, "chat")).toMatchObject({ road: "relay" });
    // It ends: its own file goes, the other's stays and is said.
    await published.close();
    expect(await readdir(roadsDir(data))).toEqual([roadFileName(pin, "chat", other)]);
    expect(await liveRoad(data, pin, "chat")).toMatchObject({ road: "lan" });
  });
});

describe("what the review of P1 with the line found (N1–N4)", () => {
  const post = (origin: string, path: string, headers: Record<string, string>, body: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(`${origin}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers } }, (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      });
      req.on("error", reject);
      req.end(body);
    });

  it("N1: the single window's helper's /rpc is counted both ways: the body it read, the answer bounded by its deadline", async () => {
    const meter = new Meter("helper");
    const secret = "e".repeat(64);
    const client = await (await rig({ client: { helper: true, secret, meter } })).start();
    const body = JSON.stringify({ method: "bootstrap" });
    const answer = await post(client.origin, "/rpc", { authorization: `Bearer ${secret}` }, body);
    expect(answer.status).toBe(200);
    const rpc = meter.state().roads.direct!.classes.rpc;
    expect(rpc).toMatchObject({ streams: 1, out: Buffer.byteLength(body), in: Buffer.byteLength(answer.body) });
    expect(rpc.in).toBeGreaterThan(0);
  });

  const state = (road: "lan" | "relay", at: number, pid: number, role = "chat") => JSON.stringify({ v: 1, role, road, since: at, roads: {}, at, pid });
  /** A pid no process has now. */
  const deadPid = () => {
    for (let pid = 99_000; pid < 99_999; pid++) {
      try {
        process.kill(pid, 0);
      } catch {
        return pid;
      }
    }
    throw new Error("no free pid");
  };

  it("N4: a file dated ahead of now by more than a few seconds is not believed, whoever wrote it", async () => {
    const data = join(await scratch(), "data");
    const pin = "E".repeat(43);
    await mkdir(roadsDir(data), { recursive: true, mode: 0o700 });
    const now = Date.now();
    await writeFile(join(roadsDir(data), roadFileName(pin, "chat", process.pid)), state("relay", now - 500, process.pid), { mode: 0o600 });
    // Another process of this user's (this test's parent) writes its own pid and a moment far ahead.
    await writeFile(join(roadsDir(data), roadFileName(pin, "chat", process.ppid)), state("lan", now + 80_000, process.ppid), { mode: 0o600 });
    expect((await liveRoad(data, pin, "chat", now))?.road).toBe("relay");
    // A few seconds ahead (two reads of one clock a moment apart) is believed.
    await writeFile(join(roadsDir(data), roadFileName(pin, "chat", process.ppid)), state("lan", now + ROAD_FILE_AHEAD_MS - 1000, process.ppid), { mode: 0o600 });
    expect((await liveRoad(data, pin, "chat", now))?.road).toBe("lan");
  });

  it("N3: a file whose process died and that is stale is taken away when read; one fresh, or of a living process, stays", async () => {
    const data = join(await scratch(), "data");
    const pin = "F".repeat(43);
    await mkdir(roadsDir(data), { recursive: true, mode: 0o700 });
    const now = Date.now();
    const dead = deadPid();
    const files = {
      deadStale: roadFileName(pin, "chat", dead),
      deadFresh: roadFileName(pin, "helper", dead),
      aliveStale: roadFileName(pin, "chat", process.pid),
    };
    await writeFile(join(roadsDir(data), files.deadStale), state("relay", now - ROAD_FILE_STALE_MS - 1000, dead), { mode: 0o600 });
    await writeFile(join(roadsDir(data), files.deadFresh), state("lan", now - 1000, dead, "helper"), { mode: 0o600 });
    await writeFile(join(roadsDir(data), files.aliveStale), state("relay", now - ROAD_FILE_STALE_MS - 1000, process.pid), { mode: 0o600 });
    expect(await liveRoad(data, pin, "chat", now)).toBeUndefined();
    expect(await liveRoad(data, pin, "helper", now)).toBeUndefined();
    expect((await readdir(roadsDir(data))).sort()).toEqual([files.aliveStale, files.deadFresh].sort());
  });

  it("N2: a window's road and the single window's helper's are read apart, each under its own role", async () => {
    const data = join(await scratch(), "data");
    const pin = "G".repeat(43);
    await mkdir(roadsDir(data), { recursive: true, mode: 0o700 });
    const now = Date.now();
    await writeFile(join(roadsDir(data), roadFileName(pin, "chat", process.pid)), state("relay", now - 2000, process.pid), { mode: 0o600 });
    await writeFile(join(roadsDir(data), roadFileName(pin, "helper", process.ppid)), state("lan", now - 1000, process.ppid, "helper"), { mode: 0o600 });
    expect((await liveRoad(data, pin, "chat", now))?.road).toBe("relay");
    expect((await liveRoad(data, pin, "helper", now))?.road).toBe("lan");
    // Only the helper: no window's road.
    await writeFile(join(roadsDir(data), roadFileName(pin, "chat", process.pid)), state("relay", now - ROAD_FILE_STALE_MS - 1000, process.pid), { mode: 0o600 });
    expect(await liveRoad(data, pin, "chat", now)).toBeUndefined();
    expect((await liveRoad(data, pin, "helper", now))?.road).toBe("lan");
  });
});
