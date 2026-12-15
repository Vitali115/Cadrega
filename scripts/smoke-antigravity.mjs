// Native, prompt-free `agy acp` handshake. An isolated profile never borrows a login: with file
// token storage forced, an empty profile must answer `-32000 Authentication required` and log that
// it reads only its own file, never the macOS Keychain or the person's own `agy` sign-in.
import { build } from "esbuild";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const FILE_STORAGE =
  "Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set";

if (process.env.CADREGA_NATIVE_SMOKE !== "1") {
  console.error(
    "Use CADREGA_NATIVE_SMOKE=1 pnpm smoke:antigravity; --install explicitly downloads a verified official Antigravity CLI into the disposable test directory.",
  );
  process.exitCode = 1;
} else {
  const root = await mkdtemp(join(tmpdir(), "cadrega-antigravity-smoke-"));
  const controller = new AbortController();
  let rpc;
  const stop = () => {
    controller.abort();
    void rpc?.dispose();
  };
  process.once("SIGINT", stop);
  try {
    const module = join(root, "probe.mjs");
    await build({
      stdin: {
        contents: `export { antigravityProcess, initializeAntigravity } from './packages/providers/src/antigravity-protocol'; export { installAntigravity, resolveAntigravityInstallation } from './packages/providers/src/antigravity-installation';`,
        resolveDir: process.cwd(),
        loader: "ts",
      },
      outfile: module,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node24",
    });
    const native = await import(pathToFileURL(module).href);
    const profile = join(root, "profile");
    const env = {
      ...process.env,
      CADREGA_ANTIGRAVITY_DIR: root,
      CADREGA_ANTIGRAVITY_PROFILE_DIR: profile,
    };
    if (process.argv.includes("--install"))
      await native.installAntigravity(root, controller.signal);
    const installation = await native.resolveAntigravityInstallation(root, env);
    if (!installation)
      throw new Error(
        "No Antigravity CLI found. Set CADREGA_ANTIGRAVITY_BINARY to an agy executable or explicitly use --install.",
      );
    const cwd = join(root, "work");
    await mkdir(cwd);
    rpc = await native.antigravityProcess(cwd, env);
    const initialized = await native.initializeAntigravity(rpc);
    if (
      ![1, 2].includes(initialized.protocolVersion) ||
      !Array.isArray(initialized.authMethods) ||
      !initialized.authMethods.some((method) => method.id === "oauth-personal")
    )
      throw new Error(
        "The runtime did not acknowledge the expected ACP handshake",
      );
    // No sign-in in this profile: a session must be refused, never served from another login.
    let authRequired = false;
    try {
      await rpc.request("session/new", { cwd, mcpServers: [] }, 30_000);
    } catch (error) {
      authRequired = error?.code === -32000;
    }
    if (!authRequired)
      throw new Error(
        "An empty Antigravity profile was not refused with -32000: it may be reading another sign-in.",
      );
    await rpc.dispose();
    rpc = undefined;
    const logs = join(profile, "antigravity-acp", "log");
    const text = (
      await Promise.all(
        (await readdir(logs).catch(() => []))
          .filter((name) => name.endsWith(".log"))
          .map((name) => readFile(join(logs, name), "utf8")),
      )
    ).join("\n");
    const fileTokenStorage = text.includes(FILE_STORAGE);
    if (!fileTokenStorage)
      throw new Error(
        "agy acp did not report file token storage: AGY_CLI_FORCE_FILE_TOKEN_STORAGE may be ignored by this version.",
      );
    const evidence = {
      at: new Date().toISOString(),
      native: true,
      modelRequestSent: false,
      isolatedProfile: true,
      fileTokenStorage,
      authRequired,
      version: installation.version ?? initialized.agentInfo?.version ?? null,
      agentInfo: initialized.agentInfo ?? null,
      protocolVersion: initialized.protocolVersion,
      authMethods: initialized.authMethods.map((method) => method.id),
      agentCapabilities: initialized.agentCapabilities,
    };
    const output = resolve(".test-data", "antigravity");
    await mkdir(output, { recursive: true });
    await writeFile(
      join(output, "native-initialize.json"),
      JSON.stringify(evidence, null, 2),
    );
    console.log(JSON.stringify(evidence, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    process.removeListener("SIGINT", stop);
    await rpc?.dispose();
    await rm(root, { recursive: true, force: true });
  }
}
