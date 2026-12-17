import { getClaudeSdkInstallDir } from "./claude-sdk";
import { own } from "../../shared/src/processes";
import type { CodexLaunch } from "./codex-instance";
import type { ClaudeLaunch } from "./claude-instance";
import { heldPersonEnvironment } from "../../shared/src/person-environment";
import type { ForkProviderSeed } from "@cadrega/contracts";
export function forkNativeInWorker(
  workerPath: string | URL,
  seed: ForkProviderSeed,
  cwd: string,
  launch?: CodexLaunch,
  claudeLaunch?: ClaudeLaunch,
): Promise<string> {
  return new Promise((resolve, reject) => {
    // The person's environment, for the provider's command line tool the worker starts.
    const worker = own("worker thread").worker(workerPath, { workerData: { seed, cwd, launch, claudeLaunch, claudeSdkDir: getClaudeSdkInstallDir(), person: heldPersonEnvironment() } });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error("Native fork preparation timed out"));
    }, 120_000);
    worker.once("message", ({ nativeId, error }) => {
      clearTimeout(timer);
      void worker.terminate();
      error ? reject(new Error(error)) : resolve(nativeId);
    });
    worker.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    worker.once("exit", (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`Native fork worker exited (${code})`));
    });
  });
}
