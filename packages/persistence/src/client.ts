import { restoreSources } from "./row-source";
import { fromStorageReply, InternalStorageError } from "./errors";
import { startError, startLog, words } from "./start-words";
import { own } from "../../shared/src/processes";
import { WorkerRequests } from "../../shared/src/worker-requests";
import type { Worker } from "node:worker_threads";
import type { Database } from "./database";
import { searchTerms } from "../../shared/src/search-terms";
import type { InventoryPage, StartupInventoryPage } from "./inventory";
export type { MixedScore, StoredPlan, PlanIntent } from "./orchestra-plan-store";
export type { StoredRemoteReport, BridgeDigest, BridgeItemDigest, BridgeTurnDigest, RunAnswer } from "./database";
export type Persistence = Pick<
  Database,
  | "append"
  | "inventoryPage"
  | "startupInventoryPage"
  | "conversation"
  | "list"
  | "page"
  | "chapters"
  | "executions"
  | "media"
  | "visuals"
  | "conversationTimes"
  | "session"
  | "history"
  | "attachedChats"
  | "attachedRemoteChats"
  | "historyScope"
  | "turns"
  | "hasTurnCompaction"
  | "bridgeDigest"
  | "answerByRun"
  | "planScores"
  | "planSave"
  | "planPutIntent"
  | "planIntents"
  | "planCompleteIntent"
  | "planSaveReport"
  | "planResult"
  | "planPruneReports"
  | "planDeleteParent"
  | "questions"
  | "outbox"
  | "workspaceDiff"
  | "workspaceBranches"
  | "usageAttribution"
  | "forkOperation"
  | "forkPoint"
  | "forkHistory"
  | "launchIndexed"
>;
export type AsyncPersistence = {
  [K in keyof Persistence]: (
    ...args: Parameters<Persistence[K]>
  ) => Promise<Awaited<ReturnType<Persistence[K]>>>;
};
export class Storage implements AsyncPersistence {
  private terminating = false;
  get unconfirmedWrites() { return this.requests.outstandingWrites.posted; }
  get unsentWrites() { return this.requests.outstandingWrites.waiting; }
  onFailure(listener: (error: Error) => void) {
    this.requests.onFailure(listener);
  }
  private worker: Worker;
  private requests: WorkerRequests;
  constructor(path: string, workerPath: string | URL) {
    this.worker = own("worker thread").worker(workerPath, { workerData: { path } });
    this.requests = new WorkerRequests({ name: "Persistence", atCapacity: "wait", limit: 128, timeoutMs: 60_000,
      isWrite: ({ method }) => method === "append" || method === "forkHistory" ||
        method === "planSave" || method === "planPutIntent" || method === "planCompleteIntent" ||
        method === "planSaveReport" || method === "planPruneReports" || method === "planDeleteParent",
      timeoutMessage: words("L'archivio non risponde. Le ultime scritture potrebbero non essere state salvate. Riavvia Cadrega per riaprirlo."),
      send: message => this.worker.postMessage(message),
      timedOut: () => {
        startLog("Persistence worker did not answer within its request deadline");
        void this.worker.terminate().catch(() => startLog("Persistence worker termination failed"));
      },
    });
    this.worker.on("message", ({id,result,failure,keys}) => {
      if (failure) {
        const error = fromStorageReply(failure);
        if (id === undefined) this.fail(error);
        else this.requests.settle(id,undefined,error);
      } else {
        if (keys) restoreSources(result, keys);
        this.requests.settle(id,result);
      }
    });
    this.worker.on("error", () => this.fail(new InternalStorageError(words("Il worker dell’archivio si è fermato"),false)));
    // With its exit code: a bounded number, what the person can report.
    this.worker.on("exit", (code) =>
      this.fail(startError("Persistence worker exited ({count})", undefined, { count: code })),
    );
  }
  private fail(error: Error) {
    if (!this.terminating) this.requests.fail(error);
  }
  private call<T>(method: string, args: unknown[]): Promise<T> {
    return this.requests.call<T>({ method, args });
  }
  append: AsyncPersistence["append"] = (...args) => this.call("append", args);
  // All page requests pass through inventoryPage. The archive checker observes
  // the first one to compare installed coverage after replay, before relocation.
  inventoryPage(cursor: { after?: InventoryPage["nextKey"]; startup: true }): Promise<StartupInventoryPage>;
  inventoryPage(cursor: { after?: InventoryPage["nextKey"] }): Promise<InventoryPage>;
  inventoryPage(cursor: { after?: InventoryPage["nextKey"]; startup?: boolean }): Promise<InventoryPage> {
    return this.call(cursor.startup ? "startupInventoryPage" : "inventoryPage", [cursor]);
  }
  startupInventoryPage: AsyncPersistence["startupInventoryPage"] = cursor =>
    this.inventoryPage({ ...cursor, startup: true });
  conversation: AsyncPersistence["conversation"] = (...args) => this.call("conversation", args);
  list: AsyncPersistence["list"] = (...args) => this.call("list", args);
  page: AsyncPersistence["page"] = (...args) => this.call("page", args);
  chapters: AsyncPersistence["chapters"] = (...args) => this.call("chapters", args);
  media: AsyncPersistence["media"] = (...args) => this.call("media", args);
  visuals: AsyncPersistence["visuals"] = (...args) => this.call("visuals", args);
  conversationTimes: AsyncPersistence["conversationTimes"] = (...args) => this.call("conversationTimes", args);
  executions: AsyncPersistence["executions"] = (...args) =>
    this.call("executions", args);
  session: AsyncPersistence["session"] = (...args) =>
    this.call("session", args);
  history: AsyncPersistence["history"] = async (...args) => {
    // Invalid queries are input errors. They must never cross the worker's closed error channel.
    if (args[1] === "search") searchTerms(args[2] ?? "", args[9]?.match);
    return this.call("history", args);
  };
  bridgeDigest: AsyncPersistence["bridgeDigest"] = (...args) => this.call("bridgeDigest", args);
  hasTurnCompaction: AsyncPersistence["hasTurnCompaction"] = (...args) => this.call("hasTurnCompaction", args);
  answerByRun: AsyncPersistence["answerByRun"] = (...args) => this.call("answerByRun", args);
  planScores: AsyncPersistence["planScores"] = (...args) => this.call("planScores", args);
  planSave: AsyncPersistence["planSave"] = (...args) => this.call("planSave", args);
  planPutIntent: AsyncPersistence["planPutIntent"] = (...args) => this.call("planPutIntent", args);
  planIntents: AsyncPersistence["planIntents"] = (...args) => this.call("planIntents", args);
  planCompleteIntent: AsyncPersistence["planCompleteIntent"] = (...args) => this.call("planCompleteIntent", args);
  planSaveReport: AsyncPersistence["planSaveReport"] = (...args) => this.call("planSaveReport", args);
  planResult: AsyncPersistence["planResult"] = (...args) => this.call("planResult", args);
  planPruneReports: AsyncPersistence["planPruneReports"] = (...args) => this.call("planPruneReports", args);
  planDeleteParent: AsyncPersistence["planDeleteParent"] = (...args) => this.call("planDeleteParent", args);
  attachedChats: AsyncPersistence["attachedChats"] = (...args) =>
    this.call("attachedChats", args);
  attachedRemoteChats: AsyncPersistence["attachedRemoteChats"] = (...args) =>
    this.call("attachedRemoteChats", args);
  historyScope: AsyncPersistence["historyScope"] = (...args) =>
    this.call("historyScope", args);
  turns: AsyncPersistence["turns"] = (...args) => this.call("turns", args);
  questions: AsyncPersistence["questions"] = (...args) =>
    this.call("questions", args);
  outbox: AsyncPersistence["outbox"] = (...args) => this.call("outbox", args);
  workspaceDiff: AsyncPersistence["workspaceDiff"] = (...args) =>
    this.call("workspaceDiff", args);
  workspaceBranches: AsyncPersistence["workspaceBranches"] = (...args) =>
    this.call("workspaceBranches", args);
  usageAttribution: AsyncPersistence["usageAttribution"] = (...args) =>
    this.call("usageAttribution", args);
  forkOperation: AsyncPersistence["forkOperation"] = (...args) =>
    this.call("forkOperation", args);
  forkPoint: AsyncPersistence["forkPoint"] = (...args) =>
    this.call("forkPoint", args);
  /** After a failure in the use of a reply only: the physical key of the row at `index`. */
  locate = (method: string, args: unknown[], index: number, digest?: string): Promise<unknown> => this.call("locate", [method, args, index, digest]);
  forkHistory: AsyncPersistence["forkHistory"] = (...args) =>
    this.call("forkHistory", args);
  launchIndexed: AsyncPersistence["launchIndexed"] = (...args) => this.call("launchIndexed", args);
  async close() {
    try { await this.requests.drain(); }
    finally {
      this.terminating = true;
      await this.worker.terminate();
    }
  }
}
