import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DRAFTS_FILE, draftsStore } from "../../../desktop/drafts-store";
import { returnLine } from "../attempt";
import { field, helper, page, sealer, Studio, until } from "./continuityHarness";

afterEach(() => vi.unstubAllGlobals());

// The polish pass before delivery 4, the owner's third point: the same refusal was said twice, in the
// card above the field and again in the page's line. THE ONE RULE (AttemptRow.tsx, Composer.tsx
// `sayReturn`): what a card shows is said there alone; a refusal no card shows is said as before. With
// the REAL arbiter and the REAL Return of Composer.tsx (continuityHarness.ts).
const enter = { key: "Enter", preventDefault() {} };

it("the store that does not open: its card says it, so a Return refused for it says nothing again in the page's line", async () => {
  const at = helper();
  await writeFile(join(at.folder, DRAFTS_FILE), "damaged");
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "unavailable");
  const now = pg.attempts.attemptsNow();
  // What makes the composer draw the store's card (Composer.tsx `unopenable`).
  expect(now.state === "unavailable" && pg.attempts.RESETTABLE.has(now.reason ?? ""), "the store's card is drawn").toBe(true);
  // Nor is it said once more as the page loads (memory.ts `keptDraftsNotice`, shown in the page's line).
  expect(pg.memory.keptDraftsNotice("Studio")).toBeNull();
  const studio = new Studio();
  const f = field(pg, studio, { key: "new", text: "un messaggio" });
  await f.c.submit(enter);
  expect(f.errors).toEqual([]);
  expect(studio.requests, "nothing goes").toEqual([]);
  expect(f.c.latest.current.text, "the text stays in the field").toBe("un messaggio");
});

it("the store shut for a reason no card shows: the Return's refusal is said in the page's line, as before", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cadrega-said-once-"));
  // A test installation in the background: unavailable, no «Ricomincia da vuoto…», no card.
  const store = draftsStore(folder, sealer(), () => {}, () => true);
  const pg = await page(store);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "unavailable");
  const now = pg.attempts.attemptsNow();
  expect(now.reason).toBe("background");
  expect(pg.attempts.RESETTABLE.has(now.reason ?? ""), "no card").toBe(false);
  expect(pg.memory.keptDraftsNotice("Studio"), "said once as the page loads").toBe("Su questo Mac non c'è un posto sicuro per le bozze di «Studio»: durano finché la pagina resta aperta.");
  const studio = new Studio();
  const f = field(pg, studio, { key: "new", text: "un messaggio" });
  await f.c.submit(enter);
  expect(f.errors).toEqual([returnLine("background", "Studio")]);
  expect(studio.requests).toEqual([]);
});

it("an attempt held and a Return with text: the card shows the attempt, the page's line says why THIS Return did nothing (another refusal)", async () => {
  const at = helper();
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  const studio = new Studio();
  studio.chats.push({ id: "chat", provider: "codex" });
  studio.faults.push({ method: "queue.add", kind: "notReceived" });
  const f = field(pg, studio, { key: "chat", conversation: { id: "chat" }, text: "il primo" });
  await until(() => pg.attempts.attemptsNow().state === "open", "the arbiter read");
  await f.c.submit(enter);
  await until(() => f.row()?.attempt.state?.kind === "unknown", "held, not received");
  expect(f.errors, "the hold itself is said by its card alone").toEqual([]);
  f.type("dell'altro");
  await f.c.submit(enter);
  expect(f.errors).toEqual([returnLine("held", "Studio")]);
});
