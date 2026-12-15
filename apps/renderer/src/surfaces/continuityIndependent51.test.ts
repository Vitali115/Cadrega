
import { rmSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { draftsStore } from "../../../desktop/drafts-store";
import { field, helper, page, real, sealer, Studio, turns, until } from "./continuityHarness";

const folders: string[] = [];
const make = () => {
  const at = helper();
  folders.push(at.folder);
  return at;
};
const enter = { key: "Enter", preventDefault() {} };
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
afterEach(() => {
  vi.unstubAllGlobals();
  // The arbiter may still be landing its last write (a temporary file, then a rename) when the test
  // ends: under a loaded machine the folder was found not empty once (ENOTEMPTY). Tried again.
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 });
});

it("a navigation during the initial file read cannot silently enable a composer whose own load failed", async () => {
  const at = make();
  const entered = gate(), available = gate();
  const store = draftsStore(at.folder, {
    ...sealer(),
    available: async () => { entered.release(); await available.promise; return true; },
  }, () => {});
  const pg = await page(store);
  const loading = pg.memory.loadKeptDrafts();
  await entered.promise;
  pg.abandon();
  available.release();
  await loading;
  await until(() => pg.attempts.attemptsNow().state === "open");
  const f = field(pg, new Studio(), { key: "new" });
  const typed = f.type("unsent after abandoned navigation");
  await turns();
  const disk = await store.load();
  expect(typed && !pg.memory.keptDraftUnsaved("new") && disk.state === "open" && disk.drafts.new === undefined).toBe(false);
});

it("a first reacquisition reply cannot unlock all fields while another reacquisition read is pending", async () => {
  const at = make();
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  const a = field(pg, studio, { key: "new" });
  const b = field(pg, studio, { key: "other", conversation: { id: "other" } });
  a.type("T");
  b.type("B");
  await until(async () => {
    const read = await at.store.load();
    return read.state === "open" && (read.drafts.new as any)?.text === "T" && (read.drafts.other as any)?.text === "B";
  });

  pg.abandon();
  const deliver = [gate(), gate()];
  let replies = 0;
  const load = pg.bridge.drafts.load;
  pg.bridge.drafts.load = async () => {
    const result = await load();
    const index = replies++;
    if (index < 2) await deliver[index].promise;
    return result;
  };
  void a.c.submit(enter);
  void b.c.submit(enter);
  await until(() => replies === 2, "both non-holder Returns reached re-load");
  deliver[0].release();
  await until(() => a.errors.length > 0, "one load applied");
  if (a.locked()) {
    deliver[1].release();
    await until(() => b.errors.length > 0);
    return;
  }

  // The old snapshot is retained at the IPC boundary while a next gesture sends T.
  await a.c.submit(enter);
  await until(() => studio.admissions === 1 && !a.row(), "T sent once");
  expect(a.type("U")).toBe(true);
  await until(async () => {
    const disk = await at.store.load();
    return disk.state === "open" && (disk.drafts.new as any)?.text === "U";
  });
  deliver[1].release();
  await until(() => b.errors.length > 0);
  const visibleAfterRead = a.c.latest.current.text;
  if (visibleAfterRead === "T") {
    const lines = a.errors.length;
    await a.c.submit(enter);
    await until(() => a.errors.length > lines, "stale T refused");
    expect(studio.admissions).toBe(1);
    expect(a.c.latest.current.text).toBe("U");
  }
  expect(visibleAfterRead).toBe("U");
});

it("an upload finishing while Verifica acquires a held attempt keeps its final attachment", async () => {
  const at = make();
  const taken = gate(), claimReply = gate(), upload = gate(), uploadStarted = gate();
  const pg = await page(at.store, { after: async (method) => {
    if (method === "claim") { taken.release(); await claimReply.promise; }
  } });
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  studio.faults.push({ method: "queue.send", kind: "lostBefore" });
  const f = field(pg, studio, { key: "new", text: "T" });
  await f.c.submit(enter);
  await until(() => f.row() && !f.row()!.sending, "T held");

  Object.assign(f.c, {
    pending: { current: new Map() },
    MAX_ATTACHMENTS: 8,
    MAX_ATTACHMENT_BYTES: 1024,
    MAX_MESSAGE_ATTACHMENT_BYTES: 1024,
    totalSize: () => 0,
    storeSource: async () => {
      uploadStarted.release();
      await upload.promise;
      return { id: "final-id", name: "unsent.txt", size: 1, type: "text/plain" };
    },
    prepareInline: async () => {},
  });
  const addFiles = real(f.c, "  async function addFiles(", "  /**\n   * The Stop of the work", "addFiles");
  const uploaded = addFiles([{ file: { name: "unsent.txt", type: "text/plain", size: 1, lastModified: 1 } }]);
  await uploadStarted.promise;
  const verifying = f.c.completeHeld(f.row()!.attempt.attemptId, "pointer");
  await taken.promise;
  upload.release();
  await uploaded;
  claimReply.release();
  await verifying;
  expect(f.c.latest.current.files).toMatchObject([{ id: "final-id" }]);
});
