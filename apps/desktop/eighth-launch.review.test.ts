/**
 * GPT-6.2 Astra's eighth reading (review-tests/eighth-projects.review.test.ts): her case «E8 launch
 * error is reported and the tile is never left open» (D3), as she wrote it, with only what it needs:
 * her imports of what it uses, her Electron mock, her `cleanup` and `fixture` (left out: the Git,
 * projects, wire and store helpers of her other cases, which belong to another builder). Import paths
 * from apps/desktop.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { computers, type ComputersOptions } from "./computers";
import { computersDir } from "../../packages/connect/src/app-files";
import { saveComputer } from "../../packages/connect/src/computer-file";
vi.mock("electron", () => ({
  app: {},
  globalShortcut: {},
  nativeImage: {},
  session: {},
  shell: {},
  systemPreferences: {},
}));
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function fixture() {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "eighth-projects-")),
  );
  cleanup.push(() => rm(root, { force: true, recursive: true }));
  const data = join(root, "data"),
    coreBundle = join(root, "core.mjs");
  await mkdir(data);
  await writeFile(coreBundle, "// fixture");
  const options: ComputersOptions = {
    data,
    coreBundle,
    send: () => {},
    core: {
      state: () => undefined,
      onState: () => () => {},
      reconcile: async () => ({ state: "off", bridge: null }),
    },
    powers: {
      finishForgetting: async () => {},
      removeFiles: async () => {},
      openWindow: async () => {
        throw Error("not needed");
      },
    },
  };
  const svc = computers(options);
  cleanup.push(() => svc.close());
  return { root, data, svc, coreBundle, options };
}
it("E8 launch error is reported and the tile is never left open", async () => {
  const { root, data, options } = await fixture();
  const { openComputerWindow } = await import("./powers");
  const { actor } = await import("./computer");
  const pin = Buffer.alloc(32, 7).toString("base64url");
  await saveComputer(
    computersDir(data),
    {
      name: "Fixture",
      pin,
      identity: data,
      remote: { host: "127.0.0.1", port: 1 },
    },
    { data },
  );
  let observed!: () => void;
  const noExecutable = new Promise<void>((r) => (observed = r));
  const service = computers({
    ...options,
    shell: "fixture",
    powers: {
      ...options.powers,
      openWindow: async (key) => {
        const child = await openComputerWindow(
          actor(),
          join(root, "missing-executable"),
          key,
        );
        // Observe the actual OS refusal without allowing an unhandled EventEmitter error to end Vitest.
        child.once("error", (error) => {
          expect((error as NodeJS.ErrnoException).code).toBe("ENOENT");
          observed();
        });
        return child;
      },
    },
  });
  cleanup.push(() => service.close());
  let rejected = false;
  try {
    await service.open(pin);
  } catch {
    rejected = true;
  }
  await noExecutable;
  const tile = (await service.view()).computers[0]!;
  expect({ open: tile.open, reported: rejected || !!tile.notOpened }).toEqual({
    open: false,
    reported: true,
  });
});
