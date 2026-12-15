import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { STOP_UNCONFIRMED, type ScreenWatchState } from "../../packages/contracts/src/computers";

/**
 * The screen of a Computer as Settings › Computer serves it (docs/connect.md, «Lo schermo di un
 * Computer»), on both Macs, with stand-ins for the core and for the viewing's process (never the real
 * Screen Sharing): on the Computer the consent per paired Mac, who looks, and «Interrompi», which takes
 * the consent away BEFORE the confirmed stop; on this Mac «Schermo» (one viewing per Computer,
 * registered before its first wait), its states, and «Chiudi», which ends the life line and waits for
 * the process.
 */
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const { computers } = await import("./computers");
const { computersDir, identityDir } = await import("../../packages/connect/src/app-files");
const { saveComputer } = await import("../../packages/connect/src/computer-file");
const { loadIdentity } = await import("../../packages/connect/src/identity");
const { screenAllowed, trustDevice } = await import("../../packages/connect/src/trust");
const { screenEventLine } = await import("../../packages/connect/src/screen");

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A viewing's process as the helper sees one: stdin (its life line), stdout (its events), its exit. */
function fakeViewing() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null, kill: () => true });
  const say = (line: string) => child.stdout.write(line);
  // Its life line: stdin's end ends it, as the real one does.
  child.stdin.on("finish", () => {
    say(screenEventLine({ kind: "closed", why: "closed" }));
    setImmediate(() => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
    });
  });
  child.stdin.resume();
  return { child: child as unknown as ChildProcess & { stdin: PassThrough }, say };
}

async function setup({ stateUnavailable = false, confirmed = true } = {}) {
  const data = await mkdtemp(join(tmpdir(), "computers-screen-"));
  dirs.push(data);
  await mkdir(join(data, "connect"), { recursive: true, mode: 0o700 });
  await loadIdentity(identityDir(data));
  const other = (await loadIdentity(join(data, "the-other-mac"))).fingerprint;
  await trustDevice(identityDir(data), other, "MacBook Pro");
  await saveComputer(computersDir(data), { name: "Mac mini", pin: other, identity: identityDir(data), remote: { host: "127.0.0.1", port: 1 } }, { data });
  const coreBundle = join(data, "core.mjs");
  await writeFile(coreBundle, "// fixture");
  const order: string[] = [];
  let watch: { peer: string; state: ScreenWatchState } | null = null;
  const screenListeners = new Set<(w: typeof watch) => void>();
  const started: Array<ReturnType<typeof fakeViewing>> = [];
  const shown: number[] = [];
  let starting: Promise<void> | undefined;
  const service = computers({
    data,
    coreBundle,
    send: () => {},
    core: {
      onState: () => () => {},
      state: () => undefined,
      reconcile: async () => ({ state: "off", bridge: null }),
      screen: async () => {
        if (stateUnavailable) throw new Error("status unavailable");
        return watch;
      },
      onScreen: (listener: (w: typeof watch) => void) => (screenListeners.add(listener), () => screenListeners.delete(listener)),
      stopScreen: async (peer: string) => {
        // The consent is already gone when the stop is asked.
        order.push(`stop ${peer === other} consent ${await screenAllowed(identityDir(data), other)}`);
        if (confirmed) watch = null;
        return confirmed;
      },
    },
    powers: {
      openWindow: async () => {
        throw new Error("no window in this test");
      },
      removeFiles: async () => {},
      finishForgetting: async () => {},
      startScreen: async () => {
        await starting;
        const viewing = fakeViewing();
        started.push(viewing);
        return viewing.child;
      },
      showScreen: async (port: number) => void shown.push(port),
    },
  } as never);
  const look = (state: ScreenWatchState | null) => {
    watch = state ? { peer: other, state } : null;
    for (const l of screenListeners) l(watch);
  };
  return { data, other, service, order, started, shown, look, hold: (p: Promise<void>) => (starting = p) };
}

it("on the Computer: off by default; on for that Mac; who looks is said; «Interrompi» takes the consent away first, then the stop is confirmed", async () => {
  const { data, other, service, order, look } = await setup();
  try {
    expect((await service.view()).visitors).toEqual([expect.objectContaining({ id: other, screen: false })]);
    await service.setScreen(other, true);
    expect(await screenAllowed(identityDir(data), other)).toBe(true);
    look("open");
    expect((await service.view()).visitors[0]).toMatchObject({ screen: true, watching: "open" });
    look("waiting");
    expect((await service.view()).visitors[0]).toMatchObject({ screen: true, watching: "waiting" });
    await service.stopScreen(other);
    expect(order).toEqual(["stop true consent false"]);
    expect(await screenAllowed(identityDir(data), other)).toBe(false);
    const stopped = await service.view();
    expect(stopped.screenWatchingKnown).toBe(true);
    const after = stopped.visitors[0]!;
    expect(after.screen).toBe(false);
    expect(after.watching).toBeUndefined();
    // Turned off while it looks: the same confirmed stop.
    await service.setScreen(other, true);
    look("open");
    await service.setScreen(other, false);
    expect(order).toEqual(["stop true consent false", "stop true consent false"]);
    // Only a computer of the list can be given it.
    await expect(service.setScreen("A".repeat(43), true)).rejects.toThrow(/Chi può entrare/);
  } finally {
    service.close();
  }
});

it.each([true, false])("switching off asks for a stop with viewing status unavailable (confirmed: %s)", async (confirmed) => {
  const { service, other, look, order, data } = await setup({ stateUnavailable: true, confirmed });
  try {
    await service.setScreen(other, true);
    look("open");
    const state = await service.view();
    expect(state.visitors[0]?.watching).toBeUndefined();
    expect(state.screenWatchingKnown).toBeUndefined();
    const stopping = service.setScreen(other, false);
    if (confirmed) await expect(stopping).resolves.toBeUndefined();
    else await expect(stopping).rejects.toThrow(STOP_UNCONFIRMED);
    expect(order).toEqual(["stop true consent false"]);
    expect(await screenAllowed(identityDir(data), other)).toBe(false);
  } finally {
    service.close();
  }
});

it("on this Mac: «Schermo» is one viewing per Computer, registered before its first wait; ready opens Screen Sharing on its port; «Chiudi» ends the life line and waits for the process", async () => {
  const { other, service, started, shown, hold } = await setup();
  try {
    let release!: () => void;
    hold(new Promise<void>((r) => (release = r)));
    const first = service.openScreen(other);
    // A second «Schermo» while the first is starting does nothing.
    await service.openScreen(other);
    expect((await service.view()).computers[0]!.screen).toEqual({ state: "starting" });
    release();
    await first;
    expect(started).toHaveLength(1);
    started[0]!.say(screenEventLine({ kind: "ready", port: 50555 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(shown).toEqual([50555]);
    expect((await service.view()).computers[0]!.screen).toEqual({ state: "ready" });
    started[0]!.say(screenEventLine({ kind: "active" }));
    await new Promise((r) => setTimeout(r, 20));
    expect((await service.view()).computers[0]!.screen).toEqual({ state: "active" });
    started[0]!.say(screenEventLine({ kind: "waiting" }));
    await new Promise((r) => setTimeout(r, 20));
    expect((await service.view()).computers[0]!.screen).toEqual({ state: "waiting" });
    started[0]!.say(screenEventLine({ kind: "active" }));
    await new Promise((r) => setTimeout(r, 20));
    expect((await service.view()).computers[0]!.screen).toEqual({ state: "active" });
    expect(shown).toEqual([50555]);
    await service.closeScreen(other);
    const tile = (await service.view()).computers[0]!;
    expect(tile.screen).toBeUndefined();
    expect(tile.screenEnd).toMatchObject({ why: "closed" });
    // Its end as the process said it, when it ends by itself.
    await service.openScreen(other);
    started[1]!.say(screenEventLine({ kind: "closed", why: "stopped" }));
    started[1]!.child.emit("exit", 0, null);
    await new Promise((r) => setTimeout(r, 20));
    expect((await service.view()).computers[0]!.screenEnd).toMatchObject({ why: "stopped" });
    // Too soon after the last attempt: the Computer's seconds reach the tile, for its words.
    await service.openScreen(other);
    started[2]!.say(screenEventLine({ kind: "closed", why: "later", after: 7 }));
    started[2]!.child.emit("exit", 6, null);
    await new Promise((r) => setTimeout(r, 20));
    expect((await service.view()).computers[0]!.screenEnd).toMatchObject({ why: "later", after: 7 });
  } finally {
    service.close();
  }
});

it.each(["off", "no-service", "not-apple", "unverified", "busy", "later", "unsupported", "closing"] as const)(
  "a first-stream refusal (%s) never asks the helper to start Screen Sharing", async (why) => {
    const { other, service, started, shown } = await setup();
    try {
      await service.openScreen(other);
      expect((await service.view()).computers[0]!.screen).toEqual({ state: "starting" });
      const child = started[0]!;
      const after = why === "later" ? { after: 7 } : {};
      child.say(screenEventLine({ kind: "closed", why, ...after }));
      child.child.emit("exit", 6, null);
      const tile = (await service.view()).computers[0]!;
      expect(tile.screen).toBeUndefined();
      expect(tile.screenEnd).toMatchObject({ why, ...after });
      expect(shown).toEqual([]);
    } finally {
      service.close();
    }
  },
);
