import { parentPort, workerData } from "node:worker_threads";
import { setClaudeSdkInstallDir } from "./claude-sdk";
import { holdPersonEnvironment } from "../../shared/src/person-environment";
holdPersonEnvironment(workerData.person);
setClaudeSdkInstallDir(workerData.claudeSdkDir ?? null);
import { forkNative } from "./fork";
try {
  parentPort!.postMessage({
    nativeId: await forkNative(workerData.seed, workerData.cwd, workerData.launch, workerData.claudeLaunch),
  });
} catch (error) {
  parentPort!.postMessage({
    error: error instanceof Error ? error.message : String(error),
  });
}
