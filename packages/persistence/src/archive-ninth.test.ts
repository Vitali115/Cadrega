import { LegacyArchive } from "./fixtures/legacy-archive";
// The ninth reading's reproducers (review-tests/coda-riga-ninth-head.test.ts), tracked with their
// inputs unchanged (the round trip on 60 seeds instead of 120, for time), and a direct round trip of
// row diagnoses with dotted fields across the worker's reply.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";
import { Database } from "./database";
import { relocateLegacyBot } from "../../core/src/bot-workspace";
import { InvalidStorageRow, problemCode, problemText } from "./decode";
import { EXPECTATIONS } from "./projection-violation";
import { fromStorageReply, storageReplyFailure } from "./errors";
// @ts-expect-error Plain JavaScript, the differential's own generator.
import { mixedArchive } from "../../../scripts/archive-oracle/mixed.mjs";
const root = mkdtempSync(join(tmpdir(), "coda-ninth-tests-"));
const chat = (id: string, extra: Record<string, unknown> = {}) => ({ id, cwd: "/fixture", title: "fixture", createdAt: 1, updatedAt: 1, provider: "demo", model: "fixture", runId: null, state: "idle", ...extra });
const sqlOf = (db: Database) => (db as unknown as { db: DatabaseSync }).db;
const bot = { name: "Bot", label: "", description: "" };
afterAll(() => rmSync(root, { recursive: true, force: true }));
function check(path: string, ...flags: string[]) {
  return spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", ...flags, path], { env: { ...process.env, TMPDIR: root }, encoding: "utf8", timeout: 90_000 });
}
const output = (run: ReturnType<typeof check>) => String(run.stdout).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));

// --- 1. The Bots the checker compares are not the Bots the start compares. ---
// The scan for Bots reads the conversations as the archive holds them before the worker's replay.
// The product decides the relocation on what the replay leaves: a Bot that an admitted, not yet
// projected conversation event brings (or whose workspace such an event changes) is compared by
// the child as the product compares, by string, and by nothing else. With the launcher's spelling
// the start stops (both places exist); with another spelling of the same folder: exit 0.
it("does not certify by spelling a Bot that only an admitted event brings", async () => {
  const base = join(root, "staged"), data = join(base, "Data"), legacy = join(data, "bots"), bots = join(base, "new-bots");
  mkdirSync(join(legacy, "bot"), { recursive: true });
  mkdirSync(join(bots, "bot"), { recursive: true });
  const other = join(base, "data");
  if (!existsSync(other)) return; // A case-sensitive volume: the other spelling is another folder.
  const extra = { cwd: join(legacy, "bot"), bot };
  await expect(relocateLegacyBot(chat("bot", extra) as never, legacy, bots)).rejects.toThrow(/both/);
  const path = join(root, "staged.sqlite");
  const db = new Database(path);
  try {
    sqlOf(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run("plain", JSON.stringify(chat("plain")));
    sqlOf(db).prepare("INSERT INTO event_ingress (event_id,data) VALUES(?,?)").run("staged-bot", JSON.stringify({ type: "conversation", conversation: chat("bot", extra), schemaVersion: 2, occurredAt: 1, eventId: "staged-bot" }));
  } finally { db.close(); }
  const exact = check(path, "--demo=0", "--data-dir=" + data, "--bots-dir=" + bots);
  expect(exact.status, exact.stdout + exact.stderr).toBe(1);
  expect(output(exact)).toContainEqual(expect.objectContaining({ effect: "stops the start", reason: expect.stringContaining("both places") }));
  const spelled = check(path, "--demo=0", "--data-dir=" + other, "--bots-dir=" + bots);
  expect(spelled.status, spelled.stdout + spelled.stderr).not.toBe(0);
});

// --- 2. A row diagnosis keeps its words across the worker only if the list holds them. ---
// A problem the list does not hold, or whose field is not one by the list's pattern, reaches the
// core as "impossibile descrivere il record". Every problem the checker's scan states on the
// generated archives with the persistence package's decoders and lint (the ones the worker runs)
// comes back as itself. The scan's own address findings (scripts/archive-addresses.ts: "identità
// discordante…", "la proiezione riguarda…") are the checker's and never cross a worker: left out.
it("CONFIRMED: gives back as itself every problem the decoders and the lint state on generated archives", () => {
  const problems = new Map<string, string>();
  const count = Number(process.env.ARCHIVE_CHECK_ROUND_TRIP_SEEDS ?? 60);
  for (let i = 0; i < count; i++) {
    const seed = (0x5eed + i * 7919) >>> 0;
    const input = mixedArchive(LegacyArchive, seed);
    const path = join(root, "seed.sqlite");
    try { copyFileSync(input.source, path); } finally { input.clean(); }
    for (const record of output(check(path, "--demo=1")))
      if (typeof record.reason === "string" && typeof record.table === "string" && record.table !== "archivio" && !problems.has(record.reason)) problems.set(record.reason, `${record.kind} in ${record.table}, seed ${seed}`);
    rmSync(path, { force: true });
  }
  for (const problem of [...problems.keys()]) if (/^identità discordante: |^la proiezione riguarda /.test(problem)) problems.delete(problem);
  // Some carry a dotted field (approval.id): the round trip keeps the dots.
  expect([...problems.keys()].some(problem => /campo [a-z]+\.[a-z]+/i.test(problem)), [...problems.keys()].join("\n")).toBe(true);
  expect(problems.size).toBeGreaterThan(5);
  const lost = [...problems].filter(([problem]) => { const { code, field } = problemCode(problem, EXPECTATIONS); return problemText(code, field, EXPECTATIONS) !== problem; });
  expect(lost.map(([problem, where]) => `${problem}  [${where}]`), `of ${problems.size} problems`).toEqual([]);
}, 900_000);

// --- 3. The battery's fork point never succeeds. ---
// On the archives the differential builds, `forkPoint` at a chat's last turn fails every time (in a
// scratch run: 175 of 175, in both builds), so "equal results, or both fail" compares two failures
// and never a fork point. The fixed seeds must hold a turn a fork point can be read from.
it("gives the battery a fork point that can be read", () => {
  let read = 0, failed = 0;
  for (let i = 0; i < 150; i++) {
    const input = mixedArchive(Database, (0x5eed + i * 7919) >>> 0);
    try {
      const db = new Database(input.source, () => {});
      try {
        try { db.replayIngress(false); db.recover(); } catch { continue; }
        const chats = (sqlOf(db).prepare("SELECT conversation_id AS id FROM turns GROUP BY conversation_id ORDER BY conversation_id LIMIT 4").all() as { id: unknown }[]).map(row => row.id).filter((id): id is string => typeof id === "string");
        for (const id of chats) {
          let turns: { id: string }[] = [];
          try { turns = db.turns(id); } catch { continue; }
          if (!turns.length) continue;
          try { db.forkPoint(id, turns.at(-1)!.id, "chat" as never); read++; } catch { failed++; }
        }
      } finally { db.close(); }
    } finally { input.clean(); }
  }
  expect(read, `fork points that failed: ${failed}`).toBeGreaterThan(0);
}, 300_000);

// --- 4. Confirmations. ---
// The "disk cannot settle it" answer: the data folder itself is not there, and the two spellings
// differ only in case below the last folder that exists.
it("CONFIRMED: says not established when the spellings differ only in case below the last existing folder", () => {
  const base = join(root, "unsettled"), bots = join(base, "bots");
  mkdirSync(bots, { recursive: true });
  const path = join(root, "unsettled.sqlite");
  const db = new Database(path);
  try { sqlOf(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run("bot", JSON.stringify(chat("bot", { cwd: join(base, "Gone", "bots", "bot"), bot }))); } finally { db.close(); }
  const result = check(path, "--demo=1", "--data-dir=" + join(base, "gone"), "--bots-dir=" + bots);
  expect(result.status, result.stdout + result.stderr).toBe(2);
  expect(output(result)).toContainEqual(expect.objectContaining({ kind: "configuration", effect: expect.stringContaining("cannot settle") }));
  // The same Bot under the very spelling stored: a relocation the product would begin, never 0.
  expect(check(path, "--demo=1", "--data-dir=" + join(base, "Gone"), "--bots-dir=" + bots).status).toBe(2);
});
// A link standing for the data folder: the same folder by identity, another by spelling.
it("CONFIRMED: a link's alias of the data folder is a configuration record, with the folder present or the Bot's gone", () => {
  const base = join(root, "aliased"), data = join(base, "real", ".cadrega"), bots = join(base, "bots");
  mkdirSync(join(data, "bots", "bot"), { recursive: true });
  mkdirSync(join(bots, "bot"), { recursive: true });
  const alias = join(base, "alias");
  spawnSync("ln", ["-s", join(base, "real"), alias]);
  const path = join(root, "aliased.sqlite");
  const db = new Database(path);
  try {
    sqlOf(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run("bot", JSON.stringify(chat("bot", { cwd: join(data, "bots", "bot"), bot })));
    sqlOf(db).prepare("INSERT INTO conversations VALUES(?,?,1)").run("gone", JSON.stringify(chat("gone", { cwd: join(data, "bots", "gone"), bot })));
  } finally { db.close(); }
  const result = check(path, "--demo=1", "--data-dir=" + join(alias, ".cadrega"), "--bots-dir=" + bots);
  expect(result.status, result.stdout + result.stderr).toBe(2);
  const keys = output(result).filter(r => r.kind === "configuration").map(r => r.key).sort();
  expect(keys).toEqual(["bot", "gone"]);
});

// A row diagnosis naming a dotted field crosses the worker's reply as itself (code and field).
it("gives back a row diagnosis with a dotted field as itself across the worker's reply", () => {
  for (const problem of ["il campo approval.id non corrisponde alla chiave della riga", "campo approval.id mancante o non valido", "campo selection.provider mancante o non valido", "campo context.sessionBindingId o sessionGeneration mancante"]) {
    const row = new InvalidStorageRow("pending_questions", "q", problem);
    const back = fromStorageReply(structuredClone(storageReplyFailure(row, "questions")));
    expect((back as InvalidStorageRow).problem, problem).toBe(problem);
  }
});
