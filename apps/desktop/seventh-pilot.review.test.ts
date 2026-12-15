import { beforeAll, afterAll, it, expect, vi } from "vitest";
import { mkdtemp, mkdir, rm, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { build } from "esbuild";
import { computers } from "./computers";
import { createComputersStore } from "../../apps/renderer/src/settings/computersStore";
import { fakeCore } from "../../packages/connect/src/fake-core";
import {
  identityDir,
  connectSettingsWriter,
  pairedComputers,
} from "../../packages/connect/src/app-files";
import { connectHost } from "../../packages/core/src/connect-host";
import { remoteCredentialOf } from "../../packages/core/src/connect-proof";
import { startNodeRelay } from "../../services/relay/src/node";
import type {
  ComputersBridge,
  PairingEvent,
} from "../../packages/contracts/src/computers";

/**
 * GPT-6.2 Astra's seventh reading of c9af326b (review-tests/seventh-pilot.review.test.ts), as she
 * wrote it; only the import paths are this folder's. A pairing offered from the command line while
 * Settings › Computer is open: the page's list follows the trust list (the helper watches its
 * folder), the bridge question does not depend on that list, and the command ends once paired.
 */
vi.mock("electron", () => ({
  app: {},
  globalShortcut: {},
  nativeImage: {},
  session: {},
  shell: {},
  systemPreferences: {},
}));

const end: Array<() => Promise<unknown> | void> = [];
let root: string,
  persisted: number,
  freshVisitors: number,
  displayedVisitors: number,
  visitorsAfterReopening: number;
let pairedLine = false,
  aliveBeforeEof = false,
  aliveWithClosedInput = false;
let confirmShown: boolean,
  changed: boolean,
  wordsAgreed = false,
  exitCode: number | null;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "seventh-pilot-")));
  end.push(() => rm(root, { recursive: true, force: true }));
  const mini = join(root, "mini"),
    window = join(root, "window");
  await mkdir(mini);
  await mkdir(window);
  const bundle = join(root, "connect.mjs");
  await build({
    entryPoints: [resolve("packages/connect/src/main.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: bundle,
    logLevel: "silent",
    banner: {
      js: 'import {createRequire} from "node:module"; const require=createRequire(import.meta.url);',
    },
  });
  const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
  end.push(() => relay.close());
  const core = await fakeCore(mini);
  end.push(() => core.close());
  const manager = connectHost({
    dataDir: mini,
    connectBundle: bundle,
    record: () => ({
      dataDir: mini,
      pid: process.pid,
      url: core.url,
      startedAt: core.file.startedAt,
      build: "review",
      remote: remoteCredentialOf(core.file.token),
    }),
  });
  end.push(() => manager.close());
  const disks = connectSettingsWriter(mini);
  await disks.patch({ bridge: relay.url, reachable: true });
  await connectSettingsWriter(window).patch({
    bridge: relay.url,
    reachable: false,
  });
  const listeners = new Set<(value: any) => void>();
  const miniService = computers({
    data: mini,
    coreBundle: bundle,
    powers: { finishForgetting: async () => {} },
    core: {
      state: () => manager.state,
      onState: manager.onState,
      reconcile: manager.reconcile,
    },
    send: (e: any) => {
      for (const cb of listeners) cb(e);
    },
  } as never);
  end.push(() => miniService.close());
  await miniService.started();
  await vi.waitFor(() => expect(manager.state.state).toBe("reachable"), {
    timeout: 5000,
  });
  // Keep the Settings page open, as it may be after the owner turns the switch on.
  const bridge = {
    ...miniService,
    subscribe: (cb: any) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  } as unknown as ComputersBridge;
  const view = createComputersStore(bridge);
  end.push(view.start());
  await view.load();
  expect(view.state.get().view?.thisMac.room).toBe(relay.url);
  expect(view.state.get().view?.visitors).toHaveLength(0);
  const events: PairingEvent[] = [];
  const receiver = computers({
    data: window,
    coreBundle: bundle,
    powers: {},
    core: {
      onState: () => () => {},
      state: () => undefined,
      reconcile: async () => {},
    },
    send: (e: any) => events.push(e),
  } as never);
  end.push(() => receiver.close());
  const child = spawn(
    process.execPath,
    [bundle, "pair-offer", "--identity", identityDir(mini)],
    { stdio: "pipe" },
  );
  const finished = once(child, "exit");
  end.push(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    await finished;
  });
  let out = "";
  child.stdout.on("data", (part) => (out += part));
  child.stderr.resume();
  child.stdin.on("error", () => {});
  await vi.waitFor(() => expect(/^code .+$/m.test(out)).toBe(true), {
    timeout: 5000,
  });
  const { id } = await receiver.accept(/^code (.+)$/m.exec(out)![1]);
  await vi.waitFor(
    () =>
      expect(
        events.some((e) => e.kind === "words") && /^words .+$/m.test(out),
      ).toBe(true),
    { timeout: 5000 },
  );
  const words = events.find((e) => e.kind === "words")!;
  if (words.kind !== "words") throw Error("missing words");
  const cliWords = /^words (.+)$/m.exec(out)![1].split(" ");
  wordsAgreed =
    cliWords.length === 4 && cliWords.every((w, i) => w === words.words[i]);
  if (!wordsAgreed) throw Error("words differ; stopped before consent");
  child.stdin.write("yes\n");
  await receiver.answer(id, true);
  await vi.waitFor(
    () =>
      expect(
        events.some((e) => e.kind === "done" && e.outcome === "paired"),
      ).toBe(true),
    { timeout: 5000 },
  );
  await vi.waitFor(() => expect(/^paired /m.test(out)).toBe(true), {
    timeout: 5000,
  });
  pairedLine = true;
  await vi
    .waitFor(
      () => {
        if (child.exitCode === null) throw Error("still running");
      },
      { timeout: 2000 },
    )
    .catch(() => {});
  aliveBeforeEof = child.exitCode === null && !child.signalCode;
  child.stdin.end();
  await Promise.race([finished, new Promise((r) => setTimeout(r, 1500))]);
  exitCode = child.exitCode;
  aliveWithClosedInput = exitCode === null && !child.signalCode;
  persisted = (await pairedComputers(window)).length;
  freshVisitors = (await miniService.view()).visitors.length;
  displayedVisitors = view.state.get().view!.visitors.length;
  // A freshly mounted page gets a new view of the same helper. Keep the old
  // page intact to test what its bridge confirmation would actually do.
  const reopened = createComputersStore(bridge);
  const stopReopened = reopened.start();
  try {
    await vi.waitFor(() => expect(reopened.state.get().view).not.toBeNull());
    visitorsAfterReopening = reopened.state.get().view!.visitors.length;
  } finally {
    stopReopened();
  }
  // The replacement is an unreachable loopback address. No external traffic.
  view.typeBridge("ws://127.0.0.1:1");
  await view.saveBridge();
  confirmShown = view.state.get().confirm?.kind === "bridge";
  changed = (await disks.read()).bridge !== relay.url;
}, 25000);
afterAll(async () => {
  for (const close of end.reverse()) await close();
}, 12000);
it("CLI offer with the host running and Settings acceptance agree on four words and commit at both ends", () => {
  expect(wordsAgreed).toBe(true);
  expect(pairedLine).toBe(true);
  expect(persisted).toBe(1);
  expect(freshVisitors).toBe(1);
});
it("Settings already open on the mini shows its externally paired visitor", () =>
  expect(displayedVisitors).toBe(freshVisitors));
it("reopening the settings page displays the key accepted through the CLI", () =>
  expect(visitorsAfterReopening).toBe(1));
it("changing bridge after the SSH offer still asks before saving", () => {
  expect({ confirmShown, changed }).toEqual({
    confirmShown: true,
    changed: false,
  });
});

it("after paired, the non-PTY command can exit while its input remains open", () =>
  expect(aliveBeforeEof).toBe(false));
it("after input closes, the CLI exits successfully", () =>
  expect({ aliveWithClosedInput, exitCode }).toEqual({
    aliveWithClosedInput: false,
    exitCode: 0,
  }));
