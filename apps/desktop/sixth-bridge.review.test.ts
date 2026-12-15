import { beforeAll, afterAll, it, expect, vi } from "vitest";
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import { mkdtemp, rm, writeFile, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { connectHost } from "../../packages/core/src/connect-host";
import { remoteCredentialOf } from "../../packages/core/src/connect-proof";
import { readRoom, seatOf, ticket } from "../../packages/connect/src/room";
import {
  identityDir,
  connectSettingsWriter,
} from "../../packages/connect/src/app-files";
import { loadIdentity } from "../../packages/connect/src/identity";
import { fakeCore } from "../../packages/connect/src/fake-core";
import { startNodeRelay } from "../../services/relay/src/node";
import { ticketSeat } from "../../services/relay/src/protocol";
import {
  BRIDGE_SAY,
  thisMacSay,
  offerSay,
} from "../../apps/renderer/src/settings/computersWords";

/**
 * GPT-6.2 Astra's sixth reading of 5770fd67 (review-tests/sixth-bridge.review.test.ts), as she wrote
 * it; only the import paths are this folder's. S1 (the visitors' words while Off is not confirmed),
 * S2 (a bridge replaced, and the interrupted move), S3 (a name is no registration: the core reads the
 * host's events alone), S4 (what the bridge keeps), and the old room file with `owed`.
 */

let buildDir: string, cli: string;
beforeAll(async () => {
  buildDir = await mkdtemp(join(tmpdir(), "review-sixth-cli-"));
  cli = join(buildDir, "connect.mjs");
  await build({
    entryPoints: [resolve("packages/connect/src/main.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: cli,
    logLevel: "silent",
    banner: {
      js: 'import {createRequire} from "node:module"; const require=createRequire(import.meta.url);',
    },
  });
});
afterAll(async () => {
  await rm(buildDir, { recursive: true, force: true });
});

async function fixture() {
  const data = await realpath(
    await mkdtemp(join(tmpdir(), "review-sixth-data-")),
  );
  const core = await fakeCore(data);
  const record = () => ({
    dataDir: data,
    pid: process.pid,
    url: core.url,
    startedAt: core.file.startedAt,
    build: "test",
    remote: remoteCredentialOf(core.file.token),
  });
  const dir = identityDir(data),
    store = connectSettingsWriter(data);
  const owner = () =>
    connectHost({ dataDir: data, connectBundle: cli, record });
  return {
    data,
    dir,
    store,
    owner,
    record,
    async close() {
      await core.close();
      await rm(data, { recursive: true, force: true });
    },
  };
}

it.each(["original", "new"])(
  "after real forget and interrupted unlink, restarting at the %s bridge uses the correct room and ticket",
  async (target) => {
    const f = await fixture(),
      a = await startNodeRelay({ listen: "127.0.0.1:0" }),
      b = await startNodeRelay({ listen: "127.0.0.1:0" });
    let owner = f.owner();
    try {
      await f.store.patch({ reachable: true, bridge: a.url });
      await owner.reconcile();
      await vi.waitFor(() => expect(owner.state.state).toBe("reachable"), {
        timeout: 4000,
      });
      const old = (await readRoom(f.dir))!,
        seat = seatOf(old, "known-window");
      const original = ticket(old, seat, Date.now() + 60000);
      await owner.close();
      expect(Object.keys(a.kept())).toHaveLength(1);
      const hook = join(f.data, "interrupt.cjs");
      await writeFile(
        hook,
        `const fs=require("node:fs"),rm=fs.rmSync;fs.rmSync=function(file,...args){
  if(file===${JSON.stringify(join(f.dir, "connect-room.json"))})process.exit(92);
  return rm.call(this,file,...args);};require("node:module").syncBuiltinESMExports();`,
      );
      const child = spawn(
        process.execPath,
        [
          "--require",
          hook,
          cli,
          "host",
          "--core-from-stdin",
          "--data",
          f.data,
          "--identity",
          f.dir,
          "--listen",
          "127.0.0.1:0",
          "--relay",
          b.url,
          "--move-room",
        ],
        { stdio: ["pipe", "ignore", "ignore"] },
      );
      const ended = once(child, "exit");
      const guard = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        child.stdin.on("error", () => {});
        child.stdin.write(JSON.stringify(f.record()) + "\n");
        expect((await ended)[0]).toBe(92);
      } finally {
        clearTimeout(guard);
        if (child.exitCode === null && !child.signalCode) {
          child.kill("SIGKILL");
          await ended;
        }
      }
      expect(Object.keys(a.kept())).toHaveLength(0);
      expect((await readRoom(f.dir))!.room).toBe(old.room);
      const relay = target === "new" ? b : a;
      await f.store.patch({ bridge: relay.url });
      owner = f.owner();
      await owner.reconcile();
      await vi.waitFor(() => expect(owner.state.state).toBe("reachable"), {
        timeout: 4000,
      });
      const current = (await readRoom(f.dir))!;
      expect(current.relay).toBe(relay.url);
      expect(current.room === old.room).toBe(target === "original");
      expect(
        await ticketSeat(current.publicKey, current.room, original, Date.now()),
      ).toBe(target === "original" ? seat : undefined);
    } finally {
      await owner.close();
      await a.close();
      await b.close();
      await f.close();
    }
  },
  15000,
);

it("an unavailable replacement invalidates old tickets even if the user changes the bridge back", async () => {
  const f = await fixture(),
    a = await startNodeRelay({ listen: "127.0.0.1:0" }),
    owner = f.owner();
  const quiet = createServer(),
    sockets = new Set<Socket>();
  quiet.on("connection", (s) => {
    sockets.add(s);
    s.on("error", () => {});
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => quiet.listen(0, "127.0.0.1", resolve));
  try {
    const addr = quiet.address();
    if (!addr || typeof addr === "string") throw Error("no port");
    const b = "ws://127.0.0.1:" + addr.port;
    await f.store.patch({ reachable: true, bridge: a.url });
    await owner.reconcile();
    await vi.waitFor(() => expect(owner.state.state).toBe("reachable"), {
      timeout: 4000,
    });
    const old = (await readRoom(f.dir))!,
      original = ticket(old, seatOf(old, "known"), Date.now() + 60000);
    await f.store.patch({ bridge: b });
    await owner.reconcile();
    await vi.waitFor(() => expect(sockets.size).toBeGreaterThan(0), {
      timeout: 4000,
    });
    expect(owner.state.state).toBe("connecting");
    expect((await readRoom(f.dir))!.relay).toBe(b);
    expect(Object.keys(a.kept())).toHaveLength(0);
    for (const s of sockets) s.destroy();
    await f.store.patch({ bridge: a.url });
    await owner.reconcile();
    await vi.waitFor(() => expect(owner.state.state).toBe("reachable"), {
      timeout: 9000,
    });
    const active = (await readRoom(f.dir))!;
    expect(
      await ticketSeat(active.publicKey, active.room, original, Date.now()),
    ).toBeUndefined();
    expect(BRIDGE_SAY).toMatch(
      /riabbin|abbinare di nuovo|nuovo abbinamento|abbinamenti.*(perd|scad)/i,
    );
  } finally {
    for (const s of sockets) s.destroy();
    await owner.close();
    await a.close();
    await new Promise<void>((resolve) => quiet.close(() => resolve()));
    await f.close();
  }
}, 18000);

it("a host startup diagnostic is not a registration confirmation", async () => {
  const f = await fixture(),
    owner = f.owner();
  const silent = createServer(),
    sockets = new Set<Socket>();
  silent.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("error", () => {});
  });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  try {
    await loadIdentity(f.dir, "the relay knows this Computer's room");
    const addr = silent.address();
    if (!addr || typeof addr === "string") throw Error("no port");
    await f.store.patch({
      reachable: true,
      bridge: "ws://127.0.0.1:" + addr.port,
    });
    await owner.reconcile();
    await vi.waitFor(() => expect(sockets.size).toBeGreaterThan(0), {
      timeout: 4000,
    });
    expect(owner.state.state).toBe("connecting");
  } finally {
    for (const s of sockets) s.destroy();
    await owner.close();
    await new Promise<void>((resolve) => silent.close(() => resolve()));
    await f.close();
  }
}, 10000);

it("an old room with owed is read without applying or rewriting its debts", async () => {
  const { withRoom, roomAt } = await import("../../packages/connect/src/room");
  const f = await fixture();
  try {
    const room = await withRoom(f.dir, (h) => roomAt(h, "ws://127.0.0.1:1"));
    const path = join(f.dir, "connect-room.json");
    const stored = JSON.parse(await readFile(path, "utf8"));
    stored.owed = [{ ...stored, relay: "ws://127.0.0.1:2" }];
    const text = JSON.stringify(stored);
    await writeFile(path, text);
    const loaded = await withRoom(f.dir, (h) => roomAt(h));
    expect(loaded.room).toBe(room.room);
    expect(loaded).not.toHaveProperty("owed");
    expect(await readFile(path, "utf8")).toBe(text);
  } finally {
    await f.close();
  }
});

it.each(["stopping", "no-answer"] as const)(
  "the visitors section promises no exclusion while Off is %s",
  (state) => {
    const mac = { reachable: false, state, name: "studio", bridge: null, direct: true };
    expect(thisMacSay(mac).word).not.toBe("Spento");
    expect(offerSay(mac)).not.toContain("non entra nessuno");
  },
);

it("the privacy description remains true after a registered room's last socket closes", async () => {
  const { hostRoom } = await import("../../packages/connect/src/room-rig");
  const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
  const dir = await mkdtemp(join(tmpdir(), "review-sixth-retention-"));
  let host: Awaited<ReturnType<typeof hostRoom>> | undefined;
  try {
    host = await hostRoom(dir, relay.url, {
      admits: async () => false,
      accept: () => {
        throw Error("unexpected client");
      },
    });
    await host.ready;
    await host.close();
    host = undefined;
    expect(
      Object.values(relay.kept()).flatMap((fields) => Object.keys(fields)),
    ).toEqual(expect.arrayContaining(["key", "wake"]));
    const page = await readFile(
      resolve("apps/renderer/src/settings/ComputerSettings.tsx"),
      "utf8",
    );
    expect(page.includes("e non tiene nulla.")).toBe(false);
  } finally {
    await host?.close();
    await relay.close();
    await rm(dir, { recursive: true, force: true });
  }
});

vi.mock("electron", () => ({
  app: {},
  globalShortcut: {},
  nativeImage: {},
  session: {},
  shell: {},
  systemPreferences: {},
}));
it("the real host remains registered when the helper cannot deliver Off and the visitors text says nobody can enter", async () => {
  const { computers } = await import("./computers");
  const f = await fixture(),
    owner = f.owner(),
    a = await startNodeRelay({ listen: "127.0.0.1:0" });
  let lost = false;
  const service = computers({
    data: f.data,
    send: () => {},
    powers: { finishForgetting: async () => {} },
    core: {
      state: () => owner.state,
      onState: owner.onState,
      reconcile: async () => {
        if (lost) throw Error("fake desktop link disconnected");
        return owner.reconcile();
      },
    },
  } as never);
  try {
    await f.store.patch({ reachable: true, bridge: a.url });
    await service.started();
    await vi.waitFor(() => expect(owner.state.state).toBe("reachable"), {
      timeout: 4000,
    });
    lost = true;
    const mac = await service.setReachable(false);
    expect(mac.state).toBe("no-answer");
    expect(owner.state.state).toBe("reachable");
    expect(a.held().some((s) => s.role === "host" && s.authed)).toBe(true);
    expect(offerSay(mac)).not.toContain("non entra nessuno");
  } finally {
    service.close();
    await owner.close();
    await a.close();
    await f.close();
  }
});
