import { it, expect, vi } from "vitest";
import { computersFake } from "../../apps/renderer/src/settings/computersFake";
import { createComputersStore } from "../../apps/renderer/src/settings/computersStore";
import {
  whileOpenSay,
  thisMacSay,
} from "../../apps/renderer/src/settings/computersWords";
import { relayOrigin } from "../../packages/connect/src/room";
import {
  readHostEvent,
  hostEventLine,
} from "../../packages/connect/src/host-events";
import { connectHost } from "../../packages/core/src/connect-host";
import { connectSettingsWriter } from "../../packages/connect/src/app-files";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

/**
 * GPT-6.2 Astra's seventh reading of c9af326b (review-tests/seventh-boundaries.review.test.ts), as
 * she wrote it, with the import paths of this folder and ONE row turned: a bridge replacing the
 * bridge of a room that exists asks first whatever the list of visitors says (the owner's rule after
 * her reading: the page's list may be older than a pairing made from the command line), so
 * «wss://example.test → wss://else.test, no visitors» now asks.
 */

it.each([
  ["wss://example.test", "WSS://EXAMPLE.TEST:443/", true, false],
  ["ws://localhost", "WS://LOCALHOST:80/", true, false],
  ["ws://127.0.0.1", "wss://127.0.0.1", true, true],
  ["wss://example.test", "wss://example.test:444/", true, true],
  [null, "wss://first.test", true, false],
  ["wss://example.test", "", true, false],
  ["wss://example.test", "wss://else.test", false, true],
] as const)(
  "bridge %s to %s, visitors %s, asks %s",
  async (room, next, visitors, asks) => {
    const fake = computersFake({
      scene: { mac: { room, bridge: room }, visitors },
    });
    const store = createComputersStore(fake);
    await store.load();
    store.typeBridge(next);
    await store.saveBridge();
    expect(!!store.state.get().confirm).toBe(asks);
    if (asks) {
      store.cancelConfirm();
      expect(store.state.get().view?.thisMac.bridge).toBe(room);
      expect(store.state.get().bridgeDraft).toBe(next);
      expect(fake.calls.some((x) => x.startsWith("setBridge:"))).toBe(false);
    } else if (next && room && visitors) expect(relayOrigin(next)).toBe(room);
  },
);
it.each(["no-answer", "no-bridge"] as const)(
  "on with %s does not assert current reachability",
  (state) => {
    const mac = {
      reachable: true,
      bridge: state === "no-answer" ? "ws://127.0.0.1:1" : null,
      room: null,
      state,
      name: "Fixture",
      direct: true,
    };
    expect(thisMacSay(mac).word).not.toBe("Pronto");
    expect(whileOpenSay(mac)?.includes("lo lascia raggiungibile")).not.toBe(
      true,
    );
  },
);
it.each([
  { kind: "closed", code: 1000 },
  { kind: "registered", diagnostic: "fixture" },
])("an event outside the writer schema is ignored: %j", (event) => {
  expect(
    readHostEvent("connect-event " + JSON.stringify(event)),
  ).toBeUndefined();
});
it("split event, two per chunk, invalid JSON, unknown kind and a long diagnostic on a real child's stdout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "seventh-stdout-"));
  const file = join(dir, "child.cjs");
  const registered = hostEventLine({ kind: "registered" }),
    lost = hostEventLine({ kind: "lost" });
  const childText = [
    'process.stdin.once("data",()=>{',
    'process.stdout.write("Z".repeat(16384)+"\\n");',
    'console.log("connect-event {bad");',
    'console.log(\'connect-event {"kind":"future"}\');',
    "process.stderr.write(" + JSON.stringify(registered) + ");",
    "process.stdout.write(" + JSON.stringify(registered.slice(0, 6)) + ");",
    "setTimeout(()=>process.stdout.write(" +
      JSON.stringify(registered.slice(6) + lost) +
      "),30);",
    '});process.stdin.on("end",()=>process.exit(0));process.stdin.resume();',
  ].join("\n");
  const owner = connectHost({
    dataDir: dir,
    connectBundle: file,
    record: () => ({
      pid: process.pid,
      dataDir: dir,
      url: "http://127.0.0.1:1",
      build: "fixture",
      remote: "1".repeat(64),
      startedAt: 1,
    }),
  });
  try {
    const states: string[] = [];
    owner.onState((s) => states.push(s.state));
    await writeFile(file, childText);
    await connectSettingsWriter(dir).patch({
      reachable: true,
      bridge: "ws://127.0.0.1:1",
    });
    await owner.reconcile();
    await vi.waitFor(
      () => expect(states).toEqual(["connecting", "reachable", "connecting"]),
      { timeout: 2000 },
    );
  } finally {
    await owner.close();
    await rm(dir, { force: true, recursive: true });
  }
});
