import { own } from "../../../shared/src/processes";
import { WorkerRequests } from "../../../shared/src/worker-requests";
import type { Worker } from "node:worker_threads";
import type { UsageDay, UsageReport } from "@cadrega/contracts";
import type { Source, SpentFigures, SpentQuery } from "./ledger";
import type { Attribution, ReportQuery } from "./report";

/** The core's handle on the usage worker (usage-worker.mjs). */
export class UsageScanner {
  private worker: Worker;
  private requests: WorkerRequests;
  constructor(path: string | URL, paths: { ledgerPath: string; ratesPath?: string }) {
    this.worker = own("worker thread").worker(path, { workerData: paths });
    // A cold scan of every rollout can take minutes: only the scan itself is that patient.
    this.requests = new WorkerRequests({ name: "Usage", atCapacity: "refuse", limit: 64, timeoutMs: 30 * 60_000,
      send: message => this.worker.postMessage(message),
      timedOut: () => { void this.worker.terminate().catch(error => console.error("Usage worker termination failed", error)); },
    });
    // The worker must not keep the core alive on its own.
    this.worker.unref();
    this.worker.on("message", ({ id, result, error }) => {
      this.requests.settle(id, result, error ? new Error(error) : undefined);
    });
    const fail = (error: Error) => this.requests.fail(error);
    this.worker.on("error", fail);
    this.worker.on("exit", (code) => fail(new Error(`Usage worker exited (${code})`)));
  }
  private call<T>(message: Record<string, unknown>): Promise<T> {
    return this.requests.call<T>(message);
  }
  /** Files changed since `since` (mtime); `full` also marks the transcripts that are gone. */
  scan(sources: Source[], since: number, full = false) {
    return this.call<{ files: number; read: number; bytes: number; ms: number }>({ method: "scan", sources, since, full });
  }
  totals(sources: Source[], timeZone: string, now = Date.now()) {
    return this.call<Record<string, { today: number; week: number }>>({ method: "totals", sources, timeZone, now });
  }
  days(sources: Source[], timeZone: string, sinceDay: string, untilDay: string) {
    return this.call<UsageDay[]>({ method: "days", sources, timeZone, sinceDay, untilDay });
  }
  limits(sources: Source[], since: number) {
    return this.call<Array<{ instanceId: string; windowId: string; usedPercent: number; resetsAt: number; windowMinutes: number; at: number }>>({ method: "limits", sources, since });
  }
  report(query: ReportQuery, attribution: Attribution) {
    return this.call<UsageReport>({ method: "report", query, attribution });
  }
  /** What some chats' sessions used, their files read up to now first (Orchestra). */
  spent(sources: Source[], queries: SpentQuery[]) {
    return this.call<Record<string, SpentFigures>>({ method: "spent", sources, queries });
  }
  async close() {
    this.requests.fail(new Error("Usage worker is closing"));
    await this.worker.terminate();
  }
}
