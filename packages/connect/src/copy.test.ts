import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startClient } from "./client";
import { call, dialTcp, remember } from "./fake-core";
import { startHost } from "./host";
import { stage } from "./rig";

// From GPT-6 Astra's review of codex/connect (C1, review-tests/copy.review.test.ts): a host on a
// copied folder served the original's core, its pid alive and its HMAC right. Kept as written but
// for two changes: the client is given local pages (it never forwards pages), and a second case
// where the copy's core.json names no folder, so only the proof's folder can refuse it.
const cleanup: Array<() => unknown> = [];
const { rig } = stage(cleanup);
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

it.each([true, false])("a copy of core.json does not expose the original data folder through a new host (record names its folder: %s)", async (named) => {
  const r = await rig();
  const original = { ...r.core.file, ...(named ? { dataDir: r.dataDir } : {}), resident: true };
  await writeFile(join(r.dataDir, "core.json"), JSON.stringify(original), { mode: 0o600 });
  const copy = join(r.dir, "copied-data");
  await mkdir(copy, { mode: 0o700 });
  await writeFile(join(copy, "core.json"), JSON.stringify(original), { mode: 0o600 });
  const host = await startHost({ dataDir: copy, identityDir: r.hostDir, listen: "127.0.0.1:0" });
  cleanup.push(() => host.close());
  let client;
  try {
    client = remember(await startClient({ ...r.clientOptions, carrier: () => dialTcp(host.address.port), linkPath: join(r.dir, "copy-link.sock"), startTimeout: 500 }));
    cleanup.push(() => client!.close());
  } catch {
    return;
  }
  // The copied folder has no running core; the original should get no command at all.
  await call(client.origin, "/rpc", { method: "POST", headers: { authorization: "Bearer " + client.ready.token }, body: JSON.stringify({ method: "conversation.create" }) });
  expect(r.core.seen).toEqual([]);
});
