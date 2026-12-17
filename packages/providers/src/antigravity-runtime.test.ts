import { afterEach, expect, it } from "vitest";
import { execFile } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import {
  ANTIGRAVITY_TOKEN_FILENAME,
  antigravityTokenPath,
  resolveAntigravityRuntime,
} from "./antigravity-runtime";
const run = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function root() {
  const path = await realpath(
    await mkdtemp(join(tmpdir(), "cadrega-antigravity-runtime-")),
  );
  roots.push(path);
  const binary = join(path, process.platform === "win32" ? "agy.exe" : "agy");
  await writeFile(binary, "fixture", { mode: 0o700 });
  return { path, binary };
}
const shimName =
  process.platform === "darwin"
    ? "open"
    : process.platform === "linux"
      ? "xdg-open"
      : undefined;
/**
 * The shim to run in a test: on macOS a copy whose system `open` is a recorder, so a broken
 * pattern could never open a browser here; on Linux the next `xdg-open` on PATH is the recorder.
 */
async function testable(folder: string, recorder: string) {
  const shim = join(folder, shimName!);
  if (process.platform !== "darwin") return shim;
  const text = await readFile(shim, "utf8");
  expect(text).toContain('exec /usr/bin/open "$@"');
  const copy = join(folder, "open-under-test");
  await writeFile(copy, text.replace("/usr/bin/open", recorder), { mode: 0o700 });
  return copy;
}
const googlePage =
  "https://accounts.google.com/o/oauth2/auth?response_type=code&state=s&redirect_uri=http%3A%2F%2Flocalhost%3A49152%2Fauth%2Fcallback";

it("names the token file every module reads: agy acp's own, beside the profile's settings", () => {
  expect(ANTIGRAVITY_TOKEN_FILENAME).toBe("antigravity-oauth-token");
  expect(antigravityTokenPath("/p")).toBe(
    join("/p", "antigravity-acp", "antigravity-oauth-token"),
  );
});

it("starts agy acp on its own profile, file token storage forced and ambient credentials removed", async () => {
  const { path, binary } = await root();
  const before = { ...process.env };
  const env = {
    ...process.env,
    CADREGA_ANTIGRAVITY_DIR: path,
    CADREGA_ANTIGRAVITY_PROFILE_DIR: undefined,
    CADREGA_ANTIGRAVITY_BINARY: binary,
    GEMINI_API_KEY: "foreign-key",
    google_api_key: "foreign-google-key",
    GEMINI_HOME: "/foreign-profile",
    BROWSER: "open-everything",
    AGY_ACP_FORCE_FILE_STORAGE: "0",
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "0",
    ANTIGRAVITY_HARNESS_PATH: "/retired/harness",
    PYTHONUNBUFFERED: "1",
    ELECTRON_RUN_AS_NODE: "1",
    CADREGA_ANTIGRAVITY_BROWSER: "anything",
  };
  const first = await resolveAntigravityRuntime(env),
    second = await resolveAntigravityRuntime(env);
  const profile = join(path, "profile");
  expect(first.binary).toBe(binary);
  expect(first.args).toEqual([
    "acp",
    "--gemini-dir",
    profile,
    "--app-data-dir",
    "antigravity-acp",
  ]);
  expect(first.env.GEMINI_HOME).toBe(profile);
  expect(first.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1");
  for (const key of [
    "GEMINI_API_KEY",
    "google_api_key",
    "BROWSER",
    "AGY_ACP_FORCE_FILE_STORAGE",
    "ANTIGRAVITY_HARNESS_PATH",
    "PYTHONUNBUFFERED",
    "ELECTRON_RUN_AS_NODE",
    "CADREGA_ANTIGRAVITY_BROWSER",
    "CADREGA_ANTIGRAVITY_AUTH_URL_FILE",
  ])
    expect(first.env[key], key).toBeUndefined();
  const a = first.env.TMPDIR ?? first.env.TEMP!,
    b = second.env.TMPDIR ?? second.env.TEMP!;
  expect(a).not.toBe(b);
  expect(
    JSON.parse(
      await readFile(
        join(path, "profile/antigravity-acp/settings.json"),
        "utf8",
      ),
    ),
  ).toEqual({ auth: { type: "oauth-personal" } });
  await first.release();
  await expect(access(a)).rejects.toThrow();
  await expect(access(b)).resolves.toBeUndefined();
  await expect(access(binary)).resolves.toBeUndefined();
  await second.release();
  expect(process.env).toEqual(before);
  expect(env.GEMINI_API_KEY).toBe("foreign-key");
});

it.skipIf(!shimName)(
  "never lets an ordinary process open Google's sign-in page, and passes every other open on",
  async () => {
    const { path, binary } = await root();
    const system = join(path, "system");
    await mkdir(system);
    const passed = join(path, "passed.txt");
    const recorder = join(system, shimName!);
    await writeFile(recorder, `#!/bin/sh\nprintf '%s' "$1" > '${passed}'\n`, {
      mode: 0o755,
    });
    const launch = await resolveAntigravityRuntime({
      CADREGA_ANTIGRAVITY_DIR: path,
      CADREGA_ANTIGRAVITY_BINARY: binary,
      PATH: [system, "/usr/bin", "/bin"].join(delimiter),
      HOME: path,
    });
    const folder = launch.env.PATH!.split(delimiter)[0];
    expect(folder.startsWith(launch.env.TMPDIR!)).toBe(true);
    const shim = await testable(folder, recorder);
    for (const host of ["127.0.0.1", "localhost"])
      await run(shim, ["--", "http://" + host + ":8000/onboarding?login=true"], { env: launch.env });
    // An expired credential's page: dropped, nothing written, nothing opened.
    await run(shim, [googlePage], { env: launch.env });
    expect(await readFile(passed, "utf8").catch(() => null)).toBeNull();
    // The agent's own `open page.html` reaches the system's command unchanged.
    await run(shim, ["file:///tmp/page.html"], { env: launch.env });
    expect(await readFile(passed, "utf8")).toBe("file:///tmp/page.html");
    await launch.release();
  },
);

it.skipIf(!shimName)(
  "hands a login's Google page to its own capture file, written whole, and never inherits the capture",
  async () => {
    const { path, binary } = await root();
    const capture = join(path, "login", "url.txt");
    await mkdir(join(path, "login"));
    const recorder = join(path, "login", "system-open");
    await writeFile(recorder, `#!/bin/sh\nexit 9\n`, { mode: 0o755 });
    const launch = await resolveAntigravityRuntime({
      CADREGA_ANTIGRAVITY_DIR: path,
      CADREGA_ANTIGRAVITY_BINARY: binary,
      CADREGA_ANTIGRAVITY_AUTH_URL_FILE: capture,
      PATH: ["/usr/bin", "/bin"].join(delimiter),
      HOME: path,
    });
    expect(launch.args).toEqual(["acp", "--login", "--gemini-dir", join(path, "profile"), "--app-data-dir", "antigravity-acp"]);
    expect(launch.env.CADREGA_ANTIGRAVITY_AUTH_URL_FILE).toBeUndefined();
    const shim = await testable(launch.env.PATH!.split(delimiter)[0], recorder);
    await run(shim, [googlePage], { env: launch.env });
    expect(await readFile(capture, "utf8")).toBe(googlePage);
    await expect(access(`${capture}.part`)).rejects.toThrow();
    await launch.release();
    await expect(
      resolveAntigravityRuntime({
        CADREGA_ANTIGRAVITY_DIR: path,
        CADREGA_ANTIGRAVITY_BINARY: binary,
        CADREGA_ANTIGRAVITY_AUTH_URL_FILE: "relative/url.txt",
      }),
    ).rejects.toThrow("capture file");
  },
);

it("refuses to replace an existing profile with a different native sign-in method", async () => {
  const { path, binary } = await root();
  const home = join(path, "profile/antigravity-acp");
  await mkdir(home, { recursive: true });
  const settings = JSON.stringify({
    auth: { type: "gemini-api-key" },
    keep: true,
  });
  await writeFile(join(home, "settings.json"), settings);
  await expect(
    resolveAntigravityRuntime({
      ...process.env,
      CADREGA_ANTIGRAVITY_DIR: path,
      CADREGA_ANTIGRAVITY_PROFILE_DIR: undefined,
      CADREGA_ANTIGRAVITY_BINARY: binary,
    }),
  ).rejects.toThrow("unsupported authentication");
  expect(await readFile(join(home, "settings.json"), "utf8")).toBe(settings);
});

it("asks for the CLI's installation instead of starting anything when none is installed", async () => {
  const { path } = await root();
  await expect(
    resolveAntigravityRuntime({ CADREGA_ANTIGRAVITY_DIR: path, PATH: "" }),
  ).rejects.toThrow("Install the Antigravity CLI");
});
