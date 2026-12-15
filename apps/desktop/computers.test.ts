import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_RELAY_URL, type PairingEvent } from "../../packages/contracts/src/computers";

/**
 * Settings › Computer as this window's helper serves it (computers.ts), with no Electron: the
 * functions the page calls, on throwaway data folders and a relay on loopback.
 */
const spawned = vi.hoisted(() => [] as string[][]);
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return {
    ...real,
    spawn: (...args: Parameters<typeof real.spawn>) => {
      spawned.push([String(args[0]), ...((args[1] as string[]) ?? [])]);
      return Reflect.apply(real.spawn, real, args);
    },
  };
});

// powers.ts holds Electron's means too; none is reached by the operations used here.
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));

import { readFileSync } from "node:fs";
import { PEER_JOBS_SWITCHED } from "../../packages/contracts/src/peer";
const { computers, CONFIRM_PATIENCE_MS, notifyJobsSwitched } = await import("./computers");
const { finishForgetting, removeComputerFiles } = await import("./powers");
const { actor } = await import("./computer");
const { connectDir, connectSettingsWriter, identityDir, computersDir, windowDir, readConnectSettings } = await import("../../packages/connect/src/app-files");
import type { CoreConnect } from "./computers";
import type { HostState } from "../../packages/core/src/connect-host";
const { roomAt, withRoom } = await import("../../packages/connect/src/room");
const { startNodeRelay } = await import("../../services/relay/src/node");

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const step of cleanup.splice(0).reverse()) await step();
  spawned.length = 0;
});
async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "computers-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** powers.ts's operations as main.ts binds them, but no window started (none would be one here). */
function testPowers(data: string) {
  return {
    openWindow: async () => {
      throw new Error("no window in a test");
    },
    // As main.ts binds it: this Mac's own window's actor.
    removeFiles: (pin: string, name: string) => removeComputerFiles(actor(), data, pin, name),
    finishForgetting: () => finishForgetting(actor(), data),
  };
}

/**
 * This Mac's core as the helper asks it (main.ts `coreConnect`), standing in for
 * packages/core/src/connect-host.ts: it reads the settings as the core does and says the host is up
 * when the switch and the bridge say so (connect-host.test.ts tests the real one). It counts what it
 * was asked.
 */
function coreStandIn(data: string) {
  let last: HostState | undefined;
  const listeners = new Set<(state: HostState) => void>();
  const asked: string[] = [];
  const core: CoreConnect & { asked: string[] } = {
    asked,
    async reconcile() {
      asked.push("reconcile");
      const saved = await readConnectSettings(data);
      // As the core says it: with the revision of the settings it applied.
      const applied = saved.revision;
      last = !saved.reachable ? { state: "off", bridge: saved.bridge, applied } : !saved.bridge ? { state: "no-bridge", bridge: null, applied } : { state: "reachable", bridge: saved.bridge, applied };
      for (const listener of listeners) listener(last);
      return last;
    },
    state: () => last,
    onState(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return core;
}

/** One installation's helper: its events kept in order, and a way to wait for one. */
async function installation(name: string) {
  const root = await scratch();
  const data = join(root, "data");
  const bundle = join(root, "core.mjs");
  await writeFile(bundle, "// a stand-in for the core's bundle");
  const events: Array<PairingEvent | { kind: "view" }> = [];
  const waiters: Array<() => void> = [];
  const core = coreStandIn(data);
  const service = computers({
    data,
    coreBundle: bundle,
    core,
    powers: testPowers(data),
    send: (event) => {
      events.push(event);
      for (const wake of waiters.splice(0)) wake();
    },
  });
  cleanup.push(() => service.close());
  async function next<K extends PairingEvent["kind"]>(kind: K, timeout = 10_000): Promise<Extract<PairingEvent, { kind: K }>> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const found = events.find((e) => e.kind === kind);
      if (found) return found as Extract<PairingEvent, { kind: K }>;
      if (Date.now() > deadline) throw new Error(`${name}: no ${kind} (heard ${events.map((e) => e.kind).join(", ")})`);
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 100);
      });
    }
  }
  return { data, service, events, next, core };
}

/**
 * The door's reading of the merge with the line: a Computer the single window opened (its helper
 * and client for that Computer's chats, a window held with its use lock) made «Dimentica» refused
 * until the app restarted. «Dimentica» now has the shell let go of it FIRST (`computer.release`),
 * then removes, with the patience it gives a helper that goes after its shell.
 */
describe("«Dimentica» of a Computer the single window opened", () => {
  it("has the shell let go of that Computer first, then removes, waiting for its helper to go", async () => {
    const root = await scratch();
    const data = join(root, "data");
    const bundle = join(root, "core.mjs");
    await writeFile(bundle, "// a stand-in for the core's bundle");
    const order: string[] = [];
    const service = computers({
      data,
      coreBundle: bundle,
      core: coreStandIn(data),
      powers: { ...testPowers(data), removeFiles: async (pin: string, _name: string, patience?: number) => void order.push(`remove ${pin.slice(0, 4)} ${patience}`) },
      releaseComputer: (pin) => order.push(`release ${pin.slice(0, 4)}`),
      send: () => {},
    });
    cleanup.push(() => service.close());
    await service.forget("A".repeat(43));
    expect(order).toEqual(["release AAAA", "remove AAAA 13000"]);
  });

  it("says the end of each «Dimentica», done or not, naming its Computer (the shell lets go of that mark alone)", async () => {
    const root = await scratch();
    const data = join(root, "data");
    const bundle = join(root, "core.mjs");
    await writeFile(bundle, "// a stand-in for the core's bundle");
    const order: string[] = [];
    let letK!: () => void;
    const kHeld = new Promise<void>((resolve) => (letK = resolve));
    const [K, L] = ["K".repeat(43), "L".repeat(43)];
    const service = computers({
      data,
      coreBundle: bundle,
      core: coreStandIn(data),
      powers: {
        ...testPowers(data),
        removeFiles: async (pin: string) => {
          order.push(`remove ${pin.slice(0, 4)}`);
          // K's removal held open while L's runs to its end; then K's fails.
          if (pin === K) {
            await kHeld;
            throw new Error("refused");
          }
        },
      },
      releaseComputer: (pin) => order.push(`release ${pin.slice(0, 4)}`),
      releaseEnded: (pin) => order.push(`end ${pin.slice(0, 4)}`),
      pairingsChanged: () => order.push("changed"),
      send: () => {},
    });
    cleanup.push(() => service.close());
    const k = service.forget(K);
    await vi.waitFor(() => expect(order).toContain("remove KKKK"));
    await service.forget(L);
    // L's end is L's: nothing said of K, still inside its removal.
    expect(order).toEqual(["release KKKK", "remove KKKK", "release LLLL", "remove LLLL", "end LLLL", "changed"]);
    letK();
    await expect(k).rejects.toThrow("refused");
    // K failed: its end is said all the same, at once.
    expect(order.slice(6)).toEqual(["end KKKK", "changed"]);
  });
});

describe("off means off", () => {
  it("with the switch off and nothing paired, the page's reads make no file, process, socket or timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "setImmediate"] });
    const root = await scratch();
    const data = join(root, "data");
    const core = coreStandIn(data);
    const service = computers({ data, coreBundle: join(root, "core.mjs"), core, powers: testPowers(data), send: () => {} });
    await service.started();
    const view = await service.view();
    await service.check();
    expect(view).toEqual({
      // A new installation: off, and the bridge Cadrega's own relay, named and nothing more.
      thisMac: { reachable: false, state: "off", name: expect.any(String), bridge: DEFAULT_RELAY_URL, direct: false, room: null },
      visitors: [],
      computers: [],
      outcomes: [],
      // «Progetti per gli altri computer»: the default destination (not made), nothing authorised, nothing adopted.
      projects: expect.objectContaining({ chosen: false, cloneOwners: [], adopted: [] }),
      // «Cartelle per gli altri computer»: none added; this stand-in core says no «Cadrega projects» folder.
      folders: { cadrega: null, added: [] },
      // «Browser da altri Computer»: off by default.
      browserFromOthers: false,
      // «Lavori da altri Computer»: off by default.
      jobsFromOthers: false,
    });
    // The core is asked at the helper's start whatever the switch says (GPT-6.2 Astra's T1): an
    // «off» saved while the link was down is applied there. It reads the settings, makes nothing.
    expect(core.asked).toEqual(["reconcile"]);
    // The data folder was never made: no file, no folder, no socket.
    await expect(stat(data)).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
    expect(spawned).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    service.close();
  });

  it("turned on, the core is asked and its answer is what is true: no restart; off again, the core says off", async () => {
    const { service, data, core } = await installation("A");
    // The bridge taken away (saved as none): the core runs no host, and the page says nobody can come in.
    expect(await service.setBridge(null)).toMatchObject({ reachable: false, bridge: null });
    expect(await service.setReachable(true)).toMatchObject({ reachable: true, state: "no-bridge" });
    expect(await service.setBridge("ws://127.0.0.1:9")).toMatchObject({ reachable: true, state: "reachable", bridge: "ws://127.0.0.1:9" });
    expect(core.asked).toEqual(["reconcile", "reconcile", "reconcile"]);
    expect(spawned).toEqual([]);
    expect(await connectSettingsWriter(data).read()).toEqual({ reachable: true, bridge: "ws://127.0.0.1:9", name: null, direct: false, revision: expect.any(String), projects: { destination: null, destinationId: null, cloneOwners: [], folderRoots: [] }, browserFromOthers: false, jobsFromOthers: false });
    // Off again: the settings file the one thing left (the person's own choice, saved).
    expect(await service.setReachable(false)).toMatchObject({ reachable: false, state: "off" });
    expect(await readdir(join(data, "connect"))).toEqual(["settings.json"]);
  });

  it("a new installation turned on asks the core with Cadrega's own relay as its bridge; cleared, it stays none; «Usa il ponte di Cadrega» puts it back", async () => {
    // The core here is the stand-in (it reads the settings and says what a host would): nothing is started, nothing dialled.
    const { service, data } = await installation("A");
    await service.started();
    expect((await service.view()).thisMac).toMatchObject({ reachable: false, state: "off", bridge: DEFAULT_RELAY_URL, room: null });
    await expect(stat(join(data, "connect"))).rejects.toThrow();
    expect(await service.setReachable(true)).toMatchObject({ reachable: true, state: "reachable", bridge: "wss://relay.cadrega.app" });
    expect(JSON.parse(readFileSync(join(data, "connect", "settings.json"), "utf8"))).toMatchObject({ reachable: true, bridge: "wss://relay.cadrega.app" });
    // The field emptied and saved: none, in the file too, and still none after another save.
    expect(await service.setBridge("")).toMatchObject({ reachable: true, state: "no-bridge", bridge: null });
    expect(JSON.parse(readFileSync(join(data, "connect", "settings.json"), "utf8")).bridge).toBeNull();
    expect(await service.setName("Studio")).toMatchObject({ state: "no-bridge", bridge: null });
    // The page's «Usa il ponte di Cadrega» saves the address like any other.
    expect(await service.setBridge(DEFAULT_RELAY_URL)).toMatchObject({ reachable: true, state: "reachable", bridge: DEFAULT_RELAY_URL });
    // A relay of the person's is kept through the saves that do not name a bridge.
    await service.setBridge("wss://my-relay.workers.dev");
    await service.setReachable(false);
    expect(await service.setReachable(true)).toMatchObject({ bridge: "wss://my-relay.workers.dev" });
    expect(spawned).toEqual([]);
  });

  it("«Lavori da altri Computer» writes connect/settings.json jobsFromOthers, notifies the core with connect.jobs, and reads back through the view", async () => {
    const { service, data, events, core } = await installation("A");
    const sent: unknown[] = [];
    const writtenBeforeNotify: boolean[] = [];
    core.jobsSwitched = () => {
      // Sent after the settings file is written, using the exact desktop link message PEER_JOBS_SWITCHED.
      const disk = JSON.parse(readFileSync(join(data, "connect", "settings.json"), "utf8")) as { jobsFromOthers?: boolean };
      writtenBeforeNotify.push(disk.jobsFromOthers === true);
      notifyJobsSwitched({ connected: true, send: (msg) => sent.push(msg) });
    };
    expect((await service.view()).jobsFromOthers).toBe(false);
    expect((await connectSettingsWriter(data).read()).jobsFromOthers).toBe(false);
    const before = events.length;
    await service.setJobsFromOthers(true);
    expect((await connectSettingsWriter(data).read()).jobsFromOthers).toBe(true);
    expect((await service.view()).jobsFromOthers).toBe(true);
    expect(events.slice(before).some((e) => e.kind === "view")).toBe(true);
    expect(writtenBeforeNotify).toEqual([true]);
    expect(sent).toEqual([{ type: PEER_JOBS_SWITCHED }]);
    expect(PEER_JOBS_SWITCHED).toBe("connect.jobs");
    await service.setJobsFromOthers(false);
    expect((await connectSettingsWriter(data).read()).jobsFromOthers).toBe(false);
    expect((await service.view()).jobsFromOthers).toBe(false);
    expect(writtenBeforeNotify).toEqual([true, false]);
    expect(sent).toEqual([{ type: "connect.jobs" }, { type: "connect.jobs" }]);
    // Disconnected or missing channel is a no-op (never throws).
    expect(notifyJobsSwitched({ connected: false, send: () => { throw new Error("should not send"); } })).toBe(false);
    expect(notifyJobsSwitched(undefined)).toBe(false);
    // Wired in apps/desktop/main.ts so writing the switch sends PEER_JOBS_SWITCHED to the core.
    const mainSource = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
    expect(mainSource).toContain("notifyJobsSwitched(core)");
    service.close();
  });
  it("a change of the core's host is said to the page as it happens (GPT-6.2 Astra's A8)", async () => {
    const { service, events, data } = await installation("A");
    await connectSettingsWriter(data).patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    const before = events.length;
    await service.started();
    expect(events.slice(before).some((e) => e.kind === "view")).toBe(true);
    expect((await service.view()).thisMac.state).toBe("reachable");
  });
});

/**
 * A core as the helper meets it, saying what its manager would (connect-host.ts): every word names
 * the revision of the settings it applied. `answer` decides each ask: apply the settings now (the
 * word says them), or fail, or wait.
 */
function revisionCore(data: string) {
  let word: HostState | undefined;
  const listeners = new Set<(state: HostState) => void>();
  const asks: Array<{ apply: () => Promise<HostState>; fail: (error: Error) => void }> = [];
  const core: CoreConnect = {
    reconcile: () =>
      new Promise<HostState>((resolve, reject) =>
        asks.push({
          apply: async () => {
            const saved = await readConnectSettings(data);
            word = { state: !saved.reachable ? "off" : !saved.bridge ? "no-bridge" : "reachable", bridge: saved.bridge, applied: saved.revision };
            resolve(word);
            return word;
          },
          fail: reject,
        }),
      ),
    state: () => word,
    onState: (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
  };
  return {
    core,
    asks,
    /** The core speaks by itself (an event), with this word. */
    say(next: HostState) {
      word = next;
      for (const listener of listeners) listener(next);
    },
  };
}

describe("a confirmation is the confirmation of a revision (GPT-6.2 Astra's T1, F1)", () => {
  it("off saved: «stopping» while asked, «no-answer» when not answered, asked again with a bounded pause, «off» only for the revision saved", async () => {
    const root = await scratch();
    const data = join(root, "data");
    const on = await connectSettingsWriter(data).patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    const rig = revisionCore(data);
    // The core's last word: reachable, for the revision before.
    rig.say({ state: "reachable", bridge: "ws://127.0.0.1:9", applied: on.revision });
    const service = computers({ data, coreBundle: join(root, "core.mjs"), core: rig.core, powers: testPowers(data), send: () => {} });
    try {
      const switching = service.setReachable(false);
      await vi.waitFor(() => expect(rig.asks).toHaveLength(1));
      // Saved off; the core's word is of the revision before: never «Spento» yet.
      expect((await service.view()).thisMac).toMatchObject({ reachable: false, state: "stopping" });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      // The ask again is scheduled once the helper has read the file (real I/O): waited for here.
      const scheduled = async () => {
        for (let i = 0; i < 1000 && vi.getTimerCount() === 0; i++) await new Promise((r) => setImmediate(r));
        expect(vi.getTimerCount()).toBe(1);
      };
      rig.asks[0]!.fail(new Error("Il core di questo Mac non ha risposto"));
      expect(await switching).toMatchObject({ reachable: false, state: "no-answer" });
      await scheduled();
      // An «off» naming another revision (older here) confirms nothing.
      rig.say({ state: "off", bridge: "ws://127.0.0.1:9", applied: on.revision });
      expect((await service.view()).thisMac.state).toBe("no-answer");
      // Asked again after 1 s, then 2 s, … whoever spoke meanwhile.
      await vi.advanceTimersByTimeAsync(1000);
      expect(rig.asks).toHaveLength(2);
      rig.asks[1]!.fail(new Error("Il core di questo Mac non ha risposto"));
      await scheduled();
      await vi.advanceTimersByTimeAsync(1999);
      expect(rig.asks).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(rig.asks).toHaveLength(3);
      await rig.asks[2]!.apply();
      await vi.waitFor(async () => expect((await service.view()).thisMac.state).toBe("off"));
      // Confirmed: no more asks, however long.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(rig.asks).toHaveLength(3);
    } finally {
      vi.useRealTimers();
      service.close();
    }
  });

  it("«Pronto» of the bridge before is no «Pronto» for a bridge just changed; a newer revision than the one saved is no confirmation either", async () => {
    const root = await scratch();
    const data = join(root, "data");
    const first = await connectSettingsWriter(data).patch({ reachable: true, bridge: "ws://127.0.0.1:31" });
    const rig = revisionCore(data);
    rig.say({ state: "reachable", bridge: "ws://127.0.0.1:31", applied: first.revision });
    const service = computers({ data, coreBundle: join(root, "core.mjs"), core: rig.core, powers: testPowers(data), send: () => {} });
    try {
      const changing = service.setBridge("ws://127.0.0.1:32");
      await vi.waitFor(() => expect(rig.asks).toHaveLength(1));
      expect((await service.view()).thisMac).toMatchObject({ bridge: "ws://127.0.0.1:32", state: "starting" });
      // A word naming a revision that is not the one saved (here a made-up newer one): not a confirmation.
      rig.say({ state: "reachable", bridge: "ws://127.0.0.1:32", applied: "N".repeat(22) });
      expect((await service.view()).thisMac.state).toBe("starting");
      await rig.asks[0]!.apply();
      expect(await changing).toMatchObject({ bridge: "ws://127.0.0.1:32", state: "reachable" });
      // A pairing is offered only on «Pronto» as the page says it.
      expect((await service.view()).thisMac.state).toBe("reachable");
    } finally {
      service.close();
    }
  });

  it("a revision saved behind the helper's back (a restored file) is pursued when read, never taken as confirmed", async () => {
    const root = await scratch();
    const data = join(root, "data");
    const rig = revisionCore(data);
    const service = computers({ data, coreBundle: join(root, "core.mjs"), core: rig.core, powers: testPowers(data), send: () => {} });
    try {
      const started = service.started();
      await vi.waitFor(() => expect(rig.asks).toHaveLength(1));
      await rig.asks[0]!.apply();
      await started;
      expect((await service.view()).thisMac.state).toBe("off");
      // Another settings file put in place (a restore): its revision is not the one confirmed.
      const { writeFile: write } = await import("node:fs/promises");
      await write(join(data, "connect", "settings.json"), JSON.stringify({ reachable: true, bridge: "ws://127.0.0.1:9", name: null, revision: "R".repeat(22) })).catch(async () => {
        const { mkdir } = await import("node:fs/promises");
        await mkdir(join(data, "connect"), { recursive: true });
        await write(join(data, "connect", "settings.json"), JSON.stringify({ reachable: true, bridge: "ws://127.0.0.1:9", name: null, revision: "R".repeat(22) }));
      });
      expect((await service.view()).thisMac).toMatchObject({ reachable: true, state: "starting" });
      await vi.waitFor(() => expect(rig.asks).toHaveLength(2));
      await rig.asks[1]!.apply();
      await vi.waitFor(async () => expect((await service.view()).thisMac.state).toBe("reachable"));
    } finally {
      service.close();
    }
  });

  it("on saved and not answered: «no-answer» rather than «starting» for ever", async () => {
    const root = await scratch();
    const data = join(root, "data");
    const word: HostState = { state: "off", bridge: null };
    const core: CoreConnect = {
      reconcile: async () => {
        throw new Error("Il core di questo Mac non è ancora collegato");
      },
      state: () => word,
      onState: () => () => {},
    };
    const service = computers({ data, coreBundle: join(root, "core.mjs"), core, powers: testPowers(data), send: () => {} });
    try {
      expect(await service.setReachable(true)).toMatchObject({ reachable: true, state: "no-answer" });
    } finally {
      service.close();
    }
  });

  it("asked and never answered: «no-answer» once the patience is over, even before the ask fails", async () => {
    const root = await scratch();
    const data = join(root, "data");
    const rig = revisionCore(data);
    const service = computers({ data, coreBundle: join(root, "core.mjs"), core: rig.core, powers: testPowers(data), send: () => {} });
    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      void service.setReachable(true);
      await vi.waitFor(() => expect(rig.asks).toHaveLength(1));
      expect((await service.view()).thisMac.state).toBe("starting");
      await vi.advanceTimersByTimeAsync(CONFIRM_PATIENCE_MS + 1);
      expect((await service.view()).thisMac.state).toBe("no-answer");
    } finally {
      vi.useRealTimers();
      service.close();
    }
  });
});

describe("pairing through the helper, both sides", () => {
  it.each([false, true])("the code, words and names through Settings, then both paired (legacy names: %s)", async (legacy) => {
    const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
    cleanup.push(() => relay.close());
    const studio = await installation("Studio");
    const portatile = await installation("Portatile");
    // The Computer: reachable, its bridge, its room there (its host makes it; here directly), and its core asked.
    const studioName = legacy ? "A".repeat(64) : "Studio";
    const portableName = legacy ? "Mac mini" : "Portatile";
    await connectSettingsWriter(studio.data).patch({ reachable: true, bridge: relay.url, name: studioName });
    await withRoom(identityDir(studio.data), (token) => roomAt(token, relay.url));
    await portatile.service.setBridge(relay.url);
    await portatile.service.setName(portableName);
    if (legacy) {
      await writeFile(join(connectDir(studio.data), "settings.json"), JSON.stringify({ reachable: true, bridge: relay.url, name: "A".repeat(65) }));
      await writeFile(join(connectDir(portatile.data), "settings.json"), JSON.stringify({ bridge: relay.url, name: "Mac\ud800mini" }));
    }
    await studio.service.started();

    const offer = await studio.service.offer();
    const code = await studio.next("code");
    expect(code.id).toBe(offer.id);
    expect(code.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
    expect(code.expiresAt).toBeGreaterThan(Date.now());
    expect(studio.events.filter((e) => e.kind !== "view").map((e) => e.kind)).toEqual(["code"]);

    // Typed as a person types it: small letters, a dash, O for 0 and I or L for 1.
    const typed = `${code.code.slice(0, 5)}-${code.code.slice(5)}`.toLowerCase().replace(/0/g, "o").replace(/1/g, "l");
    const accept = await portatile.service.accept(typed);
    await studio.next("joined");
    const [hereWords, thereWords] = await Promise.all([studio.next("words"), portatile.next("words")]);
    expect(hereWords.words).toHaveLength(4);
    expect(thereWords.words).toEqual(hereWords.words);

    await portatile.service.answer(accept.id, true);
    expect(await studio.next("their-answer")).toMatchObject({ yes: true });
    await studio.service.answer(offer.id, true);
    expect(await portatile.next("their-answer")).toMatchObject({ yes: true });
    expect(await studio.next("their-name")).toMatchObject({ name: portableName });
    expect(await portatile.next("their-name")).toMatchObject({ name: studioName });

    const [computerDone, windowDone] = await Promise.all([studio.next("done"), portatile.next("done")]);
    expect(computerDone).toMatchObject({ outcome: "paired", other: { name: portableName } });
    expect(windowDone).toMatchObject({ outcome: "paired", other: { name: studioName } });

    // Each side's page sees the other.
    const onStudio = await studio.service.view();
    expect(onStudio.visitors).toEqual([expect.objectContaining({ name: portableName, pairedAt: expect.any(Number) })]);
    const onPortatile = await portatile.service.view();
    expect(onPortatile.computers).toEqual([expect.objectContaining({ id: windowDone.other.id, name: studioName, open: false })]);
    // Looked at at once after the pairing (F2, after the pilot): once that look has ended, what it
    // found (here no host serves the Studio), with the pairing's own contact kept.
    await vi.waitFor(async () => expect((await portatile.service.view()).computers[0]!.status.reach.checkedAt).toEqual(expect.any(Number)), { timeout: 10_000 });
    expect((await portatile.service.view()).computers[0]!.status.reach).toMatchObject({ lastContact: expect.any(Number) });

    // «Rimuovi» on the Computer: the window may no longer come in.
    await studio.service.removeVisitor(computerDone.other.id);
    expect((await studio.service.view()).visitors).toEqual([]);

    // «Dimentica» on the window: its pairing file, its window folder, its contact; nothing left.
    const pin = windowDone.other.id;
    await portatile.service.forget(pin);
    expect((await portatile.service.view()).computers).toEqual([]);
    await expect(stat(join(computersDir(portatile.data), `${pin}.json`))).rejects.toThrow();
    await expect(stat(windowDir(portatile.data, pin))).rejects.toThrow();
  });

  it("a code the bridge does not know is said as such; an id that is not a key is refused before any file", async () => {
    const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
    cleanup.push(() => relay.close());
    const window = await installation("Portatile");
    await window.service.setBridge(relay.url);
    await window.service.accept("4K7Q2-9MXA3");
    expect(await window.next("failed")).toMatchObject({ reason: "code-unknown" });
    await expect(window.service.accept("short")).rejects.toThrow(/dieci/);
    await expect(window.service.forget("../../somewhere")).rejects.toThrow();
  });

  it("the bridge's refusal is read from its status, never from words: 409 a code in use, a closed bridge unreachable; no host, port or URL in what is said", async () => {
    const { createServer } = await import("node:http");
    // A stand-in bridge that refuses every upgrade with one status (as the relay refuses a pairing's).
    const refusing = async (status: number) => {
      const server = createServer((_req, res) => void res.writeHead(404).end());
      server.on("upgrade", (_req, socket) => socket.end(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`));
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
      return (server.address() as { port: number }).port;
    };
    const closed = async () => {
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as { port: number }).port;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return port;
    };
    for (const [port, reason] of [[await refusing(409), "code-in-use"], [await refusing(404), "code-unknown"], [await closed(), "bridge-unreachable"]] as const) {
      const window = await installation("Portatile");
      await window.service.setBridge(`ws://127.0.0.1:${port}`);
      await window.service.accept("4K7Q2-9MXA3");
      const failed = await window.next("failed");
      expect(failed, JSON.stringify(failed)).toMatchObject({ reason });
      const said = JSON.stringify(failed);
      expect(said).not.toContain(String(port));
      expect(said).not.toContain("127.0.0.1");
      expect(said).not.toMatch(/wss?:\/\//);
    }
  });

  it("without the bridge's address, pairing across networks says it is not available", async () => {
    const window = await installation("Portatile");
    // The bridge taken away first: a new installation names Cadrega's own relay, and a code typed
    // there would be taken to it (no test goes there: default-relay.test.ts).
    await window.service.setBridge(null);
    await expect(window.service.accept("4K7Q2-9MXA3")).rejects.toThrow(/ponte/);
    // The one rule of a bridge's address (relayOrigin), said in the page's words.
    for (const bad of ["https://ponte.example", "ws://ponte.example", "wss://ponte.example/via", "ponte"]) await expect(window.service.setBridge(bad)).rejects.toThrow(/wss:\/\//);
    expect((await window.service.view()).thisMac.bridge).toBeNull();
    const computer = await installation("Studio");
    await computer.service.setBridge(null);
    await computer.service.setReachable(true);
    await expect(computer.service.offer()).rejects.toThrow(/ponte/);
  });

  it("the person's «no» ends both sides, and nothing is trusted or saved", async () => {
    const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
    cleanup.push(() => relay.close());
    const studio = await installation("Studio");
    const portatile = await installation("Portatile");
    await connectSettingsWriter(studio.data).patch({ reachable: true, bridge: relay.url });
    await withRoom(identityDir(studio.data), (token) => roomAt(token, relay.url));
    await studio.service.started();
    await portatile.service.setBridge(relay.url);
    const offer = await studio.service.offer();
    const accept = await portatile.service.accept((await studio.next("code")).code);
    await Promise.all([studio.next("words"), portatile.next("words")]);
    await portatile.service.answer(accept.id, false);
    await studio.service.answer(offer.id, true);
    expect(await studio.next("failed")).toMatchObject({ reason: "no-there" });
    expect(await portatile.next("failed")).toMatchObject({ reason: "no-here" });
    expect((await studio.service.view()).visitors).toEqual([]);
    expect((await portatile.service.view()).computers).toEqual([]);
  });
});
