// The store's rule (orchestraSettingsStore.ts): a change is a patch of exactly what the person
// changed; the core applies it to what the file holds and answers with the settings, a revision
// and its run; the page shows its patches not yet answered over the newest answer (by revision
// within a run, by the order of its own requests across runs); one patch on its way at a time; a
// failed one is said and not sent again; nothing is ever written whole.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { applyOrchestraPatch, orchestraSettingsSchema, type OrchestraSettings, type OrchestraSettingsPatch } from "@cadrega/contracts";
import { orchestraSettingsStore } from "./orchestraSettingsStore";

type Asked = { method: string; patch?: OrchestraSettingsPatch; settings?: OrchestraSettings; go: () => void; fail: (e: Error) => void };
/** A core whose every answer waits until the test lets it go; `refusing` takes no patch. */
function core(seed: Partial<OrchestraSettings>, refusing = false) {
  let disk = orchestraSettingsSchema.parse(seed),
    revision = 100,
    run = "run-1";
  const asked: Asked[] = [];
  const client = {
    error: new Cell(""),
    request: (r: { method: string; patch?: OrchestraSettingsPatch; settings?: OrchestraSettings }) => {
      if (refusing && r.method === "orchestra.settings.patch")
        return Promise.reject(new Error('[{"code":"invalid_union","note":"No matching discriminator","discriminator":"method"}]'));
      // A read is made when it is asked (in turn among the writes); its answer travels later.
      const snapshot = { settings: structuredClone(disk), revision, run };
      return new Promise((done, fail) =>
        asked.push({
          method: r.method,
          patch: r.patch && structuredClone(r.patch),
          settings: r.settings && structuredClone(r.settings),
          go: () => {
            if (r.method === "orchestra.settings.read") done(snapshot);
            else if (r.method === "orchestra.settings.get") done(snapshot.settings);
            else if (r.method === "orchestra.settings.patch") {
              disk = applyOrchestraPatch(disk, r.patch!);
              done({ settings: structuredClone(disk), revision: ++revision, run });
            } else {
              disk = structuredClone(r.settings!);
              done({ saved: true });
            }
          },
          fail,
        }),
      );
    },
  };
  const of = (method: string) => asked.filter((a) => a.method === method);
  return {
    store: orchestraSettingsStore(client as never),
    client,
    asked,
    disk: () => disk,
    /** Someone else (another window) writes the file meanwhile. */
    elsewhere: (patch: OrchestraSettingsPatch) => {
      disk = applyOrchestraPatch(disk, patch);
      revision++;
    },
    /** The core starts again: a new run, its revisions counted from 0. */
    restart: () => {
      run = `run-${Number(run.slice(4)) + 1}`;
      revision = 0;
    },
    reads: () => of("orchestra.settings.read"),
    patches: () => of("orchestra.settings.patch"),
    saves: () => of("orchestra.settings.save"),
  };
}
const turns = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const SEED: Partial<OrchestraSettings> = { enabled: true, budget: 40, parallel: 8, depth: 3, total: 64, wakes: 48, size: "large", providers: ["claude"], accountsAllowed: { "claude:private": false } };
const saved = orchestraSettingsSchema.parse(SEED);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the Orchestra settings store, by patches", () => {
  it("lets changes made before the first read wait for it, then sends them as one patch of exactly them", async () => {
    const t = core(SEED);
    const loading = t.store.load();
    t.store.update({ shown: true });
    // On and off again: the last click, back to the default, is what was said.
    t.store.update({ enabled: false });
    t.store.update({ enabled: true });
    t.store.update({ enabled: false });
    t.store.update({ accountsAllowed: { "codex:chosen": true } });
    expect(t.patches()).toHaveLength(0);
    t.reads()[0]!.go();
    await loading;
    await turns();
    expect(t.patches().map((p) => p.patch)).toEqual([{ shown: true, enabled: false, accountsAllowed: { "codex:chosen": true } }]);
    expect(t.store.state.get()).toEqual({ ...saved, shown: true, enabled: false, accountsAllowed: { "claude:private": false, "codex:chosen": true } });
    t.patches()[0]!.go();
    await turns();
    expect(t.disk()).toEqual({ ...saved, shown: true, enabled: false, accountsAllowed: { "claude:private": false, "codex:chosen": true } });
    expect(t.saves()).toHaveLength(0);
  });

  it("sends the waiting patch even when the first read fails: a patch carries no default", async () => {
    const t = core(SEED);
    const loading = t.store.load();
    t.store.update({ enabled: false });
    t.reads()[0]!.fail(new Error("synthetic read failure"));
    await loading;
    await turns();
    expect(t.client.error.get()).toContain("synthetic read failure");
    expect(t.patches().map((p) => p.patch)).toEqual([{ enabled: false }]);
    t.patches()[0]!.go();
    await turns();
    expect(t.disk()).toEqual({ ...saved, enabled: false });
    // The answer brought the whole settings: the page shows the file's, not the defaults.
    expect(t.store.state.get()).toEqual({ ...saved, enabled: false });
  });

  it("keeps one patch on its way: what is changed meanwhile leaves after it, as one, the latest of each", async () => {
    const t = core(SEED);
    const loading = t.store.load();
    t.reads()[0]!.go();
    await loading;
    t.store.update({ budget: 15 });
    t.store.update({ budget: 25 });
    t.store.update({ accountsAllowed: { "codex:a": true } });
    t.store.update({ accountsAllowed: { "codex:b": false } });
    t.store.update({ budget: 50 });
    expect(t.patches().map((p) => p.patch)).toEqual([{ budget: 15 }]);
    t.patches()[0]!.go();
    await turns();
    expect(t.patches().map((p) => p.patch)).toEqual([{ budget: 15 }, { budget: 50, accountsAllowed: { "codex:a": true, "codex:b": false } }]);
    t.patches()[1]!.go();
    await turns();
    expect(t.disk()).toEqual({ ...saved, budget: 50, accountsAllowed: { "claude:private": false, "codex:a": true, "codex:b": false } });
  });

  it("keeps the newest answer: a read older than a patch's answer is dropped, and the person's changes stay shown over any", async () => {
    const t = core(SEED);
    let loading = t.store.load();
    t.reads()[0]!.go();
    await loading;
    // A menu reads again, then the page changes something: the read answers after the patch.
    const refreshing = t.store.refresh();
    t.store.update({ budget: 15 });
    t.patches()[0]!.go();
    await turns();
    t.elsewhere({ stallMinutes: 5 });
    // This read was asked before the patch: an older revision, dropped.
    t.reads()[1]!.go();
    await refreshing;
    expect(t.store.state.get()).toMatchObject({ budget: 15, stallMinutes: 10 });
    // A newer read brings another window's change and keeps the person's own.
    t.store.update({ shown: true });
    loading = t.store.refresh();
    t.reads()[2]!.go();
    await loading;
    expect(t.store.state.get()).toMatchObject({ budget: 15, stallMinutes: 5, shown: true });
  });

  it("says a failed patch, puts its control back to the saved value, and does not send it again", async () => {
    const t = core(SEED);
    const loading = t.store.load();
    t.reads()[0]!.go();
    await loading;
    t.store.update({ budget: 15 });
    t.store.update({ shown: true });
    t.patches()[0]!.fail(new Error("synthetic failure"));
    await turns();
    expect(t.client.error.get()).toContain("synthetic failure");
    // The budget is back; the newer change still leaves, alone.
    expect(t.store.state.get()).toMatchObject({ budget: 40, shown: true });
    expect(t.patches().map((p) => p.patch)).toEqual([{ budget: 15 }, { shown: true }]);
    t.patches()[1]!.go();
    await turns();
    expect(t.disk()).toEqual({ ...saved, shown: true });
  });

  it("sends a slider once it rests, as one patch", async () => {
    const t = core(SEED);
    const loading = t.store.load();
    t.reads()[0]!.go();
    await loading;
    t.store.update({ stallMinutes: 20 }, true);
    t.store.update({ stallMinutes: 30 }, true);
    await vi.advanceTimersByTimeAsync(200);
    expect(t.patches()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(t.patches().map((p) => p.patch)).toEqual([{ stallMinutes: 30 }]);
  });
});

describe("runs of the core", () => {
  it("takes the first answer of a new run as the newest, whatever its revision, and drops a late one of a run left behind", async () => {
    const t = core(SEED);
    let loading = t.store.load();
    t.reads()[0]!.go();
    await loading;
    // A read asked before the restart, answered late.
    const late = t.store.refresh();
    t.restart();
    t.store.update({ budget: 15 });
    // The patch reaches the new run: revision 1, below the old run's 100, and it is kept.
    t.patches()[0]!.go();
    await turns();
    expect(t.store.state.get().budget).toBe(15);
    expect(t.client.error.get()).toBe("");
    // The old run's late answer (budget 40, revision 100) answers a request sent before the one
    // held: dropped, by the order of the page's own questions.
    t.reads()[1]!.go();
    await late;
    expect(t.store.state.get().budget).toBe(15);
    // Within the new run, revisions are compared again.
    t.elsewhere({ shown: true });
    loading = t.store.refresh();
    t.reads()[2]!.go();
    await loading;
    expect(t.store.state.get()).toMatchObject({ budget: 15, shown: true });
  });
});

describe("a core that refuses the patch", () => {
  it("saves nothing, tells the person, and puts the control back", async () => {
    const t = core(SEED, true);
    const loading = t.store.load();
    t.reads()[0]!.go();
    await loading;
    t.store.update({ budget: 15 });
    await turns();
    t.store.update({ shown: true });
    await turns();
    expect(t.saves()).toHaveLength(0);
    expect(t.asked.filter((a) => a.method === "orchestra.settings.get")).toHaveLength(0);
    expect(t.client.error.get()).toContain("No matching discriminator");
    expect(t.store.state.get()).toEqual(saved);
    expect(t.disk()).toEqual(saved);
  });
});

describe("the fifth size", () => {
  it("takes «Senza limiti» as any size: its four zeros shown at once and sent as one patch, a slider after it as the next", async () => {
    const t = core(SEED);
    const loading = t.store.load();
    t.reads()[0]!.go();
    await loading;
    t.store.update({ size: "unlimited", parallel: 0, depth: 0, total: 0, wakes: 0 });
    expect(t.store.state.get()).toEqual({ ...saved, size: "unlimited", parallel: 0, depth: 0, total: 0, wakes: 0 });
    // A slider moved before the tile's patch is answered: all four by hand, laid over it.
    t.store.update({ size: "custom", parallel: 16, depth: 3, total: 200, wakes: 100 }, true);
    expect(t.store.state.get()).toEqual({ ...saved, size: "custom", parallel: 16, depth: 3, total: 200, wakes: 100 });
    await turns();
    expect(t.patches().map((p) => p.patch)).toEqual([{ size: "unlimited", parallel: 0, depth: 0, total: 0, wakes: 0 }]);
    t.patches()[0]!.go();
    await vi.advanceTimersByTimeAsync(400);
    await turns();
    expect(t.patches().map((p) => p.patch)).toEqual([
      { size: "unlimited", parallel: 0, depth: 0, total: 0, wakes: 0 },
      { size: "custom", parallel: 16, depth: 3, total: 200, wakes: 100 },
    ]);
    t.patches()[1]!.go();
    await turns();
    expect(t.disk()).toEqual({ ...saved, size: "custom", parallel: 16, depth: 3, total: 200, wakes: 100 });
    expect(t.store.state.get()).toEqual(t.disk());
    // And back: the file holds the fifth size as the core reads it.
    t.store.update({ size: "unlimited", parallel: 0, depth: 0, total: 0, wakes: 0 });
    await turns();
    t.patches()[2]!.go();
    await turns();
    expect(t.disk()).toMatchObject({ size: "unlimited", parallel: 0, depth: 0, total: 0, wakes: 0 });
    expect(orchestraSettingsSchema.parse(t.disk())).toEqual(t.disk());
  });
});
