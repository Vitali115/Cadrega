import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compareVersions } from "@cadrega/contracts";
import { ASK_AGAIN_MS, MAX_ANSWER_BYTES, ProviderVersionService, SOURCES, readBounded, validVersion, versionInPath } from "./provider-versions";

const dirs: string[] = [];
const temp = async () => {
  const dir = await mkdtemp(join(tmpdir(), "provider-versions-"));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("versions", () => {
  it("compare on their numbers", () => {
    expect(compareVersions("0.170.0", "0.169.1")).toBe(1);
    expect(compareVersions("0.169.1", "0.169.1")).toBe(0);
    expect(compareVersions("2.1.327", "2.1.321")).toBe(1);
    expect(compareVersions("1.4.23-R8977.1", "1.4.23-R8977.1")).toBe(0);
    expect(compareVersions("1.4.24-R9000.1", "1.4.23-R8977.1")).toBe(1);
    expect(compareVersions("v1.0.88", "1.0.89")).toBe(-1);
  });

  it("are read from install paths", () => {
    expect(versionInPath("/u/.codex/packages/standalone/releases/0.169.1-aarch64-apple-darwin/bin/codex", "releases/")).toBe("0.169.1");
    expect(versionInPath("grok-1.0.88", "grok-")).toBe("1.0.88");
    expect(versionInPath("muse-bin-1.4.23-R8977.1", "muse-bin-")).toBe("1.4.23-R8977.1");
  });

  it("Codex's and Grok's installed versions come from the disk, nothing run", async () => {
    const root = await temp();
    const release = join(root, "releases", "0.169.1-aarch64-apple-darwin");
    await mkdir(join(release, "bin"), { recursive: true });
    await writeFile(join(release, "bin", "codex"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
    await writeFile(join(release, "codex-package.json"), JSON.stringify({ name: "codex", version: "0.169.1" }));
    await mkdir(join(root, "bin"));
    await symlink(join(release, "bin", "codex"), join(root, "bin", "codex"));
    await writeFile(join(root, "grok-1.0.88"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
    await symlink(join(root, "grok-1.0.88"), join(root, "bin", "grok"));
    const env = { PATH: join(root, "bin") };
    expect(await SOURCES.find((s) => s.provider === "codex")!.installed(env)).toBe("0.169.1");
    expect(await SOURCES.find((s) => s.provider === "grok")!.installed(env)).toBe("1.0.88");
  });
});

describe("the checker", () => {
  const source = (provider: "codex" | "grok", installed: string | null) => ({
    provider,
    label: provider,
    via: "cli" as const,
    latest: { url: `https://example.invalid/${provider}`, read: (body: string) => body.trim() },
    installed: async () => installed,
  });

  it("asks each channel with a plain GET, says what is newer, saves, and tells the windows", async () => {
    const dataDir = await temp();
    const asked: { url: string; init: RequestInit }[] = [];
    const fake = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: String(url), init: init ?? {} });
      return new Response(String(url).endsWith("codex") ? "0.170.0" : "1.0.88");
    }) as unknown as typeof fetch;
    const service = new ProviderVersionService({ dataDir, fetch: fake, sources: [source("codex", "0.169.1"), source("grok", "1.0.88")] });
    const pushes: unknown[] = [];
    service.listeners.add((p) => pushes.push(p));
    await service.check();
    const v = service.snapshot().versions;
    expect(v.find((x) => x.provider === "codex")).toMatchObject({ installed: "0.169.1", latest: "0.170.0", newer: true });
    expect(v.find((x) => x.provider === "grok")).toMatchObject({ newer: false });
    expect(asked.every((a) => a.init.method === "GET" && a.init.credentials === "omit" && !("cookie" in ((a.init.headers as Record<string, string>) ?? {})))).toBe(true);
    expect(pushes.length).toBeGreaterThan(0);
    // Saved: a new checker reads it back without asking.
    const again = new ProviderVersionService({ dataDir, fetch: vi.fn() as unknown as typeof fetch, sources: [source("codex", "0.169.1")] });
    expect((await again.read()).versions[0]).toMatchObject({ latest: "0.170.0", newer: true });
  });

  it("Settings opening asks again only past ten minutes; offline never asks", async () => {
    let t = 0;
    const fake = vi.fn(async () => new Response("0.170.0")) as unknown as typeof fetch;
    const service = new ProviderVersionService({ dataDir: await temp(), fetch: fake, now: () => t, sources: [source("codex", "0.169.1")] });
    await service.check();
    expect(fake).toHaveBeenCalledTimes(1);
    t = ASK_AGAIN_MS - 1;
    await service.read(true);
    expect(fake).toHaveBeenCalledTimes(1);
    t = ASK_AGAIN_MS + 1;
    await service.read(true);
    await vi.waitFor(() => expect(fake).toHaveBeenCalledTimes(2));
    // The check that opening started is still writing its cache: it ends before the folder goes.
    service.close();
    await service.settled();
    const off = vi.fn() as unknown as typeof fetch;
    const offline = new ProviderVersionService({ dataDir: await temp(), fetch: off, offline: true, sources: [source("codex", "0.169.1")] });
    await offline.read(true);
    await offline.check();
    expect(off).not.toHaveBeenCalled();
  });

  it("closed while the installed versions are read: the check saves nothing", async () => {
    const dataDir = await temp();
    let reads = 0;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    // The first read is the check's own (after its channels answered): it is held until the close.
    const slow = { ...source("codex", "0.169.1"), installed: async () => (++reads === 1 ? held.then(() => "0.169.1") : "0.169.1") };
    const fake = vi.fn(async () => new Response("0.170.0")) as unknown as typeof fetch;
    const service = new ProviderVersionService({ dataDir, fetch: fake, sources: [slow] });
    const pending = service.check();
    await vi.waitFor(() => expect(reads).toBe(1));
    service.close();
    release();
    await pending;
    await service.settled();
    const again = new ProviderVersionService({ dataDir, fetch: fake, offline: true, sources: [source("codex", "0.169.1")] });
    await again.read();
    expect(again.snapshot().checkedAt).toBeNull();
  });

  it("a channel that fails says why, and keeps the last good answer", async () => {
    let fail = false;
    const fake = vi.fn(async () => (fail ? new Response("nope", { status: 503 }) : new Response("0.170.0"))) as unknown as typeof fetch;
    const service = new ProviderVersionService({ dataDir: await temp(), fetch: fake, sources: [source("codex", "0.169.1")] });
    await service.check();
    fail = true;
    await service.check();
    expect(service.snapshot().versions[0]).toMatchObject({ latest: "0.170.0", error: "HTTP 503" });
  });
});

describe("version answers", () => {
  it("only a whole short version is a version", () => {
    for (const v of ["0.169.1", "2.1.327", "1.4.23-R8977.1", "v1.0.88"]) expect(validVersion(v)).toBe(v.replace(/^v/, ""));
    for (const v of ["9.9.9<script>", "1", "latest", "1.2.3 extra", "1.2.3.4.5", "x".repeat(70), 3, null]) expect(validVersion(v)).toBeNull();
  });

  it("a body past the bound fails while it is read", async () => {
    await expect(readBounded(new Response("x".repeat(MAX_ANSWER_BYTES + 1)))).rejects.toThrow("answer too large");
    expect(await readBounded(new Response('{"version":"0.170.0"}'))).toContain("0.170.0");
  });
});
