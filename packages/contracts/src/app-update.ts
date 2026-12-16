import { z } from "zod";

export type AppUpdatePhase = "idle" | "available" | "downloading" | "verifying" | "ready" | "installing" | "error";

export interface AppUpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  available: boolean;
  releaseUrl: string | null;
  assetUrl: string | null;
  assetName: string | null;
  assetSize: number | null;
  sha256Url: string | null;
  phase: AppUpdatePhase;
  downloadedBytes?: number;
  totalBytes?: number | null;
  progress?: number | null;
  stagedVersion?: string | null;
  stagedPath?: string | null;
  stagedSha256?: string | null;
  dismissedVersion: string | null;
  checkedAt: number | null;
  checking: boolean;
  error?: string;
}

export interface AppUpdatePush {
  type: "app.update";
  update: AppUpdateStatus;
}

export const appUpdateCommands = [
  z.object({ method: z.literal("app.update.status"), check: z.boolean().optional(), force: z.boolean().optional() }),
  z.object({ method: z.literal("app.update.dismiss"), version: z.string().min(1).max(64) }),
  z.object({ method: z.literal("app.update.download") }),
  z.object({ method: z.literal("app.update.cancel") }),
] as const;

/** Release precedence ignores build metadata and ranks a final release above its candidates. */
export function compareReleaseVersions(a: string, b: string): number {
  const parts = (s: string) => {
    const [core, ...suffix] = s.trim().replace(/^v/i, "").split("+")[0]!.split("-");
    return { numbers: core!.split(".").map(Number), pre: suffix.length ? suffix.join("-").split(".") : [] };
  };
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.numbers.length, y.numbers.length); i++) {
    const delta = (x.numbers[i] ?? 0) - (y.numbers[i] ?? 0);
    if (delta) return Math.sign(delta);
  }
  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const left = x.pre[i]!, right = y.pre[i]!;
    if (left === right) continue;
    const numeric = /^\d+$/.test(left), otherNumeric = /^\d+$/.test(right);
    if (numeric !== otherNumeric) return numeric ? -1 : 1;
    if (numeric && left.length !== right.length) return left.length < right.length ? -1 : 1;
    return left < right ? -1 : 1;
  }
  return Math.sign(x.pre.length - y.pre.length);
}
