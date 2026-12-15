import { stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_RELAY_URL, normalizeTypedCode } from "../../contracts/src/computers";
import { connectDir, connectSettingsWriter, contacts } from "./app-files";
import { probeComputer } from "./probe";
import { remoteCredentialOf } from "../../core/src/connect-proof";
import { coreRecordOf, hostRecordOf, sameFolder } from "./core-file";
import { startHost } from "./host";
import { stage } from "./rig";
import { forgetDevice } from "./trust";

/**
 * Step A (docs/connect.md, «Il Computer dall'app»): what the page reads of a Computer, the files
 * Settings › Computer keeps, and the supervisor that keeps this Mac reachable.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { scratch, rig } = stage(cleanup);

describe("a look at a Computer (probe)", () => {
  it("four facts apart: reached by the direct road, let in, its version; then refused: not confirmed, never «removed»", async () => {
    const { host, hostDir, clientDir, clientIdentity } = await rig();
    const computer = { name: "Studio", pin: host.fingerprint, identity: clientDir, remote: { host: "127.0.0.1", port: host.address.port } };
    const first = await probeComputer(computer, { timeout: 3000 });
    expect(first).toEqual({ reach: { state: "reachable", road: "direct", checkedAt: expect.any(Number), lastContact: expect.any(Number) }, access: { state: "ok" }, version: "test", build: "test" });

    await forgetDevice(hostDir, clientIdentity.fingerprint);
    const after = await probeComputer(computer, { timeout: 3000 });
    expect(after.access?.state ?? "unknown").not.toBe("ok");
    expect(after.access?.state).not.toBe("removed");
    expect(after.version).toBeUndefined();
  });

  it("another key answering is not this Computer: not confirmed; nobody answering is unreachable, with why", async () => {
    const { host, clientDir } = await rig();
    const wrong = { name: "Studio", pin: Buffer.alloc(32, 7).toString("base64url"), identity: clientDir, remote: { host: "127.0.0.1", port: host.address.port } };
    expect(await probeComputer(wrong, { timeout: 3000 })).toMatchObject({ reach: { state: "unreachable", road: "direct", why: "ha risposto un altro computer" }, access: { state: "unconfirmed" } });
    await host.close();
    const gone = await probeComputer({ ...wrong, pin: host.fingerprint }, { timeout: 3000 });
    expect(gone).toEqual({ reach: { state: "unreachable", checkedAt: expect.any(Number), why: "non risponde" } });
  });
});

describe("the files of Settings › Computer", () => {
  it("reading makes nothing; a patch changes only its fields; a bridge that is not wss:// (or ws:// on loopback) is none", async () => {
    const data = join(await scratch(), "data");
    // Every read names a revision (GPT-6.2 Astra's F1): none saved, the defaults' own, derived, never written.
    // The defaults: off, and the bridge Cadrega's own relay, named and not dialled (default-relay.test.ts).
    const none = await connectSettingsWriter(data).read();
    expect(none).toEqual({ reachable: false, bridge: DEFAULT_RELAY_URL, name: null, direct: false, revision: expect.stringMatching(/^legacy-/), projects: { destination: null, destinationId: null, cloneOwners: [], folderRoots: [] }, browserFromOthers: false, jobsFromOthers: false });
    expect(await contacts(data).read()).toEqual({});
    await expect(stat(data)).rejects.toThrow();

    const on = await connectSettingsWriter(data).patch({ reachable: true });
    await connectSettingsWriter(data).patch({ name: "Studio" });
    const named = await connectSettingsWriter(data).read();
    expect(named).toEqual({ reachable: true, bridge: DEFAULT_RELAY_URL, name: "Studio", direct: false, revision: expect.any(String), projects: { destination: null, destinationId: null, cloneOwners: [], folderRoots: [] }, browserFromOthers: false, jobsFromOthers: false });
    // A new random revision at every save, in the same write as the values.
    expect(new Set([none.revision, on.revision, named.revision]).size).toBe(3);
    expect((await stat(connectDir(data))).mode & 0o777).toBe(0o700);
    for (const bad of ["http://bridge.example", "ws://bridge.example", "javascript:alert(1)", 7])
      expect((await connectSettingsWriter(data).patch({ bridge: bad as string })).bridge).toBeNull();
    expect((await connectSettingsWriter(data).patch({ bridge: "wss://bridge.example/" })).bridge).toBe("wss://bridge.example");
  });

  it("a typed code as the person means it, and only then", () => {
    expect(normalizeTypedCode("4k7q2-9mxa3")).toBe("4K7Q29MXA3");
    expect(normalizeTypedCode(" 4K7Q2 9MXA3 ")).toBe("4K7Q29MXA3");
    expect(normalizeTypedCode("O0IL1-ABCDE")).toBe("00111ABCDE");
    for (const bad of ["4K7Q2-9MXA", "4K7Q2-9MXA34", "4K7Q2-9MXU3", ""]) expect(normalizeTypedCode(bad)).toBeUndefined();
  });
});

describe("the host told its core by its parent (main.ts --core-from-stdin, packages/core/src/connect-host.ts)", () => {
  it("serves the core it was given, with no core.json at all, and still asks the core to prove it", async () => {
    const { core, dataDir, hostDir, clientOptions } = await rig();
    await unlink(join(dataDir, "core.json"));
    // As the core gives it: its own real folder (packages/core/src/server.ts).
    const { realpath } = await import("node:fs/promises");
    // The core's record for its host carries its remote credential, never its token (GPT-6.2 Astra's R1).
    const remote = remoteCredentialOf(core.file.token);
    const given = await sameFolder(hostRecordOf({ url: core.file.url, pid: core.file.pid, startedAt: core.file.startedAt, build: core.file.build, dataDir: await realpath(dataDir), remote }), dataDir);
    const host = await startHost({ dataDir, listen: "127.0.0.1:0", identityDir: hostDir, core: given });
    cleanup.push(() => host.close());
    const { startClient } = await import("./client");
    const { call, dialTcp, PROBE, remember } = await import("./fake-core");
    const client = remember(await startClient({ ...clientOptions, carrier: () => dialTcp(host.address.port), hostFingerprint: host.fingerprint }));
    cleanup.push(() => client.close());
    // The window's pages hold the client's own secret; what reaches the core holds the remote credential.
    expect(client.ready.token).toMatch(/^[0-9a-f]{64}$/);
    expect([core.file.token, remote]).not.toContain(client.ready.token);
    expect((await call(client.origin, PROBE)).status).toBe(200);
    expect(core.seen.at(-1)).toMatchObject({ path: PROBE, authorization: `Bearer ${remote}` });
    expect(core.proofs).toBeGreaterThan(0);
  });
  it("refuses a record that is not a core's, or a core of another folder", async () => {
    const { core, dataDir } = await rig();
    for (const bad of [null, [], { ...core.file, url: "http://example.com:80" }, { ...core.file, pid: 0 }, { ...core.file, token: "" }, { ...core.file, build: 1 }])
      expect(() => coreRecordOf(bad), JSON.stringify(bad)).toThrow();
    const other = join(await scratch(), "elsewhere");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(other);
    const { realpath } = await import("node:fs/promises");
    await expect(sameFolder(coreRecordOf({ ...core.file, dataDir: await realpath(dataDir) }), other)).rejects.toThrow(/not this folder's/);
    await expect(sameFolder(coreRecordOf({ ...core.file, dataDir: undefined }), dataDir)).rejects.toThrow(/not this folder's/);
    // The record a core gives its host (connect-host.ts): its remote credential, never a token.
    const record = { url: core.file.url, pid: core.file.pid, startedAt: core.file.startedAt, build: core.file.build, dataDir: await realpath(dataDir), remote: remoteCredentialOf(core.file.token) };
    expect(hostRecordOf(record)).toEqual(record);
    expect(hostRecordOf({ ...record, token: core.file.token, link: { path: "/tmp/x", token: "y" } })).toEqual(record);
    for (const bad of [{ ...record, remote: undefined, token: core.file.token }, { ...record, remote: "short" }, { ...record, remote: record.remote.toUpperCase() }, { ...record, dataDir: undefined }, { ...record, url: "http://example.com:80" }])
      expect(() => hostRecordOf(bad), JSON.stringify(bad)).toThrow();
    // The kind of Mac the core found (packages/core/src/machine.ts): kept when it is one, dropped otherwise.
    expect(hostRecordOf({ ...record, machine: "laptop" })).toEqual({ ...record, machine: "laptop" });
    expect(hostRecordOf({ ...record, machine: "tablet" })).toEqual(record);
    expect(coreRecordOf({ ...core.file, machine: "desktop" }).machine).toBe("desktop");
    expect(coreRecordOf({ ...core.file, machine: 3 })).not.toHaveProperty("machine");
    // The desktop link is never the host's, even if the record names one.
    expect(coreRecordOf({ ...core.file, link: { path: "/tmp/x", token: "y" } }).link).toEqual({ path: "/tmp/x", token: "y" });
    expect(coreRecordOf({ ...core.file, link: undefined }).link).toBeNull();
  });
});

const TOKEN = "a".repeat(64), REMOTE = remoteCredentialOf(TOKEN);
describe("the proof, for a host that holds the core's remote credential and not its token", () => {
  it("proves the core with the remote credential alone: the core's own token is not one the host takes, and a core that proves none is refused", async () => {
    const { createServer } = await import("node:http");
    const { realpath, mkdir } = await import("node:fs/promises");
    const { answerConnectProof } = await import("../../core/src/connect-proof");
    const { proveCore } = await import("./core-file");
    const dataDir = join(await scratch(), "data");
    await mkdir(dataDir);
    const folder = await realpath(dataDir);
    let oldCore = false;
    const server = createServer((req, res) => {
      const answer = answerConnectProof(req.method, new URL(req.url ?? "/", "http://127.0.0.1"), TOKEN, folder, 4242, oldCore ? undefined : REMOTE);
      res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    cleanup.push(() => new Promise((done) => server.close(done)));
    const port = (server.address() as { port: number }).port;
    const core = (remote: string) => ({ url: `http://127.0.0.1:${port}`, remote, pid: 4242, dataDir: folder, build: "b", startedAt: 1 });
    expect(await proveCore(dataDir, core(REMOTE))).toBeUndefined();
    expect(await proveCore(dataDir, core(TOKEN))).toMatch(/could not prove/);
    expect(await proveCore(dataDir, core("c".repeat(64)))).toMatch(/could not prove/);
    // A core of before this round proves its token only: no remote proof, refused.
    oldCore = true;
    expect(await proveCore(dataDir, core(REMOTE))).toMatch(/could not prove/);
  });
});
