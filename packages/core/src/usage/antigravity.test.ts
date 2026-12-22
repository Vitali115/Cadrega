import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, type Source, type SpentQuery } from "./ledger";
import { lookup, price, type RateTable } from "./pricing";
import bundledRates from "./rates.json";
import { UsageService } from "./service";

const RATES = bundledRates as unknown as RateTable;

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let v = Math.floor(value);
  do {
    let byte = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) byte |= 128;
    bytes.push(byte);
  } while (v > 0);
  return Buffer.from(bytes);
}
const tag = (field: number, wire: number) => encodeVarint(field * 8 + wire);
const varintField = (field: number, value: number) => Buffer.concat([tag(field, 0), encodeVarint(value)]);
const bytesField = (field: number, body: Buffer) => Buffer.concat([tag(field, 2), encodeVarint(body.length), body]);
const stringField = (field: number, text: string) => bytesField(field, Buffer.from(text, "utf8"));

/** Encodes one Antigravity `gen_metadata.data` protobuf blob matching `antigravity.ts`. */
function genMetadataBlob(opts: {
  key: string;
  atMs: number;
  modelName?: string;
  modelEnum?: number;
  input: number;
  cached?: number;
  write?: number;
  output: number;
  reasoning?: number;
}): Buffer {
  const seconds = Math.floor(opts.atMs / 1000);
  const nanos = (opts.atMs % 1000) * 1_000_000;
  const stamp = Buffer.concat([varintField(1, seconds), ...(nanos ? [varintField(2, nanos)] : [])]);
  const usage = Buffer.concat([
    ...(opts.modelEnum ? [varintField(1, opts.modelEnum)] : []),
    varintField(2, opts.input),
    varintField(3, opts.output),
    ...(opts.write ? [varintField(4, opts.write)] : []),
    ...(opts.cached ? [varintField(5, opts.cached)] : []),
    ...(opts.reasoning ? [varintField(9, opts.reasoning)] : []),
    stringField(11, opts.key),
  ]);
  const data = Buffer.concat([
    ...(opts.modelEnum ? [varintField(3, opts.modelEnum)] : []),
    bytesField(4, usage),
    bytesField(9, bytesField(4, stamp)),
    ...(opts.modelName ? [stringField(19, opts.modelName)] : []),
  ]);
  return bytesField(1, data);
}

describe("Antigravity spent", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  it("computes Antigravity tokens and cost in Ledger.spent and UsageService.spent, and picks up WAL writes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cadrega-ag-spent-"));
    dirs.push(dir);
    const acpRoot = join(dir, "profile", "antigravity-acp");
    const conversations = join(acpRoot, "conversations");
    await mkdir(conversations, { recursive: true });

    const sessionId = "11111111-2222-4333-8444-555555555555";
    const dbPath = join(conversations, `${sessionId}.db`);
    await writeFile(
      join(acpRoot, "history.jsonl"),
      JSON.stringify({ conversationId: sessionId, workspace: "/work/project" }) + "\n",
    );

    const t1 = Date.parse("2026-12-13T10:00:00Z");
    const t2 = Date.parse("2026-12-13T10:05:00Z");
    const t3 = Date.parse("2026-12-13T10:10:00Z");

    // Disable autocheckpoint so subsequent writes land only in `<session>.db-wal`.
    const agDb = new DatabaseSync(dbPath);
    try {
      agDb.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
      agDb.exec("CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB NOT NULL);");
      const insert = agDb.prepare("INSERT INTO gen_metadata(idx, data) VALUES(?, ?)");
      insert.run(
        0,
        genMetadataBlob({
          key: "gen-1",
          atMs: t1,
          modelName: "Gemini 3.8 Flash",
          input: 100_000,
          cached: 200_000,
          output: 10_000,
          reasoning: 2_000,
        }),
      );

      const sources: Source[] = [
        { instanceId: "antigravity:default", provider: "antigravity", dir: join(dir, "empty", "conversations") },
        { instanceId: "antigravity:default", provider: "antigravity", dir: conversations },
      ];
      const ledger = new Ledger(join(dir, "usage", "ledger.sqlite"));
      const usage = new UsageService({
        dataDir: dir,
        instances: () => [],
        history: sources,
        read: async () => {
          throw new Error("no probe");
        },
        startDelay: 1e9,
        scanner: {
          scan: (s, since, full) => ledger.scan(s, since, { full }),
          totals: async (s, zone, now) => ledger.totals(s, zone, now),
          days: async (s, zone, a, b) => ledger.days(s, zone, a, b),
          limits: async (s, since) => ledger.limits(s, since),
          report: async () => {
            throw new Error("no report");
          },
          close: async () => ledger.close(),
          spent: async (s, queries) => ledger.spent(s, queries, RATES),
        },
      });

      try {
        const query: SpentQuery = {
          id: "chat-ag",
          since: t1 - 1_000,
          sessions: [{ session: sessionId, provider: "antigravity", instance: "antigravity:default", cwd: "/work/project", at: t1 }],
        };
        const metaQuery: SpentQuery = {
          id: "chat-meta",
          since: t1 - 1_000,
          sessions: [{ session: "meta-1", provider: "meta" as never, instance: "meta:default", cwd: "/work/project", at: t1 }],
        };

        // Direct Ledger.spent without prior full scan.
        const firstDirect = await ledger.spent(sources, [query], RATES);
        const flashCost1 = price(lookup(RATES, "gemini-3.8-flash"), "", {
          input: 100_000,
          cachedInput: 200_000,
          cacheWrite: 0,
          output: 10_000,
          reasoning: 2_000,
        })!.cost;
        expect(firstDirect["chat-ag"]).toEqual({
          tokens: 310_000,
          cost: flashCost1,
          unpriced: 0,
        });

        // UsageService.spent includes Antigravity and keeps unknown providers absent.
        const firstService = await usage.spent([query, metaQuery]);
        expect(firstService["chat-ag"]).toEqual(firstDirect["chat-ag"]);
        expect(firstService["chat-meta"]).toBeUndefined();

        // Populate cwd via scan, then append to WAL without checkpointing the main .db file.
        await ledger.scan(sources, 0);
        expect(ledger.files().find((f) => f.session === sessionId)?.cwd).toBe("/work/project");
        const mainBefore = await stat(dbPath);
        const walBefore = await stat(`${dbPath}-wal`);

        insert.run(
          1,
          genMetadataBlob({
            key: "gen-2",
            atMs: t2,
            modelEnum: 246, // gemini-2.5-pro
            input: 50_000,
            cached: 0,
            output: 5_000,
          }),
        );
        insert.run(
          2,
          genMetadataBlob({
            key: "gen-3",
            atMs: t3,
            modelName: "Gemini 4 Neon (XHigh)",
            input: 20_000,
            cached: 10_000,
            output: 4_000,
          }),
        );
        insert.run(
          3,
          genMetadataBlob({
            key: "gen-4",
            atMs: t3 + 1_000,
            modelName: "Gemini 99 Unpriced",
            input: 7_000,
            cached: 0,
            output: 3_000,
          }),
        );

        const mainAfter = await stat(dbPath);
        const walAfter = await stat(`${dbPath}-wal`);
        expect(mainAfter.size).toBe(mainBefore.size);
        expect(walAfter.size).toBeGreaterThan(walBefore.size);

        const second = await usage.spent([query]);
        const proCost2 = price(lookup(RATES, "gemini-2.5-pro"), "", {
          input: 50_000,
          cachedInput: 0,
          cacheWrite: 0,
          output: 5_000,
          reasoning: 0,
        })!.cost;
        const neonCost3 = price(lookup(RATES, "gemini-4-neon"), "", {
          input: 20_000,
          cachedInput: 10_000,
          cacheWrite: 0,
          output: 4_000,
          reasoning: 0,
        })!.cost;
        expect(second["chat-ag"]!.tokens).toBe(310_000 + 55_000 + 34_000 + 10_000);
        expect(second["chat-ag"]!.cost).toBeCloseTo(flashCost1 + proCost2 + neonCost3, 12);
        expect(second["chat-ag"]!.unpriced).toBe(10_000);

        // `since` excludes turns before a fork's creation.
        const forked = await usage.spent([{ ...query, id: "chat-fork", since: t2 }]);
        expect(forked["chat-fork"]!.tokens).toBe(55_000 + 34_000 + 10_000);
        expect(forked["chat-fork"]!.cost).toBeCloseTo(proCost2 + neonCost3, 12);
        expect(forked["chat-fork"]!.unpriced).toBe(10_000);

        // Updating via spent() preserves cwd discovered by scan().
        expect(ledger.files().find((f) => f.session === sessionId)?.cwd).toBe("/work/project");

        // Dynamic history() picks up secondary Antigravity accounts added at runtime.
        const secondAccount = "antigravity:98158872-f2be-4f3c-a6bd-8148f389ddbf";
        const secondDir = join(dir, "accounts", "98158872-f2be-4f3c-a6bd-8148f389ddbf", "antigravity-acp", "conversations");
        await mkdir(secondDir, { recursive: true });
        const secondSession = "ag-secondary-1";
        const secondDb = new DatabaseSync(join(secondDir, `${secondSession}.db`));
        try {
          secondDb.exec("CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB NOT NULL);");
          secondDb.prepare("INSERT INTO gen_metadata(idx, data) VALUES(?, ?)").run(
            0,
            genMetadataBlob({ key: "sec-1", atMs: t3, modelName: "Gemini 3.8 Flash", input: 10_000, cached: 0, output: 5_000 }),
          );
          const dynamicList: Source[] = [];
          const dynamicUsage = new UsageService({
            dataDir: join(dir, "dyn"),
            instances: () => [],
            history: () => dynamicList,
            read: async () => {
              throw new Error("no probe");
            },
            startDelay: 1e9,
            scanner: {
              scan: (s, since, full) => ledger.scan(s, since, { full }),
              totals: async (s, zone, now) => ledger.totals(s, zone, now),
              days: async (s, zone, a, b) => ledger.days(s, zone, a, b),
              limits: async (s, since) => ledger.limits(s, since),
              report: async () => {
                throw new Error("no report");
              },
              close: async () => {},
              spent: async (s, queries) => ledger.spent(s, queries, RATES),
            },
          });
          try {
            const secQuery: SpentQuery = {
              id: "chat-ag-sec",
              since: t3 - 1_000,
              sessions: [{ session: secondSession, provider: "antigravity", instance: secondAccount, cwd: "/work/project", at: t3 }],
            };
            expect((await dynamicUsage.spent([secQuery]))["chat-ag-sec"]).toBeUndefined();
            dynamicList.push({ instanceId: secondAccount, provider: "antigravity", dir: secondDir });
            const secResult = await dynamicUsage.spent([secQuery]);
            expect(secResult["chat-ag-sec"]?.tokens).toBe(15_000);
          } finally {
            await dynamicUsage.close();
          }
        } finally {
          secondDb.close();
        }
      } finally {
        await usage.close();
      }
    } finally {
      agDb.close();
    }
  });

  it("normalizes and prices Claude 5.6 and Gemini 4 model names in Antigravity transcripts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cadrega-ag-models-"));
    dirs.push(dir);
    const dbPath = join(dir, "session.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB NOT NULL);");
      const ins = db.prepare("INSERT INTO gen_metadata(idx, data) VALUES(?, ?)");
      const at = Date.parse("2026-12-22T00:00:00Z");
      ins.run(0, genMetadataBlob({ key: "k1", atMs: at, modelName: "Claude Opus 5.6 (Thinking)", input: 1000, output: 500 }));
      ins.run(1, genMetadataBlob({ key: "k2", atMs: at + 1000, modelName: "Claude 5.6 Sonnet (Thinking)", input: 1000, output: 500 }));
      ins.run(2, genMetadataBlob({ key: "k3", atMs: at + 2000, modelName: "Gemini Neon", input: 1000, output: 500 }));
      const { readAntigravity } = await import("./antigravity");
      const { records } = readAntigravity(dbPath);
      expect(records.map((r) => r.model)).toEqual(["claude-opus-5-6", "claude-sonnet-5-6", "gemini-4-neon"]);
      for (const rec of records) expect(lookup(RATES, rec.model), rec.model).not.toBeNull();
    } finally {
      db.close();
    }
  });
});
