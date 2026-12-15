import { afterEach, expect, it } from "vitest";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startBroker } from "./broker";
import { fromBrokerSchema, parseLine, type FromBroker } from "./control-protocol";
import { dialTcp } from "./fake-core";
import { stage, until } from "./rig";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const { scratch, rig } = stage(cleanup);
type Catalog = Extract<FromBroker, { type: "catalog" }>;

function base(res: ServerResponse, title: string, updatedAt: number) {
  const row = { id: "chat", title, cwd: "/synthetic", provider: "codex", state: "idle", updatedAt, waiting: false, outcome: updatedAt, seen: 0 };
  res.write(`data: ${JSON.stringify({ type: "catalog", rows: [row], pulses: {}, total: 1 })}\n\n`);
}

it("wake reads once on the same healthy session, rejects the old catalog, and replays no RPC", async () => {
  const streams: ServerResponse[] = [];
  const remote = await rig({ core: { record: { wire: 4, release: "synthetic" }, events: (url, res) => {
    if (url.searchParams.get("catalog") !== "1") return false;
    streams.push(res);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(": open\n\n");
    return true;
  } } });
  const data = await scratch();
  const socket = join(await scratch(), "broker.sock");
  const pin = remote.host.fingerprint;
  const pairs = join(data, "connect", "computers");
  await mkdir(pairs, { recursive: true, mode: 0o700 });
  await writeFile(join(pairs, `${pin}.json`), JSON.stringify({
    name: "Synthetic Studio", pin, identity: remote.clientDir, remote: "127.0.0.1:1",
  }), { mode: 0o600 });
  let carriers = 0;
  const broker = await startBroker({
    data, socket, wire: 4,
    carrier: () => () => { carriers++; return dialTcp(remote.host.address.port); },
    directoryBackoff: () => 250,
  });
  cleanup.push(() => broker.close());
  const control = connect(socket);
  cleanup.push(() => control.destroy());
  const frames: FromBroker[] = [];
  let pending = "";
  control.setEncoding("utf8").on("data", (part: string) => {
    pending += part;
    let at: number;
    while ((at = pending.indexOf("\n")) !== -1) {
      const frame = parseLine(fromBrokerSchema, pending.slice(0, at));
      pending = pending.slice(at + 1);
      if (frame) frames.push(frame);
    }
  });
  control.on("error", () => {});
  await once(control, "connect");
  const say = (msg: object) => control.write(JSON.stringify(msg) + "\n");
  say({ type: "hello", token: broker.token });
  await until(() => frames.some((frame) => frame.type === "welcome"));
  say({ type: "directory.watch" });
  await until(() => streams.length === 1);
  const live = () => frames.filter((f): f is Catalog => f.type === "catalog" && f.live);
  base(streams[0]!, "Before", 1);
  await until(() => live().some((f) => f.rows[0]?.title === "Before"));
  const original = live().at(-1)!;
  say({ type: "wake", why: "wake" });
  await until(() => streams.length === 2);
  // Try to send an old competing base after the new stream was opened and before its base.
  // The old stream may already have been cancelled by the time the fake core tries it.
  if (!streams[0]!.destroyed) base(streams[0]!, "Old stream late", 3);
  base(streams[1]!, "Fresh", 2);
  await until(() => live().some((f) => f.rows[0]?.title === "Fresh"));
  expect(live().at(-1)?.generation.n).toBeGreaterThan(original.generation.n);
  expect(live().some((f) => f.rows[0]?.title === "Old stream late")).toBe(false);
  streams[1]!.end();
  await until(() => frames.some((f) => f.type === "catalog" && !f.live && f.generation.n > original.generation.n + 1));
  say({ type: "wake", why: "network" });
  await until(() => streams.length === 3);
  base(streams[2]!, "After close", 4);
  await until(() => live().some((f) => f.rows[0]?.title === "After close"));
  await delay(300);
  expect(streams).toHaveLength(3);
  expect(carriers).toBe(1);
  expect(remote.core.seen.filter((entry) => entry.path === "/rpc")).toEqual([]);
});
