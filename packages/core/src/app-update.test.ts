import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compareReleaseVersions } from "@cadrega/contracts";
import { AppUpdateService } from "./app-update";
import { refuseFromAfar } from "./remote-commands";
import { pushReaches } from "./request-actor";

const releases = "https://github.com/Vitali115/Cadrega/releases/";
const release = { tag_name: "v3.5.1", html_url: releases + "tag/v3.5.1" };
let dataDir: string;
const services: AppUpdateService[] = [];
const fetcher = vi.fn<typeof fetch>();
function service(options: Partial<ConstructorParameters<typeof AppUpdateService>[0]> = {}) {
  const instance = new AppUpdateService({ dataDir, fetch: fetcher, ...options });
  services.push(instance);
  return instance;
}

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "app-update-"));
  vi.stubEnv("CADREGA_APP_VERSION", "3.5.0");
  vi.stubEnv("CADREGA_UPDATE_CHECK", "1");
  vi.stubEnv("CADREGA_DEMO", "0");
  vi.stubEnv("CADREGA_UPDATE_URL", "");
  fetcher.mockReset().mockImplementation(async () => Response.json(release));
});
afterEach(async () => {
  for (const s of services.splice(0)) s.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await rm(dataDir, { recursive: true, force: true });
});

it("orders final releases, numeric components and prerelease identifiers", () => {
  expect(compareReleaseVersions("v3.5.1", "3.5.1-rc.1")).toBe(1);
  expect(compareReleaseVersions("3.5.1-rc.1", "3.5.1")).toBe(-1);
  expect(compareReleaseVersions("3.5.1-rc.10", "3.5.1-rc.2")).toBe(1);
  expect(compareReleaseVersions("3.5.10", "3.5.9")).toBe(1);
  expect(compareReleaseVersions("3.5.1+build", "3.5.1")).toBe(0);
});

it("reads the cache first, coalesces checks and broadcasts a newer public release", async () => {
  const s = service();
  const heard = vi.fn();
  s.listeners.add(heard);
  expect(await s.read()).toMatchObject({ checkedAt: null, available: false, checking: false });
  expect(fetcher).not.toHaveBeenCalled();
  expect(await s.read(true)).toMatchObject({ checking: true });
  await s.check();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith("https://api.github.com/repos/Vitali115/Cadrega/releases/latest", {
    method: "GET", credentials: "omit", redirect: "follow", signal: expect.any(AbortSignal),
    headers: { accept: "application/vnd.github+json", "user-agent": "Cadrega/3.5.0" },
  });
  expect(s.snapshot()).toMatchObject({ currentVersion: "3.5.0", latestVersion: "3.5.1", available: true, releaseUrl: release.html_url, checking: false });
  expect(heard).toHaveBeenLastCalledWith({ type: "app.update", update: s.snapshot() });
});

it.each(["3.5.0", "v3.4.99", "3.5.0-rc.1"])("hides %s on 3.5.0", async (tag_name) => {
  fetcher.mockResolvedValueOnce(Response.json({ tag_name }));
  const s = service();
  await s.check();
  expect(s.snapshot().available).toBe(false);
});

it.each([{ ...release, draft: true }, { ...release, prerelease: true }, { tag_name: "../bad" }])("ignores %j", async (reply) => {
  fetcher.mockResolvedValueOnce(Response.json(reply));
  const s = service();
  await s.check();
  expect(s.snapshot()).toMatchObject({ latestVersion: null, available: false });
});

it("uses the chosen channel and detects a final release on a release candidate", async () => {
  vi.stubEnv("CADREGA_APP_VERSION", "v3.5.1-rc.1");
  vi.stubEnv("CADREGA_UPDATE_URL", "http://127.0.0.1:3210/latest");
  const s = service();
  await s.check();
  expect(fetcher.mock.calls[0]?.[0]).toBe("http://127.0.0.1:3210/latest");
  expect(s.snapshot()).toMatchObject({ currentVersion: "3.5.1-rc.1", available: true });
});

const asset = (suffix: string) => {
  const name = "Cadrega-3-3.5.1-" + suffix;
  return { name, browser_download_url: releases + "download/v3.5.1/" + name };
};

it.each([
  ["darwin", "arm64", "mac.zip", false],
  ["linux", "x64", "linux-amd64.deb", false],
  ["linux", "arm64", "linux-arm64.deb", false],
  ["linux", "x64", "linux-x64.AppImage", true],
  ["linux", "arm64", "linux-arm64.AppImage", true],
  ["win32", "x64", "win32-x64-Setup.exe", false],
  ["win32", "x64", "win32-x64.zip", true],
] as const)("chooses %s %s %s", async (platform, arch, wanted, portable) => {
  const names = ["win32-x64.zip", "linux-arm64.AppImage", "linux-x64.AppImage", "mac.zip"];
  if (!portable) names.push("linux-amd64.deb", "linux-arm64.deb", "win32-x64-Setup.exe");
  fetcher.mockResolvedValueOnce(Response.json({ ...release, assets: names.map(asset) }));
  const s = service({ platform, arch });
  await s.check();
  expect(s.snapshot().assetUrl).toBe(asset(wanted).browser_download_url);
});

it("does not trust arbitrary origins, sibling paths or traversal in a release or cache", async () => {
  const assets = [{ ...asset("mac.zip"), browser_download_url: releases + "download/../../evil" }];
  fetcher.mockResolvedValueOnce(Response.json({ ...release, html_url: "https://github.com/other/Cadrega/releases/latest", assets }));
  const s = service({ platform: "darwin" });
  await s.check();
  expect(s.snapshot()).toMatchObject({ releaseUrl: release.html_url, assetUrl: null });
  await writeFile(join(dataDir, "app-update.json"), JSON.stringify({ ...s.snapshot(), releaseUrl: "https://other.invalid/", assetUrl: "file:///test" }));
  expect(await service().read()).toMatchObject({ releaseUrl: null, assetUrl: null });
});

it("dismisses only this version across restarts and shows the next release", async () => {
  const s = service();
  await s.check();
  const heard = vi.fn();
  s.listeners.add(heard);
  const hidden = await s.dismiss("v3.5.1");
  expect(hidden).toMatchObject({ dismissedVersion: "3.5.1", available: false });
  expect(heard).toHaveBeenCalledWith({ type: "app.update", update: hidden });
  s.close();
  const next = service();
  expect(await next.read()).toEqual(hidden);
  fetcher.mockResolvedValueOnce(Response.json({ tag_name: "v3.6.0" }));
  await next.check();
  expect(next.snapshot()).toMatchObject({ available: true, latestVersion: "3.6.0", releaseUrl: releases + "tag/v3.6.0" });
});

it("limits explicit refresh requests to one in ten minutes", async () => {
  let now = 0;
  const s = service({ now: () => now });
  await s.check();
  now = 599_999;
  expect((await s.read(true)).checking).toBe(false);
  now++;
  expect((await s.read(true)).checking).toBe(true);
  await s.check();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("schedules the first check after 20s, respects a fresh cache, then checks every six hours", async () => {
  vi.useFakeTimers();
  const first = service();
  await first.read();
  first.start();
  await vi.advanceTimersByTimeAsync(19_999);
  expect(fetcher).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await first.check();
  first.close();
  const next = service();
  await next.read();
  next.start();
  await vi.advanceTimersByTimeAsync(6 * 3600_000 - 1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await next.check();
  next.close();
  await vi.advanceTimersByTimeAsync(6 * 3600_000);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("keeps the previous release on HTTP and oversized body failures", async () => {
  const s = service();
  await s.check();
  fetcher.mockResolvedValueOnce(new Response("", { status: 503 }));
  await s.check();
  expect(s.snapshot()).toMatchObject({ available: true, error: "HTTP 503" });
  fetcher.mockResolvedValueOnce(new Response("x".repeat(256 * 1024 + 1)));
  await s.check();
  expect(s.snapshot()).toMatchObject({ available: true, error: "answer too large" });
});

it("aborts an in-flight check on close without publishing or writing the failure", async () => {
  let start!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>((resolve) => { start = resolve; });
  fetcher.mockImplementationOnce(async (_, options) => new Promise((_, reject) => {
    const signal = options!.signal!;
    start(signal);
    signal.addEventListener("abort", () => reject(new Error("closed")));
  }));
  const s = service();
  const check = s.check();
  const signal = await started;
  const heard = vi.fn();
  s.listeners.add(heard);
  s.close();
  await check;
  expect(signal.aborted).toBe(true);
  expect(heard).not.toHaveBeenCalled();
  expect((await service().read()).checkedAt).toBeNull();
});

it.each(["offline", "demo", "disabled"])("never fetches when %s", async (mode) => {
  if (mode === "demo") vi.stubEnv("CADREGA_DEMO", "1");
  if (mode === "disabled") vi.stubEnv("CADREGA_UPDATE_CHECK", "0");
  const s = service({ offline: mode === "offline" });
  s.start();
  await s.read(true);
  await s.check();
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps the update commands and broadcasts on the local computer", () => {
  for (const method of ["app.update.status", "app.update.dismiss", "app.update.download", "app.update.cancel"]) {
    expect(() => refuseFromAfar(method, "remote")).toThrow();
    expect(() => refuseFromAfar(method, "local")).not.toThrow();
  }
  expect(pushReaches("remote", { type: "app.update" })).toBe(false);
  expect(pushReaches("local", { type: "app.update" })).toBe(true);
});

const setup = { ...asset("win32-x64-Setup.exe"), size: 6 };
const sums = { name: "SHA256SUMS", browser_download_url: releases + "download/v3.5.1/SHA256SUMS" };
const digest = createHash("sha256").update("abcdef").digest("hex");
const correct = digest.toUpperCase() + " *" + setup.name + "\r\n";
const staged = () => join(dataDir, "updates", "staging", "3.5.1", setup.name);

async function available(assets: unknown[] = [setup, sums], tag_name = release.tag_name) {
  fetcher.mockResolvedValueOnce(Response.json({ ...release, tag_name, assets }));
  const s = service({ platform: "win32" });
  await s.check();
  return s;
}

function downloadResponses(checksums = correct) {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(Buffer.from("ab"));
      c.enqueue(Buffer.from("cdef"));
      c.close();
    },
  });
  fetcher.mockResolvedValueOnce(new Response(stream)).mockResolvedValueOnce(new Response(checksums));
}

it("reads legacy metadata and waits for a forced refresh inside the cooldown", async () => {
  await writeFile(join(dataDir, "app-update.json"), JSON.stringify({
    latestVersion: "3.5.0", checkedAt: Date.now(), assetUrl: null, releaseUrl: null, dismissedVersion: null,
  }));
  const s = service();
  expect(await s.read(true)).toMatchObject({ latestVersion: "3.5.0", phase: "idle", assetName: null, assetSize: null, sha256Url: null });
  expect(await s.read(true, true)).toMatchObject({ latestVersion: "3.5.1", phase: "available", checking: false });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each(["arm64", "x64"])("prefers the running AppImage on Linux %s even with deb packages", async (arch) => {
  const image = asset("linux-" + arch + ".AppImage");
  fetcher.mockResolvedValueOnce(Response.json({ ...release, assets: [asset("linux-arm64.deb"), asset("linux-amd64.deb"), image] }));
  const s = service({ platform: "linux", arch, runningAppImage: true });
  await s.check();
  expect(s.snapshot().assetName).toBe(image.name);
});

it("streams once, reports progress, verifies the exact checksum and reuses a rehashed file across restarts", async () => {
  const s = await available();
  const old = join(dataDir, "updates", "staging", "3.4.0");
  await mkdir(old, { recursive: true });
  expect(s.snapshot()).toMatchObject({ assetName: setup.name, assetSize: 6, sha256Url: sums.browser_download_url });
  const events: ReturnType<typeof s.snapshot>[] = [];
  s.listeners.add(push => events.push(push.update));
  downloadResponses();
  const transfer = s.download();
  expect(s.download()).toBe(transfer);
  const ready = await transfer;
  expect(ready).toMatchObject({ phase: "ready", stagedSha256: digest, stagedPath: staged(), stagedVersion: "3.5.1", progress: 100 });
  expect(events.map(e => e.phase)).toEqual(["downloading", "downloading", "downloading", "verifying", "ready"]);
  expect(events[1]).toMatchObject({ downloadedBytes: 2, totalBytes: 6, progress: 33 });
  expect(await readFile(staged(), "utf8")).toBe("abcdef");
  expect(fetcher).toHaveBeenNthCalledWith(2, setup.browser_download_url, expect.objectContaining({ credentials: "omit", redirect: "follow" }));
  expect(fetcher).toHaveBeenNthCalledWith(3, sums.browser_download_url, expect.anything());
  await expect(stat(old)).rejects.toMatchObject({ code: "ENOENT" });
  s.close();
  const next = service({ platform: "win32" });
  expect(await next.read()).toMatchObject({ phase: "available", assetName: setup.name, assetSize: 6, sha256Url: sums.browser_download_url });
  expect(await next.download()).toEqual(ready);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await writeFile(staged(), "broken");
  downloadResponses();
  expect(await next.download()).toEqual(ready);
  expect(fetcher).toHaveBeenCalledTimes(5);
  expect(await readFile(staged(), "utf8")).toBe("abcdef");
});

it.each([
  ["0".repeat(64) + "  " + setup.name, "SHA-256 mismatch"],
  [correct.replace(setup.name, setup.name + ".bak"), "Missing SHA256SUMS entry"],
  [correct + correct, "Duplicate SHA256SUMS entry"],
  ["a".repeat(65537), "too large"],
])("discards unverified files %#", async (text, message) => {
  const s = await available();
  const heard = vi.fn();
  s.listeners.add(heard);
  downloadResponses(text);
  expect(await s.download()).toMatchObject({ phase: "error", error: expect.stringContaining(message) });
  expect(heard.mock.calls.some(([push]) => push.update.phase === "ready")).toBe(false);
  for (const path of [staged(), staged() + ".part"]) await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each([
  [[setup], "SHA256SUMS required"],
  [[setup, { ...sums, browser_download_url: sums.browser_download_url.replace("3.5.1", "3.4.0") }], "SHA256SUMS required"],
  [[{ ...setup, browser_download_url: setup.browser_download_url.replace("3.5.1", "3.4.0") }, sums], "Invalid update asset"],
  [[setup, { ...sums, browser_download_url: "https://example.org/SHA256SUMS" }], "SHA256SUMS required"],
  [[{ ...setup, name: "../" + setup.name }, sums], "Invalid update asset"],
  [[{ ...setup, size: 512 * 1024 * 1024 + 1 }, sums], "512 MiB"],
] as const)("refuses unsafe or unverifiable metadata %#", async (assets, error) => {
  const s = await available([...assets]);
  expect(await s.download()).toMatchObject({ phase: "error", error: expect.stringContaining(error) });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("refuses downgrades even if the command is issued directly", async () => {
  const s = await available([setup, sums], "v3.4.9");
  expect(await s.download()).toMatchObject({ phase: "error", available: false, error: "No newer update available" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("cancels a pending reader and removes the partial file before answering", async () => {
  const s = await available();
  const cancel = vi.fn();
  fetcher.mockResolvedValueOnce(new Response(new ReadableStream({
    start(c) { c.enqueue(Buffer.from("ab")); }, cancel,
  })));
  const transfer = s.download();
  await vi.waitFor(() => expect(s.snapshot().downloadedBytes).toBe(2));
  expect(await readFile(staged() + ".part", "utf8")).toBe("ab");
  expect(await s.cancel()).toMatchObject({ phase: "available" });
  expect(await transfer).toEqual(s.snapshot());
  expect(cancel).toHaveBeenCalledOnce();
  await expect(stat(staged() + ".part")).rejects.toMatchObject({ code: "ENOENT" });
});

it("refuses a staging link before writing or pruning", async () => {
  const s = await available();
  await symlink(dataDir, join(dataDir, "updates"), "junction");
  expect(await s.download()).toMatchObject({ phase: "error", error: "Invalid update directory" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("recovers from a truncated transfer and handles a missing total", async () => {
  const s = await available([asset("win32-x64-Setup.exe"), sums]);
  fetcher.mockResolvedValueOnce(new Response("abc", { headers: { "content-length": "6" } }));
  expect(await s.download()).toMatchObject({ phase: "error", error: "Incomplete update download" });
  await expect(stat(staged() + ".part")).rejects.toMatchObject({ code: "ENOENT" });
  const heard = vi.fn();
  s.listeners.add(heard);
  downloadResponses();
  expect(await s.download()).toMatchObject({ phase: "ready", totalBytes: 6, progress: 100 });
  expect(heard.mock.calls[0]![0].update).toMatchObject({ phase: "downloading", progress: null, totalBytes: null });
});

it("invalidates stale assets when a profile switches between deb and AppImage", async () => {
  const assets = [asset("linux-amd64.deb"), asset("linux-x64.AppImage"), sums];
  fetcher.mockImplementation(async () => Response.json({ ...release, assets }));
  const deb = service({ platform: "linux", arch: "x64", runningAppImage: false });
  await deb.check();
  expect(deb.snapshot().assetName).toBe(assets[0]!.name);
  deb.close();
  const image = service({ platform: "linux", arch: "x64", runningAppImage: true });
  expect(await image.read(true)).toMatchObject({ checking: true, assetUrl: null });
  await image.check();
  expect(image.snapshot().assetName).toBe(assets[1]!.name);
  image.close();
  const back = service({ platform: "linux", arch: "x64", runningAppImage: false });
  expect(await back.read(true)).toMatchObject({ checking: true, assetUrl: null });
  await back.check();
  expect(back.snapshot().assetName).toBe(assets[0]!.name);
});
