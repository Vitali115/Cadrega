// The store's one rule (orchestraSettingsStore.ts): writes one after the other, each of the
// latest state; no answer older than the page's state replaces it; before the first read
// nothing is written, and what was changed meanwhile goes onto what is read.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { applyOrchestraPatch, orchestraSettingsSchema, type OrchestraSettings } from "@cadrega/contracts";
import { orchestraSettingsStore } from "./orchestraSettingsStore";

/** A core whose every answer waits until the test lets it go, in any order. */
function core(seed: Partial<OrchestraSettings>) {
  let disk = orchestraSettingsSchema.parse(seed), revision = 1;
  const waiting: { method: string; settings?: OrchestraSettings; go: () => void; fail: (e: Error) => void }[] = [];
  const client = {
    error: new Cell(""),
    request: (r: { method: string; settings?: OrchestraSettings; patch?: any }) =>
      new Promise((done, fail) =>
        waiting.push({
          method: r.method,
          settings: r.settings && structuredClone(r.settings),
          go: () => {
            if (r.method === "orchestra.settings.get") done(structuredClone(disk));
            else if (r.method === "orchestra.settings.read") done({ settings: structuredClone(disk), revision });
            else if (r.method === "orchestra.settings.patch") {
              disk = applyOrchestraPatch(disk, r.patch);
              done({ settings: structuredClone(disk), revision: ++revision });
            } else {
              disk = structuredClone(r.settings!);
              done({ saved: true });
            }
          },
          fail,
        }),
      ),
  };
  return { store: orchestraSettingsStore(client as never), waiting, client, disk: () => disk, writes: () => waiting.filter((w) => w.method === "orchestra.settings.save" || w.method === "orchestra.settings.patch") };
}
const turns = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const SEED = { enabled: true, budget: 40, parallel: 8, depth: 3, total: 64, wakes: 48, size: "large" } as const;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("a failed first read cannot write defaults over settings it never read",async()=>{
 const t=core({...SEED,providers:["claude"],accountsAllowed:{"claude:key":false}});const loading=t.store.load();
 t.store.update({enabled:true});t.waiting[0]!.fail(new Error("synthetic read failure"));await loading;await turns();
 expect(t.client.error.get()).toContain("synthetic read failure");
 const writes=t.writes();for(const w of writes)w.go();await turns();
 expect(t.disk()).toMatchObject({budget:40,providers:["claude"]});expect(writes.filter((w)=>w.method==="orchestra.settings.save")).toHaveLength(0);
});
it("explicit on then off before the first read must keep Orchestra off",async()=>{
 const t=core({...SEED,enabled:true});const loading=t.store.load();
 t.store.update({enabled:true});t.store.update({enabled:false});t.waiting[0]!.go();await loading;await turns();
 const state=t.store.state.get();for(const w of t.writes())w.go();await turns();
 expect(state.enabled).toBe(false);expect(t.disk().enabled).toBe(false);
});
it("three changes to the same loaded field end on the latest value",async()=>{
 const t=core(SEED);const loading=t.store.load();t.waiting[0]!.go();await loading;
 t.store.update({budget:15});t.store.update({budget:25});t.store.update({budget:50});
 expect(t.writes()).toHaveLength(1);t.writes()[0]!.go();await turns();t.writes()[1]!.go();await turns();expect(t.disk().budget).toBe(50);
});
it("a deferred slider save still leaves after its page has gone",async()=>{
 const t=core(SEED);const loading=t.store.load();t.waiting[0]!.go();await loading;
 t.store.update({parallel:12},true); // Store is owned by the client; page unmount has no store cleanup.
 await vi.advanceTimersByTimeAsync(301);expect(t.writes()).toHaveLength(1);t.writes()[0]!.go();await turns();expect(t.disk().parallel).toBe(12);
});
it("one failed write with no newer change rolls back and tells the person",async()=>{
 const t=core(SEED);const loading=t.store.load();t.waiting[0]!.go();await loading;t.store.update({budget:15});t.writes()[0]!.fail(new Error("synthetic failure"));await turns();expect(t.store.state.get().budget).toBe(40);expect(t.client.error.get()).toContain("synthetic failure");
});

it("first-read merge preserves another account's restriction",async()=>{
 const t=core({...SEED,accountsAllowed:{"claude:private":false}});const loading=t.store.load();
 t.store.update({enabled:true});t.store.update({accountsAllowed:{"codex:chosen":true}});
 t.waiting[0]!.go();await loading;await turns();for(const w of t.writes())w.go();await turns();
 expect(t.disk().accountsAllowed).toEqual({"claude:private":false,"codex:chosen":true});
});
it("another window's unrelated setting is not overwritten by a stale full save",async()=>{
 let disk=orchestraSettingsSchema.parse(SEED);
 let revision=1;const client=()=>({error:new Cell(""),request:async(r:any)=>{if(r.method==="orchestra.settings.get")return structuredClone(disk);if(r.method==="orchestra.settings.read")return {settings:structuredClone(disk),revision};if(r.method==="orchestra.settings.patch"){disk=applyOrchestraPatch(disk,r.patch);return {settings:structuredClone(disk),revision:++revision};}disk=structuredClone(r.settings);return {saved:true};}});
 const a=orchestraSettingsStore(client() as never),b=orchestraSettingsStore(client() as never);
 await a.load();await b.load();a.update({budget:15});await turns();b.update({shown:true});await turns();
 expect(disk.budget).toBe(15);expect(disk.shown).toBe(true);
});
