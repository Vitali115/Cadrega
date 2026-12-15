import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appliedValues, connectSettingsWriter } from "../../connect/src/app-files";
import { connectHost, type HostState } from "./connect-host";

/**
 * Every word of the core about its host names the revision of the settings it applied (GPT-6.2
 * Astra's fourth reading, F1; the owner's rule 1). A stand-in host (a script run as the host would
 * be: it reads its record on stdin, says the relay knows its room, ends with its stdin) counts its
 * starts.
 */
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function rig() {
  const dir = await mkdtemp(join(tmpdir(), "connect-revision-"));
  roots.push(dir);
  const script = join(dir, "host.cjs");
  await writeFile(
    script,
    `require("node:fs").appendFileSync(${JSON.stringify(join(dir, "starts"))}, "x");
process.stdin.once("data", () => console.log('connect-event {"kind":"registered"}'));
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();`,
  );
  const owner = connectHost({ dataDir: dir, connectBundle: script, record: () => ({ remote: "1".repeat(64), dataDir: dir, pid: process.pid, url: "http://127.0.0.1:1", build: "fixture", startedAt: 1 }) });
  const said: HostState[] = [];
  owner.onState((state) => said.push(state));
  const starts = async () => (await import("node:fs/promises")).readFile(join(dir, "starts"), "utf8").then((s) => s.length, () => 0);
  return { dir, owner, said, starts, settings: connectSettingsWriter(dir) };
}

describe("the core names the revision it applied", () => {
  it("a save the host does not depend on (the name): confirmed for the new revision with the host as it is, never restarted", async () => {
    const { owner, settings, starts } = await rig();
    try {
      const on = await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:1" });
      expect(await owner.reconcile()).toMatchObject({ state: "connecting", applied: on.revision });
      await vi.waitFor(() => expect(owner.state).toMatchObject({ state: "reachable", applied: on.revision }));
      const named = await settings.patch({ name: "Studio" });
      // Confirmed explicitly for this revision, as it is: still reachable, the same host.
      // With the digest of the values applied: the same as before (the name is not one of them).
    expect(await owner.reconcile()).toEqual({ state: "reachable", bridge: "ws://127.0.0.1:1", applied: named.revision, values: appliedValues(named) });
    expect(appliedValues(named)).toBe(appliedValues(on));
      expect(await starts()).toBe(1);
    } finally {
      await owner.close();
    }
  });

  it("another bridge: confirmed only by the new host, from «connecting»; «reachable» only once the relay knows its room", async () => {
    const { owner, settings, said } = await rig();
    try {
      const first = await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:1" });
      await owner.reconcile();
      await vi.waitFor(() => expect(owner.state).toMatchObject({ state: "reachable", applied: first.revision }));
      said.length = 0;
      const second = await settings.patch({ bridge: "ws://127.0.0.1:2" });
      expect(await owner.reconcile()).toMatchObject({ state: "connecting", bridge: "ws://127.0.0.1:2", applied: second.revision });
      await vi.waitFor(() => expect(owner.state).toMatchObject({ state: "reachable", bridge: "ws://127.0.0.1:2", applied: second.revision }));
      // Nothing said for the new revision was reachable before the new host's own word.
      const forSecond = said.filter((s) => s.applied === second.revision);
      expect(forSecond[0]).toMatchObject({ state: "connecting" });
      // Off: «off» for the revision that says off, once the host has exited.
      const off = await settings.patch({ reachable: false });
      expect(await owner.reconcile()).toEqual({ state: "off", bridge: "ws://127.0.0.1:2", applied: off.revision, values: appliedValues(off) });
    } finally {
      await owner.close();
    }
  });

  it("the core's closing «off» names no revision: it is no confirmation of any", async () => {
    const { owner, settings } = await rig();
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:1" });
    await owner.reconcile();
    await owner.close();
    expect(owner.state).toEqual({ state: "off", bridge: "ws://127.0.0.1:1" });
    expect(await owner.reconcile()).not.toHaveProperty("applied");
  });
});
