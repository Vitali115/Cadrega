import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { computers } from "./computers";
import {
  connectSettingsWriter,
  appliedValues,
} from "../../packages/connect/src/app-files";

/**
 * GPT-6.2 Astra's sixth reading of 5770fd67: her control of the one comparison
 * (review-tests/sixth-state.controls.test.ts), as she wrote it; only the import paths are this folder's.
 */
vi.mock("electron", () => ({
  app: {},
  globalShortcut: {},
  nativeImage: {},
  session: {},
  shell: {},
  systemPreferences: {},
}));

it("an undigested old word must agree on its bridge, an error without a revision confirms nothing, and concurrent views share the attempt", async () => {
  const data = await mkdtemp(join(tmpdir(), "review-sixth-word-"));
  const bridge = "ws://127.0.0.1:31";
  const settings = await connectSettingsWriter(data).patch({
    reachable: true,
    bridge,
  });
  let word: any = {
    state: "reachable",
    bridge: "ws://127.0.0.1:32",
    applied: settings.revision,
  };
  let complete!: () => void;
  const gate = new Promise<void>((r) => (complete = r));
  const reconcile = vi.fn(async () => {
    await gate;
    return word;
  });
  const service = computers({
    data,
    send: () => {},
    powers: { finishForgetting: async () => {} },
    core: { onState: () => () => {}, state: () => word, reconcile },
  } as never);
  try {
    const first = await Promise.all(
      Array.from({ length: 40 }, () => service.view()),
    );
    expect(first.every((v) => v.thisMac.state === "starting")).toBe(true);
    expect(reconcile).toHaveBeenCalledTimes(1);
    word = { state: "error", bridge };
    expect((await service.view()).thisMac.state).toBe("starting");
    word = { state: "reachable", bridge, applied: settings.revision };
    expect((await service.view()).thisMac.state).toBe("reachable");
    word = { ...word, values: appliedValues({ reachable: false, bridge }) };
    expect((await service.view()).thisMac.state).toBe("starting");
    word = { ...word, values: appliedValues(settings) };
    complete();
    expect((await service.view()).thisMac.state).toBe("reachable");
    expect(reconcile).toHaveBeenCalledTimes(1);
  } finally {
    complete();
    service.close();
    await rm(data, { recursive: true, force: true });
  }
});
