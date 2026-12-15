import { replySources } from "./row-source";
import { parentPort, workerData } from "node:worker_threads";
import { Database } from "./database";
import { storageReplyFailure } from "./errors";
import { startError, startLog } from "./start-words";

function serve() {
  const db = new Database(workerData.path);
  db.replayIngress(false);
  // Frozen timeline fixtures keep their synthetic runs open.
  if (process.env.CADREGA_FROZEN_RUNS !== "1") db.recover();
  // The journal of finished turns is folded between requests (fold.ts, docs/events.md): a slice
  // of at most 15 ms every 40 ms while there is some, starting 10 s after the start and 5 s after
  // a turn ends. A turn it fails on is left as it was.
  let folding: ReturnType<typeof setTimeout> | undefined;
  const fold = (delay: number) => {
    if (folding || process.env.CADREGA_JOURNAL_FOLD === "0") return;
    folding = setTimeout(() => {
      folding = undefined;
      try {
        if (db.foldJournal(15, 1000).more) fold(40);
      } catch (error) {
        startLog("Journal fold failed");
        fold(1000);
      }
    }, delay);
  };
  fold(10_000);
  const methods = {
    append: db.ingest.bind(db),
    inventoryPage: db.inventoryPage.bind(db),
    startupInventoryPage: db.startupInventoryPage.bind(db),
    conversation: db.conversation.bind(db),
    list: db.list.bind(db),
    page: db.page.bind(db),
    chapters: db.chapters.bind(db),
    executions: db.executions.bind(db),
    media: db.media.bind(db),
    visuals: db.visuals.bind(db),
    conversationTimes: db.conversationTimes.bind(db),
    session: db.session.bind(db),
    history: db.history.bind(db),
    attachedChats: db.attachedChats.bind(db),
    attachedRemoteChats: db.attachedRemoteChats.bind(db),
    historyScope: db.historyScope.bind(db),
    turns: db.turns.bind(db),
    hasTurnCompaction: db.hasTurnCompaction.bind(db),
    bridgeDigest: db.bridgeDigest.bind(db),
    answerByRun: db.answerByRun.bind(db),
    planScores: db.planScores.bind(db),
    planSave: db.planSave.bind(db),
    planPutIntent: db.planPutIntent.bind(db),
    planIntents: db.planIntents.bind(db),
    planCompleteIntent: db.planCompleteIntent.bind(db),
    planSaveReport: db.planSaveReport.bind(db),
    planResult: db.planResult.bind(db),
    planPruneReports: db.planPruneReports.bind(db),
    planDeleteParent: db.planDeleteParent.bind(db),
    questions: db.questions.bind(db),
    outbox: db.outbox.bind(db),
    workspaceDiff: db.workspaceDiff.bind(db),
    workspaceBranches: db.workspaceBranches.bind(db),
    usageAttribution: db.usageAttribution.bind(db),
    forkOperation: db.forkOperation.bind(db),
    forkPoint: db.forkPoint.bind(db),
    forkHistory: db.forkHistory.bind(db),
    launchIndexed: db.launchIndexed.bind(db),
    // After a failure in the core's use of a reply only: the physical key of one of its rows.
    // A row is named only when its value still matches the one the core failed on (digest).
    locate: db.locate.bind(db),
  };
  parentPort!.on("message", async ({ id, method, args }) => {
    try {
      if (!Object.hasOwn(methods, method)) throw startError("Unknown database operation");
      const reply = (
        methods[method as keyof typeof methods] as (...args: any[]) => unknown
      )(...args);
      const result = reply instanceof Promise ? await reply : reply;
      // Only the inventory's pages carry their physical keys (departure B reads them anyway).
      const keys = method === "inventoryPage" || method === "startupInventoryPage" ? replySources(result) : undefined;
      parentPort!.postMessage(keys?.length ? {id,result,keys} : {id,result});
      if (method === "append" && Array.isArray(args[0]) && args[0].some((event: { type?: string }) => event?.type === "turn.completed")) fold(5000);
    } catch (e) {
      parentPort!.postMessage({id, failure:storageReplyFailure(e, method)});
    }
  });
}

try {
  serve();
} catch (error) {
  parentPort!.postMessage({failure:storageReplyFailure(error)});
  parentPort!.close();
}
