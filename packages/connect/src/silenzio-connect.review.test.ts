// GPT-6.2 Sol's reading of prestazioni/silenzio-nucleo at 31c0f032 (27 Nov 2026), review-tests/silenzio-connect.test.ts,
// copied next to the code as it was proved; only its import paths are rewritten for this folder.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readCatalog, writeCatalog } from "./catalogs";
import { withPublicationLock } from "./computer-locks";
import { catalogRow } from "../../contracts/src/catalog";
import type { Conversation } from "../../contracts/src";

it("does not retain a live-only silent flag in the remote catalog on disk or after reopening", async () => {
  const data = await mkdtemp(join(tmpdir(), "silence-connect-"));
  const pin = "a".repeat(43);
  const row = catalogRow({
    id: "c", title: "Running", cwd: "/desk", provider: "codex", model: "m",
    state: "running", runId: "r", updatedAt: 12,
  } as Conversation, { waiting: false, archived: false, pinned: false, hidden: false, silent: true })!;
  try {
    await withPublicationLock(join(data, "connect", "computers"), pin, (hold) => writeCatalog(hold, data, pin, {
      incarnation: "1:2:3", seenAt: 20, total: 1, rows: [row],
    }));
    const raw = JSON.parse(await readFile(join(data, "connect", "catalogs", pin + ".json"), "utf8"));
    const reopened = await readCatalog(data, pin);
    expect(raw.rows).toHaveLength(1);
    expect(reopened?.rows).toHaveLength(1);
    expect({ saved: raw.rows[0].silent, reopened: reopened?.rows[0].silent }).toEqual({ saved: undefined, reopened: undefined });
  } finally { await rm(data, { recursive: true, force: true }); }
});
