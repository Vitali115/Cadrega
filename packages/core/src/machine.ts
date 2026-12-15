import { promisify } from "node:util";
import type { MachineKind } from "@cadrega/contracts";
import { own } from "../../shared/src/processes";

/**
 * What kind of Mac this core runs on (guscio-centrale.md §23.4), found ONCE at the core's start and
 * said by it alone: to its pages (`bootstrap`) and to its Connect host (the record on its stdin), which
 * says it in its hello to every paired Mac. One rule, here.
 */

/** pmset's battery list (`pmset -g batt`) as it reads: a line naming an internal battery is a laptop's. */
export function kindOfBatteries(pmset: string): "laptop" | "desktop" {
  return /^\s*-InternalBattery-\d+\b/m.test(pmset) ? "laptop" : "desktop";
}

/**
 * This Mac's kind: on Linux a server; on macOS a laptop when it has an internal battery, else a
 * desktop, asked of `/usr/bin/pmset -g batt` (packages/shared/src/processes.ts, «machine kind»: that
 * invocation exactly, in its own environment). Nothing when it cannot tell: never a guess. A
 * repository check's core (`check`: CADREGA_CHECK_CORE, docs/shield-checks.md) says nothing and
 * starts nothing: its bootstrap (check-core.cjs) ends it at any program it does not list.
 */
export async function detectMachine(platform: NodeJS.Platform = process.platform, { check = false } = {}): Promise<MachineKind | undefined> {
  if (check) return undefined;
  if (platform === "linux") return "server";
  if (platform !== "darwin") return undefined;
  try {
    const { stdout } = await promisify(own("machine kind").execFile)("/usr/bin/pmset", ["-g", "batt"], { timeout: 3000, encoding: "utf8" });
    return kindOfBatteries(String(stdout));
  } catch {
    return undefined;
  }
}

/**
 * This Mac's kind as the core holds it, asked at its first real need: its Connect host's first
 * authenticated hello, which says it (connect-host.ts `machine`; Astra's third and fourth
 * readings), never when the core or its host starts: a core with nobody to tell runs no program
 * for it, as the main line runs none. `now`: what is known (nothing until asked); `ask`: pmset
 * asked once (nothing started in a check: `detectMachine`'s `check`).
 */
export function machineOnDemand(check: boolean, detect: typeof detectMachine = detectMachine, said: (line: string) => void = () => {}) {
  let known: MachineKind | undefined;
  let asked: Promise<MachineKind | undefined> | undefined;
  return {
    now: () => known,
    ask: () => {
      if (!asked) said("core: this Mac's kind is asked (a paired Mac's hello says it)");
      return (asked ??= detect(process.platform, { check }).then((kind) => (known = kind)));
    },
  };
}
