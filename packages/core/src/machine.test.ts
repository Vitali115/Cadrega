import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { Bootstrap } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { own } from "../../shared/src/processes";
import { Engine } from "./engine";
import { detectMachine, kindOfBatteries, machineOnDemand } from "./machine";

/** This Mac's kind (machine.ts; guscio-centrale.md §23.4): pmset read, the one invocation, bootstrap. */
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

it("pmset's battery list: an internal battery is a laptop's, anything else a desktop's", () => {
  const laptop = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4653155)\t100%; charged; 0:00 remaining present: true\n";
  const desktop = "Now drawing from 'AC Power'\n";
  const ups = "Now drawing from 'AC Power'\n -CP1500PFCLCD (id=1234)\t100%; charging present: true\n";
  expect(kindOfBatteries(laptop)).toBe("laptop");
  expect(kindOfBatteries(desktop)).toBe("desktop");
  expect(kindOfBatteries(ups)).toBe("desktop");
  // A name that only mentions it is no battery's line.
  expect(kindOfBatteries("Now drawing from 'InternalBattery'\n")).toBe("desktop");
});

it("a check's core asks pmset nothing and says no kind: its bootstrap refuses every program it does not list", async () => {
  // check-core.cjs ends the core with 79 at the first program outside its list; pmset is not on it.
  expect(await detectMachine("darwin", { check: true })).toBeUndefined();
  expect(await detectMachine("linux", { check: true })).toBeUndefined();
});

it("this Mac's kind is asked at its first real need, once, never when the core starts (Astra's third reading)", async () => {
  const asked: string[] = [];
  const detect = async (platform: NodeJS.Platform = process.platform, { check = false } = {}) => (asked.push(`${platform} ${check}`), "desktop" as const);
  const said: string[] = [];
  const kind = machineOnDemand(false, detect, (line) => said.push(line));
  // The core started: nothing asked, nothing known; its bootstrap says no kind.
  expect(asked).toEqual([]);
  expect(kind.now()).toBeUndefined();
  // A paired Mac's hello says it (connect-host.ts `machine-wanted`): asked once, then known.
  expect(await Promise.all([kind.ask(), kind.ask()])).toEqual(["desktop", "desktop"]);
  expect(await kind.ask()).toBe("desktop");
  expect(asked).toEqual([`${process.platform} false`]);
  expect(said).toHaveLength(1);
  expect(kind.now()).toBe("desktop");
  // In a check, asked as a check's (detectMachine then starts nothing).
  const checked: string[] = [];
  await machineOnDemand(true, async (_platform?: NodeJS.Platform, { check = false } = {}) => (checked.push(String(check)), undefined)).ask();
  expect(checked).toEqual(["true"]);
});

it("the main line's core.json: a core writes no machine kind in it", () => {
  // server.ts `writeCoreRecord(...)`: what a resident core says of itself, as before S1.
  const server = readFileSync(join(import.meta.dirname, "server.ts"), "utf8");
  const at = server.indexOf("writeCoreRecord(dataDir, {");
  const record = server.slice(at, server.indexOf("});", at));
  expect(at).toBeGreaterThan(0);
  expect(record).not.toMatch(/machine/);
  expect(server).not.toMatch(/^const machine = await/m);
});

it("Linux is a server; another system says nothing", async () => {
  expect(await detectMachine("linux")).toBe("server");
  expect(await detectMachine("win32")).toBeUndefined();
});

it("pmset is asked exactly `-g batt`, in this module's own environment, and nothing else runs for this reason", () => {
  const kind = own("machine kind");
  expect(() => kind.execFile("/usr/bin/pmset", ["-g", "ps"], () => {})).toThrow(/is asked exactly `-g batt`/);
  expect(() => kind.execFile("/usr/bin/pmset", ["sleepnow"], () => {})).toThrow(/is asked exactly `-g batt`/);
  expect(() => kind.execFile("/usr/bin/pmset", ["-g", "batt"], { env: { PATH: "/tmp" } }, () => {})).toThrow(/its environment is this module's own/);
  expect(() => kind.execFile("/bin/ps", ["-g", "batt"], () => {})).toThrow(/not allowed for machine kind/);
  expect(() => kind.spawn("/usr/bin/pmset", ["-g", "batt"])).toThrow(/spawn is not how machine kind starts/);
});

it("bootstrap says this core's kind, when it found one", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-machine-test-"));
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "page", "session", "history", "turns", "questions", "outbox", "executions"].map((method) => [method, async (...args: any[]) => (db as any)[method](...args)]),
  ) as AsyncPersistence;
  const engine = new Engine(storage, {}, { defaultCwd: root, maxRuns: 6, machine: () => "laptop", history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  expect(((await engine.request({ method: "bootstrap" })) as Bootstrap).machine).toBe("laptop");
});
