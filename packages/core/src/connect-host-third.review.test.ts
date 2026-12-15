import {expect,it,vi,afterEach} from "vitest";
import {connectHost} from "./connect-host";
const controls=vi.hoisted(()=>({read:vi.fn(),spawn:vi.fn()}));
vi.mock("../../connect/src/app-files",async real=>({...await real<typeof import("../../connect/src/app-files")>(),readConnectSettings:controls.read}));
vi.mock("node:child_process",async real=>({...await real<typeof import("node:child_process")>(),spawn:controls.spawn}));

/**
 * GPT-6.2 Astra's third reading of e2f53adc: the first of her green controls
 * (review-tests/third-lifecycle.controls.test.ts), as she wrote it; only the import and mock paths
 * are this folder's. Her second (an unresponsive rotation at close) went with the rotation, which
 * is not in the app any more (the owner's decision after her fifth reading).
 */
const manager=()=>connectHost({dataDir:"unused",connectBundle:"stand-in",record:()=>{throw Error("unexpected host start")}});
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks()});
it("one wave during a read schedules just one more reconcile",async()=>{
  let release!:()=>void;
  controls.read.mockImplementationOnce(()=>new Promise(r=>{release=()=>r({reachable:false,bridge:null})})).mockResolvedValue({reachable:false,bridge:null});
  const owner=manager(),first=owner.reconcile();
  await Promise.resolve();
  const wave=Array.from({length:100},()=>owner.reconcile());
  expect(new Set(wave).size).toBe(1);
  release();await Promise.all([first,...wave]);await owner.close();
  expect(controls.read).toHaveBeenCalledTimes(2);expect(controls.spawn).not.toHaveBeenCalled();
});
