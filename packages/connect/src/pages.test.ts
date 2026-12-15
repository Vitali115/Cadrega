import { mkdir, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dataRoute, StartFailure } from "./client";
import { call } from "./fake-core";
import { stage } from "./rig";

/**
 * A window never runs pages that come from another Computer (docs/connect.md): it runs this
 * Mac's own, and only the core's data routes cross the channel. And a Computer of another build
 * is not driven with them.
 */
const cleanup: Array<() => unknown> = [];
const { rig } = stage(cleanup);
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

async function pagesDir(dir: string) {
  const pages = join(dir, "pages");
  await mkdir(join(pages, "assets"), { recursive: true });
  await writeFile(join(pages, "index.html"), "<!doctype html><title>this Mac</title>");
  await writeFile(join(pages, "assets", "main.js"), "console.log('this Mac')");
  await writeFile(join(dir, "secret.txt"), "outside the pages");
  return pages;
}

describe("the window's pages", () => {
  it("are this Mac's own: nothing but data routes reaches the Computer", async () => {
    const r = await rig();
    const client = await rig_start(r, { pages: await pagesDir(r.dir) });
    const index = await call(client.origin, "/");
    expect(index.body).toContain("this Mac");
    expect(index.headers["content-security-policy"]).toContain("default-src 'self'");
    expect((await call(client.origin, "/assets/main.js")).body).toContain("this Mac");
    // Out of the pages' folder, however it is spelled.
    for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt"]) {
      const answer = await raw(client.origin, path);
      expect(answer.body).not.toContain("outside the pages");
    }
    // A page path never goes to the core, even one the core would serve.
    expect((await call(client.origin, "/settings")).status).toBe(404);
    expect(r.core.seen).toEqual([]);
    // The core's data still does.
    expect((await call(client.origin, "/rpc", { method: "POST", body: "{}" })).status).toBe(200);
    expect(r.core.seen.map((s) => s.path)).toEqual(["/rpc"]);
  });

  it("without this Mac's pages, a page path is 404, never fetched from the Computer", async () => {
    const r = await rig();
    const client = await rig_start(r, {});
    expect((await call(client.origin, "/")).status).toBe(404);
    expect((await call(client.origin, "/index.html")).status).toBe(404);
    expect(r.core.seen).toEqual([]);
  });

  it("names exactly the core's data routes, from the core's registry", () => {
    const id = "00000000-0000-0000-0000-000000000000";
    for (const path of ["/rpc", "/events", "/attachments", `/attachments/${id}`, "/files", "/voice/transcribe", "/voice/clean", `/documents/${id}`, `/canvas/${id}/assets/x`, "/widgets/stream/x", `/app-views/${id}/x`])
      expect(dataRoute(path), path).toBe(true);
    // An agent's own routes, with the scoped token the core gave it on its Mac, never cross.
    for (const path of ["/history", "/environment", "/attachments/import"]) expect(dataRoute(path), path).toBe(false);
    // A path that only starts like a route is none (boundary.test.ts has the whole list).
    for (const path of ["/", "/index.html", "/assets/main.js", "/rpcx", "/voice", "/connect-proof", "/.cadrega-connect/v1/hello", "/attachments/x", "/documents/x", "/canvas/x", "/widgets/x", "/app-views/x"]) expect(dataRoute(path), path).toBe(false);
  });
});

describe("the Computer's wire version (packages/contracts/src/wire.ts), compared; its build, only said", () => {
  const refusal = async (here: { wire: number; release?: string }, there: { wire?: number; release?: string; build?: string }) => {
    const r = await rig({ core: { record: there } });
    const error = await rig_start(r, here).then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(StartFailure);
    expect((error as StartFailure).code).toBe(5);
    return (error as Error).message;
  };

  it("an older Computer is refused with code 5, naming it and both readable versions", async () => {
    expect(await refusal({ wire: 3, release: "0.3.0 · 19/11/2026 10:00" }, { wire: 2, release: "0.2.0 · 18/11/2026 09:00" })).toBe(
      "Cadrega Connect: questo Mac ha Cadrega 0.3.0 · 19/11/2026 10:00 (protocollo 3), il Computer 0.2.0 · 18/11/2026 09:00 (protocollo 2): aggiorna il Computer",
    );
  });

  it("an older Mac here is refused with code 5, naming this Mac", async () => {
    expect(await refusal({ wire: 2, release: "0.2.0 · 18/11/2026 09:00" }, { wire: 3, release: "0.3.0 · 19/11/2026 10:00" })).toBe(
      "Cadrega Connect: questo Mac ha Cadrega 0.2.0 · 18/11/2026 09:00 (protocollo 2), il Computer 0.3.0 · 19/11/2026 10:00 (protocollo 3): aggiorna questo Mac",
    );
  });

  it("a Computer of a build before the wire's version (no wire, no release) is the older one", async () => {
    expect(await refusal({ wire: 1, release: "0.1.0 · 19/11/2026 10:00" }, {})).toBe(
      "Cadrega Connect: questo Mac ha Cadrega 0.1.0 · 19/11/2026 10:00 (protocollo 1), il Computer (versione non detta) (protocollo non detto): aggiorna il Computer",
    );
  });

  it("equal wire versions open, whatever the two builds: the build and the release are only said", async () => {
    const r = await rig({ core: { record: { wire: 4, build: "another-build", release: "0.4.1 · 19/11/2026 11:00" } } });
    const client = await rig_start(r, { wire: 4, release: "0.4.0 · 19/11/2026 08:00" });
    expect(client.core).toMatchObject({ build: "another-build", release: "0.4.1 · 19/11/2026 11:00", wire: 4 });
  });

  it("run from the sources (no wire said here) nothing is compared, as before", async () => {
    const r = await rig({ core: { record: { wire: 9 } } });
    const client = await rig_start(r, {});
    expect(client.core.wire).toBe(9);
  });
});

async function rig_start(r: Awaited<ReturnType<ReturnType<typeof stage>["rig"]>>, extra: { pages?: string; wire?: number; release?: string }) {
  Object.assign(r.clientOptions, extra);
  return r.start();
}

/** A request whose path is sent as written, not normalized by a URL parser. */
function raw(origin: string, path: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(origin, { path, agent: false }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, body }));
    });
    req.on("error", reject);
    req.end();
  });
}
