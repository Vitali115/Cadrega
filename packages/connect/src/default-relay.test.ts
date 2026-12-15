import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_RELAY_URL as CONTRACT_DEFAULT } from "../../contracts/src/computers";
import { DEFAULT_RELAY_URL, DEFAULT_SETTINGS, connectDir, connectSettingsWriter, readConnectSettings } from "./app-files";
import { DEFAULT_RELAY_URL as ROOM_DEFAULT, relayOrigin } from "./room";
import { stage } from "./rig";

/**
 * Cadrega's own relay as the default bridge (docs/connect.md, «The default relay»): named by a
 * Computer that never saved one, never put in place of what a person saved (an address of theirs,
 * or none), and never dialled by reading. Nothing here opens a socket: these are files and values.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { scratch } = stage(cleanup);

const settingsPath = (data: string) => join(connectDir(data), "settings.json");
const onDisk = (data: string) => JSON.parse(readFileSync(settingsPath(data), "utf8")) as Record<string, unknown>;
/** A settings file written by hand, as an older build or a person would leave it. */
async function written(value: unknown) {
  const data = join(await scratch(), "data");
  await mkdir(connectDir(data), { recursive: true, mode: 0o700 });
  await writeFile(settingsPath(data), JSON.stringify(value), { mode: 0o600 });
  return data;
}

describe("the default relay", () => {
  it("is one address, said in one place, and is its own origin", () => {
    expect(DEFAULT_RELAY_URL).toBe("wss://relay.cadrega.app");
    expect(ROOM_DEFAULT).toBe(DEFAULT_RELAY_URL);
    expect(CONTRACT_DEFAULT).toBe(DEFAULT_RELAY_URL);
    // Kept as `relayOrigin` keeps every bridge: what is saved equals what is compared.
    expect(relayOrigin(DEFAULT_RELAY_URL)).toBe(DEFAULT_RELAY_URL);
    expect(relayOrigin(`${DEFAULT_RELAY_URL}/`)).toBe(DEFAULT_RELAY_URL);
  });

  it("is written in the sources once: every other module takes the constant", () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "ios" || name === "connect-ios") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\.(ts|tsx|mjs)$/.test(name) && readFileSync(path, "utf8").includes("relay.cadrega.app")) found.push(relative(".", path));
      }
    };
    for (const root of ["packages", "apps/desktop", "apps/renderer/src", "scripts"]) if (existsSync(root)) walk(root);
    expect(found).toEqual(["packages/contracts/src/computers.ts"]);
  });
});

describe("a new installation", () => {
  it("is off, names Cadrega's own relay, and reading it makes no file and no folder", async () => {
    const root = await scratch();
    const data = join(root, "data");
    const read = await readConnectSettings(data);
    expect(read).toEqual(DEFAULT_SETTINGS);
    expect(read).toMatchObject({ reachable: false, bridge: "wss://relay.cadrega.app", direct: false, browserFromOthers: false, jobsFromOthers: false, name: null });
    expect(read.revision).toMatch(/^legacy-/);
    // The writer's read is the same read: nothing made either.
    expect(await connectSettingsWriter(data).read()).toEqual(read);
    expect(existsSync(data)).toBe(false);
    expect(await readdir(root)).toEqual([]);
  });

  it("turned on keeps Cadrega's own relay, and says so in the file", async () => {
    const data = join(await scratch(), "data");
    const on = await connectSettingsWriter(data).patch({ reachable: true });
    expect(on).toMatchObject({ reachable: true, bridge: DEFAULT_RELAY_URL });
    expect(onDisk(data)).toMatchObject({ reachable: true, bridge: "wss://relay.cadrega.app" });
    // Any other first save names it too: the file always says which bridge this Computer is on.
    const other = join(await scratch(), "data");
    await connectSettingsWriter(other).patch({ name: "Studio" });
    expect(onDisk(other)).toMatchObject({ reachable: false, bridge: "wss://relay.cadrega.app", name: "Studio" });
  });
});

describe("a bridge the person took away", () => {
  it("is saved as null and read as none, save after save", async () => {
    const data = join(await scratch(), "data");
    const writer = connectSettingsWriter(data);
    await writer.patch({ reachable: true });
    expect((await writer.patch({ bridge: null })).bridge).toBeNull();
    // In the file it is a null, not an absent field: an absent one would read as the default.
    expect(Object.hasOwn(onDisk(data), "bridge")).toBe(true);
    expect(onDisk(data).bridge).toBeNull();
    expect((await readConnectSettings(data)).bridge).toBeNull();
    for (const change of [{ name: "Studio" }, { reachable: false }, { reachable: true }, { direct: true }, { jobsFromOthers: true }, { bridge: undefined }]) {
      expect((await writer.patch(change)).bridge, JSON.stringify(change)).toBeNull();
      expect(onDisk(data).bridge, JSON.stringify(change)).toBeNull();
    }
    expect(await readConnectSettings(data)).toMatchObject({ reachable: true, bridge: null, name: "Studio" });
  });

  it("stays none in a file written with an explicit null, whatever else it holds", async () => {
    for (const value of [{ bridge: null }, { reachable: true, bridge: null }, { reachable: true, bridge: null, name: "Studio", revision: "R".repeat(22) }]) {
      const data = await written(value);
      expect((await readConnectSettings(data)).bridge, JSON.stringify(value)).toBeNull();
    }
  });

  it("comes back only when the person names one: Cadrega's own, or theirs", async () => {
    const data = join(await scratch(), "data");
    const writer = connectSettingsWriter(data);
    await writer.patch({ bridge: null });
    expect((await writer.patch({ bridge: DEFAULT_RELAY_URL })).bridge).toBe("wss://relay.cadrega.app");
    await writer.patch({ bridge: null });
    expect((await writer.patch({ bridge: "wss://my-relay.workers.dev" })).bridge).toBe("wss://my-relay.workers.dev");
  });
});

describe("a relay of the person's", () => {
  it("is kept untouched by reads and by every save that does not name a bridge", async () => {
    const data = await written({ reachable: true, bridge: "wss://my-relay.workers.dev", name: "Studio", revision: "R".repeat(22) });
    const before = readFileSync(settingsPath(data), "utf8");
    expect(await readConnectSettings(data)).toMatchObject({ reachable: true, bridge: "wss://my-relay.workers.dev", name: "Studio", revision: "R".repeat(22) });
    // A read rewrites nothing: no migration of a saved address, ever.
    expect(readFileSync(settingsPath(data), "utf8")).toBe(before);
    const writer = connectSettingsWriter(data);
    for (const change of [{ reachable: false }, { reachable: true }, { name: "Casa" }, { direct: true }, { browserFromOthers: true }, { bridge: undefined }, {}]) {
      expect((await writer.patch(change)).bridge, JSON.stringify(change)).toBe("wss://my-relay.workers.dev");
      expect(onDisk(data).bridge, JSON.stringify(change)).toBe("wss://my-relay.workers.dev");
    }
  });

  it("on this Mac's loopback is kept as well", async () => {
    const data = await written({ reachable: true, bridge: "ws://127.0.0.1:8787" });
    expect((await readConnectSettings(data)).bridge).toBe("ws://127.0.0.1:8787");
  });
});

describe("a file that says something else", () => {
  it("with no bridge field at all (an older file, an empty one) names Cadrega's own relay", async () => {
    for (const value of [{}, { name: "Studio" }, { reachable: false, name: null }]) {
      const data = await written(value);
      expect((await readConnectSettings(data)).bridge, JSON.stringify(value)).toBe(DEFAULT_RELAY_URL);
    }
  });

  it("with a bridge that is no relay's address is none, never Cadrega's own", async () => {
    for (const bridge of ["http://bridge.example", "ws://bridge.example", "wss://bridge.example/path", "ponte", "", 7, false, {}, []]) {
      const data = await written({ reachable: true, bridge });
      expect((await readConnectSettings(data)).bridge, JSON.stringify(bridge)).toBeNull();
    }
  });
});
