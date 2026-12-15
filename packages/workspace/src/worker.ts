import { parentPort, workerData } from "node:worker_threads";
import { holdPersonEnvironment } from "../../shared/src/person-environment";
holdPersonEnvironment(workerData?.person);
import { WorkspaceService } from "./service";
import { FileConflictError } from "./files";
const service = new WorkspaceService(
  (diff) => parentPort!.postMessage({ diff }),
  (changed) => parentPort!.postMessage({ changed }),
  Array.isArray(workerData?.quiet) ? workerData.quiet : [],
);
/** Everything the core may ask; Git and file I/O never run on its thread. */
const methods = {
  begin: service.begin.bind(service),
  finish: service.finish.bind(service),
  restore: service.restore.bind(service),
  summary: service.summary.bind(service),
  reviewPatch: service.reviewPatch.bind(service),
  contents: service.contents.bind(service),
  bases: service.bases.bind(service),
  gitSummary: service.gitSummary.bind(service),
  branches: service.branches.bind(service),
  listFiles: service.listFiles.bind(service),
  listDirectory: service.listDirectory.bind(service),
  readFile: service.readFile.bind(service),
  savedFileDigest: service.savedFileDigest.bind(service),
  remoteUrl: service.remoteUrl.bind(service),
  repoRemote: service.repoRemote.bind(service),
  writeFile: service.writeFile.bind(service),
  watch: service.watch.bind(service),
  unwatch: service.unwatch.bind(service),
  close: service.close.bind(service),
};
export type WorkspaceMethods = typeof methods;
parentPort!.on("message", async ({ id, method, args }) => {
  try {
    if (!Object.hasOwn(methods, method))
      throw new Error("Unknown workspace operation");
    const result = await (
      methods[method as keyof typeof methods] as (...args: any[]) => unknown
    )(...args);
    parentPort!.postMessage({ id, result });
  } catch (error) {
    parentPort!.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
      // A save conflict carries the version on disk across the thread.
      ...(error instanceof FileConflictError
        ? { conflict: { current: error.current } }
        : {}),
    });
  }
});
