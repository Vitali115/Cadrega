import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
  for (const method of ["app.update.status", "app.update.dismiss"]) {
    expect(() => refuseFromAfar(method, "remote")).toThrow();
    expect(() => refuseFromAfar(method, "local")).not.toThrow();
  }
  expect(pushReaches("remote", { type: "app.update" })).toBe(false);
  expect(pushReaches("local", { type: "app.update" })).toBe(true);
});
