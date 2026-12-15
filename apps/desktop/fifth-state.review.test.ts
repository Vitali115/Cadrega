import { it, expect, vi } from "vitest";
import { mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { computers } from "./computers";
import {
  connectSettingsWriter,
  readConnectSettings,
} from "../../packages/connect/src/app-files";
import { connectHost } from "../../packages/core/src/connect-host";
vi.mock("electron", () => ({
  app: {},
  globalShortcut: {},
  nativeImage: {},
  session: {},
  shell: {},
  systemPreferences: {},
}));
/**
 * GPT-6.2 Astra's fifth reading of 3835ca12 (review-tests/fifth-state.review.test.ts): her V1, V2
 * and her two controls, as she wrote them; only the import paths are this folder's. V3 (the
 * rotation's moment between two hosts) is not here: «Cambia stanza» is not in the app any more.
 */
async function scratch(run: (data: string) => Promise<void>) {
  const data = await mkdtemp(join(tmpdir(), "fifth-state-"));
  try {
    await run(data);
  } finally {
    await rm(data, { recursive: true, force: true });
  }
}
it("V1 a manual bridge edit retaining the save id cannot display a confirmation for the previous relay", () =>
  scratch(async (data) => {
    const a = "ws://127.0.0.1:31",
      b = "ws://127.0.0.1:32";
    const saved = await connectSettingsWriter(data).patch({
      reachable: true,
      bridge: a,
    });
    const word = { state: "reachable", applied: saved.revision, bridge: a };
    const svc = computers({
      data,
      send: () => {},
      powers: { finishForgetting: async () => {} },
      core: {
        onState: () => () => {},
        state: () => word,
        reconcile: async () => word,
      },
    } as never);
    try {
      await svc.started();
      expect((await svc.view()).thisMac.state).toBe("reachable");
      await writeFile(
        join(data, "connect", "settings.json"),
        JSON.stringify({ ...saved, bridge: b }),
      );
      const view = (await svc.view()).thisMac;
      expect(view.bridge).toBe(b);
      expect(view.state).not.toBe("reachable");
    } finally {
      svc.close();
    }
  }));
it("V2 the next view after settings become readable again pursues the repaired revision", () =>
  scratch(async (data) => {
    await mkdir(join(data, "connect"));
    await writeFile(join(data, "connect", "settings.json"), "{");
    const reconcile = vi.fn(async () => ({
      state: "off",
      applied: (await readConnectSettings(data)).revision,
    }));
    const svc = computers({
      data,
      send: () => {},
      powers: { finishForgetting: async () => {} },
      core: { onState: () => () => {}, state: () => undefined, reconcile },
    } as never);
    try {
      await svc.started();
      expect(reconcile).not.toHaveBeenCalled();
      await connectSettingsWriter(data)
        .patch({ reachable: false })
        .catch(async () => {
          await writeFile(
            join(data, "connect", "settings.json"),
            JSON.stringify({ reachable: false }),
          );
        });
      await svc.view();
      await new Promise((resolve) => setImmediate(resolve));
      expect(reconcile).toHaveBeenCalled();
    } finally {
      svc.close();
    }
  }));
it("one writer merges concurrent edits and legacy reads are stable without any rewrite", () =>
  scratch(async (data) => {
    const store = connectSettingsWriter(data);
    await Promise.all([
      store.patch({ name: "Casa" }),
      store.patch({ bridge: "ws://127.0.0.1:1" }),
    ]);
    expect(await store.read()).toMatchObject({
      name: "Casa",
      bridge: "ws://127.0.0.1:1",
    });
    const file = join(data, "connect", "settings.json"),
      legacy = '{"name":"Casa"}';
    await writeFile(file, legacy);
    const before = await store.read();
    expect((await store.read()).revision).toBe(before.revision);
    expect(await readFile(file, "utf8")).toBe(legacy);
  }));

it("name and bridge saved together restart the host on the new bridge before it can confirm the final revision", () =>
  scratch(async (data) => {
    const store = connectSettingsWriter(data),
      host = join(data, "host.cjs"),
      footprints = join(data, "starts");
    await writeFile(
      host,
      `const fs=require("node:fs");fs.appendFileSync(${JSON.stringify(footprints)},"x");
 process.stdin.once("data",()=>console.log('connect-event {"kind":"registered"}'));
 process.stdin.on("end",()=>process.exit(0));process.stdin.resume();`,
    );
    const first = "ws://127.0.0.1:31",
      second = "ws://127.0.0.1:32";
    await store.patch({ name: "A", bridge: first, reachable: true });
    const mgr = connectHost({
      dataDir: data,
      connectBundle: host,
      record: () => ({
        remote: "b".repeat(64),
        dataDir: data,
        url: "http://127.0.0.1:1",
        pid: process.pid,
        startedAt: 1,
        build: "fixture",
      }),
    });
    try {
      await mgr.reconcile();
      await vi.waitFor(() => expect(mgr.state.state).toBe("reachable"));
      await Promise.all([
        store.patch({ bridge: second }),
        store.patch({ name: "B" }),
      ]);
      const latest = await store.read();
      expect(latest).toMatchObject({ bridge: second, name: "B" });
      const initial = await mgr.reconcile();
      expect(initial).toMatchObject({
        state: "connecting",
        bridge: second,
        applied: latest.revision,
      });
      await vi.waitFor(() =>
        expect(mgr.state).toMatchObject({
          state: "reachable",
          bridge: second,
          applied: latest.revision,
        }),
      );
      expect(await readFile(footprints, "utf8")).toBe("xx");
    } finally {
      await mgr.close();
    }
  }));
