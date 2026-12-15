import { t } from "@cadrega/i18n";
import { checkRelative } from "./review";
import { resolve } from "node:path";
import { SaveDrafts } from "./save-drafts";
import { own } from "../../shared/src/processes";
import { heldPersonEnvironment } from "../../shared/src/person-environment";
import { WorkerRequests } from "../../shared/src/worker-requests";
import type { Worker } from "node:worker_threads";
import type { WorkspaceChangedPush, WorkspaceDiff } from "@cadrega/contracts";
import type { WorkspaceService } from "./service";
import { FileConflictError, fileTextForDisk } from "./files";
export type Workspace = Pick<
  WorkspaceService,
  | "begin"
  | "finish"
  | "restore"
  | "summary"
  | "reviewPatch"
  | "contents"
  | "bases"
  | "gitSummary"
  | "branches"
  | "listFiles"
  | "listDirectory"
  | "readFile"
  | "savedFileDigest"
  | "remoteUrl"
  | "repoRemote"
  | "writeFile"
  | "watch"
  | "unwatch"
>;
type SaveProgress = {
  target: string;
  staged: boolean;
  confirmed: boolean;
};

export class WorkspaceWorker implements Workspace {
  private worker: Worker;
  private requests: WorkerRequests;
  onDiff: (diff: WorkspaceDiff) => void = () => {};
  onChanged: (change: WorkspaceChangedPush) => void = () => {};
  readonly drafts: SaveDrafts;
  private saves = new Map<Promise<unknown>, SaveProgress>();
  private closing?: Promise<void>;
  constructor(path: string | URL, data: string) {
    this.drafts = new SaveDrafts(data);
    // The person's environment, for git in the person's projects; the data folder, whose
    // changes are no window's news (WorkspaceService `quiet`).
    this.worker = own("worker thread").worker(path, { workerData: { person: heldPersonEnvironment(), quiet: [data] } });
    this.requests = new WorkerRequests({ name: "Workspace", atCapacity: ({ method }) =>
      ["writeFile", "watch", "unwatch", "close"].includes(String(method)) ? "wait" : "refuse", limit: 1024, timeoutMs: 120_000,
      send: message => this.worker.postMessage(message),
      timedOut: () => { void this.worker.terminate().catch(error => console.error("Workspace worker termination failed", error)); },
    });
    this.worker.on("message", ({ id, result, error, conflict, diff, changed }) => {
      if (diff) {
        this.onDiff(diff);
        return;
      }
      if (changed) {
        this.onChanged(changed);
        return;
      }
      this.requests.settle(id, result, conflict
        ? new FileConflictError(conflict.current)
        : error ? new Error(error) : undefined);
    });
    const fail = (error: Error) => this.requests.fail(error);
    this.worker.on("error", fail);
    this.worker.on("exit", (code) =>
      fail(new Error(`Workspace worker exited (${code})`)),
    );
  }
  private call<T>(method: string, args: unknown[]): Promise<T> {
    if (this.closing) return Promise.reject(new Error("Cadrega si sta chiudendo."));
    return this.requests.call<T>({ method, args });
  }
  private method<K extends keyof Workspace>(name: K): Workspace[K] {
    return ((...args: unknown[]) => this.call(name, args)) as Workspace[K];
  }
  begin = this.method("begin");
  finish = this.method("finish");
  restore = this.method("restore");
  summary = this.method("summary");
  reviewPatch = this.method("reviewPatch");
  contents = this.method("contents");
  bases = this.method("bases");
  gitSummary = this.method("gitSummary");
  branches = this.method("branches");
  listFiles = this.method("listFiles");
  listDirectory = this.method("listDirectory");
  readFile: Workspace["readFile"] = async (...args) => {
    const target = resolve(args[0], args[1]);
    const earlier = [...this.saves].filter(([, save]) => save.target === target);
    if (earlier.length) await Promise.allSettled(earlier.map(([ack]) => ack));
    return this.call("readFile", args);
  };
  private digestReads = 0;
  savedFileDigest: Workspace["savedFileDigest"] = async (cwd, path, checkKey) => {
    // A client may have stopped waiting while its worker request still runs.
    if (this.digestReads >= 2) return null;
    this.digestReads++;
    try {
      const target = resolve(cwd,path);
      await Promise.allSettled([...this.saves].filter(([,s]) => s.target === target).map(([ack]) => ack));
      return await this.call<string | null>("savedFileDigest", [cwd,path,checkKey]);
    } finally { this.digestReads--; }
  };
  remoteUrl = this.method("remoteUrl");
  repoRemote = this.method("repoRemote");
  writeFile: Workspace["writeFile"] = (...args) => {
    if (this.closing) return Promise.reject(new Error(`Cadrega si sta chiudendo. Salvataggio non avviato: ${resolve(args[0], args[1])}`));
    const progress = { target: resolve(args[0], args[1]), staged: false, confirmed: false };
    const save = this.save(args, progress);
    this.saves.set(save, progress);
    const done = () => this.saves.delete(save);
    void save.then(done, done);
    return save;
  };
  private async save(args: Parameters<Workspace["writeFile"]>, progress: SaveProgress) {
    const [cwd, path, text, , eol] = args;
    const target = resolve(cwd, checkRelative(path));
    let id: string | undefined, warning: string | undefined;
    try {
      id = await this.drafts.stage(target, fileTextForDisk(text, eol));
      progress.staged = true;
    } catch (error) {
      console.error("Could not stage the recovery copy for", target, error);
      const code = (error as NodeJS.ErrnoException).code;
      const reason = code === "CADREGA_PRIVATE_DIRECTORY"
        ? "la cartella di recupero deve appartenere a questo utente e avere permessi 0700"
        : t("core.workspace.recoveryUnusable", { code: code && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : "" });
      warning = `Copia di recupero non disponibile per ${target}: ${reason}. I file con salvataggio non confermato alla chiusura sono indicati nel log del core.`;
    }
    const result = await this.requests.call<Awaited<ReturnType<Workspace["writeFile"]>>>({ method: "writeFile", args }).catch(error => {
      if (error instanceof FileConflictError) {
        if (warning) error.recoveryWarning = warning;
        throw error;
      }
      const recovery = warning ?? t("core.workspace.recoveryNextLaunch");
      throw new Error(`Salvataggio non confermato per ${target}. ${recovery} ${String(error)}`, { cause: error });
    });
    progress.confirmed = true;
    if (id) await this.drafts.discard(id).catch(error => console.error("Could not remove a confirmed file draft", id, error));
    return warning ? { ...result, recoveryWarning: warning } : result;
  }
  watch = this.method("watch");
  unwatch = this.method("unwatch");
  /** Both shutdown deadlines read the same receipts, even if cleanup has not reached us. */
  get pendingSaves() {
    return [...this.saves.values()].filter(save => !save.confirmed)
      .map(({ target, staged }) => ({ target, recoveryCopyConfirmed: staged }));
  }
  close() { return this.closing ??= this.finishClose(); }

  private async finishClose() {
    let timer: NodeJS.Timeout | undefined;
    const finish = async () => {
      const saved = await Promise.allSettled(this.saves.keys());
      await this.requests.call({ method: "close", args: [] });
      const failed = saved.filter(s => s.status === "rejected");
      if (failed.length) throw new AggregateError(failed.map(s => s.reason), "Workspace saves could not be confirmed");
    };
    try {
      await Promise.race([finish(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const files = this.pendingSaves.map(s => `${s.target} (${s.recoveryCopyConfirmed ? "recovery copy staged" : "no confirmed recovery copy"})`);
          reject(new Error(["Workspace shutdown timed out", ...files].join("\n")));
        }, 5000);
      })]);
    } finally {
      clearTimeout(timer);
      this.requests.fail(new Error("Workspace worker is closing"));
      await this.worker.terminate();
    }
  }
}
