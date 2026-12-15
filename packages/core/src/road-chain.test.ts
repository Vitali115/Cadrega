import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { loadoutSchema, PEER_CATALOG, peerCatalogSchema, type Loadout, type PeerPush, type PeerReach } from "@cadrega/contracts";
import { coreRoute } from "../../shared/src/core-routes";
import { WIRE_VERSION } from "../../contracts/src/wire";
import type { AsyncPersistence } from "../../persistence/src/client";
import { Database } from "../../persistence/src/database";
import { startNodeRelay } from "../../../services/relay/src/node";
import { computersDir, identityDir } from "../../connect/src/app-files";
import { fakeCore } from "../../connect/src/fake-core";
import { startHost } from "../../connect/src/host";
import { loadIdentity } from "../../connect/src/identity";
import { startLink, type Link } from "../../connect/src/link";
import { acceptPairing, offerPairing } from "../../connect/src/pairing";
import { startRelayAgent } from "../../connect/src/relay-agent";
import { roomAt, seatOf, withRoom } from "../../connect/src/room";
import { readTrust } from "../../connect/src/trust";
import { remoteCredentialOf } from "./connect-proof";
import { Engine } from "./engine";
import { servePeerRoute } from "./peer-route";
import { wireRoad } from "./peer-wiring";
import { requestActor } from "./request-actor";

/**
 * Delivery 4, THE WHOLE ROAD with its real pieces, as the bench's two check cores run it (passo1
 * --only=affida): Portatile's engine and road as server.ts wires them (`wireRoad`), its REAL link in
 * check mode (loopback roads only, its own identity) dialling by the pairing's own carrier
 * (`carrierFor`: the relay), a loopback Node relay, Studio's REAL host on it through its relay agent,
 * Studio's core gate as server.ts runs it (the route registry, `requestActor`, `servePeerRoute`) and
 * its engine's road by `wireRoad`; the pairing made through the relay, both sides' files as the app
 * writes them. Nothing replaced but the core's process (the stand-in answers the host's proof).
 *
 * The bench's failure: the jobs keep a Computer and call it at once, while its kept session is still
 * dialling; the call was `unreachable` «since 0 s», the session then released, the reach left
 * `unreachable` for ever, so the list never read the catalogue.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function engineAt(root: string) {
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions"].map((method) => [method, async (...args: unknown[]) => (db as any)[method](...args)]),
  ) as AsyncPersistence;
  // The saved loadout in memory, as the server's store keeps it (loadoutSchema parses what is saved).
  let saved: Loadout | null = null;
  const loadout = { get: async () => saved, save: async (value: Loadout) => void (saved = loadoutSchema.parse(value)) };
  const engine = new Engine(storage, {}, { botsRoot: join(root, "bots"), defaultCwd: root, maxRuns: 2, history: () => ({ instruction: "", env: {}, revoke() {} }), loadout });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
  });
  return engine;
}

async function twoComputers() {
  const root = await mkdtemp(join(tmpdir(), "road-chain-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const studio = join(root, "studio");
  const portatile = join(root, "port");
  for (const dir of [studio, portatile]) await mkdir(join(dir, "connect", "computers"), { recursive: true, mode: 0o700 });
  await loadIdentity(identityDir(studio), "Studio");
  const mine = await loadIdentity(identityDir(portatile), "Portatile");

  const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
  cleanup.push(() => relay.close());

  // Studio: its engine and road as server.ts makes them; its core's gate as server.ts runs it.
  const studioEngine = await engineAt(studio);
  const studioRoad = wireRoad(studioEngine, { dataDir: studio, wire: WIRE_VERSION, connectBundle: "unused", runDir: studio });
  cleanup.push(() => studioRoad.link.close());
  let token = "";
  const core = await fakeCore(studio, {
    record: { wire: WIRE_VERSION },
    handle: (req, res) => {
      const matched = coreRoute(new URL(req.url!, "http://core").pathname);
      const id = matched?.route.id;
      if (id !== "peer.call" && id !== "peer.pushes") return false;
      const credential = req.headers.authorization?.replace(/^Bearer /, "") ?? null;
      const actor = requestActor(matched!.route, { credential, token, remote: remoteCredentialOf(token), scoped: false, assetRead: false });
      if (typeof actor === "number") return void res.writeHead(actor).end(), true;
      void servePeerRoute(id, actor, req, res, studioRoad.table);
      return true;
    },
  });
  token = core.file.token;
  cleanup.push(() => core.close());
  const host = await startHost({ dataDir: studio, identityDir: identityDir(studio), listen: "127.0.0.1:0" });
  cleanup.push(() => host.close());

  // The pairing through the relay, as the two pages make it: Studio's trust, Portatile's file.
  const room = await withRoom(identityDir(studio), (lock) => roomAt(lock, relay.url));
  let accepted: Promise<unknown> | undefined;
  await offerPairing({
    identityDir: identityDir(studio),
    name: "Studio",
    room,
    confirm: async () => true,
    onCode: (code) => {
      accepted = acceptPairing({ identityDir: identityDir(portatile), computers: computersDir(portatile), data: portatile, relay: relay.url, name: "Portatile", code, confirm: async () => true });
    },
  });
  await accepted;

  // Studio's room at the relay, its agent handing carriers to its host, for the test's length.
  let leave!: () => void;
  const left = new Promise<void>((resolve) => (leave = resolve));
  const registered = new Promise<void>((resolve) => {
    void withRoom(identityDir(studio), async (lock) => {
      const agent = startRelayAgent(lock, {
        accept: host.accept,
        admits: async (seat, at) => (await readTrust(identityDir(studio))).some((device) => seatOf(at, device.fingerprint) === seat),
        event: (event) => event.kind === "registered" && resolve(),
      });
      await left;
      await agent.close();
    });
  });
  cleanup.push(() => leave());
  await registered;

  // Portatile: its engine and road as server.ts makes them; its REAL link, in check mode, on the pairing's own roads.
  const portatileEngine = await engineAt(portatile);
  const violations: string[] = [];
  let link: Link | undefined;
  const portatileRoad = wireRoad(portatileEngine, {
    dataDir: portatile,
    wire: WIRE_VERSION,
    connectBundle: "unused",
    runDir: portatile,
    startLink: async () => {
      const socket = join(root, "l.sock");
      link = await startLink({ data: portatile, socket, wire: WIRE_VERSION, loopbackOnly: true, violation: (message) => void violations.push(message) });
      return { socket, token: link.token, stop: () => void link?.close() };
    },
  });
  cleanup.push(async () => {
    portatileRoad.link.close();
    await link?.close();
  });
  return { studio, portatile, studioPin: host.fingerprint, portatilePin: mine.fingerprint, studioEngine, studioRoad, asking: portatileEngine.peer.asking!, violations };
}

const until = async (condition: () => boolean, ms: number) => {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

it("THE WHOLE ROAD (core → link → relay → host → core), as the bench runs it: kept and asked at once, answered; pushed; released and asked again, answered", { timeout: 40_000 }, async () => {
  const w = await twoComputers();
  const reaches: PeerReach["state"][] = [];
  const pushes: PeerPush[] = [];
  w.asking.onReach((pin, reach) => pin === w.studioPin && reaches.push(reach.state));
  w.asking.onPush((pin, push) => pin === w.studioPin && pushes.push(push));
  // As the jobs do: the delegation written (the Computer kept), its call at once.
  w.asking.keep([w.studioPin]);
  const first = await w.asking.call(w.studioPin, PEER_CATALOG, {});
  expect(first.ok, JSON.stringify(first)).toBe(true);
  const catalog = peerCatalogSchema.parse((first as { body: unknown }).body);
  expect(catalog.you.name).toBe("Portatile");
  expect(catalog.verbs).toContain(PEER_CATALOG);
  // Kept: Studio's pushes for Portatile reach Portatile's engine through the whole road.
  await until(() => reaches.includes("reachable"), 10_000);
  await new Promise((resolve) => setTimeout(resolve, 500));
  w.studioRoad.table.push(w.portatilePin, "peer.job.state", { phase: "working" });
  await until(() => pushes.length > 0, 10_000);
  expect(pushes[0]).toMatchObject({ topic: "peer.job.state", body: { phase: "working" } });
  // Released (the delegation gone), then asked again (the list's catalogue): answered, never a stale `unreachable`.
  w.asking.keep([]);
  await until(() => w.asking.reach(w.studioPin).state !== "reachable", 5000);
  expect(w.asking.reach(w.studioPin).state).toBe("unknown");
  const again = await w.asking.call(w.studioPin, PEER_CATALOG, {});
  expect(again.ok, JSON.stringify(again)).toBe(true);
  expect(w.violations).toEqual([]);
  expect(reaches).not.toContain("unreachable");
});

it("THE BENCH'S CATALOGUE: Studio's saved default names a provider and no model (\"\" for its own default): Portatile reads the whole catalogue", { timeout: 40_000 }, async () => {
  const w = await twoComputers();
  // A default every person whose saved default names no model has: valid for the core (loadoutSchema).
  await w.studioEngine.request({ method: "loadout.save", loadout: { slots: [{ provider: "demo", model: "", effort: "", fast: false }, null, null, null, null], defaultSlot: 0 } });
  const answer = await w.asking.call(w.studioPin, PEER_CATALOG, {});
  expect(answer.ok, JSON.stringify(answer)).toBe(true);
  const read = peerCatalogSchema.safeParse((answer as { body: unknown }).body);
  expect(read.success, JSON.stringify(read.error?.issues)).toBe(true);
  // No model named: the key absent (that provider's own default there); no effort named: null.
  expect(read.data!.defaultSelection).toEqual({ provider: "demo", effort: null });
});
