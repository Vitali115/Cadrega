import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { connectHost } from "../../packages/core/src/connect-host";
import { computers } from "./computers";
import { connectSettingsWriter } from "../../packages/connect/src/app-files";
import { HALF_WINDOW } from "../../packages/connect/src/pairing";

vi.mock("electron", () => ({
  app: {},
  globalShortcut: {},
  nativeImage: {},
  session: {},
  shell: {},
  systemPreferences: {},
}));
const hooks = vi.hoisted(() => ({
  bothRead: undefined as undefined | ((path: unknown) => Promise<void>),
  accept: vi.fn(),
}));
vi.mock("../../packages/connect/src/pairing", async (load) => ({
  ...(await load<typeof import("../../packages/connect/src/pairing")>()),
  acceptPairing: hooks.accept,
}));
vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async readFile(...args: Parameters<typeof fs.readFile>) {
      const value = await fs.readFile(...args);
      await hooks.bothRead?.(args[0]);
      return value;
    },
  };
});
async function scratch(work: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "fourth-app-"));
  try {
    await work(root);
  } finally {
    hooks.bothRead = undefined;
    hooks.accept.mockReset();
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * GPT-6.2 Astra's fourth reading of 446c0915 (review-tests/fourth-app.review.test.ts): her F1, F1b,
 * F1c and F3 cases and her control «two simultaneous meetings», as she wrote them. Adapted: the
 * import and mock paths are this folder's; F2 and the imports only it used (contacts, saveComputer)
 * are not here (another builder's finding). The scaffolding (the readFile hook F2 drove, `scratch`)
 * is kept as she wrote it.
 */
describe("Connect fourth reading", () => {
  it("F1 a lost Off reply cannot confirm an earlier Off after the core has processed On", () =>
    scratch(async (data) => {
      const settings = connectSettingsWriter(data);
      const bridge = "ws://127.0.0.1:1",
        script = join(data, "host-fixture.cjs");
      await settings.patch({ reachable: false, bridge });
      await writeFile(
        script,
        `process.stdin.once("data",()=>console.log('connect-event {"kind":"registered"}'));process.stdin.on("end",()=>process.exit(0));process.stdin.resume();`,
      );
      const owner = connectHost({
        dataDir: data,
        connectBundle: script,
        record: () => ({
          remote: "1".repeat(64),
          dataDir: data,
          pid: process.pid,
          url: "http://127.0.0.1:1",
          build: "fixture",
          startedAt: 1,
        }),
      });
      const cached = await owner.reconcile();
      // The last report this helper received was a genuine Off. Drop its replies and pushes
      // while the core takes On, then drop the outgoing Off. All are normal link-loss cases.
      const svc = computers({
        data,
        send: () => {},
        powers: { finishForgetting: async () => {} },
        core: {
          state: () => cached,
          onState: () => () => {},
          reconcile: async () => {
            if ((await settings.read()).reachable) {
              await owner.reconcile();
              await vi.waitFor(() =>
                expect(owner.state.state).toBe("reachable"),
              );
            }
            throw Error("desktop link interrupted");
          },
        },
      } as never);
      try {
        await svc.setReachable(true);
        const mac = await svc.setReachable(false);
        expect(owner.state.state).toBe("reachable");
        expect(mac.reachable).toBe(false);
        expect(mac.state).toBe("no-answer");
      } finally {
        svc.close();
        await owner.close();
      }
    }));

  it("F1b a previously confirmed relay cannot confirm the changed relay after a timeout", () =>
    scratch(async (data) => {
      const first = "ws://127.0.0.1:31",
        second = "ws://127.0.0.1:32";
      await connectSettingsWriter(data).patch({
        bridge: first,
        reachable: true,
      });
      const svc = computers({
        data,
        send: () => {},
        powers: {},
        core: {
          state: () => ({ state: "reachable", bridge: first }),
          onState: () => () => {},
          reconcile: () => Promise.reject(Error("request timed out")),
        },
      } as never);
      try {
        const result = await svc.setBridge(second);
        expect(result.bridge).toBe(second);
        expect(result.state).toBe("no-answer");
      } finally {
        svc.close();
      }
    }));

  it("F1c a state push before the failed reply must not spend the only retry", () =>
    scratch(async (data) => {
      await connectSettingsWriter(data).patch({
        bridge: "ws://127.0.0.1:31",
        reachable: true,
      });
      let notify!: () => void,
        fail!: (error: Error) => void,
        tries = 0,
        active = true;
      const svc = computers({
        data,
        send: () => {},
        powers: {},
        core: {
          state: () => ({ state: active ? "reachable" : "off", bridge: null }),
          onState: (f: () => void) => ((notify = f), () => {}),
          reconcile: async () => {
            if (++tries === 1)
              return new Promise<void>((_, reject) => {
                fail = reject;
              });
            active = false;
          },
        },
      } as never);
      try {
        const stop = svc.setReachable(false);
        await vi.waitFor(() => expect(tries).toBe(1));
        vi.useFakeTimers();
        notify(); // The core really did speak after the request. Its reply times out later.
        fail(Error("request timed out"));
        await stop;
        await vi.advanceTimersByTimeAsync(600_000);
        const view = await svc.view();
        expect({ active, displayed: view.thisMac.state }).toEqual({
          active: false,
          displayed: "off",
        });
      } finally {
        vi.useRealTimers();
        svc.close();
      }
    }));

  it("F3 all unseen pairing results requiring action are available when Settings opens", () =>
    scratch(async (data) => {
      await connectSettingsWriter(data).patch({
        bridge: "ws://127.0.0.1:1",
        name: "Studio",
      });
      hooks.accept.mockRejectedValue(new Error(HALF_WINDOW));
      const ended = new Set<string>();
      const svc = computers({
        data,
        send: (e: { id: string; kind: string }) => {
          if (e.kind === "failed") ended.add(e.id);
        },
        powers: {},
        core: { state: () => undefined, onState: () => () => {} },
      } as never);
      try {
        for (let i = 0; i < 21; i++) await svc.accept("ABCD123456");
        await vi.waitFor(() => expect(ended.size).toBe(21));
        expect((await svc.view()).outcomes.map((e) => e.id).sort()).toEqual(
          [...ended].sort(),
        );
      } finally {
        svc.close();
      }
    }));
});

it("control: two simultaneous meetings and an Off save converge after all requests are delivered", () =>
  scratch(async (data) => {
    const settings = connectSettingsWriter(data);
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:1" });
    let deliveries = 0,
      release!: () => void;
    const pause = new Promise<void>((resolve) => {
      release = resolve;
    });
    const owner = connectHost({
      dataDir: data,
      connectBundle: join(data, "unused"),
      record: () => {
        throw Error("a host must not be launched");
      },
    });
    const svc = computers({
      data,
      send: () => {},
      powers: { finishForgetting: async () => {} },
      core: {
        onState: owner.onState,
        state: () => owner.state,
        reconcile: async () => {
          deliveries++;
          await pause;
          return owner.reconcile();
        },
      },
    } as never);
    try {
      const one = svc.started(),
        two = svc.started(),
        saved = svc.setReachable(false);
      await vi.waitFor(() => expect(deliveries).toBe(3));
      release();
      await Promise.all([one, two, saved]);
      expect(owner.state.state).toBe("off");
      expect((await svc.view()).thisMac).toMatchObject({
        state: "off",
        reachable: false,
      });
    } finally {
      release();
      svc.close();
      await owner.close();
    }
  }));
