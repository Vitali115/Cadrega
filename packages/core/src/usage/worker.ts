import { parentPort, workerData } from "node:worker_threads";
import { readFile, rename, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { Ledger, type Source, type SpentQuery } from "./ledger";
import { buildReport, type Attribution, type ReportQuery } from "./report";
import { LITELLM_URL, ratesFromLiteLLM, type RateTable } from "./pricing";
import bundledRates from "./rates.json";

/**
 * The usage worker: reads the CLIs' transcripts into the ledger and answers
 * the core's questions, off the core's event loop. Scans run one at a time;
 * questions are answered between two files of a scan, never after it, so the
 * window opens on what is known while a cold scan (gigabytes) goes on.
 */
const { ledgerPath, ratesPath } = workerData as { ledgerPath: string; ratesPath?: string };
const ledger = new Ledger(ledgerPath);

const DAY = 86_400_000;
let rates: RateTable = bundledRates as unknown as RateTable;
let ratesTried = 0;
const loadRates = (async () => {
  if (!ratesPath) return;
  try {
    const saved = JSON.parse(await readFile(ratesPath, "utf8")) as RateTable;
    if (saved.models && (saved.fetchedAt ?? 0) > (rates.fetchedAt ?? 0)) rates = saved;
  } catch {
    /* none saved yet */
  }
})();
/** A fresh price table at most once a day, only when someone looks at costs. */
async function refreshRates(now: number) {
  if (!ratesPath || process.env.CADREGA_USAGE_RATES === "0") return;
  if (now - (rates.fetchedAt ?? 0) < DAY || now - ratesTried < 3_600_000) return;
  ratesTried = now;
  try {
    const response = await fetch(LITELLM_URL, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return;
    const table = ratesFromLiteLLM((await response.json()) as Record<string, unknown>, now);
    if (Object.keys(table.models).length < 20) return; // not the table we know
    rates = table;
    const tmp = `${ratesPath}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmp, JSON.stringify(table), { mode: 0o600 });
    await rename(tmp, ratesPath);
  } catch {
    /* offline: the shipped or saved table stays */
  }
}

let scanning: Promise<unknown> = Promise.resolve();
let active = false;
let scannedAt: number | null = null;
const between = () => new Promise<void>((resolve) => setImmediate(resolve));

type Request =
  | { id: number; method: "scan"; sources: Source[]; since: number; full?: boolean }
  | { id: number; method: "totals"; sources: Source[]; timeZone: string; now: number }
  | { id: number; method: "days"; sources: Source[]; timeZone: string; sinceDay: string; untilDay: string }
  | { id: number; method: "limits"; sources: Source[]; since: number }
  | { id: number; method: "report"; query: ReportQuery; attribution: Attribution }
  | { id: number; method: "spent"; sources: Source[]; queries: SpentQuery[] };

const reply = (id: number, result: unknown) => parentPort!.postMessage({ id, result });
const fail = (id: number, error: unknown) => parentPort!.postMessage({ id, error: error instanceof Error ? error.message : String(error) });

parentPort!.on("message", (request: Request) => {
  // What Orchestra's chats used: their files are read on from their offset, so the read
  // takes its turn with the scans (one file read twice at once would count twice).
  if (request.method === "spent") {
    scanning = scanning.then(async () => {
      try {
        await loadRates;
        reply(request.id, await ledger.spent(request.sources, request.queries, rates));
      } catch (error) {
        fail(request.id, error);
      }
    });
    return;
  }
  if (request.method === "scan") {
    scanning = scanning.then(async () => {
      active = true;
      try {
        const result = await ledger.scan(request.sources, request.since, { full: request.full, between });
        if (request.full) scannedAt = Date.now();
        reply(request.id, result);
      } catch (error) {
        fail(request.id, error);
      } finally {
        active = false;
      }
    });
    return;
  }
  void (async () => {
    try {
      if (request.method === "totals") return reply(request.id, ledger.totals(request.sources, request.timeZone, request.now));
      if (request.method === "days") return reply(request.id, ledger.days(request.sources, request.timeZone, request.sinceDay, request.untilDay));
      if (request.method === "limits") return reply(request.id, ledger.limits(request.sources, request.since));
      await loadRates;
      void refreshRates(request.query.now);
      const { since, until } = request.query;
      const coverage = ledger.coverage().map((c) => ({ provider: c.provider as never, instanceId: c.instance, since: c.since, files: c.files, gone: c.gone }));
      const report = buildReport(
        request.query,
        { files: ledger.files(), usage: ledger.usage(since, until), turns: ledger.turns(since, until) },
        request.attribution,
        rates,
        coverage,
        { scannedAt, scanning: active },
      );
      reply(request.id, report);
    } catch (error) {
      fail(request.id, error);
    }
  })();
});
